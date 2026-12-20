import type {
  Card,
  CreateDishRequest,
  Dish,
  DishEffort,
  DishIngredient,
  DishSource,
  FoodPrefKind,
  LogActualMealRequest,
  MealPlan,
  MealPlanSlot,
  MealPlanSlotKind,
  MealSlotStatus,
  PersonId,
  ShoppingReconcileDiff,
} from "../../shared/types";
import { berlinDate } from "../slot";
import { getMenu } from "./household-tools";
import {
  addFoodPref,
  applyShoppingReconcile,
  createOrUpdateDish,
  deleteFoodPref,
  deleteMealSlot,
  deleteMealSlots,
  ensureActiveMealPlan,
  getActiveMealPlan,
  listDishes,
  listFoodPrefs,
  logActualMeal,
  moveMealSlot,
  previewShoppingReconcile,
  replaceMealPlan,
  swapMealSlots,
  syncPlanToLegacyMenu,
  updateMealSlot,
  upsertMealSlots,
  type MealSlotInput,
} from "./reyhan";
import type { BotTool, ToolContext, ToolResult } from "./types";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLOT_KINDS = new Set<MealPlanSlotKind>(["fruehstueck", "mittag", "abend", "snack"]);
const SLOT_STATUSES = new Set<MealSlotStatus>(["planned", "cooked", "improvised", "skipped", "ate_out"]);
const BUMP_MODES = new Set(["none", "tomorrow", "date", "pool", "drop"]);
const EFFORTS = new Set<DishEffort>(["quick", "normal", "weekend"]);
const SOURCES = new Set<DishSource>(["manual", "reyhan", "instagram", "tiktok", "url", "nar"]);
const PREF_KINDS = new Set<FoodPrefKind>(["veto", "preference", "rule"]);

function ok(result: unknown, summary: string): ToolResult {
  return { result, summary };
}

function fail(message: string): ToolResult {
  return { result: { error: message }, summary: message };
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function nullableStr(value: unknown): string | null {
  const text = str(value);
  return text ? text : null;
}

function validDate(date: string): boolean {
  return DATE_RE.test(date) && !Number.isNaN(Date.parse(`${date}T12:00:00Z`));
}

function hasOwn(args: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(args, key);
}

function strings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim());
}

function ingredients(value: unknown): Omit<DishIngredient, "position">[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value as Omit<DishIngredient, "position">[];
}

function today(ctx: ToolContext): string {
  return berlinDate(ctx.now().toISOString());
}

/** Reads the active plan; `create` also archives a plan that is already over and starts this week's instead. */
function activePlan(ctx: ToolContext, create = false): MealPlan | null {
  const date = today(ctx);
  if (create) return ensureActiveMealPlan(ctx.db, ctx.person.id, { today: date });
  return getActiveMealPlan(ctx.db, date);
}

function compactSlot(slot: MealPlanSlot): Record<string, unknown> {
  return {
    id: slot.id,
    date: slot.date,
    weekday: slot.weekday,
    slot: slot.slot,
    title: slot.title,
    status: slot.status,
    ...(slot.dishId ? { dishId: slot.dishId } : {}),
    ...(slot.time ? { time: slot.time } : {}),
    ...(slot.actualText ? { actualText: slot.actualText } : {}),
    ...(slot.note ? { note: slot.note } : {}),
    ...(slot.tags.length ? { tags: slot.tags } : {}),
    ...(slot.movedFromDate ? { movedFromDate: slot.movedFromDate } : {}),
  };
}

function compactPlan(plan: MealPlan): Record<string, unknown> {
  const pinned = plan.slots.filter((slot) => slot.date !== null).map(compactSlot);
  const pool = plan.slots.filter((slot) => slot.date === null).map(compactSlot);
  return {
    id: plan.id,
    title: plan.title,
    startDate: plan.startDate,
    endDate: plan.endDate,
    revision: plan.revision,
    pinned,
    pool,
  };
}

function compactPrefs(ctx: ToolContext): Record<string, unknown>[] {
  return listFoodPrefs(ctx.db).map((pref) => ({
    id: pref.id,
    personId: pref.personId,
    kind: pref.kind,
    text: pref.text,
  }));
}

