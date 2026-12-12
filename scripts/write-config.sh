#!/bin/sh
#
# scripts/write-config.sh: the Worker's build command (ISSUE-030, ADR-003,
# ADR-030, ADR-044, ISSUE-033, ADR-026).
#
# WHAT IT DOES
#   Writes the two files in public/ that are made at deploy time and so are
#   never committed (both are gitignored):
#     config.js  Where the browser sends Supabase requests, and the
#                publishable key. Same shape as public/config.example.js.
#                The URL is always '/api', the site's own address: the
#                Worker script (worker/api-proxy.js) forwards /api/* to the
#                project, so ad blockers that strip the sign-in token from
#                requests to another site have nothing to strip (ADR-026).
#     _headers   The security headers Cloudflare adds to every static file:
#                a copy of scripts/_headers.template (ADR-044). Its
#                Content-Security-Policy allows requests and pictures from
#                the site itself only, since everything goes through /api.
#   Wrangler then uploads public/ and the Worker script (wrangler.jsonc). It
#   reads _headers as settings and doesn't serve it.
#
# THE SUPABASE_URLs
#   The Worker forwards to wrangler.jsonc's vars.SUPABASE_URL, a runtime
#   variable: a running Worker can't see build variables. Previews (Worker
#   Previews, for branches other than master) read their own copy,
#   previews.vars.SUPABASE_URL, because they don't inherit vars. The key in
#   config.js only works with its own project. So this script stops the build
#   unless the SUPABASE_URL build variable, set beside the key, names the same
#   project as both of wrangler.jsonc's. It can't tell a preview build from a
#   production one, and they share build variables, so both must match.
#   Changing projects means changing all three, and the build says so if one
#   is missed.
#
# WHO RUNS IT
#   Cloudflare Workers Builds, on every push (production and previews), as the
#   build command `sh scripts/write-config.sh`, from the repo root. The values
#   come from the Worker's build variables (Settings → Build → Variables and
#   secrets; SETUP_CLOUDFLARE.md):
#     SUPABASE_URL              the Project URL, https://<ref>.supabase.co
#     SUPABASE_PUBLISHABLE_KEY  the publishable key, sb_publishable_…
#   Locally you don't need it: copy public/config.example.js to
#   public/config.js instead (README § Local development).
#
# USAGE
#   SUPABASE_URL=… SUPABASE_PUBLISHABLE_KEY=… sh scripts/write-config.sh [OUTPUT_DIR]
#   OUTPUT_DIR defaults to the public/ folder beside this script's folder,
#   wherever it's run from. tests/deploy/test_030_deploy.sh always passes a
#   temporary folder, so testing never overwrites a developer's own
#   public/config.js.
#
# REFUSES, writing nothing, so a bad setting fails the build instead of
# shipping a broken or unsafe site:
#   - either variable missing or empty;
#   - a secret key (sb_secret_…) in either variable: config.js is public, and
#     a secret key bypasses Row Level Security (ADR-014);
#   - a key that isn't a publishable key: a legacy anon or service_role key (a
#     JWT; service_role is a secret too), or the placeholder;
#   - a URL that isn't https://<host>, with nothing after the host but an
#     optional "/", or that is still the placeholder. It's compared with
#     wrangler.jsonc's and printed in the build log, so nothing else may get
#     through;
#   - a space or control character (such as a pasted line break) in either;
#   - wrangler.jsonc missing, without exactly two "SUPABASE_URL": "…" lines
#     (vars, then previews.vars), or either one still holding the placeholder
#     or naming a different project.
#   The values the browser sees are checked again at start-up
#   (validateConfig in public/js/supabase.js).
#
# PORTABILITY
#   POSIX sh only. Cloudflare's build image is Ubuntu, where sh is dash, so no
#   bash features ([[ ]], arrays, ${var//…}, local, pipefail). test_030 runs
#   it under dash, sh and bash --posix.
#
# It never prints the key. Build logs are visible to anyone with access to the
# Cloudflare account, and a mistaken secret key must not end up in them.
#
# Exit codes: 0 = both files written, 1 = couldn't write them (or a repo
# file is missing or malformed), 2 = settings missing or wrong, or a usage
# error (nothing written).

set -eu

# Byte-wise matching for the character checks below, whatever the build
# machine's locale. In some locales [A-Z] also matches lower case or accented
# letters.
LC_ALL=C
export LC_ALL

