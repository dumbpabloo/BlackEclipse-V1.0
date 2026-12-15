export {};

type RuntimeMode = 'inspect' | 'interact';

interface LayerNode {
  instanceId: string;
  anchor: string;
  depth: number;
  tag: string;
  slot: string | null;
  label: string;
  text: string;
}

interface IncomingTarget {
  anchor: string;
  instanceId: string;
  classes: string[];
  tag: string;
  text: string;
  ecsContext: Record<string, string> | null;
}

const ALLOWED_PARENT_ORIGINS = new Set([
  'http://127.0.0.1:4318',
  'http://localhost:4318',
  // Production local start / Tauri release: the engine serves the built Studio UI on 4317.
  'http://127.0.0.1:4317',
  'http://localhost:4317',
  'tauri://localhost',
  'https://tauri.localhost',
  'http://tauri.localhost',
]);

const ANCHOR_SELECTOR = '[data-ecs-source]';
const instanceSeq = { current: 0 };
const instanceByElement = new Map<Element, string>();
const elementByInstance = new Map<string, Element>();
const originalClasses = new WeakMap<Element, string>();
// Async dynamic components may not have rendered their anchored DOM when the Studio restores
// a session's preview instructions. Hold those instructions by source anchor and apply them
// as soon as the matching element appears.
const pendingClassByAnchor = new Map<string, string>();
let hoverElement: Element | null = null;
let selectedElement: Element | null = null;
let selectedInstance: string | null = null;
let mode: RuntimeMode = 'inspect';
let parentOrigin = '*';
let overlay: HTMLDivElement | null = null;
let hoverBox: HTMLDivElement | null = null;
let selectedBox: HTMLDivElement | null = null;
let selectedLabel: HTMLDivElement | null = null;

function post(type: string, payload: Record<string, unknown> = {}, targetOrigin = parentOrigin): void {
  window.parent.postMessage({ source: 'ecs-preview', type, ...payload }, targetOrigin);
}

function ensureInstance(el: Element): string {
  const existing = instanceByElement.get(el);
  if (existing) return existing;
  instanceSeq.current += 1;
  const id = `i${instanceSeq.current}`;
  instanceByElement.set(el, id);
  elementByInstance.set(id, el);
  originalClasses.set(el, el.getAttribute('class') ?? '');
  return id;
}

function anchorOf(el: Element): string | null {
  return el.getAttribute('data-ecs-source');
}

function splitClasses(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

function cssEscape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function parseEcsContext(el: Element): Record<string, string> | null {
  const host = el.closest('[data-ecs-context]');
  if (!host) return null;
  const raw = host.getAttribute('data-ecs-context');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' || typeof value === 'number') out[key] = String(value);
    }
    return out;
  } catch {
    return null;
  }
}

function targetOf(el: Element): IncomingTarget {
  const instanceId = ensureInstance(el);
  const slot = el.getAttribute('data-slot');
  return {
    anchor: anchorOf(el) ?? '',
    instanceId,
    classes: splitClasses(originalClasses.get(el) ?? el.getAttribute('class') ?? ''),
    tag: el.tagName.toLowerCase(),
    text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
    ecsContext: parseEcsContext(el),
  };
}

