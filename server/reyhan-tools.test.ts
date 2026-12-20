import { beforeEach, describe, expect, it } from "vitest";
import type { Card, MealPlan, Person, RunStep, ShoppingReconcileDiff } from "../shared/types";
import { getPerson, openDb, type Db } from "./db";
import { Run } from "./bots/chat";
import { reyhanLivingContext, systemPrompt } from "./bots/prompts";
import { REYHAN_TOOLS } from "./features/household-tools";
import { createMealPlan, getActiveMealPlan, listDishes, listFoodPrefs, upsertMealSlots } from "./features/reyhan";
import { REYHAN_V2_TOOLS } from "./features/reyhan-tools";
import type { ToolContext } from "./features/types";
import { berlinDate } from "./slot";

let db: Db;
const NOW = new Date();

beforeEach(() => {
  db = openDb(":memory:");
});

function today(): string {
  return berlinDate(NOW.toISOString());
}

function addDays(date: string, days: number): string {
  const [y, mo, d] = date.split("-").map(Number);
  const time = new Date(Date.UTC(y!, mo! - 1, d! + days));
  return `${time.getUTCFullYear()}-${String(time.getUTCMonth() + 1).padStart(2, "0")}-${String(time.getUTCDate()).padStart(2, "0")}`;
}

function person(id = "deniz"): Person {
  const found = getPerson(db, id);
  expect(found).toBeTruthy();
  return found!;
}

function toolCtx(p = person()): { ctx: ToolContext; cards: Card[] } {
  const cards: Card[] = [];
  return {
    ctx: { db, llm: null, now: () => NOW, person: p, botId: "reyhan", emitCard: (card) => cards.push(card) },
    cards,
  };
}

function v2Tool(name: string) {
  const tool = REYHAN_V2_TOOLS.find((candidate) => candidate.def.function.name === name);
  expect(tool, `tool ${name}`).toBeTruthy();
  return tool!;
}

function legacyTool(name: string) {
  const tool = REYHAN_TOOLS.find((candidate) => candidate.def.function.name === name);
  expect(tool, `tool ${name}`).toBeTruthy();
  return tool!;
}

function slotByTitle(plan: MealPlan, title: string) {
  const slot = plan.slots.find((candidate) => candidate.title === title);
  expect(slot, `slot ${title}`).toBeTruthy();
  return slot!;
}

async function seedPlan(ctx: ToolContext): Promise<Record<string, unknown>> {
  const result = await v2Tool("upsert_meal_slots").run(
    {
      slots: [
        { date: today(), title: "Linsensuppe", time: "18:30" },
        { date: addDays(today(), 1), title: "Ofengemüse", time: "18:30" },
        { date: null, title: "Pasta Reserve" },
      ],
    },
    ctx,
  );
  expect(result.result).not.toHaveProperty("error");
  return result.result as Record<string, unknown>;
}

