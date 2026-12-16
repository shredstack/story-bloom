import { describe, expect, it } from 'vitest'
import { buildReport, parseReportArgs, renderReport, type LedgerRow } from '../usage-report'

const row = (over: Partial<LedgerRow>): LedgerRow => ({
  user_id: 'u1',
  feature: 'story',
  status: 'succeeded',
  access_kind: 'trial',
  created_at: '2027-01-10T00:00:00Z',
  meta: {},
  ...over,
})

const story = (user: string, status: string, meta: Record<string, unknown> = {}) =>
  row({
    user_id: user,
    status,
    meta: {
      text_model: 'claude-sonnet-4-6',
      input_tokens: 1_000,
      output_tokens: 1_000,
      image_model: 'gpt-image-1',
      image_quality: 'medium',
      images_generated: 1,
      enforcement: 'shadow',
      ...meta,
    },
  })

describe('buildReport', () => {
  it('prices every attempt and divides by the stories saved', () => {
    const r = buildReport([
      story('u1', 'succeeded'),
      story('u1', 'succeeded'),
      // Text spent, image failed: still costs.
      story('u2', 'failed', { images_generated: 0 }),
      // In flight: not counted until it settles.
      story('u2', 'reserved'),
    ])
    // Text per attempt: 1000 × $3/M + 1000 × $15/M = $0.018.
    expect(r.storyCost.attempts).toBe(3)
    expect(r.storyCost.saved).toBe(2)
    expect(r.storyCost.textUsd).toBeCloseTo(0.054, 6)
    expect(r.storyCost.imageUsd).toBeCloseTo(0.084, 6)
    expect(r.storyCost.perSavedStory).toBeCloseTo(0.069, 6)
    expect(r.storyCost.unpriced).toEqual([])
  })

  it('names models it has no price for', () => {
    const r = buildReport([story('u1', 'succeeded', { text_model: 'claude-next', image_model: 'gpt-image-9' })])
    expect(r.storyCost.unpriced).toEqual(['claude-next', 'gpt-image-9:medium'])
    expect(r.storyCost.textUsd).toBe(0)
  })

  it('leaves out the D5 backfill and tombstone carry-overs', () => {
    const r = buildReport([
      row({ meta: { backfill: true } }),
      row({ meta: { carried_over: true } }),
      story('u1', 'succeeded'),
    ])
    expect(r.rows).toBe(1)
    expect(r.features).toEqual([{ feature: 'story', succeeded: 1, failed: 0, reserved: 0, accounts: 1 }])
  })

  it('counts would-block rows and the accounts behind them', () => {
    const r = buildReport([
      row({ user_id: 'u1', status: 'reserved', meta: { would_block: 'trial_limit' } }),
      row({ user_id: 'u1', status: 'succeeded', meta: { would_block: 'trial_limit' } }),
      row({ user_id: 'u2', status: 'succeeded', meta: { would_block: 'trial_limit' } }),
      row({ user_id: 'u3', feature: 'pet_portrait', meta: { would_block: 'trial_limit' } }),
      row({ user_id: 'u4', access_kind: 'premium', meta: { would_block: 'daily_cap' } }),
    ])
    expect(r.wouldBlock).toEqual([
      { feature: 'story', reason: 'trial_limit', rows: 3, accounts: 2 },
      { feature: 'pet_portrait', reason: 'trial_limit', rows: 1, accounts: 1 },
      { feature: 'story', reason: 'daily_cap', rows: 1, accounts: 1 },
    ])
  })

  it('summarises saved stories per account and the enforcement recorded', () => {
    const rows = [
      ...Array.from({ length: 10 }, () => story('heavy', 'succeeded')),
      story('light', 'succeeded'),
      story('mid', 'succeeded'),
      story('mid', 'succeeded'),
      row({ feature: 'ocr', meta: {} }),
    ]
    const r = buildReport(rows)
    expect(r.storiesPerAccount).toEqual({ max: 10, p50: 2, p90: 10, accounts: 3 })
    expect(r.enforcement).toEqual({ shadow: 13, unrecorded: 1 })
  })

  it('renders without ids', () => {
    const text = renderReport(buildReport([story('00000000-0000-4000-8000-000000000001', 'succeeded')]), 7).join('\n')
    expect(text).toMatch(/per saved story/)
    expect(text).not.toMatch(/00000000-/)
  })
})

describe('parseReportArgs', () => {
  it('needs an env file and a sane window', () => {
    expect(parseReportArgs(['--env-file', 'p.env'])).toEqual({ envFile: 'p.env', days: 7 })
    expect(parseReportArgs(['--env-file', 'p.env', '--days', '14'])).toEqual({ envFile: 'p.env', days: 14 })
    expect(() => parseReportArgs([])).toThrow(/required/)
    expect(() => parseReportArgs(['--env-file', 'p.env', '--days', '0'])).toThrow(/1 to 90/)
    expect(() => parseReportArgs(['--env-file', 'p.env', '--days', '3.5'])).toThrow(/1 to 90/)
    expect(() => parseReportArgs(['--env-file', 'p.env', '--apply'])).toThrow(/unknown option/)
  })
})
