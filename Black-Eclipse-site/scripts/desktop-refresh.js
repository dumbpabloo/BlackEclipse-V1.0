#!/usr/bin/env node
// Native build wrapper (Next.js retired): builds the Vite SPA, be-server, and
// python/harness into .desktop-payload/ via scripts/desktop-payload.js.
// Dev contributors run directly from the repo (`npm run desktop:dev`); for an
// optional quick local copy into an installed Windows app, run `npm run sync:python`.
const { spawnSync } = require("child_process");
const path = require("path");
const r = spawnSync(process.execPath, [path.join(__dirname, "desktop-payload.js"), ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
