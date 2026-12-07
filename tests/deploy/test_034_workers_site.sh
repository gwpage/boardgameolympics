#!/usr/bin/env bash
#
# tests/deploy/test_034_workers_site.sh: what the deployed site serves
# (ISSUE-034, ADR-030).
#
# The site is a Cloudflare Worker that serves only public/ as static files
# (wrangler.jsonc: assets.directory). This script checks a deployed copy from
# the outside, the way a visitor would see it:
#   - `/` returns 200 and is the Board Game Olympics page;
#   - wrangler.jsonc and the repo-only folders and files are NOT reachable.
#     They hold the spec, the database scripts and the tests, so a wrong assets
#     directory would publish them.
#
# Usage (from anywhere):
#   tests/deploy/test_034_workers_site.sh https://boardgameolympics.<subdomain>.workers.dev
#   tests/deploy/test_034_workers_site.sh https://boardgameolympics.net
#   tests/deploy/test_034_workers_site.sh --self-test
#
# --self-test checks this script itself, offline. It starts two throwaway local
# servers. The first serves public/ only, the way Cloudflare should, and the
# checks must pass. The second serves the whole repo, the mistake this script
# exists to catch, and the checks must fail and name the exposed paths.
#
# It doesn't need config.js: a site whose build command never ran shows "Board
# Game Olympics can't start", but its page and title are still served, so it
# passes here. tests/deploy/test_030_deploy.sh runs this script, then checks
# /config.js and the security headers too (ISSUE-030).
#
# Needs bash and curl. --self-test also needs python3 (standard library only).
# Exit codes: 0 = all passed, 1 = failures, 2 = setup problem.

set -uo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly SITE_TITLE="<title>Board Game Olympics</title>"
readonly HTTP_OK=200
readonly HTTP_NOT_FOUND=404
readonly CURL_TIMEOUT_S=20
readonly SERVER_START_TIMEOUT_S=10
readonly POLL_INTERVAL_S=0.1
readonly EXIT_FAILED=1
readonly EXIT_SETUP_PROBLEM=2

# Paths that exist in the repo but must never be served. Folders end in `/`.
# wrangler.jsonc is listed because it sits at the repo root, outside public/.
readonly MUST_BE_MISSING=(
  "/wrangler.jsonc"
  "/documentation/SPEC.md"
  "/db/"
  "/tests/"
  "/scripts/"
  "/CLAUDE.md"
  "/.gitignore"
)

# The --self-test leaky server must expose at least these. They all exist in
# the repo.
readonly SELF_TEST_MUST_REPORT=(
  "/wrangler.jsonc"
  "/documentation/SPEC.md"
  "/db/"
  "/tests/"
  "/scripts/"
  "/CLAUDE.md"
)

WORK_DIR="$(mktemp -d)"
readonly WORK_DIR
SERVER_PIDS=()

cleanup() {
  local pid
  for pid in "${SERVER_PIDS[@]+"${SERVER_PIDS[@]}"}"; do
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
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

# Prints the HTTP status for a URL and saves the body to $WORK_DIR/body.
# Doesn't follow redirects: a redirect is not the page, and not a 404 either.
# Prints 000 if the request failed outright (DNS, TLS, timeout).
http_status() {
  curl --silent --show-error --max-time "$CURL_TIMEOUT_S" \
    --output "$WORK_DIR/body" --write-out '%{http_code}' "$1" 2>"$WORK_DIR/curl_error" || true
}

# Runs every check against one base URL. Returns 0 if all passed.
check_site() {
  local base="${1%/}" status path failures_before="$failed"

  status="$(http_status "$base/")"
  if [[ "$status" == "$HTTP_OK" ]] && grep -qF "$SITE_TITLE" "$WORK_DIR/body"; then
    pass "/ returns $HTTP_OK and is the Board Game Olympics page"
  else
    fail "/ returns $HTTP_OK and is the Board Game Olympics page" \
      "got HTTP $status $(cat "$WORK_DIR/curl_error" 2>/dev/null)"
  fi

  for path in "${MUST_BE_MISSING[@]}"; do
    status="$(http_status "$base$path")"
    if [[ "$status" == "$HTTP_NOT_FOUND" ]]; then
      pass "$path is not served ($HTTP_NOT_FOUND)"
    else
      fail "$path is not served ($HTTP_NOT_FOUND)" "EXPOSED: got HTTP $status"
    fi
  done

  [[ "$failed" -eq "$failures_before" ]]
}

# Python's own static file server (nothing to install). It binds a free port,
# writes the port number to a file, then serves the given directory. The port
# file is written under a temporary name and renamed, so a reader never sees a
# half-written number.
readonly SERVER_PY='
import functools, http.server, os, sys
directory, port_file = sys.argv[1], sys.argv[2]
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=directory)
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
with open(port_file + ".tmp", "w") as f:
    f.write(str(server.server_address[1]))
