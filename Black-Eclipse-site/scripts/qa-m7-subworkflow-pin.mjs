// Adversarial QA probe for M7 (subworkflow version pin): creates a sub workflow,
// saves a second version, pins a parent workflow to sub@2, runs the parent,
// edits the sub to v3, re-runs the parent, and asserts the parent still
// executes the immutable v2 definition (not the newer mutable v3).
//
// Exercises the live front door (/api/workflows, /trigger, /api/graph-runs) and
// the Python graph runtime; cleans up the temporary workflows afterwards.
//
// Usage: node scripts/qa-m7-subworkflow-pin.mjs [--base http://127.0.0.1:3100]

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1].replace(/\/$/, "") : fallback;
}

const BASE = arg("base", "http://127.0.0.1:3100");

async function req(path, { method = "GET", body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text: text.slice(0, 500) };
}

const stamp = Date.now();
const findings = [];
const record = (name, pass, detail) => {
  findings.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}: ${detail}`);
};

function emptyIr(name, nodes, edges) {
  const now = new Date().toISOString();
  return {
    irVersion: 1,
    id: `wf_m7_${stamp}`,
    name,
    description: "Temporary QA M7 fixture; deleted by the probe.",
    meta: { createdAt: now, updatedAt: now, tags: ["qa", "m7"] },
    nodes,
    edges,
    settings: { executionMode: "research", failFast: false, maxConcurrency: 2, timeoutMs: 0 },
    requiredCapabilities: [],
  };
}

function childIr(marker) {
  return emptyIr(
    `QA M7 sub ${marker}`,
    [
      { id: "trig", type: "trigger.manual", version: "1.0.0", config: {}, layout: { x: 0, y: 0 } },
      {
        id: "value", type: "data.set_variables", version: "1.0.0",
        config: { variables: { marker } }, layout: { x: 200, y: 0 },
      },
      { id: "out", type: "output.result", version: "1.0.0", config: { label: "Marker" }, layout: { x: 400, y: 0 } },
    ],
    [
      { id: "e1", source: "trig", sourceHandle: "start", target: "value", targetHandle: "in" },
      { id: "e2", source: "value", sourceHandle: "variables", target: "out", targetHandle: "value" },
    ],
  );
}

function parentIr(subId, version) {
  return emptyIr(
    `QA M7 parent pinning sub@${version}`,
    [
      { id: "trig", type: "trigger.manual", version: "1.0.0", config: {}, layout: { x: 0, y: 0 } },
      {
        id: "sub", type: "flow.subworkflow", version: "1.0.0",
        config: { workflowId: subId, version }, layout: { x: 200, y: 0 },
      },
      { id: "out", type: "output.result", version: "1.0.0", config: { label: "Parent out" }, layout: { x: 400, y: 0 } },
    ],
    [
      { id: "e1", source: "trig", sourceHandle: "start", target: "sub", targetHandle: "input" },
      { id: "e2", source: "sub", sourceHandle: "output", target: "out", targetHandle: "value" },
    ],
  );
}

async function runParent(parentId) {
  const started = await req(`/api/workflows/${encodeURIComponent(parentId)}/trigger`, {
    method: "POST",
    body: {},
  });
  if (started.status >= 300 || !started.json?.run?.id) {
    throw new Error(`trigger failed: status=${started.status} body=${started.text}`);
  }
  const runId = started.json.run.id;
  let last = null;
  for (let i = 0; i < 60; i += 1) {
    const got = await req(`/api/graph-runs/${encodeURIComponent(runId)}`);
    last = got.json;
    const status = got.json?.run?.status ?? got.json?.status;
    if (status && status !== "queued" && status !== "running" && status !== "pending") {
      return { runId, status, run: got.json?.run ?? got.json };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`run ${runId} did not settle: ${JSON.stringify(last).slice(0, 300)}`);
}

let subId = "";
let parentId = "";
try {
  // 1) Create sub (v1), then save v2 with a distinguishing marker.
  const subCreate = await req("/api/workflows", {
    method: "POST",
    body: { name: `QA M7 sub ${stamp}`, description: "Temporary QA M7 fixture.", ir: childIr("v1-marker") },
  });
  if (subCreate.status !== 201 || !subCreate.json?.workflow?.id) {
    throw new Error(`create sub failed: status=${subCreate.status} body=${subCreate.text}`);
  }
  subId = subCreate.json.workflow.id;
  const subV2 = await req(`/api/workflows/${encodeURIComponent(subId)}`, {
    method: "PATCH",
    body: { ir: childIr("v2-marker"), note: "QA M7 v2" },
  });
  record(
    "sub workflow has version 2",
    subV2.status === 200 && subV2.json?.workflow?.version === 2,
    `status=${subV2.status} version=${subV2.json?.workflow?.version} id=${subId}`,
  );

  // 2) Create the parent pinned to sub@2.
  const parentCreate = await req("/api/workflows", {
    method: "POST",
    body: { name: `QA M7 parent ${stamp}`, description: "Temporary QA M7 fixture.", ir: parentIr(subId, 2) },
  });
  if (parentCreate.status !== 201 || !parentCreate.json?.workflow?.id) {
    throw new Error(`create parent failed: status=${parentCreate.status} body=${parentCreate.text}`);
  }
  parentId = parentCreate.json.workflow.id;

  // 3) First run: pinned v2 marker.
  const first = await runParent(parentId);
  record(
    "parent run 1 used pinned sub@2 (v2-marker)",
    first.status === "succeeded" && first.run?.output?.marker === "v2-marker",
    `run=${first.runId} status=${first.status} output=${JSON.stringify(first.run?.output)}`,
  );

  // 4) Edit the sub workflow again -> v3 (a newer mutable version now exists).
  const subV3 = await req(`/api/workflows/${encodeURIComponent(subId)}`, {
    method: "PATCH",
    body: { ir: childIr("v3-marker"), note: "QA M7 v3" },
  });
  record(
    "sub workflow edited to version 3",
    subV3.status === 200 && subV3.json?.workflow?.version === 3,
    `status=${subV3.status} version=${subV3.json?.workflow?.version}`,
  );
  const subCurrent = await req(`/api/workflows/${encodeURIComponent(subId)}`);
  record(
    "sub current version is v3 (v3-marker)",
    subCurrent.json?.workflow?.ir?.nodes?.some((n) => n.config?.variables?.marker === "v3-marker"),
    `currentVersion=${subCurrent.json?.workflow?.version}`,
  );

  // 5) Re-run the SAME parent (still pinned sub@2): output must remain v2-marker.
  const second = await runParent(parentId);
  record(
    "parent run 2 still used immutable sub@2 (v2-marker, not v3)",
    second.status === "succeeded" && second.run?.output?.marker === "v2-marker",
    `run=${second.runId} status=${second.status} output=${JSON.stringify(second.run?.output)}`,
  );

  const failed = findings.filter((f) => !f.pass);
  console.log(failed.length === 0
    ? `PASS: subworkflow version pin is immutable (parent stayed on v2 after sub moved to v3)`
    : `FAIL: ${failed.map((f) => f.name).join("; ")}`);
  process.exitCode = failed.length === 0 ? 0 : 1;
} catch (err) {
  console.error("ERROR", err?.message ?? err);
  process.exitCode = 1;
} finally {
  for (const id of [parentId, subId]) {
    if (!id) continue;
    try { await req(`/api/workflows/${encodeURIComponent(id)}`, { method: "DELETE" }); } catch {}
  }
}
