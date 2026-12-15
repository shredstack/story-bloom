import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { deleteAccount, deleteOutcomeResponse, parseDeleteAccountBody } from '@/lib/account/deleteAccount'
import { reauthFailureResponse, verifyAccountPassword } from '@/lib/account/reauth'
import { accountDeletionDeps, supabasePasswordSignIn } from '@/lib/account/server'
import { CONTACT_EMAIL } from '@/lib/legal'

export const runtime = 'nodejs'
// Listing and removing a large account's files takes a few round trips.
export const maxDuration = 60

/**
 * DELETE /api/account  body: { confirm: 'DELETE', password: '<account password>' }
 *
 * Deletes the signed-in parent's account immediately: the RevenueCat customer,
 * every Storage object the account owns, then the auth user (all rows cascade).
 * The account password is re-checked first (lib/account/reauth.ts): the
 * parental gate in front of the parent area isn't enough for an irreversible
 * delete. The ordering and failure handling live in lib/account/deleteAccount.ts.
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
    return NextResponse.json({ deleted: false, error: parsed.error, message: parsed.message }, { status: 400 })
  }

  let service
  try {
    service = createServiceClient()
  } catch (error) {
    console.error(JSON.stringify({ event: 'account_delete_failed', userId: user.id, step: 'config', detail: (error as Error).message }))
    return NextResponse.json(
      {
        deleted: false,
        error: 'not_configured',
        retryable: false,
        message: `Account deletion isn’t available right now, and trying again won’t help. Nothing was deleted. Please contact us at ${CONTACT_EMAIL} and we’ll delete your account for you.`,
      },
      { status: 500 }
    )
  }

  const reauth = await verifyAccountPassword(user, parsed.password, supabasePasswordSignIn)
  if (!reauth.ok) {
    if (reauth.reason !== 'wrong_password') {
      console.error(JSON.stringify({ event: 'account_delete_failed', userId: user.id, step: 'reauth', reason: reauth.reason, detail: reauth.detail }))
    }
    const { status, body } = reauthFailureResponse(reauth.reason)
    return NextResponse.json(body, { status })
  }

  const outcome = await deleteAccount(user.id, accountDeletionDeps(service))
  const { status, body } = deleteOutcomeResponse(outcome)
  return NextResponse.json(body, { status })
}
