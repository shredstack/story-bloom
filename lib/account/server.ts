/**
 * Real dependencies for deleteAccount(), on the service-role client. SERVER
 * ONLY. Kept apart from the pure modules so those stay testable without
 * Supabase.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { deleteRevenueCatCustomer } from '@/lib/revenuecat/server'
import type { AuthUserDeleteResult, DeleteAccountDeps } from './deleteAccount'
import { deleteAccountStorage, type AccountLookups, type AccountStorage } from './storage'

/** Lookups for one URL at a time are cheap; run a few at once. */
const LOOKUP_CONCURRENCY = 8

export function supabaseAccountStorage(service: SupabaseClient): AccountStorage {
  return {
    async list(bucket, prefix, { limit, offset }) {
      const { data, error } = await service.storage
        .from(bucket)
        .list(prefix, { limit, offset, sortBy: { column: 'name', order: 'asc' } })
      return {
        data: data ? data.map((entry) => ({ name: entry.name, id: entry.id ?? null })) : null,
        error: error ? { message: error.message } : null,
      }
    },
    async remove(bucket, paths) {
      const { error } = await service.storage.from(bucket).remove(paths)
      return { error: error ? { message: error.message } : null }
    },
  }
}

async function childIds(service: SupabaseClient, userId: string): Promise<string[]> {
  const { data, error } = await service.from('children').select('id').eq('user_id', userId)
  if (error) throw new Error(`children lookup failed: ${error.message}`)
  return (data ?? []).map((row: { id: string }) => row.id)
}

export function supabaseAccountLookups(service: SupabaseClient): AccountLookups {
  let cachedChildIds: Promise<string[]> | null = null
  const ownChildIds = (userId: string) => (cachedChildIds ??= childIds(service, userId))

  return {
    async petIds(userId) {
      const children = await ownChildIds(userId)
      if (children.length === 0) return []
      const { data, error } = await service.from('pets').select('id').in('child_id', children)
      if (error) throw new Error(`pets lookup failed: ${error.message}`)
      return (data ?? []).map((row: { id: string }) => row.id)
    },

    async storyIllustrationUrls(userId) {
      const children = await ownChildIds(userId)
      if (children.length === 0) return []
      const { data, error } = await service.from('stories').select('illustrations').in('child_id', children)
      if (error) throw new Error(`stories lookup failed: ${error.message}`)
      const urls: string[] = []
      for (const row of (data ?? []) as { illustrations: unknown }[]) {
        if (!Array.isArray(row.illustrations)) continue
        for (const ill of row.illustrations) {
          const url = ill && typeof ill === 'object' ? (ill as { imageUrl?: unknown }).imageUrl : null
          if (typeof url === 'string' && url) urls.push(url)
        }
      }
      return urls
    },

    async urlsReferencedOutsideAccount(userId, urls) {
      const own = new Set(await ownChildIds(userId))
      const shared = new Set<string>()
      const unique = Array.from(new Set(urls))
      for (let i = 0; i < unique.length; i += LOOKUP_CONCURRENCY) {
        await Promise.all(
          unique.slice(i, i + LOOKUP_CONCURRENCY).map(async (url) => {
            const { data, error } = await service
              .from('stories')
              .select('child_id')
              // A string, not an array: supabase-js renders a JS array as a
              // Postgres array literal ({…}), which jsonb rejects.
              .contains('illustrations', JSON.stringify([{ imageUrl: url }]))
            if (error) throw new Error(`story reference lookup failed: ${error.message}`)
            const outside = (data ?? []).some((row: { child_id: string | null }) => !row.child_id || !own.has(row.child_id))
            if (outside) shared.add(url)
          })
        )
      }
      return shared
    },
  }
}

export function accountDeletionDeps(service: SupabaseClient): DeleteAccountDeps {
  const storage = supabaseAccountStorage(service)
  return {
    deleteRevenueCatCustomer: (userId) => deleteRevenueCatCustomer(userId),
    // Fresh lookups per call, so a retry never reuses a stale child list.
    deleteStorage: (userId) => deleteAccountStorage(userId, storage, supabaseAccountLookups(service)),
    async deleteAuthUser(userId): Promise<AuthUserDeleteResult> {
      const { error } = await service.auth.admin.deleteUser(userId)
      if (!error) return { ok: true, status: 'deleted' }
      // A retry after a delete that succeeded but whose response was lost.
      if (error.status === 404 || /not.?found/i.test(error.message)) return { ok: true, status: 'not_found' }
      return { ok: false, message: error.message }
    },
    log(event, fields) {
      const line = JSON.stringify({ event, ...fields })
      if (event.endsWith('_failed') || event.endsWith('_partial')) console.error(line)
      else console.info(line)
    },
  }
}
