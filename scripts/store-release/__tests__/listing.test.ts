import { describe, expect, it } from "vitest";
import { BRAND } from "../../../lib/brand";
import type { AppleClient } from "../../store-sync/apple";
import {
  LISTING_DIR,
  buildListings,
  descriptionFor,
  listingProblems,
  readStoreListings,
  type ListingSource,
} from "../listing";
import {
  applyAppStoreListing,
  describeAppStoreListing,
  planAppStoreListing,
  planPlayListing,
  writePlayListing,
} from "../listing-stores";
import type { PlayClient } from "../play";

const GROUPS = ["StoryBloom Premium", "StoryBloom Classroom"];

const DESCRIPTION = [
  "StoryBloom writes stories for your reader.",
  "[ios] • Apple Health sync.",
  "[android] • Health Connect sync.",
  "",
  "STORYBLOOM PREMIUM — OPTIONAL PAID SUBSCRIPTION",
  "StoryBloom Premium requires a purchase. StoryBloom Classroom requires a purchase too.",
].join("\n");

function source(overrides: Partial<ListingSource> = {}): ListingSource {
  return {
    description: DESCRIPTION,
    shortDescription: "Picture stories for young readers.",
    promotionalText: "New stories at your reading level.",
    keywords: "reading,stories",
    ...overrides,
  };
}

describe("descriptionFor", () => {
  it("keeps the store's own lines, drops the other's, and strips the tag", () => {
    expect(descriptionFor(DESCRIPTION, "apple")).toContain("• Apple Health sync.");
    expect(descriptionFor(DESCRIPTION, "apple")).not.toContain("Health Connect");
    expect(descriptionFor(DESCRIPTION, "google")).toContain("• Health Connect sync.");
    expect(descriptionFor(DESCRIPTION, "google")).not.toMatch(/\[ios\]|Apple Health/);
  });
});

describe("buildListings", () => {
  it("takes the name and subtitle from BRAND", () => {
    const { apple, google } = buildListings(source());
    expect(apple.name).toBe(BRAND.productName);
    expect(apple.subtitle).toBe(BRAND.tagline);
    expect(google.title).toBe(BRAND.productName);
  });
});

describe("listingProblems", () => {
  it("accepts a valid listing", () => {
    expect(listingProblems(source(), GROUPS)).toEqual([]);
  });

  it("passes the checked-in listing", () => {
    expect(() => readStoreListings(LISTING_DIR)).not.toThrow();
  });

  it("refuses an untagged line that names the other platform", () => {
    const problems = listingProblems(
      source({ description: `${DESCRIPTION}\nSync with Health Connect.` }),
      GROUPS
    );
    expect(problems.join("\n")).toMatch(/App Store description mentions "Health Connect"/);
  });

  it("refuses Play copy that names Apple", () => {
    const problems = listingProblems(
      source({ shortDescription: "Works with Apple Watch" }),
      GROUPS
    );
    expect(problems.join("\n")).toMatch(/short-description.txt mentions "Apple Watch"/);
  });

  it("requires every offered subscription to be named (2.3.2)", () => {
    const problems = listingProblems(
      source({ description: "StoryBloom. StoryBloom Premium requires a purchase." }),
      GROUPS
    );
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/doesn't name "StoryBloom Classroom"/);
  });

  it("requires the paid features to be marked as needing a purchase (2.3.2)", () => {
    const problems = listingProblems(
      source({
        description: "Some features require a subscription: StoryBloom Premium, StoryBloom Classroom.",
      }),
      GROUPS
    );
    expect(problems.join("\n")).toMatch(/never says "requires a purchase"/);
  });

  it("asks nothing of a catalog with no offered subscription", () => {
    expect(listingProblems(source({ description: "StoryBloom helps you read." }), [])).toEqual(
      []
    );
  });

  it("names an unknown platform tag", () => {
    const problems = listingProblems(
      source({ description: `${DESCRIPTION}\n[web] Only on the web.` }),
      GROUPS
    );
    expect(problems.join("\n")).toMatch(/unknown platform tag "\[web\]"/);
  });

  it("checks each store's limits and the keyword format", () => {
    const problems = listingProblems(
      source({ shortDescription: "x".repeat(81), keywords: "reading, stories,,x" }),
      GROUPS
    );
    expect(problems.join("\n")).toMatch(
      /short-description.txt is 81 characters; the store allows 80/
    );
    expect(problems.join("\n")).toMatch(/space beside a comma/);
    expect(problems.join("\n")).toMatch(/empty keyword/);
  });

  it("refuses an empty file, a TODO and the legacy name", () => {
    const problems = listingProblems(
      source({ promotionalText: "", keywords: "kivi", shortDescription: "TODO" }),
      GROUPS
    );
    expect(problems.join("\n")).toMatch(/promotional-text.txt is empty/);
    expect(problems.join("\n")).toMatch(/keywords.txt says "Kivi"/);
    expect(problems.join("\n")).toMatch(/short-description.txt still has a TODO/);
  });
});

