import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getEnforcementMode } from '@/lib/billing/plans'
import { decideReservation, reservationErrorResponse } from '@/lib/billing/reservation'
import { finishUsage, reserveUsage } from '@/lib/billing/usage'
import {
  CHILD_PROFILE_COLUMNS,
  CUSTOM_ILLUSTRATION_BUCKET,
  isOwnedStoragePath,
  parseGenerateStoryBody,
  toStoryProfile,
  toSupportedImageType,
  type ChildRow,
} from '@/lib/stories/generationRequest'
import type { GenerateStorySuccess } from '@/lib/stories/generationStatus'
import {
  generateStoryContent,
  newStoryTelemetry,
  type SourceIllustrationInput,
} from '@/lib/services/story-generator'
import type { Story } from '@/lib/types'

// Explicit because the illustration path base64-encodes with `Buffer`, which
// does not exist on the edge runtime. Matches the other AI routes.
export const runtime = 'nodejs'

interface IllustrationRow {
  id: string
  name: string
  description: string | null
  image_url: string
  storage_path: string
}

function tryCreateServiceClient(): SupabaseClient | null {
  try {
    return createServiceClient()
  } catch (err) {
    console.error('generate-story: service client unavailable:', err)
    return null
  }
}

/**
 * Reads the parent's uploaded illustration straight from our own storage
 * bucket by its path. Never fetches a URL: the old route fetched whatever URL
 * the client sent (SSRF). Returns null on any problem; the story is then
 * written from the title/description alone, as the old fallback did.
 */
