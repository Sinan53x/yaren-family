import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { createApp } from "./app";
import { createInvite, getPerson, openDb, type Db } from "./db";
import type { Llm } from "./llm";
import type { ToolContext } from "./features/types";
import { createInboxItem, REYHAN_TOOLS, SHOPPING_ADD_TOOL } from "./features/household-tools";
import { PAPATYA_TOOLS } from "./bots/papatya";
import { pushTick, sendToPerson, setPushSender, type PushSender } from "./push";
import type {
  BotStatus,
  Card,
  ChatMessage,
  InboxItem,
  LibraryEntry,
  Person,
  Reminder,
  ShoppingList,
  WeekMenu,
} from "../shared/types";

// Fixed "now": Tuesday 2026-11-17, 15:00 Berlin → the "mittag" nudge slot is active.
const NOW = new Date("2026-11-17T15:00:00+01:00");

let db: Db;

function appWith(llm: Llm | null = null) {
  return createApp(db, { llm, now: () => NOW });
}

async function login(personId: string, app = appWith()): Promise<string> {
  const invite = createInvite(db, personId);
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: invite.code }),
  });
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")!.split(";")[0]!;
}

const authed = (cookie: string) => ({ headers: { cookie } });
const jsonHeaders = (cookie: string) => ({ "content-type": "application/json", cookie });

function person(id: string): Person {
  const p = getPerson(db, id);
  expect(p).not.toBeNull();
  return p!;
}

function toolCtx(p: Person, botId: "reyhan" | "papatya" | "lale" = "reyhan"): { ctx: ToolContext; cards: Card[] } {
  const cards: Card[] = [];
  return {
    ctx: { db, llm: null, now: () => NOW, person: p, botId, emitCard: (c) => cards.push(c) },
    cards,
  };
}

function tool(name: string, list: typeof REYHAN_TOOLS) {
  const t = list.find((x) => x.def.function.name === name);
  expect(t, `tool ${name}`).toBeDefined();
  return t!;
}

interface SentPush {
  endpoint: string;
  payload: { title: string; body: string; url: string };
}

function fakeSender(failWith?: { statusCode: number }): { sender: PushSender; calls: SentPush[] } {
  const calls: SentPush[] = [];
  return {
    calls,
    sender: {
      async send(sub, payload) {
        if (failWith) {
          const e = new Error("push failed") as Error & { statusCode: number };
          e.statusCode = failWith.statusCode;
          throw e;
        }
        calls.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) as SentPush["payload"] });
      },
    },
  };
}

function subscribe(personId: string, endpoint: string) {
  db.prepare(
    "INSERT INTO push_subscriptions (id, personId, endpoint, keys, createdAt) VALUES (?, ?, ?, ?, ?)",
  ).run(`sub-${endpoint}`, personId, endpoint, JSON.stringify({ p256dh: "k", auth: "a" }), NOW.toISOString());
}

beforeEach(() => {
  db = openDb(":memory:");
});

afterEach(() => {
  setPushSender(undefined);
});

