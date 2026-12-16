/**
 * Pure parts of scripts/reset-demo-account.ts: argument parsing and the plan
 * text. No I/O; tested in scripts/lib/__tests__/reset-demo-account.test.ts.
 *
 * The App Review demo account must reach the reviewer with its free stories
 * unused, so they can see the free tier, then the paywall, then a sandbox
 * purchase (spec: "Store compliance blockers" → Demo account). Resetting
 * deletes the account's `usage_events` rows and nothing else: its stories
 * stay in the Library, and a comp or subscription is reported, never touched.
 */
import {
  isCompActive,
  isSubscriptionActive,
  type CompFacts,
  type SubscriptionFacts,
} from '../../lib/billing/access'
import { FREE_STORY_LIMIT } from '../../lib/billing/plans'
import { type CompTarget } from './comp-account'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ResetCommand {
  envFile: string
  target: CompTarget
  apply: boolean
}

export const RESET_USAGE = `Usage:
  npm run billing:reset-demo -- --env-file <path> (--user <uuid> | --email <address>) [--apply]

  --env-file  REQUIRED. The env file naming the project: it must set
              NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
  --apply     Delete the account's usage rows. Without it the script only
              shows what it would do. Stories, comps and subscriptions are
              never touched.`

function value(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return undefined
  const v = argv[i + 1]
  if (v === undefined || v.startsWith('--')) throw new Error(`--${name} needs a value`)
  return v
}

/** Parse argv (after the script name). Throws a readable error on misuse. */
export function parseResetArgs(argv: readonly string[]): ResetCommand {
  const known = new Set(['--env-file', '--user', '--email', '--apply'])
  for (const a of argv) {
    if (a.startsWith('--') && !known.has(a)) throw new Error(`unknown option ${a}`)
  }
  const envFile = value(argv, 'env-file')
  if (!envFile) throw new Error('--env-file is required: name the environment explicitly')
  const user = value(argv, 'user')
  const email = value(argv, 'email')
  if (Boolean(user) === Boolean(email)) throw new Error('give exactly one of --user or --email')
  let target: CompTarget
  if (user) {
    if (!UUID.test(user)) throw new Error('--user must be a user id (UUID)')
    target = { kind: 'user', userId: user.toLowerCase() }
  } else {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email!)) throw new Error('--email does not look like an email address')
    target = { kind: 'email', email: email!.trim().toLowerCase() }
  }
  return { envFile, target, apply: argv.includes('--apply') }
}

export interface ResetFacts {
  /** usage_events rows per feature (every status). */
  usageByFeature: Record<string, number>
  comp: CompFacts | null
  subscription: SubscriptionFacts | null
}

export interface ResetPlan {
  /** Rows the reset deletes. */
  rows: number
  lines: string[]
  /** Things that would stop the reviewer seeing the free tier and the paywall. */
  warnings: string[]
}

export function resetPlan(userId: string, facts: ResetFacts, now: Date): ResetPlan {
  const entries = Object.entries(facts.usageByFeature).filter(([, n]) => n > 0)
  const rows = entries.reduce((sum, [, n]) => sum + n, 0)
  const lines =
    rows === 0
      ? [`${userId} has no usage rows: its ${FREE_STORY_LIMIT} free stories are already unused.`]
      : [
          `delete ${rows} usage row(s) of ${userId} (${entries.map(([f, n]) => `${f}: ${n}`).join(', ')})`,
          `afterwards: ${FREE_STORY_LIMIT} free stories and the free game allowances. Its saved stories stay in the Library.`,
        ]
  const warnings: string[] = []
  if (isCompActive(facts.comp, now)) {
    warnings.push(
      'This account is COMPED, so it never sees the paywall. App Review needs a non-comped account: remove the comp (scripts/comp-account.ts --remove).'
    )
  }
  if (isSubscriptionActive(facts.subscription, now)) {
    warnings.push(
      `This account has an active subscription (${facts.subscription?.store ?? 'unknown store'}, until ${facts.subscription?.period_end?.slice(0, 16) ?? 'no end'}), so it shows Premium. Sandbox subscriptions expire on their own within hours; check again before submitting.`
    )
  }
  return { rows, lines, warnings }
}