function emitPlanCard(ctx: ToolContext, plan: MealPlan): void {
  syncPlanToLegacyMenu(ctx.db, plan);
  const menu = getMenu(ctx.db, `reyhan-plan-${plan.id}`);
  if (menu) ctx.emitCard({ type: "menu", menu });
}

function slotPriority(slot: MealPlanSlot): number {
  if (slot.slot === "abend") return 0;
  if (slot.slot === "mittag") return 1;
  if (slot.slot === "fruehstueck") return 2;
  return 3;
}

function resolveSlot(plan: MealPlan, args: Record<string, unknown>, idKey = "slotId", dateKey = "date"): MealPlanSlot | null {
  const id = str(args[idKey]);
  if (id) return plan.slots.find((slot) => slot.id === id) ?? null;
  const rawDate = args[dateKey];
  const date = rawDate === null ? null : str(rawDate);
  if (date === null) {
    const pool = plan.slots.filter((slot) => slot.date === null).sort((a, b) => slotPriority(a) - slotPriority(b));
    return pool[0] ?? null;
  }
  if (!date || !validDate(date)) return null;
  const matches = plan.slots
    .filter((slot) => slot.date === date)
    .sort((a, b) => slotPriority(a) - slotPriority(b) || a.position - b.position);
  return matches[0] ?? null;
}

async function guard(run: () => Promise<ToolResult> | ToolResult): Promise<ToolResult> {
  try {
    return await run();
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Das Essen konnte nicht gespeichert werden.");
  }
}

function diffCounts(diff: ShoppingReconcileDiff | null): Record<string, number> | null {
  if (!diff) return null;
  return {
    add: diff.add.length,
    update: diff.update.length,
    remove: diff.remove.length,
    keep: diff.keep.length,
    unresolvedPastSlots: diff.unresolvedPastSlots.length,
  };
}

function compactDiffEntries(entries: ShoppingReconcileDiff["add"]): Record<string, unknown>[] {
  return entries.slice(0, 20).map((entry) => ({
    name: entry.name,
    qty: entry.qty,
    ...(entry.oldQty !== undefined ? { oldQty: entry.oldQty } : {}),
    category: entry.category,
    reason: entry.reason,
  }));
}

function compactDiff(diff: ShoppingReconcileDiff): Record<string, unknown> {
  return {
    listId: diff.listId,
    counts: diffCounts(diff),
    add: compactDiffEntries(diff.add),
    update: compactDiffEntries(diff.update),
    remove: compactDiffEntries(diff.remove),
    keep: compactDiffEntries(diff.keep),
    unresolvedPastSlots: diff.unresolvedPastSlots,
    truncated:
      Math.max(0, diff.add.length - 20) +
      Math.max(0, diff.update.length - 20) +
      Math.max(0, diff.remove.length - 20) +
      Math.max(0, diff.keep.length - 20),
  };
}

function compactDish(dish: Dish): Record<string, unknown> {
  return {
    id: dish.id,
    name: dish.name,
    effort: dish.effort,
    prepMinutes: dish.prepMinutes,
    cookMinutes: dish.cookMinutes,
    favorite: dish.favorite,
    timesCooked: dish.timesCooked,
    lastCookedAt: dish.lastCookedAt,
    tags: dish.tags,
    hasSteps: dish.steps.length > 0,
    ingredients: dish.ingredients.map((ingredient) => ({
      name: ingredient.name,
      quantity: ingredient.quantity,
      unit: ingredient.unit,
      display: ingredient.display,
      category: ingredient.category,
    })),
  };
}

function dishCard(dish: Dish): Card {
  return {
    type: "dish",
    title: "Gericht gespeichert",
    dishes: [
      {
        dishId: dish.id,
        name: dish.name,
        effort: dish.effort,
        prepMinutes: dish.prepMinutes,
        cookMinutes: dish.cookMinutes,
        tags: dish.tags,
        saved: true,
        hasSteps: dish.steps.length > 0,
      },
    ],
  };
}

