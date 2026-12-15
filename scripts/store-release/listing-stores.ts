/**
 * Writes the checked-in store listing (`listing.ts`) to App Store Connect and
 * Google Play. Each store is read first and only the fields that differ are
 * written, so a run with nothing new writes nothing.
 *
 * The one English listing goes to every English localization the store has
 * (en-US, en-GB, …); other languages are left alone and named in the result.
 *
 * - App Store: description, keywords and promotional text on the editable App
 *   Store version; name and subtitle on the editable app info. Apple keeps a
 *   version's text with the version, so a version that is with Apple or
 *   released is never touched (the caller finds the editable one).
 * - Play: title, short and full description, in one edit that is committed
 *   only when something changed and discarded otherwise. Play's store listing
 *   is app-wide, so a commit goes to Google's review and then live.
 */
import { z } from "zod";
import type { AppleClient } from "../store-sync/apple";
import { EDITABLE_APP_STORE_STATES } from "./asc";
import type { AppleListing, PlayListing } from "./listing";
import { commitEdit, discardEdit, openEdit, type PlayClient, type PlayReview } from "./play";

const isEnglish = (locale: string) => locale === "en" || locale.startsWith("en-");

// ── App Store ──────────────────────────────────────────────────────────────

type VersionField = "description" | "keywords" | "promotionalText";
type AppInfoField = "name" | "subtitle";
const VERSION_FIELDS: readonly VersionField[] = ["description", "keywords", "promotionalText"];
const APP_INFO_FIELDS: readonly AppInfoField[] = ["name", "subtitle"];

const localizationsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z
        .object({
          locale: z.string(),
          description: z.string().nullable().optional(),
          keywords: z.string().nullable().optional(),
          promotionalText: z.string().nullable().optional(),
          name: z.string().nullable().optional(),
          subtitle: z.string().nullable().optional(),
        })
        .passthrough(),
    })
  ),
});
type Localization = z.infer<typeof localizationsSchema>["data"][number];

const appInfosSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z
        .object({
          state: z.string().nullable().optional(),
          appStoreState: z.string().nullable().optional(),
        })
        .passthrough(),
    })
  ),
});

/** One PATCH the App Store needs: a localization and the fields that differ. */
export interface AscListingPatch {
  type: "appStoreVersionLocalizations" | "appInfoLocalizations";
  id: string;
  locale: string;
  attributes: Partial<AppleListing>;
}

export interface AscListingPlan {
  patches: AscListingPatch[];
  /** English locales the listing goes to. */
  locales: string[];
  /** Locales left alone (not English). */
  otherLocales: string[];
  /** No editable app info, so the name and subtitle were left alone. */
  appInfoLocked: boolean;
}

function patchesFor<F extends keyof AppleListing>(
  type: AscListingPatch["type"],
  localizations: Localization[],
  fields: readonly F[],
  listing: AppleListing
): AscListingPatch[] {
  return localizations.flatMap((l) => {
    const attributes: Partial<AppleListing> = {};
    for (const field of fields) {
      if ((l.attributes[field] ?? "").trim() !== listing[field]) attributes[field] = listing[field];
    }
    return Object.keys(attributes).length
      ? [{ type, id: l.id, locale: l.attributes.locale, attributes }]
      : [];
  });
}

/**
 * What the App Store version `versionId` (and the app's editable app info)
 * would need to match `listing`. Read-only.
 */
export async function planAppStoreListing(
  asc: AppleClient,
  appId: string,
  versionId: string,
  listing: AppleListing
): Promise<AscListingPlan> {
  const [versionLocs, appInfos] = await Promise.all([
    asc(
      `/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations?fields[appStoreVersionLocalizations]=locale,description,keywords,promotionalText&limit=50`
    ).then((b) => localizationsSchema.parse(b).data),
    asc(`/v1/apps/${appId}/appInfos?fields[appInfos]=state,appStoreState&limit=10`).then(
      (b) => appInfosSchema.parse(b).data
    ),
  ]);
  const english = versionLocs.filter((l) => isEnglish(l.attributes.locale));
  if (english.length === 0) {
    throw new Error("The App Store version has no English localization to write the listing to");
  }

  const editableInfo = appInfos.find((i) =>
    EDITABLE_APP_STORE_STATES.has(i.attributes.state ?? i.attributes.appStoreState ?? "")
  );
  const infoLocs = editableInfo
    ? localizationsSchema
        .parse(
          await asc(
            `/v1/appInfos/${editableInfo.id}/appInfoLocalizations?fields[appInfoLocalizations]=locale,name,subtitle&limit=50`
          )
        )
        .data.filter((l) => isEnglish(l.attributes.locale))
    : [];

  return {
    patches: [
      ...patchesFor("appStoreVersionLocalizations", english, VERSION_FIELDS, listing),
      ...patchesFor("appInfoLocalizations", infoLocs, APP_INFO_FIELDS, listing),
    ],
    locales: english.map((l) => l.attributes.locale),
    otherLocales: versionLocs
      .filter((l) => !isEnglish(l.attributes.locale))
      .map((l) => l.attributes.locale),
    appInfoLocked: !editableInfo,
  };
}

