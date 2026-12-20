import { useState } from "react";
import type { Meal, MealSlot } from "../../../shared/types";
import { CardView } from "../cards";
import { mealsBySlot, timeHM } from "../format";
import { intlLocale, tr } from "../i18n";
import { IconChevronRight, IconDots, IconUtensils } from "../icons";
import { kcalNumber, slotGroup, slotName, slotShort } from "./text";

/** What Nar did for one entry, measured for real (not invented): the AI read and the save. */
export interface RunStep {
  label: string;
  ms: number;
}

/** Mono timing as in the inspector: "420 ms" under a second, "1,4 s" above. */
function stepTime(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${new Intl.NumberFormat(intlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(ms / 1000)} s`;
}

/** "Gearbeitet 11 s · 2 Schritte ›": the work summary pill; tapping lists the real steps. */
export function RunPill({ steps }: { steps: RunStep[] }) {
  const [open, setOpen] = useState(false);
  const total = steps.reduce((a, s) => a + s.ms, 0);
  const secs = Math.max(1, Math.round(total / 1000));
  const n = steps.length;
  return (
    <div className="run">
      <button className="work-pill wp" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <svg className="tea" viewBox="0 0 64 64" aria-hidden="true">
          <use href="#tea-3" />
        </svg>
        {tr({ de: "Gearbeitet", en: "Worked", tr: "Çalıştı" })} <span className="mono">{secs} s</span> ·{" "}
        {n === 1
          ? tr({ de: "1 Schritt", en: "1 step", tr: "1 adım" })
          : tr({ de: `${n} Schritte`, en: `${n} steps`, tr: `${n} adım` })}
        <IconChevronRight className={`run-chev${open ? " open" : ""}`} width={13} height={13} />
      </button>
      {open && (
        <ol className="run-steps">
          {steps.map((s, i) => (
            <li key={i}>
              <span>{s.label}</span>
              <span className="mono">{stepTime(s.ms)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** The logged meal. CardView(meal) carries kcal, time and Rückgängig and talks to the API itself; Nar only
 *  needs to know when it did, so the day overview can follow. */
export function MealResult({ meal, onChanged }: { meal: Meal; onChanged: () => void }) {
  return (
    <div
      className="meal-result"
      onClick={(e) => {
        if ((e.target as Element).closest(".card-actions")) onChanged();
      }}
    >
      <CardView card={{ type: "meal", meal }} />
    </div>
  );
}

const CELL_SLOTS: MealSlot[] = ["fruehstueck", "mittag", "nachmittag", "abend"];

function Tick() {
  return (
    <svg
      className="tick"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 12.5l5 5L19.5 7" />
    </svg>
  );
}

const normText = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const itemsLine = (m: Meal) => m.items.map((i) => (i.qty ? `${i.qty} ${i.name}` : i.name)).join(" · ");

/** The list line under a meal only earns its place when it says more than the title. */
function showItems(m: Meal): boolean {
  if (m.items.length === 0) return false;
  const title = normText(m.what);
  if (normText(itemsLine(m)) === title) return false;
  const only = m.items.length === 1 ? m.items[0] : undefined;
  return !(only && normText(only.name) === title);
}

/** "Tagesübersicht / Today at a glance": a slot grid with times and ticks, the kcal total, and the entries
 *  below (edit/delete lives there). */
export function DayOverview({
  meals,
  isToday,
  listOpenDefault,
  onEdit,
}: {
  meals: Meal[];
  isToday: boolean;
  listOpenDefault: boolean;
  onEdit: (m: Meal) => void;
}) {
  const [open, setOpen] = useState(listOpenDefault);
  const groups = mealsBySlot(meals);
  const known = meals.filter((m) => m.kcal !== null);
  const kcal = known.reduce((a, m) => a + (m.kcal ?? 0), 0);

  return (
    <div className="card day-card day">
      <div className="hd-row">
        <div className="hd">
          {isToday
            ? tr({ de: "Tagesübersicht", en: "Today at a glance", tr: "Günün özeti" })
            : tr({ de: "Tagesübersicht", en: "Day overview", tr: "Günün özeti" })}
        </div>
        {known.length > 0 && (
          <div className="kcal-total mono" title={tr({ de: "Geschätzt", en: "Estimated", tr: "Tahmini" })}>
            ≈ {kcalNumber(kcal)} kcal
          </div>
        )}
      </div>
      <div className="row">
        {CELL_SLOTS.map((s) => {
          // A late-night snack counts toward the evening cell, so the grid stays four wide.
          const here = meals.filter((m) => m.slot === s || (s === "abend" && m.slot === "nacht"));
          const first = here[0];
          return (
            <div className={`cell${first ? "" : " mut"}`} key={s} data-slot={s}>
              <span className="lb">{slotShort(s)}</span>
              <span className="tm">
                {first ? timeHM(first.eatenAt) : "—"}
                {here.length > 1 && <span className="more">+{here.length - 1}</span>}
              </span>
              {first && <Tick />}
              {s === "abend" && here.some((m) => m.slot === "nacht") && (
                <span className="snack">{slotName("nacht")}</span>
              )}
            </div>
          );
        })}
      </div>
      {meals.length > 0 && (
        <button className="list-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open
            ? tr({ de: "Einträge ausblenden", en: "Hide entries", tr: "Kayıtları gizle" })
            : tr({
                de: `Einträge anzeigen (${meals.length})`,
                en: `Show entries (${meals.length})`,
                tr: `Kayıtları göster (${meals.length})`,
              })}
          <IconChevronRight className={`run-chev${open ? " open" : ""}`} width={13} height={13} />
        </button>
      )}
      {open &&
        groups.map((g) => (
          <div className="dg" key={g.slot}>
            <div className="dg-h">{slotGroup(g.slot)}</div>
            {g.meals.map((m) => (
              <div className="meal-row" key={m.id}>
                <span className="meal-time mono">{timeHM(m.eatenAt)}</span>
                <span className="food" aria-hidden="true">
                  <IconUtensils width={20} height={20} />
                </span>
                <span className="meal-text">
                  <span className="meal-what">{m.what}</span>
                  {showItems(m) && <span className="meal-items">{itemsLine(m)}</span>}
                  {m.kcal !== null && <span className="meal-kcal mono">≈ {kcalNumber(m.kcal)} kcal</span>}
                </span>
                <button
                  className="icon-btn icon-btn-sm"
                  aria-label={tr({
                    de: `Eintrag um ${timeHM(m.eatenAt)} bearbeiten`,
                    en: `Edit entry at ${timeHM(m.eatenAt)}`,
                    tr: `${timeHM(m.eatenAt)} kaydını düzenle`,
                  })}
                  onClick={() => onEdit(m)}
                >
                  <IconDots width={18} height={18} />
                </button>
              </div>
            ))}
          </div>
        ))}
    </div>
  );
}

