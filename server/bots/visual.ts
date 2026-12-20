import type { VisualCard } from "../../shared/types";
import { randomBytes } from "node:crypto";
import type { BotTool } from "../features/types";

// In-chat visuals, modelled on the read_me → show_widget two-step: `visual_guide` loads the layout rules for the
// requested visual types, `show_visual` validates the markup and streams it as a VisualCard above the reply.

export const VISUAL_MODULES = ["diagram", "interactive", "chart", "comparison"] as const;
export type VisualModule = (typeof VISUAL_MODULES)[number];

export const VISUAL_GUIDE_MAX_CHARS = 10_000;
export const VISUAL_TITLE_MAX = 120;
export const VISUAL_HTML_MAX = 60_000;
export const VISUAL_HEIGHT_MIN = 120;
export const VISUAL_HEIGHT_MAX = 1600;

// ---- guide --------------------------------------------------------------------------------

const BASE_GUIDE = `# Visual rules (always)
Output ONE of:
- inline SVG: <svg width="100%" viewBox="0 0 W H" role="img"> … </svg> (phone-first: W=420 for vertical flows, W=480–560 for branching diagrams)
- a self-contained HTML fragment. No <!doctype>, <html>, <head> or <body>: the host wraps it.

Look: seamless and flat. Transparent outer background, no outer card border, no banner title, no walls of prose. Explanations belong in your chat reply; keep the visual clean. All visible text in the user's language.

Size: width is fluid from 340px (phone) to 680px (desktop). Let content set the height. Never use viewport units (vh, svh, lvh, dvh, vb, vmax), never height:100% on html/body, never position:fixed. Such markup is rejected.

Order: a compact <style> first, then semantic HTML/SVG, then <script> last. Vanilla JS only.

Theme tokens (adapt to light and dark automatically; always use them instead of hard-coded colours):
--bg --surface --surface-2 --ink --ink-2 --ink-3 --border --border-strong --fill
--primary --primary-tint --success --warning --danger
--radius --radius-sm --font-sans --font-mono --chart-1 … --chart-6

Follow-ups: window.sendPrompt(text) sends a question straight into the chat. Make boxes and buttons ask short, natural follow-up questions in the user's language, e.g. onclick="sendPrompt('Wie gelangt Sauerstoff in den Lungenbläschen ins Blut?')".
- clickable SVG group: <g class="node" role="button" tabindex="0" onclick="sendPrompt('…')">
- HTML button: <button class="prompt-btn" onclick="sendPrompt('…')">…</button>
Links: window.openLink(url) or <a href="https://…">.`;

const DIAGRAM_GUIDE = `# Diagram (SVG)
Colour ramps (light/dark aware via light-dark()): c-teal c-coral c-purple c-blue c-green c-amber c-red c-pink c-gray. Put the class on a <g> or shape; children .box/.t/.th/.ts pick up its fill and ink. Use at most 2–3 ramps per diagram; colour encodes category or stage, nothing else.

Built-in SVG classes:
- .box  rounded rect (rx is set)        - .node  clickable <g>, hover/active feedback
- .th   14px title (500)                - .t     14px label
- .ts   12px secondary line (≤ 6 words) - .arr   connector line/path, use marker-end="url(#arrow)"
- .leader  dashed connector

Arrow marker (put once in <defs>):
<marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M2 1L8 5L2 9" fill="none" stroke="context-stroke" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker>

Layout (phone-first — Yaren is used heavily on phones ~360px wide as well as desktop):
- For step-by-step processes or sequences, prefer a VERTICAL single-column flow with viewBox="0 0 420 H" and style="max-width:440px;margin:0 auto" so every box is large, legible, and easy to tap on a phone.
- For branching/architecture diagrams, keep viewBox="0 0 480 H" (at most 3 columns) so text stays crisp at 340px width.
- Keep ≥ 16px horizontal padding, size boxes so text never clips (≈ 8px per char at 14px, height ≥ 52px for comfortable touch targets), arrows start and end at box edges and never cross a box. Use text-anchor="middle" with dominant-baseline="central" for centred labels.

Make process, architecture and concept boxes clickable:
<g class="node c-teal" role="button" tabindex="0" onclick="sendPrompt('Was passiert im Schritt Filtern?')">
  <rect class="box" x="24" y="24" width="372" height="58"/>
  <text class="th" x="210" y="45" text-anchor="middle" dominant-baseline="central">Filtern</text>
  <text class="ts" x="210" y="65" text-anchor="middle" dominant-baseline="central">Grobe Teile raus</text>
</g>`;

