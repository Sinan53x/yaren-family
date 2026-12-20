import { type SetStateAction, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseMeal } from "../../shared/nar-parse";
import type { CreateMealRequest, Meal, MealItem, MealSlot, Person } from "../../shared/types";
import "./nar.css";
import { TimeSelect } from "./TimeSelect";
import { MOCK, api, isNetworkError } from "./api";
import { Bot } from "./Bot";
import { LiveBot } from "./bot-life/LiveBot";
import { BarcodeSheet } from "./capture/BarcodeSheet";
import { CaptureChips, CaptureTiles, IconBarcode, IconCamera, RecentPicks } from "./capture/Capture";
import { DayOverview, MealResult, RunPill, type RunStep } from "./capture/Entry";
import { downscaleImage } from "./capture/image";
import { kcalNumber, longDay, relDayInline, relDay, slotName } from "./capture/text";
import { GlyphSplit, GlyphX } from "./cards/glyphs";
import { DictationButton, ListeningBar, useDictation } from "./Dictation";
import { IconCheck, IconChevronLeft, IconChevronRight, IconPencil, IconPlus, IconTrash, IconUndo, IconX } from "./icons";
import { navigate, splitPath } from "./router";
import { tr } from "./i18n";
import { addDays, berlinISO, dateKey, dayOffsetOf, mealsBySlot, timeHM, todayKey } from "./format";
import { get, useQuery } from "./query-cache";
import {
  mealsKey,
  peopleKey,
  prefetchNarNeighbourhood,
  recentMealsKey,
  removeMealFromCache,
  upsertMealInCache,
} from "./queries";

const UNDO_MS = 30000; // "Eintrag gelöscht" bar
const SLOW_SEND_MS = 300;
const SPLIT_MIN = 700; // same threshold as Chat: the "Nebeneinander" button is desktop-only

const DAY_WORD = /\b(heute|gestern|vorgestern|yesterday|today|day before yesterday)\b/i;

const narDrafts = new Map<string, string>();

function narDraftKey(personId: string, day: string): string {
  return `${personId}:${day}`;
}

function writeNarDraft(key: string, text: string): void {
  if (text) narDrafts.set(key, text);
  else narDrafts.delete(key);
}

/** Day offset (0 heute, -1 gestern, -2 vorgestern) when the draft names a day, else null. */
function dayWordOffset(raw: string): number | null {
  const m = raw.match(DAY_WORD);
  if (!m) return null;
  const w = m[0].toLowerCase();
  if (w.includes("vorgestern") || w.includes("before")) return -2;
  if (w.includes("gestern") || w.includes("yesterday")) return -1;
  return 0;
}

/** Same slot boundaries as the server (server/slot.ts). */
function slotForHM(hm: string): MealSlot {
  const [h = 0, m = 0] = hm.split(":").map(Number);
  const t = h * 60 + m;
  if (t >= 5 * 60 && t < 11 * 60 + 30) return "fruehstueck";
  if (t >= 11 * 60 + 30 && t < 14 * 60 + 30) return "mittag";
  if (t >= 14 * 60 + 30 && t < 17 * 60 + 30) return "nachmittag";
  if (t >= 17 * 60 + 30 && t < 22 * 60) return "abend";
  return "nacht";
}

function parseLocal(raw: string) {
  try {
    return parseMeal(raw, new Date());
  } catch {
    return null;
  }
}

/** "2 Spiegeleier · 3 Scheiben Sauerteigbrot · Butter" */
function itemsLine(items: MealItem[]): string {
  return items.map((i) => (i.qty ? `${i.qty} ${i.name}` : i.name)).join(" · ");
}

type Via = NonNullable<CreateMealRequest["via"]>;

/** The AI's reading of the draft: foods, kcal estimate, how long it took. */
interface AiRead {
  raw: string;
  what: string;
  items: MealItem[];
  kcal: number | null;
  ms: number;
}

interface TimePick {
  dayOffset: number; // 0 heute, -1 gestern, -2 vorgestern
  time: string; // "HH:MM"
}

interface ChatError {
  msg: string;
  retry: "send" | "load" | null;
}

const offlineMsg = () =>
  tr({
    de: "Keine Verbindung. Bitte versuch es gleich nochmal.",
    en: "No connection. Please try again in a moment.",
    tr: "Bağlantı yok. Lütfen birazdan tekrar dene.",
  });

function toChatError(e: unknown, fallback: string, retry: "send" | "load"): ChatError {
  if (isNetworkError(e)) return { msg: offlineMsg(), retry };
  return { msg: e instanceof Error ? e.message : fallback, retry: null };
}

/** Meal as the object of "Ich habe dein … eingetragen" (German needs the accusative). */
function loggedSentence(slot: Meal["slot"], who: string | null): string {
  if (who) {
    return tr({
      de: `Ich habe den Eintrag für ${who} gespeichert.`,
      en: `I saved the entry for ${who}.`,
      tr: `${who} için kaydı kaydettim.`,
    });
  }
  const de = {
    fruehstueck: "dein Frühstück",
    mittag: "dein Mittagessen",
    nachmittag: "deinen Kaffee",
    abend: "dein Abendessen",
    nacht: "deinen Snack",
  }[slot];
  const en = {
    fruehstueck: "your breakfast",
    mittag: "your lunch",
    nachmittag: "your coffee",
    abend: "your dinner",
    nacht: "your snack",
  }[slot];
  return tr({
    de: `Ich habe ${de} eingetragen. Afiyet olsun!`,
    en: `I logged ${en}. Afiyet olsun!`,
    tr: "Öğününü kaydettim. Afiyet olsun!",
  });
}

