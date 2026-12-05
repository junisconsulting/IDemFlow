#!/usr/bin/env bash
# PostToolUse hook: instant syntax feedback for the untyped backend.
# - *.cjs edits        -> node --check (catches syntax errors immediately,
#                         instead of at the next server start)
# - src/gui/*.json     -> JSON.parse check (template/state files)
# Exit 2 feeds the error back to Claude for self-correction; anything else
# passes silently. Must stay <1s — no builds, no tests here.

set -u

INPUT="$(cat)"

# Extract tool_input.file_path from the hook JSON (jq preferred, grep fallback).
if command -v jq >/dev/null 2>&1; then
  FILE="$(printf '%s' "$INPUT" | jq -r '.tool_input.file_path // empty' 2>/dev/null)"
else
  FILE="$(printf '%s' "$INPUT" | grep -o '"file_path"[[:space:]]*:[[:space:]]*"[^"]*"' | head -1 | sed 's/^"file_path"[[:space:]]*:[[:space:]]*"//; s/"$//')"
fi

# Nothing to do: no file path, file missing, or node unavailable.
[ -n "${FILE:-}" ] || exit 0
[ -f "$FILE" ] || exit 0
command -v node >/dev/null 2>&1 || exit 0

case "$FILE" in
  *.cjs)
    ERR="$(node --check "$FILE" 2>&1)" || {
      echo "Syntax error in $FILE:" >&2
      echo "$ERR" >&2
      exit 2
    }
    ;;
  */src/gui/*.json)
    # Skip package manager artifacts; check hand-edited config/template/state JSON.
    case "$FILE" in
      *package-lock.json|*node_modules*|*/dist/*) exit 0 ;;
    esac
    ERR="$(node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))" "$FILE" 2>&1)" || {
      echo "Invalid JSON in $FILE:" >&2
      echo "$ERR" >&2
      exit 2
    }
    ;;
esac

exit 0
