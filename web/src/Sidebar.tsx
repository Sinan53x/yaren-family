import { INBOX_CHANGED } from "./pages/InboxItemCard";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { BOTS } from "../../shared/bots";
import type { BotId, BotInfo, BotStatus, Person, Prefs } from "../../shared/types";
import { api } from "./api";
import { useQuery } from "./query-cache";
import { botsKey, botStatusKey, inboxKey, peopleKey, prefsKey } from "./queries";
import { Bot } from "./Bot";
import { AllBots } from "./AllBots";
import { intlLocale, tr } from "./i18n";
import { botPath, navigate, splitPairFor, splitPath, type Route } from "./router";

/** Einfach-Modus shows only the helpers Mama uses (web-einstellungen: "nur Nar, Reyhan, Papatya und Lale"). */
const EINFACH_BOTS: BotId[] = ["nar", "reyhan", "papatya", "lale"];

export function visibleHelperBots(simpleMode: boolean, all: BotInfo[]): BotInfo[] {
  if (!simpleMode) return all;
  const rank = (id: string) => {
    const i = EINFACH_BOTS.indexOf(id as BotId);
    return i < 0 ? EINFACH_BOTS.length : i;
  };
  return all
    .filter((b) => EINFACH_BOTS.includes(b.id))
    .sort((a, b) => rank(a.id) - rank(b.id));
}

function initial(name: string): string {
  return name.slice(0, 1).toUpperCase();
}

function roleLabel(role: Person["role"]): string {
  return role === "admin"
    ? tr({ de: "Administrator", en: "Administrator", tr: "Yönetici" })
    : tr({ de: "Mitglied", en: "Member", tr: "Üye" });
}

/** Sidebar recents meta: "jetzt", "vor 1 Std", "gestern", "Mo." (web-sidebar-viele-bots). */
export function relActivity(iso: string | null): string | null {
  if (!iso) return null;
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff) || diff < 0) return tr({ de: "jetzt", en: "now", tr: "şimdi" });
  const min = Math.floor(diff / 60000);
  if (min < 1) return tr({ de: "jetzt", en: "now", tr: "şimdi" });
  if (min < 60) return tr({ de: `vor ${min} Min`, en: `${min} min ago`, tr: `${min} dk önce` });
  const h = Math.floor(min / 60);
  if (h < 24) return tr({ de: `vor ${h} Std`, en: `${h} h ago`, tr: `${h} sa önce` });
  const d = Math.floor(h / 24);
  if (d === 1) return tr({ de: "gestern", en: "yesterday", tr: "dün" });
  if (d < 7) {
    // Frame metas read "Mo."/"So." — newer ICU drops the dot, keep it for German.
    const locale = intlLocale();
    const wd = new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(iso));
    return locale.startsWith("de") && !wd.endsWith(".") ? `${wd}.` : wd;
  }
  return new Intl.DateTimeFormat(intlLocale(), { day: "numeric", month: "short" }).format(new Date(iso));
}

type IconProps = { width?: number; height?: number; className?: string };

function Svg({ children, ...p }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...p}
    >
      {children}
    </svg>
  );
}

const IconInbox = (p: IconProps) => (
  <Svg {...p}>
    <path d="M22 12h-6l-2 3h-4l-2-3H2" />
    <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
  </Svg>
);
const IconBook = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z" />
    <path d="M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z" />
  </Svg>
);
const IconCalendar = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <path d="M16 2v4M8 2v4M3 10h18" />
  </Svg>
);
const IconActivity = (p: IconProps) => (
  <Svg {...p}>
    <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
  </Svg>
);
const IconGrid = (p: IconProps) => (
  <Svg {...p}>
    <rect x="4" y="4" width="7" height="7" rx="2" />
    <rect x="13" y="4" width="7" height="7" rx="2" />
    <rect x="4" y="13" width="7" height="7" rx="2" />
    <rect x="13" y="13" width="7" height="7" rx="2" />
  </Svg>
);
const IconColumns = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M12 3v18" />
  </Svg>
);
const IconGear = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </Svg>
);
const IconLogout = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <path d="M16 17l5-5-5-5" />
    <path d="M21 12H9" />
  </Svg>
);
const IconChevron = (p: IconProps) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
    <path d="M6 9l6 6 6-6" />
  </svg>
);