describe("reyhan tools", () => {
  it("save_week_menu stores the menu and emits a menu card", async () => {
    const { ctx, cards } = toolCtx(person("deniz"));
    const res = await tool("save_week_menu", REYHAN_TOOLS).run(
      {
        title: "16.–22. November",
        subtitle: "7 Abendessen · ohne Schärfe · Kochtag Sonntag",
        days: [
          { date: "2026-11-16", dish: "Linsensuppe mit Vollkornbrot", time: "18:30", tags: ["vorgekocht"] },
          { date: "2026-11-17", dish: "Ofengemüse mit Feta", tags: ["heute"] },
        ],
      },
      ctx,
    );
    expect((res.result as { days: number }).days).toBe(2);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.type).toBe("menu");
    if (card.type === "menu") {
      expect(card.menu.days[0]!.weekday).toBe("Mo");
      expect(card.menu.days[1]!.tags).toContain("heute");
    }
    const app = appWith();
    const cookie = await login("mama", app);
    const current = (await (await app.request("/api/menus/current", authed(cookie))).json()) as WeekMenu;
    expect(current.title).toBe("16.–22. November");
    expect(current.days).toHaveLength(2);
  });

  it("save_shopping_list creates the list, emits a card and asks the other person", async () => {
    const { ctx, cards } = toolCtx(person("deniz"));
    const res = await tool("save_shopping_list", REYHAN_TOOLS).run(
      { title: "Einkaufsliste KW 47", items: [{ name: "Linsen, rot", qty: "500 g", category: "Vorrat" }, { name: "Feta" }] },
      ctx,
    );
    const out = res.result as { id: string; items: number; approvalRequestedFrom: string | null };
    expect(out.items).toBe(2);
    expect(out.approvalRequestedFrom).toBe("mama");
    expect(cards[0]!.type).toBe("shopping");

    const app = appWith();
    const mamaCookie = await login("mama", app);
    const inbox = (await (await app.request("/api/inbox", authed(mamaCookie))).json()) as InboxItem[];
    const approve = inbox.find((i) => i.kind === "approve_list");
    expect(approve).toBeDefined();
    expect(approve!.botId).toBe("reyhan");
    expect(approve!.card?.type).toBe("shopping");
    expect(approve!.actions.map((a) => a.id)).toEqual(["approve", "later"]);
  });

  it("save_shopping_list by mama asks deniz instead", async () => {
    const { ctx } = toolCtx(person("mama"), "reyhan");
    const res = await tool("save_shopping_list", REYHAN_TOOLS).run(
      { title: "Liste", items: [{ name: "Brot" }] },
      ctx,
    );
    expect((res.result as { approvalRequestedFrom: string | null }).approvalRequestedFrom).toBe("deniz");
  });

  it("add_shopping_items adds to the current list, skips duplicates and emits a card", async () => {
    const { ctx: c1 } = toolCtx(person("deniz"));
    await tool("save_shopping_list", REYHAN_TOOLS).run({ title: "L1", items: [{ name: "Brot" }] }, c1);
    const { ctx: c2, cards } = toolCtx(person("mama"), "lale");
    const res = await SHOPPING_ADD_TOOL.run(
      { items: [{ name: "Brot" }, { name: "Käse", qty: "200 g" }] },
      c2,
    );
    expect((res.result as { added: number }).added).toBe(1);
    expect(cards[0]!.type).toBe("shopping");
    if (cards[0]!.type === "shopping") {
      expect(cards[0]!.list.items.map((i) => i.name)).toEqual(["Brot", "Käse"]);
      expect(cards[0]!.list.items[1]!.addedBy).toBe("lale");
    }
    const list = currentListDirect();
    expect(list?.items).toHaveLength(2);
  });

  it("add_shopping_items creates a list when none exists", async () => {
    const { ctx } = toolCtx(person("deniz"), "lale");
    const res = await SHOPPING_ADD_TOOL.run({ items: [{ name: "Milch" }] }, ctx);
    expect((res.result as { total: number }).total).toBe(1);
    expect(currentListDirect()?.title).toBe("Einkaufsliste");
    // Self-created list is pre-approved, no inbox item.
    const app = appWith();
    const cookie = await login("mama", app);
    const inbox = (await (await app.request("/api/inbox", authed(cookie))).json()) as InboxItem[];
    expect(inbox.filter((i) => i.kind === "approve_list")).toHaveLength(0);
  });

  it("get_current_menu and get_current_shopping_list read state", async () => {
    const { ctx } = toolCtx(person("deniz"));
    const empty = await tool("get_current_menu", REYHAN_TOOLS).run({}, ctx);
    expect((empty.result as { menu: null }).menu).toBeNull();
    await tool("save_week_menu", REYHAN_TOOLS).run({ title: "KW", days: [{ date: "2026-11-16", dish: "Suppe" }] }, ctx);
    const menu = await tool("get_current_menu", REYHAN_TOOLS).run({}, ctx);
    expect((menu.result as { menu: WeekMenu }).menu.title).toBe("KW");
    const noList = await tool("get_current_shopping_list", REYHAN_TOOLS).run({}, ctx);
    expect((noList.result as { list: null }).list).toBeNull();
  });
});

