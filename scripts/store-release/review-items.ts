/**
 * Staging subscriptions for App Review: what "Add for Review" does on a
 * subscription in App Store Connect. Every catalog subscription (and its
 * group) whose metadata version Apple hasn't reviewed goes into the app's
 * draft review submission, with the editable App Store version when Apple
 * requires one (an app's first subscriptions ride with an app version). A
 * person still presses "Submit for Review": nothing here submits.
 *
 * `planReviewItems` is pure and unit-tested; `readReviewState` and
 * `applyReviewItems` are its I/O. API shapes are checked against Apple's
 * OpenAPI spec 4.6.1 (review submission items take `subscriptionVersion` and
 * `subscriptionGroupVersion`) and live responses: a submission in
 * `UNRESOLVED_ISSUES` (rejected) refuses new items, so it's reported, and only
 * cancelled when a person asks (`--replace-rejected`, never in CI).
 */
import { z } from "zod";
import type { StoreCatalog } from "../../lib/billing/store-catalog";
import type { AppleClient } from "../store-sync/apple";
import { describeError, HttpError } from "../store-sync/http";
import { APPLE_APPROVED_STATES } from "../store-sync/model";
import { editableAppStoreVersion } from "./asc";

/** Metadata version states Apple hasn't approved and nobody has staged or sent. */
export const NEEDS_REVIEW_VERSION_STATES: ReadonlySet<string> = new Set([
  "PREPARE_FOR_SUBMISSION",
  "REJECTED",
  "DEVELOPER_REJECTED",
]);

/** A submission still being put together: it takes new items. */
const DRAFT = "READY_FOR_REVIEW";
/** Rejected: Apple refuses new items until it's resubmitted or cancelled. */
const REJECTED = "UNRESOLVED_ISSUES";
/** With Apple: nothing can be added until it finishes. */
const WITH_APPLE: ReadonlySet<string> = new Set(["WAITING_FOR_REVIEW", "IN_REVIEW"]);

export type ItemKind = "appStoreVersion" | "subscriptionGroupVersion" | "subscriptionVersion";

/** A thing a review submission can hold, named for people. */
export interface ReviewItem {
  kind: ItemKind;
  /** The App Store version, subscription version or group version id. */
  id: string;
  label: string;
}

export interface ReviewState {
  /** The editable iOS App Store version, if there is one. */
  appStoreVersion: { id: string; versionString: string } | null;
  /** True once Apple has approved any subscription, after which new ones can go without an app version. */
  anyApproved: boolean;
  /** Catalog groups' newest metadata version. */
  groups: { referenceName: string; version: { id: string; state: string } | null }[];
  /** Catalog subscriptions' newest metadata version. */
  subscriptions: {
    productId: string;
    groupReferenceName: string;
    version: { id: string; state: string } | null;
  }[];
  /** iOS submissions that aren't finished. */
  submissions: {
    id: string;
    state: string;
    /** Ids of the versions it holds (App Store, subscription and group versions). */
    itemIds: string[];
    hasAppStoreVersion: boolean;
  }[];
}

export type ReviewPlan =
  | { outcome: "nothing"; message: string }
  /** Waiting on something a person or Apple does; not a failure. */
  | { outcome: "waiting"; message: string }
  | {
      outcome: "stage";
      /** An existing draft, or null to create one. */
      submissionId: string | null;
      /** A rejected submission to cancel first (only with --replace-rejected). */
      cancel: string | null;
      items: ReviewItem[];
      message: string;
    };

const KIND_ORDER: Record<ItemKind, number> = {
  appStoreVersion: 0,
  subscriptionVersion: 1,
  subscriptionGroupVersion: 2,
};

/**
 * What to add to which submission. Subscriptions before their groups: Apple
 * answered a group added ahead of its subscriptions with a 500.
 */
