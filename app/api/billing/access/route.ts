import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getAccess } from '@/lib/billing/access'

// Per-user and changes with every story: never cache.
export const dynamic = 'force-dynamic'

/**
 * GET /api/billing/access → AccessSummary (lib/billing/access.ts).
 * 401 signed out; 503 when the billing facts can't be read.
 */
export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json(
      { error: 'Unauthorized' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    )
  }

  const summary = await getAccess(user.id)
  if (!summary) {
    return NextResponse.json(
      { error: 'access_unavailable', message: "We couldn't check your StoryBloom plan just now." },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    )
  }
  return NextResponse.json(summary, { headers: { 'Cache-Control': 'no-store' } })
}
