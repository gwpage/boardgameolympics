#!/usr/bin/env bash
#
# tests/deploy/test_033_api_proxy.sh: the same-origin API proxy on a deployed
# site (ISSUE-033, ADR-026).
#
# In production the browser sends every Supabase request to the site's own
# address, under /api/. A small Worker script (worker/api-proxy.js) forwards
# those to the Supabase project named in wrangler.jsonc's vars.SUPABASE_URL,
# and only those: auth/v1/, rest/v1/, storage/v1/ and functions/v1/. This
# script checks a deployed copy from the outside, with curl:
#   - /config.js sends the browser to '/api', and holds the publishable key
#     the checks below use;
#   - each of the four prefixes reaches Supabase through the proxy:
#       rest/v1       POST /api/rest/v1/rpc/get_public_event_info → 200 and JSON
#                     (the landing page's own call, open to signed-out visitors);
#       auth/v1       GET /api/auth/v1/settings → 200 and JSON;
#       storage/v1    a public flag that doesn't exist → Storage's own answer,
#                     not the proxy's;
#       functions/v1  OPTIONS /api/functions/v1/invite-user → the function's
#                     own answer, not the proxy's;
#   - OAuth's redirect comes back as a 302 to Google, with its Location
#     untouched, not followed;
#   - anything else under /api/ gets the proxy's own 404, path tricks
#     included, and the script's source isn't served;
#   - no response carries Set-Cookie.
#
# Usage (from anywhere):
#   tests/deploy/test_033_api_proxy.sh https://<branch>-boardgameolympics.<subdomain>.workers.dev
#   tests/deploy/test_033_api_proxy.sh https://boardgameolympics.net
#   tests/deploy/test_033_api_proxy.sh --self-test
#
# It talks to the Supabase project behind the site, so run it against a
# preview first. It reads nothing private and writes nothing: the RPC and the
# settings are what any visitor's browser fetches, the flag doesn't exist,
# and OPTIONS asks the invite function only which methods it allows.
# Google sign-in must be switched on in that project (it is on dev and prod).
#
# --self-test checks this script itself, offline. It starts two throwaway
# local servers (python3, standard library only) that imitate a deployed site:
# one behaves like the real proxy and must pass, and one makes the mistakes
# this script exists to catch and must fail, naming each one.
#
# Needs bash and curl. --self-test also needs python3.
# Exit codes: 0 = all passed, 1 = failures, 2 = setup problem.

set -uo pipefail

readonly HTTP_OK=200
readonly HTTP_FOUND=302
readonly HTTP_NOT_FOUND=404
readonly CURL_TIMEOUT_S=20
readonly SERVER_START_TIMEOUT_S=10
readonly POLL_INTERVAL_S=0.1
readonly EXIT_FAILED=1
readonly EXIT_SETUP_PROBLEM=2

# What config.js's SUPABASE_URL is in production (scripts/write-config.sh).
readonly SAME_ORIGIN_API_PATH="/api"
# Words every answer the proxy makes itself contains (worker/api-proxy.js), so
# its 404 can be told from Cloudflare's and from Supabase's.
readonly PROXY_MARK="API proxy"
# Where Supabase sends the browser for Google sign-in.
readonly GOOGLE_SIGN_IN="https://accounts.google.com/"
# A flag file that can't exist: flag names are digits (public/js/flags.js).
readonly MISSING_FLAG="/api/storage/v1/object/public/flags/00000000-0000-4000-8000-000000000033/test-033-missing.png"

