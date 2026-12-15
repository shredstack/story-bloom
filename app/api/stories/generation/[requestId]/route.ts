import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/stories/generationRequest'
import { effectiveGenerationStatus, type GenerationStatusResponse } from '@/lib/stories/generationStatus'
import type { Story } from '@/lib/types'

interface RouteParams {
  params: Promise<{ requestId: string }>
}

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * GET /api/stories/generation/[requestId]
 *
 * Lets the client recover a story whose connection dropped mid-generation.
 * Reads the caller's own usage_events row (RLS: select own rows), so one user
 * can never see another user's request.
 */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  const { requestId } = await params

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }

  if (!isUuid(requestId)) {
    return NextResponse.json({ error: 'requestId must be a UUID' }, { status: 400, headers: NO_STORE })
  }

  const { data: row, error } = await supabase
    .from('usage_events')
    .select('status, story_id, created_at')
    .eq('user_id', user.id)
    .eq('request_id', requestId)
    .eq('feature', 'story')
    .maybeSingle()

  if (error) {
    // Before the usage_events migration reaches production there is nothing to
    // recover: answer like "not recorded" so the client stops polling quickly.
    if (error.code === 'PGRST205' || error.code === '42P01') {
      return NextResponse.json({ error: 'not_found' }, { status: 404, headers: NO_STORE })
    }
    console.error('generation status: error loading usage event:', error)
    return NextResponse.json({ error: 'Failed to load generation status' }, { status: 500, headers: NO_STORE })
  }
  if (!row) {
    return NextResponse.json({ error: 'not_found' }, { status: 404, headers: NO_STORE })
  }

  const status = effectiveGenerationStatus(row, Date.now())
  const body: GenerationStatusResponse = { status }

  if (status === 'succeeded' && row.story_id) {
    const { data: story } = await supabase.from('stories').select('*').eq('id', row.story_id).maybeSingle()
    if (story) body.story = story as Story
  }

  return NextResponse.json(body, { headers: NO_STORE })
}
