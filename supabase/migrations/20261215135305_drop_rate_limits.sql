-- Drop the unused rate_limits table (added in 20251218195405_add_rate_limiting).
--
-- Nothing in the app reads or writes it, and its insert policy
-- (WITH CHECK (true)) let any signed-in user insert rows for any user_id.
-- usage_events (20261215135302_add_usage_events) replaces it.
--
-- Dropping the table also drops its policies and index.

drop table if exists public.rate_limits;
