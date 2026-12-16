/**
 * Google Play production. Production never gets an upload of its own: it takes
 * the build testers already have on closed testing (`alpha`), with that
 * release's name and notes, so what ships is exactly what was tested. The same
 * command raises a staged rollout or halts one.
 *
 * One edit per change: read closed testing, production and production's
 * countries, plan, write the production track, commit. Any failure (a refusal
 * included) deletes the edit, so nothing half-done is left in the console.
 * `planProduction` is pure, so every rule below is tested without Play.
 */
import { z } from "zod";
import {
  commitEdit,
  discardEdit,
  openEdit,
  trackSchema,
  type PlayClient,
  type PlayReview,
  type PlayTrackRelease,
} from "./play";
import { testerOnlyWording } from "./release-notes";

export type ProductionAction =
  /** Put a tested build on production, or raise its staged rollout. */
  | { kind: "release"; versionCode: number | undefined; rolloutPercent: number }
  /** Stop a staged rollout where it is; `release` resumes it. */
  | { kind: "halt" };

/** A whole percentage from 1 to 100; 100 is everyone. */
export function parseRolloutPercent(value: string): number {
  const percent = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(percent >= 1 && percent <= 100)) {
    throw new Error(`--rollout must be a whole percentage from 1 to 100 (got "${value}")`);
  }
  return percent;
}

/** A positive whole versionCode. */
export function parseVersionCode(value: string): number {
  const code = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(code >= 1))
    throw new Error(`--version-code must be a positive whole number (got "${value}")`);
  return code;
}

const codesOf = (r: PlayTrackRelease): number[] => (r.versionCodes ?? []).map(Number);
const percentOf = (r: PlayTrackRelease): number => Math.round((r.userFraction ?? 0) * 100);
const describeTrack = (releases: readonly PlayTrackRelease[]): string =>
  releases.length
    ? releases
        .map((r) => `${(r.versionCodes ?? []).join("+") || "?"} ${r.status ?? ""}`.trim())
        .join(", ")
    : "nothing";

/** The release a production entry becomes at a rollout percentage. */
function atRollout(release: PlayTrackRelease, percent: number): PlayTrackRelease {
  const { userFraction: _dropped, ...rest } = release;
  return percent === 100
    ? { ...rest, status: "completed" }
    : { ...rest, status: "inProgress", userFraction: percent / 100 };
}

/** A staged rollout on production: rolling out now, or halted part way. */
const isRollout = (r: PlayTrackRelease): boolean =>
  r.status === "inProgress" || r.status === "halted";

/** The completed release on closed testing that carries the build to promote. */
function testedRelease(
  alpha: readonly PlayTrackRelease[],
  requested: number | undefined
): { release: PlayTrackRelease; versionCode: number } {
  const completed = alpha.filter((r) => r.status === "completed");
  if (requested !== undefined) {
    const release = completed.find((r) => codesOf(r).includes(requested));
    if (!release) {
      throw new Error(
        `versionCode ${requested} is not released on closed testing (it has ${describeTrack(alpha)}). ` +
          "Production only takes a build testers already have."
      );
    }
    return { release, versionCode: requested };
  }
  const [only, ...others] = completed;
  const codes = only ? codesOf(only) : [];
  const [versionCode] = codes;
  if (!only || others.length > 0 || codes.length !== 1 || versionCode === undefined) {
    throw new Error(
      `Closed testing has ${describeTrack(alpha)}, not exactly one released build. Name it with --version-code.`
    );
  }
  return { release: only, versionCode };
}

/**
 * What a `release` acts on. Production is read first: a build already rolling
 * out (or halted) there is raised or resumed, and it needn't still be on closed
 * testing, because the next upload replaces closed testing's release. With no
 * build named, a rollout of some other build than closed testing's is
 * ambiguous (widen it, or replace it?), so it's refused rather than guessed.
 */
type ReleaseTarget =
  | { kind: "rollout"; release: PlayTrackRelease; versionCode: number }
  | { kind: "promote"; release: PlayTrackRelease; versionCode: number };

