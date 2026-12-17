import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FREE_GAME_CAPS, FREE_STORY_LIMIT } from './plans'

/**
 * The free-tier tombstone triggers (Phase 5) carry at most the free allowance
 * over to a re-created account. That allowance is written as a literal in SQL;
 * this pins it to plans.ts so changing one without the other fails here.
 */
describe('free-tier tombstone caps', () => {
  it('match FREE_STORY_LIMIT and FREE_GAME_CAPS', () => {
    const dir = join(__dirname, '../../supabase/migrations')
    const latest = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .filter((f) => readFileSync(join(dir, f), 'utf8').includes('function public.free_tier_carry_caps('))
      .pop()
    expect(latest).toBeDefined()
    const sql = readFileSync(join(dir, latest!), 'utf8')
    const literal = /free_tier_carry_caps\(\)[\s\S]*?select '(\{[^']*\})'::jsonb/.exec(sql)?.[1]
    expect(literal).toBeDefined()
    expect(JSON.parse(literal!)).toEqual({ story: FREE_STORY_LIMIT, ...FREE_GAME_CAPS })
  })
})