readonly EXIT_WRITE_FAILED=1
readonly EXIT_BAD_SETTINGS=2
readonly HTTPS_PREFIX='https://'
readonly PUBLISHABLE_KEY_PREFIX='sb_publishable_'
readonly SECRET_KEY_PREFIX='sb_secret_'
# Legacy anon and service_role keys are JWTs, which always start like this.
readonly LEGACY_JWT_PREFIX='eyJ'
# public/config.example.js's placeholder, in case it's copied into the
# dashboard. wrangler.jsonc holds it too until the real URL is set.
readonly PLACEHOLDER_URL='https://your-project.supabase.co'
readonly TEMPLATE_NAME='_headers.template'
# config.js's URL: the site's own address, where the Worker script forwards
# to Supabase (ADR-026). public/js/supabase.js's SAME_ORIGIN_API_PATH.
readonly SAME_ORIGIN_API_PATH='/api'
# At the repo root, beside scripts/. Its vars.SUPABASE_URL is where the Worker
# forwards, and previews.vars.SUPABASE_URL where previews do. They're read
# with grep and sed, so each must stay on one line of its own
# (tests/js/test_034_hosting_config.js checks they do).
readonly WRANGLER_NAME='wrangler.jsonc'
# A line that sets "SUPABASE_URL": "…". Comment lines start with // instead.
readonly WRANGLER_URL_LINE='^[[:space:]]*"SUPABASE_URL"[[:space:]]*:[[:space:]]*"'
# How many such lines: vars, then previews.vars.
readonly WRANGLER_URL_LINE_COUNT=2
readonly WRANGLER_HELP="Set both in $WRANGLER_NAME (vars and previews.vars) and push (SETUP_CLOUDFLARE.md Step 4)."
# Cloudflare skips a longer _headers line without failing the build.
readonly MAX_HEADERS_LINE_LENGTH=2000
readonly SETTINGS_HELP="Set it in the Worker's Settings → Build → Variables and secrets (SETUP_CLOUDFLARE.md)."

fail() {
  printf 'write-config: %s\n' "$1" >&2
  exit "${2:-$EXIT_BAD_SETTINGS}"
}

# Prints a value as the inside of a JavaScript single-quoted string: each
# backslash and single quote gets a backslash. Values never hold line breaks
# (refused below), so sed's line-by-line work is safe.
js_string_contents() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g"
}

# --- Arguments ---------------------------------------------------------------

if [ "$#" -gt 1 ]; then
  fail "usage: sh scripts/write-config.sh [OUTPUT_DIR] (OUTPUT_DIR defaults to public/)"
fi

script_dir=$(dirname "$0")
script_dir=$(cd "$script_dir" && pwd) || fail "can't find this script's own folder." "$EXIT_WRITE_FAILED"
template="$script_dir/$TEMPLATE_NAME"
wrangler_config="$script_dir/../$WRANGLER_NAME"
out_dir="${1:-$script_dir/../public}"

if [ ! -d "$out_dir" ]; then
  fail "the output folder $out_dir doesn't exist." "$EXIT_BAD_SETTINGS"
fi
out_dir=$(cd "$out_dir" && pwd) || fail "can't open the output folder $out_dir." "$EXIT_WRITE_FAILED"
if [ ! -r "$template" ]; then
  fail "$template is missing, so the security headers can't be written." "$EXIT_WRITE_FAILED"
fi

# --- Settings ----------------------------------------------------------------

url="${SUPABASE_URL-}"
key="${SUPABASE_PUBLISHABLE_KEY-}"

if [ -z "$url" ]; then
  fail "SUPABASE_URL is not set. It's the Project URL, https://<ref>.supabase.co. $SETTINGS_HELP"
fi
if [ -z "$key" ]; then
  fail "SUPABASE_PUBLISHABLE_KEY is not set. It's the project's publishable key (sb_publishable_…). $SETTINGS_HELP"
fi

# Checked first, in both variables, so this message is never hidden behind another.
refuse_secret_key() {
  case "$2" in
    *"$SECRET_KEY_PREFIX"*)
      fail "$1 holds a SECRET key (sb_secret_…). config.js is public, so anyone could read it. Replace it with the publishable key (sb_publishable_…), then revoke that secret key in the Supabase dashboard (Project Settings → API Keys): it has been in Cloudflare's settings."
      ;;
  esac
}
refuse_secret_key SUPABASE_URL "$url"
refuse_secret_key SUPABASE_PUBLISHABLE_KEY "$key"

case "$url" in
  *[[:space:][:cntrl:]]*) fail "SUPABASE_URL contains a space or a line break. Paste the Project URL again, with nothing around it." ;;
esac
case "$key" in
  *[[:space:][:cntrl:]]*) fail "SUPABASE_PUBLISHABLE_KEY contains a space or a line break. Paste the key again, with nothing around it." ;;
esac

case "$key" in
  "$PUBLISHABLE_KEY_PREFIX"?*) ;;
  "$LEGACY_JWT_PREFIX"*)
    fail "SUPABASE_PUBLISHABLE_KEY is a legacy anon or service_role key. Those are switched off for this project (ADR-014), and service_role is a secret. Use the publishable key (sb_publishable_…)."
    ;;
  *)
    fail "SUPABASE_PUBLISHABLE_KEY isn't a publishable key. It must start with sb_publishable_ (Project Settings → API Keys)."
    ;;
esac

case "$url" in
  "$HTTPS_PREFIX"*) ;;
  *) fail "SUPABASE_URL must start with https://, like https://abcdefghijklmnop.supabase.co." ;;
