---
title: Repository Guards
status: Current
last-verified: 2026-12-07
---

# Repository Guards

What stops an accidental `--force`, a stray secret, an unannounced change, or a
squash-merged branch from reaching `main`.

## Server-side guards (active)

The repository is **public**, so GitHub enforces rulesets for free. The
`protect-main` ruleset (versioned at `.github/ruleset.json`, imported
2026-11-17) applies to `~DEFAULT_BRANCH` with:

| Rule | Value |
|---|---|
| Restrict deletions | on |
| Block force pushes | on |
| Require a pull request | on, 0 required approvals today (the file records the intended public posture; bump it when a second maintainer exists) |
| Required status checks | `typecheck * lint * unit * python * evals`, `python suite (windows)`, `merge-base guard` - **strict** (the branch must be up to date before merging) |
| Allowed merge methods | **merge only** (squash and rebase are disabled) |
| Bypass list | one `RepositoryRole` admin actor, `always`, so a solo maintainer and a parallel agent session are not locked out |

A bypass is a deliberate act; everything below catches mistakes.

## Merge policy: merge commits only (ADR-088)

`main` only accepts **merge commits**. Squash- and rebase-merges rewrite history:
the branch keeps commits `main` never sees, so `main` stops being an ancestor of
the branch. On 2026-12-07 that left **49 pushed commits invisible on `main`** -
PR #34 had been squash-merged while the branch kept its original commits, so the
next PR reported `CONFLICTING` with an identical tree on both sides and GitHub
offered no way to merge it.

Three layers keep that from recurring:

1. **Repository setting** - squash and rebase merge are disabled
   (`allow_squash_merge=false`, `allow_rebase_merge=false`,
   `allow_merge_commit=true`). This is a repository setting, not part of the
   ruleset, so re-apply it if the repository is ever recreated.
2. **Ruleset** - `allowed_merge_methods: ["merge"]` plus the required
   `merge-base guard` check.
3. **Guard** - `Black-Eclipse-site/scripts/check-branch-sync.js`
   (`npm run check:branch-sync`, the `merge-base` job in
   `.github/workflows/ci.yml`, and a step in `npm run check:all`). It fails when
   the base tip is not an ancestor of the head **and** the branch carries:
   - the **squash** signature: the base tip's tree already exists in the
     branch's history (same content, different commit), or
   - the **rebase** signature: `git cherry` reports every branch commit as
     patch-equivalent to one upstream.

   It prints the exact repair: `git merge origin/main -X ours`, then push. A
   branch that is merely behind `main` passes - merging the base in is the
   normal, correct action.

If a squash somehow lands anyway, reset the branch onto `main` before the next
commit; do not keep building on the old SHAs.

Re-apply the settings and the ruleset from a clone:

```sh
gh api -X PATCH repos/OWNER/REPO \
  -f allow_squash_merge=false -f allow_rebase_merge=false -f allow_merge_commit=true

gh api -X PUT repos/OWNER/REPO/rulesets/<id> --input .github/ruleset.json
```

The ruleset file does not apply itself; editing it changes tracked content only.
Re-import after every edit so the live settings match git.

## Local hooks (free, per clone)

`.githooks/` is the committed hook directory; `core.hooksPath` is pointed at it by
`scripts/install-git-hooks.js`, which runs from `postinstall`, so a fresh
`npm install` installs every guard with no manual step.

| Hook | Blocks | Bypass (deliberate) |
|---|---|---|
| `pre-commit` | a commit authored by an email not linked to the GitHub account; a staged secret (`.env`, keys, `*.db`, provider tokens) | `GIT_COMMIT_ALLOWED_EMAIL` / `SKIP_SECRET_SCAN=1` |
| `commit-msg` | advisory only: reminds you to add a `docs/CHANGELOG.md` entry when the change-based table calls for one; does not block | `SKIP_CHANGELOG_CHECK=1` (silence) |
| `pre-push` | **deleting** or **rewriting** (non-fast-forward) `main` | `SKIP_PUSH_GUARD=1` |

`pre-push` reads the ref-update lines git feeds it, so it sees the real remote
tip; a normal fast-forward push is untouched. Protected branches are `main` plus
`PUSH_GUARD_BRANCHES` (space-separated).

Limits, stated plainly:

- `git push --no-verify` skips every hook. So does a clone that never ran
  `npm install`.
- If the remote tip is not present in the clone the hook cannot judge ancestry
  and defers to git, which still rejects a non-fast-forward push unless it is
  forced.
- A **worktree** shares the main clone's hooks and config, so guards apply there
  too.
- Server-side rules are the only thing that stops a deliberate actor with push
  access. The bypass actor can override them by design.
