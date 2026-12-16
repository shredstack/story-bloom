'use client'

import { useState, useEffect, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { redirectToSignIn } from '@/lib/api/redirectToSignIn'
import {
  interpretGenerateResponse,
  newRequestId,
  recoveryDeadline,
  type GenerateResponseInterpretation,
  type GenerateStorySuccess,
} from '@/lib/stories/generationStatus'
import { waitForGeneratedStory, type RecoveryDeps } from '@/lib/stories/recovery'
import type { Story, Illustration } from '@/lib/types'
import { billingFetch } from '@/lib/billing/billingFetch'

export function useStories(childId: string | undefined) {
  const [stories, setStories] = useState<Story[]>([])
  const [loading, setLoading] = useState(true)
  const supabase = createClient()

  const fetchStories = useCallback(async () => {
    if (!childId) {
      setStories([])
      setLoading(false)
      return
    }

    setLoading(true)
    const { data, error } = await supabase
      .from('stories')
      .select('*')
      .eq('child_id', childId)
      .order('created_at', { ascending: false })

    if (error) {
      console.error('Error fetching stories:', error)
      setLoading(false)
      return
    }

    setStories(data || [])
    setLoading(false)
  }, [childId, supabase])

  useEffect(() => {
    fetchStories()
  }, [fetchStories])

  const toggleFavorite = async (storyId: string): Promise<boolean> => {
    const story = stories.find(s => s.id === storyId)
    if (!story) return false

    const { error } = await supabase
      .from('stories')
      .update({ is_favorited: !story.is_favorited })
      .eq('id', storyId)

    if (error) {
      console.error('Error toggling favorite:', error)
      return false
    }

    setStories(prev =>
      prev.map(s => s.id === storyId ? { ...s, is_favorited: !s.is_favorited } : s)
    )
    return true
  }

  const deleteStory = async (storyId: string): Promise<boolean> => {
    const { error } = await supabase
      .from('stories')
      .delete()
      .eq('id', storyId)

    if (error) {
      console.error('Error deleting story:', error)
      return false
    }

    setStories(prev => prev.filter(s => s.id !== storyId))
    return true
  }

  const updateStoryIllustrations = async (
    storyId: string,
    illustrations: Illustration[]
  ): Promise<boolean> => {
    const { error } = await supabase
      .from('stories')
      .update({ illustrations })
      .eq('id', storyId)

    if (error) {
      console.error('Error updating story illustrations:', error)
      return false
    }

    setStories(prev =>
      prev.map(s => s.id === storyId ? { ...s, illustrations } : s)
    )
    return true
  }

  return {
    stories,
    loading,
    toggleFavorite,
    deleteStory,
    updateStoryIllustrations,
    refreshStories: fetchStories,
  }
}


/**
 * Generating a story is one long request: Claude writes the text, then
 * gpt-image-1 draws the illustration, then it uploads to storage and the server
 * saves the story. That routinely takes 25-90s, so the browser holds a
 * connection open the whole time. On a phone that connection is fragile:
 * locking the screen, backgrounding the app, or a wifi/cellular handoff kills it.
 *
 * Each attempt carries a client-generated requestId. The server records it in
 * usage_events and saves the story itself, so a dropped connection no longer
 * loses a story we paid for: the hook polls
 * GET /api/stories/generation/[requestId] and picks the story up from there.
 *
 * The ceiling MUST stay above `maxDuration` in `app/api/generate-story/route.ts`
 * (300s). Abort first and we'd start polling while the server is still writing,
 * which works but wastes requests. Let the server hit its own ceiling first and
 * the real error comes back instead. Raise both together.
 */
const GENERATION_TIMEOUT_MS = 310_000

/**
 * A network failure this fast almost certainly never reached the server. With
 * requestId idempotency a re-POST is safe either way (the server returns the
 * existing story or says it's still in progress), but past this point the work
 * is probably underway, so we poll for it instead of re-sending.
 */
const SAFE_RETRY_WINDOW_MS = 3_000

const NETWORK_ERROR_MESSAGE =
  "The connection dropped before the story was ready. This can happen if the app goes to sleep or your connection changes while it's writing. Tap Generate to try again."

const TIMEOUT_ERROR_MESSAGE =
  'The story took too long to write and timed out. Tap Generate to try again.'

const FAILED_ERROR_MESSAGE = "That story didn't finish. Tap Generate to try again."

const GENERIC_ERROR_MESSAGE = 'LLM API failure - please try again!'

/**
 * A TypeError here means the transport failed rather than the server: fetch()
 * rejecting before any response, or a connection that drops mid-body so
 * `response.json()` throws.
 */
function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError
}

/**
 * `controller.abort()` rejects the fetch with a DOMException named AbortError.
 * Match on the name alone: a failed `instanceof` would leak the engine's raw
 * "signal is aborted without reason" text to a parent.
 */
