#!/usr/bin/env tsx
/**
 * Bump (or check) the native app versions.
 *
 *   npm run native:version                     # bump iOS + Android build numbers
 *   npm run native:version -- --marketing minor  # …and 1.5 → 1.6 (patch|minor|major)
 *   npm run native:version -- --check           # exit 1 if native code changed vs
 *                                               # base but the build numbers didn't, or
 *                                               # the build numbers moved but the release
 *                                               # notes (store-assets/release-notes/en-US.txt)
 *                                               # didn't change or are invalid
 *   npm run native:version -- --json            # print the current versions, write nothing
 *   npm run native:version -- --dry-run
 *   npm run native:version -- --base origin/main
 *
 * The shells are remote-URL Capacitor apps: a web-only change reaches every
 * installed app with the next Vercel deploy and needs no store build. A change
 * under ios/ or android/, to capacitor.config.ts, or to a native plugin
 * dependency does — and every store upload needs a build number the store has
 * never seen (Play's versionCode strictly increases; App Store Connect rejects
 * a reused CFBundleVersion).
 *
 * Idempotent per branch: if a platform's build number is already above the
 * base ref's, it is left alone, so re-running on a branch never double-bumps.
 *
 * Writes:
 *   ios/App/App.xcodeproj/project.pbxproj   CURRENT_PROJECT_VERSION, MARKETING_VERSION
 *                                           (every build config of the one App target)
 *   android/app/build.gradle                versionCode, versionName
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  GRADLE,
  PBXPROJ,
  readVersions,
  type NativeVersions as Versions,
} from "./lib/native-versions";
import { RELEASE_NOTES_PATH, releaseNotesCheck } from "./store-release/release-notes";

/** Paths whose change means the installed shells need a new store build. */
const NATIVE_PATH = /^(ios\/|android\/|capacitor\.config\.ts$)/;
/**
 * Native-folder paths that are not app code: the bump itself, and the export
 * settings only the store-release workflow reads. Changing only these is not a
 * native change.
 */
const NOT_APP_CODE = new Set([PBXPROJ, GRADLE, "ios/App/ExportOptions.plist"]);
/** package.json dependency lines that carry native code. */
const NATIVE_DEP =
  /"(@capacitor\/|@capacitor-community\/|@capgo\/|@revenuecat\/purchases-capacitor|capacitor-)/;

type Bump = "patch" | "minor" | "major";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}
const has = (flag: string) => process.argv.includes(flag);

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

function bumpMarketing(version: string, kind: Bump): string {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  if (kind === "major") return `${major + 1}.0`;
  if (kind === "minor") return `${major}.${minor + 1}`;
  return `${major}.${minor}.${patch + 1}`;
}

function baseVersions(base: string): Versions | null {
  try {
    return readVersions(git("show", `${base}:${PBXPROJ}`), git("show", `${base}:${GRADLE}`));
  } catch {
    return null;
  }
}

/** Files changed vs base: committed on the branch, plus staged and unstaged edits. */
function changedFilesSince(base: string): string[] {
  try {
    const files = git("diff", "--name-only", `${base}...HEAD`).split("\n");
    files.push(...git("diff", "--name-only", "HEAD").split("\n"));
    files.push(...git("ls-files", "--others", "--exclude-standard").split("\n"));
    return [...new Set(files.filter(Boolean))];
  } catch {
    return [];
  }
}

function nativeChangesSince(base: string, files: readonly string[]): string[] {
  const changed = files.filter((f) => NATIVE_PATH.test(f) && !NOT_APP_CODE.has(f));
  const pkgDiff = (() => {
    try {
      return git("diff", base, "--", "package.json");
    } catch {
      return "";
    }
  })();
  const depLines = pkgDiff.split("\n").filter((l) => /^[+-]\s/.test(l) && NATIVE_DEP.test(l));
  if (depLines.length > 0) changed.push("package.json (native plugin dependency)");
  return changed;
}

