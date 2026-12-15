import { describe, expect, it } from 'vitest'
import {
  DAILY_STORY_CAP,
  FREE_GAME_CAPS,
  FREE_STORY_LIMIT,
  MONTHLY_STORY_CAP,
  getEnforcementMode,
  limitsFor,
} from './plans'

describe('getEnforcementMode', () => {
  it('defaults to off when unset or empty', () => {
    expect(getEnforcementMode(undefined)).toBe('off')
    expect(getEnforcementMode('')).toBe('off')
  })

  it('accepts the three modes, case- and whitespace-insensitively', () => {
    expect(getEnforcementMode('off')).toBe('off')
    expect(getEnforcementMode('shadow')).toBe('shadow')
    expect(getEnforcementMode('on')).toBe('on')
    expect(getEnforcementMode(' ON ')).toBe('on')
    expect(getEnforcementMode('Shadow')).toBe('shadow')
  })

  it('treats anything unknown as off, so a typo never blocks families', () => {
    expect(getEnforcementMode('true')).toBe('off')
    expect(getEnforcementMode('enabled')).toBe('off')
    expect(getEnforcementMode('onn')).toBe('off')
    expect(getEnforcementMode('1')).toBe('off')
  })
})

describe('limitsFor', () => {
  it('only enforces when the mode is on', () => {
    expect(limitsFor('story', 'off').enforce).toBe(false)
    expect(limitsFor('story', 'shadow').enforce).toBe(false)
    expect(limitsFor('story', 'on').enforce).toBe(true)
  })

  it('carries the story limits from the spec', () => {
    expect(limitsFor('story', 'on')).toEqual({
      enforce: true,
      trial_lifetime: FREE_STORY_LIMIT,
      premium_monthly: MONTHLY_STORY_CAP,
      premium_daily: DAILY_STORY_CAP,
      premium_entitlement: 'storybloom_premium',
    })
    expect(FREE_STORY_LIMIT).toBe(3)
    expect(MONTHLY_STORY_CAP).toBe(60)
    expect(DAILY_STORY_CAP).toBe(15)
  })

  it('uses the free-tier game caps for game features', () => {
    expect(limitsFor('pet_portrait', 'on').trial_lifetime).toBe(FREE_GAME_CAPS.pet_portrait)
    expect(limitsFor('scavenger_verify', 'on').trial_lifetime).toBe(FREE_GAME_CAPS.scavenger_verify)
  })

  it('never caps or enforces OCR', () => {
    expect(limitsFor('ocr', 'on')).toEqual({
      enforce: false,
      trial_lifetime: null,
      premium_monthly: null,
      premium_daily: null,
      premium_entitlement: 'storybloom_premium',
    })
  })
})
