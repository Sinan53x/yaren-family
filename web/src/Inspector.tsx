import { useEffect, useState } from "react";
import type { BotId, Dish, RunStep, StepKind } from "../../shared/types";
import { stepsLabel, secs } from "./cards/util";
import {
  GlyphBook,
  GlyphBulb,
  GlyphCard,
  GlyphChevronRight,
  GlyphSearch,
  GlyphTerminal,
  GlyphWarn,
  GlyphX,
} from "./cards/glyphs";
import { api } from "./api";
import { tr } from "./i18n";
import { useMe } from "./me-store";
import { invalidateReyhan } from "./queries";
import { DishLibrary } from "./reyhan/DishLibrary";
import { LivingWeekPlan } from "./reyhan/LivingWeekPlan";
import { RecipeCookSheet } from "./reyhan/RecipeCookSheet";
import { navigate } from "./router";

/** A step as shown on screen: running steps carry a live elapsed time measured by the client. */
export interface DisplayStep extends RunStep {
  liveMs?: number;
}

/** Wall-clock length of a run: first start to last end, else the sum of the step times. */
export function runTotalMs(steps: RunStep[]): number | null {
  if (steps.length === 0) return null;
  let start = Infinity;
  let end = 0;
  let sum = 0;
  for (const s of steps) {
    const t = Date.parse(s.startedAt);
    sum += s.ms ?? 0;
    if (Number.isNaN(t)) continue;
    start = Math.min(start, t);
    if (s.ms !== null) end = Math.max(end, t + s.ms);
  }
  if (start !== Infinity && end > start) return end - start;
  return sum > 0 ? sum : null;
}

const KIND_ICON: Record<StepKind, typeof GlyphBulb> = {
  gedanke: GlyphBulb,
  befehl: GlyphTerminal,
  suche: GlyphSearch,
  lesen: GlyphBook,
  karte: GlyphCard,
};

function kindLabel(k: StepKind): string {
  switch (k) {
    case "gedanke":
      return tr({ de: "Gedanke", en: "Thought", tr: "Düşünce" });
    case "befehl":
      return tr({ de: "Befehl", en: "Command", tr: "Komut" });
    case "suche":
      return tr({ de: "Suche", en: "Search", tr: "Arama" });
    case "lesen":
      return tr({ de: "Gelesen", en: "Read", tr: "Okundu" });
    case "karte":
      return tr({ de: "Karte", en: "Card", tr: "Kart" });
  }
}

export function TeaIcon({ level }: { level: 0 | 1 | 2 | 3 }) {
  return (
    <svg className="tea" viewBox="0 0 64 64" aria-hidden="true">
      <use href={`#tea-${level}`} />
    </svg>
  );
}

/** "Reyhan braut … 14 s · 4 Schritte ›" while running, "Gearbeitet 6 s · 4 Schritte ›" when done. */
export function WorkPill({
  botName,
  running,
  elapsedMs,
  stepCount,
  sourceCount,
  onOpen,
}: {
  botName: string;
  running: boolean;
  elapsedMs: number | null;
  stepCount: number;
  /** Sümbül: "12 s · 3 Quellen" instead of the step count. */
  sourceCount?: number;
  onOpen: () => void;
}) {
  const count =
    sourceCount && sourceCount > 0
      ? sourceCount === 1
        ? tr({ de: "1 Quelle", en: "1 source", tr: "1 kaynak" })
        : tr({ de: `${sourceCount} Quellen`, en: `${sourceCount} sources`, tr: `${sourceCount} kaynak` })
      : stepCount > 0
        ? stepsLabel(stepCount)
        : null;
  return (
    <button type="button" className="work-pill wp" onClick={onOpen} aria-haspopup="dialog">
      <TeaIcon level={running ? 2 : 3} />
      {running
        ? tr({ de: `${botName} braut …`, en: `${botName} is brewing …`, tr: `${botName} demliyor …` })
        : tr({ de: "Gearbeitet", en: "Worked", tr: "Çalıştı" })}
      {elapsedMs !== null && <span className="mono">{secs(elapsedMs)}</span>}
      {count && <span>· {count}</span>}
      <GlyphChevronRight width={13} height={13} />
    </button>
  );
}

