import { useState } from "react";
import type { Dish, DishCard as DishCardData, MealPlan } from "../../../shared/types";
import { api } from "../api";
import { todayKey } from "../format";
import { useMe } from "../me-store";
import { invalidateReyhan, reyhanPlanKey } from "../queries";
import { useQuery } from "../query-cache";
import { navigate } from "../router";
import { Bot } from "../Bot";
import "../reyhan/reyhan.css";

function effortLabel(effort: DishCardData["dishes"][number]["effort"]): string {
  if (effort === "quick") return "Schnell";
  if (effort === "weekend") return "Wochenende";
  return "Normal";
}

function minutes(entry: DishCardData["dishes"][number]): string | null {
  const total = (entry.prepMinutes ?? 0) + (entry.cookMinutes ?? 0);
  return total > 0 ? `${total} Min` : null;
}

function mondayOf(key: string): string {
  const dt = new Date(`${key}T12:00:00Z`);
  const day = dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() + (day === 0 ? -6 : 1 - day));
  return dt.toISOString().slice(0, 10);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Das hat nicht geklappt.";
}

export function DishCardView({ card, compact }: { card: DishCardData; compact: boolean }) {
  const me = useMe();
  const planQuery = useQuery(me && !compact ? reyhanPlanKey(me.id) : null, () => api.getActiveMealPlan());
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(key: string, work: () => Promise<void>) {
    if (!me || busyKey) return;
    setBusyKey(key);
    setError(null);
    try {
      await work();
      invalidateReyhan(me.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function ensurePlan(): Promise<MealPlan> {
    if (planQuery.data) return planQuery.data;
    return api.createMealPlan({ title: "Diese Woche", startDate: mondayOf(todayKey()) });
  }

  async function remember(entry: DishCardData["dishes"][number], key: string) {
    await run(key, async () => {
      if (entry.dishId) {
        await api.updateDish(entry.dishId, { favorite: true });
      } else {
        await api.createDish({
          name: entry.name,
          tags: entry.tags,
          effort: entry.effort,
          prepMinutes: entry.prepMinutes,
          cookMinutes: entry.cookMinutes,
          source: "reyhan",
          favorite: true,
        });
      }
    });
  }

  async function plan(entry: DishCardData["dishes"][number], key: string) {
    await run(key, async () => {
      let dishId = entry.dishId;
      if (!dishId) {
        const dish = await api.createDish({
          name: entry.name,
          tags: entry.tags,
          effort: entry.effort,
          prepMinutes: entry.prepMinutes,
          cookMinutes: entry.cookMinutes,
          source: "reyhan",
        });
        dishId = dish.id;
      }
      const active = await ensurePlan();
      await api.upsertMealSlots(active.id, [{
        date: null,
        slot: "abend",
        title: entry.name,
        dishId,
        tags: entry.tags,
      }]);
    });
  }

  async function openRecipe(entry: DishCardData["dishes"][number], key: string) {
    if (entry.dishId) {
      navigate(`/menu?dish=${encodeURIComponent(entry.dishId)}`);
      return;
    }
    await run(key, async () => {
      const dish: Dish = await api.createDish({
        name: entry.name,
        tags: entry.tags,
        effort: entry.effort,
        prepMinutes: entry.prepMinutes,
        cookMinutes: entry.cookMinutes,
        source: "reyhan",
      });
      navigate(`/menu?dish=${encodeURIComponent(dish.id)}`);
    });
  }

  return (
    <div className="cardview cv-dish">
      <div className={`card card-dish${compact ? " compact" : ""}`}>
        <div className="card-eyebrow cv-eyebrow-reyhan">
          <Bot name="reyhan" size={18} small />
          {card.title ?? "Reyhan · Gerichte"}
        </div>
        <div className="rh-dishlist" style={{ marginTop: 10 }}>
          {card.dishes.map((entry, index) => {
            const key = `${entry.dishId ?? "new"}-${index}`;
            const time = minutes(entry);
            const busy = busyKey !== null;
            return (
              <article className="rh-dishrow" key={key}>
                <div className="rh-dishmain">
                  <div className="rh-dishname">{entry.name}</div>
                  {entry.saved && <span className="rh-star on" aria-label="Gemerkt">★</span>}
                </div>
                <div className="rh-dishmeta">
                  <span>{effortLabel(entry.effort)}</span>
                  {time && <span>· {time}</span>}
                  {entry.hasSteps && <span className="rh-ready">· Rezept bereit</span>}
                </div>
                {entry.why && <div className="rh-note" style={{ marginTop: 6 }}>{entry.why}</div>}
                {entry.tags.length > 0 && (
                  <div className="rh-tags">{entry.tags.slice(0, 5).map((tag) => <span className="rh-tag" key={tag}>{tag}</span>)}</div>
                )}
                {!compact && (
                  <div className="rh-actions">
                    <button type="button" className="rh-btn small soft" disabled={busy || entry.saved} onClick={() => void remember(entry, key)}>
                      {entry.saved ? "★ Gemerkt" : "★ Merken"}
                    </button>
                    <button type="button" className="rh-btn small soft" disabled={busy} onClick={() => void plan(entry, key)}>+ Einplanen</button>
                    <button type="button" className="rh-btn small primary" disabled={busy} onClick={() => void openRecipe(entry, key)}>
                      {entry.hasSteps ? "Rezept / Kochen ▶" : "Rezept öffnen"}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
        {error && <div className="cv-error" role="alert">{error}</div>}
      </div>
    </div>
  );
}