# Paths the proxy must refuse with its own 404, without contacting Supabase.
# curl sends them exactly as written (--path-as-is), and Cloudflare may tidy
# the dot segments first; either way they must not get through.
readonly MUST_BE_REFUSED=(
  "/api/elsewhere"
  "/api/realtime/v1/websocket"
  "/api/graphql/v1"
  "/api/rest/v1/../../elsewhere"
  "/api/rest/v1/%2e%2e/%2e%2e/elsewhere"
  "/api/rest/v1/..%2f..%2fpg/query"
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

setup_problem() {
  echo "$1" >&2
  exit "$EXIT_SETUP_PROBLEM"
}

# One line, for showing captured output inside a failure.
one_line() {
  printf '%s' "$1" | tr '\n' '|' | cut -c1-300
}

# Makes one request without following redirects. Saves the body to
# $WORK_DIR/body and the headers to $WORK_DIR/headers, adds the headers to
# $WORK_DIR/all_headers for the Set-Cookie check, and prints the HTTP status
# (000 if the request failed outright: DNS, TLS, timeout). It's called as
# $(request …), a subshell, so everything it keeps goes in files.
# Usage: request <method> <url> [curl options ...]
request() {
  local method="$1" url="$2"
  shift 2
  : >"$WORK_DIR/headers"
  curl --silent --show-error --max-time "$CURL_TIMEOUT_S" --path-as-is --request "$method" \
    --dump-header "$WORK_DIR/headers" --output "$WORK_DIR/body" --write-out '%{http_code}' \
    "$@" "$url" 2>"$WORK_DIR/curl_error" || true
  { echo "--- $method $url"; cat "$WORK_DIR/headers"; } >>"$WORK_DIR/all_headers"
}

# The value of a header in the last response, or nothing.
last_header() {
  grep -i "^$1:" "$WORK_DIR/headers" | head -n 1 | cut -d: -f2- | tr -d '\r' | sed 's/^[[:space:]]*//'
}

# True if the last body starts like JSON: an object or an array.
body_is_json() {
  [[ "$(tr -d '[:space:]' <"$WORK_DIR/body" | cut -c1)" =~ ^[\[\{]$ ]]
}

body_has_proxy_mark() {
  grep -qF "$PROXY_MARK" "$WORK_DIR/body"
}

check_site() {
  local base="${1%/}" status key url path

  echo "— /config.js"
  status="$(request GET "$base/config.js")"
  url="$(sed -n "s/^[[:space:]]*SUPABASE_URL:[[:space:]]*'\([^']*\)'.*/\1/p" "$WORK_DIR/body" | head -n 1)"
  key="$(sed -n "s/^[[:space:]]*SUPABASE_PUBLISHABLE_KEY:[[:space:]]*'\(sb_publishable_[^']*\)'.*/\1/p" "$WORK_DIR/body" | head -n 1)"
  if [[ "$status" == "$HTTP_OK" && "$url" == "$SAME_ORIGIN_API_PATH" ]]; then
    pass "/config.js sends Supabase requests to '$SAME_ORIGIN_API_PATH', the site's own address"
  else
    fail "/config.js sends Supabase requests to '$SAME_ORIGIN_API_PATH', the site's own address" \
      "HTTP $status, SUPABASE_URL '$url'. Is this branch built with ISSUE-033's write-config.sh?"
  fi
  if [[ -n "$key" ]]; then
    pass "/config.js holds a publishable key, for the checks below"
  else
    fail "/config.js holds a publishable key, for the checks below" "no sb_publishable_ key found"
  fi

  echo "— Each prefix reaches Supabase through /api"
  status="$(request POST "$base/api/rest/v1/rpc/get_public_event_info" \
    --header "apikey: $key" --header 'Content-Type: application/json' --data '{}')"
  if [[ "$status" == "$HTTP_OK" ]] && body_is_json; then
    pass "rest/v1: POST /api/rest/v1/rpc/get_public_event_info returns $HTTP_OK and JSON"
  else
    fail "rest/v1: POST /api/rest/v1/rpc/get_public_event_info returns $HTTP_OK and JSON" \
      "HTTP $status: $(one_line "$(cat "$WORK_DIR/body")") $(cat "$WORK_DIR/curl_error"). A 500 naming SUPABASE_URL: set vars.SUPABASE_URL in wrangler.jsonc (previews.vars.SUPABASE_URL for a preview). A 401: the build's key and wrangler.jsonc's project don't match."
  fi

  status="$(request GET "$base/api/auth/v1/settings" --header "apikey: $key")"
  if [[ "$status" == "$HTTP_OK" ]] && body_is_json && ! body_has_proxy_mark; then
    pass "auth/v1: GET /api/auth/v1/settings returns $HTTP_OK and JSON"
  else
    fail "auth/v1: GET /api/auth/v1/settings returns $HTTP_OK and JSON" "HTTP $status: $(one_line "$(cat "$WORK_DIR/body")")"
  fi

  status="$(request GET "$base$MISSING_FLAG")"
  if [[ "$status" =~ ^4[0-9][0-9]$ ]] && ! body_has_proxy_mark; then
    pass "storage/v1: a missing public flag gets Storage's own answer (HTTP $status), not the proxy's"
  else
    fail "storage/v1: a missing public flag gets Storage's own answer, not the proxy's" "HTTP $status: $(one_line "$(cat "$WORK_DIR/body")")"
  fi

  status="$(request OPTIONS "$base/api/functions/v1/invite-user" --header "apikey: $key")"
  if [[ "$status" =~ ^[1-4][0-9][0-9]$ ]] && ! body_has_proxy_mark; then
    pass "functions/v1: OPTIONS /api/functions/v1/invite-user gets the function's own answer (HTTP $status), not the proxy's"
  else
    fail "functions/v1: OPTIONS /api/functions/v1/invite-user gets the function's own answer, not the proxy's" \
      "HTTP $status: $(one_line "$(cat "$WORK_DIR/body")")"
  fi

  echo "— OAuth's redirect"
  status="$(request GET "$base/api/auth/v1/authorize?provider=google&redirect_to=$base/" --header "apikey: $key")"
  local location
  location="$(last_header location)"
  if [[ "$status" == "$HTTP_FOUND" && "$location" == "$GOOGLE_SIGN_IN"* ]]; then
    pass "GET /api/auth/v1/authorize?provider=google comes back as a $HTTP_FOUND to Google, not followed"
  else
    fail "GET /api/auth/v1/authorize?provider=google comes back as a $HTTP_FOUND to Google, not followed" \
      "HTTP $status, Location: ${location:-none}. A 400 'provider is not enabled' means Google sign-in is off in that project."
  fi

  echo "— Everything else is refused"
  for path in "${MUST_BE_REFUSED[@]}"; do
    status="$(request GET "$base$path" --header "apikey: $key")"
    if [[ "$status" == "$HTTP_NOT_FOUND" ]] && body_has_proxy_mark; then
      pass "$path gets the proxy's own $HTTP_NOT_FOUND"
    else
      fail "$path gets the proxy's own $HTTP_NOT_FOUND" "HTTP $status: $(one_line "$(cat "$WORK_DIR/body")")"
    fi
  done
  status="$(request GET "$base/worker/api-proxy.js")"
  if [[ "$status" == "$HTTP_NOT_FOUND" ]]; then
    pass "/worker/api-proxy.js, the script's source, is not served"
  else
    fail "/worker/api-proxy.js, the script's source, is not served" "EXPOSED: HTTP $status"
  fi

  echo "— Cookies"
  # The site's own page too: nothing on the site sets a cookie but supabase-js, in the browser.
  request GET "$base/" >/dev/null
  local responses cookies
  responses="$(grep -c '^--- ' "$WORK_DIR/all_headers")"
  cookies="$(grep -ic '^set-cookie:' "$WORK_DIR/all_headers")"
  if [[ "$cookies" -eq 0 ]]; then
    pass "none of the $responses responses carries Set-Cookie (Supabase's __cf_bm is dropped)"
  else
    fail "none of the $responses responses carries Set-Cookie (Supabase's __cf_bm is dropped)" \
      "$cookies Set-Cookie headers, on: $(one_line "$(grep -i -B30 '^set-cookie:' "$WORK_DIR/all_headers" | grep '^--- ' | sort -u)")"
  fi
}

