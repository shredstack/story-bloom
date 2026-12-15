-- Account deletion (spec Phase 2), part 2.
--
-- 1. Validate the pet_reward_id constraints added NOT VALID in
--    20261215162242_pet_reward_fk_set_null.sql. VALIDATE takes only
--    SHARE UPDATE EXCLUSIVE on the session tables, so reads and writes carry on
--    while existing rows are checked.
--
-- 2. Index stories.illustrations for containment lookups. Account deletion asks,
--    for each illustration URL in the account, whether a story outside the
--    account also names it (lib/account/server.ts, urlsReferencedOutsideAccount:
--    `illustrations @> '[{"imageUrl": "..."}]'`). Without this index every one of
--    those is a full scan of all stories. jsonb_path_ops supports @> and is
--    smaller than the default jsonb_ops.

set lock_timeout = '5s';

alter table public.practice_sessions
  validate constraint practice_sessions_pet_reward_id_fkey;

alter table public.sentence_practice_sessions
  validate constraint sentence_practice_sessions_pet_reward_id_fkey;

create index if not exists stories_illustrations_path_ops_idx
  on public.stories using gin (illustrations jsonb_path_ops);
