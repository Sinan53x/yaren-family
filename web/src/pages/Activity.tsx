import { useMemo, useState } from "react";
import { BOTS } from "../../../shared/bots";
import type { ActivityEntry, BotId, ModelOption, Person, RunStep, StepKind } from "../../../shared/types";
import { api } from "../api";
import { useQuery } from "../query-cache";
import { activityKey, modelsKey } from "../queries";
import { Bot } from "../Bot";
import { tr } from "../i18n";
import { BulbGlyph, CardGlyph, ChevronDownGlyph, PageGlyph, SearchGlyph, TerminalGlyph } from "./glyphs";
import { PageHead } from "./PageHead";
import { fmtMs, relTime } from "./time";
import { useFirstVisit } from "./hooks";
import "./pages.css";

function StepIcon({ kind }: { kind: StepKind }) {
  const p = { width: 15, height: 15 };
  return kind === "gedanke" ? <BulbGlyph {...p} /> : kind === "befehl" ? <TerminalGlyph {...p} /> : kind === "suche" ? <SearchGlyph {...p} /> : kind === "lesen" ? <PageGlyph {...p} /> : <CardGlyph {...p} />;
}

function stepLabel(s: RunStep): string {
  if (s.label) return s.label;
  const k = s.kind;
  return k === "gedanke" ? "Gedanke" : k === "befehl" ? "Befehl" : k === "suche" ? "Suche" : k === "lesen" ? "Gelesen" : "Karte";
}

