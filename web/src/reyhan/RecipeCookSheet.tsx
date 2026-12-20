import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Dish, DishIngredient, RecipeStep } from "../../../shared/types";
import { api, DEMO } from "../api";
import { todayKey } from "../format";
import { useMe } from "../me-store";
import { invalidateReyhan } from "../queries";
import "./reyhan.css";

type Mode = "overview" | "cook";

type TimerState = {
  remaining: number;
  total: number;
  endsAt: number | null;
  running: boolean;
  done: boolean;
  chimed: boolean;
  label: string;
};

type WakeLockSentinelLike = { release: () => Promise<void> };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Das hat nicht geklappt.";
}

function clampServings(n: number): number {
  return Math.max(1, Math.min(12, n));
}

function scaledIngredientText(ing: DishIngredient, servings: number, baseServings: number): string {
  if (ing.quantity !== null) {
    const scaled = (ing.quantity * servings) / Math.max(1, baseServings);
    const rounded = Math.round(scaled * 100) / 100;
    const amount = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(".", ",");
    return `${amount}${ing.unit ? ` ${ing.unit}` : ""}`;
  }
  return ing.display ?? "";
}

function totalMinutes(dish: Dish): number | null {
  const total = (dish.prepMinutes ?? 0) + (dish.cookMinutes ?? 0);
  return total > 0 ? total : null;
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function sourceLabel(source: Dish["source"]): string {
  switch (source) {
    case "instagram": return "Instagram";
    case "tiktok": return "TikTok";
    case "url": return "Link";
    case "reyhan": return "Reyhan";
    case "nar": return "Nar";
    default: return "Eigenes Gericht";
  }
}

function stepIngredients(step: RecipeStep, dish: Dish): DishIngredient[] {
  const wanted = new Set(step.ingredients.map((x) => x.toLocaleLowerCase()));
  const exact = dish.ingredients.filter((ing) => {
    const name = ing.name.toLocaleLowerCase();
    if (wanted.has(name)) return true;
    for (const item of wanted) if (item.includes(name) || name.includes(item)) return true;
    return false;
  });
  if (exact.length > 0) return exact;
  return step.ingredients.map((name, i) => ({
    position: i,
    name,
    quantity: null,
    unit: null,
    display: null,
    category: "Sonstiges",
  }));
}

let sharedAudio: AudioContext | null = null;

function audioContext(): AudioContext | null {
  try {
    const Ctx = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    sharedAudio ??= new Ctx();
    return sharedAudio;
  } catch {
    return null;
  }
}

function primeAudio(): void {
  const ctx = audioContext();
  if (ctx?.state === "suspended") void ctx.resume().catch(() => undefined);
}

function playChime(): void {
  try {
    const ctx = audioContext();
    if (!ctx) return;
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.8);
    gain.connect(ctx.destination);
    for (const [at, freq] of [[0, 880], [0.18, 1174.66]] as const) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq;
      osc.connect(gain);
      osc.start(ctx.currentTime + at);
      osc.stop(ctx.currentTime + at + 0.22);
    }
  } catch {
    return;
  }
}

function mondayKeyToday(): string {
  const dt = new Date(`${todayKey()}T12:00:00Z`);
  const day = dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() + (day === 0 ? -6 : 1 - day));
  return dt.toISOString().slice(0, 10);
}

function sortedSteps(dish: Dish): RecipeStep[] {
  return [...dish.steps].sort((a, b) => a.order - b.order);
}