const INTERACTIVE_GUIDE = `# Interactive widget
Micro-widgets: playgrounds, calculators, steppers, sliders, live DOM or code demos (e.g. editable HTML+JS with a preview box, action buttons and a panel showing the executed code).

The host pre-styles native <button>, <input type="range">, <input type="text">, <select> and these classes:
.panel (soft surface block) .preview-box (live output area) .code-box (monospace code panel)
.btn .btn-primary .pill .grid-2 .grid-3 .stack (vertical gap) .row (horizontal, wraps) .metric (big number + label)

Rules: self-contained vanilla JS, no CDN needed. Round displayed numbers sensibly (toFixed / Intl.NumberFormat with the user's locale). Stateful widgets get a reset button. Wire events with addEventListener in the final <script>; keep IDs unique and short.`;

const CHART_GUIDE = `# Chart
Prefer inline SVG for simple bar, line, donut or comparison charts: no network, instant, crisp in light/dark. Fill with var(--chart-1) … var(--chart-6), axes and grid with var(--border), labels with var(--ink-2). Label values directly instead of using a legend when possible.

For richer multi-series charts load Chart.js:
<script src="https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.umd.min.js"></script>
Put the canvas in a fixed-pixel wrapper: <div style="position:relative;height:260px"><canvas id="c"></canvas></div>
Read colours with const css = getComputedStyle(document.documentElement); css.getPropertyValue('--ink-2') etc. Set maintainAspectRatio:false and responsive:true.`;

const COMPARISON_GUIDE = `# Comparison
Responsive comparison cards with .grid-2 / .grid-3, timelines, pros/cons matrices and .metric cards. Everything collapses to one column below 440px (the grids do this already; custom grids need a @media (max-width: 440px) rule). One idea per card, a short heading, 2–4 bullet points; highlight the recommended option with var(--primary-tint) and a .pill.`;

const MODULE_GUIDES: Record<VisualModule, string> = {
  diagram: DIAGRAM_GUIDE,
  interactive: INTERACTIVE_GUIDE,
  chart: CHART_GUIDE,
  comparison: COMPARISON_GUIDE,
};

function isVisualModule(v: unknown): v is VisualModule {
  return typeof v === "string" && (VISUAL_MODULES as readonly string[]).includes(v);
}

/** The guide for the requested modules: base rules plus each module once, in canonical order. */
export function buildVisualGuide(modules: readonly VisualModule[]): { guide: string; modules: VisualModule[] } {
  const picked = VISUAL_MODULES.filter((m) => modules.includes(m));
  const guide = [BASE_GUIDE, ...picked.map((m) => MODULE_GUIDES[m])].join("\n\n");
  return { guide, modules: picked };
}

export const VISUAL_GUIDE_TOOL: BotTool = {
  label: "Gestaltungsregeln",
  def: {
    type: "function",
    function: {
      name: "visual_guide",
      description:
        "Lädt Layout-, Theme-, Farb-, SVG- und sendPrompt-Regeln für die gewünschten Visualisierungsarten. Rufe es still (ohne Ankündigung) VOR dem ersten show_visual in einer Antwort auf.",
      parameters: {
        type: "object",
        properties: {
          modules: {
            type: "array",
            items: { type: "string", enum: [...VISUAL_MODULES] },
            minItems: 1,
            maxItems: 4,
            description: "diagram = SVG-Diagramm, interactive = Mini-Widget/Rechner/Playground, chart = Diagramm mit Daten, comparison = Vergleich/Zeitleiste.",
          },
        },
        required: ["modules"],
      },
    },
  },
  async run(args) {
    const raw = Array.isArray(args.modules) ? args.modules : [];
    const modules = raw.filter(isVisualModule);
    if (!modules.length || modules.length !== raw.length) {
      return { result: { error: `modules muss 1–4 Werte aus ${VISUAL_MODULES.join(", ")} enthalten.` }, summary: "Ungültige Module" };
    }
    const built = buildVisualGuide(modules);
    return { result: built, summary: built.modules.join(", ") };
  },
};

// ---- show_visual validation ---------------------------------------------------------------

