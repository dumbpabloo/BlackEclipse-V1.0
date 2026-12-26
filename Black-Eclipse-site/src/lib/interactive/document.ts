// ── Interactive document composer ────────────────────────────────────────────
//
// Turns a model-authored `interactive` block into ONE self-contained document
// for a sandboxed iframe. Pure and framework-free so it can be unit tested.
//
// The security boundary is the iframe (`sandbox="allow-scripts"` with no
// `allow-same-origin`) PLUS this CSP. The composer only controls the wrapper:
// once the document is parsed the model's own JS runs, and the CSP keeps it
// offline. `connect-src 'none'` is what stops a widget from exfiltrating
// anything, so it must never become configurable.

// The shell paints the canvas with the HOST's theme-matched surface
// (`--eclipse-surface`, resolved from the chat/composer surface in
// `host-context.ts`) on both `<html>` and `<body>`, and exposes the theme's
// foreground/muted/border/accent as `--eclipse-*` variables. The `!important`
// root canvas rule is deliberate: an older widget that hard-coded its own page
// background still sits on the same surface as the chat instead of showing a
// mismatched card. Widgets can paint their own illustration areas with the
// variables; inner accents stay theirs.
const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0}
html,body{
  background:var(--eclipse-surface,transparent)!important;
  color-scheme:var(--eclipse-scheme,normal);
}
html{
  scrollbar-width:thin;
  scrollbar-color:rgba(148,163,184,.5) transparent;
  scrollbar-color:color-mix(in srgb,currentColor 32%,transparent) transparent;
}
::-webkit-scrollbar{width:10px;height:10px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{
  background:rgba(148,163,184,.5);
  background:color-mix(in srgb,currentColor 30%,transparent);
  border-radius:999px;border:2px solid transparent;background-clip:padding-box;
}
::-webkit-scrollbar-thumb:hover{
  background:rgba(148,163,184,.7);
  background:color-mix(in srgb,currentColor 48%,transparent);
  background-clip:padding-box;
}
::-webkit-scrollbar-corner{background:transparent}
body{
  font:13px/1.45 var(--eclipse-font-sans, ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif);
  color:var(--eclipse-fg,inherit);
  background:var(--eclipse-surface,transparent)!important;
  -webkit-font-smoothing:antialiased;padding:12px;
  overscroll-behavior:contain;
}
button,input,select,textarea{font:inherit}
code,kbd,pre,samp{font-family:var(--eclipse-font-mono, ui-monospace,SFMono-Regular,Menlo,Consolas,monospace)}
/* Off-screen pause: CSS animation work stops while the card is out of view. */
html[data-eclipse-visible="false"] *,
html[data-eclipse-visible="false"] *::before,
html[data-eclipse-visible="false"] *::after{animation-play-state:paused !important}
`.trim();

/** The immutable policy delivered with every interactive document. */
export const INTERACTIVE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Host context the app may read; the palette stays the app's choice. */
export interface InteractiveContext {
  theme?: 'dark' | 'light';
  reducedMotion?: boolean;
  locale?: string;
  /** The host's chat-surface background, painted behind and under the app
   *  (any CSS value the host resolves, e.g. `#000` or `oklch(0 0 0)`). */
  surface?: string;
  /** Theme-matched palette exposed as `--eclipse-fg` / `--eclipse-muted` /
   *  `--eclipse-border` / `--eclipse-accent` so a widget can match the
   *  surrounding chat instead of painting a separate card. */
  foreground?: string;
  muted?: string;
  border?: string;
  accent?: string;
  /** Extended host tokens (all optional so older callers keep working). */
  background?: string;
  card?: string;
  cardForeground?: string;
  popover?: string;
  popoverForeground?: string;
  secondary?: string;
  secondaryForeground?: string;
  mutedSurface?: string;
  primary?: string;
  primaryForeground?: string;
  accentSurface?: string;
  accentSurfaceForeground?: string;
  destructive?: string;
  destructiveForeground?: string;
  input?: string;
  ring?: string;
  chart1?: string;
  chart2?: string;
  chart3?: string;
  chart4?: string;
  chart5?: string;
  radius?: string;
  fontSans?: string;
  fontMono?: string;
}

export interface ComposeInteractiveInput {
  html: string;
  css?: string;
  js?: string;
  data?: Record<string, unknown>;
  context?: InteractiveContext;
  /** Random per-render value; the widget echoes it on every message so the
   *  host can reject traffic from any other frame. */
  nonce: string;
}

