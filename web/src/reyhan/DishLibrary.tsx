import { useEffect, useMemo, useState } from "react";
import type { CreateDishRequest, Dish, FoodPref, ImportRecipeResponse, MealPlan } from "../../../shared/types";
import { api, DEMO } from "../api";
import { todayKey } from "../format";
import { useMe } from "../me-store";
import { useQuery } from "../query-cache";
import { invalidateReyhan, peopleKey, reyhanDishesKey, reyhanPlanKey, reyhanPrefsKey } from "../queries";
import "./reyhan.css";

type Filter = "all" | "favorites" | "quick" | "leftovers";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "Alle" },
  { id: "favorites", label: "★ Favoriten" },
  { id: "quick", label: "Schnell" },
  { id: "leftovers", label: "Reste" },
];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Das hat nicht geklappt.";
}

function minutes(dish: Dish): string | null {
  const total = (dish.prepMinutes ?? 0) + (dish.cookMinutes ?? 0);
  return total > 0 ? `${total} Min` : null;
}

function lastCookedLabel(iso: string | null): string {
  if (!iso) return "Noch nie gekocht";
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86400000));
  if (days === 0) return "Heute gekocht";
  if (days === 1) return "Gestern gekocht";
  if (days < 7) return `Vor ${days} Tagen gekocht`;
  const weeks = Math.floor(days / 7);
  return weeks === 1 ? "Vor 1 Woche gekocht" : `Vor ${weeks} Wochen gekocht`;
}