/** The Aktivität timeline (web-reyhan-wochenmenue, mac-papatya-erinnerungen).
 *  Docked as a right pane when the chat is wide, a bottom sheet otherwise. */
export function Inspector({
  botId,
  botName,
  steps,
  running,
  totalMs,
  modelLabel,
  mode,
  steady = false,
  onClose,
}: {
  botId: BotId;
  botName: string;
  steps: DisplayStep[];
  running: boolean;
  totalMs: number | null;
  modelLabel: string | null;
  mode: "dock" | "sheet";
  steady?: boolean;
  onClose: () => void;
}) {
  const me = useMe();
  const isReyhan = botId === "reyhan";
  const [tab, setTab] = useState<"plan" | "dishes" | "activity">("plan");
  const [cook, setCook] = useState<{ dish: Dish; slotContext: { planId: string; slotId: string } | null } | null>(null);
  const [cookError, setCookError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "sheet") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mode, onClose]);

  useEffect(() => {
    if (!isReyhan && tab !== "activity") setTab("activity");
  }, [isReyhan, tab]);

  function askReyhan(prefill: string) {
    try {
      sessionStorage.setItem("yaren.reyhan-prefill", prefill);
    } catch {}
    window.dispatchEvent(new CustomEvent("yaren:reyhan-prefill", { detail: prefill }));
    navigate("/bot/reyhan");
    if (mode === "sheet") onClose();
  }

  async function openCook(request: { dishId?: string | null; title: string; slotId?: string; planId?: string }) {
    setCookError(null);
    const slotContext = request.planId && request.slotId ? { planId: request.planId, slotId: request.slotId } : null;
    try {
      const dish = request.dishId
        ? await api.getDish(request.dishId)
        : await api.createDish({ name: request.title, source: "reyhan" });
      if (me) invalidateReyhan(me.id);
      setCook({ dish, slotContext });
    } catch (e) {
      setCookError(e instanceof Error ? e.message : "Das Rezept konnte nicht geöffnet werden.");
    }
  }

  const activity = (
    <>
      {steps.length > 0 || running ? (
        <div className="insp-sub">
          <TeaIcon level={running ? 2 : 3} />
          {running
            ? tr({ de: `${botName} braut…`, en: `${botName} is brewing…`, tr: `${botName} demliyor…` })
            : tr({ de: "Gearbeitet", en: "Worked", tr: "Çalıştı" })}
          {totalMs !== null && <span className="mono insp-total">{secs(totalMs, true)}</span>}
        </div>
      ) : null}

      {steps.length > 0 ? (
        <div className="timeline insp-timeline">
          {steps.map((s, i) => {
            const Icon = s.status === "error" ? GlyphWarn : (KIND_ICON[s.kind] ?? GlyphCard);
            const live = s.status === "running";
            const ms = live ? (s.liveMs ?? 0) : s.ms;
            return (
              <div className={`step${live ? " live" : ""}${s.status === "error" ? " err" : ""}`} key={i}>
                <span className="dot">
                  <Icon width={15} height={15} />
                </span>
                <div className="h">
                  <span>
                    {kindLabel(s.kind)}
                    {s.kind === "befehl" && s.label && <span className="insp-sub-label"> · {s.label}</span>}
                    {live && <span className="run"> · {tr({ de: "läuft", en: "running", tr: "çalışıyor" })}</span>}
                    {s.status === "error" && (
                      <span className="insp-err"> · {tr({ de: "Fehler", en: "failed", tr: "hata" })}</span>
                    )}
                  </span>
                  <span className="mono">{ms === null ? "—" : secs(ms, true)}</span>
                </div>
                {s.detail && <div className="b">{s.detail}</div>}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="insp-empty">
          {tr({
            de: `Noch nichts passiert. Sobald ${botName} arbeitet, siehst du hier jeden Schritt.`,
            en: `Nothing yet. As soon as ${botName} gets to work, every step shows up here.`,
            tr: `Henüz bir şey yok. ${botName} çalışmaya başlayınca her adım burada görünür.`,
          })}
        </div>
      )}
    </>
  );

  const body = (
    <>
      <aside
        className={`inspector insp-${mode}${steady ? " insp-steady" : ""}`}
        aria-label={isReyhan ? "Reyhan" : tr({ de: "Aktivität", en: "Activity", tr: "Etkinlik" })}
        role={mode === "sheet" ? "dialog" : "complementary"}
        data-bot={botId}
      >
        {mode === "sheet" && <div className="insp-grab" />}
        <div className="insp-top">
          <div className="insp-t">{isReyhan ? "Reyhan" : tr({ de: "Aktivität", en: "Activity", tr: "Etkinlik" })}</div>
          <button
            type="button"
            className="icon-btn insp-x"
            onClick={onClose}
            aria-label={tr({ de: "Schließen", en: "Close", tr: "Kapat" })}
          >
            <GlyphX width={16} height={16} />
          </button>
        </div>

        {isReyhan && (
          <div className="rh-seg" role="tablist" aria-label="Reyhan Bereiche" style={{ gridTemplateColumns: "repeat(3, 1fr)", marginTop: 12 }}>
            <button type="button" role="tab" aria-selected={tab === "plan"} className={tab === "plan" ? "on" : ""} onClick={() => setTab("plan")}>Plan</button>
            <button type="button" role="tab" aria-selected={tab === "dishes"} className={tab === "dishes" ? "on" : ""} onClick={() => setTab("dishes")}>Gerichte</button>
            <button type="button" role="tab" aria-selected={tab === "activity"} className={tab === "activity" ? "on" : ""} onClick={() => setTab("activity")}>Aktivität</button>
          </div>
        )}

        {isReyhan && tab === "plan" && (
          <div style={{ minWidth: 0 }}>
            <LivingWeekPlan
              compact
              onOpenCook={(request) => void openCook(request)}
              onAskReyhan={askReyhan}
            />
          </div>
        )}
        {isReyhan && tab === "dishes" && (
          <div style={{ minWidth: 0 }}>
            <DishLibrary compact onOpenRecipe={(dish) => setCook({ dish, slotContext: null })} />
          </div>
        )}
        {(!isReyhan || tab === "activity") && activity}
        {cookError && <div className="cv-error" role="alert">{cookError}</div>}

        <div className="spacer" />
        <div className="card-meta insp-foot">
          {running && (!isReyhan || tab === "activity")
            ? tr({
                de: `Inspektor aktualisiert sich live, solange ${botName} arbeitet.`,
                en: `Updates live while ${botName} is working.`,
                tr: `${botName} çalışırken canlı güncellenir.`,
              })
            : [modelLabel, tr({ de: "Inspektor", en: "Inspector", tr: "Denetçi" }), ...(mode === "dock" ? ["⌘I"] : [])]
                .filter(Boolean)
                .join(" · ")}
        </div>
      </aside>
      {cook && (
        <RecipeCookSheet
          dish={cook.dish}
          slotContext={cook.slotContext}
          onClose={() => setCook(null)}
          onDishUpdated={(dish) => setCook((cur) => (cur ? { ...cur, dish } : cur))}
          onMarkedCooked={() => {
            if (me) invalidateReyhan(me.id);
          }}
        />
      )}
    </>
  );

  if (mode === "dock") return body;
  return (
    <div className="insp-scrim" onClick={onClose}>
      <div className="insp-sheetwrap" onClick={(e) => e.stopPropagation()}>
        {body}
      </div>
    </div>
  );
}
