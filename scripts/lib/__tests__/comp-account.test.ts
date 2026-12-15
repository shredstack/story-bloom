import { describe, expect, it } from 'vitest'
import { maskEmail, parseCompArgs, planLine, projectLabel } from '../comp-account'

const TODAY = new Date('2026-12-15T12:00:00Z')
const UID = '6F1C2A54-9D3E-4B7A-8C11-0E2F3A4B5C6D'
const parse = (...argv: string[]) => parseCompArgs(argv, TODAY)

describe('parseCompArgs', () => {
  it('always needs an explicit env file', () => {
    expect(() => parse('--user', UID)).toThrow(/--env-file is required/)
  })

  it('lists', () => {
    expect(parse('--env-file', 'x.env', '--list')).toEqual({ action: 'list', envFile: 'x.env' })
  })

  it('adds by user id (dry run by default), defaulting to a family comp with no end', () => {
    expect(parse('--env-file', 'x.env', '--user', UID)).toEqual({
      action: 'add',
      envFile: 'x.env',
      target: { kind: 'user', userId: UID.toLowerCase() },
      reason: 'family',
      expiresAt: null,
      apply: false,
    })
  })

  it('adds by email with a reason and an end date', () => {
    expect(
      parse('--env-file', 'x.env', '--email', 'Tester@Example.test', '--reason', 'tester', '--expires', '2027-03-01', '--apply')
    ).toEqual({
      action: 'add',
      envFile: 'x.env',
      target: { kind: 'email', email: 'tester@example.test' },
      reason: 'tester',
      expiresAt: '2027-03-01T00:00:00.000Z',
      apply: true,
    })
  })

  it('removes', () => {
    expect(parse('--env-file', 'x.env', '--user', UID, '--remove', '--apply')).toMatchObject({ action: 'remove', apply: true })
  })

  it.each([
    [['--env-file', 'x', '--user', UID, '--email', 'a@b.co'], /exactly one/],
    [['--env-file', 'x'], /exactly one/],
    [['--env-file', 'x', '--user', 'not-a-uuid'], /UUID/],
    [['--env-file', 'x', '--email', 'nope'], /email/],
    [['--env-file', 'x', '--user', UID, '--expires', '2026-01-01'], /future/],
    [['--env-file', 'x', '--user', UID, '--expires', '2027-02-30'], /real date/],
    [['--env-file', 'x', '--user', UID, '--expires', 'soon'], /YYYY-MM-DD/],
    [['--env-file', 'x', '--user', UID, '--reason', 'mom@example.test'], /no email/],
    [['--env-file', 'x', '--user', UID, '--remove', '--reason', 'x'], /--remove takes/],
    [['--env-file', 'x', '--user', UID, '--yes'], /unknown option/],
    [['--env-file', '--user', UID], /needs a value/],
  ])('rejects %j', (argv, message) => {
    expect(() => parse(...argv)).toThrow(message)
  })
})

describe('output helpers', () => {
  it('masks emails', () => {
    expect(maskEmail('someone@example.test')).toBe('s…@example.test')
  })
  it('labels local projects', () => {
    expect(projectLabel('http://127.0.0.1:55321')).toBe('LOCAL (127.0.0.1:55321)')
    expect(projectLabel('https://abcd.supabase.co')).toBe('abcd.supabase.co')
  })
  it('describes the plan', () => {
    const add = parse('--env-file', 'x', '--user', UID)
    if (add.action === 'list') throw new Error('unexpected')
    expect(planLine(add, 'u1', null)).toBe('comp u1, reason "family", with no end date')
    expect(planLine(add, 'u1', { reason: 'tester', expires_at: null })).toMatch(/update the comp of u1/)
    const remove = parse('--env-file', 'x', '--user', UID, '--remove')
    if (remove.action === 'list') throw new Error('unexpected')
    expect(planLine(remove, 'u1', null)).toMatch(/nothing to do/)
  })
})
