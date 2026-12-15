/**
 * Polls GET /api/stories/generation/[requestId] until the story shows up, the
 * attempt is known to have failed, or the deadline passes. Replaces the old
 * "billed but lost" dead end when a phone drops the connection mid-generation.
 *
 * I/O is injected so the loop is unit-testable without timers or a network.
 */
import type { Story } from '@/lib/types'

export interface RecoveryDeps {
  /** Resolves with the HTTP status and parsed JSON body (or null). Rejects on network failure. */
  fetchStatus: (requestId: string) => Promise<{ httpStatus: number; body: unknown }>
  sleep: (ms: number) => Promise<void>
  now: () => number
}

export interface RecoveryOptions {
  /** Stop polling at this epoch-ms time. At least one poll always happens. */
  deadline: number
  intervalMs?: number
  /**
   * A 404 means no reservation exists for this request: it never reached the
   * server, or the ledger was unavailable. Don't wait out the full deadline for
   * a row that won't appear.
   */
  notFoundGraceMs?: number
}

export type RecoveryOutcome =
  | { outcome: 'succeeded'; story: Story }
  | { outcome: 'failed' }
  | { outcome: 'unauthorized' }
  | { outcome: 'gave_up' }

export async function waitForGeneratedStory(
  requestId: string,
  options: RecoveryOptions,
  deps: RecoveryDeps
): Promise<RecoveryOutcome> {
  const intervalMs = options.intervalMs ?? 4_000
  const notFoundGraceMs = options.notFoundGraceMs ?? 20_000
  const pollingStartedAt = deps.now()

  for (;;) {
    try {
      const { httpStatus, body } = await deps.fetchStatus(requestId)
      const b = (body && typeof body === 'object' ? body : {}) as { status?: unknown; story?: unknown }

      if (httpStatus === 401) return { outcome: 'unauthorized' }

      if (httpStatus === 200) {
        if (b.status === 'succeeded') {
          // Succeeded but no story: it was deleted. Nothing to recover.
          return b.story && typeof b.story === 'object'
            ? { outcome: 'succeeded', story: b.story as Story }
            : { outcome: 'failed' }
        }
        if (b.status === 'failed') return { outcome: 'failed' }
        // 'reserved': still being written. Keep polling.
      } else if (httpStatus === 404) {
        if (deps.now() - pollingStartedAt >= notFoundGraceMs) return { outcome: 'gave_up' }
      }
      // Anything else (5xx, odd body): transient, keep polling.
    } catch {
      // Still offline: keep polling until the deadline.
    }

    const remaining = options.deadline - deps.now()
    if (remaining <= 0) return { outcome: 'gave_up' }
    await deps.sleep(Math.min(intervalMs, remaining))
  }
}
