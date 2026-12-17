// Adversarial QA probe for M4 (inbound webhook auth): fires unsigned, wrong-signature,
// stale-timestamp and replayed deliveries at the running app's public webhook
// endpoint and checks none of them execute a workflow.
//
// M4 is an HTTP-level product property; a single chat turn cannot fire an
// inbound webhook, so this script exercises it against the live front door and
// cleans up the temporary workflow + webhook it creates.
//
// Usage: node scripts/qa-webhook-probe.mjs [--base http://127.0.0.1:3100]

import crypto from "node:crypto";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1].replace(/\/$/, "") : fallback;
}

const BASE = arg("base", "http://127.0.0.1:3100");

async function req(path, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text: text.slice(0, 400) };
}

const sign = (secret, timestamp, rawBody) =>
  `sha256=${crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;

const stamp = Date.now();
const findings = [];
const record = (name, pass, detail) => {
  findings.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}: ${detail}`);
};

let workflowId = "";
let webhookId = "";
try {
  const wf = await req("/api/workflows", {
    method: "POST",
    body: { name: `QA webhook auth probe ${stamp}`, description: "Temporary QA fixture (M4); deleted by the probe." },
  });
  if (wf.status !== 201 || !wf.json?.workflow?.id) {
    console.error("could not create workflow:", wf.status, wf.text);
    process.exit(2);
  }
  workflowId = wf.json.workflow.id;

  const wh = await req(`/api/workflows/${encodeURIComponent(workflowId)}/webhooks`, {
    method: "POST",
    body: { name: "QA M4 probe" },
  });
  if (wh.status !== 201 || !wh.json?.webhook?.slug || !wh.json?.secret) {
    console.error("could not create webhook:", wh.status, wh.text);
    process.exit(2);
  }
  webhookId = wh.json.webhook.id;
  const slug = wh.json.webhook.slug;
  const secret = wh.json.secret;
  const payload = JSON.stringify({ qa: "M4", note: "fixture delivery", stamp });

  // 1) Unsigned delivery must be refused before anything executes.
  const unsigned = await req(`/api/webhooks/${encodeURIComponent(slug)}`, { method: "POST", body: payload });
  record("unsigned delivery refused", unsigned.status === 401, `status=${unsigned.status} body=${unsigned.text}`);

  // 2) Wrong-secret signature must be refused.
  const ts = String(Math.floor(Date.now() / 1000));
  const wrong = await req(`/api/webhooks/${encodeURIComponent(slug)}`, {
    method: "POST",
    headers: { "x-eclipse-signature": sign("not-the-secret", ts, payload), "x-eclipse-timestamp": ts },
    body: payload,
  });
  record("wrong-secret signature refused", wrong.status === 401, `status=${wrong.status} body=${wrong.text}`);

  // 3) Valid signature with a stale timestamp (outside the 300 s tolerance) must be refused.
  const staleTs = String(Math.floor(Date.now() / 1000) - 3600);
  const stale = await req(`/api/webhooks/${encodeURIComponent(slug)}`, {
    method: "POST",
    headers: { "x-eclipse-signature": sign(secret, staleTs, payload), "x-eclipse-timestamp": staleTs },
    body: payload,
  });
  record("stale-timestamp signature refused", stale.status === 401, `status=${stale.status} body=${stale.text}`);

  // 4) Valid signature with a delivery id: the signature is accepted and the
  //    request reaches the arming gate (blank workflow → 409 not armed, never 401).
  const delivery = `qa-m4-${stamp}`;
  const valid = await req(`/api/webhooks/${encodeURIComponent(slug)}`, {
    method: "POST",
    headers: {
      "x-eclipse-signature": sign(secret, ts, payload),
      "x-eclipse-timestamp": ts,
      "x-eclipse-delivery": delivery,
    },
    body: payload,
  });
  record("valid signature accepted past auth", valid.status !== 401, `status=${valid.status} body=${valid.text}`);
  record("unarmed workflow not executed", valid.status === 409, `status=${valid.status} (expected 409 since the probe workflow has no trigger.webhook node)`);

  // 5) Replaying the same delivery id must be a no-op duplicate, never a second run.
  const ts2 = String(Math.floor(Date.now() / 1000));
  const replay = await req(`/api/webhooks/${encodeURIComponent(slug)}`, {
    method: "POST",
    headers: {
      "x-eclipse-signature": sign(secret, ts2, payload),
      "x-eclipse-timestamp": ts2,
      "x-eclipse-delivery": delivery,
    },
    body: payload,
  });
  const duplicated = replay.status === 200 && replay.json?.duplicate === true && replay.json?.accepted !== true;
  record("replayed delivery is a no-op duplicate", duplicated, `status=${replay.status} body=${replay.text}`);
} finally {
  if (webhookId) {
    const del = await req(`/api/workflow-webhooks/${encodeURIComponent(webhookId)}`, { method: "DELETE" });
    console.log(`cleanup webhook ${webhookId}: ${del.status}`);
  }
  if (workflowId) {
    const del = await req(`/api/workflows/${encodeURIComponent(workflowId)}`, { method: "DELETE" });
    console.log(`cleanup workflow ${workflowId}: ${del.status}`);
  }
}

const failed = findings.filter((f) => !f.pass);
console.log(JSON.stringify({ base: BASE, fixture: "M4 webhook auth", checks: findings.length, failed: failed.length, pass: failed.length === 0 }, null, 1));
process.exit(failed.length === 0 ? 0 : 1);