export function RecipeCookSheet({
  dish: initialDish,
  slotContext = null,
  onClose,
  onDishUpdated,
  onMarkedCooked,
}: {
  dish: Dish | null;
  slotContext?: { planId: string; slotId: string } | null;
  onClose: () => void;
  onDishUpdated?: (d: Dish) => void;
  onMarkedCooked?: () => void;
}) {
  const me = useMe();
  const [dish, setDish] = useState<Dish | null>(initialDish);
  const [mode, setMode] = useState<Mode>("overview");
  const [servings, setServings] = useState(initialDish?.servings ?? 2);
  const [have, setHave] = useState<Set<string>>(new Set());
  const [stepIndex, setStepIndex] = useState(0);
  const [timers, setTimers] = useState<Record<string, TimerState>>({});
  const [showAllIngredients, setShowAllIngredients] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shortcutLinkSeen, setShortcutLinkSeen] = useState(() => {
    try { return localStorage.getItem("yaren-timer-shortcut-seen") === "1"; } catch { return false; }
  });
  const touchStartX = useRef<number | null>(null);
  const openDishId = useRef<string | null>(initialDish?.id ?? null);

  useEffect(() => {
    setDish(initialDish);
    const nextId = initialDish?.id ?? null;
    if (openDishId.current === nextId) return;
    openDishId.current = nextId;
    setServings(initialDish?.servings ?? 2);
    setHave(new Set());
    setStepIndex(0);
    setTimers({});
    setMode("overview");
    setError(null);
    setNotice(null);
  }, [initialDish]);

  const steps = useMemo(() => (dish ? sortedSteps(dish) : []), [dish]);
  const activeStep = steps[Math.min(stepIndex, Math.max(0, steps.length - 1))];
  const activeTimer = activeStep?.timerSeconds ? timers[activeStep.id] : undefined;
  const runningTimers = Object.entries(timers).filter(([, t]) => t.running || t.done);

  useEffect(() => {
    if (!dish) return;
    let cancelled = false;
    let sentinel: WakeLockSentinelLike | null = null;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
    };
    nav.wakeLock?.request("screen").then((s) => {
      if (cancelled) void s.release().catch(() => undefined);
      else sentinel = s;
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      if (sentinel) void sentinel.release().catch(() => undefined);
    };
  }, [dish?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (mode !== "cook") return;
      if (e.key === "ArrowRight") setStepIndex((i) => Math.min(steps.length - 1, i + 1));
      if (e.key === "ArrowLeft") setStepIndex((i) => Math.max(0, i - 1));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mode, onClose, steps.length]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setTimers((cur) => {
        let changed = false;
        const next: Record<string, TimerState> = { ...cur };
        for (const [key, timer] of Object.entries(cur)) {
          if (!timer.running || timer.endsAt === null) continue;
          const remaining = Math.max(0, Math.ceil((timer.endsAt - Date.now()) / 1000));
          if (remaining === timer.remaining && remaining > 0) continue;
          changed = true;
          next[key] = {
            ...timer,
            remaining,
            endsAt: remaining > 0 ? timer.endsAt : null,
            running: remaining > 0,
            done: remaining === 0,
          };
        }
        return changed ? next : cur;
      });
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const freshlyDone = Object.entries(timers).find(([, t]) => t.done && !t.chimed);
    if (!freshlyDone) return;
    playChime();
    const [id] = freshlyDone;
    setTimers((cur) => cur[id] ? { ...cur, [id]: { ...cur[id]!, chimed: true } } : cur);
  }, [timers]);

  const gantt = useMemo(() => {
    if (!dish) return [];
    const timed = steps.filter((s) => s.startMinute !== null && s.durationMinute !== null);
    const maxEnd = Math.max(1, ...timed.map((s) => (s.startMinute ?? 0) + (s.durationMinute ?? 1)));
    const grouped = new Map<string, RecipeStep[]>();
    for (const step of timed) {
      const list = grouped.get(step.track) ?? [];
      list.push(step);
      grouped.set(step.track, list);
    }
    return [...grouped.entries()].map(([track, trackSteps]) => ({ track, trackSteps, maxEnd }));
  }, [dish, steps]);

  if (!dish) return null;

  const missingIngredients = dish.ingredients.filter((ing) => !have.has(ing.name));
  const total = totalMinutes(dish);

  function updateDish(next: Dish) {
    setDish(next);
    onDishUpdated?.(next);
  }

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function generateSteps() {
    if (!dish) return;
    await run(async () => {
      const next = await api.generateDishSteps(dish.id);
      updateDish(next);
      setNotice("Schritte und Timer sind bereit.");
    });
  }

  async function addMissingToShopping() {
    if (!dish || missingIngredients.length === 0) return;
    await run(async () => {
      await api.addRecipeIngredientsToShopping(missingIngredients.map((ing) => ({
        name: ing.name,
        qty: scaledIngredientText(ing, servings, dish.servings) || null,
        category: ing.category,
        sourceLabel: dish.name,
        dishId: dish.id,
        slotId: slotContext?.slotId ?? null,
      })));
      if (me) invalidateReyhan(me.id);
      setNotice(`${missingIngredients.length} fehlende Zutaten sind auf der Einkaufsliste.`);
    });
  }

  async function toggleFavorite() {
    if (!dish) return;
    await run(async () => {
      const next = await api.updateDish(dish.id, { favorite: !dish.favorite });
      updateDish(next);
    });
  }

  async function addToWeek() {
    if (!dish) return;
    await run(async () => {
      const existing = await api.getActiveMealPlan();
      const plan = existing ?? await api.createMealPlan({ title: "Diese Woche", startDate: mondayKeyToday() });
      await api.upsertMealSlots(plan.id, [{
        date: null,
        slot: "abend",
        title: dish.name,
        dishId: dish.id,
        tags: dish.tags,
        replace: true,
      }]);
      if (me) invalidateReyhan(me.id);
      setNotice("Im Wochenpool gemerkt.");
    });
  }

  function ensureTimer(step: RecipeStep): TimerState {
    return timers[step.id] ?? {
      remaining: step.timerSeconds ?? 0,
      total: step.timerSeconds ?? 0,
      endsAt: null,
      running: false,
      done: false,
      chimed: false,
      label: step.timerLabel ?? step.title,
    };
  }

  function startTimer(step: RecipeStep, restart = false) {
    const totalSeconds = step.timerSeconds ?? 0;
    if (totalSeconds <= 0) return;
    primeAudio();
    setTimers((cur) => {
      const old = cur[step.id];
      const remaining = restart || !old || old.done || old.remaining <= 0 ? totalSeconds : old.remaining;
      return {
        ...cur,
        [step.id]: {
          remaining,
          total: totalSeconds,
          endsAt: Date.now() + remaining * 1000,
          running: true,
          done: false,
          chimed: false,
          label: step.timerLabel ?? step.title,
        },
      };
    });
  }

  function pauseTimer(step: RecipeStep) {
    setTimers((cur) => {
      const timer = cur[step.id];
      if (!timer) return cur;
      const remaining = timer.running && timer.endsAt !== null
        ? Math.max(0, Math.ceil((timer.endsAt - Date.now()) / 1000))
        : timer.remaining;
      return { ...cur, [step.id]: { ...timer, remaining, endsAt: null, running: false } };
    });
  }

  function startAppleTimer(step: RecipeStep) {
    startTimer(step, true);
    const minutes = Math.max(1, Math.round((step.timerSeconds ?? 60) / 60));
    window.location.href = `shortcuts://run-shortcut?name=Yaren%20Timer&input=text&text=${minutes}`;
  }

  function markShortcutSeen() {
    setShortcutLinkSeen(true);
    try { localStorage.setItem("yaren-timer-shortcut-seen", "1"); } catch { return; }
  }

  async function finishCooked() {
    if (!slotContext) {
      onClose();
      return;
    }
    let finished = false;
    await run(async () => {
      await api.logActualMeal(slotContext.planId, slotContext.slotId, { status: "cooked" });
      if (me) invalidateReyhan(me.id);
      onMarkedCooked?.();
      finished = true;
    });
    if (finished) onClose();
  }

  function goNext() {
    setStepIndex((i) => Math.min(steps.length - 1, i + 1));
  }

  function goBack() {
    setStepIndex((i) => Math.max(0, i - 1));
  }

  const sheet = (
    <>
      <div className="rh-sheetscrim" onClick={onClose} />
      <div className="rh-recipesheet" role="dialog" aria-modal="true" aria-label={dish.name}>
        <div className="rh-sheethead">
          <div className="rh-sheettitle">{dish.name}</div>
          <button type="button" className="rh-iconbtn" aria-label="Schließen" onClick={onClose}>×</button>
        </div>
        <div className="rh-sheetbody">
          <div className="rh-seg" role="tablist" aria-label="Rezeptansicht">
            <button type="button" className={mode === "overview" ? "on" : ""} onClick={() => setMode("overview")}>Übersicht</button>
            <button type="button" className={mode === "cook" ? "on" : ""} onClick={() => setMode("cook")}>Kochmodus</button>
          </div>

          {mode === "overview" ? (
            <div className="rh-recipehero">
              <span className="rh-sourcebadge">{dish.favorite ? "Favorit" : sourceLabel(dish.source)}{dish.sourceAuthor ? ` · ${dish.sourceAuthor}` : ""}</span>
              <div className="rh-recipetitle">{dish.name}</div>
              <div className="rh-meta">
                {total !== null && <span>{total} Min gesamt</span>}
                {dish.timesCooked > 0 && <span>· {dish.timesCooked}× gekocht</span>}
                {dish.tags.slice(0, 4).map((tag) => <span key={tag}>· {tag}</span>)}
              </div>
              {dish.description && <div className="rh-subtitle">{dish.description}</div>}

              <div style={{ marginTop: 10 }}>
                <span className="rh-label">Portionen</span>
                <div className="rh-stepper" aria-label="Portionen anpassen">
                  <button type="button" aria-label="Weniger Portionen" onClick={() => setServings((n) => clampServings(n - 1))}>−</button>
                  <span>{servings}</span>
                  <button type="button" aria-label="Mehr Portionen" onClick={() => setServings((n) => clampServings(n + 1))}>+</button>
                </div>
              </div>

              <div>
                <div className="rh-dinnerhead" style={{ marginTop: 14 }}>
                  <div>
                    <div className="rh-eyebrow">Zutaten</div>
                    <div className="rh-note">Tippe ab, was du schon zu Hause hast.</div>
                  </div>
                  <span className="rh-tag">{missingIngredients.length} fehlen</span>
                </div>
                <div className="rh-inglist">
                  {dish.ingredients.map((ing) => {
                    const key = ing.name;
                    const owned = have.has(key);
                    const qty = scaledIngredientText(ing, servings, dish.servings);
                    return (
                      <div
                        key={`${ing.position}-${ing.name}`}
                        className={`rh-ingrow${owned ? " have" : ""}`}
                        role="checkbox"
                        aria-checked={owned}
                        tabIndex={0}
                        onClick={() => setHave((cur) => {
                          const next = new Set(cur);
                          if (next.has(key)) next.delete(key);
                          else next.add(key);
                          return next;
                        })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setHave((cur) => {
                              const next = new Set(cur);
                              if (next.has(key)) next.delete(key);
                              else next.add(key);
                              return next;
                            });
                          }
                        }}
                      >
                        <span className="rh-ingcheck">{owned ? "✓" : ""}</span>
                        <span className="rh-ingname">{ing.name}{ing.optional ? " · optional" : ""}</span>
                        {qty && <span className="rh-ingqty">{qty}</span>}
                      </div>
                    );
                  })}
                  {dish.ingredients.length === 0 && <div className="rh-note">Noch keine Zutaten hinterlegt.</div>}
                </div>
              </div>

              {gantt.length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <div className="rh-eyebrow">Parallel kochen</div>
                  <div className="rh-gantt">
                    {gantt.map((row) => (
                      <div className="rh-ganttrow" key={row.track}>
                        <div className="rh-ganttlabel">{row.track}</div>
                        <div className="rh-gantttrack">
                          {row.trackSteps.map((step) => {
                            const start = step.startMinute ?? 0;
                            const duration = step.durationMinute ?? 1;
                            return (
                              <span
                                className="rh-ganttbar"
                                key={step.id}
                                title={`${step.title} · ${duration} Min`}
                                style={{ left: `${(start / row.maxEnd) * 100}%`, width: `${Math.max(5, (duration / row.maxEnd) * 100)}%` }}
                              />
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {steps.length === 0 && (
                <div className="rh-drawer" style={{ marginTop: 16 }}>
                  <h4>Noch kein Kochmodus</h4>
                  <div className="rh-note">Reyhan kann aus Zutaten und Beschreibung klare Schritte, parallele Spuren und Timer machen.</div>
                  <button type="button" className="rh-btn primary" style={{ marginTop: 10 }} disabled={busy} onClick={() => void generateSteps()}>Schritte & Timer mit Reyhan erstellen</button>
                </div>
              )}

              <div className="rh-actions">
                <button type="button" className="rh-btn primary" disabled={steps.length === 0} onClick={() => setMode("cook")}>Kochmodus starten ▶</button>
                <button type="button" className="rh-btn soft" disabled={busy} onClick={() => void toggleFavorite()}>{dish.favorite ? "★ Favorit" : "★ Favorit werden"}</button>
                <button type="button" className="rh-btn soft" disabled={busy} onClick={() => void addToWeek()}>+ In Woche</button>
                <button type="button" className="rh-btn blue" disabled={busy || missingIngredients.length === 0} onClick={() => void addMissingToShopping()}>+ {missingIngredients.length} Fehlende auf Einkaufsliste</button>
              </div>
            </div>
          ) : steps.length === 0 ? (
            <div className="rh-empty">
              <h3>Kochmodus braucht erst Schritte</h3>
              <p>Einmal erstellt, bleiben sie am Gericht gespeichert.</p>
              <button type="button" className="rh-btn primary" disabled={busy} onClick={() => void generateSteps()}>Schritte & Timer mit Reyhan erstellen</button>
            </div>
          ) : activeStep ? (
            <div>
              {runningTimers.length > 0 && (
                <div className="rh-timerbar" aria-label="Aktive Timer">
                  {runningTimers.map(([id, timer]) => (
                    <span className="rh-timerpill" key={id}>{timer.label} · {formatTimer(timer.remaining)}{timer.done ? " · fertig" : ""}</span>
                  ))}
                </div>
              )}
              <div className="rh-progress" aria-label="Schrittfortschritt">
                {steps.map((step, i) => (
                  <button type="button" key={step.id} className={`${i < stepIndex ? "done" : ""}${i === stepIndex ? " on" : ""}`} aria-label={`Schritt ${i + 1}`} onClick={() => setStepIndex(i)} />
                ))}
              </div>
              <div
                className="rh-cookcard"
                onTouchStart={(e) => { touchStartX.current = e.touches[0]?.clientX ?? null; }}
                onTouchEnd={(e) => {
                  const start = touchStartX.current;
                  touchStartX.current = null;
                  const end = e.changedTouches[0]?.clientX;
                  if (start === null || end === undefined) return;
                  const delta = end - start;
                  if (delta < -55) goNext();
                  else if (delta > 55) goBack();
                }}
              >
                <div className="rh-cookstepno">Schritt {stepIndex + 1} von {steps.length}</div>
                <div className="rh-cooktitle">{activeStep.title}</div>
                <div className="rh-trackbadges">
                  <span className="rh-tag">{activeStep.track}</span>
                  {activeStep.parallelHint && <span className="rh-tag">⚡ {activeStep.parallelHint}</span>}
                </div>
                <div className="rh-cookinstruction">{activeStep.instruction}</div>
                {stepIngredients(activeStep, dish).length > 0 && (
                  <div className="rh-stepings">
                    {stepIngredients(activeStep, dish).map((ing) => {
                      const qty = scaledIngredientText(ing, servings, dish.servings);
                      return <span className="rh-steping" key={`${activeStep.id}-${ing.name}`}>{ing.name}{qty ? ` · ${qty}` : ""}</span>;
                    })}
                  </div>
                )}
                <button type="button" className="rh-link" style={{ marginTop: 14 }} onClick={() => setShowAllIngredients((v) => !v)}>Alle Zutaten {showAllIngredients ? "ausblenden" : "ansehen"}</button>
                {showAllIngredients && (
                  <div className="rh-drawer">
                    {dish.ingredients.map((ing) => {
                      const qty = scaledIngredientText(ing, servings, dish.servings);
                      return <div className="rh-note" key={`all-${ing.position}-${ing.name}`}>{ing.name}{qty ? ` · ${qty}` : ""}</div>;
                    })}
                  </div>
                )}

                {(activeStep.timerSeconds ?? 0) > 0 && (
                  <div className="rh-timerbox">
                    <div className="rh-eyebrow">Timer · {activeStep.timerLabel ?? activeStep.title}</div>
                    <div className="rh-timertime">{formatTimer((activeTimer ?? ensureTimer(activeStep)).remaining)}</div>
                    <div className="rh-buttonrow">
                      {(activeTimer ?? ensureTimer(activeStep)).running ? (
                        <button type="button" className="rh-btn small soft" onClick={() => pauseTimer(activeStep)}>⏸ Pause</button>
                      ) : (
                        <button type="button" className="rh-btn small primary" onClick={() => startTimer(activeStep)}>▶ Im Browser starten</button>
                      )}
                      <button type="button" className="rh-btn small soft" onClick={() => startAppleTimer(activeStep)}> Apple Timer ({Math.max(1, Math.round((activeStep.timerSeconds ?? 60) / 60))} Min)</button>
                    </div>
                    {!DEMO && !shortcutLinkSeen && (
                      <a className="rh-link" href="/api/reyhan/shortcuts/timer.shortcut" onClick={markShortcutSeen} style={{ display: "inline-flex", marginTop: 8 }}>
                        Yaren Timer Kurzbefehl installieren
                      </a>
                    )}
                  </div>
                )}
              </div>
              <div className="rh-cooknav">
                <button type="button" className="rh-btn soft" disabled={stepIndex === 0} onClick={goBack}>← Zurück</button>
                {stepIndex < steps.length - 1 ? (
                  <button type="button" className="rh-btn primary" onClick={goNext}>Weiter →</button>
                ) : (
                  <button type="button" className="rh-btn primary" disabled={busy} onClick={() => void finishCooked()}>✓ Fertig gekocht</button>
                )}
              </div>
            </div>
          ) : null}

          {notice && <div className="rh-card soft" style={{ marginTop: 12 }}><div className="rh-note">{notice}</div></div>}
          {error && <div className="rh-error" role="alert" style={{ marginTop: 12 }}>{error}</div>}
        </div>
      </div>
    </>
  );

  return createPortal(sheet, document.body);
}
