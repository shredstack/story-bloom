import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/**
 * Service-role Supabase client: bypasses RLS. SERVER ONLY. Never import this
 * from a 'use client' module (SUPABASE_SERVICE_ROLE_KEY has no NEXT_PUBLIC_
 * prefix, so it is undefined in the browser and this throws there anyway).
 *
 * Use it only after the route has verified the user with auth.getUser(), and
 * only for writes the user's own RLS client must not be able to make (for
 * example the usage ledger).
 */
export function createServiceClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    throw new Error('Supabase service role is not configured (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)')
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}
