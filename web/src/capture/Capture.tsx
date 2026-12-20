import type { SVGProps } from "react";
import type { RecentMeal } from "../../../shared/types";
import { tr } from "../i18n";
import { IconMic } from "../icons";

type P = SVGProps<SVGSVGElement>;
const base = { viewBox: "0 0 24 24", "aria-hidden": true } as const;

export const IconCamera = (p: P) => (
  <svg className="icon" {...base} {...p}>
    <path d="M4 8h2.6l1.8-2.4h7.2L17.4 8H20a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
    <circle cx="12" cy="13" r="3.4" />
  </svg>
);
export const IconBarcode = (p: P) => (
  <svg className="icon" {...base} {...p}>
    <path d="M4 6v12" />
    <path d="M7.5 6v12" strokeWidth="3" />
    <path d="M11.5 6v12" />
    <path d="M14.5 6v12" strokeWidth="3" />
    <path d="M19.5 6v12" />
  </svg>
);

/** The three capture tiles of the empty Nar screen (ios-nar-leer): Foto, Barcode, Sprechen. */
export function CaptureTiles({
  onFoto,
  onBarcode,
  onVoice,
  voiceSupported,
  listening,
  busy,
}: {
  onFoto: () => void;
  onBarcode: () => void;
  onVoice: () => void;
  voiceSupported: boolean;
  listening: boolean;
  busy: boolean;
}) {
  return (
    <div className="caps3" role="group" aria-label={tr({ de: "Eintragen mit", en: "Log with", tr: "Şununla ekle" })}>
      <button className="capture cap-nar" onClick={onFoto} disabled={busy}>
        <IconCamera />
        <span className="tt">
          <span className="t">{tr({ de: "Foto", en: "Photo", tr: "Fotoğraf" })}</span>
        </span>
      </button>
      <button className="capture cap-papatya" onClick={onBarcode} disabled={busy}>
        <IconBarcode />
        <span className="tt">
          <span className="t">{tr({ de: "Barcode", en: "Barcode", tr: "Barkod" })}</span>
        </span>
      </button>
      {voiceSupported && (
        <button
          className={`capture cap-lale${listening ? " live" : ""}`}
          onClick={onVoice}
          aria-pressed={listening}
          disabled={busy}
        >
          <IconMic className="icon" />
          <span className="tt">
            <span className="t">{tr({ de: "Sprechen", en: "Speak", tr: "Konuş" })}</span>
          </span>
        </button>
      )}
    </div>
  );
}

/** Compact Foto · Barcode pills above the composer once the empty-state
 *  tiles are gone; voice lives in the composer mic there. */
export function CaptureChips({
  onFoto,
  onBarcode,
  busy,
}: {
  onFoto: () => void;
  onBarcode: () => void;
  busy: boolean;
}) {
  return (
    <div className="caps-mini" role="group" aria-label={tr({ de: "Eintragen mit", en: "Log with", tr: "Şununla ekle" })}>
      <button className="cap-mini" onClick={onFoto} disabled={busy}>
        <IconCamera />
        {tr({ de: "Foto", en: "Photo", tr: "Fotoğraf" })}
      </button>
      <button className="cap-mini" onClick={onBarcode} disabled={busy}>
        <IconBarcode />
        {tr({ de: "Barcode", en: "Barcode", tr: "Barkod" })}
      </button>
    </div>
  );
}

/** "Zuletzt gegessen": one tap fills the composer and runs the AI parse. */
export function RecentPicks({ items, onPick }: { items: RecentMeal[]; onPick: (what: string) => void }) {
  if (items.length === 0) return null;
  return (
    <div className="recent">
      <div className="caps">{tr({ de: "Zuletzt gegessen", en: "Recently eaten", tr: "Son yediklerin" })}</div>
      <div className="chips">
        {items.map((r) => (
          <button className="chip" key={r.what} onClick={() => onPick(r.what)}>
            {r.what}
          </button>
        ))}
      </div>
    </div>
  );
}
