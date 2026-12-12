#!/usr/bin/env bash
#
# tests/deploy/test_030_deploy.sh: the production deploy (ISSUE-030, ADR-003,
# ADR-030, ADR-044, ADR-026).
#
# On every push, Cloudflare runs `sh scripts/write-config.sh` as the Worker's
# build command. From the build variables SUPABASE_URL and
# SUPABASE_PUBLISHABLE_KEY it writes two files into public/:
#   - config.js, the Supabase settings the browser loads. Its SUPABASE_URL is
#     '/api', the site's own address: the Worker script forwards /api/* to the
#     project named in wrangler.jsonc's vars.SUPABASE_URL (ISSUE-033), and
#     previews to its copy in previews.vars. The build variable must name the
#     same project as both, or the build stops;
#   - _headers, the security headers (Content-Security-Policy and friends),
#     copied from scripts/_headers.template. Every Supabase request goes to
#     the site's own address, so the CSP names no Supabase origin.
# Then Wrangler uploads public/. This script checks all of that, in two modes.
#
# LOCAL MODE (no arguments): everything that can be checked before a deploy.
#   1. write-config.sh under every POSIX shell here (dash, sh, bash --posix),
#      because Cloudflare's build image runs `sh`, which is dash on Ubuntu.
#      It runs from a copy of scripts/ beside a copy of wrangler.jsonc whose
#      vars.SUPABASE_URL and previews.vars.SUPABASE_URL are the test project,
#      the way Cloudflare's checkout has them:
#      - it writes config.js in config.example.js's exact shape, with '/api'
#        as the URL, and the file runs as JavaScript (macOS's own engine,
#        through osascript) with the same values, even when the key holds
#        quotes and backslashes;
#      - it refuses, writing nothing, when a variable is missing or empty, the
#        key is a secret or legacy key, a value could break the files, or
#        wrangler.jsonc names another project, the placeholder, or none, in
#        either of its two SUPABASE_URL lines;
#      - with no argument it writes into public/ beside scripts/, as on
#        Cloudflare.
#   2. The _headers it writes: the CSP allows the inline theme script by its
#      current hash and the pinned CDN script by its exact URL, and sends
#      requests and loads pictures from the site itself only; nothing unsafe;
#      Cloudflare's line and rule limits.
#   3. public/ has no inline style attributes or event handlers, which the CSP
#      would block.
#   4. The CSP in a real browser: headless Chrome loads index.html from a local
#      copy of the site served with those headers (tests/deploy/headers_server.py)
#      and must report no CSP violations. A copy with a wrong hash must report
#      some, which proves the check can see them.
#   5. No secret is in the repo: no Supabase secret key, JWT (such as a legacy
#      service_role key) or other credential in any tracked or new file, or in
#      any commit; no config.js or public/_headers tracked.
#   6. URL mode itself, against two local servers: one serving a correct build
#      must pass, one serving public/ without config.js or headers must fail.
#      The first must report no placeholder marks (public/ has none since
#      ISSUE-040); the second, with two marks added, must count exactly two.
#   Every write goes to a temporary folder. A developer's own public/config.js
#   and public/_headers are never touched; the last check proves it.
#
# URL MODE (a site address): checks a deployed copy from the outside.
#   - tests/deploy/test_034_workers_site.sh: / is the site, and wrangler.jsonc,
#     documentation/, db/, tests/ and scripts/ are not served;
#   - /config.js returns 200 with a publishable key, no secret or legacy key,
#     not the placeholders, and '/api' as the URL;
#   - / carries the security headers, and its CSP fits the deployed page: the
#     hash of the deployed inline script, and 'self' only for requests and
#     pictures. tests/deploy/test_033_api_proxy.sh checks /api itself;
#   - /_headers is not served;
#   - a warning, not a failure, if placeholder copy is still deployed. Only
#     real marks count (count_placeholder_marks), not the comments and code
#     that describe or render one, so a finished site reports none (row A14).
#
# Usage (from anywhere):
#   tests/deploy/test_030_deploy.sh
#   tests/deploy/test_030_deploy.sh https://<branch>-boardgameolympics.<subdomain>.workers.dev
#   tests/deploy/test_030_deploy.sh https://boardgameolympics.net
#
# Needs bash, curl and python3 (standard library only). Local mode also needs
# git, Google Chrome (CHROME_BIN overrides its location, as in tests/run.sh),
# macOS's osascript, and a network connection to cdn.jsdelivr.net for the
# browser check.
# Exit codes: 0 = all passed, 1 = failures, 2 = setup problem.

set -uo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly THIS_SCRIPT="$REPO_ROOT/tests/deploy/test_030_deploy.sh"
readonly WRITE_CONFIG="$REPO_ROOT/scripts/write-config.sh"
readonly HEADERS_TEMPLATE="$REPO_ROOT/scripts/_headers.template"
readonly WRANGLER_CONFIG="$REPO_ROOT/wrangler.jsonc"
readonly PUBLIC_DIR="$REPO_ROOT/public"
readonly INDEX_HTML="$PUBLIC_DIR/index.html"
readonly CONFIG_EXAMPLE="$PUBLIC_DIR/config.example.js"
readonly TEST_034="$REPO_ROOT/tests/deploy/test_034_workers_site.sh"
readonly DEPLOY_TESTS_DIR="$REPO_ROOT/tests/deploy"
readonly HEADERS_SERVER="$DEPLOY_TESTS_DIR/headers_server.py"
readonly DEFAULT_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
readonly CHROME="${CHROME_BIN:-$DEFAULT_CHROME}"

# Made-up settings. They look right to the script but aren't real projects.
readonly TEST_ORIGIN="https://abcdefghijklmnopqrst.supabase.co"
readonly TEST_KEY="sb_publishable_test_030_key"
# A quote, a double quote and backslashes, one at the very end, where a
# missed escape would swallow the closing quote.
readonly TRICKY_KEY="sb_publishable_it's\"a\\b\\"
# Another made-up project, for wrangler.jsonc naming a different one.
readonly OTHER_ORIGIN="https://zyxwvutsrqponmlkjihg.supabase.co"
# What config.js's SUPABASE_URL is in production: the site's own address,
# where the Worker script forwards to Supabase (ISSUE-033, ADR-026).
readonly SAME_ORIGIN_API_PATH="/api"
# Deliberately too short to look like real keys, so the secret scan in
# section 5 doesn't flag this file. The script refuses them on their prefixes.
readonly FAKE_SECRET_KEY="sb_secret_fake"
readonly FAKE_LEGACY_KEY="eyJhbGciOiJIUzI1NiJ9.e30.fake"
# config.example.js's placeholders.
readonly PLACEHOLDER_URL="https://your-project.supabase.co"
readonly PLACEHOLDER_KEY="your-publishable-key-here"
# The token scripts/_headers.template had for the origin, before ISSUE-033.
readonly ORIGIN_PLACEHOLDER="__SUPABASE_ORIGIN__"
# The lines in wrangler.jsonc that write-config.sh reads vars.SUPABASE_URL and
# previews.vars.SUPABASE_URL from: the first is vars, the second previews.vars.
readonly WRANGLER_URL_LINE='^[[:space:]]*"SUPABASE_URL"[[:space:]]*:[[:space:]]*"'
# Requested once the app has drawn the landing page (LANDING_LOGO_PATH in
# public/js/landing.js), which means every script ran under the CSP.
readonly LANDING_LOGO_REQUEST="/assets/images/logo-landing.png"
# Any hash of the right length that isn't the theme script's.
readonly WRONG_HASH="'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='"

