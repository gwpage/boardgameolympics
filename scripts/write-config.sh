#!/bin/sh
#
# scripts/write-config.sh: the Worker's build command (ISSUE-030, ADR-003,
# ADR-030, ADR-044).
#
# WHAT IT DOES
#   Writes the two files in public/ that hold per-project settings and so are
#   never committed (both are gitignored):
#     config.js  The Supabase Project URL and publishable key, which the
#                browser loads before the app. Same shape as
#                public/config.example.js.
#     _headers   The security headers Cloudflare adds to every response:
#                scripts/_headers.template with the Supabase origin filled in,
#                so the Content-Security-Policy allows exactly this project
#                (ADR-044).
#   Wrangler then uploads public/ (wrangler.jsonc). It reads _headers as
#   settings and doesn't serve it.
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
#     optional "/", or that is still the placeholder. The origin also goes
#     into _headers, so nothing else may get through: a stray line break would
#     add a header line of its own;
#   - a space or control character (such as a pasted line break) in either.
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
# Exit codes: 0 = both files written, 1 = couldn't write them,
# 2 = settings missing or wrong, or a usage error (nothing written).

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
# public/config.example.js's placeholder, in case it's copied into the dashboard.
readonly PLACEHOLDER_URL='https://your-project.supabase.co'
# The token in the template that becomes the origin.
readonly ORIGIN_PLACEHOLDER='__SUPABASE_ORIGIN__'
readonly TEMPLATE_NAME='_headers.template'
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

# The template must have somewhere to put the origin, or the CSP would block
# every call to Supabase.
if ! grep -v '^[[:space:]]*#' "$template" | grep -qF "$ORIGIN_PLACEHOLDER"; then
  fail "$template has no $ORIGIN_PLACEHOLDER outside comments, so the CSP wouldn't allow Supabase." "$EXIT_WRITE_FAILED"
fi

# --- Writing -----------------------------------------------------------------

# Written to temporary names first and renamed at the end, so a failure never
# leaves half a file behind for Wrangler to upload.
tmp_config="$out_dir/.config.js.$$"
tmp_headers="$out_dir/._headers.$$"
trap 'rm -f "$tmp_config" "$tmp_headers"' EXIT
trap 'exit "$EXIT_WRITE_FAILED"' HUP INT TERM

url_js=$(js_string_contents "$origin")
key_js=$(js_string_contents "$key")

{
  printf '%s\n' \
    '// config.js: GENERATED by scripts/write-config.sh at deploy time (ADR-003, ADR-030).' \
    "// Don't edit it: change the Worker's build variables in Cloudflare instead." \
    '// The publishable key is safe in the browser: Row Level Security protects the data.' \
    '// public/config.example.js explains each setting.'
  printf 'const CONFIG = {\n'
  printf "  SUPABASE_URL: '%s',\n" "$url_js"
  printf "  SUPABASE_PUBLISHABLE_KEY: '%s'\n" "$key_js"
  printf '};\n'
} >"$tmp_config" || fail "couldn't write $tmp_config." "$EXIT_WRITE_FAILED"

# The origin holds only https://, letters, digits, dots and dashes (checked
# above), none of them special in a sed replacement or the | delimiter.
{
  printf '%s\n' \
    '# _headers: GENERATED by scripts/write-config.sh at deploy time (ADR-044).' \
    '# Edit scripts/_headers.template instead; this file is rewritten on every deploy.' \
    ''
  sed "/^[[:space:]]*#/!s|$ORIGIN_PLACEHOLDER|$origin|g" "$template"
} >"$tmp_headers" || fail "couldn't write $tmp_headers." "$EXIT_WRITE_FAILED"

if ! awk -v max="$MAX_HEADERS_LINE_LENGTH" 'length($0) > max { too_long = 1 } END { exit too_long }' "$tmp_headers"; then
  fail "a line in $TEMPLATE_NAME is longer than $MAX_HEADERS_LINE_LENGTH characters. Cloudflare would skip it without a word, so the build stops here. Shorten it." "$EXIT_WRITE_FAILED"
fi

mv -f "$tmp_config" "$out_dir/config.js" || fail "couldn't create $out_dir/config.js." "$EXIT_WRITE_FAILED"
mv -f "$tmp_headers" "$out_dir/_headers" || fail "couldn't create $out_dir/_headers." "$EXIT_WRITE_FAILED"

# The origin isn't secret (it's in config.js for everyone); the key is never printed.
printf 'write-config: wrote config.js and _headers in %s for %s\n' "$out_dir" "$origin"
