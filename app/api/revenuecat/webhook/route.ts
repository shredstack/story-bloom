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
  try {
    const result = await handleRevenueCatWebhook(
      request.headers.get('authorization'),
      await request.text(),
      supabaseWebhookDeps()
    )
    return NextResponse.json(result.body, { status: result.status })
  } catch (err) {
    // Missing env or an unexpected throw. A 500 makes RevenueCat retry; the
    // JSON body makes its delivery log say why instead of showing an HTML page.
    console.error('RevenueCat webhook threw:', err)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}
