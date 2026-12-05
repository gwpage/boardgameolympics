#!/usr/bin/env bash
#
# tests/deploy/test_031_keepalive.sh: the Supabase keep-alive ping
# (ISSUE-031, ADR-004).
#
# Covers:
#  1. scripts/keepalive.sh offline, with a fake `curl` first on the PATH: what
#     it sends (the key in the apikey header only, ADR-014), which answers
#     count as success, and that it never prints the key.
#  2. .github/workflows/keepalive.yml: the schedule, the manual trigger and
#     which secrets it uses.
#  3. scripts/keepalive.sh against the real dev project: a good URL and key
#     pass, a bad URL or a bad key fails.
#
# Usage (from anywhere):
#   tests/deploy/test_031_keepalive.sh
#   tests/deploy/test_031_keepalive.sh --offline    # parts 1 and 2 only
#
# Part 3 reads SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY from the environment,
# or from public/config.js if they aren't set. Point it at dev, never prod.
#
# Exit codes: 0 = all passed, 1 = failures, 2 = setup problem.

set -uo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly SCRIPT="$REPO_ROOT/scripts/keepalive.sh"
readonly WORKFLOW="$REPO_ROOT/.github/workflows/keepalive.yml"
readonly CONFIG_FILE="$REPO_ROOT/public/config.js"
readonly EXIT_FAILED=1
readonly EXIT_SETUP_PROBLEM=2

# Made-up values for the offline cases. They are never sent anywhere.
readonly FAKE_URL="https://abcdefghijklmnopqrst.supabase.co"
readonly FAKE_KEY="sb_publishable_offline_test_key"

WORK_DIR="$(mktemp -d)"
readonly WORK_DIR
trap 'rm -rf "$WORK_DIR"' EXIT

passed=0
failed=0

pass() {
  passed=$((passed + 1))
  echo "✓ $1"
}

fail() {
  failed=$((failed + 1))
  echo "✗ $1"
  if [[ -n "${2:-}" ]]; then
    echo "    ${2//$'\n'/$'\n'    }"
  fi
}

# Runs the ping with the given URL and key. Sets `output` and `status`.
ping_with() {
  output="$(SUPABASE_URL="$1" SUPABASE_PUBLISHABLE_KEY="$2" bash "$SCRIPT" 2>&1)"
  status=$?
}

expect_success() {
  if [[ "$status" -eq 0 ]]; then pass "$1"; else fail "$1" "exit $status: $output"; fi
}

expect_failure() {
  # 126 and 127 mean the script couldn't run at all, which proves nothing.
  if [[ "$status" -ne 0 && "$status" -lt 126 ]]; then pass "$1"; else fail "$1" "exit $status: $output"; fi
}

expect_output() {
  if [[ "$output" == *"$2"* ]]; then pass "$1"; else fail "$1" "expected \"$2\" in: $output"; fi
}

if [[ ! -f "$SCRIPT" ]]; then
  fail "scripts/keepalive.sh exists"
  echo "FAIL: nothing to test yet"
  exit "$EXIT_FAILED"
fi

# -----------------------------------------------------------------------------
# 1. Offline, with a fake curl
# -----------------------------------------------------------------------------

# The fake records its arguments, one per line, and how often it was called. It
# writes FAKE_BODY to the -o file, prints FAKE_STATUS as -w '%{http_code}'
# would, and exits with FAKE_EXIT.
mkdir "$WORK_DIR/bin"
cat > "$WORK_DIR/bin/curl" <<'FAKE'
#!/usr/bin/env bash
echo called >> "$FAKE_DIR/calls"
printf '%s\n' "$@" > "$FAKE_DIR/args"
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "-o" || "$1" == "--output" ]]; then
    printf '%s' "$FAKE_BODY" > "$2"
    shift
  fi
  shift
done
printf '%s' "$FAKE_STATUS"
exit "$FAKE_EXIT"
FAKE
chmod +x "$WORK_DIR/bin/curl"

