import { describe, expect, it } from "vitest";
import { liveIntroOffers } from "../apple";
import { normalizeOffer, trialOfferBody } from "../google";
import { playDurationAsTrial, playTrialOfferId } from "../model";

describe("Apple introductory offers", () => {
  const offer = (id: string, endDate: string | null, territory: string | null = "USA") => ({
    id,
    attributes: { startDate: null, endDate, duration: "ONE_WEEK", offerMode: "FREE_TRIAL" },
    relationships: { territory: { data: territory ? { type: "territories", id: territory } : null } },
  });

  it("keeps running and scheduled offers, drops ended ones", () => {
    const live = liveIntroOffers(
      [offer("a", null), offer("b", "2026-12-31"), offer("c", "2026-01-01"), offer("d", null, null)],
      "2026-12-17"
    );
    expect(live.map((o) => o.id)).toEqual(["a", "b"]);
    expect(live[0]).toEqual({
      id: "a",
      territory: "USA",
      offerMode: "FREE_TRIAL",
      duration: "ONE_WEEK",
      startDate: null,
    });
  });
});

describe("Play trial offers", () => {
  it("names offers by length, lower-case as Play requires", () => {
    expect(playTrialOfferId("P3D")).toBe("free-trial-3d");
    expect(playTrialOfferId("P1W")).toBe("free-trial-7d");
    expect(playTrialOfferId("P2W")).toBe("free-trial-14d");
    expect(playTrialOfferId("P1M")).toBe("free-trial-1m");
  });

  it("reads Play's durations back as catalog trials, weeks or days", () => {
    expect(playDurationAsTrial("P7D")).toBe("P1W");
    expect(playDurationAsTrial("P1W")).toBe("P1W");
    expect(playDurationAsTrial("P14D")).toBe("P2W");
    expect(playDurationAsTrial("P5D")).toBeNull();
    expect(playDurationAsTrial(null)).toBeNull();
  });

  it("builds a one-period free offer in every market, for first-time subscribers in the app", () => {
    expect(
      trialOfferBody("com.shredstack.storybloom", {
        kind: "google.offer.create",
        productId: "storybloom_premium_monthly",
        basePlanId: "monthly",
        offerId: "free-trial-7d",
        trial: "P1W",
      })
    ).toEqual({
      packageName: "com.shredstack.storybloom",
      productId: "storybloom_premium_monthly",
      basePlanId: "monthly",
      offerId: "free-trial-7d",
      phases: [{ recurrenceCount: 1, duration: "P7D", regionalConfigs: [{ regionCode: "US", free: {} }] }],
      targeting: { acquisitionRule: { scope: { anySubscriptionInApp: {} } } },
      regionalConfigs: [{ regionCode: "US", newSubscriberAvailability: true }],
    });
  });

  it("reads a free first phase as a trial, and anything else as not one", () => {
    const free = normalizeOffer({
      offerId: "free-trial-7d",
      state: "ACTIVE",
      phases: [{ recurrenceCount: 1, duration: "P7D", regionalConfigs: [{ regionCode: "US", free: {} }] }],
    });
    expect(free).toEqual({ offerId: "free-trial-7d", state: "ACTIVE", freePhase: "P7D" });

    const discount = normalizeOffer({
      offerId: "winback",
      state: "ACTIVE",
      phases: [{ recurrenceCount: 3, duration: "P1M", regionalConfigs: [{ regionCode: "US" }] }],
    });
    expect(discount.freePhase).toBeNull();
    expect(normalizeOffer({ offerId: "bare" })).toEqual({
      offerId: "bare",
      state: "STATE_UNSPECIFIED",
      freePhase: null,
    });
  });
});
