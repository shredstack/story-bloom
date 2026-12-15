import { describe, expect, it } from 'vitest'
import {
  SERVER_MAX_DURATION_MS,
  STALE_RESERVATION_MS,
  effectiveGenerationStatus,
  interpretGenerateResponse,
  newRequestId,
  recoveryDeadline,
} from './generationStatus'
import { isUuid } from './generationRequest'

describe('effectiveGenerationStatus', () => {
  const now = Date.parse('2026-12-15T12:00:00Z')

  it('passes finished statuses through', () => {
    expect(effectiveGenerationStatus({ status: 'succeeded', created_at: '2020-01-01T00:00:00Z' }, now)).toBe('succeeded')
    expect(effectiveGenerationStatus({ status: 'failed', created_at: '2026-12-15T11:59:59Z' }, now)).toBe('failed')
  })

  it('keeps a recent reservation as in progress', () => {
    const created = new Date(now - 60_000).toISOString()
    expect(effectiveGenerationStatus({ status: 'reserved', created_at: created }, now)).toBe('reserved')
  })

  it('reports a reservation older than the server could have run as failed', () => {
    const created = new Date(now - STALE_RESERVATION_MS - 1).toISOString()
    expect(effectiveGenerationStatus({ status: 'reserved', created_at: created }, now)).toBe('failed')
    expect(STALE_RESERVATION_MS).toBeGreaterThan(SERVER_MAX_DURATION_MS)
  })
})

describe('interpretGenerateResponse', () => {
  const story = { id: 's1', title: 'T' }

  it('recognises success', () => {
    expect(interpretGenerateResponse(200, { storyId: 's1', story })).toEqual({
      kind: 'success',
      result: { storyId: 's1', story },
    })
  })

  it('maps 401, 402 and 409 in-progress', () => {
    expect(interpretGenerateResponse(401, { error: 'Unauthorized' })).toEqual({ kind: 'unauthorized' })
    const paywall = interpretGenerateResponse(402, { error: 'subscription_required', reason: 'daily_cap' })
    expect(paywall.kind).toBe('subscription_required')
    expect(paywall.kind === 'subscription_required' && paywall.message).toMatch(/tomorrow/)
    expect(interpretGenerateResponse(409, { error: 'generation_in_progress' })).toEqual({ kind: 'in_progress' })
  })

  it('prefers a friendly message, then the error string, then a default', () => {
    expect(interpretGenerateResponse(409, { error: 'request_already_used', message: 'Tap again' })).toEqual({
      kind: 'error',
      message: 'Tap again',
    })
    expect(interpretGenerateResponse(500, { error: 'Failed to parse story response' })).toEqual({
      kind: 'error',
      message: 'Failed to parse story response',
    })
    expect(interpretGenerateResponse(500, null)).toEqual({ kind: 'error', message: 'Failed to generate story' })
  })

  it('does not treat a 200 without a story as success', () => {
    expect(interpretGenerateResponse(200, { title: 'old shape' }).kind).toBe('error')
  })
})

describe('recoveryDeadline', () => {
  it('waits out the server max duration from when the request started', () => {
    const started = 1_000_000
    expect(recoveryDeadline(started, started + 20_000)).toBe(started + SERVER_MAX_DURATION_MS + 30_000)
  })

  it('always allows a short look, even after a long timeout', () => {
    const started = 1_000_000
    const now = started + 400_000
    expect(recoveryDeadline(started, now)).toBe(now + 15_000)
  })
})

describe('newRequestId', () => {
  it('uses crypto.randomUUID when available', () => {
    const id = newRequestId({ randomUUID: () => 'fixed', getRandomValues: <T extends ArrayBufferView | null>(a: T) => a })
    expect(id).toBe('fixed')
  })

  it('falls back to a v4 UUID from getRandomValues outside secure contexts', () => {
    const id = newRequestId({
      getRandomValues: <T extends ArrayBufferView | null>(a: T) => {
        const bytes = a as unknown as Uint8Array
        for (let i = 0; i < bytes.length; i++) bytes[i] = 0xff
        return a
      },
    })
    expect(isUuid(id)).toBe(true)
    expect(id[14]).toBe('4')
    expect(['8', '9', 'a', 'b']).toContain(id[19])
  })
})
