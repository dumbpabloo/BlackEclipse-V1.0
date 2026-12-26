"""HTML validation, viewport-unit rejection, and safe local file checks."""

from __future__ import annotations

import os
import re
import stat
from pathlib import Path
from typing import Optional

MAX_HTML_CHARS = 512_000
MAX_PAGE_BYTES = 25 * 1024 * 1024
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_TEXT_SIDECAR_CHARS = 65_536

VIEWPORT_UNIT_RE = re.compile(
    r"(?<![a-zA-Z0-9_-])(?:\d+(?:\.\d+)?|\.\d+)\s*(svh|lvh|dvh|vh|vb|vmax)(?![a-zA-Z0-9_-])",
    re.IGNORECASE,
)

_IMAGE_MAGIC: tuple[tuple[bytes, str], ...] = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
    (b"\x00\x00\x01\x00", "image/x-icon"),
    (b"BM", "image/bmp"),
)

_HTML_PREFIX_RE = re.compile(r"^\s*(?:<!doctype\s+html\b|<html\b)", re.IGNORECASE)
_STYLE_TAG_RE = re.compile(r"<style\b[^>]*>(.*?)</style\s*>", re.IGNORECASE | re.DOTALL)
_STYLE_ATTR_RE = re.compile(r"""\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.IGNORECASE | re.DOTALL)
_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)


class VisualValidationError(ValueError):
    """Raised when visual HTML or a referenced local file fails safety checks."""


def escape_script_end(source: str) -> str:
    """Prevent embedded text from closing an enclosing ``<script>`` tag."""
    return re.sub(r"</script", r"<\/script", source, flags=re.IGNORECASE)


def _strip_css_comments_and_strings(css: str) -> str:
    """Linear-time scanner stripping CSS comments, quoted strings, and unquoted ``url(...)``."""
    out: list[str] = []
    i = 0
    n = len(css)
    while i < n:
        ch = css[i]
        # /* ... */ comment
        if ch == "/" and i + 1 < n and css[i + 1] == "*":
            end = css.find("*/", i + 2)
            if end == -1:
                break
            out.append(" ")
            i = end + 2
            continue
        # '...' or "..." string
        if ch in ("'", '"'):
            quote = ch
            i += 1
            while i < n:
                if css[i] == "\\" and i + 1 < n:
                    i += 2
                    continue
                if css[i] == quote:
                    i += 1
                    break
                i += 1
            out.append(" ")
            continue
        # url(...) unquoted literal
        if ch in ("u", "U") and css[i : i + 4].lower() == "url(":
            depth = 1
            i += 4
            while i < n and depth > 0:
                if css[i] == "\\" and i + 1 < n:
                    i += 2
                    continue
                if css[i] in ("'", '"'):
                    q = css[i]
                    i += 1
                    while i < n:
                        if css[i] == "\\" and i + 1 < n:
                            i += 2
                            continue
                        if css[i] == q:
                            i += 1
                            break
                        i += 1
                    continue
                if css[i] == "(":
                    depth += 1
                elif css[i] == ")":
                    depth -= 1
                i += 1
            out.append(" ")
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def find_viewport_height_units(html: str) -> list[str]:
    """Return disallowed viewport-height unit tokens found in CSS blocks/attributes.

    ``vmin`` is explicitly allowed; ``vh``, ``svh``, ``lvh``, ``dvh``, ``vb``,
    and ``vmax`` are rejected because they chase the iframe's own height.
    """
    no_comments = _COMMENT_RE.sub(" ", html)
    chunks: list[str] = []
    for match in _STYLE_TAG_RE.finditer(no_comments):
        chunks.append(match.group(1))
    for match in _STYLE_ATTR_RE.finditer(no_comments):
        chunks.append(match.group(1) or match.group(2) or "")

    hits: list[str] = []
    seen: set[str] = set()
    for chunk in chunks:
        cleaned = _strip_css_comments_and_strings(chunk)
        for m in VIEWPORT_UNIT_RE.finditer(cleaned):
            token = m.group(0).strip()
            low = token.lower()
            if low not in seen:
                seen.add(low)
                hits.append(token)
    return hits


def validate_html_content(html: str) -> str:
    """Validate raw inline HTML content for size and disallowed viewport units."""
    if not isinstance(html, str):
        raise VisualValidationError("HTML content must be a string.")
    if not html.strip():
        raise VisualValidationError("HTML content cannot be empty.")
    if len(html) > MAX_HTML_CHARS:
        raise VisualValidationError(f"HTML exceeds {MAX_HTML_CHARS:,} characters.")
    encoded_len = len(html.encode("utf-8"))
    if encoded_len > MAX_PAGE_BYTES:
        raise VisualValidationError(f"HTML exceeds {MAX_PAGE_BYTES // (1024 * 1024)} MiB.")
    bad_units = find_viewport_height_units(html)
    if bad_units:
        sample = ", ".join(bad_units[:5])
        raise VisualValidationError(
            f"Viewport-height units are not allowed in inline visuals ({sample}). "
            "Use intrinsic heights, px, %, rem, or vmin instead."
        )
    return html


def sniff_image_mime(data: bytes) -> Optional[str]:
    """Identify safe image MIME types by magic bytes (no extension trust)."""
    if not data:
        return None
    for magic, mime in _IMAGE_MAGIC:
        if data.startswith(magic):
            return mime
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if len(data) >= 12 and data[4:8] == b"ftyp" and data[8:12] in (b"avif", b"avis", b"mif1"):
        return "image/avif"
    head = data[:512].lstrip()
    if head.startswith(b"<svg") or (head.startswith(b"<?xml") and b"<svg" in head.lower()):
        return "image/svg+xml"
    return None


def read_safe_local_image(raw_path: str, *, root: Optional[Path] = None) -> tuple[bytes, str]:
    """Read a local image enforcing confinement, regular file, nlink==1, size, and magic bytes."""
    candidate = Path(raw_path).expanduser()
    if not candidate.is_absolute():
        raise VisualValidationError("Image path must be absolute.")
    real = Path(os.path.realpath(candidate))
    if root is not None:
        real_root = os.path.realpath(root)
        if str(real) != real_root and not str(real).startswith(real_root + os.sep):
            raise VisualValidationError("Image path escapes the allowed workspace root.")
    try:
        st = os.lstat(candidate)
    except OSError as exc:
        raise VisualValidationError(f"Cannot inspect image path: {exc}") from exc
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise VisualValidationError("Image path must be a regular non-symlink file.")
    if getattr(st, "st_nlink", 1) != 1:
        raise VisualValidationError("Hard-linked image files are not allowed.")
    if st.st_size > MAX_IMAGE_BYTES:
        raise VisualValidationError(f"Image exceeds {MAX_IMAGE_BYTES // (1024 * 1024)} MiB.")
    data = real.read_bytes()
    mime = sniff_image_mime(data)
    if mime is None:
        raise VisualValidationError("Unsupported or invalid image magic bytes.")
    return data, mime


def read_safe_html_file(raw_path: str, *, root: Optional[Path] = None) -> str:
    """Read a local `.html`/`.htm` file with strict path, link-count, and header checks."""
    candidate = Path(raw_path).expanduser()
    if not candidate.is_absolute():
        raise VisualValidationError("HTML path must be absolute.")
    if candidate.suffix.lower() not in (".html", ".htm"):
        raise VisualValidationError("Only .html and .htm files are supported.")
    try:
        st = os.lstat(candidate)
    except OSError as exc:
        raise VisualValidationError(f"Cannot inspect HTML file: {exc}") from exc
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise VisualValidationError("HTML path must be a regular non-symlink file.")
    if getattr(st, "st_nlink", 1) != 1:
        raise VisualValidationError("Hard-linked HTML files are not allowed.")
    if st.st_size > MAX_PAGE_BYTES:
        raise VisualValidationError(f"HTML file exceeds {MAX_PAGE_BYTES // (1024 * 1024)} MiB.")
    real = Path(os.path.realpath(candidate))
    if root is not None:
        real_root = os.path.realpath(root)
        if str(real) != real_root and not str(real).startswith(real_root + os.sep):
            raise VisualValidationError("HTML path escapes the allowed workspace root.")
    text = real.read_text(encoding="utf-8")
    if not _HTML_PREFIX_RE.match(text):
        raise VisualValidationError("Local HTML file must begin with <!doctype html> or <html>.")
    return validate_html_content(text)


def inject_visual_bootstrap(
    html: str,
    *,
    appearance: str = "dark",
    enable_selection: bool = True,
    enable_fullscreen: bool = True,
) -> str:
    """Inject pre-paint theme fragment reader, Tauri scrub, resize, selection, and key bridges."""
    scheme = "light" if appearance == "light" else "dark"
    bootstrap_js = escape_script_end(
        """(function(){
try{window.__TAURI_INTERNALS__=undefined;}catch(e){}
try{window.__TAURI__=undefined;}catch(e){}
var DEFAULT_THEME=%(scheme)s;
var NONCE='';
function applyThemeObj(obj){
  if(!obj||typeof obj!=='object')return;
  if(typeof obj.nonce==='string')NONCE=obj.nonce;
  var t=obj.theme==='light'?'light':'dark';
  try{
    document.documentElement.setAttribute('data-theme',t);
    document.documentElement.style.colorScheme=t;
    if(obj.tokens&&typeof obj.tokens==='object'){
      for(var k in obj.tokens){
        if(typeof obj.tokens[k]==='string'){
          document.documentElement.style.setProperty(k,obj.tokens[k]);
        }
      }
    }
  }catch(e){}
}
try{
  if(location.hash&&location.hash.indexOf('#be-theme=')===0){
    var raw=decodeURIComponent(location.hash.slice('#be-theme='.length));
    applyThemeObj(JSON.parse(raw));
    try{history.replaceState(null,'',location.pathname+location.search);}catch(e){}
  }else{
    applyThemeObj({theme:DEFAULT_THEME});
  }
}catch(e){applyThemeObj({theme:DEFAULT_THEME});}
function post(msg){try{if(NONCE&&msg&&typeof msg==='object'){msg.nonce=NONCE;}window.parent.postMessage(msg,'*');}catch(e){}}
var lastH=0,queued=false;
function reportHeight(){
  queued=false;
  try{
    var root=document.documentElement;
    var body=document.body;
    var bodyH=body?Math.max(body.scrollHeight,Math.ceil(body.getBoundingClientRect().height)):0;
    var scrollH=root?root.scrollHeight:0;
    var h=Math.ceil(Math.max(bodyH,root&&scrollH>root.clientHeight?scrollH:0));
    if(h>0&&Math.abs(h-lastH)>2){
      lastH=h;
      post({jsonrpc:'2.0',method:'ui/notifications/size-changed',params:{height:h,width:Math.round(window.innerWidth||0)}});
    }
  }catch(e){}
}
function queueHeight(){if(queued)return;queued=true;setTimeout(reportHeight,40);}
window.addEventListener('load',queueHeight);
window.addEventListener('resize',queueHeight);
if(typeof ResizeObserver==='function'){
  try{var ro=new ResizeObserver(queueHeight);ro.observe(document.documentElement);if(document.body)ro.observe(document.body);}catch(e){}
}
window.addEventListener('message',function(ev){
  var m=ev.data;
  if(!m||typeof m!=='object')return;
  if(m.method==='ui/notifications/host-context-changed'&&m.params){applyThemeObj(m.params);}
});
window.addEventListener('pagehide',function(){post({type:'be/notifications/stopped'});});
%(selection_js)s
%(fullscreen_js)s
document.addEventListener('click',function(ev){
  if(!ev.isTrusted||ev.defaultPrevented)return;
  var path=ev.composedPath?ev.composedPath():[];
  var link=null;
  for(var i=0;i<path.length;i++){var n=path[i];if(n&&typeof n.matches==='function'&&n.matches('a[href]')){link=n;break;}}
  if(!link)return;
  var href=link.getAttribute('href');
  if(!href)return;
  var u;
  try{u=new URL(href,document.baseURI);}catch(e){ev.preventDefault();return;}
  if(u.href.split('#')[0]===location.href.split('#')[0])return;
  ev.preventDefault();
  if(u.protocol!=='http:'&&u.protocol!=='https:')return;
  post({type:'be/notifications/open-link',url:u.href});
},true);
document.addEventListener('keydown',function(ev){
  if(!ev.isTrusted||ev.isComposing)return;
  var mod=ev.ctrlKey||ev.metaKey;
  var allow=(ev.key==='Escape'&&!ev.repeat)||(mod&&(ev.key==='f'||ev.key==='F'||ev.key==='k'||ev.key==='K'||ev.key==='b'||ev.key==='B'));
  if(!allow)return;
  post({type:'be/notifications/keydown',key:ev.key,code:ev.code,ctrlKey:ev.ctrlKey,metaKey:ev.metaKey,shiftKey:ev.shiftKey,altKey:ev.altKey});
},false);
setTimeout(reportHeight,40);
})();"""
        % {
            "scheme": f"'{scheme}'",
            "selection_js": (
                """document.addEventListener('mouseup',function(){
  try{
    var sel=window.getSelection&&window.getSelection();
    var text=sel?String(sel.toString()||'').trim().slice(0,8000):'';
    if(!text){post({type:'be/notifications/selection',text:'',rect:null});return;}
    var rect=sel.rangeCount>0?sel.getRangeAt(0).getBoundingClientRect():null;
    post({type:'be/notifications/selection',text:text,rect:rect?{left:rect.left,top:rect.top,bottom:rect.bottom}:null});
  }catch(e){}
});"""
                if enable_selection
                else ""
            ),
            "fullscreen_js": (
                """document.addEventListener('click',function(ev){
  if(!ev.isTrusted)return;
  var img=ev.target&&ev.target.closest?ev.target.closest('img'):null;
  if(!img||!img.currentSrc)return;
  if(img.closest('a[href]'))return;
  var all=Array.prototype.slice.call(document.querySelectorAll('img')).filter(function(el){return !!el.currentSrc;});
  var gallery=all.map(function(el){return {src:el.currentSrc,alt:el.alt||''};});
  var idx=all.indexOf(img);
  post({type:'be/notifications/open-image',src:img.currentSrc,alt:img.alt||'',gallery:gallery,index:idx<0?0:idx});
},true);"""
                if enable_fullscreen
                else ""
            ),
        }
    )

    style_tag = (
        "<style data-be-visual-base>"
        "html,body{margin:0;background:var(--eclipse-bg,transparent);color:var(--eclipse-fg,inherit);"
        "font-family:var(--eclipse-font-sans,ui-sans-serif,system-ui,-apple-system,sans-serif);}"
        "*,*::before,*::after{box-sizing:border-box;}"
        "</style>"
    )
    snippet = f"{style_tag}<script data-be-visual-bootstrap>{bootstrap_js}</script>"

    head_match = re.search(r"<head\b[^>]*>", html, flags=re.IGNORECASE)
    if head_match:
        idx = head_match.end()
        return html[:idx] + snippet + html[idx:]
    html_match = re.search(r"<html\b[^>]*>", html, flags=re.IGNORECASE)
    if html_match:
        idx = html_match.end()
        return html[:idx] + f"<head><meta charset=\"utf-8\">{snippet}</head>" + html[idx:]
    return (
        "<!doctype html>"
        f'<html lang="en" data-theme="{scheme}">'
        f'<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">{snippet}</head>'
        f"<body>{html}</body></html>"
    )