function currentListDirect(): ShoppingList | null {
  const row = db.prepare("SELECT * FROM shopping_lists ORDER BY rowid DESC LIMIT 1").get() as
    | { id: string; title: string }
    | undefined;
  if (!row) return null;
  const items = db
    .prepare("SELECT * FROM shopping_items WHERE listId = ? ORDER BY rowid")
    .all(row.id) as { id: string; name: string; qty: string | null; category: string; checked: number; addedBy: string }[];
  return {
    id: row.id,
    title: row.title,
    items: items.map((i) => ({ id: i.id, name: i.name, qty: i.qty, category: i.category, checked: i.checked === 1, addedBy: i.addedBy as ShoppingList["items"][number]["addedBy"] })),
    approvedBy: null,
    createdAt: "",
    updatedAt: "",
  };
}

describe("shopping routes", () => {
  it("patches, adds and deletes items on the current list", async () => {
    const { ctx } = toolCtx(person("deniz"));
    await SHOPPING_ADD_TOOL.run({ items: [{ name: "Brot" }, { name: "Milch" }] }, ctx);
    const list = currentListDirect()!;
    const app = appWith();
    const cookie = await login("mama", app);

    const patch = await app.request(`/api/shopping/${list.id}/items/${list.items[0]!.id}`, {
      method: "PATCH",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ checked: true, qty: "1 Laib" }),
    });
    expect(patch.status).toBe(200);
    const patched = (await patch.json()) as ShoppingList;
    expect(patched.items[0]!.checked).toBe(true);
    expect(patched.items[0]!.qty).toBe("1 Laib");

    const add = await app.request(`/api/shopping/${list.id}/items`, {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ name: "Käse", category: "Milchprodukte" }),
    });
    const withKaese = (await add.json()) as ShoppingList;
    expect(withKaese.items).toHaveLength(3);

    const del = await app.request(`/api/shopping/${list.id}/items/${withKaese.items[2]!.id}`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(((await del.json()) as ShoppingList).items).toHaveLength(2);

    const missing = await app.request("/api/shopping/nope/items/x", { method: "DELETE", headers: { cookie } });
    expect(missing.status).toBe(404);
  });
});

