import { useEffect, useRef, useState } from "react";
import type { ModelOption } from "../../shared/types";
import { GlyphCheck, GlyphChevronDown } from "./cards/glyphs";
import { tr } from "./i18n";

/** The model pill in the composer. Shows the model that answers this bot;
 *  the popover writes prefs.models[botId] through onPick. */
export function ModelChip({
  models,
  currentId,
  onPick,
  disabled = false,
}: {
  models: ModelOption[];
  currentId: string;
  onPick: (id: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const current = models.find((m) => m.id === currentId) ?? models[0];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrap.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        wrap.current?.querySelector<HTMLButtonElement>(".model-pill")?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!current) return null;
  const canPick = models.length > 1 && !disabled;

  return (
    <div className="model-chip" ref={wrap}>
      <button
        type="button"
        className="model-pill"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={tr({ de: `Modell: ${current.label}`, en: `Model: ${current.label}`, tr: `Model: ${current.label}` })}
        disabled={!canPick}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="model-pill-label">{current.label}</span>
        {canPick && <GlyphChevronDown width={14} height={14} />}
      </button>
      {open && (
        <div className="model-pop" role="listbox" aria-label={tr({ de: "Modell wählen", en: "Choose model", tr: "Model seç" })}>
          <div className="caps model-pop-h">{tr({ de: "Modell", en: "Model", tr: "Model" })}</div>
          {models.map((m) => (
            <button
              type="button"
              role="option"
              aria-selected={m.id === current.id}
              className={`model-opt${m.id === current.id ? " on" : ""}`}
              key={m.id}
              onClick={() => {
                setOpen(false);
                if (m.id !== current.id) onPick(m.id);
              }}
            >
              <span className="model-opt-txt">
                <span className="model-opt-l">{m.label}</span>
                <span className="model-opt-n">{m.note}</span>
              </span>
              {m.id === current.id && <GlyphCheck className="model-opt-check" width={16} height={16} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
