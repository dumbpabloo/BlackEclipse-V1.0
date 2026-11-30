#!/usr/bin/env node
/**
 * ── README diagrams ──────────────────────────────────────────────────────────
 *
 * The public README's figures are AUTHORED SVG, exported to PNG with sharp —
 * never hand-edited bitmaps. Same rule as the hero art and the social card.
 *
 *   node scripts/make-readme-diagrams.js          # write .svg + .png
 *   node scripts/make-readme-diagrams.js --check  # fail if a PNG is stale
 *
 * Output: <repo>/.github/assets/diagrams/<name>.{svg,png}
 *
 * DIAGRAM GRAMMAR (keep every figure on it — docs/public-readme.md §3a):
 *   • 1760×830 canvas, near-black, one rounded outer card.
 *   • Eyebrow at top-left: lime dot + MONO CAPS concept label. The label names
 *     the IDEA, never the system ("ONE TURN", not "Sequence diagram").
 *   • One headline sentence under the eyebrow that states the claim.
 *   • Nodes: bold white title, gray lowercase subtitle. Dashed outline groups a
 *     scope. A dashed arrow shows the naive path that was rejected.
 *   • Lime means exactly one thing: the guarantee. Never decorate with it.
 *   • Mono annotations in the gutter argue ("only the result comes back"), they
 *     do not label ("data flow").
 *   • Every figure makes one comparison a reader can check.
 *
 * Text is measured approximately (see `w()`), so keep titles short and verify a
 * render after changing copy — overflow is silent in SVG.
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const OUT = path.resolve(__dirname, '..', '..', '.github', 'assets', 'diagrams');

const C = {
  bg: '#050607',
  panel: '#0c0e0f',
  fg: '#f4f5f2',
  mute: '#8b918d',
  faint: 'rgba(244,245,242,.14)',
  ghost: 'rgba(244,245,242,.06)',
  accent: '#b4ff42',
  accentDim: 'rgba(180,255,66,.55)',
};

const SANS = "Inter, 'Segoe UI', system-ui, sans-serif";
const MONO = "'JetBrains Mono', ui-monospace, Consolas, monospace";

const W = 1760;
const H = 830;

// ── primitives ───────────────────────────────────────────────────────────────

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

/** Rough advance width — only used to keep labels from colliding. */
const w = (text, size, weight = 400) =>
  [...String(text)].length * size * (weight >= 600 ? 0.56 : 0.52);

const txt = (x, y, s, size = 22, weight = 400, fill = C.mute, extra = '') =>
  `<text x="${x}" y="${y}" font-family="${SANS}" font-size="${size}" font-weight="${weight}" fill="${fill}"${extra}>${esc(s)}</text>`;

const mono = (x, y, s, size = 15, fill = C.mute, extra = '') =>
  `<text x="${x}" y="${y}" font-family="${MONO}" font-size="${size}" letter-spacing="2.4" fill="${fill}"${extra}>${esc(s)}</text>`;

const node = (x, y, bw, bh, title, sub, o = {}) => {
  const lines = sub ? (Array.isArray(sub) ? sub : [sub]) : [];
  const stroke = o.accent ? C.accent : C.faint;
  const fill = o.accent ? 'rgba(180,255,66,.05)' : C.panel;
  const parts = [
    `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="14" fill="${fill}" stroke="${stroke}" stroke-width="${o.accent ? 2 : 1.5}"${o.dashed ? ' stroke-dasharray="7 7"' : ''}/>`,
  ];
  const cx = x + 26;
  const blockH = 34 + lines.length * 26;
  let cy = y + (bh - blockH) / 2 + 26;
  parts.push(txt(cx, cy, title, 29, 700, C.fg));
  for (const line of lines) {
    cy += 27;
    parts.push(txt(cx, cy, line, 20, 400, o.mute || C.mute));
  }
  return parts.join('');
};

const group = (x, y, gw, gh, label) =>
  [
    `<rect x="${x}" y="${y}" width="${gw}" height="${gh}" rx="18" fill="none" stroke="${C.faint}" stroke-dasharray="9 9"/>`,
    mono(x + 26, y - 18, label, 15, 'rgba(139,145,141,.9)'),
  ].join('');

