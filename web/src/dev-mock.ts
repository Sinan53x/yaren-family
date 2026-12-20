import type {
  BotId,
  ChatMessage,
  CreateMealRequest,
  MealItem,
  Reminder,
  Meal,
  MealId,
  MealSlot,
  Person,
  UpdateMealRequest,
} from "../../shared/types";
import { parseMeal } from "../../shared/nar-parse";
import { berlinISO, dateKey, isoFromDate, slotOf, todayKey } from "./format";
import { ApiNetworkError, MESSAGE_PAGE_SIZE, type Api, type Backend } from "./api";
import { BOTS } from "../../shared/bots";
import type { MockCtx } from "./mock/ctx";
import { prefsMock } from "./mock/prefs";
import { createMockShoppingLists, householdMock } from "./mock/household";
import { chatMock } from "./mock/chat";
import { narMock } from "./mock/nar";
import { reyhanMock } from "./mock/reyhan";

/** Mock AI split: like the server's LLM, every food with its own leading quantity. */
function mockAiItems(what: string): MealItem[] {
  return what
    .split(/\s*(?:,|\+| und | and | mit | auf | dazu )\s*/i)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const m = part.match(/^(\d+(?:\s+(?:Scheiben?|Stück|Teller|Tassen?|Gläser|Glas|Schalen?))?)\s+(.+)$/i);
      return m ? { name: m[2]!, qty: m[1]! } : { name: part, qty: null };
    });
}

/** Rough per-food kcal table so seeded and fast-logged mock meals carry the same
 *  kind of estimate the AI would give (DayOverview totals, "~520 kcal" chips). */
const KCAL_HINTS: [RegExp, number][] = [
  [/linsen|suppe|eintopf|chili|bouillon/i, 260],
  [/haferflocken|oatmeal|müsli|porridge/i, 170],
  [/vollkornbrot|brot|toast|brötchen|baguette|fladenbrot|simit/i, 120],
  [/beeren|apfel|birne|banane|trauben|obst|karotte/i, 60],
  [/joghurt|quark|hüttenkäse|käse|feta/i, 110],
  [/ei(?!ß)|omelett|spiegelei/i, 75],
  [/kaffee|tee(?!ee)|wasser|saft/i, 5],
  [/milch/i, 60],
  [/butter|margarine|öl/i, 50],
  [/nuss|walnuss|mandel/i, 90],
  [/kuchen|torte|keks|schokolade|nutella|goldbär|haribo|cake/i, 300],
  [/reis/i, 130],
  [/pasta|nudel/i, 220],
  [/gemüse|spinat|salat|hummus|ofengemüse/i, 80],
  [/hähnchen|hühnchen|fleisch|rind|lachs|thunfisch|henne/i, 180],
  [/kartoffel|pommes/i, 90],
];

const KCAL_DEFAULT = 150;

/** Leading count in a qty ("2 Scheiben", "1 Teller") or the item name, else 1. */
function itemCount(it: MealItem): number {
  const m = `${it.qty ?? ""} ${it.name}`.match(/(\d+)/);
  return m ? Math.max(1, Number(m[1])) : 1;
}

function kcalOf(name: string): number {
  for (const [re, kcal] of KCAL_HINTS) if (re.test(name)) return kcal;
  return KCAL_DEFAULT;
}

