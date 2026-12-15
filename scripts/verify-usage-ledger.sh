#!/usr/bin/env bash
#
# Verifies the usage ledger (reserve_usage / finish_usage / usage_events) against
# the LOCAL StoryBloom database. Run after `supabase start` + `supabase migration up`:
#
#   ./scripts/verify-usage-ledger.sh
#
# Runs psql inside StoryBloom's own local DB container, so it can never touch
# another project's database or production. Creates two throwaway auth users
# and deletes them (cascading to their rows) when it exits.
#
# Checks:
#   1. 5 parallel reserve_usage calls for a trial user with 2 succeeded stories
#      and an enforcing limit of 3 → exactly 1 allowed.
#   2. A repeated request_id returns the same row.
#   3. anon and authenticated can't execute either function.
#   4. A user can't read another user's usage_events, and can't insert any.
#   5. finish_usage only moves rows out of 'reserved'.
#   6. rate_limits is gone.
#   Phase 3 (needs 20261215215703..215710):
#   7. reserve_usage says premium for an active subscription, a cancelled one
#      still inside its period, an open-ended comp and a dated comp; trial for
#      an expired subscription, a lapsed 'active' row past period_end and an
#      expired comp. A premium user is held to the fair-use cap, not the free 3.
#   8. billing_premium_source / billing_access_facts are service-role only.
#   9. subscriptions / billing_comps: users read only their own rows and can't
#      write; the service role can.
#  10. A client can't insert into stories any more (select/update/delete still work).
#  11. The D5 backfill is idempotent: re-running it inserts nothing.
set -euo pipefail

CONTAINER="${CONTAINER:-supabase_db_story-bloom}"

if ! docker inspect "$CONTAINER" >/dev/null 2>&1; then
  echo "Container $CONTAINER isn't running. Start StoryBloom's local stack with 'supabase start'." >&2
  exit 1
fi

sql() {
  docker exec -i "$CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtAX "$@"
}

if [ "$(sql -c "select count(*) from supabase_migrations.schema_migrations where version = '20261215135302'")" != "1" ]; then
  echo "The usage_events migration isn't applied here. Run 'supabase migration up' first." >&2
  exit 1
fi

U1=00000000-0000-4000-8000-00000000a001
U2=00000000-0000-4000-8000-00000000a002
U3=00000000-0000-4000-8000-00000000a003
C1=00000000-0000-4000-8000-00000000c001
C3=00000000-0000-4000-8000-00000000c003
LIMITS='{"enforce": true, "trial_lifetime": 3, "premium_monthly": 60, "premium_daily": 15}'

PASS=0
FAIL=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then
    echo "  PASS  $1"
    PASS=$((PASS + 1))
  else
    echo "  FAIL  $1 (expected '$2', got '$3')"
    FAIL=$((FAIL + 1))
  fi
}

cleanup() { sql -c "delete from auth.users where id in ('$U1', '$U2', '$U3')" >/dev/null || true; }
trap cleanup EXIT
cleanup

sql <<SQL >/dev/null
insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('$U1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ledger-test-1@example.test', '{}', '{}', now(), now()),
  ('$U2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ledger-test-2@example.test', '{}', '{}', now(), now()),
  ('$U3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ledger-test-3@example.test', '{}', '{}', now(), now());
insert into public.children (id, user_id, name, age, reading_level, favorite_things)
values ('$C1', '$U1', 'Ledger Test', 6, '1st Grade', '{cats}'),
       ('$C3', '$U3', 'Billing Test', 7, '2nd Grade', '{dogs}');
insert into public.usage_events (user_id, child_id, feature, status, request_id, access_kind)
values
  ('$U1', '$C1', 'story', 'succeeded', gen_random_uuid(), 'trial'),
  ('$U1', '$C1', 'story', 'succeeded', gen_random_uuid(), 'trial');
SQL

echo "1. Concurrency: 5 parallel reservations, 2 of 3 free stories used"
TMP="$(mktemp -d)"
for i in 1 2 3 4 5; do
  sql -c "select public.reserve_usage('$U1', 'story', gen_random_uuid(), '$C1', '$LIMITS'::jsonb) ->> 'allowed'" >"$TMP/$i" &