readonly HTTP_OK=200
readonly HTTP_NOT_FOUND=404
readonly CURL_TIMEOUT_S=20
readonly SERVER_START_TIMEOUT_S=10
readonly POLL_INTERVAL_S=0.1
# Loading the page includes fetching supabase-js from jsDelivr.
readonly PAGE_LOAD_TIMEOUT_S=30
# After the landing page appears: time for its database call to fail and for
# Chrome to send any violation reports.
readonly REPORT_SETTLE_S=2
readonly EXIT_FAILED=1
readonly EXIT_SETUP_PROBLEM=2

# Secrets that must never be in the repo, as "description|extended regex".
# Each regex needs a run of key characters, so prose such as "sb_secret_…",
# and the short fakes above and in test_031, don't match. Only syntax shared by
# grep -E and Python's re is used, because both run them.
readonly SECRET_PATTERNS=(
  "Supabase secret key|sb_secret_[A-Za-z0-9]{20,}"
  "JWT, such as a legacy service_role or anon key|eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{32,}"
  "Supabase access token|sbp_[A-Fa-f0-9]{40}"
  "private key|-----BEGIN [A-Z ]*PRIVATE KEY-----"
  "GitHub token|(gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})"
  "Google OAuth client secret|GOCSPX-[A-Za-z0-9_-]{20,}"
  "AWS access key|AKIA[0-9A-Z]{16}"
  "database URL with a password|postgres(ql)?://[^:/@ ]+:[^@ <>]+@"
)

WORK_DIR="$(mktemp -d)"
readonly WORK_DIR
SERVER_PIDS=()
CHROME_PID=""

stop_process() {
  if [[ -n "$1" ]]; then
    kill "$1" 2>/dev/null || true
    # Reap it, so bash doesn't print a "Terminated" notice.
    wait "$1" 2>/dev/null || true
  fi
}