# A stand-in for a deployed site, for --self-test. "good" answers like the
# real proxy in front of Supabase; "leaky" makes every mistake check_site
# looks for. It writes the port it listens on to a file once ready.
readonly STUB_SERVER_PY='
import http.server, json, os, sys, urllib.parse

mode, port_file = sys.argv[1], sys.argv[2]
good = mode == "good"
KEY = "sb_publishable_self_test_033"
PROXY_404 = {"message": "Not found. The API proxy only forwards Supabase API paths."}


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, status, body=b"", content_type="application/json", extra=()):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for name, value in extra:
            self.send_header(name, value)
        if not good:
            self.send_header("Set-Cookie", "__cf_bm=leak; Domain=supabase.co; Path=/")
        self.end_headers()
        self.wfile.write(body)

    def route(self):
        path = urllib.parse.urlsplit(self.path).path
        key_ok = self.headers.get("apikey") == KEY
        if path == "/config.js":
            url = "/api" if good else "https://abcdefghijklmnopqrst.supabase.co"
            return self.answer(200, f"const CONFIG = {{\n  SUPABASE_URL: \x27{url}\x27,\n  SUPABASE_PUBLISHABLE_KEY: \x27{KEY}\x27\n}};\n".encode(), "text/javascript")
        if path == "/":
            return self.answer(200, b"<title>Board Game Olympics</title>", "text/html")
        if path == "/worker/api-proxy.js":
            return self.answer(404 if good else 200, b"export default {}", "text/javascript")
        if path == "/api/rest/v1/rpc/get_public_event_info" and self.command == "POST" and key_ok:
            return self.answer(200, [{"year": 2025, "event_date": "2025-03-01"}])
        if path == "/api/auth/v1/settings" and key_ok:
            return self.answer(200, {"external": {"google": True}})
        if path == "/api/auth/v1/authorize":
            return self.answer(302, extra=[("Location", "https://accounts.google.com/o/oauth2/v2/auth?client_id=x")]) if good else self.answer(200, b"<html>Google</html>", "text/html")
        if path.startswith("/api/storage/v1/object/public/flags/"):
            return self.answer(400, {"statusCode": "404", "error": "not_found", "message": "Object not found"})
        if path == "/api/functions/v1/invite-user" and self.command == "OPTIONS":
            return self.answer(200, {"ok": True})
        if not good and path.startswith("/api/"):
            return self.answer(200, {"forwarded": path})
        return self.answer(404, PROXY_404)

    do_GET = do_POST = do_OPTIONS = route


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
with open(port_file + ".tmp", "w") as f:
    f.write(str(server.server_address[1]))
