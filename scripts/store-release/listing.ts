/**
 * The store listing: one checked-in folder, written to the App Store and to
 * Google Play, so what each store says is reviewed in a PR and the two can't
 * drift apart.
 *
 *   store-assets/listing/en-US/description.txt        both stores (see platform lines)
 *   store-assets/listing/en-US/short-description.txt  Play's short description
 *   store-assets/listing/en-US/promotional-text.txt   App Store promotional text
 *   store-assets/listing/en-US/keywords.txt           App Store keywords
 *
 * A description line that starts with `[ios] ` goes to the App Store only, and
 * one that starts with `[android] ` to Play only; every other line goes to
 * both. The name (App Store name, Play title) is `BRAND.productName` and the
 * App Store subtitle is `BRAND.tagline`, so a rename stays a one-file change.
 *
 * This module is the one reader and validator; `listing-stores.ts` writes it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "../../lib/brand";
import { STORE_CATALOG, type StoreCatalog } from "../../lib/billing/store-catalog";

export const LISTING_DIR = "store-assets/listing/en-US";

export const LISTING_FILES = {
  description: "description.txt",
  shortDescription: "short-description.txt",
  promotionalText: "promotional-text.txt",
  keywords: "keywords.txt",
} as const;
type ListingFile = keyof typeof LISTING_FILES;

/** Each store's limits, in characters (code points, as both stores count). */
export const LISTING_LIMITS = {
  name: 30,
  subtitle: 30,
  description: 4000,
  shortDescription: 80,
  promotionalText: 170,
  keywords: 100,
} as const;

export type ListingStore = "apple" | "google";

const PLATFORM_TAG: Record<ListingStore, string> = { apple: "ios", google: "android" };

/** What the App Store gets: the version's text and the app info's name and subtitle. */
export interface AppleListing {
  name: string;
  subtitle: string;
  description: string;
  keywords: string;
  promotionalText: string;
}

/** What Google Play gets: the store listing's three text fields. */
export interface PlayListing {
  title: string;
  shortDescription: string;
  fullDescription: string;
}

export interface StoreListings {
  apple: AppleListing;
  google: PlayListing;
}

export type ListingSource = Record<ListingFile, string>;

/**
 * Words that name the other store's platform. Apple rejects a listing that
 * mentions another platform (guideline 2.3.10), and Play's metadata policy
 * treats the reverse the same way; put the line behind a platform tag.
 */
const OTHER_PLATFORM: Record<ListingStore, RegExp> = {
  apple: /\b(android|google play|health connect|wear os)\b/i,
  google: /\b(apple health|apple watch|app store|apple account|healthkit|iphone|ipad|ios)\b/i,
};

/** The description as `store` receives it: its tagged lines kept, the other's dropped. */
export function descriptionFor(text: string, store: ListingStore): string {
  const keep = PLATFORM_TAG[store];
  return text
    .split("\n")
    .flatMap((line) => {
      const tag = /^\[([a-z]+)\] /.exec(line);
      if (!tag) return [line];
      return tag[1] === keep ? [line.slice(tag[0].length)] : [];
    })
    .join("\n")
    .trim();
}

function length(text: string): number {
  return [...text].length;
}

function textProblems(label: string, text: string): string[] {
  const problems: string[] = [];
  if (!text) problems.push(`${label} is empty`);
  if (/\bkivi/i.test(text)) {
    problems.push(`${label} says "Kivi"; the product is StoryBloom (BRAND.productName)`);
  }
  if (/\bTODO\b/.test(text)) problems.push(`${label} still has a TODO`);
  return problems;
}

function limitProblem(label: string, text: string, limit: number): string[] {
  const n = length(text);
  return n > limit ? [`${label} is ${n} characters; the store allows ${limit}`] : [];
}

function platformProblem(label: string, text: string, store: ListingStore): string[] {
  const hit = OTHER_PLATFORM[store].exec(text);
  return hit
    ? [
        `${label} mentions "${hit[0]}", which the ${store === "apple" ? "App Store" : "Play"} copy must not; tag the line [${PLATFORM_TAG[store === "apple" ? "google" : "apple"]}]`,
      ]
    : [];
}

/** The subscription groups the app offers: any group with a product not retired to `legacy`. */
export function offeredGroupNames(catalog: StoreCatalog = STORE_CATALOG): string[] {
  return catalog.groups
    .filter((g) => catalog.products.some((p) => p.group === g.key && p.status !== "legacy"))
    .map((g) => g.appleReferenceName);
}

/**
 * Apple guideline 2.3.2: paid content in the metadata must be marked as
 * requiring a purchase. Every offered subscription is named in the
 * description, and the description says what requires a purchase.
 */
