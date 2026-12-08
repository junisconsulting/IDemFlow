#!/usr/bin/env bash
# Stop hook: the deterministic verify gate.
#
# Prompt rules ("always run the tests") are suggestions; a Stop hook is a
# constraint. Claude cannot end a turn while the working tree is red — exit 2
# feeds the failing output back so it can fix it instead of declaring success.
#
# This is also the single entry point the verify skill and CI use:
#   bash .claude/hooks/verify.sh   ->  exit 0 = green, exit 2 = red
#
# Only runs what the changed files actually need. A turn that changed nothing
# (research, questions, planning) costs one `git status` and exits.

set -uo pipefail

ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || true)}"
[ -n "${ROOT:-}" ] && [ -d "$ROOT" ] || exit 0
GUI="$ROOT/src/gui"
command -v node >/dev/null 2>&1 || exit 0

# --- hook payload -----------------------------------------------------------
# The Stop event delivers JSON on stdin. Absent when run by hand or in CI.
INPUT=""
[ -t 0 ] || INPUT="$(timeout 1 cat 2>/dev/null || true)"

TALLY=""
if [ -n "$INPUT" ] && command -v jq >/dev/null 2>&1; then
  # Claude is already in a forced-continuation state — do not block again.
  [ "$(printf '%s' "$INPUT" | jq -r '.stop_hook_active // false')" = "true" ] && exit 0
  TALLY="${TMPDIR:-/tmp}/idemflow-verify-gate-$(printf '%s' "$INPUT" | jq -r '.session_id // "unknown"')"
fi

# --- failure handling -------------------------------------------------------
# shortcut: hard cap at 3 blocks per session. A gate that can wedge a session
# gets switched off by the user, and then there is no gate at all.
# Upgrade path: drop the cap once the checks have proven non-flaky in practice.
fail() {
  local label="$1" log="$2" n=0
  if [ -n "$TALLY" ]; then
    n=$(( $(cat "$TALLY" 2>/dev/null || echo 0) + 1 ))
    echo "$n" >"$TALLY"
    if [ "$n" -gt 3 ]; then
      echo "verify gate: '$label' still red after 3 blocks — standing down, fix it manually" >&2
      exit 0
    fi
  fi
  echo "verify gate: $label FAILED — fix this before finishing." >&2
  # Truncated: hook feedback is capped, and a wall of passing output just
  # pushes the actual task out of the context window.
  tail -c 4000 "$log" >&2
  exit 2
}

# run <label> <workdir> <command...>
run() {
  local label="$1" dir="$2"; shift 2
  local log; log="$(mktemp)"
  ( cd "$dir" && "$@" ) >"$log" 2>&1 || fail "$label" "$log"
  rm -f "$log"
}

# --- what changed -----------------------------------------------------------
# Derived from git, not from a hand-maintained list — a new backend module is
# covered the moment it exists. Renames yield "old -> new" and fail the -f
# guard below, i.e. they are skipped rather than mis-checked.
#
# VERIFY_ALL=1 feeds every tracked file through the same matching, which is
# what CI needs: a fresh checkout has an empty working tree, so the diff-based
# selection would check nothing and report green.
if [ "${VERIFY_ALL:-}" = "1" ]; then
  CHANGED="$(git -C "$ROOT" ls-files)"
else
  CHANGED="$(git -C "$ROOT" status --porcelain 2>/dev/null | cut -c4-)"
  [ -n "$CHANGED" ] || { [ -n "$TALLY" ] && rm -f "$TALLY"; exit 0; }
fi

has() { printf '%s\n' "$CHANGED" | grep -qE "$1"; }
matching() { printf '%s\n' "$CHANGED" | grep -E "$1" || true; }

# --- 1. backend syntax ------------------------------------------------------
# The .cjs backend has no compiler; node --check is the only typo net.
while IFS= read -r f; do
  [ -n "$f" ] && [ -f "$ROOT/$f" ] || continue
  run "node --check $f" "$ROOT" node --check "$f"
done <<<"$(matching '\.cjs$')"

