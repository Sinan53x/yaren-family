/* Host side of the visual card: builds the sandboxed iframe document, snapshots Yaren's theme for it,
   parses what the guest posts back, and remembers measured heights. Pure (no React) so it is unit-testable.

   The iframe runs with sandbox="allow-scripts allow-forms" and no allow-same-origin: the guest gets an
   opaque origin, cannot read Yaren's cookies/storage/DOM, and can only talk to us through postMessage. */

export type VisualMode = "light" | "dark";

export interface VisualThemeSnapshot {
  mode: VisualMode;
  vars: Record<string, string>;
}

// ---------- theme ----------

const FONT_SANS = `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif`;
const FONT_MONO = `ui-monospace, "SF Mono", Menlo, Consolas, monospace`;

interface Palette {
  paper: string;
  surface: string;
  surface2: string;
  ink: string;
  ink2: string;
  ink3: string;
  line: string;
  lineStrong: string;
  fill: string;
  primary: string;
  onPrimary: string;
  primaryTint: string;
  success: string;
  warning: string;
  danger: string;
  codeBg: string;
  chart: [string, string, string, string, string, string];
}

/** Yaren's palette from styles/yaren.css. Used when the computed tokens are unavailable (tests, SSR). */
const DEFAULTS: Record<VisualMode, Palette> = {
  light: {
    paper: "#F7F7F5",
    surface: "#FFFFFF",
    surface2: "#F3F3F0",
    ink: "#131316",
    ink2: "#4B4B55",
    ink3: "#8A8A93",
    line: "rgba(19,19,22,0.08)",
    lineStrong: "rgba(19,19,22,0.16)",
    fill: "rgba(19,19,22,0.05)",
    primary: "#2156F5",
    onPrimary: "#FFFFFF",
    primaryTint: "#E3EBFF",
    success: "#1E9E5E",
    warning: "#F2B100",
    danger: "#E5483F",
    codeBg: "#F3F3F0",
    chart: ["#2156F5", "#E5483F", "#1FAE6A", "#F2B100", "#8D5CF0", "#2FA8E8"],
  },
  dark: {
    paper: "#111113",
    surface: "#1C1C20",
    surface2: "#26262B",
    ink: "#F4F4F2",
    ink2: "#BDBDC6",
    ink3: "#7E7E88",
    line: "rgba(255,255,255,0.08)",
    lineStrong: "rgba(255,255,255,0.16)",
    fill: "rgba(255,255,255,0.06)",
    primary: "#4C7DFF",
    onPrimary: "#FFFFFF",
    primaryTint: "#1A2440",
    success: "#3CCB82",
    warning: "#F2B100",
    danger: "#FF6B62",
    codeBg: "#141417",
    chart: ["#4C7DFF", "#FF6B62", "#3CCB82", "#F2B100", "#A07BF5", "#4DB8F0"],
  },
};

function paletteVars(p: Palette): Record<string, string> {
  return {
    "--bg": p.surface,
    "--surface": p.surface,
    "--surface-2": p.surface2,
    "--ink": p.ink,
    "--ink-2": p.ink2,
    "--ink-3": p.ink3,
    "--border": p.line,
    "--border-strong": p.lineStrong,
    "--fill": p.fill,
    "--primary": p.primary,
    "--primary-foreground": p.onPrimary,
    "--primary-tint": p.primaryTint,
    "--success": p.success,
    "--warning": p.warning,
    "--danger": p.danger,
    "--radius": "14px",
    "--radius-sm": "10px",
    "--radius-lg": "20px",
    "--font-sans": FONT_SANS,
    "--font-mono": FONT_MONO,
    // Aliases so markup written for common widget token names renders the same here.
    "--background": p.surface,
    "--foreground": p.ink,
    "--card": p.surface,
    "--card-foreground": p.ink,
    "--popover": p.surface,
    "--secondary": p.surface2,
    "--muted": p.surface2,
    "--muted-foreground": p.ink2,
    "--accent": p.primaryTint,
    "--accent-foreground": p.primary,
    "--ring": p.primary,
    "--destructive": p.danger,
    "--info": p.primary,
    "--code-background": p.codeBg,
    "--code-foreground": p.ink,
    "--surface-0": p.surface,
    "--surface-1": p.surface2,
    "--text-primary": p.ink,
    "--text-secondary": p.ink2,
    "--text-muted": p.ink3,
    "--color-background-primary": p.surface,
    "--color-background-secondary": p.surface2,
    "--color-text-primary": p.ink,
    "--color-text-secondary": p.ink2,
    "--color-border-tertiary": p.line,
    "--chart-1": p.chart[0],
    "--chart-2": p.chart[1],
    "--chart-3": p.chart[2],
    "--chart-4": p.chart[3],
    "--chart-5": p.chart[4],
    "--chart-6": p.chart[5],
  };
}

