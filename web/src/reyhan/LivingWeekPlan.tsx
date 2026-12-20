import { useEffect, useMemo, useState } from "react";
import type {
  DishIngredient,
  LogActualMealResponse,
  MealPlan,
  MealPlanSlot,
  ShoppingReconcileDiff,
  SlotAlternativeOption,
} from "../../../shared/types";
import { api } from "../api";
import { todayKey } from "../format";
import { useMe } from "../me-store";
import { useQuery } from "../query-cache";
import { invalidateReyhan, reyhanPlanKey } from "../queries";
import "./reyhan.css";

const WEEKDAY_DE = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const REALITY_CHIPS = ["Pizza bestellt", "Reste gegessen", "Kühlschrank-Pasta", "Auswärts"];

type BumpMode = "tomorrow" | "pool" | "drop";

function addDaysKey(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, (d ?? 1) + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function mondayOf(key: string): string {
  const dt = new Date(`${key}T12:00:00Z`);
  const day = dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() + (day === 0 ? -6 : 1 - day));
  return dt.toISOString().slice(0, 10);
}

function weekdayShort(key: string): string {
  const dt = new Date(`${key}T12:00:00Z`);
  return WEEKDAY_DE[dt.getUTCDay()] ?? "";
}

function dayNum(key: string): string {
  return String(Number(key.slice(-2)));
}

function dinnerSlot(slots: MealPlanSlot[], date: string): MealPlanSlot | undefined {
  const todays = slots.filter((s) => s.date === date);
  return todays.find((s) => s.slot === "abend") ?? todays[0];
}

function statusLabel(status: MealPlanSlot["status"]): string {
  switch (status) {
    case "cooked": return "Gekocht";
    case "improvised": return "Anders gegessen";
    case "ate_out": return "Auswärts";
    case "skipped": return "Übersprungen";
    default: return "Geplant";
  }
}

function effortLabel(effort?: string): string {
  if (effort === "quick") return "Schnell";
  if (effort === "weekend") return "Wochenende";
  return "Normal";
}

function ingredientPayload(ingredients: Omit<DishIngredient, "position">[] | DishIngredient[]) {
  return ingredients.map((ing) => ({
    name: ing.name,
    quantity: ing.quantity,
    unit: ing.unit,
    display: ing.display,
    category: ing.category,
    optional: ing.optional,
  }));
}

