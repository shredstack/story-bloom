-- D5 backfill: count stories made before the usage ledger existed.
-- See docs/proposals/app-store-launch-and-subscriptions.md → "Phase 3
-- implementation notes" → "Backfill".
--
-- One `succeeded` usage_events row (feature 'story', meta {"backfill": true})
-- for every existing story that no ledger row points at yet, so an existing
-- account doesn't get "3 more free" when enforcement starts.
--
-- Every account is backfilled, including ones that will be comped: comps are
-- inserted by hand after deploy, and a comp makes the free-tier count
-- irrelevant while it lasts. If a comp is later removed or expires, that
-- account's real history is already counted.
--
-- Idempotent: request_id is the story's own id, so a re-run hits the
-- (user_id, request_id) unique constraint and inserts nothing (`on conflict do
-- nothing`), and stories that already have a ledger row (made through the
-- Phase 1 route) are skipped by `not exists`.
--
-- Check constraints: feature 'story', status 'succeeded', access_kind 'trial'
-- (the ledger records the access kind at the time; before billing existed
-- everyone was on the free tier).
--
-- Safe on production as-is: inserts only (row locks on new rows; reads of
-- stories/children/usage_events take no blocking locks). Stories without a
-- child (child_id is nullable) belong to no account and are skipped.

insert into public.usage_events (
  user_id, child_id, feature, status, request_id, story_id, access_kind, meta, created_at, finished_at
)
select
  c.user_id,
  s.child_id,
  'story',
  'succeeded',
  s.id,
  s.id,
  'trial',
  '{"backfill": true}'::jsonb,
  coalesce(s.created_at, now()),
  coalesce(s.created_at, now())
from public.stories s
join public.children c on c.id = s.child_id
where not exists (
  select 1 from public.usage_events u where u.story_id = s.id
)
on conflict (user_id, request_id) do nothing;
