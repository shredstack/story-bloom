import { describe, expect, it } from 'vitest'
import { waitForGeneratedStory, type RecoveryDeps } from './recovery'

type Reply = { httpStatus: number; body: unknown } | 'offline'

/** A fake clock + scripted endpoint. The last reply repeats once the script runs out. */
function fakeDeps(replies: Reply[], start = 0) {
  let now = start
  let calls = 0
  const deps: RecoveryDeps = {
    fetchStatus: async () => {
      const reply = replies[Math.min(calls, replies.length - 1)]
      calls++
      if (reply === 'offline') throw new TypeError('Failed to fetch')
      return reply
    },
    sleep: async (ms) => {
      now += ms
    },
    now: () => now,
  }
  return { deps, calls: () => calls, now: () => now }
}

const story = { id: 'story-1', title: 'Found it' }

describe('waitForGeneratedStory', () => {
  it('returns the story once the server reports it succeeded', async () => {
    const f = fakeDeps([
      { httpStatus: 200, body: { status: 'reserved' } },
      'offline',
      { httpStatus: 200, body: { status: 'succeeded', story } },
    ])
    const result = await waitForGeneratedStory('r', { deadline: 60_000, intervalMs: 1_000 }, f.deps)
    expect(result).toEqual({ outcome: 'succeeded', story })
    expect(f.calls()).toBe(3)
  })

  it('stops at a failed attempt', async () => {
    const f = fakeDeps([{ httpStatus: 200, body: { status: 'failed' } }])
    expect(await waitForGeneratedStory('r', { deadline: 60_000 }, f.deps)).toEqual({ outcome: 'failed' })
  })

  it('treats succeeded-without-story (deleted) as failed', async () => {
    const f = fakeDeps([{ httpStatus: 200, body: { status: 'succeeded' } }])
    expect(await waitForGeneratedStory('r', { deadline: 60_000 }, f.deps)).toEqual({ outcome: 'failed' })
  })

  it('reports unauthorized immediately', async () => {
    const f = fakeDeps([{ httpStatus: 401, body: { error: 'Unauthorized' } }])
    expect(await waitForGeneratedStory('r', { deadline: 60_000 }, f.deps)).toEqual({ outcome: 'unauthorized' })
  })

  it('gives up at the deadline while still reserved', async () => {
    const f = fakeDeps([{ httpStatus: 200, body: { status: 'reserved' } }])
    const result = await waitForGeneratedStory('r', { deadline: 10_000, intervalMs: 4_000 }, f.deps)
    expect(result).toEqual({ outcome: 'gave_up' })
    expect(f.now()).toBe(10_000)
    // Polls at 0, 4s, 8s and a last look at the deadline.
    expect(f.calls()).toBe(4)
  })

  it('gives up early on a request the server never recorded', async () => {
    const f = fakeDeps([{ httpStatus: 404, body: { error: 'not_found' } }])
    const result = await waitForGeneratedStory(
      'r',
      { deadline: 300_000, intervalMs: 5_000, notFoundGraceMs: 20_000 },
      f.deps
    )
    expect(result).toEqual({ outcome: 'gave_up' })
    expect(f.now()).toBe(20_000)
  })

  it('polls at least once even when the deadline has already passed', async () => {
    const f = fakeDeps([{ httpStatus: 200, body: { status: 'succeeded', story } }], 100_000)
    expect(await waitForGeneratedStory('r', { deadline: 50_000 }, f.deps)).toEqual({ outcome: 'succeeded', story })
  })

  it('keeps polling through server errors and offline periods', async () => {
    const f = fakeDeps([
      'offline',
      { httpStatus: 500, body: null },
      { httpStatus: 200, body: { status: 'succeeded', story } },
    ])
    expect(await waitForGeneratedStory('r', { deadline: 60_000, intervalMs: 1_000 }, f.deps)).toEqual({
      outcome: 'succeeded',
      story,
    })
  })
})