cleanup() {
  local pid
  stop_process "$CHROME_PID"
  for pid in "${SERVER_PIDS[@]+"${SERVER_PIDS[@]}"}"; do
    stop_process "$pid"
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

# Passes or fails a check on a condition already worked out: check <0|1> <name> [detail].
check() {
  if [[ "$1" -eq 0 ]]; then pass "$2"; else fail "$2" "${3:-}"; fi
}

section() {
  echo
  echo "— $1"
}

setup_problem() {
  echo "$1" >&2
  exit "$EXIT_SETUP_PROBLEM"
}

# One line, for showing captured output inside a failure.
one_line() {
  printf '%s' "$1" | tr '\n' '|'
}

# Prints a file's checksum, or "absent".
fingerprint() {
  if [[ -e "$1" ]]; then cksum <"$1"; else echo "absent"; fi
}

# Prints how many lines of a file carry a real placeholder mark (README §
# Placeholder content): in HTML, an element whose tag has data-placeholder;
# in JavaScript, `placeholder: true` on a line that isn't a comment. The
# comments that explain the marks, and the code that renders one
# ('data-placeholder': placeholder), don't count. $2 says which: html or js.
count_placeholder_marks() {
  local file="$1" kind="$2"
  if [[ "$kind" == "js" ]]; then
    { grep -E 'placeholder: true' "$file" || true; } | { grep -cvE '^[[:space:]]*(\*|//)' || true; }
  else
    { grep -cE '<[A-Za-z][^>]*[[:space:]]data-placeholder([[:space:]=>]|$)' "$file" || true; }
  fi
}

# Prints the HTTP status for a URL and saves the body to $2 (and the response
# headers to $3, if given). Doesn't follow redirects. Prints 000 if the request
# failed outright (DNS, TLS, timeout).
http_get() {
  local url="$1" body="$2" headers="${3:-/dev/null}"
  curl --silent --show-error --max-time "$CURL_TIMEOUT_S" \
    --dump-header "$headers" --output "$body" --write-out '%{http_code}' "$url" 2>"$WORK_DIR/curl_error" || true
}

# ------------------------------------------------------------------------------
# Python helpers (standard library only)
# ------------------------------------------------------------------------------

# Checks security headers against the page they protect. Prints one line per
# check: PASS or FAIL, a tab, the check's name, a tab, the detail.
# Arguments: file|response, the _headers file or a curl header dump, the page's
# HTML, and tests/deploy (for headers_server.py's parser, so this reads
# _headers exactly as the local server does).
read -r -d '' CHECK_HEADERS_PY <<'PY' || true
import base64, hashlib, re, sys

mode, source, index_path, tests_dir = sys.argv[1:5]
# Cloudflare skips a longer _headers line, without failing the build.
MAX_LINE_LENGTH = 2000
MAX_RULES = 100
# Policies that never send a full URL, which can hold an invite token, to another site.
SAFE_REFERRER_POLICIES = {"no-referrer", "same-origin", "strict-origin", "strict-origin-when-cross-origin"}


def report(ok, name, detail=""):
    clean = str(detail).replace("\t", " ").replace("\n", " ")
    print("PASS" if ok else "FAIL", name, clean, sep="\t")


if mode == "file":
    # Importing would otherwise leave a __pycache__ folder in tests/deploy.
    sys.dont_write_bytecode = True
    sys.path.insert(0, tests_dir)
    from headers_server import HeadersFileError, headers_for, parse_headers_file

    with open(source, encoding="utf-8") as headers_file:
        text = headers_file.read()
    long_lines = [n for n, line in enumerate(text.split("\n"), 1) if len(line.strip()) > MAX_LINE_LENGTH]
    report(not long_lines, f"every _headers line is at most {MAX_LINE_LENGTH} characters, or Cloudflare would skip it",
           f"too long: line(s) {long_lines}")
    try:
        rules = parse_headers_file(text)
    except HeadersFileError as error:
        report(False, "_headers parses", error)
        sys.exit(0)
    report(0 < len(rules) <= MAX_RULES, f"_headers has 1 to {MAX_RULES} rules (Cloudflare's limit)", f"found {len(rules)}")
    headers = headers_for(rules, "/")
else:
    headers = []
    with open(source, encoding="latin-1") as dump:
        lines = dump.read().replace("\r\n", "\n").split("\n")
    for line in lines[1:]:  # lines[0] is the status line
        if not line.strip():
            break
        name, separator, value = line.partition(":")
        if separator:
            headers.append((name.strip(), value.strip()))

values = {}
for name, value in headers:
    values.setdefault(name.lower(), []).append(value)

csp_list = values.get("content-security-policy", [])
csp = ", ".join(csp_list)
report(len(csp_list) == 1 and "," not in csp, "Content-Security-Policy is set, as one policy", f"got {csp_list!r}")
directives = {}
for part in csp.split(";"):
    tokens = part.split()
    if tokens:
        directives.setdefault(tokens[0].lower(), tokens[1:])


def sources(name):
    """A fetch directive's sources, falling back to default-src as browsers do."""
    return directives[name] if name in directives else directives.get("default-src", [])


# The browser hashes an inline script's exact text, as UTF-8. Reading with
# universal newlines turns CRLF into LF, as the HTML parser does.
with open(index_path, encoding="utf-8") as page:
    html = re.sub(r"<!--.*?-->", "", page.read(), flags=re.S)
inline_hashes, cross_origin_scripts = [], []
for match in re.finditer(r"<script\b([^>]*)>(.*?)</script\s*>", html, flags=re.S | re.I):
    src = re.search(r"""\bsrc\s*=\s*["']([^"']+)["']""", match.group(1), flags=re.I)
    if src is None:
        digest = hashlib.sha256(match.group(2).encode("utf-8")).digest()
        inline_hashes.append("'sha256-" + base64.b64encode(digest).decode("ascii") + "'")
    elif re.match(r"https?://", src.group(1), flags=re.I):
        cross_origin_scripts.append(src.group(1))

script = sources("script-src")
missing = [h for h in inline_hashes if h not in script]
report(bool(inline_hashes) and not missing,
       "the CSP allows index.html's inline theme script by its current sha256 hash (ADR-020)",
       "index.html has no inline script" if not inline_hashes
       else "script-src lacks " + " ".join(missing) + ": put it in scripts/_headers.template")
missing = [u for u in cross_origin_scripts if u not in script]
report(bool(cross_origin_scripts) and not missing,
       "the CSP allows the pinned Supabase CDN script by its exact URL (ADR-006)",
       "index.html loads no cross-origin script" if not cross_origin_scripts
       else "script-src lacks " + " ".join(missing) + ": put it in scripts/_headers.template")
allowed = {"'self'"} | set(inline_hashes) | set(cross_origin_scripts)
extra = [s for s in script if s not in allowed]
report("'self'" in script and not extra,
       "script-src allows only 'self', that hash and that URL: no 'unsafe-inline', no wildcard, no whole CDN",
       f"script-src: {' '.join(script)}")
style = sources("style-src")
report("'self'" in style and "'unsafe-inline'" not in style,
       "style-src allows the stylesheet ('self') and no 'unsafe-inline'", f"style-src: {' '.join(style)}")
# Every Supabase request, and every flag picture, goes through the site's own
# /api (ISSUE-033, ADR-026), so no other site is needed for either.
for directive, why in (("connect-src", "the database, sign-in, Storage and Edge Functions, all through /api"),
                       ("img-src", "flag pictures, shown through /api (ADR-026)")):
    allowed_here = sources(directive)
    report(allowed_here == ["'self'"], f"{directive} is 'self' only: {why}, and no other site",
           f"got: {' '.join(allowed_here)}")
report(directives.get("default-src") == ["'self'"], "default-src is 'self'", f"got {directives.get('default-src')}")
report(directives.get("object-src") == ["'none'"], "object-src is 'none' (no plugins)", f"got {directives.get('object-src')}")
report(directives.get("base-uri") in (["'none'"], ["'self'"]), "base-uri is 'none' or 'self'", f"got {directives.get('base-uri')}")
report(directives.get("form-action") in (["'none'"], ["'self'"]), "form-action is 'self' or 'none'", f"got {directives.get('form-action')}")
report(directives.get("frame-ancestors") == ["'none'"], "frame-ancestors is 'none', so no other site can frame this one",
       f"got {directives.get('frame-ancestors')}")
nosniff = [v.lower() for v in values.get("x-content-type-options", [])]
report(bool(nosniff) and set(nosniff) == {"nosniff"}, "X-Content-Type-Options is nosniff", f"got {nosniff!r}")
referrer = [v.lower() for v in values.get("referrer-policy", [])]
report(bool(referrer) and set(referrer) <= SAFE_REFERRER_POLICIES,
       "Referrer-Policy is set, and never sends a full URL (which can hold an invite token) to another site",
       f"got {referrer!r}")
PY
readonly CHECK_HEADERS_PY

# Checks a generated config.js against config.example.js: the same CONFIG
# block with the given values (escaped as JavaScript single-quoted strings) in
# place of the placeholders, and nothing else but // comments.
# Arguments: config.example.js, the generated file, the URL, the key.
read -r -d '' SAME_SHAPE_PY <<'PY' || true
import re, sys

example_path, generated_path, url, key = sys.argv[1:5]
BLOCK = re.compile(r"^const CONFIG = \{\n.*?^\};\n", re.S | re.M)


def js_string(value):
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


with open(example_path, encoding="utf-8") as f:
    example = BLOCK.search(f.read()).group(0)
with open(generated_path, encoding="utf-8") as f:
    generated = f.read()
expected = example.replace("'https://your-project.supabase.co'", js_string(url)).replace(
    "'your-publishable-key-here'", js_string(key))
code = "".join(line for line in generated.splitlines(keepends=True) if not line.startswith("//"))
if code != expected:
    sys.exit(f"expected {expected!r}, got {code!r}")
PY
readonly SAME_SHAPE_PY

# Scans every commit's added lines for a regex. Prints "<commit> <file>" for
# each hit and exits 1 if there were any. Arguments: the repo, the regex.
read -r -d '' HISTORY_SCAN_PY <<'PY' || true
import re, subprocess, sys

repo, pattern = sys.argv[1:3]
regex = re.compile(pattern)
log = subprocess.run(["git", "-C", repo, "log", "--all", "--no-color", "-p", "--format=commit %H"],
                     stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, errors="replace")
if log.returncode != 0:
    sys.exit(f"git log failed: {log.stderr.strip()}")
commit = path = ""
found = set()
for line in log.stdout.split("\n"):
    if line.startswith("commit "):
        commit = line[len("commit "):][:12]
    elif line.startswith("+++ "):
        path = line[len("+++ b/"):]
    elif line.startswith("+") and regex.search(line):
        found.add(f"{commit} {path}")
for hit in sorted(found):
    print(hit)
sys.exit(1 if found else 0)
PY
readonly HISTORY_SCAN_PY

# ------------------------------------------------------------------------------
# Running write-config.sh
# ------------------------------------------------------------------------------

# The shells to run write-config.sh under. Cloudflare's build image is Ubuntu,
# whose sh is dash; macOS has /bin/dash too.
SHELLS=()
if command -v dash >/dev/null; then
  SHELLS+=("dash")
fi
SHELLS+=("sh" "bash --posix")

# Builds a copy of the repo's layout in a folder: scripts/write-config.sh and
# scripts/_headers.template, and wrangler.jsonc with both SUPABASE_URLs (vars
# and previews.vars) set to the given URL ("none" leaves wrangler.jsonc out). write-config.sh reads
# wrangler.jsonc beside its own folder, so the real one, which may still hold
# the placeholder, never decides a test.
# Usage: make_fake_repo <folder> <URL for wrangler.jsonc | none>
make_fake_repo() {
  local repo="$1" url="$2"
  mkdir -p "$repo/scripts" "$repo/public"
  cp "$WRITE_CONFIG" "$HEADERS_TEMPLATE" "$repo/scripts/" || setup_problem "can't copy scripts/ into $repo"
  if [[ "$url" == "none" ]]; then
    return
  fi
  sed "s|^\([[:space:]]*\"SUPABASE_URL\"[[:space:]]*:[[:space:]]*\"\)[^\"]*\"|\1$url\"|" "$WRANGLER_CONFIG" >"$repo/wrangler.jsonc"
  grep -qE "$WRANGLER_URL_LINE${url//./\\.}\"" "$repo/wrangler.jsonc" ||
    setup_problem "couldn't set vars.SUPABASE_URL in a copy of wrangler.jsonc. Is its \"SUPABASE_URL\": \"…\" line still on one line?"
}

# In a copy of wrangler.jsonc, sets the nth "SUPABASE_URL": "…" line to the
# given URL, or deletes it if the URL is "delete". 1 is vars, 2 previews.vars.
# Usage: edit_url_line <wrangler.jsonc> <n> <URL | delete>
edit_url_line() {
  local file="$1" n="$2" url="$3"
  awk -v n="$n" -v url="$url" -v pattern="$WRANGLER_URL_LINE" '
    $0 ~ pattern && ++seen == n {
      if (url == "delete") next
      comma = ($0 ~ /,[[:space:]]*$/) ? "," : ""
      sub(/"[^"]*"[[:space:]]*,?[[:space:]]*$/, "\"" url "\"" comma)
    }
    { print }
  ' "$file" >"$file.edited" && mv "$file.edited" "$file" || setup_problem "couldn't edit line $n of $file"
}