const TAG_RE = /<[a-z][\s\S]*?>/i;
const VIEWPORT_UNIT_RE = /(?:^|[\s:,;(+*/])[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[sdlg]?vh|vb|vmax)(?![a-z0-9_-])/i;
const POSITION_FIXED_RE = /(?:^|[;\s{])position\s*:\s*fixed(?![a-z0-9_-])/i;
const META_REFRESH_RE = /<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b/i;
const INERT_BLOCK_RE = /<(script|textarea|pre)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const STYLE_BLOCK_RE = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const STYLE_ATTR_RE = /\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi;
const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const CSS_RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
const FULL_HEIGHT_RE = /(?:^|[;\s{])(?:min-)?height\s*:\s*100%/i;

/** Removes <script>, <textarea> and <pre> bodies so sample code inside a playground isn't scanned as live markup. */
function stripInertBlocks(html: string): string {
  return html.replace(INERT_BLOCK_RE, "<$1></$1>");
}

/** CSS text of every <style> block and every style="" attribute, comments stripped. */
function cssChunks(html: string): { blocks: string[]; inline: string[] } {
  const live = stripInertBlocks(html);
  const blocks = [...live.matchAll(STYLE_BLOCK_RE)].map((m) => (m[1] ?? "").replace(CSS_COMMENT_RE, " "));
  const inline = [...live.matchAll(STYLE_ATTR_RE)].map((m) => (m[2] ?? m[3] ?? "").replace(CSS_COMMENT_RE, " "));
  return { blocks, inline };
}

function usesViewportHeight(css: string): boolean {
  return VIEWPORT_UNIT_RE.test(css);
}

function usesPositionFixed(css: string): boolean {
  return POSITION_FIXED_RE.test(css);
}

/** html/body rules (`html, body { height: 100% }`) that would collapse or loop the auto-height iframe. */
function fullHeightDocument(css: string): boolean {
  for (const rule of css.matchAll(CSS_RULE_RE)) {
    const selectors = (rule[1] ?? "").split(",").map((s) => s.trim().toLowerCase());
    const targetsRoot = selectors.some((s) => /^(?:html|body|:root)$/.test(s));
    if (targetsRoot && FULL_HEIGHT_RE.test(`;${rule[2] ?? ""}`)) return true;
  }
  return false;
}

const DOCUMENT_RE = /<!doctype\b|<html[\s>]|<head[\s>]|<body[\s>]/i;

/** Turns an accidental full document into a fragment: head styles/links/scripts plus the body's inner HTML. */
export function unwrapDocument(html: string): string {
  if (!DOCUMENT_RE.test(stripInertBlocks(html))) return html;
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head\s*>/i)?.[1] ?? "";
  const headParts = [
    ...head.matchAll(/<style\b[^>]*>[\s\S]*?<\/style\s*>|<link\b[^>]*>|<script\b[^>]*>[\s\S]*?<\/script\s*>/gi),
  ].map((m) => m[0]);
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)(?:<\/body\s*>|$)/i);
  let body: string;
  if (bodyMatch) body = bodyMatch[1] ?? "";
  else {
    body = html
      .replace(/<!doctype[^>]*>/gi, "")
      .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/i, "")
      .replace(/<\/?html\b[^>]*>/gi, "");
  }
  body = body.replace(/<\/html\s*>/gi, "");
  return [...headParts, body.trim()].filter(Boolean).join("\n").trim();
}

export type VisualValidation = { ok: true; html: string } | { ok: false; error: string };

