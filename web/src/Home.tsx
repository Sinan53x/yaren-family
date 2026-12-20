import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Meal, Person } from "../../shared/types";
import { api } from "./api";
import { Bot } from "./Bot";
import { LiveBot } from "./bot-life/LiveBot";
import { IconChevronRight } from "./icons";
import { tr } from "./i18n";
import { INBOX_CHANGED, InboxItemCard } from "./pages/InboxItemCard";
import { prefetchChatMessages } from "./queries";
import { botPath, navigate } from "./router";
import { SLOT_NAME, dateKey, dayLabel, timeHM, todayKey } from "./format";
import { visibleHelperBots } from "./Sidebar";
import { useQuery } from "./query-cache";
import { botsKey, botStatusKey, inboxKey, invalidateReyhan, mealsKey, peopleKey, remindersKey, reyhanPlanKey } from "./queries";
import "./home.css";

function lastEntryText(meals: Meal[]): string {
  const last = [...meals].sort((a, b) => Date.parse(b.eatenAt) - Date.parse(a.eatenAt))[0];
  if (!last) return tr({ de: "Bereit für heute", en: "Ready for today", tr: "Bugüne hazırım" });
  return tr({
    de: `${SLOT_NAME[last.slot]} um ${timeHM(last.eatenAt)} eingetragen`,
    en: `${SLOT_NAME[last.slot]} logged at ${timeHM(last.eatenAt)}`,
    tr: `${timeHM(last.eatenAt)} ${SLOT_NAME[last.slot]} kaydedildi`,
  });
}

function berlinHour(): number {
  const raw = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", hour: "2-digit", hour12: false }).format(new Date()),
  );
  return raw === 24 ? 0 : raw;
}

interface HomeScroll {
  personId: string;
  day: string;
  scrollTop: number;
}

let homeScroll: HomeScroll | null = null;

function ReyhanTodayCheckin({ me }: { me: Person }) {
  const day = todayKey();
  const planQuery = useQuery(reyhanPlanKey(me.id), () => api.getActiveMealPlan());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [undoSkip, setUndoSkip] = useState<{ planId: string; title: string } | null>(null);
  const [leftoversDone, setLeftoversDone] = useState(false);
  const plan = planQuery.data ?? null;
  const slots = plan?.slots.filter((slot) => slot.date === day) ?? [];
  const slot = slots.find((s) => s.slot === "abend") ?? slots[0];
  const slotId = slot?.id ?? null;

  useEffect(() => {
    setLeftoversDone(false);
    setUndoSkip(null);
  }, [slotId]);

  async function run(work: () => Promise<void>) {
    if (!plan || !slot || busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      invalidateReyhan(me.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Das hat nicht geklappt.");
    } finally {
      setBusy(false);
    }
  }

  async function undoSkipped() {
    if (!undoSkip || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.undoMealPlan(undoSkip.planId);
      setUndoSkip(null);
      invalidateReyhan(me.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Das hat nicht geklappt.");
    } finally {
      setBusy(false);
    }
  }

  if (undoSkip) {
    return (
      <div className="inbox" style={{ marginBottom: 10 }}>
        <div style={{ fontSize: 15, fontWeight: 680 }}>Heute fällt aus</div>
        <div className="card-meta">{undoSkip.title} wurde auf morgen geschoben.</div>
        <div className="card-actions" style={{ marginTop: 10 }}>
          <button
            type="button"
            className="btn btn-soft btn-sm"
            disabled={busy}
            onClick={() => void undoSkipped()}
          >
            Rückgängig
          </button>
        </div>
        {error && <div className="card-meta" role="alert" style={{ color: "var(--color-danger)" }}>{error}</div>}
      </div>
    );
  }

  if (!plan || !slot) return null;

  if (slot.status === "improvised") {
    return (
      <div className="inbox" style={{ marginBottom: 10, paddingTop: 10, paddingBottom: 10 }}>
        <div style={{ fontSize: 14, color: "var(--color-ink-2)" }}>
          Heute: {slot.actualText ?? slot.title}{slot.actualText ? ` (statt ${slot.title})` : ""}
        </div>
      </div>
    );
  }

  if (slot.status !== "planned" && slot.status !== "cooked") return null;

  return (
    <div className="inbox" style={{ marginBottom: 10 }}>
      {slot.status === "planned" ? (
        <>
          <div className="card-meta">Heute</div>
          <div style={{ fontSize: 18, fontWeight: 740, letterSpacing: "-0.015em", marginTop: 2 }}>{slot.title}</div>
          <div className="card-actions" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => void run(() => api.logActualMeal(plan.id, slot.id, { status: "cooked" }).then(() => undefined))}
            >
              Passt ✓
            </button>
            <button type="button" className="btn btn-soft btn-sm" disabled={busy} onClick={() => navigate("/menu")}>Anderes</button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={() => void run(async () => {
                await api.logActualMeal(plan.id, slot.id, { status: "skipped", bumpMode: "tomorrow" });
                setUndoSkip({ planId: plan.id, title: slot.title });
              })}
            >
              Fällt aus
            </button>
          </div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 15, fontWeight: 680 }}>Heute gekocht: {slot.title}</div>
          <div className="card-actions" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn btn-soft btn-sm"
              disabled={busy || leftoversDone}
              onClick={() => void run(async () => {
                await api.logActualMeal(plan.id, slot.id, { status: "cooked", hasLeftovers: true });
                setLeftoversDone(true);
              })}
            >
              {leftoversDone ? "Reste eingeplant ✓" : "Reste für morgen?"}
            </button>
          </div>
        </>
      )}
      {error && <div className="card-meta" role="alert" style={{ color: "var(--color-danger)" }}>{error}</div>}
    </div>
  );
}

