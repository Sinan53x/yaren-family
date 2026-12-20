import { useCallback, useEffect, useMemo, useRef, useState, type RefObject, type SVGProps } from "react";
import { createPortal } from "react-dom";
import type { VisualCard as VisualCardData } from "../../../shared/types";
import { tr } from "../i18n";
import { useCardActions } from "./context";
import { GlyphWarn, GlyphX } from "./glyphs";
import {
  buildDownloadBlob,
  buildVisualSrcDoc,
  clampVisualHeight,
  extractYarenThemeSnapshot,
  getCachedVisualHeight,
  isSafeExternalUrl,
  parseVisualMessage,
  sameVisualTheme,
  setCachedVisualHeight,
  type VisualThemeSnapshot,
} from "./visual-host";

const SANDBOX = "allow-scripts allow-forms";
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2;
const ZOOM_STEP = 0.25;
const GESTURE_WINDOW_MS = 4000;
const PROMPT_COOLDOWN_MS = 1500;
const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),iframe,[tabindex]:not([tabindex="-1"])';

function Glyph({ children, ...p }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...p}
    >
      {children}
    </svg>
  );
}
const GlyphExpand = (p: SVGProps<SVGSVGElement>) => (
  <Glyph {...p}>
    <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
  </Glyph>
);
const GlyphDownload = (p: SVGProps<SVGSVGElement>) => (
  <Glyph {...p}>
    <path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />
  </Glyph>
);
const GlyphDiagram = (p: SVGProps<SVGSVGElement>) => (
  <Glyph {...p}>
    <rect x="3" y="4" width="7" height="6" rx="1.5" />
    <rect x="14" y="14" width="7" height="6" rx="1.5" />
    <path d="M6.5 10v4.5a2 2 0 0 0 2 2H14" />
  </Glyph>
);

/** Yaren's theme as the iframe sees it; follows data-theme and the OS preference. */
function useYarenTheme(): VisualThemeSnapshot {
  const [theme, setTheme] = useState(extractYarenThemeSnapshot);
  useEffect(() => {
    const update = () =>
      setTheme((prev) => {
        const next = extractYarenThemeSnapshot();
        return sameVisualTheme(prev, next) ? prev : next;
      });
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const mq = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    mq?.addEventListener("change", update);
    update();
    return () => {
      mo.disconnect();
      mq?.removeEventListener("change", update);
    };
  }, []);
  return theme;
}

function pushTheme(frame: HTMLIFrameElement | null, theme: VisualThemeSnapshot) {
  frame?.contentWindow?.postMessage(
    {
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { theme: theme.mode, styles: { variables: theme.vars } },
    },
    "*",
  );
}

type PromptStatus = "sent" | "busy" | "readonly" | "blocked" | "rate_limited";

interface BridgeHandlers {
  onHeight(h: number): void;
  /** Returns the status reported back to the guest's sendPrompt promise. */
  onPrompt(text: string): PromptStatus;
  onEscape?(): void;
  onError(message: string): void;
  /** Called if the iframe navigates away from its initial srcDoc (second load event). */
  onNavigateBlocked(): void;
}

/** Wires one iframe to the host: theme pushes, size, prompts, links, Escape, runtime errors,
 *  host-side user-gesture/rate-limit gates, and self-navigation detection.
 *  `instanceKey` resets the load counter when the iframe is remounted. */
