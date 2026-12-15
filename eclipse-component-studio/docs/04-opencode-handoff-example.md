# 04 — Illustrative OpenCode Handoff

> **Illustrative only.** This is not generated output from a working tool; ECS has no
> implementation yet. It shows the shape, specificity, and tone the codegen must aim
> for. Paths and snippets are simplified from real Eclipse files. The final generator
> will emit exact before/after fragments and hashes from the indexed source.

## Scenario

The user previewed a dashboard card wrapper that uses `glass-card`. They changed the
wrapper's horizontal padding at the `md` breakpoint from `md:p-5` to `md:px-6` (keeping
the vertical padding), rounded the wrapper from `rounded-3xl` to `rounded-2xl`, and
swapped one title's color utility from `text-muted-foreground` to `text-foreground`.
A separate pending edit to the shared `Button` definition was left in the Changes
drawer and is **not** included in this handoff. The example numbers (files, places)
are illustrative.

## What the clipboard would contain

````markdown
# Eclipse Component Studio — Change Handoff

Project: Black Eclipse (`Black-Eclipse-site/`)
Base revision: 1dbc885f (working tree)
Source fingerprint at build: dirty-7c1e9a2 (indexed 2026-12-14 15:42 local)
Status: Ready (0 errors, 0 warnings)
Scope: Component definition — local `GlassTile` card wrapper (4 widgets in this file).
Studio did not modify any repository file.

## Summary

| File | Change | Scope |
| --- | --- | --- |
| `src/components/screens/dashboard/home-primitives.tsx` | Card shell: `rounded-3xl` → `rounded-2xl`; `md:p-5` → `md:px-6` + `md:py-5` | Definition of the local `GlassTile` wrapper |
| `src/components/screens/dashboard/home-primitives.tsx` | Title color: `text-muted-foreground` → `text-foreground` | Title element inside that wrapper |

Design intent:
- Keep the frosted-glass surface exactly as-is (`glass-card`). Do not add
  `backdrop-blur-*` utilities or replace the glass class with an opaque background.
- Preserve the existing responsive behavior: base padding `p-4` stays; only the `md`
  horizontal padding becomes `px-6`, while `md:py-5` remains.

## Change 1 — `src/components/screens/dashboard/home-primitives.tsx`

Find this element (source line 92 at index time; line number is only a hint):

```tsx
<div
  className="relative flex min-w-0 flex-col overflow-hidden rounded-3xl glass-card p-4 md:p-5"
>
```

Replace its `className` with:

```tsx
<div
  className="relative flex min-w-0 flex-col overflow-hidden rounded-2xl glass-card p-4 md:px-6 md:py-5"
>
```

Why `md:px-6 md:py-5` instead of `md:p-5 md:px-6`: `px` and `py` are more specific
than `p` in the same conflict group; leaving `md:p-5` would be redundant and fragile.
Base `p-4` is unchanged.

For the title element immediately inside the card header:

```diff
- <div className="text-xs text-muted-foreground">{label}</div>
+ <div className="text-xs text-foreground">{label}</div>
```

Do not touch any other `text-muted-foreground` usage, including the subtitle line
below it.

## Preconditions (check before editing)

- The two "find" blocks above must still match the files after trimming whitespace.
- If either block no longer matches, stop and report the drift. Do not approximate the
  replacement or search for similar cards in other files.

## Do not change

- Data fetching, props, event handlers, chart options, or `glass-card` / `dark:*`
  utilities.
- Any file not listed above.
- Do not leave Studio debug attributes (`data-ecs-*`) or fixture values in the code.

## Verification (run from `Black-Eclipse-site/`)

1. `npx tsc --noEmit`
2. `npm run test` (or the targeted failing test first if you are iterating; the full
   suite must pass before calling it done)
3. UI change: rebuild/refresh the desktop window with `npm run desktop:refresh` so the
   running app serves the change, then verify the card in dark and light mode.
````

## Why this shape

- **Grounded:** file, element, old and new strings, and why the conflict resolution is
  written that way.
- **Safe for an agent:** preconditions and "do not change" instructions are explicit.
- **Verifiable:** commands match the repo's actual rules, including the desktop refresh
  obligation for UI edits.
- **Small:** only the touched lines are shown; no whole-file dump, no invented
  components, no fixture data, no preview-only code.
- **Honest:** the wording distinguishes what Studio knows from the index ("used in 9
  files") from runtime truth it does not claim.