# The copy of the repo most runs use: wrangler.jsonc names TEST_ORIGIN.
# local_mode() builds it.
readonly FAKE_REPO="$WORK_DIR/repo"
# Which copy of write-config.sh run_write_config runs. Tests about
# wrangler.jsonc point it at another copy, then back.
WRITE_CONFIG_IN_USE="$FAKE_REPO/scripts/write-config.sh"

# Runs write-config.sh in an empty environment (env -i), so a developer's own
# SUPABASE_* variables can't leak in.
# Usage: run_write_config <shell> [NAME=value ...] -- [script arguments ...]
# Sets WC_STATUS, and WC_OUTPUT to its stdout and stderr together.
WC_STATUS=0
WC_OUTPUT=""
run_write_config() {
  local shell="$1"
  shift
  local -a assignments=() shell_command=()
  while [[ $# -gt 0 && "$1" != "--" ]]; do
    assignments+=("$1")
    shift
  done
  shift # the --
  case "$shell" in
    dash) shell_command=(dash) ;;
    sh) shell_command=(/bin/sh) ;;
    "bash --posix") shell_command=(bash --posix) ;;
    *) setup_problem "unknown shell: $shell" ;;
  esac
  WC_OUTPUT="$(env -i PATH="$PATH" "${assignments[@]+"${assignments[@]}"}" \
    "${shell_command[@]}" "$WRITE_CONFIG_IN_USE" "$@" 2>&1)"
  WC_STATUS=$?
}

# True if the run printed exactly one line, write-config's own message. Any
# other line is the shell complaining: under dash, a bash-only feature such as
# [[ … ]] prints "not found" and carries on, so a later check might still
# refuse the bad value and hide it.
# Usage: printed_only_its_message <how the message starts>
printed_only_its_message() {
  [[ "$WC_OUTPUT" == "write-config: $1"* && "$WC_OUTPUT" != *$'\n'* ]]
}

# A new, empty folder under the work dir. Prints its path.
new_dir() {
  local dir
  dir="$(mktemp -d "$WORK_DIR/out.XXXXXX")"
  echo "$dir"
}

# Runs config.js in macOS's JavaScript engine and prints CONFIG's keys
# (comma-separated), then its URL, then its key, one per line.
eval_config_js() {
  osascript -l JavaScript -e "$(cat "$1")
[Object.keys(CONFIG).join(','), CONFIG.SUPABASE_URL, CONFIG.SUPABASE_PUBLISHABLE_KEY].join('\n')" 2>&1
}

# Checks a run that should have succeeded: the files, config.js as JavaScript
# (its URL is always '/api'), its shape, and that _headers names no Supabase
# origin.
# Usage: check_written <label> <out dir> <the build's SUPABASE_URL> <expected key>
check_written() {
  local label="$1" out="$2" origin="${3%/}" key="$4" url="$SAME_ORIGIN_API_PATH" result expected

  if [[ "$WC_STATUS" -eq 0 && -f "$out/config.js" && -f "$out/_headers" ]] && printed_only_its_message "wrote "; then
    pass "$label: writes config.js and _headers, and prints only its one-line summary"
  else
    fail "$label: writes config.js and _headers, and prints only its one-line summary" "exit $WC_STATUS: $(one_line "$WC_OUTPUT")"
    return
  fi

  result="$(eval_config_js "$out/config.js")"
  expected="SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY"$'\n'"$url"$'\n'"$key"
  if [[ "$result" == "$expected" ]]; then
    pass "$label: config.js runs as JavaScript, and CONFIG holds '$url' (the site's own proxy) and the key"
  else
    fail "$label: config.js runs as JavaScript, and CONFIG holds '$url' (the site's own proxy) and the key" "got: $(one_line "$result")"
  fi

  if result="$(python3 -I -c "$SAME_SHAPE_PY" "$CONFIG_EXAMPLE" "$out/config.js" "$url" "$key" 2>&1)"; then
    pass "$label: config.js has config.example.js's exact CONFIG shape"
  else
    fail "$label: config.js has config.example.js's exact CONFIG shape" "$result"
  fi

  # Section 2 checks the CSP's directives one by one. Here: neither the
  # project's origin nor the old placeholder for it is on a line Cloudflare reads.
  local settings
  settings="$(grep -v '^[[:space:]]*#' "$out/_headers")"
  if [[ "$settings" != *"$origin"* && "$settings" != *"supabase.co"* && "$settings" != *"$ORIGIN_PLACEHOLDER"* ]]; then
    pass "$label: _headers names no Supabase origin: every request goes through /api"
  else
    fail "$label: _headers names no Supabase origin: every request goes through /api" \
      "$(grep -i 'content-security-policy' "$out/_headers" 2>/dev/null)"
  fi
}

# Runs write-config.sh with settings it must refuse, and checks that it exits
# non-zero, writes nothing, says what's wrong, and never prints the key.
# Usage: expect_refusal <shell> <what's wrong> <word the message must contain> [NAME=value ...]
expect_refusal() {
  local shell="$1" label="$2" word="$3" out key="" assignment
  shift 3
  out="$(new_dir)"
  for assignment in "$@"; do
    if [[ "$assignment" == SUPABASE_PUBLISHABLE_KEY=* ]]; then key="${assignment#SUPABASE_PUBLISHABLE_KEY=}"; fi
  done
  run_write_config "$shell" "$@" -- "$out"

  local problems=""
  if [[ "$WC_STATUS" -eq 0 ]]; then problems+="exited 0; "; fi
  if [[ -n "$(ls -A "$out")" ]]; then problems+="wrote $(ls -A "$out" | tr '\n' ' '); "; fi
  if [[ "$WC_OUTPUT" != *"$word"* ]]; then problems+="message doesn't mention \"$word\"; "; fi
  if [[ -n "$key" && "$WC_OUTPUT" == *"$key"* ]]; then problems+="printed the key; "; fi
  if ! printed_only_its_message ""; then problems+="printed more than its one-line message; "; fi
  if [[ -z "$problems" ]]; then
    pass "[$shell] refuses: $label"
  else
    fail "[$shell] refuses: $label" "${problems}output: $(one_line "$WC_OUTPUT")"
  fi
}

# ------------------------------------------------------------------------------
# Local mode, section by section
# ------------------------------------------------------------------------------