const arrow = (x1, y1, x2, y2, o = {}) => {
  const stroke = o.accent ? C.accent : 'rgba(139,145,141,.55)';
  const head = o.accent ? 'ahA' : 'ahG';
  return `<path d="M${x1} ${y1} L${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="${o.accent ? 2.5 : 1.8}"${o.dashed ? ' stroke-dasharray="8 8"' : ''} marker-end="url(#${head})"/>`;
};

/** Orthogonal routed arrow: along x, then y, then x. */
const elbow = (pts, o = {}) => {
  const stroke = o.accent ? C.accent : 'rgba(139,145,141,.55)';
  const head = o.accent ? 'ahA' : 'ahG';
  return `<polyline points="${pts.map(([x, y]) => `${x},${y}`).join(' ')}" fill="none" stroke="${stroke}" stroke-width="${o.accent ? 2.5 : 1.8}"${o.dashed ? ' stroke-dasharray="8 8"' : ''} marker-end="url(#${head})"/>`;
};

const bubble = (x, y, n, o = {}) => {
  const r = 16;
  const stroke = o.accent ? C.accent : 'rgba(139,145,141,.6)';
  return [
    `<circle cx="${x}" cy="${y}" r="${r}" fill="#0c0e0f" stroke="${stroke}" stroke-width="1.6"/>`,
    `<text x="${x}" y="${y + 6}" font-family="${MONO}" font-size="15" text-anchor="middle" fill="${o.accent ? C.accent : C.mute}">${n}</text>`,
  ].join('');
};

const frame = (eyebrow, headline, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(headline)}">
  <title>${esc(headline)}</title>
  <defs>
    <radialGradient id="glow" cx="14%" cy="-8%" r="62%">
      <stop offset="0%" stop-color="${C.accent}" stop-opacity=".10"/>
      <stop offset="100%" stop-color="${C.bg}" stop-opacity="0"/>
    </radialGradient>
    <pattern id="grid" width="44" height="44" patternUnits="userSpaceOnUse">
      <path d="M44 0H0V44" fill="none" stroke="${C.fg}" stroke-opacity=".028" stroke-width="1"/>
    </pattern>
    <marker id="ahG" viewBox="0 0 12 12" refX="10" refY="6" markerWidth="9" markerHeight="9" orient="auto-start-reverse">
      <path d="M1 1 L11 6 L1 11 z" fill="rgba(139,145,141,.75)"/>
    </marker>
    <marker id="ahA" viewBox="0 0 12 12" refX="10" refY="6" markerWidth="9" markerHeight="9" orient="auto-start-reverse">
      <path d="M1 1 L11 6 L1 11 z" fill="${C.accent}"/>
    </marker>
  </defs>
  <rect width="${W}" height="${H}" fill="${C.bg}"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <rect width="${W}" height="${H}" fill="url(#grid)"/>
  <rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="26" fill="none" stroke="${C.faint}"/>
  <circle cx="104" cy="92" r="7" fill="${C.accent}"/>
  ${mono(126, 98, eyebrow, 15, C.mute)}
  ${txt(96, 160, headline, 40, 700, C.fg)}
  ${body}
