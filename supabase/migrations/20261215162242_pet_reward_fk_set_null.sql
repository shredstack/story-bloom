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
-- SET NULL matches word_rescue_sessions.buddy_pet_id. Nothing in the app
-- writes pet_reward_id today, so no existing behaviour changes. Constraint
-- names are the Postgres defaults the original migrations produced.

alter table public.practice_sessions
  drop constraint if exists practice_sessions_pet_reward_id_fkey,
  add constraint practice_sessions_pet_reward_id_fkey
    foreign key (pet_reward_id) references public.pets(id) on delete set null;

alter table public.sentence_practice_sessions
  drop constraint if exists sentence_practice_sessions_pet_reward_id_fkey,
  add constraint sentence_practice_sessions_pet_reward_id_fkey
    foreign key (pet_reward_id) references public.pets(id) on delete set null;
