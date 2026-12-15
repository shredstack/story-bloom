/**
 * Pure parts of scripts/comp-account.ts: argument parsing, validation and the
 * plan text. No I/O; tested in scripts/lib/__tests__/comp-account.test.ts.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type CompTarget = { kind: 'user'; userId: string } | { kind: 'email'; email: string }

export type CompCommand =
  | { action: 'list'; envFile: string }
  | { action: 'add'; envFile: string; target: CompTarget; reason: string; expiresAt: string | null; apply: boolean }
  | { action: 'remove'; envFile: string; target: CompTarget; apply: boolean }

export const USAGE = `Usage:
  npx tsx scripts/comp-account.ts --env-file <path> --list
  npx tsx scripts/comp-account.ts --env-file <path> (--user <uuid> | --email <address>) [--reason <text>] [--expires <YYYY-MM-DD>] [--apply]
  npx tsx scripts/comp-account.ts --env-file <path> (--user <uuid> | --email <address>) --remove [--apply]

  --env-file  REQUIRED. The env file naming the project to change: it must set
              NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. Nothing
              is read from your shell or .env.local unless you name it here.
  --reason    Why (default "family"). Free text, never a name or email.
  --expires   UTC date the comp ends (default: never).
  --apply     Write. Without it the script only shows what it would do.`

function value(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return undefined
  const v = argv[i + 1]
  if (v === undefined || v.startsWith('--')) throw new Error(`--${name} needs a value`)
  return v
}

/** Parse argv (after the script name). Throws a readable error on misuse. */
export function parseCompArgs(argv: readonly string[], today: Date = new Date()): CompCommand {
  const known = new Set(['--env-file', '--list', '--user', '--email', '--reason', '--expires', '--remove', '--apply'])
  for (const a of argv) {
    if (a.startsWith('--') && !known.has(a)) throw new Error(`unknown option ${a}`)
  }
  const envFile = value(argv, 'env-file')
  if (!envFile) throw new Error('--env-file is required: name the environment explicitly')

  if (argv.includes('--list')) return { action: 'list', envFile }

  const user = value(argv, 'user')
  const email = value(argv, 'email')
  if (Boolean(user) === Boolean(email)) throw new Error('give exactly one of --user or --email')
  let target: CompTarget
  if (user) {
    if (!UUID.test(user)) throw new Error('--user must be a user id (UUID)')
    target = { kind: 'user', userId: user.toLowerCase() }
  } else {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email!)) throw new Error('--email does not look like an email address')
    target = { kind: 'email', email: email!.trim().toLowerCase() }
  }
  const apply = argv.includes('--apply')

  if (argv.includes('--remove')) {
    if (argv.includes('--reason') || argv.includes('--expires')) throw new Error('--remove takes no --reason or --expires')
    return { action: 'remove', envFile, target, apply }
  }

  const reason = (value(argv, 'reason') ?? 'family').trim()
  if (!reason) throw new Error('--reason must not be empty')
  if (reason.includes('@')) throw new Error('--reason is stored in the database: no email addresses')

  const expires = value(argv, 'expires')
  let expiresAt: string | null = null
  if (expires) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expires)) throw new Error('--expires must be YYYY-MM-DD')
    const d = new Date(`${expires}T00:00:00Z`)
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== expires) throw new Error('--expires is not a real date')
    if (d.getTime() <= today.getTime()) throw new Error('--expires must be in the future')
    expiresAt = d.toISOString()
  }
  return { action: 'add', envFile, target, reason, expiresAt, apply }
}

/** "a…@example.com": enough to recognise, not enough to leak into a log. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@')
  return `${local.slice(0, 1)}…@${domain}`
}

export function describeTarget(target: CompTarget): string {
  return target.kind === 'user' ? `user ${target.userId}` : `the account for ${maskEmail(target.email)}`
}

/** The project a Supabase URL points at, for the confirmation line. */
export function projectLabel(url: string): string {
  const host = new URL(url).host
  const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)
  return local ? `LOCAL (${host})` : host
}

export interface ExistingComp {
  reason: string
  expires_at: string | null
}

export function planLine(cmd: Exclude<CompCommand, { action: 'list' }>, userId: string, existing: ExistingComp | null): string {
  if (cmd.action === 'remove') {
    return existing ? `remove the comp of ${userId} (reason "${existing.reason}")` : `nothing to do: ${userId} has no comp`
  }
  const until = cmd.expiresAt ? `until ${cmd.expiresAt.slice(0, 10)}` : 'with no end date'
  return existing
    ? `update the comp of ${userId}: reason "${existing.reason}" → "${cmd.reason}", ${until}`
    : `comp ${userId}, reason "${cmd.reason}", ${until}`
}
