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
import { createInterface } from 'node:readline/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import {
  USAGE,
  describeTarget,
  parseCompArgs,
  planLine,
  projectLabel,
  type CompTarget,
  type ExistingComp,
} from './lib/comp-account'

async function resolveUserId(db: SupabaseClient, target: CompTarget): Promise<string | null> {
  if (target.kind === 'user') {
    const { data, error } = await db.auth.admin.getUserById(target.userId)
    if (error) {
      if (error.status === 404 || /not found/i.test(error.message)) return null
      throw new Error(`user lookup failed: ${error.message}`)
    }
    return data.user?.id ?? null
  }
  // No lookup-by-email in the admin API: page through users (fine at this scale).
  for (let page = 1; ; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new Error(`listing users failed: ${error.message}`)
    const hit = data.users.find((u) => u.email?.toLowerCase() === target.email)
    if (hit) return hit.id
    if (data.users.length < 1000) return null
  }
}

async function main() {
  const cmd = parseCompArgs(process.argv.slice(2))
  const envFile = cmd.envFile.replace(/^~(?=\/)/, homedir())
  if (!existsSync(envFile)) throw new Error(`env file not found: ${envFile}`)

  // Read ONLY the named file, so the shell's or .env.local's project is never used by accident.
  const env: Record<string, string> = {}
  config({ path: envFile, processEnv: env, quiet: true })
  const url = env.NEXT_PUBLIC_SUPABASE_URL
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error(`${envFile} must set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY`)

  const project = projectLabel(url)
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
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

  const host = new URL(url).host
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const typed = (await rl.question(`Type the project host (${host}) to write: `)).trim()
  rl.close()
  if (typed !== host) {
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
