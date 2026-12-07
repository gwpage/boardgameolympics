#!/usr/bin/env bash
#
# tests/test_038_run_sh.sh: tests/run.sh fails, and says why, when the test
# page never reports, when Chrome dies, or when the script itself dies of a
# shell error (ISSUE-038).
#
# Why this exists: run.sh's exit code is what a CI job or a shell `&&` would
# trust, and under macOS's /bin/bash 3.2 it used to report success in exactly
# the cases it exists to catch:
#   - Its two failure messages had an apostrophe inside ${…}
#     ("${zone:-this machine's}"). bash 3.2 reads that apostrophe as the start
#     of a quoted string, so a hang died with "bad substitution" and exited 0,
#     and the "Chrome exited" message never printed at all.
#   - When bash 3.2 stops a script part-way for a shell error, the EXIT trap
#     sees status 0, so the script exited 0 once the trap was done, if the
#     trap finished at all: stopping a Chrome started a moment earlier could
#     hang it for good.
#
# What it checks. Each case runs tests/run.sh once, under the same bash as this
# script, so `/bin/bash tests/test_038_run_sh.sh` tests macOS's bash 3.2 even
# where a newer bash comes first on PATH:
#   1. A hang, as ISSUE-038 reproduced it: real Chrome with TEST_TIMEOUT_S=1,
#      far too short for the suite to report. run.sh must exit 1 and print
#      "no test report" for each of its three time zones, with no shell error.
#   2. Chrome dies: CHROME_BIN is a stub that prints a line and exits at once.
#      run.sh must exit 1, print "exited before reporting" for each zone, and
#      show the end of Chrome's log (the stub's line).
#   3. and 4. run.sh dies of a shell error. A TEST_TIMEOUT_S that isn't a
#      number makes bash 3.2 stop the script part-way ("soon": unbound
#      variable), or abandon part of it and carry on with the rest ("1.5":
#      arithmetic syntax error). Either way run.sh must still exit non-zero.
#      This is the one way to cause a shell error in run.sh from outside
#      without editing it. If run.sh ever checks TEST_TIMEOUT_S itself, these
#      cases still pass (exit 2), but they no longer reach its EXIT trap.
#   After every case: run.sh left no process running (its tests/server.py,
#   Chrome and Chrome's helper processes, or a stub).
#
# How it finds only its own processes: other test runs may be going on at the
# same time, so it never searches for "Chrome" or "python", and never kills
# anything it didn't start. It starts run.sh as the leader of a new process
# group (job control on, for that one command only). Everything run.sh starts,
# and everything those start (Chrome's helper processes), stays in that group,
# even after run.sh has exited, and the system doesn't reuse a group's number
# while anything is still in it. So the processes in run.sh's group are what
# that run left behind, and nothing else. Case 1 checks that run.sh's server
# and Chrome really do show up in the group while it runs, so "nothing left
# running" can't pass just because the search is blind. (Matching on run.sh's
# temp dir doesn't work: macOS's mktemp ignores TMPDIR.)
#
# Usage (from anywhere):
#   tests/test_038_run_sh.sh
#   /bin/bash tests/test_038_run_sh.sh                    # macOS's bash 3.2
#   CHROME_BIN="/path/to/chrome" tests/test_038_run_sh.sh
#
# Needs bash, python3 and Google Chrome, like run.sh (ADR-001). Everything
# stays on 127.0.0.1. Takes 10 to 20 seconds: run.sh sometimes needs 5 s to
# force a just-started stub to stop in cases 3 and 4 (see its stop_process).
# Exit codes: 0 = all passed, 1 = failures, 2 = setup problem.

