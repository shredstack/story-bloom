/**
 * Shared I/O for the account admin scripts (comp-account.ts,
 * reset-demo-account.ts): a service-role client for exactly the environment
 * named on the command line, user lookup, and the typed-host confirmation.
 * The pure parts (argument parsing, plan text) live next to each script in
 * scripts/lib/ and are unit-tested there.
 */
import { createInterface } from 'node:readline/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { projectLabel, type CompTarget } from './comp-account'

export interface AdminClient {
  db: SupabaseClient
  url: string
  /** "LOCAL (127.0.0.1:54321)" or the project host, for the log. */
  project: string
}

/**
 * A service-role client for the project in `envFile`. Reads ONLY that file,
 * so the shell's or .env.local's project is never used by accident.
 */
export function adminClientFromEnvFile(envFile: string): AdminClient {
  const path = envFile.replace(/^~(?=\/)/, homedir())
  if (!existsSync(path)) throw new Error(`env file not found: ${path}`)
  const env: Record<string, string> = {}
  config({ path, processEnv: env, quiet: true })
  const url = env.NEXT_PUBLIC_SUPABASE_URL
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error(`${path} must set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY`)
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  return { db, url, project: projectLabel(url) }
}

/** The auth user id for `target`, or null when no user matches. */
export async function resolveUserId(db: SupabaseClient, target: CompTarget): Promise<string | null> {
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

/** Asks for the project host; true only when it's typed exactly. */
export async function confirmHost(url: string): Promise<boolean> {
  const host = new URL(url).host
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const typed = (await rl.question(`Type the project host (${host}) to write: `)).trim()
  rl.close()
  return typed === host
}
