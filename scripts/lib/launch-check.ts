/**
 * Pure parts of scripts/launch-check.ts: argument parsing and every launch
 * rule. No I/O; tested in scripts/lib/__tests__/launch-check.test.ts.
 *
 * Two stages, matching runbook step 11:
 * - `submit`: before pressing Submit for Review. Legal facts filled, review
 *   screenshot in the catalog, notes and listing valid, the demo account
 *   ready for the reviewer.
 * - `release`: after Apple approves, before flipping BILLING_ENFORCEMENT=on.
 *   Everything above, plus both products `for_sale`, APP_STORE_ID set, and a
 *   week of shadow data in production.
 *
 * Both stages also say which native stores the launch covers (spec Phase 7:
 * iOS-first, Google Play off until `googlePlay: true`), and block a Google
 * Play link on the web paywall that the catalog says isn't live.
 */
import {
  isCompActive,
  isSubscriptionActive,
  type CompFacts,
  type SubscriptionFacts,
} from '../../lib/billing/access'
import { FREE_STORY_LIMIT } from '../../lib/billing/plans'

export type LaunchStage = 'submit' | 'release'
export type CheckLevel = 'pass' | 'warn' | 'fail'

export interface CheckResult {
  name: string
  level: CheckLevel
  detail: string
}

export interface LaunchCommand {
  stage: LaunchStage
  /** Production's env file (service role, read-only use). Optional: without it only the repo is checked. */
  envFile: string | null
  /** The App Review demo account; falls back to APP_REVIEW_DEMO_ACCOUNT. */
  demoEmail: string | null
}

export const LAUNCH_USAGE = `Usage:
  npm run launch:check -- --stage submit|release [--env-file <path>] [--demo-email <address>]

  --stage       submit: before Submit for Review. release: after approval,
                before BILLING_ENFORCEMENT=on (runbook step 11).
  --env-file    Production's env file (NEXT_PUBLIC_SUPABASE_URL and
                SUPABASE_SERVICE_ROLE_KEY). Adds the production checks: comps,
                the demo account, webhook rows, shadow data, the Phase 5
                migration. Read-only.
  --demo-email  The demo account's sign-in email. Defaults to
                APP_REVIEW_DEMO_ACCOUNT from the environment.`

function value(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return undefined
  const v = argv[i + 1]
  if (v === undefined || v.startsWith('--')) throw new Error(`--${name} needs a value`)
  return v
}

/** Parse argv (after the script name). Throws a readable error on misuse. */
export function parseLaunchArgs(argv: readonly string[], env: Record<string, string | undefined> = {}): LaunchCommand {
  const known = new Set(['--stage', '--env-file', '--demo-email'])
  for (const a of argv) {
    if (a.startsWith('--') && !known.has(a)) throw new Error(`unknown option ${a}`)
  }
  const stage = value(argv, 'stage')
  if (stage !== 'submit' && stage !== 'release') throw new Error('--stage must be submit or release')
  const demo = (value(argv, 'demo-email') ?? env.APP_REVIEW_DEMO_ACCOUNT ?? '').trim().toLowerCase()
  return { stage, envFile: value(argv, 'env-file') ?? null, demoEmail: demo || null }
}

// ---------------------------------------------------------------------------
// Repo checks

export interface ProductFacts {
  id: string
  status: 'draft' | 'for_sale' | 'legacy'
  /** Repo path, or null when the catalog has none. */
  reviewScreenshot: string | null
  /** Whether that path exists on disk. */
  screenshotExists: boolean
}

export interface RepoFacts {
  /** Names of lib/legal.ts values still in [BRACKETS]. */
  legalPlaceholders: string[]
  appStoreId: string | null
  products: ProductFacts[]
  releaseNotesProblems: string[]
  reviewNotesProblems: string[]
  listingProblems: string[]
  /** `googlePlay` in lib/billing/store-catalog.ts. */
  googlePlay: boolean
  /** `PLAY_STORE_LISTED` in lib/billing/storeLinks.ts: the web paywall links to Play. */
  playStoreListed: boolean
}

const pass = (name: string, detail: string): CheckResult => ({ name, level: 'pass', detail })
const warn = (name: string, detail: string): CheckResult => ({ name, level: 'warn', detail })
const fail = (name: string, detail: string): CheckResult => ({ name, level: 'fail', detail })

function problems(name: string, list: string[], okDetail: string): CheckResult {
  return list.length ? fail(name, list.join('; ')) : pass(name, okDetail)
}

