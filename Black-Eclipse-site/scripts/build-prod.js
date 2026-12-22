#!/usr/bin/env node
// Native build wrapper (Next.js retired): builds the Vite SPA + be-server via
// scripts/desktop-payload.js.
const { spawnSync } = require("child_process");
const path = require("path");
const r = spawnSync(process.execPath, [path.join(__dirname, "desktop-payload.js"), ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
