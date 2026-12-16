/**
 * The development certificates CI leaves behind. Each iOS archive on a fresh
 * runner signs with cloud-managed signing, and Xcode mints a new "Apple
 * Development" certificate for the API key every time (Apple names it
 * "Created via API"), because the runner has no private key for the last one.
 * Apple caps a team's development certificates, so after ten runs the archive
 * fails with "Your account has reached the maximum number of certificates".
 *
 * "Created via API" marks a certificate minted with any App Store Connect API
 * key on the team, not only CI's. So only those at least `MIN_AGE_MS` old are
 * revoked: a build that some other tool is signing right now keeps the
 * certificate it just minted. A person's own development certificate (named
 * after them) and every distribution certificate are never touched. The
 * archive is re-signed for distribution on export, so a revoked development
 * certificate breaks no build, TestFlight install or App Store release.
 */
import { z } from "zod";
import { allPages, type AppleClient } from "../store-sync/apple";
import { HttpError } from "../store-sync/http";

/** The name Apple gives a certificate minted through an App Store Connect API key. */
export const API_CREATED_NAME = "Created via API";
const DEVELOPMENT_TYPES = ["DEVELOPMENT", "IOS_DEVELOPMENT"] as const;
/** Longer than any archive-and-export; younger certificates may be signing a build now. */
export const MIN_AGE_MS = 2 * 60 * 60 * 1000;

const certificateSchema = z.object({
  id: z.string(),
  attributes: z
    .object({
      certificateType: z.string(),
      displayName: z.string().optional(),
      // Required: without it the age guard can't run, and the step must fail
      // loudly rather than silently revoke nothing and let the cap fill again.
      expirationDate: z.string().refine((s) => Number.isFinite(Date.parse(s)), "not a date"),
    })
    .passthrough(),
});
export type AscCertificate = z.infer<typeof certificateSchema>;

/**
 * When Apple minted the certificate. Apple Development certificates are valid
 * for one year, and the API exposes only the expiry, so this is that minus a year.
 */
export function mintedAt(cert: AscCertificate): Date {
  const minted = new Date(cert.attributes.expirationDate);
  minted.setUTCFullYear(minted.getUTCFullYear() - 1);
  return minted;
}

/** The development certificates an API key minted, old enough that no build is using them. */
export function staleApiCreatedDevelopmentCertificates(
  certificates: readonly AscCertificate[],
  now: Date
): AscCertificate[] {
  return certificates.filter(
    (c) =>
      DEVELOPMENT_TYPES.some((t) => t === c.attributes.certificateType) &&
      c.attributes.displayName === API_CREATED_NAME &&
      now.getTime() - mintedAt(c).getTime() >= MIN_AGE_MS
  );
}

export async function listDevelopmentCertificates(asc: AppleClient): Promise<AscCertificate[]> {
  const query = [
    `filter[certificateType]=${DEVELOPMENT_TYPES.join(",")}`,
    "fields[certificates]=certificateType,displayName,expirationDate",
    "limit=200",
  ].join("&");
  return allPages(asc, `/v1/certificates?${query}`, certificateSchema);
}

/** Revoke one certificate. A 404 means it is already gone (a retried DELETE that had landed). */
async function revokeCertificate(asc: AppleClient, id: string): Promise<void> {
  try {
    await asc(`/v1/certificates/${id}`, { method: "DELETE", retries: 1 });
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 404)) throw err;
  }
}

/**
 * Revoke every stale development certificate an API key minted. Returns how
 * many there were. One at a time: there are at most ten, and a failure stops
 * the run on Apple's error rather than hiding it among parallel ones.
 */
export async function revokeApiCreatedDevelopmentCertificates(
  asc: AppleClient,
  opts: { dryRun: boolean; now: Date }
): Promise<number> {
  const stale = staleApiCreatedDevelopmentCertificates(
    await listDevelopmentCertificates(asc),
    opts.now
  );
  if (opts.dryRun) return stale.length;
  for (const cert of stale) await revokeCertificate(asc, cert.id);
  return stale.length;
}
