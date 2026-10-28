const state = {
  mandates: [],
  profiles: [],
  selectedId: null,
  snapshot: null,
  flatten: false,
  refreshing: false,
  formDirty: false,
  toastTimer: null,
};

const $ = (selector) => document.querySelector(selector);

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);

const money = (minor) =>
  (Number(minor || 0) / 100).toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  });

const when = (iso) => (iso ? new Date(iso).toLocaleString() : '');

const shortPayload = (payload) => {
  const entries = Object.entries(payload || {});
  if (!entries.length) return '';
  return entries
    .map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : String(value)}`)
    .join('  ');
};

async function api(method, path, body, retried = false) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  let token = '';
  try {
    token = localStorage.getItem('eclipse_token') || '';
  } catch {}
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && !retried) {
    const entered = prompt('API token (ECLIPSE_API_TOKEN)');
    if (entered) {
      try {
        localStorage.setItem('eclipse_token', entered);
      } catch {}
      return api(method, path, body, true);
    }
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const error = new Error(data?.error?.message || `Request failed (${res.status})`);
    error.code = data?.error?.code;
    error.details = data?.error?.details;
    throw error;
  }
  return data;
}

function setConnection(ok) {
  const node = $('#conn');
  node.classList.toggle('ok', ok);
  node.classList.toggle('bad', !ok);
  node.textContent = ok ? 'live' : 'offline';
}

function toast(message, kind = 'ok') {
  const node = $('#toast');
  node.textContent = message;
  node.className = `toast ${kind}`;
  node.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 4200);
}

function errorText(error) {
  const violations = error.details?.violations;
  if (Array.isArray(violations) && violations.length) {
    return `${error.message}: ${violations.map((v) => v.code).join(', ')}`;
  }
  return error.message;
}

async function loadProfiles() {
  state.profiles = await api('GET', '/risk-profiles');
  const select = $('#profileSelect');
  select.innerHTML = state.profiles
    .map((profile) => `<option value="${esc(profile.id)}">${esc(profile.name)} (${profile.preset})</option>`)
    .join('');
}

function renderList() {
  $('#count').textContent = String(state.mandates.length);
  const container = $('#mandateList');
  if (!state.mandates.length) {
    container.innerHTML = '<div class="empty-mini">No mandates yet. Create one to start.</div>';
    return;
  }
  container.innerHTML = state.mandates
    .map(
      (mandate) => `
      <button class="mandate ${mandate.id === state.selectedId ? 'active' : ''}" data-select="${esc(mandate.id)}">
        <span class="mandate-top">
          <span class="name">${esc(mandate.name)}</span>
          <span class="badge ${esc(mandate.status)}">${esc(mandate.status)}</span>
        </span>
        <span class="mandate-meta">${esc(mandate.automationLevel.replaceAll('_', ' '))} · ${esc(
          mandate.assetAllowlist.join(', ') || 'no assets',
        )}</span>
        <span class="mandate-meta">${money(mandate.budget.totalNotional)} budget · v${mandate.version}</span>
      </button>`,
    )
    .join('');
}

function mandateActions(mandate) {
  const buttons = [];
  if (mandate.status === 'draft') {
    buttons.push('<button class="btn primary" data-action="activate">Activate</button>');
  }
  if (mandate.status === 'active') {
    buttons.push('<button class="btn" data-action="pause">Pause</button>');
  }
  if (mandate.status === 'paused') {
    buttons.push('<button class="btn primary" data-action="resume">Resume</button>');
  }
  if (mandate.status === 'halted') {
    buttons.push('<button class="btn primary" data-action="acknowledge">Acknowledge &amp; resume</button>');
  }
  if (mandate.status === 'active' || mandate.status === 'paused') {
    buttons.push('<button class="btn danger" data-action="halt">Halt</button>');
  }
  if (mandate.status !== 'revoked') {
    buttons.push('<button class="btn" data-action="account">Update account</button>');
    buttons.push('<button class="btn ghost danger" data-action="revoke">Revoke</button>');
  }
  if (mandate.status === 'active') {
    buttons.push(`
      <label class="check">
        <input type="checkbox" id="flattenOnPause" ${state.flatten ? 'checked' : ''} /> Flatten on pause
      </label>`);
  }
  return buttons.join('');
}

function proposalActions(proposal) {
  const id = esc(proposal.id);
  if (proposal.status === 'pending') {
    return `
      <div class="proposal-actions">
        <button class="btn small primary" data-proposal="approve" data-id="${id}">Approve</button>
        <button class="btn small" data-proposal="approve-execute" data-id="${id}">Approve &amp; execute</button>
        <button class="btn small danger" data-proposal="reject" data-id="${id}">Reject</button>
      </div>`;
  }
  if (proposal.status === 'approved') {
    return `
      <div class="proposal-actions">
        <button class="btn small primary" data-proposal="execute" data-id="${id}">Execute</button>
        <button class="btn small danger" data-proposal="reject" data-id="${id}">Reject</button>
      </div>`;
  }
  return '';
}

function renderDetail() {
  const snapshot = state.snapshot;
  if (!snapshot) {
    $('#detail').innerHTML = '<div class="empty">Select a mandate or create one to get started.</div>';
    return;
  }
  const { mandate, profile, metrics } = snapshot;
  const total = mandate.budget.totalNotional || 1;
  const used = metrics.committedTotal + metrics.reservedNotional;
  const usedPct = Math.min(100, Math.round((used / total) * 100));

  const proposals = snapshot.proposals.length
    ? snapshot.proposals
        .map(
          (proposal) => `
        <tr>
          <td>
            <div>${proposal.orders
              .map(
                (order) =>
                  `${esc(order.side)} ${esc(order.symbol)} ${money(order.notional)} @ ${money(order.price)}`,
              )
              .join('<br>')}</div>
            <div class="rationale">${esc(proposal.rationale || '')}</div>
          </td>
          <td><span class="chip ${esc(proposal.status)}">${esc(proposal.status)}</span></td>
          <td class="num">${money(proposal.reservedNotional)}</td>
          <td>${esc(when(proposal.expiresAt))}</td>
          <td>${proposalActions(proposal)}</td>
        </tr>`,
        )
        .join('')
    : '<tr><td colspan="5" class="empty-mini">No proposals yet.</td></tr>';

  const positions = snapshot.positions.length
    ? snapshot.positions
        .map((position) => {
          const mark = position.markPrice || 0;
          const value = mark > 0 ? position.qty * mark : 0;
          const pnl =
            mark > 0 && position.notional > 0
              ? (((value - position.notional) / position.notional) * 100).toFixed(2)
              : null;
          return `
        <tr>
          <td>${esc(position.symbol)}</td>
          <td class="num">${position.qty}</td>
          <td class="num">${money(position.notional)}</td>
          <td class="num">${mark > 0 ? money(mark) : '—'}</td>
          <td class="num">${pnl === null ? '—' : `${pnl}%`}</td>
          <td>${esc(when(position.updatedAt))}</td>
        </tr>`;
        })
        .join('')
    : '<tr><td colspan="6" class="empty-mini">No open positions.</td></tr>';

  const events = snapshot.events.length
    ? snapshot.events
        .map(
          (event) => `
        <li>
          <span class="when">${esc(when(event.ts))}</span>
          <span class="what"><strong>${esc(event.type)}</strong> ${esc(shortPayload(event.payload))}</span>
        </li>`,
        )
        .join('')
    : '<li class="empty-mini">No events yet.</li>';

  $('#detail').innerHTML = `
    <div class="detail-head">
      <div>
        <div class="detail-title">
          <h1>${esc(mandate.name)}</h1>
          <span class="badge ${esc(mandate.status)}">${esc(mandate.status)}</span>
          <span class="chip">v${mandate.version}</span>
        </div>
        <div class="sub">
          ${esc(mandate.automationLevel.replaceAll('_', ' '))} · ${esc(mandate.riskProfileId)} profile ·
          ${esc(mandate.venue)} · ${esc(mandate.assetAllowlist.join(', ') || 'no assets')}
        </div>
      </div>
      <div class="actions">${mandateActions(mandate)}</div>
    </div>

    <div class="cards">
      <div class="stat">
        <div class="label">Budget</div>
        <div class="value">${money(metrics.availableNotional)} <small>available</small></div>
        <div class="bar"><i style="width:${usedPct}%"></i></div>
        <div class="sub">${money(used)} of ${money(total)} used (${usedPct}%)</div>
      </div>
      <div class="stat">
        <div class="label">Committed</div>
        <div class="value">${money(metrics.committedTotal)}</div>
        <div class="sub">Filled notional + fees</div>
      </div>
      <div class="stat">
        <div class="label">Reserved</div>
        <div class="value">${money(metrics.reservedNotional)}</div>
        <div class="sub">Open proposals</div>
      </div>
      <div class="stat">
        <div class="label">Spend today</div>
        <div class="value">${money(metrics.spentToday)}</div>
        <div class="sub">Rolling 24h · week ${money(metrics.spentWeek)}</div>
      </div>
      <div class="stat">
        <div class="label">Drawdown</div>
        <div class="value">${(metrics.drawdownBps / 100).toFixed(2)}%</div>
        <div class="sub">${
          snapshot.account
            ? `${money(snapshot.account.equity)} equity · ${money(snapshot.account.cash)} cash`
            : 'No account snapshot'
        }</div>
      </div>
    </div>

    <div class="section">
      <div class="section-head"><h2>Limits</h2></div>
      <div class="card">
        <table>
          <tr><th>Per trade</th><th>Daily</th><th>Weekly</th><th>Open positions</th><th>Drawdown (profile)</th><th>Leverage (profile)</th></tr>
          <tr>
            <td>${money(mandate.budget.perTradeCap)}</td>
            <td>${money(mandate.budget.dailyCap)}</td>
            <td>${money(mandate.budget.weeklyCap)}</td>
            <td>${mandate.budget.maxOpenPositions}</td>
            <td>${(profile.maxDrawdownBps / 100).toFixed(2)}%</td>
            <td>${(profile.maxLeverageBps / 10000).toFixed(2)}x</td>
          </tr>
        </table>
      </div>
    </div>

    <div class="section">
      <div class="section-head"><h2>Positions</h2><span class="sub">gross ${money(metrics.positionsNotional)}</span></div>
      <div class="card">
        <table>
          <thead><tr><th>Symbol</th><th class="num">Qty</th><th class="num">Notional</th><th class="num">Mark</th><th class="num">P&amp;L</th><th>Updated</th></tr></thead>
          <tbody>${positions}</tbody>
        </table>
      </div>
    </div>

    <div class="section">
      <div class="section-head"><h2>New proposal</h2><span class="sub">validated against mandate limits</span></div>
      <div class="card">
        <form id="proposalForm" class="proposal-form">
          <div class="grid3">
            <label>Symbol<input name="symbol" placeholder="BTC" value="${esc(mandate.assetAllowlist[0] || '')}" /></label>
            <label>Side<select name="side"><option value="buy">buy</option><option value="sell">sell</option></select></label>
            <label>Notional (USD)<input name="notional" type="number" min="0.01" step="0.01" value="100" /></label>
          </div>
          <div class="grid2">
            <label>Price (USD)<input name="price" type="number" min="0.01" step="0.01" value="1" /></label>
            <label>Rationale<input name="rationale" placeholder="why this trade" /></label>
          </div>
          <div class="form-foot">
            <span id="previewResult" class="hint"></span>
            <div class="actions">
              <button type="button" class="btn" data-preview>Preview</button>
              <button type="submit" class="btn primary">Create proposal</button>
            </div>
          </div>
        </form>
      </div>
    </div>

    <div class="section">
      <div class="section-head"><h2>Proposal inbox</h2><span class="sub">${snapshot.proposals.length} total</span></div>
      <div class="card">
        <table>
          <thead><tr><th>Orders</th><th>Status</th><th class="num">Reserved</th><th>Expires</th><th></th></tr></thead>
          <tbody>${proposals}</tbody>
        </table>
      </div>
    </div>

    <div class="section">
      <div class="section-head"><h2>Audit trail</h2></div>
      <div class="card">
        <ul class="timeline">${events}</ul>
      </div>
    </div>`;
}

async function refresh({ silent = false } = {}) {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    state.mandates = await api('GET', '/mandates');
    if (state.selectedId && !state.mandates.some((mandate) => mandate.id === state.selectedId)) {
      state.selectedId = null;
    }
    if (!state.selectedId && state.mandates.length) state.selectedId = state.mandates[0].id;
    renderList();

    if (state.selectedId) {
      state.snapshot = await api('GET', `/mandates/${state.selectedId}/snapshot`);
      if (!state.formDirty) renderDetail();
    } else {
      state.snapshot = null;
      $('#detail').innerHTML = '<div class="empty">Select a mandate or create one to get started.</div>';
    }
    setConnection(true);
  } catch (error) {
    setConnection(false);
    if (!silent) toast(errorText(error), 'error');
  } finally {
    state.refreshing = false;
  }
}

async function runMandateAction(action, id) {
  if (action === 'pause') {
    const reason = prompt('Pause reason (optional)');
    if (reason === null) return;
    await api('POST', `/mandates/${id}/pause`, { flatten: state.flatten, reason });
  } else if (action === 'halt') {
    if (!confirm('Halt this mandate? This cancels open proposals.')) return;
    const reason = prompt('Halt reason (optional)') ?? '';
    await api('POST', `/mandates/${id}/halt`, { reason });
  } else if (action === 'revoke') {
    if (!confirm('Revoke this mandate permanently?')) return;
    const reason = prompt('Revoke reason (optional)') ?? '';
    await api('POST', `/mandates/${id}/revoke`, { reason });
  } else if (action === 'resume') {
    await api('POST', `/mandates/${id}/resume`, {});
  } else if (action === 'acknowledge') {
    await api('POST', `/mandates/${id}/acknowledge`, { note: 'dashboard acknowledgement' });
  } else if (action === 'activate') {
    await api('POST', `/mandates/${id}/activate`);
  } else if (action === 'account') {
    const current = state.snapshot?.account;
    const equityInput = prompt('Equity (USD)', current ? (current.equity / 100).toFixed(2) : '');
    if (equityInput === null) return;
    const cashInput = prompt('Cash (USD)', current ? (current.cash / 100).toFixed(2) : equityInput);
    if (cashInput === null) return;
    const equity = Number(equityInput);
    const cash = Number(cashInput);
    if (!Number.isFinite(equity) || !Number.isFinite(cash) || equity < 0 || cash < 0) {
      toast('Enter valid non-negative amounts', 'error');
      return;
    }
    await api('POST', `/mandates/${id}/account`, {
      equity: Math.round(equity * 100),
      cash: Math.round(cash * 100),
    });
  }
}

async function runProposalAction(action, id) {
  if (action === 'approve') {
    await api('POST', `/proposals/${id}/approve`, { execute: false, actor: 'dashboard' });
  } else if (action === 'approve-execute') {
    await api('POST', `/proposals/${id}/approve`, { execute: true, actor: 'dashboard' });
  } else if (action === 'execute') {
    await api('POST', `/proposals/${id}/execute`);
  } else if (action === 'reject') {
    const reason = prompt('Reject reason (optional)');
    if (reason === null) return;
    await api('POST', `/proposals/${id}/reject`, { reason, actor: 'dashboard' });
  }
}

$('#mandateList').addEventListener('click', (event) => {
  const button = event.target.closest('[data-select]');
  if (!button) return;
  state.selectedId = button.dataset.select;
  state.snapshot = null;
  state.formDirty = false;
  renderList();
  refresh();
});

$('#detail').addEventListener('change', (event) => {
  if (event.target.id === 'flattenOnPause') state.flatten = event.target.checked;
  if (event.target.closest('#proposalForm')) state.formDirty = true;
});

$('#detail').addEventListener('input', (event) => {
  if (event.target.closest('#proposalForm')) state.formDirty = true;
});

$('#detail').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action], button[data-proposal]');
  if (!button) return;
  button.disabled = true;
  try {
    if (button.dataset.action) {
      await runMandateAction(button.dataset.action, state.selectedId);
      toast(`Mandate ${button.dataset.action} complete`);
    } else {
      await runProposalAction(button.dataset.proposal, button.dataset.id);
      toast(`Proposal ${button.dataset.proposal.replace('-', ' ')} complete`);
    }
    await refresh();
  } catch (error) {
    toast(errorText(error), 'error');
  } finally {
    button.disabled = false;
  }
});

function openDrawer() {
  $('#drawer').hidden = false;
  const first = $('#createForm input[name="name"]');
  if (first) first.focus();
}

function closeDrawer() {
  $('#drawer').hidden = true;
}

$('#newMandate').addEventListener('click', openDrawer);

$('#killSwitch').addEventListener('click', async () => {
  if (!confirm('Halt every active and paused mandate?')) return;
  try {
    const result = await api('POST', '/kill-switch', { reason: 'dashboard kill switch' });
    toast(`Halted ${result.count} mandates`);
    await refresh();
  } catch (error) {
    toast(errorText(error), 'error');
  }
});

function proposalPayload(form) {
  const data = new FormData(form);
  const cents = (value) => Math.round(Number(value || 0) * 100);
  return {
    orders: [
      {
        symbol: String(data.get('symbol') || '').trim().toUpperCase(),
        side: data.get('side'),
        notional: cents(data.get('notional')),
        price: cents(data.get('price')),
      },
    ],
    rationale: String(data.get('rationale') || ''),
  };
}

$('#detail').addEventListener('submit', async (event) => {
  if (event.target.id !== 'proposalForm') return;
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api('POST', `/mandates/${state.selectedId}/proposals`, proposalPayload(form));
    state.formDirty = false;
    toast('Proposal created');
    await refresh();
  } catch (error) {
    toast(errorText(error), 'error');
  } finally {
    button.disabled = false;
  }
});

$('#detail').addEventListener('click', async (event) => {
  const trigger = event.target.closest('[data-preview]');
  if (!trigger) return;
  const form = trigger.closest('form');
  const output = $('#previewResult');
  try {
    const check = await api('POST', `/mandates/${state.selectedId}/proposals/preview`, proposalPayload(form));
    if (check.ok) {
      output.textContent = `Valid · est. cost ${money(check.totals.estCost)} · available ${money(check.availableNotional)}`;
      output.style.color = 'var(--green)';
    } else {
      output.textContent = `Blocked: ${check.violations.map((violation) => violation.code).join(', ')}`;
      output.style.color = 'var(--red)';
    }
  } catch (error) {
    output.textContent = errorText(error);
    output.style.color = 'var(--red)';
  }
});
$('#drawer').addEventListener('click', (event) => {
  if (event.target.matches('[data-close]')) closeDrawer();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#drawer').hidden) closeDrawer();
});

$('#createForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const cents = (field) => Math.round(Number(data.get(field) || 0) * 100);
  const allowlist = String(data.get('assetAllowlist') || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const budget = {
    totalNotional: cents('totalNotional'),
    perTradeCap: cents('perTradeCap'),
    maxOpenPositions: Number(data.get('maxOpenPositions') || 1),
  };
  if (Number(data.get('dailyCap') || 0) > 0) budget.dailyCap = cents('dailyCap');
  if (Number(data.get('weeklyCap') || 0) > 0) budget.weeklyCap = cents('weeklyCap');
  const payload = {
    name: String(data.get('name') || '').trim(),
    automationLevel: data.get('automationLevel'),
    riskProfileId: data.get('riskProfileId'),
    venue: String(data.get('venue') || 'paper'),
    assetAllowlist: allowlist,
    flattenOnPause: data.get('flattenOnPause') === 'on',
    confirmAutonomy: data.get('confirmAutonomy') === 'on',
    budget,
  };
  if (!payload.name) {
    toast('Name is required', 'error');
    return;
  }
  if (payload.automationLevel === 'autonomous' && !payload.confirmAutonomy) {
    toast('Confirm autonomous mode to continue', 'error');
    return;
  }
  if (!budget.totalNotional) {
    toast('Total budget must be greater than zero', 'error');
    return;
  }
  try {
    const mandate = await api('POST', '/mandates', payload);
    state.selectedId = mandate.id;
    closeDrawer();
    form.reset();
    toast('Draft mandate created');
    await refresh();
  } catch (error) {
    toast(errorText(error), 'error');
  }
});

setInterval(() => {
  if (!document.hidden) refresh({ silent: true });
}, 3000);

loadProfiles()
  .then(() => refresh())
  .catch((error) => {
    setConnection(false);
    toast(errorText(error), 'error');
  });
