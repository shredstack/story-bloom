import { describe, expect, it } from 'vitest'
import { decideReservation, parseReserveResult, reservationErrorResponse, type ReserveResult } from './reservation'
import { subscriptionRequiredMessage } from './messages'

const base: ReserveResult = {
  id: 'usage-1',
  allowed: true,
  recorded: true,
  existing: false,
  status: 'reserved',
  story_id: null,
  access_kind: 'trial',
  reason: null,
}

describe('decideReservation', () => {
  it('proceeds with the usage id when allowed, in every mode', () => {
    for (const mode of ['off', 'shadow', 'on'] as const) {
      expect(decideReservation(base, mode)).toEqual({ kind: 'proceed', usageId: 'usage-1', wouldBlock: null })
    }
  })

  describe('over the limit', () => {
    const over: ReserveResult = { ...base, allowed: false, reason: 'trial_limit' }

    it('off: proceeds silently', () => {
      expect(decideReservation(over, 'off')).toEqual({ kind: 'proceed', usageId: 'usage-1', wouldBlock: null })
    })

    it('shadow: proceeds and reports what would have been blocked', () => {
      expect(decideReservation(over, 'shadow')).toEqual({
        kind: 'proceed',
        usageId: 'usage-1',
        wouldBlock: 'trial_limit',
      })
    })

    it('on: blocks with the reason', () => {
      const overUnrecorded = { ...over, id: null, recorded: false, status: null }
      expect(decideReservation(overUnrecorded, 'on')).toEqual({ kind: 'blocked', reason: 'trial_limit' })
    })
  })

  describe('repeated requestId', () => {
    it('replays a succeeded story instead of generating again', () => {
      const r = { ...base, existing: true, status: 'succeeded' as const, story_id: 'story-9' }
      expect(decideReservation(r, 'off')).toEqual({ kind: 'replay', storyId: 'story-9' })
      expect(decideReservation(r, 'on')).toEqual({ kind: 'replay', storyId: 'story-9' })
    })

    it('reports in-progress while the first request is still running', () => {
      expect(decideReservation({ ...base, existing: true, status: 'reserved' }, 'off')).toEqual({ kind: 'in_progress' })
    })

    it('refuses to reuse a failed request id', () => {
      expect(decideReservation({ ...base, existing: true, status: 'failed' }, 'off')).toEqual({
        kind: 'previous_attempt_finished',
      })
    })

    it('treats a succeeded row whose story was deleted as finished', () => {
      expect(decideReservation({ ...base, existing: true, status: 'succeeded', story_id: null }, 'off')).toEqual({
        kind: 'previous_attempt_finished',
      })
    })
  })

  describe('ledger unavailable (e.g. app deployed before the migration)', () => {
    it('fails open when enforcement is off or shadow', () => {
      expect(decideReservation(null, 'off')).toEqual({ kind: 'proceed', usageId: null, wouldBlock: null })
      expect(decideReservation(null, 'shadow')).toEqual({ kind: 'proceed', usageId: null, wouldBlock: null })
    })

    it('fails closed when enforcement is on', () => {
      expect(decideReservation(null, 'on')).toEqual({ kind: 'unavailable' })
    })
  })
})

describe('reservationErrorResponse', () => {
  it('maps blocked to 402 subscription_required with the reason', () => {
    expect(reservationErrorResponse({ kind: 'blocked', reason: 'daily_cap' })).toEqual({
      status: 402,
      body: { error: 'subscription_required', reason: 'daily_cap', message: expect.stringMatching(/tomorrow/) },
    })
  })

  it('maps in_progress and previous_attempt_finished to 409, unavailable to 503', () => {
    expect(reservationErrorResponse({ kind: 'in_progress' }).status).toBe(409)
    expect(reservationErrorResponse({ kind: 'in_progress' }).body.error).toBe('generation_in_progress')
    expect(reservationErrorResponse({ kind: 'previous_attempt_finished' }).status).toBe(409)
    expect(reservationErrorResponse({ kind: 'unavailable' }).status).toBe(503)
  })
})

describe('parseReserveResult', () => {
  it('parses the jsonb reserve_usage returns', () => {
    expect(
      parseReserveResult({
        id: 'u',
        allowed: false,
        recorded: true,
        existing: false,
        status: 'reserved',
        story_id: null,
        access_kind: 'trial',
        reason: 'trial_limit',
        feature: 'story',
        used: { lifetime: 3, month: 3, day: 1 },
      })
    ).toEqual({
      id: 'u',
      allowed: false,
      recorded: true,
      existing: false,
      status: 'reserved',
      story_id: null,
      access_kind: 'trial',
      reason: 'trial_limit',
    })
  })

  it('returns null for payloads it does not understand', () => {
    expect(parseReserveResult(null)).toBeNull()
    expect(parseReserveResult('nope')).toBeNull()
    expect(parseReserveResult({ id: 'u' })).toBeNull()
  })

  it('drops unknown status and reason values', () => {
    const r = parseReserveResult({ allowed: true, existing: false, status: 'weird', reason: 'other' })
    expect(r?.status).toBeNull()
    expect(r?.reason).toBeNull()
    expect(r?.id).toBeNull()
  })
})

describe('subscriptionRequiredMessage', () => {
  it('has a specific message per reason and a default', () => {
    expect(subscriptionRequiredMessage('daily_cap')).toMatch(/tomorrow/)
    expect(subscriptionRequiredMessage('monthly_cap')).toMatch(/1st/)
    expect(subscriptionRequiredMessage('trial_limit')).toMatch(/free stories/)
    expect(subscriptionRequiredMessage(undefined)).toBe(subscriptionRequiredMessage('trial_limit'))
    expect(subscriptionRequiredMessage('free_stories_used')).toBe(subscriptionRequiredMessage('trial_limit'))
    expect(subscriptionRequiredMessage('subscription_expired')).toMatch(/ended/)
    expect(subscriptionRequiredMessage('free_limit_reached')).toMatch(/free plan/)
  })

  it("maps reserve_usage's trial_limit by feature", () => {
    expect(reservationErrorResponse({ kind: 'blocked', reason: 'trial_limit' }).body.reason).toBe('free_stories_used')
    expect(reservationErrorResponse({ kind: 'blocked', reason: 'trial_limit' }, 'pet_portrait').body.reason).toBe(
      'free_limit_reached'
    )
    expect(reservationErrorResponse({ kind: 'blocked', reason: 'monthly_cap' }, 'story').body.reason).toBe('monthly_cap')
  })
})
