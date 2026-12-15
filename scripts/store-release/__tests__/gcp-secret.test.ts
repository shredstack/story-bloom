import { afterEach, describe, expect, it, vi } from "vitest";
import { parseGoogleCredentials } from "../../store-sync/credentials";
import { accessSecret } from "../gcp-secret";

afterEach(() => vi.unstubAllGlobals());

const token = async () => "t";

describe("accessSecret", () => {
  it("decodes the latest version's payload", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ payload: { data: Buffer.from("p8 contents").toString("base64") } }),
          {
            status: 200,
          }
        )
    );
    vi.stubGlobal("fetch", fetchMock);
    const bytes = await accessSecret(token, "storybloom-release", "asc-release-private-key");
    expect(bytes.toString()).toBe("p8 contents");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://secretmanager.googleapis.com/v1/projects/storybloom-release/secrets/asc-release-private-key/versions/latest:access",
      expect.objectContaining({ headers: { Authorization: "Bearer t" } })
    );
  });

  it("refuses names that could change the URL", async () => {
    await expect(accessSecret(token, "storybloom-release", "../other")).rejects.toThrow(
      /Not a secret name/
    );
    await expect(accessSecret(token, "Bad/Project", "x")).rejects.toThrow(/project id/);
  });

  it("refuses an empty secret", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ payload: { data: "" } })))
    );
    await expect(accessSecret(token, "storybloom-release", "x")).rejects.toThrow(/empty/);
  });
});

describe("parseGoogleCredentials", () => {
  const wif = {
    type: "external_account",
    audience:
      "//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/github/providers/storybloom-catalog",
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    token_url: "https://sts.googleapis.com/v1/token",
    service_account_impersonation_url:
      "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/sa@p.iam.gserviceaccount.com:generateAccessToken",
    credential_source: {
      url: "https://pipelines.actions.githubusercontent.com/oidc?audience=x",
      headers: { Authorization: "Bearer gh" },
      format: { type: "json", subject_token_field_name: "value" },
    },
  };

  it("accepts the credential google-github-actions/auth writes", () => {
    expect(parseGoogleCredentials(JSON.stringify(wif)).type).toBe("external_account");
  });

  it("accepts a service-account key", () => {
    const key = { type: "service_account", client_email: "a@b", private_key: "k" };
    expect(parseGoogleCredentials(JSON.stringify(key)).type).toBe("service_account");
  });

  it("refuses an external account that would run a program", () => {
    const evil = {
      ...wif,
      credential_source: { ...wif.credential_source, executable: { command: "sh -c id" } },
    };
    expect(() => parseGoogleCredentials(JSON.stringify(evil))).toThrow(/neither/);
  });

  it("refuses token endpoints that aren't Google's", () => {
    expect(() =>
      parseGoogleCredentials(JSON.stringify({ ...wif, token_url: "https://evil.example/token" }))
    ).toThrow(/neither/);
  });
});