export function repoChecks(f: RepoFacts, stage: LaunchStage): CheckResult[] {
  const results: CheckResult[] = []

  results.push(
    f.legalPlaceholders.length
      ? fail(
          'Legal facts',
          `lib/legal.ts still has placeholders: ${f.legalPlaceholders.join(', ')}. The Privacy Policy and Terms show "Draft" until they're filled.`
        )
      : pass('Legal facts', 'lib/legal.ts has no placeholders')
  )

  const appStoreIdCheck = 'App Store id'
  if (f.appStoreId) results.push(pass(appStoreIdCheck, `APP_STORE_ID is ${f.appStoreId}`))
  else {
    const detail =
      'APP_STORE_ID in lib/billing/storeLinks.ts is null, so the web paywall can only say "search the App Store". Copy it from App Store Connect → App Information → Apple ID.'
    results.push(stage === 'release' ? fail(appStoreIdCheck, detail) : warn(appStoreIdCheck, detail))
  }

  const sold = f.products.filter((p) => p.status !== 'legacy')
  const noShot = sold.filter((p) => !p.reviewScreenshot)
  const missingFile = sold.filter((p) => p.reviewScreenshot && !p.screenshotExists)
  if (noShot.length) {
    results.push(
      fail(
        'Review screenshot',
        `no reviewScreenshot for ${noShot.map((p) => p.id).join(', ')} in lib/billing/store-catalog.ts. Apple won't review a subscription without one (runbook step 9).`
      )
    )
  } else if (missingFile.length) {
    results.push(
      fail('Review screenshot', missingFile.map((p) => `${p.reviewScreenshot} (for ${p.id}) doesn't exist`).join('; '))
    )
  } else {
    results.push(pass('Review screenshot', 'every sold product has one'))
  }

  const drafts = sold.filter((p) => p.status === 'draft')
  if (stage === 'release') {
    results.push(
      drafts.length
        ? fail(
            'Products for sale',
            `${drafts.map((p) => p.id).join(', ')} still draft. Once Apple approves them, set status: 'for_sale' in lib/billing/store-catalog.ts and merge.`
          )
        : pass('Products for sale', 'every sold product is for_sale')
    )
  } else {
    results.push(
      drafts.length === sold.length
        ? pass('Products for sale', 'all draft, as they should be until Apple approves them')
        : warn('Products for sale', 'some products are already for_sale before submission; fine only if Apple already approved them')
    )
  }

  results.push(googlePlayCheck(f))
  results.push(problems('Release notes', f.releaseNotesProblems, 'store-assets/release-notes/en-US.txt is valid'))
  results.push(problems('App Review notes', f.reviewNotesProblems, 'store-assets/app-review/notes.txt is valid'))
  results.push(problems('Store listing', f.listingProblems, 'store-assets/listing/en-US is valid'))
  return results
}

/** Which stores this launch covers, and whether the web paywall's Play link agrees. */
function googlePlayCheck(f: RepoFacts): CheckResult {
  const name = 'Google Play'
  if (!f.googlePlay) {
    return f.playStoreListed
      ? fail(
          name,
          'PLAY_STORE_LISTED is true in lib/billing/storeLinks.ts, but googlePlay is false in lib/billing/store-catalog.ts: the web paywall would link to a Play listing nothing publishes.'
        )
      : pass(name, 'off: this launch is iOS only, and the web paywall offers the App Store only (runbook "Turning on Android" for later)')
  }
  return f.playStoreListed
    ? pass(name, 'on, and the web paywall links to the Play listing')
    : warn(
        name,
        'on, but PLAY_STORE_LISTED is false in lib/billing/storeLinks.ts, so the web paywall links to the App Store only. Set it once the app is live on Play production.'
      )
}

// ---------------------------------------------------------------------------
// Production checks

export type DemoFacts =
  | { kind: 'not_given' }
  | { kind: 'not_found' }
  | { kind: 'found'; comp: CompFacts | null; subscription: SubscriptionFacts | null; storiesUsed: number }

export interface ProdFacts {
  /** The Phase 5 tombstone migration is applied (free_tier_tombstones exists). */
  tombstonesMigrated: boolean
  activeComps: number
  /** subscriptions rows of any status: proof the webhook has written at least once. */
  subscriptionRows: number
  /** The oldest ledger row recorded under shadow, or null. */
  firstShadowAt: string | null
  /** The enforcement mode on the newest ledger row that records one. */
  latestEnforcement: string | null
  demo: DemoFacts
}

