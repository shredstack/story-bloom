/**
 * bundletool, pinned by version and SHA-256: the one way the release scripts
 * read an `.aab`'s versionCode (its manifest is protobuf, not XML). The jar is
 * downloaded once into `node_modules/.cache/bundletool/` and re-verified on
 * every use; a hash mismatch deletes it and stops.
 *
 * To move the pin: download the new `bundletool-all-<v>.jar` from
 * https://github.com/google/bundletool/releases, `shasum -a 256` it, and update both
 * constants together.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { request } from "../store-sync/http";

export const BUNDLETOOL_VERSION = "1.18.3";
export const BUNDLETOOL_SHA256 = "a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29";

const CACHE_DIR = "node_modules/.cache/bundletool";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The pinned jar's path, downloading it first when absent. Throws on a hash mismatch. */
export async function ensureBundletool(): Promise<string> {
  const jar = join(CACHE_DIR, `bundletool-all-${BUNDLETOOL_VERSION}.jar`);
  if (!existsSync(jar)) {
    const url = `https://github.com/google/bundletool/releases/download/${BUNDLETOOL_VERSION}/bundletool-all-${BUNDLETOOL_VERSION}.jar`;
    const res = await request(url, { timeoutMs: 5 * 60_000 });
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(jar, new Uint8Array(await res.arrayBuffer()));
  }
  const actual = sha256(readFileSync(jar));
  if (actual !== BUNDLETOOL_SHA256) {
    rmSync(jar, { force: true });
    throw new Error(
      `bundletool ${BUNDLETOOL_VERSION} hash mismatch (got ${actual}); deleted the download`
    );
  }
  return jar;
}

/** The versionCode in the bundle's own manifest, as Play will read it. */
export async function readAabVersionCode(aabPath: string): Promise<number> {
  const jar = await ensureBundletool();
  const out = execFileSync(
    "java",
    [
      "-jar",
      jar,
      "dump",
      "manifest",
      `--bundle=${aabPath}`,
      "--xpath=/manifest/@android:versionCode",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  ).trim();
  const code = Number(out);
  if (!/^\d+$/.test(out) || !Number.isSafeInteger(code)) {
    throw new Error(`bundletool printed no versionCode for ${aabPath} (got "${out.slice(0, 80)}")`);
  }
  return code;
}