test_write_config_in() {
  local shell="$1" out newline=$'\n'
  section "1. write-config.sh under $shell"

  out="$(new_dir)"
  run_write_config "$shell" SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY" -- "$out"
  check_written "[$shell] with both variables set" "$out" "$TEST_ORIGIN" "$TEST_KEY"

  out="$(new_dir)"
  run_write_config "$shell" SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$TRICKY_KEY" -- "$out"
  check_written "[$shell] with quotes and backslashes in the key" "$out" "$TEST_ORIGIN" "$TRICKY_KEY"

  out="$(new_dir)"
  run_write_config "$shell" SUPABASE_URL="$TEST_ORIGIN/" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY" -- "$out"
  check_written "[$shell] with a trailing slash on the URL, which is dropped" "$out" "$TEST_ORIGIN" "$TEST_KEY"

  expect_refusal "$shell" "SUPABASE_URL is missing" "SUPABASE_URL" \
    SUPABASE_PUBLISHABLE_KEY="$TEST_KEY"
  expect_refusal "$shell" "SUPABASE_URL is empty" "SUPABASE_URL" \
    SUPABASE_URL= SUPABASE_PUBLISHABLE_KEY="$TEST_KEY"
  expect_refusal "$shell" "SUPABASE_PUBLISHABLE_KEY is missing" "SUPABASE_PUBLISHABLE_KEY" \
    SUPABASE_URL="$TEST_ORIGIN"
  expect_refusal "$shell" "SUPABASE_PUBLISHABLE_KEY is empty" "SUPABASE_PUBLISHABLE_KEY" \
    SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY=
  expect_refusal "$shell" "the key is a secret key (sb_secret_…), and says to revoke it" "revoke" \
    SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$FAKE_SECRET_KEY"
  expect_refusal "$shell" "a secret key pasted into SUPABASE_URL" "revoke" \
    SUPABASE_URL="$FAKE_SECRET_KEY" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY"
  expect_refusal "$shell" "the key is a legacy anon or service_role key (a JWT)" "legacy" \
    SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$FAKE_LEGACY_KEY"
  expect_refusal "$shell" "the key is config.example.js's placeholder" "sb_publishable_" \
    SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$PLACEHOLDER_KEY"
  expect_refusal "$shell" "the key contains a line break" "SUPABASE_PUBLISHABLE_KEY" \
    SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY${newline}x"
  expect_refusal "$shell" "the key contains a space" "SUPABASE_PUBLISHABLE_KEY" \
    SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY x"
  expect_refusal "$shell" "SUPABASE_URL is plain http://" "https://" \
    SUPABASE_URL="http://abcdefghijklmnopqrst.supabase.co" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY"
  expect_refusal "$shell" "SUPABASE_URL has a path after the domain" "SUPABASE_URL" \
    SUPABASE_URL="$TEST_ORIGIN/rest/v1" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY"
  expect_refusal "$shell" "SUPABASE_URL contains a quote" "SUPABASE_URL" \
    SUPABASE_URL="$TEST_ORIGIN'" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY"
  # It would otherwise add its own lines to _headers.
  expect_refusal "$shell" "SUPABASE_URL contains a line break" "SUPABASE_URL" \
    SUPABASE_URL="$TEST_ORIGIN${newline}/*${newline}  X-Injected: yes" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY"
  expect_refusal "$shell" "SUPABASE_URL is config.example.js's placeholder" "placeholder" \
    SUPABASE_URL="$PLACEHOLDER_URL" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY"

  test_wrangler_cross_check_in "$shell"

  local missing_dir="$WORK_DIR/does-not-exist-$RANDOM"
  run_write_config "$shell" SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY" -- "$missing_dir"
  if [[ "$WC_STATUS" -ne 0 && ! -e "$missing_dir" && "$WC_OUTPUT" == *"doesn't exist"* ]] && printed_only_its_message ""; then
    pass "[$shell] refuses: the output folder doesn't exist"
  else
    fail "[$shell] refuses: the output folder doesn't exist" "exit $WC_STATUS: $(one_line "$WC_OUTPUT")"
  fi

  local first second
  first="$(new_dir)"
  second="$(new_dir)"
  run_write_config "$shell" SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY" -- "$first" "$second"
  # One ls per folder: given two, ls prints their names even when both are empty.
  if [[ "$WC_STATUS" -ne 0 && -z "$(ls -A "$first")" && -z "$(ls -A "$second")" && "$WC_OUTPUT" == *"sage"* ]] && printed_only_its_message ""; then
    pass "[$shell] refuses: more than one argument, with its usage"
  else
    fail "[$shell] refuses: more than one argument, with its usage" "exit $WC_STATUS: $(one_line "$WC_OUTPUT")"
  fi
}

# The build variable SUPABASE_URL and wrangler.jsonc's vars.SUPABASE_URL (where
# the Worker script forwards, ISSUE-033) must name the same project. Each case
# runs a copy of write-config.sh beside its own copy of wrangler.jsonc.
test_wrangler_cross_check_in() {
  local shell="$1" repo out
  local -a settings=(SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY")

  repo="$(new_dir)"
  make_fake_repo "$repo" "$OTHER_ORIGIN"
  WRITE_CONFIG_IN_USE="$repo/scripts/write-config.sh"
  expect_refusal "$shell" "wrangler.jsonc's vars.SUPABASE_URL names another project" "wrangler.jsonc" "${settings[@]}"

  repo="$(new_dir)"
  make_fake_repo "$repo" "$PLACEHOLDER_URL"
  WRITE_CONFIG_IN_USE="$repo/scripts/write-config.sh"
  expect_refusal "$shell" "wrangler.jsonc's vars.SUPABASE_URL is still the placeholder" "placeholder" "${settings[@]}"

  repo="$(new_dir)"
  make_fake_repo "$repo" "none"
  WRITE_CONFIG_IN_USE="$repo/scripts/write-config.sh"
  expect_refusal "$shell" "there's no wrangler.jsonc beside scripts/" "wrangler.jsonc" "${settings[@]}"

  repo="$(new_dir)"
  make_fake_repo "$repo" "$TEST_ORIGIN"
  grep -vE "$WRANGLER_URL_LINE" "$repo/wrangler.jsonc" >"$repo/wrangler.edited" && mv "$repo/wrangler.edited" "$repo/wrangler.jsonc"
  WRITE_CONFIG_IN_USE="$repo/scripts/write-config.sh"
  expect_refusal "$shell" "wrangler.jsonc has no \"SUPABASE_URL\" line" "SUPABASE_URL" "${settings[@]}"

  repo="$(new_dir)"
  make_fake_repo "$repo" "$TEST_ORIGIN"
  printf '%s\n' "  \"SUPABASE_URL\": \"$TEST_ORIGIN\"" >>"$repo/wrangler.jsonc"
  WRITE_CONFIG_IN_USE="$repo/scripts/write-config.sh"
  expect_refusal "$shell" "wrangler.jsonc has a third \"SUPABASE_URL\" line, even one naming the same project" "SUPABASE_URL" "${settings[@]}"

  # Worker Previews (branches other than master) read previews.vars, the second line.
  repo="$(new_dir)"
  make_fake_repo "$repo" "$TEST_ORIGIN"
  edit_url_line "$repo/wrangler.jsonc" 2 "$OTHER_ORIGIN"
  WRITE_CONFIG_IN_USE="$repo/scripts/write-config.sh"
  expect_refusal "$shell" "wrangler.jsonc's previews.vars.SUPABASE_URL names another project" "wrangler.jsonc" "${settings[@]}"

  repo="$(new_dir)"
  make_fake_repo "$repo" "$TEST_ORIGIN"
  edit_url_line "$repo/wrangler.jsonc" 2 "$PLACEHOLDER_URL"
  WRITE_CONFIG_IN_USE="$repo/scripts/write-config.sh"
  expect_refusal "$shell" "wrangler.jsonc's previews.vars.SUPABASE_URL is still the placeholder" "placeholder" "${settings[@]}"

  repo="$(new_dir)"
  make_fake_repo "$repo" "$TEST_ORIGIN"
  edit_url_line "$repo/wrangler.jsonc" 2 delete
  WRITE_CONFIG_IN_USE="$repo/scripts/write-config.sh"
  expect_refusal "$shell" "wrangler.jsonc has only one \"SUPABASE_URL\" line, with no copy in previews.vars" "previews" "${settings[@]}"

  # A commented-out line is not a setting.
  repo="$(new_dir)"
  make_fake_repo "$repo" "$TEST_ORIGIN"
  printf '%s\n' "  // \"SUPABASE_URL\": \"$OTHER_ORIGIN\"," >>"$repo/wrangler.jsonc"
  WRITE_CONFIG_IN_USE="$repo/scripts/write-config.sh"
  out="$(new_dir)"
  run_write_config "$shell" "${settings[@]}" -- "$out"
  check_written "[$shell] with a commented-out \"SUPABASE_URL\" line in wrangler.jsonc, which is ignored" "$out" "$TEST_ORIGIN" "$TEST_KEY"

  WRITE_CONFIG_IN_USE="$FAKE_REPO/scripts/write-config.sh"
}

test_default_output_dir() {
  section "1. write-config.sh with no argument, as Cloudflare runs it"
  # A copy of the repo's layout, so the real public/ is never written to.
  local fake_repo="$WORK_DIR/fake-repo" output status
  make_fake_repo "$fake_repo" "$TEST_ORIGIN"

  output="$(cd "$fake_repo" && env -i PATH="$PATH" SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY" \
    sh scripts/write-config.sh 2>&1)"
  status=$?
  if [[ "$status" -eq 0 && -f "$fake_repo/public/config.js" && -f "$fake_repo/public/_headers" ]]; then
    pass "\`sh scripts/write-config.sh\` from the repo root writes public/config.js and public/_headers"
  else
    fail "\`sh scripts/write-config.sh\` from the repo root writes public/config.js and public/_headers" \
      "exit $status: $(one_line "$output")"
  fi

  rm -f "$fake_repo/public/config.js" "$fake_repo/public/_headers"
  output="$(cd "$WORK_DIR" && env -i PATH="$PATH" SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY" \
    sh fake-repo/scripts/write-config.sh 2>&1)"
  status=$?
  if [[ "$status" -eq 0 && -f "$fake_repo/public/config.js" && -f "$fake_repo/public/_headers" ]]; then
    pass "from any other folder, it still writes into the public/ beside scripts/"
  else
    fail "from any other folder, it still writes into the public/ beside scripts/" "exit $status: $(one_line "$output")"
  fi
}