/** JSON safe to embed in an inline `<script>` (no premature `</script>`). */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value ?? null)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Inline JS must not close the surrounding `<script>` tag early. */
function escapeScriptEnd(source: string): string {
  return source.replace(/<\/script/gi, '<\\/script');
}

interface SplitDocument {
  /** Model head content that is safe to keep (styles, meta, scripts). */
  head: string;
  /** Body markup the composer wraps. */
  body: string;
}

/**
 * Models sometimes emit a whole document instead of body markup. Keep their
 * body AND head styles/scripts (a full document usually carries its CSS in
 * `<head>`), but strip anything that could replace the policy: a model-supplied
 * CSP `<meta>` is removed (ours is authoritative) and `<title>` is dropped (the
 * card already shows a title). The composer still owns `<head>` order.
 */
export function splitInteractiveDocument(html: string): SplitDocument {
  const hasDocumentShell = /<html[\s>]|<!doctype|<head[\s>]|<body[\s>]/i.test(html);
  if (!hasDocumentShell) return { head: '', body: html };

  const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head\s*>/i.exec(html);
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(html);

  const head = (headMatch?.[1] ?? '')
    .replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, '')
    .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, '')
    .trim();

  let body = bodyMatch?.[1] ?? html;
  if (!bodyMatch) {
    body = body
      .replace(/<!doctype[^>]*>/gi, '')
      .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, '')
      .replace(/<\/?html\b[^>]*>/gi, '')
      .replace(/<\/?body\b[^>]*>/gi, '')
      .trim();
  }

  return { head, body };
}

/** The body markup of a model-supplied document (head is handled separately). */
export function extractBodySource(html: string): string {
  return splitInteractiveDocument(html).body;
}

/**
 * The tiny runtime injected before the widget's own script:
 *   Eclipse.data()          → Promise<dataset envelope> (host-injected)
 *   Eclipse.bars()          → Promise<Bar[]> (bars only; [] when unavailable)
 *   Eclipse.onData(fn)      → subscribe, returns unsubscribe
 *   Eclipse.resize(height)  → ask the host to resize the frame
 *   Eclipse.context         → { theme, reducedMotion, locale } (live)
 *   Eclipse.visible         → false while the card is off-screen
 *   Eclipse.onVisibility(fn)→ subscribe to that flag
 *   Eclipse.openLink(url)   → ask the host to open an http(s) link externally
 * `window.ECLIPSE_DATA` holds static, user-supplied constants.
 */