function diffCounts(diff: ShoppingReconcileDiff) {
  return {
    add: diff.add.length + diff.update.length,
    remove: diff.remove.length,
    keep: diff.keep.length,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Das hat nicht geklappt.";
}

export function LivingWeekPlan({
  compact = false,
  onOpenCook,
  onAskReyhan,
  onPlanMutated,
}: {
  compact?: boolean;
  onOpenCook?: (dishOrSlot: { dishId?: string | null; title: string; slotId?: string; planId?: string }) => void;
  onAskReyhan?: (prefill: string) => void;
  onPlanMutated?: () => void;
}) {
  const me = useMe();
  const personId = me?.id ?? "";
  const planQuery = useQuery(me ? reyhanPlanKey(me.id) : null, () => api.getActiveMealPlan());
  const plan = planQuery.data ?? null;
  const [selectedDate, setSelectedDate] = useState(todayKey());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [swapSource, setSwapSource] = useState<string | null>(null);
  const [realityOpen, setRealityOpen] = useState(false);
  const [realityText, setRealityText] = useState("");
  const [bumpMode, setBumpMode] = useState<BumpMode>("tomorrow");
  const [logToNar, setLogToNar] = useState(true);
  const [leftoverPrompt, setLeftoverPrompt] = useState(false);
  const [alternativesOpen, setAlternativesOpen] = useState(false);
  const [alternatives, setAlternatives] = useState<SlotAlternativeOption[] | null>(null);
  const [alternativesLoading, setAlternativesLoading] = useState(false);
  const [shoppingDiff, setShoppingDiff] = useState<ShoppingReconcileDiff | null>(null);
  const [poolAddOpen, setPoolAddOpen] = useState(false);
  const [poolTitle, setPoolTitle] = useState("");
  const [emptyDish, setEmptyDish] = useState("");

  const dates = useMemo(() => {
    const start = plan?.startDate ?? mondayOf(selectedDate);
    return Array.from({ length: 7 }, (_, i) => addDaysKey(start, i));
  }, [plan?.startDate, selectedDate]);

  useEffect(() => {
    if (!plan) return;
    const today = todayKey();
    const end = addDaysKey(plan.startDate, 6);
    setSelectedDate(today >= plan.startDate && today <= end ? today : plan.startDate);
  }, [plan?.id, plan?.startDate]);

  const slots = plan?.slots ?? [];
  const focused = dinnerSlot(slots, selectedDate);
  const poolSlots = slots.filter((s) => s.date === null).sort((a, b) => a.position - b.position);

  async function acceptPlan(next: MealPlan, diff?: ShoppingReconcileDiff | null) {
    if (personId) {
      invalidateReyhan(personId);
      planQuery.mutate(next);
    }
    if (diff && (diff.add.length || diff.remove.length || diff.update.length)) setShoppingDiff(diff);
    onPlanMutated?.();
  }

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function createPlanIfNeeded(): Promise<MealPlan> {
    if (plan) return plan;
    const created = await api.createMealPlan({ title: "Diese Woche", startDate: dates[0] ?? todayKey() });
    await acceptPlan(created);
    return created;
  }

  function openAlternatives() {
    if (!plan || !focused) return;
    setAlternativesOpen(true);
    setAlternatives(null);
    setAlternativesLoading(true);
    api.getSlotAlternatives(plan.id, focused.id).then(
      (res) => setAlternatives(res.options.slice(0, 3)),
      (e) => setError(errorText(e)),
    ).finally(() => setAlternativesLoading(false));
  }

  async function markCooked(withLeftovers = false) {
    if (!plan || !focused) return;
    await run(async () => {
      if (focused.status === "cooked" && !withLeftovers) {
        const next = await api.updateMealSlot(plan.id, focused.id, { status: "planned" });
        await acceptPlan(next);
        setLeftoverPrompt(false);
        return;
      }
      const res = await api.logActualMeal(plan.id, focused.id, { status: "cooked", hasLeftovers: withLeftovers });
      await acceptPlan(res.plan, res.shoppingDiff);
      setLeftoverPrompt(!withLeftovers);
    });
  }

  async function submitReality() {
    if (!plan || !focused) return;
    const text = realityText.trim() || REALITY_CHIPS[0]!;
    const status = text === "Auswärts" ? "ate_out" : "improvised";
    await run(async () => {
      const res: LogActualMealResponse = await api.logActualMeal(plan.id, focused.id, {
        status,
        actualText: text,
        bumpMode,
        logToNar,
      });
      await acceptPlan(res.plan, res.shoppingDiff);
      setRealityOpen(false);
      setRealityText("");
    });
  }

  async function chooseSwapDay(date: string) {
    if (!plan || !focused || !swapSource) {
      setSwapSource(focused?.id ?? null);
      return;
    }
    if (date === selectedDate) {
      setSwapSource(null);
      return;
    }
    const other = dinnerSlot(slots, date);
    await run(async () => {
      const next = other
        ? await api.swapMealSlots(plan.id, focused.id, other.id)
        : await api.moveMealSlot(plan.id, focused.id, { date, mode: "move" });
      await acceptPlan(next);
      setSelectedDate(date);
      setSwapSource(null);
    });
  }

  async function saveAlternative(option: SlotAlternativeOption) {
    await run(async () => {
      await api.createDish({
        name: option.name,
        tags: option.tags,
        effort: option.effort,
        prepMinutes: option.prepMinutes,
        cookMinutes: option.cookMinutes,
        ingredients: ingredientPayload(option.ingredients),
        source: "reyhan",
      });
      if (personId) invalidateReyhan(personId);
    });
  }

  async function planAlternative(option: SlotAlternativeOption) {
    if (!plan || !focused) return;
    await run(async () => {
      let dishId = option.dishId;
      if (!dishId) {
        const dish = await api.createDish({
          name: option.name,
          tags: option.tags,
          effort: option.effort,
          prepMinutes: option.prepMinutes,
          cookMinutes: option.cookMinutes,
          ingredients: ingredientPayload(option.ingredients),
          source: "reyhan",
        });
        dishId = dish.id;
      }
      const next = await api.updateMealSlot(plan.id, focused.id, { dishId, title: option.name });
      await acceptPlan(next);
      setAlternativesOpen(false);
    });
  }

  async function rememberDish() {
    if (!plan || !focused) return;
    await run(async () => {
      if (focused.dishId) {
        await api.updateDish(focused.dishId, { favorite: !focused.dishFavorite });
      } else {
        const dish = await api.createDish({
          name: focused.title,
          tags: focused.tags,
          ingredients: ingredientPayload(focused.ingredients),
          source: "reyhan",
          favorite: true,
        });
        const next = await api.updateMealSlot(plan.id, focused.id, { dishId: dish.id });
        await acceptPlan(next);
        return;
      }
      const fresh = await api.getActiveMealPlan();
      if (fresh) await acceptPlan(fresh);
    });
  }

  async function movePoolSlot(slot: MealPlanSlot) {
    if (!plan) return;
    await run(async () => {
      const next = await api.moveMealSlot(plan.id, slot.id, { date: selectedDate, mode: "replace" });
      await acceptPlan(next);
    });
  }

  async function addPoolSlot() {
    const title = poolTitle.trim();
    if (!title) return;
    await run(async () => {
      const target = await createPlanIfNeeded();
      const next = await api.upsertMealSlots(target.id, [{ date: null, slot: "abend", title, replace: true }]);
      await acceptPlan(next);
      setPoolTitle("");
      setPoolAddOpen(false);
    });
  }

  async function addToday() {
    const title = emptyDish.trim();
    if (!title) return;
    await run(async () => {
      const target = await createPlanIfNeeded();
      const next = await api.upsertMealSlots(target.id, [{ date: todayKey(), slot: "abend", title, time: "18:30", replace: true }]);
      await acceptPlan(next);
      setEmptyDish("");
    });
  }

  async function reconcile(mode: "preview" | "apply" | "add_only") {
    if (!plan) return;
    await run(async () => {
      const res = await api.reconcileShopping({ planId: plan.id, mode });
      if (mode === "preview") setShoppingDiff(res.diff);
      else {
        setShoppingDiff(null);
        if (personId) invalidateReyhan(personId);
      }
    });
  }

  async function undo() {
    if (!plan) return;
    await run(async () => {
      const next = await api.undoMealPlan(plan.id);
      await acceptPlan(next);
      setShoppingDiff(null);
    });
  }

  if (!me) return null;

  if (planQuery.loading && !plan) {
    return (
      <section className={`reyhan-screen${compact ? " compact" : ""}`}>
        <div className="rh-card"><div className="rh-subtitle">Wochenplan wird geladen …</div></div>
      </section>
    );
  }

  if (!plan) {
    return (
      <section className={`reyhan-screen${compact ? " compact" : ""}`}>
        <div className="rh-card rh-empty">
          <h2>Noch kein lebendiger Wochenplan</h2>
          <p>Reyhan plant mit dir eine Woche, die sich ohne schlechtes Gewissen an echte Tage anpasst.</p>
          <div className="rh-buttonrow">
            <button type="button" className="rh-btn primary" onClick={() => onAskReyhan?.("Plane mit mir die Woche. Berücksichtige unsere Vorlieben, Reste und diese Woche im Pool.")}>Wochenplan mit Reyhan planen</button>
          </div>
          <div className="rh-capturebar" style={{ width: "100%", maxWidth: 420 }}>
            <input className="rh-input" value={emptyDish} onChange={(e) => setEmptyDish(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void addToday(); }} placeholder="Gericht für heute …" />
            <button type="button" className="rh-btn soft" disabled={busy || !emptyDish.trim()} onClick={() => void addToday()}>+ Gericht für heute hinzufügen</button>
          </div>
          {(error || planQuery.error) && <div className="rh-error" role="alert">{error ?? planQuery.error?.message}</div>}
        </div>
      </section>
    );
  }

  const counts = shoppingDiff ? diffCounts(shoppingDiff) : null;

  return (
    <section className={`reyhan-screen${compact ? " compact" : ""}`}>
      <div className="rh-card">
        <div className="rh-dinnerhead">
          <div>
            <div className="rh-eyebrow">Reyhan · Diese Woche</div>
            <div className="rh-title">{plan.title}</div>
            <div className="rh-subtitle">{plan.subtitle || "Tippe einen Tag an. Tauschen, verschieben und ehrlich essen ist immer erlaubt."}</div>
          </div>
          {plan.canUndo && <button type="button" className="rh-btn small soft" disabled={busy} onClick={() => void undo()}>Rückgängig</button>}
        </div>

        <div className="rh-daystrip" aria-label="Wochentage">
          {dates.map((date) => {
            const slot = dinnerSlot(slots, date);
            const interactiveTarget = swapSource !== null && date !== selectedDate;
            return (
              <button
                type="button"
                key={date}
                className={`rh-daypill${date === todayKey() ? " today" : ""}${date === selectedDate ? " selected" : ""}${interactiveTarget ? " target" : ""}`}
                onClick={() => {
                  if (swapSource) void chooseSwapDay(date);
                  else setSelectedDate(date);
                }}
                aria-pressed={date === selectedDate}
              >
                <span className="day">{weekdayShort(date)}</span>
                <span className="num">{dayNum(date)}</span>
                <span className={`rh-daydot${slot ? ` ${slot.status}` : ""}`} aria-hidden="true" />
              </button>
            );
          })}
        </div>

        {focused ? (
          <article className="rh-card soft" aria-label="Ausgewähltes Abendessen">
            <div className="rh-dinnerhead">
              <div>
                <div className="rh-title">{focused.status === "improvised" && focused.actualText ? focused.actualText : focused.title}</div>
                <div className="rh-meta">
                  <span>{weekdayShort(selectedDate)} · Abendessen</span>
                  {focused.time && <span>· {focused.time}</span>}
                  {focused.hasRecipeSteps && <span>· Rezept bereit</span>}
                </div>
              </div>
              <span className={`rh-status ${focused.status}`}>{statusLabel(focused.status)}</span>
            </div>
            {focused.status === "improvised" && focused.actualText && (
              <div className="rh-actual">
                <strong>{focused.actualText}</strong>
                <span>statt {focused.title}{focused.note ? ` · ${focused.note}` : ""}</span>
              </div>
            )}
            {focused.note && focused.status !== "improvised" && <div className="rh-subtitle">{focused.note}</div>}
            {focused.tags.length > 0 && (
              <div className="rh-tags">{focused.tags.map((tag) => <span className="rh-tag" key={tag}>{tag}</span>)}</div>
            )}
            {leftoverPrompt && focused.status === "cooked" && (
              <div className="rh-chipgrid">
                <button type="button" className="rh-chip choice" disabled={busy} onClick={() => void markCooked(true)}>Reste für morgen?</button>
              </div>
            )}
            <div className="rh-actions">
              <button type="button" className={`rh-btn small ${focused.status === "cooked" ? "success" : "soft"}`} disabled={busy} onClick={() => void markCooked()}>
                {focused.status === "cooked" ? "✓ Gekocht" : "Gekocht"}
              </button>
              <button type="button" className="rh-btn small soft" disabled={busy} onClick={() => setRealityOpen((v) => !v)}>Anders gegessen</button>
              <button type="button" className={`rh-btn small ${swapSource ? "blue" : "soft"}`} disabled={busy} onClick={() => setSwapSource(swapSource ? null : focused.id)}>Tauschen</button>
              <button type="button" className="rh-btn small soft" disabled={busy} onClick={openAlternatives}>Alternative ↻</button>
              <button type="button" className="rh-btn small soft" disabled={busy} onClick={() => void rememberDish()}>{focused.dishFavorite ? "★ Gemerkt" : "★ Merken"}</button>
              <button type="button" className="rh-btn small primary" disabled={busy} onClick={() => onOpenCook?.({ dishId: focused.dishId, title: focused.title, slotId: focused.id, planId: plan.id })}>Kochen ▶</button>
            </div>

            {swapSource && <div className="rh-note" style={{ marginTop: 10 }}>Tippe oben einen anderen Tag an, um zu tauschen oder zu verschieben.</div>}

            {realityOpen && (
              <div className="rh-drawer">
                <h4>Was habt ihr wirklich gegessen?</h4>
                <div className="rh-chipgrid">
                  {REALITY_CHIPS.map((chip) => (
                    <button type="button" key={chip} className={`rh-chip choice${realityText === chip ? " on" : ""}`} onClick={() => setRealityText(chip)}>{chip}</button>
                  ))}
                </div>
                <input className="rh-input" value={realityText} onChange={(e) => setRealityText(e.target.value)} placeholder="Zum Beispiel Pasta mit dem, was noch da war" />
                <span className="rh-label">Was passiert mit {focused.title}?</span>
                <div className="rh-chipgrid">
                  <button type="button" className={`rh-chip choice${bumpMode === "tomorrow" ? " on" : ""}`} onClick={() => setBumpMode("tomorrow")}>Auf morgen schieben</button>
                  <button type="button" className={`rh-chip choice${bumpMode === "pool" ? " on" : ""}`} onClick={() => setBumpMode("pool")}>Zurück in Pool</button>
                  <button type="button" className={`rh-chip choice${bumpMode === "drop" ? " on" : ""}`} onClick={() => setBumpMode("drop")}>Streichen</button>
                </div>
                <label className="rh-checkline">
                  <input type="checkbox" checked={logToNar} onChange={(e) => setLogToNar(e.target.checked)} />
                  Auch bei Nar eintragen
                </label>
                <div className="rh-buttonrow">
                  <button type="button" className="rh-btn primary" disabled={busy} onClick={() => void submitReality()}>Eintragen</button>
                  <button type="button" className="rh-btn ghost" onClick={() => setRealityOpen(false)}>Abbrechen</button>
                </div>
              </div>
            )}

            {alternativesOpen && (
              <div className="rh-drawer">
                <h4>Drei ruhige Alternativen</h4>
                {alternativesLoading && <div className="rh-note">Reyhan schaut in Vorrat, Vorlieben und Wochenrhythmus …</div>}
                {!alternativesLoading && alternatives?.length === 0 && <div className="rh-note">Gerade keine Alternative gefunden.</div>}
                {alternatives?.map((option) => (
                  <div className="rh-alt" key={`${option.dishId ?? "new"}-${option.name}`}>
                    <div>
                      <div className="rh-altname">{option.name}</div>
                      <div className="rh-altwhy">{option.why}</div>
                      <div className="rh-meta">
                        <span>{effortLabel(option.effort)}</span>
                        {option.cookMinutes !== null && <span>· {option.cookMinutes} Min</span>}
                        {option.tags.slice(0, 3).map((tag) => <span key={tag}>· {tag}</span>)}
                      </div>
                    </div>
                    <div className="rh-buttonrow">
                      <button type="button" className="rh-btn small primary" disabled={busy} onClick={() => void planAlternative(option)}>Einplanen</button>
                      {!option.saved && <button type="button" className="rh-btn small soft" disabled={busy} onClick={() => void saveAlternative(option)}>★ Merken</button>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </article>
        ) : (
          <div className="rh-card soft">
            <div className="rh-title">Kein Abendessen an diesem Tag</div>
            <div className="rh-subtitle">Ein freier Tag darf frei bleiben. Oder schiebe etwas aus dem Pool hierhin.</div>
          </div>
        )}
      </div>

      <div className="rh-card">
        <div className="rh-dinnerhead">
          <div>
            <div className="rh-eyebrow">Diese Woche im Pool</div>
            <div className="rh-subtitle">Unverplante Gerichte warten hier, bis der richtige Tag kommt.</div>
          </div>
          <button type="button" className="rh-btn small soft" onClick={() => setPoolAddOpen((v) => !v)}>+ In Pool</button>
        </div>
        {poolAddOpen && (
          <div className="rh-capturebar" style={{ marginTop: 12 }}>
            <input className="rh-input" value={poolTitle} onChange={(e) => setPoolTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void addPoolSlot(); }} placeholder="Gericht in den Pool …" />
            <button type="button" className="rh-btn primary" disabled={busy || !poolTitle.trim()} onClick={() => void addPoolSlot()}>Hinzufügen</button>
          </div>
        )}
        <div className="rh-pool" style={{ marginTop: 12 }}>
          {poolSlots.length === 0 && <div className="rh-note">Der Pool ist leer.</div>}
          {poolSlots.map((slot) => (
            <div className="rh-poolrow" key={slot.id}>
              <span className="rh-poolname">{slot.title}</span>
              <button type="button" className="rh-btn small soft" disabled={busy} onClick={() => void movePoolSlot(slot)}>→ {weekdayShort(selectedDate)}</button>
            </div>
          ))}
        </div>
      </div>

      <div className={`rh-card${shoppingDiff ? " rh-diff" : ""}`}>
        <div className="rh-diff-head">
          <div>
            <div className="rh-eyebrow">Einkaufsliste</div>
            <div className="rh-subtitle">Planänderungen werden nie still an abgehakten oder manuellen Einträgen vorbeigemacht.</div>
          </div>
          {!shoppingDiff && <button type="button" className="rh-btn small soft" disabled={busy} onClick={() => void reconcile("preview")}>Einkaufsliste abgleichen</button>}
        </div>
        {shoppingDiff && counts && (
          <>
            <div className="rh-diffcounts">
              <span className="rh-count remove">− {counts.remove} entfernt</span>
              <span className="rh-count add">+ {counts.add} neu</span>
              <span className="rh-count keep">✓ {counts.keep} behalten (abgehakt/manuell)</span>
            </div>
            <div className="rh-diffdetails">
              {shoppingDiff.remove.slice(0, 3).map((x) => <div key={`r-${x.itemId ?? x.name}`}>− {x.name}{x.qty ? ` · ${x.qty}` : ""}</div>)}
              {shoppingDiff.add.slice(0, 3).map((x) => <div key={`a-${x.name}`}>+ {x.name}{x.qty ? ` · ${x.qty}` : ""}</div>)}
              {shoppingDiff.unresolvedPastSlots.length > 0 && <div>{shoppingDiff.unresolvedPastSlots.length} vergangener Slot bleibt unangetastet.</div>}
            </div>
            <div className="rh-actions">
              <button type="button" className="rh-btn small primary" disabled={busy} onClick={() => void reconcile("apply")}>Übernehmen</button>
              <button type="button" className="rh-btn small soft" disabled={busy} onClick={() => void reconcile("add_only")}>Nur ergänzen</button>
              <button type="button" className="rh-btn small ghost" onClick={() => setShoppingDiff(null)}>Liste lassen</button>
            </div>
          </>
        )}
      </div>

      {(error || planQuery.error) && <div className="rh-error" role="alert">{error ?? planQuery.error?.message}</div>}
    </section>
  );
}
