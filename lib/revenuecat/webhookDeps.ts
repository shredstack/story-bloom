/**
 * The webhook's real dependencies: Supabase (service role) for the user check
 * and the upsert, RevenueCat for the snapshot. Server only. Overridable so a
 * local harness can run the real database steps with a mocked snapshot.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { fetchSubscriberSnapshot } from './server'
import type { SubscriptionUpsertRow, WebhookDeps } from './webhook'

export function supabaseWebhookDeps(
  overrides: Partial<WebhookDeps> & { client?: SupabaseClient } = {}
): WebhookDeps {
  const { client, ...rest } = overrides
  let service: SupabaseClient | null = client ?? null
  // Created lazily: a 403 never needs the service role.
  const db = () => (service ??= createServiceClient())

  return {
    secret: process.env.REVENUECAT_WEBHOOK_SECRET,
    async userExists(userId) {
      const { data, error } = await db().auth.admin.getUserById(userId)
      if (error) {
        if (error.status === 404 || /not found/i.test(error.message)) return false
        throw new Error(`user lookup failed: ${error.message}`)
      }
      return Boolean(data?.user)
    },
    fetchSnapshot: (userId) => fetchSubscriberSnapshot(userId),
    async upsert(rows: SubscriptionUpsertRow[]) {
      const { error } = await db().from('subscriptions').upsert(rows, { onConflict: 'user_id,entitlement_id' })
      if (error) throw new Error(`subscriptions upsert failed: ${error.code ?? ''} ${error.message}`)
    },
    ...rest,
  }
}
