-- Stories are created only by the server (POST /api/generate-story, with the
-- service role, after reserve_usage). Deferred from Phase 1: see
-- docs/proposals/app-store-launch-and-subscriptions.md → "Phase 1
-- implementation notes" → "`stories` insert policy".
--
-- Without this, a signed-in client could insert stories straight through
-- PostgREST and skip the ledger. Nothing in the client inserts stories any
-- more (lib/hooks/useStories.ts only selects, updates and deletes), and a tab
-- still running the pre-Phase-1 client already gets 400 `client_outdated` from
-- generate-story, so it can't reach the old insert path either.
--
-- Select, update and delete policies are unchanged (the Library needs them).
-- Safe on production as-is: a catalog change with a brief ACCESS EXCLUSIVE lock
-- on `stories`. The lock timeout makes it fail fast (and the deploy job retry
-- cleanly) instead of queueing behind a long query and stalling the Library.
--
-- To undo (emergency only: it reopens the ledger bypass). Policy text is from
-- 0001_initial_schema.sql:
--
--   grant insert on table public.stories to authenticated;
--   create policy "Users can insert stories for their children"
--     on public.stories for insert
--     with check (child_id in (select id from public.children where user_id = auth.uid()));

set lock_timeout = '5s';

drop policy if exists "Users can insert stories for their children" on public.stories;

-- Belt and braces: with RLS on and no insert policy an insert already fails,
-- but revoking the privilege means a future permissive policy can't silently
-- reopen it. The service role keeps its insert grant.
revoke insert on table public.stories from anon, authenticated;
