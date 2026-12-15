-- Phase 3: reserve_usage learns who is Premium.
-- See docs/proposals/app-store-launch-and-subscriptions.md → "Phase 3
-- implementation notes" → "Active".
--
-- Replaces step 3 of reserve_usage (20261215135302_add_usage_events.sql), which
-- set access_kind := 'trial' for everyone. Everything else in the function is
-- unchanged. Safe on production as-is: `create or replace` of two functions,
-- no table is touched.
--
-- "Premium" means EITHER:
--   - a subscriptions row for the Premium entitlement whose status is
--     'active' or 'in_grace_period' AND whose period_end is null or later than
--     now(). A cancelled subscriber keeps status 'active' (will_renew = false)
--     until period_end, so they stay Premium until then. A row the webhook
--     never got to mark 'expired' still stops counting at period_end.
--   - a billing_comps row whose expires_at is null or later than now().
--
-- lib/billing/access.ts (isSubscriptionActive / isCompActive) applies the
-- same rule in TypeScript for GET /api/billing/access; keep the two in step.

create or replace function public.billing_premium_source(
  p_user_id uuid,
  p_entitlement_id text
)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (
      select 1
        from public.subscriptions s
       where s.user_id = p_user_id
         and s.entitlement_id = p_entitlement_id
         and s.status in ('active', 'in_grace_period')
         and (s.period_end is null or s.period_end > now())
    ) then 'subscription'
    when exists (
      select 1
        from public.billing_comps c
       where c.user_id = p_user_id
         and (c.expires_at is null or c.expires_at > now())
    ) then 'comp'
    else null
  end
$$;

comment on function public.billing_premium_source(uuid, text) is
  'subscription | comp | null: why a user is Premium right now. Service role only.';

revoke execute on function public.billing_premium_source(uuid, text) from public, anon, authenticated;
grant execute on function public.billing_premium_source(uuid, text) to service_role;


-- billing_access_facts -------------------------------------------------------
--
-- Everything lib/billing/access.ts needs to decide a user's access, in ONE
-- round trip (requireAccess runs on every gated request). Returns facts, not
-- a decision; the decision is TypeScript's (unit-tested).
--
--   {
--     "subscription": { entitlement_id, product_id, store, status,
--                       period_start, period_end, will_renew } | null,
--     "comp":         { reason, expires_at } | null,
--     "stories":      { "succeeded": int,  -- lifetime, succeeded only
--                       "in_flight": int,  -- reserved, younger than 10 minutes
--                       "month": int,      -- succeeded + in flight, this UTC month
--                       "day": int }       -- succeeded + in flight, this UTC day
--   }
--
-- month/day count exactly what reserve_usage counts for the fair-use caps.
create or replace function public.billing_access_facts(
  p_user_id uuid,
  p_entitlement_id text
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'subscription', (
      select jsonb_build_object(
        'entitlement_id', s.entitlement_id,
        'product_id', s.product_id,
        'store', s.store,
        'status', s.status,
        'period_start', s.period_start,
        'period_end', s.period_end,
        'will_renew', s.will_renew
      )
        from public.subscriptions s
       where s.user_id = p_user_id
         and s.entitlement_id = p_entitlement_id
    ),
    'comp', (
      select jsonb_build_object('reason', c.reason, 'expires_at', c.expires_at)
        from public.billing_comps c
       where c.user_id = p_user_id
    ),
    'stories', (
      select jsonb_build_object(
        'succeeded', count(*) filter (where u.status = 'succeeded'),
        'in_flight', count(*) filter (where u.status = 'reserved'),
        'month', count(*) filter (
          where u.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
        ),
        'day', count(*) filter (
          where u.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'
        )
      )
        from public.usage_events u
       where u.user_id = p_user_id
         and u.feature = 'story'
         and (
           u.status = 'succeeded'
           or (u.status = 'reserved' and u.created_at > now() - interval '10 minutes')
         )
    )
  )
$$;

comment on function public.billing_access_facts(uuid, text) is
  'Subscription row, comp row and story counts for lib/billing/access.ts, in one call. Service role only.';

revoke execute on function public.billing_access_facts(uuid, text) from public, anon, authenticated;
grant execute on function public.billing_access_facts(uuid, text) to service_role;


