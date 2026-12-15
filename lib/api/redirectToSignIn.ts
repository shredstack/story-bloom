/**
 * Sends the parent to sign in after an API route answers 401 (session expired
 * or signed out in another tab). A full navigation, so the middleware sees the
 * current cookies. Works the same in the native shell, which loads this site.
 */
export function redirectToSignIn(): void {
  if (typeof window !== 'undefined') window.location.assign('/auth')
}