async function loadSourceIllustrationImage(
  supabase: SupabaseClient,
  row: IllustrationRow,
  userId: string
): Promise<SourceIllustrationInput['image']> {
  if (!isOwnedStoragePath(row.storage_path, userId)) {
    console.error('generate-story: illustration storage_path outside the user folder', { illustrationId: row.id })
    return null
  }
  try {
    const { data, error } = await supabase.storage.from(CUSTOM_ILLUSTRATION_BUCKET).download(row.storage_path)
    if (error || !data) {
      console.error('Error downloading illustration:', error)
      return null
    }
    const mediaType = toSupportedImageType(data.type || 'image/jpeg')
    if (!mediaType) {
      console.error('generate-story: unsupported illustration type', { type: data.type })
      return null
    }
    const base64 = Buffer.from(await data.arrayBuffer()).toString('base64')
    return { base64, mediaType }
  } catch (err) {
    console.error('Error loading illustration:', err)
    return null
  }
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now()

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body', code: 'invalid_body' }, { status: 400 })
  }
  const parsed = parseGenerateStoryBody(rawBody)
  if (!parsed.ok) {
    console.error('generate-story rejected request:', parsed.code)
    return NextResponse.json({ error: parsed.error, code: parsed.code }, { status: parsed.status })
  }
  const { requestId, childId, customPrompt, illustrationId } = parsed.value

  const anthropicApiKey = process.env.ANTHROPIC_API_KEY
  if (!anthropicApiKey) {
    return NextResponse.json({ error: 'Anthropic API key not configured' }, { status: 500 })
  }

  // Profile and illustration come from the database under the user's RLS
  // session, never from the request body.
  const { data: child, error: childError } = await supabase
    .from('children')
    .select(CHILD_PROFILE_COLUMNS)
    .eq('id', childId)
    .maybeSingle()
  if (childError) {
    console.error('generate-story: error loading child:', childError)
    return NextResponse.json({ error: 'Failed to load child profile' }, { status: 500 })
  }
  if (!child) {
    return NextResponse.json({ error: 'Child profile not found' }, { status: 404 })
  }
  const profile = toStoryProfile(child as ChildRow)
  if (!profile.ok) {
    console.error('generate-story rejected request:', profile.error)
    return NextResponse.json({ error: profile.error, code: profile.code }, { status: profile.status })
  }

  let illustration: IllustrationRow | null = null
  if (illustrationId) {
    const { data, error } = await supabase
      .from('custom_illustrations')
      .select('id, name, description, image_url, storage_path')
      .eq('id', illustrationId)
      .maybeSingle()
    if (error) {
      console.error('generate-story: error loading illustration:', error)
      return NextResponse.json({ error: 'Failed to load illustration' }, { status: 500 })
    }
    if (!data) {
      return NextResponse.json({ error: 'Illustration not found' }, { status: 404 })
    }
    illustration = data as IllustrationRow
  }

  // Reserve a slot in the usage ledger before spending anything.
  const mode = getEnforcementMode()
  const service = tryCreateServiceClient()
  // Only the service role can save a story (the stories insert policy was
  // dropped in Phase 3), so without it stop before spending anything.
  if (!service) {
    return NextResponse.json(
      { error: 'Story generation is not configured. Please try again later.', code: 'not_configured' },
      { status: 500 }
    )
  }
  const reservation = await reserveUsage({ userId: user.id, feature: 'story', requestId, childId, mode }, service)
  const decision = decideReservation(reservation, mode)

  if (decision.kind === 'replay') {
    const { data: story } = await supabase.from('stories').select('*').eq('id', decision.storyId).maybeSingle()
    if (story) {
      const body: GenerateStorySuccess = { storyId: story.id, story: story as Story, replayed: true }
      return NextResponse.json(body)
    }
    const err = reservationErrorResponse({ kind: 'previous_attempt_finished' })
    return NextResponse.json(err.body, { status: err.status })
  }
  if (decision.kind !== 'proceed') {
    const err = reservationErrorResponse(decision)
    return NextResponse.json(err.body, { status: err.status })
  }
  if (decision.wouldBlock) {
    console.warn('[billing:shadow] would block story generation', {
      userId: user.id,
      reason: decision.wouldBlock,
      accessKind: reservation?.access_kind,
    })
  }

  const usageId = decision.usageId
  const telemetry = newStoryTelemetry()
  let finished = false
  const finish = async (status: 'succeeded' | 'failed', storyId: string | null, extra: Record<string, unknown> = {}) => {
    if (finished) return
    finished = true
    await finishUsage(
      usageId,
      status,
      storyId,
      { ...telemetry, duration_ms: Date.now() - startedAt, enforcement: mode, ...extra },
      service
    )
  }

  try {
    const openaiApiKey = process.env.OPENAI_API_KEY
    const deps = {
      anthropic: new Anthropic({ apiKey: anthropicApiKey }),
      openai: openaiApiKey ? new OpenAI({ apiKey: openaiApiKey }) : null,
      storage: service,
    }

    const sourceIllustration: SourceIllustrationInput | null = illustration
      ? {
          title: illustration.name,
          description: illustration.description,
          image: await loadSourceIllustrationImage(supabase, illustration, user.id),
        }
      : null

    const result = await generateStoryContent(profile.value, customPrompt, sourceIllustration, deps, telemetry)
    if (!result.ok) {
      await finish('failed', null, { error: result.error })
      return NextResponse.json({ error: result.error }, { status: 500 })
    }

    // Saved by the server, so the ledger and the library can't disagree. The
    // service client is used because the user's access token can expire during
    // a long generation, and because clients can no longer insert stories;
    // ownership of childId was checked above under RLS.
    const { data: story, error: insertError } = await service
      .from('stories')
      .insert({
        child_id: childId,
        title: result.story.title,
        content: result.story.content,
        custom_prompt: customPrompt,
        illustrations: result.story.illustrations,
        is_favorited: false,
        source_illustration_url: illustration?.image_url ?? null,
      })
      .select()
      .single()

    if (insertError || !story) {
      console.error('generate-story: error saving story:', insertError)
      await finish('failed', null, { error: 'story_insert_failed' })
      return NextResponse.json({ error: 'Failed to save story. Please try again.' }, { status: 500 })
    }

    await finish('succeeded', story.id)

    const body: GenerateStorySuccess = {
      storyId: story.id,
      story: story as Story,
      ...(result.story.warning ? { warning: result.story.warning } : {}),
    }
    return NextResponse.json(body)
  } catch (error) {
    console.error('Error generating story:', error)
    await finish('failed', null, { error: error instanceof Error ? error.message.slice(0, 500) : 'unknown' })
    return NextResponse.json({ error: 'Failed to generate story. Please try again.' }, { status: 500 })
  }
}

// Paired with GENERATION_TIMEOUT_MS in `lib/hooks/useStories.ts`, which must
// stay above this so the server's own error wins the race, and with
// SERVER_MAX_DURATION_MS in `lib/stories/generationStatus.ts`. Raise all together.
export const maxDuration = 300
