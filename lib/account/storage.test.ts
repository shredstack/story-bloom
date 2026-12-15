import { describe, expect, it } from 'vitest'
import { createFakeStorage } from './fakeStorage'
import {
  LIST_PAGE_SIZE,
  collectAccountStorage,
  deleteAccountStorage,
  listAllObjectPaths,
  storyIllustrationPathFromUrl,
  type AccountLookups,
} from './storage'

const USER = '11111111-1111-1111-1111-111111111111'
const OTHER = '22222222-2222-2222-2222-222222222222'
const BASE = 'https://proj.supabase.co/storage/v1/object/public/story-illustrations'

function lookups(overrides: Partial<AccountLookups> = {}): AccountLookups {
  return {
    petIds: async () => [],
    storyIllustrationUrls: async () => [],
    urlsReferencedOutsideAccount: async () => new Set(),
    ...overrides,
  }
}

describe('storyIllustrationPathFromUrl', () => {
  it('maps a public story illustration URL to its path', () => {
    expect(storyIllustrationPathFromUrl(`${BASE}/illustrations/1700-abc.png`)).toBe('illustrations/1700-abc.png')
    expect(storyIllustrationPathFromUrl(`http://127.0.0.1:54321/storage/v1/object/public/story-illustrations/illustrations/x.png?t=1`)).toBe(
      'illustrations/x.png'
    )
  })

  it('rejects other buckets, pet portraits, nesting, traversal and junk', () => {
    expect(storyIllustrationPathFromUrl(`${BASE}/pet-images/pet-1/1.png`)).toBeNull()
    expect(storyIllustrationPathFromUrl(`${BASE}/illustrations/a/b.png`)).toBeNull()
    expect(storyIllustrationPathFromUrl(`${BASE}/illustrations/..%2F..%2Fpet-images%2Fx.png`)).toBeNull()
    expect(storyIllustrationPathFromUrl(`${BASE}/illustrations/%2E%2E`)).toBeNull()
    expect(storyIllustrationPathFromUrl(`https://x.supabase.co/storage/v1/object/public/user-profile-images/u/a.png`)).toBeNull()
    expect(storyIllustrationPathFromUrl('not a url')).toBeNull()
    expect(storyIllustrationPathFromUrl(null)).toBeNull()
    expect(storyIllustrationPathFromUrl(42)).toBeNull()
  })
})

describe('listAllObjectPaths', () => {
  it('follows nested folders', async () => {
    const storage = createFakeStorage({
      'scavenger-hunt-photos': [
        `${USER}/child-1/session-1/find-1.jpg`,
        `${USER}/child-1/session-2/find-2.jpg`,
        `${USER}/child-2/session-3/find-3.jpg`,
        `${OTHER}/child-9/session-9/find-9.jpg`,
      ],
    })
    const paths = await listAllObjectPaths(storage, 'scavenger-hunt-photos', USER)
    expect(paths.sort()).toEqual([
      `${USER}/child-1/session-1/find-1.jpg`,
      `${USER}/child-1/session-2/find-2.jpg`,
      `${USER}/child-2/session-3/find-3.jpg`,
    ])
  })

  it('pages through a folder with more than one page of files', async () => {
    const count = LIST_PAGE_SIZE * 2 + 7
    const files = Array.from({ length: count }, (_, i) => `${USER}/f-${String(i).padStart(4, '0')}.png`)
    const storage = createFakeStorage({ 'user-profile-images': files })
    const paths = await listAllObjectPaths(storage, 'user-profile-images', USER)
    expect(paths).toHaveLength(count)
    expect(storage.listCalls.map((c) => c.offset)).toEqual([0, LIST_PAGE_SIZE, LIST_PAGE_SIZE * 2])
  })

  it('stops after an exactly full last page with one empty read', async () => {
    const files = Array.from({ length: LIST_PAGE_SIZE }, (_, i) => `${USER}/f-${String(i).padStart(4, '0')}.png`)
    const storage = createFakeStorage({ 'word-audio': files })
    expect(await listAllObjectPaths(storage, 'word-audio', USER)).toHaveLength(LIST_PAGE_SIZE)
    expect(storage.listCalls).toHaveLength(2)
  })

  it('pages folders as well as files', async () => {
    const files = Array.from({ length: LIST_PAGE_SIZE + 3 }, (_, i) => `${USER}/child-${String(i).padStart(4, '0')}/a.webm`)
    const storage = createFakeStorage({ 'word-audio': files })
    expect(await listAllObjectPaths(storage, 'word-audio', USER)).toHaveLength(LIST_PAGE_SIZE + 3)
  })

  it('throws when a listing fails', async () => {
    const storage = createFakeStorage({ 'word-audio': [`${USER}/a.webm`] })
    storage.failList.add('word-audio')
    await expect(listAllObjectPaths(storage, 'word-audio', USER)).rejects.toThrow('list failed')
  })
})

