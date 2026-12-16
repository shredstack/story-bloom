/**
 * Pure parts of scripts/usage-report.ts: the numbers to read before
 * BILLING_ENFORCEMENT=on (spec "Testing": a week of shadow data, compared with
 * the doc). No I/O; tested in scripts/lib/__tests__/usage-report.test.ts.
 *
 * It answers:
 * - What does a story really cost? Text tokens × the model's price, plus
 *   images × a per-image estimate, over every story attempt (failed ones spent
 *   money too), divided by the stories saved.
 * - How many families would hit a limit? `meta.would_block` rows by reason,
 *   and the distinct accounts behind them.
 * - Is the fair-use cap in the right place? Stories per account in the window.
 *
 * Rows the ledger made up rather than recorded are left out: the D5 backfill
 * (`meta.backfill`) and free-tier tombstone carry-overs (`meta.carried_over`).
 */

/** USD per million tokens. List prices; check before relying on them (spec "Unit costs"). */
export const TEXT_PRICES: Record<string, { input: number; output: number }> = {
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
}

/** USD per image, an estimate per model and quality (spec "Unit costs"). */
export const IMAGE_PRICES: Record<string, number> = {
  'gpt-image-1:medium': 0.042,
  'gpt-image-1:low': 0.011,
  'gpt-image-1:high': 0.167,
  'dall-e-3:standard': 0.04,
}

/** The spec's estimate per story, to compare against. */
export const SPEC_COST_PER_STORY = 0.06

export interface LedgerRow {
  user_id: string
  feature: string
  status: string
  access_kind: string
  created_at: string
  meta: Record<string, unknown> | null
}

export interface FeatureLine {
  feature: string
  succeeded: number
  failed: number
  reserved: number
  accounts: number
}

export interface StoryCost {
  attempts: number
  saved: number
  textUsd: number
  imageUsd: number
  /** (text + image) / saved; null with nothing saved. */
  perSavedStory: number | null
  /** Models (or model:quality) seen without a price in the tables above. */
  unpriced: string[]
}

export interface WouldBlockLine {
  feature: string
  reason: string
  rows: number
  accounts: number
}

