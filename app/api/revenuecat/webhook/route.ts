import { NextResponse, type NextRequest } from 'next/server'
import { handleRevenueCatWebhook } from '@/lib/revenuecat/webhook'
import { supabaseWebhookDeps } from '@/lib/revenuecat/webhookDeps'

// Node: the bearer check uses node:crypto.
export const runtime = 'nodejs'
// One snapshot GET (8 s timeout) and one upsert per user; bound a stall.
export const maxDuration = 30

/**
 * POST /api/revenuecat/webhook. Not behind the auth middleware (RevenueCat has
 * no session; it isn't a protected route). Logic and tests:
 * lib/revenuecat/webhook.ts.
 */
export async function POST(request: NextRequest) {
  const result = await handleRevenueCatWebhook(
    request.headers.get('authorization'),
    await request.text(),
    supabaseWebhookDeps()
  )
  return NextResponse.json(result.body, { status: result.status })
}
