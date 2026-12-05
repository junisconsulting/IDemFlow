## Summary

What this PR does and why. One paragraph is usually enough; link related issues with `Closes #N`.

## Type of change

- [ ] `feat` — new feature
- [ ] `fix` — bug fix
- [ ] `refactor` — code change that neither fixes a bug nor adds a feature
- [ ] `docs` — documentation only
- [ ] `test` — adding or correcting tests
- [ ] `chore` — build, tooling, dependencies

## Test plan

How you verified this change. Be specific:

- [ ] `npm test` passes (in `src/gui`)
- [ ] `npm run build` passes (in `src/gui`)
- [ ] Manual check on a test tenant (describe the steps and what you saw)

## Checklist

- [ ] No tenant IDs, secrets, tokens or customer data in code, tests, fixtures or screenshots
- [ ] No directory write outside `mode === "live"` (dry run never changes directory state)
- [ ] New dependencies are AGPL-compatible
- [ ] Docs updated, and a line added to `docs/release-notes/unreleased.md` for a user-visible change
