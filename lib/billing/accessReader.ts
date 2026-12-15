/**
 * Server-only AccessReader: one service-role RPC, billing_access_facts.
 * The service role is used because the function is service-role only (a user
 * mustn't be able to read another user's facts by passing their id), and
 * because callers have already verified the user with auth.getUser().
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { parseAccessFacts, type AccessReader } from './access'
import { ENTITLEMENT_ID } from './ids'

export function createSupabaseAccessReader(client?: SupabaseClient): AccessReader {
  return {
    async facts(userId) {
      try {
        const { data, error } = await (client ?? createServiceClient()).rpc('billing_access_facts', {
          p_user_id: userId,
          p_entitlement_id: ENTITLEMENT_ID,
        })
        if (error) {
          console.error('billing_access_facts failed:', { userId, code: error.code, message: error.message })
          return null
        }
        const facts = parseAccessFacts(data)
        if (!facts) console.error('billing_access_facts returned an unexpected payload', { userId })
        return facts
      } catch (err) {
        console.error('billing_access_facts threw:', { userId, error: String(err) })
        return null
      }
    },
  }
}