function useVisualBridge(
  ref: RefObject<HTMLIFrameElement | null>,
  theme: VisualThemeSnapshot,
  instanceKey: number,
  handlers: BridgeHandlers,
) {
  const h = useRef(handlers);
  h.current = handlers;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const loadCountRef = useRef(0);
  const navigatedRef = useRef(false);
  const lastFocusAtRef = useRef(0);
  const lastPromptAtRef = useRef(0);

  useEffect(() => {
    loadCountRef.current = 0;
    navigatedRef.current = false;
  }, [instanceKey]);

  useEffect(() => {
    const noteFocusIfActive = () => {
      if (ref.current && document.activeElement === ref.current) {
        lastFocusAtRef.current = Date.now();
      }
    };
    // Clicking/tapping inside an iframe blurs the parent window and moves document.activeElement to the iframe.
    window.addEventListener("blur", noteFocusIfActive);
    document.addEventListener("focusin", noteFocusIfActive);

    const hasHostGesture = () => {
      const frame = ref.current;
      if (!frame) return false;
      const now = Date.now();
      if (document.activeElement === frame) {
        lastFocusAtRef.current = now;
        return true;
      }
      return now - lastFocusAtRef.current <= GESTURE_WINDOW_MS;
    };

    const onMessage = (e: MessageEvent) => {
      if (navigatedRef.current) return;
      const win = ref.current?.contentWindow;
      if (!win || e.source !== win) return;
      const msg = parseVisualMessage(e.data);
      if (!msg) return;
      const reply = (id: string | number | null, result: Record<string, unknown>) => {
        if (id !== null) win.postMessage({ jsonrpc: "2.0", id, result }, "*");
      };
      switch (msg.kind) {
        case "size":
          h.current.onHeight(msg.height);
          break;
        case "prompt": {
          if (!hasHostGesture()) {
            reply(msg.id, { status: "blocked" });
            break;
          }
          const now = Date.now();
          if (now - lastPromptAtRef.current < PROMPT_COOLDOWN_MS) {
            reply(msg.id, { status: "rate_limited" });
            break;
          }
          const status = h.current.onPrompt(msg.text);
          if (status === "sent") lastPromptAtRef.current = now;
          reply(msg.id, { status });
          break;
        }
        case "open-link":
          if (hasHostGesture() && isSafeExternalUrl(msg.url)) {
            window.open(msg.url, "_blank", "noopener,noreferrer");
            reply(msg.id, {});
          } else {
            reply(msg.id, { status: "blocked" });
          }
          break;
        case "keydown":
          if (msg.key === "Escape") h.current.onEscape?.();
          break;
        case "error":
          h.current.onError(msg.message);
          break;
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("blur", noteFocusIfActive);
      document.removeEventListener("focusin", noteFocusIfActive);
      window.removeEventListener("message", onMessage);
    };
  }, [ref]);

  // Theme switches are pushed live, never by reloading the document (that would drop the user's state).
  useEffect(() => {
    if (!navigatedRef.current) pushTheme(ref.current, theme);
  }, [ref, theme]);

  // The srcDoc was built with the theme of its first render; catch up on anything that changed before load.
  // A second load event on the same iframe instance means the guest navigated away from its srcDoc: lock and remount.
  return useCallback(() => {
    loadCountRef.current += 1;
    if (loadCountRef.current > 1) {
      navigatedRef.current = true;
      h.current.onNavigateBlocked();
      return;
    }
    pushTheme(ref.current, themeRef.current);
  }, [ref]);
}

export function VisualCardView({ card, compact }: { card: VisualCardData; compact: boolean }) {
  if (compact) {
    return (
      <div className="cardview cv-visual-compact">
        <div className="card compact">
          <div className="card-eyebrow cv-eyebrow-visual">
            <GlyphDiagram width={15} height={15} />
            {tr({ de: "Visualisierung", en: "Visual", tr: "Görselleştirme" })}
          </div>
          <div className="card-title vc-title">{card.title}</div>
          {card.caption && <div className="card-meta">{card.caption}</div>}
        </div>
      </div>
    );
  }
  return <InlineVisual card={card} />;
}

function InlineVisual({ card }: { card: VisualCardData }) {
  const actions = useCardActions();
  const theme = useYarenTheme();
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [height, setHeight] = useState(
    () => getCachedVisualHeight(card.id) ?? (card.height ? clampVisualHeight(card.height) : 260),
  );

  // Built once per visual: theme changes go through postMessage so interaction state survives.
  const srcDoc = useMemo(() => buildVisualSrcDoc(card.html, themeRef.current, { containScroll: true }), [card.id, card.html]);

  const sendFromVisual = useCallback(
    (text: string): PromptStatus => {
      if (!actions) return "readonly";
      if (actions.isSending?.()) return "busy";
      actions.send(text);
      return "sent";
    },
    [actions],
  );

  const onLoad = useVisualBridge(iframeRef, theme, frameKey, {
    onHeight: (raw) => {
      const next = clampVisualHeight(raw);
      setHeight(next);
      setCachedVisualHeight(card.id, next);
    },
    onPrompt: sendFromVisual,
    onError: (m) => setError((cur) => cur ?? m),
    onNavigateBlocked: () => {
      setError("Navigation blockiert");
      setFrameKey((k) => k + 1);
    },
  });

  const close = useCallback(() => {
    setExpanded(false);
    expandRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="cardview cv-visual">
      <div className="visual-frame">
        <iframe
          key={frameKey}
          ref={iframeRef}
          className="visual-iframe"
          title={card.title}
          sandbox={SANDBOX}
          referrerPolicy="no-referrer"
          loading="lazy"
          srcDoc={srcDoc}
          onLoad={onLoad}
          style={{ height, colorScheme: theme.mode }}
        />
        <button
          ref={expandRef}
          type="button"
          className="visual-expand"
          onClick={() => setExpanded(true)}
          aria-label={tr({ de: "Vollbild öffnen", en: "Open full screen", tr: "Tam ekran aç" })}
          title={tr({ de: "Vollbild", en: "Full screen", tr: "Tam ekran" })}
        >
          <GlyphExpand width={16} height={16} />
        </button>
      </div>
      {error && (
        <div className="visual-error" role="status" title={error}>
          <GlyphWarn width={14} height={14} />
          {tr({
            de: "Ein Teil der Visualisierung konnte nicht geladen werden.",
            en: "Part of this visual could not load.",
            tr: "Görselin bir kısmı yüklenemedi.",
          })}
        </div>
      )}
      {expanded &&
        createPortal(
          <VisualModal
            card={card}
            srcDoc={srcDoc}
            theme={theme}
            initialHeight={height}
            onClose={close}
            onPrompt={(text) => {
              const status = sendFromVisual(text);
              if (status === "sent") close();
              return status;
            }}
          />,
          document.body,
        )}
    </div>
  );
}

function VisualModal({
  card,
  srcDoc,
  theme,
  initialHeight,
  onClose,
  onPrompt,
}: {
  card: VisualCardData;
  srcDoc: string;
  theme: VisualThemeSnapshot;
  initialHeight: number;
  onClose(): void;
  onPrompt(text: string): PromptStatus;
}) {
  const modalRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [frameKey, setFrameKey] = useState(0);
  const [height, setHeight] = useState(initialHeight);
  const [zoom, setZoom] = useState(1);

  const onLoad = useVisualBridge(iframeRef, theme, frameKey, {
    onHeight: (raw) => setHeight(clampVisualHeight(raw, 6000)),
    onPrompt,
    onEscape: onClose,
    onError: () => {},
    onNavigateBlocked: () => setFrameKey((k) => k + 1),
  });

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab" && modalRef.current) {
        const items = [...modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const setZoomClamped = (z: number) => setZoom(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z / ZOOM_STEP) * ZOOM_STEP)));

  const download = () => {
    const file = buildDownloadBlob(card.title, card.html, theme);
    const url = URL.createObjectURL(new Blob([file.content], { type: `${file.mime};charset=utf-8` }));
    const a = document.createElement("a");
    a.href = url;
    a.download = file.filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="visual-modal-scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={modalRef} className="visual-modal" role="dialog" aria-modal="true" aria-label={card.title}>
        <div className="visual-modal-bar">
          <div className="visual-modal-title">{card.title}</div>
          <div className="visual-zoom" role="group" aria-label={tr({ de: "Zoom", en: "Zoom", tr: "Yakınlaştırma" })}>
            <button
              type="button"
              onClick={() => setZoomClamped(zoom - ZOOM_STEP)}
              disabled={zoom <= ZOOM_MIN}
              aria-label={tr({ de: "Verkleinern", en: "Zoom out", tr: "Uzaklaştır" })}
            >
              −
            </button>
            <button
              type="button"
              className="visual-zoom-reset"
              onClick={() => setZoom(1)}
              aria-label={tr({ de: "Zoom zurücksetzen", en: "Reset zoom", tr: "Yakınlaştırmayı sıfırla" })}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoomClamped(zoom + ZOOM_STEP)}
              disabled={zoom >= ZOOM_MAX}
              aria-label={tr({ de: "Vergrößern", en: "Zoom in", tr: "Yakınlaştır" })}
            >
              +
            </button>
          </div>
          <button
            type="button"
            className="visual-modal-btn"
            onClick={download}
            aria-label={tr({ de: "Herunterladen", en: "Download", tr: "İndir" })}
            title={tr({ de: "Herunterladen", en: "Download", tr: "İndir" })}
          >
            <GlyphDownload width={18} height={18} />
          </button>
          <button
            ref={closeRef}
            type="button"
            className="visual-modal-btn"
            onClick={onClose}
            aria-label={tr({ de: "Schließen", en: "Close", tr: "Kapat" })}
            title={tr({ de: "Schließen", en: "Close", tr: "Kapat" })}
          >
            <GlyphX width={18} height={18} />
          </button>
        </div>
        <div className="visual-modal-stage">
          <div className="visual-modal-zoom" style={{ width: `${zoom * 100}%`, height: height * zoom }}>
            <iframe
              key={frameKey}
              ref={iframeRef}
              className="visual-iframe"
              title={card.title}
              sandbox={SANDBOX}
              referrerPolicy="no-referrer"
              loading="eager"
              srcDoc={srcDoc}
              onLoad={onLoad}
              style={{
                width: `${100 / zoom}%`,
                height,
                colorScheme: theme.mode,
                transform: zoom === 1 ? undefined : `scale(${zoom})`,
                transformOrigin: "0 0",
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
