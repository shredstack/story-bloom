import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { deleteAccount, deleteOutcomeResponse, parseDeleteAccountBody } from '@/lib/account/deleteAccount'
import { accountDeletionDeps } from '@/lib/account/server'

export const runtime = 'nodejs'
// Listing and removing a large account's files takes a few round trips.
export const maxDuration = 60

/**
 * DELETE /api/account  body: { confirm: 'DELETE' }
 *
 * Deletes the signed-in parent's account immediately: the RevenueCat customer,
 * every Storage object the account owns, then the auth user (all rows cascade).
 * The UI reaches this only from the parent area, behind the parental gate.
 * The ordering and failure handling live in lib/account/deleteAccount.ts.
 */
export async function DELETE(request: NextRequest) {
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
    rawBody = null
  }
  const parsed = parseDeleteAccountBody(rawBody)
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error, message: 'Type DELETE to confirm.' },
      { status: 400 }
    )
  }

  let service
  try {
    service = createServiceClient()
  } catch (error) {
    console.error(JSON.stringify({ event: 'account_delete_failed', userId: user.id, step: 'config', detail: (error as Error).message }))
    return NextResponse.json({ deleted: false, error: 'not_configured', retryable: false }, { status: 500 })
  }

  const outcome = await deleteAccount(user.id, accountDeletionDeps(service))
  const { status, body } = deleteOutcomeResponse(outcome)
  return NextResponse.json(body, { status })
}
