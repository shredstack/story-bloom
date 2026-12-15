import { describe, expect, it } from 'vitest'
import {
  CLIENT_OUTDATED_MESSAGE,
  MAX_CUSTOM_PROMPT_LENGTH,
  isOwnedStoragePath,
  isUuid,
  parseGenerateStoryBody,
  toStoryProfile,
  toSupportedImageType,
  type ChildRow,
} from './generationRequest'

const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e'
const CHILD = '11111111-2222-4333-8444-555555555555'
const ILLU = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

describe('isUuid', () => {
  it('accepts canonical UUIDs in either case', () => {
    expect(isUuid(REQ)).toBe(true)
    expect(isUuid(REQ.toUpperCase())).toBe(true)
  })
  it('rejects everything else', () => {
    expect(isUuid('')).toBe(false)
    expect(isUuid('not-a-uuid')).toBe(false)
    expect(isUuid(`${REQ}x`)).toBe(false)
    expect(isUuid(123)).toBe(false)
    expect(isUuid(null)).toBe(false)
  })
})

describe('parseGenerateStoryBody', () => {
  it('accepts the minimal body', () => {
    expect(parseGenerateStoryBody({ requestId: REQ, childId: CHILD })).toEqual({
      ok: true,
      value: { requestId: REQ, childId: CHILD, customPrompt: null, illustrationId: null },
    })
  })

  it('trims the custom prompt and treats blank as null', () => {
    const r1 = parseGenerateStoryBody({ requestId: REQ, childId: CHILD, customPrompt: '  dinosaurs  ' })
    expect(r1.ok && r1.value.customPrompt).toBe('dinosaurs')
    const r2 = parseGenerateStoryBody({ requestId: REQ, childId: CHILD, customPrompt: '   ' })
    expect(r2.ok && r2.value.customPrompt).toBeNull()
  })

  it('accepts an illustration id', () => {
    const r = parseGenerateStoryBody({ requestId: REQ, childId: CHILD, customPrompt: null, illustrationId: ILLU })
    expect(r.ok && r.value.illustrationId).toBe(ILLU)
  })

  it('requires requestId and childId to be UUIDs', () => {
    expect(parseGenerateStoryBody({ childId: CHILD })).toMatchObject({ ok: false, status: 400, code: 'invalid_request_id' })
    expect(parseGenerateStoryBody({ requestId: 'abc', childId: CHILD })).toMatchObject({ ok: false, code: 'invalid_request_id' })
    expect(parseGenerateStoryBody({ requestId: REQ })).toMatchObject({ ok: false, code: 'invalid_child_id' })
  })

  it('rejects a bad illustration id rather than ignoring it', () => {
    expect(
      parseGenerateStoryBody({ requestId: REQ, childId: CHILD, illustrationId: 'https://evil.example/x.png' })
    ).toMatchObject({ ok: false, code: 'invalid_illustration_id' })
  })

  it('rejects a non-string or oversized custom prompt', () => {
    expect(parseGenerateStoryBody({ requestId: REQ, childId: CHILD, customPrompt: 5 })).toMatchObject({
      ok: false,
      code: 'invalid_custom_prompt',
    })
    expect(
      parseGenerateStoryBody({ requestId: REQ, childId: CHILD, customPrompt: 'a'.repeat(MAX_CUSTOM_PROMPT_LENGTH + 1) })
    ).toMatchObject({ ok: false, code: 'custom_prompt_too_long' })
  })

  it('tells a tab running the old client to refresh', () => {
    const legacy = {
      childName: 'Ada',
      childAge: 6,
      readingLevel: '1st Grade',
      favoriteThings: ['cats'],
      parentSummary: null,
      customPrompt: null,
      sourceIllustration: { url: 'http://169.254.169.254/', title: 't', description: null },
    }
    expect(parseGenerateStoryBody(legacy)).toEqual({
      ok: false,
      status: 400,
      error: CLIENT_OUTDATED_MESSAGE,
      code: 'client_outdated',
    })
  })

  it('ignores client-sent profile fields and URLs on the new shape', () => {
    const r = parseGenerateStoryBody({
      requestId: REQ,
      childId: CHILD,
      childName: 'Mallory',
      sourceIllustration: { url: 'http://169.254.169.254/' },
    })
    expect(r).toEqual({ ok: true, value: { requestId: REQ, childId: CHILD, customPrompt: null, illustrationId: null } })
  })

  it('rejects non-object bodies', () => {
    expect(parseGenerateStoryBody(null)).toMatchObject({ ok: false, code: 'invalid_body' })
    expect(parseGenerateStoryBody([])).toMatchObject({ ok: false, code: 'invalid_body' })
    expect(parseGenerateStoryBody('x')).toMatchObject({ ok: false, code: 'invalid_body' })
  })
})

describe('toStoryProfile', () => {
  const row: ChildRow = {
    name: 'Ada',
    age: 6,
    reading_level: '1st Grade',
    favorite_things: ['cats', 'space'],
    parent_summary: null,
    skin_tone: 'medium',
    hair_color: 'brown',
    eye_color: null,
    gender: 'female',
    pronouns: 'she/her',
  }

  it('maps a complete row', () => {
    expect(toStoryProfile(row)).toEqual({
      ok: true,
      value: {
        childName: 'Ada',
        age: 6,
        readingLevel: '1st Grade',
        favoriteThings: ['cats', 'space'],
        parentSummary: null,
        physicalCharacteristics: {
          skinTone: 'medium',
          hairColor: 'brown',
          eyeColor: null,
          gender: 'female',
          pronouns: 'she/her',
        },
      },
    })
  })

  it('names every missing field', () => {
    const r = toStoryProfile({ ...row, name: '', age: 0, reading_level: null, favorite_things: [] })
    expect(r).toMatchObject({
      ok: false,
      status: 400,
      error: 'Missing required fields: childName, childAge, readingLevel, favoriteThings',
    })
  })

  it('accepts a numeric-string age', () => {
    const r = toStoryProfile({ ...row, age: '7' })
    expect(r.ok && r.value.age).toBe(7)
  })
})

describe('isOwnedStoragePath', () => {
  const user = '0d4c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b'
  it('accepts files in the user folder', () => {
    expect(isOwnedStoragePath(`${user}/123-abc.png`, user)).toBe(true)
  })
  it('rejects other folders, traversal and junk', () => {
    expect(isOwnedStoragePath(`someone-else/123.png`, user)).toBe(false)
    expect(isOwnedStoragePath(`${user}`, user)).toBe(false)
    expect(isOwnedStoragePath(`${user}/`, user)).toBe(false)
    expect(isOwnedStoragePath(`${user}/../other/x.png`, user)).toBe(false)
    expect(isOwnedStoragePath(`${user}x/123.png`, user)).toBe(false)
    expect(isOwnedStoragePath(null, user)).toBe(false)
  })
})

describe('toSupportedImageType', () => {
  it('normalizes the four types Claude accepts', () => {
    expect(toSupportedImageType('image/png')).toBe('image/png')
    expect(toSupportedImageType('image/JPEG; charset=binary')).toBe('image/jpeg')
    expect(toSupportedImageType('image/jpg')).toBe('image/jpeg')
    expect(toSupportedImageType('image/webp')).toBe('image/webp')
    expect(toSupportedImageType('image/gif')).toBe('image/gif')
  })
  it('returns null for anything else', () => {
    expect(toSupportedImageType('image/heic')).toBeNull()
    expect(toSupportedImageType('text/html')).toBeNull()
    expect(toSupportedImageType('')).toBeNull()
    expect(toSupportedImageType(null)).toBeNull()
  })
})