-- reserve_usage ------------------------------------------------------------
--
-- p_limits gains one optional key:
--   "premium_entitlement": text  -- ENTITLEMENT_ID from lib/billing/ids.ts.
-- When absent (an app deploy older than this migration) it falls back to
-- 'storybloom_premium'; lib/billing/ids.test.ts checks the two agree.
--
-- The result gains "premium_source": 'subscription' | 'comp' | null.
-- Everything else is exactly as documented in 20261215135302_add_usage_events.sql.
create or replace function public.reserve_usage(
  p_user_id uuid,
  p_feature text,
  p_request_id uuid,
  p_child_id uuid,
  p_limits jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.usage_events%rowtype;
  v_enforce boolean := coalesce((p_limits ->> 'enforce')::boolean, false);
  v_trial_lifetime int := (p_limits ->> 'trial_lifetime')::int;
  v_premium_monthly int := (p_limits ->> 'premium_monthly')::int;
  v_premium_daily int := (p_limits ->> 'premium_daily')::int;
  v_entitlement text := coalesce(nullif(p_limits ->> 'premium_entitlement', ''), 'storybloom_premium');
  v_premium_source text;
  v_access_kind text;
  v_used_lifetime int;
  v_used_month int;
  v_used_day int;
  v_reason text := null;
  v_allowed boolean;
  v_id uuid;
begin
  if p_user_id is null or p_request_id is null or p_feature is null then
    raise exception 'reserve_usage: user, feature and request id are required';
  end if;

  -- One reservation at a time per user: three tabs pressing Generate together
  -- can't all slip under the limit. Released at the end of the transaction.
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  -- Idempotent on request_id: a retry gets the original row back.
  select * into v_existing
    from public.usage_events
   where user_id = p_user_id and request_id = p_request_id;

  if found then
    return jsonb_build_object(
      'id', v_existing.id,
      'allowed', v_existing.status <> 'failed',
      'recorded', true,
      'existing', true,
      'status', v_existing.status,
      'story_id', v_existing.story_id,
      'access_kind', v_existing.access_kind,
      'reason', null,
      'feature', v_existing.feature
    );
  end if;

  if p_child_id is not null and not exists (
    select 1 from public.children c where c.id = p_child_id and c.user_id = p_user_id
  ) then
    raise exception 'reserve_usage: child % does not belong to user', p_child_id;
  end if;

  -- Access kind (Phase 3): an active subscription or an unexpired comp is
  -- Premium; everyone else is on the free tier.
  v_premium_source := public.billing_premium_source(p_user_id, v_entitlement);
  v_access_kind := case when v_premium_source is null then 'trial' else 'premium' end;

  select
    count(*),
    count(*) filter (where created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'),
    count(*) filter (where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc')
    into v_used_lifetime, v_used_month, v_used_day
    from public.usage_events
   where user_id = p_user_id
     and feature = p_feature
     and (
       status = 'succeeded'
       or (status = 'reserved' and created_at > now() - interval '10 minutes')
     );

  if v_access_kind = 'trial' then
    if v_trial_lifetime is not null and v_used_lifetime >= v_trial_lifetime then
      v_reason := 'trial_limit';
    end if;
  else
    if v_premium_daily is not null and v_used_day >= v_premium_daily then
      v_reason := 'daily_cap';
    elsif v_premium_monthly is not null and v_used_month >= v_premium_monthly then
      v_reason := 'monthly_cap';
    end if;
  end if;

  v_allowed := v_reason is null;

  if v_allowed or not v_enforce then
    insert into public.usage_events (user_id, child_id, feature, status, request_id, access_kind, meta)
    values (
      p_user_id, p_child_id, p_feature, 'reserved', p_request_id, v_access_kind,
      case when v_allowed then '{}'::jsonb else jsonb_build_object('would_block', v_reason) end
    )
    returning id into v_id;
  end if;

  return jsonb_build_object(
    'id', v_id,
    'allowed', v_allowed,
    'recorded', v_id is not null,
    'existing', false,
    'status', case when v_id is null then null else 'reserved' end,
    'story_id', null,
    'access_kind', v_access_kind,
    'premium_source', v_premium_source,
    'reason', v_reason,
    'feature', p_feature,
    'used', jsonb_build_object('lifetime', v_used_lifetime, 'month', v_used_month, 'day', v_used_day)
  );
end;
$$;

-- Still service role only (create or replace keeps grants, but say it again so
-- this file alone states the contract).
revoke execute on function public.reserve_usage(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.reserve_usage(uuid, text, uuid, uuid, jsonb) to service_role;