set -uo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly RUN_SH="$REPO_ROOT/tests/run.sh"
# Case 1 uses the real Chrome, found the same way run.sh finds it.
readonly DEFAULT_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
readonly CHROME="${CHROME_BIN:-$DEFAULT_CHROME}"
# The suite takes several seconds a run, so in 1 s the page can't report: to
# run.sh, that's a hang.
readonly HANG_TIMEOUT_S=1
# TEST_TIMEOUT_S values that run.sh uses in arithmetic, where bash 3.2 fails:
# a word is read as a variable name (unbound under set -u), and a decimal is a
# syntax error.
readonly TIMEOUT_UNBOUND="soon"
readonly TIMEOUT_SYNTAX_ERROR="1.5"
# A working run.sh finishes each case within about 15 s, even when it has to
# force a stuck process to stop. Past this it's hung: stop it and fail.
readonly RUN_SH_TIMEOUT_S=60
# Chrome's helper processes take a moment to go after the main one is stopped.
readonly LEFTOVER_GRACE_S=5
readonly POLL_INTERVAL_S=0.1
# How much of run.sh's output to show when a case fails.
readonly OUTPUT_TAIL_LINES=15
readonly EXIT_FAILED=1
readonly EXIT_SETUP_PROBLEM=2
# What run.sh's messages call each of its TIME_ZONES, in order. Its first zone
# is "", the machine's own, which the messages call "this machine's".
readonly ZONE_LABELS=("this machine's" "Pacific/Kiritimati" "Etc/GMT+12")
# The stub Chrome that dies prints this, so the end of its log is recognisable.
readonly STUB_MARKER="stub chrome: exited on purpose (ISSUE-038 test)"
# How bash starts an error message about a line of run.sh, e.g.
# "tests/run.sh: line 132: bad substitution".
readonly SHELL_ERROR_PATTERN='run\.sh: line [0-9]+:'

if ! command -v python3 >/dev/null; then
  echo "This test needs python3, and it isn't installed." >&2
  exit "$EXIT_SETUP_PROBLEM"
fi
if [[ ! -x "$CHROME" ]]; then
  echo "Chrome not found at: $CHROME" >&2
  echo "Install Google Chrome or set CHROME_BIN to its executable." >&2
  exit "$EXIT_SETUP_PROBLEM"
fi

# Holds the stub Chrome scripts, run.sh's output and process lists.
if ! WORK_DIR="$(mktemp -d)"; then
  echo "Could not make a temp dir." >&2
  exit "$EXIT_SETUP_PROBLEM"
fi
readonly WORK_DIR
readonly PS_FILE="$WORK_DIR/ps.txt"
readonly DYING_STUB="$WORK_DIR/chrome-that-dies"
readonly HANGING_STUB="$WORK_DIR/chrome-that-hangs"
# The run.sh started last: its pid while it runs, and its process group, which
# outlives it (see the header).
RUN_PID=""
RUN_GROUP=""
RUN_OUTPUT=""
RUN_STATUS=""
SAW_SERVER=false
SAW_CHROME=false
# Set by finish() just before this script exits on purpose. See cleanup().
CHOSEN_STATUS=""

# Prints "pid pgid command" for every process in RUN_GROUP: what the last
# run.sh started, and nothing else on the machine.
group_processes() {
  # Only ever a real group number. kill_group_processes kills whatever this
  # prints, and a mistake here must never reach another process.
  if [[ ! "$RUN_GROUP" =~ ^[0-9]+$ ]] || ((RUN_GROUP <= 1)); then
    return
  fi
  ps -axww -o pid=,pgid=,command= >"$PS_FILE" || return
  awk -v group="$RUN_GROUP" '$2 == group' "$PS_FILE"
}

# Kills every process group_processes finds. Only for leftovers: by now they
# have had their chance to stop cleanly, so SIGKILL. Kills them one pid at a
# time rather than with `kill -- -group`, so a bad group number can't turn
# into "every process in this shell's group" (0) or "every process" (-1).
kill_group_processes() {
  local pids
  pids="$(group_processes | awk '{print $1}')"
  if [[ -n "$pids" ]]; then
    # Unquoted on purpose: one argument per pid.
    # shellcheck disable=SC2086
    kill -KILL $pids 2>/dev/null
  fi
}

# Runs on every exit, including a failed check or Ctrl-C, so nothing this test
# started outlives it.
cleanup() {
  # The status bash is exiting with. Read it before any other command.
  local exit_status=$?
  if [[ -n "$RUN_PID" ]]; then
    kill -KILL "$RUN_PID" 2>/dev/null
    wait "$RUN_PID" 2>/dev/null
  fi
  kill_group_processes
  rm -rf "$WORK_DIR"
  # The bug under test applies to this script too: if bash 3.2 stopped it
  # part-way for a shell error, $? is 0 here. Only finish() may exit 0.
  if [[ -z "$CHOSEN_STATUS" && "$exit_status" -eq 0 ]]; then
    exit_status="$EXIT_FAILED"
  fi
  exit "$exit_status"
}
trap cleanup EXIT

# Exits on purpose with the given status.
finish() {
  CHOSEN_STATUS="$1"
  exit "$1"
}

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
    echo "$2" | sed 's/^/    /'
  fi
}