describe("papatya tools", () => {
  it("creates a reminder with a category", async () => {
    const { ctx } = toolCtx(person("mama"), "papatya");
    const res = await tool("create_reminder", PAPATYA_TOOLS).run(
      { text: "Labor abholen", dueAt: "2026-11-18T09:00:00+01:00", category: "Arzt" },
      ctx,
    );
    expect((res.result as Reminder).category).toBe("Arzt");
    const app = appWith();
    const cookie = await login("mama", app);
    const reminders = (await (await app.request("/api/reminders", authed(cookie))).json()) as Reminder[];
    expect(reminders[0]!.category).toBe("Arzt");
  });

  it("list_reminders emits a grouped reminders card with a summary", async () => {
    const { ctx: c1 } = toolCtx(person("mama"), "papatya");
    await tool("create_reminder", PAPATYA_TOOLS).run({ text: "Tabletten", dueAt: "2026-11-17T20:00:00+01:00", category: "Medikamente" }, c1);
    await tool("create_reminder", PAPATYA_TOOLS).run({ text: "Müll raus", dueAt: "2026-11-16T19:00:00+01:00" }, c1);
    const { ctx, cards } = toolCtx(person("mama"), "papatya");
    const res = await tool("list_reminders", PAPATYA_TOOLS).run({}, ctx);
    const card = cards[0]!;
    expect(card.type).toBe("reminders");
    if (card.type === "reminders") {
      expect(card.summary).toBe("2 Erinnerungen · 1 überfällig");
      expect(card.groups.map((g) => g.label)).toEqual(["Allgemein", "Medikamente"]);
    }
    expect((res.result as { summary: string }).summary).toContain("2 Erinnerungen");
  });

  it("update_reminder moves the time and records `changed` on the card", async () => {
    const { ctx: c1 } = toolCtx(person("mama"), "papatya");
    const created = await tool("create_reminder", PAPATYA_TOOLS).run(
      { text: "Anruf", dueAt: "2026-11-17T10:00:00+01:00" },
      c1,
    );
    const id = (created.result as Reminder).id;
    const { ctx, cards } = toolCtx(person("mama"), "papatya");
    const res = await tool("update_reminder", PAPATYA_TOOLS).run(
      { id, dueAt: "2026-11-17T15:30:00+01:00", done: true },
      ctx,
    );
    const out = res.result as { reminder: Reminder; changed: { from: string; to: string } | null };
    expect(out.reminder.dueAt).toBe("2026-11-17T15:30:00+01:00");
    expect(out.reminder.done).toBe(true);
    expect(out.changed?.from).toBe("heute, 10:00");
    expect(out.changed?.to).toBe("heute, 15:30");
    const card = cards[0]!;
    if (card.type === "reminders") {
      expect(card.changed[0]!.from).toBe("heute, 10:00");
      expect(card.summary).toContain("1 erledigt");
    }
  });

  it("complete and delete work and are person-scoped", async () => {
    const { ctx: mama } = toolCtx(person("mama"), "papatya");
    const created = await tool("create_reminder", PAPATYA_TOOLS).run({ text: "X", dueAt: "2026-11-18T09:00:00+01:00" }, mama);
    const id = (created.result as Reminder).id;
    const { ctx: deniz } = toolCtx(person("deniz"), "papatya");
    const foreign = await tool("complete_reminder", PAPATYA_TOOLS).run({ id }, deniz);
    expect((foreign.result as { error: string }).error).toBeTruthy();
    const { ctx } = toolCtx(person("mama"), "papatya");
    await tool("complete_reminder", PAPATYA_TOOLS).run({ id }, ctx);
    const { ctx: c2 } = toolCtx(person("mama"), "papatya");
    await tool("delete_reminder", PAPATYA_TOOLS).run({ id }, c2);
    const app = appWith();
    const cookie = await login("mama", app);
    expect(await (await app.request("/api/reminders", authed(cookie))).json()).toEqual([]);
  });
});

