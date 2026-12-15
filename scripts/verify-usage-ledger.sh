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
C1=00000000-0000-4000-8000-00000000c001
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

cleanup() { sql -c "delete from auth.users where id in ('$U1', '$U2')" >/dev/null || true; }
trap cleanup EXIT
cleanup

sql <<SQL >/dev/null
insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('$U1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ledger-test-1@example.test', '{}', '{}', now(), now()),
  ('$U2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ledger-test-2@example.test', '{}', '{}', now(), now());
insert into public.children (id, user_id, name, age, reading_level, favorite_things)
values ('$C1', '$U1', 'Ledger Test', 6, '1st Grade', '{cats}');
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
as_user() { # user id, sql
  sql -c "begin; set local role authenticated; select set_config('request.jwt.claims', json_build_object('sub', '$1', 'role', 'authenticated')::text, true); $2; commit;" 2>&1 | grep -v '^$' | tail -1
}
check "user 2 sees none of user 1's rows" "0" "$(as_user "$U2" "select count(*) from public.usage_events where user_id = '$U1'")"
check "user 1 sees own rows" "3" "$(as_user "$U1" "select count(*) from public.usage_events where feature = 'story' and status <> 'failed'")"
INS="$(as_user "$U1" "insert into public.usage_events (user_id, feature, status, request_id, access_kind) values ('$U1', 'story', 'succeeded', gen_random_uuid(), 'trial')" || true)"
if echo "$INS" | grep -q 'permission denied\|row-level security'; then R=denied; else R="allowed: $INS"; fi
check "user can't insert into the ledger directly" "denied" "$R"

echo "5. finish_usage"
check "reserved → succeeded" "t" "$(sql -c "select public.finish_usage('$FIRST', 'succeeded', null, '{\"input_tokens\": 10}'::jsonb)")"
check "a late 'failed' can't overwrite 'succeeded'" "f" "$(sql -c "select public.finish_usage('$FIRST', 'failed', null, '{}'::jsonb)")"
check "meta merged" "10" "$(sql -c "select meta ->> 'input_tokens' from public.usage_events where id = '$FIRST'")"

echo "6. rate_limits"
check "rate_limits dropped" "" "$(sql -c "select to_regclass('public.rate_limits')")"

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
