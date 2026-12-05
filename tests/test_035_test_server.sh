#!/usr/bin/env bash
#
# tests/test_035_test_server.sh: the test server keeps up with a burst of
# connections (ISSUE-035).
#
# Why this exists: headless Chrome fetches the whole module graph of
# tests/index.html at once. tests/server.py closes the connection after every
# response (HTTP/1.0), so every file is a new connection. Connections that
# arrive faster than the server accepts them wait in the OS's listen queue.
# When that queue is full, macOS resets the extra ones, and tests/run.sh then
# reports "✗ load …" for a test module that is really fine. Python's default
# queue holds only 5.
#
# What it checks: it starts tests/server.py the way run.sh does, then
#   1. one request gets HTTP 200, so the server and the file it serves are fine;
#   2. 64 requests sent at the same moment all get HTTP 200.
# With Python's default queue, about half of the 64 fail (ISSUE-035 measured
# 34-40). It stops the server when it exits, pass or fail.
#
# Usage (from anywhere):
#   tests/test_035_test_server.sh
#
# Needs bash and curl (ADR-001), plus python3 to run the server under test.
# Everything stays on 127.0.0.1; nothing goes over the network.
# Exit codes: 0 = all passed, 1 = failures, 2 = setup problem.

set -uo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly HOST="127.0.0.1"
# More than the old queue of 5 by a wide margin, so a short queue fails every
# time, and less than macOS's queue cap of 128 (kern.ipc.somaxconn).
readonly BURST_SIZE=64
# Any file run.sh really serves will do. The test page is the one it opens first.
readonly REQUEST_PATH="/tests/index.html"
readonly HTTP_OK=200
readonly CURL_TIMEOUT_S=10
readonly SERVER_START_TIMEOUT_S=10
readonly POLL_INTERVAL_S=0.1
readonly EXIT_FAILED=1
readonly EXIT_SETUP_PROBLEM=2

for tool in curl python3; do
  if ! command -v "$tool" >/dev/null; then
    echo "This test needs $tool, and it isn't installed." >&2
    exit "$EXIT_SETUP_PROBLEM"
  fi
done

WORK_DIR="$(mktemp -d)"
readonly WORK_DIR
readonly PORT_FILE="$WORK_DIR/port"
SERVER_PID=""

# Runs on every exit, including a failed check or Ctrl-C, so the server never
# outlives the test.
cleanup() {
  if [[ -n "$SERVER_PID" ]]; then
    kill "$SERVER_PID" 2>/dev/null || true
    # Reap it, so bash doesn't print a "Terminated" job notice.
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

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
    echo "    $2"
  fi
}

# Same arguments as tests/run.sh, so this tests the server as run.sh uses it.
# Its request log goes to a file, so it doesn't mix with the results.
python3 -I "$REPO_ROOT/tests/server.py" \
  --directory "$REPO_ROOT" \
  --bind "$HOST" \
  --port-file "$PORT_FILE" \
  --report-file "$WORK_DIR/report.json" \
  >"$WORK_DIR/server.log" 2>&1 &
SERVER_PID=$!

# server.py writes the port file only once it is listening (atomically, by
# rename), so a non-empty file means it's ready.
deadline=$((SECONDS + SERVER_START_TIMEOUT_S))
until [[ -s "$PORT_FILE" ]]; do
  if (( SECONDS >= deadline )) || ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "tests/server.py did not start:" >&2
    cat "$WORK_DIR/server.log" >&2
    exit "$EXIT_SETUP_PROBLEM"
  fi
  sleep "$POLL_INTERVAL_S"
done
readonly BASE_URL="http://$HOST:$(cat "$PORT_FILE")"

# Common curl options. --noproxy: the server is on this machine, so a proxy
# setting in the environment would only get in the way.
readonly CURL_OPTIONS=(--silent --show-error --noproxy "*" --max-time "$CURL_TIMEOUT_S" --output /dev/null)

# 1. One request on its own. If this fails, the burst result below would be
# meaningless: the server or the file is the problem, not the queue.
status="$(curl "${CURL_OPTIONS[@]}" --write-out '%{http_code}' "$BASE_URL$REQUEST_PATH" 2>"$WORK_DIR/single.err")"
if [[ "$status" == "$HTTP_OK" ]]; then
  pass "one request to $REQUEST_PATH gets HTTP $HTTP_OK"
else
  fail "one request to $REQUEST_PATH gets HTTP $HTTP_OK" \
    "got HTTP $status $(tr '\n' ' ' <"$WORK_DIR/single.err")"
fi

# 2. The burst. The [1-N] glob makes curl send N requests (?n=1, ?n=2, …; the
# server ignores the query). --parallel-immediate opens a new connection for
# each one straight away instead of waiting to reuse one, and --parallel-max
# lets all of them run at once (curl's default limit is 50). curl prints one
# status per request; a connection that was reset prints 000.
curl "${CURL_OPTIONS[@]}" \
  --parallel --parallel-immediate --parallel-max "$BURST_SIZE" \
  --write-out '%{http_code}\n' \
  "$BASE_URL$REQUEST_PATH?n=[1-$BURST_SIZE]" \
  >"$WORK_DIR/burst.codes" 2>"$WORK_DIR/burst.err"
ok_count="$(grep -cx "$HTTP_OK" "$WORK_DIR/burst.codes")"
# Counted from the requests sent, not the lines printed, so a request curl
# never reported on counts as a failure too.
not_ok_count=$((BURST_SIZE - ok_count))
if [[ "$not_ok_count" -eq 0 ]]; then
  pass "$BURST_SIZE simultaneous requests all get HTTP $HTTP_OK"
else
  fail "$BURST_SIZE simultaneous requests all get HTTP $HTTP_OK" \
    "$not_ok_count of $BURST_SIZE did not."
  # What went wrong, grouped and counted: the status codes (000 = no
  # response), then curl's error messages.
  grep -vx "$HTTP_OK" "$WORK_DIR/burst.codes" | sort | uniq -c | sed -E 's/^ *([0-9]+) (.*)/    \1 × HTTP \2/'
  sort "$WORK_DIR/burst.err" | uniq -c | sed -E 's/^ *([0-9]+) (.*)/    \1 × \2/'
fi

echo ""
if [[ "$failed" -eq 0 ]]; then
  echo "PASS — $passed/$passed checks passed"
  exit 0
fi
echo "FAIL — $failed of $((passed + failed)) checks failed"
exit "$EXIT_FAILED"
