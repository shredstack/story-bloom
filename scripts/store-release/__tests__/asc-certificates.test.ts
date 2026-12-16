import { describe, expect, it } from "vitest";
import type { AppleClient } from "../../store-sync/apple";
import { HttpError } from "../../store-sync/http";
import {
  API_CREATED_NAME,
  mintedAt,
  revokeApiCreatedDevelopmentCertificates,
  staleApiCreatedDevelopmentCertificates,
  type AscCertificate,
} from "../asc-certificates";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

/** A certificate minted `ageMs` before NOW: Apple Development certificates expire a year after minting. */
function cert(
  id: string,
  certificateType: string,
  displayName: string,
  ageMs = 24 * HOUR
): AscCertificate {
  const expires = new Date(NOW.getTime() - ageMs);
  expires.setUTCFullYear(expires.getUTCFullYear() + 1);
  return {
    id,
    attributes: { certificateType, displayName, expirationDate: expires.toISOString() },
  };
}

// The account on 2026-12-09: ten CI certificates and one person's own.
const ACCOUNT = [
  ...Array.from({ length: 10 }, (_, i) => cert(`ci${i}`, "DEVELOPMENT", API_CREATED_NAME)),
  cert("sarah", "DEVELOPMENT", "Sarah Dorich"),
];

const NEXT_PAGE = "https://api.appstoreconnect.apple.com/v1/certificates?cursor=abc";

function fakeAsc(
  certificates: AscCertificate[],
  opts: { pageSize?: number; deleteStatus?: (id: string) => number } = {}
) {
  const calls: { path: string; method: string }[] = [];
  const pageSize = opts.pageSize ?? certificates.length;
  const asc: AppleClient = async (path, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ path, method });
    if (method === "DELETE") {
      const id = path.split("/").at(-1) ?? "";
      const status = opts.deleteStatus?.(id) ?? 204;
      if (status >= 400) throw new HttpError(method, `https://x${path}`, status, "{}");
      return null;
    }
    const first = path !== NEXT_PAGE;
    const data = first ? certificates.slice(0, pageSize) : certificates.slice(pageSize);
    return { data, links: first && pageSize < certificates.length ? { next: NEXT_PAGE } : {} };
  };
  return { asc, calls };
}

const deletes = (calls: { path: string; method: string }[]) =>
  calls.filter((c) => c.method === "DELETE").map((c) => c.path.replace("/v1/certificates/", ""));

describe("mintedAt", () => {
  it("is a year before the expiry", () => {
    expect(mintedAt(cert("a", "DEVELOPMENT", API_CREATED_NAME, 3 * HOUR))).toEqual(
      new Date(NOW.getTime() - 3 * HOUR)
    );
  });
});

describe("staleApiCreatedDevelopmentCertificates", () => {
  it("picks only development certificates an API key minted", () => {
    const picked = staleApiCreatedDevelopmentCertificates(
      [
        ...ACCOUNT,
        cert("dist", "DISTRIBUTION", API_CREATED_NAME),
        cert("legacy", "IOS_DEVELOPMENT", API_CREATED_NAME),
      ],
      NOW
    );
    expect(picked.map((c) => c.id)).toEqual([...ACCOUNT.slice(0, 10).map((c) => c.id), "legacy"]);
  });

  it("leaves a certificate minted in the last two hours: a build may be signing with it", () => {
    const picked = staleApiCreatedDevelopmentCertificates(
      [
        cert("fresh", "DEVELOPMENT", API_CREATED_NAME, HOUR),
        cert("edge", "DEVELOPMENT", API_CREATED_NAME, 2 * HOUR),
      ],
      NOW
    );
    expect(picked.map((c) => c.id)).toEqual(["edge"]);
  });
});

describe("revokeApiCreatedDevelopmentCertificates", () => {
  it("revokes every stale CI certificate and leaves a person's own", async () => {
    const { asc, calls } = fakeAsc(ACCOUNT);
    expect(await revokeApiCreatedDevelopmentCertificates(asc, { dryRun: false, now: NOW })).toBe(
      10
    );
    expect(deletes(calls)).toHaveLength(10);
    expect(deletes(calls)).not.toContain("sarah");
    expect(calls[0]?.path).toMatch(/^\/v1\/certificates\?filter\[certificateType\]=/);
    expect(calls[0]?.path).toContain("expirationDate");
  });

  it("follows Apple's next page", async () => {
    const { asc, calls } = fakeAsc(ACCOUNT, { pageSize: 4 });
    expect(await revokeApiCreatedDevelopmentCertificates(asc, { dryRun: false, now: NOW })).toBe(
      10
    );
    expect(calls.filter((c) => c.method === "GET").map((c) => c.path)).toHaveLength(2);
    expect(deletes(calls)).toHaveLength(10);
  });

  it("counts a certificate that is already gone (404) as revoked", async () => {
    const { asc, calls } = fakeAsc(ACCOUNT, { deleteStatus: (id) => (id === "ci3" ? 404 : 204) });
    expect(await revokeApiCreatedDevelopmentCertificates(asc, { dryRun: false, now: NOW })).toBe(
      10
    );
    expect(deletes(calls)).toHaveLength(10);
  });

  it("stops on any other revoke failure", async () => {
    const { asc, calls } = fakeAsc(ACCOUNT, { deleteStatus: (id) => (id === "ci3" ? 403 : 204) });
    await expect(
      revokeApiCreatedDevelopmentCertificates(asc, { dryRun: false, now: NOW })
    ).rejects.toThrow(/403/);
    expect(deletes(calls)).toEqual(["ci0", "ci1", "ci2", "ci3"]);
  });

  it("fails rather than revoking nothing when Apple leaves out the expiry", async () => {
    const asc: AppleClient = async () => ({
      data: [
        {
          id: "ci0",
          attributes: { certificateType: "DEVELOPMENT", displayName: API_CREATED_NAME },
        },
      ],
    });
    await expect(
      revokeApiCreatedDevelopmentCertificates(asc, { dryRun: false, now: NOW })
    ).rejects.toThrow();
  });

  it("dry run counts and revokes nothing", async () => {
    const { asc, calls } = fakeAsc(ACCOUNT);
    expect(await revokeApiCreatedDevelopmentCertificates(asc, { dryRun: true, now: NOW })).toBe(10);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
});