/** Home (ios-home-mama): greeting, "Wartet auf dich" approval card, helper list. */
export function Home({ me, onInstall }: { me: Person; onInstall?: () => void }) {
  const day = todayKey();
  const mealsQuery = useQuery(mealsKey(me.id, me.id, day), () => api.meals(undefined, day));
  const peopleQuery = useQuery(peopleKey(me.id), () => api.people());
  const botsQuery = useQuery(botsKey(me.id), () => api.bots());
  const statusQuery = useQuery(botStatusKey(me.id), () => api.botStatus());
  const inboxQuery = useQuery(inboxKey(me.id), () => api.inbox(), { events: [INBOX_CHANGED] });
  const meals = mealsQuery.data ?? [];
  const people = peopleQuery.data ?? [];
  const bots = botsQuery.data ?? [];
  const statuses = statusQuery.data ?? [];
  const inbox = inboxQuery.data ?? [];
  const scrollRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = homeScroll?.personId === me.id && homeScroll.day === day ? homeScroll.scrollTop : 0;
  }, [me.id, day]);

  useEffect(() => {
    for (const bot of visibleHelperBots(me.simpleMode, bots)) {
      if (bot.kind === "chat" && bot.status === "live") void prefetchChatMessages(me.id, bot.id);
    }
  }, [me.id, me.simpleMode, bots]);

  const hour = berlinHour();
  const morning = hour >= 5 && hour < 11;
  const afternoon = hour >= 11 && hour < 18;
  const greetDe = morning ? "Guten Morgen" : afternoon ? "Guten Tag" : "Guten Abend";
  const greeting =
    getGreetingWord(hour) + ", " + me.name;
  const today = dayLabel(new Date());

  const helpers = visibleHelperBots(me.simpleMode, bots);
  const papatyaVisible = helpers.some((bot) => bot.id === "papatya" && bot.status === "live");
  const remindersQuery = useQuery(papatyaVisible ? remindersKey(me.id) : null, () => api.reminders());
  const reminders = remindersQuery.data ?? [];
  const [nowMs, setNowMs] = useState(() => Date.now());
  const nextPapatyaDueAt = reminders.reduce<number | null>((next, r) => {
    if (r.done || dateKey(r.dueAt) !== day) return next;
    const at = Date.parse(r.dueAt);
    if (!Number.isFinite(at) || at < nowMs) return next;
    return next === null || at < next ? at : next;
  }, null);
  const papatyaWaiting = nextPapatyaDueAt !== null;

  useEffect(() => {
    if (nextPapatyaDueAt === null) return;
    const timer = window.setTimeout(() => setNowMs(Date.now()), Math.max(1, nextPapatyaDueAt - nowMs + 1));
    return () => window.clearTimeout(timer);
  }, [nextPapatyaDueAt, nowMs]);
  const statusByBot = new Map(statuses.map((s) => [s.botId, s.status]));
  const open = inbox.filter((i) => !i.resolvedAt);
  const approval = open[0];

  return (
    <div className="screen home-screen">
      <div
        className="scroll"
        ref={scrollRef}
        onScroll={(e) => {
          homeScroll = { personId: me.id, day, scrollTop: e.currentTarget.scrollTop };
        }}
      >
        <div className="lt">
          <div className="date">{today}</div>
          <h1 className="display">{greeting}</h1>
          <div className="de">{tr({ de: greetDe, en: greetEn(hour), tr: greetTr(hour) })}</div>
          <button
            type="button"
            className="home-gear"
            aria-label={tr({ de: "Einstellungen", en: "Settings", tr: "Ayarlar" })}
            onClick={() => navigate("/settings")}
          >
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>

        <div className="home-links">
          {!approval && (
            <button type="button" className="home-link" onClick={() => navigate("/inbox")}>
              {tr({ de: "Wartet auf dich", en: "Waiting for you", tr: "Seni bekliyor" })}
              {open.length > 0 && <span className="badge">{open.length}</span>}
            </button>
          )}
          <button type="button" className="home-link" onClick={() => navigate("/menu")}>
            {tr({ de: "Wochenmenü", en: "Week menu", tr: "Hafta menüsü" })}
          </button>
        </div>

        <ReyhanTodayCheckin me={me} />

        {approval && (
          <div className="inbox">
            <button type="button" className="hd" onClick={() => navigate("/inbox")}>
              <span className="t">{tr({ de: "Wartet auf dich", en: "Waiting for you", tr: "Seni bekliyor" })}</span>
              <span className="badge">{open.length}</span>
            </button>
            <InboxItemCard item={approval} variant="home" />
          </div>
        )}

        {onInstall && (
          <div className="bots">
            <button className="bot-row" onClick={onInstall}>
              <svg className="install-row-icon" viewBox="0 0 180 180" aria-hidden="true">
                <use href="#app-icon" />
              </svg>
              <span className="bot-row-text">
                <span className="bn">{tr({ de: "Yaren installieren", en: "Install Yaren", tr: "Yaren’i yükle" })}</span>
                <span className="bs">{tr({ de: "Als App auf den Home-Bildschirm", en: "To your Home Screen", tr: "Ana ekrana uygulama olarak" })}</span>
              </span>
              <IconChevronRight className="icon cv" width={20} height={20} />
            </button>
          </div>
        )}

        <div className="bots">
          <div className="caps">{tr({ de: "Deine Helfer", en: "Your helpers", tr: "Yardımcıların" })}</div>
          {helpers.map((bot) => {
            const soon = bot.status === "soon";
            const subtitle =
              bot.id === "nar"
                ? lastEntryText(meals)
                : bot.id === "reyhan" || bot.id === "papatya"
                  ? (statusByBot.get(bot.id) ?? bot.tagline)
                  : bot.tagline;
            return soon ? (
              <div className="bot-row dim" key={bot.id} aria-disabled="true">
                <Bot name={bot.id} size={56} />
                <span className="bot-row-text">
                  <span className="bn">{bot.name}</span>
                  <span className="bs">{bot.tagline}</span>
                </span>
                <span className="tag tag-bald">{tr({ de: "Bald", en: "Soon", tr: "Yakında" })}</span>
              </div>
            ) : (
              <button
                className="bot-row"
                key={bot.id}
                onPointerDown={() => {
                  if (bot.kind === "chat") void prefetchChatMessages(me.id, bot.id);
                }}
                onClick={() => navigate(botPath(bot))}
              >
                <LiveBot
                  name={bot.id}
                  size={56}
                  interactive={false}
                  face={bot.id === "papatya" && papatyaWaiting ? "waiting" : "idle"}
                />
                <span className="bot-row-text">
                  <span className="bn">{bot.name}</span>
                  <span className="bs">{subtitle}</span>
                </span>
                <IconChevronRight className="icon cv" width={20} height={20} />
              </button>
            );
          })}
        </div>

        {me.role === "admin" && people.length > 1 && (
          <div className="bots">
            <div className="caps">{tr({ de: "Familie", en: "Family", tr: "Aile" })}</div>
            {people.filter((p) => p.id !== me.id).map((p) => (
              <button className="bot-row" key={p.id} onClick={() => navigate(`/nar?person=${p.id}`)}>
                <span className={`person person-big person-${p.id}`} aria-hidden="true">
                  {p.name.slice(0, 1)}
                </span>
                <span className="bot-row-text">
                  <span className="bn">{p.name}</span>
                  <span className="bs">{tr({ de: "Essenstagebuch", en: "Food diary", tr: "Yemek günlüğü" })}</span>
                </span>
                <IconChevronRight className="icon cv" width={20} height={20} />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function getGreetingWord(hour: number): string {
  if (hour >= 5 && hour < 11) return "Günaydın";
  if (hour >= 18) return "İyi akşamlar";
  return "Merhaba";
}

function greetEn(hour: number): string {
  if (hour >= 5 && hour < 11) return "Good morning";
  if (hour >= 18) return "Good evening";
  return "Good day";
}

function greetTr(hour: number): string {
  if (hour >= 5 && hour < 11) return "Günaydın";
  if (hour >= 18) return "İyi akşamlar";
  return "Merhaba";
}