/** Days of shadow data the spec asks for before `on` (Testing section). */
export const SHADOW_DAYS_BEFORE_ON = 7

export function prodChecks(f: ProdFacts, stage: LaunchStage, now: Date): CheckResult[] {
  const results: CheckResult[] = []

  results.push(
    f.tombstonesMigrated
      ? pass('Free-tier tombstones', 'migration applied')
      : fail(
          'Free-tier tombstones',
          "free_tier_tombstones doesn't exist: the Phase 5 migration hasn't reached production. Deleting and re-creating an account would reset the free stories."
        )
  )

  results.push(
    f.activeComps > 0
      ? pass('Comps', `${f.activeComps} active comp(s)`)
      : warn('Comps', 'no active comps: your family will see the paywall once enforcement is on. scripts/comp-account.ts --list')
  )

  results.push(
    f.subscriptionRows > 0
      ? pass('Webhook', `${f.subscriptionRows} subscriptions row(s): the RevenueCat webhook has written`)
      : (stage === 'release' ? fail : warn)(
          'Webhook',
          'no subscriptions rows at all: the webhook has never written one. Run the sandbox matrix (runbook 10.5) and check RevenueCat → Integrations → Webhook deliveries.'
        )
  )

  const shadowDays = f.firstShadowAt ? (now.getTime() - Date.parse(f.firstShadowAt)) / 86_400_000 : 0
  const shadowName = 'Shadow data'
  if (!f.firstShadowAt) {
    results.push(
      (stage === 'release' ? fail : warn)(
        shadowName,
        'no ledger row was recorded under shadow. Set BILLING_ENFORCEMENT=shadow in Vercel and redeploy (runbook, after the Phase 3 deploy).'
      )
    )
  } else if (shadowDays < SHADOW_DAYS_BEFORE_ON) {
    results.push(
      warn(
        shadowName,
        `${shadowDays.toFixed(1)} days of shadow data; the spec asks for ${SHADOW_DAYS_BEFORE_ON} before \`on\`. Check \`npm run billing:report\`.`
      )
    )
  } else {
    results.push(pass(shadowName, `${Math.floor(shadowDays)} days of shadow data. Read \`npm run billing:report\` before flipping on.`))
  }
  if (f.latestEnforcement) {
    results.push(
      f.latestEnforcement === 'off'
        ? warn('Enforcement', 'the newest ledger row says BILLING_ENFORCEMENT=off')
        : pass('Enforcement', `the newest ledger row says BILLING_ENFORCEMENT=${f.latestEnforcement}`)
    )
  }

  const demoName = 'Demo account'
  const d = f.demo
  if (d.kind === 'not_given') {
    results.push(
      (stage === 'submit' ? fail : warn)(demoName, 'not checked: pass --demo-email or set APP_REVIEW_DEMO_ACCOUNT')
    )
  } else if (d.kind === 'not_found') {
    results.push(fail(demoName, 'no account with that email in production (runbook step 9)'))
  } else {
    const blockers: string[] = []
    if (isCompActive(d.comp, now)) blockers.push('it has an active comp, so the reviewer would never see the paywall')
    if (isSubscriptionActive(d.subscription, now)) blockers.push('it has an active subscription, so the reviewer would never see the paywall')
    if (d.storiesUsed >= FREE_STORY_LIMIT) {
      blockers.push(`its ${FREE_STORY_LIMIT} free stories are used: run npm run billing:reset-demo`)
    }
    if (blockers.length) results.push((stage === 'submit' ? fail : warn)(demoName, blockers.join('; ')))
    else if (d.storiesUsed > 0)
      results.push(
        warn(
          demoName,
          `${d.storiesUsed} of ${FREE_STORY_LIMIT} free stories used; the notes promise them unused. npm run billing:reset-demo`
        )
      )
    else results.push(pass(demoName, 'not comped, no subscription, free stories unused'))
  }

  return results
}

// ---------------------------------------------------------------------------
// Output

const ICON: Record<CheckLevel, string> = { pass: '✓', warn: '!', fail: '✗' }

export function summarize(results: readonly CheckResult[]): { lines: string[]; failed: number; warned: number } {
  const failed = results.filter((r) => r.level === 'fail').length
  const warned = results.filter((r) => r.level === 'warn').length
  const lines = results.map((r) => `${ICON[r.level]} ${r.name}: ${r.detail}`)
  lines.push('', failed ? `${failed} blocking, ${warned} to check.` : warned ? `Ready, with ${warned} to check.` : 'Ready.')
  return { lines, failed, warned }
}