describe("inbox generation and resolve", () => {
  it("creates an overdue item for a reminder more than 1h past due", async () => {
    db.prepare(
      "INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, lastFiredAt, createdAt) VALUES ('r1', 'mama', 'Allgemein', 'Biotonne raus', '2026-11-17T10:00:00+01:00', NULL, 0, NULL, ?)",
    ).run(NOW.toISOString());
    const app = appWith();
    const cookie = await login("mama", app);
    const inbox = (await (await app.request("/api/inbox", authed(cookie))).json()) as InboxItem[];
    const item = inbox.find((i) => i.kind === "overdue");
    expect(item).toBeDefined();
    expect(item!.title).toBe("Biotonne raus");
    expect(item!.actions.map((a) => a.id)).toEqual(["done", "snooze", "week"]);

    // Snooze moves dueAt by one hour.
    const res = await app.request(`/api/inbox/${item!.id}/resolve`, {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ action: "snooze" }),
    });
    expect(res.status).toBe(200);
    const reminder = db.prepare("SELECT dueAt, done FROM reminders WHERE id = 'r1'").get() as { dueAt: string; done: number };
    expect(reminder.dueAt).toBe("2026-11-17T10:00:00.000Z"); // 09:00Z +1h
    expect(reminder.done).toBe(0);
    const after = (await res.json()) as InboxItem;
    expect(after.resolvedAt).not.toBeNull();
    expect(after.resolution).toBe("snooze");
  });

  it("resolve done marks the reminder done", async () => {
    db.prepare(
      "INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, lastFiredAt, createdAt) VALUES ('r2', 'mama', 'Allgemein', 'Tabletten', '2026-11-17T09:00:00+01:00', NULL, 0, NULL, ?)",
    ).run(NOW.toISOString());
    const app = appWith();
    const cookie = await login("mama", app);
    const inbox = (await (await app.request("/api/inbox", authed(cookie))).json()) as InboxItem[];
    const item = inbox.find((i) => i.kind === "overdue")!;
    await app.request(`/api/inbox/${item.id}/resolve`, {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ action: "done" }),
    });
    expect((db.prepare("SELECT done FROM reminders WHERE id = 'r2'").get() as { done: number }).done).toBe(1);
  });

  it("creates a Nar nudge for mama (simpleMode, no recent meal) assigned to deniz", async () => {
    const app = appWith();
    const deniz = await login("deniz", app);
    const inbox = (await (await app.request("/api/inbox", authed(deniz))).json()) as InboxItem[];
    const nudge = inbox.find((i) => i.kind === "nudge");
    expect(nudge).toBeDefined();
    expect(nudge!.botId).toBe("nar");
    expect(nudge!.title).toContain("Mittagessen");
    // Once per day per slot: a second GET must not duplicate it.
    const again = (await (await app.request("/api/inbox", authed(deniz))).json()) as InboxItem[];
    expect(again.filter((i) => i.kind === "nudge")).toHaveLength(1);
    // Mama does not see deniz's nudge.
    const mama = await login("mama", app);
    const mamaInbox = (await (await app.request("/api/inbox", authed(mama))).json()) as InboxItem[];
    expect(mamaInbox.filter((i) => i.kind === "nudge")).toHaveLength(0);
  });

  it("skips the nudge when mama ate within the last 3 hours", async () => {
    db.prepare(
      "INSERT INTO meals (id, personId, raw, what, items, eatenAt, slot, timeSource, kcal, via, createdAt, updatedAt, deletedAt) VALUES ('m1', 'mama', 'x', 'x', '[]', '2026-11-17T13:30:00+01:00', 'mittag', 'explicit', NULL, 'text', ?, ?, NULL)",
    ).run(NOW.toISOString(), NOW.toISOString());
    const app = appWith();
    const deniz = await login("deniz", app);
    const inbox = (await (await app.request("/api/inbox", authed(deniz))).json()) as InboxItem[];
    expect(inbox.filter((i) => i.kind === "nudge")).toHaveLength(0);
  });

  it("approve_list resolve sets approvedBy on the list", async () => {
    const { ctx } = toolCtx(person("deniz"));
    await tool("save_shopping_list", REYHAN_TOOLS).run({ title: "Einkauf", items: [{ name: "Brot" }] }, ctx);
    const app = appWith();
    const mama = await login("mama", app);
    const inbox = (await (await app.request("/api/inbox", authed(mama))).json()) as InboxItem[];
    const item = inbox.find((i) => i.kind === "approve_list")!;
    await app.request(`/api/inbox/${item.id}/resolve`, {
      method: "POST",
      headers: jsonHeaders(mama),
      body: JSON.stringify({ action: "approve" }),
    });
    const current = (await (await app.request("/api/shopping/current", authed(mama))).json()) as ShoppingList;
    expect(current.approvedBy).toBe("mama");
  });

  it("a member cannot resolve someone else's inbox item", async () => {
    const { ctx } = toolCtx(person("deniz"));
    await tool("save_shopping_list", REYHAN_TOOLS).run({ title: "Einkauf", items: [{ name: "Brot" }] }, ctx);
    const app = appWith();
    const deniz = await login("deniz", app);
    const inbox = (await (await app.request("/api/inbox", authed(deniz))).json()) as InboxItem[];
    // deniz's own inbox has no approve_list (it went to mama); force one for deniz to test 403 path via mama's item id.
    const mama = await login("mama", app);
    const mamaInbox = (await (await app.request("/api/inbox", authed(mama))).json()) as InboxItem[];
    const mamaItem = mamaInbox.find((i) => i.kind === "approve_list")!;
    const res = await app.request(`/api/inbox/${mamaItem.id}/resolve`, {
      method: "POST",
      headers: jsonHeaders(deniz),
      body: JSON.stringify({ action: "approve" }),
    });
    expect(res.status).toBe(403);
    void inbox;
  });

  it("question resolve posts the chosen answer into the bot's thread", async () => {
    createInboxItem(
      db,
      {
        personId: "mama",
        botId: "papatya",
        kind: "question",
        title: "Zahnarzt auf 15:00 legen?",
        body: "Donnerstag kollidiert mit dem Einkaufen.",
        actions: [
          { id: "a1", label: "Auf 15:00 legen", style: "primary" },
          { id: "a2", label: "10:00 lassen", style: "ghost" },
        ],
        payload: { options: { a1: "Ja, bitte auf 15:00 legen.", a2: "Nein, 10:00 lassen." } },
      },
      NOW.toISOString(),
    );
    const app = appWith();
    const cookie = await login("mama", app);
    const inbox = (await (await app.request("/api/inbox", authed(cookie))).json()) as InboxItem[];
    const item = inbox.find((i) => i.kind === "question")!;
    const res = await app.request(`/api/inbox/${item.id}/resolve`, {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ action: "a2" }),
    });
    expect(res.status).toBe(200);
    const msgs = db
      .prepare("SELECT role, text FROM messages WHERE botId = 'papatya' AND personId = 'mama' ORDER BY rowid")
      .all() as { role: string; text: string }[];
    expect(msgs[0]).toEqual({ role: "user", text: "Nein, 10:00 lassen." });
  });

  it("nudge ask pushes the target person", async () => {
    subscribe("mama", "https://push.example.com/mama");
    const { sender, calls } = fakeSender();
    setPushSender(sender);
    createInboxItem(
      db,
      {
        personId: "deniz",
        botId: "nar",
        kind: "nudge",
        title: "Abendessen noch nicht eingetragen",
        body: "Mama aß zuletzt um 15:30.",
        actions: [
          { id: "ask", label: "Mama fragen", style: "primary" },
          { id: "later", label: "Später", style: "ghost" },
        ],
        payload: { target: "mama", slot: "abend" },
      },
      NOW.toISOString(),
    );
    const app = appWith();
    const deniz = await login("deniz", app);
    const inbox = (await (await app.request("/api/inbox", authed(deniz))).json()) as InboxItem[];
    const item = inbox.find((i) => i.kind === "nudge" && i.title.includes("Abendessen") && i.resolvedAt === null)!;
    const res = await app.request(`/api/inbox/${item.id}/resolve`, {
      method: "POST",
      headers: jsonHeaders(deniz),
      body: JSON.stringify({ action: "ask" }),
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.endpoint).toBe("https://push.example.com/mama");
    expect(calls[0]!.payload.url).toBe("/nar");
  });
});