describe("Reyhan v2 tools", () => {
  it("upserts pinned days and pool items and reads the compact living plan", async () => {
    const { ctx, cards } = toolCtx();
    const result = await seedPlan(ctx);

    expect(result.upserted).toBe(3);
    expect(result.pinned).toBe(2);
    expect(result.pool).toBe(1);
    expect(cards[0]?.type).toBe("menu");

    const read = await v2Tool("get_meal_plan").run({}, ctx);
    const out = read.result as { plan: { pinned: Record<string, unknown>[]; pool: Record<string, unknown>[] }; foodPrefs: unknown[] };
    expect(out.plan.pinned.map((slot) => slot.title)).toEqual(["Linsensuppe", "Ofengemüse"]);
    expect(out.plan.pinned[0]).toMatchObject({ date: today(), status: "planned" });
    expect(out.plan.pool[0]).toMatchObject({ title: "Pasta Reserve", date: null });
    expect(JSON.stringify(out).length).toBeLessThan(12_000);
  });

  it("swaps two days by date and logs an improvised meal with bump and Nar link", async () => {
    const { ctx } = toolCtx();
    await seedPlan(ctx);

    const swapped = await v2Tool("swap_meal_slots").run({ dateA: today(), dateB: addDays(today(), 1) }, ctx);
    expect(swapped.result).not.toHaveProperty("error");
    const afterSwap = getActiveMealPlan(db, today())!;
    expect(slotByTitle(afterSwap, "Linsensuppe").date).toBe(addDays(today(), 1));
    expect(slotByTitle(afterSwap, "Ofengemüse").date).toBe(today());

    const logged = await v2Tool("log_actual_meal").run(
      {
        date: today(),
        status: "improvised",
        actualText: "Pizza vom Blech",
        bumpMode: "tomorrow",
        logToNar: true,
      },
      ctx,
    );
    expect(logged.result).not.toHaveProperty("error");
    const out = logged.result as {
      actualText: string;
      narMealId: string | null;
      shoppingImpact: { add: number; update: number; remove: number } | null;
    };
    expect(out.actualText).toBe("Pizza vom Blech");
    expect(out.narMealId).toBeTruthy();
    expect(out.shoppingImpact).toBeTruthy();
    expect((db.prepare("SELECT what FROM meals WHERE id = ?").get(out.narMealId) as { what: string }).what).toBe("Pizza vom Blech");

    const plan = getActiveMealPlan(db, today())!;
    const original = slotByTitle(plan, "Ofengemüse");
    expect(original.status).toBe("improvised");
    expect(plan.slots.some((slot) => slot.title === "Ofengemüse" && slot.status === "planned" && slot.date === addDays(today(), 1))).toBe(true);
    expect(slotByTitle(plan, "Linsensuppe").date).toBe(addDays(today(), 2));
  });

  it("updates, moves and deletes individual slots without regenerating the week", async () => {
    const { ctx } = toolCtx();
    await seedPlan(ctx);

    const updated = await v2Tool("update_meal_slot").run({ date: today(), note: "ohne Schärfe", tags: ["kochtag"] }, ctx);
    expect(updated.result).not.toHaveProperty("error");
    let plan = getActiveMealPlan(db, today())!;
    expect(slotByTitle(plan, "Linsensuppe").note).toBe("ohne Schärfe");
    expect(slotByTitle(plan, "Ofengemüse").date).toBe(addDays(today(), 1));

    const moved = await v2Tool("move_meal_slot").run(
      { date: addDays(today(), 1), targetDate: addDays(today(), 2), mode: "move" },
      ctx,
    );
    expect(moved.result).not.toHaveProperty("error");
    plan = getActiveMealPlan(db, today())!;
    expect(slotByTitle(plan, "Ofengemüse").date).toBe(addDays(today(), 2));

    const deleted = await v2Tool("delete_meal_slot").run({ date: addDays(today(), 2) }, ctx);
    expect(deleted.result).not.toHaveProperty("error");
    plan = getActiveMealPlan(db, today())!;
    expect(plan.slots.some((slot) => slot.title === "Ofengemüse")).toBe(false);
    expect(plan.slots.some((slot) => slot.title === "Linsensuppe")).toBe(true);
  });

  it("saves and searches dishes, emitting a DishCard", async () => {
    const { ctx, cards } = toolCtx();
    const saved = await v2Tool("save_dish").run(
      {
        name: "Köfte aus dem Ofen",
        favorite: true,
        effort: "quick",
        prepMinutes: 10,
        cookMinutes: 25,
        tags: ["familie"],
        ingredients: [{ name: "Hackfleisch", quantity: 500, unit: "g", category: "Fleisch & Fisch" }],
      },
      ctx,
    );
    expect(saved.result).not.toHaveProperty("error");
    expect(cards[0]?.type).toBe("dish");
    if (cards[0]?.type === "dish") {
      expect(cards[0].dishes[0]).toMatchObject({ name: "Köfte aus dem Ofen", saved: true });
    }

    const dish = listDishes(db)[0]!;
    expect(dish.favorite).toBe(true);
    const found = await v2Tool("search_dishes").run({ q: "köfte" }, ctx);
    expect((found.result as { total: number; dishes: { id: string; hasSteps: boolean }[] }).dishes[0]).toMatchObject({
      id: dish.id,
      hasSteps: false,
    });
  });

  it("stores and deletes household food preferences with per-person vetoes", async () => {
    const { ctx } = toolCtx();
    const saved = await v2Tool("save_food_pref").run({ text: "Mama: nicht scharf" }, ctx);
    expect(saved.result).not.toHaveProperty("error");
    const pref = (saved.result as { pref: { id: string; personId: string | null; kind: string; text: string } }).pref;
    expect(pref).toMatchObject({ personId: "mama", kind: "veto", text: "nicht scharf" });
    expect(listFoodPrefs(db)).toHaveLength(1);

    const removed = await v2Tool("delete_food_pref").run({ id: pref.id }, ctx);
    expect((removed.result as { removed: boolean }).removed).toBe(true);
    expect(listFoodPrefs(db)).toHaveLength(0);
  });

  it("previews and applies shopping reconciliation with provenance and a shopping card", async () => {
    const { ctx, cards } = toolCtx();
    const saved = await v2Tool("save_dish").run(
      {
        name: "Linsensuppe",
        ingredients: [
          { name: "Rote Linsen", quantity: 250, unit: "g", category: "Vorrat" },
          { name: "Karotten", quantity: 2, unit: null, category: "Gemüse" },
        ],
      },
      ctx,
    );
    const dishId = (saved.result as { dish: { id: string } }).dish.id;
    await v2Tool("upsert_meal_slots").run({ slots: [{ date: today(), title: "Linsensuppe", dishId }] }, ctx);

    const preview = await v2Tool("reconcile_shopping_list").run({ mode: "preview" }, ctx);
    expect(preview.result).not.toHaveProperty("error");
    const previewDiff = (preview.result as { diff: { counts: { add: number; remove: number }; add: { name: string }[] } }).diff;
    expect(previewDiff.counts.add).toBe(2);
    expect(previewDiff.add.map((entry) => entry.name).sort()).toEqual(["Karotten", "Rote Linsen"]);
    expect(cards.filter((card) => card.type === "shopping")).toHaveLength(0);

    const applied = await v2Tool("reconcile_shopping_list").run({ mode: "apply" }, ctx);
    expect(applied.result).not.toHaveProperty("error");
    const shoppingCards = cards.filter((card) => card.type === "shopping");
    expect(shoppingCards).toHaveLength(1);
    if (shoppingCards[0]?.type === "shopping") {
      expect(shoppingCards[0].list.items).toHaveLength(2);
      expect(shoppingCards[0].list.items[0]).toMatchObject({ origin: "plan" });
      expect(shoppingCards[0].list.items[0]?.sourceLabel).toBeTruthy();
    }
  });

  it("mirrors save_week_menu into one active meal plan without duplicating the legacy menu", async () => {
    const { ctx } = toolCtx();
    const menusBefore = (db.prepare("SELECT COUNT(*) AS n FROM menus").get() as { n: number }).n;
    const result = await legacyTool("save_week_menu").run(
      {
        title: "Testwoche",
        subtitle: "2 Abendessen",
        days: [
          { date: today(), dish: "Bamia", tags: ["heute"] },
          { date: addDays(today(), 1), dish: "Suppe", time: "18:00" },
        ],
      },
      ctx,
    );
    expect(result.result).not.toHaveProperty("error");

    const plans = db.prepare("SELECT COUNT(*) AS n FROM meal_plans WHERE status = 'active'").get() as { n: number };
    expect(plans.n).toBe(1);
    const plan = getActiveMealPlan(db, today())!;
    expect(plan.title).toBe("Testwoche");
    expect(plan.slots.map((slot) => slot.title)).toEqual(["Bamia", "Suppe"]);
    expect(slotByTitle(plan, "Bamia").tags).not.toContain("heute");

    const menusAfter = (db.prepare("SELECT COUNT(*) AS n FROM menus").get() as { n: number }).n;
    expect(menusAfter).toBe(menusBefore + 1);
    const legacy = db.prepare("SELECT title, days FROM menus WHERE id = ?").get(`reyhan-plan-${plan.id}`) as { title: string; days: string };
    expect(legacy.title).toBe("Testwoche");
    expect(legacy.days).toContain("heute");
  });

  it("injects the active plan, food prefs and dish memory into Reyhan's prompt context", async () => {
    const { ctx } = toolCtx();
    await legacyTool("save_week_menu").run(
      { title: "Kontextwoche", days: [{ date: today(), dish: "Kontextsuppe" }] },
      ctx,
    );
    await v2Tool("save_food_pref").run({ text: "Mama: nicht scharf" }, ctx);
    await v2Tool("save_dish").run({ name: "Kontextsuppe", favorite: true }, ctx);

    const living = reyhanLivingContext(db, NOW);
    expect(living).toContain("Aktiver Essensplan: Kontextwoche");
    expect(living).toContain("Kontextsuppe");
    expect(living).toContain("nicht scharf");
    expect(living).toContain("Favorit");

    const prompt = systemPrompt("reyhan", person(), NOW, "Mahlzeiten", living);
    expect(prompt).toContain("upsert_meal_slots");
    expect(prompt).toContain("plane niemals die ganze Woche neu");
    expect(prompt).toContain("Aktiver Essensplan: Kontextwoche");
  });
});

