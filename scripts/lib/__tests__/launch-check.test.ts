import { describe, expect, it } from 'vitest'
import {
  parseLaunchArgs,
  prodChecks,
  repoChecks,
  summarize,
  type CheckResult,
  type ProdFacts,
  type RepoFacts,
} from '../launch-check'

const NOW = new Date('2027-01-20T12:00:00Z')
const level = (results: CheckResult[], name: string) => results.find((r) => r.name === name)?.level

const ready: RepoFacts = {
  legalPlaceholders: [],
  appStoreId: '1234567890',
  products: [
    { id: 'm', status: 'for_sale', reviewScreenshot: 'store-assets/review/paywall.png', screenshotExists: true },
    { id: 'a', status: 'for_sale', reviewScreenshot: 'store-assets/review/paywall.png', screenshotExists: true },
  ],
  releaseNotesProblems: [],
  reviewNotesProblems: [],
  listingProblems: [],
  googlePlay: false,
  playStoreListed: false,
}
const drafts = ready.products.map((p) => ({ ...p, status: 'draft' as const }))

const prod: ProdFacts = {
  tombstonesMigrated: true,
  activeComps: 2,
  subscriptionRows: 3,
  firstShadowAt: '2027-01-10T00:00:00Z',
  latestEnforcement: 'shadow',
  demo: { kind: 'found', comp: null, subscription: null, storiesUsed: 0 },
}

describe('parseLaunchArgs', () => {
  it('needs a stage and reads the demo email from the env as a fallback', () => {
    expect(parseLaunchArgs(['--stage', 'submit'], { APP_REVIEW_DEMO_ACCOUNT: ' Demo@Example.com ' })).toEqual({
      stage: 'submit',
      envFile: null,
      demoEmail: 'demo@example.com',
    })
    expect(parseLaunchArgs(['--stage', 'release', '--env-file', 'p.env', '--demo-email', 'x@y.z'])).toMatchObject({
      envFile: 'p.env',
      demoEmail: 'x@y.z',
    })
    expect(() => parseLaunchArgs([])).toThrow(/submit or release/)
    expect(() => parseLaunchArgs(['--stage', 'launch'])).toThrow(/submit or release/)
    expect(() => parseLaunchArgs(['--stage', 'submit', '--apply'])).toThrow(/unknown option/)
    expect(() => parseLaunchArgs(['--stage', 'submit', '--env-file'])).toThrow(/needs a value/)
  })
})