function bootstrapScript(nonce: string, data: unknown, context: InteractiveContext): string {
  return `(function(){
// The desktop shell injects its Tauri IPC bridge into every frame, including
// this opaque-origin sandbox. Calling it from here fails with
// "Origin header is not a valid URL" (and would expose host commands the
// widget must never reach). Remove it before the widget's own script runs;
// any rejection already queued by the host bridge is filtered below.
try{window.__TAURI_INTERNALS__=undefined;}catch(err){}
try{window.__TAURI__=undefined;}catch(err){}
var NONCE=${jsonForScript(nonce)};
var CONTEXT=${jsonForScript(context)};
function applyContext(next){
  CONTEXT=next||{};
  window.ECLIPSE_CONTEXT=CONTEXT;
  try{if(window.Eclipse)window.Eclipse.context=CONTEXT;}catch(err){}
  try{
    if(CONTEXT.theme){document.documentElement.setAttribute('data-theme',CONTEXT.theme);}
    else{document.documentElement.removeAttribute('data-theme');}
  }catch(err){}
  try{
    var palette={surface:'--eclipse-surface',foreground:'--eclipse-fg',muted:'--eclipse-muted',border:'--eclipse-border',accent:'--eclipse-accent',background:'--eclipse-bg',card:'--eclipse-card',cardForeground:'--eclipse-card-fg',popover:'--eclipse-popover',popoverForeground:'--eclipse-popover-fg',secondary:'--eclipse-secondary',secondaryForeground:'--eclipse-secondary-fg',mutedSurface:'--eclipse-muted-bg',primary:'--eclipse-primary',primaryForeground:'--eclipse-primary-fg',accentSurface:'--eclipse-accent-surface',accentSurfaceForeground:'--eclipse-accent-surface-fg',destructive:'--eclipse-destructive',destructiveForeground:'--eclipse-destructive-fg',input:'--eclipse-input',ring:'--eclipse-ring',chart1:'--eclipse-chart-1',chart2:'--eclipse-chart-2',chart3:'--eclipse-chart-3',chart4:'--eclipse-chart-4',chart5:'--eclipse-chart-5',radius:'--eclipse-radius',fontSans:'--eclipse-font-sans',fontMono:'--eclipse-font-mono'};
    for(var key in palette){
      var value=CONTEXT[key];
      if(value){document.documentElement.style.setProperty(palette[key],String(value));}
      else{document.documentElement.style.removeProperty(palette[key]);}
    }
    if(CONTEXT.theme){document.documentElement.style.setProperty('--eclipse-scheme',CONTEXT.theme);}
    else{document.documentElement.style.removeProperty('--eclipse-scheme');}
  }catch(err){}
}
applyContext(CONTEXT);
var VISIBLE=true;
var visibilityListeners=[];
var pausedFrames=[];
var nativeRAF=typeof window.requestAnimationFrame==='function'?window.requestAnimationFrame.bind(window):null;
function notifyVisibility(){for(var i=0;i<visibilityListeners.length;i++){try{visibilityListeners[i](VISIBLE);}catch(err){console.error(err);}}}
function applyVisibility(next){
  VISIBLE=!!next;
  try{document.documentElement.setAttribute('data-eclipse-visible',VISIBLE?'true':'false');}catch(err){}
  try{if(window.Eclipse)window.Eclipse.visible=VISIBLE;}catch(err){}
  if(VISIBLE&&pausedFrames.length){
    var queued=pausedFrames.slice();pausedFrames=[];
    for(var i=0;i<queued.length;i++){try{nativeRAF?nativeRAF(queued[i]):setTimeout(queued[i],0);}catch(err){}}
  }
  notifyVisibility();
}
applyVisibility(true);
if(nativeRAF){
  window.requestAnimationFrame=function(cb){
    if(!VISIBLE){pausedFrames.push(cb);return 0;}
    return nativeRAF(cb);
  };
}
var listeners=[];
var pending=null;
var resolvePending=null;
var ready=new Promise(function(resolve){resolvePending=resolve;});
function deliver(envelope){
  pending=envelope;
  if(resolvePending){resolvePending(envelope);resolvePending=null;}
  for(var i=0;i<listeners.length;i++){try{listeners[i](envelope);}catch(err){console.error(err);}}
}
function post(message){try{parent.postMessage(message,'*');}catch(err){}}
window.ECLIPSE_DATA=${jsonForScript(data)};
window.Eclipse={
  context:CONTEXT,
  visible:VISIBLE,
  onVisibility:function(fn){
    visibilityListeners.push(fn);
    try{fn(VISIBLE);}catch(err){console.error(err);}
    return function(){var i=visibilityListeners.indexOf(fn);if(i>=0)visibilityListeners.splice(i,1);};
  },
  resize:function(height){post({type:'eclipse:resize',nonce:NONCE,height:height});},
  ask:function(prompt){
    var text=typeof prompt==='string'?prompt.trim().slice(0,4000):'';
    if(!text)return false;
    post({type:'eclipse:action',nonce:NONCE,action:'ask',prompt:text});
    return true;
  },
  openLink:function(url){
    var text=typeof url==='string'?url.trim():'';
    if(!text||text.length>2048||!/^https?:\\/\\//i.test(text))return false;
    post({type:'eclipse:action',nonce:NONCE,action:'open-link',url:text});
    return true;
  },
  onData:function(fn){
    listeners.push(fn);
    if(pending){try{fn(pending);}catch(err){console.error(err);}}
    return function(){var i=listeners.indexOf(fn);if(i>=0)listeners.splice(i,1);};
  },
  data:function(){return pending?Promise.resolve(pending):ready;},
  bars:function(){return (pending?Promise.resolve(pending):ready).then(function(envelope){return envelope&&envelope.bars?envelope.bars:[];});}
};
window.addEventListener('message',function(event){
  var message=event.data;
  if(!message||message.nonce!==NONCE)return;
  if(message.type==='eclipse:context'){applyContext(message.context);return;}
  if(message.type==='eclipse:visibility'){applyVisibility(message.visible);return;}
  if(message.type!=='eclipse:data')return;
  deliver(message.envelope);
});
// Surface a runtime failure to the host card instead of leaving a silent blank.
// Ignore the desktop shell's own IPC handshake error: it is injected into every
// frame and is not the widget's mistake (the frame's origin is opaque).
var HOST_IPC_NOISE=['origin header is not a valid url','missing origin header','origin header value must be a string'];
function isHostIpcNoise(message){
  var text=String(message||'').toLowerCase();
  for(var i=0;i<HOST_IPC_NOISE.length;i++){if(text.indexOf(HOST_IPC_NOISE[i])>=0)return true;}
  return false;
}
window.addEventListener('error',function(event){
  var message=String((event&&event.message)||event);
  if(isHostIpcNoise(message))return;
  post({type:'eclipse:error',nonce:NONCE,message:message});
});
window.addEventListener('unhandledrejection',function(event){
  var reason=event&&event.reason;
  var message=String((reason&&reason.message)||reason||'Unhandled rejection');
  if(isHostIpcNoise(message))return;
  post({type:'eclipse:error',nonce:NONCE,message:message});
});
// Links never navigate the sandbox away from the widget. A trusted click on an
// http(s) link (including Ctrl/Cmd/Shift/Alt and middle clicks) asks the host to
// open it in the real browser; the host also requires frame focus and transient
// user activation. Every other non-same-page-hash scheme is inert.
function handleLinkActivation(event){
  if(!event.isTrusted||event.defaultPrevented)return;
  if(event.type==='click'&&event.button!==0)return;
  if(event.type==='auxclick'&&event.button!==1)return;
  var path=event.composedPath?event.composedPath():[];
  var link=null;
  for(var i=0;i<path.length;i++){var node=path[i];if(node&&typeof node.matches==='function'&&node.matches('a[href]')){link=node;break;}}
  if(!link)return;
  var href=link.getAttribute('href');
  if(!href)return;
  var url;
  try{url=new URL(href,document.baseURI);}catch(err){event.preventDefault();return;}
  if(url.href.split('#')[0]===location.href.split('#')[0])return;
  event.preventDefault();
  if(url.protocol!=='http:'&&url.protocol!=='https:')return;
  post({type:'eclipse:action',nonce:NONCE,action:'open-link',url:url.href});
}
document.addEventListener('click',handleLinkActivation,true);
document.addEventListener('auxclick',handleLinkActivation,true);
// Let Escape leave a host full-page view even while focus sits inside the frame.
// Register during capture and forward after the page's own bubble listeners, so
// a widget can consume Escape for its own modal/fullscreen state first.
function hasModal(){
  try{return !!document.querySelector(':modal');}catch(err){return false;}
}
document.addEventListener('keydown',function(event){
  if(!event.isTrusted||event.key!=='Escape'||event.isComposing||event.repeat||document.fullscreenElement||hasModal())return;
  var forward=function(bubbled){
    if(bubbled!==event||event.defaultPrevented||event.cancelBubble)return;
    post({type:'eclipse:escape',nonce:NONCE});
  };
  window.addEventListener('keydown',forward);
  setTimeout(function(){window.removeEventListener('keydown',forward);});
},true);
// A navigation replaces this document. Tell the host so it stops sending state
// into a page that no longer holds the nonce (the host also watches load events).
window.addEventListener('pagehide',function(event){
  if(!event.isTrusted)return;
  post({type:'eclipse:closed',nonce:NONCE});
},true);
// Report the content height so the card can fit the app (the host clamps it and
// ignores oscillation).
var lastHeight=0;
var sizeQueued=false;
function reportSize(){
  sizeQueued=false;
  try{
    var root=document.documentElement;
    var boxHeight=root?root.getBoundingClientRect().height:0;
    var h=Math.ceil(root&&root.scrollHeight>root.clientHeight?Math.max(root.scrollHeight,boxHeight):(boxHeight||(document.body&&document.body.scrollHeight)||0));
    if(h>0&&Math.abs(h-lastHeight)>4){lastHeight=h;post({type:'eclipse:resize',nonce:NONCE,height:h});}
  }catch(err){}
}
function queueSize(){if(sizeQueued)return;sizeQueued=true;setTimeout(reportSize,60);}
window.addEventListener('load',queueSize);
if(typeof ResizeObserver==='function'){
  try{var ro=new ResizeObserver(queueSize);ro.observe(document.documentElement);if(document.body)ro.observe(document.body);}catch(err){}
}
post({type:'eclipse:ready',nonce:NONCE});
setTimeout(reportSize,50);
})();`;
}

/** Compose the full sandboxed document. */
export function composeInteractiveDocument(input: ComposeInteractiveInput): string {
  const { head, body } = splitInteractiveDocument(input.html);
  const css = input.css ? `\n${input.css}` : '';
  const js = input.js ? escapeScriptEnd(input.js) : '';
  const bootstrap = escapeScriptEnd(bootstrapScript(input.nonce, input.data, input.context ?? {}));
  // The bootstrap is emitted BEFORE the model's head content so a script in the
  // model's own `<head>` already sees `window.Eclipse`.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${INTERACTIVE_CSP}">
<style>${BASE_CSS}${css}</style>
<script>${bootstrap}</script>
${head}
</head>
<body>
${body}
${js ? `<script>${js}</script>` : ''}
</body>
</html>`;
}
