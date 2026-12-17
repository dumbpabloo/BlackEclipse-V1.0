// Raw orderflow retention + rollup job.
//
//   npm run orderflow:retention                 # dry run with default windows
//   npm run orderflow:retention -- --apply
//   npm run orderflow:retention -- --apply --days 3 --depth-days 14
//
// Aggregates TradeTick rows older than --days into OrderflowRollup buckets
// (default 60s) and deletes the raw rows; prunes DepthSnapshot older than
// --depth-days. Honors BE_DATA_DIR / BE_DB_PATH like src/lib/db.ts.

import path from "node:path";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../src/generated/prisma/client";
import { retentionConfigFromEnv, runOrderflowRetention } from "../src/lib/orderflow/retention";

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

const dataDir = process.env.BE_DATA_DIR ? path.resolve(process.env.BE_DATA_DIR) : process.cwd();
const dbPath = process.env.BE_DB_PATH ? path.resolve(process.env.BE_DB_PATH) : path.join(dataDir, "jdds.db");
const adapter = new PrismaBetterSqlite3({ url: `file:${dbPath}` });
const prisma = new PrismaClient({ adapter });

async function main() {
  const env = retentionConfigFromEnv();
  const days = argValue("--days");
  const depthDays = argValue("--depth-days");
  const historyDays = argValue("--history-days");
  const depthRes = argValue("--depth-res");
  const bucket = argValue("--bucket-ms");
  const apply = process.argv.includes("--apply");
  const result = await runOrderflowRetention(prisma, {
    tradeDays: days !== undefined ? Number(days) : env.tradeDays,
    depthDays: depthDays !== undefined ? Number(depthDays) : env.depthDays,
    depthHistoryDays: historyDays !== undefined ? Number(historyDays) : env.depthHistoryDays,
    segmentResMs: depthRes !== undefined ? Number(depthRes) * 1000 : env.depthSegmentResMs,
    bucketMs: bucket !== undefined ? Number(bucket) : env.bucketMs,
    dryRun: !apply,
  });
  console.log(JSON.stringify({ dbPath, ...result }, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((err) => { console.error(err); process.exit(1); });
