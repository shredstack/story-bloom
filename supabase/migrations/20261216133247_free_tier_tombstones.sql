-- Free-tier tombstones: deleting an account and signing up again with the same
-- email no longer hands out 3 more free stories (and fresh free game caps).
-- See docs/proposals/app-store-launch-and-subscriptions.md → "Phase 5
-- implementation notes" → "Free-tier tombstones".
--
-- How it works:
--   • BEFORE DELETE on auth.users: count the account's succeeded free-tier
--     usage per counted feature, capped at the free allowance, and keep it
--     under sha256(lower(trim(email))). Nothing else about the account is kept.
--   • AFTER INSERT on auth.users: if the new account's email has a tombstone,
--     insert that many `succeeded` usage_events rows (meta {"carried_over":
--     true}, dated when the old account was deleted). reserve_usage and
--     billing_access_facts count them like any other row, so neither function
--     changes.
--
-- Both triggers fail open: any error is logged as a warning and the delete or
-- signup goes ahead without a tombstone. A billing nicety must never block
-- account deletion (Apple 5.1.1(v)) or signup.
--
-- Limits it doesn't try to close: a different email (including plus-aliases)
-- is a different account, and an email changed after signup isn't re-checked.
--
-- Safe on production as-is: a new table, new functions, and two new triggers on
-- auth.users (creating a trigger takes a brief SHARE ROW EXCLUSIVE lock).
-- Re-runnable.

set lock_timeout = '5s';

create table if not exists public.free_tier_tombstones (
  email_sha256 text primary key check (email_sha256 ~ '^[0-9a-f]{64}$'),
  story int not null default 0 check (story >= 0),
  pet_portrait int not null default 0 check (pet_portrait >= 0),
  scavenger_verify int not null default 0 check (scavenger_verify >= 0),
  -- When the most recent account with this email was deleted. Carried rows
  -- are dated with it.
  deleted_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

comment on table public.free_tier_tombstones is
  'Free-tier usage kept after account deletion, keyed by sha256(lower(trim(email))), so re-signing up does not reset the free allowance. Written only by auth.users triggers.';

alter table public.free_tier_tombstones enable row level security;
-- No policies: nobody but the service role (and the triggers) reads or writes it.
revoke all on public.free_tier_tombstones from anon, authenticated;
grant select, insert, update, delete on public.free_tier_tombstones to service_role;


-- The free allowance per counted feature. Must match FREE_STORY_LIMIT and
-- FREE_GAME_CAPS in lib/billing/plans.ts (pinned by
-- lib/billing/tombstones.test.ts). Only this much is ever carried over.
create or replace function public.free_tier_carry_caps()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{"story": 3, "pet_portrait": 1, "scavenger_verify": 20}'::jsonb
$$;

-- The tombstone key: hex sha256 of the trimmed, lower-cased email; null for
-- no email.
create or replace function public.free_tier_email_hash(p_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when nullif(btrim(coalesce(p_email, '')), '') is null then null
    else encode(sha256(convert_to(lower(btrim(p_email)), 'UTF8')), 'hex')
  end
$$;


create or replace function public.free_tier_tombstone_on_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text := public.free_tier_email_hash(old.email);
  v_caps jsonb := public.free_tier_carry_caps();
  v_story int;
  v_pet int;
  v_scavenger int;
begin
  if v_hash is null then
    return old;
  end if;

  -- BEFORE DELETE: the account's usage_events rows haven't cascaded yet.
  -- Rows carried over from an earlier account count too, so repeated
  -- delete-and-re-signup cycles never get below the first account's usage.
  select
    least(count(*) filter (where feature = 'story'), (v_caps ->> 'story')::int),
    least(count(*) filter (where feature = 'pet_portrait'), (v_caps ->> 'pet_portrait')::int),
    least(count(*) filter (where feature = 'scavenger_verify'), (v_caps ->> 'scavenger_verify')::int)
    into v_story, v_pet, v_scavenger
    from public.usage_events
   where user_id = old.id
     and status = 'succeeded'
     and feature in ('story', 'pet_portrait', 'scavenger_verify');

  if v_story + v_pet + v_scavenger = 0 then
    return old;
  end if;

  insert into public.free_tier_tombstones as t
    (email_sha256, story, pet_portrait, scavenger_verify, deleted_at)
  values (v_hash, v_story, v_pet, v_scavenger, now())
  on conflict (email_sha256) do update set
    story = greatest(t.story, excluded.story),
    pet_portrait = greatest(t.pet_portrait, excluded.pet_portrait),
    scavenger_verify = greatest(t.scavenger_verify, excluded.scavenger_verify),
    deleted_at = excluded.deleted_at;

  return old;
exception when others then
  raise warning 'free_tier_tombstone_on_delete: % (%)', sqlerrm, sqlstate;
  return old;
end
$$;

create or replace function public.free_tier_tombstone_on_signup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_t public.free_tier_tombstones%rowtype;
begin
  select * into v_t
    from public.free_tier_tombstones
   where email_sha256 = public.free_tier_email_hash(new.email);
  if not found then
    return new;
  end if;

  insert into public.usage_events
    (user_id, feature, status, request_id, access_kind, meta, created_at, finished_at)
  select new.id, f.feature, 'succeeded', gen_random_uuid(), 'trial',
         '{"carried_over": true}'::jsonb, v_t.deleted_at, v_t.deleted_at
    from (values
      ('story', v_t.story),
      ('pet_portrait', v_t.pet_portrait),
      ('scavenger_verify', v_t.scavenger_verify)
    ) as f(feature, n)
    cross join lateral generate_series(1, f.n);

  return new;
exception when others then
  raise warning 'free_tier_tombstone_on_signup: % (%)', sqlerrm, sqlstate;
  return new;
end
$$;

-- None of these is an API: no PostgREST role may call them.
revoke execute on function public.free_tier_carry_caps() from public, anon, authenticated;
revoke execute on function public.free_tier_email_hash(text) from public, anon, authenticated;
revoke execute on function public.free_tier_tombstone_on_delete() from public, anon, authenticated;
revoke execute on function public.free_tier_tombstone_on_signup() from public, anon, authenticated;
grant execute on function public.free_tier_carry_caps() to service_role;
grant execute on function public.free_tier_email_hash(text) to service_role;

drop trigger if exists free_tier_tombstone_on_delete on auth.users;
create trigger free_tier_tombstone_on_delete
  before delete on auth.users
  for each row execute function public.free_tier_tombstone_on_delete();

drop trigger if exists free_tier_tombstone_on_signup on auth.users;
create trigger free_tier_tombstone_on_signup
  after insert on auth.users
  for each row execute function public.free_tier_tombstone_on_signup();
