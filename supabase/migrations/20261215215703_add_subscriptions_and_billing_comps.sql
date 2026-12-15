-- Billing state: RevenueCat subscriptions and hand-granted comps.
-- See docs/proposals/app-store-launch-and-subscriptions.md → "Data model" and
-- "Phase 3 implementation notes".
--
-- Both tables are written ONLY with the service role:
--   - subscriptions: by the RevenueCat webhook (app/api/revenuecat/webhook).
--   - billing_comps: by scripts/comp-account.ts or the SQL editor (runbook).
-- A signed-in user can read their own rows and nothing else.
--
-- Safe on production as-is: two new, empty tables. No existing table is
-- touched, so no lock on anything users hit.

-- subscriptions --------------------------------------------------------------

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  -- RevenueCat entitlement: 'storybloom_premium' (lib/billing/ids.ts).
  entitlement_id text not null,
  -- The product the customer holds NOW (from the subscriber snapshot, not the
  -- event, which names the old product on a plan change).
  product_id text,
  -- RevenueCat store: app_store | play_store | promotional | rc_billing | ...
  store text,
  -- What the webhook writes (lib/revenuecat/server.ts entitlementStatesFrom):
  --   active          - paid through period_end (a cancelled subscriber stays
  --                     'active' with will_renew = false until period_end)
  --   in_grace_period - a billing problem; access continues while the store
  --                     retries, and period_end is the grace period's end
  --   expired         - no access
  status text not null check (status in ('active', 'in_grace_period', 'expired')),
  period_start timestamptz,
  -- Null only for a non-expiring (lifetime/promotional) entitlement.
  period_end timestamptz,
  will_renew boolean,
  rc_user_id text,
  -- The entitlement and subscription objects from the snapshot, for support.
  -- Never the whole subscriber: that carries subscriber attributes.
  raw_snapshot jsonb not null default '{}',
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, entitlement_id)
);

comment on table public.subscriptions is
  'RevenueCat entitlement state per user, written only by the RevenueCat webhook (service role).';

alter table public.subscriptions enable row level security;

create policy "Users can view their own subscriptions"
  on public.subscriptions for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- No insert/update/delete policies. Grants are explicit so a fresh environment
-- (where the CLI no longer grants table privileges by default) matches
-- production, and so a missing policy is never the only thing stopping a write.
revoke all on table public.subscriptions from public, anon, authenticated;
grant select on table public.subscriptions to authenticated;
grant select, insert, update, delete on table public.subscriptions to service_role;

-- billing_comps --------------------------------------------------------------

create table public.billing_comps (
  user_id uuid primary key references auth.users on delete cascade,
  -- Free text, e.g. 'family', 'tester', 'support'. Never an email or name.
  reason text not null check (length(trim(reason)) > 0),
  -- Null: never expires.
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

comment on table public.billing_comps is
  'Premium granted by hand (family, testers, support goodwill). Written only with the service role (scripts/comp-account.ts or the SQL editor).';

alter table public.billing_comps enable row level security;

create policy "Users can view their own comp"
  on public.billing_comps for select
  to authenticated
  using ((select auth.uid()) = user_id);

revoke all on table public.billing_comps from public, anon, authenticated;
grant select on table public.billing_comps to authenticated;
grant select, insert, update, delete on table public.billing_comps to service_role;
