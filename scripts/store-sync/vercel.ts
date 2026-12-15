/**
 * Vercel adapter for `npm run store:secrets`: the production project's
 * environment variables, a production redeploy, and waiting for it to go live.
 *
 * Reads variable NAMES, types and targets. The only value it ever reads back is
 * a non-sensitive `NEXT_PUBLIC_*` one, which ships in the browser bundle anyway;
 * it never lists decrypted values (that would be `vercel env pull` by another name).
 */
import { z } from "zod";
import type { VercelCredentials } from "./credentials";
import { requestJson, type RequestOptions } from "./http";

const VERCEL_API = "https://api.vercel.com";

export function vercelClient(creds: VercelCredentials) {
  return async (path: string, opts: RequestOptions = {}) => {
    const url = new URL(path, VERCEL_API);
    if (creds.teamId) url.searchParams.set("teamId", creds.teamId);
    return requestJson(url.toString(), {
      ...opts,
      headers: { ...opts.headers, Authorization: `Bearer ${creds.token}` },
    });
  };
}
export type VercelClient = ReturnType<typeof vercelClient>;

export interface VercelEnvVar {
  id: string;
  key: string;
  /** `sensitive` values can be written but never read back. */
  type: string;
  target: string[];
}

const envListSchema = z
  .object({
    envs: z.array(
      z
        .object({
          id: z.string(),
          key: z.string(),
          type: z.string(),
          target: z.union([z.array(z.string()), z.string()]).optional(),
        })
        .passthrough()
    ),
  })
  .passthrough();

/** Every project variable's name, type and targets; no values. */
export async function listEnv(get: VercelClient, projectId: string): Promise<VercelEnvVar[]> {
  const body = envListSchema.parse(await get(`/v10/projects/${projectId}/env`));
  return body.envs.map((e) => ({
    id: e.id,
    key: e.key,
    type: e.type,
    target: e.target === undefined ? [] : Array.isArray(e.target) ? e.target : [e.target],
  }));
}

/** One variable's value. Call it only for a non-sensitive public (`NEXT_PUBLIC_*`) variable. */
export async function readPublicValue(
  get: VercelClient,
  projectId: string,
  envVar: VercelEnvVar
): Promise<string | null> {
  if (!envVar.key.startsWith("NEXT_PUBLIC_") || envVar.type === "sensitive") {
    throw new Error(`Refusing to read the value of ${envVar.key}`);
  }
  const body = z
    .object({ value: z.string().optional() })
    .passthrough()
    .parse(await get(`/v1/projects/${projectId}/env/${envVar.id}`));
  return body.value ?? null;
}

export async function createEnv(
  get: VercelClient,
  projectId: string,
  key: string,
  value: string,
  type: "sensitive" | "encrypted"
): Promise<void> {
  await get(`/v10/projects/${projectId}/env`, {
    method: "POST",
    json: { key, value, type, target: ["production"] },
    retries: 0,
  });
}

/** Changes the value only; the variable keeps its type and targets. */
export async function updateEnv(
  get: VercelClient,
  projectId: string,
  envId: string,
  value: string
): Promise<void> {
  await get(`/v9/projects/${projectId}/env/${envId}`, {
    method: "PATCH",
    json: { value },
  });
}

