#!/usr/bin/env node
/*
 * Branch-sync guard: catch a PR branch that was built on a *squash-merged* (or
 * rebase-merged) base, which is how `main` silently stopped receiving 49
 * commits.
 *
 * The failure it detects (2026-12-07):
 *   - PR #34 was squash-merged into `main` as a single new commit.
 *   - The branch kept its original commits and continued from them.
 *   - `origin/main` was therefore NOT an ancestor of the branch, and GitHub
 *     reported the next PR as CONFLICTING forever. The branch's work was on the
 *     remote but invisible from `main`.
 *
 * A normal branch that is merely behind `main` is fine: merging `main` in (or
 * letting strict checks demand it) produces a merge commit. This script only
 * fails on the two signatures that cannot be fixed by a normal merge:
 *
 *   1. SQUASH: some commit in the branch's history has exactly the same tree as
 *      the base tip, yet the base tip is not an ancestor. The content is already
 *      present under a different commit.
 *   2. REBASE: every commit the branch adds over the base is patch-equivalent to
 *      a commit already on the base (`git cherry` reports `-` for all of them).
 *
 * Run: `npm run check:branch-sync` (also in CI as the `merge-base guard` job and
 * in `npm run check:all`). Never squash- or rebase-merge a branch that will be
 * reused; use a merge commit so the branch head becomes an ancestor of `main`.
 */

const { execFileSync, spawnSync } = require("child_process");

function fail(message, code = 1) {
  console.error(`\nbranch-sync: ${message}\n`);
  process.exit(code);
}

function readArg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

function git(args, { allowFailure = false } = {}) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    if (allowFailure) return null;
    const detail = (error.stderr || error.stdout || "").toString().trim();
    fail(`\`git ${args.join(" ")}\` failed${detail ? `:\n${detail}` : ""}`, 2);
  }
}

function isAncestor(ancestor, descendant) {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  const detail = (result.stderr || "").toString().trim();
  fail(`\`git merge-base --is-ancestor ${ancestor} ${descendant}\` failed${detail ? `:\n${detail}` : ""}`, 2);
}

const base = readArg("--base", process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : "origin/main");
const head = readArg("--head", "HEAD");

const baseCommit = git(["rev-parse", "--verify", `${base}^{commit}`], { allowFailure: true });
if (!baseCommit) {
  fail(
    `cannot resolve base ref \`${base}\`. Fetch it first (\`git fetch origin\`) or pass \`--base <ref>\`.`,
    2,
  );
}
const headCommit = git(["rev-parse", "--verify", `${head}^{commit}`], { allowFailure: true });
if (!headCommit) fail(`cannot resolve head ref \`${head}\``, 2);

const short = (sha) => sha.slice(0, 8);
const baseName = `${base} (${short(baseCommit)})`;

// The healthy case: the branch already contains the base tip. Merge commits keep
// this true after every merge, so continued work on the same branch stays clean.
if (isAncestor(baseCommit, headCommit)) {
  console.log(`branch-sync: ok - ${baseName} is an ancestor of ${head} (${short(headCommit)}).`);
  process.exit(0);
}

// 1. SQUASH signature: the base tip's tree already exists somewhere in the
// branch's history. Two commits with identical trees hold identical content, so
// a normal merge would produce a giant phantom conflict.
const baseTree = git(["rev-parse", `${baseCommit}^{tree}`]);
const headLog = git(["log", "--format=%h %T %s", headCommit]).split(/\r?\n/);
const squashSource = headLog.find((line) => line.split(" ")[1] === baseTree);

if (squashSource) {
  console.error(
    [
      "",
      `branch-sync: SQUASH-MERGE DIVERGENCE detected.`,
      "",
      `  ${baseName} is not an ancestor of ${head} (${short(headCommit)}),`,
      `  but its exact tree (${baseTree.slice(0, 12)}) already exists in this branch's history.`,
      squashSource ? `  Matching commit: ${squashSource}` : "",
      "",
      "  This is what a squash-merged PR looks like when its branch is reused:",
      "  the same content sits on both sides under different commits, so GitHub",
      "  marks the PR CONFLICTING and `main` never receives the branch's work.",
      "",
      "  Fix it by merging the base in, keeping the branch's (identical) content:",
      "",
      `    git fetch origin`,
      `    git merge ${base} -X ours`,
      "    git push",
      "",
      "  Then merge the PR with a MERGE COMMIT. Never squash or rebase a branch",
      "  that will be reused (see ADR-088 / docs/repository-guards.md).",
      "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
  process.exit(1);
}

// 2. REBASE signature: every commit the branch adds is patch-equivalent to a
// commit already on the base, so a rebase merge replayed the same work upstream
// and left the branch on the old SHAs.
const cherry = git(["cherry", baseCommit, headCommit], { allowFailure: true });
const cherryLines = cherry ? cherry.split(/\r?\n/).filter(Boolean) : [];
const alreadyUpstream = cherryLines.filter((line) => line.startsWith("-"));

if (cherryLines.length > 0 && alreadyUpstream.length === cherryLines.length) {
  console.error(
    [
      "",
      "branch-sync: REBASE-MERGE DIVERGENCE detected.",
      "",
      `  Every commit on ${head} is already upstream as a different commit:`,
      ...alreadyUpstream.map((line) => `    ${line.slice(0, 100)}`),
      "",
      "  The branch was rebase-merged and then reused. Recreate it from the base:",
      "",
      `    git fetch origin`,
      `    git branch backup/$(git rev-parse --short ${head}) ${head}`,
      `    git reset --hard ${base}`,
      "",
      "  or merge the base in with `-X ours` if you only need to reconcile.",
      "  Never squash or rebase a branch that will be reused (see ADR-088).",
      "",
    ].join("\n"),
  );
  process.exit(1);
}

// A normal branch behind its base. Strict required checks will ask for the merge
// before the PR can land; nothing here is broken.
console.log(
  `branch-sync: ok - ${head} (${short(headCommit)}) is a normal continuation of ${baseName}; ` +
    "merge the base in before merging the PR if the ruleset asks for it.",
);
