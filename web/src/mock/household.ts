import type { Card, InboxItem, MenuDay, ShoppingItem, ShoppingList, WeekMenu } from "../../../shared/types";
import type { Backend } from "../api";
import { addDays, isoFromDate, todayKey } from "../format";
import type { MockCtx } from "./ctx";

/** Mocks for inbox/menus/shopping/push. Data mirrors the designs
 *  (web-wartet-auf-dich, ios-reyhan-wochenmenue, ios-home-mama), re-based on the current week. */

const MIN = 60_000;
const iso = (msAgo: number) => isoFromDate(new Date(Date.now() - msAgo));

/** Monday of the Berlin week containing `key` (YYYY-MM-DD). */
function mondayOf(key: string): string {
  const dow = new Date(`${key}T00:00:00Z`).getUTCDay() || 7;
  return addDays(key, 1 - dow);
}

function weekTitle(monday: string): string {
  const fmt = (k: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", ...o }).format(new Date(`${k}T00:00:00Z`));
  const sunday = addDays(monday, 6);
  const sameMonth = monday.slice(5, 7) === sunday.slice(5, 7);
  return sameMonth
    ? `${Number(monday.slice(8))}.–${Number(sunday.slice(8))}. ${fmt(sunday, { month: "long" })}`
    : `${fmt(monday, { day: "numeric", month: "long" })}–${fmt(sunday, { day: "numeric", month: "long" })}`;
}

const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

interface Dish {
  dish: string;
  time: string;
  note: string;
  tags: MenuDay["tags"];
}

const THIS_WEEK: Dish[] = [
  { dish: "Linsensuppe mit Vollkornbrot", time: "18:30", note: "aufwärmen · 10 Minuten", tags: ["vorgekocht"] },
  { dish: "Ofengemüse mit Feta", time: "18:45", note: "ca. 35 Minuten", tags: [] },
  { dish: "Hähnchen-Curry (mild) mit Reis", time: "19:00", note: "aufwärmen · 15 Minuten", tags: ["vorgekocht"] },
  { dish: "Spinat-Börek mit Kräuterjoghurt", time: "18:30", note: "ca. 40 Minuten", tags: [] },
  { dish: "Pasta mit Tomaten-Linsen-Soße", time: "18:30", note: "aufwärmen · 15 Minuten", tags: ["vorgekocht"] },
  { dish: "Abendbrot: Brot, Hüttenkäse, Gurke", time: "18:00", note: "ohne Kochen", tags: [] },
  { dish: "Minestrone & Curry kochen", time: "11:00", note: "2 Std.", tags: ["kochtag"] },
];

const LAST_WEEK: Dish[] = [
  { dish: "Kartoffel-Lauch-Suppe", time: "18:30", note: "ca. 30 Minuten", tags: [] },
  { dish: "Gefüllte Paprika mit Reis", time: "18:45", note: "ca. 50 Minuten", tags: [] },
  { dish: "Bulgur-Pilaf mit Joghurt", time: "18:30", note: "ca. 25 Minuten", tags: [] },
  { dish: "Rührei mit Tomaten und Brot", time: "18:30", note: "ca. 15 Minuten", tags: [] },
  { dish: "Fischfilet mit Ofenkartoffeln", time: "19:00", note: "ca. 40 Minuten", tags: [] },
  { dish: "Mercimek-Köfte mit Salat", time: "18:00", note: "ca. 35 Minuten", tags: [] },
  { dish: "Hähnchen-Eintopf", time: "12:30", note: "ca. 60 Minuten", tags: ["kochtag"] },
];

function buildMenu(id: string, monday: string, dishes: Dish[], now: string, today: string | null): WeekMenu {
  return {
    id,
    title: weekTitle(monday),
    subtitle: "7 Abendessen · ohne Schärfe · Kochtag Sonntag",
    days: dishes.map((d, i) => {
      const date = addDays(monday, i);
      return {
        date,
        weekday: WEEKDAYS[i]!,
        dish: d.dish,
        time: d.time,
        tags: date === today ? ["heute", ...d.tags] : d.tags,
        note: d.note,
      };
    }),
    createdBy: "deniz",
    createdAt: now,
    updatedAt: now,
  };
}

/** The shopping list from ios-reyhan-wochenmenue (8 items; first two already checked). */
function buildList(id: string, monday: string, now: string): ShoppingList {
  const it = (n: number, name: string, qty: string, category: string, checked = false): ShoppingItem => ({
    id: `${id}-i${n}`,
    name,
    qty,
    category,
    checked,
    addedBy: "reyhan",
  });
  const d = new Date(`${monday}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 3);
  const jan1 = Date.UTC(d.getUTCFullYear(), 0, 1);
  const kw = Math.ceil(((d.getTime() - jan1) / 86400000 + 1) / 7);
  return {
    id,
    title: `Einkaufsliste KW ${kw}`,
    items: [
      it(1, "Linsen, rot", "500 g", "Vorrat", true),
      it(2, "Vollkornbrot", "1 Laib", "Vorrat", true),
      it(3, "Feta", "200 g", "Milchprodukte"),
      it(4, "Hähnchenbrust", "400 g", "Fleisch & Fisch"),
      it(5, "Ofengemüse-Mix", "1 kg", "Gemüse"),
      it(6, "Spinat", "250 g", "Gemüse"),
      it(7, "Naturjoghurt", "500 g", "Milchprodukte"),
      it(8, "Tomaten, passiert", "2 Dosen", "Vorrat"),
    ],
    approvedBy: null,
    createdAt: now,
    updatedAt: now,
  };
}

const CATEGORY_WORDS: [RegExp, string][] = [
  [/spinat|tomate|gurke|möhre|karotte|zwiebel|paprika|gemüse|salat|petersilie|zucchini|kartoffel|lauch/i, "Gemüse"],
  [/joghurt|milch|käse|feta|quark|butter|sahne/i, "Milchprodukte"],
  [/hähnchen|huhn|fisch|lachs|fleisch|hack/i, "Fleisch & Fisch"],
  [/reis|nudel|pasta|linsen|mehl|öl|zucker|salz|dose|brot|bulgur/i, "Vorrat"],
];

export function createMockShoppingLists(): ShoppingList[] {
  const today = todayKey();
  const monday = mondayOf(today);
  const now = iso(3 * 60 * MIN);
  const lists: ShoppingList[] = [
    buildList("list-current", monday, now),
    { ...buildList("list-prev", addDays(monday, -7), iso(7 * 24 * 60 * MIN)), approvedBy: "mama" },
  ];
  lists[1]!.items = lists[1]!.items.map((i) => ({ ...i, checked: true }));
  return lists;
}

export function householdMock(
  ctx: MockCtx,
  sharedLists?: ShoppingList[],
): Pick<
  Backend,
  | "inbox"
  | "resolveInbox"
  | "currentMenu"
  | "menus"
  | "currentShopping"
  | "shoppingLists"
  | "updateShoppingItem"
  | "addShoppingItem"
  | "deleteShoppingItem"
  | "pushKey"
  | "pushSubscribe"
  | "pushUnsubscribe"
  | "pushTest"
> {
  const today = todayKey();
  const monday = mondayOf(today);
  const now = iso(3 * 60 * MIN);
  const menus: WeekMenu[] = [
    buildMenu("menu-current", monday, THIS_WEEK, now, today),
    buildMenu("menu-prev", addDays(monday, -7), LAST_WEEK, iso(7 * 24 * 60 * MIN), null),
  ];
  const lists: ShoppingList[] = sharedLists ?? createMockShoppingLists();

  const shoppingCard = (): Card => ({ type: "shopping", list: lists[0]! });

  const approve = (id: string, person: string, title: string, body: string): InboxItem => ({
    id,
    personId: person,
    botId: "reyhan",
    kind: "approve_list",
    title,
    body,
    card: null,
    actions: [
      { id: "approve", label: "Erlauben", style: "primary" },
      { id: "later", label: "Später", style: "soft" },
    ],
    createdAt: iso(12 * MIN),
    resolvedAt: null,
    resolution: null,
  });

  // Deniz sees the four items from web-wartet-auf-dich (+ one resolved), Mama the single approval from ios-home-mama.
  const inboxes = new Map<string, InboxItem[]>([
    [
      "deniz",
      [
        approve("in-1", "deniz", "Einkaufsliste für Mama freigeben?", "8 Artikel · REWE · ca. 31 €"),
        {
          id: "in-2",
          personId: "deniz",
          botId: "papatya",
          kind: "question",
          title: "Zahnarzt auf 15:00 legen?",
          body: "Donnerstag kollidiert mit dem Einkaufen — sonst bleibt 10:00",
          card: null,
          actions: [
            { id: "at15", label: "Auf 15:00 legen", style: "primary" },
            { id: "keep10", label: "10:00 lassen", style: "soft" },
          ],
          createdAt: iso(40 * MIN),
          resolvedAt: null,
          resolution: null,
        },
        {
          id: "in-3",
          personId: "deniz",
          botId: "lale",
          kind: "overdue",
          title: "Biotonne rausstellen",
          body: "Sollte gestern um 19:00 passieren — Abfuhr ist heute früh",
          card: null,
          actions: [
            { id: "done", label: "Erledigt", style: "primary" },
            { id: "snooze", label: "Auf nächste Woche", style: "soft" },
          ],
          createdAt: iso(17 * 60 * MIN),
          resolvedAt: null,
          resolution: null,
        },
        {
          id: "in-4",
          personId: "deniz",
          botId: "nar",
          kind: "nudge",
          title: "Abendessen noch nicht eingetragen",
          body: "Mama aß zuletzt um 15:30 — freundlich nachfragen?",
          card: null,
          actions: [
            { id: "ask", label: "Mama fragen", style: "primary" },
            { id: "later", label: "Später", style: "soft" },
          ],
          createdAt: iso(25 * MIN),
          resolvedAt: null,
          resolution: null,
        },
        {
          id: "in-5",
          personId: "deniz",
          botId: "papatya",
          kind: "overdue",
          title: "Altglas wegbringen",
          body: "War für Samstag geplant",
          card: null,
          actions: [{ id: "done", label: "Erledigt", style: "primary" }],
          createdAt: iso(2 * 24 * 60 * MIN),
          resolvedAt: iso(2 * 24 * 60 * MIN - 30 * MIN),
          resolution: "done",
        },
      ],
    ],
    ["mama", [approve("in-m1", "mama", "Reyhan möchte die Einkaufsliste für diese Woche an Deniz senden.", "8 Artikel · diese Woche")]],
  ]);
  const mine = () => inboxes.get(ctx.me().id) ?? [];
  const attach = (i: InboxItem): InboxItem => (i.kind === "approve_list" ? { ...i, card: shoppingCard() } : i);

  const touch = (list: ShoppingList): ShoppingList => {
    list.updatedAt = iso(0);
    return { ...list, items: list.items.map((i) => ({ ...i })) };
  };
  const find = (listId: string) => {
    const l = lists.find((x) => x.id === listId);
    if (!l) throw new Error("Einkaufsliste nicht gefunden");
    return l;
  };

  return {
    async inbox() {
      await ctx.sleep(120);
      const all = mine().map(attach);
      return [...all.filter((i) => !i.resolvedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), ...all.filter((i) => i.resolvedAt)];
    },
    async resolveInbox(id, action) {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(260);
      const item = mine().find((i) => i.id === id);
      if (!item) throw new Error("Eintrag nicht gefunden");
      if (item.resolvedAt) return attach(item);
      item.resolvedAt = iso(0);
      item.resolution = action;
      if (item.kind === "approve_list" && action === "approve") {
        lists[0]!.approvedBy = ctx.me().id;
        // The same list may wait in someone else's inbox too: it's approved for everyone now.
        for (const other of inboxes.values())
          for (const o of other) if (o.kind === "approve_list" && !o.resolvedAt) Object.assign(o, { resolvedAt: iso(0), resolution: "approve" });
      }
      return attach(item);
    },
    async currentMenu() {
      await ctx.sleep(120);
      return menus[0]!;
    },
    async menus() {
      return menus;
    },
    async currentShopping() {
      await ctx.sleep(120);
      return touch(lists[0]!);
    },
    async shoppingLists() {
      return lists.map((l) => ({ ...l, items: l.items.map((i) => ({ ...i })) }));
    },
    async updateShoppingItem(listId, itemId, req) {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(120);
      const list = find(listId);
      const item = list.items.find((i) => i.id === itemId);
      if (!item) throw new Error("Artikel nicht gefunden");
      if (req.checked !== undefined) item.checked = req.checked;
      if (req.name !== undefined) item.name = req.name;
      if (req.qty !== undefined) item.qty = req.qty;
      return touch(list);
    },
    async addShoppingItem(listId, req) {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(160);
      const list = find(listId);
      const category = req.category ?? CATEGORY_WORDS.find(([re]) => re.test(req.name))?.[1] ?? "Sonstiges";
      list.items.push({ id: `${listId}-i${Date.now()}`, name: req.name, qty: req.qty ?? null, category, checked: false, addedBy: ctx.me().id });
      return touch(list);
    },
    async deleteShoppingItem(listId, itemId) {
      await ctx.sleep(120);
      const list = find(listId);
      list.items = list.items.filter((i) => i.id !== itemId);
      return touch(list);
    },
    pushKey: async () => "mock-key",
    pushSubscribe: async () => {},
    pushUnsubscribe: async () => {},
    async pushTest() {
      await ctx.sleep(300);
      if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification("Yaren", { body: "Mitteilungen sind an." });
    },
  };
}

/** Pure builders shared with mock/prefs.ts (library, bot status lines). */
export function mockWeek(): { menu: WeekMenu; list: ShoppingList; prev: WeekMenu } {
  const today = todayKey();
  const monday = mondayOf(today);
  const stamp = iso(3 * 60 * MIN);
  return {
    menu: buildMenu("menu-current", monday, THIS_WEEK, stamp, today),
    prev: buildMenu("menu-prev", addDays(monday, -7), LAST_WEEK, iso(7 * 24 * 60 * MIN), null),
    list: buildList("list-current", monday, stamp),
  };
}