describe("push", () => {
  it("subscribe, key and test routes work with a sender", async () => {
    const { sender, calls } = fakeSender();
    setPushSender(sender);
    const app = appWith();
    const cookie = await login("mama", app);

    const sub = await app.request("/api/push/subscribe", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ endpoint: "https://push.example.com/abc", keys: { p256dh: "k", auth: "a" } }),
    });
    expect(sub.status).toBe(204);
    const bad = await app.request("/api/push/subscribe", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ endpoint: "http://insecure", keys: { p256dh: "k", auth: "a" } }),
    });
    expect(bad.status).toBe(400);

    const test = await app.request("/api/push/test", { method: "POST", headers: { cookie } });
    expect(test.status).toBe(204);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.payload.body).toBe("Mitteilungen sind an.");

    const del = await app.request("/api/push/subscribe", {
      method: "DELETE",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ endpoint: "https://push.example.com/abc" }),
    });
    expect(del.status).toBe(204);
    expect(db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get()).toEqual({ n: 0 });
  });

  it("push/key returns 500 without VAPID env and the key with it", async () => {
    const app = appWith();
    const cookie = await login("mama", app);
    const saved = { p: process.env.VAPID_PUBLIC_KEY, v: process.env.VAPID_PRIVATE_KEY, s: process.env.VAPID_SUBJECT };
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    try {
      const res = await app.request("/api/push/key", authed(cookie));
      expect(res.status).toBe(500);
      process.env.VAPID_PUBLIC_KEY = "BPtest";
      process.env.VAPID_PRIVATE_KEY = "test-private";
      process.env.VAPID_SUBJECT = "mailto:test@example.com";
      const okRes = await app.request("/api/push/key", authed(cookie));
      expect(okRes.status).toBe(200);
      expect(((await okRes.json()) as { publicKey: string }).publicKey).toBe("BPtest");
    } finally {
      if (saved.p === undefined) delete process.env.VAPID_PUBLIC_KEY; else process.env.VAPID_PUBLIC_KEY = saved.p;
      if (saved.v === undefined) delete process.env.VAPID_PRIVATE_KEY; else process.env.VAPID_PRIVATE_KEY = saved.v;
      if (saved.s === undefined) delete process.env.VAPID_SUBJECT; else process.env.VAPID_SUBJECT = saved.s;
    }
  });

  it("pushTick fires a due reminder once and rolls a daily one forward", async () => {
    subscribe("mama", "https://push.example.com/mama");
    db.prepare(
      "INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, lastFiredAt, createdAt) VALUES ('once', 'mama', 'Allgemein', 'Tabletten', '2026-11-17T14:00:00+01:00', NULL, 0, NULL, ?)",
    ).run(NOW.toISOString());
    db.prepare(
      "INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, lastFiredAt, createdAt) VALUES ('daily', 'mama', 'Allgemein', 'Tabletten', '2026-11-16T08:00:00+01:00', 'daily', 0, NULL, ?)",
    ).run(NOW.toISOString());
    const { sender, calls } = fakeSender();

    const first = await pushTick(db, NOW, sender);
    expect(first.remindersFired).toBe(2);
    const reminderCalls = calls.filter((c) => c.payload.url === "/bot/papatya");
    expect(reminderCalls).toHaveLength(2);

    const once = db.prepare("SELECT dueAt, done, lastFiredAt FROM reminders WHERE id = 'once'").get() as {
      dueAt: string;
      done: number;
      lastFiredAt: string;
    };
    expect(once.lastFiredAt).toBe("2026-11-17T14:00:00+01:00");
    expect(once.done).toBe(0); // stays open → can become an overdue inbox item

    const daily = db.prepare("SELECT dueAt, done, lastFiredAt FROM reminders WHERE id = 'daily'").get() as {
      dueAt: string;
      done: number;
      lastFiredAt: string;
    };
    expect(daily.lastFiredAt).toBe("2026-11-16T08:00:00+01:00");
    expect(daily.done).toBe(0);
    // Rolled past NOW (2026-11-17 15:00 Berlin): next occurrence is 2026-11-18 08:00 Berlin.
    expect(daily.dueAt).toBe("2026-11-18T08:00:00+01:00");

    // Second tick: nothing new fires.
    const second = await pushTick(db, NOW, sender);
    expect(second.remindersFired).toBe(0);
    expect(calls.filter((c) => c.payload.url === "/bot/papatya")).toHaveLength(2);
  });

  it("pushTick pushes new inbox items once", async () => {
    subscribe("deniz", "https://push.example.com/deniz");
    createInboxItem(
      db,
      {
        personId: "deniz",
        botId: "reyhan",
        kind: "approve_list",
        title: "Einkaufsliste freigeben?",
        body: "3 Artikel.",
        actions: [{ id: "approve", label: "Freigeben", style: "primary" }],
        payload: {},
      },
      NOW.toISOString(),
    );
    const { sender, calls } = fakeSender();
    const first = await pushTick(db, NOW, sender);
    expect(first.inboxPushed).toBeGreaterThanOrEqual(1);
    const inboxCalls = calls.filter((c) => c.payload.url === "/inbox" && c.endpoint === "https://push.example.com/deniz");
    expect(inboxCalls.length).toBeGreaterThanOrEqual(1);
    expect(inboxCalls[0]!.payload.title).toBe("Reyhan");

    const pushedAt = db.prepare("SELECT pushedAt FROM inbox WHERE kind = 'approve_list'").get() as { pushedAt: string };
    expect(pushedAt.pushedAt).not.toBeNull();

    const approvePushes = () =>
      calls.filter((c) => c.endpoint === "https://push.example.com/deniz" && c.payload.body.includes("Einkaufsliste freigeben"));
    expect(approvePushes()).toHaveLength(1);
    await pushTick(db, NOW, sender);
    expect(approvePushes()).toHaveLength(1); // not pushed again
  });

  it("drops subscriptions on 404/410", async () => {
    subscribe("mama", "https://push.example.com/gone");
    const { sender } = fakeSender({ statusCode: 410 });
    const sent = await sendToPerson(db, "mama", { title: "t", body: "b", url: "/" }, sender);
    expect(sent).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get()).toEqual({ n: 0 });
  });
});

