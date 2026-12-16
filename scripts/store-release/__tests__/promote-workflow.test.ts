import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  MissingCredentials,
  PLAY_PRODUCTION_SA_PATH,
  playProductionTokenSource,
} from "../../store-sync/credentials";

/**
 * The gate in front of Play production. GitHub Free has no required reviewers,
 * so the promote workflow's own shape is the gate: only a job that has already
 * checked the branch, the confirmation and the people may mint a Google token,
 * and the production credential exists in that job alone. These assertions
 * hold that shape, and keep every other identity away from production.
 */
const ROOT = join(__dirname, "../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const PROMOTE_FILE = "promote_play_production.yml";
const promote = read(`.github/workflows/${PROMOTE_FILE}`);

/** A workflow's top level (everything before `jobs:`) and its jobs by name. */
function parts(text: string): { top: string; jobs: Map<string, string> } {
  const jobsAt = text.search(/^jobs:\s*$/m);
  const jobs = new Map<string, string>();
  for (const job of text
    .slice(jobsAt)
    .split(/^(?= {2}[A-Za-z_][\w-]*:\s*$)/m)
    .slice(1)) {
    const name = job.trim().split(":")[0] ?? "";
    jobs.set(name, job);
  }
  return { top: text.slice(0, jobsAt), jobs };
}

const { top, jobs } = parts(promote);
const promoteJob = jobs.get("promote") ?? "";
const authorizeJob = jobs.get("authorize") ?? "";
/** Each step of a job, from its `- name:` / `- uses:` / `- id:` line. */
const stepsOf = (job: string) => job.split(/^(?= {6}- )/m).slice(1);

describe("promote_play_production.yml", () => {
  it("is started by hand only", () => {
    const afterOn = top.slice(top.search(/^on:\s*$/m)).replace(/^on:\s*\n/, "");
    const on = afterOn.split(/^\S/m)[0] ?? "";
    const triggers = [...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
    expect(triggers).toEqual(["workflow_dispatch"]);
  });

  it("lets only the promote job mint a Google token, after authorize", () => {
    expect(top).not.toMatch(/id-token/);
    expect([...jobs.keys()].sort()).toEqual(["authorize", "promote"]);
    expect(authorizeJob).not.toMatch(/id-token/);
    expect(promoteJob).toMatch(/^\s+id-token:\s*write\b/m);
    expect(promoteJob).toMatch(/^\s+needs:\s*authorize\s*$/m);
  });

  // `if: always()` / `!cancelled()` would run promote after authorize failed;
  // `continue-on-error` on a check step would let the job past it.
  it("never runs promote, or past a check, when a check failed", () => {
    expect(promoteJob).not.toMatch(/always\(\)|cancelled\(\)|failure\(\)/);
    expect(promote).not.toMatch(/continue-on-error/);
  });

  it("checks the branch, the confirmation and both people in authorize", () => {
    expect(authorizeJob).toMatch(/REF: \$\{\{ github\.ref \}\}/);
    expect(authorizeJob).toMatch(/"\$REF" != "refs\/heads\/main"/);
    expect(authorizeJob).toMatch(/"\$CONFIRM" != "promote-play-production"/);
    expect(authorizeJob).toMatch(/ACTOR: \$\{\{ github\.actor \}\}/);
    expect(authorizeJob).toMatch(/TRIGGERING_ACTOR: \$\{\{ github\.triggering_actor \}\}/);
  });

  // "Re-run failed jobs" skips a job that already passed, so promote re-checks
  // the person, before any other step can use the token permission.
  it("re-checks whoever started the attempt as promote's first step", () => {
    const [first] = stepsOf(promoteJob);
    expect(first).toMatch(/github\.triggering_actor/);
    expect(first).toMatch(/\$PROMOTERS/);
    expect(first).not.toMatch(/uses:/);
  });

  it("hands the script the production credential, never another key set's", () => {
    expect(promoteJob).toMatch(new RegExp(`^\\s+${PLAY_PRODUCTION_SA_PATH}:`, "m"));
    expect(promote).not.toMatch(/PLAY_RELEASE_SA_|GOOGLE_PLAY_SA_|GOOGLE_PLAY_READ_SA_/);
  });

  it("queues behind release_native.yml rather than racing its Play edits", () => {
    const group = (text: string) => /^concurrency:\s*\n\s+group:\s*(\S+)/m.exec(text)?.[1];
    expect(group(promote)).toBeDefined();
    expect(group(promote)).toBe(group(read(".github/workflows/release_native.yml")));
  });
});

describe("Play production stays with the promote workflow", () => {
  // Any mention counts (an env key, `>> $GITHUB_ENV`, an inline assignment, a
  // composite action), so no other workflow or action can hand it to a script.
  it("is named by no workflow or action but the promote workflow", () => {
    const github = join(ROOT, ".github");
    const files = readdirSync(github, { recursive: true, encoding: "utf8" }).filter((f) =>
      /\.ya?ml$/.test(f)
    );
    const naming = files.filter((f) =>
      readFileSync(join(github, f), "utf8").includes(PLAY_PRODUCTION_SA_PATH)
    );
    expect(naming).toEqual([join("workflows", PROMOTE_FILE)]);
  });

  it("the production token source never falls back to another key", () => {
    vi.stubEnv(PLAY_PRODUCTION_SA_PATH, "");
    vi.stubEnv("GOOGLE_PLAY_SA_PATH", "/tmp/catalog.json");
    vi.stubEnv("PLAY_RELEASE_SA_PATH", "/tmp/release.json");
    vi.stubEnv("GOOGLE_PLAY_READ_SA_PATH", "/tmp/read.json");
    try {
      expect(() => playProductionTokenSource()).toThrow(MissingCredentials);
      expect(() => playProductionTokenSource()).toThrow(PLAY_PRODUCTION_SA_PATH);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("the production command never falls back to the catalog or release keys", () => {
    const cli = read("scripts/store-release/play-promote.ts");
    expect(cli).not.toMatch(/releaseKeySet/);
    const tokenSets = [...cli.matchAll(/googleTokenSource\(([^)]*)\)/g)].map((m) => m[1]);
    expect(tokenSets).toEqual(['"read"']);
  });

  // The runbook makes each identity with one shell function whose 4th argument
  // is the workflow file, so check the template and the call for this one.
  it("the runbook's Google condition admits only this workflow on main", () => {
    const runbook = read("docs/runbooks/app-store-launch-setup.md");
    expect(runbook).toContain(
      "assertion.workflow_ref == 'shredstack/story-bloom/.github/workflows/$4@refs/heads/main'"
    );
    expect(runbook).toMatch(
      new RegExp(`^make_identity storybloom-play-production\\s.*\\s${PROMOTE_FILE.replace(".", "\\.")}$`, "m")
    );
  });
});