describe("Reyhan v2 tools: new weeks and old weeks (Dec 10 regression)", () => {
  const DEC_10 = new Date("2026-12-10T10:00:00.000Z");

  function decCtx(): { ctx: ToolContext; cards: Card[] } {
    const cards: Card[] = [];
    return {
      ctx: { db, llm: null, now: () => DEC_10, person: person(), botId: "reyhan", emitCard: (card) => cards.push(card) },
      cards,
    };
  }

  function week(start: string, prefix: string) {
    return Array.from({ length: 7 }, (_, i) => ({ date: addDays(start, i), title: `${prefix} ${i + 1}` }));
  }

  function novemberPlan(): MealPlan {
    return createMealPlan(db, "deniz", {
      title: "25. November – 1. Dezember",
      startDate: "2026-11-25",
      endDate: "2026-12-01",
      slots: week("2026-11-25", "Alt"),
    });
  }

  function statusOf(planId: string): string {
    return (db.prepare("SELECT status FROM meal_plans WHERE id = ?").get(planId) as { status: string }).status;
  }

  it("upsert_meal_slots on Dec 10 archives the expired Nov 25 – Dec 1 plan instead of growing it to 14 days", async () => {
    const old = novemberPlan();
    const { ctx, cards } = decCtx();
    const out = await v2Tool("upsert_meal_slots").run(
      { slots: [...week("2026-12-10", "Neu"), { date: null, title: "Reserve-Pasta" }] },
      ctx,
    );
    expect(out.result).not.toHaveProperty("error");
    const plan = getActiveMealPlan(db, "2026-12-10")!;
    expect(plan.id).not.toBe(old.id);
    expect(statusOf(old.id)).toBe("archived");
    expect(plan.slots.filter((slot) => slot.date !== null)).toHaveLength(7);
    expect(plan.slots.filter((slot) => slot.date === null).map((slot) => slot.title)).toEqual(["Reserve-Pasta"]);
    expect(plan.title).toBe("10.–16. Dezember");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.type === "menu" && cards[0]!.menu.title).toBe("10.–16. Dezember");
  });

  it("upsert_meal_slots with replacePlan archives a still-running plan and starts a clean one", async () => {
    const running = createMealPlan(db, "deniz", {
      title: "8.–14. Dezember",
      startDate: "2026-12-08",
      endDate: "2026-12-14",
      slots: week("2026-12-08", "Jetzt"),
    });
    const { ctx } = decCtx();
    const out = await v2Tool("upsert_meal_slots").run(
      { replacePlan: true, subtitle: "7 Abendessen", slots: [...week("2026-12-11", "Neu"), { date: null, title: "Reserve" }] },
      ctx,
    );
    const result = out.result as Record<string, unknown>;
    expect(result.replacedPlan).toBe(true);
    expect(statusOf(running.id)).toBe("archived");
    const plan = getActiveMealPlan(db, "2026-12-11")!;
    expect(plan.id).toBe(result.planId);
    expect(plan.slots).toHaveLength(8);
    expect(plan.slots.some((slot) => slot.title.startsWith("Jetzt"))).toBe(false);
    expect(plan.title).toBe("11.–17. Dezember");
    expect(plan.subtitle).toBe("7 Abendessen");
    expect(db.prepare("SELECT COUNT(*) AS n FROM meal_plans WHERE status = 'active'").get()).toEqual({ n: 1 });

    await v2Tool("upsert_meal_slots").run({ replacePlan: true, title: "Festtagswoche", slots: week("2026-12-20", "Fest") }, ctx);
    expect(getActiveMealPlan(db, "2026-12-20")!.title).toBe("Festtagswoche");
  });

  it("delete_meal_slot with beforeDate removes the old week in one call and emits a single menu card", async () => {
    const merged = novemberPlan();
    upsertMealSlots(db, merged.id, "deniz", week("2026-12-10", "Neu"));
    const { ctx, cards } = decCtx();

    const out = await v2Tool("delete_meal_slot").run({ beforeDate: "2026-12-10" }, ctx);

    const result = out.result as { deletedCount: number; plan: { title: string; startDate: string; endDate: string; pinned: unknown[] } };
    expect(result.deletedCount).toBe(7);
    expect(result.plan).toMatchObject({ title: "10.–16. Dezember", startDate: "2026-12-10", endDate: "2026-12-16" });
    expect(result.plan.pinned).toHaveLength(7);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.type === "menu" && cards[0]!.menu.days.length).toBe(7);
  });

  it("delete_meal_slot accepts dates[] and slotIds[] and rejects bad dates", async () => {
    const plan = createMealPlan(db, "deniz", { title: "10.–16. Dezember", startDate: "2026-12-10", endDate: "2026-12-16", slots: week("2026-12-10", "Neu") });
    const { ctx, cards } = decCtx();
    const third = plan.slots.find((slot) => slot.date === "2026-12-12")!;

    const byDates = await v2Tool("delete_meal_slot").run({ dates: ["2026-12-15", "2026-12-16"], slotIds: [third.id] }, ctx);
    expect((byDates.result as { deletedCount: number }).deletedCount).toBe(3);
    expect(getActiveMealPlan(db, "2026-12-10")!.title).toBe("10.–14. Dezember");
    expect(cards).toHaveLength(1);

    const bad = await v2Tool("delete_meal_slot").run({ dates: ["15.12."] }, ctx);
    expect(bad.result).toHaveProperty("error");
  });

  it("coalesces repeated cards for the same menu within one turn into one saved card and one karte step", () => {
    const events: { event: string; data: unknown }[] = [];
    const run = new Run((event, data) => events.push({ event, data }), () => DEC_10);
    const menu = (title: string, days: number, id = "reyhan-plan-p1"): Card => ({
      type: "menu",
      menu: {
        id,
        title,
        subtitle: "",
        days: Array.from({ length: days }, (_, i) => ({
          date: addDays("2026-11-25", i),
          weekday: "Mo",
          dish: `Essen ${i}`,
          time: null,
          tags: [],
          note: null,
        })),
        createdBy: "deniz",
        createdAt: DEC_10.toISOString(),
        updatedAt: DEC_10.toISOString(),
      },
    });

    for (let left = 13; left >= 7; left--) run.emitCard(menu(left === 7 ? "10.–16. Dezember" : "25. November – 16. Dezember", left));
    run.emitCard({ type: "shopping", list: { id: "l1", title: "Einkauf", items: [], approvedBy: null, createdAt: "", updatedAt: "" } });

    expect(run.cards).toHaveLength(2);
    const saved = run.cards[0]!;
    expect(saved.type === "menu" && saved.menu.days.length).toBe(7);
    expect(events.filter((e) => e.event === "card")).toHaveLength(8);
    const karten = run.steps.filter((step: RunStep) => step.kind === "karte");
    expect(karten).toHaveLength(2);
    expect(karten[0]!.detail).toBe("10.–16. Dezember");

    run.emitCard(menu("Andere Woche", 1, "reyhan-plan-p2"));
    expect(run.cards).toHaveLength(3);
  });

  it("tells Reyhan to replace plans for a new week and batch deletes", () => {
    const prompt = systemPrompt("reyhan", person(), DEC_10, "Mahlzeiten", "");
    expect(prompt).toContain("replacePlan: true");
    expect(prompt).toContain("beforeDate");
  });
});