# --- 2. hand-edited JSON ----------------------------------------------------
while IFS= read -r f; do
  case "$f" in ""|*package-lock.json|*node_modules*|*/dist/*) continue ;; esac
  [ -f "$ROOT/$f" ] || continue
  run "JSON.parse $f" "$ROOT" \
    node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))" "$f"
done <<<"$(matching '^src/gui/.*\.json$')"

# --- 3. TypeScript ----------------------------------------------------------
# tsc strict is this project's only static gate for the frontend — there is no
# linter by design (see the verify skill: "do not invent it").
if has '^src/gui/(src|tests)/|^src/gui/tsconfig.*\.json$|^src/gui/vite\.config\.ts$'; then
  run "npx tsc -b" "$GUI" npx --no -- tsc -b
fi

# --- 3b. backend bundle -----------------------------------------------------
# The scheduled drift report runs the TypeScript baselines engine from
# dist-server/baselines.cjs — gitignored, always built, never edited. Almost
# any frontend source can sit in its import graph, so every such change
# rebuilds it (build-server.mjs itself refuses React/MSAL and apply code) and
# proves the result loads. The boot probe below cannot catch a broken bundle:
# the engine requires it lazily, only when that automation runs.
if has '^src/gui/src/|^src/gui/package.*\.json$|^src/gui/tsconfig.*\.json$|^src/gui/build-server\.mjs$'; then
  run "npm run build:server" "$GUI" npm run build:server
  run "backend bundle loads" "$GUI" node -e \
    "if (typeof require('./dist-server/baselines.cjs').runHeadlessDriftCheck !== 'function') process.exit(1)"
fi

# --- 4. unit tests ----------------------------------------------------------
# Pure logic, no network — these also pin fixed bugs against regressions.
if has '^src/gui/(src|tests)/|^src/gui/[^/]*\.cjs$|^src/gui/package.*\.json$'; then
  run "npm test" "$GUI" npm test
fi

# --- 5. backend boot probe --------------------------------------------------
# node --check parses, it does not execute: a bad require or a top-level throw
# only surfaces on boot. A port the OS picks (PORT=0, read back from the boot
# line) AND a throwaway DATA_DIR — a fixed port probed whatever already listened
# there (a local IDemFlow container on 3031 answered 401, 2026-12-06), and the
# user's persisted JSON is never touched. The ENTRA_* pair is
# blanked and IDEMFLOW_INSECURE_NO_AUTH=1 set, so the gated probes pass whatever
# the calling shell exports — without the switch they answer 503, and with the
# pair set (or under NODE_ENV=production, hence its pin) the switch is ignored.
if has '^src/gui/[^/]*\.cjs$' && command -v curl >/dev/null 2>&1; then
  LOG="$(mktemp)"; DATATMP="$(mktemp -d)"
  ( cd "$GUI"; exec env PORT=0 DATA_DIR="$DATATMP" ENTRA_TENANT_ID= ENTRA_CLIENT_ID= \
      IDEMFLOW_INSECURE_NO_AUTH=1 NODE_ENV=development node server.cjs ) >"$LOG" 2>&1 &
  PID=$!
  trap 'kill "$PID" 2>/dev/null' EXIT

  # Probe after the "ready" line: until the boot wait ends a store read answers 503 (ADR 0029).
  BOOTPORT=""
  for _ in $(seq 30); do
    BOOTPORT="$(sed -n 's/.*Server listening on .*, port \([0-9][0-9]*\).*/\1/p' "$LOG" | head -n 1)"
    [ -n "$BOOTPORT" ] && grep -q '^\[IDemFlow\] ready' "$LOG" && break
    kill -0 "$PID" 2>/dev/null || break
    sleep 0.5
  done

  # health, branding and auth-config are public; the rest pass through the switch.
  for EP in health branding auth-config automations automation-templates config; do
    CODE="$(curl -s -o "$LOG.body" -w '%{http_code}' "http://localhost:${BOOTPORT:-0}/api/$EP" || true)"
    if [ "$CODE" != "200" ] || \
       ! node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))" "$LOG.body" 2>/dev/null; then
      { echo "GET /api/$EP -> HTTP $CODE (expected 200 + parseable JSON)"
        echo "--- server output ---"; cat "$LOG"; } >"$LOG.err"
      fail "backend boot probe" "$LOG.err"
    fi
  done

  kill "$PID" 2>/dev/null
  trap - EXIT
  rm -rf "$LOG" "$LOG.body" "$DATATMP"
fi

# --- 6. PowerShell offline self-check ---------------------------------------
# Every mock-based suite in scripts/tests/, each exiting non-zero on the first failing
# assertion. Globbed rather than listed: a second script's suite must not need a
# gate edit to be run, or it silently never runs.
# A snap-installed pwsh is not on PATH in every hook shell, hence the fallback.
if has '^scripts/.*\.ps1$'; then
  PWSH="$(command -v pwsh || echo /snap/bin/pwsh)"
  if [ -x "$PWSH" ]; then
    for suite in "$ROOT"/scripts/tests/*.Tests.ps1; do
      [ -e "$suite" ] || continue
      run "$(basename "$suite" .Tests.ps1) self-check" "$ROOT" \
        "$PWSH" -NoProfile -File "$suite"
    done
  else
    # Never skip silently — an unrun gate must not read as a passed one.
    echo "verify gate: pwsh not found, PowerShell suite SKIPPED" >&2
  fi
fi

[ -n "$TALLY" ] && rm -f "$TALLY"
exit 0