export function planReviewItems(
  state: ReviewState,
  options: { replaceRejected: boolean }
): ReviewPlan {
  const pending: ReviewItem[] = [
    ...state.subscriptions.flatMap((s) =>
      s.version && NEEDS_REVIEW_VERSION_STATES.has(s.version.state)
        ? [{ kind: "subscriptionVersion" as const, id: s.version.id, label: s.productId }]
        : []
    ),
    ...state.groups.flatMap((g) =>
      g.version && NEEDS_REVIEW_VERSION_STATES.has(g.version.state)
        ? [
            {
              kind: "subscriptionGroupVersion" as const,
              id: g.version.id,
              label: `group ${g.referenceName}`,
            },
          ]
        : []
    ),
  ];
  if (pending.length === 0) {
    return {
      outcome: "nothing",
      message: "Every catalog subscription is approved or already staged for review.",
    };
  }

  const withApple = state.submissions.find((s) => WITH_APPLE.has(s.state));
  if (withApple) {
    return {
      outcome: "waiting",
      message: `A submission is with Apple (${withApple.state}); ${pending.length} item(s) wait until it finishes: ${labels(pending)}.`,
    };
  }

  const draft = state.submissions.find((s) => s.state === DRAFT);
  const rejected = state.submissions.find((s) => s.state === REJECTED);
  if (!draft && rejected && !options.replaceRejected) {
    return {
      outcome: "waiting",
      message: `Submission ${rejected.id} was rejected (Unresolved Issues) and Apple won't add items to it. ${pending.length} item(s) wait: ${labels(pending)}. Resubmit or cancel it in App Store Connect, or run \`npm run store:review-items -- --apply --replace-rejected\` to cancel it and stage a new one.`,
    };
  }

  const items = [...pending];
  if (!state.anyApproved && !draft?.hasAppStoreVersion) {
    // Apple's first subscriptions must be submitted with an app version.
    if (!state.appStoreVersion) {
      return {
        outcome: "waiting",
        message: `No subscription is approved yet, so they go in with an app version, and none is editable. They're staged when the next release prepares one: ${labels(pending)}.`,
      };
    }
    items.unshift({
      kind: "appStoreVersion",
      id: state.appStoreVersion.id,
      label: `App Store version ${state.appStoreVersion.versionString}`,
    });
  }

  const present = new Set(draft?.itemIds ?? []);
  const toAdd = items
    .filter((i) => !present.has(i.id))
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  if (toAdd.length === 0) {
    return { outcome: "nothing", message: `Submission ${draft?.id} already holds every item.` };
  }
  const cancel = !draft && rejected ? rejected.id : null;
  return {
    outcome: "stage",
    submissionId: draft?.id ?? null,
    cancel,
    items: toAdd,
    message: `${cancel ? `Cancel rejected submission ${cancel}, then add` : "Add"} to ${draft ? `draft submission ${draft.id}` : "a new draft submission"}: ${labels(toAdd)}.`,
  };
}

function labels(items: readonly ReviewItem[]): string {
  return items.map((i) => i.label).join(", ");
}

// ── Reading ─────────────────────────────────────────────────────────────────

const ref = z.object({ type: z.string(), id: z.string() });
const next = z.object({ next: z.string().optional() }).passthrough().optional();
const versionsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z.object({ version: z.number(), state: z.string() }).passthrough(),
    })
  ),
});
const groupsSchema = z.object({
  data: z.array(
    z.object({ id: z.string(), attributes: z.object({ referenceName: z.string() }).passthrough() })
  ),
  links: next,
});
const subsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z.object({ productId: z.string(), state: z.string() }).passthrough(),
    })
  ),
  links: next,
});
const submissionsSchema = z.object({
  data: z.array(
    z.object({ id: z.string(), attributes: z.object({ state: z.string() }).passthrough() })
  ),
});
const itemsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z.object({ state: z.string() }).passthrough(),
      relationships: z.record(
        z.string(),
        z.object({ data: ref.nullable().optional() }).passthrough()
      ),
    })
  ),
});

async function newestVersion(get: AppleClient, path: string) {
  const versions = versionsSchema.parse(await get(path)).data;
  const newest = [...versions].sort((a, b) => b.attributes.version - a.attributes.version)[0];
  return newest ? { id: newest.id, state: newest.attributes.state } : null;
}

