import { type SetStateAction, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { botById } from "../../shared/bots";
import type { BotId, Card, ChatMessage, Person, Prefs, Reminder, RunStep } from "../../shared/types";
import { MOCK, api, isNetworkError, MESSAGE_PAGE_SIZE, patchMessagePin } from "./api";
import { Bot } from "./Bot";
import { DONE_FACE_MS, faceOfRun, type RunFaceState, type RunOutcome } from "./bot-face";
import { LiveBot } from "./bot-life/LiveBot";
import { CardActionsContext, CardView, type CardActions } from "./cards";
import { GlyphPanelRight, GlyphPin, GlyphSplit, GlyphX } from "./cards/glyphs";
import { isoFromDate } from "./format";
import { tr } from "./i18n";
import { IconArrowDown, IconChevronLeft, IconDots, IconSend, IconTrash, IconX } from "./icons";
import { DictationButton, ListeningBar, useDictation } from "./Dictation";
import { Inspector, WorkPill, runTotalMs, type DisplayStep } from "./Inspector";
import { Markdown } from "./markdown";
import { ModelChip } from "./ModelChip";
import { Reminders } from "./Reminders";
import {
  getLastChatWidth,
  setInspectorDocked,
  setLastChatWidth,
  wasInspectorDocked,
} from "./prefs-store";
import { invalidate, invalidateKey, load, useQuery } from "./query-cache";
import { invalidateReyhan, keyFor, libraryKey, messagesKey, modelsKey, prefsKey, remindersKey, removeReminderFromCache, updatePrefsCache } from "./queries";
import { navigate } from "./router";
import "./chat.css";

/** Width of the chat area (sidebar excluded) from which the Inspector docks on the right. */
const DOCK_MIN = 920;
/** Width from which the header shows the split-view action. */
const SPLIT_MIN = 700;
const INSPECTOR_KEY = "yaren.inspector";
const OLDER_THRESHOLD_SCREENS = 1.5;
const EMPTY_MESSAGES: ChatMessage[] = [];
const EMPTY_ID_SET: ReadonlySet<string> = new Set();

function mergeThreadMessages(older: ChatMessage[], head: ChatMessage[]): ChatMessage[] {
  if (older.length === 0) return head;
  const headIds = new Set(head.map((m) => m.id));
  return [...older.filter((m) => !headIds.has(m.id)), ...head];
}

function cardIdentity(card: Card): string | null {
  switch (card.type) {
    case "menu":
      return `menu:${card.menu.id}`;
    case "shopping":
      return `shopping:${card.list.id}`;
    case "reminders":
      return `reminders:${card.title}`;
    case "visual":
      return `visual:${card.id}`;
    default:
      return null;
  }
}

/** One card per menu/list/reminder view: a later version replaces the earlier one in its original slot. */
function coalesceCards(cards: Card[]): Card[] {
  const slotOf = new Map<string, number>();
  const out: Card[] = [];
  for (const card of cards) {
    const id = cardIdentity(card);
    const slot = id === null ? undefined : slotOf.get(id);
    if (slot !== undefined) {
      out[slot] = card;
      continue;
    }
    if (id !== null) slotOf.set(id, out.length);
    out.push(card);
  }
  return out.length === cards.length ? cards : out;
}

function withoutNewestOverflow(messages: ChatMessage[]): ChatMessage[] {
  return messages.length > MESSAGE_PAGE_SIZE ? messages.slice(-MESSAGE_PAGE_SIZE) : messages;
}

const chatDrafts = new Map<string, string>();

function chatDraftKey(personId: string, botId: BotId): string {
  return `${personId}:${botId}`;
}

function writeChatDraft(key: string, text: string): void {
  if (text) chatDrafts.set(key, text);
  else chatDrafts.delete(key);
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

interface ChatError {
  msg: string;
  retryText: string | null;
}

function offlineMsg(): string {
  return tr({
    de: "Keine Verbindung. Bitte versuch es gleich nochmal.",
    en: "No connection. Please try again in a moment.",
    tr: "Bağlantı yok. Lütfen birazdan tekrar dene.",
  });
}

function toError(e: unknown): string {
  if (isNetworkError(e)) return offlineMsg();
  return e instanceof Error
    ? e.message
    : tr({ de: "Etwas ist schiefgelaufen", en: "Something went wrong", tr: "Bir şeyler ters gitti" });
}

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true">
      <rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor" />
    </svg>
  );
}

/** PATCH /api/bots/:botId/messages/:id { pinned }. api.ts has no client for it yet. */
async function pinMessage(botId: BotId, id: string, pinned: boolean): Promise<void> {
  if (MOCK) {
    const { mockPinMessage } = await import("./mock/chat");
    return mockPinMessage(botId, id, pinned);
  }
  return patchMessagePin(botId, id, pinned);
}

function readInspectorClosed(): boolean {
  try {
    return localStorage.getItem(INSPECTOR_KEY) === "closed";
  } catch {
    return false;
  }
}

function useTick(active: boolean, ms = 250): void {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [active, ms]);
}

interface LiveStep {
  step: RunStep;
  seenAt: number;
}

/** Generic chat screen for kind:"chat" bots (Lale, Reyhan, Papatya, Sümbül).
 *  `embedded`/`onClose` are for the split view: no "‹ Home", an ✕ in the header instead. */
