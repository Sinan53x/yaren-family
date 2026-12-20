import { useEffect, useMemo, useRef, useState } from "react";
import type { MealPlan, MealPlanSlot, MenuCard as MenuCardData, MenuDay, MenuDayTag, ShoppingList } from "../../../shared/types";
import { api } from "../api";
import { Bot } from "../Bot";
import { todayKey } from "../format";
import { useMe } from "../me-store";
import { useQuery } from "../query-cache";
import { reyhanPlanKey } from "../queries";
import { navigate } from "../router";
import { tr } from "../i18n";
import { useCardActions } from "./context";
import { ShoppingSheet } from "./ShoppingCard";
import { dayOfMonth, weekdayLong } from "./util";
import { GlyphClock } from "./glyphs";

/** ISO-8601 week number of a YYYY-MM-DD key. */
function isoWeek(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1, d!));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  return Math.ceil(((t.getTime() - yearStart) / 86400000 + 1) / 7);
}


function addDaysKey(key: string, days: number): string {
  const dt = new Date(`${key}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function slotStatusLabel(status: MealPlanSlot["status"]): string {
  switch (status) {
    case "cooked": return "Gekocht";
    case "improvised": return "Anders gegessen";
    case "ate_out": return "Auswärts";
    case "skipped": return "Übersprungen";
    default: return "Geplant";
  }
}

function slotStatusTagClass(status: MealPlanSlot["status"]): string {
  if (status === "cooked") return "tag-reyhan";
  if (status === "improvised" || status === "ate_out") return "tag-papatya";
  return "tag-quiet";
}

const SLOT_PRIORITY: Record<MealPlanSlot["slot"], number> = { abend: 0, mittag: 1, fruehstueck: 2, snack: 3 };

function dinnerSlotFor(plan: MealPlan, date: string): MealPlanSlot | undefined {
  let best: MealPlanSlot | undefined;
  for (const slot of plan.slots) {
    if (slot.date === date && (!best || SLOT_PRIORITY[slot.slot] < SLOT_PRIORITY[best.slot])) best = slot;
  }
  return best;
}

/** The plan as it stands now, one row per pinned day — same projection the server uses for the menu snapshot. */
function liveDays(plan: MealPlan): MenuDay[] {
  const dates = [...new Set(plan.slots.flatMap((slot) => (slot.date ? [slot.date] : [])))].sort();
  return dates.map((date) => {
    const slot = dinnerSlotFor(plan, date)!;
    return {
      date,
      weekday: slot.weekday ?? weekdayLong(date).slice(0, 2),
      dish: slot.actualText ?? slot.title,
      time: slot.time,
      tags: slot.tags.filter((tag): tag is MenuDayTag => tag === "vorgekocht" || tag === "kochtag"),
      note: slot.note,
    };
  });
}

function planMatchesMenu(plan: MealPlan, menu: MenuCardData["menu"]): boolean {
  if (menu.id === plan.id || menu.id === `reyhan-plan-${plan.id}`) return true;
  if (plan.status !== "active") return false;
  const first = menu.days[0]?.date;
  const last = menu.days.at(-1)?.date ?? first;
  if (!first || !last) return false;
  const planStart = plan.startDate;
  const planEnd = plan.endDate ?? addDaysKey(plan.startDate, 6);
  return first <= planEnd && last >= planStart;
}

function tagClass(t: MenuDayTag): string {
  return t === "heute" ? "tag-papatya" : t === "kochtag" ? "tag-lale" : "tag-reyhan";
}

export function MenuCardView({ card, compact }: { card: MenuCardData; compact: boolean }) {
  const { menu } = card;
  const actions = useCardActions();
  const me = useMe();
  const planQuery = useQuery(me && !compact ? reyhanPlanKey(me.id) : null, () => api.getActiveMealPlan());
  const livePlan = !compact && planQuery.data && planMatchesMenu(planQuery.data, menu) ? planQuery.data : null;
  const livePoolCount = livePlan?.slots.filter((slot) => slot.date === null).length ?? 0;
  const today = todayKey();

  // A card for the active plan follows the plan; anything else stays the snapshot it was sent as.
  const days = useMemo(() => (livePlan ? liveDays(livePlan) : menu.days), [livePlan, menu.days]);
  const title = livePlan?.title ?? menu.title;
  const subtitle = livePlan?.subtitle ?? menu.subtitle;

  const kochtag = days.find((d) => d.tags.includes("kochtag"));
  const batch = days.filter((d) => d.tags.includes("vorgekocht"));
  const firstDay = days[0];

  const defaultSel = days.find((d) => d.date === today) ?? days.find((d) => d.tags.includes("heute")) ?? firstDay;
  const [selDate, setSelDate] = useState<string | undefined>(defaultSel?.date);
  const sel: MenuDay | undefined = days.find((d) => d.date === selDate) ?? defaultSel;
  const selLiveSlot = livePlan && sel ? dinnerSlotFor(livePlan, sel.date) : undefined;
  const selIsToday = !!sel && (sel.date === today || sel.tags.includes("heute"));

  // "Einkaufsliste öffnen" only once a list exists; before that the button asks Reyhan to build it.
  const [shop, setShop] = useState<ShoppingList | null>(null);
  const [sheet, setSheet] = useState(false);
  const [asked, setAsked] = useState(false);
  const askTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interactive = !compact && actions !== null;

  useEffect(() => {
    if (!interactive) return;
    let dead = false;
    api
      .currentShopping()
      .then((l) => {
        if (!dead) setShop(l);
      })
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, [interactive]);

  useEffect(
    () => () => {
      if (askTimer.current) clearTimeout(askTimer.current);
    },
    [],
  );

  function onShopping() {
    if (shop) {
      setSheet(true);
      return;
    }
    setAsked(true);
    actions?.send(
      tr({
        de: "Erstelle bitte die Einkaufsliste für dieses Wochenmenü.",
        en: "Please create the shopping list for this weekly menu.",
        tr: "Lütfen bu haftalık menü için alışveriş listesini hazırla.",
      }),
    );
    askTimer.current = setTimeout(() => setAsked(false), 4000);
  }

  const tagLabel = (t: MenuDayTag): string => {
    if (t === "heute") return tr({ de: "heute", en: "today", tr: "bugün" });
    if (t === "kochtag") return tr({ de: "Kochtag", en: "Cook day", tr: "Pişirme günü" });
    const base = tr({ de: "vorgekocht", en: "cooked ahead", tr: "önceden pişti" });
    return kochtag ? `${base} ${kochtag.weekday}` : base;
  };

  const week = firstDay ? isoWeek(firstDay.date) : null;
  const shopLabel = shop
    ? tr({ de: "Einkaufsliste öffnen", en: "Open shopping list", tr: "Alışveriş listesini aç" })
    : asked
      ? tr({ de: "Reyhan erstellt sie …", en: "Reyhan is on it …", tr: "Reyhan hazırlıyor …" })
      : tr({ de: "Einkaufsliste erstellen", en: "Create shopping list", tr: "Alışveriş listesi oluştur" });

  return (
    <div className="cardview cv-menu">
      <div className={`card card-menu${compact ? " compact" : ""}`}>
        {/* wide: the table from web-reyhan-wochenmenue */}
        <div className="mc-wide">
          <div className="card-eyebrow cv-eyebrow-reyhan">
            <Bot name="reyhan" size={18} small />
            {tr({ de: "Reyhan · Wochenmenü", en: "Reyhan · Weekly menu", tr: "Reyhan · Haftalık menü" })}
          </div>
          <div className="card-title">{title}</div>
          <div className="card-meta">{subtitle}{livePlan && livePoolCount > 0 ? ` · ${livePoolCount} im Pool` : ""}</div>
          {days.map((d) => {
            const liveSlot = livePlan ? dinnerSlotFor(livePlan, d.date) : undefined;
            return (
              <div className="card-row" key={d.date}>
                <span className="mc-day">{d.weekday}</span>
                <span className="mc-dish">{d.dish}</span>
                {liveSlot && (
                  <span className={`tag ${slotStatusTagClass(liveSlot.status)}`}>
                    {slotStatusLabel(liveSlot.status)}
                  </span>
                )}
                {!livePlan && d.tags.map((t) => (
                  <span className={`tag ${tagClass(t)}`} key={t}>
                    {tagLabel(t)}
                  </span>
                ))}
                {d.time && <span className="mc-tm">{d.time}</span>}
              </div>
            );
          })}
        </div>

        {/* narrow: day pills + today's dinner from ios-reyhan-wochenmenue */}
        <div className="mc-narrow">
          <div className="card-eyebrow cv-eyebrow-reyhan">
            <Bot name="reyhan" size={16} small />
            {week !== null
              ? tr({ de: `Wochenmenü · KW ${week}`, en: `Weekly menu · wk ${week}`, tr: `Haftalık menü · ${week}. hafta` })
              : tr({ de: "Wochenmenü", en: "Weekly menu", tr: "Haftalık menü" })}
          </div>
          <div className={`mc-days${days.length > 7 ? " mc-days-scroll" : ""}`} role="tablist" aria-label={title}>
            {days.map((d) => (
              <button
                type="button"
                role="tab"
                aria-selected={d.date === sel?.date}
                className={`mc-dpill${d.date === sel?.date ? " on" : ""}`}
                key={d.date}
                onClick={() => setSelDate(d.date)}
              >
                <span className="mc-dl">{d.weekday}</span>
                <span className="mc-dn">{dayOfMonth(d.date)}</span>
              </button>
            ))}
          </div>
          {livePlan && livePoolCount > 0 && (
            <div className="card-meta" style={{ marginTop: 8 }}>
              {livePoolCount === 1 ? "1 Gericht im Pool" : `${livePoolCount} Gerichte im Pool`}
            </div>
          )}
          {sel && (
            <div className="mc-today">
              <div className="mc-tl">
                {selIsToday
                  ? tr({ de: "Heute · Abendessen", en: "Today · Dinner", tr: "Bugün · Akşam yemeği" })
                  : `${weekdayLong(sel.date)} · ${tr({ de: "Abendessen", en: "Dinner", tr: "Akşam yemeği" })}`}
              </div>
              <div className="mc-tdish">{sel.dish}</div>
              {selLiveSlot && (
                <div className="mc-tmt">{slotStatusLabel(selLiveSlot.status)}{selLiveSlot.status === "improvised" ? ` · statt ${selLiveSlot.title}` : ""}</div>
              )}
              {(sel.time || sel.note) && <div className="mc-tmt">{[sel.time, sel.note].filter(Boolean).join(" · ")}</div>}
            </div>
          )}
          {kochtag && batch.length > 0 && (
            <div className="mc-prep">
              <GlyphClock width={18} height={18} />
              <span>
                <b>
                  {tr({
                    de: `${weekdayLong(kochtag.date)} vorkochen:`,
                    en: `Cook ahead on ${weekdayLong(kochtag.date)}:`,
                    tr: `${weekdayLong(kochtag.date)} önceden pişir:`,
                  })}
                </b>{" "}
                {batch.length === 1
                  ? tr({ de: "1 Gericht", en: "1 dish", tr: "1 yemek" })
                  : tr({ de: `${batch.length} Gerichte`, en: `${batch.length} dishes`, tr: `${batch.length} yemek` })}
                {kochtag.note ? `, ${kochtag.note}` : ""}
              </span>
            </div>
          )}
        </div>

        {interactive && (
          <div className="card-actions">
            <button type="button" className="btn btn-soft btn-sm mc-primary" onClick={onShopping} disabled={asked}>
              {shopLabel}
            </button>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => navigate("/menu")}>
              {tr({ de: "Plan bearbeiten", en: "Edit plan", tr: "Planı düzenle" })}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => actions?.focusComposer()}>
              {tr({ de: "Anpassen", en: "Adjust", tr: "Düzenle" })}
            </button>
          </div>
        )}
      </div>
      {sheet && shop && <ShoppingSheet list={shop} onClose={() => setSheet(false)} />}
    </div>
  );
}