# Feeds CHECK_HEADERS_PY's lines to pass and fail.
report_header_checks() {
  local status name detail
  while IFS=$'\t' read -r status name detail; do
    if [[ "$status" == "PASS" ]]; then pass "$name"; else fail "$name" "$detail"; fi
  done
}

test_headers_file() {
  section "2. The _headers file write-config.sh writes (CSP, other headers, Cloudflare's limits)"
  local out output
  out="$(new_dir)"
  run_write_config "sh" SUPABASE_URL="$TEST_ORIGIN" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY" -- "$out"
  if [[ "$WC_STATUS" -ne 0 || ! -f "$out/_headers" ]]; then
    fail "write-config.sh writes _headers to check" "exit $WC_STATUS: $(one_line "$WC_OUTPUT")"
    return
  fi
  if ! output="$(python3 -I -c "$CHECK_HEADERS_PY" file "$out/_headers" "$INDEX_HTML" "$DEPLOY_TESTS_DIR" 2>&1)"; then
    fail "the header checks ran" "$(one_line "$output")"
    return
  fi
  report_header_checks <<<"$output"
}

test_public_has_nothing_the_csp_blocks() {
  section "3. Nothing in public/ that the CSP would block"
  # style-src has no 'unsafe-inline', so a style attribute (in HTML, or in an
  # HTML string set with innerHTML) and a <style> element are blocked.
  # element.style.x = … is allowed. script-src allows no inline handlers.
  local kind pattern hits
  local -a checks=(
    "style attributes or <style> elements|style[[:space:]]*=[[:space:]]*[\"'\`]|<style[[:space:]>]"
    "setAttribute('style', …)|setAttribute\([[:space:]]*[\"']style[\"']"
    "inline event handlers (onclick=\"…\")|[[:space:]]on[a-z]+=[\"']"
    "javascript: links|href=[\"']javascript:"
  )
  for kind in "${checks[@]}"; do
    pattern="${kind#*|}"
    hits="$(grep -rnE --include='*.html' --include='*.js' -e "$pattern" "$PUBLIC_DIR" | sed "s|^$REPO_ROOT/||")"
    if [[ -z "$hits" ]]; then
      pass "public/ has no ${kind%%|*}"
    else
      fail "public/ has no ${kind%%|*}" "$(one_line "$hits")"
    fi
  done
}

# Starts headers_server.py for a folder and sets SERVER_PORT and SERVER_PID.
# Extra arguments go to the server. Not called as $(…): a subshell would lose
# SERVER_PIDS, so cleanup could never stop it.
SERVER_PORT=""
SERVER_PID=""
servers_started=0
start_headers_server() {
  local directory="$1"
  shift
  # A new name every time, so a stopped server's port file is never read again.
  servers_started=$((servers_started + 1))
  local port_file="$WORK_DIR/port_$servers_started"
  python3 -I "$HEADERS_SERVER" --directory "$directory" --port-file "$port_file" "$@" \
    >"$port_file.log" 2>&1 &
  SERVER_PID=$!
  SERVER_PIDS+=("$SERVER_PID")
  local deadline=$((SECONDS + SERVER_START_TIMEOUT_S))
  until [[ -s "$port_file" ]]; do
    if ((SECONDS >= deadline)) || ! kill -0 "$SERVER_PID" 2>/dev/null; then
      setup_problem "headers_server.py didn't start for $directory: $(cat "$port_file.log")"
    fi
    sleep "$POLL_INTERVAL_S"
  done
  SERVER_PORT="$(cat "$port_file")"
}

# Stops one server and forgets it, so cleanup never signals a reused PID.
stop_server() {
  local pid="$1" kept_pid
  local -a kept=()
  stop_process "$pid"
  for kept_pid in "${SERVER_PIDS[@]+"${SERVER_PIDS[@]}"}"; do
    if [[ "$kept_pid" != "$pid" ]]; then kept+=("$kept_pid"); fi
  done
  SERVER_PIDS=("${kept[@]+"${kept[@]}"}")
}

# Builds a copy of the site in a folder, the way Cloudflare does: public/
# without any local config.js or _headers, then write-config.sh.
# Usage: make_site <folder> <SUPABASE_URL>
make_site() {
  mkdir -p "$1"
  cp -R "$PUBLIC_DIR/." "$1/"
  rm -f "$1/config.js" "$1/_headers"
  run_write_config "sh" SUPABASE_URL="$2" SUPABASE_PUBLISHABLE_KEY="$TEST_KEY" -- "$1"
  [[ "$WC_STATUS" -eq 0 ]]
}