export interface UsageReport {
  rows: number
  features: FeatureLine[]
  storyCost: StoryCost
  wouldBlock: WouldBlockLine[]
  /** Saved stories per account in the window, highest first. */
  storiesPerAccount: { max: number; p50: number; p90: number; accounts: number }
  enforcement: Record<string, number>
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** Recorded usage only: not the D5 backfill or tombstone carry-overs. */
export function isRecorded(row: LedgerRow): boolean {
  return !row.meta?.backfill && !row.meta?.carried_over
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[i]!
}

export function buildReport(all: readonly LedgerRow[]): UsageReport {
  const rows = all.filter(isRecorded)

  const byFeature = new Map<string, { line: FeatureLine; users: Set<string> }>()
  for (const r of rows) {
    let entry = byFeature.get(r.feature)
    if (!entry) {
      entry = { line: { feature: r.feature, succeeded: 0, failed: 0, reserved: 0, accounts: 0 }, users: new Set() }
      byFeature.set(r.feature, entry)
    }
    if (r.status === 'succeeded' || r.status === 'failed' || r.status === 'reserved') entry.line[r.status] += 1
    entry.users.add(r.user_id)
  }
  const features = [...byFeature.values()]
    .map(({ line, users }) => ({ ...line, accounts: users.size }))
    .sort((a, b) => a.feature.localeCompare(b.feature))

  const unpriced = new Set<string>()
  let textUsd = 0
  let imageUsd = 0
  const stories = rows.filter((r) => r.feature === 'story' && r.status !== 'reserved')
  for (const r of stories) {
    const m = r.meta ?? {}
    const textModel = str(m.text_model)
    if (textModel && (num(m.input_tokens) || num(m.output_tokens))) {
      const price = TEXT_PRICES[textModel]
      if (price) textUsd += (num(m.input_tokens) * price.input + num(m.output_tokens) * price.output) / 1_000_000
      else unpriced.add(textModel)
    }
    const images = num(m.images_generated)
    if (images > 0) {
      const key = `${str(m.image_model) ?? 'unknown'}:${str(m.image_quality) ?? 'standard'}`
      const each = IMAGE_PRICES[key]
      if (each !== undefined) imageUsd += images * each
      else unpriced.add(key)
    }
  }
  const saved = stories.filter((r) => r.status === 'succeeded').length

  const blocks = new Map<string, { line: WouldBlockLine; users: Set<string> }>()
  for (const r of rows) {
    const reason = str(r.meta?.would_block)
    if (!reason) continue
    const key = `${r.feature}\u0000${reason}`
    let entry = blocks.get(key)
    if (!entry) {
      entry = { line: { feature: r.feature, reason, rows: 0, accounts: 0 }, users: new Set() }
      blocks.set(key, entry)
    }
    entry.line.rows += 1
    entry.users.add(r.user_id)
  }
  const wouldBlock = [...blocks.values()]
    .map(({ line, users }) => ({ ...line, accounts: users.size }))
    .sort((a, b) => b.rows - a.rows)

  const perAccount = new Map<string, number>()
  for (const r of stories) if (r.status === 'succeeded') perAccount.set(r.user_id, (perAccount.get(r.user_id) ?? 0) + 1)
  const counts = [...perAccount.values()].sort((a, b) => a - b)

  const enforcement: Record<string, number> = {}
  for (const r of rows) {
    const mode = str(r.meta?.enforcement) ?? 'unrecorded'
    enforcement[mode] = (enforcement[mode] ?? 0) + 1
  }

  return {
    rows: rows.length,
    features,
    storyCost: {
      attempts: stories.length,
      saved,
      textUsd,
      imageUsd,
      perSavedStory: saved ? (textUsd + imageUsd) / saved : null,
      unpriced: [...unpriced].sort(),
    },
    wouldBlock,
    storiesPerAccount: {
      max: counts.at(-1) ?? 0,
      p50: percentile(counts, 50),
      p90: percentile(counts, 90),
      accounts: counts.length,
    },
    enforcement,
  }
}

const usd = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`

export function renderReport(r: UsageReport, days: number): string[] {
  const lines: string[] = [`Last ${days} day(s): ${r.rows} ledger row(s) (backfill and carry-overs left out).`, '']

  lines.push('Usage by feature (succeeded / failed / in flight, accounts):')
  if (!r.features.length) lines.push('  none')
  for (const f of r.features) {
    lines.push(`  ${f.feature.padEnd(18)} ${f.succeeded} / ${f.failed} / ${f.reserved}, ${f.accounts} account(s)`)
  }

  const c = r.storyCost
  lines.push('', 'Story cost:')
  lines.push(`  ${c.attempts} attempt(s), ${c.saved} saved. Text ${usd(c.textUsd)}, images ${usd(c.imageUsd)}.`)
  if (c.perSavedStory !== null) {
    const ratio = c.perSavedStory / SPEC_COST_PER_STORY
    lines.push(`  ${usd(c.perSavedStory)} per saved story (the spec estimates ${usd(SPEC_COST_PER_STORY)}: ${(ratio * 100).toFixed(0)}%).`)
  }
  if (c.unpriced.length) lines.push(`  ! No price for: ${c.unpriced.join(', ')}. Add it to scripts/lib/usage-report.ts.`)

  lines.push('', 'Would have been blocked (shadow):')
  if (!r.wouldBlock.length) lines.push('  nothing')
  for (const w of r.wouldBlock) lines.push(`  ${w.feature} ${w.reason}: ${w.rows} time(s), ${w.accounts} account(s)`)

  const s = r.storiesPerAccount
  lines.push('', `Saved stories per account: ${s.accounts} account(s), median ${s.p50}, 90th percentile ${s.p90}, max ${s.max}.`)

  lines.push('', `Enforcement recorded: ${Object.entries(r.enforcement).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`)
  return lines
}

/** `--days N`, a whole number from 1 to 90 (default 7), and the required `--env-file`. */
export function parseReportArgs(argv: readonly string[]): { envFile: string; days: number } {
  const known = new Set(['--env-file', '--days'])
  for (const a of argv) if (a.startsWith('--') && !known.has(a)) throw new Error(`unknown option ${a}`)
  const get = (name: string) => {
    const i = argv.indexOf(`--${name}`)
    if (i < 0) return undefined
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new Error(`--${name} needs a value`)
    return v
  }
  const envFile = get('env-file')
  if (!envFile) throw new Error('--env-file is required: name the environment explicitly')
  const raw = get('days') ?? '7'
  const days = /^\d+$/.test(raw) ? Number(raw) : NaN
  if (!(days >= 1 && days <= 90)) throw new Error(`--days must be a whole number from 1 to 90 (got "${raw}")`)
  return { envFile, days }
}

export const REPORT_USAGE = `Usage:
  npm run billing:report -- --env-file <path> [--days 7]

  --env-file  REQUIRED. NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
              of the project to read. Read-only.
  --days      The window, 1–90 days back from now. Default 7.`