describe("App Store listing", () => {
  type Call = { path: string; method: string; json?: unknown };
  const listing = buildListings(source()).apple;

  function fakeAsc(opts: { infoState: string; versionLocs: Record<string, unknown>[] }) {
    const calls: Call[] = [];
    const asc: AppleClient = async (path, o = {}) => {
      calls.push({ path, method: o.method ?? "GET", json: o.json });
      if (o.method) return {};
      if (path.includes("/appStoreVersionLocalizations")) {
        return {
          data: opts.versionLocs.map((attributes, i) => ({ id: `vl${i}`, attributes })),
        };
      }
      if (path.includes("/appInfoLocalizations")) {
        return {
          data: [
            { id: "il0", attributes: { locale: "en-US", name: listing.name, subtitle: "Old" } },
          ],
        };
      }
      if (path.includes("/appInfos")) {
        return { data: [{ id: "info1", attributes: { state: opts.infoState } }] };
      }
      throw new Error(`unexpected ${path}`);
    };
    return { asc, calls, writes: () => calls.filter((c) => c.method !== "GET") };
  }

  it("plans only the fields that differ, in English locales, and writes nothing", async () => {
    const { asc, writes } = fakeAsc({
      infoState: "REJECTED",
      versionLocs: [
        { locale: "en-US", description: "old", keywords: listing.keywords, promotionalText: null },
        { locale: "en-CA", ...listing },
        { locale: "fr-CA", description: "vieux" },
      ],
    });
    const plan = await planAppStoreListing(asc, "app1", "v1", listing);
    expect(writes()).toEqual([]);
    expect(plan.patches).toEqual([
      {
        type: "appStoreVersionLocalizations",
        id: "vl0",
        locale: "en-US",
        attributes: { description: listing.description, promotionalText: listing.promotionalText },
      },
      {
        type: "appInfoLocalizations",
        id: "il0",
        locale: "en-US",
        attributes: { subtitle: listing.subtitle },
      },
    ]);
    expect(plan.locales).toEqual(["en-US", "en-CA"]);
    expect(plan.otherLocales).toEqual(["fr-CA"]);
    expect(plan.appInfoLocked).toBe(false);

    await applyAppStoreListing(asc, plan);
    expect(writes()).toEqual([
      {
        path: "/v1/appStoreVersionLocalizations/vl0",
        method: "PATCH",
        json: {
          data: {
            type: "appStoreVersionLocalizations",
            id: "vl0",
            attributes: {
              description: listing.description,
              promotionalText: listing.promotionalText,
            },
          },
        },
      },
      {
        path: "/v1/appInfoLocalizations/il0",
        method: "PATCH",
        json: {
          data: {
            type: "appInfoLocalizations",
            id: "il0",
            attributes: { subtitle: listing.subtitle },
          },
        },
      },
    ]);
  });

  it("leaves the name and subtitle alone when the app info is with Apple", async () => {
    const { asc } = fakeAsc({
      infoState: "WAITING_FOR_REVIEW",
      versionLocs: [{ locale: "en-US", ...listing }],
    });
    const plan = await planAppStoreListing(asc, "app1", "v1", listing);
    expect(plan.patches).toEqual([]);
    expect(plan.appInfoLocked).toBe(true);
    expect(describeAppStoreListing(plan, false)).toMatch(/already matches.*name and subtitle/);
  });

  it("refuses a version with no English localization", async () => {
    const { asc } = fakeAsc({ infoState: "REJECTED", versionLocs: [{ locale: "fr-CA" }] });
    await expect(planAppStoreListing(asc, "app1", "v1", listing)).rejects.toThrow(/no English/);
  });
});

describe("Play listing", () => {
  type Call = { path: string; method: string; json?: unknown };
  const listing = buildListings(source()).google;

  function fakePlay(listings: Record<string, unknown>[], failAt?: string) {
    const calls: Call[] = [];
    const play: PlayClient = {
      call: async (path, o = {}) => {
        const method = o.method ?? "GET";
        calls.push({ path, method, json: o.json });
        if (failAt && `${method} ${path}`.startsWith(failAt)) throw new Error("Play said no");
        if (method === "POST" && path === "/edits") return { id: "e1" };
        if (method === "GET" && path === "/edits/e1/listings") return { listings };
        return {};
      },
      upload: async () => {
        throw new Error("no uploads here");
      },
    };
    return { play, methods: () => calls.map((c) => `${c.method} ${c.path}`), calls };
  }

  it("discards the edit and commits nothing when Play already matches", async () => {
    const { play, methods } = fakePlay([{ language: "en-US", ...listing }]);
    expect(await writePlayListing(play, listing)).toEqual({ changes: [], review: null });
    expect(methods()).toEqual(["POST /edits", "GET /edits/e1/listings", "DELETE /edits/e1"]);
  });

  it("patches only what differs, then commits", async () => {
    const { play, methods, calls } = fakePlay([
      { language: "en-US", ...listing, fullDescription: "old" },
    ]);
    expect(await writePlayListing(play, listing)).toEqual({
      changes: [
        { language: "en-US", fields: { fullDescription: listing.fullDescription }, create: false },
      ],
      review: "sent",
    });
    expect(methods()).toEqual([
      "POST /edits",
      "GET /edits/e1/listings",
      "PATCH /edits/e1/listings/en-US",
      "POST /edits/e1:commit",
    ]);
    expect(calls[2]?.json).toEqual({ fullDescription: listing.fullDescription });
  });

  it("creates en-US when Play has no English listing", async () => {
    const { play, calls } = fakePlay([]);
    await writePlayListing(play, listing);
    expect(calls[2]).toEqual({
      path: "/edits/e1/listings/en-US",
      method: "PUT",
      json: { language: "en-US", ...listing },
    });
  });

  it("discards the edit when a write fails", async () => {
    const { play, methods } = fakePlay([{ language: "en-US", title: "Old" }], "PATCH");
    await expect(writePlayListing(play, listing)).rejects.toThrow(/Play said no/);
    expect(methods().at(-1)).toBe("DELETE /edits/e1");
    expect(methods()).not.toContain("POST /edits/e1:commit");
  });

  it("plans in a throwaway edit without writing", async () => {
    const { play, methods } = fakePlay([{ language: "en-US", title: "Old" }]);
    const changes = await planPlayListing(play, listing);
    expect(changes[0]?.fields).toEqual(listing);
    expect(methods()).toEqual(["POST /edits", "GET /edits/e1/listings", "DELETE /edits/e1"]);
  });
});
