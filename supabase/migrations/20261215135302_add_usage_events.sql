-- Usage ledger: quota counting AND cost telemetry for AI-backed features.
-- See docs/proposals/app-store-launch-and-subscriptions.md → "Data model".
--
-- Rows are written ONLY through reserve_usage() / finish_usage() below, which
-- only the service role can execute. API routes verify the session with
-- auth.getUser() first and then call them with the service-role client, so a
-- signed-in user can't call reserve_usage through PostgREST with their own
-- limits.

create table public.usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  child_id uuid references public.children on delete set null,
  feature text not null
    check (feature in ('story', 'pet_portrait', 'scavenger_verify', 'ocr')),
  status text not null default 'reserved'
    check (status in ('reserved', 'succeeded', 'failed')),
  -- Client-generated for stories (retries are idempotent); server-generated
  -- for telemetry-only features such as OCR.
  request_id uuid not null,
  -- "on delete set null": deleting a story keeps its succeeded row, so it still
  -- counts. Deleting a story never hands back a free one.
  story_id uuid references public.stories on delete set null,
  access_kind text not null check (access_kind in ('premium', 'trial')),
  -- Model ids, input/output tokens, image model/size/quality, duration_ms.
  meta jsonb not null default '{}',
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (user_id, request_id)
);

create index usage_events_user_feature_status_created_idx
  on public.usage_events (user_id, feature, status, created_at desc);

-- The recovery endpoint looks rows up by (user_id, request_id), which the
-- unique constraint's index already covers.

alter table public.usage_events enable row level security;

create policy "Users can view their own usage events"
  on public.usage_events for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- No insert/update/delete policies: writes go through the functions below.
-- Revoke the default table grants too, so a missing policy is not the only
-- thing standing between a client and the ledger.
revoke insert, update, delete, truncate on public.usage_events from anon, authenticated;

comment on table public.usage_events is
  'Usage ledger for AI features (quota counting + cost telemetry). Written only via reserve_usage/finish_usage (service role).';


-- reserve_usage ------------------------------------------------------------
--
-- Atomically decides whether a user may start one unit of `p_feature` and, when
-- it records the attempt, inserts a `reserved` row.
--
-- p_limits (built in app code: lib/billing/plans.ts):
--   {
--     "enforce":          boolean,  -- true only when BILLING_ENFORCEMENT=on
--     "trial_lifetime":   int|null, -- lifetime cap while on the free tier
--     "premium_monthly":  int|null, -- fair-use cap per UTC calendar month
--     "premium_daily":    int|null  -- fair-use cap per UTC day
--   }
--
-- Counting: `succeeded` rows, plus `reserved` rows younger than 10 minutes (an
-- in-flight generation holds its slot; a crashed one stops counting after 10
-- minutes). `failed` rows never count.
--
-- Returns jsonb:
--   { id, allowed, recorded, existing, status, story_id, access_kind, reason, used }
--   - existing: true when this request_id was already reserved (retry-safe);
--     the existing row is returned unchanged and nothing is inserted.
--   - recorded: true when a row exists for this request after the call.
--   - reason: null | 'trial_limit' | 'monthly_cap' | 'daily_cap'
--
-- A row is inserted when the attempt is allowed, or when the caller says
-- enforcement is off (enforce = false), so shadow/off still record real spend.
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

  -- Access kind.
  -- PHASE 3: `subscriptions` and `billing_comps` don't exist yet, so everyone is
  -- on the free tier ('trial'). Phase 3 will `create or replace` this function
  -- and set v_access_kind := 'premium' here when the user has an active
  -- subscriptions row or an unexpired billing_comps row. Everything below
  -- already handles both kinds.
  v_access_kind := 'trial';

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
    'reason', v_reason,
    'feature', p_feature,
    'used', jsonb_build_object('lifetime', v_used_lifetime, 'month', v_used_month, 'day', v_used_day)
  );
end;
$$;


-- finish_usage -------------------------------------------------------------
--
-- Marks a reserved row succeeded or failed, links the story, and merges cost
-- telemetry into meta. Only moves rows out of `reserved`, so it is safe to call
-- twice and a late 'failed' can never overwrite a 'succeeded'.
-- Returns true when the row was updated.
create or replace function public.finish_usage(
  p_id uuid,
  p_status text,
  p_story_id uuid,
  p_meta jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated int;
begin
  if p_status is null or p_status not in ('succeeded', 'failed') then
    raise exception 'finish_usage: status must be succeeded or failed, got %', p_status;
  end if;

  update public.usage_events
     set status = p_status,
         story_id = coalesce(p_story_id, story_id),
         meta = meta || coalesce(p_meta, '{}'::jsonb),
         finished_at = now()
   where id = p_id
     and status = 'reserved';

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;


-- Service role only. See the header comment for why.
revoke execute on function public.reserve_usage(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.finish_usage(uuid, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.reserve_usage(uuid, text, uuid, uuid, jsonb) to service_role;
grant execute on function public.finish_usage(uuid, text, uuid, jsonb) to service_role;
