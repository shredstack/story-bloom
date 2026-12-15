/**
 * Password re-authentication before account deletion (spec Phase 2).
 *
 * Deleting an account is irreversible and total, so it needs more than the
 * parental gate the rest of the parent area uses: with no Parent PIN set that
 * gate is GrownUpMathGate, a speed bump a child can clear. The API therefore
 * requires the account password on every deletion, checked server-side.
 *
 * Pure apart from the injected sign-in, so the outcomes are unit-tested
 * (reauth.test.ts). lib/account/server.ts wires the real Supabase check.
 */

export interface PasswordSignInError {
  status?: number
  code?: string
  message: string
}

/**
 * Signs in with email + password on a throwaway client that never touches the
 * request's cookies. Returns the signed-in user id, or the auth error.
 */
export type PasswordSignIn = (
  email: string,
  password: string
) => Promise<{ userId: string | null; error: PasswordSignInError | null }>

export type ReauthResult =
  | { ok: true }
  | { ok: false; reason: 'wrong_password' | 'rate_limited' | 'unavailable'; detail?: string }

/**
 * Only a real bad-password answer. Current GoTrue sends code
 * `invalid_credentials`; older versions send a 400 with no code and the
 * message "Invalid login credentials".
 */
function isWrongPassword(error: PasswordSignInError): boolean {
  if (error.code === 'invalid_credentials') return true
  return error.status === 400 && !error.code && /invalid login credentials/i.test(error.message)
}

export async function verifyAccountPassword(
  user: { id: string; email?: string | null },
  password: string,
  signIn: PasswordSignIn
): Promise<ReauthResult> {
  // Every StoryBloom account signs in with email + password.
  if (!user.email) return { ok: false, reason: 'unavailable', detail: 'account has no email' }

  let result: Awaited<ReturnType<PasswordSignIn>>
  try {
    result = await signIn(user.email, password)
  } catch (error) {
    return { ok: false, reason: 'unavailable', detail: error instanceof Error ? error.message : String(error) }
  }

  const { userId, error } = result
  if (error) {
    if (error.status === 429 || error.code === 'over_request_rate_limit') {
      return { ok: false, reason: 'rate_limited', detail: error.message }
    }
    if (isWrongPassword(error)) return { ok: false, reason: 'wrong_password' }
    // Any other error (email_not_confirmed, validation, a code GoTrue adds
    // later) is something the parent can't fix by retyping: report it as
    // unavailable, which the route logs, rather than "wrong password".
    return { ok: false, reason: 'unavailable', detail: error.code ? `${error.code}: ${error.message}` : error.message }
  }
  // The password must belong to the session's own account, not merely to the email.
  if (userId !== user.id) return { ok: false, reason: 'wrong_password' }
  return { ok: true }
}

/** HTTP status and JSON body for a failed re-authentication. */
export function reauthFailureResponse(
  reason: Exclude<ReauthResult, { ok: true }>['reason']
): { status: number; body: Record<string, unknown> } {
  switch (reason) {
    case 'wrong_password':
      return {
        status: 403,
        body: { deleted: false, error: 'wrong_password', retryable: true, message: 'That password isn’t right. Nothing was deleted.' },
      }
    case 'rate_limited':
      return {
        status: 429,
        body: {
          deleted: false,
          error: 'rate_limited',
          retryable: true,
          message: 'Too many attempts. Please wait a few minutes and try again. Nothing was deleted.',
        },
      }
    case 'unavailable':
      return {
        status: 502,
        body: {
          deleted: false,
          error: 'reauth_unavailable',
          retryable: true,
          message: 'We couldn’t check your password right now. Please try again. Nothing was deleted.',
        },
      }
  }
}