describe('repoChecks', () => {
  it('passes a launch-ready repo at release', () => {
    expect(repoChecks(ready, 'release').every((r) => r.level === 'pass')).toBe(true)
  })

  it('expects draft products at submit and for_sale at release', () => {
    const atSubmit = { ...ready, products: drafts }
    expect(level(repoChecks(atSubmit, 'submit'), 'Products for sale')).toBe('pass')
    expect(level(repoChecks(atSubmit, 'release'), 'Products for sale')).toBe('fail')
    expect(level(repoChecks(ready, 'submit'), 'Products for sale')).toBe('warn')
  })

  it('warns on a missing App Store id at submit and blocks at release', () => {
    const noId = { ...ready, appStoreId: null }
    expect(level(repoChecks(noId, 'submit'), 'App Store id')).toBe('warn')
    expect(level(repoChecks(noId, 'release'), 'App Store id')).toBe('fail')
  })

  it('blocks on legal placeholders, a missing or absent screenshot, and invalid copy', () => {
    const r = repoChecks(
      {
        ...ready,
        legalPlaceholders: ['LEGAL_ENTITY'],
        products: [ready.products[0]!, { ...ready.products[1]!, screenshotExists: false }],
        releaseNotesProblems: ['says "sandbox"'],
        reviewNotesProblems: ['is empty'],
        listingProblems: ['too long'],
      },
      'submit'
    )
    for (const name of ['Legal facts', 'Review screenshot', 'Release notes', 'App Review notes', 'Store listing']) {
      expect(level(r, name)).toBe('fail')
    }
    expect(r.find((x) => x.name === 'Review screenshot')?.detail).toMatch(/doesn't exist/)
    expect(
      level(repoChecks({ ...ready, products: [{ ...ready.products[0]!, reviewScreenshot: null }] }, 'submit'), 'Review screenshot')
    ).toBe('fail')
  })

  it('reports an iOS-only launch, and blocks a Play link the catalog says is off (Phase 7)', () => {
    const iosOnly = repoChecks(ready, 'release').find((r) => r.name === 'Google Play')
    expect(iosOnly).toMatchObject({ level: 'pass', detail: expect.stringContaining('iOS only') })
    expect(level(repoChecks({ ...ready, playStoreListed: true }, 'submit'), 'Google Play')).toBe('fail')
    expect(level(repoChecks({ ...ready, googlePlay: true }, 'release'), 'Google Play')).toBe('warn')
    expect(level(repoChecks({ ...ready, googlePlay: true, playStoreListed: true }, 'release'), 'Google Play')).toBe('pass')
  })

  it('ignores legacy products', () => {
    const legacy = { id: 'old', status: 'legacy' as const, reviewScreenshot: null, screenshotExists: false }
    expect(repoChecks({ ...ready, products: [...ready.products, legacy] }, 'release').every((r) => r.level === 'pass')).toBe(true)
  })
})

describe('prodChecks', () => {
  it('passes a production that is ready to flip on', () => {
    expect(prodChecks(prod, 'release', NOW).every((r) => r.level === 'pass')).toBe(true)
  })

  it('blocks without the tombstone migration', () => {
    expect(level(prodChecks({ ...prod, tombstonesMigrated: false }, 'submit', NOW), 'Free-tier tombstones')).toBe('fail')
  })

  it('warns when nobody is comped', () => {
    expect(level(prodChecks({ ...prod, activeComps: 0 }, 'release', NOW), 'Comps')).toBe('warn')
  })

  it('needs a webhook row before release', () => {
    const none = { ...prod, subscriptionRows: 0 }
    expect(level(prodChecks(none, 'submit', NOW), 'Webhook')).toBe('warn')
    expect(level(prodChecks(none, 'release', NOW), 'Webhook')).toBe('fail')
  })

  it('asks for a week of shadow data', () => {
    expect(level(prodChecks({ ...prod, firstShadowAt: '2027-01-18T12:00:00Z' }, 'release', NOW), 'Shadow data')).toBe('warn')
    expect(level(prodChecks({ ...prod, firstShadowAt: null }, 'submit', NOW), 'Shadow data')).toBe('warn')
    expect(level(prodChecks({ ...prod, firstShadowAt: null }, 'release', NOW), 'Shadow data')).toBe('fail')
    expect(level(prodChecks({ ...prod, latestEnforcement: 'off' }, 'release', NOW), 'Enforcement')).toBe('warn')
    expect(level(prodChecks({ ...prod, latestEnforcement: null }, 'release', NOW), 'Enforcement')).toBeUndefined()
  })

  it('blocks a submission whose demo account would never see the paywall or has no free stories', () => {
    const demo = (d: Partial<Extract<ProdFacts['demo'], { kind: 'found' }>>) => ({
      ...prod,
      demo: { kind: 'found' as const, comp: null, subscription: null, storiesUsed: 0, ...d },
    })
    expect(level(prodChecks(demo({ comp: { reason: 'family', expires_at: null } }), 'submit', NOW), 'Demo account')).toBe('fail')
    expect(
      level(
        prodChecks(
          demo({
            subscription: {
              entitlement_id: 'storybloom_premium',
              product_id: 'storybloom_premium_monthly',
              store: 'app_store',
              status: 'active',
              period_start: null,
              period_end: '2027-02-01T00:00:00Z',
              will_renew: true,
            },
          }),
          'submit',
          NOW
        ),
        'Demo account'
      )
    ).toBe('fail')
    expect(level(prodChecks(demo({ storiesUsed: 3 }), 'submit', NOW), 'Demo account')).toBe('fail')
    expect(level(prodChecks(demo({ storiesUsed: 3 }), 'release', NOW), 'Demo account')).toBe('warn')
    expect(level(prodChecks(demo({ storiesUsed: 1 }), 'submit', NOW), 'Demo account')).toBe('warn')
    // An expired comp no longer hides the paywall.
    expect(level(prodChecks(demo({ comp: { reason: 'tester', expires_at: '2027-01-01T00:00:00Z' } }), 'submit', NOW), 'Demo account')).toBe('pass')
  })

  it('needs the demo account named at submit', () => {
    expect(level(prodChecks({ ...prod, demo: { kind: 'not_given' } }, 'submit', NOW), 'Demo account')).toBe('fail')
    expect(level(prodChecks({ ...prod, demo: { kind: 'not_given' } }, 'release', NOW), 'Demo account')).toBe('warn')
    expect(level(prodChecks({ ...prod, demo: { kind: 'not_found' } }, 'release', NOW), 'Demo account')).toBe('fail')
  })
})

describe('summarize', () => {
  it('counts blockers and warnings', () => {
    const s = summarize([
      { name: 'a', level: 'pass', detail: 'ok' },
      { name: 'b', level: 'warn', detail: 'hm' },
      { name: 'c', level: 'fail', detail: 'no' },
    ])
    expect(s).toMatchObject({ failed: 1, warned: 1 })
    expect(s.lines).toEqual(['✓ a: ok', '! b: hm', '✗ c: no', '', '1 blocking, 1 to check.'])
    expect(summarize([{ name: 'a', level: 'pass', detail: 'ok' }]).lines.at(-1)).toBe('Ready.')
  })
})
