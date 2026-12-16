#!/usr/bin/env tsx
/**
 * What the usage ledger says about cost and limits, for the decision to flip
 * BILLING_ENFORCEMENT=on (spec Phase 5; runbook step 11). Read-only.
 *
 *   npm run billing:report -- --env-file ~/.storybloom/keys/prod.env
 *   npm run billing:report -- --env-file ~/.storybloom/keys/prod.env --days 14
 *
 * Prints counts only: no user ids or emails.
 */
import { adminClientFromEnvFile } from './lib/admin-client'
import { REPORT_USAGE, buildReport, parseReportArgs, renderReport, type LedgerRow } from './lib/usage-report'

const PAGE = 1000

async function main() {
  const { envFile, days } = parseReportArgs(process.argv.slice(2))
  const { db, project } = adminClientFromEnvFile(envFile)
  console.log(`Project: ${project}\n`)

  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const rows: LedgerRow[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('usage_events')
      .select('user_id, feature, status, access_kind, created_at, meta')
      .gte('created_at', since)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`reading usage_events failed: ${error.message}`)
    rows.push(...((data ?? []) as LedgerRow[]))
    if (!data || data.length < PAGE) break
  }

  for (const line of renderReport(buildReport(rows), days)) console.log(line)
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
  if (err instanceof Error && /required|must be|unknown option|needs a value/.test(err.message)) console.error(`\n${REPORT_USAGE}`)
  process.exit(1)
})