/** Validates and normalises show_visual markup. Errors tell the model exactly how to fix and retry. */
export function validateVisualHtml(raw: string): VisualValidation {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "html ist leer. Übergib ein <svg …> oder ein HTML-Fragment." };
  if (trimmed.length > VISUAL_HTML_MAX) {
    return { ok: false, error: `html ist zu lang (${trimmed.length} Zeichen, höchstens ${VISUAL_HTML_MAX}). Vereinfache die Visualisierung.` };
  }
  const html = unwrapDocument(trimmed);
  if (!TAG_RE.test(html)) {
    return { ok: false, error: "html enthält kein HTML- oder SVG-Element. Übergib Markup wie <svg …>…</svg> oder <div>…</div>, keinen reinen Text." };
  }
  if (META_REFRESH_RE.test(stripInertBlocks(html))) {
    return {
      ok: false,
      error: "meta http-equiv=\"refresh\" ist in Visualisierungen nicht erlaubt. Entferne das Tag und rufe show_visual erneut auf.",
    };
  }
  const { blocks, inline } = cssChunks(html);
  if ([...blocks, ...inline].some(usesViewportHeight)) {
    return {
      ok: false,
      error:
        "Viewport-Einheiten (vh, svh, lvh, dvh, vb, vmax) sind nicht erlaubt: die Visualisierung wächst mit ihrem Inhalt. Ersetze sie durch feste Pixelhöhen (z. B. height: 260px) oder lass die Höhe weg, und rufe show_visual erneut auf.",
    };
  }
  if ([...blocks, ...inline].some(usesPositionFixed)) {
    return {
      ok: false,
      error: "position: fixed ist in Visualisierungen nicht erlaubt, weil es die automatische Höhe stört. Nutze position: relative/absolute oder normales Layout und rufe show_visual erneut auf.",
    };
  }
  if (blocks.some(fullHeightDocument)) {
    return {
      ok: false,
      error: "height: 100% auf html/body ist nicht erlaubt: die Höhe ergibt sich aus dem Inhalt. Entferne die Regel und rufe show_visual erneut auf.",
    };
  }
  return { ok: true, html };
}

/** Optional height hint clamped to [120, 1600]; anything non-finite is ignored. */
export function clampVisualHeight(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  if (!Number.isFinite(n)) return undefined;
  return Math.round(Math.min(VISUAL_HEIGHT_MAX, Math.max(VISUAL_HEIGHT_MIN, n)));
}

export const VISUAL_GUIDANCE =
  "Die Visualisierung wird direkt im Chat über deiner Antwort angezeigt. Wiederhole ihren Inhalt nicht im Text, sondern fasse in 1–2 kurzen Sätzen zusammen (und weise kurz darauf hin, falls Kästen oder Buttons anklickbar sind).";

export const SHOW_VISUAL_TOOL: BotTool = {
  label: "Visualisierung",
  def: {
    type: "function",
    function: {
      name: "show_visual",
      description:
        "Zeigt eine interaktive Visualisierung (SVG-Diagramm, interaktives Mini-Widget, Chart oder visueller Vergleich) direkt im Chat über deiner Antwort. Rufe vor dem ersten show_visual einer Antwort visual_guide auf. Mehrere Visualisierungen pro Antwort sind möglich. Halte deine Textantwort kurz (1–2 Sätze) und erwähne anklickbare Elemente, wenn du sendPrompt benutzt.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Kurzer Titel in der Sprache der Person (1–120 Zeichen)." },
          html: { type: "string", description: "Eigenständiges <svg …> oder HTML-Fragment, optional mit <style> und <script>." },
          caption: { type: "string", description: "Kurze Beschreibung in 3–8 Wörtern für den Verlauf." },
          height: { type: "number", description: "Vorgeschlagene Anfangshöhe in CSS-Pixeln (120–1600)." },
        },
        required: ["title", "html"],
      },
    },
  },
  async run(args, ctx) {
    const title = typeof args.title === "string" ? args.title.trim() : "";
    if (!title || title.length > VISUAL_TITLE_MAX) {
      return { result: { error: `title muss 1–${VISUAL_TITLE_MAX} Zeichen lang sein.` }, summary: "Ungültiger Titel" };
    }
    const checked = validateVisualHtml(typeof args.html === "string" ? args.html : "");
    if (!checked.ok) return { result: { error: checked.error }, summary: "Abgelehnt" };
    const caption = typeof args.caption === "string" ? args.caption.trim().slice(0, VISUAL_TITLE_MAX) : "";
    const height = clampVisualHeight(args.height);
    // Same shape as db.randomId; importing ../db here would close an import cycle through bots/tools.
    const id = randomBytes(12).toString("base64url");
    const card: VisualCard = {
      type: "visual",
      id,
      title,
      html: checked.html,
      ...(height ? { height } : {}),
      ...(caption ? { caption } : {}),
    };
    ctx.emitCard(card);
    return { result: { ok: true, id, title, guidance: VISUAL_GUIDANCE }, summary: caption || title };
  },
};

export const VISUAL_TOOLS: BotTool[] = [VISUAL_GUIDE_TOOL, SHOW_VISUAL_TOOL];
