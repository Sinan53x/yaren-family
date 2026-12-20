// Renders web/src/brand/app-icon.svg into web/public/icons/*.png via resvg.
// Run: npm run icons
import { Resvg } from "@resvg/resvg-js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const svgPath = join(root, "web/src/brand/app-icon.svg");
const outDir = join(root, "web/public/icons");

const svg = readFileSync(svgPath, "utf8");

// Everything inside <defs>…</defs>: gradients, clip paths, symbols, the icon groups.
const defs = svg.slice(svg.indexOf("<defs>") + "<defs>".length, svg.indexOf("</defs>"));

// Inner markup of <g id="icon-1">…</g> (the approved app icon, Nar on teal).
// Depth-counts nested <g> elements so the match is exact.
function groupInner(markup: string, id: string): string {
  const open = markup.indexOf(`<g id="${id}"`);
  if (open === -1) throw new Error(`icon group #${id} not found`);
  const start = markup.indexOf(">", open) + 1;
  const re = /<g[\s>]|<\/g>/g;
  re.lastIndex = start;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markup))) {
    depth += m[0] === "</g>" ? -1 : 1;
    if (depth === 0) return markup.slice(start, m.index);
  }
  throw new Error(`unclosed <g id="${id}">`);
}

const icon = groupInner(svg, "icon-1");

// resvg resolves <use href="#…"> and the gradients/clipPaths inside <defs>,
// so each output is a fresh document reusing the same defs block.
const doc = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180" width="180" height="180"><defs>${defs}</defs>${body}</svg>`;

const BG_RECT = '<rect width="180" height="180" fill="url(#g1-bg)"/>';
const GLOSS_RECT = '<rect width="180" height="180" fill="url(#gloss-top)"/>';
const FRAME_USE = /<use href="#sq-frame"[^>]*\/>/;

// Squircle-clipped icon for "any" purpose PNGs.
const squircle = `<g clip-path="url(#sq)">${icon}</g>`;

// Full-bleed square art, no clip: iOS applies its own rounding to the
// apple-touch-icon, and the background rect keeps every pixel opaque.
const fullBleed = icon;

// Maskable: full-bleed background with the art shrunk to ~80% so it sits
// inside Android's circular safe zone. The icon's own bg/gloss/frame are
// stripped from the scaled group and redrawn unscaled to avoid seams.
const maskableArt = icon
  .replace(BG_RECT, "")
  .replace(GLOSS_RECT, "")
  .replace(FRAME_USE, "");
const maskable =
  BG_RECT +
  `<g transform="translate(90 90) scale(0.8) translate(-90 -90)">${maskableArt}</g>` +
  GLOSS_RECT;

const targets: { file: string; body: string; size: number }[] = [
  { file: "icon-192.png", body: squircle, size: 192 },
  { file: "icon-512.png", body: squircle, size: 512 },
  { file: "maskable-512.png", body: maskable, size: 512 },
  { file: "apple-touch-icon-180.png", body: fullBleed, size: 180 },
  { file: "favicon-32.png", body: fullBleed, size: 32 },
];

mkdirSync(outDir, { recursive: true });
for (const { file, body, size } of targets) {
  const resvg = new Resvg(doc(body), {
    fitTo: { mode: "width", value: size },
    background: "rgba(0,0,0,0)",
  });
  writeFileSync(join(outDir, file), resvg.render().asPng());
  console.log(`wrote web/public/icons/${file} (${size}px)`);
}
