/**
 * Pure validation for POST /api/generate-story and mapping of a `children` row
 * to the profile the story prompt needs. No I/O; unit-tested.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

/** Generous for "a story about rainbow dinosaurs"; stops a 100 KB prompt on our bill. */
export const MAX_CUSTOM_PROMPT_LENGTH = 2000

export interface GenerateStoryRequest {
  requestId: string
  childId: string
  customPrompt: string | null
  illustrationId: string | null
}

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; code: string }

/**
 * Shown to a tab still running the pre-Phase-1 client, which sends the whole
 * profile and an image URL. Its error handler displays `error` verbatim.
 */
export const CLIENT_OUTDATED_MESSAGE = 'StoryBloom was just updated. Please refresh the page and try again.'

export function parseGenerateStoryBody(body: unknown): ParseResult<GenerateStoryRequest> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'Invalid request body', code: 'invalid_body' }
  }
  const b = body as Record<string, unknown>

  // The old client posted { childName, childAge, ..., sourceIllustration }.
  if (b.requestId === undefined && b.childId === undefined && ('childName' in b || 'sourceIllustration' in b)) {
    return { ok: false, status: 400, error: CLIENT_OUTDATED_MESSAGE, code: 'client_outdated' }
  }

  if (!isUuid(b.requestId)) {
    return { ok: false, status: 400, error: 'requestId must be a UUID', code: 'invalid_request_id' }
  }
  if (!isUuid(b.childId)) {
    return { ok: false, status: 400, error: 'childId must be a UUID', code: 'invalid_child_id' }
  }

  let customPrompt: string | null = null
  if (b.customPrompt !== undefined && b.customPrompt !== null) {
    if (typeof b.customPrompt !== 'string') {
      return { ok: false, status: 400, error: 'customPrompt must be a string', code: 'invalid_custom_prompt' }
    }
    const trimmed = b.customPrompt.trim()
    if (trimmed.length > MAX_CUSTOM_PROMPT_LENGTH) {
      return {
        ok: false,
        status: 400,
        error: `Story idea is too long (max ${MAX_CUSTOM_PROMPT_LENGTH} characters)`,
        code: 'custom_prompt_too_long',
      }
    }
    customPrompt = trimmed || null
  }

  let illustrationId: string | null = null
  if (b.illustrationId !== undefined && b.illustrationId !== null) {
    if (!isUuid(b.illustrationId)) {
      return { ok: false, status: 400, error: 'illustrationId must be a UUID', code: 'invalid_illustration_id' }
    }
    illustrationId = b.illustrationId
  }

  return {
    ok: true,
    value: { requestId: b.requestId, childId: b.childId, customPrompt, illustrationId },
  }
}

export interface PhysicalCharacteristics {
  skinTone: string | null
  hairColor: string | null
  eyeColor: string | null
  gender: string | null
  pronouns: string | null
}

export interface StoryProfile {
  childName: string
  age: number
  readingLevel: string
  favoriteThings: string[]
  parentSummary: string | null
  physicalCharacteristics: PhysicalCharacteristics
}

/** The `children` columns the route selects. */
export interface ChildRow {
  name: string | null
  age: number | string | null
  reading_level: string | null
  favorite_things: string[] | null
  parent_summary: string | null
  skin_tone: string | null
  hair_color: string | null
  eye_color: string | null
  gender: string | null
  pronouns: string | null
}

export const CHILD_PROFILE_COLUMNS =
  'id, name, age, reading_level, favorite_things, parent_summary, skin_tone, hair_color, eye_color, gender, pronouns'

/**
 * Same checks the route used to run on the client-sent profile, now run on the
 * database row. Names each missing field so a 400 in the logs is traceable.
 */
export function toStoryProfile(row: ChildRow): ParseResult<StoryProfile> {
  const missing: string[] = []
  if (!row.name) missing.push('childName')
  const age = typeof row.age === 'string' ? Number(row.age) : row.age
  if (typeof age !== 'number' || !Number.isFinite(age) || age <= 0) missing.push('childAge')
  if (!row.reading_level) missing.push('readingLevel')
  if (!row.favorite_things?.length) missing.push('favoriteThings')

  if (missing.length > 0) {
    return {
      ok: false,
      status: 400,
      error: `Missing required fields: ${missing.join(', ')}`,
      code: 'incomplete_profile',
    }
  }

  return {
    ok: true,
    value: {
      childName: row.name as string,
      age: age as number,
      readingLevel: row.reading_level as string,
      favoriteThings: row.favorite_things as string[],
      parentSummary: row.parent_summary,
      physicalCharacteristics: {
        skinTone: row.skin_tone,
        hairColor: row.hair_color,
        eyeColor: row.eye_color,
        gender: row.gender,
        pronouns: row.pronouns,
      },
    },
  }
}

/** Bucket the dashboard uploads custom illustrations to (useCustomIllustrations). */
export const CUSTOM_ILLUSTRATION_BUCKET = 'user-uploaded-story-illustrations'

/**
 * Uploads live at `<userId>/<file>`. The storage insert policy doesn't enforce
 * that folder, so check it before reading the object server-side.
 */
export function isOwnedStoragePath(storagePath: unknown, userId: string): storagePath is string {
  if (typeof storagePath !== 'string') return false
  if (!storagePath.startsWith(`${userId}/`)) return false
  const rest = storagePath.slice(userId.length + 1)
  return rest.length > 0 && !rest.split('/').some(seg => seg === '' || seg === '.' || seg === '..')
}

const SUPPORTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const
export type SupportedImageType = (typeof SUPPORTED_IMAGE_TYPES)[number]

/** Claude accepts these four. Anything else falls back to a text-only prompt. */
export function toSupportedImageType(contentType: string | null | undefined): SupportedImageType | null {
  const t = (contentType || '').split(';')[0].trim().toLowerCase()
  const normalized = t === 'image/jpg' ? 'image/jpeg' : t
  return (SUPPORTED_IMAGE_TYPES as readonly string[]).includes(normalized)
    ? (normalized as SupportedImageType)
    : null
}