describe("menus and library routes", () => {
  it("GET /api/menus lists all menus newest first", async () => {
    const { ctx } = toolCtx(person("deniz"));
    await tool("save_week_menu", REYHAN_TOOLS).run({ title: "KW 46", days: [{ date: "2026-11-09", dish: "A" }] }, ctx);
    await tool("save_week_menu", REYHAN_TOOLS).run({ title: "KW 47", days: [{ date: "2026-11-16", dish: "B" }] }, ctx);
    const app = appWith();
    const cookie = await login("deniz", app);
    const menus = (await (await app.request("/api/menus", authed(cookie))).json()) as WeekMenu[];
    expect(menus.map((m) => m.title)).toEqual(["KW 47", "KW 46"]);
    const current = (await (await app.request("/api/menus/current", authed(cookie))).json()) as WeekMenu;
    expect(current.title).toBe("KW 47");
  });

  it("GET /api/library merges menus, lists and research", async () => {
    const { ctx } = toolCtx(person("deniz"));
    await tool("save_week_menu", REYHAN_TOOLS).run({ title: "KW 47", days: [{ date: "2026-11-16", dish: "A" }] }, ctx);
    await tool("save_shopping_list", REYHAN_TOOLS).run({ title: "Einkauf", items: [{ name: "Brot" }] }, ctx);
    // A research assistant message with a research card.
    db.prepare(
      "INSERT INTO messages (id, botId, personId, role, text, createdAt, cards, steps, model, pinned) VALUES ('msg-r', 'suembuel', 'deniz', 'assistant', 'Vitamin D: …', ?, ?, '[]', 'm', 0)",
    ).run(NOW.toISOString(), JSON.stringify([{ type: "research", query: "Vitamin D", sources: [] }]));

    const app = appWith();
    const cookie = await login("deniz", app);
    const lib = (await (await app.request("/api/library", authed(cookie))).json()) as LibraryEntry[];
    const kinds = lib.map((e) => e.kind).sort();
    expect(kinds).toEqual(["menu", "research", "shopping"]);
    const research = lib.find((e) => e.kind === "research")!;
    const detail = (await (await app.request(`/api/library/research/${research.id}`, authed(cookie))).json()) as ChatMessage;
    expect(detail.cards[0]!.type).toBe("research");
    const missing = await app.request("/api/library/research/nope", authed(cookie));
    expect(missing.status).toBe(404);
  });
});

describe("bots status", () => {
  it("returns German status lines per bot", async () => {
    const { ctx } = toolCtx(person("deniz"));
    await tool("save_week_menu", REYHAN_TOOLS).run(
      { title: "KW", days: [{ date: "2026-11-17", dish: "Ofengemüse", tags: ["heute"] }] },
      ctx,
    );
    const { ctx: pc } = toolCtx(person("mama"), "papatya");
    await tool("create_reminder", PAPATYA_TOOLS).run({ text: "Tabletten", dueAt: "2026-11-17T20:00:00+01:00" }, pc);
    const app = appWith();
    const cookie = await login("mama", app);
    const status = (await (await app.request("/api/bots/status", authed(cookie))).json()) as BotStatus[];
    const byId = Object.fromEntries(status.map((s) => [s.botId, s]));
    expect(byId.papatya!.status).toBe("Nächste: Tabletten 20:00");
    expect(byId.reyhan!.status).toBe("Heute: Ofengemüse");
    expect(byId.nar!.status).toBe("Heute noch nichts eingetragen");
    expect(status.map((s) => s.botId)).toEqual(["nar", "lale", "reyhan", "papatya", "suembuel"]);
  });
});