# Usage: fake_ping <http status> <body> <curl exit code> [url] [key]
fake_ping() {
  rm -f "$WORK_DIR/calls" "$WORK_DIR/args"
  output="$(
    PATH="$WORK_DIR/bin:$PATH" FAKE_DIR="$WORK_DIR" FAKE_STATUS="$1" FAKE_BODY="$2" FAKE_EXIT="$3" \
      SUPABASE_URL="${4-$FAKE_URL}" SUPABASE_PUBLISHABLE_KEY="${5-$FAKE_KEY}" bash "$SCRIPT" 2>&1
  )"
  status=$?
}

expect_no_request() {
  if [[ ! -e "$WORK_DIR/calls" ]]; then pass "$1"; else fail "$1" "curl was called"; fi
}

fake_ping 200 '[{"year":2025,"event_date":"2025-02-15"}]' 0
expect_success "offline: HTTP 200 with an event row passes"
args="$(cat "$WORK_DIR/args" 2>/dev/null)"

if grep -qxF "$FAKE_URL/rest/v1/rpc/get_public_event_info" <<<"$args"; then
  pass "offline: calls the get_public_event_info RPC"
else
  fail "offline: calls the get_public_event_info RPC" "$args"
fi
if grep -qxF "apikey: $FAKE_KEY" <<<"$args"; then
  pass "offline: sends the key in the apikey header"
else
  fail "offline: sends the key in the apikey header" "$args"
fi
if grep -qi 'authorization\|bearer' <<<"$args"; then
  fail "offline: sends no Authorization header (ADR-014)" "$args"
else
  pass "offline: sends no Authorization header (ADR-014)"
fi
if grep -qxF -- '--max-time' <<<"$args" && grep -qxF -- '--retry' <<<"$args"; then
  pass "offline: has a time limit, and retries a passing glitch"
else
  fail "offline: has a time limit, and retries a passing glitch" "$args"
fi
if [[ "$output" == *"$FAKE_KEY"* ]]; then
  fail "offline: never prints the key" "$output"
else
  pass "offline: never prints the key"
fi

fake_ping 200 '[]' 0
expect_success "offline: HTTP 200 with no event yet ([]) passes: the database still answered"

fake_ping 200 '[]' 0 "$FAKE_URL/"
if grep -qxF "$FAKE_URL/rest/v1/rpc/get_public_event_info" "$WORK_DIR/args" 2>/dev/null; then
  pass "offline: a trailing slash on the URL is tolerated"
else
  fail "offline: a trailing slash on the URL is tolerated" "$output"
fi

fake_ping 200 '<html>Sign in to continue</html>' 0
expect_failure "offline: HTTP 200 that isn't the RPC's JSON fails"

for code in 401 404 500 540; do
  fake_ping "$code" '{"message":"no"}' 0
  expect_failure "offline: HTTP $code fails"
  expect_output "offline: HTTP $code is named in the log" "$code"
done
expect_output "offline: 540 (project paused) says how to bring it back" "Restore"

fake_ping 000 '' 6
expect_failure "offline: a connection failure fails"

fake_ping 200 '[]' 0 "" "$FAKE_KEY"
expect_failure "offline: a missing SUPABASE_URL fails"
expect_output "offline: and is named" "SUPABASE_URL"
expect_no_request "offline: and nothing is sent"

fake_ping 200 '[]' 0 "$FAKE_URL" ""
expect_failure "offline: a missing SUPABASE_PUBLISHABLE_KEY fails"
expect_output "offline: and is named" "SUPABASE_PUBLISHABLE_KEY"
expect_no_request "offline: and nothing is sent"

fake_ping 200 '[]' 0 "http://abcdefghijklmnopqrst.supabase.co"
expect_failure "offline: a URL that isn't https:// fails"
expect_no_request "offline: and nothing is sent"

