/**
 * Pure helpers shared by the generate-story route, the recovery endpoint and
 * the client hook. No I/O; unit-tested.
 */
import type { Story } from '@/lib/types'
import { subscriptionRequiredMessage } from '@/lib/billing/messages'

/**
 * Mirrors `maxDuration` in app/api/generate-story/route.ts (which Next needs as
 * a literal there). A function still `reserved` after this plus a margin was
 * killed by the platform and will never finish.
 */
export const SERVER_MAX_DURATION_MS = 300_000
export const STALE_RESERVATION_MS = SERVER_MAX_DURATION_MS + 60_000

export type GenerationStatus = 'reserved' | 'succeeded' | 'failed'

export interface UsageRowForStatus {
  status: string
  created_at: string
}

/** A reservation the platform killed mid-generation reads as failed, not "still writing" forever. */
export function effectiveGenerationStatus(row: UsageRowForStatus, nowMs: number): GenerationStatus {
  if (row.status === 'succeeded' || row.status === 'failed') return row.status
  const created = Date.parse(row.created_at)
  if (Number.isFinite(created) && nowMs - created > STALE_RESERVATION_MS) return 'failed'
  return 'reserved'
}

/** Successful POST /api/generate-story body. */
export interface GenerateStorySuccess {
  storyId: string
  story: Story
  warning?: string
  /** True when this requestId had already produced the story. */
  replayed?: boolean
}

/** GET /api/stories/generation/[requestId] body. */
export interface GenerationStatusResponse {
  status: GenerationStatus
  story?: Story
}

export type GenerateResponseInterpretation =
  | { kind: 'success'; result: GenerateStorySuccess }
  | { kind: 'unauthorized' }
  | { kind: 'subscription_required'; message: string }
  /** Another request with this requestId is still running: poll for it. */
  | { kind: 'in_progress' }
  | { kind: 'error'; message: string }

/** Maps an HTTP status + parsed JSON body from POST /api/generate-story to what the client should do. */
export function interpretGenerateResponse(httpStatus: number, body: unknown): GenerateResponseInterpretation {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>

  if (httpStatus === 401) return { kind: 'unauthorized' }
  if (httpStatus === 402) return { kind: 'subscription_required', message: subscriptionRequiredMessage(b.reason) }
  if (httpStatus === 409 && b.error === 'generation_in_progress') return { kind: 'in_progress' }

  if (httpStatus >= 200 && httpStatus < 300 && typeof b.storyId === 'string' && b.story && typeof b.story === 'object') {
    return { kind: 'success', result: b as unknown as GenerateStorySuccess }
  }

  const message =
    (typeof b.message === 'string' && b.message) ||
    (typeof b.error === 'string' && b.error) ||
    'Failed to generate story'
  return { kind: 'error', message }
}

/**
 * How long to keep polling the recovery endpoint after the connection dropped.
 * The server may keep writing until its own maxDuration, so wait that out
 * (plus a margin), but always take at least one short look.
 */
export function recoveryDeadline(startedAtMs: number, nowMs: number): number {
  return Math.max(startedAtMs + SERVER_MAX_DURATION_MS + 30_000, nowMs + 15_000)
}

/**
 * crypto.randomUUID only exists in secure contexts. The native shell on a LAN
 * dev server (http://192.168.x.x) isn't one, so fall back to getRandomValues.
 */
export function newRequestId(c: Pick<Crypto, 'getRandomValues'> & { randomUUID?: () => string } = globalThis.crypto): string {
  if (typeof c.randomUUID === 'function') return c.randomUUID()
  const bytes = c.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40 // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // RFC 4122 variant
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
