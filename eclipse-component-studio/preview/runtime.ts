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
  displayName: string;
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
// Inline !important declarations applied for base Inspector edits (beats legacy Eclipse global
// !important rules like `.dark button.bg-primary { color: #fff !important }`).
const appliedInlineProps = new WeakMap<Element, string[]>();
// Async dynamic components may not have rendered their anchored DOM when the Studio restores
// a session's preview instructions. Hold those instructions by source anchor and apply them
// as soon as the matching element appears.
const pendingClassByAnchor = new Map<string, { className: string; style?: Record<string, string>; classes?: string[] }>();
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
    displayName: friendlyElementName(el),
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

function humanizeName(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => (word.length <= 3 && word === word.toUpperCase() ? word : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()))
    .join(' ');
}

const TAG_NAMES: Record<string, string> = {
  button: 'Button', a: 'Link', input: 'Input', textarea: 'Textarea', select: 'Select', option: 'Option', label: 'Label',
  img: 'Image', svg: 'Icon', path: 'Icon Path', h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3', h4: 'Heading 4',
  h5: 'Heading 5', h6: 'Heading 6', p: 'Text', span: 'Text', div: 'Container', section: 'Section', article: 'Article',
  header: 'Header', footer: 'Footer', nav: 'Navigation', main: 'Main', form: 'Form', fieldset: 'Fieldset', legend: 'Legend',
  ul: 'List', ol: 'List', li: 'List Item', dl: 'Definition List', dt: 'Term', dd: 'Description', table: 'Table',
  thead: 'Table Head', tbody: 'Table Body', tfoot: 'Table Foot', tr: 'Table Row', td: 'Cell', th: 'Header Cell',
  aside: 'Sidebar', dialog: 'Dialog', canvas: 'Canvas', video: 'Video', audio: 'Audio', iframe: 'Frame', hr: 'Divider',
  br: 'Break', code: 'Code', pre: 'Code Block', blockquote: 'Quote', figure: 'Figure', figcaption: 'Caption',
  progress: 'Progress', meter: 'Meter', details: 'Details', summary: 'Summary', time: 'Time', mark: 'Highlight',
};

const ROLE_NAMES: Record<string, string> = {
  button: 'Button', link: 'Link', menuitem: 'Menu Item', menuitemcheckbox: 'Menu Checkbox', menuitemradio: 'Menu Radio',
  menu: 'Menu', menubar: 'Menu Bar', menubaritem: 'Menu Item', tab: 'Tab', tablist: 'Tab List', tabpanel: 'Tab Panel',
  dialog: 'Dialog', alertdialog: 'Alert Dialog', tooltip: 'Tooltip', listbox: 'List Box', option: 'Option', combobox: 'Combobox',
  checkbox: 'Checkbox', radio: 'Radio', switch: 'Switch', slider: 'Slider', spinbutton: 'Number Input', textbox: 'Text Box',
  searchbox: 'Search Box', heading: 'Heading', img: 'Image', figure: 'Figure', table: 'Table', row: 'Row', cell: 'Cell',
  columnheader: 'Column Header', rowheader: 'Row Header', grid: 'Grid', tree: 'Tree', treeitem: 'Tree Item',
  navigation: 'Navigation', banner: 'Banner', main: 'Main', complementary: 'Sidebar', contentinfo: 'Footer', form: 'Form',
  status: 'Status', alert: 'Alert', progressbar: 'Progress Bar', separator: 'Separator', group: 'Group', list: 'List',
  listitem: 'List Item', region: 'Region', article: 'Article', presentation: '', none: '',
};

const SPECIAL_CLASS_NAMES: Record<string, string> = {
  'glass-card': 'Glass Card',
  'glass-card-subtle': 'Glass Card Subtle',
  'glass-card-strong': 'Glass Card Strong',
  'glass-drawer': 'Glass Drawer',
  'glass-tooltip': 'Glass Tooltip',
  'glass-button': 'Glass Button',
  'tab-bar-glass': 'Tab Bar',
  'tab-bar-subtle': 'Tab Bar',
  'sr-only': '',
};

/** Human-friendly element name used by Layers, the selection tag and the Inspector header. */
function friendlyElementName(el: Element): string {
  const slot = el.getAttribute('data-slot');
  if (slot) return humanizeName(slot);
  const component = el.getAttribute('data-ecs-component');
  if (component) return humanizeName(component);
  const classes = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
  for (const cls of classes) {
    if (SPECIAL_CLASS_NAMES[cls]) return SPECIAL_CLASS_NAMES[cls];
  }
  const aria = el.getAttribute('aria-label');
  if (aria && aria.trim() && aria.trim().length <= 40) return aria.trim().charAt(0).toUpperCase() + aria.trim().slice(1);
  const title = el.getAttribute('title');
  if (title && title.trim() && title.trim().length <= 40) return title.trim().charAt(0).toUpperCase() + title.trim().slice(1);
  const role = el.getAttribute('role');
  if (role && ROLE_NAMES[role] !== undefined) {
    if (ROLE_NAMES[role]) return ROLE_NAMES[role];
  }
  const tag = el.tagName.toLowerCase();
  const owner = el.getAttribute('data-ecs-owner');
  if (owner && ['div', 'span', 'p'].includes(tag) && TAG_NAMES[tag]) {
    return `${humanizeName(owner)} ${TAG_NAMES[tag]}`;
  }
  if (TAG_NAMES[tag]) return TAG_NAMES[tag];
  return humanizeName(tag);
}

function layerLabel(el: Element): string {
  return friendlyElementName(el);
}

function findByAnchor(anchor: string): Element | null {
  for (const el of Array.from(document.querySelectorAll(ANCHOR_SELECTOR))) {
    if (el.getAttribute('data-ecs-source') === anchor) return el;
  }
  return null;
}

