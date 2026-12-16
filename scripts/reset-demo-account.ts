#!/usr/bin/env tsx
/**
 * Give the App Review demo account its free stories back before a
 * submission: deletes its `usage_events` rows and nothing else (stories stay
 * in the Library; comps and subscriptions are only reported). Run it locally
 * with the service role of the environment you name; never commit its
 * arguments, since the repo is public.
 *
 *   npm run billing:reset-demo -- --env-file ~/.storybloom/keys/prod.env --email <demo account>
 *   npm run billing:reset-demo -- --env-file ~/.storybloom/keys/prod.env --email <demo account> --apply
 *
 * Dry run unless --apply; --apply also asks you to type the project host.
 * Runbook: docs/runbooks/app-store-launch-setup.md step 9.
 */
import { adminClientFromEnvFile, confirmHost, resolveUserId } from './lib/admin-client'
import { describeTarget } from './lib/comp-account'
import { RESET_USAGE, parseResetArgs, resetPlan } from './lib/reset-demo-account'
import { ENTITLEMENT_ID } from '../lib/billing/ids'

async function main() {
  const cmd = parseResetArgs(process.argv.slice(2))
  const { db, url, project } = adminClientFromEnvFile(cmd.envFile)
  console.log(`Project: ${project}`)

  const userId = await resolveUserId(db, cmd.target)
  if (!userId) throw new Error(`no user matches ${describeTarget(cmd.target)} in ${project}`)

  const [usage, comp, subscription] = await Promise.all([
    db.from('usage_events').select('feature').eq('user_id', userId),
    db.from('billing_comps').select('reason, expires_at').eq('user_id', userId).maybeSingle(),
    db
      .from('subscriptions')
      .select('entitlement_id, product_id, store, status, period_start, period_end, will_renew')
      .eq('user_id', userId)
      .eq('entitlement_id', ENTITLEMENT_ID)
      .maybeSingle(),
  ])
  for (const [what, r] of [['usage_events', usage], ['billing_comps', comp], ['subscriptions', subscription]] as const) {
    if (r.error) throw new Error(`reading ${what} failed: ${r.error.message}`)
  }

  const usageByFeature: Record<string, number> = {}
  for (const row of usage.data ?? []) usageByFeature[row.feature] = (usageByFeature[row.feature] ?? 0) + 1

  const plan = resetPlan(userId, { usageByFeature, comp: comp.data, subscription: subscription.data }, new Date())
  for (const line of plan.lines) console.log(`Plan: ${line}`)
  for (const warning of plan.warnings) console.warn(`! ${warning}`)
  if (plan.rows === 0) return
  if (!cmd.apply) {
    console.log('Dry run: nothing deleted. Re-run with --apply.')
    return
  }
  if (!(await confirmHost(url))) {
    console.log('Not confirmed. Nothing deleted.')
    process.exitCode = 1
    return
  }

  const { error, count } = await db.from('usage_events').delete({ count: 'exact' }).eq('user_id', userId)
  if (error) throw new Error(`delete failed: ${error.message}`)
  console.log(`✓ Deleted ${count ?? plan.rows} usage row(s). The demo account has its free stories again.`)
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
  if (err instanceof Error && /required|give exactly|unknown option|needs a value|must|does not look/.test(err.message)) {
    console.error(`\n${RESET_USAGE}`)
  }
  process.exit(1)
})