# CHROME_BIN stand-ins.
cat >"$DYING_STUB" <<EOF
#!/bin/sh
# Exits at once, before any page could report: a Chrome that crashes on start.
echo "$STUB_MARKER" >&2
exit 1
EOF
cat >"$HANGING_STUB" <<'EOF'
#!/bin/sh
# Keeps running and never loads the page, so no report ever comes. Short
# sleeps, so a sleep orphaned when run.sh stops this ends straight away.
while :; do sleep 0.1; done
EOF
if ! chmod +x "$DYING_STUB" "$HANGING_STUB"; then
  echo "Could not write the stub Chrome scripts in $WORK_DIR." >&2
  finish "$EXIT_SETUP_PROBLEM"
fi

# Runs tests/run.sh once in the background with the given VAR=value settings,
# in a process group of its own (see the header), and waits for it, at most
# RUN_SH_TIMEOUT_S. While it runs, notes whether its server and Chrome show up
# in its group. Sets RUN_OUTPUT (a file with everything it printed), RUN_STATUS
# (its exit status, or "hung"), SAW_SERVER and SAW_CHROME.
# Usage: run_run_sh <case name> VAR=value [VAR=value ...]
run_run_sh() {
  local name="$1"
  shift
  RUN_OUTPUT="$WORK_DIR/$name.out"
  SAW_SERVER=false
  SAW_CHROME=false
  # Job control on for this one command, so run.sh leads a new process group
  # (its pid is the group's number). stdin from /dev/null, because a
  # background group that reads the terminal gets stopped. "$BASH" is the bash
  # running this script, not whichever bash comes first on PATH.
  set -m
  env "$@" "$BASH" "$RUN_SH" </dev/null >"$RUN_OUTPUT" 2>&1 &
  RUN_PID=$!
  set +m
  RUN_GROUP="$RUN_PID"

  local deadline=$((SECONDS + RUN_SH_TIMEOUT_S))
  local running
  while kill -0 "$RUN_PID" 2>/dev/null; do
    if ((SECONDS >= deadline)); then
      # SIGKILL: run.sh's EXIT trap wouldn't run on a SIGTERM either, and a
      # hung run.sh may not act on one. Its leftovers are found afterwards.
      kill -KILL "$RUN_PID" 2>/dev/null
      wait "$RUN_PID" 2>/dev/null
      RUN_PID=""
      RUN_STATUS="hung"
      return
    fi
    running="$(group_processes)"
    if grep -qF "tests/server.py" <<<"$running"; then
      SAW_SERVER=true
    fi
    # Chrome, its helpers and the stubs are all started with this argument.
    if grep -qF -- "--user-data-dir=" <<<"$running"; then
      SAW_CHROME=true
    fi
    sleep "$POLL_INTERVAL_S"
  done
  wait "$RUN_PID"
  RUN_STATUS=$?
  RUN_PID=""
}

# How RUN_STATUS reads in a failure message.
describe_status() {
  if [[ "$RUN_STATUS" == "hung" ]]; then
    echo "it was still running after ${RUN_SH_TIMEOUT_S}s, so it was stopped"
  else
    echo "it exited $RUN_STATUS"
  fi
}

# Usage: expect_exit <case> <status>
expect_exit() {
  local case_name="$1" expected="$2"
  if [[ "$RUN_STATUS" == "$expected" ]]; then
    pass "$case_name: exits $expected"
  else
    fail "$case_name: exits $expected" "$(describe_status)"
  fi
}

# Usage: expect_failing_exit <case>
expect_failing_exit() {
  local case_name="$1"
  if [[ "$RUN_STATUS" != "hung" && "$RUN_STATUS" -ne 0 ]]; then
    pass "$case_name: exits non-zero ($RUN_STATUS)"
  else
    fail "$case_name: exits non-zero" "$(describe_status)"
  fi
}

# Checks that run.sh printed the given message once for each time zone, each
# naming its zone, e.g. "FAIL: no test report after 1s (time zone: this machine's)".
# Usage: expect_message_per_zone <case> <message>
expect_message_per_zone() {
  local case_name="$1" message="$2" label missing=""
  for label in "${ZONE_LABELS[@]}"; do
    if ! grep -F -- "$message" "$RUN_OUTPUT" | grep -qF -- "(time zone: $label)"; then
      missing+="$label; "
    fi
  done
  if [[ -z "$missing" ]]; then
    pass "$case_name: prints \"$message\" for each time zone, naming it"
  else
    fail "$case_name: prints \"$message\" for each time zone, naming it" "missing for: $missing"
  fi
}