os.replace(port_file + ".tmp", port_file)
server.serve_forever()
'

# Starts a static server for a directory and sets SERVER_PORT.
# Not called as $(start_server …): a subshell would lose SERVER_PIDS, so the
# server would never be stopped, and the captured output would wait on it forever.
SERVER_PORT=""
start_server() {
  local directory="$1" port_file="$WORK_DIR/port_${#SERVER_PIDS[@]}"
  # Its output is discarded so request logs don't mix with the checks.
  python3 -c "$SERVER_PY" "$directory" "$port_file" >/dev/null 2>&1 &
  SERVER_PIDS+=("$!")

  local deadline=$((SECONDS + SERVER_START_TIMEOUT_S))
  until [[ -s "$port_file" ]]; do
    if (( SECONDS >= deadline )); then
      echo "Local server for $directory didn't start" >&2
      exit "$EXIT_SETUP_PROBLEM"
    fi
    sleep "$POLL_INTERVAL_S"
  done
  SERVER_PORT="$(cat "$port_file")"
}

self_test() {
  if ! command -v python3 >/dev/null; then
    echo "--self-test needs python3" >&2
    exit "$EXIT_SETUP_PROBLEM"
  fi

  local good_port leaky_port output status path
  start_server "$REPO_ROOT/public"
  good_port="$SERVER_PORT"
  start_server "$REPO_ROOT"
  leaky_port="$SERVER_PORT"

  echo "— A server that serves only public/ (what Cloudflare should do): every check must pass"
  output="$(bash "${BASH_SOURCE[0]}" "http://127.0.0.1:$good_port" 2>&1)"
  status=$?
  if [[ "$status" -eq 0 ]]; then
    pass "passes against a server that serves only public/"
  else
    fail "passes against a server that serves only public/" "exit $status: ${output//$'\n'/ | }"
  fi

  echo "— A server that serves the whole repo (the mistake): the checks must fail"
  output="$(bash "${BASH_SOURCE[0]}" "http://127.0.0.1:$leaky_port" 2>&1)"
  status=$?
  if [[ "$status" -eq "$EXIT_FAILED" ]]; then
    pass "fails against a server that serves the whole repo"
  else
    fail "fails against a server that serves the whole repo" "exit $status"
  fi
  for path in "${SELF_TEST_MUST_REPORT[@]}"; do
    if grep -qF "✗ $path is not served" <<<"$output"; then
      pass "names $path as exposed"
    else
      fail "names $path as exposed" "not in: ${output//$'\n'/ | }"
    fi
  done

  # The repo root has no index.html, so this server answers / with 200 and a
  # directory listing. Only the title check can tell that isn't the site, so
  # this proves the title check works, not just the status check.
  if grep -qF "✗ / returns $HTTP_OK and is the Board Game Olympics page" <<<"$output"; then
    pass "rejects a 200 at / that isn't the Board Game Olympics page"
  else
    fail "rejects a 200 at / that isn't the Board Game Olympics page" "not in: ${output//$'\n'/ | }"
  fi
}

main() {
  if ! command -v curl >/dev/null; then
    echo "This script needs curl" >&2
    exit "$EXIT_SETUP_PROBLEM"
  fi

  case "${1:-}" in
    --self-test) self_test ;;
    http://* | https://*) check_site "$1" || true ;;
    *)
      echo "Usage: $0 <site URL> | --self-test" >&2
      exit "$EXIT_SETUP_PROBLEM"
      ;;
  esac

  echo
  if [[ "$failed" -eq 0 ]]; then
    echo "PASS $passed/$passed"
  else
    echo "FAIL $failed of $((passed + failed)) checks failed"
    exit "$EXIT_FAILED"
  fi
}

main "$@"