function isTimeoutError(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'AbortError'
}

const browserRecoveryDeps: RecoveryDeps = {
  fetchStatus: async (requestId) => {
    const response = await fetch(`/api/stories/generation/${encodeURIComponent(requestId)}`, {
      cache: 'no-store',
    })
    const body = await response.json().catch(() => null)
    return { httpStatus: response.status, body }
  },
  sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => Date.now(),
}

export interface GenerateStoryInput {
  childId: string
  customPrompt: string | null
  /** A custom_illustrations row id. The server looks the image up itself. */
  illustrationId: string | null
}

export type GenerateStoryOutcome =
  | ({ status: 'success' } & GenerateStorySuccess)
  /** Already redirecting to sign-in. */
  | { status: 'unauthorized' }
  /** `error` holds the parent-facing message. */
  | { status: 'error' }

/** Thrown inside an attempt when the server didn't answer with our JSON. */
class NonJsonResponseError extends Error {}

export function useGenerateStory() {
  const [generating, setGenerating] = useState(false)
  /** True while polling for a story whose connection dropped. */
  const [recovering, setRecovering] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const generateStory = async (input: GenerateStoryInput): Promise<GenerateStoryOutcome> => {
    setGenerating(true)
    setRecovering(false)
    setError(null)

    // One id per generation attempt; reused for the retry and the recovery poll.
    const requestId = newRequestId()
    const payload = {
      requestId,
      childId: input.childId,
      customPrompt: input.customPrompt,
      illustrationId: input.illustrationId,
    }

    const post = async () => {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), GENERATION_TIMEOUT_MS)
      try {
        const response = await billingFetch('/api/generate-story', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        })

        const contentType = response.headers.get('content-type')
        if (!contentType || !contentType.includes('application/json')) {
          // e.g. a platform 502/504 HTML page: our function is no longer running.
          console.error('API returned non-JSON response:', {
            status: response.status,
            contentType,
            url: response.url,
          })
          throw new NonJsonResponseError(GENERIC_ERROR_MESSAGE)
        }

        return interpretGenerateResponse(response.status, await response.json())
      } finally {
        clearTimeout(timeoutId)
      }
    }

    const recover = async (deadline: number, fallbackMessage: string): Promise<GenerateStoryOutcome> => {
      setRecovering(true)
      const recovered = await waitForGeneratedStory(requestId, { deadline }, browserRecoveryDeps)
      switch (recovered.outcome) {
        case 'succeeded':
          return { status: 'success', storyId: recovered.story.id, story: recovered.story, replayed: true }
        case 'unauthorized':
          redirectToSignIn()
          return { status: 'unauthorized' }
        case 'failed':
          setError(FAILED_ERROR_MESSAGE)
          return { status: 'error' }
        case 'gave_up':
          setError(fallbackMessage)
          return { status: 'error' }
      }
    }

    const startedAt = Date.now()

    try {
      let interpreted: GenerateResponseInterpretation
      try {
        interpreted = await post()
      } catch (err) {
        const elapsed = Date.now() - startedAt
        console.error('Story generation failed:', err)

        if (isNetworkError(err) && elapsed < SAFE_RETRY_WINDOW_MS) {
          console.warn(`Request failed after ${elapsed}ms, probably before reaching the server; retrying once.`)
          try {
            interpreted = await post()
          } catch (retryErr) {
            console.error('Story generation retry failed:', retryErr)
            return await recover(recoveryDeadline(startedAt, Date.now()), NETWORK_ERROR_MESSAGE)
          }
        } else if (isTimeoutError(err)) {
          return await recover(recoveryDeadline(startedAt, Date.now()), TIMEOUT_ERROR_MESSAGE)
        } else if (isNetworkError(err)) {
          return await recover(recoveryDeadline(startedAt, Date.now()), NETWORK_ERROR_MESSAGE)
        } else if (err instanceof NonJsonResponseError) {
          // The function is gone; take one short look in case it saved first.
          return await recover(Date.now() + 15_000, GENERIC_ERROR_MESSAGE)
        } else {
          setError(err instanceof Error ? err.message : 'An error occurred')
          return { status: 'error' }
        }
      }

      switch (interpreted.kind) {
        case 'success':
          return { status: 'success', ...interpreted.result }
        case 'unauthorized':
          redirectToSignIn()
          return { status: 'unauthorized' }
        case 'subscription_required':
          // Phase 4 replaces this with the paywall sheet.
          setError(interpreted.message)
          return { status: 'error' }
        case 'in_progress':
          return await recover(recoveryDeadline(startedAt, Date.now()), NETWORK_ERROR_MESSAGE)
        case 'error':
          console.error('API error response:', interpreted.message)
          setError(interpreted.message)
          return { status: 'error' }
      }
    } finally {
      setGenerating(false)
      setRecovering(false)
    }
  }

  return { generateStory, generating, recovering, error }
}