function paidContentProblems(label: string, text: string, groups: string[]): string[] {
  const problems = groups
    .filter((name) => !text.toLowerCase().includes(name.toLowerCase()))
    .map((name) => `${label} doesn't name "${name}"; every subscription on sale is listed (2.3.2)`);
  if (groups.length > 0 && !/requires a purchase/i.test(text)) {
    problems.push(
      `${label} never says "requires a purchase"; paid features must be marked as needing one (2.3.2)`
    );
  }
  return problems;
}

function keywordProblems(text: string): string[] {
  const label = `${LISTING_FILES.keywords}`;
  const problems = limitProblem(label, text, LISTING_LIMITS.keywords);
  if (text.includes("\n")) problems.push(`${label} must be one comma-separated line`);
  if (/,\s|\s,/.test(text)) {
    problems.push(`${label} has a space beside a comma; it counts toward the 100`);
  }
  if (text.split(",").some((k) => !k.trim())) problems.push(`${label} has an empty keyword`);
  return problems;
}

/** The listing each store receives, built from the source files (already trimmed). */
export function buildListings(source: ListingSource): StoreListings {
  return {
    apple: {
      name: BRAND.productName,
      subtitle: BRAND.tagline,
      description: descriptionFor(source.description, "apple"),
      keywords: source.keywords,
      promotionalText: source.promotionalText,
    },
    google: {
      title: BRAND.productName,
      shortDescription: source.shortDescription,
      fullDescription: descriptionFor(source.description, "google"),
    },
  };
}

/** Every reason the listing can't ship; empty when it is fine. */
export function listingProblems(
  source: ListingSource,
  groups: string[] = offeredGroupNames()
): string[] {
  const { apple, google } = buildListings(source);
  const problems: string[] = [];

  for (const file of Object.keys(LISTING_FILES) as ListingFile[]) {
    problems.push(...textProblems(LISTING_FILES[file], source[file]));
  }
  for (const line of source.description.split("\n")) {
    const tag = /^\[([^\]]*)\]/.exec(line);
    if (tag && !Object.values(PLATFORM_TAG).includes(tag[1] ?? "")) {
      problems.push(
        `${LISTING_FILES.description} has an unknown platform tag "${tag[0]}"; use [ios] or [android]`
      );
    }
  }

  problems.push(
    ...limitProblem("BRAND.productName", apple.name, LISTING_LIMITS.name),
    ...limitProblem(
      "BRAND.tagline (the App Store subtitle)",
      apple.subtitle,
      LISTING_LIMITS.subtitle
    ),
    ...limitProblem("The App Store description", apple.description, LISTING_LIMITS.description),
    ...limitProblem("The Play description", google.fullDescription, LISTING_LIMITS.description),
    ...limitProblem(
      LISTING_FILES.shortDescription,
      google.shortDescription,
      LISTING_LIMITS.shortDescription
    ),
    ...limitProblem(
      LISTING_FILES.promotionalText,
      apple.promotionalText,
      LISTING_LIMITS.promotionalText
    ),
    ...keywordProblems(apple.keywords),

    ...platformProblem("The App Store description", apple.description, "apple"),
    ...platformProblem(LISTING_FILES.promotionalText, apple.promotionalText, "apple"),
    ...platformProblem(LISTING_FILES.keywords, apple.keywords, "apple"),
    ...platformProblem("The App Store subtitle", apple.subtitle, "apple"),
    ...platformProblem("The Play description", google.fullDescription, "google"),
    ...platformProblem(LISTING_FILES.shortDescription, google.shortDescription, "google"),

    ...paidContentProblems("The App Store description", apple.description, groups),
    ...paidContentProblems("The Play description", google.fullDescription, groups)
  );
  return problems;
}

/** The source files from `dir`, trimmed, or a thrown error naming a missing one. */
export function readListingSource(dir: string = LISTING_DIR): ListingSource {
  const read = (file: ListingFile) => {
    const path = join(dir, LISTING_FILES[file]);
    try {
      return readFileSync(path, "utf8").trim();
    } catch {
      throw new Error(`Store listing file not found at ${path}`);
    }
  };
  return {
    description: read("description"),
    shortDescription: read("shortDescription"),
    promotionalText: read("promotionalText"),
    keywords: read("keywords"),
  };
}

/** Each store's listing from `dir`, or a thrown error naming every problem. */
export function readStoreListings(dir: string = LISTING_DIR): StoreListings {
  const source = readListingSource(dir);
  const problems = listingProblems(source);
  if (problems.length > 0) {
    throw new Error(`Store listing (${dir}): ${problems.join("; ")}`);
  }
  return buildListings(source);
}