const dateSchema = { description: "YYYY-MM-DD, oder null für den flexiblen Wochenpool" };
const nullableIdSchema = { description: "ID als Text, oder null zum Entfernen" };
const nullableTextSchema = { description: "Text, oder null zum Entfernen" };
const slotSchema = { type: "string", enum: ["fruehstueck", "mittag", "abend", "snack"], description: "Mahlzeit, Standard ist abend" };
const ingredientSchema = {
  type: "array",
  items: {
    type: "object",
    properties: {
      name: { type: "string" },
      quantity: { type: "number" },
      unit: { type: "string" },
      display: { type: "string" },
      category: { type: "string" },
      optional: { type: "boolean" },
    },
    required: ["name"],
  },
};

const getMealPlanTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "get_meal_plan",
      description: "Liest den aktiven lebenden Essensplan mit festen Tagen, flexiblem Pool und den Essensregeln des Haushalts.",
      parameters: { type: "object", properties: {} },
    },
  },
  label: "Essensplan lesen",
  run: async (_args, ctx) =>
    guard(() => {
      const plan = activePlan(ctx);
      if (!plan) return ok({ plan: null, foodPrefs: compactPrefs(ctx) }, "Noch kein aktiver Essensplan");
      return ok({ plan: compactPlan(plan), foodPrefs: compactPrefs(ctx) }, `Essensplan „${plan.title}“ gelesen`);
    }),
};

const upsertMealSlotsTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "upsert_meal_slots",
      description:
        "Fügt mehrere Essen im aktiven Plan hinzu oder aktualisiert sie. date ist YYYY-MM-DD für einen festen Tag oder null für den flexiblen Pool. Mit replacePlan: true wird der bisherige Plan archiviert und aus genau diesen Essen ein neuer Plan angelegt (für einen neuen Wochenplan).",
      parameters: {
        type: "object",
        properties: {
          replacePlan: {
            type: "boolean",
            description: "true für einen ganz neuen Wochenplan: alte Wochen werden archiviert statt ergänzt",
          },
          title: { type: "string", description: "Nur mit replacePlan; Standard ist der Datumsbereich, z. B. 10.–16. Dezember" },
          subtitle: { type: "string", description: "Nur mit replacePlan, z. B. 7 Abendessen · ohne Schärfe" },
          slots: {
            type: "array",
            items: {
              type: "object",
              properties: {
                date: dateSchema,
                slot: slotSchema,
                title: { type: "string" },
                dishId: { type: "string" },
                time: { type: "string" },
                note: { type: "string" },
                tags: { type: "array", items: { type: "string" } },
                ingredients: ingredientSchema,
                replace: { type: "boolean" },
              },
              required: ["date", "title"],
            },
          },
        },
        required: ["slots"],
      },
    },
  },
  label: "Essen im Plan speichern",
  run: async (args, ctx) =>
    guard(() => {
      if (!Array.isArray(args.slots) || !args.slots.length) return fail("slots muss mindestens ein Essen enthalten.");
      const inputs: MealSlotInput[] = [];
      for (const raw of args.slots) {
        if (typeof raw !== "object" || raw === null) return fail("Jeder Planeintrag muss ein Objekt sein.");
        const value = raw as Record<string, unknown>;
        const title = str(value.title);
        if (!title) return fail("Jeder Planeintrag braucht einen Titel.");
        if (!hasOwn(value, "date")) return fail("Jeder Planeintrag braucht date (oder null für den Pool).");
        const date = value.date === null ? null : str(value.date);
        if (date !== null && !validDate(date)) return fail(`Das Datum ${date || "(leer)"} ist ungültig.`);
        const slot = str(value.slot) || "abend";
        if (!SLOT_KINDS.has(slot as MealPlanSlotKind)) return fail("Die Mahlzeit ist ungültig.");
        inputs.push({
          date,
          slot: slot as MealPlanSlotKind,
          title,
          ...(hasOwn(value, "dishId") ? { dishId: nullableStr(value.dishId) } : {}),
          ...(hasOwn(value, "time") ? { time: nullableStr(value.time) } : {}),
          ...(hasOwn(value, "note") ? { note: nullableStr(value.note) } : {}),
          ...(hasOwn(value, "tags") ? { tags: strings(value.tags) ?? [] } : {}),
          ...(hasOwn(value, "ingredients") ? { ingredients: ingredients(value.ingredients) ?? [] } : {}),
          ...(hasOwn(value, "replace") ? { replace: value.replace === true } : {}),
        });
      }
      const replacePlan = args.replacePlan === true;
      const plan = replacePlan
        ? replaceMealPlan(ctx.db, ctx.person.id, {
            title: str(args.title),
            subtitle: str(args.subtitle),
            slots: inputs,
            today: today(ctx),
          })
        : upsertMealSlots(ctx.db, activePlan(ctx, true)!.id, ctx.person.id, inputs);
      emitPlanCard(ctx, plan);
      const pinned = inputs.filter((input) => input.date !== null).length;
      return ok(
        {
          planId: plan.id,
          replacedPlan: replacePlan,
          upserted: inputs.length,
          pinned,
          pool: inputs.length - pinned,
          plan: compactPlan(plan),
        },
        replacePlan ? `Neuer Plan „${plan.title}“ mit ${inputs.length} Essen angelegt` : `${inputs.length} Essen im Plan gespeichert`,
      );
    }),
};

const updateMealSlotTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "update_meal_slot",
      description: "Aktualisiert genau ein Essen per slotId oder date, ohne den Rest der Woche neu zu planen.",
      parameters: {
        type: "object",
        properties: {
          slotId: { type: "string" },
          date: { type: "string", description: "YYYY-MM-DD" },
          title: { type: "string" },
          dishId: nullableIdSchema,
          time: nullableTextSchema,
          note: nullableTextSchema,
          tags: { type: "array", items: { type: "string" } },
          status: { type: "string", enum: ["planned", "cooked", "improvised", "skipped", "ate_out"] },
          actualText: { type: "string" },
        },
      },
    },
  },
  label: "Essen aktualisieren",
  run: async (args, ctx) =>
    guard(() => {
      const plan = activePlan(ctx);
      if (!plan) return fail("Es gibt noch keinen aktiven Essensplan.");
      const slot = resolveSlot(plan, args);
      if (!slot) return fail("Essen nicht gefunden.");
      const patch: Parameters<typeof updateMealSlot>[4] = {};
      if (hasOwn(args, "title")) {
        const title = str(args.title);
        if (!title) return fail("Der Titel darf nicht leer sein.");
        patch.title = title;
      }
      if (hasOwn(args, "dishId")) patch.dishId = nullableStr(args.dishId);
      if (hasOwn(args, "time")) patch.time = nullableStr(args.time);
      if (hasOwn(args, "note")) patch.note = nullableStr(args.note);
      if (hasOwn(args, "tags")) patch.tags = strings(args.tags) ?? [];
      if (hasOwn(args, "actualText")) patch.actualText = nullableStr(args.actualText);
      if (hasOwn(args, "status")) {
        const status = str(args.status) as MealSlotStatus;
        if (!SLOT_STATUSES.has(status)) return fail("Der Status ist ungültig.");
        patch.status = status;
      }
      if (!Object.keys(patch).length) return fail("Bitte mindestens ein Feld zum Ändern angeben.");
      const updated = updateMealSlot(ctx.db, plan.id, slot.id, ctx.person.id, patch);
      emitPlanCard(ctx, updated);
      return ok({ planId: plan.id, slotId: slot.id, plan: compactPlan(updated) }, `„${slot.title}“ aktualisiert`);
    }),
};

const moveMealSlotTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "move_meal_slot",
      description: "Verschiebt ein Essen auf targetDate oder mit null in den Pool. mode ist move, swap oder replace.",
      parameters: {
        type: "object",
        properties: {
          slotId: { type: "string" },
          date: { type: "string", description: "YYYY-MM-DD des zu verschiebenden Essens" },
          targetDate: dateSchema,
          mode: { type: "string", enum: ["move", "swap", "replace"] },
        },
        required: ["targetDate"],
      },
    },
  },
  label: "Essen verschieben",
  run: async (args, ctx) =>
    guard(() => {
      const plan = activePlan(ctx);
      if (!plan) return fail("Es gibt noch keinen aktiven Essensplan.");
      const slot = resolveSlot(plan, args);
      if (!slot) return fail("Essen nicht gefunden.");
      const targetDate = args.targetDate === null ? null : str(args.targetDate);
      if (targetDate !== null && !validDate(targetDate)) return fail("targetDate ist ungültig.");
      const mode = str(args.mode) || "move";
      if (!["move", "swap", "replace"].includes(mode)) return fail("Der Verschiebemodus ist ungültig.");
      const moved = moveMealSlot(ctx.db, plan.id, slot.id, ctx.person.id, { date: targetDate, mode: mode as "move" | "swap" | "replace" });
      emitPlanCard(ctx, moved);
      return ok(
        { planId: plan.id, slotId: slot.id, targetDate, mode, plan: compactPlan(moved) },
        targetDate ? `„${slot.title}“ auf ${targetDate} verschoben` : `„${slot.title}“ in den Pool gelegt`,
      );
    }),
};

const swapMealSlotsTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "swap_meal_slots",
      description: "Tauscht zwei Essen atomar, entweder per slotAId/slotBId oder per dateA/dateB.",
      parameters: {
        type: "object",
        properties: {
          slotAId: { type: "string" },
          slotBId: { type: "string" },
          dateA: { type: "string", description: "YYYY-MM-DD" },
          dateB: { type: "string", description: "YYYY-MM-DD" },
        },
      },
    },
  },
  label: "Essen tauschen",
  run: async (args, ctx) =>
    guard(() => {
      const plan = activePlan(ctx);
      if (!plan) return fail("Es gibt noch keinen aktiven Essensplan.");
      const a = resolveSlot(plan, args, "slotAId", "dateA");
      const b = resolveSlot(plan, args, "slotBId", "dateB");
      if (!a || !b) return fail("Eines der beiden Essen wurde nicht gefunden.");
      const swapped = swapMealSlots(ctx.db, plan.id, a.id, b.id, ctx.person.id);
      emitPlanCard(ctx, swapped);
      return ok({ planId: plan.id, slotAId: a.id, slotBId: b.id, plan: compactPlan(swapped) }, `„${a.title}“ und „${b.title}“ getauscht`);
    }),
};

const deleteMealSlotTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "delete_meal_slot",
      description:
        "Löscht Essen aus dem aktiven Plan in einem einzigen Schritt: ein Essen per slotId oder date, mehrere per slotIds, ganze Tage per dates oder alle festen Tage vor beforeDate (z. B. eine alte Woche). Für mehrere Essen immer einmal mit slotIds, dates oder beforeDate aufrufen, nie mehrmals hintereinander.",
      parameters: {
        type: "object",
        properties: {
          slotId: { type: "string" },
          date: { type: "string", description: "YYYY-MM-DD, löscht das Hauptessen dieses Tages" },
          slotIds: { type: "array", items: { type: "string" } },
          dates: { type: "array", items: { type: "string" }, description: "YYYY-MM-DD, löscht alle Essen dieser Tage" },
          beforeDate: { type: "string", description: "YYYY-MM-DD, löscht alle festen Essen vor diesem Tag" },
        },
      },
    },
  },
  label: "Essen löschen",
  run: async (args, ctx) =>
    guard(() => {
      const plan = activePlan(ctx);
      if (!plan) return fail("Es gibt noch keinen aktiven Essensplan.");
      const slotIds = strings(args.slotIds) ?? [];
      const dates = strings(args.dates) ?? [];
      const beforeDate = str(args.beforeDate);
      const invalid = [...dates, ...(beforeDate ? [beforeDate] : [])].find((date) => !validDate(date));
      if (invalid !== undefined) return fail(`Das Datum ${invalid} ist ungültig.`);
      if (slotIds.length || dates.length || beforeDate) {
        const { plan: updated, deletedCount, deletedTitles } = deleteMealSlots(ctx.db, plan.id, ctx.person.id, {
          slotIds,
          dates,
          ...(beforeDate ? { beforeDate } : {}),
        });
        emitPlanCard(ctx, updated);
        return ok(
          { planId: plan.id, deletedCount, deletedTitles, plan: compactPlan(updated) },
          `${deletedCount} Essen gelöscht`,
        );
      }
      const slot = resolveSlot(plan, args);
      if (!slot) return fail("Essen nicht gefunden.");
      const deleted = deleteMealSlot(ctx.db, plan.id, slot.id, ctx.person.id);
      emitPlanCard(ctx, deleted);
      return ok({ planId: plan.id, deletedSlotId: slot.id, plan: compactPlan(deleted) }, `„${slot.title}“ gelöscht`);
    }),
};

const logActualMealTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "log_actual_meal",
      description:
        "Protokolliert die Realität für ein Essen: cooked, improvised, skipped oder ate_out. Kann das ursprüngliche Gericht verschieben, parken oder fallen lassen und optional in Nar eintragen.",
      parameters: {
        type: "object",
        properties: {
          slotId: { type: "string" },
          date: { type: "string", description: "YYYY-MM-DD" },
          status: { type: "string", enum: ["cooked", "improvised", "skipped", "ate_out"] },
          actualText: { type: "string", description: "Was wirklich gegessen wurde" },
          bumpMode: { type: "string", enum: ["tomorrow", "date", "pool", "drop", "none"] },
          bumpDate: { type: "string", description: "YYYY-MM-DD, nötig bei bumpMode date" },
          logToNar: { type: "boolean" },
          hasLeftovers: { type: "boolean" },
        },
        required: ["status"],
      },
    },
  },
  label: "Wirklich gegessenes eintragen",
  run: async (args, ctx) =>
    guard(() => {
      const plan = activePlan(ctx);
      if (!plan) return fail("Es gibt noch keinen aktiven Essensplan.");
      const slot = resolveSlot(plan, args);
      if (!slot) return fail("Essen nicht gefunden.");
      const status = str(args.status) as LogActualMealRequest["status"];
      if (!["cooked", "improvised", "skipped", "ate_out"].includes(status)) return fail("Der Status ist ungültig.");
      const bumpMode = str(args.bumpMode);
      if (bumpMode && !BUMP_MODES.has(bumpMode)) return fail("Der Verschiebemodus ist ungültig.");
      const bumpDate = str(args.bumpDate);
      if (bumpDate && !validDate(bumpDate)) return fail("bumpDate ist ungültig.");
      const result = logActualMeal(ctx.db, plan.id, slot.id, ctx.person.id, {
        status,
        ...(hasOwn(args, "actualText") ? { actualText: nullableStr(args.actualText) } : {}),
        ...(bumpMode ? { bumpMode: bumpMode as LogActualMealRequest["bumpMode"] } : {}),
        ...(bumpDate ? { bumpDate } : {}),
        ...(hasOwn(args, "logToNar") ? { logToNar: args.logToNar === true } : {}),
        ...(hasOwn(args, "hasLeftovers") ? { hasLeftovers: args.hasLeftovers === true } : {}),
      });
      emitPlanCard(ctx, result.plan);
      const fresh = result.plan.slots.find((item) => item.id === slot.id);
      return ok(
        {
          planId: plan.id,
          slotId: slot.id,
          status,
          actualText: fresh?.actualText ?? null,
          narMealId: result.narMealId,
          shoppingImpact: diffCounts(result.shoppingDiff),
          plan: compactPlan(result.plan),
        },
        `„${slot.title}“ als ${status} eingetragen`,
      );
    }),
};

const searchDishesTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "search_dishes",
      description: "Sucht im Gerichte Gedächtnis nach Name, Tag, Favoriten oder Aufwand.",
      parameters: {
        type: "object",
        properties: {
          q: { type: "string" },
          tag: { type: "string" },
          favorite: { type: "boolean" },
          effort: { type: "string", enum: ["quick", "normal", "weekend"] },
          limit: { type: "number" },
        },
      },
    },
  },
  label: "Gerichte suchen",
  run: async (args, ctx) =>
    guard(() => {
      const effort = str(args.effort) as DishEffort;
      if (effort && !EFFORTS.has(effort)) return fail("Der Aufwand ist ungültig.");
      const dishes = listDishes(ctx.db, {
        ...(str(args.q) ? { q: str(args.q) } : {}),
        ...(str(args.tag) ? { tag: str(args.tag) } : {}),
        ...(hasOwn(args, "favorite") ? { favorite: args.favorite === true } : {}),
        ...(effort ? { effort } : {}),
      });
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.max(1, Math.min(20, Math.floor(args.limit))) : 12;
      const compact = dishes.slice(0, limit).map((dish) => ({
        id: dish.id,
        name: dish.name,
        effort: dish.effort,
        lastCookedAt: dish.lastCookedAt,
        favorite: dish.favorite,
        tags: dish.tags,
        hasSteps: dish.steps.length > 0,
      }));
      return ok({ total: dishes.length, dishes: compact }, `${dishes.length} Gerichte gefunden`);
    }),
};

const saveDishTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "save_dish",
      description: "Speichert oder aktualisiert ein Gericht im Gedächtnis und zeigt eine DishCard.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string" },
          description: { type: "string" },
          ingredients: ingredientSchema,
          tags: { type: "array", items: { type: "string" } },
          effort: { type: "string", enum: ["quick", "normal", "weekend"] },
          prepMinutes: { type: "number" },
          cookMinutes: { type: "number" },
          servings: { type: "number" },
          favorite: { type: "boolean" },
          notes: { type: "string" },
          source: { type: "string", enum: ["manual", "reyhan", "instagram", "tiktok", "url", "nar"] },
          sourceUrl: { type: "string" },
          sourceAuthor: { type: "string" },
        },
        required: ["name"],
      },
    },
  },
  label: "Gericht speichern",
  run: async (args, ctx) =>
    guard(() => {
      const name = str(args.name);
      if (!name) return fail("name fehlt.");
      const effort = str(args.effort) as DishEffort;
      if (effort && !EFFORTS.has(effort)) return fail("Der Aufwand ist ungültig.");
      const source = (str(args.source) || "reyhan") as DishSource;
      if (!SOURCES.has(source)) return fail("Die Quelle ist ungültig.");
      const input: CreateDishRequest = {
        name,
        source,
        ...(hasOwn(args, "description") ? { description: str(args.description) } : {}),
        ...(hasOwn(args, "ingredients") ? { ingredients: ingredients(args.ingredients) ?? [] } : {}),
        ...(hasOwn(args, "tags") ? { tags: strings(args.tags) ?? [] } : {}),
        ...(effort ? { effort } : {}),
        ...(typeof args.prepMinutes === "number" ? { prepMinutes: args.prepMinutes } : {}),
        ...(typeof args.cookMinutes === "number" ? { cookMinutes: args.cookMinutes } : {}),
        ...(typeof args.servings === "number" ? { servings: args.servings } : {}),
        ...(hasOwn(args, "favorite") ? { favorite: args.favorite === true } : {}),
        ...(hasOwn(args, "notes") ? { notes: nullableStr(args.notes) } : {}),
        ...(hasOwn(args, "sourceUrl") ? { sourceUrl: nullableStr(args.sourceUrl) } : {}),
        ...(hasOwn(args, "sourceAuthor") ? { sourceAuthor: nullableStr(args.sourceAuthor) } : {}),
      };
      const dish = createOrUpdateDish(ctx.db, ctx.person.id, input);
      ctx.emitCard(dishCard(dish));
      return ok({ dish: compactDish(dish) }, `Gericht „${dish.name}“ gespeichert`);
    }),
};

function inferFoodPref(ctx: ToolContext, args: Record<string, unknown>): { personId: PersonId | null; kind: FoodPrefKind; text: string } | { error: string } {
  let text = str(args.text);
  if (!text) return { error: "text fehlt." };
  let personId = str(args.personId) || null;
  const people = ctx.db.prepare("SELECT id, name FROM people ORDER BY rowid ASC").all() as { id: string; name: string }[];
  if (!personId) {
    for (const person of people) {
      const prefix = `${person.name}:`;
      if (text.toLocaleLowerCase("de-DE").startsWith(prefix.toLocaleLowerCase("de-DE"))) {
        personId = person.id;
        text = text.slice(prefix.length).trim();
        break;
      }
    }
  }
  if (personId && !people.some((person) => person.id === personId)) return { error: "Person nicht gefunden." };
  if (!text) return { error: "text fehlt." };
  const explicit = str(args.kind) as FoodPrefKind;
  if (explicit) {
    if (!PREF_KINDS.has(explicit)) return { error: "Die Art der Essensregel ist ungültig." };
    return { personId: personId as PersonId | null, kind: explicit, text };
  }
  const lower = text.toLocaleLowerCase("de-DE");
  const kind: FoodPrefKind = personId || /\b(nicht|kein|keine|ohne)\b/.test(lower) ? "veto" : /^(mo|di|mi|do|fr|sa|so)\b|\bmax\.?|immer|nie\b/.test(lower) ? "rule" : "preference";
  return { personId: personId as PersonId | null, kind, text };
}

const saveFoodPrefTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "save_food_pref",
      description: "Speichert eine dauerhafte Essensregel oder einen Vetoeintrag, z. B. „Mama: nicht scharf“.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string" },
          kind: { type: "string", enum: ["veto", "preference", "rule"] },
          personId: { type: "string" },
        },
        required: ["text"],
      },
    },
  },
  label: "Essensregel merken",
  run: async (args, ctx) =>
    guard(() => {
      const parsed = inferFoodPref(ctx, args);
      if ("error" in parsed) return fail(parsed.error);
      const pref = addFoodPref(ctx.db, ctx.person.id, parsed);
      return ok({ pref, foodPrefs: compactPrefs(ctx) }, `Essensregel „${pref.text}“ gespeichert`);
    }),
};

const deleteFoodPrefTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "delete_food_pref",
      description: "Löscht eine gespeicherte Essensregel per id.",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    },
  },
  label: "Essensregel löschen",
  run: async (args, ctx) =>
    guard(() => {
      const id = str(args.id);
      if (!id) return fail("id fehlt.");
      const removed = deleteFoodPref(ctx.db, id);
      if (!removed) return fail("Essensregel nicht gefunden.");
      return ok({ removed: true, id, foodPrefs: compactPrefs(ctx) }, "Essensregel gelöscht");
    }),
};

const reconcileShoppingListTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "reconcile_shopping_list",
      description:
        "Gleicht die Einkaufsliste mit dem aktiven Essensplan ab. mode preview zeigt nur die Wirkung; apply ändert sie; add_only ergänzt nur Fehlendes.",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["preview", "apply", "add_only"] },
          listId: { type: "string" },
          from: { type: "string", description: "YYYY-MM-DD" },
          to: { type: "string", description: "YYYY-MM-DD" },
        },
      },
    },
  },
  label: "Einkaufsliste abgleichen",
  run: async (args, ctx) =>
    guard(() => {
      const plan = activePlan(ctx);
      if (!plan) return fail("Es gibt noch keinen aktiven Essensplan.");
      const mode = str(args.mode) || "preview";
      if (!["preview", "apply", "add_only"].includes(mode)) return fail("Der Abgleichmodus ist ungültig.");
      const from = str(args.from);
      const to = str(args.to);
      if (from && !validDate(from)) return fail("from ist ungültig.");
      if (to && !validDate(to)) return fail("to ist ungültig.");
      const opts = {
        ...(str(args.listId) ? { listId: str(args.listId) } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      };
      if (mode === "preview") {
        const diff = previewShoppingReconcile(ctx.db, plan.id, opts);
        return ok({ mode, planId: plan.id, diff: compactDiff(diff) }, `Einkaufsliste geprüft: ${diff.add.length} neu, ${diff.remove.length} entfernbar`);
      }
      const applied = applyShoppingReconcile(ctx.db, plan.id, ctx.person.id, {
        ...opts,
        mode: mode === "add_only" ? "add_only" : "all",
      });
      ctx.emitCard({ type: "shopping", list: applied.list });
      return ok(
        { mode, planId: plan.id, listId: applied.list.id, diff: compactDiff(applied.diff) },
        `Einkaufsliste abgeglichen: ${applied.diff.add.length} neu, ${applied.diff.remove.length} entfernt`,
      );
    }),
};

export const REYHAN_V2_TOOLS: BotTool[] = [
  getMealPlanTool,
  upsertMealSlotsTool,
  updateMealSlotTool,
  moveMealSlotTool,
  swapMealSlotsTool,
  deleteMealSlotTool,
  logActualMealTool,
  searchDishesTool,
  saveDishTool,
  saveFoodPrefTool,
  deleteFoodPrefTool,
  reconcileShoppingListTool,
];