const NAV_ITEMS = [
  { path: "/inbox", key: "inbox", Icon: IconInbox, de: "Wartet auf dich", en: "Waiting for you", tr: "Seni bekliyor" },
  { path: "/library", key: "library", Icon: IconBook, de: "Bibliothek", en: "Library", tr: "Kitaplık" },
  { path: "/menu", key: "menu", Icon: IconCalendar, de: "Wochenmenü", en: "Week menu", tr: "Hafta menüsü" },
  { path: "/activity", key: "activity", Icon: IconActivity, de: "Aktivität", en: "Activity", tr: "Aktivite" },
] as const;

function isTypingTarget(t: EventTarget | null): boolean {
  return (
    t instanceof HTMLInputElement ||
    t instanceof HTMLTextAreaElement ||
    t instanceof HTMLSelectElement ||
    (t instanceof HTMLElement && t.isContentEditable)
  );
}

export function Sidebar({
  me,
  route,
  onLogout,
}: {
  me: Person;
  route: Route;
  onLogout: () => void;
}) {
  const botsQuery = useQuery(botsKey(me.id), () => api.bots());
  const peopleQuery = useQuery(peopleKey(me.id), () => api.people(), { revalidate: me.role === "admin" });
  const statusQuery = useQuery(botStatusKey(me.id), () => api.botStatus());
  const inboxQuery = useQuery(inboxKey(me.id), () => api.inbox(), { events: [INBOX_CHANGED], everyMs: 60000 });
  const prefsQuery = useQuery(prefsKey(me.id), () => api.prefs());
  const bots = botsQuery.data ?? BOTS;
  const people = me.role === "admin" ? (peopleQuery.data ?? []) : [];
  const statuses = statusQuery.data ?? [];
  const inbox = inboxQuery.data ?? [];
  const prefs: Prefs = prefsQuery.data ?? { pinned: ["nar", "papatya", "reyhan"], models: {}, notifications: false };
  const [query, setQuery] = useState("");
  const [confirmOut, setConfirmOut] = useState(false);
  const [allBotsOpen, setAllBotsOpen] = useState(false);

  const helpers = useMemo(() => visibleHelperBots(me.simpleMode, bots), [me.simpleMode, bots]);
  const pinnedBots = prefs.pinned
    .map((id) => helpers.find((b) => b.id === id) ?? bots.find((b) => b.id === id))
    .filter((b): b is BotInfo => !!b);
  const pinnedIds = new Set(pinnedBots.map((b) => b.id));
  const restBots = helpers.filter((b) => !pinnedIds.has(b.id));
  const statusByBot = useMemo(() => {
    const m = new Map<BotId, BotStatus>();
    for (const s of statuses) m.set(s.botId, s);
    return m;
  }, [statuses]);

  // "Chats": my threads with activity, most recent first (sidebar frame).
  const chats = useMemo(
    () =>
      helpers
        .map((b) => ({ bot: b, at: statusByBot.get(b.id)?.lastActivityAt ?? null }))
        .filter((c) => c.at !== null && c.bot.status === "live")
        .sort((a, b) => Date.parse(b.at!) - Date.parse(a.at!)),
    [helpers, statusByBot],
  );
  const q = query.trim().toLocaleLowerCase("de");
  const matchesQ = (s: string) => !q || s.toLocaleLowerCase("de").includes(q);
  const visibleChats = chats.filter((c) => matchesQ(c.bot.name));
  const visiblePinned = pinnedBots.filter((b) => matchesQ(b.name));
  const visibleRest = restBots.filter((b) => matchesQ(b.name));
  const visiblePeople =
    me.role === "admin"
      ? people.filter((p) => p.id !== me.id && matchesQ(p.name))
      : [];
  const openCount = inbox.filter((i) => !i.resolvedAt).length;

  const personParam = route.path === "/nar" ? route.query.get("person") : null;
  const ownDiary = route.path === "/nar" && (!personParam || personParam === me.id);
  const activePersonId = personParam && personParam !== me.id ? personParam : null;
  const splitPair = route.path === "/split" ? route.query : null;

  const botActive = (bot: BotInfo) => {
    if (bot.status !== "live") return false;
    if (splitPair) {
      const l = splitPair.get("l");
      const r = splitPair.get("r");
      return bot.id === l || bot.id === r;
    }
    if (bot.kind === "diary") return bot.id === "nar" && ownDiary;
    return route.params.botId === bot.id;
  };

  // ⌘1–3 jump to the pinned bots (works while the sidebar is mounted = desktop).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (isTypingTarget(e.target)) return;
      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1 || n > pinnedBots.length) return;
      const bot = pinnedBots[n - 1];
      if (!bot) return;
      e.preventDefault();
      navigate(botPath(bot));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pinnedBots]);

  // Close the Alle-Bots panel on outside tap / Escape.
  useEffect(() => {
    if (!allBotsOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest(".bots-panel") || t.closest(".side-item.alle")) return;
      setAllBotsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAllBotsOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [allBotsOpen]);

  const botRow = (bot: BotInfo) => {
    const soon = bot.status === "soon";
    const active = botActive(bot);
    const pinIdx = pinnedBots.findIndex((b) => b.id === bot.id);
    const kbd = pinIdx >= 0 ? `⌘${pinIdx + 1}` : null;
    return (
      <div className={`side-row${soon ? " dim" : ""}`} key={bot.id}>
        <button
          type="button"
          className={`side-item${active ? " active" : ""}${soon ? " dim" : ""}`}
          disabled={soon}
          aria-current={active ? "page" : undefined}
          onClick={() => navigate(botPath(bot))}
        >
          <span className="lead">
            <Bot name={bot.id} size={22} small />
          </span>
          <span className="side-name">{bot.name}</span>
          {kbd ? (
            <span className="meta kbd">{kbd}</span>
          ) : soon ? (
            <span className="meta">{tr({ de: "Bald", en: "Soon", tr: "Yakında" })}</span>
          ) : (
            <span className="meta">{relActivity(statusByBot.get(bot.id)?.lastActivityAt ?? null)}</span>
          )}
        </button>
        {!soon && (
          <button
            type="button"
            className="side-split"
            aria-label={tr({ de: `Nebeneinander mit ${bot.name}`, en: `Side by side with ${bot.name}`, tr: `${bot.name} ile yan yana` })}
            title={tr({ de: "Nebeneinander", en: "Side by side", tr: "Yan yana" })}
            onClick={() => {
              const [l, r] = splitPairFor(bot.id as BotId);
              navigate(splitPath(l, r));
            }}
          >
            <IconColumns width={15} height={15} />
          </button>
        )}
      </div>
    );
  };

  return (
    <aside className="sidebar" aria-label={tr({ de: "Yaren Navigation", en: "Yaren navigation", tr: "Yaren gezinme" })}>
      <div className="app-head">
        <svg className="side-logo" viewBox="0 0 180 180" aria-hidden="true">
          <use href="#app-icon" />
        </svg>
        <span className="wn">Yaren</span>
      </div>

      <label className="search">
        <svg className="icon" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tr({ de: "Bots und Nachrichten", en: "Bots and messages", tr: "Botlar ve mesajlar" })}
          aria-label={tr({ de: "Bots und Familie suchen", en: "Search bots and family", tr: "Botlarda ve ailede ara" })}
        />
      </label>

      <div className="side-scroll">
        <nav className="nav">
          {NAV_ITEMS.map(({ path, key, Icon, de, en, tr: trStr }) => {
            const label = tr({ de, en, tr: trStr });
            const active =
              path === "/inbox"
                ? route.path === "/inbox"
                : route.path === path;
            return (
              <button
                key={key}
                type="button"
                className={`side-item${active ? " active" : ""}`}
                aria-current={active ? "page" : undefined}
                onClick={() => navigate(path)}
              >
                <span className="lead">
                  <Icon width={18} height={18} className="icon" />
                </span>
                <span className="side-name">{label}</span>
                {key === "inbox" && openCount > 0 && <span className="badge">{openCount}</span>}
              </button>
            );
          })}
        </nav>

        {me.role === "admin" && visiblePeople.length > 0 && (
          <>
            <div className="side-label">
              <IconChevron width={12} height={12} className="chv" />
              {tr({ de: "Familie", en: "Family", tr: "Aile" })}
            </div>
            {visiblePeople.map((p) => {
              const active = activePersonId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`side-item${active ? " active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => navigate(`/nar?person=${p.id}`)}
                >
                  <span className="lead">
                    <span className={`person person-${p.id}`} aria-hidden="true">
                      {initial(p.name)}
                    </span>
                  </span>
                  <span className="side-name">{p.name}</span>
                </button>
              );
            })}
          </>
        )}

        {visiblePinned.length > 0 && (
          <>
            <div className="side-label">
              <IconChevron width={12} height={12} className="chv" />
              {tr({ de: "Angeheftet", en: "Pinned", tr: "Sabitlenenler" })}
              <span className="cnt">{tr({ de: "max. 3", en: "max 3", tr: "en fazla 3" })}</span>
            </div>
            {visiblePinned.map((b) => botRow(b))}
          </>
        )}

        {(visibleRest.length > 0 || bots.some((b) => b.status === "soon")) && (
          <>
            <div className="side-label">
              <IconChevron width={12} height={12} className="chv" />
              {tr({ de: "Bots", en: "Bots", tr: "Botlar" })}
            </div>
            {visibleRest.map((b) => botRow(b))}
          </>
        )}

        <button
          type="button"
          className={`side-item alle${allBotsOpen ? " active" : ""}`}
          aria-expanded={allBotsOpen}
          onClick={() => setAllBotsOpen((v) => !v)}
        >
          <span className="lead">
            <IconGrid width={18} height={18} className="icon" />
          </span>
          <span className="side-name">
            {tr({ de: `Alle Bots (${bots.length})`, en: `All bots (${bots.length})`, tr: `Tüm botlar (${bots.length})` })}
          </span>
          <span className="meta">›</span>
        </button>

        {visibleChats.length > 0 && (
          <>
            <div className="side-label">
              <IconChevron width={12} height={12} className="chv" />
              {tr({ de: "Chats", en: "Chats", tr: "Sohbetler" })}
              <span className="cnt">{visibleChats.length}</span>
            </div>
            {visibleChats.map(({ bot, at }) => (
              <button
                key={`chat-${bot.id}`}
                type="button"
                className="side-item"
                onClick={() => navigate(botPath(bot))}
              >
                <span className="lead">
                  <Bot name={bot.id} size={22} small />
                </span>
                <span className="side-name">{bot.name}</span>
                <span className="meta">{relActivity(at)}</span>
              </button>
            ))}
          </>
        )}

        {visiblePinned.length === 0 && visibleRest.length === 0 && visiblePeople.length === 0 && (
          <div className="side-empty">{tr({ de: "Keine Treffer", en: "No matches", tr: "Sonuç yok" })}</div>
        )}
      </div>

      <div className={`me${route.path === "/settings" ? " active" : ""}`}>
        <span className={`person person-${me.id}`} aria-hidden="true">
          {initial(me.name)}
        </span>
        <span className="who">
          <span className="n">{me.name}</span>
          <br />
          <span className="r">{roleLabel(me.role)}</span>
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr({ de: "Abmelden", en: "Log out", tr: "Çıkış yap" })}
          onClick={() => setConfirmOut(true)}
        >
          <IconLogout width={16} height={16} className="icon" />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr({ de: "Einstellungen", en: "Settings", tr: "Ayarlar" })}
          onClick={() => navigate("/settings")}
        >
          <IconGear width={17} height={17} className="icon" />
        </button>
      </div>

      {allBotsOpen && (
        <AllBots
          bots={bots}
          pinned={prefs.pinned}
          onClose={() => setAllBotsOpen(false)}
        />
      )}

      {confirmOut && (
        <div className="sheet-scrim" onClick={() => setConfirmOut(false)}>
          <div
            className="sheet"
            role="dialog"
            aria-label={tr({ de: "Abmelden", en: "Log out", tr: "Çıkış yap" })}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-h">{tr({ de: "Wirklich abmelden?", en: "Log out?", tr: "Çıkış yapılsın mı?" })}</div>
            <p className="sheet-text">
              {tr({
                de: "Zum Wiederanmelden brauchst du einen neuen Code.",
                en: "To log back in you need a new code.",
                tr: "Tekrar giriş için yeni bir kod gerekir.",
              })}
            </p>
            <div className="sheet-actions">
              <button className="btn btn-ghost" onClick={() => setConfirmOut(false)}>
                {tr({ de: "Abbrechen", en: "Cancel", tr: "İptal" })}
              </button>
              <button
                className="btn btn-ghost danger"
                onClick={() => {
                  setConfirmOut(false);
                  onLogout();
                }}
              >
                {tr({ de: "Abmelden", en: "Log out", tr: "Çıkış yap" })}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
