/**
 * Who may use what: the single source of truth for billing access.
 * See docs/proposals/app-store-launch-and-subscriptions.md → "Access states"
 * and "Phase 3 implementation notes".
 *
 * Layout:
 * - Pure (unit-tested in access.test.ts): isSubscriptionActive, isCompActive,
 *   resolveAccessState, summarizeAccess, evaluateFeature, decideAccess,
 *   reasonForReservationBlock, subscriptionRequiredBody, parseAccessFacts.
 * - Orchestrators with an injected reader: getAccess, requireAccess. The real
 *   reader (./accessReader) makes one service-role RPC, billing_access_facts.
 *
 * Story generation, pet portraits and scavenger photo checks are counted by
 * `reserve_usage` in SQL, which applies the same "Premium" rule
 * (billing_premium_source). Keep isSubscriptionActive/isCompActive in step
 * with it.
 *
 * Types only cross into client code (Phase 4's useAccess); the functions are
 * server-side.
 */
import { subscriptionRequiredMessage } from './messages'
import {
  DAILY_STORY_CAP,
  ENTITLEMENT_ID,
  FREE_STORY_LIMIT,
  MONTHLY_STORY_CAP,
  getEnforcementMode,
  type EnforcementMode,
  type PaywalledFeature,
  type UsageFeature,
} from './plans'
import type { BlockReason } from './reservation'

// ---------------------------------------------------------------------------
// Types

/** RevenueCat store names. Open-ended: RevenueCat adds stores. */
export type Store = 'app_store' | 'play_store' | 'promotional' | 'rc_billing' | (string & {})

export type AccessState =
  | {
      kind: 'premium'
      source: 'subscription' | 'comp'
      productId?: string
      store?: Store
      expiresAt?: string
      willRenew?: boolean
    }
  | { kind: 'trial'; freeStoriesUsed: number; freeStoriesLimit: number }
  | { kind: 'locked'; reason: LockedReason }

export type LockedReason = 'free_stories_used' | 'subscription_expired'

export interface AccessSummary {
  state: AccessState
  /** Stories this UTC month (subscribers' fair-use message). */
  storiesThisMonth: number
  monthlyCap: number
  enforcement: EnforcementMode
}

/**
 * Every `reason` a 402 `subscription_required` can carry.
 * - free_stories_used:    the 3 free stories are used (or, on a story request, in flight)
 * - subscription_expired: the account had a subscription and it lapsed
 * - free_limit_reached:   a free-tier game cap (1 pet portrait, 20 photo checks)
 * - daily_cap / monthly_cap: subscriber fair use
 */
export type AccessBlockReason = LockedReason | 'free_limit_reached' | 'daily_cap' | 'monthly_cap'

/** The `subscriptions` row fields access depends on. */
export interface SubscriptionFacts {
  entitlement_id: string
  product_id: string | null
  store: string | null
  status: string
  period_start: string | null
  period_end: string | null
  will_renew: boolean | null
}

export interface CompFacts {
  reason: string | null
  expires_at: string | null
}

export interface StoryCounts {
  /** Lifetime succeeded stories (backfilled ones included). */
  succeeded: number
  /** Reserved in the last 10 minutes: being generated right now. */
  inFlight: number
  /** Succeeded + in flight, this UTC month. */
  month: number
  /** Succeeded + in flight, this UTC day. */
  day: number
}

export interface AccessFacts {
  subscription: SubscriptionFacts | null
  comp: CompFacts | null
  stories: StoryCounts
}

// ---------------------------------------------------------------------------
// Pure rules

/** Statuses that grant access while period_end hasn't passed. */
const ACTIVE_STATUSES = new Set(['active', 'in_grace_period'])

function isFuture(iso: string | null, now: Date): boolean {
  if (iso === null) return true
  const t = Date.parse(iso)
  return Number.isFinite(t) && t > now.getTime()
}

/**
 * "Active": status `active` or `in_grace_period`, AND period_end null (a
 * non-expiring entitlement) or after `now`. A cancelled subscriber keeps
 * `active` until period_end. Same rule as SQL billing_premium_source.
 */
export function isSubscriptionActive(row: SubscriptionFacts | null, now: Date): boolean {
  if (!row || row.entitlement_id !== ENTITLEMENT_ID) return false
  return ACTIVE_STATUSES.has(row.status) && isFuture(row.period_end, now)
}

