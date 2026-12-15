# Proposal: "Read to Unlock": gating YouTube Kids (and other apps) behind StoryBloom reading time

- **Status:** Draft / research complete, not started
- **Date:** 2026-12-15
- **Platforms:** iOS and iPadOS first. Android is possible later (see [Android](#android)).
- **Depends on:** StoryBloom shipping as a native iOS app in the App Store (Capacitor shell, already scaffolded in `ios/`)

---

## TL;DR

**Yes, it can be done on iPhone and iPad, but only through Apple's Screen Time API, with some real caveats.**

Apple's Screen Time API is three frameworks: **FamilyControls**, **ManagedSettings** and **DeviceActivity**. Since iOS 15/16 it has let third-party apps do almost exactly this:

1. A parent authorizes StoryBloom as a parental-controls app on the child's device.
2. The parent picks the "fun" apps with Apple's privacy-preserving picker, e.g. YouTube Kids, plus `youtube.com` / `youtubekids.com` in Safari.
3. StoryBloom tells iOS: *"after 60 minutes of these apps today, notify my extension."*
4. When the limit is hit, our extension puts a **shield** over YouTube Kids. The shield is a full-screen block screen with our own branding and copy: *"Time to read! Read with StoryBloom for 10 minutes to unlock 20 more minutes."*
5. The child opens StoryBloom and reads. When StoryBloom counts N minutes of *active* reading, the app removes the shield and arms a new "bonus time" limit.

The catches, in order of importance:

| # | Caveat | Impact |
|---|--------|--------|
| 1 | Requires Apple's **Family Controls (Distribution) entitlement**, which needs a separate request and approval by Apple. Reports range from a few days to more than a month. | Long lead time, so request it early. Development builds work before approval. |
| 2 | Requires **real native Swift code**: a Capacitor plugin plus **3 app extensions**. It can't be done from the web layer. | This is the first feature that needs a new binary. It can't ship "over the air" through the WebView. |
| 3 | The robust "child can't just delete the app" mode needs the child's device to be signed in with a **child Apple Account in Family Sharing**. | Families who hand kids an iPad signed in as the parent get a weaker mode (see [Authorization modes](#authorization-modes)). |
| 4 | Developers widely report that the DeviceActivity callbacks are **flaky on iOS 26.x**. Thresholds fire early or late, and `intervalDidEnd` sometimes never fires. | We must design defensively ([Reliability](#reliability-and-defensive-design)). |
| 5 | We **never learn which apps the parent picked** (tokens are opaque) and **can't read usage numbers** outside a sandboxed report extension. | Fine for this feature, and also a privacy selling point. We can't put "minutes of YouTube watched" in Supabase or the parent dashboard. |
| 6 | A shield's button **can't open StoryBloom directly**. Apple DTS says this isn't supported, and apps that do it have been rejected. | The child taps "Go read", then either taps a notification we post or opens StoryBloom from the home screen. |
| 7 | "TV" here means apps on the iPhone/iPad. **Real TVs** (Apple TV, smart TVs, Roku) are out of reach. I found no third-party Screen Time API on tvOS. | Scope the feature as "on this iPad". |

**Recommendation:** Worth doing. It's a strong, differentiated feature for a reading app, and it strengthens the App Store case for a "WebView wrapper" app (see [App Review](#app-store-review-considerations)). Ship a no-code **Phase 0** parent guide now. **Request the entitlement** as soon as the Apple Developer account and bundle IDs exist. Then build an MVP on a real iPad with the development entitlement.

---

## What exists today, without writing any code

Built-in Screen Time already covers part of this, and we can document it for parents immediately:

- **App Limits:** set YouTube Kids to N minutes per day.
- **Always Allowed:** add StoryBloom, so it stays usable after limits and during Downtime.
- **Ask For More Time:** the parent approves extra minutes from their phone.

**What built-in Screen Time can't do** is *"read for 10 minutes to earn more time."* Extra time requires a parent tap every time. That gap is our feature.

Developers also report that built-in App Limits on YouTube are leaky for some families, e.g. YouTube keeps playing past the limit. A purpose-built shield gives a firmer boundary.

---

## How the Apple Screen Time API works (research summary)

### The three frameworks

| Framework | What it does | Where it runs |
|-----------|--------------|---------------|
| **FamilyControls** | Authorization (`AuthorizationCenter.requestAuthorization(for: .child / .individual)`) and the **`FamilyActivityPicker`**, a SwiftUI picker for apps, categories and websites. It returns opaque `ApplicationToken` / `ActivityCategoryToken` / `WebDomainToken` values. | Main app |
| **ManagedSettings** | `ManagedSettingsStore`: apply restrictions, chiefly `store.shield.applications = [tokens]` and `store.shield.webDomains = [...]`. Settings persist across launches and reboots. Both the app and its extensions can write to it. | App + extensions |
| **DeviceActivity** | `DeviceActivityCenter.startMonitoring(name, during: schedule, events: [...])` sets up a schedule, such as daily 00:00–23:59, and **usage-threshold events** like "60 min of these tokens". iOS wakes our **DeviceActivityMonitor extension** with `intervalDidStart`, `intervalDidEnd` and `eventDidReachThreshold`. | Registered by the app, delivered to an extension |

Plus two UI extensions for the shield:

- **ShieldConfiguration extension:** customizes the block screen's title, subtitle, icon, colors and button labels. It's a *static snapshot*, so no animation or live countdown.
- **ShieldAction extension:** handles taps on the shield's primary and secondary buttons. It can only respond `.none`, `.close` or `.defer`, and it **can't open our app**.

The extensions talk to the main app through a shared **App Group** container: shared `UserDefaults` and files.

### Authorization modes

| Mode | Requirement | Strength |
|------|-------------|----------|
| **`.child`** (iOS 15+) | The device is signed in with a **child Apple Account in a Family Sharing group**. A parent or guardian approves on the child's device with *their* Apple Account. | Strong. The child can't revoke authorization or delete StoryBloom without the parent. **This is the target mode.** |
| **`.individual`** (iOS 16+) | Approved by the device owner with Face ID, Touch ID or passcode. | Weak for kids. Anyone who knows the device passcode can turn it off in Settings. OK for a "shared family iPad where the kid doesn't know the passcode" setup, but we should say so honestly in the UI. |

iOS 26.4 reportedly changed the permission sheet: there's a new `AuthorizationStatus.approvedWithDataAccess`, and the user is offered full access or nothing. Re-check this against current docs when building.

### Entitlement

- **Development entitlement:** add the Family Controls capability in Xcode. It works immediately for development-signed builds on a **real device**.
- **Distribution entitlement:** required for TestFlight and the App Store. Apply through Apple's request form, linked from the Family Controls docs (`developer.apple.com/contact/request/family-controls-distribution`). Every extension's bundle ID needs it as well. Some recent reports say approval is now team-scoped, but others describe extension IDs getting stuck in "Submitted". Developers report waits from a few days to more than a month.
- **TestFlight gotcha:** developers report that without the distribution entitlement, ManagedSettings and DeviceActivity triggers are **silently ignored** in TestFlight builds. Plan testing around this.

### Known limits (verify against current docs when building)

- A DeviceActivity schedule interval must be **at least 15 minutes**, and there's a cap of about **20 concurrently monitored activities**. Both are documented `MonitoringError` cases.
- Developers report the monitor extension has a **very small memory budget**, around 6 MB. Keep it tiny: no networking, no big libraries.
- Network access from the monitor extension is undocumented, and the forum question has gone unanswered. **Design so the extensions never need the network.**

---

## Proposed experience

### Parent setup

This lives in the existing PIN-gated parent area, `app/(protected)/parent`, on the child's device.

1. **Parent → Settings → "Read to Unlock"** (only shown when `Capacitor.isNativePlatform()` and iOS ≥ 16)
2. **"Turn on"** → iOS authorization sheet → parent approves with their Apple Account
3. **"Choose apps to limit"** → Apple's `FamilyActivityPicker`. Parent picks YouTube Kids, and optionally the YouTube websites or whole categories like "Entertainment".
4. **Rules** (defaults in brackets):
   - Daily free time for those apps: **[60 min]**
   - Reading needed to unlock: **[10 min]**
   - Bonus time per unlock: **[20 min]**
   - Max unlocks per day: **[3]**, after which the apps stay locked until tomorrow
   - Which activities count: **[Stories, Word Quest, Word Rescue, Sentence Shenanigans]**
5. **Parent override:** "Unlock now for 30 min" and "Pause Read to Unlock today", behind the PIN.

### Child flow

```mermaid
sequenceDiagram
    participant Kid
    participant YTK as YouTube Kids
    participant iOS as iOS Screen Time
    participant Ext as StoryBloom extensions
    participant SB as StoryBloom app

    Kid->>YTK: watches for 60 min
    iOS->>Ext: eventDidReachThreshold("daily-allowance")
    Ext->>iOS: shield YouTube Kids (ManagedSettingsStore)
    Kid->>YTK: opens / keeps using
    iOS-->>Kid: StoryBloom-branded shield: "Read 10 min to unlock 20 more!"
    Kid->>Ext: taps "Go read"
    Ext-->>Kid: local notification "Tap to open StoryBloom" (+ close shield)
    Kid->>SB: opens StoryBloom
    SB-->>Kid: banner: "0 / 10 reading minutes, YouTube Kids unlocks at 10!"
    Kid->>SB: reads a story / plays Word Quest (active minutes counted)
    SB->>iOS: remove shield + startMonitoring("bonus-1", threshold 20 min)
    SB-->>Kid: celebration: "Unlocked! 20 minutes of YouTube Kids"
    Kid->>YTK: watches 20 min
    iOS->>Ext: eventDidReachThreshold("bonus-1")
    Ext->>iOS: shield again (repeat, up to max unlocks/day)
    Note over iOS,Ext: intervalDidStart at midnight → clear shield, reset counters
```

### Shield mock

```
┌──────────────────────────────────────┐
│             [StoryBloom logo]        │
│                                      │
│        Time for a story, Ava!        │
│                                      │
│   You've used today's YouTube Kids   │
│   time. Read with StoryBloom for     │
│   10 minutes to unlock 20 more.      │
│                                      │
│        [   Go read  📚   ]           │
│             Not now                  │
└──────────────────────────────────────┘
```

The child's name and minutes come from App Group state that the main app writes. The shield config extension reads it when rendering.

### What counts as "reading": anti-gaming

Leaving StoryBloom open on the home screen must **not** count. Count **active reading seconds**:

- Only while the app is foregrounded and the page is visible (`visibilitychange` + Capacitor `App` `appStateChange`).
- Only on counted screens: story reader, game practice pages.
- Only if there was a meaningful interaction in the last ~60s: page turn, scroll, tap, a speech attempt, a game answer.
- Optionally, require at least one completed unit, e.g. finish a story or finish a Word Quest session, rather than raw minutes.

Native code also sanity-checks: the unlock request is honored only if wall-clock time since the gate session started is ≥ N minutes.

---

## Architecture

### Components

```
StoryBloom.app (Capacitor, loads https://story-bloom.shredstack.net)
├── ReadingGatePlugin.swift          ← new local Capacitor plugin (JS ↔ Swift bridge)
│     uses FamilyControls, ManagedSettings, DeviceActivity
├── ReadingGateMonitor.appex         ← DeviceActivityMonitor extension (shield on threshold, reset at midnight)
├── ReadingGateShieldConfig.appex    ← ShieldConfiguration extension (branded block screen)
└── ReadingGateShieldAction.appex    ← ShieldAction extension (“Go read” → local notification, close)

App Group: group.com.shredstack.storybloom
├── selection.json   FamilyActivitySelection (Codable, opaque tokens)
├── config.json      { dailyAllowanceMin, readMinToUnlock, bonusMin, maxUnlocksPerDay, childName }
└── state.json       { date, locked, unlocksToday, activeBonusActivity, readingSecondsToward, lastUnlockAt }
```

The **unlock** happens in the **main app**, which is in the foreground when the child finishes reading. It removes the shield directly through `ManagedSettingsStore`, so the most important transition doesn't depend on a flaky background callback. Only **re-locking** depends on extension callbacks.

### JS API (web side)

New file `lib/native/readingGate.ts`. It follows the existing `lib/native/nativeShell.ts` pattern: every export is a no-op on web, and it uses `registerPlugin` with a web shim.

```ts
interface ReadingGatePlugin {
  isSupported(): Promise<{ supported: boolean }>              // iOS ≥ 16 + entitlement present
  getAuthorizationStatus(): Promise<{ status: 'notDetermined' | 'denied' | 'approved' | 'approvedWithDataAccess' }>
  requestAuthorization(opts: { mode: 'child' | 'individual' }): Promise<{ status: string }>
  presentAppPicker(): Promise<{ appCount: number; categoryCount: number; webDomainCount: number }>
  setConfig(cfg: ReadingGateConfig): Promise<void>            // also (re)arms the daily DeviceActivity schedule
  getState(): Promise<ReadingGateState>                       // locked?, unlocksToday, readingSecondsToward…
  reportActiveReading(opts: { seconds: number }): Promise<ReadingGateState>  // native accumulates; unlocks at threshold
  parentUnlock(opts: { minutes: number }): Promise<void>      // called only from PIN-gated parent UI
  disable(): Promise<void>                                    // clear shields, stop monitoring
  addListener(event: 'stateChanged', cb: (s: ReadingGateState) => void): Promise<PluginListenerHandle>
}
```

Because the web layer is served remotely and can change without an app update, the **web code must feature-detect**, via `Capacitor.isPluginAvailable('ReadingGate')` + `isSupported()`. Older binaries without the plugin then hide the feature gracefully.

### Web/UI pieces

Each piece is reusable, following the project's component guidelines:

| Piece | Location (proposed) | Notes |
|-------|---------------------|-------|
| `useActiveReadingTimer()` | `lib/hooks/` | Counts engaged seconds as described above; batches calls to `reportActiveReading` every ~15s. Testable in isolation with Vitest. |
| `ReadingGateSettings` | `components/parent/` | Controlled component (`value` / `onChange`) for the rules; used in parent settings and possibly onboarding. |
| `ReadingGateProgress` | `components/` | Child-facing "7 / 10 minutes, YouTube Kids unlocks soon" banner, then a celebration on unlock. Only renders when the gate is locked. |
| Parent override buttons | parent settings page | Behind the existing `ParentPinGate`. |

### Backend (optional, Phase 3)

The core feature needs **no Supabase changes**: all gate state lives on the device in the App Group. Optionally add a `reading_gate_events` table (`child_id`, `event` = `locked` / `unlocked` / `parent_override`, `reading_seconds`, `created_at`). It would power a parent-dashboard stat like *"Ava earned 3 unlocks by reading 34 minutes this week."*

That table records **StoryBloom activity only**. **Never** send other-app usage or token data to the server. That respects the entitlement terms, and it's simpler too.

---

## Reliability and defensive design

Developer forums (2025–2026) report several iOS 26.x bugs. Design for them:

| Reported problem | Mitigation |
|------------------|------------|
| `eventDidReachThreshold` fires **early**, even at 0 min of usage, or right after `startMonitoring`. | In the extension, sanity-check against wall-clock time. A 20-min bonus threshold can't legitimately fire < 20 min after unlock, so ignore it and re-arm. Developers on the forum describe this "local validation + re-arm" approach. |
| Threshold fires **late** or not at all. | Acceptable failure mode: the kid gets extra time. Also check state on every StoryBloom foreground and re-shield if `now > lastUnlockAt + bonusMin + grace`. |
| `intervalDidEnd` doesn't fire for non-repeating schedules. | Don't rely on `intervalDidEnd` for bonus windows. Use events. Handle the daily reset in **both** `intervalDidStart` of the repeating daily schedule **and** lazily in app and extension code ("if `state.date != today`, reset"). |
| Authorization occasionally lost after an OS update. | Check `getAuthorizationStatus()` on every launch. If lost, show a gentle parent-facing "Read to Unlock is off, tap to re-enable" (PIN-gated). |
| Monitor extension memory budget is tiny. | Keep the extension to plain Foundation and ManagedSettings code: no networking, no logging libraries. |
| Max ~20 monitored activities. | Reuse a fixed set of activity names (`daily`, `bonus`) and `stopMonitoring` before re-arming. Don't create a new name per unlock. |

The fallback direction should always be **"fail open"**: if something breaks, the child gets YouTube Kids rather than being locked out forever. A broken lock generates angry reviews. A leaky lock just generates a bug report.

---

## App Store Review considerations

- **This helps with Guideline 4.2 (Minimum Functionality).** StoryBloom's iOS app is a Capacitor shell around a hosted site, and "just a website in a wrapper" is a common rejection reason. A real native Screen Time integration is a strong native-only capability.
- **Kids Category (Guidelines 1.3 / 5.1.4)**, if we list there: parental gate before settings, links out and purchases. The existing `ParentPinGate` covers the settings, but check that the shield's "Go read" path doesn't link anywhere external. Kids Category also restricts third-party analytics.
- **Screen Time data use:** the entitlement terms restrict using or sharing Screen Time data beyond providing the parental controls themselves. Read the current terms when applying. Our design doesn't collect it at all.
- **No private APIs.** Developers report rejections under 2.5.1 for opening the parent app from the ShieldAction extension with `LSApplicationWorkspace`. Use the notification route.
- **App Review demo:** reviewers need to see it working. Include a short screen recording in review notes, plus a hidden "demo" setting with 1-minute thresholds. The 15-minute minimum applies to *schedule intervals*. Event thresholds appear to allow smaller values; confirm this during the spike.

---

## Phased plan

| Phase | What | Effort (rough, solo) |
|-------|------|----------------------|
| **0. Parent guide (now, no code)** | Help page: "Use iOS Screen Time App Limits + Always Allow StoryBloom." Gets most of the value for motivated parents today. | ½ day |
| **1. Prereqs** | Apple Developer Program, App IDs for app + 3 extensions, App Group, **request Family Controls (Distribution) entitlement** for all bundle IDs. Run this in parallel with the App Store submission work. | 1 day + Apple's wait (days–weeks) |
| **2. Spike on a real iPad** | Development entitlement. Minimal Swift: authorize → picker → shield → DeviceActivity threshold → extension re-shields. Confirm iOS 26 behavior on our target devices before investing in UI. | 2–4 days |
| **3. MVP** | `ReadingGatePlugin` + 3 extensions + `lib/native/readingGate.ts` + `useActiveReadingTimer` + parent settings + child progress banner + parent override. Defensive logic from the table above. | 1.5–3 weeks |
| **4. Polish** | Branded shield with the child's name, "Go read" notification, unlock celebration, weekly "earned time" stat in the parent dashboard (optional Supabase table), onboarding step. | 1 week |
| **5. Later / maybe** | Android port; remote management from the parent's own phone (needs our own sync + push, and token portability across devices is unclear); "earn by completing a specific story" goals. | TBD |

Effort numbers are gut estimates for someone new to these frameworks. The bulk of the risk is in phases 1–2, so don't build UI until the spike confirms the callbacks behave on current iOS.

---

## Android

Android is possible but weaker, and it carries more policy risk. Recommend deferring.

- **No direct equivalent of Screen Time shields.** The usual approach is `UsageStatsManager` (Usage Access permission) to detect the foreground app, plus an overlay or bounce-back to StoryBloom.
- **`AccessibilityService`** detects apps faster but is heavily restricted by Google Play policy. Developers report repeated rejections.
- Monitoring apps must be "exclusively designed and marketed" for parental monitoring and must declare it (`child_monitoring`), which conflicts with being a reading app.
- Anyone with access to Settings can revoke Usage Access, so it's easy for a determined kid to bypass.
- Google **Family Link** offers no third-party API for this.

---

## Alternatives considered

| Alternative | Why not (as the main solution) |
|-------------|--------------------------------|
| Recommend parents use built-in Screen Time only | No "earn by reading". The parent must approve every extension. Still useful as Phase 0. |
| iOS Shortcuts automation ("When YouTube Kids opens → open StoryBloom") | Not time-based, the kid can just switch back, and parents must configure it manually. |
| Point parents at existing "earn screen time" apps (ScreenCoach, task-based blockers) | Proves demand, but the reading happens elsewhere, so StoryBloom gets no engagement and no differentiation. |
| In-app "earned minutes" tracker with the parent enforcing manually | No enforcement, so it relies on parent follow-through. |
| Guided Access (currently in `NATIVE_APP_README.md` for kiosk lock-down) | Locks the device to *one* app. That's a different use case, and it isn't compatible with "watch YouTube Kids, then read". |

Market note: apps like ScreenCoach ("kids earn screen time") and several task-gated blockers already use the Screen Time API this way. That validates both App Review acceptance and parent demand. StoryBloom's twist is that the *unlock activity is personalized reading*, rather than a generic chore checklist.

---

## Open questions for Sarah

1. **Target device setup:** Do our families mostly give kids their own iPad on a **child Apple Account** (strong `.child` mode), or a shared iPad on a parent account (weaker `.individual` mode)? This affects messaging and whether `.individual` is worth supporting in the MVP.
2. **Hard vs. soft default:** Should a fully used-up day (max unlocks hit) stay locked until midnight, or allow unlimited read-to-unlock cycles?
3. **What earns time:** Raw active minutes, completed stories or sessions, or both?
4. **Multiple children per device:** The current model is per-device, not per-child. Is one child per device an acceptable MVP assumption?
5. **Remote parent control** (from the parent's phone) is much harder. Is "configure it on the child's iPad behind the PIN" acceptable for v1?

---

## Sources

Apple documentation and announcements:
- [Screen Time API documentation](https://developer.apple.com/documentation/screentimeapidocumentation)
- [FamilyControls](https://developer.apple.com/documentation/familycontrols) · [AuthorizationCenter](https://developer.apple.com/documentation/familycontrols/authorizationcenter) · [requestAuthorization(for:)](https://developer.apple.com/documentation/familycontrols/authorizationcenter/requestauthorization(for:))
- [Configuring Family Controls (Xcode)](https://developer.apple.com/documentation/xcode/configuring-family-controls)
- [ManagedSettings: connection with frameworks](https://developer.apple.com/documentation/managedsettings/connectionwithframeworks)
- [WWDC21: Meet the Screen Time API](https://developer.apple.com/wwdc21/10123) · [WWDC22: What's new in Screen Time API](https://developer.apple.com/videos/play/wwdc2022/110336/)
- [Apple Newsroom (June 2025): tools to help parents protect kids and teens](https://www.apple.com/newsroom/2025/06/apple-expands-tools-to-help-parents-protect-kids-and-teens-online)
- [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) · [Kids apps / parental gates](https://developer.apple.com/app-store/parental-gates/) · [Providing safe app experiences for families](https://developer.apple.com/news?id=db58g7r0)

Apple Developer Forums (developer reports, not official guarantees):
- Entitlement timelines: [809190](https://developer.apple.com/forums/thread/809190), [824281](https://developer.apple.com/forums/thread/824281), [826592](https://developer.apple.com/forums/thread/826592), [824845](https://developer.apple.com/forums/thread/824845), [824198](https://developer.apple.com/forums/thread/824198), [829311](https://developer.apple.com/forums/thread/829311)
- Opening the app from a shield: [766644](https://developer.apple.com/forums/thread/766644), [719905](https://developer.apple.com/forums/thread/719905), [793060](https://developer.apple.com/forums/thread/793060), [820790 (openParentApp feature request)](https://developer.apple.com/forums/thread/820790), [783532](https://developer.apple.com/forums/thread/783532)
- DeviceActivity reliability: [820956 (intervalDidEnd not firing)](https://developer.apple.com/forums/thread/820956), [840907 (premature thresholds, re-arm workaround)](https://developer.apple.com/forums/thread/840907), [737741](https://developer.apple.com/forums/thread/737741), [741810](https://developer.apple.com/forums/thread/741810), [819997](https://developer.apple.com/forums/thread/819997), [862167 (extension limits, unanswered)](https://developer.apple.com/forums/thread/862167)
- iOS 26 permission changes and regressions: [820283](https://developer.apple.com/forums/thread/820283), [794128](https://developer.apple.com/forums/thread/794128)
- App Review: [776058 (rejection for hiding apps)](https://developer.apple.com/forums/thread/776058), [822078](https://developer.apple.com/forums/thread/822078)

Market and Android:
- [ScreenCoach (kids earn screen time)](https://apps.apple.com/us/app/screencoach/id1509516221) · [Task-gated parental control app](https://apps.apple.com/us/app/id6701426470) · [AppBlock](https://apps.apple.com/app/id1515753232)
- [Common Sense Media: Apple Screen Time guide](https://www.commonsensemedia.org/articles/how-to-use-apples-screen-time-feature)
- [Flutter Screen Time plugins (reference for native bridge code)](https://pub.dev/packages/managed_settings_ios), [flutter_family_controls](https://pub.dev/documentation/flutter_family_controls/latest/)
- [Google Play: AccessibilityService policy](https://support.google.com/googleplay/android-developer/answer/10964491) · [Google Play: monitoring apps / stalkerware policy](https://support.google.com/googleplay/android-developer/answer/12955211)
- [Blocking apps on Android without AccessibilityService (dev.to)](https://dev.to/rexa/how-to-block-apps-on-android-without-an-accessibilityservice-5gog)