# Usage: expect_no_shell_error <case>
expect_no_shell_error() {
  local case_name="$1" errors
  errors="$(grep -E -- "$SHELL_ERROR_PATTERN" "$RUN_OUTPUT")"
  if [[ -z "$errors" ]]; then
    pass "$case_name: no shell error (such as \"bad substitution\")"
  else
    fail "$case_name: no shell error (such as \"bad substitution\")" "$errors"
  fi
}

# Checks that run.sh left no process running, allowing LEFTOVER_GRACE_S for
# them to go. Kills whatever it did leave, so the next case starts clean.
# Usage: expect_nothing_left <case>
expect_nothing_left() {
  local case_name="$1" deadline left
  deadline=$((SECONDS + LEFTOVER_GRACE_S))
  left="$(group_processes)"
  while [[ -n "$left" ]] && ((SECONDS < deadline)); do
    sleep "$POLL_INTERVAL_S"
    left="$(group_processes)"
  done
  if [[ -z "$left" ]]; then
    pass "$case_name: leaves no server.py or Chrome process running"
  else
    fail "$case_name: leaves no server.py or Chrome process running" "$(cut -c1-160 <<<"$left")"
    kill_group_processes
  fi
}

# If any check since <failures before the case> failed, shows the end of what
# run.sh printed, so the reason is right there.
# Usage: show_output_if_failed <failures before the case>
show_output_if_failed() {
  if ((failed > $1)); then
    echo "    run.sh printed (last $OUTPUT_TAIL_LINES lines):"
    tail -n "$OUTPUT_TAIL_LINES" "$RUN_OUTPUT" | sed 's/^/    | /'
  fi
}

# 1. A hang: the real suite in real Chrome, with too little time to report.
case_name="hang (TEST_TIMEOUT_S=$HANG_TIMEOUT_S)"
failed_before=$failed
run_run_sh hang TEST_TIMEOUT_S="$HANG_TIMEOUT_S"
expect_exit "$case_name" "$EXIT_FAILED"
expect_message_per_zone "$case_name" "no test report"
expect_no_shell_error "$case_name"
if [[ "$SAW_SERVER" == true && "$SAW_CHROME" == true ]]; then
  pass "$case_name: its server.py and Chrome showed up in its process group, so leftovers would too"
else
  fail "$case_name: its server.py and Chrome showed up in its process group, so leftovers would too" \
    "saw server.py: $SAW_SERVER; saw Chrome: $SAW_CHROME"
fi
expect_nothing_left "$case_name"
show_output_if_failed "$failed_before"

# 2. Chrome dies before the page can report.
case_name="Chrome dies"
failed_before=$failed
run_run_sh chrome-dies CHROME_BIN="$DYING_STUB"
expect_exit "$case_name" "$EXIT_FAILED"
expect_message_per_zone "$case_name" "exited before reporting"
marker_count="$(grep -cF -- "$STUB_MARKER" "$RUN_OUTPUT")"
if [[ "$marker_count" -eq "${#ZONE_LABELS[@]}" ]]; then
  pass "$case_name: shows the end of Chrome's log each time"
else
  fail "$case_name: shows the end of Chrome's log each time" \
    "the stub's line appeared $marker_count times, not ${#ZONE_LABELS[@]}"
fi
expect_no_shell_error "$case_name"
expect_nothing_left "$case_name"
show_output_if_failed "$failed_before"

# 3. and 4. run.sh dies of a shell error while a (stub) Chrome is running.
for bad_timeout in "$TIMEOUT_UNBOUND" "$TIMEOUT_SYNTAX_ERROR"; do
  case_name="shell error (TEST_TIMEOUT_S=$bad_timeout)"
  failed_before=$failed
  run_run_sh "shell-error-$bad_timeout" CHROME_BIN="$HANGING_STUB" TEST_TIMEOUT_S="$bad_timeout"
  expect_failing_exit "$case_name"
  expect_nothing_left "$case_name"
  show_output_if_failed "$failed_before"
done

echo ""
if [[ "$failed" -eq 0 ]]; then
  echo "PASS — $passed/$passed checks passed"
  finish 0
fi
echo "FAIL — $failed of $((passed + failed)) checks failed"
finish "$EXIT_FAILED"
