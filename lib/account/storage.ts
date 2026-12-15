/**
 * Which Storage objects belong to an account, and removing them.
 *
 * Every dependency is injected (a Storage-shaped lister/remover and three
 * small DB lookups), so the listing, pagination and ownership rules run under
 * Vitest without Supabase. lib/account/server.ts wires the real clients.
 *
 * Path conventions, from the `.upload(` call sites and the storage.objects
 * policies in supabase/migrations:
 *
 * | Bucket                           | Path                                         | Whose                   |
 * |----------------------------------|----------------------------------------------|-------------------------|
 * | user-uploaded-story-illustrations| <userId>/<file>                              | the user's folder       |
 * | user-profile-images              | <userId>/<file>                              | the user's folder       |
 * | reading-materials                | <userId>/<file>                              | the user's folder       |
 * | scavenger-hunt-photos            | <userId>/<childId>/<sessionId>/<findId>.jpg  | the user's folder       |
 * | word-audio                       | <userId>/<childId>/<wordId>/<file>           | the user's folder       |
 * | story-illustrations              | illustrations/<ts>-<rand>.png (AI story art) | SHARED namespace        |
 * |                                  | pet-images/<petId>/<ts>.png (pet portraits)  | SHARED namespace        |
 * |                                  | <userId>/… (legacy; matches its DELETE policy)| the user's folder      |
 * | scavenger-hunt-prompt-images     | prompts/<promptId>.png                       | SHARED: never touched   |
 *
 * story-illustrations is written by the service role with no user id in the
 * path, and its INSERT policy lets any signed-in user write anywhere in it. So
 * outside the user's own folder, an object is removed only when it is provably
 * this account's:
 *   - pet-images/<petId>/ for each of the account's pets (pet ids are unique,
 *     and the folder is derived from the id, never from a column the user can
 *     edit);
 *   - illustrations/<file> named by one of the account's stories AND not named
 *     by any story outside the account. While the `stories` INSERT/UPDATE
 *     policies exist, a story's `illustrations` JSON is user-editable, so
 *     without that check an account could point a story at someone else's
 *     picture and delete it by deleting itself.
 */

export const USER_FOLDER_BUCKETS = [
  'user-uploaded-story-illustrations',
  'user-profile-images',
  'reading-materials',
  'scavenger-hunt-photos',
  'word-audio',
  'story-illustrations',
] as const

export const STORY_ILLUSTRATIONS_BUCKET = 'story-illustrations'

/** Shared assets. Listed so the rule is explicit; nothing here is ever removed. */
export const SHARED_BUCKETS = ['scavenger-hunt-prompt-images'] as const

/** Supabase's list() caps a page at 1000; smaller pages keep each call quick. */
export const LIST_PAGE_SIZE = 100
/** remove() takes a list of paths; keep each request modest. */
export const REMOVE_BATCH_SIZE = 100
/** Nested deeper than this is not a path this app writes. Stops runaway recursion. */
const MAX_DEPTH = 8

export interface StorageEntry {
  name: string
  /** Supabase returns id: null for a folder (a common prefix), a string for a file. */
  id: string | null
}

export interface AccountStorage {
  list(
    bucket: string,
    prefix: string,
    page: { limit: number; offset: number }
  ): Promise<{ data: StorageEntry[] | null; error: { message: string } | null }>
  remove(bucket: string, paths: string[]): Promise<{ error: { message: string } | null }>
}

export interface AccountLookups {
  /** Ids of every pet of every child of the account. */
  petIds(userId: string): Promise<string[]>
  /** Every illustration imageUrl in the account's stories. */
  storyIllustrationUrls(userId: string): Promise<string[]>
  /** The subset of `urls` that a story outside the account also names. */
  urlsReferencedOutsideAccount(userId: string, urls: string[]): Promise<Set<string>>
}

export type StorageDeletionResult =
  | { ok: true; removed: Record<string, number> }
  | { ok: false; bucket: string | null; message: string; removed: Record<string, number> }

export class StorageListError extends Error {
  constructor(public bucket: string, message: string) {
    super(message)
  }
}

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/

/**
 * `illustrations/<file>` for a public story-illustrations URL, or null for
 * anything else (another bucket, a nested path, a non-URL). Only the
 * illustrations/ prefix is accepted: pet portraits share the bucket, and a
 * story must never be able to name one.
 */
