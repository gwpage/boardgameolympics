#!/usr/bin/env bash
#
# tests/deploy/test_022_invite_function.sh: the deployed invite-user Edge
# Function refuses callers it should refuse (ISSUE-022, ADR-029).
#
# Run against DEV, after deploying the function (SETUP_SUPABASE.md Step 8).
# It never sends an email: the only admin request has an invalid address.
#
# Usage (from anywhere):
#   tests/deploy/test_022_invite_function.sh               # MEMBER_JWT and ADMIN_JWT exported
#   tests/deploy/test_022_invite_function.sh --no-tokens   # only the signed-out checks
#
# MEMBER_JWT and ADMIN_JWT are access tokens of a signed-in dev account that
# isn't the admin, and of the admin. SETUP_SUPABASE.md Step 8 says how to get
# them, and how to load them from the clipboard with pbpaste. Don't paste a
# token into the terminal: macOS takes at most 1,023 characters per input
# line, so a long token hangs it, and one on a command line (e.g.
# MEMBER_JWT=eyJ… before the script name) is saved in your shell history.
# They last an hour. Don't paste them anywhere else.
#
# The URL and publishable key come from SUPABASE_URL and
# SUPABASE_PUBLISHABLE_KEY, or from public/config.js if those aren't set.
#
# Exit codes: 0 = all passed, 1 = failures, 2 = setup problem.

set -uo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly CONFIG_FILE="$REPO_ROOT/public/config.js"
readonly MAX_TIME_S=30
readonly EXIT_FAILED=1
readonly EXIT_SETUP_PROBLEM=2
readonly VALID_REDIRECT="http://localhost:8000/public/"

setup_problem() {
  echo "$1" >&2
  exit "$EXIT_SETUP_PROBLEM"
}

from_config() {
  if [[ -f "$CONFIG_FILE" ]]; then
    sed -nE "s/^ *$1: *['\"]([^'\"]+)['\"].*/\1/p" "$CONFIG_FILE"
  fi
}

url="${SUPABASE_URL:-$(from_config SUPABASE_URL)}"
key="${SUPABASE_PUBLISHABLE_KEY:-$(from_config SUPABASE_PUBLISHABLE_KEY)}"
if [[ -z "$url" || -z "$key" ]]; then
  setup_problem "No dev settings: set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY, or fill in public/config.js."
fi
if [[ "${1:-}" != "--no-tokens" && ( -z "${MEMBER_JWT:-}" || -z "${ADMIN_JWT:-}" ) ]]; then
  setup_problem "Set MEMBER_JWT and ADMIN_JWT (see the header), or use --no-tokens for the signed-out checks only."
fi

passed=0
failed=0

# Usage: expect_status <label> <expected status> <bearer token, or ""> <json body>
expect_status() {
  local label="$1" expected="$2" token="$3" body="$4" actual
  actual="$(
    curl --silent --max-time "$MAX_TIME_S" --output /dev/null --write-out '%{http_code}' \
      --request POST \
      --header "apikey: $key" \
      ${token:+--header "Authorization: Bearer $token"} \
      --header 'Content-Type: application/json' \
      --data "$body" \
      "${url%/}/functions/v1/invite-user"
  )"
  if [[ "$actual" == "$expected" ]]; then
    passed=$((passed + 1))
    echo "✓ $label → $expected"
  else
    failed=$((failed + 1))
    echo "✗ $label: expected $expected, got $actual"
    if [[ "$actual" == 404 ]]; then
      echo "    404 means the function isn't deployed, or isn't named invite-user."
    fi
  fi
}

readonly INVALID_EMAIL="{\"email\":\"not-an-email\",\"redirectTo\":\"$VALID_REDIRECT\"}"

expect_status "no access token" 401 "" "$INVALID_EMAIL"
expect_status "a made-up access token" 401 "not.a.token" "$INVALID_EMAIL"
expect_status "the publishable key as the token" 401 "$key" "$INVALID_EMAIL"
if [[ "${1:-}" != "--no-tokens" ]]; then
  expect_status "a member's token" 403 "$MEMBER_JWT" "$INVALID_EMAIL"
  expect_status "the admin's token with an invalid email" 400 "$ADMIN_JWT" "$INVALID_EMAIL"
fi

echo
if [[ "$failed" -gt 0 ]]; then
  echo "FAIL: $failed failed, $passed passed"
  exit "$EXIT_FAILED"
fi
echo "PASS: $passed/$passed"