/** `embedded`/`onClose` are for the split view: no "‹ Home", an ✕ in the navbar instead. */
export function Nar({
  me,
  personId,
  embedded = false,
  onClose,
}: {
  me: Person;
  personId?: string;
  embedded?: boolean;
  onClose?: () => void;
}) {
  const mockParams = useMemo(
    () => (MOCK ? new URLSearchParams(location.search) : null),
    [],
  );
  const [resolvedPerson, setPerson] = useState<Person | null>(() => {
    if (!personId || personId === me.id) return me;
    return get<Person[]>(peopleKey(me.id))?.data.find((p) => p.id === personId) ?? null;
  });
  const targetKnown = resolvedPerson !== null;
  const person = resolvedPerson ?? me;
  const [offset, setOffset] = useState(() => {
    const d = mockParams?.get("day");
    return d ? Math.min(0, Number.parseInt(d, 10) || 0) : 0;
  });
  const ownerId = personId ?? me.id;
  const key = addDays(todayKey(), offset);
  const viewingOther = person.id !== me.id;
  const requestedPerson = viewingOther ? person.id : undefined;
  const mealsQuery = useQuery(targetKnown ? mealsKey(me.id, person.id, key) : null, () => api.meals(requestedPerson, key));
  const meals = mealsQuery.data ?? [];
  const mealsLoaded = targetKnown && (mealsQuery.data !== undefined || !mealsQuery.loading);
  const recentQuery = useQuery(
    targetKnown ? recentMealsKey(me.id, viewingOther ? person.id : undefined) : null,
    () => api.recentMeals(requestedPerson),
  );
  const recent = recentQuery.data ?? [];
  const peopleQuery = useQuery(peopleKey(me.id), () => api.people());
  const draftKey = narDraftKey(ownerId, key);
  const [text, setTextState] = useState(() => mockParams?.get("draft") ?? narDrafts.get(draftKey) ?? "");
  const setText = useCallback(
    (next: SetStateAction<string>) => {
      setTextState((cur) => {
        const value = typeof next === "function" ? next(cur) : next;
        writeNarDraft(draftKey, value);
        return value;
      });
    },
    [draftKey],
  );
  const [sending, setSending] = useState(false);
  const [slowSend, setSlowSend] = useState(false);
  const [anchored, setAnchored] = useState<{
    raw: string;
    meal: Meal;
    steps: RunStep[];
  } | null>(null);
  const [pick, setPick] = useState<TimePick | null>(null);
  const [pickOpen, setPickOpen] = useState(false);
  const [edit, setEdit] = useState<Meal | null>(null);
  const [editWhat, setEditWhat] = useState("");
  const [editDate, setEditDate] = useState("");
  const [editTime, setEditTime] = useState("");
  const [undoEntry, setUndoEntry] = useState<Meal | null>(null);
  const [error, setError] = useState<ChatError | null>(null);
  /** Kind, non-red messages: an unknown barcode, a photo that isn't food, a mic that's off. */
  const [note, setNote] = useState<string | null>(null);
  // Last AI reading, only kept while it still describes the current draft.
  const [ai, setAi] = useState<AiRead | null>(null);
  const [aiPending, setAiPending] = useState(false);
  // Capture state: how the draft came to be, and what is being read right now.
  const [via, setVia] = useState<Via>("text");
  const [busy, setBusy] = useState<null | "photo" | "barcode">(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [cqWidth, setCqWidth] = useState(0);

  const taRef = useRef<HTMLTextAreaElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pickRef = useRef<HTMLDivElement>(null);
  const plusRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const undoDeleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pickInit = useRef(false);
  const autoSent = useRef(false);
  const aiAbort = useRef<AbortController | null>(null);
  const textRef = useRef(text);
  const alive = useRef(true);
  /** A reading that came with a photo, so the draft needn't be parsed a second time. */
  const preset = useRef<AiRead | null>(null);
  /** The capture step (photo / barcode) that produced the draft, for the work pill. */
  const lead = useRef<RunStep | null>(null);
  /** Quick picks parse immediately instead of waiting for typing to stop. */
  const parseNow = useRef(false);
  const voiceStarted = useRef(false);
  const activeDraftKey = useRef(draftKey);

  useEffect(() => {
    if (activeDraftKey.current === draftKey) return;
    activeDraftKey.current = draftKey;
    setTextState(narDrafts.get(draftKey) ?? "");
    setPick(null);
    setPickOpen(false);
    pickInit.current = false;
  }, [draftKey]);

  const groups = mealsBySlot(meals);

  const speech = useDictation({
    locale: me.locale,
    onText: (full) => {
      setVia("voice");
      setText(full);
    },
  });

  const prevPersonId = useRef(personId);
  useEffect(() => {
    if (!personId || personId === me.id) {
      setPerson(me);
      return;
    }
    const p = peopleQuery.data?.find((x) => x.id === personId);
    if (p) setPerson(p);
  }, [personId, me, peopleQuery.data]);

  // The parent keys this screen by person, but if it ever doesn't, a person
  // switch must not leave the previous person's anchored banner, undo windows,
  // draft or AI chips behind.
  useEffect(() => {
    if (prevPersonId.current === personId) return;
    prevPersonId.current = personId;
    setAnchored(null);
    setUndoEntry(null);
    setPick(null);
    setPickOpen(false);
    setAi(null);
    setAiPending(false);
    setError(null);
    setNote(null);
    setVia("text");
    preset.current = null;
    lead.current = null;
    if (undoDeleteTimer.current) clearTimeout(undoDeleteTimer.current);
    aiAbort.current?.abort();
  }, [personId]);

  // Timers and the in-flight AI parse must not outlive the screen.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (undoDeleteTimer.current) clearTimeout(undoDeleteTimer.current);
      aiAbort.current?.abort();
    };
  }, []);

  useEffect(
    () => () => {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
    },
    [photoUrl],
  );

  const load = useCallback(() => {
    mealsQuery.refresh();
  }, [mealsQuery.refresh]);

  useEffect(() => {
    if (!mealsQuery.error) return;
    setError(toChatError(mealsQuery.error, tr({ de: "Laden fehlgeschlagen", en: "Loading failed", tr: "Yükleme başarısız" }), "load"));
  }, [mealsQuery.error]);

  useEffect(() => {
    if (mealsQuery.data) prefetchNarNeighbourhood(me.id, person.id, key);
  }, [me.id, person.id, key, mealsQuery.data]);

  const loadRecent = useCallback(() => {
    recentQuery.refresh();
  }, [recentQuery.refresh]);

  // A manual day switch ends the "Eintrag gelöscht" window.
  function changeOffset(next: number) {
    setUndoEntry(null);
    if (undoDeleteTimer.current) clearTimeout(undoDeleteTimer.current);
    setOffset(next);
  }

  // Diary loads open at the day overview; only an in-flight save follows the bottom.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || anchored) return;
    el.scrollTo({ top: sending ? el.scrollHeight : 0 });
  }, [meals, mealsLoaded, anchored, sending]);

  useLayoutEffect(() => {
    // .anchor-block is always the first child of .chat, so top:0 pins it fully
    // visible; scrollIntoView raced the rise animation and clipped 8px.
    if (anchored) scrollRef.current?.scrollTo({ top: 0 });
  }, [anchored]);

  // Container width decides whether the desktop "Nebeneinander" button fits (same rule as Chat).
  useEffect(() => {
    const el = screenRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? el.clientWidth;
      setCqWidth(Math.round(w));
    });
    ro.observe(el);
    setCqWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const canSplit = !embedded && !onClose && cqWidth >= SPLIT_MIN;

  const wantsVoice = useMemo(() => new URLSearchParams(location.search).get("voice") === "1", []);

  // /nar?voice=1 (Home's big "Sprechen" button) starts listening right away.
  useEffect(() => {
    if (!wantsVoice || voiceStarted.current) return;
    voiceStarted.current = true;
    if (speech.supported) speech.start("");
    else
      setNote(
        tr({
          de: "Diktieren geht hier nicht. Du kannst das 🎤 auf deiner Tastatur benutzen.",
          en: "Dictation is not available here. You can use the 🎤 on your keyboard.",
          tr: "Dikte burada kullanılamıyor. Klavyendeki 🎤 simgesini kullanabilirsin.",
        }),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The "Nar braut…" pill only appears for slow saves (>300 ms).
  useEffect(() => {
    if (!sending) {
      setSlowSend(false);
      return;
    }
    const t = setTimeout(() => setSlowSend(true), SLOW_SEND_MS);
    return () => clearTimeout(t);
  }, [sending]);

  const parsed = useMemo(() => (text.trim() ? parseLocal(text) : null), [text]);
  const ffVisible = text.trim().length > 0;

  useEffect(() => {
    textRef.current = text;
  }, [text]);

  // AI item split: the rules parse above stays instant for the time/day chips;
  // 700 ms after typing stops the server's LLM splits the foods and estimates kcal.
  // A photo brings its own reading, a quick pick parses at once.
  useEffect(() => {
    const raw = text.trim();
    setAi(null);
    if (!raw) {
      setAiPending(false);
      return;
    }
    const pre = preset.current;
    if (pre && pre.raw === raw) {
      setAi(pre);
      setAiPending(false);
      return;
    }
    setAiPending(true);
    const ctrl = new AbortController();
    aiAbort.current = ctrl;
    const wait = parseNow.current ? 0 : 700;
    parseNow.current = false;
    const timer = setTimeout(() => {
      const t0 = performance.now();
      api
        .parse(raw, { ai: true, signal: ctrl.signal })
        .then((p) => {
          if (ctrl.signal.aborted) return;
          setAiPending(false);
          // Only keep the result while the draft is still the sentence it parsed,
          // and only when the LLM actually answered (rules fallback shows no chips).
          if (p.source === "ai" && textRef.current.trim() === raw) {
            setAi({ raw, what: p.what, items: p.items, kcal: p.kcal, ms: performance.now() - t0 });
          }
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setAiPending(false);
        });
    }, wait);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [text]);

  // The day the draft will land on: explicit pick > day word in the text > the day being viewed.
  const textDayOff = ffVisible ? dayWordOffset(text) : null;
  const effDayOff = pick?.dayOffset ?? textDayOff ?? offset;

  // Time chip state: explicit pick wins, else parsed value, else "jetzt".
  const chipTime: TimePick = pick ?? {
    dayOffset: effDayOff,
    time: parsed ? timeHM(parsed.eatenAt) : timeHM(new Date().toISOString()),
  };
  const chipDayWord = relDayInline(addDays(todayKey(), chipTime.dayOffset));
  const nowWord = tr({ de: "jetzt", en: "now", tr: "şimdi" });
  const chipTimeLabel =
    parsed || pick
      ? `${chipDayWord}, ${chipTime.time}`
      : chipTime.dayOffset === 0
        ? nowWord
        : `${chipDayWord}, ${nowWord}`;
  // The meal word follows the time actually shown on the chip (a picked time, or the parsed one).
  const chipSlot: MealSlot | null = parsed || pick ? slotForHM(chipTime.time) : null;

  function openPicker() {
    if (!pickInit.current || !pick) {
      const p = parsed;
      setPick({
        dayOffset: textDayOff ?? offset,
        time: p ? timeHM(p.eatenAt) : timeHM(new Date().toISOString()),
      });
      pickInit.current = true;
    }
    setPickOpen((v) => !v);
  }

  // Close the time sheet on outside tap (except the chip that toggles it) and Escape.
  useEffect(() => {
    if (!pickOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (pickRef.current?.contains(t as Node)) return;
      if (t?.closest?.(".ff-chip")) return;
      setPickOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPickOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [pickOpen]);

  // Same for the "+" menu.
  useEffect(() => {
    if (!plusOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (plusRef.current?.contains(t as Node) || t?.closest?.("[data-plus]")) return;
      setPlusOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPlusOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [plusOpen]);

  useEffect(() => {
    if (!ffVisible) setPickOpen(false);
  }, [ffVisible]);

  // Escape closes the edit sheet too.
  useEffect(() => {
    if (!edit) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setEdit(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [edit]);

  function grow() {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }

  useEffect(grow, [text]);

  // ---- capture: Foto, Barcode, Sprechen, quick picks -------------------------------------------------

  function clearDraft() {
    speech.cancel();
    setText("");
    setVia("text");
    preset.current = null;
    lead.current = null;
    setPhotoUrl(null);
  }

  /** Fill the composer from a capture; the strip then previews it like typed text. */
  function fill(raw: string, how: Via, reading: AiRead | null, step: RunStep | null) {
    speech.cancel();
    setNote(null);
    setError(null);
    setVia(how);
    preset.current = reading;
    lead.current = step;
    parseNow.current = reading === null;
    setText(raw);
  }

  function pickRecent(what: string) {
    setPhotoUrl(null);
    fill(what, "text", null, null);
  }

  function openFoto() {
    if (!targetKnown) return;
    setPlusOpen(false);
    setNote(null);
    fileRef.current?.click();
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setBusy("photo");
    setNote(null);
    setError(null);
    const t0 = performance.now();
    try {
      const { blob, previewUrl } = await downscaleImage(file);
      if (!alive.current) {
        URL.revokeObjectURL(previewUrl);
        return;
      }
      setPhotoUrl(previewUrl);
      const p = await api.parsePhoto(blob, viewingOther ? person.id : undefined);
      if (!alive.current) return;
      const ms = performance.now() - t0;
      const what = p.what.trim();
      fill(what, "photo", { raw: what, what: p.what, items: p.items, kcal: p.kcal, ms }, {
        label: tr({ de: "Foto angesehen", en: "Looked at the photo", tr: "Fotoğrafa baktı" }),
        ms,
      });
    } catch (e) {
      if (!alive.current) return;
      setPhotoUrl(null);
      if (isNetworkError(e)) setError({ msg: offlineMsg(), retry: null });
      else
        setNote(
          e instanceof Error && e.message
            ? e.message
            : tr({
                de: "Das Foto konnte ich nicht lesen. Versuch es nochmal oder schreib kurz auf, was es ist.",
                en: "I couldn't read that photo. Try again, or just write what it is.",
                tr: "Fotoğrafı okuyamadım. Tekrar dene ya da ne olduğunu kısaca yaz.",
              }),
        );
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  function openBarcode() {
    if (!targetKnown) return;
    setPlusOpen(false);
    setNote(null);
    setScanOpen(true);
  }

  async function onEan(ean: string) {
    setScanOpen(false);
    setBusy("barcode");
    const t0 = performance.now();
    try {
      const prod = await api.barcode(ean);
      if (!alive.current) return;
      if (!prod) {
        setNote(
          tr({
            de: "Dieses Produkt kenne ich noch nicht. Schreib einfach auf, was es ist.",
            en: "I don't know this product yet. Just write what it is.",
            tr: "Bu ürünü henüz tanımıyorum. Ne olduğunu kısaca yaz.",
          }),
        );
        return;
      }
      const portion = tr({ de: "1 Portion", en: "1 serving", tr: "1 porsiyon" });
      const raw = `${portion} ${prod.name}${prod.brand ? ` (${prod.brand})` : ""}`;
      setPhotoUrl(null);
      fill(raw, "barcode", null, {
        label: tr({ de: "Barcode nachgeschlagen", en: "Looked up the barcode", tr: "Barkoda baktı" }),
        ms: performance.now() - t0,
      });
    } catch (e) {
      if (!alive.current) return;
      if (isNetworkError(e)) setError({ msg: offlineMsg(), retry: null });
      else setNote(e instanceof Error ? e.message : null);
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  function toggleVoice() {
    if (!targetKnown) return;
    setPlusOpen(false);
    if (!speech.supported) return;
    setNote(null);
    if (speech.listening) speech.stop();
    else speech.start(textRef.current);
  }

  // ---- logging ----------------------------------------------------------------------------------------

  async function send() {
    const raw = text.trim();
    if (!raw || sending || !targetKnown) return;
    speech.cancel();
    setSending(true);
    setError(null);
    setNote(null);
    setPickOpen(false);
    const t0 = performance.now();
    try {
      const body: CreateMealRequest = { raw, via };
      // If the AI reading still describes this exact draft, hand its items, corrected
      // `what` and kcal to the server; otherwise the server parses on its own.
      const read = ai && ai.raw === raw ? ai : null;
      if (read) {
        body.what = read.what;
        if (read.items.length > 0) body.items = read.items;
        if (read.kcal !== null) body.kcal = read.kcal;
      }
      if (viewingOther && me.role === "admin") body.personId = person.id;
      if (pick) {
        body.eatenAt = berlinISO(addDays(todayKey(), pick.dayOffset), pick.time);
      } else if (offset !== 0 && textDayOff === null) {
        // Viewing a past day and no day word typed: log onto the viewed day.
        const t = parsed ? timeHM(parsed.eatenAt) : timeHM(new Date().toISOString());
        body.eatenAt = berlinISO(addDays(todayKey(), offset), t);
      }
      const meal = await api.createMeal(body);
      upsertMealInCache(me.id, meal);
      const steps: RunStep[] = [];
      if (lead.current) steps.push(lead.current);
      else if (read)
        steps.push({
          label: tr({ de: "Satz gelesen", en: "Read the sentence", tr: "Cümleyi okudu" }),
          ms: read.ms,
        });
      steps.push({
        label: tr({ de: "Eintrag gespeichert", en: "Saved the entry", tr: "Kaydı kaydetti" }),
        ms: performance.now() - t0,
      });
      setAnchored({ raw, meal, steps });
      clearDraft();
      setPick(null);
      pickInit.current = false;
      // Follow the entry: jump to the day it was saved on.
      setOffset(Math.min(0, dayOffsetOf(dateKey(meal.eatenAt))));
    } catch (e) {
      setError(toChatError(e, tr({ de: "Eintragen fehlgeschlagen", en: "Logging failed", tr: "Kayıt başarısız" }), "send"));
    } finally {
      setSending(false);
    }
  }

  // Dev-only: ?mock=1&send=1 auto-submits the draft once (for screenshots).
  // No cleanup: StrictMode's double effect would cancel the timeout.
  useEffect(() => {
    if (mockParams?.get("send") === "1" && !autoSent.current && text.trim()) {
      autoSent.current = true;
      setTimeout(() => void send(), 300);
    }
  });

  /** The meal card undoes/restores through the API itself; refresh the day once it has. */
  function mealChanged() {
    setTimeout(() => {
      if (!alive.current) return;
      load();
      loadRecent();
    }, 600);
  }

  function openEdit(m: Meal) {
    setEdit(m);
    setEditWhat(m.what);
    setEditDate(dateKey(m.eatenAt));
    setEditTime(timeHM(m.eatenAt));
  }

  async function saveEdit() {
    if (!edit || !editWhat.trim() || !editDate || !editTime) return;
    try {
      const updated = await api.updateMeal(edit.id, {
        what: editWhat.trim(),
        eatenAt: berlinISO(editDate, editTime),
      });
      upsertMealInCache(me.id, updated, dateKey(edit.eatenAt));
      setEdit(null);
      // Moving the entry to another day follows it there, like send()'s jump.
      if (editDate !== key) setOffset(Math.min(0, dayOffsetOf(editDate)));
    } catch (e) {
      setError({
        ...toChatError(e, tr({ de: "Speichern fehlgeschlagen", en: "Saving failed", tr: "Kaydetme başarısız" }), "send"),
        retry: null,
      });
    }
  }

  function armUndoDelete(m: Meal) {
    setUndoEntry(m);
    setEdit(null);
    if (undoDeleteTimer.current) clearTimeout(undoDeleteTimer.current);
    undoDeleteTimer.current = setTimeout(() => setUndoEntry(null), UNDO_MS);
  }

  async function undoDelete() {
    if (!undoEntry) return;
    try {
      const restored = await api.restoreMeal(undoEntry.id);
      upsertMealInCache(me.id, restored);
      setUndoEntry(null);
      if (undoDeleteTimer.current) clearTimeout(undoDeleteTimer.current);
    } catch (e) {
      setError({
        ...toChatError(e, tr({ de: "Wiederherstellen fehlgeschlagen", en: "Restoring failed", tr: "Geri yükleme başarısız" }), "send"),
        retry: null,
      });
    }
  }

  async function deleteEdit() {
    if (!edit) return;
    try {
      await api.deleteMeal(edit.id);
      removeMealFromCache(me.id, edit);
      armUndoDelete(edit);
    } catch (e) {
      setError({
        ...toChatError(e, tr({ de: "Löschen fehlgeschlagen", en: "Deleting failed", tr: "Silme başarısız" }), "send"),
        retry: null,
      });
    }
  }

  const model = viewingOther
    ? tr({
        de: `${person.name}s Essenstagebuch`,
        en: `${person.name}'s food diary`,
        tr: `${person.name} yemek günlüğü`,
      })
    : tr({ de: "Essenstagebuch", en: "Food diary", tr: "Yemek günlüğü" });
  const extraDayOff = chipTime.dayOffset;
  const dayOptions: { off: number; label: string }[] = [
    { off: 0, label: relDay(todayKey()) },
    { off: -1, label: relDay(addDays(todayKey(), -1)) },
    ...(extraDayOff <= -2 ? [{ off: -2, label: relDay(addDays(todayKey(), -2)) }] : []),
    ...(extraDayOff < -2
      ? [{ off: extraDayOff, label: relDay(addDays(todayKey(), extraDayOff)) }]
      : []),
  ];

  const isEmpty = mealsLoaded && groups.length === 0 && !anchored && !sending;
  const showTiles = isEmpty && !busy;
  const placeholder = anchored
    ? tr({ de: "Antworten…", en: "Reply…", tr: "Yanıtla…" })
    : viewingOther
      ? tr({ de: `Was hat ${person.name} gegessen?`, en: `What did ${person.name} eat?`, tr: `${person.name} ne yedi?` })
      : tr({ de: "Mahlzeit eintragen…", en: "Log a meal…", tr: "Öğün ekle…" });
  const kcalChip = ai?.kcal ?? null;
  // Compact Foto/Barcode chips stay reachable once the day has entries
  // (and always in Einfach-Modus, where the "+" menu is easy to miss).
  const showCapsRow = mealsLoaded && !showTiles && !ffVisible && (me.simpleMode || !isEmpty);

  return (
    <div className="screen nar-screen" ref={screenRef}>
      <div className="navbar">
        {!embedded && (
          <button
            className="back"
            onClick={() => navigate("/")}
            aria-label={tr({ de: "Zurück zu Home", en: "Back to Home", tr: "Ana sayfaya dön" })}
          >
            <IconChevronLeft width={22} height={22} />
            Home
          </button>
        )}
        <div className="bot-chip">
          <Bot name="nar" size={28} small />
          <div>
            <div className="name">Nar</div>
            <div className="model">{model}</div>
          </div>
        </div>
        {(canSplit || onClose) && (
          <div className="nar-acts">
            {canSplit && (
              <button
                className="icon-btn nar-act"
                onClick={() => navigate(splitPath("nar", "reyhan"))}
                aria-label={tr({ de: "Nebeneinander", en: "Side by side", tr: "Yan yana" })}
                title={tr({ de: "Nebeneinander", en: "Side by side", tr: "Yan yana" })}
              >
                <GlyphSplit width={18} height={18} />
              </button>
            )}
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
        )}
      </div>

      <div className="daybar">
        <button className="daybtn" onClick={() => changeOffset(offset - 1)}>
          <IconChevronLeft width={15} height={15} />
          {relDay(addDays(key, -1))}
        </button>
        <button className="daycur" onClick={() => changeOffset(0)}>
          {longDay(key)}
          {offset < -1 && <span className="daycur-hint">→ {relDay(todayKey())}</span>}
        </button>
        <button className="daybtn" disabled={offset >= 0} onClick={() => changeOffset(offset + 1)}>
          {relDay(addDays(key, 1))}
          <IconChevronRight width={15} height={15} />
        </button>
      </div>

      <div className="scroll" ref={scrollRef}>
        <div className={`chat${isEmpty ? " is-empty" : ""}`}>
          {anchored && (
            <div className="anchor-block">
              <div className="anchor-line">
                <svg className="icon" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                  <path d="M9 4h6l-1 7 3 3H7l3-3z" />
                  <path d="M12 14v6" />
                </svg>
                {tr({ de: "Angeheftet", en: "Pinned", tr: "Sabitlendi" })}
              </div>
              <div className="msg-user">{anchored.raw}</div>
              <RunPill steps={anchored.steps} />
              <div className="msg-bot">
                <p>
                  {loggedSentence(anchored.meal.slot, viewingOther ? person.name : null)}
                </p>
              </div>
              <MealResult meal={anchored.meal} onChanged={mealChanged} />
            </div>
          )}
          {sending && slowSend && (
            <span className="work-pill wp">
              <svg className="tea" viewBox="0 0 64 64" aria-hidden="true">
                <use href="#tea-2" />
              </svg>
              {tr({ de: "Nar braut…", en: "Nar is brewing…", tr: "Nar demliyor…" })}
            </span>
          )}
          {busy && (
            <span className="work-pill wp" role="status">
              <svg className="tea" viewBox="0 0 64 64" aria-hidden="true">
                <use href="#tea-2" />
              </svg>
              {busy === "photo"
                ? tr({ de: "Nar schaut …", en: "Nar is looking …", tr: "Nar bakıyor …" })
                : tr({ de: "Nar sucht …", en: "Nar is looking it up …", tr: "Nar arıyor …" })}
            </span>
          )}
          {error && (
            <div className="msg-bot error">
              {error.msg}
              {error.retry && (
                <button
                  className="btn btn-soft error-retry"
                  onClick={() => (error.retry === "send" ? void send() : load())}
                >
                  {error.retry === "send"
                    ? tr({ de: "Nochmal senden", en: "Send again", tr: "Tekrar gönder" })
                    : tr({ de: "Nochmal versuchen", en: "Try again", tr: "Tekrar dene" })}
                </button>
              )}
            </div>
          )}

          {isEmpty && (
            <>
              <div className="empty">
                <div className="halo">
                  <LiveBot name="nar" size={76} face="idle" interactive />
                </div>
                <h2 className="display">
                  {viewingOther ? (
                    tr({
                      de: `${person.name} hat für diesen Tag noch nichts eingetragen.`,
                      en: `${person.name} hasn't logged anything for this day yet.`,
                      tr: `${person.name} bu gün için henüz bir şey eklemedi.`,
                    })
                  ) : (
                    <>
                      {tr({ de: "Was hast du gegessen,", en: "What did you eat,", tr: "Ne yedin," })}
                      <br />
                      {person.name}?
                    </>
                  )}
                </h2>
                <p className="sub">
                  {viewingOther
                    ? tr({
                        de: `Du kannst hier auch für ${person.name} etwas eintragen.`,
                        en: `You can log something for ${person.name} here, too.`,
                        tr: `${person.name} için buradan kayıt da ekleyebilirsin.`,
                      })
                    : tr({
                        de: "Ich trage es für dich ein, mit Foto, Barcode oder einfach zum Sprechen.",
                        en: "I'll log it for you: with a photo, a barcode, or just by speaking.",
                        tr: "Senin için kaydederim: fotoğrafla, barkodla ya da sadece konuşarak.",
                      })}
                </p>
              </div>
              {showTiles && (
                <CaptureTiles
                  onFoto={openFoto}
                  onBarcode={openBarcode}
                  onVoice={toggleVoice}
                  voiceSupported={speech.supported}
                  listening={speech.listening}
                  busy={busy !== null || !targetKnown}
                />
              )}
              {recent.length > 0 ? (
                <RecentPicks items={recent} onPick={pickRecent} />
              ) : (
                <div className="recent">
                  <div className="caps">{tr({ de: "Zum Beispiel", en: "For example", tr: "Örneğin" })}</div>
                  <div className="chips">
                    {[
                      tr({
                        de: "2 Eier mit Brot um 11:00",
                        en: "2 eggs with bread at 11:00",
                        tr: "2 yumurta ve ekmek 11:00",
                      }),
                      tr({
                        de: "Linsensuppe mit Vollkornbrot um 12:30",
                        en: "Lentil soup with wholegrain bread at 12:30",
                        tr: "Mercimek çorbası ve tam tahıllı ekmek 12:30",
                      }),
                    ].map((ex) => (
                      <button className="chip" key={ex} onClick={() => pickRecent(ex)}>
                        {ex}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {meals.length > 0 && (
            <DayOverview
              key={anchored?.meal.id ?? "day"}
              meals={meals}
              isToday={offset === 0}
              listOpenDefault={!anchored}
              onEdit={openEdit}
            />
          )}
        </div>
      </div>

      <div className="composer-dock">
        {undoEntry && (
          <div className="undo-bar">
            <span>{tr({ de: "Eintrag gelöscht", en: "Entry deleted", tr: "Kayıt silindi" })}</span>
            <button className="btn btn-soft" onClick={undoDelete}>
              <IconUndo width={16} height={16} />
              {tr({ de: "Wiederherstellen", en: "Restore", tr: "Geri yükle" })}
            </button>
          </div>
        )}
        {note && (
          <div className="note-bar" role="status">
            <span>{note}</span>
            <button
              className="icon-btn icon-btn-sm"
              aria-label={tr({ de: "Hinweis schließen", en: "Dismiss", tr: "Kapat" })}
              onClick={() => setNote(null)}
            >
              <IconX width={16} height={16} />
            </button>
          </div>
        )}
        <ListeningBar
          listening={speech.listening}
          problem={speech.problem}
          onStop={speech.stop}
          onDismiss={speech.clearProblem}
        />
        <div className="ffwrap">
          {ffVisible && (
            <div className={`ff-strip${pickOpen ? " pick-open" : ""}`}>
              {photoUrl && via === "photo" && (
                <img className="ff-photo" src={photoUrl} alt={tr({ de: "Dein Foto", en: "Your photo", tr: "Fotoğrafın" })} />
              )}
              <span>{tr({ de: "Nar trägt ein:", en: "Nar logs:", tr: "Nar ekliyor:" })}</span>
              {chipSlot && (
                <span className="ff-chip ff-chip-static ff-slot">{slotName(chipSlot)}</span>
              )}
              <button
                className={`ff-chip${pickOpen ? " open" : ""}`}
                onClick={openPicker}
                aria-expanded={pickOpen}
              >
                <span className="ff-t">{chipTimeLabel}</span>
              </button>
              {kcalChip !== null && (
                <span className="ff-chip ff-chip-static ff-kcal">≈ {kcalNumber(kcalChip)} kcal</span>
              )}
              {aiPending && (
                <span className="nar-reading">
                  <svg className="tea" viewBox="0 0 64 64" aria-hidden="true">
                    <use href="#tea-2" />
                  </svg>
                  {tr({ de: "Nar liest …", en: "Nar is reading …", tr: "Nar okuyor …" })}
                </span>
              )}
              {!(ai && ai.items.length > 0) && (
                <button className="ff-chip ff-chip-static ff-what" onClick={() => taRef.current?.focus()}>
                  <IconPencil width={13} height={13} />
                  <span className="ff-t">{ai?.what ?? parsed?.what ?? text.trim()}</span>
                </button>
              )}
              {ai && ai.items.length > 0 && (
                <span className="nar-items">
                  {ai.items.slice(0, 6).map((it, i) => (
                    <span className="nar-chip" key={i}>
                      {it.qty ? `${it.qty} ${it.name}` : it.name}
                    </span>
                  ))}
                  {ai.items.length > 6 && (
                    <span className="nar-chip nar-more">+{ai.items.length - 6}</span>
                  )}
                  <button
                    className="nar-edit"
                    onClick={() => taRef.current?.focus()}
                    aria-label={tr({ de: "Was korrigieren", en: "Correct what", tr: "Ne olduğunu düzelt" })}
                  >
                    <IconPencil width={12} height={12} />
                    {tr({ de: "Bearbeiten", en: "Edit", tr: "Düzenle" })}
                  </button>
                </span>
              )}
            </div>
          )}
          {ffVisible && pickOpen && (
            <div
              className="pick"
              role="dialog"
              aria-label={tr({ de: "Zeit korrigieren", en: "Correct the time", tr: "Saati düzelt" })}
              ref={pickRef}
            >
              <div className="seg">
                {dayOptions.map((o) => (
                  <button
                    key={o.off}
                    className={chipTime.dayOffset === o.off ? "on" : ""}
                    onClick={() => {
                      setPick({ ...chipTime, dayOffset: o.off });
                      pickInit.current = true;
                    }}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <TimeSelect
                className="time-input"
                value={chipTime.time}
                onChange={(t) => {
                  setPick({ ...chipTime, time: t });
                  pickInit.current = true;
                }}
              />
              <button className="btn btn-soft pick-done" onClick={() => setPickOpen(false)}>
                {tr({ de: "Fertig", en: "Done", tr: "Bitti" })}
              </button>
            </div>
          )}
          {showCapsRow && (
            <CaptureChips onFoto={openFoto} onBarcode={openBarcode} busy={busy !== null || !targetKnown} />
          )}
          <div className="composer-box">
            {plusOpen && (
              <div className="plus-menu" role="menu" ref={plusRef}>
                <button role="menuitem" className="plus-item" onClick={openFoto}>
                  <IconCamera width={20} height={20} />
                  {tr({ de: "Foto", en: "Photo", tr: "Fotoğraf" })}
                </button>
                <button role="menuitem" className="plus-item" onClick={openBarcode}>
                  <IconBarcode width={20} height={20} />
                  {tr({ de: "Barcode", en: "Barcode", tr: "Barkod" })}
                </button>
              </div>
            )}
            <div className="composer">
              <textarea
                ref={taRef}
                className="field"
                rows={1}
                enterKeyHint="send"
                placeholder={placeholder}
                value={text}
                onChange={(e) => {
                  speech.cancel();
                  setText(e.target.value);
                  if (!e.target.value.trim()) clearDraft();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                aria-label={tr({ de: "Was hast du gegessen?", en: "What did you eat?", tr: "Ne yedin?" })}
                disabled={!targetKnown}
              />
              <div className="bar">
                <button
                  className={`icon-btn${plusOpen ? " on" : ""}`}
                  aria-label={tr({ de: "Foto oder Barcode", en: "Photo or barcode", tr: "Fotoğraf veya barkod" })}
                  aria-expanded={plusOpen}
                  data-plus
                  onClick={() => setPlusOpen((v) => !v)}
                  disabled={!targetKnown}
                >
                  <IconPlus width={18} height={18} />
                </button>
                <DictationButton supported={speech.supported} listening={speech.listening} onClick={toggleVoice} />
                {text.length > 0 && (
                  <button
                    className="icon-btn"
                    aria-label={tr({ de: "Text löschen", en: "Clear text", tr: "Metni sil" })}
                    onClick={() => {
                      const wasEditing = document.activeElement === taRef.current;
                      clearDraft();
                      if (wasEditing) taRef.current?.focus();
                    }}
                  >
                    <IconX width={18} height={18} />
                  </button>
                )}
                <button
                  className={`send${text.trim() ? "" : " off"}`}
                  aria-label={tr({ de: "Eintragen", en: "Log it", tr: "Ekle" })}
                  onClick={() => void send()}
                  disabled={!text.trim() || sending || !targetKnown}
                >
                  <svg className="icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                    <path d="M12 19V6M6.5 11.5L12 6l5.5 5.5" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        data-testid="photo-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          void onFile(f);
        }}
      />

      {scanOpen && <BarcodeSheet onClose={() => setScanOpen(false)} onEan={(ean) => void onEan(ean)} />}

      {edit && (
        <div className="sheet-scrim" onClick={() => setEdit(null)}>
          <div
            className="sheet"
            role="dialog"
            aria-label={tr({ de: "Eintrag bearbeiten", en: "Edit entry", tr: "Kaydı düzenle" })}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-h">
              {tr({ de: "Eintrag bearbeiten", en: "Edit entry", tr: "Kaydı düzenle" })}
              <button
                className="icon-btn sheet-x"
                aria-label={tr({ de: "Schließen", en: "Close", tr: "Kapat" })}
                onClick={() => setEdit(null)}
              >
                <IconX width={16} height={16} />
              </button>
            </div>
            <label className="sheet-label">
              {tr({ de: "Was", en: "What", tr: "Ne" })}
              <textarea className="sheet-input" rows={2} value={editWhat} onChange={(e) => setEditWhat(e.target.value)} />
            </label>
            {edit.items.length > 0 && <div className="sheet-items">{itemsLine(edit.items)}</div>}
            <div className="sheet-row">
              <label className="sheet-label">
                {tr({ de: "Tag", en: "Day", tr: "Gün" })}
                <input type="date" className="sheet-input" value={editDate} onChange={(e) => setEditDate(e.target.value)} />
              </label>
              <label className="sheet-label">
                {tr({ de: "Uhrzeit", en: "Time", tr: "Saat" })}
                <TimeSelect className="sheet-input" value={editTime} onChange={setEditTime} />
              </label>
            </div>
            <div className="sheet-actions">
              <button className="btn btn-ghost" onClick={() => setEdit(null)}>
                {tr({ de: "Abbrechen", en: "Cancel", tr: "Vazgeç" })}
              </button>
              <button
                className="btn btn-primary"
                disabled={!editWhat.trim() || !editDate || !editTime}
                onClick={() => void saveEdit()}
              >
                <IconCheck width={16} height={16} />
                {tr({ de: "Speichern", en: "Save", tr: "Kaydet" })}
              </button>
              <button className="btn btn-ghost danger" onClick={() => void deleteEdit()}>
                <IconTrash width={16} height={16} />
                {tr({ de: "Löschen", en: "Delete", tr: "Sil" })}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
