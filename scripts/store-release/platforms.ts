/**
 * Which native apps a store-release command acts on: what `--platform` asks
 * for, narrowed to the apps the catalog sells through (spec Phase 7: iOS-first,
 * Google Play off until `googlePlay: true`). Pure, so it's unit-tested.
 */
import {
  GOOGLE_PLAY_OFF,
  STORE_CATALOG,
  nativePlatforms,
  type NativePlatform,
  type StoreCatalog,
} from "../../lib/billing/store-catalog";

export type Platform = NativePlatform;

export interface PlatformSelection {
  /** Asked for and on: act on these. */
  platforms: Platform[];
  /** Asked for but off in the catalog: skip each, saying why. */
  off: { platform: Platform; reason: string }[];
}

/** `--platform android|ios|both` (default both). */
export function selectPlatforms(
  value: string,
  catalog: Pick<StoreCatalog, "googlePlay"> = STORE_CATALOG
): PlatformSelection {
  let asked: Platform[];
  if (value === "both") asked = ["android", "ios"];
  else if (value === "android" || value === "ios") asked = [value];
  else throw new Error(`--platform must be android, ios or both (got "${value}")`);
  const on = nativePlatforms(catalog);
  return {
    platforms: asked.filter((p) => on.includes(p)),
    off: asked.filter((p) => !on.includes(p)).map((platform) => ({ platform, reason: GOOGLE_PLAY_OFF })),
  };
}

/**
 * Stop a command that only talks to Google Play while Play is off: it would
 * fail anyway (no Play app, no keys), and less clearly.
 */
export function assertGooglePlayOn(
  command: string,
  catalog: Pick<StoreCatalog, "googlePlay"> = STORE_CATALOG
): void {
  if (!catalog.googlePlay) throw new Error(`${command}: ${GOOGLE_PLAY_OFF}. Nothing was sent to Play.`);
}