/** Everything `planReviewItems` needs, for the catalog's Apple products only. */
export async function readReviewState(
  get: AppleClient,
  appId: string,
  catalog: StoreCatalog
): Promise<ReviewState> {
  const sold = new Set(catalog.products.filter((p) => p.status !== "legacy").map((p) => p.id));
  const [groupsBody, appStoreVersion, submissionsBody] = await Promise.all([
    get(`/v1/apps/${appId}/subscriptionGroups?limit=50`),
    editableAppStoreVersion(get, appId),
    get(
      `/v1/reviewSubmissions?filter[app]=${appId}&filter[platform]=IOS` +
        `&filter[state]=${[DRAFT, REJECTED, ...WITH_APPLE].join(",")}&limit=20`
    ),
  ]);
  const groups = groupsSchema.parse(groupsBody).data;

  const perGroup = await Promise.all(
    groups.map(async (g) => {
      const subs = subsSchema.parse(
        await get(`/v1/subscriptionGroups/${g.id}/subscriptions?limit=50`)
      ).data;
      const ours = subs.filter((s) => sold.has(s.attributes.productId));
      const [groupVersion, subVersions] = await Promise.all([
        ours.length > 0
          ? newestVersion(get, `/v1/subscriptionGroups/${g.id}/versions?limit=50`)
          : null,
        Promise.all(
          ours.map((s) => newestVersion(get, `/v1/subscriptions/${s.id}/versions?limit=50`))
        ),
      ]);
      return {
        approved: subs.some((s) => APPLE_APPROVED_STATES.has(s.attributes.state)),
        group:
          ours.length > 0
            ? { referenceName: g.attributes.referenceName, version: groupVersion }
            : null,
        subscriptions: ours.map((s, i) => ({
          productId: s.attributes.productId,
          groupReferenceName: g.attributes.referenceName,
          version: subVersions[i] ?? null,
        })),
      };
    })
  );
  const anyApproved = perGroup.some((g) => g.approved);
  const outGroups = perGroup.flatMap((g) => (g.group ? [g.group] : []));
  const outSubs = perGroup.flatMap((g) => g.subscriptions);

  const submissions: ReviewState["submissions"] = await Promise.all(
    submissionsSchema.parse(submissionsBody).data.map(async (s) => {
      const items = itemsSchema.parse(
        await get(
          `/v1/reviewSubmissions/${s.id}/items?limit=50&include=appStoreVersion,subscriptionVersion,subscriptionGroupVersion`
        )
      ).data;
      const live = items.filter((i) => i.attributes.state !== "REMOVED");
      return {
        id: s.id,
        state: s.attributes.state,
        itemIds: live.flatMap((i) =>
          Object.values(i.relationships).flatMap((r) => (r.data ? [r.data.id] : []))
        ),
        hasAppStoreVersion: live.some((i) => Boolean(i.relationships.appStoreVersion?.data)),
      };
    })
  );

  return {
    appStoreVersion: appStoreVersion
      ? { id: appStoreVersion.id, versionString: appStoreVersion.versionString }
      : null,
    anyApproved,
    groups: outGroups,
    subscriptions: outSubs,
    submissions,
  };
}

// ── Applying ────────────────────────────────────────────────────────────────

const TYPE: Record<ItemKind, string> = {
  appStoreVersion: "appStoreVersions",
  subscriptionVersion: "subscriptionVersions",
  subscriptionGroupVersion: "subscriptionGroupVersions",
};

