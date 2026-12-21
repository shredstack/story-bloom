#!/usr/bin/env tsx
/**
 * Launch preflight (spec Phase 5; runbook step 11). Read-only: it never
 * writes to the repo, a store or a database.
 *
 *   npm run launch:check -- --stage submit                      # repo only
 *   npm run launch:check -- --stage submit --env-file ~/.storybloom/keys/prod.env
 *   npm run launch:check -- --stage release --env-file ~/.storybloom/keys/prod.env
 *
 * Exits 1 when anything blocks the stage. The rules live in
 * scripts/lib/launch-check.ts.
 */
import { existsSync, readFileSync } from 'node:fs'
import { adminClientFromEnvFile, resolveUserId } from './lib/admin-client'
import {
  LAUNCH_USAGE,
  parseLaunchArgs,
  prodChecks,
  repoChecks,
  summarize,
  type CheckResult,
  type DemoFacts,
  type LaunchStage,
  type ProdFacts,
  type RepoFacts,
} from './lib/launch-check'
import { appReviewNotesProblems, APP_REVIEW_NOTES_PATH } from './store-release/app-review'
import { listingProblems, readListingSource } from './store-release/listing'
import { RELEASE_NOTES_PATH, releaseNotesProblems } from './store-release/release-notes'
import { ENTITLEMENT_ID } from '../lib/billing/ids'
import { STORE_CATALOG } from '../lib/billing/store-catalog'
import { APP_STORE_ID, PLAY_STORE_LISTED } from '../lib/billing/storeLinks'
import { LEGAL_PLACEHOLDERS } from '../lib/legal'

function readOr(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function repoFacts(): RepoFacts {
  const release = readOr(RELEASE_NOTES_PATH)
  const review = readOr(APP_REVIEW_NOTES_PATH)
  let listing: string[]
  try {
    listing = listingProblems(readListingSource())
  } catch (err) {
    listing = [err instanceof Error ? err.message : String(err)]
  }
  return {
    legalPlaceholders: LEGAL_PLACEHOLDERS.map((p) => p.name),
    appStoreId: APP_STORE_ID,
    products: STORE_CATALOG.products.map((p) => {
      const shot = p.status === 'legacy' ? null : p.reviewScreenshot
      return { id: p.id, status: p.status, reviewScreenshot: shot, screenshotExists: shot ? existsSync(shot) : false }
    }),
    releaseNotesProblems: release === null ? [`${RELEASE_NOTES_PATH} is missing`] : releaseNotesProblems(release),
    reviewNotesProblems: review === null ? [`${APP_REVIEW_NOTES_PATH} is missing`] : appReviewNotesProblems(review),
    listingProblems: listing,
    googlePlay: STORE_CATALOG.googlePlay,
    playStoreListed: PLAY_STORE_LISTED,
  }
}

async function prodFacts(envFile: string, demoEmail: string | null): Promise<{ project: string; facts: ProdFacts }> {
  const { db, project } = adminClientFromEnvFile(envFile)
  const must = <T extends { error: { message: string } | null }>(what: string, r: T): T => {
    if (r.error) throw new Error(`reading ${what} failed: ${r.error.message}`)
    return r
  }

  const tombstones = await db.from('free_tier_tombstones').select('email_sha256', { count: 'exact', head: true })
  const comps = must('billing_comps', await db.from('billing_comps').select('reason, expires_at'))
  const subs = must('subscriptions', await db.from('subscriptions').select('user_id', { count: 'exact', head: true }))
  const firstShadow = must(
    'usage_events',
    await db
      .from('usage_events')
      .select('created_at')
      .eq('meta->>enforcement', 'shadow')
      .order('created_at', { ascending: true })
      .limit(1)
  )
  const latest = must(
    'usage_events',
    await db
      .from('usage_events')
      .select('enforcement:meta->>enforcement')
      .not('meta->>enforcement', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
  )

  const now = new Date()
  let demo: DemoFacts = { kind: 'not_given' }
  if (demoEmail) {
    const userId = await resolveUserId(db, { kind: 'email', email: demoEmail })
    if (!userId) demo = { kind: 'not_found' }
    else {
      const comp = must('billing_comps', await db.from('billing_comps').select('reason, expires_at').eq('user_id', userId).maybeSingle())
      const sub = must(
        'subscriptions',
        await db
          .from('subscriptions')
          .select('entitlement_id, product_id, store, status, period_start, period_end, will_renew')
          .eq('user_id', userId)
          .eq('entitlement_id', ENTITLEMENT_ID)
          .maybeSingle()
      )
      const used = must(
        'usage_events',
        await db
          .from('usage_events')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', userId)
          .eq('feature', 'story')
          .eq('status', 'succeeded')
      )
      demo = { kind: 'found', comp: comp.data, subscription: sub.data, storiesUsed: used.count ?? 0 }
    }
  }

  const facts: ProdFacts = {
    tombstonesMigrated: !tombstones.error,
    activeComps: (comps.data ?? []).filter((c) => c.expires_at === null || Date.parse(c.expires_at) > now.getTime()).length,
    subscriptionRows: subs.count ?? 0,
    firstShadowAt: firstShadow.data?.[0]?.created_at ?? null,
    latestEnforcement: (latest.data?.[0] as { enforcement?: string } | undefined)?.enforcement ?? null,
    demo,
  }
  return { project, facts }
}

async function main() {
  const cmd = parseLaunchArgs(process.argv.slice(2), process.env)
  const stage: LaunchStage = cmd.stage
  console.log(`Launch check: ${stage}\n`)

  const results: CheckResult[] = [...repoChecks(repoFacts(), stage)]
  if (cmd.envFile) {
    const { project, facts } = await prodFacts(cmd.envFile, cmd.demoEmail)
    console.log(`Project: ${project}\n`)
    results.push(...prodChecks(facts, stage, new Date()))
  } else {
    results.push({
      name: 'Production',
      level: 'warn',
      detail: 'not checked: pass --env-file with production’s service role to check comps, the demo account, webhook rows and shadow data',
    })
  }

  const { lines, failed } = summarize(results)
  for (const line of lines) console.log(line)
  if (failed) process.exitCode = 1
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
  if (err instanceof Error && /must be|unknown option|needs a value/.test(err.message)) console.error(`\n${LAUNCH_USAGE}`)
  process.exit(1)
})
