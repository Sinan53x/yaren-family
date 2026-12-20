import { afterEach, describe, expect, it } from "vitest";
import {
  VISUAL_CSP,
  buildDownloadBlob,
  buildVisualSrcDoc,
  clampVisualHeight,
  clearVisualHeightCache,
  defaultVisualTheme,
  extractYarenThemeSnapshot,
  getCachedVisualHeight,
  isSafeExternalUrl,
  parseVisualMessage,
  sanitizeCssVarName,
  sanitizeCssVarValue,
  setCachedVisualHeight,
  type VisualThemeSnapshot,
} from "./visual-host";

const light = defaultVisualTheme("light");
const dark = defaultVisualTheme("dark");

function themeStyle(doc: string): string {
  const m = doc.match(/<style id="yaren-theme">([\s\S]*?)<\/style>/);
  expect(m).not.toBeNull();
  return m![1]!;
}

describe("theme snapshot", () => {
  it("falls back to Yaren's palette without a DOM", () => {
    const t = extractYarenThemeSnapshot();
    expect(t.mode).toBe("light");
    expect(t.vars["--ink"]).toBe("#131316");
    expect(t.vars["--primary"]).toBe("#2156F5");
  });

  it("carries Yaren tokens plus Claude/T3 aliases in both modes", () => {
    for (const t of [light, dark]) {
      for (const k of ["--bg", "--surface-2", "--border-strong", "--primary-tint", "--font-sans", "--font-mono", "--radius-lg"]) {
        expect(t.vars[k], k).toBeTruthy();
      }
      for (const k of ["--background", "--muted-foreground", "--code-background", "--color-text-primary", "--chart-1", "--chart-6"]) {
        expect(t.vars[k], k).toBeTruthy();
      }
    }
    expect(dark.vars["--ink"]).toBe("#F4F4F2");
    expect(dark.vars["--foreground"]).toBe(dark.vars["--ink"]);
  });

  it("sanitizes variable names and values", () => {
    expect(sanitizeCssVarName("--ok-1")).toBe("--ok-1");
    expect(sanitizeCssVarName("--Bad")).toBeNull();
    expect(sanitizeCssVarName("color")).toBeNull();
    expect(sanitizeCssVarName("--x;}body{")).toBeNull();
    expect(sanitizeCssVarValue("red;}</style><script>x</script>")).toBe("red/stylescriptx/script");
    expect(sanitizeCssVarValue("a\u0000b\nc")).toBe("abc");
  });
});

describe("buildVisualSrcDoc", () => {
  const doc = buildVisualSrcDoc('<svg viewBox="0 0 10 10"><rect class="box"/></svg>', dark, { containScroll: true });

  it("is a full document with the strict CSP and the theme mode", () => {
    expect(doc.startsWith("<!doctype html>")).toBe(true);
    expect(doc).toContain('<html lang="de" data-mode="dark">');
    expect(doc).toContain(`<meta http-equiv="Content-Security-Policy" content="${VISUAL_CSP}">`);
    expect(VISUAL_CSP).toContain("default-src 'none'");
    expect(VISUAL_CSP).toContain("connect-src 'none'");
    expect(VISUAL_CSP).toContain("img-src data: blob:;");
    expect(VISUAL_CSP).not.toContain("fonts.googleapis.com");
    expect(VISUAL_CSP).not.toContain("fonts.gstatic.com");
    expect(VISUAL_CSP).not.toContain("frame-ancestors");
    expect(themeStyle(doc)).toContain("color-scheme:dark");
    expect(themeStyle(doc)).toContain("--ink:#F4F4F2;");
  });

  it("puts the runtime before the visual root", () => {
    const runtime = doc.indexOf("window.sendPrompt");
    const root = doc.indexOf('<div id="yaren-visual-root">');
    expect(runtime).toBeGreaterThan(0);
    expect(root).toBeGreaterThan(runtime);
    for (const s of ["window.openLink", "ResizeObserver", "ResizeObserver loop", "ui/notifications/size-changed", "userActivation", "host-context-changed", "scrollIntoView"]) {
      expect(doc, s).toContain(s);
    }
    expect(doc).toContain('<rect class="box"/></svg></div></body></html>');
  });

  it("ships a guest runtime that parses as JavaScript", () => {
    const js = doc.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(js).toBeTruthy();
    expect(() => new Function(js!)).not.toThrow();
  });

  it("only patches scrollIntoView when asked", () => {
    expect(buildVisualSrcDoc("<p>x</p>", light)).toContain("var CONTAIN = false;");
    expect(doc).toContain("var CONTAIN = true;");
  });

  it("cannot be broken out of by hostile theme values", () => {
    const evil: VisualThemeSnapshot = {
      mode: "light",
      vars: { "--ink": "red;}</style><script>alert(1)</script>", "--x;}*{": "blue", "--ok": "</script><b>" },
    };
    const d = buildVisualSrcDoc("<p>hi</p>", evil);
    const style = themeStyle(d);
    expect(style).not.toContain("<");
    expect(style).not.toContain("--x");
    expect(style).toContain("--ink:red/stylescriptalert(1)/script;");
    // The serialized snapshot inside the runtime script is escaped too: only our own <script> tags remain.
    expect(d.match(/<script>/g)).toHaveLength(1);
    expect(d.match(/<\/script>/g)).toHaveLength(1);
    expect(d).toContain("\\u003c/script>");
  });
});