esac
host="${url#"$HTTPS_PREFIX"}"
host="${host%/}"
# Letters, digits, dots and dashes only: a host name, with no path, port,
# query, quote or anything else that could break config.js or _headers.
case "$host" in
  '' | *[!A-Za-z0-9.-]*)
    fail "SUPABASE_URL must be just the Project URL, like https://abcdefghijklmnop.supabase.co, with nothing after the domain."
    ;;
esac
origin="$HTTPS_PREFIX$host"
if [ "$origin" = "$PLACEHOLDER_URL" ]; then
  fail "SUPABASE_URL is still the placeholder from config.example.js. Use the project's real Project URL."
fi

# --- The Worker's SUPABASE_URL (wrangler.jsonc) -----------------------------

# See THE TWO SUPABASE_URLs in the header.
if [ ! -r "$wrangler_config" ]; then
  fail "$WRANGLER_NAME isn't beside scripts/, so the Worker's SUPABASE_URL can't be checked." "$EXIT_WRITE_FAILED"
fi
url_lines=$(grep -c "$WRANGLER_URL_LINE" "$wrangler_config" || true)
if [ "$url_lines" != "$WRANGLER_URL_LINE_COUNT" ]; then
  fail "$WRANGLER_NAME must set \"SUPABASE_URL\": \"…\" on exactly $WRANGLER_URL_LINE_COUNT lines of their own, one in vars and one in previews.vars (previews don't inherit vars); found $url_lines." "$EXIT_WRITE_FAILED"
fi
# One "<line number>:<URL>" per line, vars first. A here-document, not a pipe,
# so fail() inside the loop ends the script itself.
worker_urls=$(grep -n "$WRANGLER_URL_LINE" "$wrangler_config" |
  sed 's/^\([0-9]*\):[[:space:]]*"SUPABASE_URL"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1:\2/')
while IFS= read -r numbered_url; do
  line_number="${numbered_url%%:*}"
  worker_url="${numbered_url#*:}"
  worker_url="${worker_url%/}"
  where="$WRANGLER_NAME's SUPABASE_URL on line $line_number (vars for the live site, previews.vars for previews)"
  if [ "$worker_url" = "$PLACEHOLDER_URL" ]; then
    fail "$where, where the Worker sends requests, is still the placeholder. Make it $origin, the same as the SUPABASE_URL build variable. $WRANGLER_HELP"
  fi
  if [ "$worker_url" != "$origin" ]; then
    fail "SUPABASE_URL is $origin, but $where, where the Worker sends requests, is $worker_url. The key only works with its own project, so make them all the same Project URL. $WRANGLER_HELP"
  fi
done <<URLS
$worker_urls
URLS

# --- Writing -----------------------------------------------------------------

# Written to temporary names first and renamed at the end, so a failure never
# leaves half a file behind for Wrangler to upload.
tmp_config="$out_dir/.config.js.$$"
tmp_headers="$out_dir/._headers.$$"
trap 'rm -f "$tmp_config" "$tmp_headers"' EXIT
trap 'exit "$EXIT_WRITE_FAILED"' HUP INT TERM

url_js=$(js_string_contents "$SAME_ORIGIN_API_PATH")
key_js=$(js_string_contents "$key")

{
  printf '%s\n' \
    '// config.js: GENERATED by scripts/write-config.sh at deploy time (ADR-003, ADR-030).' \
    "// Don't edit it: change the Worker's build variables in Cloudflare instead." \
    '// The publishable key is safe in the browser: Row Level Security protects the data.' \
    "// SUPABASE_URL is this site's own $SAME_ORIGIN_API_PATH: the Worker script forwards it to $origin (ADR-026)." \
    '// public/config.example.js explains each setting.'
  printf 'const CONFIG = {\n'
  printf "  SUPABASE_URL: '%s',\n" "$url_js"
  printf "  SUPABASE_PUBLISHABLE_KEY: '%s'\n" "$key_js"
  printf '};\n'
} >"$tmp_config" || fail "couldn't write $tmp_config." "$EXIT_WRITE_FAILED"

{
  printf '%s\n' \
    '# _headers: GENERATED by scripts/write-config.sh at deploy time (ADR-044).' \
    '# Edit scripts/_headers.template instead; this file is rewritten on every deploy.' \
    ''
  cat "$template"
} >"$tmp_headers" || fail "couldn't write $tmp_headers." "$EXIT_WRITE_FAILED"

if ! awk -v max="$MAX_HEADERS_LINE_LENGTH" 'length($0) > max { too_long = 1 } END { exit too_long }' "$tmp_headers"; then
  fail "a line in $TEMPLATE_NAME is longer than $MAX_HEADERS_LINE_LENGTH characters. Cloudflare would skip it without a word, so the build stops here. Shorten it." "$EXIT_WRITE_FAILED"
fi

mv -f "$tmp_config" "$out_dir/config.js" || fail "couldn't create $out_dir/config.js." "$EXIT_WRITE_FAILED"
mv -f "$tmp_headers" "$out_dir/_headers" || fail "couldn't create $out_dir/_headers." "$EXIT_WRITE_FAILED"

# The origin isn't secret (sign-in links name it); the key is never printed.
printf 'write-config: wrote config.js and _headers in %s for %s\n' "$out_dir" "$origin"
