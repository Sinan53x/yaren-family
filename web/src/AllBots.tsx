import { useEffect, useRef, useState } from "react";
import type { BotId, BotInfo } from "../../shared/types";
import { api } from "./api";
import { Bot } from "./Bot";
import { tr } from "./i18n";
import { getMe } from "./me-store";
import { updatePrefsCache } from "./queries";
import { botPath, navigate } from "./router";

const MAX_PINNED = 3;

function GripIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="9" cy="5" r="1.7" />
      <circle cx="15" cy="5" r="1.7" />
      <circle cx="9" cy="12" r="1.7" />
      <circle cx="15" cy="12" r="1.7" />
      <circle cx="9" cy="19" r="1.7" />
      <circle cx="15" cy="19" r="1.7" />
    </svg>
  );
}

function PinIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={filled ? 0 : 1.75}
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z" />
    </svg>
  );
}

/** "Alle Bots" overflow panel (web-sidebar-viele-bots): search, pinned 3/3,
 *  pin toggles writing updatePrefs, reorder by drag or ↑/↓. */
export function AllBots({
  bots,
  pinned,
  onClose,
}: {
  bots: BotInfo[];
  pinned: BotId[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [draftPinned, setDraftPinned] = useState(pinned);
  const [busy, setBusyState] = useState(false);
  const dragIdRef = useRef<BotId | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    if (!busy) setDraftPinned(pinned);
  }, [pinned, busy]);

  const setBusy = (next: boolean) => {
    busyRef.current = next;
    setBusyState(next);
  };

  const q = query.trim().toLocaleLowerCase("de");
  const matches = (b: BotInfo) => !q || b.name.toLocaleLowerCase("de").includes(q);
  const shownPinned = draftPinned.slice(0, MAX_PINNED);
  const pinnedBots = shownPinned.map((id) => bots.find((b) => b.id === id)).filter((b): b is BotInfo => !!b && matches(b));
  const otherBots = bots.filter((b) => !shownPinned.includes(b.id) && matches(b));
  const full = shownPinned.length >= MAX_PINNED;

  function persist(next: BotId[]) {
    if (busyRef.current) return;
    setBusy(true);
    setError(null);
    setDraftPinned(next);
    void api
      .updatePrefs({ pinned: next.slice(0, MAX_PINNED) })
      .then((prefs) => {
        const me = getMe();
        if (me) updatePrefsCache(me.id, prefs);
        setDraftPinned(prefs.pinned);
      })
      .catch(() => {
        setDraftPinned(pinned);
        setError(tr({ de: "Das Anheften hat nicht geklappt.", en: "Pinning failed.", tr: "Sabitleme olmadı." }));
      })
      .finally(() => setBusy(false));
  }

  function togglePin(bot: BotInfo) {
    if (bot.status !== "live" || busyRef.current) return;
    if (shownPinned.includes(bot.id)) {
      persist(shownPinned.filter((id) => id !== bot.id));
    } else if (!full) {
      persist([...shownPinned, bot.id]);
    }
  }

  function movePinned(id: BotId, dir: -1 | 1) {
    if (busyRef.current) return;
    const i = shownPinned.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= shownPinned.length) return;
    const next = [...shownPinned];
    [next[i], next[j]] = [next[j]!, next[i]!];
    persist(next);
  }

  function reorderDrag(targetId: BotId) {
    const drag = dragIdRef.current;
    if (!drag || drag === targetId || busyRef.current) return;
    const next = shownPinned.filter((id) => id !== drag);
    const at = next.indexOf(targetId);
    if (at < 0) return;
    next.splice(at, 0, drag);
    persist(next);
  }

  function row(bot: BotInfo, isPinned: boolean) {
    const soon = bot.status === "soon";
    return (
      <div
        key={bot.id}
        className={`sh-row${isPinned ? " pinned" : ""}${soon ? " dim" : ""}`}
        role="button"
        tabIndex={soon ? -1 : 0}
        draggable={isPinned && !soon && !busy}
        onDragStart={(e) => {
          dragIdRef.current = bot.id;
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(e) => {
          if (!dragIdRef.current || soon) return;
          e.preventDefault();
          reorderDrag(bot.id);
        }}
        onDragEnd={() => {
          dragIdRef.current = null;
        }}
        onKeyDown={(e) => {
          if (isPinned && !soon && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            e.preventDefault();
            movePinned(bot.id, e.key === "ArrowUp" ? -1 : 1);
          }
        }}
        onClick={() => {
          if (soon) return;
          onClose();
          navigate(botPath(bot));
        }}
      >
        <span className="lead">
          <Bot name={bot.id} size={22} small />
        </span>
        <span className="who">
          <span className="nm">{bot.name}</span>
          <br />
          <span className="jb">{bot.tagline}</span>
        </span>
        <button
          type="button"
          className="pbtn"
          aria-label={isPinned ? `${bot.name} loslösen` : `${bot.name} anheften`}
          aria-pressed={isPinned}
          disabled={soon || busy || (!isPinned && full)}
          onClick={(e) => {
            e.stopPropagation();
            togglePin(bot);
          }}
        >
          <PinIcon filled={isPinned} />
        </button>
        <span className="grip" aria-hidden="true">
          <GripIcon />
        </span>
      </div>
    );
  }

  return (
    <div className="bots-panel" role="dialog" aria-label={tr({ de: "Alle Bots", en: "All bots", tr: "Tüm botlar" })}>
      <label className="sh-search">
        <svg className="icon" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tr({ de: "Bot suchen …", en: "Search bots …", tr: "Bot ara …" })}
          aria-label={tr({ de: "Bot suchen", en: "Search bots", tr: "Bot ara" })}
        />
      </label>
      <div className="sh-scroll">
        <div className="sh-label">
          {tr({ de: "Angeheftet", en: "Pinned", tr: "Sabitlenenler" })}
          <span>
            {shownPinned.length} / {MAX_PINNED}
          </span>
        </div>
        {pinnedBots.length === 0 && <div className="sh-empty">{tr({ de: "Keine Treffer", en: "No matches", tr: "Sonuç yok" })}</div>}
        {pinnedBots.map((b) => row(b, true))}
        <div className="sh-label">
          {tr({ de: "Weitere Bots", en: "More bots", tr: "Diğer botlar" })}
          <span>{otherBots.length}</span>
        </div>
        {otherBots.map((b) => row(b, false))}
      </div>
      {error && <p className="pg-err" role="alert">{error}</p>}
      <div className="sh-foot">
        <GripIcon />
        {tr({
          de: `${shownPinned.length}/${MAX_PINNED} angeheftet · anheften oder nach oben ziehen`,
          en: `${shownPinned.length}/${MAX_PINNED} pinned · pin or drag up`,
          tr: `${shownPinned.length}/${MAX_PINNED} sabitlendi · sabitle veya yukarı sürükle`,
        })}
      </div>
    </div>
  );
}
