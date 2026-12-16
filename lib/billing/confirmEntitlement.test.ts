import { describe, expect, it } from 'vitest'
import type { AccessSummary } from './access'
import { CONFIRM_DELAYS_MS, confirmPremium } from './confirmEntitlement'

const trial: AccessSummary = {
  state: { kind: 'trial', freeStoriesUsed: 3, freeStoriesLimit: 3 },
  storiesThisMonth: 0,
  monthlyCap: 60,
  enforcement: 'on',
}
const premium: AccessSummary = { ...trial, state: { kind: 'premium', source: 'subscription' } }

function deps(answers: Array<AccessSummary | null | Error>) {
  const slept: number[] = []
  let calls = 0
  return {
    slept,
    calls: () => calls,
    deps: {
      sleep: async (ms: number) => {
        slept.push(ms)
      },
      readAccess: async () => {
        const answer = answers[calls++] ?? null
        if (answer instanceof Error) throw answer
        return answer
      },
    },
  }
}

describe('confirmPremium', () => {
  it('waits out the webhook and returns the first Premium answer', async () => {
    const d = deps([trial, null, premium, premium])
    await expect(confirmPremium(d.deps)).resolves.toEqual(premium)
    expect(d.calls()).toBe(3)
    expect(d.slept).toEqual(CONFIRM_DELAYS_MS.slice(0, 3))
  })

  it('treats a failed read as one missed poll', async () => {
    const d = deps([new Error('offline'), premium])
    await expect(confirmPremium(d.deps)).resolves.toEqual(premium)
  })

  it('gives up after the schedule (about 30 s) so the server answer wins', async () => {
    const d = deps([])
    await expect(confirmPremium(d.deps)).resolves.toBeNull()
    expect(d.slept).toEqual([...CONFIRM_DELAYS_MS])
    expect(CONFIRM_DELAYS_MS.reduce((a, b) => a + b, 0)).toBe(30_000)
  })
})
