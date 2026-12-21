# Runbook: one-time setup for the App Store / Play launch, subscriptions and store CI

This covers the manual steps the automation can't do: business accounts, keys, identities and first uploads. After these, products, prices, listings and builds are driven from code (see [the spec](../proposals/app-store-launch-and-subscriptions.md)). It's adapted from KiviWellness's `docs/runbooks/paywalls-go-live.md` and `docs/runbooks/store-release.md`, which have more background on any step.

**Facts this runbook assumes:**

| Thing | Value |
|-------|-------|
| Bundle id / package name | `com.shredstack.storybloom` (permanent) |
| GitHub repo | `shredstack/story-bloom`, repo id **`1117128974`**. **Public**, org on GitHub Free. |
| Apple Developer / App Store Connect | Same team as KiviWellness (`VWU4D8FPH8`). Check this in step 1. |
| Google Play Console | Same developer account as KiviWellness. **Not set up for StoryBloom yet**: the launch is iOS-first ([below](#ios-first-what-to-do-now-what-waits-for-android-spec-phase-7)). |
| RevenueCat | **New** account / project for StoryBloom |
| Google Cloud project (CI keys) | **New**: `storybloom-release` (the Kivi identities are pinned to the Kivi repo and can't be reused) |
| Entitlement / offering | `storybloom_premium` |
| Products | `storybloom_premium_monthly`, `storybloom_premium_annual` |
| Webhook | `https://story-bloom.shredstack.net/api/revenuecat/webhook` |
| Local key folder | `~/.storybloom/keys/` (outside the repo, never committed) |

**This repo is public.** Never commit a key, `.env*`, the demo account password, or a keystore. Never paste one into a PR, an issue or a chat. Public repos also get free GitHub Actions minutes, macOS runners included.

Steps 1–3 take calendar days (agreements, Google's permission lag, Apple processing), so start them early. Each step lists what it unblocks.

**Already shipped (spec Phase 3):** the billing backend, the webhook route, the store catalog and the catalog CI. Do the section below right after that deploy; it needs none of the store setup.

---

## iOS-first: what to do now, what waits for Android (spec Phase 7)

StoryBloom launches on the **App Store (iPhone and iPad) and the website only**. Google Play stays off until you're ready, through one switch: `googlePlay: false` in `lib/billing/store-catalog.ts`. While it's off:
- The catalog sync (PR plans, the merge apply, the daily drift check) neither reads nor writes Google Play, even with `--require all`. So no Play key is needed.
- `release_native.yml` builds no Android bundle and writes no Play listing. Its plan says "Android: skip: Google Play is off". `store:release:android` and the Play production promotion refuse to run.
- The web paywall links to the App Store only (`PLAY_STORE_LISTED = false` in `lib/billing/storeLinks.ts`).
- `launch:check` reports "Google Play: off: this launch is iOS only".

All the Android code, the Play adapters and the Android release jobs stay in the repo and keep their tests. Turning Android on is [step 13](#13-turning-on-android-when-youre-ready).

**Which steps to do now:**

| Step | iOS-first launch | Waits for Android (step 13) |
|------|------------------|-----------------------------|
| 1. Business | Apple | Google |
| 2. App records | Apple | Google Play |
| 3. RevenueCat | 3.1, 3.2 (App Store app), 3.4, 3.5, 3.6 | 3.3 (Play Store app, `revenuecat-play@`, RTDN) |
| 4. App Store Connect keys | All | |
| 5. Google Cloud | 5.1 (Secret Manager holds the Apple and RevenueCat keys too); 5.2 for `storybloom-catalog-sync` and `storybloom-store-release` only; 5.4 `asc-release-private-key`, `asc-catalog-private-key`, `revenuecat-config-api-key` | 5.2 `storybloom-play-production`; 5.3 the upload keystore; 5.4 the three `android-*` secrets; 5.5 all of it, including `storybloom-play-read@` |
| 6. GitHub | Everything except the Play rows below | `GOOGLE_PLAY_READ_SA_JSON`, `GCP_PLAY_PRODUCTION_WORKLOAD_IDENTITY_PROVIDER`, `GCP_PLAY_PRODUCTION_SERVICE_ACCOUNT` |
| 7. First Android upload | Skip | All |
| 8. Vercel variables | All. `store:secrets` leaves `NEXT_PUBLIC_RC_ANDROID_API_KEY` unset ("no value"), which is right. | `NEXT_PUBLIC_RC_ANDROID_API_KEY` |
| 9. Demo account and assets | App Store Connect, iPhone and iPad screenshots | Play "App access", Play screenshots |
| 10. First runs | 10.1–10.5 on an iPad (the dry run's Android job is skipped) | 10.5 on an Android tablet, 10.6 |
| 11. Launch | All except 11.4 | 11.4 (Play promotion) |

Leaving `GOOGLE_PLAY_READ_SA_JSON` unset is fine. The catalog workflows count the `store-read` environment as configured as soon as any of its secrets is set, and with Play off the sync never asks for the Play key.

**Android-only families** can't subscribe at launch unless web checkout is on ([step 12](#12-web-checkout-free-trials-and-more-markets-phase-6-after-launch-optional)): the web paywall sends them to the App Store. That's the main reason to turn on web checkout before Android, if those families matter to you.

---

## After the Phase 3 deploy (no store setup needed)

**Unblocks:** shadow-mode data on real usage, and a family that's never paywalled.

The Phase 3 PR's merge applies four migrations to production automatically (`deploy_database_migrations.yml`): the `subscriptions` and `billing_comps` tables, the Premium check in `reserve_usage`, the D5 backfill and the `stories` insert-policy drop. Vercel deploys the app from the same merge.

1. [ ] **Check the deploy**: the migrations workflow succeeded, and `https://story-bloom.shredstack.net/api/billing/access` returns 401 signed out (not 404).
2. [ ] **Comp your family** (D5). Do it now rather than at launch, so shadow mode doesn't log them as "would block". With the script (dry run first; `--apply` makes you type the project's host):
   ```bash
   npx tsx scripts/comp-account.ts --env-file <prod env file> --email <their sign-in email>             # shows what it would do
   npx tsx scripts/comp-account.ts --env-file <prod env file> --email <their sign-in email> --apply
   npx tsx scripts/comp-account.ts --env-file <prod env file> --list                                     # check
   ```
   `<prod env file>` is a file outside the repo holding production's `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (for example `~/.storybloom/keys/prod.env`, `chmod 600`). The script reads only that file. **Not `.env.local`**, which points at a local stack. `--reason` defaults to `family`; `--expires YYYY-MM-DD` makes a comp end; `--remove` takes one away. Or in the Supabase SQL editor on production:
   ```sql
   insert into billing_comps (user_id, reason) values ('<uuid>', 'family')
     on conflict (user_id) do update set reason = excluded.reason, expires_at = null;
   delete from billing_comps where user_id = '<uuid>';   -- to remove
   ```
   Never put a user id or email in a migration or commit: the repo is public.
3. [ ] **Set `BILLING_ENFORCEMENT=shadow`** in Vercel → Settings → Environment Variables → Production, then redeploy. Only after step 1: the code is safe either way, but shadow before the deploy logs nothing useful. Shadow never blocks; it logs `[billing:shadow] would block` (user id, feature, reason) and records `would_block` in `usage_events.meta`.
4. [ ] **Leave `REVENUECAT_WEBHOOK_SECRET` and `REVENUECAT_SECRET_KEY` unset for now.** With no secret the webhook answers 403 to everything, which is right while no RevenueCat webhook exists. Step 8 sets both.

**What the new workflows do until steps 4–6 are done** (nothing fails because of it):
- `CI` runs lint, the TypeScript check and the tests on every PR. On a PR that touches the catalog, the store-catalog job runs the catalog tests, then posts a **"not configured"** note instead of a plan.
- `Sync Store Catalog`, on a merge that touches the catalog, and `Store Catalog Drift`, daily, both **skip with a notice** in the run summary. No issue is opened.
- Only *all* of a workflow's variables or secrets missing counts as "not configured". Half-done setup fails loudly (and the merge job opens a "Store catalog sync failed" issue), so finish step 6 in one go.
- The first run of the store-catalog job may create an empty `store-read` environment (GitHub creates a referenced environment if it doesn't exist). Step 6 fills it.

---

## 0. Before you start (once per machine)

- [ ] Install the tools:
  ```bash
  brew install --cask gcloud-cli
  brew install gh
  ```
  Open a new terminal tab afterwards.
- [ ] Sign in to GitHub: `gh auth login`, as an account with admin access to `shredstack/story-bloom`.
- [ ] Create the key folder: `mkdir -p ~/.storybloom/keys && chmod 700 ~/.storybloom/keys`
- [ ] Have Xcode (the version `release_native.yml` pins) and Android Studio installed. You'll do one manual upload per store.

---

## 1. Business prerequisites (check; days if anything is missing)

**Unblocks:** products loading at all, even in sandbox.

**Seller name (spec D9, decided).** The App Store and Play listings show the *developer account's* legal name as the seller: **Sarah Dorich** (individual account), which is `LEGAL_ENTITY` in `lib/legal.ts`. If that ever changes (e.g. to an LLC), change it there and in both consoles before submitting. Moving an app between accounts later is painful.

**Apple** (App Store Connect → Business):
- [x] **Paid Apps agreement** is *Active* (checked Dec 16, 2026).
- [ ] Tax forms and banking are *Active*. These are shared with Kivi, so they should already be done.
- [ ] **App Store Small Business Program**: confirm enrolled (15% commission). Enrollment is per account.

**Google** (Play Console):
- [ ] A **payments profile** is linked (Setup → Payments profile).
- [ ] Tax info is complete.
- [ ] Note the account type and creation date. A **personal** developer account created after Nov 2023 must run a **closed test with 12+ testers for 14 days** before it can apply for production. If that applies, start recruiting testers now; it's the longest lead time in this runbook.

---

## 2. Create the app records

**Unblocks:** everything else.

### Apple

1. [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/identifiers/list) → Identifiers → **+** → App IDs → App.
   - Bundle ID **explicit** `com.shredstack.storybloom`, description "StoryBloom".
   - Capabilities: **In-App Purchase** (on by default). Don't add Family Controls yet ([Read to Unlock](../proposals/screen-time-reading-gate.md) is separate).
2. App Store Connect → Apps → **+** → New App.
   - Platform iOS, name **StoryBloom**. If the name is taken, use something like "StoryBloom: Kids Reading". Name and subtitle come from `lib/brand.ts` afterwards.
   - Language English (U.S.), bundle id from step 1, SKU `storybloom-ios`, user access Full.
3. App Information:
   - Primary category **Education**, secondary **Books**. Don't opt into the Kids Category (spec D8).
   - Name and subtitle: type them to match `lib/brand.ts` (`productName`, `tagline`). `npm run store:listing` overwrites them from there afterwards, so change them in code, not in the console.
   - License agreement: keep Apple's standard EULA. The description links the Terms of Use (Guideline 3.1.2).
   - Fill in the **age rating** questionnaire; it should come out 4+. Leave **Made for Kids** off (that's the Kids Category, and it's what asks for a 5-and-under / 6–8 / 9–11 band). Answer from what the app does: parental controls **Yes** (Parent PIN or grown-up math gate), age assurance **No**, and no unrestricted web access, user-generated content shared between users, chat, ads, location or mature content.
   - **Age Suitability URL**: `https://story-bloom.shredstack.net/ages` (`app/(legal)/ages/page.tsx`). Keep that page true of the app when features change.
   - Content rights: "does not contain third-party content".
4. App Privacy:
   - Privacy policy URL `https://story-bloom.shredstack.net/privacy`. The page ships in spec Phase 2; it must be live before you submit.
   - Before submitting, fill in every `[BRACKETED]` placeholder in `lib/legal.ts` (legal entity, contact email, mailing address, effective date, governing law) and get the privacy policy and terms reviewed. The pages show a "Draft" banner until the placeholders are filled.
   - Answer the data types as listed in the spec's [Store compliance](../proposals/app-store-launch-and-subscriptions.md#store-compliance-blockers) table.
5. Xcode, one time, committed in a PR:
   - Open `ios/App/App.xcodeproj` (the app uses Swift Package Manager, so there's no `.xcworkspace`) → target App → Signing & Capabilities → **Automatically manage signing**, Team = the shared team.
   - This writes `DEVELOPMENT_TEAM` into `project.pbxproj`; CI's cloud-managed signing needs it. It should match `teamID` in `ios/App/ExportOptions.plist`.
   - Merging a `project.pbxproj` change starts `release_native.yml`. Before step 6 its build jobs skip cleanly. After step 6 that merge is a real release, so merge this one before step 6.
   - Check that `ITSAppUsesNonExemptEncryption` = `NO` is in `Info.plist` (the Phase 4 PR added it).
6. Sandbox testers (Users and Access → Sandbox): the existing Kivi testers work for StoryBloom too. Their storefront must be **United States**.
7. Copy the app's **Apple ID** (App Store Connect → App Information → General) into `APP_STORE_ID` in `lib/billing/storeLinks.ts`, in a small PR. Until then the web paywall tells parents to search the App Store for StoryBloom instead of linking to it.

### Google Play

1. Play Console → **Create app**.
   - Name StoryBloom, default language en-US, App, **Free** (subscriptions are in-app; "Free" is correct), and accept the declarations.
2. **App content**:
   - Privacy policy URL.
   - **App access**: provide the demo account (see step 9).
   - **Ads**: No.
   - **Target audience and content**: include the real ages (3–12 and parents). This puts the app under the **Families policy**; answer its questions honestly.
   - **Data safety**: matches the privacy policy.
   - **Account deletion URL**: `https://story-bloom.shredstack.net/account/delete` (spec Phase 2).
   - Content rating questionnaire.
3. Setup → **App integrity → Play App Signing**: use Google-generated app signing key (the default). We only hold the **upload** key (step 6).

---

## 3. RevenueCat project

**Unblocks:** the catalog sync's RevenueCat half, the SDK keys, and the webhook.

1. Create the account / project **StoryBloom**. Note the project id: the `proj…` part of the dashboard URL.
2. Project settings → Apps → **+ App Store app**.
   - Bundle id `com.shredstack.storybloom`.
   - **App-Specific Shared Secret**: App Store Connect → the StoryBloom app → App Information → App-Specific Shared Secret → Manage → Generate.
   - **In-App Purchase key**: App Store Connect → Users and Access → Integrations → **In-App Purchase** → +. Name "RevenueCat StoryBloom". Download the `.p8` into `~/.storybloom/keys/` and upload it to RevenueCat.
   - **App Store Connect API key** for RevenueCat: Integrations → Team Keys → + "RevenueCat StoryBloom", role **App Manager**. Upload it, with its issuer id.
   - **App Store Server Notifications** (Kivi never set this up): RevenueCat shows a URL in the app's settings. Paste it into App Store Connect → the app → App Information → App Store Server Notifications → **Production and Sandbox** URLs, **Version 2**. Renewals and refunds then reach RevenueCat in seconds, not on the next app open.
3. Project settings → Apps → **+ Play Store app**.
   - Package `com.shredstack.storybloom`.
   - Service account JSON: GCP project `storybloom-release` (create it in step 5.1 first if needed) → IAM → Service Accounts → create `revenuecat-play@` → Keys → JSON. Then Play Console → **Users and permissions → Invite** that email → app StoryBloom → *View app information*, *View financial data*, *Manage orders and subscriptions*. Upload the JSON to RevenueCat. Google can take up to a day to honor new permissions.
   - **Real-time developer notifications**: in the Play app's settings, use RevenueCat's "Connect to Google" flow to create the Pub/Sub topic. Paste the topic into Play Console → Monetization setup → Real-time developer notifications. Send a test notification.
4. Each app's settings → **Sandbox testing access: anybody**. Apple's reviewer buys in sandbox with an account you don't control.
5. API keys:
   - Public SDK keys `appl_…` and `goog_…`. `store:secrets` reads these itself in step 8.
   - **+ New secret API key**, **v2**, Project Configuration **Read & Write**. Save it as `REVENUECAT_CONFIG_API_KEY` in `.env.local`. This is the catalog write key.
   - **+ New secret API key**, **v2**, Project Configuration **Read only** → `REVENUECAT_READ_API_KEY`. This is the PR plan and drift key.
   - The **v1 secret key** (`sk_…`, there's no API to create one) → save to `~/.storybloom/keys/revenuecat-sk.txt`. This becomes `REVENUECAT_SECRET_KEY` for the webhook's subscriber snapshots. **Set it in production; Kivi didn't** (see the spec).
6. Integrations → **Webhooks → + Add**.
   - URL `https://story-bloom.shredstack.net/api/revenuecat/webhook`, environment **both**, all events, all apps.
   - Leave Authorization blank: `store:secrets` sets it in step 8.
   - Create exactly one webhook. The sync reports duplicates.

---

## 4. App Store Connect keys for the sync and CI

**Unblocks:** catalog sync (Apple half) and the iOS release job.

App Store Connect → Users and Access → Integrations → **Team Keys → +**. Apple shows each `.p8` only once; save them to `~/.storybloom/keys/`. The **Issuer ID** is at the top of the page.

| Key name | Role | Used for | Goes to |
|----------|------|----------|---------|
| `StoryBloom catalog` | **App Manager** | `store:sync:apply` and the merge job | `.env.local` `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY_PATH`; Secret Manager `asc-catalog-private-key` |
| `StoryBloom read` | **Developer**; if it can't read pricing, try **Marketing** | PR plans and the daily drift check | GitHub env `store-read` |
| `StoryBloom release` | **Admin**. Cloud-managed distribution signing needs Admin, or a role with "Access to Cloud Managed Distribution Certificate". | `release_native.yml` | `.env.local` `ASC_RELEASE_*`; Secret Manager `asc-release-private-key` |

Team keys can reach **every** app in the team, Kivi included. Separate StoryBloom keys mean you can revoke one app's CI without breaking the other.

**Test the read key's role:**
1. Put it in `.env.local` as `ASC_READ_KEY_ID`, `ASC_READ_ISSUER_ID`, `ASC_READ_PRIVATE_KEY_PATH`.
2. Run `npm run store:sync -- --only apple --keys read`.
3. If it prints the same plan as the write key, it works.
4. If it says "couldn't read" for every role, follow Kivi's fallback: `--require google,revenuecat` in `ci.yml` and `store_catalog_drift.yml`, and apply Apple changes by hand.

---

## 5. Google Cloud: keyless CI identities and Secret Manager

**Unblocks:** the merge-time catalog apply, Android signing in CI, and Play production promotion.

Why: on GitHub Free, any branch's workflow can read repository secrets. Write and signing keys therefore live in Secret Manager, and Google hands them only to a GitHub OIDC token for **this repo + `main` + one specific workflow file**.

### 5.1 Project and APIs

```bash
gcloud auth login
gcloud projects create storybloom-release --name="StoryBloom release"
# Link billing (Secret Manager needs it; usage stays in the free tier):
#   console.cloud.google.com/billing/linkedaccount?project=storybloom-release
#   and add a $5 budget alert under Billing → Budgets & alerts.
gcloud config set project storybloom-release
gcloud billing projects describe storybloom-release   # must say billingEnabled: true
PROJECT_NUMBER=$(gcloud projects describe storybloom-release --format='value(projectNumber)')
REPO_ID=1117128974
gcloud services enable iamcredentials.googleapis.com sts.googleapis.com secretmanager.googleapis.com androidpublisher.googleapis.com
```

`gcloud` commands from here on assume `PROJECT_NUMBER` and `REPO_ID` are set in the same terminal. Re-run the last three lines of 5.1 if you open a new one.

### 5.2 The three identities

Each gets its **own pool**. The binding trusts every provider in a pool, so one pool per identity keeps a release token from ever acting as the catalog or production account.

```bash
MAP='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref,attribute.workflow_ref=assertion.workflow_ref'

make_identity () {   # $1=service account name  $2=pool  $3=provider  $4=workflow file
  gcloud iam service-accounts create "$1" --display-name="$1 (GitHub Actions)"
  gcloud iam workload-identity-pools create "$2" --location=global --display-name="GitHub Actions: $2"
  gcloud iam workload-identity-pools providers create-oidc "$3" \
    --location=global --workload-identity-pool="$2" \
    --issuer-uri=https://token.actions.githubusercontent.com \
    --attribute-mapping="$MAP" \
    --attribute-condition="assertion.repository_id == '$REPO_ID' && assertion.ref == 'refs/heads/main' && assertion.workflow_ref == 'shredstack/story-bloom/.github/workflows/$4@refs/heads/main'"
  gcloud iam service-accounts add-iam-policy-binding "$1@storybloom-release.iam.gserviceaccount.com" \
    --role=roles/iam.workloadIdentityUser \
    --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$2/attribute.repository_id/$REPO_ID"
}

make_identity storybloom-catalog-sync      github-catalog         storybloom-catalog         sync_store_catalog.yml
make_identity storybloom-store-release     github-release         storybloom-release         release_native.yml
make_identity storybloom-play-production   github-play-production storybloom-play-production promote_play_production.yml
```

If you later rename a workflow file, the repo or the org, update that provider's `workflow_ref` with `gcloud iam workload-identity-pools providers update-oidc …`. The repo id doesn't change on rename.

### 5.3 Android upload keystore (new, StoryBloom-only)

```bash
keytool -genkeypair -v -keystore ~/.storybloom/keys/storybloom-upload.jks \
  -alias storybloom-upload -keyalg RSA -keysize 4096 -validity 10000
```

Pick strong passwords **without a backslash (`\`)**: Java's `Properties` format treats `\` as an escape, so Gradle would read a different password from the one `keytool` stored, and signing fails with an unhelpful error. Any other character is fine. Write `android/keystore.properties` (it's git-ignored; check with `git check-ignore android/keystore.properties` before saving):

```properties
storeFile=/Users/sarahdorich/.storybloom/keys/storybloom-upload.jks
storePassword=…
keyAlias=storybloom-upload
keyPassword=…
```

**Back up the `.jks` and both passwords in your password manager.** With Play App Signing a lost upload key can be reset, but only through a support request that takes days.

### 5.4 Secrets

The values are read from files so they never pass through shell history.

```bash
SA_CATALOG=storybloom-catalog-sync@storybloom-release.iam.gserviceaccount.com
SA_RELEASE=storybloom-store-release@storybloom-release.iam.gserviceaccount.com

# release identity
gcloud secrets create android-upload-keystore --data-file="$HOME/.storybloom/keys/storybloom-upload.jks"
grep '^storePassword=' android/keystore.properties | cut -d= -f2- | tr -d '\n' | gcloud secrets create android-keystore-password --data-file=-
grep '^keyPassword='   android/keystore.properties | cut -d= -f2- | tr -d '\n' | gcloud secrets create android-key-password --data-file=-
source <(grep '^ASC_RELEASE_PRIVATE_KEY_PATH=' .env.local)
gcloud secrets create asc-release-private-key --data-file="${ASC_RELEASE_PRIVATE_KEY_PATH/#\~/$HOME}"
for s in android-upload-keystore android-keystore-password android-key-password asc-release-private-key; do
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$SA_RELEASE" --role=roles/secretmanager.secretAccessor
done

# catalog identity
source <(grep '^ASC_PRIVATE_KEY_PATH=' .env.local)
gcloud secrets create asc-catalog-private-key --data-file="${ASC_PRIVATE_KEY_PATH/#\~/$HOME}"
grep '^REVENUECAT_CONFIG_API_KEY=' .env.local | cut -d= -f2- | tr -d '\n' | gcloud secrets create revenuecat-config-api-key --data-file=-
for s in asc-catalog-private-key revenuecat-config-api-key; do
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$SA_CATALOG" --role=roles/secretmanager.secretAccessor
done
# The play-production identity gets NO secrets.
```

**Rotate** with `gcloud secrets versions add <name> --data-file=<file>`. **Cut off CI** with `gcloud iam service-accounts disable <sa-email>`.

### 5.5 Play permissions for the three identities

Play Console → **Users and permissions → Invite new users** → each email → **App permissions → StoryBloom**, ticking *only*:

| Service account | Permissions |
|-----------------|-------------|
| `storybloom-catalog-sync@` | View app information; Manage store presence |
| `storybloom-store-release@` | View app information; Release apps to testing tracks; Manage testing tracks and edit tester lists; Manage store presence |
| `storybloom-play-production@` | View app information; Release to production, exclude devices, and use Play App Signing |

Check that the first two **don't** have production release rights.

**JSON keys.** CI signs in to all three accounts without a key. You need two key files for local runs:

- **`storybloom-catalog-sync@`: one JSON key** (IAM → Service Accounts → Keys → Add key → JSON), saved to `~/.storybloom/keys/` with `GOOGLE_PLAY_SA_PATH` in `.env.local` pointing at it. Kivi does the same. It lets you run `npm run store:sync:apply` from your laptop before the CI path works. Delete the key once CI applies cleanly, if you prefer.
- **A fourth, read-only account `storybloom-play-read@`**, with *View app information* only. Its JSON is the GitHub secret `GOOGLE_PLAY_READ_SA_JSON` in step 6.

**Never** create keys for `storybloom-store-release@` or `storybloom-play-production@`. Their workflows are the only way to release, and a key file would be a second way.

---

## 6. GitHub configuration

**Unblocks:** PR plans, the drift check, the workflows.

```bash
cd ~/story-bloom

# Environment for read-only keys (PRs need it, so no branch rule):
gh api -X PUT repos/shredstack/story-bloom/environments/store-read

gh secret set ASC_READ_KEY_ID       --env store-read --body "<read key id>"
gh secret set ASC_READ_ISSUER_ID    --env store-read --body "<issuer id>"
gh secret set ASC_READ_PRIVATE_KEY  --env store-read < ~/.storybloom/keys/AuthKey_<READKEYID>.p8
gh secret set GOOGLE_PLAY_READ_SA_JSON --env store-read < ~/.storybloom/keys/storybloom-play-read.json
gh secret set REVENUECAT_READ_API_KEY  --env store-read --body "<v2 read-only key>"
gh secret set REVENUECAT_PROJECT_ID    --env store-read --body "<proj…>"

# Ids for the keyless jobs (repository variables; not secret):
gh variable set GCP_PROJECT_ID --body storybloom-release
gh variable set GCP_CATALOG_WORKLOAD_IDENTITY_PROVIDER         --body "projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github-catalog/providers/storybloom-catalog"
gh variable set GCP_CATALOG_SERVICE_ACCOUNT                    --body "storybloom-catalog-sync@storybloom-release.iam.gserviceaccount.com"
gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER                 --body "projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github-release/providers/storybloom-release"
gh variable set GCP_RELEASE_SERVICE_ACCOUNT                    --body "storybloom-store-release@storybloom-release.iam.gserviceaccount.com"
gh variable set GCP_PLAY_PRODUCTION_WORKLOAD_IDENTITY_PROVIDER --body "projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github-play-production/providers/storybloom-play-production"
gh variable set GCP_PLAY_PRODUCTION_SERVICE_ACCOUNT            --body "storybloom-play-production@storybloom-release.iam.gserviceaccount.com"
for v in ASC_KEY_ID ASC_ISSUER_ID ASC_RELEASE_KEY_ID ASC_RELEASE_ISSUER_ID REVENUECAT_PROJECT_ID; do
  gh variable set "$v" --body "$(grep "^$v=" .env.local | cut -d= -f2- | tr -d '"')"
done

# The demo account's sign-in name (step 9). A secret, not a variable, so the
# public Actions logs mask it. Never the password.
gh secret set APP_REVIEW_DEMO_ACCOUNT --body "$(grep '^APP_REVIEW_DEMO_ACCOUNT=' .env.local | cut -d= -f2- | tr -d '"')"
```

On a public repo, workflows triggered from **forks** never receive secrets. That's why `store-read` has no branch rule and is still safe. Only branches pushed to this repo get the read keys. (`ci.yml` doesn't run the store-catalog job for fork PRs at all.)

**Set them all in one sitting.** The three catalog workflows treat "every secret/variable missing" as not configured and skip. Once any is set, a missing one is a failure. The catalog workflows need:

| Where | Name | Used by |
|-------|------|---------|
| Environment `store-read`, secrets | `ASC_READ_KEY_ID`, `ASC_READ_ISSUER_ID`, `ASC_READ_PRIVATE_KEY`, `GOOGLE_PLAY_READ_SA_JSON`, `REVENUECAT_READ_API_KEY`, `REVENUECAT_PROJECT_ID` | `ci.yml` store-catalog plan, `store_catalog_drift.yml` |
| Repository variables | `GCP_PROJECT_ID`, `GCP_CATALOG_WORKLOAD_IDENTITY_PROVIDER`, `GCP_CATALOG_SERVICE_ACCOUNT`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `REVENUECAT_PROJECT_ID` | `sync_store_catalog.yml` |
| Repository variables (Phase 4) | `GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_RELEASE_SERVICE_ACCOUNT`, `GCP_PLAY_PRODUCTION_*`, `ASC_RELEASE_KEY_ID`, `ASC_RELEASE_ISSUER_ID` | `release_native.yml` (its build jobs skip until these exist), `promote_play_production.yml` |
| Repository secret (Phase 4) | `APP_REVIEW_DEMO_ACCOUNT` | `release_native.yml` `testflight` and `review-notes`. Without it they skip the App Review sign-in details with a warning. |

**Before the drift check can open its "Store catalog drift" issue**, check that Settings → Actions → General → Workflow permissions allows issues to be created (the workflow requests `issues: write`).

---

## 7. First Android upload (manual, once)

**iOS-first: skip this until [step 13](#13-turning-on-android-when-youre-ready).**

**Unblocks:** creating Play subscriptions (Google refuses until a bundle containing the billing library exists) and API uploads.

The Play Developer API can't upload a brand-new app's first bundle, and the bundle has to include the RevenueCat plugin. Do this after the spec's Phase 4 PR (which adds `@revenuecat/purchases-capacitor`) is merged. It needs `android/keystore.properties` from step 5.3:

```bash
npm ci && ./scripts/build-mobile.sh android   # writes the git-ignored offline page, then cap sync
cd android && ./gradlew :app:signingReport | grep -A3 "Variant: release"   # must show Config: release
./gradlew :app:bundleRelease && cd ..
```

Then in Play Console → Testing → **Internal testing** → Create release:
1. Upload `android/app/build/outputs/bundle/release/app-release.aab`.
2. Add yourself as a tester and roll it out.
3. Add **license testers** (Settings → License testing) so sandbox purchases are free.

From now on, `release_native.yml` uploads to the closed (`alpha`) track. If step 1 flagged the 12-testers rule, set up that closed test now.

---

## 8. Production environment variables (Vercel)

**Unblocks:** the webhook, the native SDK, and billing enforcement.

Run Kivi's `store:secrets` port **locally**:
1. Create a Vercel token (Account → Tokens, scoped to the team, with an expiry). Save it to `~/.storybloom/keys/vercel-token.txt`.
2. Set `VERCEL_TOKEN_PATH`, `VERCEL_PROJECT_ID` (and `VERCEL_TEAM_ID`), and `REVENUECAT_SECRET_KEY_PATH=~/.storybloom/keys/revenuecat-sk.txt` in `.env.local`. **Never put the token itself in `.env.local`.**
3. Run:
   ```bash
   npm run store:secrets              # read-only plan
   npm run store:secrets -- --apply   # writes the vars, redeploys, probes the webhook, then sets RevenueCat's Authorization header
   ```
   The probe posts a body the webhook can't parse and expects **400** (the secret matched). A 403 means production doesn't have the new secret yet.

It sets:

| Variable | Value |
|----------|-------|
| `NEXT_PUBLIC_RC_IOS_API_KEY` | `appl_…` (public) |
| `NEXT_PUBLIC_RC_ANDROID_API_KEY` | `goog_…` (public) |
| `REVENUECAT_WEBHOOK_SECRET` | Generated (sensitive, production only) |
| `REVENUECAT_SECRET_KEY` | `sk_…` (sensitive, production only) |

Set this one **by hand** (Vercel → Settings → Environment Variables → Production), then redeploy:

| Variable | Value | When |
|----------|-------|------|
| `BILLING_ENFORCEMENT` | `off`, then `shadow`, then `on` | `shadow` right after the Phase 3 deploy ([above](#after-the-phase-3-deploy-no-store-setup-needed)); **`on` only in step 11** |

Delete the Vercel token when you're done.

---

## 9. Demo account and review assets

**Unblocks:** App Review and Play "App access".

- [ ] Create a fresh StoryBloom account, e.g. `appreview+storybloom@<your domain>`, with one child profile.
  - **Don't comp it.** The reviewer must see the free stories, then the paywall, then the sandbox purchase.
  - Keep the password in your password manager and type it into App Store Connect (App Review Information) and Play (App access) by hand. **Never commit it.** The repo is public.
  - Put its sign-in name in `.env.local` as `APP_REVIEW_DEMO_ACCOUNT=…`, and in GitHub as a **secret** with the same name (step 6). `npm run store:review` writes it, with `store-assets/app-review/notes.txt`, to App Store Connect, and refuses `--apply` without it.
- [ ] Before each submission, reset its free stories. It's a dry run until you add `--apply`, and it asks you to type the database host first:
  ```bash
  npm run billing:reset-demo -- --env-file <prod env file> --email <demo account email>
  npm run billing:reset-demo -- --env-file <prod env file> --email <demo account email> --apply
  ```
  It deletes only that account's `usage_events` (stories, comps and subscriptions are kept). It warns if the account has an active comp or subscription, because the reviewer would never see the paywall.
- [ ] Subscription review screenshot: one paywall screenshot at an App Store size (e.g. 1290 × 2796), saved in `store-assets/review/`. Take it from a TestFlight build (step 10.4): with `BILLING_ENFORCEMENT=shadow` the paywall shows in the app only, and the grown-up step shows the store prices. Set `reviewScreenshot` on both products in `lib/billing/store-catalog.ts` (still `null`; the plan lists it as manual until then). The sync uploads it.
- [ ] Re-read the draft copy against the built app: `store-assets/listing/en-US/*.txt` (the store listing) and `store-assets/app-review/notes.txt` (the reviewer notes). Both were written in Phase 3, before the paywall existed. `npm run store:listing` and `npm run store:review` (no `--apply`) validate them and show what would change.
- [ ] App screenshots are manual for both stores (iPhone 6.9", iPad 13", Play phone and tablet). Kivi's `docs/APP_STORE_SCREENSHOTS_GUIDE.md` covers capture and framing.

---

## 10. First runs, in order

1. [ ] **Catalog dry run, locally**: `npm run store:sync` (read-only; `.env.local` needs the step 4–5 keys). Expect `change` steps to create the group, products, prices, base plans, entitlement, offering and packages; `manual` for the review screenshots and anything missing in steps 2–3; no `blocker`s. (Against empty fixture consoles, the draft catalog plans 32 changes, 0 blockers and 2 manual steps.)
2. [ ] **First catalog apply via PR.** The catalog itself merged in Phase 3, before the keys existed, so its merge skipped. To get a real plan, open a small PR that touches a catalog file, after step 6: a comment edit in `lib/billing/store-catalog.ts` is enough. (The review screenshot from step 9 can't be this PR: the paywall only shows prices once this apply has created the products. It goes in a later catalog PR.) Read the **Store catalog plan** comment, then merge. `sync_store_catalog.yml` applies exactly that plan. Then run `npm run store:sync` again; it should be clean.
   - Break-glass alternative: Actions → *Sync Store Catalog* → Run workflow with `without_pr_plan` ticked, after reading the plan from step 10.1. It skips the PR-comment comparison, so use it deliberately.
3. [ ] **Release rehearsal**: Actions → *Release Native Apps* → Run workflow → `dry_run` ticked. Each platform that's on builds and checks against its store; nothing uploads. iOS-first, the plan says "Android: skip: Google Play is off" and only iOS builds.
4. [ ] **First real release**: `npm run native:version`, write `store-assets/release-notes/en-US.txt`, merge. Wait for the build in TestFlight and Play closed testing. (Phase 5 already bumped to **1.0 (2)** with public launch notes. That's the launch build.)
   - **Write the notes for families, not testers.** Play's production promotion copies the closed-testing build's notes to every user. The validator refuses "sandbox", "test build", "TestFlight", "tester(s)" and "beta", and the promotion refuses a build whose notes contain them (so 1.0 (1), if it was uploaded, can't be promoted).
5. [ ] **Sandbox test matrix** (spec [Testing](../proposals/app-store-launch-and-subscriptions.md#testing)) on an iPad and an Android tablet:
   - Buy, upgrade, cancel, expire, restore
   - Sign out and sign in as another account
   - Bought on iOS → Premium on web
   - Check the `subscriptions` row in Supabase and the webhook deliveries (RevenueCat → Integrations → the webhook) show 200s.
6. [ ] **Rehearse Play production promotion**: Actions → *Promote Android to production* → `dry_run`, with confirm text `promote-play-production`.

---

## 11. Submission and launch day

**Gate each half with the preflight.** It's read-only and exits 1 on anything blocking:
```bash
npm run launch:check -- --stage submit  --env-file <prod env file> --demo-email <demo account email>
npm run launch:check -- --stage release --env-file <prod env file>
```
`submit` checks the legal placeholders in `lib/legal.ts`, the review screenshot, notes and listing, that the Phase 5 migration reached production, that the webhook has written at least one row, and that the demo account isn't comped and has its free stories. `release` adds both products `for_sale`, `APP_STORE_ID`, and a week of shadow data. Without `--env-file` it checks the repo only.

**Before `on`, read the numbers:**
```bash
npm run billing:report -- --env-file <prod env file> --days 7
```
It shows the cost per saved story against the spec's $0.06, how many accounts *would* have been blocked and why, and stories per account (is 60/month right?). If the cost is far off, revisit [the spec's cost table](../proposals/app-store-launch-and-subscriptions.md#cost-per-user) before prices lock (they can still change while products are `draft`).

1. [ ] `launch:check --stage submit` passes.
2. [ ] App Store Connect → **App Review**. The draft submission (staged by CI's `store:review-items`) must list the **app version and both subscriptions together**; Apple rejects first subscriptions submitted without a version (2.1(b)). Review notes are synced from `store-assets/app-review/notes.txt`. Check they include:
   - The demo account (password entered by hand)
   - Where the paywall is
   - That it shows price, period, Restore, and Terms/Privacy
   - That story generation takes 30–90 seconds
   - The native features list (Guideline 4.2)
3. [ ] Press **Submit for Review**.
4. [ ] Play: products go live once the base plans are active and the app is published. Promote with the workflow, starting at a low rollout percentage. **iOS-first: skip** (step 13 does this when Android launches).
5. [ ] After Apple approves:
   - Merge the PR that flips both products to `for_sale`: `status: 'draft'` → `'for_sale'` in `sold()` in `lib/billing/store-catalog.ts`. Read its Store catalog plan comment first.
   - Set `APP_STORE_ID` in `lib/billing/storeLinks.ts` (same PR is fine), so the web paywall links to the listing.
   - `launch:check --stage release` passes.
   - Release the version.
   - **Set `BILLING_ENFORCEMENT=on`** and redeploy, **the same day you release.** Under `shadow` the app already shows the paywall (so testers and App Review see it), but the server lets everyone through. A released app left on `shadow` shows real families a paywall that doesn't actually block anything.
   - From this moment the web app paywalls too, and sends people to the app to subscribe.
6. [ ] Check your family's comps are still there (they were added after the Phase 3 deploy): `npx tsx scripts/comp-account.ts --env-file <prod env file> --list`. Comp anyone else who should never see the paywall the same way ([above](#after-the-phase-3-deploy-no-store-setup-needed)).
7. [ ] Watch for the first week:
   - RevenueCat webhook deliveries
   - The "Store catalog drift" issue
   - `npm run billing:report`: cost per story versus the spec's estimate, and who's hitting limits
   - The Anthropic and OpenAI spend dashboards

---

## 12. Web checkout, free trials and more markets (Phase 6, after launch, optional)

**Unblocks:** selling Premium on story-bloom.shredstack.net itself, not only in the app. The code is in (spec [Phase 6](../proposals/app-store-launch-and-subscriptions.md#phase-6-implementation-notes)). It stays off until production has `NEXT_PUBLIC_RC_WEB_API_KEY`: until then the website keeps sending parents to the app, exactly as at launch.

On the web **we are the seller**, not Apple or Google: our name is on the receipt, we answer billing email, and we owe sales tax where we have nexus. Read spec D4 again before starting.

### 12.1 Stripe

1. [ ] Create (or reuse) the Stripe account for the business in `LEGAL_ENTITY`. Finish its activation: bank account, business details, statement descriptor (for example `STORYBLOOM`).
2. [ ] Turn on **Stripe Tax** and add a registration for each state where you must collect (at least your home state). Stripe Tax shows where you're near a threshold. Prices in the catalog are tax-exclusive in the US: the tax is added at checkout, and the paywall and Terms say so.

### 12.2 RevenueCat Billing app

1. [ ] RevenueCat → Project settings → Apps → **+ New** → **RevenueCat Billing** (it may still be called Web Billing). Connect the Stripe account from 12.1.
2. [ ] App name **StoryBloom**, support email = `CONTACT_EMAIL` (it's the reply-to on every receipt and renewal email), default currency **USD**, and turn on tax collection with Stripe Tax.
3. [ ] Keep **one** RevenueCat Billing app. `store:sync` reports a second one, and skips the web products, until there's exactly one.

### 12.3 Web products (by hand, once each)

RevenueCat's API can't create RevenueCat Billing products, so the sync tells you exactly what to type:
1. [ ] `npm run store:sync`. For each product it prints a `manual` step: identifier (the catalog id, for example `storybloom_premium_monthly`), duration, base price, trial and grace period.
2. [ ] RevenueCat → Product catalog → Products → **+ New** → the RevenueCat Billing app, and enter them. **Most settings (duration, trial, grace period) can't be changed after saving**: check them before you save.
3. [ ] `npm run store:sync:apply` (or merge a catalog PR) attaches both to the `storybloom_premium` entitlement and the offering's monthly and annual packages. The plan is then clean except for the `info` reminder when a product has a free trial (RevenueCat doesn't report a web product's trial, so the sync can't check it).

### 12.4 Keys and production variables

1. [ ] RevenueCat → Project settings → API keys → **+ New secret API key**, v2, named `StoryBloom subscriptions`, with **Customer information → Subscriptions: read & write** and nothing else. Save it to `~/.storybloom/keys/revenuecat-subscriptions-sk.txt`.
2. [ ] In `.env.local`: `REVENUECAT_SUBSCRIPTIONS_KEY_PATH=~/.storybloom/keys/revenuecat-subscriptions-sk.txt` (plus the step 8 variables).
3. [ ] `npm run store:secrets`, read the plan, then `npm run store:secrets -- --apply`. With the RevenueCat Billing app in place it also sets:

| Variable | Value |
|----------|-------|
| `NEXT_PUBLIC_RC_WEB_API_KEY` | The RevenueCat Billing app's **production** public key, `rcb_…` (public). The sync refuses a sandbox key (`rcb_sb_…`). |
| `REVENUECAT_PROJECT_ID` | `proj…` (public) |
| `REVENUECAT_SUBSCRIPTIONS_KEY` | `sk_…` (sensitive, production only) |

**Why the subscriptions key matters:** on the web nobody else stops the charges, so deleting an account first cancels its web subscriptions (they end at the end of the paid period, never renew, and nothing is refunded automatically). Without the key, an account whose web subscription may still renew can't be deleted: the parent is told to cancel it first in Parents → Subscription → Manage subscription. Accounts without a web subscription delete as before. `store:secrets` sets the web key and this key in one apply, so production never has one without the other.

The moment production has `NEXT_PUBLIC_RC_WEB_API_KEY`, the website's paywall sells Premium. The native app never uses it (Apple 3.1.1 / Google Play payments policy): it keeps selling through the store, and never shows or links to web checkout.

### 12.5 Test before production

Do this on a **Vercel Preview** deployment of the branch, never on production:
1. [ ] In RevenueCat, the RevenueCat Billing app → API keys: copy the **sandbox** key (`rcb_sb_…`).
2. [ ] Vercel → Settings → Environment Variables, **Preview only**: `NEXT_PUBLIC_RC_WEB_API_KEY` = the sandbox key, `BILLING_ENFORCEMENT=on`, plus `REVENUECAT_SUBSCRIPTIONS_KEY` and `REVENUECAT_PROJECT_ID`. Redeploy the Preview.
3. [ ] With a test account that has no comp and no subscription, and Stripe test cards (`4242 4242 4242 4242`, any future date, any CVC):
   - [ ] Paywall → grown-up check: both plans show their price, with "Sales tax is added at checkout" under the button. Subscribe opens RevenueCat's checkout (the sheet hides behind it). Closing the checkout returns to the paywall with no error.
   - [ ] Pay. The paywall closes and the story / game unlocks. RevenueCat → Customers shows the purchase with store RevenueCat Billing; the webhook wrote a `subscriptions` row with `store = 'rc_billing'`.
   - [ ] Parents → Subscription says "StoryBloom website"; **Manage subscription** (behind the grown-up check) opens RevenueCat's customer portal. Cancel there: the row gets `will_renew = false` and access stays until the period ends.
   - [ ] Subscribe again, then delete the account: deletion succeeds and RevenueCat shows the subscription cancelled.
   - [ ] Sign in to the same account in the iOS app: Premium is active there too, and the app shows no web checkout and no link to it.
   - [ ] A declined card (`4000 0000 0000 0002`) shows the checkout's own error and nothing unlocks.
4. [ ] Remove the Preview-only variables when you're done.

Then 12.4 for production, and buy one real monthly subscription with your own card as a smoke test (refund it from RevenueCat → the customer → the transaction).

### 12.6 Free trials (any time, per product)

1. [ ] In `lib/billing/store-catalog.ts`, give the product a trial: the last argument of `sold(...)`, one of `'P3D'`, `'P1W'`, `'P2W'`, `'P1M'`. Open a PR and read its Store catalog plan comment.
2. [ ] Merging adds it in every store the sync can reach:
   - **Apple:** an introductory offer (free trial) in each market territory. Apple runs one introductory offer at a time: the sync never ends one, it tells you to.
   - **Google Play:** an offer `free-trial-<length>` on the base plan, for people who've never subscribed, activated. The sync never deactivates offers; it tells you which to deactivate.
   - **Web:** the trial is fixed when a RevenueCat Billing product is created, so a web product that already exists can't gain one; the sync only reminds you to check. The website then simply sells without a trial: the paywall shows a trial only when the product really has one.
3. [ ] The paywall shows the trial only where the store says this parent is eligible (on iOS, `checkTrialOrIntroductoryPriceEligibility`), with "then $X a year" next to it and a "Start free trial" button, and the terms under it say when the first charge happens.

### 12.7 More markets (checklist)

Markets are US-only today. Adding one is a small catalog change plus store paperwork:
1. [ ] `lib/billing/store-catalog.ts`: add the market to `STORE_MARKETS`, its currency to `MARKET_PRICE`, a price field to `MarketPrices`, and a price for every product. The catalog schema and the store-sync tests catch a product left without a price. Decide whether the price includes tax: in the EU and UK, shoppers expect VAT-inclusive prices.
2. [ ] Apple: the Paid Apps agreement's tax forms cover the region. Play: the country is in the app's countries. The sync prices the territory and sets availability.
3. [ ] Web: register for tax in Stripe Tax (EU OSS, UK VAT) **before** selling there, and add the currency's price to each web product in RevenueCat.
4. [ ] Legal: check the Terms' cancellation and refund wording against local consumer law (for example the EU's 14-day right of withdrawal), and have it reviewed.
5. [ ] `npm run store:sync` until the plan is clean, then translate the listings if you want to.

---

## 13. Turning on Android (when you're ready)

**Unblocks:** selling Premium in the Android app through Google Play. Nothing in the code needs to change except two switches; everything else is console setup. Do these in order: Google refuses to create subscriptions until a bundle with the billing library is uploaded (13.4), and the sync only touches Play once `googlePlay` is on (13.6).

1. [ ] **Start the long lead times first.** Step 1's Google half. If the developer account is a **personal** one created after Nov 2023, Play needs a **closed test with 12+ testers for 14 days** before it allows production. Recruit the testers now.
2. [ ] **Play app record**: step 2's Google Play half (app, App content, Families policy, data safety, account-deletion URL, Play App Signing).
3. [ ] **RevenueCat Play Store app**: step 3.3 (`revenuecat-play@` service account, its Play permissions, real-time developer notifications). Set **Sandbox testing access: anybody** on it too (step 3.4).
4. [ ] **Google Cloud and GitHub**:
   - Step 5.2's `storybloom-play-production` identity (`make_identity storybloom-play-production …`).
   - Step 5.3 (the upload keystore) and step 5.4's `android-upload-keystore`, `android-keystore-password`, `android-key-password`, bound to `storybloom-store-release@`.
   - Step 5.5 (all of it, including `storybloom-play-read@` and the catalog account's JSON key for local runs).
   - Step 6's Play rows: `gh secret set GOOGLE_PLAY_READ_SA_JSON --env store-read < …` and the two `GCP_PLAY_PRODUCTION_*` variables.
5. [ ] **First Android upload by hand**: step 7, to internal testing, with license testers.
6. [ ] **Turn on the switch in a PR**: `googlePlay: false` → `true` in `lib/billing/store-catalog.ts`.
   - The PR's **Store catalog plan** comment now includes Google Play: the subscriptions, their `monthly` / `annual` base plans and US prices, and in RevenueCat the Play Store products (`storybloom_premium_monthly:monthly`, …) attached to the entitlement and the offering's packages. Read it, then merge; `sync_store_catalog.yml` applies exactly that.
   - A Play-side blocker in that plan (a key it can't read) fails the PR check: fix the key (13.4), then re-run the job.
   - `npm run store:sync` afterwards should show Play in sync.
7. [ ] **Android SDK key in production**: `npm run store:secrets`, then `-- --apply`. It now finds the Play Store app's `goog_…` key and sets `NEXT_PUBLIC_RC_ANDROID_API_KEY` (and redeploys). Without it the Android app says Premium "can't be bought on this device right now".
8. [ ] **First CI release to closed testing**: `npm run native:version`, notes for families in `store-assets/release-notes/en-US.txt`, merge. `release_native.yml`'s plan now says "Android: release", builds the signed bundle, uploads it to closed testing (`alpha`) and writes the Play listing from `store-assets/listing/`. (Or run **Release Native Apps** by hand with platform `android`.)
9. [ ] **Android sandbox matrix**: step 10.5 on an Android tablet, including "bought on iOS → Premium on Android" and the reverse. Then step 9's Play half (App access with the demo account, Play screenshots).
10. [ ] **Production**: after the closed test (14 days and 12 testers if 13.1 applies), step 10.6's dry run, then **Promote Android to production** at a low rollout percentage, raising it over a few days.
11. [ ] **Link it from the website**, once the app is live on Play production: `PLAY_STORE_LISTED = true` in `lib/billing/storeLinks.ts`, in a small PR. The web paywall then shows "Android: Google Play" next to the App Store. `launch:check` warns while Play is on but unlinked, and fails if the link is on while `googlePlay` is off.

---

## When something goes wrong

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| Products don't load in the app, even in sandbox | Paid Apps agreement or banking not active; products still `MISSING_METADATA` (an unpriced territory) | Step 1; run `npm run store:sync` and apply its territory fill |
| Play says it can't create subscriptions | No bundle with the billing library uploaded | Step 7 |
| Catalog CI fails with "no credentials … requires google" | `googlePlay` is `true` in the catalog, but the Play read key isn't in `store-read` | Step 13.4, or set `googlePlay` back to `false` until Android is ready |
| Release plan says "Android: skip: Google Play is off" | Expected for the iOS-first launch | Step 13 when you're ready for Android |
| `store:release:android` or the Play promotion stops with "Google Play is off" | The same switch: it refuses rather than fail halfway | Step 13 |
| Catalog CI fails with "no credentials … requires apple" | A key is missing in `store-read` or Secret Manager | Steps 4–6. This is a deliberate failure, not a skip. |
| Catalog PR comment says "Skipped: not configured"; merge job says "skipped (not configured)" | None of the `store-read` secrets / catalog variables exist yet | Expected before step 6. Nothing reached the stores; step 10.2 is the first real apply. |
| Merge job fails: "half configured" | Some catalog repository variables set, some not | Finish step 6, then re-run the job |
| Merge job fails: plan comment "has no expectation" | The PR was planned before the keys existed (its comment is the "not configured" note) | Re-plan on a new PR (step 10.2), or break-glass with `without_pr_plan` |
| Merge job stops: "change not shown in PR plan" | The console changed between PR and merge, or the PR plan couldn't read a console | Re-run the PR plan. Break-glass: run the workflow with `without_pr_plan` after reading the live plan. |
| Webhook shows 403s in RevenueCat | `REVENUECAT_WEBHOOK_SECRET` and RevenueCat's header disagree | Re-run `npm run store:secrets -- --apply` |
| Purchase succeeds but the app still shows the paywall | Webhook lag or failure; `REVENUECAT_SECRET_KEY` unset | Check webhook deliveries; the app's confirm poll offers Restore after about 30 s |
| Xcode Organizer upload fails with "Copy failed" (distribution log: `rsync: on remote machine: --extended-attributes: unknown option … [server=3.x]`) | Homebrew `rsync` is ahead of `/usr/bin` on `PATH`. Xcode's `/usr/bin/rsync` (openrsync) starts its other end by looking up `rsync` on `PATH` and gets the Homebrew one, which rejects `-E`. `npm run cap:open:ios` passes your shell's `PATH` to Xcode. | `brew uninstall rsync` (or `brew unlink rsync`), quit Xcode fully, reopen it, then Organizer → the existing archive → Distribute App. No new archive is needed. |
| iOS CI: "maximum number of certificates" | CI dev certs piled up | `store:release:ios-prune-dev-certs` runs every release; revoke old "Created via API" certs by hand once |
| Android CI signs with the debug key | `keystore.properties` not written | The job asserts `Config: release`; check the Secret Manager bindings in 5.4 |
| Web paywall still says "subscribe in the app" | `NEXT_PUBLIC_RC_WEB_API_KEY` not set on that environment, or set after the build (it's baked in at build time) | Step 12.4, then redeploy |
| Web paywall shows plans greyed out / "can't be bought here right now" | No RevenueCat Billing products in the offering, or the key is for another app | `npm run store:sync`; step 12.3 |
| Account deletion fails with "couldn't cancel your StoryBloom web subscription" | `REVENUECAT_SUBSCRIPTIONS_KEY` / `REVENUECAT_PROJECT_ID` unset, or RevenueCat down | Step 12.4. Nothing was deleted; the parent can retry, or cancel in Manage subscription first |
| Everyone suddenly locked out | Enforcement bug | Set `BILLING_ENFORCEMENT=shadow` in Vercel and redeploy. Nothing is lost; every block is logged. |
| A new account says its free stories are used | It was made with the email of a deleted account (free-tier tombstone, Phase 5). Its `usage_events` rows have `meta.carried_over` | Working as intended. For goodwill, comp it, or delete its carried-over rows: `delete from usage_events where user_id = '<uuid>' and meta->>'carried_over' = 'true';` |
| Play promotion refuses: "release notes are written for testers" | The closed-testing build's notes mention sandbox/test/beta | Bump with `npm run native:version`, rewrite the notes for families, merge, then promote the new build |