function applyElementPresentation(el: Element, className: string, style?: Record<string, string>): void {
  el.setAttribute('class', className);
  const styled = el as HTMLElement;
  const previous = appliedInlineProps.get(el) ?? [];
  for (const prop of previous) styled.style.removeProperty(prop);
  const entries = style ? Object.entries(style) : [];
  if (entries.length > 0) {
    for (const [prop, value] of entries) styled.style.setProperty(prop, value, 'important');
    appliedInlineProps.set(el, entries.map(([prop]) => prop));
  } else {
    appliedInlineProps.delete(el);
  }
}

function classSetKey(classes: string[]): string {
  return [...classes].sort().join(' ');
}

function elementsForAnchor(anchor: string, sourceClasses?: string[]): Element[] {
  const matches = Array.from(document.querySelectorAll(ANCHOR_SELECTOR)).filter((el) => el.getAttribute('data-ecs-source') === anchor);
  if (matches.length <= 1 || !sourceClasses || sourceClasses.length === 0) return matches;
  const wanted = classSetKey(sourceClasses);
  const filtered = matches.filter((el) => {
    ensureInstance(el);
    return classSetKey(splitClasses(originalClasses.get(el) ?? el.getAttribute('class') ?? '')) === wanted;
  });
  return filtered.length > 0 ? filtered : matches;
}

function applyPendingClasses(): void {
  if (pendingClassByAnchor.size === 0) return;
  for (const [anchor, pending] of Array.from(pendingClassByAnchor)) {
    const elements = elementsForAnchor(anchor, pending.classes);
    if (elements.length === 0) continue;
    for (const el of elements) {
      ensureInstance(el);
      applyElementPresentation(el, pending.className, pending.style);
      if (el === selectedElement && selectedInstance) {
        post('ecs:recomputed', { instanceId: selectedInstance, computed: computedStyleOf(el) });
      }
    }
    pendingClassByAnchor.delete(anchor);
  }
}

function splitSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      if (ch === quote && selector[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(selector.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = selector.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function sanitizeRuleList(rules: CSSRuleList): void {
  for (let i = rules.length - 1; i >= 0; i -= 1) {
    const rule = rules[i] as CSSStyleRule & { cssRules?: CSSRuleList };
    const selector = typeof rule.selectorText === 'string' ? rule.selectorText : '';
    if (selector && /(^|[^\w-])(?:button|a)\.bg-primary(?![\w-])/.test(selector)) {
      // Eclipse's legacy pill rule uses !important on every button.bg-primary, which makes
      // the Base UI Button default variant render white-on-dark and blocks Inspector edits.
      // Keep the rule for .btn-pill, drop only the generic button/a.bg-primary targets.
      const kept = splitSelectorList(selector).filter((part) => !/(^|[\s>+~])(?:button|a)\.bg-primary(?![\w-])/.test(part));
      try {
        if (kept.length === 0) rules.deleteRule(i);
        else rule.selectorText = kept.join(', ');
      } catch {
        // ignore read-only / unsupported CSSOM rules
      }
    }
    const nested = rule.cssRules;
    if (nested && nested !== rules) sanitizeRuleList(nested);
  }
}

/** Neutralize Eclipse legacy utility overrides in the preview document only (never source). */
export function sanitizeLegacyEclipseCss(): void {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      sanitizeRuleList(sheet.cssRules);
    } catch {
      // cross-origin / unreadable stylesheet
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
      selectedLabel.textContent = `${friendlyElementName(selectedElement)} · ${file}:${line}`;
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
      // The engine compiles the full Eclipse globals.css; re-sanitize the generated sheet
      // so legacy !important utility overrides do not come back after every edit.
      sanitizeLegacyEclipseCss();
      break;
    }
    case 'ecs:apply-classes': {
      const instructions = Array.isArray(message.instructions)
        ? (message.instructions as Array<{ instanceId: string; anchor?: string; className: string; style?: Record<string, string>; classes?: string[] }>)
        : [];
      for (const instruction of instructions) {
        let el = elementByInstance.get(instruction.instanceId) ?? null;
        // A reload/HMR rebuild resets runtime instance ids. Never trust a stale id whose
        // element no longer carries the instruction's anchor; rematch by anchor + classes.
        if (el && instruction.anchor && anchorOf(el) !== instruction.anchor) el = null;
        if (!el && instruction.anchor) {
          const matches = elementsForAnchor(instruction.anchor, instruction.classes);
          if (matches.length > 0) {
            for (const match of matches) {
              ensureInstance(match);
              applyElementPresentation(match, instruction.className, instruction.style);
            }
            pendingClassByAnchor.delete(instruction.anchor);
            continue;
          }
          pendingClassByAnchor.set(instruction.anchor, { className: instruction.className, style: instruction.style, classes: instruction.classes });
          continue;
        }
        if (!el) continue;
        if (instruction.anchor) pendingClassByAnchor.delete(instruction.anchor);
        ensureInstance(el);
        applyElementPresentation(el, instruction.className, instruction.style);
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

let layerRefreshTimer = 0;
function scheduleLayerRefresh(): void {
  if (layerRefreshTimer) return;
  layerRefreshTimer = window.setTimeout(() => {
    layerRefreshTimer = 0;
    post('ecs:layers', { layers: emitLayers() });
  }, 60);
}

export function initRuntime(scenarioId: string): void {
  sanitizeLegacyEclipseCss();
  try {
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'childList') {
          scheduleLayerRefresh();
          break;
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  } catch {
    // MutationObserver unavailable (very old engine); layers still refresh on request.
  }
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