function px(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function computedStyleOf(el: Element) {
  const cs = getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const gap = Number.parseFloat(cs.columnGap);
  const rowGap = Number.parseFloat(cs.rowGap);
  return {
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
    width: px(cs.width),
    height: px(cs.height),
    paddingTop: px(cs.paddingTop),
    paddingRight: px(cs.paddingRight),
    paddingBottom: px(cs.paddingBottom),
    paddingLeft: px(cs.paddingLeft),
    marginTop: px(cs.marginTop),
    marginRight: px(cs.marginRight),
    marginBottom: px(cs.marginBottom),
    marginLeft: px(cs.marginLeft),
    gap: Number.isFinite(gap) ? Math.round(gap * 100) / 100 : 0,
    rowGap: Number.isFinite(rowGap) ? Math.round(rowGap * 100) / 100 : 0,
    fontSize: px(cs.fontSize),
    fontWeight: Number(cs.fontWeight) || 400,
    color: cs.color,
    backgroundColor: cs.backgroundColor,
    borderTopWidth: px(cs.borderTopWidth),
    borderColor: cs.borderTopColor,
    borderStyle: cs.borderTopStyle,
    borderRadius: px(cs.borderTopLeftRadius),
    borderRadiusTop: px(cs.borderTopLeftRadius),
    borderRadiusRight: px(cs.borderTopRightRadius),
    borderRadiusBottom: px(cs.borderBottomRightRadius),
    borderRadiusLeft: px(cs.borderBottomLeftRadius),
    boxShadow: cs.boxShadow === 'none' ? 'none' : cs.boxShadow,
    textShadow: cs.textShadow === 'none' ? 'none' : cs.textShadow,
    backgroundImage: cs.backgroundImage === 'none' ? 'none' : cs.backgroundImage,
    filter: cs.filter === 'none' ? 'none' : cs.filter,
    backdropFilter: (cs as CSSStyleDeclaration & { webkitBackdropFilter?: string }).backdropFilter || (cs as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter || 'none',
    opacity: Math.round(Number(cs.opacity) * 100),
    position: cs.position,
    top: cs.top,
    right: cs.right,
    bottom: cs.bottom,
    left: cs.left,
    zIndex: cs.zIndex,
    fontStyle: cs.fontStyle,
    textDecoration: cs.textDecorationLine,
    objectFit: cs.objectFit || 'fill',
    display: cs.display,
    flexDirection: cs.flexDirection,
    alignItems: cs.alignItems,
    justifyContent: cs.justifyContent,
    flexWrap: cs.flexWrap,
    gridTemplateColumns: cs.gridTemplateColumns,
    textAlign: cs.textAlign,
    textTransform: cs.textTransform,
    whiteSpace: cs.whiteSpace,
    overflowX: cs.overflowX,
    lineHeight: px(cs.lineHeight),
    letterSpacing: cs.letterSpacing === 'normal' ? 0 : px(cs.letterSpacing),
    fontFamily: cs.fontFamily,
    maxWidth: cs.maxWidth,
    maxHeight: cs.maxHeight,
  };
}

function layerLabel(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const slot = el.getAttribute('data-slot');
  const classes = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
  // Recognisable Eclipse surface/role classes are more useful in the layer list than the first utility.
  const special = classes.find((c) => /^glass-(card|card-subtle|card-strong|drawer|tooltip|button)$/.test(c) || /^tab-bar-(glass|subtle)$/.test(c));
  if (special) return `${tag}.${special}`;
  if (slot) return `${tag}[${slot}]`;
  const cls = classes.slice(0, 2).join('.');
  return cls ? `${tag}.${cls}` : tag;
}

function findByAnchor(anchor: string): Element | null {
  for (const el of Array.from(document.querySelectorAll(ANCHOR_SELECTOR))) {
    if (el.getAttribute('data-ecs-source') === anchor) return el;
  }
  return null;
}

function applyPendingClasses(): void {
  if (pendingClassByAnchor.size === 0) return;
  for (const [anchor, className] of Array.from(pendingClassByAnchor)) {
    const el = findByAnchor(anchor);
    if (!el) continue;
    ensureInstance(el);
    el.setAttribute('class', className);
    pendingClassByAnchor.delete(anchor);
    if (el === selectedElement && selectedInstance) {
      post('ecs:recomputed', { instanceId: selectedInstance, computed: computedStyleOf(el) });
    }
  }
}

function emitLayers(): LayerNode[] {
  applyPendingClasses();
  const nodes: LayerNode[] = [];
  const all = Array.from(document.querySelectorAll(ANCHOR_SELECTOR));
  for (const el of all) {
    const anchor = anchorOf(el);
    if (!anchor) continue;
    const instanceId = ensureInstance(el);
    let depth = 0;
    let parent = el.parentElement;
    while (parent) {
      if (parent.hasAttribute('data-ecs-source')) depth += 1;
      parent = parent.parentElement;
    }
    nodes.push({
      instanceId,
      anchor,
      depth,
      tag: el.tagName.toLowerCase(),
      slot: el.getAttribute('data-slot'),
      label: layerLabel(el),
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 48),
    });
  }
  return nodes;
}

function ensureOverlay(): void {
  if (overlay) return;
  overlay = document.createElement('div');
  overlay.id = 'ecs-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  hoverBox = document.createElement('div');
  hoverBox.className = 'ecs-hover-box';
  selectedBox = document.createElement('div');
  selectedBox.className = 'ecs-selected-box';
  selectedLabel = document.createElement('div');
  selectedLabel.className = 'ecs-selected-label';
  selectedBox.appendChild(selectedLabel);
  overlay.appendChild(hoverBox);
  overlay.appendChild(selectedBox);
  document.documentElement.appendChild(overlay);
}

function positionBox(box: HTMLDivElement | null, el: Element | null): void {
  if (!box) return;
  if (!el || !el.isConnected) {
    box.style.display = 'none';
    return;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    box.style.display = 'none';
    return;
  }
  box.style.display = 'block';
  box.style.transform = `translate(${Math.round(rect.left)}px, ${Math.round(rect.top)}px)`;
  box.style.width = `${Math.max(1, Math.round(rect.width))}px`;
  box.style.height = `${Math.max(1, Math.round(rect.height))}px`;
}

function updateOverlay(): void {
  ensureOverlay();
  const inspecting = mode === 'inspect';
  if (overlay) overlay.style.display = inspecting ? 'block' : 'none';
  document.documentElement.style.cursor = inspecting ? 'crosshair' : '';
  if (!inspecting) return;
  positionBox(selectedBox, selectedElement);
  positionBox(hoverBox, hoverElement && hoverElement !== selectedElement ? hoverElement : null);
  if (selectedBox && selectedLabel) {
    if (selectedElement) {
      const anchor = anchorOf(selectedElement) ?? '';
      const file = anchor.split(':').slice(0, -2).join(':').split('/').pop() ?? '';
      const line = anchor.split(':').slice(-2)[0] ?? '';
      const rawClasses = (originalClasses.get(selectedElement) ?? selectedElement.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
      const slots = rawClasses.filter((c) => ['glass-card', 'glass-card-subtle', 'glass-card-strong', 'glass-drawer', 'glass-tooltip'].includes(c) || c.startsWith('text-')).slice(0, 2);
      selectedLabel.textContent = `${selectedElement.tagName.toLowerCase()}${selectedElement.getAttribute('data-slot') ? `[${selectedElement.getAttribute('data-slot')}]` : ''} · ${file}:${line}${slots.length ? ` · ${slots.join(' ')}` : ''}`;
    } else {
      selectedLabel.textContent = '';
    }
  }
  requestAnimationFrame(updateOverlay);
}

function select(el: Element, announce = true): void {
  const anchored = el.closest(ANCHOR_SELECTOR);
  if (!anchored) return;
  selectedElement = anchored;
  selectedInstance = ensureInstance(anchored);
  if (announce) {
    post('ecs:select', {
      target: targetOf(anchored),
      computed: computedStyleOf(anchored),
    });
    post('ecs:recomputed', { instanceId: selectedInstance, computed: computedStyleOf(anchored) });
  }
}

function anchoredFromEvent(event: Event): Element | null {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  for (const node of path) {
    if (node instanceof Element && node.hasAttribute('data-ecs-source')) return node;
  }
  const target = event.target;
  return target instanceof Element ? target.closest(ANCHOR_SELECTOR) : null;
}

function onPointerMove(event: PointerEvent): void {
  if (mode !== 'inspect') {
    hoverElement = null;
    return;
  }
  hoverElement = anchoredFromEvent(event);
}

function onClick(event: MouseEvent): void {
  if (mode !== 'inspect') return;
  const el = anchoredFromEvent(event);
  if (!el) return;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
  select(el);
}

function onPointerDown(event: PointerEvent): void {
  if (mode !== 'inspect') return;
  // Block drag/text selection while inspecting.
  const el = anchoredFromEvent(event);
  if (!el) return;
  if (event.button === 0) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function setTheme(theme: 'dark' | 'light'): void {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.style.colorScheme = theme;
}

function setChecker(enabled: boolean): void {
  document.body.classList.toggle('ecs-checker', enabled);
}

function setMode(next: RuntimeMode): void {
  mode = next === 'interact' ? 'interact' : 'inspect';
  if (mode === 'interact') hoverElement = null;
}

function handleMessage(event: MessageEvent): void {
  if (!ALLOWED_PARENT_ORIGINS.has(event.origin)) return;
  const message = event.data as { source?: string; type?: string; [key: string]: unknown } | null;
  if (!message || message.source !== 'ecs-studio') return;
  parentOrigin = event.origin;
  switch (message.type) {
    case 'ecs:configure': {
      setTheme(message.theme === 'light' ? 'light' : 'dark');
      setChecker(Boolean(message.checkerboard));
      setMode(message.mode === 'interact' ? 'interact' : 'inspect');
      break;
    }
    case 'ecs:mode': {
      setMode(message.mode === 'interact' ? 'interact' : 'inspect');
      break;
    }
    case 'ecs:apply-css': {
      const css = typeof message.css === 'string' ? message.css : '';
      let style = document.getElementById('ecs-generated-css') as HTMLStyleElement | null;
      if (!style) {
        style = document.createElement('style');
        style.id = 'ecs-generated-css';
        document.head.appendChild(style);
      }
      style.textContent = css;
      break;
    }
    case 'ecs:apply-classes': {
      const instructions = Array.isArray(message.instructions) ? (message.instructions as Array<{ instanceId: string; anchor?: string; className: string }>) : [];
      for (const instruction of instructions) {
        let el = elementByInstance.get(instruction.instanceId) ?? null;
        if (!el && instruction.anchor) el = findByAnchor(instruction.anchor);
        if (!el) {
          if (instruction.anchor) pendingClassByAnchor.set(instruction.anchor, instruction.className);
          continue;
        }
        if (instruction.anchor) pendingClassByAnchor.delete(instruction.anchor);
        ensureInstance(el);
        el.setAttribute('class', instruction.className);
      }
      if (selectedElement && selectedInstance) {
        post('ecs:recomputed', { instanceId: selectedInstance, computed: computedStyleOf(selectedElement) });
      }
      window.setTimeout(() => post('ecs:layers', { layers: emitLayers() }), 0);
      break;
    }
    case 'ecs:select-layer': {
      const el = elementByInstance.get(String(message.instanceId ?? ''));
      if (el) {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        select(el);
      }
      break;
    }
    case 'ecs:refresh-layers': {
      post('ecs:layers', { layers: emitLayers() });
      break;
    }
    default:
      break;
  }
}

/** Re-scan the document for anchored elements and publish a fresh layer list. */
export function refreshRuntimeLayers(): void {
  post('ecs:layers', { layers: emitLayers() });
}

export function initRuntime(scenarioId: string): void {
  window.addEventListener('message', handleMessage);
  document.addEventListener('pointermove', onPointerMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('scroll', () => {
    // rAF loop positions the overlay already; this triggers an immediate layer refresh when scenarios scroll lazily.
  }, true);
  // Initial theme is dark for the first paint; the parent confirms the current theme in ecs:configure.
  document.documentElement.classList.add('dark');
  document.documentElement.style.colorScheme = 'dark';
  requestAnimationFrame(() => {
    updateOverlay();
    const layers = emitLayers();
    post('ecs:ready', { scenarioId, layers, count: layers.length }, '*');
  });
}

export { cssEscape };
