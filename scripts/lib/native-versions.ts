/**
 * Where the native app versions live and how to read them. Shared by
 * `npm run native:version` (which bumps them) and the store-release scripts
 * (which check a build against them), so the regexes exist once.
 */
import { readFileSync } from "node:fs";

export const PBXPROJ = "ios/App/App.xcodeproj/project.pbxproj";
export const GRADLE = "android/app/build.gradle";

export type NativeVersions = {
  iosBuild: number;
  iosMarketing: string;
  androidCode: number;
  androidName: string;
};

/** Parse the version pair out of the two files' contents. Throws when the iOS build configs disagree. */
export function readVersions(pbxproj: string, gradle: string): NativeVersions {
  const builds = new Set(
    [...pbxproj.matchAll(/CURRENT_PROJECT_VERSION = (\d+);/g)].map((m) => m[1])
  );
  const markets = new Set([...pbxproj.matchAll(/MARKETING_VERSION = ([\d.]+);/g)].map((m) => m[1]));
  if (builds.size !== 1 || markets.size !== 1) {
    throw new Error(
      `${PBXPROJ}: build configs disagree (CURRENT_PROJECT_VERSION ${[...builds].join("/")}, ` +
        `MARKETING_VERSION ${[...markets].join("/")}). Align them in Xcode before bumping.`
    );
  }
  const code = gradle.match(/^\s*versionCode (\d+)/m)?.[1];
  const name = gradle.match(/^\s*versionName "([\d.]+)"/m)?.[1];
  const [iosBuild] = builds;
  const [iosMarketing] = markets;
  if (!code || !name || !iosBuild || !iosMarketing)
    throw new Error("Could not read native versions.");
  return { iosBuild: Number(iosBuild), iosMarketing, androidCode: Number(code), androidName: name };
}

/** The versions in the working tree (run from the repo root). */
export function readVersionsFromDisk(): NativeVersions {
  return readVersions(readFileSync(PBXPROJ, "utf8"), readFileSync(GRADLE, "utf8"));
}
