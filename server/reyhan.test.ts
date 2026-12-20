import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import type { DishIngredient, MealPlan, Person } from "../shared/types";
import { getPerson, openDb, type Db } from "./db";
import {
  addFoodPref,
  addIngredientsToShopping,
  applyShoppingReconcile,
  createMealPlan,
  createOrUpdateDish,
  deleteDish,
  deleteFoodPref,
  deleteMealSlot,
  deleteMealSlots,
  ensureActiveMealPlan,
  germanDateRangeTitle,
  getActiveMealPlan,
  getDish,
  isPlanExpired,
  listDishes,
  listFoodPrefs,
  logActualMeal,
  migrateReyhan,
  moveMealSlot,
  previewShoppingReconcile,
  rateDish,
  registerReyhan,
  replaceMealPlan,
  seedDishesFromHistory,
  swapMealSlots,
  undoLastPlanEvent,
  updateDish,
  upsertMealSlots,
} from "./features/reyhan";
import type { AppEnv } from "./features/types";
import { berlinDate } from "./slot";

let db: Db;

beforeEach(() => {
  db = openDb(":memory:");
  migrateReyhan(db);
});

function today(): string {
  return berlinDate(new Date().toISOString());
}

function addDays(date: string, days: number): string {
  const [y, mo, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y!, mo! - 1, d! + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

function ingredient(
  name: string,
  quantity: number | null,
  unit: string | null,
  category = "Vorrat",
  display: string | null = null,
): Omit<DishIngredient, "position"> {
  return { name, quantity, unit, display, category };
}

function slotByTitle(plan: MealPlan, title: string) {
  const slot = plan.slots.find((s) => s.title === title);
  expect(slot, `slot ${title}`).toBeTruthy();
  return slot!;
}

function makePlan(): MealPlan {
  const start = today();
  return createMealPlan(db, "deniz", {
    title: "Testwoche",
    subtitle: "3 Essen",
    startDate: start,
    endDate: addDays(start, 6),
    slots: [
      { date: start, title: "Linsensuppe", time: "18:30" },
      { date: addDays(start, 1), title: "Ofengemüse", time: "18:30" },
      { date: null, title: "Pasta Reserve" },
    ],
  });
}

function insertMenuRow(days: unknown, id = "legacy-menu"): void {
  db.prepare(
    "INSERT INTO menus (id, title, subtitle, days, createdBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(id, "Alte Woche", "aus menus", JSON.stringify(days), "deniz", "2026-11-01T10:00:00.000Z", "2026-11-01T10:00:00.000Z");
}

describe("migration and legacy backfill", () => {
  it("backfills the latest menus row once without mutating menus", () => {
    db.prepare("DELETE FROM meal_plans").run();
    const start = today();
    insertMenuRow([
      { date: start, weekday: "Mo", dish: "Bamia", time: "18:00", tags: ["heute", "kochtag"], note: "ohne Schärfe" },
      { date: addDays(start, 1), weekday: "Di", dish: "Suppe", time: null, tags: [], note: null },
    ]);

    migrateReyhan(db);
    migrateReyhan(db);

    const planCount = db.prepare("SELECT COUNT(*) AS n FROM meal_plans").get() as { n: number };
    expect(planCount.n).toBe(1);
    const plan = getActiveMealPlan(db, start)!;
    expect(plan.title).toBe("Alte Woche");
    expect(plan.slots).toHaveLength(2);
    expect(slotByTitle(plan, "Bamia").tags).toEqual(["kochtag"]);
    expect(slotByTitle(plan, "Bamia").note).toBe("ohne Schärfe");
    expect(slotByTitle(plan, "Suppe").date).toBe(addDays(start, 1));

    const legacy = db.prepare("SELECT days FROM menus WHERE id = 'legacy-menu'").get() as { days: string };
    expect(legacy.days).toContain("heute");
  });
});

describe("living meal plan", () => {
  it("archives overlapping active plans but keeps non-overlapping future plans active", () => {
    const start = today();
    const first = makePlan();
    const overlapping = createMealPlan(db, "deniz", {
      title: "Überlappend",
      startDate: addDays(start, 2),
      endDate: addDays(start, 8),
      slots: [],
    });
    expect(db.prepare("SELECT status FROM meal_plans WHERE id = ?").get(first.id)).toEqual({ status: "archived" });

    const future = createMealPlan(db, "deniz", {
      title: "Später",
      startDate: addDays(start, 20),
      endDate: addDays(start, 21),
      slots: [],
    });
    expect(db.prepare("SELECT status FROM meal_plans WHERE id = ?").get(overlapping.id)).toEqual({ status: "active" });
    expect(db.prepare("SELECT status FROM meal_plans WHERE id = ?").get(future.id)).toEqual({ status: "active" });
  });

  it("represents pinned and pool slots with derived fields", () => {
    const dish = createOrUpdateDish(db, "deniz", {
      name: "Linsensuppe",
      favorite: true,
      ingredients: [ingredient("Linsen", 250, "g")],
      steps: [
        {
          id: "s1",
          order: 1,
          track: "Topf",
          title: "Kochen",
          instruction: "Alles weich kochen.",
          parallelHint: null,
          ingredients: ["Linsen"],
          timerSeconds: 1200,
          timerLabel: "Suppe",
          startMinute: 0,
          durationMinute: 20,
        },
      ],
    });
    const plan = makePlan();
    upsertMealSlots(db, plan.id, "deniz", [
      { date: today(), slot: "abend", title: "Linsensuppe", dishId: dish.id, replace: true },
    ]);

    const fresh = getActiveMealPlan(db, today())!;
    const pinned = slotByTitle(fresh, "Linsensuppe");
    const pool = slotByTitle(fresh, "Pasta Reserve");
    expect(pinned.date).toBe(today());
    expect(pinned.weekday).toMatch(/^(Mo|Di|Mi|Do|Fr|Sa|So)$/);
    expect(pinned.dishFavorite).toBe(true);
    expect(pinned.hasRecipeSteps).toBe(true);
    expect(pinned.ingredients.map((i) => i.name)).toEqual(["Linsen"]);
    expect(pool.date).toBeNull();
    expect(pool.weekday).toBeNull();
  });

  it("moves, swaps and replaces slots without losing displaced dishes", () => {
    const plan = makePlan();
    const soup = slotByTitle(plan, "Linsensuppe");
    const vegetables = slotByTitle(plan, "Ofengemüse");
    const reserve = slotByTitle(plan, "Pasta Reserve");
    const tomorrow = addDays(today(), 1);

    expect(() => moveMealSlot(db, plan.id, soup.id, "deniz", { date: tomorrow })).toThrowError(/schon ein Essen/);

    const swapped = moveMealSlot(db, plan.id, soup.id, "deniz", { date: tomorrow, mode: "swap" });
    expect(slotByTitle(swapped, "Linsensuppe").date).toBe(tomorrow);
    expect(slotByTitle(swapped, "Ofengemüse").date).toBe(today());

    const direct = swapMealSlots(db, plan.id, soup.id, vegetables.id, "deniz");
    expect(slotByTitle(direct, "Linsensuppe").date).toBe(today());
    expect(slotByTitle(direct, "Ofengemüse").date).toBe(tomorrow);

    const replaced = moveMealSlot(db, plan.id, reserve.id, "deniz", { date: tomorrow, mode: "replace" });
    expect(slotByTitle(replaced, "Pasta Reserve").date).toBe(tomorrow);
    expect(slotByTitle(replaced, "Ofengemüse").date).toBeNull();
    expect(slotByTitle(replaced, "Ofengemüse").movedFromDate).toBe(tomorrow);
    expect(replaced.slots).toHaveLength(3);
    expect(replaced.slots.map((s) => s.title).sort()).toEqual(["Linsensuppe", "Ofengemüse", "Pasta Reserve"].sort());
  });

  it("moves pool items to a date, parks them again, and undoes the last mutation", () => {
    const plan = makePlan();
    const reserve = slotByTitle(plan, "Pasta Reserve");
    const target = addDays(today(), 2);

    const moved = moveMealSlot(db, plan.id, reserve.id, "deniz", { date: target });
    expect(slotByTitle(moved, "Pasta Reserve").date).toBe(target);
    expect(moved.canUndo).toBe(true);

    const undone = undoLastPlanEvent(db, plan.id, "deniz");
    expect(slotByTitle(undone, "Pasta Reserve").date).toBeNull();
    expect(undone.canUndo).toBe(false);

    const movedToPool = moveMealSlot(db, plan.id, slotByTitle(plan, "Linsensuppe").id, "deniz", { date: null });
    expect(slotByTitle(movedToPool, "Linsensuppe").date).toBeNull();
    expect(slotByTitle(movedToPool, "Linsensuppe").movedFromDate).toBe(today());
  });

  it("deletes a slot transactionally and undo restores it", () => {
    const plan = makePlan();
    const reserve = slotByTitle(plan, "Pasta Reserve");
    const afterDelete = deleteMealSlot(db, plan.id, reserve.id, "deniz");
    expect(afterDelete.slots).toHaveLength(2);
    const restored = undoLastPlanEvent(db, plan.id, "deniz");
    expect(restored.slots).toHaveLength(3);
    expect(slotByTitle(restored, "Pasta Reserve").id).toBe(reserve.id);
  });
});

describe("logActualMeal", () => {
  it("marks cooked, updates dish memory, inserts leftovers and optionally logs to Nar atomically", () => {
    const dish = createOrUpdateDish(db, "deniz", {
      name: "Linsensuppe",
      ingredients: [ingredient("Linsen", 250, "g")],
    });
    const start = today();
    const plan = createMealPlan(db, "deniz", {
      title: "Kochwoche",
      startDate: start,
      endDate: addDays(start, 6),
      slots: [
        { date: start, title: "Linsensuppe", dishId: dish.id, time: "18:30" },
        { date: addDays(start, 1), title: "Ofengemüse" },
      ],
    });
    const soup = slotByTitle(plan, "Linsensuppe");

    const result = logActualMeal(db, plan.id, soup.id, "mama", {
      status: "cooked",
      hasLeftovers: true,
      logToNar: true,
    });

    expect(result.narMealId).toBeTruthy();
    expect(slotByTitle(result.plan, "Linsensuppe").status).toBe("cooked");
    expect(slotByTitle(result.plan, "Linsensuppe").actuals[0]?.mealId).toBe(result.narMealId);
    expect(slotByTitle(result.plan, "Reste: Linsensuppe").date).toBe(addDays(start, 1));
    expect(slotByTitle(result.plan, "Ofengemüse").date).toBe(addDays(start, 2));
    expect(result.shoppingDiff).toBeTruthy();
    expect(getDish(db, dish.id)?.timesCooked).toBe(1);
    const nar = db.prepare("SELECT what, personId FROM meals WHERE id = ?").get(result.narMealId) as
      | { what: string; personId: string }
      | undefined;
    expect(nar).toEqual({ what: "Linsensuppe", personId: "mama" });
  });

  it("bumps an improvised planned dish to tomorrow without losing tomorrow's dish", () => {
    const plan = makePlan();
    const soup = slotByTitle(plan, "Linsensuppe");
    const result = logActualMeal(db, plan.id, soup.id, "deniz", {
      status: "improvised",
      actualText: "Pizza vom Blech",
      bumpMode: "tomorrow",
      logToNar: true,
    });

    const original = result.plan.slots.find((s) => s.id === soup.id)!;
    expect(original.status).toBe("improvised");
    expect(original.actualText).toBe("Pizza vom Blech");
    const clones = result.plan.slots.filter((s) => s.title === "Linsensuppe" && s.status === "planned");
    expect(clones).toHaveLength(1);
    expect(clones[0]!.date).toBe(addDays(today(), 1));
    expect(slotByTitle(result.plan, "Ofengemüse").date).toBe(addDays(today(), 2));
    const nar = db.prepare("SELECT what FROM meals WHERE id = ?").get(result.narMealId) as { what: string } | undefined;
    expect(nar?.what).toBe("Pizza vom Blech");
  });

  it("rolls the whole reality mutation back when the bump request is invalid", () => {
    const plan = makePlan();
    const soup = slotByTitle(plan, "Linsensuppe");
    expect(() =>
      logActualMeal(db, plan.id, soup.id, "deniz", {
        status: "improvised",
        actualText: "Pizza",
        bumpMode: "date",
        bumpDate: "not-a-date",
        logToNar: true,
      }),
    ).toThrowError(/Verschiebedatum/);
    const fresh = getActiveMealPlan(db, today())!;
    expect(slotByTitle(fresh, "Linsensuppe").status).toBe("planned");
    expect(slotByTitle(fresh, "Linsensuppe").actuals).toHaveLength(0);
    expect(fresh.canUndo).toBe(false);
    expect(db.prepare("SELECT COUNT(*) AS n FROM meals").get() as { n: number }).toEqual({ n: 0 });
  });

  it("can park the untouched dish in the pool or drop it", () => {
    const plan = makePlan();
    const soup = slotByTitle(plan, "Linsensuppe");
    const pooled = logActualMeal(db, plan.id, soup.id, "deniz", {
      status: "ate_out",
      actualText: "Döner",
      bumpMode: "pool",
    });
    const clone = pooled.plan.slots.find((s) => s.title === "Linsensuppe" && s.status === "planned")!;
    expect(clone.date).toBeNull();
    expect(clone.movedFromDate).toBe(today());

    const plan2 = makePlan();
    const pooledReserve = slotByTitle(plan2, "Pasta Reserve");
    const keptInPool = logActualMeal(db, plan2.id, pooledReserve.id, "deniz", {
      status: "skipped",
      actualText: "nichts",
      bumpMode: "pool",
    });
    expect(keptInPool.plan.slots.filter((s) => s.title === "Pasta Reserve" && s.status === "planned" && s.date === null)).toHaveLength(1);

    const plan3 = makePlan();
    const reserve = slotByTitle(plan3, "Pasta Reserve");
    const dropped = logActualMeal(db, plan3.id, reserve.id, "deniz", {
      status: "skipped",
      actualText: "nichts",
      bumpMode: "drop",
    });
    expect(dropped.plan.slots.filter((s) => s.title === "Pasta Reserve" && s.status === "planned")).toHaveLength(0);
  });
});

describe("dish memory", () => {
  it("creates, deduplicates, updates, rates and softly deletes dishes", () => {
    const dish = createOrUpdateDish(db, "deniz", {
      name: "  Köfte  ",
      description: "Aus dem Ofen",
      tags: ["schnell"],
      effort: "quick",
      ingredients: [ingredient("Hackfleisch", 500, "g", "Fleisch & Fisch")],
    });
    expect(dish.name).toBe("Köfte");
    expect(dish.ingredients[0]?.position).toBe(0);

    const deduped = createOrUpdateDish(db, "mama", {
      name: "köfte",
      favorite: true,
      ingredients: [ingredient("Kartoffeln", 800, "g", "Gemüse")],
    });
    expect(deduped.id).toBe(dish.id);
    expect(deduped.favorite).toBe(true);
    expect(deduped.ingredients.map((i) => i.name)).toEqual(["Kartoffeln"]);
    expect(listDishes(db)).toHaveLength(1);
    expect(listDishes(db, { q: "KÖFTE" })).toHaveLength(1);
    expect(listDishes(db, { favorite: true })).toHaveLength(1);

    const updated = updateDish(db, dish.id, { notes: "Mit Joghurt", effort: "normal" })!;
    expect(updated.notes).toBe("Mit Joghurt");
    expect(updated.effort).toBe("normal");

    const rated = rateDish(db, dish.id, "mama", 5, "sehr gut")!;
    expect(rated.ratings).toHaveLength(1);
    const rerated = rateDish(db, dish.id, "mama", 4)!;
    expect(rerated.ratings).toHaveLength(1);
    expect(rerated.ratings[0]?.rating).toBe(4);

    expect(deleteDish(db, dish.id)).toBe(true);
    expect(getDish(db, dish.id)).toBeNull();
    expect(deleteDish(db, dish.id)).toBe(false);
  });

  it("seeds missing dishes from menus and repeated Nar dinners without overwriting", () => {
    insertMenuRow([{ date: today(), weekday: "Mo", dish: "Bamia", time: null, tags: [], note: null }], "seed-menu");
    const insertMeal = db.prepare(
      `INSERT INTO meals (id, personId, raw, what, items, eatenAt, slot, timeSource, kcal, via, createdAt, updatedAt, deletedAt)
       VALUES (?, 'mama', ?, ?, '[]', ?, 'abend', 'now', NULL, 'text', ?, ?, NULL)`,
    );
    insertMeal.run("m1", "Makkaroni", "Makkaroni", "2026-11-20T18:00:00+01:00", "2026-11-20T18:00:00.000Z", "2026-11-20T18:00:00.000Z");
    insertMeal.run("m2", "Makkaroni", "Makkaroni", "2026-11-21T18:00:00+01:00", "2026-11-21T18:00:00.000Z", "2026-11-21T18:00:00.000Z");
    insertMeal.run("m3", "Apfel", "Apfel", "2026-11-21T10:00:00+01:00", "2026-11-21T10:00:00.000Z", "2026-11-21T10:00:00.000Z");

    expect(seedDishesFromHistory(db, "deniz")).toBe(2);
    expect(listDishes(db).map((d) => d.name).sort()).toEqual(["Bamia", "Makkaroni"]);
    expect(seedDishesFromHistory(db, "deniz")).toBe(0);
  });
});

describe("household food prefs", () => {
  it("adds, deduplicates, lists and deletes prefs", () => {
    const pref = addFoodPref(db, "deniz", { personId: "mama", kind: "veto", text: "Nicht scharf" });
    const duplicate = addFoodPref(db, "deniz", { personId: "mama", kind: "veto", text: "nicht   scharf" });
    expect(duplicate.id).toBe(pref.id);
    addFoodPref(db, "deniz", { kind: "rule", text: "Mo-Do maximal 35 Minuten" });
    expect(listFoodPrefs(db)).toHaveLength(2);
    expect(deleteFoodPref(db, pref.id)).toBe(true);
    expect(listFoodPrefs(db)).toHaveLength(1);
    expect(deleteFoodPref(db, pref.id)).toBe(false);
  });
});

describe("shopping provenance and reconciliation", () => {
  it("aggregates plan ingredients, applies provenance, and never removes checked or manual items", () => {
    const dish = createOrUpdateDish(db, "deniz", {
      name: "Linsensuppe",
      ingredients: [ingredient("Linsen", 250, "g"), ingredient("Öl", 2, "EL")],
    });
    const start = today();
    const plan = createMealPlan(db, "deniz", {
      title: "Einkaufswoche",
      startDate: start,
      endDate: addDays(start, 6),
      slots: [
        { date: start, title: "Linsensuppe", dishId: dish.id },
        { date: null, title: "Poolgemüse", ingredients: [ingredient("Kartoffeln", 1, "kg", "Gemüse")] },
      ],
    });

    const before = previewShoppingReconcile(db, plan.id);
    expect(before.add.map((a) => a.name).sort()).toEqual(["Kartoffeln", "Linsen", "Öl"].sort());

    const applied = applyShoppingReconcile(db, plan.id, "deniz");
    expect(applied.list.items).toHaveLength(3);
    const lentils = applied.list.items.find((i) => i.name === "Linsen")!;
    expect(lentils.qty).toBe("250 g");
    expect(lentils.origin).toBe("plan");
    expect(lentils.sourceLabel).toBeTruthy();
    const sourceCount = db.prepare("SELECT COUNT(*) AS n FROM shopping_item_sources").get() as { n: number };
    expect(sourceCount.n).toBe(3);

    db.prepare("UPDATE shopping_items SET checked = 1 WHERE id = ?").run(lentils.id);
    db.prepare(
      `INSERT INTO shopping_items (id, listId, name, qty, category, checked, addedBy, createdAt, origin, normalizedName, sourceLabel)
       VALUES ('manual-1', ?, 'Brot', NULL, 'Vorrat', 0, 'deniz', ?, 'manual', 'brot', NULL)`,
    ).run(applied.list.id, new Date().toISOString());

    for (const slot of [...plan.slots]) {
      deleteMealSlot(db, plan.id, slot.id, "deniz");
    }
    const diff = previewShoppingReconcile(db, plan.id, { listId: applied.list.id });
    expect(diff.remove.map((r) => r.name)).not.toContain("Linsen");
    expect(diff.remove.map((r) => r.name)).not.toContain("Brot");
    expect(diff.keep.find((k) => k.name === "Linsen")?.reason).toBe("schon abgehakt");
    expect(diff.keep.find((k) => k.name === "Brot")?.reason).toBe("manuell hinzugefügt");
    expect(diff.remove.map((r) => r.name).sort()).toEqual(["Kartoffeln", "Öl"].sort());
  });

  it("reports unresolved past planned slots and supports add_only apply", () => {
    const start = today();
    const yesterday = addDays(start, -1);
    const plan = createMealPlan(db, "deniz", {
      title: "Vergangenheit",
      startDate: yesterday,
      endDate: addDays(start, 5),
      slots: [
        { date: yesterday, title: "Von gestern", ingredients: [ingredient("Reis", 200, "g")] },
        { date: start, title: "Von heute", ingredients: [ingredient("Reis", 200, "g")] },
      ],
    });
    const diff = previewShoppingReconcile(db, plan.id);
    expect(diff.unresolvedPastSlots).toEqual([{ slotId: slotByTitle(plan, "Von gestern").id, date: yesterday, title: "Von gestern" }]);
    expect(diff.add).toHaveLength(1);
    expect(diff.add[0]?.qty).toBe("200 g");

    const applied = applyShoppingReconcile(db, plan.id, "deniz", { mode: "add_only" });
    expect(applied.list.items).toHaveLength(1);
    expect(applied.list.items[0]?.name).toBe("Reis");
  });

  it("adds recipe ingredients to the current list with provenance", () => {
    const plan = makePlan();
    const soup = slotByTitle(plan, "Linsensuppe");
    const list = addIngredientsToShopping(db, "deniz", [
      { name: "Karotten", qty: "3", category: "Gemüse", dishId: null, slotId: soup.id, sourceLabel: "Mo" },
      { name: "Karotten", qty: "3", category: "Gemüse", dishId: null, slotId: soup.id, sourceLabel: "Mo" },
    ]);
    expect(list.items.filter((i) => i.name === "Karotten")).toHaveLength(1);
    expect(list.items[0]?.origin).toBe("plan");
    const linked = db.prepare("SELECT COUNT(*) AS n FROM shopping_item_sources WHERE slotId = ?").get(soup.id) as { n: number };
    expect(linked.n).toBeGreaterThan(0);
  });
});

describe("REST routes", () => {
  it("serves authenticated Reyhan plan routes", async () => {
    const app = new Hono<AppEnv>();
    const person = getPerson(db, "deniz") as Person;
    app.use("/api/reyhan/*", async (c, next) => {
      c.set("person", person);
      await next();
    });
    registerReyhan(app, { db, llm: null, now: () => new Date("2026-12-06T12:00:00.000Z") });

    const created = await app.request("/api/reyhan/plans", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Route-Woche",
        startDate: today(),
        slots: [{ date: today(), title: "Routensuppe" }],
      }),
    });
    expect(created.status).toBe(201);
    const plan = (await created.json()) as MealPlan;
    expect(plan.slots[0]?.title).toBe("Routensuppe");

    const patched = await app.request(`/api/reyhan/plans/${plan.id}/slots/${plan.slots[0]!.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "ohne Schärfe" }),
    });
    expect(patched.status).toBe(200);
    const patchedPlan = (await patched.json()) as MealPlan;
    expect(patchedPlan.slots[0]?.title).toBe("Routensuppe");
    expect(patchedPlan.slots[0]?.note).toBe("ohne Schärfe");

    const current = await app.request("/api/reyhan/plan/current");
    expect(current.status).toBe(200);
    expect(((await current.json()) as MealPlan).id).toBe(plan.id);
  });
});

describe("expired plans and date ranges", () => {
  const TODAY = "2026-12-10";

  function week(start: string, prefix: string) {
    return Array.from({ length: 7 }, (_, i) => ({ date: addDays(start, i), title: `${prefix} ${i + 1}` }));
  }

  function oldNovemberPlan(): MealPlan {
    return createMealPlan(db, "deniz", {
      title: "25. November – 1. Dezember",
      startDate: "2026-11-25",
      endDate: "2026-12-01",
      slots: week("2026-11-25", "Alt"),
    });
  }

  function planMeta(id: string) {
    return db.prepare("SELECT title, startDate, endDate, status FROM meal_plans WHERE id = ?").get(id) as {
      title: string;
      startDate: string;
      endDate: string | null;
      status: string;
    };
  }

  it("formats German date-range titles", () => {
    expect(germanDateRangeTitle("2026-12-10", "2026-12-16")).toBe("10.–16. Dezember");
    expect(germanDateRangeTitle("2026-11-29", "2026-12-05")).toBe("29. November – 5. Dezember");
    expect(germanDateRangeTitle("2026-12-29", "2027-01-04")).toBe("29. Dezember 2026 – 4. Januar 2027");
    expect(germanDateRangeTitle("2026-03-02", "2026-03-02")).toBe("2. März");
  });

  it("treats a plan as expired only when every pinned day is before today", () => {
    const plan = oldNovemberPlan();
    expect(isPlanExpired(plan, TODAY)).toBe(true);
    expect(isPlanExpired(plan, "2026-12-01")).toBe(false);
    expect(isPlanExpired({ slots: [], endDate: "2026-12-09" }, TODAY)).toBe(true);
    expect(isPlanExpired({ slots: [], endDate: null }, TODAY)).toBe(false);
  });

  it("archives an expired active plan instead of appending a new week to it", () => {
    const old = oldNovemberPlan();
    const fresh = ensureActiveMealPlan(db, "deniz", { today: TODAY });
    expect(fresh.id).not.toBe(old.id);
    expect(planMeta(old.id).status).toBe("archived");

    const plan = upsertMealSlots(db, fresh.id, "deniz", [...week(TODAY, "Neu"), { date: null, title: "Reserve-Pasta" }]);
    expect(plan.slots).toHaveLength(8);
    expect(plan.slots.filter((slot) => slot.date !== null).every((slot) => slot.date! >= TODAY)).toBe(true);
    expect(plan.title).toBe("10.–16. Dezember");
    expect(plan.startDate).toBe("2026-12-10");
    expect(plan.endDate).toBe("2026-12-16");
    expect(getActiveMealPlan(db, TODAY)!.id).toBe(plan.id);
  });

  it("keeps a running plan that still has days ahead", () => {
    const current = createMealPlan(db, "deniz", {
      title: "8.–14. Dezember",
      startDate: "2026-12-08",
      endDate: "2026-12-14",
      slots: week("2026-12-08", "Jetzt"),
    });
    expect(ensureActiveMealPlan(db, "deniz", { today: TODAY }).id).toBe(current.id);
  });

  it("deleteMealSlots with beforeDate removes a whole old week in one undoable step and re-syncs range and title", () => {
    const merged = oldNovemberPlan();
    upsertMealSlots(db, merged.id, "deniz", week(TODAY, "Neu"));
    expect(planMeta(merged.id).title).toBe("25. November – 16. Dezember");
    const eventsBefore = (db.prepare("SELECT COUNT(*) AS n FROM meal_plan_events WHERE planId = ?").get(merged.id) as { n: number }).n;

    const { plan, deletedCount, deletedTitles } = deleteMealSlots(db, merged.id, "deniz", { beforeDate: TODAY });

    expect(deletedCount).toBe(7);
    expect(deletedTitles).toEqual(week("2026-11-25", "Alt").map((slot) => slot.title));
    expect(plan.slots).toHaveLength(7);
    expect(plan.title).toBe("10.–16. Dezember");
    expect(plan.startDate).toBe("2026-12-10");
    expect(plan.endDate).toBe("2026-12-16");
    const eventsAfter = (db.prepare("SELECT COUNT(*) AS n FROM meal_plan_events WHERE planId = ?").get(merged.id) as { n: number }).n;
    expect(eventsAfter).toBe(eventsBefore + 1);
    const legacy = db.prepare("SELECT title, days FROM menus WHERE id = ?").get(`reyhan-plan-${merged.id}`) as { title: string; days: string };
    expect(legacy.title).toBe("10.–16. Dezember");
    expect(JSON.parse(legacy.days)).toHaveLength(7);

    const undone = undoLastPlanEvent(db, merged.id, "deniz");
    expect(undone.slots).toHaveLength(14);
    expect(undone.title).toBe("25. November – 16. Dezember");
  });

  it("deleteMealSlots by dates removes every meal on those days and rejects an empty filter", () => {
    const plan = oldNovemberPlan();
    upsertMealSlots(db, plan.id, "deniz", [{ date: "2026-11-25", slot: "mittag", title: "Mittag 1" }]);
    const { plan: after, deletedCount } = deleteMealSlots(db, plan.id, "deniz", { dates: ["2026-11-25", "2026-11-26"] });
    expect(deletedCount).toBe(3);
    expect(after.title).toBe("27. November – 1. Dezember");
    expect(() => deleteMealSlots(db, plan.id, "deniz", {})).toThrow();
    expect(() => deleteMealSlots(db, plan.id, "deniz", { dates: ["2026-01-01"] })).toThrow();
  });

  it("leaves a custom plan title alone while the range follows the pinned days", () => {
    const plan = createMealPlan(db, "deniz", {
      title: "Omas Besuch",
      startDate: TODAY,
      endDate: addDays(TODAY, 6),
      slots: [{ date: TODAY, title: "Bamia" }],
    });
    const after = upsertMealSlots(db, plan.id, "deniz", [{ date: addDays(TODAY, 2), title: "Suppe" }]);
    expect(after.title).toBe("Omas Besuch");
    expect(after.endDate).toBe(addDays(TODAY, 2));
  });

  it("replaceMealPlan archives every active plan and starts a clean one from the new slots", () => {
    const old = oldNovemberPlan();
    const plan = replaceMealPlan(db, "deniz", { slots: [...week(TODAY, "Neu"), { date: null, title: "Reserve" }], today: TODAY });
    expect(planMeta(old.id).status).toBe("archived");
    expect(plan.slots).toHaveLength(8);
    expect(plan.title).toBe("10.–16. Dezember");
    expect(db.prepare("SELECT COUNT(*) AS n FROM meal_plans WHERE status = 'active'").get()).toEqual({ n: 1 });
  });

  it("backfills a legacy menu whose days are all past as archived", () => {
    db.prepare("DELETE FROM meal_plans").run();
    insertMenuRow(week("2026-11-25", "Alt").map((slot) => ({ date: slot.date, dish: slot.title })));
    migrateReyhan(db, TODAY);
    const rows = db.prepare("SELECT status FROM meal_plans").all() as { status: string }[];
    expect(rows).toEqual([{ status: "archived" }]);
    expect(getActiveMealPlan(db, TODAY)).toBeNull();
  });

  it("repairs an active plan whose stored range and title drifted from its pinned days, idempotently", () => {
    const plan = oldNovemberPlan();
    // The live bug: the old week's slots were deleted one by one, leaving only the new week under the old metadata.
    const slots = db.prepare("SELECT id FROM meal_slots WHERE planId = ? ORDER BY date").all(plan.id) as { id: string }[];
    slots.forEach((slot, i) => db.prepare("UPDATE meal_slots SET date = ? WHERE id = ?").run(addDays(TODAY, i), slot.id));
    expect(planMeta(plan.id)).toMatchObject({ title: "25. November – 1. Dezember", startDate: "2026-11-25" });

    migrateReyhan(db, TODAY);
    expect(planMeta(plan.id)).toEqual({ title: "10.–16. Dezember", startDate: "2026-12-10", endDate: "2026-12-16", status: "active" });
    const legacy = db.prepare("SELECT title FROM menus WHERE id = ?").get(`reyhan-plan-${plan.id}`) as { title: string };
    expect(legacy.title).toBe("10.–16. Dezember");

    const updatedAt = (db.prepare("SELECT updatedAt FROM meal_plans WHERE id = ?").get(plan.id) as { updatedAt: string }).updatedAt;
    migrateReyhan(db, TODAY);
    expect((db.prepare("SELECT updatedAt FROM meal_plans WHERE id = ?").get(plan.id) as { updatedAt: string }).updatedAt).toBe(updatedAt);
  });
});