done
wait
ALLOWED="$(cat "$TMP"/* | grep -c '^true$' || true)"
rm -rf "$TMP"
check "exactly 1 allowed" "1" "$ALLOWED"
check "exactly 1 reserved row inserted (blocked calls insert nothing when enforcing)" "1" \
  "$(sql -c "select count(*) from public.usage_events where user_id = '$U1' and status = 'reserved'")"

echo "2. Idempotency"
REQ=00000000-0000-4000-8000-00000000e001
FIRST="$(sql -c "select public.reserve_usage('$U2', 'ocr', '$REQ', null, '{\"enforce\": false}'::jsonb) ->> 'id'")"
SECOND="$(sql -c "select public.reserve_usage('$U2', 'ocr', '$REQ', null, '{\"enforce\": false}'::jsonb)::text")"
check "repeat returns the same row id" "$FIRST" "$(sql -c "select ('$SECOND'::jsonb ->> 'id')")"
check "repeat is flagged existing" "true" "$(sql -c "select ('$SECOND'::jsonb ->> 'existing')")"
check "only one row for the request id" "1" \
  "$(sql -c "select count(*) from public.usage_events where user_id = '$U2' and request_id = '$REQ'")"

echo "3. Function grants"
for role in anon authenticated; do
  for fn in "reserve_usage('$U1', 'story', gen_random_uuid(), null, '{}'::jsonb)" \
            "finish_usage('$FIRST', 'failed', null, '{}'::jsonb)"; do
    OUT="$(sql -c "set role $role; select public.$fn" 2>&1 || true)"
    if echo "$OUT" | grep -q 'permission denied'; then R=denied; else R="allowed: $OUT"; fi
    check "$role can't call ${fn%%(*}" "denied" "$R"
  done
done

echo "4. Row level security"
as_user() { # user id, sql → the last stdout line (stderr dropped: it interleaves unpredictably)
  sql -c "begin; set local role authenticated; select set_config('request.jwt.claims', json_build_object('sub', '$1', 'role', 'authenticated')::text, true); $2; commit;" 2>/dev/null | grep -v '^$' | tail -1 || true
}
as_user_denied() { # user id, sql → "denied" when Postgres refused it, else "allowed: …"
  local out
  out="$(sql -c "begin; set local role authenticated; select set_config('request.jwt.claims', json_build_object('sub', '$1', 'role', 'authenticated')::text, true); $2; commit;" 2>&1 || true)"
  if echo "$out" | grep -q 'permission denied\|row-level security'; then echo denied; else echo "allowed: $(echo "$out" | tail -1)"; fi
}
check "user 2 sees none of user 1's rows" "0" "$(as_user "$U2" "select count(*) from public.usage_events where user_id = '$U1'")"
check "user 1 sees own rows" "3" "$(as_user "$U1" "select count(*) from public.usage_events where feature = 'story' and status <> 'failed'")"
check "user can't insert into the ledger directly" "denied" \
  "$(as_user_denied "$U1" "insert into public.usage_events (user_id, feature, status, request_id, access_kind) values ('$U1', 'story', 'succeeded', gen_random_uuid(), 'trial')")"

echo "5. finish_usage"
check "reserved → succeeded" "t" "$(sql -c "select public.finish_usage('$FIRST', 'succeeded', null, '{\"input_tokens\": 10}'::jsonb)")"
check "a late 'failed' can't overwrite 'succeeded'" "f" "$(sql -c "select public.finish_usage('$FIRST', 'failed', null, '{}'::jsonb)")"
check "meta merged" "10" "$(sql -c "select meta ->> 'input_tokens' from public.usage_events where id = '$FIRST'")"

echo "6. rate_limits"
check "rate_limits dropped" "" "$(sql -c "select to_regclass('public.rate_limits')")"

if [ "$(sql -c "select count(*) from supabase_migrations.schema_migrations where version in ('20261215215703', '20261215215705', '20261215215708', '20261215215710')")" != "4" ]; then
  echo
  echo "Phase 3 billing migrations aren't applied here; skipping checks 7-11."
  echo
  echo "$PASS passed, $FAIL failed"
  [ "$FAIL" -eq 0 ]
  exit