const errorsSchema = z.object({
  errors: z.array(
    z
      .object({
        detail: z.string().optional(),
        title: z.string().optional(),
        meta: z
          .object({
            associatedErrors: z
              .record(
                z.string(),
                z.array(z.object({ detail: z.string().optional(), title: z.string().optional() }))
              )
              .optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
  ),
});

/**
 * Apple's reason an item was refused, in one line. A missing-pricing error
 * lists every territory, so long lists are cut short.
 */
export function appleRefusal(err: unknown): string {
  if (!(err instanceof HttpError)) return err instanceof Error ? err.message : String(err);
  let parsed: z.infer<typeof errorsSchema> | null = null;
  try {
    parsed = errorsSchema.parse(JSON.parse(err.body));
  } catch {
    return `${err.status}: ${err.body.slice(0, 300)}`;
  }
  const reasons = parsed.errors.flatMap((e) => {
    const associated = Object.values(e.meta?.associatedErrors ?? {}).flat();
    const lines = associated.length > 0 ? associated : [e];
    return lines.map((a) => a.detail ?? a.title ?? "");
  });
  const line = reasons.filter(Boolean).join("; ") || `${err.status}`;
  return line.length > 300 ? `${line.slice(0, 300)}…` : line;
}

export interface ReviewApplyResult {
  submissionId: string;
  added: ReviewItem[];
  refused: { item: ReviewItem; reason: string }[];
}

const created = z.object({ data: z.object({ id: z.string() }).passthrough() });

const submissionSchema = z.object({
  data: z.object({ attributes: z.object({ state: z.string() }).passthrough() }),
});

async function waitUntilCancelled(get: AppleClient, id: string) {
  for (let attempt = 0; attempt < 24; attempt++) {
    const state = submissionSchema.parse(await get(`/v1/reviewSubmissions/${id}`)).data.attributes
      .state;
    if (state !== "CANCELING") return;
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error(`Submission ${id} is still cancelling after 2 minutes; re-run to continue.`);
}

/**
 * Carry out a `stage` plan. Adds every item it can and reports each refusal
 * with Apple's reason, rather than stopping at the first. Never submits.
 */
export async function applyReviewItems(
  get: AppleClient,
  appId: string,
  plan: Extract<ReviewPlan, { outcome: "stage" }>
): Promise<ReviewApplyResult> {
  if (plan.cancel) {
    await get(`/v1/reviewSubmissions/${plan.cancel}`, {
      method: "PATCH",
      json: {
        data: { type: "reviewSubmissions", id: plan.cancel, attributes: { canceled: true } },
      },
    });
    await waitUntilCancelled(get, plan.cancel);
  }
  const submissionId =
    plan.submissionId ??
    created.parse(
      await get(`/v1/reviewSubmissions`, {
        method: "POST",
        json: {
          data: {
            type: "reviewSubmissions",
            attributes: { platform: "IOS" },
            relationships: { app: { data: { type: "apps", id: appId } } },
          },
        },
      })
    ).data.id;

  const added: ReviewItem[] = [];
  const refused: ReviewApplyResult["refused"] = [];
  // One at a time: Apple validates each item against what the submission already holds.
  for (const item of plan.items) {
    try {
      await get(`/v1/reviewSubmissionItems`, {
        method: "POST",
        json: {
          data: {
            type: "reviewSubmissionItems",
            relationships: {
              reviewSubmission: { data: { type: "reviewSubmissions", id: submissionId } },
              [item.kind]: { data: { type: TYPE[item.kind], id: item.id } },
            },
          },
        },
      });
      added.push(item);
    } catch (err) {
      // Apple's 409 names what the item lacks; anything else is reported the same way.
      refused.push({ item, reason: appleRefusal(err) });
    }
  }
  return { submissionId, added, refused };
}

export interface StagingRun {
  plan: ReviewPlan;
  result: ReviewApplyResult | null;
  lines: string[];
}

/** One run, for the command and the release job: read, plan, and (with `apply`) stage. */
export async function stageForReview(
  get: AppleClient,
  appId: string,
  catalog: StoreCatalog,
  options: { apply: boolean; replaceRejected: boolean }
): Promise<StagingRun> {
  const plan = planReviewItems(await readReviewState(get, appId, catalog), options);
  if (plan.outcome !== "stage" || !options.apply) {
    return { plan, result: null, lines: [plan.message] };
  }
  const result = await applyReviewItems(get, appId, plan);
  return { plan, result, lines: describeReviewResult(result) };
}

export interface StagingReport {
  /** For the run summary. */
  line: string;
  /** Set when a person has something to do: the reason, on one line. Null when staging is clean. */
  warning: string | null;
}

/**
 * Staging as the iOS release runs it: it never fails the release, because the
 * build is already up. An error (a failed read, a 409 on creating the
 * submission, a response Apple changed) becomes a warning like a refusal or a
 * wait does. The standalone command calls `stageForReview` directly and exits 1.
 */
export async function stageWithoutFailing(
  stage: () => Promise<StagingRun>
): Promise<StagingReport> {
  // One line: a GitHub `::warning::` ends at the first newline.
  const oneLine = (text: string) => text.replace(/\s+/g, " ");
  let run: StagingRun;
  try {
    run = await stage();
  } catch (err) {
    const reason = `${oneLine(describeError(err))} Re-run \`npm run store:review-items -- --apply\`.`;
    return { line: `App Review staging failed: ${reason}`, warning: reason };
  }
  const text = oneLine(run.lines.join(" "));
  const clean = !run.result?.refused.length && run.plan.outcome !== "waiting";
  return { line: `App Review staging: ${text}`, warning: clean ? null : text };
}

export function describeReviewResult(result: ReviewApplyResult): string[] {
  return [
    `Draft submission ${result.submissionId}: added ${result.added.length > 0 ? labels(result.added) : "nothing"}.`,
    ...result.refused.map((r) => `Apple refused ${r.item.label}: ${r.reason}`),
    result.refused.length === 0
      ? 'Nothing was submitted: press "Submit for Review" in App Store Connect → App Review when the version is ready.'
      : "Fix what Apple named (usually `npm run store:sync:apply`), then re-run.",
  ];
}