export function Chat({
  me,
  botId,
  embedded = false,
  onClose,
}: {
  me: Person;
  botId: BotId;
  embedded?: boolean;
  onClose?: () => void;
}) {
  const bot = botById(botId);
  const isPapatya = botId === "papatya";
  const draftKey = chatDraftKey(me.id, botId);

  const live = !!bot && bot.kind === "chat" && bot.status === "live";
  const messagesQuery = useQuery(messagesKey(me.id, botId), () => api.messages(botId), { revalidate: live });
  const remindersQuery = useQuery(isPapatya ? remindersKey(me.id) : null, () => api.reminders(), { revalidate: isPapatya });
  const prefsQuery = useQuery(prefsKey(me.id), () => api.prefs());
  const modelsQuery = useQuery(modelsKey(me.id), () => api.models());
  const headMessages = messagesQuery.data ?? EMPTY_MESSAGES;
  const [olderMessages, setOlderMessages] = useState<ChatMessage[]>([]);
  const [olderExhausted, setOlderExhausted] = useState(false);
  const [measuringRows, setMeasuringRows] = useState<ReadonlySet<string>>(EMPTY_ID_SET);
  const messages = useMemo(() => mergeThreadMessages(olderMessages, headMessages), [olderMessages, headMessages]);
  const setMessages = useCallback(
    (next: SetStateAction<ChatMessage[]>) => {
      messagesQuery.mutate((cur) => {
        const base = cur ?? [];
        const value = typeof next === "function" ? next(base) : next;
        return withoutNewestOverflow(value);
      });
    },
    [messagesQuery.mutate],
  );
  const loaded = messagesQuery.data !== undefined || !messagesQuery.loading;
  const reminders = remindersQuery.data ?? [];
  const setReminders = useCallback(
    (next: SetStateAction<Reminder[]>) => {
      remindersQuery.mutate((cur) => {
        const base = cur ?? [];
        return typeof next === "function" ? next(base) : next;
      });
    },
    [remindersQuery.mutate],
  );
  const prefs = prefsQuery.data ?? null;
  const models = modelsQuery.data ?? [];
  const [text, setTextState] = useState(() => chatDrafts.get(draftKey) ?? "");
  const setText = useCallback(
    (next: SetStateAction<string>) => {
      setTextState((cur) => {
        const value = typeof next === "function" ? next(cur) : next;
        writeChatDraft(draftKey, value);
        return value;
      });
    },
    [draftKey],
  );
  const [sending, setSending] = useState(false);
  const [optimisticUser, setOptimisticUser] = useState<ChatMessage | null>(null);
  const [streamText, setStreamText] = useState("");
  const [error, setError] = useState<ChatError | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [undoRem, setUndoRem] = useState<Reminder | null>(null);
  const [deletedReminderIds, setDeletedReminderIds] = useState<string[]>([]);

  // v0.3: run steps, cards, model, inspector, pins
  const [liveSteps, setLiveSteps] = useState<LiveStep[]>([]);
  const [liveCards, setLiveCards] = useState<Card[]>([]);
  const [runStart, setRunStart] = useState<number | null>(null);
  const [runOutcome, setRunOutcome] = useState<RunOutcome | null>(null);
  const [cqWidth, setCqWidth] = useState(() => (embedded ? 0 : getLastChatWidth()));
  const [dockOpen, setDockOpen] = useState(() => !readInspectorClosed());
  const [dockSteady, setDockSteady] = useState(() => !embedded && wasInspectorDocked() && !readInspectorClosed());
  const [sheetOpen, setSheetOpen] = useState(false);
  const [inspId, setInspId] = useState<string | null>(null);
  const [msgMenu, setMsgMenu] = useState<string | null>(null);
  const freshIds = useRef<Set<string>>(new Set());

  const rootRef = useRef<HTMLDivElement>(null);
  const cqRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stickBottom = useRef(true);
  const menuRef = useRef<HTMLDivElement>(null);
  const pendingDelete = useRef<{ r: Reminder; timer: ReturnType<typeof setTimeout> } | null>(null);
  const sendRef = useRef<(t?: string) => Promise<void>>(async () => {});
  const activeDraftKey = useRef(draftKey);
  const interruptionChecked = useRef(false);
  const headMessagesRef = useRef<ChatMessage[]>(headMessages);
  const previousHeadMessagesRef = useRef<ChatMessage[]>(headMessages);
  const olderMessagesRef = useRef<ChatMessage[]>(olderMessages);
  const messagesRef = useRef<ChatMessage[]>(messages);
  const loadingOlderRef = useRef(false);
  const settledOlderCursorsRef = useRef<Set<string>>(new Set());
  const olderPrefetchRef = useRef<{ cursor: string; promise: Promise<ChatMessage[]> } | null>(null);
  const prependMeasureRef = useRef<{ height: number; top: number } | null>(null);
  const justPrependedRef = useRef(false);

  headMessagesRef.current = headMessages;
  olderMessagesRef.current = olderMessages;
  messagesRef.current = messages;

  useEffect(() => {
    if (activeDraftKey.current === draftKey) return;
    activeDraftKey.current = draftKey;
    setTextState(chatDrafts.get(draftKey) ?? "");
  }, [draftKey]);

  useEffect(() => {
    if (botId !== "reyhan") return;
    const key = "yaren.reyhan-prefill";
    const consume = (value: string | null) => {
      if (!value) return;
      setText(value);
      window.setTimeout(() => taRef.current?.focus(), 0);
    };
    try {
      const pending = sessionStorage.getItem(key);
      if (pending) {
        sessionStorage.removeItem(key);
        consume(pending);
      }
    } catch {}
    const onPrefill = (event: Event) => {
      const value = (event as CustomEvent<string>).detail;
      if (typeof value === "string") consume(value);
    };
    window.addEventListener("yaren:reyhan-prefill", onPrefill);
    return () => window.removeEventListener("yaren:reyhan-prefill", onPrefill);
  }, [botId, setText]);

  const oldestMessageId = messages[0]?.id;

  function requestOlderPage(cursor: string): Promise<ChatMessage[]> {
    const prefetched = olderPrefetchRef.current;
    if (prefetched?.cursor === cursor) {
      olderPrefetchRef.current = null;
      return prefetched.promise;
    }
    return api.messages(botId, { before: cursor, limit: MESSAGE_PAGE_SIZE });
  }

  function primeOlderPrefetch(): void {
    const cursor = messagesRef.current[0]?.id;
    if (!cursor || olderExhausted || loadingOlderRef.current) return;
    if (headMessagesRef.current.length < MESSAGE_PAGE_SIZE) return;
    if (olderPrefetchRef.current?.cursor === cursor) return;
    const promise = api.messages(botId, { before: cursor, limit: MESSAGE_PAGE_SIZE });
    olderPrefetchRef.current = { cursor, promise };
    void promise.catch(() => {
      if (olderPrefetchRef.current?.promise === promise) olderPrefetchRef.current = null;
    });
  }

  async function loadOlder(): Promise<void> {
    const el = scrollRef.current;
    const cursor = messagesRef.current[0]?.id;
    if (!el || !cursor || olderExhausted || loadingOlderRef.current) return;
    if (headMessagesRef.current.length < MESSAGE_PAGE_SIZE) return;
    if (settledOlderCursorsRef.current.has(cursor) && olderPrefetchRef.current?.cursor !== cursor) return;
    loadingOlderRef.current = true;
    try {
      const page = await requestOlderPage(cursor);
      settledOlderCursorsRef.current.add(cursor);
      if (page.length < MESSAGE_PAGE_SIZE) setOlderExhausted(true);
      const known = new Set([...olderMessagesRef.current, ...headMessagesRef.current].map((m) => m.id));
      const fresh = page.filter((m) => !known.has(m.id));
      if (fresh.length === 0) return;
      prependMeasureRef.current = { height: el.scrollHeight, top: el.scrollTop };
      setMeasuringRows((cur) => new Set([...cur, ...fresh.map((m) => m.id)]));
      setOlderMessages((cur) => {
        const currentIds = new Set(cur.map((m) => m.id));
        const prepend = fresh.filter((m) => !currentIds.has(m.id));
        return prepend.length > 0 ? [...prepend, ...cur] : cur;
      });
    } catch {
      /* the next upward scroll tries again */
    } finally {
      loadingOlderRef.current = false;
    }
  }

  // The persisted cache holds only the newest page. When a send or revalidation pushes
  // rows out of that page, keep them in this mount's in-memory overflow so the thread stays contiguous.
  useEffect(() => {
    const prev = previousHeadMessagesRef.current;
    if (prev === headMessages) return;
    previousHeadMessagesRef.current = headMessages;
    if (prev.length > 0 && headMessages.length === 0) {
      olderPrefetchRef.current = null;
      settledOlderCursorsRef.current.clear();
      setOlderMessages([]);
      setOlderExhausted(false);
      return;
    }
    if (prev.length === 0 || headMessages.length === 0) return;
    const headIds = new Set(headMessages.map((m) => m.id));
    const firstKept = prev.findIndex((m) => headIds.has(m.id));
    if (firstKept <= 0) return;
    const evicted = prev.slice(0, firstKept);
    setOlderMessages((cur) => {
      const known = new Set([...cur, ...headMessages].map((m) => m.id));
      const fresh = evicted.filter((m) => !known.has(m.id));
      return fresh.length > 0 ? [...cur, ...fresh] : cur;
    });
  }, [headMessages]);

  // Fetch, but do not render, the next upward page once the current first row is stable.
  useEffect(() => {
    if (!loaded || olderExhausted || !oldestMessageId || headMessages.length < MESSAGE_PAGE_SIZE) return;
    let cancelled = false;
    const run = () => {
      if (!cancelled) primeOlderPrefetch();
    };
    const w = window as typeof window & {
      requestIdleCallback?: (callback: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (w.requestIdleCallback) {
      const handle = w.requestIdleCallback(run, { timeout: 1800 });
      return () => {
        cancelled = true;
        w.cancelIdleCallback?.(handle);
      };
    }
    const handle = window.setTimeout(run, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [loaded, olderExhausted, oldestMessageId, headMessages.length]);

  // Newly prepended rows are laid out once so the scroll correction uses real heights;
  // after that paint they rejoin content-visibility with their measured size remembered.
  useEffect(() => {
    if (measuringRows.size === 0) return;
    const ids = measuringRows;
    const frame = requestAnimationFrame(() => {
      setMeasuringRows((cur) => {
        const next = new Set(cur);
        for (const id of ids) next.delete(id);
        return next;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [measuringRows]);

  const showModel = !me.simpleMode;
  const wide = cqWidth >= DOCK_MIN;
  const canSplit = !embedded && !onClose && cqWidth >= SPLIT_MIN;

  const dictation = useDictation({
    locale: me.locale,
    onText: setText,
  });

  useTick(sending);

  useEffect(() => {
    if (runOutcome?.phase !== "done" || runOutcome.steps.some((step) => step.status === "error")) return;
    const wait = Math.max(0, DONE_FACE_MS - (Date.now() - runOutcome.finishedAt));
    const timer = setTimeout(() => {
      setRunOutcome((cur) => (cur === runOutcome ? null : cur));
    }, wait);
    return () => clearTimeout(timer);
  }, [runOutcome]);

  useEffect(() => {
    if (!live || !messagesQuery.error) return;
    setError({ msg: toError(messagesQuery.error), retryText: null });
  }, [live, messagesQuery.error]);

  // A question with no answer after it means the reply was cut off (server restart, lost connection).
  useEffect(() => {
    if (!live || interruptionChecked.current || messagesQuery.data === undefined) return;
    interruptionChecked.current = true;
    const last = messagesQuery.data.at(-1);
    if (last?.role === "user") {
      setError({
        msg: tr({
          de: "Auf diese Nachricht kam keine Antwort – die Verbindung wurde unterbrochen.",
          en: "This message got no reply – the connection was interrupted.",
          tr: "Bu mesaja yanıt gelmedi – bağlantı kesildi.",
        }),
        retryText: last.text,
      });
    }
  }, [live, messagesQuery.data]);

  // Container width drives docked inspector vs. sheet. Container queries in chat.css do the layout.
  useLayoutEffect(() => {
    const el = cqRef.current;
    if (!el) return;
    const measure = (w: number) => {
      const rounded = Math.round(w);
      if (!embedded) setLastChatWidth(rounded);
      setCqWidth(rounded);
    };
    measure(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? el.clientWidth;
      measure(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [live, embedded]);

  useEffect(() => {
    if (!embedded) setInspectorDocked(wide && dockOpen);
  }, [embedded, wide, dockOpen]);

  // Unmount: abort any in-flight stream and commit a pending reminder delete.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      const p = pendingDelete.current;
      if (p) {
        pendingDelete.current = null;
        clearTimeout(p.timer);
        void api
          .deleteReminder(p.r.id)
          .then(() => removeReminderFromCache(me.id, p.r.id))
          .catch(() => {});
      }
    },
    [],
  );

  // content-visibility rows measure themselves lazily; while bottom-anchored, follow those height corrections.
  useEffect(() => {
    const thread = threadRef.current;
    const scroller = scrollRef.current;
    if (!thread || !scroller) return;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      if (!stickBottom.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (stickBottom.current) scroller.scrollTop = scroller.scrollHeight;
      });
    });
    ro.observe(thread);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, []);

  // Prepending older rows must not move the row the user is reading.
  useLayoutEffect(() => {
    const pending = prependMeasureRef.current;
    if (!pending) return;
    prependMeasureRef.current = null;
    const el = scrollRef.current;
    if (!el) return;
    const added = el.scrollHeight - pending.height;
    if (added > 0) el.scrollTop = pending.top + added;
    justPrependedRef.current = true;
  }, [olderMessages]);

  // Auto-scroll only while the user is already at the bottom; otherwise offer "↓ Neu".
  // Layout effect: first paint already starts at the latest message instead of jumping there afterwards.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!loaded || (messages.length === 0 && !sending)) {
      el.scrollTop = 0;
      setShowNew(false);
      return;
    }
    if (stickBottom.current) {
      el.scrollTop = el.scrollHeight;
      setShowNew(false);
    } else {
      setShowNew(!justPrependedRef.current);
    }
    justPrependedRef.current = false;
  }, [loaded, messages, streamText, reminders.length, liveSteps.length, liveCards.length, sending]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    stickBottom.current = atBottom;
    if (atBottom) setShowNew(false);
    if (el.scrollTop < el.clientHeight * OLDER_THRESHOLD_SCREENS) void loadOlder();
  }

  function scrollToBottom() {
    const el = scrollRef.current;
    if (!el) return;
    stickBottom.current = true;
    el.scrollTo({ top: el.scrollHeight });
    setShowNew(false);
  }

  // Close the ⋯ menus on outside tap / Escape.
  useEffect(() => {
    if (!menuOpen && !msgMenu) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (menuRef.current?.contains(t) || t.closest?.(".um-menu")) return;
      setMenuOpen(false);
      setMsgMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setMsgMenu(null);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen, msgMenu]);

  function grow() {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }

  useEffect(grow, [text]);

  function toggleDictation() {
    if (dictation.listening) dictation.stop();
    else dictation.start(text);
  }

  async function send(rawText?: string) {
    const t = (rawText ?? text).trim();
    if (!t || sending || !bot) return;
    dictation.cancel();
    setSending(true);
    setError(null);
    setStreamText("");
    setLiveSteps([]);
    setLiveCards([]);
    setRunOutcome(null);
    setRunStart(Date.now());
    setInspId("live");
    setText((cur) => (cur.trim() === t ? "" : cur));

    // The user bubble appears at once; the SSE `user` event swaps in the stored copy.
    const local: ChatMessage = {
      id: `local-${crypto.randomUUID()}`,
      botId,
      personId: me.id,
      role: "user",
      text: t,
      createdAt: isoFromDate(new Date()),
      cards: [],
      steps: [],
      model: null,
      pinned: false,
    };
    setOptimisticUser(local);
    stickBottom.current = true;

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let acknowledged = false;
    let failed = false;
    let finished = false;
    try {
      await api.sendMessage(
        botId,
        t,
        {
          onUser: (m) => {
            acknowledged = true;
            freshIds.current.add(m.id);
            setOptimisticUser(null);
            setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
          },
          onStep: (index, step) => {
            setLiveSteps((prev) => {
              const next = prev.slice();
              const was = next[index];
              next[index] = { step, seenAt: was && was.step.status === "running" ? was.seenAt : Date.now() };
              return next;
            });
            if (botId === "reyhan" && step.kind === "befehl") invalidateReyhan(me.id);
          },
          onCard: (card) => {
            setLiveCards((prev) => coalesceCards([...prev, card]));
            if (botId === "reyhan" && (card.type === "menu" || card.type === "shopping" || card.type === "dish")) invalidateReyhan(me.id);
          },
          onDelta: (d) => setStreamText((s) => s + d),
          onDone: (m) => {
            finished = true;
            freshIds.current.add(m.id);
            setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
            setStreamText("");
            setLiveSteps([]);
            setLiveCards([]);
            setRunOutcome({ phase: "done", steps: m.steps, finishedAt: Date.now() });
            setRunStart(null);
            setInspId((cur) => (cur === "live" ? m.id : cur));
            // Papatya may have added/changed reminders during the reply.
            if (isPapatya) void load(remindersKey(me.id), () => api.reminders()).catch(() => {});
            if (botId === "reyhan") invalidateReyhan(me.id);
          },
          onError: (msg) => {
            failed = true;
            setStreamText("");
            setRunOutcome({ phase: "error" });
            setError({ msg, retryText: t });
          },
        },
        ctrl.signal,
      );
    } catch (e) {
      failed = true;
      setStreamText("");
      setRunOutcome({ phase: "error" });
      setError({ msg: toError(e), retryText: t });
    } finally {
      setSending(false);
      abortRef.current = null;
      if (!finished) {
        setStreamText("");
        setLiveSteps([]);
        setLiveCards([]);
        setRunStart(null);
        setInspId((cur) => (cur === "live" ? null : cur));
      }
      if (!acknowledged) setOptimisticUser(null);
      // Never lose the draft: hand the failed text back if the composer is empty.
      if (failed) setText((cur) => (cur.trim() ? cur : t));
    }
  }
  sendRef.current = send;

  function stop() {
    abortRef.current?.abort();
  }

  async function newChat() {
    setConfirmNew(false);
    setMenuOpen(false);
    try {
      await api.clearMessages(botId);
      previousHeadMessagesRef.current = [];
      olderPrefetchRef.current = null;
      settledOlderCursorsRef.current.clear();
      prependMeasureRef.current = null;
      setOlderMessages([]);
      setOlderExhausted(false);
      invalidateKey(libraryKey(me.id));
      invalidate(keyFor(me.id, "/api/library/research/"));
      setMessages([]);
      setStreamText("");
      setError(null);
      setInspId(null);
      setSheetOpen(false);
      stickBottom.current = true;
    } catch (e) {
      setError({ msg: toError(e), retryText: null });
    }
  }

  async function toggleReminder(r: Reminder) {
    try {
      const u = await api.updateReminder(r.id, { done: !r.done });
      setReminders((prev) => prev.map((x) => (x.id === u.id ? u : x)));
    } catch (e) {
      setError({ msg: toError(e), retryText: null });
    }
  }

  // Reminder delete goes through an 8 s undo bar; the API call only fires on
  // timeout, on a second delete, or on unmount. Until then a UI overlay hides the row without deleting the cached copy.
  function finishReminderDelete(r: Reminder, reportError: boolean) {
    void api
      .deleteReminder(r.id)
      .then(() => {
        removeReminderFromCache(me.id, r.id);
        setDeletedReminderIds((prev) => prev.filter((id) => id !== r.id));
      })
      .catch((e) => {
        setDeletedReminderIds((prev) => prev.filter((id) => id !== r.id));
        if (reportError) setError({ msg: toError(e), retryText: null });
      });
  }

  function commitPendingDelete() {
    const p = pendingDelete.current;
    if (!p) return;
    pendingDelete.current = null;
    clearTimeout(p.timer);
    setUndoRem(null);
    finishReminderDelete(p.r, true);
  }

  function requestDeleteReminder(r: Reminder) {
    commitPendingDelete();
    setDeletedReminderIds((prev) => (prev.includes(r.id) ? prev : [...prev, r.id]));
    setUndoRem(r);
    const timer = setTimeout(() => {
      pendingDelete.current = null;
      setUndoRem(null);
      finishReminderDelete(r, true);
    }, 8000);
    pendingDelete.current = { r, timer };
  }

  function undoDeleteReminder() {
    const p = pendingDelete.current;
    if (!p) return;
    pendingDelete.current = null;
    clearTimeout(p.timer);
    setUndoRem(null);
    setDeletedReminderIds((prev) => prev.filter((id) => id !== p.r.id));
  }

  async function togglePin(m: ChatMessage) {
    setMsgMenu(null);
    const next = !m.pinned;
    const applyPin = (pinned: boolean) => {
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, pinned } : x)));
      setOlderMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, pinned } : x)));
    };
    applyPin(next);
    try {
      await pinMessage(botId, m.id, next);
    } catch (e) {
      applyPin(m.pinned);
      setError({ msg: toError(e), retryText: null });
    }
  }

  // Model chip: writes prefs.models[botId].
  const currentModelId = prefs?.models[botId] ?? models[0]?.id ?? "";
  const modelLabel = models.find((m) => m.id === currentModelId)?.label ?? null;

  async function pickModel(id: string) {
    const prev = prefs;
    const base: Prefs = prefs ?? { pinned: [], models: {}, notifications: false };
    const models2 = { ...base.models, [botId]: id };
    updatePrefsCache(me.id, { ...base, models: models2 });
    try {
      updatePrefsCache(me.id, await api.updatePrefs({ models: models2 }));
    } catch (e) {
      if (prev) updatePrefsCache(me.id, prev);
      setError({ msg: toError(e), retryText: null });
    }
  }

  // Inspector
  function persistDock(open: boolean) {
    try {
      localStorage.setItem(INSPECTOR_KEY, open ? "open" : "closed");
    } catch {
      /* private mode: the choice just won't persist */
    }
  }

  function openInspector(id: string) {
    setInspId(id);
    if (wide) {
      setDockSteady(false);
      setDockOpen(true);
      persistDock(true);
    } else {
      setSheetOpen(true);
    }
  }

  function toggleInspector() {
    if (wide) {
      setDockSteady(false);
      setDockOpen((v) => {
        persistDock(!v);
        return !v;
      });
    } else {
      setSheetOpen((v) => !v);
    }
  }

  function openSplit() {
    const other = prefs?.pinned.find((id) => id !== botId) ?? (botId === "nar" ? "reyhan" : "nar");
    navigate(`/split?l=${botId}&r=${other}`);
  }

  const sendingRef = useRef(sending);
  sendingRef.current = sending;

  // What cards may ask of the chat (see cards/context.ts).
  const actions = useMemo<CardActions>(
    () => ({
      send: (t) => void sendRef.current(t),
      isSending: () => sendingRef.current,
      focusComposer: () => taRef.current?.focus(),
      openReminders: () =>
        scrollRef.current?.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" }),
    }),
    [],
  );

  // Dev-only: ?mock=1&say=<text> sends once on mount (for screenshots).
  const autoSent = useRef(false);
  useEffect(() => {
    if (!MOCK || !live || autoSent.current) return;
    const say = new URLSearchParams(location.search).get("say");
    if (say) {
      // Set the flag inside the timer: StrictMode runs this effect twice and the first run is cleaned up.
      const t = setTimeout(() => {
        autoSent.current = true;
        void send(say);
      }, 400);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  const onRootKey = useCallback((e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "i") {
      e.preventDefault();
      toggleInspectorRef.current();
    }
  }, []);
  const toggleInspectorRef = useRef(toggleInspector);
  toggleInspectorRef.current = toggleInspector;

  if (!live || !bot) return null;

  const now = Date.now();
  const streaming = sending && streamText.length > 0;
  const hasText = (s: string) => s.trim().length > 0;

  const liveRunSteps = liveSteps.filter(Boolean).map((l) => l.step);
  const liveDisplay: DisplayStep[] = liveSteps
    .filter(Boolean)
    .map((l) => ({ ...l.step, liveMs: l.step.status === "running" ? now - l.seenAt : undefined }));
  const liveElapsed = runStart !== null ? now - runStart : 0;
  const headerRun: RunFaceState = sending ? { phase: "running", steps: liveRunSteps } : (runOutcome ?? { phase: "idle" });
  const headerFace = faceOfRun(headerRun, now);

  const lastRunMsg = [...messages].reverse().find((m) => m.role === "assistant" && m.steps.length > 0);
  const inspTarget: string | null =
    sending && (inspId === "live" || inspId === null)
      ? "live"
      : inspId && inspId !== "live" && messages.some((m) => m.id === inspId)
        ? inspId
        : (lastRunMsg?.id ?? null);
  const inspMsg = inspTarget && inspTarget !== "live" ? messages.find((m) => m.id === inspTarget) : undefined;
  const inspSteps: DisplayStep[] = inspTarget === "live" ? liveDisplay : (inspMsg?.steps ?? []);
  const inspRunning = inspTarget === "live";
  const inspTotal = inspRunning ? liveElapsed : runTotalMs(inspSteps);
  const inspModel = inspMsg?.model ? (models.find((m) => m.id === inspMsg.model)?.label ?? inspMsg.model) : modelLabel;

  const visibleReminders = reminders.filter((r) => !deletedReminderIds.includes(r.id));
  const pinned = [...messages].reverse().find((m) => m.role === "user" && m.pinned);

  // Once Papatya answers with a RemindersCard, the legacy reminders box above the
  // thread would show the same data twice.
  const hasRemindersCard =
    liveCards.some((c) => c.type === "reminders") ||
    messages.some((m) => m.role === "assistant" && m.cards.some((c) => c.type === "reminders"));

  function sourcesOf(cards: Card[]): number | undefined {
    if (botId !== "suembuel") return undefined;
    const r = cards.find((c) => c.type === "research");
    return r && r.type === "research" ? r.sources.length : undefined;
  }

  function renderTurn(opts: {
    key: string;
    id: string;
    steps: RunStep[];
    running: boolean;
    elapsed: number | null;
    cards: Card[];
    body: string;
    streaming: boolean;
    fresh?: boolean;
    cv?: boolean;
  }) {
    const before = opts.cards.filter((c) => c.type !== "research");
    const after = opts.cards.filter((c) => c.type === "research");
    // Visual iframes must stay rendered: content-visibility would pause their ResizeObserver and reset their height.
    const cv = opts.cv !== false && !opts.cards.some((c) => c.type === "visual");
    return (
      <div className={`turn${cv ? " chat-cv" : ""}${opts.fresh ? " msg-enter" : ""}`} key={opts.key} data-msg={opts.id}>
        {(opts.steps.length > 0 || opts.running) && (
          <WorkPill
            botName={bot!.name}
            running={opts.running}
            elapsedMs={opts.elapsed}
            stepCount={opts.steps.length}
            sourceCount={sourcesOf(opts.cards)}
            onOpen={() => openInspector(opts.id)}
          />
        )}
        {before.map((c, i) => (
          <CardView card={c} key={`b${i}`} />
        ))}
        {(hasText(opts.body) || opts.streaming) && (
          <div className={`msg-bot${opts.streaming ? " streaming" : ""}`}>
            <Markdown text={opts.body} />
            {opts.streaming && <span className="caret" aria-hidden="true" />}
          </div>
        )}
        {after.map((c, i) => (
          <CardView card={c} key={`a${i}`} />
        ))}
      </div>
    );
  }

  const inspector = (mode: "dock" | "sheet") => (
    <Inspector
      botId={botId}
      botName={bot.name}
      steps={inspSteps}
      running={inspRunning}
      totalMs={inspTotal}
      modelLabel={inspModel}
      mode={mode}
      steady={mode === "dock" && dockSteady}
      onClose={() => {
        if (mode === "dock") {
          setDockOpen(false);
          persistDock(false);
        } else {
          setSheetOpen(false);
        }
      }}
    />
  );

  return (
    <CardActionsContext.Provider value={actions}>
      <div className="screen chat-screen" ref={rootRef} onKeyDown={onRootKey}>
        <div className="chat-cq" ref={cqRef}>
          <div className="chat-col">
            <div className="navbar chat-nav">
              {!embedded && (
                <button
                  className="back chat-back"
                  onClick={() => navigate("/")}
                  aria-label={tr({ de: "Zurück zu Home", en: "Back to Home", tr: "Ana sayfaya dön" })}
                >
                  <IconChevronLeft width={22} height={22} />
                  Home
                </button>
              )}
              <div className="bot-chip">
                <span className="bc-s">
                  <Bot name={botId} size={28} small />
                </span>
                <span className="bc-y">
                  <LiveBot name={botId} size={36} face={headerFace} interactive />
                </span>
                <div>
                  <div className="name">{bot.name}</div>
                  <div className="model">
                    <span className="sub-tag">{bot.tagline}</span>
                    {showModel && modelLabel && <span className="sub-model">{modelLabel}</span>}
                  </div>
                </div>
              </div>
              <div className="chat-acts">
                {canSplit && (
                  <button
                    className="icon-btn chat-act"
                    onClick={openSplit}
                    aria-label={tr({ de: "Nebeneinander", en: "Side by side", tr: "Yan yana" })}
                    title={tr({ de: "Nebeneinander", en: "Side by side", tr: "Yan yana" })}
                  >
                    <GlyphSplit width={18} height={18} />
                  </button>
                )}
                {wide && (
                  <button
                    className="icon-btn chat-act"
                    onClick={toggleInspector}
                    aria-label={tr({ de: "Aktivität", en: "Activity", tr: "Etkinlik" })}
                    aria-pressed={dockOpen}
                    title={tr({ de: "Aktivität (⌘I)", en: "Activity (⌘I)", tr: "Etkinlik (⌘I)" })}
                  >
                    <GlyphPanelRight width={18} height={18} />
                  </button>
                )}
                <div className="chat-menu-wrap" ref={menuRef}>
                  <button
                    className="icon-btn chat-menu-btn"
                    aria-label={tr({ de: "Menü", en: "Menu", tr: "Menü" })}
                    aria-expanded={menuOpen}
                    onClick={() => setMenuOpen((v) => !v)}
                  >
                    <IconDots width={18} height={18} />
                  </button>
                  {menuOpen && (
                    <div className="chat-menu">
                      <button
                        onClick={() => {
                          setMenuOpen(false);
                          setConfirmNew(true);
                        }}
                      >
                        {tr({ de: "Neues Gespräch", en: "New conversation", tr: "Yeni sohbet" })}
                      </button>
                    </div>
                  )}
                </div>
                {onClose && (
                  <button
                    className="xbtn"
                    onClick={onClose}
                    aria-label={tr({ de: "Schließen", en: "Close", tr: "Kapat" })}
                  >
                    <GlyphX width={15} height={15} />
                  </button>
                )}
              </div>
            </div>

            <div className="chat-scroll-wrap">
              <div className="scroll" ref={scrollRef} onScroll={onScroll}>
                {pinned && (
                  <div className="pin-strip">
                    <button
                      className="pin-strip-main"
                      onClick={() =>
                        scrollRef.current
                          ?.querySelector(`[data-msg="${pinned.id}"]`)
                          ?.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" })
                      }
                    >
                      <GlyphPin width={12} height={12} />
                      <span className="pin-strip-l">{tr({ de: "Angeheftet", en: "Pinned", tr: "Sabitlendi" })}</span>
                      <span className="pin-strip-t">{pinned.text}</span>
                    </button>
                    <button
                      className="pin-strip-x"
                      onClick={() => void togglePin(pinned)}
                      aria-label={tr({ de: "Loslösen", en: "Unpin", tr: "Sabitlemeyi kaldır" })}
                    >
                      <GlyphX width={13} height={13} />
                    </button>
                  </div>
                )}
                <div className="chat chat-thread" ref={threadRef}>
                  {isPapatya && !hasRemindersCard && (
                    <Reminders items={visibleReminders} onToggle={toggleReminder} onDelete={requestDeleteReminder} />
                  )}

                  {error && (
                    <div className="msg-bot error">
                      {error.msg}
                      {error.retryText && (
                        <button className="btn btn-soft error-retry" onClick={() => void send(error.retryText!)}>
                          {tr({ de: "Nochmal senden", en: "Send again", tr: "Tekrar gönder" })}
                        </button>
                      )}
                    </div>
                  )}

                  {!loaded ? (
                    <div
                      className="chat-skeleton"
                      role="status"
                      aria-label={tr({ de: "Nachrichten werden geladen", en: "Loading messages", tr: "Mesajlar yükleniyor" })}
                    >
                      <span className="chat-skel chat-skel-bot" />
                      <span className="chat-skel chat-skel-user" />
                      <span className="chat-skel chat-skel-short" />
                    </div>
                  ) : messages.length === 0 && !sending ? (
                    <div className="empty chat-empty">
                      <LiveBot name={botId} size={88} label={bot.name} interactive />
                      <h2 className="display chat-empty-title">{bot.name}</h2>
                      <p className="chat-intro">{bot.intro}</p>
                      {bot.suggestions.length > 0 && (
                        <div className="chat-suggest">
                          {bot.suggestions.map((s) => (
                            <button key={s} className="ff-chip ff-chip-static" onClick={() => void send(s)}>
                              {s}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      {messages.map((m) =>
                        m.role === "user" ? (
                          <div className={`um${measuringRows.has(m.id) ? "" : " chat-cv"}${m.pinned ? " pinned" : ""}${freshIds.current.has(m.id) ? " msg-enter" : ""}`} key={m.id} data-msg={m.id}>
                            {m.pinned && (
                              <div className="anchor-line">
                                <GlyphPin width={11} height={11} />
                                {tr({ de: "Angeheftet", en: "Pinned", tr: "Sabitlendi" })}
                              </div>
                            )}
                            <div className="um-row">
                              {!m.id.startsWith("local-") && (
                                <div className="um-menu">
                                  <button
                                    className="um-dots"
                                    aria-label={tr({ de: "Nachrichtenoptionen", en: "Message options", tr: "Mesaj seçenekleri" })}
                                    aria-expanded={msgMenu === m.id}
                                    onClick={() => setMsgMenu((cur) => (cur === m.id ? null : m.id))}
                                  >
                                    <IconDots width={16} height={16} />
                                  </button>
                                  {msgMenu === m.id && (
                                    <div className="um-pop">
                                      <button onClick={() => void togglePin(m)}>
                                        <GlyphPin width={15} height={15} />
                                        {m.pinned
                                          ? tr({ de: "Loslösen", en: "Unpin", tr: "Sabitlemeyi kaldır" })
                                          : tr({ de: "Anheften", en: "Pin", tr: "Sabitle" })}
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}
                              <div className="msg-user">{m.text}</div>
                            </div>
                          </div>
                        ) : (
                          renderTurn({
                            key: m.id,
                            id: m.id,
                            steps: m.steps,
                            running: false,
                            elapsed: runTotalMs(m.steps),
                            cards: coalesceCards(m.cards),
                            body: m.text,
                            streaming: false,
                            fresh: freshIds.current.has(m.id),
                            cv: !measuringRows.has(m.id),
                          })
                        ),
                      )}
                      {optimisticUser && (
                        <div className="um msg-enter" key={optimisticUser.id} data-msg={optimisticUser.id}>
                          <div className="um-row">
                            <div className="msg-user">{optimisticUser.text}</div>
                          </div>
                        </div>
                      )}
                      {sending &&
                        renderTurn({
                          key: "live",
                          id: "live",
                          steps: liveRunSteps,
                          running: true,
                          elapsed: liveElapsed,
                          cards: liveCards,
                          body: streamText,
                          streaming,
                          fresh: true,
                        })}
                    </>
                  )}
                </div>
              </div>
              {showNew && (
                <button className="new-pill chat-new" onClick={scrollToBottom}>
                  <IconArrowDown width={13} height={13} />
                  {tr({ de: "Neu", en: "New", tr: "Yeni" })}
                </button>
              )}
            </div>

            <div className="composer-dock">
              {undoRem && (
                <div className="undo-bar">
                  <span>{tr({ de: "Erinnerung gelöscht", en: "Reminder deleted", tr: "Hatırlatma silindi" })}</span>
                  <button className="btn btn-soft" onClick={undoDeleteReminder}>
                    {tr({ de: "Rückgängig", en: "Undo", tr: "Geri al" })}
                  </button>
                </div>
              )}
              <ListeningBar
                listening={dictation.listening}
                problem={dictation.problem}
                onStop={dictation.stop}
                onDismiss={dictation.clearProblem}
              />
              <div className="ffwrap">
                <div className="composer-box">
                  <div className="composer">
                    <textarea
                      ref={taRef}
                      className="field"
                      rows={1}
                      enterKeyHint="send"
                      placeholder={tr({
                        de: `Nachricht an ${bot.name} …`,
                        en: `Message ${bot.name} …`,
                        tr: `${bot.name} adlı yardımcıya yaz …`,
                      })}
                      value={text}
                      onChange={(e) => {
                        dictation.cancel();
                        setText(e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void send();
                        }
                      }}
                      aria-label={tr({
                        de: `Nachricht an ${bot.name}`,
                        en: `Message ${bot.name}`,
                        tr: `${bot.name} adlı yardımcıya mesaj`,
                      })}
                    />
                    <div className="bar">
                      {showModel && models.length > 0 && (
                        <ModelChip models={models} currentId={currentModelId} onPick={(id) => void pickModel(id)} disabled={sending} />
                      )}
                      <DictationButton
                        supported={dictation.supported}
                        listening={dictation.listening}
                        onClick={toggleDictation}
                      />
                      {text.length > 0 && !sending && (
                        <button
                          className="icon-btn"
                          aria-label={tr({ de: "Text löschen", en: "Clear text", tr: "Metni sil" })}
                          onClick={() => {
                            const wasEditing = document.activeElement === taRef.current;
                            dictation.cancel();
                            setText("");
                            if (wasEditing) taRef.current?.focus();
                          }}
                        >
                          <IconX width={18} height={18} />
                        </button>
                      )}
                      {sending ? (
                        <button
                          className="send stop"
                          aria-label={tr({ de: "Antwort abbrechen", en: "Stop answer", tr: "Yanıtı durdur" })}
                          onClick={stop}
                        >
                          <StopIcon />
                        </button>
                      ) : (
                        <button
                          className={`send${text.trim() ? "" : " off"}`}
                          aria-label={tr({ de: "Senden", en: "Send", tr: "Gönder" })}
                          onClick={() => void send()}
                          disabled={!text.trim()}
                        >
                          <IconSend width={18} height={18} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {wide && dockOpen && inspector("dock")}
        </div>

        {!wide && sheetOpen && inspector("sheet")}

        {confirmNew && (
          <div className="sheet-scrim" onClick={() => setConfirmNew(false)}>
            <div
              className="sheet"
              role="dialog"
              aria-label={tr({ de: "Neues Gespräch", en: "New conversation", tr: "Yeni sohbet" })}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="sheet-h">{tr({ de: "Neues Gespräch?", en: "New conversation?", tr: "Yeni sohbet?" })}</div>
              <p className="sheet-text">
                {tr({
                  de: `Dein bisheriger Chat mit ${bot.name} wird gelöscht.`,
                  en: `Your chat with ${bot.name} so far will be deleted.`,
                  tr: `${bot.name} ile şimdiye kadarki sohbetin silinecek.`,
                })}
              </p>
              <div className="sheet-actions">
                <button className="btn btn-ghost" onClick={() => setConfirmNew(false)}>
                  {tr({ de: "Abbrechen", en: "Cancel", tr: "Vazgeç" })}
                </button>
                <button className="btn btn-ghost danger" onClick={() => void newChat()}>
                  <IconTrash width={16} height={16} />
                  {tr({ de: "Neues Gespräch", en: "New conversation", tr: "Yeni sohbet" })}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </CardActionsContext.Provider>
  );
}