fi

# U3: a free-tier user with all 3 free stories used.
sql -c "insert into public.usage_events (user_id, child_id, feature, status, request_id, access_kind)
        select '$U3', '$C3', 'story', 'succeeded', gen_random_uuid(), 'trial' from generate_series(1, 3)" >/dev/null
kind() { # → access_kind|allowed|premium_source for one enforcing story reservation (recorded only when allowed)
  sql -c "select r ->> 'access_kind', r ->> 'allowed', coalesce(r ->> 'premium_source', '-')
            from (select public.reserve_usage('$U3', 'story', gen_random_uuid(), '$C3', '$LIMITS'::jsonb) r) x" | tr -d ' '
}
reset_u3() { sql -c "delete from public.subscriptions where user_id = '$U3'; delete from public.billing_comps where user_id = '$U3';
                     delete from public.usage_events where user_id = '$U3' and status = 'reserved'" >/dev/null; }
sub() { # status, period_end sql, will_renew
  sql -c "insert into public.subscriptions (user_id, entitlement_id, product_id, store, status, period_start, period_end, will_renew)
          values ('$U3', 'storybloom_premium', 'storybloom_premium_monthly', 'app_store', '$1', now() - interval '20 days', $2, $3)" >/dev/null
}

echo "7. reserve_usage: who is Premium"
reset_u3
check "no subscription or comp, 3 used → trial, blocked" "trial|false|-" "$(kind)"
sub active "now() + interval '10 days'" true
check "active subscription → premium" "premium|true|subscription" "$(kind)"
reset_u3; sub active "now() + interval '10 days'" false
check "cancelled (will_renew false) but inside its period → premium" "premium|true|subscription" "$(kind)"
reset_u3; sub in_grace_period "now() + interval '3 days'" true
check "billing grace period → premium" "premium|true|subscription" "$(kind)"
reset_u3; sub expired "now() - interval '1 day'" false
check "expired subscription → trial, blocked" "trial|false|-" "$(kind)"
reset_u3; sub active "now() - interval '1 minute'" true
check "an 'active' row past period_end (missed EXPIRATION) → trial" "trial|false|-" "$(kind)"
reset_u3; sql -c "insert into public.subscriptions (user_id, entitlement_id, status, period_end) values ('$U3', 'some_other_entitlement', 'active', now() + interval '1 day')" >/dev/null
check "another entitlement doesn't count" "trial|false|-" "$(kind)"
reset_u3; sql -c "insert into public.billing_comps (user_id, reason) values ('$U3', 'family')" >/dev/null
check "open-ended comp → premium" "premium|true|comp" "$(kind)"
reset_u3; sql -c "insert into public.billing_comps (user_id, reason, expires_at) values ('$U3', 'tester', now() + interval '30 days')" >/dev/null
check "dated comp → premium" "premium|true|comp" "$(kind)"
reset_u3; sql -c "insert into public.billing_comps (user_id, reason, expires_at) values ('$U3', 'tester', now() - interval '1 day')" >/dev/null
check "expired comp → trial, blocked" "trial|false|-" "$(kind)"
reset_u3; sql -c "insert into public.billing_comps (user_id, reason) values ('$U3', 'family')" >/dev/null
sql -c "insert into public.usage_events (user_id, child_id, feature, status, request_id, access_kind)
        select '$U3', '$C3', 'story', 'succeeded', gen_random_uuid(), 'premium' from generate_series(1, 12)" >/dev/null
check "premium is held to the daily fair-use cap (15)" "premium|false|comp" "$(kind)"
check "...and reports daily_cap" "daily_cap" \
  "$(sql -c "select public.reserve_usage('$U3', 'story', gen_random_uuid(), '$C3', '$LIMITS'::jsonb) ->> 'reason'")"
sql -c "delete from public.usage_events where user_id = '$U3' and access_kind = 'premium'" >/dev/null
check "billing_access_facts reports the comp and counts" '{"comp": {"reason": "family", "expires_at": null}, "stories": {"day": 3, "month": 3, "in_flight": 0, "succeeded": 3}, "subscription": null}' \
  "$(sql -c "select public.billing_access_facts('$U3', 'storybloom_premium')")"
reset_u3

echo "8. Billing function grants"
for role in anon authenticated; do
  for fn in "billing_premium_source('$U3', 'storybloom_premium')" "billing_access_facts('$U3', 'storybloom_premium')"; do
    OUT="$(sql -c "set role $role; select public.$fn" 2>&1 || true)"
    if echo "$OUT" | grep -q 'permission denied'; then R=denied; else R="allowed: $OUT"; fi
    check "$role can't call ${fn%%(*}" "denied" "$R"
  done
done
check "service_role can call billing_access_facts" "t" \
  "$(sql -c "set role service_role; select public.billing_access_facts('$U3', 'storybloom_premium') is not null")"

echo "9. subscriptions / billing_comps RLS"
sub active "now() + interval '10 days'" true
sql -c "insert into public.billing_comps (user_id, reason) values ('$U3', 'family')" >/dev/null
check "user 3 sees own subscription" "1" "$(as_user "$U3" "select count(*) from public.subscriptions")"
check "user 3 sees own comp" "1" "$(as_user "$U3" "select count(*) from public.billing_comps")"
check "user 2 sees neither" "0|0" "$(as_user "$U2" "select (select count(*) from public.subscriptions) || '|' || (select count(*) from public.billing_comps)")"
for stmt in \
  "insert into public.subscriptions (user_id, entitlement_id, status) values ('$U2', 'storybloom_premium', 'active')" \
  "update public.subscriptions set period_end = now() + interval '10 years' where user_id = '$U3'" \
  "insert into public.billing_comps (user_id, reason) values ('$U2', 'self-granted')" \
  "delete from public.billing_comps where user_id = '$U3'"; do
  check "user can't: ${stmt:0:60}…" "denied" "$(as_user_denied "$U3" "$stmt")"
done
OUT="$(sql -c "set role anon; select count(*) from public.subscriptions" 2>&1 || true)"
if echo "$OUT" | grep -q 'permission denied'; then R=denied; else R="allowed: $OUT"; fi
check "anon can't read subscriptions" "denied" "$R"
check "service_role can upsert a subscription" "t" \
  "$(sql -c "set role service_role; insert into public.subscriptions (user_id, entitlement_id, status) values ('$U3', 'storybloom_premium', 'expired')
             on conflict (user_id, entitlement_id) do update set status = excluded.status returning status = 'expired'")"
reset_u3

echo "10. stories insert"
check "a client can't insert a story directly" "denied" \
  "$(as_user_denied "$U3" "insert into public.stories (child_id, title, content) values ('$C3', 'Sneaky', 'Free story')")"
S3="$(sql -c "insert into public.stories (child_id, title, content) values ('$C3', 'Server story', 'Saved by the server') returning id")"
check "a client can still read its stories" "1" "$(as_user "$U3" "select count(*) from public.stories where id = '$S3'")"
check "...favourite them" "1" "$(as_user "$U3" "with u as (update public.stories set is_favorited = true where id = '$S3' returning 1) select count(*) from u")"
check "...and delete them" "1" "$(as_user "$U3" "with d as (delete from public.stories where id = '$S3' returning 1) select count(*) from d")"

echo "11. D5 backfill"
S4="$(sql -c "insert into public.stories (child_id, title, content) values ('$C3', 'Old story', 'From before the ledger') returning id")"
BACKFILL="$(dirname "$0")/../supabase/migrations/20261215215708_backfill_story_usage_events.sql"
sql < "$BACKFILL" >/dev/null
check "a story without a ledger row gets one succeeded backfill row" "1|succeeded|trial|true" \
  "$(sql -c "select count(*) || '|' || min(status) || '|' || min(access_kind) || '|' || bool_and((meta ->> 'backfill')::boolean) from public.usage_events where story_id = '$S4'")"
BEFORE="$(sql -c "select count(*) from public.usage_events")"
sql < "$BACKFILL" >/dev/null
check "re-running the backfill inserts nothing" "$BEFORE" "$(sql -c "select count(*) from public.usage_events")"
check "the backfilled story counts toward the free tier" "4" \
  "$(sql -c "select public.billing_access_facts('$U3', 'storybloom_premium') -> 'stories' ->> 'succeeded'")"

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