function releaseTarget(
  alpha: readonly PlayTrackRelease[],
  production: readonly PlayTrackRelease[],
  requested: number | undefined
): ReleaseTarget {
  const rollouts = production.filter(isRollout);
  const rolloutOf = (code: number) => rollouts.find((r) => codesOf(r).includes(code));
  const refuseIfLive = (code: number, name: string) => {
    const held = production.find((r) => codesOf(r).includes(code) && !isRollout(r));
    if (held?.status === "completed") {
      throw new Error(`${name} is already on production for everyone. Nothing to change.`);
    }
    if (held) {
      // A draft saved in Play Console (a by-hand promotion never sent, say).
      throw new Error(
        `Production holds ${name} as ${held.status ?? "an unsent change"}. Send or discard it in Play Console → Publishing overview, then re-run.`
      );
    }
  };

  if (requested !== undefined) {
    const rolling = rolloutOf(requested);
    if (rolling) return { kind: "rollout", release: rolling, versionCode: requested };
    refuseIfLive(requested, String(requested));
    return { kind: "promote", ...testedRelease(alpha, requested) };
  }

  const tested = testedRelease(alpha, undefined);
  const rolling = rolloutOf(tested.versionCode);
  if (rolling) return { kind: "rollout", release: rolling, versionCode: tested.versionCode };
  refuseIfLive(tested.versionCode, tested.release.name ?? String(tested.versionCode));
  const [other] = rollouts;
  if (other) {
    const otherCode = codesOf(other).join("+");
    throw new Error(
      `Production has a staged rollout of ${otherCode} (${describeTrack(rollouts)}), and closed testing has ` +
        `${tested.release.name ?? tested.versionCode}. Name the build: --version-code ${otherCode} changes that ` +
        `rollout; --version-code ${tested.versionCode} replaces it with the closed-testing build.`
    );
  }
  return { kind: "promote", ...tested };
}

export interface ProductionPlan {
  versionCode: number;
  /** One line for the log and the run summary. */
  change: string;
  /** The production track's releases after the change: the body of the PUT. */
  releases: PlayTrackRelease[];
}

/** What production becomes. Throws, naming the reason, when the change isn't allowed. */
export function planProduction(
  tracks: { alpha: readonly PlayTrackRelease[]; production: readonly PlayTrackRelease[] },
  action: ProductionAction
): ProductionPlan {
  const { alpha, production } = tracks;

  if (action.kind === "halt") {
    const rolling = production.filter((r) => r.status === "inProgress");
    const [release] = rolling;
    const [versionCode] = release ? codesOf(release) : [];
    if (!release || rolling.length > 1 || versionCode === undefined) {
      throw new Error(
        `Production has ${describeTrack(production)}: no staged rollout to halt. A release at 100% can't be halted; promote a fixed build instead.`
      );
    }
    return {
      versionCode,
      change: `halt ${release.name ?? versionCode} at ${percentOf(release)}%`,
      releases: production.map((r) => (r === release ? { ...r, status: "halted" } : r)),
    };
  }

  const { rolloutPercent: percent } = action;
  const target = releaseTarget(alpha, production, action.versionCode);
  const { versionCode } = target;
  const name = target.release.name ?? String(versionCode);

  if (target.kind === "rollout") {
    // A staged rollout (or a halted one) of this build: raise or resume it.
    const current = target.release;
    const from = percentOf(current);
    if (percent < from) {
      throw new Error(
        `${name} is already at ${from}% on production; Play can't lower a rollout. Halt it instead.`
      );
    }
    if (percent === from && current.status === "inProgress") {
      throw new Error(`${name} is already rolling out at ${from}%. Nothing to change.`);
    }
    const next = atRollout(current, percent);
    return {
      versionCode,
      change: `${current.status === "halted" ? "resume" : "raise"} ${name}: ${from}% → ${percent}%`,
      // At 100% the new build replaces everything; a partial rollout keeps the
      // build everyone else is still on.
      releases:
        percent === 100
          ? [next]
          : production.flatMap((r) =>
              r === current ? [next] : r.status === "completed" ? [r] : []
            ),
    };
  }

  // Production users see the tested release's notes as they are. Builds
  // uploaded before release-notes.ts refused tester wording can still carry it.
  const tester = (target.release.releaseNotes ?? []).flatMap((n) =>
    testerOnlyWording(n.text).map((t) => `${n.language} "${t}"`)
  );
  if (tester.length > 0) {
    throw new Error(
      `${name}'s release notes are written for testers (${tester.join(", ")}), and production users would see them. ` +
        "Ship a build with public notes first: npm run native:version, rewrite store-assets/release-notes/en-US.txt, merge."
    );
  }

  const highest = Math.max(0, ...production.flatMap(codesOf));
  if (versionCode <= highest) {
    throw new Error(
      `Production already has versionCode ${highest}; ${name} is not newer, so it can't replace it.`
    );
  }
  const promoted = atRollout(
    {
      name,
      versionCodes: [String(versionCode)],
      ...(target.release.releaseNotes?.length ? { releaseNotes: target.release.releaseNotes } : {}),
    },
    percent
  );
  return {
    versionCode,
    change: `promote ${name} from closed testing to production at ${percent}%`,
    // A staged rollout serves the rest from the build already live, so keep it;
    // any older unfinished rollout is replaced by this one.
    releases:
      percent === 100
        ? [promoted]
        : [promoted, ...production.filter((r) => r.status === "completed")],
  };
}