/** Light/dark defaults straight from Yaren's palette. */
export function defaultVisualTheme(mode: VisualMode): VisualThemeSnapshot {
  return { mode, vars: paletteVars(DEFAULTS[mode]) };
}

function currentMode(): VisualMode {
  if (typeof document === "undefined") return "light";
  const attr = document.documentElement.dataset.theme;
  if (attr === "dark") return "dark";
  if (attr === "light") return "light";
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Reads the live Yaren theme (data-theme + computed --color-* tokens), falling back to the palette defaults. */
export function extractYarenThemeSnapshot(): VisualThemeSnapshot {
  const mode = currentMode();
  const base = DEFAULTS[mode];
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return defaultVisualTheme(mode);
  const cs = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  const p: Palette = {
    ...base,
    paper: read("--color-paper", base.paper),
    surface: read("--color-surface", base.surface),
    ink: read("--color-ink", base.ink),
    ink2: read("--color-ink-2", base.ink2),
    ink3: read("--color-ink-3", base.ink3),
    line: read("--color-line", base.line),
    fill: read("--color-fill", base.fill),
    primary: read("--color-primary", base.primary),
    onPrimary: read("--color-on-primary", base.onPrimary),
    primaryTint: read("--color-bot-lale-tint", base.primaryTint),
    success: read("--color-success", base.success),
    danger: read("--color-danger", base.danger),
  };
  return { mode, vars: paletteVars(p) };
}

export function sameVisualTheme(a: VisualThemeSnapshot, b: VisualThemeSnapshot): boolean {
  if (a.mode !== b.mode) return false;
  const ka = Object.keys(a.vars);
  if (ka.length !== Object.keys(b.vars).length) return false;
  return ka.every((k) => a.vars[k] === b.vars[k]);
}

const VAR_NAME = /^--[a-z0-9-]+$/;

/** Custom-property name or null: only `--lowercase-kebab`. */
export function sanitizeCssVarName(k: string): string | null {
  return VAR_NAME.test(k) ? k : null;
}

/** Strips characters that could close the declaration, the rule or the <style> element. */
export function sanitizeCssVarValue(v: string): string {
  return String(v).replace(/[;{}<>\u0000-\u001f\u007f]/g, "").trim();
}

function themeCss(theme: VisualThemeSnapshot): string {
  let css = `:root{color-scheme:${theme.mode === "dark" ? "dark" : "light"};`;
  for (const [k, v] of Object.entries(theme.vars)) {
    const name = sanitizeCssVarName(k);
    if (name) css += `${name}:${sanitizeCssVarValue(v)};`;
  }
  return css + "}";
}

// ---------- base stylesheet ----------

type Ramp = { bg: string; border: string; title: string; sub: string };
/** 9 colour ramps (fill / stroke / title / subtitle) for diagrams, light then dark. */
const RAMPS: Record<string, { light: Ramp; dark: Ramp }> = {
  teal: {
    light: { bg: "#E1F5EE", border: "#5DCAA5", title: "#085041", sub: "#0F6E56" },
    dark: { bg: "#0B3B30", border: "#1D9E75", title: "#9FE1CB", sub: "#5DCAA5" },
  },
  coral: {
    light: { bg: "#FAECE7", border: "#F0997B", title: "#712B13", sub: "#993C1D" },
    dark: { bg: "#4A1F10", border: "#D85A30", title: "#F5C4B3", sub: "#F0997B" },
  },
  purple: {
    light: { bg: "#EEEDFE", border: "#AFA9EC", title: "#3C3489", sub: "#534AB7" },
    dark: { bg: "#2A2560", border: "#7F77DD", title: "#CECBF6", sub: "#AFA9EC" },
  },
  blue: {
    light: { bg: "#E6F1FB", border: "#85B7EB", title: "#0C447C", sub: "#185FA5" },
    dark: { bg: "#0D3156", border: "#378ADD", title: "#B5D4F4", sub: "#85B7EB" },
  },
  green: {
    light: { bg: "#EAF3DE", border: "#97C459", title: "#27500A", sub: "#3B6D11" },
    dark: { bg: "#1E3A09", border: "#639922", title: "#C0DD97", sub: "#97C459" },
  },
  amber: {
    light: { bg: "#FAEEDA", border: "#EF9F27", title: "#633806", sub: "#854F0B" },
    dark: { bg: "#462905", border: "#BA7517", title: "#FAC775", sub: "#EF9F27" },
  },
  red: {
    light: { bg: "#FCEBEB", border: "#F09595", title: "#791F1F", sub: "#A32D2D" },
    dark: { bg: "#521616", border: "#E24B4A", title: "#F7C1C1", sub: "#F09595" },
  },
  pink: {
    light: { bg: "#FBEAF0", border: "#ED93B1", title: "#72243E", sub: "#993556" },
    dark: { bg: "#4E1A2C", border: "#D4537E", title: "#F4C0D1", sub: "#ED93B1" },
  },
  gray: {
    light: { bg: "#F1EFE8", border: "#B4B2A9", title: "#444441", sub: "#5F5E5A" },
    dark: { bg: "#2E2E2C", border: "#888780", title: "#D3D1C7", sub: "#B4B2A9" },
  },
};

const RAMP_SEL = Object.keys(RAMPS)
  .map((r) => `.c-${r}`)
  .join(",");

function rampCss(): string {
  let css = "";
  for (const [name, r] of Object.entries(RAMPS)) {
    for (const mode of ["light", "dark"] as const) {
      const v = r[mode];
      // Plain [data-mode] selectors instead of light-dark(): works in SVG presentation on every WebKit.
      css += `[data-mode="${mode}"] .c-${name}{--ramp-bg:${v.bg};--ramp-border:${v.border};--ramp-title:${v.title};--ramp-sub:${v.sub}}\n`;
    }
  }
  const shapes = "rect,circle,ellipse,polygon,path.box";
  css += `:is(${RAMP_SEL}){background:var(--ramp-bg);border-color:var(--ramp-border);color:var(--ramp-title)}\n`;
  css += `:is(${RAMP_SEL}) :is(${shapes}),:is(${shapes}):is(${RAMP_SEL}){fill:var(--ramp-bg);stroke:var(--ramp-border);stroke-width:1}\n`;
  css += `:is(${RAMP_SEL}) :is(.th,.t),:is(.th,.t):is(${RAMP_SEL}){fill:var(--ramp-title)}\n`;
  css += `:is(${RAMP_SEL}) .ts,.ts:is(${RAMP_SEL}){fill:var(--ramp-sub)}\n`;
  return css;
}

const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html,body{background:transparent;margin:0;padding:0;color:var(--ink);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;touch-action:manipulation;scrollbar-width:none}
html::-webkit-scrollbar,body::-webkit-scrollbar{display:none}
#yaren-visual-root{padding:4px 2px 6px;width:100%;overflow-x:auto}
h1,h2,h3,h4{margin:0 0 8px;line-height:1.25;font-weight:650;letter-spacing:-0.01em}
h1{font-size:20px}h2{font-size:17px}h3{font-size:15px}h4{font-size:14px}
p{margin:0 0 8px}p:last-child{margin-bottom:0}
a{color:var(--primary);text-underline-offset:2px}
svg{max-width:100%;height:auto;display:block;margin:0 auto}
svg text{font-family:var(--font-sans)}
svg .t{font-size:14px;fill:var(--ink)}
svg .th{font-size:14px;font-weight:600;fill:var(--ink)}
svg .ts{font-size:12px;fill:var(--ink-2)}
.box{rx:10px;ry:10px;stroke-width:1}
.node{cursor:pointer;outline:none;transition:filter 150ms ease,opacity 150ms ease,transform 150ms ease}
[data-mode="light"] .node:hover{filter:brightness(0.96)}
[data-mode="dark"] .node:hover{filter:brightness(1.12)}
.node:active{opacity:.85}
.node:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
svg .node:focus-visible :is(rect,circle,ellipse,polygon,path.box){stroke:var(--primary);stroke-width:2}
.arr{fill:none;stroke:var(--ink-3);stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.arr-head{fill:var(--ink-3);stroke:none}
.leader{fill:none;stroke:var(--ink-3);stroke-width:1;stroke-dasharray:4 4}
${rampCss()}
button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:7px 14px;border-radius:10px;border:1px solid var(--border-strong);background:var(--surface-2);color:var(--ink);font:inherit;font-size:13.5px;font-weight:500;line-height:1.2;cursor:pointer;text-decoration:none;-webkit-tap-highlight-color:transparent;transition:background-color 140ms ease,transform 120ms ease,border-color 140ms ease}
button:active,.btn:active{transform:scale(0.98)}
button:focus-visible,.btn:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
button:disabled{opacity:.5;cursor:default;transform:none}
.btn-primary{background:var(--primary);border-color:var(--primary);color:var(--primary-foreground)}
.prompt-btn::after{content:" \\2197";opacity:.6;font-size:.9em}
@media (hover:hover) and (pointer:fine){button:not(:disabled):hover,.btn:hover{border-color:var(--ink-3)}.btn-primary:hover{filter:brightness(1.06)}}
input[type="range"]{-webkit-appearance:none;appearance:none;width:100%;height:18px;background:transparent;accent-color:var(--primary);cursor:pointer}
input[type="range"]::-webkit-slider-runnable-track{height:4px;border-radius:2px;background:var(--border-strong)}
input[type="range"]::-moz-range-track{height:4px;border-radius:2px;background:var(--border-strong)}
input[type="range"]::-webkit-slider-thumb{-webkit-appearance:none;width:18px;height:18px;margin-top:-7px;border-radius:50%;background:var(--primary);border:2px solid var(--surface);box-shadow:0 1px 3px rgba(0,0,0,.25)}
input[type="range"]::-moz-range-thumb{width:18px;height:18px;border-radius:50%;background:var(--primary);border:2px solid var(--surface)}
input[type="text"],input[type="number"],input:not([type]),select,textarea{min-height:36px;padding:7px 10px;border-radius:10px;border:1px solid var(--border-strong);background:var(--surface-2);color:var(--ink);font:inherit;font-size:14px}
label{font-size:13px;color:var(--ink-2)}
.label{font-size:11px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-3);margin-bottom:8px}
.panel{padding:14px;border-radius:var(--radius);border:1px solid var(--border);background:var(--surface)}
.preview-box{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;min-height:96px;padding:16px;border-radius:var(--radius-sm);background:var(--surface-2);border:1px dashed var(--border-strong);text-align:center}
pre,.code-box{margin:0;padding:10px 12px;border-radius:var(--radius-sm);background:var(--code-background);color:var(--code-foreground);border:1px solid var(--border);font-family:var(--font-mono);font-size:12.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word;overflow-x:auto}
code{font-family:var(--font-mono);font-size:.92em}
:not(pre)>code{padding:1px 5px;border-radius:6px;background:var(--code-background)}
.metric{display:flex;flex-direction:column;gap:2px}
.metric .label,.metric-label{font-size:12px;color:var(--ink-2);text-transform:none;letter-spacing:0;font-weight:500;margin:0}
.metric .value,.metric-value{font-size:24px;font-weight:650;font-variant-numeric:tabular-nums;letter-spacing:-0.01em}
.grid-2,.grid-3{display:grid;gap:12px}
.grid-2{grid-template-columns:repeat(2,minmax(0,1fr))}
.grid-3{grid-template-columns:repeat(3,minmax(0,1fr))}
@media (max-width:440px){.grid-2,.grid-3{grid-template-columns:minmax(0,1fr)}}
.stack{display:flex;flex-direction:column;gap:12px}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.pill,.badge{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 10px;border-radius:999px;background:var(--fill);color:var(--ink-2);font-size:12px;font-weight:600}
.muted{color:var(--ink-2)}
@media (prefers-reduced-motion:reduce){*{transition-duration:0ms!important;animation-duration:0ms!important}}
`;

// ---------- guest runtime ----------

/** Script that runs inside the iframe before the visual's markup, so inline onclick="sendPrompt(…)" works. */
function guestRuntime(themeJson: string, containScroll: boolean): string {
  return String.raw`(function(){
"use strict";
var INITIAL = ${themeJson};
var CONTAIN = ${containScroll ? "true" : "false"};
var host = window.parent;
var seq = 0;
var pending = {};
function post(msg){ try { host.postMessage(msg, "*"); } catch (e) {} }
function request(method, params){
  return new Promise(function(resolve){
    var id = "y" + (++seq) + "-" + Date.now().toString(36);
    var timer = setTimeout(function(){ delete pending[id]; resolve({ status: "timeout" }); }, 5000);
    pending[id] = function(result){ clearTimeout(timer); resolve(result); };
    post({ jsonrpc: "2.0", id: id, method: method, params: params });
  });
}
window.sendPrompt = function(text){
  if (typeof text !== "string") return Promise.resolve({ status: "invalid" });
  var t = text.trim();
  if (!t || t.length > 500) return Promise.resolve({ status: "invalid" });
  if (navigator.userActivation && !navigator.userActivation.isActive) return Promise.resolve({ status: "blocked" });
  return request("ui/message", { role: "user", content: [{ type: "text", text: t }] });
};
window.openLink = function(url){
  if (typeof url !== "string" || !url) return Promise.resolve({ status: "invalid" });
  var abs = url;
  try { abs = new URL(url, document.baseURI).href; } catch (e) {}
  return request("ui/open-link", { url: abs });
};
window.addEventListener("click", function(e){
  if (e.defaultPrevented) return;
  var el = e.target;
  var a = el && el.closest ? el.closest("a[href]") : null;
  if (!a) return;
  var href = a.getAttribute("href") || a.getAttribute("xlink:href") || "";
  if (!href || href.charAt(0) === "#") return;
  e.preventDefault();
  window.openLink(href);
});
var ACTIVATE = '[role="button"],.node[onclick]';
window.addEventListener("keydown", function(e){
  var t = e.target;
  if ((e.key === "Enter" || e.key === " ") && t && t.matches && t.matches(ACTIVATE) && !t.matches("button,a,input,select,textarea")) {
    e.preventDefault();
    if (typeof t.click === "function") t.click();
    else t.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    return;
  }
  if (e.key === "Escape" && !e.defaultPrevented) post({ jsonrpc: "2.0", method: "yaren/keydown", params: { key: "Escape" } });
});
function applyTheme(p){
  if (!p || typeof p !== "object") return;
  var mode = p.theme === "dark" ? "dark" : "light";
  var vars = (p.styles && p.styles.variables) || {};
  var css = ":root{color-scheme:" + mode + ";";
  for (var k in vars) {
    if (!Object.prototype.hasOwnProperty.call(vars, k) || !/^--[a-z0-9-]+$/.test(k)) continue;
    css += k + ":" + String(vars[k]).replace(/[;{}<>\u0000-\u001f\u007f]/g, "").trim() + ";";
  }
  css += "}";
  document.documentElement.setAttribute("data-mode", mode);
  var st = document.getElementById("yaren-theme");
  if (st) st.textContent = css;
  try { window.dispatchEvent(new CustomEvent("yaren:theme", { detail: { mode: mode } })); } catch (e) {}
}
window.yarenTheme = function(){ return document.documentElement.getAttribute("data-mode") || INITIAL.mode; };
window.addEventListener("message", function(e){
  if (e.source !== host) return;
  var d = e.data;
  if (!d || typeof d !== "object" || d.jsonrpc !== "2.0") return;
  if (!d.method && d.id != null && Object.prototype.hasOwnProperty.call(pending, d.id)) {
    var cb = pending[d.id];
    delete pending[d.id];
    cb(d.result || d.error || {});
    return;
  }
  if (d.method === "ui/notifications/host-context-changed") applyTheme(d.params);
});
if (CONTAIN) {
  Element.prototype.scrollIntoView = function(){
    try {
      var r = this.getBoundingClientRect();
      for (var p = this.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        if (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1) {
          var pr = p.getBoundingClientRect();
          p.scrollTop += r.top - pr.top;
          p.scrollLeft += r.left - pr.left;
          return;
        }
      }
    } catch (e) {}
  };
}
function report(message){
  var m = String(message || "Fehler");
  if (/^ResizeObserver loop/i.test(m)) return;
  post({ jsonrpc: "2.0", method: "yaren/error", params: { message: m.slice(0, 300) } });
}
window.addEventListener("error", function(e){ report(e && e.message); });
window.addEventListener("unhandledrejection", function(e){ var r = e && e.reason; report(r && r.message ? r.message : r); });
var lastH = -1;
var raf = 0;
function measure(){
  raf = 0;
  var root = document.getElementById("yaren-visual-root");
  var h = root ? Math.ceil(root.getBoundingClientRect().height) : 0;
  if (!h && document.body) h = Math.ceil(document.body.scrollHeight);
  if (Math.abs(h - lastH) >= 1) {
    lastH = h;
    post({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: h } });
  }
}
function schedule(){ if (!raf) raf = requestAnimationFrame(measure); }
function init(){
  var root = document.getElementById("yaren-visual-root");
  var nodes = document.querySelectorAll(".node[onclick]");
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (!n.hasAttribute("tabindex")) n.setAttribute("tabindex", "0");
    if (!n.hasAttribute("role")) n.setAttribute("role", "button");
  }
  if (typeof ResizeObserver === "function") {
    var ro = new ResizeObserver(schedule);
    if (root) ro.observe(root);
    if (document.body) ro.observe(document.body);
  }
  if (typeof MutationObserver === "function" && root) {
    new MutationObserver(schedule).observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule, function(){});
  schedule();
}
window.addEventListener("load", schedule);
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
})();`;
}

/** Strict CSP for the iframe. No remote images/fonts/XHR to prevent data exfiltration; frame-ancestors is omitted in <meta>. */
export const VISUAL_CSP =
  "default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://esm.sh https://unpkg.com; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";

function head(theme: VisualThemeSnapshot, lang: string): string {
  const mode = theme.mode === "dark" ? "dark" : "light";
  return (
    `<!doctype html><html lang="${lang}" data-mode="${mode}"><head>` +
    `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta http-equiv="Content-Security-Policy" content="${VISUAL_CSP}">` +
    `<style id="yaren-theme">${themeCss(theme)}</style>` +
    `<style id="yaren-visual-base">${BASE_CSS}</style>`
  );
}

/** JSON that can sit inside a <script> without closing it. */
function scriptSafeJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** Complete document for <iframe sandbox="allow-scripts allow-forms" srcDoc=…>. */
export function buildVisualSrcDoc(html: string, theme: VisualThemeSnapshot, opts?: { containScroll?: boolean }): string {
  return (
    head(theme, "de") +
    `</head><body>` +
    `<script>${guestRuntime(scriptSafeJson(theme), opts?.containScroll === true)}</script>` +
    `<div id="yaren-visual-root">${html}</div>` +
    `</body></html>`
  );
}

// ---------- messages from the guest ----------

export type VisualRpcId = string | number;

export type VisualMessage =
  | { kind: "size"; height: number }
  | { kind: "prompt"; id: VisualRpcId | null; text: string }
  | { kind: "open-link"; id: VisualRpcId | null; url: string }
  | { kind: "keydown"; key: string }
  | { kind: "error"; message: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function rpcId(v: unknown): VisualRpcId | null {
  return typeof v === "string" || (typeof v === "number" && Number.isFinite(v)) ? v : null;
}

/** Parses one postMessage payload from a visual iframe. Anything unexpected is null. */
export function parseVisualMessage(data: unknown): VisualMessage | null {
  if (!isRecord(data) || data.jsonrpc !== "2.0" || typeof data.method !== "string") return null;
  const params = isRecord(data.params) ? data.params : null;
  switch (data.method) {
    case "ui/notifications/size-changed": {
      const h = params?.height;
      return typeof h === "number" && Number.isFinite(h) && h >= 0 ? { kind: "size", height: h } : null;
    }
    case "ui/message": {
      const content = params?.content;
      if (!Array.isArray(content)) return null;
      const text = content
        .filter((c): c is { type: "text"; text: string } => isRecord(c) && c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
        .join("\n")
        .trim();
      if (!text || text.length > 500) return null;
      return { kind: "prompt", id: rpcId(data.id), text };
    }
    case "ui/open-link": {
      const url = params?.url;
      return typeof url === "string" && url ? { kind: "open-link", id: rpcId(data.id), url } : null;
    }
    case "yaren/keydown": {
      const key = params?.key;
      return typeof key === "string" ? { kind: "keydown", key } : null;
    }
    case "yaren/error": {
      const m = params?.message;
      return { kind: "error", message: typeof m === "string" && m ? m.slice(0, 300) : "Unbekannter Fehler" };
    }
    default:
      return null;
  }
}

/** Only web and mail links leave the sandbox. */
export function isSafeExternalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" || u.protocol === "mailto:";
  } catch {
    return false;
  }
}

export const VISUAL_MIN_HEIGHT = 80;
export const VISUAL_MAX_HEIGHT = 2400;

export function clampVisualHeight(h: number, max: number = VISUAL_MAX_HEIGHT): number {
  if (!Number.isFinite(h)) return VISUAL_MIN_HEIGHT;
  return Math.min(Math.max(Math.ceil(h), VISUAL_MIN_HEIGHT), Math.max(max, VISUAL_MIN_HEIGHT));
}

// ---------- height cache (LRU) ----------

const HEIGHT_CACHE_CAP = 200;
const heights = new Map<string, number>();

/** Last measured height for a visual, so a remount (scrolling back, reopening the chat) doesn't jump. */
export function getCachedVisualHeight(id: string): number | undefined {
  const h = heights.get(id);
  if (h === undefined) return undefined;
  heights.delete(id);
  heights.set(id, h);
  return h;
}

export function setCachedVisualHeight(id: string, height: number): void {
  heights.delete(id);
  heights.set(id, height);
  while (heights.size > HEIGHT_CACHE_CAP) {
    const oldest = heights.keys().next().value;
    if (oldest === undefined) break;
    heights.delete(oldest);
  }
}

export function clearVisualHeightCache(): void {
  heights.clear();
}

// ---------- download ----------

function slug(title: string): string {
  const s = title
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return s || "visualisierung";
}

const PURE_SVG = /^<svg[\s>][\s\S]*<\/svg>$/i;

/** Escapes bare ampersands that aren't valid XML entities so downloaded .svg files parse cleanly as XML. */
function escapeBareXmlAmps(svg: string): string {
  return svg.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;");
}

/** A file the user can keep: a standalone .svg for pure diagrams, otherwise a themed .html page. */
export function buildDownloadBlob(
  title: string,
  html: string,
  theme: VisualThemeSnapshot,
): { filename: string; mime: string; content: string } {
  const name = slug(title);
  const trimmed = html.trim();
  if (PURE_SVG.test(trimmed) && !/<script[\s>]/i.test(trimmed) && (trimmed.match(/<svg[\s>]/gi) ?? []).length === 1) {
    const mode = theme.mode === "dark" ? "dark" : "light";
    const cssText = `${themeCss(theme)}${BASE_CSS.replace(/]]>/g, "")}`;
    let serialized: string | null = null;
    if (typeof DOMParser === "function" && typeof XMLSerializer === "function") {
      try {
        const parsed = new DOMParser().parseFromString(trimmed, "text/html");
        const svgEl = parsed.body.querySelector("svg");
        if (svgEl) {
          svgEl.setAttribute("xmlns", "http://www.w3.org/2000/svg");
          svgEl.setAttribute("data-mode", mode);
          const styleEl = parsed.createElementNS("http://www.w3.org/2000/svg", "style");
          styleEl.textContent = cssText;
          svgEl.insertBefore(styleEl, svgEl.firstChild);
          serialized = new XMLSerializer().serializeToString(svgEl);
        }
      } catch {
        serialized = null;
      }
    }
    if (!serialized) {
      let open = trimmed.slice(0, trimmed.indexOf(">") + 1);
      const rest = escapeBareXmlAmps(trimmed.slice(open.length));
      if (!/\sxmlns=/.test(open)) open = open.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
      open = open.replace(/\sdata-mode="[^"]*"/i, "").replace(/^<svg/i, `<svg data-mode="${mode}"`);
      const style = `<style><![CDATA[${cssText}]]></style>`;
      serialized = `${open}${style}${rest}`;
    }
    return {
      filename: `${name}.svg`,
      mime: "image/svg+xml",
      content: `<?xml version="1.0" encoding="UTF-8"?>\n${serialized}\n`,
    };
  }
  const standalone = String.raw`window.sendPrompt=function(){return Promise.resolve({status:"standalone"})};window.openLink=function(u){window.open(u,"_blank","noopener,noreferrer");return Promise.resolve({})};`;
  const doc =
    head(theme, "de") +
    `<title>${escapeHtml(title)}</title>` +
    `<style>body{background:var(--bg);padding:24px}#yaren-visual-root{max-width:1040px;margin:0 auto}</style>` +
    `</head><body><script>${standalone}</script><div id="yaren-visual-root">${html}</div></body></html>\n`;
  return { filename: `${name}.html`, mime: "text/html", content: doc };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