# Loads a site folder in headless Chrome, served with its _headers plus a
# report-uri, and waits for the landing page. Sets PAGE_LOADED (yes/no) and
# REPORTS_FILE (one CSP violation report per line).
PAGE_LOADED="no"
REPORTS_FILE=""
load_in_chrome() {
  local site="$1" label="$2" requests="$WORK_DIR/$2-requests.log"
  REPORTS_FILE="$WORK_DIR/$label-reports.jsonl"
  : >"$REPORTS_FILE"
  : >"$requests"
  start_headers_server "$site" --csp-report-file "$REPORTS_FILE" --request-log "$requests"

  # A throwaway profile, as in tests/run.sh, so the real Chrome profile is never touched.
  "$CHROME" --headless --disable-gpu --no-first-run --no-default-browser-check --disable-extensions \
    --user-data-dir="$WORK_DIR/profile-$label" "http://127.0.0.1:$SERVER_PORT/" \
    >"$WORK_DIR/chrome-$label.log" 2>&1 &
  CHROME_PID=$!

  PAGE_LOADED="no"
  local deadline=$((SECONDS + PAGE_LOAD_TIMEOUT_S))
  while ((SECONDS < deadline)) && kill -0 "$CHROME_PID" 2>/dev/null; do
    if grep -qxF "$LANDING_LOGO_REQUEST" "$requests"; then
      PAGE_LOADED="yes"
      break
    fi
    sleep "$POLL_INTERVAL_S"
  done
  sleep "$REPORT_SETTLE_S"
  stop_process "$CHROME_PID"
  CHROME_PID=""
  stop_server "$SERVER_PID"
}

test_csp_in_browser() {
  section "4. The CSP in headless Chrome (needs cdn.jsdelivr.net)"
  local good="$WORK_DIR/site-good" broken="$WORK_DIR/site-wrong-hash" count

  if ! make_site "$good" "$TEST_ORIGIN"; then
    fail "builds a copy of the site to load" "exit $WC_STATUS: $(one_line "$WC_OUTPUT")"
    return
  fi
  load_in_chrome "$good" "good"
  count="$(wc -l <"$REPORTS_FILE" | tr -d ' ')"
  if [[ "$PAGE_LOADED" == "yes" ]]; then
    pass "index.html reaches the landing page under the CSP: config.js, supabase-js and the modules all ran"
  else
    fail "index.html reaches the landing page under the CSP: config.js, supabase-js and the modules all ran" \
      "no request for $LANDING_LOGO_REQUEST within ${PAGE_LOAD_TIMEOUT_S}s. Offline? jsDelivr must be reachable."
  fi
  if [[ "$count" -eq 0 ]]; then
    pass "Chrome reports no CSP violations, including the landing page's call to /api"
  else
    fail "Chrome reports no CSP violations, including the landing page's call to /api" \
      "$count report(s): $(one_line "$(cat "$REPORTS_FILE")")"
  fi

  # The same site with a wrong hash for the theme script must be reported, or
  # the zero above proves nothing.
  mkdir -p "$broken"
  cp -R "$good/." "$broken/"
  sed -E "s#'sha256-[A-Za-z0-9+/=]+'#$WRONG_HASH#" "$good/_headers" >"$broken/_headers"
  load_in_chrome "$broken" "wrong-hash"
  if grep -q '"blocked-uri":"inline"' "$REPORTS_FILE"; then
    pass "with a wrong hash in the CSP, Chrome reports the blocked theme script (so the check above can see violations)"
  else
    fail "with a wrong hash in the CSP, Chrome reports the blocked theme script (so the check above can see violations)" \
      "reports: $(one_line "$(cat "$REPORTS_FILE")")"
  fi
}

test_no_secrets() {
  section "5. No secrets in the repo"
  local entry combined="" hits samples="$WORK_DIR/secret-samples.txt" output status

  for entry in "${SECRET_PATTERNS[@]}"; do
    combined+="${combined:+|}${entry#*|}"
  done

  # The patterns must match real-looking secrets, or every scan below would
  # pass for nothing. The samples are built here so no real-looking secret is
  # written in this file.
  printf '%s\n' "sb_""secret_$(printf 'A%.0s' {1..22})_$(printf 'b%.0s' {1..8})" \
    "eyJ$(printf 'a%.0s' {1..30}).eyJ$(printf 'b%.0s' {1..30}).$(printf 'c%.0s' {1..43})" >"$samples"
  if [[ "$(grep -cE -e "$combined" "$samples")" -eq 2 ]] &&
    python3 -I -c 'import re, sys; lines = open(sys.argv[2]).read().split("\n")[:2]; sys.exit(0 if all(re.search(sys.argv[1], l) for l in lines) else 1)' \
      "$combined" "$samples"; then
    pass "the secret patterns match a real-looking secret key and JWT"
  else
    fail "the secret patterns match a real-looking secret key and JWT"
  fi
  printf '%s\n' "$FAKE_SECRET_KEY" "sb_secret_…" "sb_secret_offline_test_key" "$FAKE_LEGACY_KEY" >"$samples"
  if ! grep -qE -e "$combined" "$samples"; then
    pass "they don't match the short fakes in the tests, or \"sb_secret_…\" in prose"
  else
    fail "they don't match the short fakes in the tests, or \"sb_secret_…\" in prose" \
      "$(grep -E -e "$combined" "$samples" | tr '\n' ' ')"
  fi

  # Tracked files, and new files not yet added (but not gitignored ones such
  # as a developer's public/config.js, which holds only a publishable key).
  # Only file:line is printed, never the match.
  hits="$(cd "$REPO_ROOT" && git grep -n -I -E --untracked -e "$combined" | cut -d: -f1,2)"
  if [[ -z "$hits" ]]; then
    pass "no file in the working tree holds a secret key, JWT, token or password"
  else
    fail "no file in the working tree holds a secret key, JWT, token or password" "at: $(one_line "$hits")"
  fi

  output="$(python3 -I -c "$HISTORY_SCAN_PY" "$REPO_ROOT" "$combined" 2>&1)"
  status=$?
  if [[ "$status" -eq 0 ]]; then
    pass "no commit on any branch ever added one (the repo is public, so history counts)"
  else
    fail "no commit on any branch ever added one (the repo is public, so history counts)" \
      "in (commit file): $(one_line "$output"). Revoke it first; rewriting history comes second."
  fi

  hits="$(cd "$REPO_ROOT" && git ls-files -- 'config.js' '*/config.js' 'public/_headers' '.env' '*/.env')"
  if [[ -z "$hits" ]]; then
    pass "no config.js, public/_headers or .env is tracked by git"
  else
    fail "no config.js, public/_headers or .env is tracked by git" "tracked: $(one_line "$hits")"
  fi
}