export function storyIllustrationPathFromUrl(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null
  let pathname: string
  try {
    pathname = new URL(url).pathname
  } catch {
    return null
  }
  const marker = `/storage/v1/object/public/${STORY_ILLUSTRATIONS_BUCKET}/`
  const at = pathname.indexOf(marker)
  if (at === -1) return null
  let rest: string
  try {
    rest = decodeURIComponent(pathname.slice(at + marker.length))
  } catch {
    return null
  }
  const parts = rest.split('/')
  if (parts.length !== 2 || parts[0] !== 'illustrations') return null
  const file = parts[1]
  if (!SAFE_SEGMENT.test(file) || file === '.' || file === '..') return null
  return `illustrations/${file}`
}

/**
 * Every file path under `prefix` (no trailing slash), following folders and
 * paging each folder. Throws StorageListError when a page can't be read, so
 * the caller stops before removing anything from that bucket.
 */
export async function listAllObjectPaths(
  storage: AccountStorage,
  bucket: string,
  prefix: string,
  depth = 0
): Promise<string[]> {
  if (depth > MAX_DEPTH) return []
  const paths: string[] = []
  const folders: string[] = []
  for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
    const { data, error } = await storage.list(bucket, prefix, { limit: LIST_PAGE_SIZE, offset })
    if (error) throw new StorageListError(bucket, error.message)
    const page = data ?? []
    for (const entry of page) {
      // Supabase lists a placeholder for an empty folder; it isn't removable.
      if (!entry.name || entry.name === '.emptyFolderPlaceholder') continue
      const path = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.id === null) folders.push(path)
      else paths.push(path)
    }
    if (page.length < LIST_PAGE_SIZE) break
  }
  for (const folder of folders) {
    paths.push(...(await listAllObjectPaths(storage, bucket, folder, depth + 1)))
  }
  return paths
}

/**
 * The paths to remove, per bucket. Reads only; removes nothing. Throws when
 * any listing or lookup fails.
 */
export async function collectAccountStorage(
  userId: string,
  storage: AccountStorage,
  lookups: AccountLookups
): Promise<Map<string, string[]>> {
  if (!SAFE_SEGMENT.test(userId)) throw new Error('invalid user id')
  const targets = new Map<string, string[]>()

  for (const bucket of USER_FOLDER_BUCKETS) {
    targets.set(bucket, await listAllObjectPaths(storage, bucket, userId))
  }

  const extra: string[] = []
  for (const petId of await lookups.petIds(userId)) {
    if (!SAFE_SEGMENT.test(petId)) continue
    extra.push(...(await listAllObjectPaths(storage, STORY_ILLUSTRATIONS_BUCKET, `pet-images/${petId}`)))
  }

  const urlsByPath = new Map<string, string[]>()
  for (const url of await lookups.storyIllustrationUrls(userId)) {
    const path = storyIllustrationPathFromUrl(url)
    if (!path) continue
    urlsByPath.set(path, [...(urlsByPath.get(path) ?? []), url])
  }
  if (urlsByPath.size > 0) {
    const allUrls = Array.from(urlsByPath.values()).flat()
    const shared = await lookups.urlsReferencedOutsideAccount(userId, allUrls)
    urlsByPath.forEach((urls, path) => {
      if (!urls.some((u) => shared.has(u))) extra.push(path)
    })
  }

  const own = targets.get(STORY_ILLUSTRATIONS_BUCKET) ?? []
  targets.set(STORY_ILLUSTRATIONS_BUCKET, Array.from(new Set([...own, ...extra])))
  return targets
}

/**
 * Removes every object the account owns. Safe to call again after a partial
 * failure: it re-lists, so whatever was removed is simply not found twice.
 * Never touches SHARED_BUCKETS.
 */
export async function deleteAccountStorage(
  userId: string,
  storage: AccountStorage,
  lookups: AccountLookups
): Promise<StorageDeletionResult> {
  const removed: Record<string, number> = {}
  let targets: Map<string, string[]>
  try {
    targets = await collectAccountStorage(userId, storage, lookups)
  } catch (error) {
    return {
      ok: false,
      bucket: error instanceof StorageListError ? error.bucket : null,
      message: error instanceof Error ? error.message : 'listing failed',
      removed,
    }
  }

  for (const [bucket, paths] of Array.from(targets.entries())) {
    if ((SHARED_BUCKETS as readonly string[]).includes(bucket)) continue
    removed[bucket] = 0
    for (let i = 0; i < paths.length; i += REMOVE_BATCH_SIZE) {
      const batch = paths.slice(i, i + REMOVE_BATCH_SIZE)
      const { error } = await storage.remove(bucket, batch)
      if (error) return { ok: false, bucket, message: error.message, removed }
      removed[bucket] += batch.length
    }
  }
  return { ok: true, removed }
}