fake_ping 200 '[]' 0 "$FAKE_URL" "sb_secret_offline_test_key"
expect_failure "offline: a secret key is refused"
expect_no_request "offline: and never sent"
if [[ "$output" == *"sb_secret_offline_test_key"* ]]; then
  fail "offline: and never printed" "$output"
else
  pass "offline: and never printed"
fi

# -----------------------------------------------------------------------------
# 2. The workflow file
# -----------------------------------------------------------------------------

if [[ -f "$WORKFLOW" ]]; then
  workflow_has() {
    if grep -qE -- "$2" "$WORKFLOW"; then pass "workflow: $1"; else fail "workflow: $1" "nothing matches: $2"; fi
  }
  # A day-of-month step of 3 runs on the 1st, 4th, … 31st, so the longest gap is 3 days.
  workflow_has "runs on a schedule every 3 days" "^ +- cron: ['\"][0-9]+ [0-9]+ \*/3 \* \*['\"]"
  workflow_has "can be run by hand (workflow_dispatch)" '^ +workflow_dispatch:'
  workflow_has "takes the URL from the repo secrets" 'SUPABASE_URL: \$\{\{ secrets\.SUPABASE_URL \}\}'
  workflow_has "takes the publishable key from the repo secrets" 'SUPABASE_PUBLISHABLE_KEY: \$\{\{ secrets\.SUPABASE_PUBLISHABLE_KEY \}\}'
  workflow_has "runs the ping script" 'scripts/keepalive\.sh'
  workflow_has "its token can only read the repo" '^ +contents: read'

  if grep -qE 'continue-on-error|\|\| *true' "$WORKFLOW"; then
    fail "workflow: a failed ping fails the run"
  else
    pass "workflow: a failed ping fails the run"
  fi
  if grep -qE '^ *(- )?uses:' "$WORKFLOW"; then
    fail "workflow: uses no third-party actions"
  else
    pass "workflow: uses no third-party actions"
  fi
  if grep -qE 'sb_(publishable|secret)_[A-Za-z0-9]{6,}|https://[a-z0-9]{20}\.supabase\.co' "$WORKFLOW" "$SCRIPT"; then
    fail "workflow: no real URL or key is committed"
  else
    pass "workflow: no real URL or key is committed"
  fi
else
  fail "workflow: .github/workflows/keepalive.yml exists"
fi

# -----------------------------------------------------------------------------
# 3. Against the dev project
# -----------------------------------------------------------------------------

if [[ "${1:-}" != "--offline" ]]; then
  url="${SUPABASE_URL:-}"
  key="${SUPABASE_PUBLISHABLE_KEY:-}"
  if [[ -z "$url" && -f "$CONFIG_FILE" ]]; then
    url="$(sed -nE "s/^ *SUPABASE_URL: *['\"]([^'\"]+)['\"].*/\1/p" "$CONFIG_FILE")"
  fi
  if [[ -z "$key" && -f "$CONFIG_FILE" ]]; then
    key="$(sed -nE "s/^ *SUPABASE_PUBLISHABLE_KEY: *['\"]([^'\"]+)['\"].*/\1/p" "$CONFIG_FILE")"
  fi
  if [[ -z "$url" || -z "$key" ]]; then
    echo "No dev settings: set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY, or fill in public/config.js (or use --offline)." >&2
    exit "$EXIT_SETUP_PROBLEM"
  fi

  ping_with "$url" "$key"
  expect_success "dev: the real URL and key pass"
  ping_with "$url" "sb_publishable_not_a_real_key"
  expect_failure "dev: a bad key fails"
  # .invalid is reserved (RFC 2606), so it never resolves.
  ping_with "https://no-such-project.invalid" "$key"
  expect_failure "dev: a bad URL fails"
fi

echo
if [[ "$failed" -gt 0 ]]; then
  echo "FAIL: $failed failed, $passed passed"
  exit "$EXIT_FAILED"
fi
echo "PASS: $passed/$passed"