function Run({ entry, models, defaultOpen, index, enter }: { entry: ActivityEntry; models: ModelOption[]; defaultOpen: boolean; index: number; enter: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  // Only a panel the person opens animates; the default-open one is just there.
  const [toggled, setToggled] = useState(false);
  const bot = BOTS.find((b) => b.id === entry.botId);
  const model = models.find((m) => m.id === entry.model)?.label ?? entry.model?.split("/").pop() ?? null;
  const n = entry.steps.length;
  const running = entry.steps.some((s) => s.status === "running");
  const failed = entry.steps.some((s) => s.status === "error");
  const panelId = `run-${entry.messageId}`;

  return (
    <article className={`card pg-run${enter ? " pg-enter" : ""}`} style={{ ["--i" as string]: Math.min(index, 8) }}>
      <button type="button" className="pg-run-h" aria-expanded={open} aria-controls={panelId} onClick={() => { setToggled(true); setOpen((v) => !v); }}>
        <Bot name={entry.botId} size={28} small />
        <span className="pg-run-tx">
          <span className="pg-run-t">{entry.request || tr({ de: "Ohne Text", en: "No text", tr: "Metinsiz" })}</span>
          <span className="pg-run-s">
            {bot?.name ?? entry.botId} · {relTime(entry.createdAt)}
            {model ? ` · ${model}` : ""}
          </span>
        </span>
        <span className="pg-run-meta">
          <span className="work-pill pg-run-pill">
            {running && (
              <svg className="tea" viewBox="0 0 64 64" aria-hidden="true">
                <use href="#tea-2" />
              </svg>
            )}
            <span className="mono">{running ? tr({ de: "läuft", en: "running", tr: "çalışıyor" }) : fmtMs(entry.totalMs)}</span>
            {" · "}
            {tr({ de: `${n} ${n === 1 ? "Schritt" : "Schritte"}`, en: `${n} ${n === 1 ? "step" : "steps"}`, tr: `${n} adım` })}
          </span>
          <ChevronDownGlyph width={18} height={18} className={`icon pg-chev${open ? " open" : ""}`} />
        </span>
      </button>
      {open && (
        <div id={panelId} className={`pg-run-body${toggled ? " pg-run-body-in" : ""}`}>
          {n === 0 ? (
            <p className="card-meta">{tr({ de: "Diese Antwort kam ohne Zwischenschritte.", en: "This answer had no intermediate steps.", tr: "Bu yanıtın ara adımı yok." })}</p>
          ) : (
            <ol className="timeline">
              {entry.steps.map((s, i) => (
                <li className={`step${s.status === "running" ? " live" : ""}`} key={i}>
                  <span className="dot">
                    <StepIcon kind={s.kind} />
                  </span>
                  <div className="h">
                    <span>
                      {stepLabel(s)}
                      {s.status === "running" && <span className="pg-run-live"> · {tr({ de: "läuft", en: "running", tr: "çalışıyor" })}</span>}
                      {s.status === "error" && <span className="pg-run-fail"> · {tr({ de: "Fehler", en: "error", tr: "hata" })}</span>}
                    </span>
                    <span className="mono">{fmtMs(s.ms)}</span>
                  </div>
                  <div className="b">{s.detail}</div>
                </li>
              ))}
            </ol>
          )}
          {failed && <p className="pg-err">{tr({ de: "Mindestens ein Schritt ist fehlgeschlagen.", en: "At least one step failed.", tr: "En az bir adım başarısız oldu." })}</p>}
        </div>
      )}
    </article>
  );
}

/** Aktivität: what the helpers actually did, one timeline per run, filterable by bot. */
export function Activity({ me }: { me: Person }) {
  const enter = useFirstVisit("activity");
  const [bot, setBot] = useState<BotId | "all">("all");
  const [family, setFamily] = useState(false);
  const entriesQuery = useQuery(activityKey(me.id, family || undefined), () => api.activity({ all: family || undefined }), {
    everyMs: 20000,
  });
  const modelsQuery = useQuery(modelsKey(me.id), () => api.models());
  const entries = entriesQuery.data ?? null;
  const models = modelsQuery.data ?? [];
  const error = entriesQuery.error?.message ?? null;

  const present = useMemo(() => BOTS.filter((b) => (entries ?? []).some((e) => e.botId === b.id)), [entries]);
  const shown = (entries ?? []).filter((e) => bot === "all" || e.botId === bot);
  const subtitle = tr({ de: "Was deine Helfer gerade getan haben, Schritt für Schritt", en: "What your helpers did, step by step", tr: "Yardımcıların ne yaptı, adım adım" });

  return (
    <div className="screen pg">
      <div className="scroll pg-scroll">
        <div className="pg-inner pg-narrow">
          <PageHead title={tr({ de: "Aktivität", en: "Activity", tr: "Etkinlik" })} subtitle={subtitle} />

          <div className="pg-chips" role="tablist" aria-label={tr({ de: "Nach Helfer filtern", en: "Filter by helper", tr: "Yardımcıya göre filtrele" })}>
            <button type="button" role="tab" aria-selected={bot === "all"} className={`pg-chip${bot === "all" ? " on" : ""}`} onClick={() => setBot("all")}>
              {tr({ de: "Alle", en: "All", tr: "Hepsi" })}
            </button>
            {present.map((b) => (
              <button key={b.id} type="button" role="tab" aria-selected={bot === b.id} className={`pg-chip${bot === b.id ? " on" : ""}`} onClick={() => setBot(b.id)}>
                <Bot name={b.id} size={16} small />
                {b.name}
              </button>
            ))}
            {me.role === "admin" && (
              <label className="pg-chip pg-chip-check">
                <input type="checkbox" className="pg-sr" checked={family} onChange={(e) => setFamily(e.target.checked)} />
                <span className={`pg-chip-box${family ? " on" : ""}`} aria-hidden="true" />
                {tr({ de: "Ganze Familie", en: "Whole family", tr: "Tüm aile" })}
              </label>
            )}
          </div>

          {error && entries === null && (
            <p className="pg-err" role="alert">
              {error}
            </p>
          )}
          {entries === null && !error && <div className="pg-skel" aria-hidden="true"><span /><span /><span /></div>}
          {entries !== null && shown.length === 0 && (
            <div className="pg-empty">
              <Bot name="lale" size={64} />
              <h2>{tr({ de: "Noch nichts passiert", en: "Nothing yet", tr: "Henüz bir şey olmadı" })}</h2>
              <p>{tr({ de: "Sobald ein Helfer für dich arbeitet, siehst du hier jeden Schritt.", en: "As soon as a helper works for you, every step shows up here.", tr: "Bir yardımcı senin için çalışınca her adımı burada görürsün." })}</p>
            </div>
          )}

          <div className="pg-runs">
            {shown.map((e, i) => (
              <Run key={e.messageId} entry={e} models={models} defaultOpen={i === 0} index={i} enter={enter} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