describe("parseVisualMessage", () => {
  it("parses size changes", () => {
    expect(parseVisualMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 312 } })).toEqual({
      kind: "size",
      height: 312,
    });
    expect(parseVisualMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: "312" } })).toBeNull();
    expect(parseVisualMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: NaN } })).toBeNull();
    expect(parseVisualMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: -4 } })).toBeNull();
  });

  it("parses prompts and enforces the 1–500 char limit", () => {
    const msg = (text: unknown, id: unknown = 7) => ({
      jsonrpc: "2.0",
      id,
      method: "ui/message",
      params: { role: "user", content: [{ type: "text", text }] },
    });
    expect(parseVisualMessage(msg("  Wie funktioniert das Herz?  "))).toEqual({ kind: "prompt", id: 7, text: "Wie funktioniert das Herz?" });
    expect(parseVisualMessage(msg("x", "abc"))).toEqual({ kind: "prompt", id: "abc", text: "x" });
    expect(parseVisualMessage(msg("x", { evil: 1 }))).toEqual({ kind: "prompt", id: null, text: "x" });
    expect(parseVisualMessage(msg("   "))).toBeNull();
    expect(parseVisualMessage(msg("a".repeat(501)))).toBeNull();
    expect(parseVisualMessage(msg(42))).toBeNull();
    expect(parseVisualMessage({ jsonrpc: "2.0", id: 1, method: "ui/message", params: { content: "hi" } })).toBeNull();
  });

  it("parses open-link, keydown and error", () => {
    expect(parseVisualMessage({ jsonrpc: "2.0", id: 3, method: "ui/open-link", params: { url: "https://example.org" } })).toEqual({
      kind: "open-link",
      id: 3,
      url: "https://example.org",
    });
    expect(parseVisualMessage({ jsonrpc: "2.0", method: "ui/open-link", params: {} })).toBeNull();
    expect(parseVisualMessage({ jsonrpc: "2.0", method: "yaren/keydown", params: { key: "Escape" } })).toEqual({ kind: "keydown", key: "Escape" });
    expect(parseVisualMessage({ jsonrpc: "2.0", method: "yaren/error", params: { message: "boom" } })).toEqual({ kind: "error", message: "boom" });
    expect(parseVisualMessage({ jsonrpc: "2.0", method: "yaren/error" })).toEqual({ kind: "error", message: "Unbekannter Fehler" });
  });

  it("rejects malformed payloads", () => {
    for (const bad of [null, undefined, "x", 1, [], {}, { method: "ui/message" }, { jsonrpc: "1.0", method: "yaren/error" }, { jsonrpc: "2.0", method: "nope" }]) {
      expect(parseVisualMessage(bad)).toBeNull();
    }
  });
});

