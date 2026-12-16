#!/usr/bin/env tsx
/**
 * Add, update, remove or list Premium comps (spec D5: family, testers,
 * support). Writes `billing_comps` with the service role of the environment
 * you name, and nothing else. Run it locally; never commit its arguments.
 *
 *   npx tsx scripts/comp-account.ts --env-file ~/.storybloom/prod.env --list
 *   npx tsx scripts/comp-account.ts --env-file ~/.storybloom/prod.env --email someone@example.com
 *   npx tsx scripts/comp-account.ts --env-file ~/.storybloom/prod.env --email someone@example.com --apply
 *   npx tsx scripts/comp-account.ts --env-file ~/.storybloom/prod.env --user <uuid> --remove --apply
 *
 * Dry run unless --apply; --apply also asks you to type the project host.
 * Runbook: docs/runbooks/app-store-launch-setup.md → "Comps".
 */
import { adminClientFromEnvFile, confirmHost, resolveUserId } from './lib/admin-client'
import { USAGE, describeTarget, parseCompArgs, planLine, type ExistingComp } from './lib/comp-account'

async function main() {
  const cmd = parseCompArgs(process.argv.slice(2))
  // Reads ONLY the named file, so the shell's or .env.local's project is never used by accident.
  const { db, url, project } = adminClientFromEnvFile(cmd.envFile)
  console.log(`Project: ${project}`)

  if (cmd.action === 'list') {
    const { data, error } = await db.from('billing_comps').select('user_id, reason, expires_at, created_at').order('created_at')
    if (error) throw new Error(`reading billing_comps failed: ${error.message}`)
    if (!data.length) console.log('No comps.')
    for (const c of data) {
      console.log(`  ${c.user_id}  ${c.reason}  ${c.expires_at ? `until ${c.expires_at.slice(0, 10)}` : 'no end date'}`)
    }
    return
  }

  const userId = await resolveUserId(db, cmd.target)
  if (!userId) throw new Error(`no user matches ${describeTarget(cmd.target)} in ${project}`)

  const { data: existing, error: readError } = await db
    .from('billing_comps')
    .select('reason, expires_at')
    .eq('user_id', userId)
    .maybeSingle<ExistingComp>()
  if (readError) throw new Error(`reading billing_comps failed: ${readError.message}`)

  console.log(`Plan: ${planLine(cmd, userId, existing)}`)
  if (cmd.action === 'remove' && !existing) return
  if (!cmd.apply) {
    console.log('Dry run: nothing written. Re-run with --apply.')
    return
  }

  if (!(await confirmHost(url))) {
    console.log('Not confirmed. Nothing written.')
    process.exitCode = 1
    return
  }

  if (cmd.action === 'remove') {
    const { error } = await db.from('billing_comps').delete().eq('user_id', userId)
    if (error) throw new Error(`delete failed: ${error.message}`)
    console.log(`✓ Removed. ${userId} is back on the free tier or their subscription.`)
  } else {
    const { error } = await db
      .from('billing_comps')
      .upsert({ user_id: userId, reason: cmd.reason, expires_at: cmd.expiresAt }, { onConflict: 'user_id' })
    if (error) throw new Error(`write failed: ${error.message}`)
    console.log(`✓ Comped. ${userId} is Premium${cmd.expiresAt ? ` until ${cmd.expiresAt.slice(0, 10)}` : ''}.`)
  }
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
  if (err instanceof Error && /required|give exactly|unknown option|needs a value|must|does not look/.test(err.message)) {
    console.error(`\n${USAGE}`)
  }
  process.exit(1)
})
