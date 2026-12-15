import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MissingCredentials,
  appleTokenSource,
  googleTokenSource,
  keySetConfigured,
  releaseKeySet,
} from "../credentials";

const ALL = [
  "ASC_RELEASE_KEY_ID",
  "ASC_RELEASE_ISSUER_ID",
  "ASC_RELEASE_PRIVATE_KEY",
  "ASC_RELEASE_PRIVATE_KEY_PATH",
  "PLAY_RELEASE_SA_JSON",
  "PLAY_RELEASE_SA_PATH",
  "ASC_KEY_ID",
  "GOOGLE_PLAY_SA_PATH",
  "GOOGLE_PLAY_SA_JSON",
];

function clear() {
  for (const name of ALL) vi.stubEnv(name, "");
}

afterEach(() => vi.unstubAllEnvs());

describe("the release key set", () => {
  it("falls back to the write set when no release variable is set", () => {
    clear();
    expect(releaseKeySet("google")).toBe("write");
    expect(releaseKeySet("apple")).toBe("write");
  });

  it("uses the release set per store as soon as any of its variables is set", () => {
    clear();
    vi.stubEnv("PLAY_RELEASE_SA_PATH", "/tmp/play.json");
    expect(releaseKeySet("google")).toBe("release");
    expect(releaseKeySet("apple")).toBe("write");
    expect(keySetConfigured("release", "google")).toBe(true);
  });

  it("names the release variables when a half-set release key is used", () => {
    clear();
    vi.stubEnv("ASC_RELEASE_KEY_ID", "ABC123");
    expect(releaseKeySet("apple")).toBe("release");
    const err = (() => {
      try {
        appleTokenSource("release");
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(MissingCredentials);
    expect((err as MissingCredentials).names).toEqual([
      "ASC_RELEASE_ISSUER_ID",
      "ASC_RELEASE_PRIVATE_KEY_PATH or ASC_RELEASE_PRIVATE_KEY",
    ]);
  });

  it("reads the Play release key from its JSON variable", () => {
    clear();
    vi.stubEnv(
      "PLAY_RELEASE_SA_JSON",
      JSON.stringify({ type: "service_account", client_email: "a@b", private_key: "k" })
    );
    expect(typeof googleTokenSource("release")).toBe("function");
  });
});