describe("isSafeExternalUrl", () => {
  it("allows web and mail links only", () => {
    expect(isSafeExternalUrl("https://example.org/a?b=1")).toBe(true);
    expect(isSafeExternalUrl("http://example.org")).toBe(true);
    expect(isSafeExternalUrl("mailto:hallo@example.org")).toBe(true);
    for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd", "/relative", "about:blank", "blob:https://x/1", ""]) {
      expect(isSafeExternalUrl(bad), bad).toBe(false);
    }
  });
});

describe("clampVisualHeight", () => {
  it("clamps into [80, max]", () => {
    expect(clampVisualHeight(10)).toBe(80);
    expect(clampVisualHeight(300.2)).toBe(301);
    expect(clampVisualHeight(99999)).toBe(2400);
    expect(clampVisualHeight(900, 600)).toBe(600);
    expect(clampVisualHeight(NaN)).toBe(80);
    expect(clampVisualHeight(Infinity)).toBe(80);
  });
});

describe("height cache", () => {
  afterEach(() => clearVisualHeightCache());

  it("stores, overwrites and clears", () => {
    expect(getCachedVisualHeight("a")).toBeUndefined();
    setCachedVisualHeight("a", 200);
    setCachedVisualHeight("a", 240);
    expect(getCachedVisualHeight("a")).toBe(240);
    clearVisualHeightCache();
    expect(getCachedVisualHeight("a")).toBeUndefined();
  });

  it("evicts the least recently used entry past 200", () => {
    for (let i = 0; i < 200; i++) setCachedVisualHeight(`v${i}`, i + 100);
    expect(getCachedVisualHeight("v0")).toBe(100); // promotes v0 to most recent
    setCachedVisualHeight("v200", 999);
    expect(getCachedVisualHeight("v0")).toBe(100);
    expect(getCachedVisualHeight("v1")).toBeUndefined();
    expect(getCachedVisualHeight("v2")).toBe(102);
    expect(getCachedVisualHeight("v200")).toBe(999);
  });
});

describe("buildDownloadBlob", () => {
  it("turns a pure SVG into a standalone themed .svg with valid XML entities", () => {
    const f = buildDownloadBlob("Sauerstoff im Körper", '  <svg viewBox="0 0 10 10"><g class="c-teal"><rect class="box"/><text>Herz & Adern</text></g></svg>\n', dark);
    expect(f.filename).toBe("sauerstoff-im-koerper.svg");
    expect(f.mime).toBe("image/svg+xml");
    expect(f.content).toMatch(/^<\?xml/);
    expect(f.content).toContain('<svg data-mode="dark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">');
    expect(f.content).toContain("<![CDATA[");
    expect(f.content).toContain('[data-mode="dark"] .c-teal{');
    expect(f.content).toContain("Herz &amp; Adern");
    expect(f.content.trim().endsWith("</svg>")).toBe(true);
  });

  it("turns an HTML fragment into a standalone .html page", () => {
    const f = buildDownloadBlob("DOM <Spielwiese>", '<div class="panel"><button onclick="sendPrompt(\'x\')">Los</button></div>', light);
    expect(f.filename).toBe("dom-spielwiese.html");
    expect(f.mime).toBe("text/html");
    expect(f.content.startsWith("<!doctype html>")).toBe(true);
    expect(f.content).toContain("<title>DOM &lt;Spielwiese&gt;</title>");
    expect(f.content).toContain("window.sendPrompt=");
    expect(f.content).toContain('<div id="yaren-visual-root"><div class="panel">');
  });

  it("treats SVG with scripts or siblings as HTML", () => {
    expect(buildDownloadBlob("x", "<svg><script>1</script></svg>", light).mime).toBe("text/html");
    expect(buildDownloadBlob("x", "<svg></svg><p>hi</p><svg></svg>", light).mime).toBe("text/html");
    expect(buildDownloadBlob("", "<p>x</p>", light).filename).toBe("visualisierung.html");
  });
});