function mondayOf(key: string): string {
  const dt = new Date(`${key}T12:00:00Z`);
  const day = dt.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

function addDaysKey(key: string, days: number): string {
  const dt = new Date(`${key}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function weekdayShort(key: string): string {
  return ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"][new Date(`${key}T12:00:00Z`).getUTCDay()] ?? "";
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Das Foto konnte nicht gelesen werden."));
    reader.readAsDataURL(file);
  });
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

export function DishLibrary({
  compact = false,
  initialImportUrl = null,
  onOpenRecipe,
  onPlanned,
}: {
  compact?: boolean;
  initialImportUrl?: string | null;
  onOpenRecipe?: (dish: Dish) => void;
  onPlanned?: () => void;
}) {
  const me = useMe();
  const [filter, setFilter] = useState<Filter>("all");
  const params = useMemo(() => {
    if (filter === "favorites") return { favorite: true };
    if (filter === "quick") return { effort: "quick" as const };
    if (filter === "leftovers") return { tag: "Reste" };
    return undefined;
  }, [filter]);
  const dishesQuery = useQuery(me ? reyhanDishesKey(me.id, params) : null, () => api.listDishes(params));
  const prefsQuery = useQuery(me ? reyhanPrefsKey(me.id) : null, () => api.listFoodPrefs());
  const planQuery = useQuery(me ? reyhanPlanKey(me.id) : null, () => api.getActiveMealPlan());
  const peopleQuery = useQuery(me ? peopleKey(me.id) : null, () => api.people());

  const [quickName, setQuickName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(!!initialImportUrl);
  const [importUrl, setImportUrl] = useState(initialImportUrl ?? "");
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [caption, setCaption] = useState("");
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportRecipeResponse | null>(null);
  const [planningDishId, setPlanningDishId] = useState<string | null>(null);
  const [prefText, setPrefText] = useState("");

  useEffect(() => {
    if (initialImportUrl) {
      setImportUrl(initialImportUrl);
      setImportOpen(true);
    }
  }, [initialImportUrl]);

  const dishes = dishesQuery.data ?? [];
  const prefs = prefsQuery.data ?? [];
  const people = peopleQuery.data ?? [];
  const personName = new Map(people.map((p) => [p.id, p.name]));
  const weekStart = planQuery.data?.startDate ?? mondayOf(todayKey());
  const weekDates = Array.from({ length: 7 }, (_, i) => addDaysKey(weekStart, i));

  async function run(work: () => Promise<void>) {
    if (busy || !me) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      invalidateReyhan(me.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function quickCapture() {
    const name = quickName.trim();
    if (!name) return;
    await run(async () => {
      await api.createDish({ name, source: "manual" });
      setQuickName("");
    });
  }

  async function extractRecipe() {
    const url = importUrl.trim();
    if (!url && !caption.trim() && !imageDataUrl) return;
    setBusy(true);
    setError(null);
    try {
      let res = await api.importRecipe({
        url: url || undefined,
        text: caption.trim() || undefined,
        imageDataUrl: imageDataUrl ?? undefined,
        save: true,
      });
      if (res.needsFallback && (caption.trim() || imageDataUrl)) {
        res = await api.importRecipe({
          text: caption.trim() || undefined,
          imageDataUrl: imageDataUrl ?? undefined,
          save: true,
        });
      }
      if (res.needsFallback) {
        setFallbackOpen(true);
        setFallbackReason(res.fallbackReason ?? "Der Link lässt sich nicht direkt lesen.");
        return;
      }
      setFallbackOpen(false);
      setFallbackReason(null);
      setPreview(res.dish ? null : res);
      if (res.dish) {
        if (me) invalidateReyhan(me.id);
        onOpenRecipe?.(res.dish);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleFavorite(dish: Dish) {
    await run(async () => {
      await api.updateDish(dish.id, { favorite: !dish.favorite });
    });
  }

  async function removeDish(dish: Dish) {
    if (!window.confirm(`„${dish.name}“ aus der Gerichtsammlung löschen?`)) return;
    await run(async () => {
      await api.deleteDish(dish.id);
    });
  }

  async function ensurePlan(): Promise<MealPlan> {
    if (planQuery.data) return planQuery.data;
    return api.createMealPlan({ title: "Diese Woche", startDate: weekStart });
  }

  async function planDish(dish: Dish, date: string | null) {
    await run(async () => {
      const plan = await ensurePlan();
      await api.upsertMealSlots(plan.id, [{
        date,
        slot: "abend",
        title: dish.name,
        dishId: dish.id,
        time: "18:30",
        tags: dish.tags,
        ingredients: dish.ingredients,
        replace: true,
      }]);
      setPlanningDishId(null);
      onPlanned?.();
    });
  }

  async function addPref() {
    const text = prefText.trim();
    if (!text) return;
    await run(async () => {
      const kind = /nicht|kein|keine|nie\b/i.test(text) ? "veto" : "rule";
      const named = text.match(/^([^:]{1,32}):\s*(.+)$/);
      const person = named ? people.find((p) => p.name.toLocaleLowerCase() === named[1]!.trim().toLocaleLowerCase()) : undefined;
      await api.addFoodPref({
        personId: person?.id ?? null,
        kind,
        text: person && named ? named[2]!.trim() : text,
      });
      setPrefText("");
    });
  }

  async function removePref(pref: FoodPref) {
    await run(async () => {
      await api.deleteFoodPref(pref.id);
    });
  }

  if (!me) return null;

  return (
    <section className={`reyhan-screen${compact ? " compact" : ""}`}>
      <div className="rh-card">
        <div className="rh-eyebrow">Reyhan · Gerichtsammlung</div>
        <div className="rh-title">Was euer Zuhause schon kennt</div>
        <div className="rh-subtitle">Ein Name reicht. Reyhan ergänzt Zutaten, Schritte und Timing erst, wenn du sie brauchst.</div>
        <div className="rh-capturebar" style={{ marginTop: 12 }}>
          <input
            className="rh-input"
            value={quickName}
            onChange={(e) => setQuickName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void quickCapture(); }}
            placeholder="Gericht hinzufügen …"
            aria-label="Gericht hinzufügen"
          />
          <button type="button" className="rh-btn primary" disabled={busy || !quickName.trim()} onClick={() => void quickCapture()}>+</button>
        </div>
      </div>

      <div className="rh-card">
        <button type="button" className="rh-link" onClick={() => setImportOpen((v) => !v)}>
          Instagram / TikTok / Rezept-Link importieren {importOpen ? "▴" : "▾"}
        </button>
        {importOpen && (
          <div className="rh-importbar" style={{ marginTop: 10 }}>
            <div className="rh-importline">
              <input className="rh-input" value={importUrl} onChange={(e) => setImportUrl(e.target.value)} inputMode="url" placeholder="Link einfügen …" />
              <button type="button" className="rh-btn primary" disabled={busy || !importUrl.trim()} onClick={() => void extractRecipe()}>Rezept extrahieren</button>
            </div>
            <div className="rh-note">Wenn der Creator den Text versteckt, kannst du Caption oder Screenshot dazugeben. Nichts bleibt stecken.</div>
            {!DEMO && (
              <a className="rh-link" href="/api/reyhan/shortcuts/share-recipe.shortcut">„An Reyhan senden“ Kurzbefehl installieren</a>
            )}
            {fallbackOpen && (
              <div className="rh-drawer">
                <h4>Rezept manuell ergänzen</h4>
                {fallbackReason && <div className="rh-note">{fallbackReason}</div>}
                <textarea className="rh-textarea" value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Caption oder Rezepttext hier einfügen …" />
                <label className="rh-fileinput">
                  {imageDataUrl ? "Foto ist bereit · anderes wählen" : "Foto oder Screenshot auswählen"}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      void fileToDataUrl(file).then(setImageDataUrl, (err) => setError(errorText(err)));
                    }}
                  />
                </label>
                <div className="rh-buttonrow" style={{ marginTop: 8 }}>
                  <button type="button" className="rh-btn primary" disabled={busy || (!caption.trim() && !imageDataUrl)} onClick={() => void extractRecipe()}>Damit extrahieren</button>
                </div>
              </div>
            )}
            {preview?.preview && (
              <div className="rh-drawer">
                <h4>{preview.preview.name}</h4>
                <div className="rh-note">{(preview.preview.ingredients ?? []).length} Zutaten erkannt. Du kannst das Rezept jetzt öffnen und prüfen.</div>
                <div className="rh-buttonrow" style={{ marginTop: 8 }}>
                  <button type="button" className="rh-btn small primary" onClick={() => {
                    const p = preview.preview as CreateDishRequest;
                    void run(async () => {
                      const dish = await api.createDish(p);
                      onOpenRecipe?.(dish);
                    });
                  }}>Rezept öffnen</button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="rh-filters">
        {FILTERS.map((f) => (
          <button type="button" key={f.id} className={`rh-chip${filter === f.id ? " on" : ""}`} onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
      </div>

      <div className="rh-dishlist">
        {dishesQuery.loading && <div className="rh-card"><div className="rh-subtitle">Gerichte werden geladen …</div></div>}
        {!dishesQuery.loading && dishes.length === 0 && (
          <div className="rh-card rh-empty">
            <h3>Noch keine Gerichte hier</h3>
            <p>Ein einziger Name oben genügt. Reyhan merkt sich ab jetzt, was oft klappt.</p>
          </div>
        )}
        {dishes.map((dish) => {
          const time = minutes(dish);
          const planning = planningDishId === dish.id;
          return (
            <article className="rh-dishrow" key={dish.id}>
              <div className="rh-dishmain">
                <div className="rh-dishname">{dish.name}</div>
                <button type="button" className={`rh-star${dish.favorite ? " on" : ""}`} aria-label={dish.favorite ? "Favorit entfernen" : "Als Favorit merken"} onClick={() => void toggleFavorite(dish)}>★</button>
              </div>
              <div className="rh-dishmeta">
                <span>{sourceLabel(dish.source)}</span>
                {time && <span>· {time}</span>}
                <span>· {dish.effort === "quick" ? "Schnell" : dish.effort === "weekend" ? "Wochenende" : "Normal"}</span>
                <span>· {lastCookedLabel(dish.lastCookedAt)}</span>
                {dish.steps.length > 0 && <span className="rh-ready">· Rezept bereit</span>}
              </div>
              {dish.tags.length > 0 && <div className="rh-tags">{dish.tags.slice(0, 5).map((tag) => <span className="rh-tag" key={tag}>{tag}</span>)}</div>}
              <div className="rh-actions">
                <button type="button" className="rh-btn small primary" onClick={() => onOpenRecipe?.(dish)}>{dish.steps.length > 0 ? "Rezept / Kochen ▶" : "Rezept öffnen"}</button>
                <button type="button" className="rh-btn small soft" onClick={() => setPlanningDishId(planning ? null : dish.id)}>+ Einplanen</button>
                <button type="button" className="rh-btn small ghost" disabled={busy} onClick={() => void removeDish(dish)}>Löschen</button>
              </div>
              {planning && (
                <div className="rh-drawer">
                  <h4>Wohin damit?</h4>
                  <div className="rh-chipgrid">
                    {weekDates.map((date) => (
                      <button type="button" key={date} className="rh-chip choice" disabled={busy} onClick={() => void planDish(dish, date)}>{weekdayShort(date)}</button>
                    ))}
                    <button type="button" className="rh-chip choice" disabled={busy} onClick={() => void planDish(dish, null)}>Pool</button>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>

      <div className="rh-card">
        <div className="rh-eyebrow">Gemerkte Haushalts-Regeln</div>
        <div className="rh-subtitle">Reyhan berücksichtigt diese Vetos und Regeln bei jedem Vorschlag.</div>
        <div className="rh-preflist">
          {prefs.map((pref) => (
            <span className="rh-pref" key={pref.id}>
              {pref.personId ? `${personName.get(pref.personId) ?? pref.personId}: ` : ""}{pref.text}
              <button type="button" aria-label="Regel entfernen" onClick={() => void removePref(pref)}>×</button>
            </span>
          ))}
          {prefs.length === 0 && <span className="rh-note">Noch keine Regeln gemerkt.</span>}
        </div>
        <div className="rh-capturebar" style={{ marginTop: 12 }}>
          <input className="rh-input" value={prefText} onChange={(e) => setPrefText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void addPref(); }} placeholder="Zum Beispiel: Mama: nicht scharf" />
          <button type="button" className="rh-btn soft" disabled={busy || !prefText.trim()} onClick={() => void addPref()}>Merken</button>
        </div>
      </div>

      {(error || dishesQuery.error || prefsQuery.error) && (
        <div className="rh-error" role="alert">{error ?? dishesQuery.error?.message ?? prefsQuery.error?.message}</div>
      )}
    </section>
  );
}
