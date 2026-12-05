---
name: retro
description: End-of-session retrospective for IDemFlow — sweep the session for learnings and persist each one into its canonical place (skill, CLAUDE.md, backlog, or memory). Use when asked for a retro ("what did we learn", "retro", "persist learnings"), after sessions with surprises or first-attempt failures, or when the CLAUDE.md Learning Loop rule triggers.
---

# Session Retro

Goal: nothing learned in this session evaporates. Sweep, then persist — each learning into exactly ONE canonical place. If nothing qualifies, say so and change nothing; forced learnings are noise.

## 1. Sweep the session for four signals

1. **Docs lied or had gaps** — a skill, CLAUDE.md section, or doc claimed X; reality was Y. (Example class: a documented command needed different flags, a "canonical" pattern didn't exist in the code.)
2. **First attempt failed non-obviously** — something needed debugging that the next session would hit again (tool quirks, ordering constraints, platform behaviors). Example from the past: Vitest swallows `console.warn` from `beforeAll` hooks whose tests all skip — fixed by writing to stderr.
3. **Environment facts not derivable from the repo** — tenant licensing state, portal behaviors, app-registration settings, local machine quirks.
4. **Repeated manual sequences** — the same multi-step dance performed twice+ (candidate for a skill extension or a permissions allowlist entry).

## 2. Place each learning (decision rules)

| Learning is… | Goes to | Why |
| --- | --- | --- |
| An always-true rule or decision criterion, expressible in 1–4 lines | `CLAUDE.md` (root, or `src/gui/CLAUDE.md` if scoped to that directory) | Loaded every session — but expensive context; keep it short |
| A correction/extension to an existing procedure | The matching skill in `.claude/skills/*/SKILL.md`, edited in place | Skills are the procedure's single source of truth |
| A new recurring procedure (>3 steps or real risk) | A new skill — only if it will genuinely recur | Avoid skill sprawl; one-offs don't get skills |
| A code defect or deferred refactor | `docs/engineering-backlog.md` (with evidence pointer + what makes the fix safe) | Repo-visible, ordered, reviewable |
| User preference / project context invisible in the repo | Auto-memory (`~/.claude/projects/<project>/memory/` + `MEMORY.md` index) | Persists across sessions — but is Claude-local and per-developer, NOT shared via git |
| Volatile state that will change soon (trial licenses, running processes, current drift) | **Nowhere permanent.** Prefer dynamic detection in code/tests | Stale "facts" are worse than none — see `tests/integration/premium.ts` for the pattern |

Repo artifacts are shared truth (git, visible to every session and reviewer); memory is personal. When in doubt between the two, prefer the repo artifact.

## 3. Persistence rules

- **Update, don't duplicate**: search for an existing section/entry covering the topic first; correct it instead of appending a second version.
- **Smallest diff**: a learning is one correction, not a rewrite of the artifact around it.
- **Delete falsified content**: if the session proved a documented claim wrong, removing/correcting it IS the learning. A wrong doc is worse than no doc.
- **One canonical place**: if two artifacts need to know, one gets the content, the other gets a pointer.

## 4. Verify

- If CLAUDE.md or docs were edited: every backticked path still resolves (`test -e` spot check).
- If a skill was edited: its frontmatter description still matches what the skill now does.
- Report the persisted learnings as a short list (artifact → one-line change). "No learnings this session" is a valid, honest result.