/** Send a plan's patches. */
export async function applyAppStoreListing(asc: AppleClient, plan: AscListingPlan): Promise<void> {
  for (const p of plan.patches) {
    await asc(`/v1/${p.type}/${p.id}`, {
      method: "PATCH",
      json: { data: { type: p.type, id: p.id, attributes: p.attributes } },
    });
  }
}

/** One line for the log and the run summary. */
export function describeAppStoreListing(plan: AscListingPlan, applied: boolean): string {
  const changes = plan.patches.map((p) => `${Object.keys(p.attributes).join(", ")} (${p.locale})`);
  const verb = applied ? "updated" : "would update";
  const parts = [
    changes.length
      ? `App Store listing ${verb}: ${changes.join("; ")}.`
      : `App Store listing already matches (${plan.locales.join(", ")}).`,
  ];
  if (plan.appInfoLocked) {
    parts.push("No editable app info, so the name and subtitle were left alone.");
  }
  if (plan.otherLocales.length) parts.push(`Left alone: ${plan.otherLocales.join(", ")}.`);
  return parts.join(" ");
}

// ── Google Play ────────────────────────────────────────────────────────────

const playListingsSchema = z
  .object({
    listings: z
      .array(
        z
          .object({
            language: z.string(),
            title: z.string().optional(),
            shortDescription: z.string().optional(),
            fullDescription: z.string().optional(),
          })
          .passthrough()
      )
      .optional(),
  })
  .passthrough();

const PLAY_FIELDS: readonly (keyof PlayListing)[] = [
  "title",
  "shortDescription",
  "fullDescription",
];

/** One listing language Play needs changed, and the fields that differ. */
export interface PlayListingChange {
  language: string;
  fields: Partial<PlayListing>;
  /** Play has no English listing yet; this creates en-US. */
  create: boolean;
}

async function playChanges(
  play: PlayClient,
  editId: string,
  listing: PlayListing
): Promise<PlayListingChange[]> {
  const all =
    playListingsSchema.parse((await play.call(`/edits/${editId}/listings`)) ?? {}).listings ?? [];
  const english = all.filter((l) => isEnglish(l.language));
  if (english.length === 0) return [{ language: "en-US", fields: { ...listing }, create: true }];
  return english.flatMap((l) => {
    const fields: Partial<PlayListing> = {};
    for (const f of PLAY_FIELDS) if ((l[f] ?? "").trim() !== listing[f]) fields[f] = listing[f];
    return Object.keys(fields).length ? [{ language: l.language, fields, create: false }] : [];
  });
}

/** What Play's listing would need to match `listing`, read in a throwaway edit. */
export async function planPlayListing(
  play: PlayClient,
  listing: PlayListing
): Promise<PlayListingChange[]> {
  const editId = await openEdit(play);
  try {
    return await playChanges(play, editId, listing);
  } finally {
    await discardEdit(play, editId);
  }
}

/**
 * Write `listing` to Play in one edit and commit it, only when something
 * differs. Any failure discards the edit, so nothing half-done is left.
 */
export async function writePlayListing(
  play: PlayClient,
  listing: PlayListing
): Promise<{ changes: PlayListingChange[]; review: PlayReview | null }> {
  const editId = await openEdit(play);
  let committed = false;
  try {
    const changes = await playChanges(play, editId, listing);
    if (changes.length === 0) return { changes, review: null };
    for (const c of changes) {
      await play.call(`/edits/${editId}/listings/${c.language}`, {
        method: c.create ? "PUT" : "PATCH",
        json: c.create ? { language: c.language, ...c.fields } : c.fields,
      });
    }
    const review = await commitEdit(play, editId);
    committed = true;
    return { changes, review };
  } finally {
    if (!committed) await discardEdit(play, editId);
  }
}

const PLAY_LISTING_VERB: Record<"planned" | PlayReview, string> = {
  planned: "would update",
  sent: "updated (sent to Google's review)",
  held: "updated (held: send it from Play Console → Publishing overview)",
};

/** One line for the log and the run summary: a plan, or a write and how Play took it. */
export function describePlayListing(
  changes: PlayListingChange[],
  outcome: "planned" | PlayReview
): string {
  if (changes.length === 0) return "Play listing already matches.";
  const verb = PLAY_LISTING_VERB[outcome];
  return `Play listing ${verb}: ${changes
    .map((c) => `${Object.keys(c.fields).join(", ")} (${c.language}${c.create ? ", new" : ""})`)
    .join("; ")}.`;
}
