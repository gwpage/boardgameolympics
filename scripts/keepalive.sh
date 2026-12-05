#!/usr/bin/env bash
#
# scripts/keepalive.sh: pings Supabase so the free-tier project isn't paused
# (ISSUE-031, ADR-004).
#
# Supabase pauses a free project after 7 days without activity, and this site
# sits idle for months between events. .github/workflows/keepalive.yml runs
# this every 3 days. It calls get_public_event_info() (ADR-016), the one
# database function signed-out visitors may call, so the ping reaches the
# database itself and reads nothing private.
#
# Usage:
#   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_PUBLISHABLE_KEY=sb_publishable_… scripts/keepalive.sh
#
# Exits 0 if the database answered, 1 if it didn't, 2 if the settings are
# missing or wrong (nothing is sent then). Any non-zero exit fails the
# workflow run, and GitHub emails the owner.
#
# The repo is public, so its Actions logs are too: never print the key or the
# response.

set -euo pipefail

readonly RPC_PATH="/rest/v1/rpc/get_public_event_info"
readonly HTTP_OK=200
# Supabase answers 540 for a paused project.
readonly HTTP_PROJECT_PAUSED=540
# Per attempt. A project that has been idle can be slow to answer at first.
readonly MAX_TIME_S=30
# curl retries only what may pass by itself: timeouts, 408, 429 and most 5xx.
readonly RETRIES=3
readonly EXIT_FAILED=1
readonly EXIT_BAD_SETTINGS=2

fail() {
  echo "keepalive: $1" >&2
  exit "${2:-$EXIT_FAILED}"
}

url="${SUPABASE_URL:-}"
key="${SUPABASE_PUBLISHABLE_KEY:-}"

if [[ -z "$url" ]]; then
  fail "SUPABASE_URL is not set. Add it as a repo secret (SETUP_SUPABASE.md § Project Pausing)." "$EXIT_BAD_SETTINGS"
fi
if [[ -z "$key" ]]; then
  fail "SUPABASE_PUBLISHABLE_KEY is not set. Add it as a repo secret (SETUP_SUPABASE.md § Project Pausing)." "$EXIT_BAD_SETTINGS"
fi
if [[ "$url" != https://* ]]; then
  fail "SUPABASE_URL must start with https://." "$EXIT_BAD_SETTINGS"
fi
# Also turns away secret keys and the legacy keys (ADR-014).
if [[ "$key" != sb_publishable_* ]]; then
  fail "SUPABASE_PUBLISHABLE_KEY is not a publishable key (sb_publishable_…). If it's a secret key, remove it from GitHub and revoke it." "$EXIT_BAD_SETTINGS"
fi

body_file="$(mktemp)"
trap 'rm -f "$body_file"' EXIT

# The key goes in the apikey header only: Authorization is for a signed-in
# user's access token (ADR-014).
if ! http_status="$(
  curl --silent --show-error \
    --max-time "$MAX_TIME_S" \
    --retry "$RETRIES" \
    --output "$body_file" \
    --write-out '%{http_code}' \
    --request POST \
    --header "apikey: $key" \
    --header 'Content-Type: application/json' \
    --data '{}' \
    "${url%/}$RPC_PATH"
)"; then
  fail "couldn't connect to Supabase. Check SUPABASE_URL, and that the project still exists."
fi

if [[ "$http_status" == "$HTTP_PROJECT_PAUSED" ]]; then
  fail "HTTP 540: the project is paused. Open it in the Supabase dashboard and click Restore project."
fi
if [[ "$http_status" != "$HTTP_OK" ]]; then
  fail "Supabase answered HTTP $http_status, expected $HTTP_OK. A 401 means the key is wrong; a 404 means db/migrations/002_rls.sql isn't applied."
fi
# The RPC returns a JSON array: one row, or [] before any event exists. Any
# other 200 (a proxy's or a maintenance page) didn't come from the database.
if [[ "$(head -c 1 "$body_file")" != "[" ]]; then
  fail "HTTP 200, but the answer isn't from get_public_event_info."
fi

echo "keepalive: OK, the database answered."