os.replace(port_file + ".tmp", port_file)
server.serve_forever()
'

# Starts a stub server in the given mode and sets SERVER_PORT. Not called as
# $(…): a subshell would lose SERVER_PIDS, so the server would never be stopped.
SERVER_PORT=""
start_stub() {
  local mode="$1" port_file="$WORK_DIR/port_$1"
  python3 -I -c "$STUB_SERVER_PY" "$mode" "$port_file" >/dev/null 2>&1 &
  SERVER_PIDS+=("$!")
  local deadline=$((SECONDS + SERVER_START_TIMEOUT_S))
  until [[ -s "$port_file" ]]; do
    if ((SECONDS >= deadline)); then
      setup_problem "The $mode stub server didn't start"
    fi
    sleep "$POLL_INTERVAL_S"
  done
  SERVER_PORT="$(cat "$port_file")"
}

self_test() {
  command -v python3 >/dev/null || setup_problem "--self-test needs python3"
  local output status expected

  start_stub good
  echo "— A stand-in that behaves like the proxy: every check must pass"
  output="$(bash "${BASH_SOURCE[0]}" "http://127.0.0.1:$SERVER_PORT" 2>&1)"
  status=$?
  if [[ "$status" -eq 0 ]]; then
    pass "passes against a site that behaves like the proxy"
  else
    fail "passes against a site that behaves like the proxy" "exit $status: $(one_line "$output")"
  fi

  start_stub leaky
  echo "— A stand-in that makes every mistake: the checks must fail and name each one"
  output="$(bash "${BASH_SOURCE[0]}" "http://127.0.0.1:$SERVER_PORT" 2>&1)"
  status=$?
  if [[ "$status" -eq "$EXIT_FAILED" ]]; then
    pass "fails against a site that makes those mistakes"
  else
    fail "fails against a site that makes those mistakes" "exit $status"
  fi
  for expected in \
    "✗ /config.js sends Supabase requests to '$SAME_ORIGIN_API_PATH'" \
    "✗ GET /api/auth/v1/authorize?provider=google comes back as a $HTTP_FOUND to Google" \
    "✗ /api/elsewhere gets the proxy's own $HTTP_NOT_FOUND" \
    "✗ /api/rest/v1/..%2f..%2fpg/query gets the proxy's own $HTTP_NOT_FOUND" \
    "✗ /worker/api-proxy.js, the script's source, is not served" \
    "✗ none of the"; do
    if grep -qF "$expected" <<<"$output"; then
      pass "names the failure: ${expected#✗ }"
    else
      fail "names the failure: ${expected#✗ }" "not in: $(one_line "$output")"
    fi
  done
}

main() {
  command -v curl >/dev/null || setup_problem "This script needs curl"

  case "${1:-}" in
    --self-test) self_test ;;
    http://* | https://*) check_site "$1" ;;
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