describe('collectAccountStorage', () => {
  it("takes the user's folder in every per-user bucket and nothing of anyone else's", async () => {
    const storage = createFakeStorage({
      'user-uploaded-story-illustrations': [`${USER}/a.png`, `${OTHER}/b.png`],
      'user-profile-images': [`${USER}/p.jpg`, `${OTHER}/p.jpg`],
      'reading-materials': [`${USER}/m.jpg`],
      'scavenger-hunt-photos': [`${USER}/c/s/f.jpg`],
      'word-audio': [`${USER}/c/w/a.webm`, `${OTHER}/c/w/a.webm`],
      'story-illustrations': [`${USER}/legacy.png`, 'illustrations/x.png'],
      'scavenger-hunt-prompt-images': ['prompts/p1.png', `${USER}/not-really-theirs.png`],
    })
    const targets = await collectAccountStorage(USER, storage, lookups())
    expect(Object.fromEntries(targets)).toEqual({
      'user-uploaded-story-illustrations': [`${USER}/a.png`],
      'user-profile-images': [`${USER}/p.jpg`],
      'reading-materials': [`${USER}/m.jpg`],
      'scavenger-hunt-photos': [`${USER}/c/s/f.jpg`],
      'word-audio': [`${USER}/c/w/a.webm`],
      'story-illustrations': [`${USER}/legacy.png`],
    })
    // The shared prompt-image bucket is never even listed.
    expect(storage.listCalls.some((c) => c.bucket === 'scavenger-hunt-prompt-images')).toBe(false)
  })

  it("adds the account's pet portrait folders", async () => {
    const storage = createFakeStorage({
      'story-illustrations': ['pet-images/pet-1/1.png', 'pet-images/pet-1/2.png', 'pet-images/pet-9/1.png'],
    })
    const targets = await collectAccountStorage(USER, storage, lookups({ petIds: async () => ['pet-1'] }))
    expect(targets.get('story-illustrations')?.sort()).toEqual(['pet-images/pet-1/1.png', 'pet-images/pet-1/2.png'])
  })

  it("adds story illustrations only when no story outside the account names them", async () => {
    const storage = createFakeStorage({ 'story-illustrations': ['illustrations/mine.png', 'illustrations/theirs.png'] })
    const targets = await collectAccountStorage(
      USER,
      storage,
      lookups({
        storyIllustrationUrls: async () => [
          `${BASE}/illustrations/mine.png`,
          `${BASE}/illustrations/theirs.png`,
          `${BASE}/pet-images/pet-9/1.png`,
          'https://evil.example/x.png',
        ],
        urlsReferencedOutsideAccount: async (_userId, urls) => {
          expect(urls).toEqual([`${BASE}/illustrations/mine.png`, `${BASE}/illustrations/theirs.png`])
          return new Set([`${BASE}/illustrations/theirs.png`])
        },
      })
    )
    expect(targets.get('story-illustrations')).toEqual(['illustrations/mine.png'])
  })

  it('rejects a user id that could escape its folder', async () => {
    const storage = createFakeStorage({})
    await expect(collectAccountStorage('../x', storage, lookups())).rejects.toThrow('invalid user id')
    await expect(collectAccountStorage('', storage, lookups())).rejects.toThrow('invalid user id')
  })
})

describe('deleteAccountStorage', () => {
  it('removes every target and reports counts per bucket', async () => {
    const storage = createFakeStorage({
      'user-profile-images': [`${USER}/p.jpg`, `${OTHER}/p.jpg`],
      'story-illustrations': ['illustrations/mine.png', 'pet-images/pet-1/1.png'],
      'scavenger-hunt-prompt-images': ['prompts/p1.png'],
    })
    const result = await deleteAccountStorage(
      USER,
      storage,
      lookups({
        petIds: async () => ['pet-1'],
        storyIllustrationUrls: async () => [`${BASE}/illustrations/mine.png`],
      })
    )
    expect(result).toMatchObject({ ok: true })
    expect(result.removed['user-profile-images']).toBe(1)
    expect(result.removed['story-illustrations']).toBe(2)
    expect(storage.paths('user-profile-images')).toEqual([`${OTHER}/p.jpg`])
    expect(storage.paths('story-illustrations')).toEqual([])
    expect(storage.paths('scavenger-hunt-prompt-images')).toEqual(['prompts/p1.png'])
  })

  it('stops on a listing failure before removing anything', async () => {
    const storage = createFakeStorage({
      'user-uploaded-story-illustrations': [`${USER}/a.png`],
      'word-audio': [`${USER}/a.webm`],
    })
    storage.failList.add('word-audio')
    const result = await deleteAccountStorage(USER, storage, lookups())
    expect(result).toMatchObject({ ok: false, bucket: 'word-audio' })
    expect(storage.paths('user-uploaded-story-illustrations')).toEqual([`${USER}/a.png`])
  })

  it('stops on a lookup failure before removing anything', async () => {
    const storage = createFakeStorage({ 'user-profile-images': [`${USER}/p.jpg`] })
    const result = await deleteAccountStorage(
      USER,
      storage,
      lookups({
        petIds: async () => {
          throw new Error('pets lookup failed')
        },
      })
    )
    expect(result).toMatchObject({ ok: false, bucket: null, message: 'pets lookup failed' })
    expect(storage.paths('user-profile-images')).toEqual([`${USER}/p.jpg`])
  })

  it('finishes the job on retry after a removal fails partway', async () => {
    const storage = createFakeStorage({
      'user-uploaded-story-illustrations': [`${USER}/a.png`],
      'user-profile-images': [`${USER}/p.jpg`],
      'word-audio': [`${USER}/c/w/a.webm`],
    })
    storage.failRemoveOnce.add('user-profile-images')

    const first = await deleteAccountStorage(USER, storage, lookups())
    expect(first).toMatchObject({ ok: false, bucket: 'user-profile-images' })
    expect(storage.paths('user-uploaded-story-illustrations')).toEqual([])
    expect(storage.paths('user-profile-images')).toEqual([`${USER}/p.jpg`])

    const second = await deleteAccountStorage(USER, storage, lookups())
    expect(second.ok).toBe(true)
    expect(second.removed['user-uploaded-story-illustrations']).toBe(0)
    expect(second.removed['user-profile-images']).toBe(1)
    expect(storage.paths('user-profile-images')).toEqual([])
    expect(storage.paths('word-audio')).toEqual([])
  })
})
