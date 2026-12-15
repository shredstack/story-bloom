import { describe, expect, it, vi } from 'vitest'
import { reauthFailureResponse, verifyAccountPassword, type PasswordSignIn, type PasswordSignInError } from './reauth'

const USER = { id: '11111111-1111-1111-1111-111111111111', email: 'parent@example.com' }

const signInAs =
  (userId: string | null, error: PasswordSignInError | null = null): PasswordSignIn =>
  async () => ({ userId, error })

describe('verifyAccountPassword', () => {
  it('accepts the right password for the session’s own account', async () => {
    const signIn = vi.fn(signInAs(USER.id))
    expect(await verifyAccountPassword(USER, 'hunter2', signIn)).toEqual({ ok: true })
    expect(signIn).toHaveBeenCalledWith(USER.email, 'hunter2')
  })

  it('rejects invalid credentials as a wrong password', async () => {
    const signIn = signInAs(null, { status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' })
    expect(await verifyAccountPassword(USER, 'nope', signIn)).toEqual({ ok: false, reason: 'wrong_password' })
  })

  it('recognises an older GoTrue’s code-less bad-password answer', async () => {
    const signIn = signInAs(null, { status: 400, message: 'Invalid login credentials' })
    expect(await verifyAccountPassword(USER, 'nope', signIn)).toEqual({ ok: false, reason: 'wrong_password' })
  })

  it('does not call other 400s a wrong password', async () => {
    for (const error of [
      { status: 400, code: 'email_not_confirmed', message: 'Email not confirmed' },
      { status: 400, code: 'validation_failed', message: 'Unsupported grant type' },
      { status: 400, message: 'Something unexpected' },
    ]) {
      expect(await verifyAccountPassword(USER, 'hunter2', signInAs(null, error))).toMatchObject({
        ok: false,
        reason: 'unavailable',
      })
    }
  })

  it('rejects a sign-in that resolves to a different user', async () => {
    const signIn = signInAs('22222222-2222-2222-2222-222222222222')
    expect(await verifyAccountPassword(USER, 'hunter2', signIn)).toEqual({ ok: false, reason: 'wrong_password' })
  })

  it('reports rate limiting separately', async () => {
    const signIn = signInAs(null, { status: 429, code: 'over_request_rate_limit', message: 'slow down' })
    expect(await verifyAccountPassword(USER, 'hunter2', signIn)).toMatchObject({ ok: false, reason: 'rate_limited' })
  })

  it('treats other auth errors and thrown errors as unavailable, never as success', async () => {
    const serverError = signInAs(null, { status: 500, message: 'boom' })
    expect(await verifyAccountPassword(USER, 'hunter2', serverError)).toMatchObject({ ok: false, reason: 'unavailable' })

    const throws: PasswordSignIn = async () => {
      throw new Error('network down')
    }
    expect(await verifyAccountPassword(USER, 'hunter2', throws)).toMatchObject({
      ok: false,
      reason: 'unavailable',
      detail: 'network down',
    })
  })

  it('never calls sign-in for an account without an email', async () => {
    const signIn = vi.fn(signInAs(USER.id))
    expect(await verifyAccountPassword({ id: USER.id, email: null }, 'hunter2', signIn)).toMatchObject({
      ok: false,
      reason: 'unavailable',
    })
    expect(signIn).not.toHaveBeenCalled()
  })
})

describe('reauthFailureResponse', () => {
  it('maps each reason to a status and a message that says nothing was deleted', () => {
    expect(reauthFailureResponse('wrong_password')).toMatchObject({ status: 403, body: { error: 'wrong_password' } })
    expect(reauthFailureResponse('rate_limited')).toMatchObject({ status: 429, body: { error: 'rate_limited' } })
    expect(reauthFailureResponse('unavailable')).toMatchObject({ status: 502, body: { error: 'reauth_unavailable' } })
    for (const reason of ['wrong_password', 'rate_limited', 'unavailable'] as const) {
      expect(String(reauthFailureResponse(reason).body.message)).toMatch(/Nothing was deleted/)
    }
  })
})