const countryAvailabilitySchema = z
  .object({
    countries: z.array(z.object({ countryCode: z.string() })).optional(),
    restOfWorld: z.boolean().optional(),
  })
  .passthrough();
export type CountryAvailability = z.infer<typeof countryAvailabilitySchema>;

/**
 * Production must be sold only where the catalog has prices, or the paywall
 * has nothing to sell. Throws on any other country (or "rest of the world");
 * returns the catalog markets production is missing, which is only a warning.
 */
export function checkProductionCountries(
  availability: CountryAvailability,
  markets: readonly string[]
): { missing: string[] } {
  const countries = (availability.countries ?? []).map((c) => c.countryCode);
  const extra = countries.filter((c) => !markets.includes(c));
  if (availability.restOfWorld || extra.length > 0) {
    throw new Error(
      `Production is available in ${availability.restOfWorld ? "the rest of the world" : extra.join(", ")}, ` +
        `but the store catalog sells only in ${markets.join(", ")}. Fix Production → Countries / regions in Play Console first.`
    );
  }
  return { missing: markets.filter((m) => !countries.includes(m)) };
}

/**
 * Whose credential reads or changes production: `storybloom-play-production`'s
 * (`PLAY_PRODUCTION_SA_PATH`, set only by the promote workflow), or for a dry
 * run without it, the read-only key. Never the store-catalog (`write`) or build
 * (`release`) key sets: CI uses both automatically on merges, next to
 * dependency code, so neither may hold Play production rights.
 */
export type ProductionCredentials = "production" | "read";

export function productionCredentials(
  configured: { production: boolean; read: boolean },
  dryRun: boolean
): ProductionCredentials {
  if (configured.production) return "production";
  if (dryRun && configured.read) return "read";
  throw new Error(
    dryRun
      ? "A dry run needs PLAY_PRODUCTION_SA_PATH (the promote workflow sets it) or the read-only GOOGLE_PLAY_READ_SA_PATH."
      : "Changing production needs PLAY_PRODUCTION_SA_PATH, which only the Promote Android to production workflow sets. " +
          "Run that workflow; the store-catalog and release keys never change production."
  );
}

export interface ProductionResult {
  plan: ProductionPlan;
  missingMarkets: string[];
  dryRun: boolean;
  /** How Play took the commit; null on a dry run, which commits nothing. */
  review: PlayReview | null;
}

/** Plan the change against Play and, unless this is a dry run, commit it. */
export async function changeProduction(
  play: PlayClient,
  action: ProductionAction,
  opts: { dryRun: boolean; markets: readonly string[] }
): Promise<ProductionResult> {
  const editId = await openEdit(play);
  let committed = false;
  try {
    const [alpha, production, availability] = await Promise.all([
      play.call(`/edits/${editId}/tracks/alpha`).then((t) => trackSchema.parse(t).releases ?? []),
      play
        .call(`/edits/${editId}/tracks/production`)
        .then((t) => trackSchema.parse(t).releases ?? []),
      play
        .call(`/edits/${editId}/countryAvailability/production`)
        .then((c) => countryAvailabilitySchema.parse(c ?? {})),
    ]);
    const { missing } = checkProductionCountries(availability, opts.markets);
    const plan = planProduction({ alpha, production }, action);
    if (opts.dryRun) return { plan, missingMarkets: missing, dryRun: true, review: null };

    await play.call(`/edits/${editId}/tracks/production`, {
      method: "PUT",
      json: { track: "production", releases: plan.releases },
    });
    const review = await commitEdit(play, editId);
    committed = true;
    return { plan, missingMarkets: missing, dryRun: false, review };
  } finally {
    // A committed edit no longer exists; every other exit leaves nothing behind.
    if (!committed) await discardEdit(play, editId);
  }
}
