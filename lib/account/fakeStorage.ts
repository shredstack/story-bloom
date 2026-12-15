/**
 * In-memory stand-in for Supabase Storage, for the account tests. Mirrors the
 * list() contract: one folder level at a time, folders as { id: null },
 * sorted by name, paged by limit/offset. remove() ignores missing paths, as
 * Supabase does.
 */

import type { AccountStorage, StorageEntry } from './storage'

export interface FakeStorage extends AccountStorage {
  files: Map<string, Set<string>>
  listCalls: { bucket: string; prefix: string; offset: number }[]
  /** Fail the next remove() in this bucket after removing nothing. */
  failRemoveOnce: Set<string>
  /** Fail every list() in this bucket. */
  failList: Set<string>
  paths(bucket: string): string[]
}

export function createFakeStorage(initial: Record<string, string[]>): FakeStorage {
  const files = new Map<string, Set<string>>()
  for (const [bucket, paths] of Object.entries(initial)) files.set(bucket, new Set(paths))

  const fake: FakeStorage = {
    files,
    listCalls: [],
    failRemoveOnce: new Set(),
    failList: new Set(),
    paths: (bucket) => Array.from(files.get(bucket) ?? []).sort(),

    async list(bucket, prefix, { limit, offset }) {
      fake.listCalls.push({ bucket, prefix, offset })
      if (fake.failList.has(bucket)) return { data: null, error: { message: 'list failed' } }
      const base = prefix ? `${prefix}/` : ''
      const entries = new Map<string, StorageEntry>()
      for (const path of Array.from(files.get(bucket) ?? [])) {
        if (!path.startsWith(base)) continue
        const rest = path.slice(base.length)
        const slash = rest.indexOf('/')
        if (slash === -1) entries.set(rest, { name: rest, id: `id:${path}` })
        else entries.set(rest.slice(0, slash), { name: rest.slice(0, slash), id: null })
      }
      const sorted = Array.from(entries.values()).sort((a, b) => a.name.localeCompare(b.name))
      return { data: sorted.slice(offset, offset + limit), error: null }
    },

    async remove(bucket, paths) {
      if (fake.failRemoveOnce.has(bucket)) {
        fake.failRemoveOnce.delete(bucket)
        return { error: { message: 'remove failed' } }
      }
      const set = files.get(bucket)
      paths.forEach((p) => set?.delete(p))
      return { error: null }
    },
  }
  return fake
}
