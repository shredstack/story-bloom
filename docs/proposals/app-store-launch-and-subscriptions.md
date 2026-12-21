# Proposal: App Store launch, StoryBloom Premium subscription, and store automation

- **Status:** Phases 1–7 implemented (see the [Phase 1](#phase-1-implementation-notes), [Phase 2](#phase-2-implementation-notes), [Phase 3](#phase-3-implementation-notes), [Phase 4](#phase-4-implementation-notes), [Phase 5](#phase-5-implementation-notes), [Phase 6](#phase-6-implementation-notes) and [Phase 7](#phase-7-implementation-notes) implementation notes). Phase 3's two runbook steps, the first catalog apply and `BILLING_ENFORCEMENT=shadow`, happen after deploy. Phase 4's first TestFlight and Play builds and the sandbox matrix are runbook steps (7, 9 and 10). Phase 5's code is in; the launch itself (submit, approve, release, `for_sale`, `on`) is runbook step 11, gated by `npm run launch:check`. Phase 6's code (web checkout, free trials, the path to more markets) is in and **off until configured**; turning on web checkout is runbook step 12. Phase 7 makes the launch **iOS-first** (D10): Google Play is off behind `googlePlay: false` in the catalog, and turning Android on is runbook step 13.
- **Date:** 2026-12-15
- **Platforms:** Web (story-bloom.shredstack.net), iOS/iPadOS at launch; Android ready but off (D10)
- **Unblocks:** [Read to Unlock](screen-time-reading-gate.md) (it needs StoryBloom in the App Store, and it should be a Premium feature)
- **Reference implementation:** `~/KiviWellnessApp`: store catalog sync, native release pipeline, RevenueCat integration
- **Manual setup steps:** [runbooks/app-store-launch-setup.md](../runbooks/app-store-launch-setup.md)

---

## TL;DR

1. **One subscription, two prices.** **StoryBloom Premium** unlocks everything.

   | Plan | Price | Note |
   |------|-------|------|
   | Monthly | **$9.99/month** | |
   | Annual | **$69.99/year** | Works out to $5.83/mo, 42% off |
   | Free | **3 stories per account, once** | |

   There are no intro offers, trials or family plans. The 3 free stories *are* the trial.

2. **A typical family costs us about $2/month in AI spend. A heavy family costs about $5.40.** The illustration (about $0.04 per story) is the biggest line item, not the Claude text (about $0.015). A fair-use cap of **60 new stories per account per month** keeps the worst case profitable on monthly plans and about break-even on annual.

3. **Mirror KiviWellness's automation and port its scripts.** The subscription catalog is code (`lib/billing/store-catalog.ts`). A PR shows the plan for App Store Connect, Google Play and RevenueCat; merging applies it; a daily job checks for drift. Native builds go from `main` to TestFlight and the Play closed track without fastlane or local signing. Keys live in Google Secret Manager behind GitHub OIDC.

4. **Before any paywall can mean anything, the server has to enforce it. Today it can't:**
   - `/api/generate-story` and `/api/ocr` can be called without logging in.
   - The browser saves stories straight into the database.
   - The `rate_limits` table is never used, and its insert policy lets anyone insert rows for anyone.
   - Phase 1 fixes this. It's worth shipping on its own even if we never charge, because today anyone who finds the endpoint can spend our Anthropic and OpenAI credit.

5. **The App Store also needs things that have nothing to do with billing:**
   - A privacy policy
   - Terms of use (EULA)
   - In-app account deletion
   - App Review notes that get us past the Guideline 4.2 "web wrapper" check

6. **Recommended web purchasing for v1: none, like Kivi.** The web app enforces the paywall but sends people to the app to subscribe. A subscription bought in the app works on the web too, because the account is the same. Selling on the web too (RevenueCat Web Billing on Stripe) is a clean Phase 6 add-on. It's not in v1 because it makes *us* the merchant of record for sales tax.

---

## Decisions needed from Sarah

Each one has a recommendation; the rest of this doc assumes it.

| # | Decision | Recommendation | Why |
|---|----------|----------------|-----|
| D1 | Price | **$9.99/mo, $69.99/yr** | Comparable apps: Epic about $13.99/mo or $84.99/yr; Reading Eggs about $9.99/mo or $70–100/yr. This leaves margin for AI costs (see [Pricing](#pricing)). Fallback: $7.99 / $59.99. |
| D2 | What's free | **3 stories per parent account, once.** Every feature (games included) works until the 3rd story is used. After that: Library (re-reading saved stories), the parent area and account settings stay open; everything else shows the paywall. | Meets "pay after 3 stories" literally, with one counter. Saved stories stay readable, which is good for trust and reviews. |
| D3 | The games loophole (play games forever and never make a 3rd story) | **Small free-tier caps** on the AI-cost game actions: 1 pet portrait and 20 scavenger-hunt photo checks while on the free tier | Closes the loophole with the same counters, without a second "trial clock". |
| D4 | Web purchasing in v1 | **No.** Web shows "Subscribe in the StoryBloom app" | No Stripe, no sales-tax filing, no second checkout. Apple and Google are merchant of record. The Phase 6 option is ready if web-only parents turn out to matter. *Phase 6 built it (2026-12-17), gated on `NEXT_PUBLIC_RC_WEB_API_KEY`: v1 still launches without web purchasing, and setting the key later (runbook step 12) is the decision to sell on the web.* |
| D5 | Existing accounts (your family, early users) | **Comp them** with a `billing_comps` row (no RevenueCat involvement). Count their past stories toward the free 3 for anyone not comped. | Your kids never see a paywall, and nobody gets a surprise "3 more free". |
| D6 | Fair-use cap | **60 new stories per account per calendar month, plus 15 per day** | About 2 a day for a whole family. It only protects margin against outliers. |
| D7 | Markets | **United States only** at launch | One price, one listing, one tax regime. Adding a market is a catalog edit plus listing copy. |
| D8 | Apple Kids Category | **Don't opt in for v1. Primary category Education, rated 4+.** Still follow the Kids rules: parental gate before the paywall and before outbound links, no third-party analytics or ads (we have none). | Kids Category reviews are stricter (Guidelines 1.3 / 5.1.4) and can be opted into later. Google's Families policy will still apply on Play (see [Store compliance](#store-compliance-blockers)). |
| D9 | Seller name | **Decided:** sold under the same Apple and Google developer accounts as Kivi. The account is an individual one, so the **seller name** on the listing is **Sarah Dorich** (`LEGAL_ENTITY` in `lib/legal.ts`). | Kivi's Apple team is `VWU4D8FPH8`. If it's enrolled as Kivi Wellness, StoryBloom would show "Kivi Wellness" as the seller. Moving an app between teams later is possible but tedious. |
| D10 | Platforms at launch | **Decided (2026-12-18): iOS first.** App Store Connect is set up; the Play Console isn't. Android stays in the code, the catalog and CI, behind one switch (`googlePlay` in `lib/billing/store-catalog.ts`), and launches later through runbook step 13. | The launch shouldn't wait on Play's setup (for a personal account created after Nov 2023, a 14-day, 12-tester closed test). The automation also shouldn't fail every day for want of Play keys. Android-only families can subscribe on the web once web checkout is on (runbook 12). |

---

## What exists today (gap analysis)

| Area | Today | Gap |
|------|-------|-----|
| Native shells | Capacitor 8 iOS and Android projects. Bundle and package id `com.shredstack.storybloom`. The shell loads `https://story-bloom.shredstack.net`. Version `1.0` (1). | No `DEVELOPMENT_TEAM` in `project.pbxproj`. No `ITSAppUsesNonExemptEncryption`. No release signing for Android. Never uploaded to either store. |
| Native permissions | `NSCameraUsageDescription` (scavenger hunt), `NSMicrophoneUsageDescription` (Word Quest), `NSPhotoLibraryAddUsageDescription`. Android `CAMERA`, `RECORD_AUDIO`. | Fine. Android needs `com.android.vending.BILLING`, which the RevenueCat plugin adds. |
| Auth | Supabase email + password only | No Sign in with Apple needed (Guideline 4.8 only applies if we offer third-party login). |
| **AI routes** | `generate-story` (Claude Sonnet 4.6 + gpt-image-1) and `ocr` (Replicate): **no auth check** | Anyone can spend our API credit. Must fix before launch. |
| Other AI routes | `speech/say`, `speech/transcribe`, pet `interact`, pet `generate-image`, scavenger `verify`: logged-in only | None counts usage. None is billing-aware. |
| Story saving | The client calls `/api/generate-story`, then inserts into `stories` itself (`useStories.createStory`) | The server can't count stories. Deleting a story would hand back a free one. |
| `rate_limits` table | Exists (2025-12-18 migration), unused. Its policy `WITH CHECK (true)` lets any signed-in user insert rows for any `user_id`. | Replace it with the usage ledger below. |
| `sourceIllustration.url` | `generate-story` `fetch`es any URL the client sends | A server-side request forgery (SSRF) hole. Accept an illustration **id** and look the URL up server-side. |
| Billing | None | All of it. |
| Legal | No privacy policy, terms, or account deletion | Apple 5.1.1(i), 5.1.1(v), 3.1.2. Google data safety and account-deletion URL. |
| CI | Migration deploy and validate, Claude PR review | No lint/test CI, no store automation. |
| Staging | None. Production Supabase and Vercel only. | We test with sandbox purchases against production, the same as Kivi. |

One more cost detail: **iOS WKWebView has no Web Speech recognition**. Every Word Quest attempt in the iOS app falls back to `/api/speech/transcribe` (Whisper). It's cheap per call (see below), but it's why native usage costs more than web usage.

---

## Cost per user

### Unit costs (list prices, December 2026; check before launch)

| Action | Model / service | Tokens or units (from the code) | Est. cost |
|--------|-----------------|------------------------------|-----------|
| **Story text** | `claude-sonnet-4-6` ($3 / $15 per MTok) | about 900 input tokens (+ about 1,500 when a source illustration is attached); 100–900 output tokens depending on reading level (`max_tokens: 2048`) | **$0.010–0.020** |
| **Story illustration** | `gpt-image-1`, 1024², `quality: medium` | 1 image per story | **about $0.04–0.05** ⚠️ |
| Story image storage | Supabase Storage, PNG about 1.5–2 MB | | < $0.001 per month |
| Pet portrait | `dall-e-3` standard 1024² | 1 per pet create or recustomize | about $0.04 |
| Pet chat | `claude-haiku-4-5` ($1 / $5) | about 200 in / 40 out | about $0.0004 |
| Scavenger photo check | `claude-sonnet-4-6` + image | about 2,000 in / 150 out | about $0.008 |
| Read-aloud transcription | `whisper-1` $0.006/min | 3–5 s clip | about $0.0004 |
| Word pronunciation (fallback) | `gpt-4o-mini-tts` / `tts-1` | one word, cached by the browser | ≈ $0 |
| Worksheet OCR | Replicate (`REPLICATE_OCR_MODEL`) | one page | about $0.002–0.01 |

⚠️ OpenAI's current price page no longer lists `gpt-image-1` (it lists `gpt-image-2` at $30 per MTok image output). Check whether `gpt-image-1` is deprecated before launch, and re-price the illustration with whatever model replaces it. **This one number drives most of the cost model.**

**Per story: about $0.06.** Text about $0.015 + image about $0.045.

### Usage profiles (per family account per month)

| | Light | Typical | Heavy (at fair-use cap) |
|---|---|---|---|
| New stories | 8 | 25 | 60 |
| Pet portraits | 1 | 2 | 5 |
| Pet chats | 20 | 100 | 300 |
| Scavenger photo checks | 0 | 30 | 100 |
| Read-aloud clips (Whisper) | 100 | 400 | 1,500 |
| OCR pages | 0 | 3 | 10 |
| **AI cost** | **about $0.57** | **about $2.04** | **about $5.37** |

**A free-tier signup that never pays** costs about $0.20 (3 stories) plus the capped games, so **about $0.30–0.50**. At a 5% conversion rate, that's about $6–10 of AI spend per paying customer, roughly one month of margin.

**Fixed costs:** Supabase Pro ($25/mo) and Vercel Pro ($20/mo), if not already on them. The Apple ($99/yr) and Google accounts are already paid for through Kivi. RevenueCat is $0 until $2.5k monthly tracked revenue, then 1%. That's break-even at about 8–15 subscribers.

### Cheaper ways to run the same features (independent of pricing)

1. **Illustration model or quality.** This is the biggest lever. Test the current-generation image model at low or medium quality against today's look.
2. **Story text on `claude-sonnet-5-5`** ($2 / $10) instead of `claude-sonnet-4-6` ($3 / $15). That's about 33% less on text. The route sends `temperature: 1`, and newer API versions reject sampling parameters, so drop that when upgrading the SDK (currently `@anthropic-ai/sdk ^0.39.0`).
3. **Pet chat on `claude-haiku-5-5`** ($0.10 / $0.50). About 10× cheaper than Haiku 4.5.
4. **Store illustrations as WebP**, using `sharp`, which the scavenger route already uses. That's about 5–10× less storage and egress.
5. **Measure before tuning.** The usage ledger in Phase 1 records model and tokens per call. After 2–4 weeks of real data (shadow mode), re-check this table against the Anthropic and OpenAI dashboards and revisit the price.

---

## Pricing

**StoryBloom Premium:** one entitlement, one subscription group, two products.

| Product id | Period | US price | Store net (15%)¹ | Net per month | Margin, typical ($2.04) | Margin, heavy ($5.37) |
|-----------|--------|----------|-----------------|---------------|--------------------------|-----------------------|
| `storybloom_premium_monthly` | P1M | $9.99 | $8.49 | $8.49 | **76%** | 37% |
| `storybloom_premium_annual` | P1Y | $69.99 | $59.49 | $4.96 | **59%** | −8% |

¹ Apple Small Business Program (check that the shared account is enrolled) and Google Play's subscription rate are both 15%. RevenueCat's 1% only starts above $2.5k MTR.

With the $7.99 / $59.99 fallback:

| Family | Monthly margin | Annual margin |
|--------|----------------|---------------|
| Typical | 70% | 52% |
| Heavy | 21% | −26% |

That's why $9.99 / $69.99 is the recommendation.

**Deliberately left out of v1** (each is a catalog edit later):
- Free-trial intro offers
- Family Sharing. Every device signed into the parent's account is already Premium, because the entitlement belongs to the account, not the Apple ID. Turning Family Sharing on can't be undone.
- Lifetime purchase
- Per-child pricing

---

## Free tier and paywall rules

| Rule | Spec |
|------|------|
| Unit | The **parent account** (Supabase `auth.users.id`), shared across all children and devices |
| Free allowance | `FREE_STORY_LIMIT = 3` **successful** generations, lifetime |
| What counts | A generation counts when the story is saved. A failure or timeout doesn't count. **Deleting a story doesn't give it back.** |
| Free-tier game caps (D3) | `pet_portrait: 1`, `scavenger_verify: 20` while on the free tier |
| Subscriber fair use (D6) | 60 stories per UTC calendar month and 15 per UTC day. The kid-friendly message says when more unlock. |
| After the free stories are used | **Open:** Library (read, favorite, delete), the parent area, Settings → Subscription, account deletion, sign out. **Paywalled:** new stories and all games. |
| Lapsed subscriber | The same as "free stories used". Nothing is deleted. Read to Unlock turns itself off (fail open: [see below](#relationship-to-read-to-unlock)). |
| Comped account | `billing_comps` row: Premium, no store involvement (D5) |
| Kill switch | `BILLING_ENFORCEMENT` = `off` / `shadow` / `on` (server env) |

`shadow` mode runs every check, logs what *would* have been blocked, and blocks nothing. It's the default until the store products are approved.

### Access states (single source of truth: `lib/billing/access.ts`)

```ts
type AccessState =
  | { kind: 'premium'; source: 'subscription' | 'comp'; productId?: string; store?: Store; expiresAt?: string; willRenew?: boolean }
  | { kind: 'trial'; freeStoriesUsed: number; freeStoriesLimit: number }
  | { kind: 'locked'; reason: 'free_stories_used' | 'subscription_expired' }

interface AccessSummary {
  state: AccessState
  storiesThisMonth: number        // subscribers only: for the fair-use message
  monthlyCap: number
  enforcement: 'off' | 'shadow' | 'on'
}
```

`GET /api/billing/access` returns `AccessSummary`. Every gated API route calls `requireAccess(userId, feature)`. When the user is blocked, it returns **HTTP 402** `{ error: 'subscription_required', reason }`, the same contract as Kivi's `plus_required`. The client's fetch helper opens the paywall on any 402.

---

## Architecture

### Data model (new migrations; `supabase migration new …`)

```sql
-- 1. Subscription state, written ONLY by the RevenueCat webhook (service role).
--    Same shape as Kivi's `subscriptions`, so the webhook code ports unchanged.
create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  entitlement_id text not null,          -- 'storybloom_premium'
  product_id text, store text,           -- app_store | play_store | promotional | rc_billing
  status text not null,                  -- active | in_grace_period | expired (as built: see Phase 3 notes)
  period_start timestamptz, period_end timestamptz,
  will_renew boolean, rc_user_id text,
  raw_snapshot jsonb not null default '{}',
  updated_at timestamptz not null default now(), created_at timestamptz not null default now(),
  unique (user_id, entitlement_id)
);
-- RLS: select own rows; no insert/update/delete policies (service role only).

-- 2. Comps: your family, testers, support goodwill. No store involved.
create table billing_comps (
  user_id uuid primary key references auth.users on delete cascade,
  reason text not null, expires_at timestamptz, created_at timestamptz not null default now()
);
-- RLS: select own row; writes via SQL editor / script only.

-- 3. Usage ledger: quota counting AND cost telemetry.
create table usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  child_id uuid references children on delete set null,
  feature text not null,                 -- story | pet_portrait | scavenger_verify | ocr
  status text not null,                  -- reserved | succeeded | failed
  request_id uuid not null,              -- client-generated; makes retries idempotent
  story_id uuid references stories on delete set null,
  access_kind text not null,             -- premium | trial (at reservation time)
  meta jsonb not null default '{}',      -- model ids, input/output tokens, image count, ms
  created_at timestamptz not null default now(), finished_at timestamptz,
  unique (user_id, request_id)
);
create index on usage_events (user_id, feature, status, created_at desc);
-- RLS: select own rows; writes only through the functions below.

-- 4. Drop the unused rate_limits table (or at least its WITH CHECK (true) policy).
```

**Reserving a slot happens atomically in Postgres:**

```
reserve_usage(p_user_id, p_feature, p_request_id, p_child_id, p_limits jsonb) returns jsonb
```

1. `pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0))`. Three tabs pressing Generate at once can't get past the limit together.
2. If a row with this `request_id` exists, return it (retry-safe).
3. Work out access: an active `subscriptions` row or `billing_comps` row means premium. Otherwise count `succeeded` rows, plus `reserved` rows younger than 10 minutes, against the limits in `p_limits`.
4. Return `{ allowed, access_kind, reason }`. Insert the `reserved` row when it's allowed, or when the route says enforcement isn't `on`.

`finish_usage(p_id, p_status, p_story_id, p_meta)` marks the row `succeeded` or `failed`.

As built in Phase 1 (`20261215135302_add_usage_events.sql`):
- `p_limits` is `{ enforce, trial_lifetime, premium_monthly, premium_daily }`, built by `limitsFor(feature, mode)` in `lib/billing/plans.ts`. `enforce` is true only when `BILLING_ENFORCEMENT=on`; that's how "the route says enforcement isn't `on`".
- The result is `{ id, allowed, recorded, existing, status, story_id, access_kind, reason, feature, used: { lifetime, month, day } }`. `reason` is `trial_limit`, `monthly_cap` or `daily_cap` (Phase 3's `access.ts` maps `trial_limit` to `free_stories_used`).
- Step 3 is `access_kind := 'trial'` for everyone until Phase 3 `create or replace`s the function with the `subscriptions` / `billing_comps` check (a comment marks the spot). The premium month/day counting is already in place.
- A row recorded over the limit (enforcement off or shadow) gets `meta.would_block`.
- `finish_usage` returns a boolean and only moves rows out of `reserved`, so calling it twice is harmless and a late `failed` can't overwrite `succeeded`. `meta` is merged, not replaced.
- `usage_events` has check constraints on `feature`, `status` and `access_kind`.

**Both functions are executable by `service_role` only:**

```sql
revoke execute … from public, anon, authenticated
```

The API route verifies the session with `auth.getUser()`, then calls them with the service-role client. Two reasons:
- A function that `authenticated` can call through PostgREST would let a signed-in user call `reserve_usage` directly with any limits or enforcement mode.
- Limits and the `BILLING_ENFORCEMENT` kill switch stay in app code and Vercel env, where the rest of the billing rules live.

**Backfill for D5 (Phase 3, not Phase 1):** one `usage_events` row with status `succeeded` and `meta: {"backfill": true}` for each existing `stories` row. As built it covers every account, comped or not (see the Phase 3 notes for why).

### Server changes

| File | Change |
|------|--------|
| `lib/billing/plans.ts` | Constants: `ENTITLEMENT_ID`, `FREE_STORY_LIMIT`, `FREE_GAME_CAPS`, `MONTHLY_STORY_CAP`, `DAILY_STORY_CAP`, `PAYWALLED_FEATURES` |
| `lib/billing/access.ts` | `getAccess(supabase, userId): AccessSummary` and `requireAccess(…, feature)` → `Response \| null` (402). Unit-tested on its own (Vitest). |
| `app/api/billing/access/route.ts` | `GET` → `AccessSummary` |
| `app/api/generate-story/route.ts` | **Require auth.** The body becomes `{ requestId, childId, customPrompt, illustrationId? }`. Load the child profile and illustration server-side (RLS). Then: `reserve_usage('story')` → generate → **insert the story server-side** → `finish_usage`. Return `{ storyId, story, warning?, replayed? }`. *(Phase 1, done.)* |
| `app/api/stories/generation/[requestId]/route.ts` | New `GET`: returns `{ status: 'reserved' \| 'succeeded' \| 'failed', story? }` for the caller's own request. The client recovers a story whose connection dropped mid-generation (previously "billed but lost"). *(Phase 1, done.)* |
| `app/api/ocr/route.ts` | Require auth and record a `usage_events` row (`feature: 'ocr'`, telemetry only) *(Phase 1, done)*. `requireAccess('ocr')` *(Phase 3, done)*. |
| pet `generate-image`, scavenger `verify` | `reserve_usage` / `finish_usage` (free-tier caps) *(Phase 3, done; pet creation counts too)* |
| pet `interact`, `speech/*`, sentence-shenanigans, word-rescue, word-quest session routes | `requireAccess` only (cheap; not counted) *(Phase 3, done; `speech/say` deliberately left open)* |
| `app/api/revenuecat/webhook/route.ts` | Port of Kivi's (see below) *(Phase 3, done)* |
| `app/api/account/route.ts` | New `DELETE`: delete the RevenueCat customer (`DELETE /v1/subscribers/{id}`), storage objects, then the auth user. Tell the user the store subscription keeps billing until they cancel it in the store. |
| `lib/supabase/middleware.ts` | Exempt `/api/revenuecat/webhook` from the auth redirect (it isn't in the protected list today, so just check this). *(Phase 3: checked, no change needed.)* |

### Phase 1 implementation notes

Where the build differs from, or adds to, the plan above:

| Area | As built |
|------|----------|
| Modules | `lib/billing/plans.ts` (constants, `getEnforcementMode()`, `limitsFor()`), `lib/billing/reservation.ts` (pure: reserve result + mode → route decision / HTTP), `lib/billing/messages.ts` (402 copy), `lib/billing/usage.ts` (server-only RPC wrappers), `lib/supabase/service.ts` (`createServiceClient()`), `lib/stories/generationRequest.ts` (body validation, profile mapping), `lib/stories/generationStatus.ts` and `lib/stories/recovery.ts` (client/server status logic and the polling loop), `lib/services/story-generator.ts` (the prompt and image code moved out of the route unchanged, plus telemetry). All pure parts have Vitest tests. |
| Ledger unavailable | If `reserve_usage` errors (for example the app deploys before the migration), `off` and `shadow` **fail open**: the story is generated and saved without a ledger row. `on` fails closed with 503 `usage_unavailable`. |
| Repeated `requestId` | Succeeded → the saved story is returned (`replayed: true`) with no new generation. Still `reserved` → 409 `generation_in_progress` (the client polls). Failed, or its story was deleted → 409 `request_already_used` (the client starts a new attempt with a new id). |
| Old clients | A cached tab still posting the old body (`childName`, `sourceIllustration`, …) gets 400 `client_outdated` with "StoryBloom was just updated. Please refresh the page and try again." The old client shows that text as is. |
| Illustration (SSRF) | No URL is fetched. The route loads the `custom_illustrations` row by id under RLS, checks that `storage_path` sits in the user's own folder, and downloads it from the `user-uploaded-story-illustrations` bucket with the Storage API. If the image can't be loaded or isn't JPEG/PNG/GIF/WebP, the story is written from the title and description, as the old fallback did. |
| Story insert | Uses the service-role client, after the child's ownership was checked under RLS, because the user's access token can expire during a 30–300 s generation. |
| Telemetry (`meta`) | `text_model`, `input_tokens`, `output_tokens`, `stop_reason`, `image_model`, `image_size`, `image_quality`, `images_requested`, `images_generated`, `image_usage` (OpenAI's image `usage`), `source_illustration`, `source_illustration_image_attached`, `duration_ms`, `enforcement`, and `error` on failure. OCR rows carry `model`, `image_bytes`, `duration_ms`. |
| Recovery | 404 `not_found` when no row exists (or before the migration lands). A `reserved` row older than `maxDuration` + 60 s (6 min) reads as `failed`. The client polls every 4 s until `start + 330 s` (at least 15 s more), and stops after 20 s of 404s. |
| Input limits | `customPrompt` is capped at 2,000 characters. |
| `stories` insert policy | **Kept for now.** The new client no longer inserts stories, but dropping the policy in the same release would break the old client if the migration lands before the app deploy. Drop it in Phase 3, once old tabs are gone. |
| `rate_limits` | Dropped in its own migration, `20261215135305_drop_rate_limits.sql`. Nothing in the repo read it. |
| SQL checks | `scripts/verify-usage-ledger.sh` runs the concurrency, idempotency, grant and RLS checks against StoryBloom's local DB container. |

**Webhook: port Kivi's, with one fix.**

- Authenticate with a bearer shared secret compared in constant time (`REVENUECAT_WEBHOOK_SECRET`; 403 when it's empty).
- Then **re-fetch the subscriber snapshot** with `GET /v1/subscribers/{app_user_id}` and `REVENUECAT_SECRET_KEY`, and upsert `subscriptions` on `(user_id, entitlement_id)`. Re-fetching handles out-of-order events and plan changes.
- **Set `REVENUECAT_SECRET_KEY` in production from day one.** Kivi's production runs without it, and its event-only fallback marks `CANCELLATION` as expired immediately. That's wrong: a cancelled subscriber is paid through `expiration_at`.
- No Inngest. The work is one HTTP GET plus one upsert, so do it inline. Return 5xx on failure so RevenueCat retries.
- Accept sandbox events. App Review and TestFlight purchases are sandbox, they write production rows, and those rows expire on their own.

### Client changes

| Piece | Location | Notes |
|-------|----------|-------|
| RevenueCat bootstrap | `lib/revenuecat/client.ts` | Port Kivi's.<br>• `initRevenueCat(userId)` (memoized, no-op off native) calls `Purchases.configure({ apiKey: isIOS ? NEXT_PUBLIC_RC_IOS_API_KEY : NEXT_PUBLIC_RC_ANDROID_API_KEY, appUserID: userId })`. The app user id is always the Supabase user id: never anonymous, never `logIn`.<br>• Gate it on `Capacitor.isPluginAvailable('Purchases')`, because the web layer can reach a binary that doesn't have the plugin. |
| Purchase helpers | `lib/revenuecat/purchase.ts` | Port: `getOffering`, `purchasePackage`, `restorePurchases`, `packageForProduct` |
| Confirm after purchase | `lib/billing/confirmEntitlement.ts` | Port Kivi's backoff poll of `/api/billing/access` (about 30 s), with an optimistic unlock and a Restore toast if it times out |
| `useAccess()` | `lib/hooks/useAccess.ts` | Reads `/api/billing/access`. Exposes `openPaywall(surface)`. |
| `PaywallSheet` | `components/billing/PaywallSheet.tsx` | One reusable sheet.<br>• It sits **behind the parental gate**: `ParentPinGate` when a PIN is set, otherwise `GrownUpMathGate`.<br>• Native: store `priceString`s, monthly and annual cards, Subscribe, **Restore purchases**, and `SubscriptionTerms`.<br>• Web: "Subscribe in the StoryBloom app" with App Store and Google Play badges, plus "Already subscribed? Sign in to the app with this same account." |
| `SubscriptionTerms` | `components/billing/SubscriptionTerms.tsx` | Apple 3.1.2 auto-renew wording plus Terms and Privacy links, under every call to action |
| `SubscriptionSettings` | `components/billing/SubscriptionSettings.tsx` | In the parent area: plan, renewal date, a "Manage" link (`itms-apps://apps.apple.com/account/subscriptions` or `https://play.google.com/store/account/subscriptions`), Restore, and the free stories left |
| `FreeStoriesBadge` | `components/billing/FreeStoriesBadge.tsx` | "2 free stories left" on the dashboard Generate button |
| Lock states | dashboard Generate, games hub, game entry pages | Show a lock and open the paywall. The server's 402 is the real enforcement; this is just UX. |
| Sign-out | wherever `supabase.auth.signOut()` is called | Call `Purchases.logOut()` first, as Kivi's `signOutEverywhere()` does, so the next parent on a shared iPad doesn't inherit Premium |
| Legal pages | `app/privacy/page.tsx`, `app/terms/page.tsx` | Public, linked from auth, the paywall and settings |

The **IAP paywall must never render on web, and the web "subscribe in the app" copy must never render on native.** Branch on `Capacitor.isNativePlatform()` in one place, `PaywallSheet`. The native app loads the same site, so getting this wrong is a Guideline 3.1.1 rejection.

### Phase 2 implementation notes

Where the build differs from, or adds to, the plan above:

| Area | As built |
|------|----------|
| Legal pages | `app/(legal)/{privacy,terms,account/delete}` share a public layout (back link for the iOS shell, safe-area padding, footer links). None is under `(protected)` or in the middleware's protected list, so all three render signed out (checked: 200, no redirect). Facts that need Sarah live in `lib/legal.ts` as `[BRACKETED]` placeholders: `LEGAL_ENTITY` (D9), `CONTACT_EMAIL`, `MAILING_ADDRESS`, `EFFECTIVE_DATE`, `GOVERNING_LAW`. While any is unfilled, the pages show a "Draft" banner. **The text is a starting draft, not legal advice**: review it (COPPA in particular) before submitting. |
| Privacy policy vendors | Built from the call sites, not the original list. Adds: Anthropic pet chat (pet name, child's first name), OpenAI pet portraits (pet name, colours, child's description), OpenAI text-to-speech (single words), the child's name and appearance in the OpenAI illustration prompt, **Resend** (PIN-reset email), **Google Fonts and jsDelivr** (font files: IP address), the **Free Dictionary API** (Word List spell-check, server-side, only the word), and browser speech recognition (Apple/Google) when the device does it itself. It discloses that four buckets are public-by-link (`story-illustrations`, `user-profile-images`, `user-uploaded-story-illustrations`, `word-audio`). "No ads, no analytics" was checked against `package.json`, the root layout and every external URL in the client. |
| Terms | Apple 3.1.2 wording for monthly and annual Premium, fair use (numbers come from `lib/billing/plans.ts`), AI-content disclaimer, termination, Apple EULA clause. Prices are deliberately not printed (the store shows them). |
| Links | Auth page: "By creating an account you agree to…" on sign-up, "By continuing…" on sign-in, with real links. Landing-page footer. Parent Dashboard: a new **Account & Privacy** card (`/parent/account`) plus footer links. |
| `DELETE /api/account` | Auth → 401. Body must be `{ confirm: 'DELETE', password }` → otherwise 400 `confirmation_required` / `password_required`. Missing service-role config → 500 `not_configured`, `retryable: false`, with a "contact us" message. The password is re-checked server-side (`lib/account/reauth.ts`) on a throwaway anon client that never touches the request's cookies. The session a correct password creates is not revoked server-side (only `'global'`/`'others'` scopes revoke, and those would end the parent's real sessions): a successful deletion invalidates it, and after a failed deletion its refresh token expires on its own. Wrong → 403 `wrong_password`, auth rate limit → 429, auth unreachable → 502, nothing deleted in each case. Then `lib/account/deleteAccount.ts` runs RevenueCat → Storage → `auth.admin.deleteUser`, with injected steps (unit-tested). RevenueCat failure → 502 `billing_provider_unavailable`, nothing deleted. Storage or auth failure → 500, `retryable: true`. Every step is idempotent: RevenueCat 404 counts as done, Storage re-lists, an already-deleted auth user counts as deleted. Logs carry the user id, step and per-bucket counts only. |
| RevenueCat | `lib/revenuecat/server.ts` `deleteRevenueCatCustomer()`: one `fetch` (no SDK). No-op when `REVENUECAT_SECRET_KEY` is unset (true until Phase 3). |
| Storage ownership | `lib/account/storage.ts`. Per-user folders (`<userId>/…`, nested, paged) in `user-uploaded-story-illustrations`, `user-profile-images`, `reading-materials`, `scavenger-hunt-photos`, `word-audio` and `story-illustrations`. AI story art (`illustrations/…`) and pet portraits (`pet-images/<petId>/…`) have no user id in the path, so they're found through the account's rows: `pet-images/<petId>/` for each of its pets, and an `illustrations/<file>` only when an account story names it **and no story outside the account does** (the `stories` insert/update policies still let a client point a story at someone else's picture). That check is one `illustrations @>` query per URL, each an index lookup on `stories_illustrations_path_ops_idx` (GIN, `jsonb_path_ops`, added in `20261215172630_…`). `scavenger-hunt-prompt-images` is never touched. |
| FK audit | Checked against the live catalog (`pg_constraint`), not just the migrations. Every user table cascades from `auth.users`, directly or through `children` → (`pets`, `reading_materials`, `struggling_words`, `word_rescue_sessions`, …). `SET NULL` FKs all sit on rows that are deleted by another cascade path anyway (`usage_events.child_id/story_id`, `pet_reading_reactions.practice_session_id`, `struggling_words.source_sentence_id`, `word_rescue_sessions.buddy_pet_id`) or point at shared catalogs (`scavenger_hunt_finds.prompt_id`). Tables with no user FK are shared catalogs: `accessories`, `scavenger_hunt_prompts`, `word_lists`. `storage.objects` has no FK to `auth.users`. **One fix:** `practice_sessions.pet_reward_id` and `sentence_practice_sessions.pet_reward_id` were `NO ACTION`. Within one account that's fine, but a session in *another* account pointing at your pet (RLS allows it; pet ids appear in public portrait URLs) made `deleteUser` fail forever. Migration `20261215162242_pet_reward_fk_set_null.sql` makes both `ON DELETE SET NULL` (added `NOT VALID`, with partial indexes on both columns so a pet delete doesn't scan the session tables), and `20261215172630_validate_pet_reward_fk_and_index_story_illustrations.sql` validates them in a separate transaction under a weaker lock. No app code writes `pet_reward_id`, so a non-null value can only come from a client writing directly through the API: exactly the cross-account case this closes. |
| Deletion UI | `components/parent/DeleteAccountSection.tsx` on `/parent/account` (behind `ParentPinGate`). **Decision:** deletion always requires the account password (checked by the API), not the parental gate alone. With no PIN set `ParentPinGate` is open, and `GrownUpMathGate` is a speed bump a child can clear, which is too weak for an irreversible delete of everything. It lists what's deleted, says it can't be undone and that **the store subscription isn't cancelled** (with where to cancel, as text: no outbound links), then password + typed `DELETE`. On success it calls `signOutEverywhere('/account/delete?deleted=1')`. `/account/delete` explains the steps signed out, and signed in links to `/parent/account`: there is no ungated delete button. The "what gets deleted" list is shared (`lib/account/copy.ts`). |
| Sign-out | `lib/auth/signOut.ts` `signOutEverywhere(redirectTo)`: pre-sign-out hooks (only `logOutPurchases()`, a marked no-op until Phase 4), each with a 3 s timeout and never blocking; then `supabase.auth.signOut()` (default global scope, as before); then clears the account's client state (`storybloom-parent-verified`, which nothing cleared on sign-out before, `storybloom-selected-child`, `storybloom-reading-prefs:*`, `storybloom-reading-pos:*`; text size is kept); then a hard navigation. No React Query or other query cache exists. `Header.tsx` was the only direct `signOut()` call. |
| Verified locally | Vitest (account orchestration, storage paging/nesting/ownership, RevenueCat helper, body validation, sign-out). Against a local stack with throwaway users: 400 without confirmation; a first attempt that failed at the Storage step left the account whole; the retry returned 200 and SQL showed every row and object of the user gone, while another user's rows, their illustration (referenced by a forged story) and the shared prompt image were untouched. |

**Found, not fixed (outside Phase 2):**

- The RLS insert/update policies on `stories`, `practice_sessions` and `sentence_practice_sessions` check only `child_id`, so a client can point `illustrations[].imageUrl` / `pet_reward_id` at another account's picture or pet. Deletion compensates (the shared-illustration check, `SET NULL`); tightening the policies would remove the hole itself.
- Deleting a single **child profile** removes its rows but not its files (scavenger photos, profile photo, word recordings). Account deletion does remove them. The privacy policy doesn't claim per-item file deletion.
- A fresh local stack on Supabase CLI 2.113 has **no table grants** for `anon` / `authenticated` / `service_role` on `public` (the app can't read anything locally until `grant all on all tables in schema public to anon, authenticated, service_role` is run by hand). Production predates that default and isn't affected; consider a migration that grants explicitly so new environments work.

### Phase 3 implementation notes

Where the build differs from, or adds to, the plan above:

| Area | As built |
|------|----------|
| Migrations | `20261215215703_add_subscriptions_and_billing_comps.sql`: both tables. RLS select-own for `authenticated`, no write policies, explicit grants (`select` to `authenticated`, writes to `service_role` only). `subscriptions.status` is `active`, `in_grace_period` or `expired` (check constraint): RevenueCat's billing issue is `in_grace_period` while the store's grace period lasts, then `expired`, so there is no separate `billing_issue`. `billing_comps.reason` must be non-blank.<br>`20261215215705_reserve_usage_premium_access.sql`: `billing_premium_source()`, `billing_access_facts()`, and `create or replace reserve_usage`.<br>`20261215215708_backfill_story_usage_events.sql`: the D5 backfill.<br>`20261215215710_drop_stories_insert_policy.sql`: drops the `stories` INSERT policy. Every migration is additive or a policy drop, with short locks (`lock_timeout` 5 s on the policy drop) and safe to re-run. |
| "Active" (Premium) | **One rule, written twice and tested on both sides.** SQL: `billing_premium_source(user, entitlement)` returns `'subscription'`, `'comp'` or null. TS: `isSubscriptionActive` / `isCompActive` in `lib/billing/access.ts`.<br>• A subscription counts when its `entitlement_id` is `storybloom_premium`, its `status` is `active` or `in_grace_period`, and `period_end` is null or in the future.<br>• A comp counts when `expires_at` is null or in the future.<br>• A cancelled subscriber stays `active` with `will_renew = false` (the webhook never writes a CANCELLATION as expired), so they stay Premium until `period_end`. Because `period_end` is checked too, Premium ends on time even if the EXPIRATION event arrives late or never. |
| `reserve_usage` | Identical to Phase 1 except step 3. `p_limits` gains `premium_entitlement` (`limitsFor()` always sends `ENTITLEMENT_ID`; the SQL falls back to `'storybloom_premium'`, and `lib/billing/ids.test.ts` checks the two agree). The result gains `premium_source`. Execute stays `service_role` only, re-applied after the replace. |
| `billing_access_facts()` | One service-role read for `getAccess`: the Premium subscription row, the comp, and story counts (`succeeded`, `in_flight`, `month`, `day`) computed exactly as `reserve_usage` counts them, so the summary and the gate can't disagree. |
| D5 backfill | One `succeeded` `story` row per existing story (`request_id` = `story_id` = the story's id, `access_kind 'trial'`, `meta {"backfill": true}`, dated with the story's own `created_at`). Idempotent twice over: `not exists` on `story_id`, then `on conflict (user_id, request_id) do nothing`.<br>**Decision: everyone is backfilled, comped or not.** Comps are inserted after deploy (with the comp script, never in a migration, since the repo is public), so the migration can't know who they are. While a comp lasts the count is irrelevant. If a comp ends, the account's real history applies, which is right. Side effect: stories created earlier this month count toward a new subscriber's 60-a-month cap for this month only. |
| `stories` INSERT | Dropped, and `insert` revoked from `anon` and `authenticated`. Checked first: no client code inserts into `stories` (only `generate-story` does, with the service-role client, after checking the child's ownership under RLS). `generate-story` now returns 500 `not_configured` when the service client is missing, instead of falling back to the user's client. SELECT, UPDATE and DELETE policies are unchanged. |
| `lib/billing/access.ts` | Pure state logic (`resolveAccessState`, `summarizeAccess`, `evaluateFeature`, `decideAccess`), separate from the one DB read (`lib/billing/accessReader.ts`, service role). `getAccess(userId)` → `AccessSummary \| null`. `requireAccess(userId, feature)` → `Response \| null`:<br>• `off`: allows without reading anything.<br>• `shadow`: reads, never blocks, and logs `[billing:shadow] would block` with the user id, feature, reason and access kind only.<br>• `on`: 402 `{ error: 'subscription_required', reason, message }`; 503 `access_unavailable` when the facts can't be read. In `off`/`shadow` an unreadable read allows.<br>Locked blocks every paywalled feature. Only `story` is evaluated further (trial: succeeded + in flight vs 3; premium: daily cap, then monthly). Counted games are capped by `reserve_usage` itself. |
| 402 reasons | `free_stories_used`, `subscription_expired`, `free_limit_reached` (a free-tier game cap), `daily_cap`, `monthly_cap`. Each body also carries a kid-friendly `message` (`lib/billing/messages.ts`). `reserve_usage`'s `trial_limit` maps to `free_stories_used` for stories and `free_limit_reached` for games. |
| `GET /api/billing/access` | 401 signed out; 503 `access_unavailable` when the facts can't be read; otherwise the `AccessSummary`, `Cache-Control: no-store`. |
| Gated routes | `requireAccess` right after the auth check, before any other work:<br>• `ocr` (`ocr`), `speech/transcribe` (`speech_transcribe`), `word-quest/pets/[petId]/interact` (`pet_chat`)<br>• Game session starts: `sentence-shenanigans/sessions` POST, `word-rescue/sessions` POST, `word-quest/words` POST (the Word Quest session start), `scavenger-hunt/sessions` POST<br>• Counted (`requireAccess`, then `reserve_usage`/`finish_usage` with `FREE_GAME_CAPS`): `scavenger-hunt/sessions/[id]/verify` (`scavenger_verify`), `word-quest/pets/[petId]/generate-image` (`pet_portrait`), and `word-quest/pets` POST.<br>• **Pet creation does generate a portrait** (fire-and-forget, `generateImage` defaults to true), so it counts as `pet_portrait`, reserved before the insert: a blocked request creates no pet. With `generateImage: false` it's gated as `word_quest` and not counted.<br>• `generate-story` keeps Phase 1's `reserve_usage`, which now knows Premium. |
| Left open on purpose | Everything a locked account keeps (spec: "After the free stories are used"), and nothing here calls a paid API except `speech/say`:<br>• Library and reading: `stories/generation/[requestId]`, `reading-word-taps`, `reading-preferences`, `speech/say` (single-word pronunciation for the Library reader, about $0).<br>• Parent area, settings and account: `account`, `app-settings`, `parent-pin`, `parent-pin/reset`, `cash-rewards`, `struggling-words`, `billing/access`.<br>• Finishing or reviewing a game already started, and game data: the `complete`, `check`, `attempts`, `prompt-action` and `capture` routes, `scavenger-hunt/{finds,mastered}`, `sentence-shenanigans/materials` (no AI; the upload's OCR goes through the gated `ocr` route), `word-quest/{accessories,progress,session}`, and the pets' `GET`/`PATCH`, `accessories`, `reactions` and `tricks`.<br>• `revenuecat/webhook` (its own bearer secret). |
| Webhook | `app/api/revenuecat/webhook/route.ts` (Node runtime, 30 s) is a thin wrapper around `lib/revenuecat/webhook.ts` (pure, injected deps) and `lib/revenuecat/webhookDeps.ts`:<br>• The bearer secret is compared as SHA-256 digests with `timingSafeEqual`. Wrong, missing, or `REVENUECAT_WEBHOOK_SECRET` unset → 403.<br>• Unparseable body → 400. `store:secrets`' probe relies on exactly that.<br>• User ids come from `app_user_id`, `transferred_from` and `transferred_to`, kept only when they're UUIDs. None (TEST events, anonymous ids) → 200 `ignored`, so RevenueCat doesn't retry forever.<br>• A UUID with no Supabase user (a deleted account) → 200 `unknown_user`, and RevenueCat isn't called, because the snapshot endpoint would re-create the deleted customer.<br>• Otherwise `GET /v1/subscribers/{id}` (8 s timeout), mapped to one row per entitlement and upserted on `(user_id, entitlement_id)`. An entitlement the event names but the snapshot no longer has (refund, revocation) is written `expired`. `raw_snapshot` keeps the entitlement, subscription and event id/type/environment, never `subscriber_attributes`.<br>• Snapshot failure → 502; upsert or lookup failure → 500. RevenueCat retries both.<br>• `REVENUECAT_SECRET_KEY` unset → writes from the event alone, with a warning; CANCELLATION stays active until its expiry.<br>• Sandbox events are accepted. Inline, no Inngest.<br>• The middleware doesn't redirect it (checked: a request without the secret gets 403, not a redirect). |
| Comps (D5) | `scripts/comp-account.ts` (pure parsing in `scripts/lib/comp-account.ts`, tested). `--env-file` is required and is the only env it reads; a dry run by default; `--apply` asks you to type the project's host first. `--user <uuid>` or `--email <address>`, `--reason` (default `family`, no emails), `--expires YYYY-MM-DD`, `--remove`, `--list`. It prints masked emails. The runbook also has the SQL. No ids or emails are in the repo. |
| Ids | `lib/billing/ids.ts` is the one place for `ENTITLEMENT_ID`, `OFFERING_ID` and `PRODUCT_IDS`; `plans.ts`, the webhook's reader, the catalog and the SQL fallback all use it (pinned by `ids.test.ts`). |
| Catalog | `lib/billing/store-catalog.ts` as above, plus:<br>• Prices are `MarketPrices = { usd }` with `MARKET_PRICE: Record<StoreMarket, …>`. Adding a market is a type change that the compiler then walks through `store-sync`.<br>• `reviewScreenshot` is null until the paywall exists (Phase 4); the plan lists it as manual.<br>• Listing copy comes from the new `lib/brand.ts` (`premiumName`, `premiumSummary`, `premiumPerks`, `tagline`); `lib/legal.ts` now takes its names from there too.<br>• The schema drops Kivi's Pro and trainer rules and accepts only the `premium` group and the `storybloom_premium` entitlement. |
| `scripts/store-sync` | Constants changed (webhook URL, markets, bundle id via the catalog). Kivi's hard-coded `{ US, CA }` became `STORE_MARKETS`-driven, and its Kivi Pro blocker was removed. Imports point at `lib/`. |
| `scripts/store-release` (subset) | Only what `store:review`, `store:review-items`, `store:listing` and `store:release:secret` (used by the merge workflow) load. The rest is Phase 4. Kivi's checked-in reviewer email became `APP_REVIEW_DEMO_ACCOUNT` (env only; `--apply` refuses without it). The notes and listing validators reject "Kivi" instead of "RecoverIQ".<br>`store-assets/app-review/notes.txt` and `store-assets/listing/en-US/*` are **first drafts**. Nothing writes them to a store until `store:review` / `store:listing` run in Phase 4; re-read them against the built paywall before then. |
| CI | New `ci.yml`: `lint`, `typecheck` (`tsc --noEmit`), `test` (Vitest), and the store-catalog plan job. `sync_store_catalog.yml` and `store_catalog_drift.yml` keep Kivi's contract (re-plan, refuse anything the PR comment didn't show, `--require all`, never delete).<br>**Before runbook steps 5–6:**<br>• The plan job runs the catalog tests, then skips the plan with a notice and posts a "not configured" note as the sticky comment.<br>• The merge job and the daily drift check skip with a notice (no issue).<br>• Only *all* variables or secrets unset counts as "not configured". Half set fails, and on merge opens the "Store catalog sync failed" issue.<br>A "not configured" note has no expectation in it, so once the keys exist the merge job won't treat it as a plan. Fork PRs get no plan job (no secrets there). |
| Verified locally | Vitest: all suites, including access, webhook, catalog, `plan()`, store-sync and the ported store-release tests. `plan()` for the draft catalog against fixture consoles: 32 changes, 0 blockers, 2 manual (review screenshots).<br>Against StoryBloom's local stack (throwaway users), `scripts/verify-usage-ledger.sh`, 50 checks, all passing:<br>• 5 parallel reservations → exactly 1 allowed<br>• subscription and comp → Premium; an expired comp and an expired subscription → not Premium<br>• function grants and RLS on the new tables<br>• a client `stories` insert is denied<br>• the backfill re-runs as a no-op<br>Dev server, `on`:<br>• a locked account gets 402 on the gated routes and 200 on the open ones<br>• free-tier caps return 402 `free_limit_reached` with no pet created<br>Dev server, `shadow`: the same account passes, and the logs show `would block`.<br>Webhook:<br>• 403 without the secret, 400 for the probe, 200 for an event naming no Supabase user and for an unknown user<br>• with a mocked snapshot: an active annual row, CANCELLATION still Premium with `will_renew` false<br>**Not verified:** the `generate-story` 402 over HTTP (the route checks the Anthropic key before reserving and the keys were blank; covered by the SQL checks and unit tests), the CI workflows on GitHub (their skip checks were run locally with blank and partial variables), and anything against live RevenueCat or the stores. |

**Client 402 handling (resolved in Phase 4):** Phase 3 left only story generation handling a 402. Phase 4's `billingFetch` now opens the paywall on any 402 from the game and tool hooks; see the [Phase 4 notes](#phase-4-implementation-notes).

**Found, not fixed (outside Phase 3):**

- Pet creation starts the portrait fire-and-forget after responding. On Vercel the function can be frozen before it finishes, leaving a pet without a portrait and a `reserved` ledger row. That row stops counting after 10 minutes, so nobody is over-charged. A background job or awaiting the image would fix it. *Resolved in Phase 5:* the portrait runs in `after()`.
- A lapsed subscriber's story 402 says `free_stories_used` (from `reserve_usage`), while the other gates say `subscription_expired`. *Resolved in Phase 4:* the paywall prefers the access summary's locked reason, which is `subscription_expired` for a lapsed subscriber (`effectiveReason` in `lib/billing/paywall.ts`).
- "Settings → Subscription" (kept open when locked) didn't exist. *Resolved in Phase 4:* `/parent/subscription` (`SubscriptionSettings`).

### Open questions (decide before `BILLING_ENFORCEMENT=on`)

- ~~**Account recreation resets the free tier.**~~ **Decided (2026-12-16): hashed-email tombstone.** Built in Phase 5; see [Free-tier tombstones](#phase-5-implementation-notes).

### Phase 4 implementation notes

Implemented 2026-12-15 on `sd-app-store-phase4-20261215`. No migrations. Nothing is visible on the web until `on`.

| Area | As built |
|------|----------|
| **When the paywall shows** | `paywallActive(enforcement, isNative)` in `lib/billing/paywall.ts` is the one switch for every lock, badge, paywall and the Subscription card:<br>• `on`: everywhere.<br>• `shadow`: **in the native app only.** Before launch only testers and App Review run the app, so they see the real paywall and can buy in sandbox, while web families see nothing new. The server still never blocks in `shadow`.<br>• `off`: nowhere.<br>**Consequence for Phase 5:** from the moment the app version is released, real app users see the paywall even under `shadow`, while the server lets them through. Flip `on` at release time (runbook step 11 already does). |
| Native | Capacitor 8.4 → 8.7.1. `@revenuecat/purchases-capacitor` 13.8 (Kivi runs 13.7). `npx cap sync` added the plugin to `CapApp-SPM/Package.swift` and `capacitor.settings.gradle`.<br>**iOS uses Swift Package Manager, not CocoaPods**, so there's no `.xcworkspace`. The SPM lock (`project.xcworkspace/xcshareddata/swiftpm/Package.resolved`) is committed. CI archives with `-disableAutomaticPackageResolution`, so a release builds exactly the locked versions.<br>`Info.plist`: `ITSAppUsesNonExemptEncryption` = `false`. `ios/App/ExportOptions.plist`: App Store Connect upload, automatic signing, team `VWU4D8FPH8`, version numbers not rewritten.<br>Android: release signing from a git-ignored `android/keystore.properties` (example checked in, alias `storybloom-upload`). Without it the release variant is unsigned and Gradle warns. `*.jks`, `*.keystore` and `keystore.properties` are git-ignored. |
| RevenueCat client | `lib/revenuecat/client.ts`: configures once per signed-in user, with the Supabase user id as `appUserID` (the webhook's join key), only when the `Purchases` plugin exists. `logoutRevenueCat()` is now the Phase 2 sign-out hook. `lib/revenuecat/purchase.ts`: the offering (`storybloom_premium`, else current), store price strings, `purchasePremium('monthly' \| 'annual')`, `restorePremium()`. |
| After a purchase | The app unlocks at once if RevenueCat reports the entitlement ("optimistic"). It then polls `/api/billing/access` for about 30 s (`lib/billing/confirmEntitlement.ts`) until the webhook has written the row. If it never arrives, a notice offers Restore. The server stays the only authority: nothing on the client grants access. |
| 402s | `lib/billing/billingFetch.ts` wraps `fetch` for every gated call (stories, OCR, speech, pets, all four games). On a 402 it opens the paywall with the response's `reason` and returns the response unchanged, so each hook's error handling is as before. |
| Paywall UI (`components/billing/`) | `BillingProvider` (in the protected layout) owns the access summary: it refreshes on mount, when the tab becomes visible, after a 402 and after a story. It exposes `lockFor(feature)`, `openPaywall`, `purchase` and `restore`.<br>`PaywallSheet` has three steps:<br>1. A kid-facing step ("Ask a grown-up"). Opening from Settings or a locked game skips it.<br>2. The **parental gate** (PIN if set, else the math question; skipped if a grown-up already unlocked this session).<br>3. The grown-up offer:<br>• Native: store prices, monthly or annual (annual preselected), Subscribe, Restore, and `SubscriptionTerms` (3.1.2 auto-renew text, Terms, Privacy).<br>• Web: no prices and no purchase button (3.1.1). "Subscribe in the StoryBloom app", with store links.<br>Daily and monthly fair-use caps stop at the kid step: there's nothing to buy.<br>`FreeStoriesBadge` sits under "Create a New Story". The dashboard's generate buttons, the games hub and the four game routes (`PaywallLock`, in each game's `layout.tsx`) show lock states. |
| Settings → Subscription | `/parent/subscription` (`SubscriptionSettings`), from a Subscription card in the parent area (shown only when the paywall is active). It shows plan, renewal or end date, comp, and stories this month. **Manage subscription** (outbound, behind the gate) only appears on the store that sold it; otherwise it says where to manage it. It also has Restore (native) and See Premium. |
| Parental gate | `components/games/GrownUpPrompt.tsx` (PIN modal or `GrownUpMathGate`), extracted from `GrownUpCheckBar` and reused by the paywall and the Manage link. `GrownUpMathGate` takes a `purpose` for its copy. |
| Store links | `lib/billing/storeLinks.ts`. **`APP_STORE_ID` is `null`** until the App Store Connect record exists (runbook step 2). Until then the web paywall says "search for StoryBloom in the App Store". Kept out of `lib/brand.ts` so editing it doesn't trigger the catalog or release workflows. |
| `scripts/store-release` | The rest of Kivi's port: `plan`, `release-notes`, `bundletool`, `play-upload`, `play-promote`, `play-production`, `asc-testflight`, `asc-certificates`, `asc-prune-dev-certs`, `asc-listed`, with tests. No watch or Garmin targets. Notes reject "Kivi". `asc-testflight` takes the reviewer's sign-in name from `APP_REVIEW_DEMO_ACCOUNT`; if it's unset it skips the review details with a warning. `store-assets/release-notes/en-US.txt` has the first test build's notes. |
| Workflows | `release_native.yml` and `promote_play_production.yml`, as in [Native release pipeline](#native-release-pipeline-port-of-kivis-release_nativeyml). StoryBloom deltas:<br>• Both platforms build with `./scripts/build-mobile.sh` (it writes the git-ignored offline `out/`), then iOS fails if `Package.swift` changed, because that means the committed plugin list is stale.<br>• Only `App.app` is verified (single target).<br>• `APP_REVIEW_DEMO_ACCOUNT` is a **GitHub secret**, not a variable, so the public logs mask it.<br>• The promote allowlist is `sarahdorich`; the identity is `storybloom-play-production`. |
| Scripts | `native:version` (`scripts/native-version.ts`): bumps both build numbers, `--json`, `--dry-run`. Not bumped in this PR: the first upload is 1.0 (1).<br>`billing:reset-demo` (`scripts/reset-demo-account.ts`): deletes only the demo account's `usage_events`, after you type the database host. It's a dry run unless `--apply`, and it warns if the account has an active comp or subscription. Stories, comps and subscriptions are never touched.<br>`scripts/lib/admin-client.ts` is shared with `comp-account.ts`. |
| Left open on purpose | Pets pages stay reachable: chat and portraits are gated by the server (402 → paywall) and a child can still visit an existing pet. Library and the parent area stay open, as the spec says. |
| Still manual | The first TestFlight and Play builds (runbook 7, 10.3–10.4), the sandbox matrix (10.5), the paywall review screenshot (`reviewScreenshot` is still `null`; runbook 9), filling `APP_STORE_ID`, and re-reading `store-assets/app-review/notes.txt` against the built paywall. |
| Verified locally | `npm test` (all Vitest suites), `tsc --noEmit`, `npm run lint` (no new warnings).<br>iOS simulator build with `xcodebuild` (SPM resolved the RevenueCat packages). Android `assembleDebug`; `signingReport` shows the release variant unsigned without a keystore, which the CI guard catches.<br>`store:release:plan` without keys reports "couldn't ask the store" and validates notes and listing. `native:version --json` reads 1.0 (1) on both.<br>**Not verified:** the paywall in a browser or simulator (the local Supabase ports were taken by another project), any purchase (needs the store records and RevenueCat keys), and the workflows on GitHub. |

### Phase 5 implementation notes

Implemented 2026-12-16 on `sd-app-store-phase5-20261216`. Phase 5 is mostly store work by hand (runbook step 11). The code makes that work checkable and closes the last gaps before `on`.

| Area | As built |
|------|----------|
| **Free-tier tombstones** (decision: the open question above) | Migration `20261216133247_free_tier_tombstones.sql`:<br>• `free_tier_tombstones (email_sha256 pk, story, pet_portrait, scavenger_verify, deleted_at)`. RLS on, no policies, no `anon`/`authenticated` grants.<br>• `BEFORE DELETE` trigger on `auth.users`: counts the account's `succeeded` rows per counted feature, capped at the free allowance (`free_tier_carry_caps()`: 3 / 1 / 20, pinned to `plans.ts` by `lib/billing/tombstones.test.ts`). Keeps them under `sha256(lower(trim(email)))`. An account with no usage leaves nothing. A repeat cycle uses `greatest()`, so it never lowers the counts.<br>• `AFTER INSERT` trigger: a new account whose email has a tombstone gets that many `succeeded` `usage_events` rows (`access_kind 'trial'`, `meta {"carried_over": true}`, dated at the deletion). `reserve_usage` and `billing_access_facts` count them unchanged, so neither function was touched.<br>• Both triggers **fail open**: any error is a `WARNING` and the delete or signup goes ahead. A billing nicety must never block account deletion (5.1.1(v)).<br>• Disclosed in one shared sentence (`ACCOUNT_DELETION_KEPT` in `lib/account/copy.ts`) on the Privacy Policy, `/account/delete` and the in-app delete section.<br>• **Not closed on purpose:** a different email (plus-aliases included) is a different account, and changing an account's email isn't re-checked. |
| Release notes guard | Play's production promotion takes the closed-testing build **with its notes**, so tester wording would reach families. `testerOnlyWording()` in `scripts/store-release/release-notes.ts` rejects "sandbox", "test build", "TestFlight", "tester(s)" and "beta". `releaseNotesProblems` (and with it `native:version --check` and the release workflow) refuses them, and `planProduction` refuses to promote a build whose stored notes contain them. That last check catches builds uploaded before the guard existed: 1.0 (1)'s notes said "sandbox purchases are free". |
| Launch build | `native:version` → **1.0 (2)** on both platforms, with public launch notes. Merging uploads it to TestFlight and Play closed testing. It's the build to submit and later promote. |
| App Review notes | Re-read against the built UI: "See StoryBloom Premium" (was "See Premium"), "Parents → Account & Privacy → Delete account" (was "Account"), and a Guideline 4.2 list of what the native app adds (IAP + Restore, camera, microphone, haptics, immersive kid mode with orientation lock, offline screen). |
| Legal facts | `CONTACT_EMAIL`, `MAILING_ADDRESS` and `GOVERNING_LAW` (Utah) filled. **`LEGAL_ENTITY` and `EFFECTIVE_DATE` are still placeholders**: the entity is the developer account's legal name (D9), and the date is the day the final text goes live. `launch:check` blocks on both. |
| `npm run launch:check` | `scripts/launch-check.ts` (rules in `scripts/lib/launch-check.ts`, tested). Read-only. `--stage submit` or `--stage release`.<br>**Repo checks:**<br>• legal placeholders<br>• `APP_STORE_ID` (warns at submit, blocks at release)<br>• the review screenshot set in the catalog and present on disk<br>• products: `draft` at submit, `for_sale` at release<br>• release notes, review notes and listing valid<br>**With `--env-file` (production, service role):**<br>• the tombstone migration applied<br>• active comps (warns if none)<br>• at least one `subscriptions` row, which proves the webhook has written<br>• days since the first `shadow` ledger row (asks for 7)<br>• the newest recorded enforcement mode<br>• the demo account: exists, not comped, no active subscription, free stories unused<br>Exits 1 on any blocker. |
| `npm run billing:report` | `scripts/usage-report.ts` (pure part in `scripts/lib/usage-report.ts`, tested). Read-only; prints counts, never ids.<br>• Per-feature succeeded / failed / in flight and accounts.<br>• **Cost per saved story**: tokens × model price plus images × a per-image estimate, across all attempts (failed ones cost money too). Compared with the $0.06 estimate. Models without a price are named.<br>• **Would-block** rows by feature and reason, with distinct accounts.<br>• Saved stories per account (median, p90, max) for the fair-use cap.<br>• Enforcement modes recorded.<br>The backfill and carry-over rows are left out. |
| Pet portrait on create | Phase 3 "found, not fixed": the portrait now runs in Next's `after()` (the route sets `maxDuration = 60`, like `generate-image`). Vercel keeps the function alive until the portrait and its `finish_usage` settle, so a paying family's pet no longer gets stuck `pending` with a reserved slot. |
| Catalog `for_sale` | **Not flipped here.** The runbook flips it in a one-line PR after Apple approves: `store-sync` blocks while Apple says approved and the catalog says draft, and `launch:check --stage release` blocks while it's still draft. |
| Verified locally | `npm test` (all suites), `tsc --noEmit`, `npm run lint` (no new warnings).<br>Against a separate local StoryBloom stack (other ports, so the recovery-iq stack was untouched): `scripts/verify-usage-ledger.sh` passed all 65 checks, twice in a row. Check 12 is new:<br>• capped carry-over, hash only<br>• re-signup in another case or with padding carries over; `reserve_usage` then says `trial_limit`<br>• repeated cycles, role denials<br>• a failing tombstone write still deletes<br>Through GoTrue too: the admin API delete wrote the tombstone, and a public `/signup` with different casing got the carry-over rows.<br>`launch:check` and `billing:report` against that stack, with seeded comps, shadow rows and a demo account.<br>**Not verified:** anything in production or in the stores, the workflows on GitHub, and the pet `after()` path on Vercel (needs a deploy). |

---

## Store catalog as code (port of Kivi's `scripts/store-sync`)

### Catalog

```ts
// lib/billing/store-catalog.ts
export const STORE_CATALOG: StoreCatalog = {
  appBundleId: 'com.shredstack.storybloom',
  locales: ['en-US'],
  markets: ['US'],
  groups: [{ key: 'premium', appleReferenceName: 'StoryBloom Premium', entitlement: 'storybloom_premium' }],
  products: [
    sold('storybloom_premium_monthly', 'premium', 'P1M', { usd: 9.99 }, 1),
    sold('storybloom_premium_annual',  'premium', 'P1Y', { usd: 69.99 }, 1),
  ],
  offerings: [{ id: 'storybloom_premium', current: true, packages: [
    { key: '$rc_monthly', product: 'storybloom_premium_monthly' },
    { key: '$rc_annual',  product: 'storybloom_premium_annual'  },
  ] }],
}
```

Both products start as `status: 'draft'` and flip to `for_sale` in the launch PR. Play base plans are `monthly` and `annual`, so RevenueCat's Play store identifiers are `storybloom_premium_monthly:monthly` and so on.

**Port deltas from Kivi:**
- Make `cad` optional, or turn prices into `Record<Market, number>`, since we're US only.
- One group instead of two.
- Drop the `kivi_pro` and trainer rules.
- Change the `RC_WEBHOOK_URL` constant to `https://story-bloom.shredstack.net/api/revenuecat/webhook`.
- Store listing copy is built from a new `lib/brand.ts` (name, subtitle, perk list) instead of hand-typed text.

### Files to port (`~/KiviWellnessApp` → `story-bloom`)

| Kivi | StoryBloom | Change |
|------|-----------|--------|
| `src/lib/billing/{store-catalog,store-catalog-schema,store-listing,ids}.ts` | `lib/billing/…` | Catalog above; schema rules minus pro and trainer |
| `scripts/store-sync/*` (+ `__tests__`) | `scripts/store-sync/*` | Constants only (bundle id, webhook URL, markets) |
| `scripts/store-release/*` (+ `__tests__`) | `scripts/store-release/*` | No watch app or Garmin targets. Keystore alias `storybloom-upload`. Team id. |
| `scripts/native-version.ts`, `scripts/lib/native-versions.ts` | same | Single iOS target |
| `store-assets/{app-review,listing,release-notes,review}/` | same | New StoryBloom copy and screenshots |
| `.github/workflows/sync_store_catalog.yml`, `store_catalog_drift.yml`, `release_native.yml`, `promote_play_production.yml` | same | Repo, workflow refs, Xcode version |
| `ci.yml` store-catalog jobs | **new** `.github/workflows/ci.yml` | StoryBloom has no lint/test CI yet. Add `lint`, `tsc --noEmit`, `vitest`, plus the store-catalog plan job. |
| `ExportOptions.plist` | `ios/App/ExportOptions.plist` | `teamID` |

New dev dependencies: `tsx`, `zod`, `jose`, `google-auth-library`. New runtime dependency: `@revenuecat/purchases-capacitor` (Kivi runs `^13.7.0` on Capacitor 8.5; StoryBloom is on 8.4, so bump Capacitor too).

`package.json` scripts, the same names as Kivi:
- `store:sync`, `store:sync:apply`, `store:secrets`
- `store:review`, `store:review-items`, `store:listing`
- `store:release:{plan,android,android:production,ios,ios-listed,ios-prune-dev-certs,secret}`
- `native:version`

Phase 3 added the first two lines, plus `store:release:secret` (the merge workflow reads the write keys from Secret Manager with it) and `typecheck`. The rest are Phase 4.

### How it runs (identical contract to Kivi)

1. **PR touches the catalog:**
   - `ci.yml` runs the catalog unit tests.
   - It runs `store:sync -- --keys read --require all --fail-on blockers --markdown store-plan.md` with the `store-read` environment's read-only keys.
   - It posts a sticky **Store catalog plan** comment with hidden change fingerprints.
2. **Merge to `main`:**
   - `sync_store_catalog.yml` signs in to GCP keylessly (OIDC → Workload Identity → `storybloom-catalog-sync@`) and reads the write keys from Secret Manager.
   - It re-plans live and **refuses any change the PR comment didn't show**.
   - It applies Apple → Google → RevenueCat, then re-reads and fails if drift remains.
   - It runs `store:review-items -- --apply` to stage new products and groups into a draft App Review submission. It **never presses Submit**.
3. **Daily at 14:00 UTC:** `store_catalog_drift.yml` opens or updates a "Store catalog drift" issue. It never reverts anything.
4. **Never destructive.** Nothing is deleted, archived or deactivated. Unknown console objects are reported as `extra`.
5. **Before the keys exist** (runbook steps 5–6): the PR job runs the catalog tests and posts a "not configured" note instead of a plan. The merge and drift jobs skip with a notice. Only *all* unset counts as not configured (see the Phase 3 notes).

**What stays manual** (all in the runbook):
- RevenueCat apps and their store credentials
- The webhook's existence and its Authorization header (`store:secrets` sets the header)
- RevenueCat secret keys
- Paid-apps agreements, tax and banking (already done on the shared accounts; check)
- **The first Play bundle**
- Pressing Submit for Review
- **App Store Server Notifications and Play Real-Time Developer Notifications pointed at RevenueCat.** Kivi never configured these; StoryBloom should.

---

## Native release pipeline (port of Kivi's `release_native.yml`)

**Trigger:** a push to `main` that changes `ios/App/App.xcodeproj/project.pbxproj`, `android/app/build.gradle`, `store-assets/listing/**`, `store-assets/app-review/**` or `lib/brand.ts`, or a manual dispatch (`platform`, `android_track`, `dry_run`).

| Job | What it does |
|-----|--------------|
| `plan` | Validates release notes and listing; asks each store whether this version or build exists |
| `android` | `cap sync android` → keystore from Secret Manager → `bundleRelease` → verify signature and versionCode → upload to Play **alpha** (closed testing) |
| `ios` | `cap sync ios` → prune CI dev certs → `xcodebuild archive -allowProvisioningUpdates` with the **App Store Connect API key (cloud-managed signing; no certificates, profiles or fastlane match)** → `-exportArchive` uploads |
| `testflight` | Waits for the build to process → "What to Test" → prepares the App Store version, attaches the build, writes review notes. Never submits. |
| `listing` / `review-notes` | Diff-only sync of store copy from `store-assets/listing/en-US/*.txt` |
| `report` | Opens a "Store release failed" issue on failure |

**Releasing:**
1. Run `npm run native:version` (bumps both build numbers).
2. Edit `store-assets/release-notes/en-US.txt`, then merge.
3. CI puts the build in TestFlight and Play closed testing.
4. You press Submit for Review in App Store Connect.
5. You run **Promote Android to production** (`promote_play_production.yml`, allowlisted to `sarahdorich`, typed confirmation, staged rollout).

**Day-to-day web changes need none of this.** The shell loads the production site, so the paywall, prices, copy and features ship with a Vercel deploy. A new binary is only needed for native plugin changes: the RevenueCat plugin now, and the Screen Time extensions later.

**Identities:** three separate Google service accounts, each in its own Workload Identity pool, each locked to `shredstack/story-bloom` + `refs/heads/main` + one workflow file:

| Identity | Can do | Secrets it can read |
|----------|--------|---------------------|
| `storybloom-catalog-sync@` | Play: manage store presence, view app | `asc-catalog-private-key`, `revenuecat-config-api-key` |
| `storybloom-store-release@` | Play: view, release to testing tracks, manage testing tracks, manage store presence | `android-upload-keystore`, `android-keystore-password`, `android-key-password`, `asc-release-private-key` |
| `storybloom-play-production@` | Play: view, release to production | none |

Why not GitHub secrets: on GitHub Free, a workflow on any branch can read repository secrets. Kivi's design limits signing and write keys to `main`. **The Kivi identities can't be reused.** The repos live in different GitHub orgs (`Kivi-Wellness` and `shredstack`), and each provider condition pins one `repository_id`. Use a **new GCP project** (`storybloom-release`) so the two apps' keys and IAM stay separate.

**App Store Connect keys** are team-scoped, so the shared Apple team's keys could technically serve both apps. Create **new StoryBloom-named keys** anyway (read, catalog-write as App Manager, release as Admin), so either app's CI can be revoked without breaking the other. Every team key can still touch every app in the team; Apple has no per-app scoping.

---

## Store compliance blockers

| Item | Requirement | Plan |
|------|-------------|------|
| Privacy policy | Apple 5.1.1(i); Play data safety | `/privacy`. Must disclose:<br>• Children's names, ages and appearance details sent to Anthropic and OpenAI<br>• Scavenger photos sent to Anthropic<br>• Read-aloud audio sent to OpenAI Whisper<br>• Worksheet photos sent to Replicate<br>• Purchase data in RevenueCat<br>• Retention, and deletion on request |
| Terms of use | Apple 3.1.2 (auto-renewing subscriptions) | `/terms`. Also set the EULA link in App Store Connect, or use Apple's standard EULA plus a link in the description. |
| Account deletion | Apple 5.1.1(v); Play account-deletion URL | Parent area → Delete account (PIN-gated) plus a web URL for Play |
| Paywall disclosures | 3.1.1 Restore; 3.1.2 price, period, auto-renew wording, Terms and Privacy links | `PaywallSheet` and `SubscriptionTerms` |
| Parental gate | 1.3 / 5.1.4 (kids-directed); Families policy | Gate before the paywall and before outbound links |
| Guideline 4.2 (web wrapper) | Show native value | The review notes list native features:<br>• Camera scavenger hunt<br>• Microphone read-aloud<br>• Haptics<br>• Orientation lock and immersive kid mode<br>• IAP<br>• Offline fallback<br>• Read to Unlock (Screen Time), when it ships |
| First subscriptions | Must be submitted **with an app version**, or the version is rejected under 2.1(b) | `store:review-items` stages both together |
| Demo account | Required | A fresh, **non-comped** account that still has its free stories. Add `scripts/reset-demo-account.ts` to clear its `usage_events`. Review notes also say: "story generation takes 30–90 s". |
| Export compliance | | `ITSAppUsesNonExemptEncryption = false` in Info.plist |
| Age rating / audience | | Apple: 4+, Education. Play: the target audience will include under-13s, so the **Families policy applies**: no non-certified ad or analytics SDKs (we have none; the RevenueCat billing SDK is fine), privacy policy, accurate data safety form, teacher-approved not required. |
| Privacy labels | Apple App Privacy; Play data safety | Linked to the user: contact info (email), user content (stories, photos, audio), purchases. Not used for tracking. |

### Phase 6 implementation notes

Implemented 2026-12-17 on `sd-app-store-phase6-20261217`. All three Phase 6 items are in as code. Each is **off until configured**, so merging changes nothing for families: web checkout needs `NEXT_PUBLIC_RC_WEB_API_KEY` in production, trials need a `freeTrial` in the catalog, and new markets need a catalog entry. The setup is runbook step 12.

| Area | As built |
|------|----------|
| **Decisions taken** | • Web checkout is gated by the env key, not the catalog: no key → the Phase 4 "subscribe in the app" web paywall, unchanged.<br>• `STORE_CATALOG.webBilling: true`, so `store-sync` plans the RevenueCat Billing side now (as `manual` steps until the app exists; manual steps don't fail CI or the drift check).<br>• **No trial ships**: both products have `freeTrial: null`. The mechanism is in place for when you want one.<br>• **Markets stay US-only.** Adding one is a catalog change plus store paperwork (runbook 12.7). |
| Catalog | `lib/billing/store-catalog.ts`: `STORE_TRIALS` (`P3D`, `P1W`, `P2W`, `P1M`: the lengths Apple, Play and RevenueCat Billing all offer), `freeTrial` per sold product (last argument of `sold()`), `webBilling` on the catalog. Schema and tests updated. |
| `store-sync`: RevenueCat Billing (the "4th adapter") | RevenueCat's API v2 can't create RevenueCat Billing products, so it isn't a full console adapter; it extends the RevenueCat one:<br>• Reads the `rc_billing` app (Stripe connected? app name, support email) and each product's `duration`.<br>• `manual` steps: no / several RevenueCat Billing apps, no Stripe account, no support email, and **each web product to create, with every field spelled out** (`webProductToCreate`).<br>• `blocker` when a web product's duration differs from the catalog (it can't be changed); `info` reminder to check a web trial (RevenueCat doesn't report it).<br>• Attaches existing web products to the entitlement and the offering's packages like the store products; missing ones are skipped, never half-attached.<br>• `store:secrets` sets `NEXT_PUBLIC_RC_WEB_API_KEY` (production `rcb_…` key only; `isProductionKey` refuses sandbox `…_sb_` keys), `REVENUECAT_PROJECT_ID`, and `REVENUECAT_SUBSCRIPTIONS_KEY` (from `REVENUECAT_SUBSCRIPTIONS_KEY_PATH`). |
| `store-sync`: free trials | • **Apple**: reads each subscription's introductory offers (`liveIntroOffers` drops ended ones), and creates a `FREE_TRIAL` intro offer per market territory where none runs. Apple runs one intro offer at a time and a running one can't be edited, so a conflicting or unlisted one is a `manual` step, never ended by the sync.<br>• **Play**: reads base-plan offers, creates `free-trial-<length>` (one free phase in every market region, targeted at "never subscribed in this app") and activates it. An edited or superseded offer is a `manual` step; the sync never deactivates.<br>• **Web**: part of the manual create message. |
| Client: web checkout | • `@revenuecat/purchases-js` (lazy-loaded, web only). `lib/revenuecat/web.ts`: configure per signed-in user (the Supabase user id is the app user id, as on native), load the offer, `purchase()` with the parent's email prefilled, customer-portal URL, sign-out.<br>• `BillingProvider`: `canPurchaseHere` (native, or web with the key), `loadOffer`, `webManagementUrl`; purchase dispatches native / web; closing the checkout counts as a cancel, not an error.<br>• `PaywallSheet`: one `PurchaseOffer` for native and web (period cards, trial line, button label from `lib/billing/premiumOffer.ts`), hidden while RevenueCat's checkout is open. Web adds "sales tax is added at checkout" and an "already subscribed in the app?" note. The old app-links `WebOffer` stays for the no-key case.<br>• `SubscriptionTerms`: store wording unchanged; new web wording (sold by `LEGAL_ENTITY`, card charged plus tax, cancel in Parents → Subscription or from a receipt, keep access to period end, processed by Stripe), plus a trial paragraph when there is one.<br>• `SubscriptionSettings`: a web subscriber gets **Manage subscription** (behind the grown-up check) → RevenueCat's customer portal. In the app a web subscription is described in text only, never linked (3.1.1). `paywall.ts`: `managedHere()`, `manageInstructions()`, `storeLabel('rc_billing')`. |
| Client: trials | `getNativePremiumOffer()` replaces `getPremiumPrices()`: reads `introPrice` and, on iOS, `checkTrialOrIntroductoryPriceEligibility`, so a trial is shown only to someone who'll get it (Play decides at purchase; Android shows it when offered). Web reads `freeTrialPhase`. |
| **Account deletion** (we're the seller on the web) | New first step: `lib/revenuecat/webSubscriptions.ts` lists the customer's subscriptions (API v2) and cancels every `rc_billing` one that would renew (period end, no refund). A refused cancel is re-read: fine if it no longer renews. **Any failure deletes nothing** (`web_subscription_cancel_failed`, 502, with copy pointing to Manage subscription). Without `REVENUECAT_SUBSCRIPTIONS_KEY` the `subscriptions` table decides: no renewing `rc_billing` row → deletes as before; one → refuses. `StoreSubscriptionNotice`, Terms and Privacy say web subscriptions are cancelled on deletion. |
| Webhook | Event `store` is lower-cased (`RC_BILLING` → `rc_billing`) so event-only rows match snapshot rows and `managedHere()`. |
| Legal | Terms: a website-purchase section (seller, Stripe, tax, renewal, cancel, trial, refunds, deletion cancels). Privacy: Stripe and RevenueCat receive email, card and billing address for web purchases. **Have both reviewed before turning web checkout on.** |
| Verified locally | `npm test`, `tsc --noEmit`, `npm run lint`.<br>**Not verified:** anything against RevenueCat, Stripe, App Store Connect or Play (no web app or keys exist yet); the paywall in a browser with a real key; the exact `rcb_` key prefix and the v2 customer-subscriptions list endpoint, which come from RevenueCat's docs and examples. Runbook 12.5 is the test plan. |

### Phase 7 implementation notes

Implemented 2026-12-18 on `sd-app-store-phase7-20261218`. The rollout plan stopped at Phase 6. Phase 7 is what the actual setup needed next: App Store Connect is done and the Play Console isn't (decision D10). Before this, the automation assumed both stores. Every catalog plan, merge apply and drift check ran with `--require all` and would fail for want of a Play key. Once the GCP release identity existed, every `release_native.yml` run would also try to build and upload an Android bundle and a Play listing. No migrations. Nothing changes for families except the web paywall: it no longer links to a Google Play listing that doesn't exist.

| Area | As built |
|------|----------|
| **The switch** | `STORE_CATALOG.googlePlay` (`false`), required by the schema. `nativePlatforms(catalog)` (`['ios']` or `['android', 'ios']`) and `GOOGLE_PLAY_OFF` (one wording for every skip) live next to it in `lib/billing/store-catalog.ts`.<br>It's a catalog field, not an env variable, on purpose. Turning Android on is a reviewed PR, and because the file is in the catalog workflows' paths, that PR's Store catalog plan comment shows every Play change before the merge applies it. |
| `store-sync` | `consoleOff(catalog, console)` in `plan.ts`. With Play off:<br>• `observe` skips Google before reading it, even under `--require all`, with no warning ("all" now means every console the catalog sells through). The PR plan says "Google Play — skipped: Google Play is off …", and the expectation fingerprints don't include Play, so the merge apply doesn't either.<br>• `plan()` ignores any observed Google data.<br>• RevenueCat: only the App Store app (and the RevenueCat Billing app) are planned. A Play Store app made early (runbook 3.3) is **dormant**: its products are neither attached nor reported as `extra`, and one `info` step says it's left as it is.<br>• No "add a Play Store app" manual step. |
| Release scripts | `scripts/store-release/platforms.ts`: `selectPlatforms(--platform, catalog)` returns the platforms to act on and the ones that are off, with the reason. It replaces the two copies of `platformsFrom`.<br>• `store:release:plan` reports "Android: skip: Google Play is off …" and outputs `android_enabled`.<br>• `store:listing` validates both listings (so the Play copy stays ready) but writes the App Store only, with a line saying Play was skipped.<br>• `assertGooglePlayOn()` makes `store:release:android` and `store:release:android:production` refuse before any Play call. |
| Workflows | `release_native.yml`: the `android` job never runs (`android_needed` is false), and the `listing` job leaves Android out unless `android_enabled`.<br>`ci.yml`, `sync_store_catalog.yml` and `store_catalog_drift.yml` needed no logic change: their "any `store-read` secret set = configured" check already lets `GOOGLE_PLAY_READ_SA_JSON` stay unset. Their comments now say so. `promote_play_production.yml` is unchanged: it skips while its identity isn't configured, and the script refuses besides. |
| Web paywall | `PLAY_STORE_LISTED` (`false`) in `lib/billing/storeLinks.ts`. `PLAY_STORE_URL` is null until it's true, and `PaywallSheet`'s no-checkout web offer shows only the App Store option. It's separate from `googlePlay` because the link must wait until the app is live on Play production, weeks after the sync and closed testing start. `storeLinks.test.ts` fails if the link is on while `googlePlay` is off. |
| `launch:check` | New repo check **Google Play**:<br>• off and unlinked → pass ("this launch is iOS only")<br>• off but linked → fail<br>• on but unlinked → warn<br>• on and linked → pass |
| Left as is (ready for Android) | Terms, Privacy, the deletion notice and the `[android]` lines of the listing description still describe Google Play purchases. They're conditional ("if you subscribe through Google Play") and right as soon as Android ships. `native:version` keeps bumping both build numbers, so Android's versionCode stays in step. A sideloaded Android build without `NEXT_PUBLIC_RC_ANDROID_API_KEY` already degrades to "can't be bought on this device right now" (`lib/revenuecat/client.ts`). |
| Docs | Runbook: an "iOS-first" table near the top (which sub-steps to do now and which wait), skip notes on steps 7 and 11.4, the new **step 13 "Turning on Android"** checklist (in dependency order: the first manual bundle before the switch, the switch before `store:secrets` can find the `goog_` key, production before the web link), and three troubleshooting rows. `.env.example`: the Play key isn't needed while Play is off. |
| Verified locally | `npm test` (all suites, with new tests for the switch, the planner with Play off, `selectPlatforms`/`assertGooglePlayOn`, the store link and the launch check), `tsc --noEmit`, `npm run lint`. The planner tests now run with `googlePlay: true` by default, so every existing Play assertion still runs.<br>**Not verified:** the workflows on GitHub, and anything against the live consoles. The first catalog PR after runbook step 6 is the real test: its plan comment should show Google Play as skipped. |

---

## Rollout plan

The order matters. **Enforcement can't go `on` on the web before Premium can be bought in the app**, because with D4 the web can't sell it.

| Phase | Ships | Visible to users? | Effort (solo, rough) |
|-------|-------|-------------------|----------------------|
| **1. Lock down AI spend** ✅ Implemented (2026-12-15) | Auth on `generate-story` and `ocr`. `usage_events` with `reserve_usage`/`finish_usage`. Server-side story insert with `requestId` idempotency and recovery. Illustration by id (SSRF fix). Drop `rate_limits`. `BILLING_ENFORCEMENT=off`. Cost telemetry in `meta`. | No | 2–3 days |
| **2. Compliance** ✅ Implemented (2026-12-15) | `/privacy`, `/terms`, account deletion, `Purchases.logOut` hook point | Yes, small | 1–2 days |
| **3. Billing backend + catalog** ✅ Implemented (2026-12-15; [notes](#phase-3-implementation-notes)) | `subscriptions`, `billing_comps`, webhook, `/api/billing/access`, `requireAccess` on all routes, D5 backfill and comps. Port `store-sync`, the catalog, and `ci.yml`. First catalog apply. `BILLING_ENFORCEMENT=shadow`. *The first catalog apply and `shadow` are runbook steps after deploy (steps 8 and 10).* | No | 3–5 days |
| **4. Native release pipeline + paywall UI** ✅ Implemented (2026-12-15; [notes](#phase-4-implementation-notes)) | Port `store-release` and the workflows. RevenueCat plugin. `PaywallSheet`, settings, badges, lock states (visible only under `shadow`/`on`; under `shadow`, in the app only). First TestFlight and Play closed-testing builds. Sandbox test matrix. *The first builds and the sandbox matrix are runbook steps (7 and 10).* | Testers only | 4–6 days + Apple processing |
| **5. Launch** ✅ Code implemented (2026-12-16; [notes](#phase-5-implementation-notes)) | Submit app version + subscriptions → approval → publish iOS, promote Android → flip products to `for_sale` → **`BILLING_ENFORCEMENT=on`**. *Code:* free-tier tombstones, `launch:check`, `billing:report`, the release-notes guard, the 1.0 (2) launch build, the pet-portrait `after()` fix. *The launch itself is runbook step 11.* | Yes | 1 day + review wait |
| **6. Later / optional** ✅ Code implemented (2026-12-17; [notes](#phase-6-implementation-notes)) | Web purchasing with RevenueCat Web Billing (Stripe; we become merchant of record, so Stripe Tax): a 4th adapter in `store-sync`, plus a web branch in `PaywallSheet`. Intro trials. More markets. *Each is off until configured (runbook step 12).* | Web: only once the key is set | 3–5 days |
| **7. iOS-first launch, Android ready** ✅ Implemented (2026-12-18; [notes](#phase-7-implementation-notes)) | One catalog switch (`googlePlay`, D10) that every tool honours: the catalog sync, the release pipeline, the Play commands, `launch:check` and the web paywall's Play link. The runbook gets an iOS-first path and a "Turning on Android" checklist (step 13). | Web paywall: no Google Play link | ½–1 day |

Shadow mode runs from Phase 3 until launch. It answers "how many families would hit the cap?" and "what does a story really cost?" with real numbers before the price is locked in. Prices can still change freely while products are `draft`.

---

## Relationship to Read to Unlock

Notes from reviewing [screen-time-reading-gate.md](screen-time-reading-gate.md) against this plan:

1. **For your own kids it doesn't need any of this.**
   - The development Family Controls entitlement works on development-signed builds installed from Xcode on your kids' iPads.
   - Those builds are tied to the paid team's profile and need a reinstall when it expires (yearly).
   - Comp your family (D5) and the paywall never applies.
   - So the spike (its Phase 2) can start now, in parallel.
2. **CI signing interaction.** Once the Family Controls targets (main app capability + 3 extensions) are in the Xcode project, `release_native.yml`'s archive needs the **distribution** Family Controls entitlement for all four bundle ids. Until Apple approves it, keep the extensions and the capability **out of the Release configuration**, using a separate scheme or build setting. Otherwise every CI release fails at signing. Request the entitlement as soon as Phase 4 creates the bundle ids.
3. **Make it a Premium feature, and fail open on lapse.** When access becomes `locked`, the app calls `ReadingGate.disable()` (clear shields, stop monitoring). The shield extension also stops shielding if the App Group `state.json` says the gate is disabled. A lapsed payment should never lock a child out of YouTube Kids. That's the same "fail open" principle the proposal already argues for.
4. **App Review leverage.** Read to Unlock is the strongest answer to Guideline 4.2. If the first submission is rejected as a web wrapper, shipping Read to Unlock (even in its simplest form) is the plan B.
5. **Reading minutes for locked accounts.** A lapsed account can still re-read Library stories. Decide whether those minutes count toward unlocking. Simplest: Read to Unlock is off whenever access is `locked`, so the question never comes up.

---

## Testing

- [ ] Unit (Vitest):
  - `access.ts` state machine (trial → locked → premium → lapsed; comp; fair-use caps; enforcement modes)
  - The catalog schema
  - `store-sync` `plan()`
  - Webhook snapshot → row mapping, including CANCELLATION staying active until `expires_date`
- [ ] SQL: `reserve_usage` under concurrency. Fire 5 parallel calls from a trial user with 2 used; exactly 1 succeeds. A repeated `request_id` returns the same row.
- [ ] Route: `generate-story` without auth → 401; locked → 402; with a lost connection, the recovery endpoint returns the story.
- [ ] Sandbox matrix (iOS + Android):
  - Buy monthly, buy annual, upgrade monthly→annual, cancel (stays Premium until expiry), expire, restore on a second device
  - Sign out → sign in as another parent (no inherited Premium)
  - Bought on iOS → Premium on web and Android
- [ ] Shadow mode in production for at least 1 week before `on`: compare the "would block" logs and the per-story cost from `usage_events.meta` against this doc.
- [ ] `release_native.yml` `dry_run` passes before the first real release.
- [ ] iOS-first (Phase 7): the first catalog PR's plan comment shows Google Play as skipped, the release plan says "Android: skip", and `launch:check` says "Google Play: off".
- [ ] When Android turns on (runbook 13): the `googlePlay: true` PR's plan shows the Play subscriptions and RevenueCat's Play products, and the sandbox matrix runs on an Android tablet.

---

## Sources

- KiviWellnessApp:
  - Runbooks: `docs/runbooks/paywalls-go-live.md`, `docs/runbooks/store-release.md`
  - Code: `scripts/store-sync/`, `scripts/store-release/`, `src/lib/billing/`, `src/lib/revenuecat/`, `src/app/api/revenuecat/webhook/route.ts`
- Claude pricing: Anthropic model table (Sonnet 4.6 $3/$15, Sonnet 5.5 $2/$10, Haiku 4.5 $1/$5, Haiku 5.5 $0.10/$0.50 per MTok)
- [OpenAI API pricing](https://developers.openai.com/api/docs/pricing): whisper-1 $0.006/min, tts-1 $15/1M chars, gpt-image-2 $30/MTok image output. gpt-image-1 isn't listed anymore.
- [RevenueCat pricing](https://www.revenuecat.com/pricing): free to $2.5k monthly tracked revenue, then 1%
- Comparable app pricing: [Epic vs Reading Eggs comparison](https://pastory.app/articles/epic-vs-reading-eggs/), [Reading Eggs pricing](https://readingeggs.com/pricing/), [Reading Eggs cost 2026](https://brighterly.com/blog/reading-eggs-cost)
- [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/): 2.1(b), 3.1.1, 3.1.2, 3.1.3(b), 4.2, 5.1.1, 1.3
