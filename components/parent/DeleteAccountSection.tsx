'use client'

import { useState } from 'react'
import { Button, Card, Input } from '@/components/ui'
import { StoreSubscriptionNotice } from '@/components/parent/StoreSubscriptionNotice'
import { ACCOUNT_DELETION_ITEMS, ACCOUNT_DELETION_KEPT } from '@/lib/account/copy'
import { DELETE_CONFIRMATION } from '@/lib/account/deleteAccount'
import { redirectToSignIn } from '@/lib/api/redirectToSignIn'
import { signOutEverywhere } from '@/lib/auth/signOut'
import { LEGAL_PATHS, PRODUCT_NAME } from '@/lib/legal'

type Phase = 'idle' | 'confirm' | 'deleting'

type DeleteResponseBody = { deleted?: boolean; error?: string; message?: string }

const DELETED_PATH = `${LEGAL_PATHS.deleteAccount}?deleted=1`

/**
 * The account is already deleted: sign out, and whatever goes wrong doing
 * that, still end up on the confirmation page. (runSignOut already swallows
 * hook and Supabase failures; this covers anything else that throws.)
 */
async function leaveDeletedAccount(): Promise<void> {
  try {
    await signOutEverywhere(DELETED_PATH)
  } catch (error) {
    console.warn('sign-out after account deletion failed; leaving anyway', error)
    window.location.assign(DELETED_PATH)
  }
}

/**
 * Delete account, for the parent area (spec Phase 2; Apple 5.1.1(v)).
 *
 * The parent area sits behind ParentPinGate, but that gate is open when no PIN
 * is set, and the games' GrownUpMathGate fallback is a speed bump a child can
 * clear. So deletion always asks for the account password (checked by the API,
 * lib/account/reauth.ts) plus typed DELETE. On success it signs out with
 * signOutEverywhere() and lands on the public confirmation page.
 */
export function DeleteAccountSection() {
  const [phase, setPhase] = useState<Phase>('idle')
  const [typed, setTyped] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')

  const confirmed = typed.trim() === DELETE_CONFIRMATION && password.length > 0

  const start = () => {
    setError('')
    setTyped('')
    setPassword('')
    setPhase('confirm')
  }

  const cancel = () => {
    setPhase('idle')
    setTyped('')
    setPassword('')
    setError('')
  }

  const deleteAccount = async () => {
    if (!confirmed) return
    setPhase('deleting')
    setError('')

    let res: Response
    let body: DeleteResponseBody
    try {
      res = await fetch('/api/account', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: DELETE_CONFIRMATION, password }),
      })
      body = (await res.json().catch(() => ({}))) as DeleteResponseBody
    } catch {
      setError(`We couldn’t reach ${PRODUCT_NAME}. Check your connection and try again.`)
      setPhase('confirm')
      return
    }

    if (res.status === 401) {
      redirectToSignIn()
      return
    }
    if (res.ok && body.deleted) {
      // Outside the try above: the account is gone now, so nothing that
      // happens while signing out may show a "try again" error.
      await leaveDeletedAccount()
      return
    }
    if (body.error === 'wrong_password') setPassword('')
    setError(body.message || 'Something went wrong. Please try again.')
    setPhase('confirm')
  }

  return (
    <Card className="border-2 border-red-100 p-6">
      <h2 className="mb-2 text-lg font-bold text-gray-800">Delete account</h2>
      <p className="mb-3 text-sm text-gray-600">
        This permanently deletes your {PRODUCT_NAME} account and everything in it, right away:
      </p>
      <ul className="mb-3 list-disc space-y-1 pl-5 text-sm text-gray-600">
        {ACCOUNT_DELETION_ITEMS.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p className="mb-3 text-sm text-gray-600">{ACCOUNT_DELETION_KEPT}</p>
      <p className="mb-3 text-sm font-semibold text-red-700">This can&apos;t be undone.</p>
      <StoreSubscriptionNotice />

      {phase === 'idle' && (
        <Button variant="outline" onClick={start} className="border-red-500 text-red-600 hover:bg-red-50 focus:ring-red-500">
          Delete account…
        </Button>
      )}

      {(phase === 'confirm' || phase === 'deleting') && (
        <div className="mt-2 space-y-3 rounded-xl bg-red-50 p-4">
          <Input
            label={`Your ${PRODUCT_NAME} password`}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            disabled={phase === 'deleting'}
          />
          <Input
            label={`Type ${DELETE_CONFIRMATION} to confirm`}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            disabled={phase === 'deleting'}
          />
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button variant="outline" onClick={cancel} disabled={phase === 'deleting'} className="sm:flex-1">
              Cancel
            </Button>
            <Button
              onClick={deleteAccount}
              disabled={!confirmed}
              loading={phase === 'deleting'}
              className="bg-red-600 hover:bg-red-700 focus:ring-red-500 sm:flex-1"
            >
              Delete my account permanently
            </Button>
          </div>
        </div>
      )}
    </Card>
  )
}