/** A comp counts until expires_at; null never expires. */
export function isCompActive(row: CompFacts | null, now: Date): boolean {
  return row !== null && isFuture(row.expires_at, now)
}

/**
 * Premium (subscription first, then comp) → trial while fewer than
 * FREE_STORY_LIMIT stories have succeeded → locked.
 *
 * A lapsed subscriber is counted exactly as reserve_usage counts them: every
 * succeeded story (Premium-era ones too) uses up the free allowance, so in
 * practice they're `locked` with `subscription_expired`. One who made fewer
 * than 3 stories before lapsing is back on `trial` for the rest.
 */
export function resolveAccessState(facts: AccessFacts, now: Date): AccessState {
  const { subscription, comp, stories } = facts
  if (subscription && isSubscriptionActive(subscription, now)) {
    return {
      kind: 'premium',
      source: 'subscription',
      ...(subscription.product_id ? { productId: subscription.product_id } : {}),
      ...(subscription.store ? { store: subscription.store } : {}),
      ...(subscription.period_end ? { expiresAt: subscription.period_end } : {}),
      ...(subscription.will_renew !== null ? { willRenew: subscription.will_renew } : {}),
    }
  }
  if (isCompActive(comp, now)) {
    return {
      kind: 'premium',
      source: 'comp',
      ...(comp?.expires_at ? { expiresAt: comp.expires_at } : {}),
    }
  }
  if (stories.succeeded < FREE_STORY_LIMIT) {
    return { kind: 'trial', freeStoriesUsed: stories.succeeded, freeStoriesLimit: FREE_STORY_LIMIT }
  }
  return { kind: 'locked', reason: subscription ? 'subscription_expired' : 'free_stories_used' }
}

export function summarizeAccess(facts: AccessFacts, mode: EnforcementMode, now: Date): AccessSummary {
  return {
    state: resolveAccessState(facts, now),
    storiesThisMonth: facts.stories.month,
    monthlyCap: MONTHLY_STORY_CAP,
    enforcement: mode,
  }
}

export type FeatureEvaluation = { allowed: true } | { allowed: false; reason: AccessBlockReason }

/**
 * Would this feature be allowed right now, ignoring the enforcement mode?
 * - locked: nothing paywalled is allowed.
 * - story: trial stops at FREE_STORY_LIMIT counting in-flight generations;
 *   Premium stops at the daily, then the monthly, fair-use cap.
 * - everything else: allowed for trial and Premium (the game caps are counted
 *   by reserve_usage, which knows the per-feature counts).
 */
export function evaluateFeature(
  state: AccessState,
  stories: StoryCounts,
  feature: PaywalledFeature
): FeatureEvaluation {
  if (state.kind === 'locked') return { allowed: false, reason: state.reason }
  if (feature !== 'story') return { allowed: true }
  if (state.kind === 'trial') {
    return stories.succeeded + stories.inFlight >= FREE_STORY_LIMIT
      ? { allowed: false, reason: 'free_stories_used' }
      : { allowed: true }
  }
  if (stories.day >= DAILY_STORY_CAP) return { allowed: false, reason: 'daily_cap' }
  if (stories.month >= MONTHLY_STORY_CAP) return { allowed: false, reason: 'monthly_cap' }
  return { allowed: true }
}

export type AccessDecision =
  | { kind: 'allow' }
  /** shadow: would have been blocked; allowed and logged. */
  | { kind: 'allow_shadow'; reason: AccessBlockReason }
  | { kind: 'block'; reason: AccessBlockReason }

export function decideAccess(evaluation: FeatureEvaluation, mode: EnforcementMode): AccessDecision {
  if (evaluation.allowed || mode === 'off') return { kind: 'allow' }
  if (mode === 'shadow') return { kind: 'allow_shadow', reason: evaluation.reason }
  return { kind: 'block', reason: evaluation.reason }
}

/** reserve_usage's reasons in the 402 vocabulary. */
export function reasonForReservationBlock(reason: BlockReason, feature: UsageFeature): AccessBlockReason {
  if (reason === 'trial_limit') return feature === 'story' ? 'free_stories_used' : 'free_limit_reached'
  return reason
}

/** The 402 body. `message` is parent-facing copy for clients that show it. */
export function subscriptionRequiredBody(reason: AccessBlockReason) {
  return { error: 'subscription_required' as const, reason, message: subscriptionRequiredMessage(reason) }
}

