#!/usr/bin/env bash
# PreToolUse hook on Bash: refuses a `git commit` until Claude has done the
# pre-commit learning check (CLAUDE.md "Learning Loop"). A reminder alone came too late — the
# commit had already run — so the commit must carry the outcome as a prefix:
# LEARNING_CHECK=done (fix added to this commit) or LEARNING_CHECK=none.
# Any other command passes silently. Without jq the hook passes everything.

set -u

CMD="$(jq -r '.tool_input.command // empty' 2>/dev/null)"

# `git [options] commit` in command position: at a line start or after ; & | (,
# optionally behind VAR=value prefixes, so quoted text such as `echo "git commit"` does not count.
GIT_COMMIT='git([[:space:]]+-[^[:space:]]+([[:space:]]+[^-[:space:]][^[:space:]]*)?)*[[:space:]]+commit([[:space:]]|$)'
START='(^|[;&|(])[[:space:]]*'
ENV='([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*'

printf '%s' "$CMD" | grep -Eq "$START$ENV$GIT_COMMIT" || exit 0
printf '%s' "$CMD" | grep -Eq "${START}LEARNING_CHECK=(done|none)[[:space:]]+$ENV$GIT_COMMIT" && exit 0

jq -n '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason:
  "Learning check before this commit: did this session show project knowledge missing or wrong (a command you had to find out, a pitfall you hit, a correction by the user)? If so, propose the fix as a diff in the strongest place that can hold it (a test or check; .claude/rules/ with paths:; CLAUDE.md), add it to this commit, and rerun the commit prefixed with LEARNING_CHECK=done. If nothing new came up, say so in one line and rerun it prefixed with LEARNING_CHECK=none."}}'
