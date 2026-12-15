-- Account deletion (spec Phase 2): make pet_reward_id stop blocking a pet's deletion.
--
-- practice_sessions.pet_reward_id and sentence_practice_sessions.pet_reward_id
-- were declared `REFERENCES pets(id)` with no ON DELETE action (NO ACTION).
-- Every other row an account owns cascades from auth.users, but a NO ACTION
-- reference from a row OUTSIDE the account makes `auth.admin.deleteUser` fail
-- with a foreign-key violation, forever. The RLS policies on both tables check
-- only child_id, so any signed-in user can set pet_reward_id on their own
-- session to any pet id (pet ids appear in public pet-portrait URLs).
--
-- SET NULL matches word_rescue_sessions.buddy_pet_id. No app code writes
-- pet_reward_id today, so the column is null in practice: a non-null value can
-- only come from a client writing to the table directly through the API, which
-- is exactly the cross-account case this closes. No existing behaviour changes.
-- Constraint names are the Postgres defaults the original migrations produced.
--
-- Locking: the constraints are added NOT VALID, so this file only takes brief
-- catalog locks and scans nothing. The next migration validates them under a
-- weaker lock (it must be a separate file: each migration runs in one
-- transaction, which would otherwise hold ACCESS EXCLUSIVE through validation).
-- NOT VALID constraints are still enforced for every new insert and update.

set lock_timeout = '5s';

alter table public.practice_sessions
  drop constraint if exists practice_sessions_pet_reward_id_fkey,
  add constraint practice_sessions_pet_reward_id_fkey
    foreign key (pet_reward_id) references public.pets(id) on delete set null not valid;

alter table public.sentence_practice_sessions
  drop constraint if exists sentence_practice_sessions_pet_reward_id_fkey,
  add constraint sentence_practice_sessions_pet_reward_id_fkey
    foreign key (pet_reward_id) references public.pets(id) on delete set null not valid;

-- ON DELETE SET NULL makes every pet delete (account deletion cascades
-- children -> pets) look up referencing rows. Postgres doesn't index FK
-- referencing columns, so without these each pet delete would scan both tables.
-- Partial: the column is almost always null.
create index if not exists practice_sessions_pet_reward_id_idx
  on public.practice_sessions (pet_reward_id) where pet_reward_id is not null;

create index if not exists sentence_practice_sessions_pet_reward_id_idx
  on public.sentence_practice_sessions (pet_reward_id) where pet_reward_id is not null;