export function subscriptionRequiredResponse(reason: AccessBlockReason): Response {
  return Response.json(subscriptionRequiredBody(reason), { status: 402 })
}

/** `enforcement: on` and the facts can't be read: fail closed, retryably. */
export function accessUnavailableResponse(): Response {
  return Response.json(
    {
      error: 'access_unavailable',
      message: "We couldn't check your StoryBloom plan just now. Please try again in a moment.",
    },
    { status: 503 }
  )
}

// ---------------------------------------------------------------------------
// Parsing the RPC payload

function int(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0
}
function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

/** Narrows billing_access_facts' jsonb. Null for anything that isn't the shape. */
export function parseAccessFacts(data: unknown): AccessFacts | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  if (!d.stories || typeof d.stories !== 'object') return null
  const s = d.stories as Record<string, unknown>

  let subscription: SubscriptionFacts | null = null
  if (d.subscription && typeof d.subscription === 'object') {
    const r = d.subscription as Record<string, unknown>
    const entitlement = str(r.entitlement_id)
    const status = str(r.status)
    if (entitlement && status) {
      subscription = {
        entitlement_id: entitlement,
        product_id: str(r.product_id),
        store: str(r.store),
        status,
        period_start: str(r.period_start),
        period_end: str(r.period_end),
        will_renew: typeof r.will_renew === 'boolean' ? r.will_renew : null,
      }
    }
  }

  let comp: CompFacts | null = null
  if (d.comp && typeof d.comp === 'object') {
    const r = d.comp as Record<string, unknown>
    comp = { reason: str(r.reason), expires_at: str(r.expires_at) }
  }

  return {
    subscription,
    comp,
    stories: { succeeded: int(s.succeeded), inFlight: int(s.in_flight), month: int(s.month), day: int(s.day) },
  }
}

// ---------------------------------------------------------------------------
// Orchestrators

export interface AccessReader {
  /** Null when the facts can't be read (missing config, function, network). */
  facts(userId: string): Promise<AccessFacts | null>
}

export interface AccessDeps {
  reader?: AccessReader
  mode?: EnforcementMode
  now?: () => Date
  log?: (message: string, fields: Record<string, unknown>) => void
}

async function defaultReader(): Promise<AccessReader> {
  const { createSupabaseAccessReader } = await import('./accessReader')
  return createSupabaseAccessReader()
}

/**
 * The caller's AccessSummary, for GET /api/billing/access. Null when the facts
 * can't be read; the route answers 503 then.
 */
export async function getAccess(userId: string, deps: AccessDeps = {}): Promise<AccessSummary | null> {
  const reader = deps.reader ?? (await defaultReader())
  const facts = await reader.facts(userId)
  if (!facts) return null
  return summarizeAccess(facts, deps.mode ?? getEnforcementMode(), (deps.now ?? (() => new Date()))())
}

/**
 * Gate for an API route, after it has verified the user with auth.getUser().
 * Returns null to proceed, or the Response to send (402, or 503 when `on`
 * can't read the facts).
 *
 * - off:    proceeds without reading anything.
 * - shadow: reads, never blocks; logs what would have been blocked (ids and
 *           reasons only). Unreadable facts proceed.
 * - on:     blocks with 402 `{ error: 'subscription_required', reason }`.
 */
export async function requireAccess(
  userId: string,
  feature: PaywalledFeature,
  deps: AccessDeps = {}
): Promise<Response | null> {
  const mode = deps.mode ?? getEnforcementMode()
  if (mode === 'off') return null
  const log = deps.log ?? ((message, fields) => console.warn(message, fields))

  let facts: AccessFacts | null = null
  try {
    const reader = deps.reader ?? (await defaultReader())
    facts = await reader.facts(userId)
  } catch (err) {
    console.error('requireAccess: reading access failed', { userId, feature, error: String(err) })
  }
  if (!facts) {
    if (mode === 'on') return accessUnavailableResponse()
    log('[billing:shadow] access facts unavailable; allowed', { userId, feature })
    return null
  }

  const now = (deps.now ?? (() => new Date()))()
  const state = resolveAccessState(facts, now)
  const decision = decideAccess(evaluateFeature(state, facts.stories, feature), mode)
  switch (decision.kind) {
    case 'allow':
      return null
    case 'allow_shadow':
      log('[billing:shadow] would block', { userId, feature, reason: decision.reason, access: state.kind })
      return null
    case 'block':
      return subscriptionRequiredResponse(decision.reason)
  }
}