/** Same shape as the server: an estimate for the whole meal, or null when empty. */
export function mockKcal(what: string, items: MealItem[]): number | null {
  if (items.length === 0) return null;
  const total = items.reduce((a, it) => a + kcalOf(it.name) * itemCount(it), 0);
  return Math.round(total);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const MOCK =
  import.meta.env.MODE === "demo" ||
  (typeof location !== "undefined" && new URLSearchParams(location.search).has("mock"));

const PEOPLE: Person[] = [
  { id: "deniz", name: "Deniz", role: "admin", simpleMode: false, locale: "de", textSize: "normal" },
  { id: "mama", name: "Mama", role: "member", simpleMode: true, locale: "de", textSize: "gross" },
];

function unauthorized(): never {
  throw Object.assign(new Error("Nicht angemeldet"), { status: 401 });
}

const MOCK_REPLIES: Partial<Record<BotId, string>> = {
  lale: "Klar! **So geht's:**\n- Wasser mit etwas Zitronensäure einfüllen\n- Einmal durchlaufen lassen\n- Zweimal mit klarem Wasser nachspülen",
  reyhan: "Hier ist ein Vorschlag für die Woche:\n- **Montag:** Linsensuppe mit Vollkornbrot\n- **Dienstag:** Ofengemüse mit Feta\n- **Mittwoch:** Spinat-Börek",
  papatya: "Alles klar – ich erinnere dich **jeden Tag um 20:00** an deine Tabletten.",
};

export function createMockBackend(): Api {
  const params = new URLSearchParams(location.search);
  const as = params.get("as") ?? "mama";
  let current: Person | null = PEOPLE.find((p) => p.id === as) ?? PEOPLE[1]!;
  if (params.get("guest")) current = null;

  // Dev flags: ?many=1 seeds a busy day, ?offline=1 makes writes fail like a dead network.
  const many = params.has("many");
  const offline = params.has("offline");
  const netFail = () => {
    throw new ApiNetworkError();
  };

  const meals = new Map<MealId, Meal>();
  const chats = new Map<string, ChatMessage[]>();
  const reminders: Reminder[] = [
    {
      id: "r1",
      personId: current?.id ?? "mama",
      text: "Tabletten nehmen",
      dueAt: berlinISO(todayKey(), "20:00"),
      repeat: "daily",
      kind: "reminder",
      endAt: null,
      category: "Gesundheit",
      done: false,
      createdAt: isoFromDate(new Date()),
    },
  ];
  const deleted = new Set<MealId>();
  const me = () => current ?? unauthorized();

  const seed = (personId: string, hhmm: string, what: string, slotHint?: MealSlot, kcal?: number) => {
    const [h = 12, m = 0] = hhmm.split(":").map(Number);
    const eatenAt = berlinISO(todayKey(), `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
    const now = isoFromDate(new Date());
    const items = mockAiItems(what);
    const meal: Meal = {
      id: crypto.randomUUID(),
      personId,
      raw: what,
      what,
      items,
      eatenAt,
      slot: slotHint ?? slotOf(eatenAt),
      timeSource: "explicit",
      kcal: kcal ?? mockKcal(what, items),
      via: "text",
      createdAt: now,
      updatedAt: now,
    };
    meals.set(meal.id, meal);
  };

  seed("mama", "07:30", "Haferflocken mit Beeren und Joghurt", "fruehstueck");
  seed("mama", "12:40", "Linsensuppe mit Vollkornbrot", "mittag");
  seed("deniz", "08:15", "Türkischer Tee und Simit", "fruehstueck");

  if (many) {
    seed("mama", "08:15", "Apfel mit einer Handvoll Walnüsse");
    seed("mama", "10:05", "Kaffee und ein Stück Kuchen");
    seed("mama", "15:20", "Karotten mit Hummus und Fladenbrot");
    seed("mama", "16:45", "Ein paar Trauben");
    seed("mama", "18:10", "Ofengemüse mit Reis und Feta");
    seed("mama", "20:30", "Tee und ein Keks");
  }

  const ctx: MockCtx = {
    me: () => me(),
    people: PEOPLE,
    setPerson: (p) => {
      current = p;
      const i = PEOPLE.findIndex((x) => x.id === p.id);
      if (i >= 0) PEOPLE[i] = p;
    },
    sleep,
    offline,
    params,
  };

  const shoppingLists = createMockShoppingLists();
  const base: Backend = {
    async me() {
      return me();
    },
    async people() {
      const u = me();
      return u.role === "admin" ? PEOPLE : [u];
    },
    async meals(personId, date) {
      const u = me();
      const pid = personId ?? u.id;
      if (u.role !== "admin" && pid !== u.id) unauthorized();
      return [...meals.values()]
        .filter((m) => m.personId === pid && !deleted.has(m.id) && dateKey(m.eatenAt) === date)
        .sort((a, b) => a.eatenAt.localeCompare(b.eatenAt));
    },
    async createMeal(req: CreateMealRequest) {
      if (offline) netFail();
      const u = me();
      const pid = u.role === "admin" && req.personId ? req.personId : u.id;
      const parsed = parseMeal(req.raw, new Date());
      const now = isoFromDate(new Date());
      const what = req.what ?? parsed.what;
      const items = req.items ?? mockAiItems(what);
      const meal: Meal = {
        id: crypto.randomUUID(),
        personId: pid,
        raw: req.raw,
        what,
        items,
        eatenAt: req.eatenAt ?? parsed.eatenAt,
        slot: req.eatenAt !== undefined ? slotOf(req.eatenAt) : parsed.slot,
        timeSource: parsed.timeSource,
        kcal: req.kcal ?? mockKcal(what, items),
        via: req.via ?? "text",
        createdAt: now,
        updatedAt: now,
      };
      meals.set(meal.id, meal);
      return meal;
    },
    async updateMeal(id: MealId, req: UpdateMealRequest) {
      if (offline) netFail();
      const u = me();
      const meal = meals.get(id);
      if (!meal || deleted.has(id)) throw new Error("Eintrag nicht gefunden");
      if (u.role !== "admin" && meal.personId !== u.id) unauthorized();
      if (req.what !== undefined) {
        meal.what = req.what;
        meal.items = mockAiItems(req.what);
        meal.kcal = mockKcal(req.what, meal.items);
      }
      if (req.eatenAt !== undefined) {
        meal.eatenAt = req.eatenAt;
        meal.slot = slotOf(req.eatenAt);
      }
      meal.updatedAt = isoFromDate(new Date());
      return meal;
    },
    async deleteMeal(id: MealId) {
      if (offline) netFail();
      const u = me();
      const meal = meals.get(id);
      if (!meal) return;
      if (u.role !== "admin" && meal.personId !== u.id) unauthorized();
      deleted.add(id);
    },
    async restoreMeal(id: MealId) {
      if (offline) netFail();
      const u = me();
      const meal = meals.get(id);
      if (!meal) throw new Error("Eintrag nicht gefunden");
      if (u.role !== "admin" && meal.personId !== u.id) unauthorized();
      deleted.delete(id);
      return meal;
    },
    async parse(raw, opts) {
      if (offline) netFail();
      const parsed = parseMeal(raw, new Date());
      if (!opts?.ai) return parsed;
      await sleep(900);
      if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");
      const items = mockAiItems(parsed.what);
      return { ...parsed, items, source: "ai", kcal: mockKcal(parsed.what, items) };
    },
    async bots() {
      return BOTS;
    },
    async messages(botId, opts) {
      const u = me();
      const thread = chats.get(`${u.id}:${botId}`) ?? [];
      const limit = Math.min(200, Math.max(1, opts?.limit ?? MESSAGE_PAGE_SIZE));
      if (!opts?.before) return thread.slice(-limit);
      const end = thread.findIndex((m) => m.id === opts.before);
      if (end === -1) throw new Error("Der Verlaufszeiger ist unbekannt.");
      return thread.slice(Math.max(0, end - limit), end);
    },
    async sendMessage(botId, text, h, signal) {
      if (offline) netFail();
      const u = me();
      const key = `${u.id}:${botId}`;
      const thread = chats.get(key) ?? [];
      chats.set(key, thread);
      const mk = (role: ChatMessage["role"], t: string): ChatMessage => ({
        id: crypto.randomUUID(),
        botId,
        personId: u.id,
        role,
        text: t,
        createdAt: isoFromDate(new Date()),
        cards: [],
        steps: [],
        model: role === "assistant" ? "default" : null,
        pinned: false,
      });
      const user = mk("user", text);
      thread.push(user);
      h.onUser?.(user);
      await sleep(700);
      const reply = MOCK_REPLIES[botId] ?? "Gern! Hier ist meine Antwort.";
      let acc = "";
      for (const word of reply.split(/(?<= )/)) {
        if (signal?.aborted) return;
        acc += word;
        h.onDelta?.(word);
        await sleep(35);
      }
      const done = mk("assistant", acc);
      thread.push(done);
      h.onDone?.(done);
    },
    async clearMessages(botId) {
      chats.delete(`${me().id}:${botId}`);
    },
    async reminders() {
      return reminders.filter((r) => r.personId === me().id);
    },
    async updateReminder(id, req) {
      const r = reminders.find((x) => x.id === id);
      if (!r) throw new Error("Erinnerung nicht gefunden");
      Object.assign(r, req);
      return r;
    },
    async deleteReminder(id) {
      const i = reminders.findIndex((x) => x.id === id);
      if (i >= 0) reminders.splice(i, 1);
    },
    async login(code: string) {
      if (!/^\d{6}$/.test(code.trim())) {
        throw new Error("Der Code hat 6 Ziffern. Schau noch einmal in deiner Einladung nach.");
      }
      const target = PEOPLE.find((p) => p.id === (new URLSearchParams(location.search).get("as") ?? "mama")) ?? PEOPLE[1]!;
      current = target;
      return target;
    },
    async logout() {
      current = null;
    },
    ...prefsMock(ctx),
    ...householdMock(ctx, shoppingLists),
    ...narMock(ctx),
  };
  const reyhan = reyhanMock(ctx, {
    shoppingLists,
    async logMeal(what) {
      const meal = await base.createMeal({ raw: what, what, via: "text" });
      return meal.id;
    },
  });
  return { ...base, ...chatMock(ctx), ...reyhan } satisfies Api;
}
