import { describe, expect, it } from "vitest";
import { mapLimit, retryDelayMs } from "../http";
import { currentPrices, pricedTerritoriesFrom } from "../apple";
import { marketRegionalConfigs, moneyToNumber, toMoney } from "../google";

describe("retryDelayMs", () => {
  it("honours Retry-After in seconds", () => {
    expect(retryDelayMs(0, "7", "")).toBe(7000);
  });
  it("falls back to RevenueCat's backoff_ms", () => {
    expect(retryDelayMs(0, null, '{"type":"rate_limit_error","backoff_ms":2500}')).toBe(2500);
  });
  it("backs off exponentially, capped at a minute", () => {
    expect(retryDelayMs(2, null, "")).toBe(4000);
    expect(retryDelayMs(10, null, "")).toBe(60_000);
  });
});

describe("mapLimit", () => {
  it("keeps input order and never exceeds the cap", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 3, 2, 4], 2, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, n));
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 30, 20, 40]);
    expect(peak).toBe(2);
  });
});

describe("currentPrices (Apple)", () => {
  const price = (territory: string, point: string, startDate: string | null) => ({
    id: `${territory}-${point}`,
    attributes: { startDate, planType: "UPFRONT" },
    relationships: {
      territory: { data: { type: "territories", id: territory } },
      subscriptionPricePoint: { data: { type: "subscriptionPricePoints", id: point } },
    },
  });
  const points = new Map([
    ["a", 2.99],
    ["b", 3.99],
  ]);

  it("takes the latest price that has started, ignoring scheduled ones", () => {
    const prices = [price("USA", "a", null), price("USA", "b", "2099-01-01")];
    expect(currentPrices(prices, points, "2026-10-20").get("USA")).toBe(2.99);
    const started = [price("USA", "a", null), price("USA", "b", "2026-10-01")];
    expect(currentPrices(started, points, "2026-10-20").get("USA")).toBe(3.99);
  });

  it("counts a territory as priced once a price has started, and only upfront ones", () => {
    const intro = {
      ...price("JPN", "a", null),
      attributes: { startDate: null, planType: "FREE_TRIAL" },
    };
    const prices = [
      price("USA", "a", null),
      price("GBR", "b", "2099-01-01"),
      price("CAN", "a", "2026-01-01"),
      intro,
    ];
    expect(pricedTerritoriesFrom(prices, "2026-10-20")).toEqual(["CAN", "USA"]);
  });
});

describe("Play money", () => {
  it("round-trips a price without float drift", () => {
    expect(toMoney(19.99, "USD")).toEqual({ currencyCode: "USD", units: "19", nanos: 990_000_000 });
    expect(moneyToNumber(toMoney(1299.99, "CAD"))).toBe(1299.99);
  });
});

describe("marketRegionalConfigs (Play)", () => {
  const prices = { usd: 199 };

  it("prices a new base plan in the US only, exactly", () => {
    expect(marketRegionalConfigs([], prices, true)).toEqual([
      { regionCode: "US", newSubscriberAvailability: true, price: toMoney(199, "USD") },
    ]);
  });

  it("closes every other region to new subscribers without deleting it", () => {
    const existing = [
      { regionCode: "US", newSubscriberAvailability: true, price: toMoney(199.99, "USD") },
      { regionCode: "KR", newSubscriberAvailability: true, price: toMoney(280000, "KRW") },
    ];
    const out = marketRegionalConfigs(existing, prices, true);
    expect(out.find((r) => r.regionCode === "US")?.price).toEqual(toMoney(199, "USD"));
    expect(out.find((r) => r.regionCode === "KR")).toEqual({
      regionCode: "KR",
      newSubscriberAvailability: false,
      price: toMoney(280000, "KRW"),
    });
  });

  it("keeps a market's live price when the plan isn't changing prices", () => {
    const existing = [
      { regionCode: "US", newSubscriberAvailability: false, price: toMoney(1, "USD") },
    ];
    const us = marketRegionalConfigs(existing, prices, false).find((r) => r.regionCode === "US");
    expect(us).toEqual({
      regionCode: "US",
      newSubscriberAvailability: true,
      price: toMoney(1, "USD"),
    });
  });
});