test_url_mode_itself() {
  section "6. URL mode, against local servers"
  local good="$WORK_DIR/url-good" bare="$WORK_DIR/url-bare" output status expected

  if ! make_site "$good" "$TEST_ORIGIN"; then
    fail "builds a copy of the site to serve" "exit $WC_STATUS: $(one_line "$WC_OUTPUT")"
    return
  fi
  start_headers_server "$good"
  output="$(bash "$THIS_SCRIPT" "http://127.0.0.1:$SERVER_PORT" 2>&1)"
  status=$?
  stop_server "$SERVER_PID"
  if [[ "$status" -eq 0 ]]; then
    pass "passes against a correct build: config.js, and public/ with its _headers"
  else
    fail "passes against a correct build: config.js, and public/ with its _headers" "exit $status: $(one_line "$output")"
  fi

  # Every placeholder was delivered in ISSUE-040, so launch row A14 expects this.
  if grep -qF "No placeholder marks deployed." <<<"$output"; then
    pass "reports no placeholder marks for public/ as committed"
  else
    fail "reports no placeholder marks for public/ as committed" "$(one_line "$(grep -A1 'placeholder marks' <<<"$output")")"
  fi

  # public/ as committed: no config.js and no _headers, as if the build
  # command had never run. Plus one real mark in index.html and one in
  # landing.js, which the placeholder warning must count, and nothing else.
  mkdir -p "$bare"
  cp -R "$PUBLIC_DIR/." "$bare/"
  rm -f "$bare/config.js" "$bare/_headers"
  printf '%s\n' '<p data-placeholder>[Placeholder: a test mark]</p>' >>"$bare/index.html"
  printf '%s\n' "export const TEST_MARK = { text: 'a test mark', placeholder: true };" >>"$bare/js/landing.js"
  start_headers_server "$bare"
  output="$(bash "$THIS_SCRIPT" "http://127.0.0.1:$SERVER_PORT" 2>&1)"
  status=$?
  stop_server "$SERVER_PID"
  if [[ "$status" -eq "$EXIT_FAILED" ]]; then
    pass "fails against a site served without config.js or security headers"
  else
    fail "fails against a site served without config.js or security headers" "exit $status"
  fi
  for expected in "✗ /config.js returns $HTTP_OK" "✗ Content-Security-Policy is set" "✗ X-Content-Type-Options is nosniff"; do
    if grep -qF "$expected" <<<"$output"; then
      pass "names the failure: ${expected#✗ }"
    else
      fail "names the failure: ${expected#✗ }" "not in: $(one_line "$output")"
    fi
  done
  if grep -qF "! 2 lines with placeholder marks are deployed" <<<"$output"; then
    pass "counts the two placeholder marks added to it, and nothing else"
  else
    fail "counts the two placeholder marks added to it, and nothing else" "$(one_line "$(grep -A1 'placeholder marks' <<<"$output")")"
  fi
}

local_mode() {
  local tool
  for tool in python3 git curl osascript; do
    command -v "$tool" >/dev/null || setup_problem "Local mode needs $tool."
  done
  [[ -x "$CHROME" ]] || setup_problem "Chrome not found at: $CHROME. Install Google Chrome or set CHROME_BIN."

  local config_before headers_before shell
  config_before="$(fingerprint "$PUBLIC_DIR/config.js")"
  headers_before="$(fingerprint "$PUBLIC_DIR/_headers")"
  make_fake_repo "$FAKE_REPO" "$TEST_ORIGIN"

  if [[ "${SHELLS[0]}" != "dash" ]]; then
    echo "Note: dash isn't installed, so write-config.sh is tested with sh and bash --posix only."
  fi
  for shell in "${SHELLS[@]}"; do
    test_write_config_in "$shell"
  done
  test_default_output_dir
  test_headers_file
  test_public_has_nothing_the_csp_blocks
  test_csp_in_browser
  test_no_secrets
  test_url_mode_itself

  section "Your own files"
  if [[ "$(fingerprint "$PUBLIC_DIR/config.js")" == "$config_before" &&
    "$(fingerprint "$PUBLIC_DIR/_headers")" == "$headers_before" ]]; then
    pass "public/config.js and public/_headers are exactly as they were before this run"
  else
    fail "public/config.js and public/_headers are exactly as they were before this run"
  fi
}

# ------------------------------------------------------------------------------
# URL mode
# ------------------------------------------------------------------------------

url_mode() {
  local base="${1%/}" output status url count

  command -v python3 >/dev/null || setup_problem "URL mode needs python3."

  section "test_034: the page is served, and repo-only files aren't"
  output="$(bash "$TEST_034" "$base" 2>&1)"
  status=$?
  printf '%s\n' "$output" | sed 's/^/    /'
  check "$status" "tests/deploy/test_034_workers_site.sh passes" "exit $status"

  section "/config.js"
  local config="$WORK_DIR/config.js"
  status="$(http_get "$base/config.js" "$config")"
  if [[ "$status" == "$HTTP_OK" ]]; then
    pass "/config.js returns $HTTP_OK"
  else
    fail "/config.js returns $HTTP_OK" "got HTTP $status $(cat "$WORK_DIR/curl_error" 2>/dev/null). Is the build command set?"
    : >"$config"
  fi
  grep -q '^const CONFIG = {' "$config"
  check $? "it defines CONFIG"
  grep -qF 'sb_publishable_' "$config"
  check $? "it holds a publishable key (sb_publishable_…)"
  ! grep -qF 'sb_secret_' "$config"
  check $? "it holds no secret key (sb_secret_…)" "REVOKE that key in Supabase now, then fix the build variable."
  ! grep -qE 'eyJ[A-Za-z0-9_-]{20,}' "$config"
  check $? "it holds no legacy anon or service_role key (a JWT)"
  ! grep -qF -e "$PLACEHOLDER_URL" -e "$PLACEHOLDER_KEY" "$config"
  check $? "it isn't config.example.js's placeholders"
  url="$(sed -n "s/^[[:space:]]*SUPABASE_URL:[[:space:]]*'\([^']*\)'.*/\1/p" "$config" | head -n 1)"
  [[ "$url" == "$SAME_ORIGIN_API_PATH" ]]
  check $? "its SUPABASE_URL is '$SAME_ORIGIN_API_PATH', so the browser sends Supabase requests to the site itself (ISSUE-033)" "got '$url'"

  section "Security headers on /"
  local page="$WORK_DIR/index.html" headers="$WORK_DIR/headers.txt"
  status="$(http_get "$base/" "$page" "$headers")"
  if [[ "$status" == "$HTTP_OK" ]]; then
    output="$(python3 -I -c "$CHECK_HEADERS_PY" response "$headers" "$page" "$DEPLOY_TESTS_DIR" 2>&1)"
    if [[ $? -eq 0 ]]; then
      report_header_checks <<<"$output"
    else
      fail "the header checks ran" "$(one_line "$output")"
    fi
  else
    fail "/ returns $HTTP_OK, to read its headers" "got HTTP $status"
  fi
  status="$(http_get "$base/_headers" "$WORK_DIR/headers-file")"
  if [[ "$status" == "$HTTP_NOT_FOUND" ]]; then
    pass "/_headers is not served ($HTTP_NOT_FOUND): Cloudflare reads it as settings"
  else
    fail "/_headers is not served ($HTTP_NOT_FOUND): Cloudflare reads it as settings" "got HTTP $status"
  fi

  # A warning only: previews are checked long before the copy is final.
  section "Placeholder copy (warning only)"
  count=0
  local path
  # admin-emails.js isn't here: the event reminder keeps one marked gap on
  # purpose (ISSUE-040), and only the admin sees it, with a warning.
  for path in / /js/landing.js /js/rules.js; do
    if [[ "$(http_get "$base$path" "$WORK_DIR/placeholder-check")" == "$HTTP_OK" ]]; then
      count=$((count + $(count_placeholder_marks "$WORK_DIR/placeholder-check" "$([[ "$path" == *.js ]] && echo js || echo html)")))
    fi
  done
  if [[ "$count" -eq 0 ]]; then
    echo "  No placeholder marks deployed."
  else
    echo "  ! $count lines with placeholder marks are deployed. Fine on a preview; replace them before"
    echo "    launch (README § Placeholder content, CONTENT_CHECKLIST.md)."
  fi
}

main() {
  command -v curl >/dev/null || setup_problem "This script needs curl."

  case "${1:-}" in
    "") local_mode ;;
    http://* | https://*) url_mode "$1" ;;
    *)
      echo "Usage: $0 [site URL]" >&2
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
