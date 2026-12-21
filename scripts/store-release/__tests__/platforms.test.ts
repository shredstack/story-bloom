import { describe, expect, it } from "vitest";
import { STORE_CATALOG } from "../../../lib/billing/store-catalog";
import { assertGooglePlayOn, selectPlatforms } from "../platforms";

const playOn = { googlePlay: true };
const playOff = { googlePlay: false };

describe("selectPlatforms", () => {
  it("acts on what was asked when Google Play is on", () => {
    expect(selectPlatforms("both", playOn)).toEqual({ platforms: ["android", "ios"], off: [] });
    expect(selectPlatforms("android", playOn)).toEqual({ platforms: ["android"], off: [] });
    expect(selectPlatforms("ios", playOn)).toEqual({ platforms: ["ios"], off: [] });
  });

  it("skips Android, saying why, while Google Play is off (the iOS-first launch)", () => {
    const both = selectPlatforms("both", playOff);
    expect(both.platforms).toEqual(["ios"]);
    expect(both.off).toEqual([{ platform: "android", reason: expect.stringContaining("googlePlay: false") }]);
    expect(selectPlatforms("android", playOff).platforms).toEqual([]);
    expect(selectPlatforms("ios", playOff)).toEqual({ platforms: ["ios"], off: [] });
  });

  it("rejects an unknown platform", () => {
    expect(() => selectPlatforms("watch", playOn)).toThrow(/--platform must be/);
  });

  it("follows the live catalog by default", () => {
    expect(selectPlatforms("both").platforms.includes("android")).toBe(STORE_CATALOG.googlePlay);
  });
});

describe("assertGooglePlayOn", () => {
  it("stops a Play-only command while Play is off, and lets it run once on", () => {
    expect(() => assertGooglePlayOn("store:release:android", playOff)).toThrow(
      /store:release:android: Google Play is off.*Nothing was sent to Play/
    );
    expect(() => assertGooglePlayOn("store:release:android", playOn)).not.toThrow();
  });
});