function main() {
  const base = arg("--base") ?? "origin/main";
  const marketingArg = arg("--marketing");
  if (marketingArg && !["patch", "minor", "major"].includes(marketingArg)) {
    throw new Error(`--marketing must be patch, minor, or major (got "${marketingArg}")`);
  }
  const marketing = marketingArg as Bump | undefined;
  const dryRun = has("--dry-run");

  const pbxproj = readFileSync(PBXPROJ, "utf8");
  if (has("--json")) {
    // The store-release plan reads this; it must stay one JSON line on stdout.
    console.log(JSON.stringify(readVersions(pbxproj, readFileSync(GRADLE, "utf8"))));
    return;
  }
  const gradle = readFileSync(GRADLE, "utf8");
  const current = readVersions(pbxproj, gradle);
  const onBase = baseVersions(base);
  if (!onBase) console.warn(`(could not read versions at ${base} — run \`git fetch origin main\`)`);

  const iosBumped = onBase !== null && current.iosBuild > onBase.iosBuild;
  const androidBumped = onBase !== null && current.androidCode > onBase.androidCode;

  if (has("--check")) {
    const files = changedFilesSince(base);
    const notesProblems = releaseNotesCheck({
      buildsMoved: iosBumped || androidBumped,
      notesChanged: files.includes(RELEASE_NOTES_PATH),
      text: existsSync(RELEASE_NOTES_PATH) ? readFileSync(RELEASE_NOTES_PATH, "utf8") : null,
    });
    for (const problem of notesProblems) console.error(`Release notes: ${problem}.`);

    const native = nativeChangesSince(base, files);
    if (native.length === 0) {
      console.log("No native changes vs base — no store build needed.");
    } else {
      console.log(`Native changes vs ${base}:\n  ${native.join("\n  ")}`);
      if (!(iosBumped && androidBumped)) {
        console.error(
          "Native code changed but build numbers were not bumped. Run `npm run native:version`."
        );
        process.exit(1);
      }
    }
    if (iosBumped || androidBumped) {
      console.log(
        `Versions bumped: iOS ${current.iosMarketing} (${current.iosBuild}), Android ${current.androidName} (${current.androidCode}).`
      );
    }
    if (notesProblems.length > 0) process.exit(1);
    return;
  }

  const next: Versions = {
    iosBuild: iosBumped ? current.iosBuild : current.iosBuild + 1,
    androidCode: androidBumped ? current.androidCode : current.androidCode + 1,
    iosMarketing: marketing ? bumpMarketing(current.iosMarketing, marketing) : current.iosMarketing,
    androidName: marketing ? bumpMarketing(current.iosMarketing, marketing) : current.androidName,
  };

  if (iosBumped && androidBumped && !marketing) {
    console.log(
      `Already bumped on this branch: iOS ${current.iosMarketing} (${current.iosBuild}), Android ${current.androidName} (${current.androidCode}).`
    );
    return;
  }

  const nextPbx = pbxproj
    .replace(/CURRENT_PROJECT_VERSION = \d+;/g, `CURRENT_PROJECT_VERSION = ${next.iosBuild};`)
    .replace(/MARKETING_VERSION = [\d.]+;/g, `MARKETING_VERSION = ${next.iosMarketing};`);
  const nextGradle = gradle
    .replace(/^(\s*)versionCode \d+/m, `$1versionCode ${next.androidCode}`)
    .replace(/^(\s*)versionName "[\d.]+"/m, `$1versionName "${next.androidName}"`);

  console.log(
    `iOS     ${current.iosMarketing} (${current.iosBuild}) → ${next.iosMarketing} (${next.iosBuild})\n` +
      `Android ${current.androidName} (${current.androidCode}) → ${next.androidName} (${next.androidCode})`
  );
  if (dryRun) {
    console.log("(dry run — nothing written)");
    return;
  }
  writeFileSync(PBXPROJ, nextPbx);
  writeFileSync(GRADLE, nextGradle);
  console.log(
    `Now write what this build changes in ${RELEASE_NOTES_PATH} (≤ 500 characters, "you" voice). ` +
      "Testers see it first, and production users see the same text once the build is promoted, so write it for families. `--check` fails until it changes."
  );
}

main();