const projectSchema = z
  .object({
    name: z.string(),
    targets: z
      .object({
        production: z.object({ id: z.string() }).passthrough().nullable().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

/** The project's name and the deployment serving production right now. */
export async function currentProduction(
  get: VercelClient,
  projectId: string
): Promise<{ name: string; deploymentId: string | null }> {
  const p = projectSchema.parse(await get(`/v9/projects/${projectId}`));
  return { name: p.name, deploymentId: p.targets?.production?.id ?? null };
}

const deploymentSchema = z
  .object({ id: z.string(), readyState: z.string().optional(), createdAt: z.number().optional() })
  .passthrough();

const deploymentListSchema = z
  .object({
    deployments: z.array(
      z.object({ uid: z.string(), state: z.string(), createdAt: z.number() }).passthrough()
    ),
  })
  .passthrough();

const IN_FLIGHT = new Set(["QUEUED", "INITIALIZING", "BUILDING"]);

/**
 * Why a production redeploy now would be unsafe, or null when it's safe.
 * Rebuilding the serving commit while a newer production deploy is building could
 * put the older commit back on top; and when the serving deployment isn't the
 * newest one that built (production was rolled back), rebuilding it is a decision
 * for a person, not this script.
 */
export async function productionRedeployBlocker(
  get: VercelClient,
  projectId: string,
  servingId: string
): Promise<string | null> {
  const url = `/v6/deployments?projectId=${encodeURIComponent(projectId)}&target=production&limit=20`;
  const { deployments } = deploymentListSchema.parse(await get(url));
  const inFlight = deployments.filter((d) => IN_FLIGHT.has(d.state));
  if (inFlight.length > 0) {
    return `a production deployment is ${inFlight[0]?.state.toLowerCase()} (${inFlight[0]?.uid}): wait for it to finish, then re-run`;
  }
  const newestReady = deployments
    .filter((d) => d.state === "READY")
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (newestReady && newestReady.uid !== servingId) {
    return `production serves ${servingId}, not the newest built production deployment (${newestReady.uid}): it looks rolled back. Promote the deployment you want first, then re-run`;
  }
  return null;
}

/**
 * Rebuilds production from the deployment serving it now (same commit), so the
 * new variables reach the server and the inlined `NEXT_PUBLIC_*` values.
 * Not retried: a retry after a lost response would start a second build.
 */
export async function redeployProduction(
  get: VercelClient,
  name: string,
  fromDeploymentId: string
): Promise<string> {
  const body = await get(`/v13/deployments`, {
    method: "POST",
    json: { name, deploymentId: fromDeploymentId, target: "production" },
    retries: 0,
  });
  return deploymentSchema.parse(body).id;
}

/**
 * Cancels a deployment that hasn't finished. Used when a newer production
 * deployment went live first: ours rebuilds an older commit and, left to
 * finish, would be promoted over it.
 */
export async function cancelDeployment(get: VercelClient, deploymentId: string): Promise<void> {
  await get(`/v12/deployments/${deploymentId}/cancel`, { method: "PATCH", retries: 0 });
}

export type LiveWait = { live: true; servingId: string } | { live: false; reason: string };

/**
 * Waits until production serves a deployment that carries the new variables:
 * `deploymentId` once it is READY and aliased (READY alone isn't live), or any
 * other READY production deployment created at or after `writtenAt` (a merge to
 * `main` that built after the writes and was promoted over ours).
 */
export async function waitUntilLive(
  get: VercelClient,
  projectId: string,
  deploymentId: string,
  opts: {
    writtenAt: number;
    timeoutMs?: number;
    pollMs?: number;
    onState?: (state: string) => void;
  }
): Promise<LiveWait> {
  const { writtenAt, timeoutMs = 30 * 60_000, pollMs = 10_000, onState } = opts;
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const d = deploymentSchema.parse(await get(`/v13/deployments/${deploymentId}`));
    const state = d.readyState ?? "UNKNOWN";
    if (state !== last) onState?.(state);
    last = state;
    const { deploymentId: serving } = await currentProduction(get, projectId);
    if (serving === deploymentId && state === "READY") return { live: true, servingId: serving };
    if (serving && serving !== deploymentId) {
      const s = deploymentSchema.parse(await get(`/v13/deployments/${serving}`));
      if (s.readyState === "READY" && (s.createdAt ?? 0) >= writtenAt) {
        return { live: true, servingId: serving };
      }
    }
    if (state === "ERROR" || state === "CANCELED") {
      return { live: false, reason: `the deployment ended ${state}` };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return { live: false, reason: `not live after ${Math.round(timeoutMs / 60_000)} minutes` };
}