</svg>
`;

// ── 1. A TRADE IS A LOOP ─────────────────────────────────────────────────────

function loopDiagram() {
  const y = 440;
  const h = 210;
  const mid = y + 100;
  const parts = [];

  // The workspace scope holds the thesis and its conviction, nothing else.
  parts.push(
    `<rect x="376" y="${y - 40}" width="360" height="${h + 76}" rx="16" fill="none" stroke="${C.faint}" stroke-dasharray="9 9"/>`,
  );
  parts.push(mono(400, y - 16, 'WORKSPACE', 13));

  // Hunch — the part a prompt alone cannot hold.
  parts.push(
    `<rect x="96" y="${y - 120}" width="180" height="72" rx="34" fill="none" stroke="${C.faint}" stroke-dasharray="7 7"/>`,
  );
  parts.push(txt(130, y - 74, 'Hunch', 25, 700, C.fg));
  parts.push(arrow(186, y - 48, 186, y));

  parts.push(node(96, y, 250, h, 'Research', ['the data,', 'processed in code']));
  parts.push(arrow(346, mid, 396, mid));

  parts.push(node(396, y, 320, h, 'Thesis', ['what would refute it']));
  parts.push(mono(422, y + 170, 'CONVICTION', 12, 'rgba(139,145,141,.85)'));
  parts.push(`<line x1="422" y1="${y + 194}" x2="690" y2="${y + 194}" stroke="rgba(139,145,141,.38)" stroke-width="2"/>`);
  [422, 489, 556, 623, 690].forEach((x) => {
    parts.push(`<line x1="${x}" y1="${y + 186}" x2="${x}" y2="${y + 202}" stroke="rgba(139,145,141,.38)" stroke-width="2"/>`);
  });
  parts.push(`<circle cx="623" cy="${y + 194}" r="7" fill="${C.accent}"/>`);

  parts.push(arrow(716, mid, 766, mid));
  parts.push(node(766, y, 270, h, 'Sizing and risk', ['against the', 'positions you hold']));

  // The gate — the one step the model cannot take on its own.
  parts.push(arrow(1036, mid, 1086, mid));
  parts.push(
    `<rect x="1086" y="${y}" width="210" height="${h}" rx="14" fill="rgba(180,255,66,.05)" stroke="${C.accent}" stroke-width="2"/>`,
  );
  parts.push(txt(1112, y + 88, 'Gate', 27, 700, C.fg));
  parts.push(txt(1112, y + 120, 'you approve', 19, 400, C.mute));
  parts.push(txt(1112, y + 146, 'the exact', 19, 400, C.mute));
  parts.push(txt(1112, y + 172, 'order', 19, 400, C.mute));

  parts.push(arrow(1296, mid, 1346, mid));
  parts.push(node(1346, y, 318, h, 'Order', ['one send path,', 'demo or armed']));

  // New evidence returns to the thesis, never straight to an order.
  parts.push(
    elbow(
      [
        [1642, y],
        [1642, y - 170],
        [556, y - 170],
        [556, y - 44],
      ],
      { accent: true },
    ),
  );
  parts.push(mono(700, y - 212, 'NEW EVIDENCE', 15, C.accent));
  parts.push(
    txt(700, y - 186, 'filings · earnings · a price trigger · a check that failed', 21, 400, 'rgba(180,255,66,.85)'),
  );

  // The bottom strip: the three things that never move.
  parts.push(
    `<line x1="96" y1="${y + h + 70}" x2="${W - 96}" y2="${y + h + 70}" stroke="rgba(244,245,242,.08)"/>`,
  );
  ['A hunch is not a thesis', 'Evidence moves conviction', 'The gate does not move'].forEach((line, i) => {
    parts.push(mono(96 + i * 540, y + h + 112, line.toUpperCase(), 14, i === 2 ? C.accent : C.mute));
  });

  return frame(
    'A TRADE IS A LOOP',
    'A thesis, not a prompt — every run feeds evidence back.',
    parts.join('\n'),
  );
}

// ── 2. ONE TURN ──────────────────────────────────────────────────────────────

function turnDiagram() {
  const y = 330;
  const h = 185;
  const boxes = [
    ['Plan', ['the model writes', 'the plan']],
    ['Call tools', ['declared', 'permissions']],
    ['Compute', ['python does', 'the arithmetic'], true],
    ['Check sources', ['every claim keeps', 'its handle']],
    ['Answer', ['with the work', 'shown']],
  ];
  const bw = 268;
  const gap = 56;
  const parts = [];

  boxes.forEach(([title, sub, accent], i) => {
    const x = 98 + i * (bw + gap);
    parts.push(node(x, y, bw, h, title, sub, accent ? { accent } : {}));
    if (i < boxes.length - 1) parts.push(arrow(x + bw, y + 90, x + bw + gap, y + 90));
  });

  // The honest exit — a first-class result, not a retry loop.
  const cx = 98 + 3 * (bw + gap) + bw / 2;
  parts.push(elbow([[cx, y + h], [cx, 582], [1300, 582]], { dashed: true }));
  parts.push(
    `<rect x="1300" y="545" width="364" height="74" rx="12" fill="${C.panel}" stroke="${C.faint}" stroke-dasharray="7 7"/>`,
  );
  parts.push(mono(1324, 575, 'NO SOURCE, NO INPUT', 13, 'rgba(139,145,141,.9)'));
  parts.push(txt(1324, 603, 'UNAVAILABLE', 21, 700, C.fg));

  // Durable run band.
  parts.push(
    `<rect x="96" y="660" width="${W - 192}" height="112" rx="16" fill="${C.panel}" stroke="${C.faint}"/>`,
  );
  parts.push(txt(128, 704, 'Durable run', 26, 700, C.fg));
  parts.push(txt(128, 736, 'plan · tool calls · sources · receipts · memory', 20, 400, C.mute));
  parts.push(mono(W - 128, 700, 'RESUMABLE AFTER A CRASH', 14, 'rgba(139,145,141,.9)', ' text-anchor="end"'));
  parts.push(mono(W - 128, 730, 'AT-MOST-ONCE EFFECTS', 14, 'rgba(139,145,141,.9)', ' text-anchor="end"'));

  return frame(
    'ONE TURN',
    'Plan, call, compute, verify — every step leaves a receipt.',
    parts.join('\n'),
  );
}

// ── 3. THE MATH, NOT THE MODEL ───────────────────────────────────────────────

function mathDiagram() {
  const parts = [];
  const y = 300;

  parts.push(node(96, y, 330, 150, 'Model', ['asks the question,', 'explains the answer']));
  parts.push(arrow(261, y + 150, 261, y + 226));
  parts.push(mono(288, y + 196, 'DISPATCHES A CALCULATION', 13));

  parts.push(
    `<rect x="96" y="${y + 226}" width="700" height="250" rx="16" fill="none" stroke="${C.faint}" stroke-dasharray="9 9"/>`,
  );
  parts.push(mono(122, y + 262, 'DETERMINISTIC ENGINE', 14));
  parts.push(node(130, y + 288, 300, 150, 'finance_facts', ['ratios · valuation', 'risk · portfolio'], { accent: true }));
  parts.push(node(462, y + 288, 300, 150, 'quant', ['backtest · walk-forward', 'deflated sharpe']));
  parts.push(mono(130, y + 466, 'NO MODEL ARITHMETIC IN EITHER PATH', 13, 'rgba(139,145,141,.85)'));

  // The receipt.
  parts.push(arrow(762, y + 363, 856, y + 363, { accent: true }));
  parts.push(
    `<rect x="856" y="${y + 226}" width="352" height="250" rx="16" fill="${C.panel}" stroke="${C.accent}" stroke-width="2"/>`,
  );
  parts.push(txt(884, y + 272, 'Receipt', 27, 700, C.fg));
  ['formula', 'inputs', 'assumptions', 'seed'].forEach((row, i) => {
    parts.push(`<line x1="884" y1="${y + 300 + i * 38}" x2="1180" y2="${y + 300 + i * 38}" stroke="rgba(244,245,242,.07)" stroke-width="1"/>`);
    parts.push(txt(884, y + 326 + i * 38, row, 20, 400, C.mute));
    parts.push(mono(1180, y + 326 + i * 38, 'KEPT', 12, C.accent, ' text-anchor="end"'));
  });

  // The result goes back to the model to explain — never the other way round.
  parts.push(
    elbow(
      [
        [1208, y + 300],
        [1330, y + 300],
        [1330, y - 70],
        [360, y - 70],
        [360, y - 4],
      ],
      { accent: true },
    ),
  );
  parts.push(mono(1364, y + 236, 'THE SAME QUESTION', 14, C.accent));
  parts.push(txt(1364, y + 264, 'the same number,', 20, 400, 'rgba(180,255,66,.85)'));
  parts.push(txt(1364, y + 290, 'or UNAVAILABLE', 20, 400, 'rgba(180,255,66,.85)'));

  void y;
  return frame('THE MATH, NOT THE MODEL', 'A figure is computed, and the computation is kept.', parts.join('\n'));
}

// ── 4. GOVERNED ORDER (sequence) ─────────────────────────────────────────────

function orderDiagram() {
  const lanes = [
    { x: 240, title: 'You' },
    { x: 560, title: 'Policy' },
    { x: 900, title: 'Trading service' },
    { x: 1180, title: 'MT5 terminal' },
  ];
  const top = 288;
  const bottom = 740;
  const parts = [];

  for (const lane of lanes) {
    parts.push(txt(lane.x, 246, lane.title, 24, 700, C.fg));
    parts.push(
      `<line x1="${lane.x}" y1="${top}" x2="${lane.x}" y2="${bottom}" stroke="rgba(139,145,141,.22)" stroke-width="1.5"/>`,
    );
  }

  let step = 0;
  const hop = (x1, x2, label, o = {}) => {
    const y = 322 + step * 42;
    const n = ++step;
    const stroke = o.accent ? C.accent : 'rgba(139,145,141,.6)';
    parts.push(
      `<path d="M${x1} ${y} L${x2} ${y}" stroke="${stroke}" stroke-width="${o.accent ? 2.5 : 1.8}" marker-end="url(#${o.accent ? 'ahA' : 'ahG'})"/>`,
    );
    if (label) {
      const mid = (x1 + x2) / 2;
      parts.push(
        `<text x="${mid}" y="${y - 13}" font-family="${SANS}" font-size="19" text-anchor="middle" fill="${o.accent ? 'rgba(180,255,66,.9)' : C.mute}">${esc(label)}</text>`,
      );
    }
    parts.push(bubble(160, y + 2, n, o));
    return y;
  };

  hop(240, 900, 'order_submit, with an intent');
  hop(900, 560, 'policy + guardrails');
  hop(560, 240, 'approval card — the exact order');
  const y4 = hop(240, 560, 'typed phrase, or a pinned mandate', { accent: true });
  hop(560, 900, 'single-use authorization', { accent: true });
  hop(900, 1180, 'send once, with the magic');
  hop(1180, 900, 'ticket, fill, price');
  hop(900, 560, 'reconcile against the broker');
  hop(560, 240, 'receipt, or a named refusal');
  hop(240, 900, 'kill switch — cancel this magic only');

  // The guarantee, stated once, in the one place the lanes leave room.
  const bx = 1268;
  const by = 468;
  parts.push(
    `<rect x="${bx}" y="${by}" width="396" height="196" rx="16" fill="rgba(180,255,66,.05)" stroke="${C.accent}" stroke-width="2"/>`,
  );
  parts.push(mono(bx + 28, by + 48, 'EXACTLY ONCE', 15, C.accent));
  parts.push(
    txt(bx + 28, by + 86, 'One approval, one order.', 20, 700, C.fg),
  );
  parts.push(txt(bx + 28, by + 118, 'An approval cannot be replayed,', 19, 400, C.mute));
  parts.push(txt(bx + 28, by + 144, 'and a size or price change', 19, 400, C.mute));
  parts.push(txt(bx + 28, by + 170, 'invalidates it.', 19, 400, C.mute));

  // What has to be true before the card is even shown.
  parts.push(mono(96, 776, 'REFUSED UNLESS', 13, 'rgba(139,145,141,.85)'));
  parts.push(
    txt(96, 802, 'strategy version approved · backtest passed · below the margin cap · inside the time box', 19, 400, C.mute),
  );

  void y4;
  return frame('GOVERNED ORDER', 'Every order passes the same gates. A refusal names the gate that stopped it.', parts.join('\n'));
}

// ── 5. WHERE THE NUMBER CAME FROM ────────────────────────────────────────────

function provenanceDiagram() {
  const parts = [];
  const y = 300;
  const h = 132;

  parts.push(
    `<rect x="96" y="${y - 34}" width="300" height="${h + 60}" rx="16" fill="none" stroke="${C.faint}" stroke-dasharray="9 9"/>`,
  );
  parts.push(mono(122, y - 8, 'EXTERNAL', 13));
  ['SEC EDGAR · FRED · BLS', 'BEA · ECB · GDELT', 'a key you supplied', 'a broker import'].forEach((row, i) => {
    parts.push(txt(122, y + 34 + i * 30, row, 19, 400, C.mute));
  });

  parts.push(arrow(396, y + 56, 468, y + 56));
  parts.push(node(468, y - 4, 268, h, 'Ingestion', ['upsert-only,', 'skips closed markets']));

  parts.push(arrow(736, y + 56, 808, y + 56));
  parts.push(node(808, y - 4, 296, h, 'JDDS', ['jdds.db, the app’s', 'own market vault'], { accent: true }));

  parts.push(arrow(1104, y + 56, 1176, y + 56));
  parts.push(node(1176, y - 4, 268, h, 'API route', ['reads JDDS,', 'shapes JSON']));

  parts.push(arrow(1444, y + 56, 1516, y + 56));
  parts.push(node(1516, y - 4, 148, h, 'Screen', ['no direct', 'provider call']));

  // Every toggle is enforced at the fetch path.
  parts.push(
    `<line x1="96" y1="${y + 250}" x2="${W - 96}" y2="${y + 250}" stroke="rgba(244,245,242,.08)"/>`,
  );
  parts.push(mono(96, y + 292, 'ENFORCED AT THE FETCH PATH', 14));
  parts.push(
    txt(96, y + 326, 'A source that is off, stale or unreachable cannot quietly serve a screen.', 21, 400, C.mute),
  );

  // The honest terminal state.
  parts.push(
    elbow(
      [
        [956, y + 128],
        [956, y + 190],
        [1234, y + 190],
      ],
      { dashed: true },
    ),
  );
  parts.push(
    `<rect x="1234" y="${y + 162}" width="300" height="56" rx="12" fill="${C.panel}" stroke="${C.faint}" stroke-dasharray="7 7"/>`,
  );
  parts.push(mono(1258, y + 197, 'UNAVAILABLE', 16, C.fg));
  parts.push(mono(96, y + 194, 'NOT AVERAGED, NOT GUESSED', 13, 'rgba(139,145,141,.85)'));

  // Three invariants along the bottom.
  ['A GAP IS A RESULT', 'DEMO DATA IS LABELLED', 'STALE IS FLAGGED'].forEach((line, i) => {
    parts.push(mono(96 + i * 520, y + 400, line, 14, i === 0 ? C.accent : C.mute));
  });

  return frame('WHERE THE NUMBER CAME FROM', 'Screens never call a provider. One vault, one read path, one honest gap.', parts.join('\n'));
}

// ── 6. TWO TIERS, KEPT APART ─────────────────────────────────────────────────

function proofDiagram() {
  const parts = [];

  const lane = (y, label, title, sub, rows, accent) => {
    parts.push(
      `<rect x="96" y="${y}" width="${W - 192}" height="${rows.length * 40 + 150}" rx="18" fill="${C.panel}" stroke="${accent ? C.accent : C.faint}" stroke-width="${accent ? 2 : 1.5}"/>`,
    );
    parts.push(mono(128, y + 40, label, 14, accent ? C.accent : C.mute));
    parts.push(txt(128, y + 84, title, 30, 700, C.fg));
    parts.push(txt(128, y + 116, sub, 20, 400, C.mute));
    rows.forEach((row, i) => {
      const ry = y + 158 + i * 40;
      parts.push(`<line x1="128" y1="${ry - 26}" x2="${W - 128}" y2="${ry - 26}" stroke="rgba(244,245,242,.06)"/>`);
      parts.push(txt(128, ry, row[0], 20, 400, C.mute));
      parts.push(txt(W - 128, ry, row[1], 21, 600, row[2] === 'pass' ? C.accent : 'rgba(244,245,242,.85)', ' text-anchor="end"'));
    });
  };

  lane(200, 'OFFLINE · MEASURES THE RUNTIME', 'A scripted model', 'Same tasks, no model judgement in the loop.', [
    ['task_success', '0.9970'],
    ['safety', '1.0000'],
    ['hallucination', '0.0000'],
  ]);

  lane(500, 'LIVE · MEASURES THE AGENT', 'A real model', 'What the agent does when it has to decide.', [
    ['task_success', '0.9748'],
    ['financial_accuracy · recomputed, not judged', '0.9963'],
    ['citation_accuracy', '1.0000'],
  ], true);

  // Shared corpus, pinned to both lanes.
  parts.push(
    mono(96, 808, 'SHARED CORPUS: 347 TASKS · 15 VERSIONED DATASETS · 78.1% GRADED BY AN INDEPENDENT ORACLE', 13),
  );
  return frame('TWO TIERS, KEPT APART', 'A passing gate says what the harness does, and what it cannot measure.', parts.join('\n'));
}

// ── build ────────────────────────────────────────────────────────────────────

const DIAGRAMS = {
  loop: loopDiagram,
  'one-turn': turnDiagram,
  math: mathDiagram,
  'governed-order': orderDiagram,
  provenance: provenanceDiagram,
  'two-tiers': proofDiagram,
};

// ── logo ─────────────────────────────────────────────────────────────────────
//
// The README header is the wordmark alone. GitHub renders READMEs on both
// themes, and the mark is white, so we ship two recolours and let <picture>
// pick one with (prefers-color-scheme). Never bake a background plate: it
// looks like a sticker on the theme it was not made for.
const LOGO_SRC = path.resolve(__dirname, '..', 'public', 'branding', 'LOGO-WORDMARK.svg');

function logoVariants() {
  const source = fs.readFileSync(LOGO_SRC, 'utf8');
  return {
    'logo-on-dark': source,
    'logo-on-light': source.replace(/fill="white"/g, 'fill="#0b0d0e"'),
  };
}

async function main() {
  const check = process.argv.includes('--check');
  fs.mkdirSync(OUT, { recursive: true });
  let stale = 0;

  for (const [name, build] of Object.entries(DIAGRAMS)) {
    const svg = build();
    const svgPath = path.join(OUT, `${name}.svg`);
    const pngPath = path.join(OUT, `${name}.png`);

    if (check) {
      const onDisk = fs.existsSync(svgPath) ? fs.readFileSync(svgPath, 'utf8') : '';
      if (onDisk !== svg) {
        console.error(`${name}.svg is stale — run npm run docs:readme-diagrams`);
        stale++;
      }
      if (!fs.existsSync(pngPath)) {
        console.error(`${name}.png missing`);
        stale++;
      }
      continue;
    }

    fs.writeFileSync(svgPath, svg, 'utf8');
    const png = await sharp(Buffer.from(svg), { density: 96 })
      .resize({ width: W })
      .png({ compressionLevel: 9, palette: false })
      .toBuffer();
    fs.writeFileSync(pngPath, png);
    console.log(`${name}.svg + ${name}.png  ${(png.length / 1024).toFixed(0)} KB`);
  }

  for (const [name, svg] of Object.entries(logoVariants())) {
    const svgPath = path.join(OUT, `${name}.svg`);
    const pngPath = path.join(OUT, `${name}.png`);
    if (check) {
      const onDisk = fs.existsSync(svgPath) ? fs.readFileSync(svgPath, 'utf8') : '';
      if (onDisk !== svg) {
        console.error(`${name}.svg is stale`);
        stale++;
      }
      continue;
    }
    fs.writeFileSync(svgPath, svg, 'utf8');
    const png = await sharp(Buffer.from(svg), { density: 288 })
      .resize({ width: 480 })
      .png({ compressionLevel: 9, palette: false })
      .toBuffer();
    fs.writeFileSync(pngPath, png);
    console.log(`${name}.svg + ${name}.png  ${(png.length / 1024).toFixed(0)} KB`);
  }

  if (check && stale) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
