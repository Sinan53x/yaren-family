import type { Context, Hono } from "hono";
import { wallToIso } from "../../shared/nar-parse";
import {
  type CreateDishRequest,
  type Dish,
  type DishEffort,
  type DishIngredient,
  type DishRating,
  type DishSource,
  type FoodPref,
  type FoodPrefKind,
  type LogActualMealRequest,
  type LogActualMealResponse,
  type MealPlan,
  type MealPlanSlot,
  type MealPlanSlotKind,
  type MealSlotActual,
  type MealSlotStatus,
  type PersonId,
  type RecipeStep,
  type ShoppingItem,
  type ShoppingList,
  type ShoppingReconcileDiff,
  type UpdateDishRequest,
} from "../../shared/types";
import { randomId, type Db } from "../db";
import { berlinDate } from "../slot";
import { rowToMenu, weekdayShort } from "./household-tools";
import { addColumn, type AppEnv, type FeatureDeps } from "./types";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLOT_KINDS = new Set<MealPlanSlotKind>(["fruehstueck", "mittag", "abend", "snack"]);
const SLOT_STATUSES = new Set<MealSlotStatus>(["planned", "cooked", "improvised", "skipped", "ate_out"]);
const DISH_EFFORTS = new Set<DishEffort>(["quick", "normal", "weekend"]);
const DISH_SOURCES = new Set<DishSource>(["manual", "reyhan", "instagram", "tiktok", "url", "nar"]);
const PREF_KINDS = new Set<FoodPrefKind>(["veto", "preference", "rule"]);

export class ReyhanError extends Error {
  status: 400 | 404 | 409;

  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

export interface MealSlotInput {
  date: string | null;
  slot?: MealPlanSlotKind;
  title: string;
  dishId?: string | null;
  time?: string | null;
  note?: string | null;
  tags?: string[];
  ingredients?: Omit<DishIngredient, "position">[];
  replace?: boolean;
}

export interface CreateMealPlanInput {
  title: string;
  subtitle?: string;
  startDate: string;
  endDate?: string | null;
  slots?: MealSlotInput[];
}

interface DishRow {
  id: string;
  name: string;
  normalizedName: string;
  description: string;
  tags: string;
  effort: string;
  prepMinutes: number | null;
  cookMinutes: number | null;
  servings: number;
  source: string;
  sourceUrl: string | null;
  sourceAuthor: string | null;
  favorite: number;
  timesCooked: number;
  lastCookedAt: string | null;
  notes: string | null;
  steps: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

interface DishIngredientRow {
  dishId: string;
  position: number;
  name: string;
  normalizedName: string;
  quantity: number | null;
  unit: string | null;
  display: string | null;
  category: string;
  optional: number;
}

interface MealPlanRow {
  id: string;
  title: string;
  subtitle: string;
  startDate: string;
  endDate: string | null;
  status: string;
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface MealSlotRow {
  id: string;
  planId: string;
  date: string | null;
  slot: string;
  title: string;
  dishId: string | null;
  time: string | null;
  status: string;
  actualText: string | null;
  movedFromDate: string | null;
  note: string | null;
  tags: string;
  ingredientsJson: string | null;
  position: number;
  revision: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

interface MealSlotActualRow {
  id: string;
  slotId: string;
  personId: string;
  mealId: string | null;
  what: string;
  eatenAt: string;
  createdAt: string;
}

interface ShoppingItemSourceRow {
  id: string;
  itemId: string;
  planId: string | null;
  slotId: string | null;
  dishId: string | null;
  normalizedName: string;
  createdAt: string;
}

interface ShoppingItemRow {
  id: string;
  listId: string;
  name: string;
  qty: string | null;
  category: string;
  checked: number;
  addedBy: string;
  createdAt: string;
  origin: string | null;
  normalizedName: string | null;
  sourceLabel: string | null;
}

interface ShoppingListRow {
  id: string;
  title: string;
  botId: string;
  approvedBy: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface PlanStateSnapshot {
  slots: MealSlotRow[];
  actuals: MealSlotActualRow[];
  sources: ShoppingItemSourceRow[];
}

const REYHAN_SCHEMA = `
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalizedName TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  effort TEXT NOT NULL DEFAULT 'normal',
  prepMinutes INTEGER,
  cookMinutes INTEGER,
  servings INTEGER NOT NULL DEFAULT 2,
  source TEXT NOT NULL DEFAULT 'manual',
  sourceUrl TEXT,
  sourceAuthor TEXT,
  favorite INTEGER NOT NULL DEFAULT 0,
  timesCooked INTEGER NOT NULL DEFAULT 0,
  lastCookedAt TEXT,
  notes TEXT,
  steps TEXT NOT NULL DEFAULT '[]',
  createdBy TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  archivedAt TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dishes_normalized_active ON dishes(normalizedName) WHERE archivedAt IS NULL;
CREATE TABLE IF NOT EXISTS dish_ingredients (
  dishId TEXT NOT NULL REFERENCES dishes(id),
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  normalizedName TEXT NOT NULL,
  quantity REAL,
  unit TEXT,
  display TEXT,
  category TEXT NOT NULL DEFAULT 'Sonstiges',
  optional INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (dishId, position)
);
CREATE INDEX IF NOT EXISTS idx_dish_ingredients_dish ON dish_ingredients(dishId, position);
CREATE TABLE IF NOT EXISTS dish_ratings (
  dishId TEXT NOT NULL REFERENCES dishes(id),
  personId TEXT NOT NULL,
  rating INTEGER NOT NULL,
  note TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY (dishId, personId)
);
CREATE TABLE IF NOT EXISTS household_food_prefs (
  id TEXT PRIMARY KEY,
  personId TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  normalizedText TEXT NOT NULL,
  createdBy TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_food_prefs_person ON household_food_prefs(personId, kind);
CREATE TABLE IF NOT EXISTS meal_plans (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  startDate TEXT NOT NULL,
  endDate TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  revision INTEGER NOT NULL DEFAULT 0,
  createdBy TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meal_plans_active ON meal_plans(status, startDate, endDate);
CREATE TABLE IF NOT EXISTS meal_slots (
  id TEXT PRIMARY KEY,
  planId TEXT NOT NULL REFERENCES meal_plans(id),
  date TEXT,
  slot TEXT NOT NULL DEFAULT 'abend',
  title TEXT NOT NULL,
  dishId TEXT,
  time TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  actualText TEXT,
  movedFromDate TEXT,
  note TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  ingredientsJson TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  createdBy TEXT NOT NULL,
  updatedBy TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meal_slots_plan ON meal_slots(planId, date, position);
CREATE INDEX IF NOT EXISTS idx_meal_slots_dish ON meal_slots(dishId);
CREATE TABLE IF NOT EXISTS meal_slot_actuals (
  id TEXT PRIMARY KEY,
  slotId TEXT NOT NULL REFERENCES meal_slots(id),
  personId TEXT NOT NULL,
  mealId TEXT,
  what TEXT NOT NULL,
  eatenAt TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meal_slot_actuals_slot ON meal_slot_actuals(slotId, createdAt);
CREATE TABLE IF NOT EXISTS meal_plan_events (
  id TEXT PRIMARY KEY,
  planId TEXT NOT NULL REFERENCES meal_plans(id),
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  beforeJson TEXT NOT NULL,
  afterJson TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meal_plan_events_plan ON meal_plan_events(planId, createdAt);
CREATE TABLE IF NOT EXISTS shopping_item_sources (
  id TEXT PRIMARY KEY,
  itemId TEXT NOT NULL REFERENCES shopping_items(id),
  planId TEXT,
  slotId TEXT,
  dishId TEXT,
  normalizedName TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shopping_item_sources_item ON shopping_item_sources(itemId);
CREATE INDEX IF NOT EXISTS idx_shopping_item_sources_plan ON shopping_item_sources(planId, slotId);
`;

export function migrateReyhan(db: Db, today = todayBerlin()): void {
  db.exec(REYHAN_SCHEMA);
  addColumn(db, "shopping_items", "origin", "TEXT NOT NULL DEFAULT 'manual'");
  addColumn(db, "shopping_items", "normalizedName", "TEXT");
  addColumn(db, "shopping_items", "sourceLabel", "TEXT");
  const unnamed = db.prepare("SELECT id, name FROM shopping_items WHERE normalizedName IS NULL").all() as {
    id: string;
    name: string;
  }[];
  const fillName = db.prepare("UPDATE shopping_items SET normalizedName = ? WHERE id = ?");
  for (const row of unnamed) fillName.run(normalizeName(row.name), row.id);
  backfillLegacyMenu(db, today);
  repairActivePlanRanges(db);
}

/** Startup repair: active plans whose stored range/title drifted from their pinned days get them recomputed. Idempotent. */
function repairActivePlanRanges(db: Db): void {
  const ids = db.prepare("SELECT id FROM meal_plans WHERE status = 'active'").all() as { id: string }[];
  for (const { id } of ids) {
    db.transaction(() => {
      if (refreshPlanDateRange(db, id)) syncPlanToLegacyMenu(db, mustLoadPlan(db, id));
    })();
  }
}

function backfillLegacyMenu(db: Db, today: string): void {
  const count = db.prepare("SELECT COUNT(*) AS n FROM meal_plans").get() as { n: number };
  if (count.n > 0) return;
  const menuRow = db.prepare("SELECT * FROM menus ORDER BY createdAt DESC, rowid DESC LIMIT 1").get() as
    | {
        id: string;
        title: string;
        subtitle: string;
        days: string;
        createdBy: string;
        createdAt: string;
        updatedAt: string;
      }
    | undefined;
  if (!menuRow) return;

  const run = db.transaction(() => {
    const rawDays = parseJson<unknown>(menuRow.days, []);
    const days = (Array.isArray(rawDays) ? rawDays : [])
      .map((value) => {
        if (typeof value !== "object" || value === null) return null;
        const o = value as Record<string, unknown>;
        if (typeof o.date !== "string" || !DATE_RE.test(o.date) || typeof o.dish !== "string" || !o.dish.trim()) return null;
        return {
          date: o.date,
          dish: o.dish.trim(),
          time: typeof o.time === "string" && o.time.trim() ? o.time.trim() : null,
          note: typeof o.note === "string" && o.note.trim() ? o.note.trim() : null,
          tags: Array.isArray(o.tags) ? o.tags.filter((tag): tag is string => typeof tag === "string" && tag !== "heute") : [],
        };
      })
      .filter((day): day is { date: string; dish: string; time: string | null; note: string | null; tags: string[] } => day !== null);
    const dates = days.map((d) => d.date).sort();
    const startDate = dates[0] ?? today;
    const endDate = dates.length > 0 ? dates[dates.length - 1]! : null;
    // A legacy menu whose days are all in the past is history, not the plan to keep building on.
    const status = dates.length > 0 && endDate! < today ? "archived" : "active";
    const planId = randomId();
    const timestamp = new Date().toISOString();
    db.prepare(
      `INSERT INTO meal_plans (id, title, subtitle, startDate, endDate, status, revision, createdBy, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(
      planId,
      menuRow.title,
      menuRow.subtitle,
      startDate,
      endDate,
      status,
      menuRow.createdBy,
      menuRow.createdAt || timestamp,
      menuRow.updatedAt || timestamp,
    );

    const insert = db.prepare(
      `INSERT INTO meal_slots (
        id, planId, date, slot, title, dishId, time, status, actualText, movedFromDate, note, tags,
        ingredientsJson, position, revision, createdBy, updatedBy, createdAt, updatedAt
      ) VALUES (?, ?, ?, 'abend', ?, NULL, ?, 'planned', NULL, NULL, ?, ?, NULL, ?, 0, ?, ?, ?, ?)`,
    );
    days.sort((a, b) => a.date.localeCompare(b.date));
    days.forEach((day, index) => {
      insert.run(
        randomId(),
        planId,
        day.date,
        day.dish,
        day.time,
        day.note,
        JSON.stringify(day.tags),
        index,
        menuRow.createdBy,
        menuRow.createdBy,
        menuRow.createdAt || timestamp,
        menuRow.updatedAt || timestamp,
      );
    });
  });
  run();
}

export function normalizeName(s: string): string {
  return s.normalize("NFKC").toLocaleLowerCase("de-DE").trim().replace(/\s+/g, " ");
}

function todayBerlin(): string {
  return berlinDate(new Date().toISOString());
}

function nowIso(): string {
  return new Date().toISOString();
}

function validDate(date: string): boolean {
  return DATE_RE.test(date) && !Number.isNaN(Date.parse(`${date}T12:00:00Z`));
}

function requireDate(date: string, label = "Datum"): string {
  if (!validDate(date)) throw new ReyhanError(400, `${label} ist ungültig.`);
  return date;
}

function addDaysToDate(date: string, days: number): string {
  requireDate(date);
  const [y, mo, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y!, mo! - 1, d! + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

const MONTHS_LONG = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];

/** "10.–16. Dezember", "29. November – 5. Dezember", "29. Dezember 2026 – 4. Januar 2027". */
export function germanDateRangeTitle(startDate: string, endDate: string): string {
  const [y1, m1, d1] = requireDate(startDate).split("-").map(Number) as [number, number, number];
  const [y2, m2, d2] = requireDate(endDate).split("-").map(Number) as [number, number, number];
  const month1 = MONTHS_LONG[m1 - 1]!;
  const month2 = MONTHS_LONG[m2 - 1]!;
  if (startDate === endDate) return `${d1}. ${month1}`;
  if (y1 !== y2) return `${d1}. ${month1} ${y1} – ${d2}. ${month2} ${y2}`;
  if (m1 !== m2) return `${d1}. ${month1} – ${d2}. ${month2}`;
  return `${d1}.–${d2}. ${month1}`;
}

const DATE_RANGE_TITLE_RE =
  /^\d{1,2}\.(?:\s*\p{L}+(?:\s+\d{4})?)?(?:\s*[–—-]\s*\d{1,2}\.\s*\p{L}+(?:\s+\d{4})?)?$/u;
const GENERIC_PLAN_TITLE_RE = /^(?:wochenplan|wochenmenü|essensplan|woche ab \d{4}-\d{2}-\d{2})$/iu;

/** Titles we generated (or generic defaults) follow the plan's dates; anything the family typed stays. */
function isAutoPlanTitle(title: string): boolean {
  const trimmed = title.trim();
  return DATE_RANGE_TITLE_RE.test(trimmed) || GENERIC_PLAN_TITLE_RE.test(trimmed);
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function cleanStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const text = value.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function cleanIngredients(raw: unknown): Omit<DishIngredient, "position">[] {
  if (!Array.isArray(raw)) return [];
  const out: Omit<DishIngredient, "position">[] = [];
  for (const value of raw) {
    if (typeof value !== "object" || value === null) continue;
    const o = value as Record<string, unknown>;
    if (typeof o.name !== "string" || !o.name.trim()) continue;
    const quantity = typeof o.quantity === "number" && Number.isFinite(o.quantity) ? o.quantity : null;
    out.push({
      name: o.name.trim(),
      quantity,
      unit: typeof o.unit === "string" && o.unit.trim() ? o.unit.trim() : null,
      display: typeof o.display === "string" && o.display.trim() ? o.display.trim() : null,
      category: typeof o.category === "string" && o.category.trim() ? o.category.trim() : "Sonstiges",
      optional: o.optional === true,
    });
  }
  return out;
}

function withPositions(ingredients: Omit<DishIngredient, "position">[]): DishIngredient[] {
  return ingredients.map((ingredient, index) => ({ ...ingredient, position: index }));
}

function cleanSteps(raw: unknown): RecipeStep[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((step): step is RecipeStep => typeof step === "object" && step !== null)
    .map((step, index) => ({
      ...step,
      id: typeof step.id === "string" && step.id ? step.id : randomId(),
      order: typeof step.order === "number" && Number.isFinite(step.order) ? step.order : index + 1,
      ingredients: Array.isArray(step.ingredients) ? step.ingredients.filter((i): i is string => typeof i === "string") : [],
    }))
    .sort((a, b) => a.order - b.order);
}

function ingredientsForDish(db: Db, dishId: string): DishIngredient[] {
  const rows = db
    .prepare("SELECT * FROM dish_ingredients WHERE dishId = ? ORDER BY position ASC")
    .all(dishId) as DishIngredientRow[];
  return rows.map((row) => ({
    position: row.position,
    name: row.name,
    quantity: row.quantity,
    unit: row.unit,
    display: row.display,
    category: row.category,
    optional: row.optional === 1,
  }));
}

function ratingsForDish(db: Db, dishId: string): DishRating[] {
  const rows = db
    .prepare("SELECT * FROM dish_ratings WHERE dishId = ? ORDER BY updatedAt ASC")
    .all(dishId) as { personId: string; rating: number; note: string | null; updatedAt: string }[];
  return rows.map((row) => ({ personId: row.personId, rating: row.rating, note: row.note, updatedAt: row.updatedAt }));
}

function rowToDish(db: Db, row: DishRow): Dish {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    tags: parseJson<string[]>(row.tags, []),
    effort: DISH_EFFORTS.has(row.effort as DishEffort) ? (row.effort as DishEffort) : "normal",
    prepMinutes: row.prepMinutes,
    cookMinutes: row.cookMinutes,
    servings: row.servings,
    source: DISH_SOURCES.has(row.source as DishSource) ? (row.source as DishSource) : "manual",
    sourceUrl: row.sourceUrl,
    sourceAuthor: row.sourceAuthor,
    favorite: row.favorite === 1,
    timesCooked: row.timesCooked,
    lastCookedAt: row.lastCookedAt,
    notes: row.notes,
    ingredients: ingredientsForDish(db, row.id),
    steps: parseJson<RecipeStep[]>(row.steps, []),
    ratings: ratingsForDish(db, row.id),
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function dishRow(db: Db, dishId: string): DishRow | null {
  const row = db.prepare("SELECT * FROM dishes WHERE id = ? AND archivedAt IS NULL").get(dishId) as DishRow | undefined;
  return row ?? null;
}

function dishRowByNormalizedName(db: Db, normalizedName: string): DishRow | null {
  const row = db
    .prepare("SELECT * FROM dishes WHERE normalizedName = ? AND archivedAt IS NULL ORDER BY createdAt ASC LIMIT 1")
    .get(normalizedName) as DishRow | undefined;
  return row ?? null;
}

function writeDishIngredients(db: Db, dishId: string, ingredients: Omit<DishIngredient, "position">[]): void {
  db.prepare("DELETE FROM dish_ingredients WHERE dishId = ?").run(dishId);
  const insert = db.prepare(
    `INSERT INTO dish_ingredients (dishId, position, name, normalizedName, quantity, unit, display, category, optional)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  withPositions(cleanIngredients(ingredients)).forEach((ingredient) => {
    insert.run(
      dishId,
      ingredient.position,
      ingredient.name,
      normalizeName(ingredient.name),
      ingredient.quantity,
      ingredient.unit,
      ingredient.display,
      ingredient.category,
      ingredient.optional ? 1 : 0,
    );
  });
}

function rowToActual(row: MealSlotActualRow): MealSlotActual {
  return {
    id: row.id,
    slotId: row.slotId,
    personId: row.personId,
    mealId: row.mealId,
    what: row.what,
    eatenAt: row.eatenAt,
    createdAt: row.createdAt,
  };
}

function slotRowsForPlan(db: Db, planId: string): MealSlotRow[] {
  return db
    .prepare(
      `SELECT * FROM meal_slots WHERE planId = ?
       ORDER BY CASE WHEN date IS NULL THEN 1 ELSE 0 END, date ASC, position ASC, createdAt ASC, id ASC`,
    )
    .all(planId) as MealSlotRow[];
}

function ingredientsFromJson(raw: string | null): DishIngredient[] | null {
  if (raw === null) return null;
  return withPositions(cleanIngredients(parseJson<unknown>(raw, [])));
}

function rowToSlot(db: Db, row: MealSlotRow, actuals: MealSlotActual[]): MealPlanSlot {
  const explicitIngredients = ingredientsFromJson(row.ingredientsJson);
  const linkedDish = row.dishId ? dishRow(db, row.dishId) : null;
  const matchedDish = linkedDish ?? dishRowByNormalizedName(db, normalizeName(row.title));
  const dish = matchedDish ? rowToDish(db, matchedDish) : null;
  return {
    id: row.id,
    planId: row.planId,
    date: row.date,
    weekday: row.date ? weekdayShort(row.date) : null,
    slot: SLOT_KINDS.has(row.slot as MealPlanSlotKind) ? (row.slot as MealPlanSlotKind) : "abend",
    title: row.title,
    dishId: row.dishId,
    time: row.time,
    status: SLOT_STATUSES.has(row.status as MealSlotStatus) ? (row.status as MealSlotStatus) : "planned",
    actualText: row.actualText,
    movedFromDate: row.movedFromDate,
    note: row.note,
    tags: parseJson<string[]>(row.tags, []),
    ingredients: explicitIngredients ?? dish?.ingredients ?? [],
    position: row.position,
    revision: row.revision,
    actuals,
    hasRecipeSteps: (dish?.steps.length ?? 0) > 0,
    dishFavorite: dish?.favorite ?? false,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function planRow(db: Db, planId: string): MealPlanRow | null {
  const row = db.prepare("SELECT * FROM meal_plans WHERE id = ?").get(planId) as MealPlanRow | undefined;
  return row ?? null;
}

function loadMealPlan(db: Db, row: MealPlanRow): MealPlan {
  const slotRows = slotRowsForPlan(db, row.id);
  const actualRows = db
    .prepare(
      `SELECT a.* FROM meal_slot_actuals a
       JOIN meal_slots s ON s.id = a.slotId
       WHERE s.planId = ? ORDER BY a.createdAt ASC, a.id ASC`,
    )
    .all(row.id) as MealSlotActualRow[];
  const bySlot = new Map<string, MealSlotActual[]>();
  for (const actual of actualRows) {
    const list = bySlot.get(actual.slotId) ?? [];
    list.push(rowToActual(actual));
    bySlot.set(actual.slotId, list);
  }
  const undo = db.prepare("SELECT 1 FROM meal_plan_events WHERE planId = ? LIMIT 1").get(row.id);
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    startDate: row.startDate,
    endDate: row.endDate,
    status: row.status === "archived" ? "archived" : "active",
    revision: row.revision,
    slots: slotRows.map((slot) => rowToSlot(db, slot, bySlot.get(slot.id) ?? [])),
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    canUndo: Boolean(undo),
  };
}

function mustLoadPlan(db: Db, planId: string): MealPlan {
  const row = planRow(db, planId);
  if (!row) throw new ReyhanError(404, "Essensplan nicht gefunden.");
  return loadMealPlan(db, row);
}

export function getActiveMealPlan(db: Db, referenceDate?: string): MealPlan | null {
  const date = referenceDate ? requireDate(referenceDate) : todayBerlin();
  const covering = db
    .prepare(
      `SELECT * FROM meal_plans
       WHERE status = 'active' AND startDate <= ? AND (endDate IS NULL OR endDate >= ?)
       ORDER BY startDate DESC, updatedAt DESC, rowid DESC LIMIT 1`,
    )
    .get(date, date) as MealPlanRow | undefined;
  if (covering) return loadMealPlan(db, covering);
  const latest = db
    .prepare("SELECT * FROM meal_plans WHERE status = 'active' ORDER BY startDate DESC, createdAt DESC, rowid DESC LIMIT 1")
    .get() as MealPlanRow | undefined;
  return latest ? loadMealPlan(db, latest) : null;
}

function capturePlanState(db: Db, planId: string): PlanStateSnapshot {
  const slots = db.prepare("SELECT * FROM meal_slots WHERE planId = ? ORDER BY id ASC").all(planId) as MealSlotRow[];
  const actuals = db
    .prepare(
      `SELECT a.* FROM meal_slot_actuals a JOIN meal_slots s ON s.id = a.slotId WHERE s.planId = ? ORDER BY a.id ASC`,
    )
    .all(planId) as MealSlotActualRow[];
  const sources = db
    .prepare("SELECT * FROM shopping_item_sources WHERE planId = ? ORDER BY id ASC")
    .all(planId) as ShoppingItemSourceRow[];
  return { slots, actuals, sources };
}

function insertSlotRow(db: Db, row: MealSlotRow): void {
  db.prepare(
    `INSERT INTO meal_slots (
      id, planId, date, slot, title, dishId, time, status, actualText, movedFromDate, note, tags,
      ingredientsJson, position, revision, createdBy, updatedBy, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.planId,
    row.date,
    row.slot,
    row.title,
    row.dishId,
    row.time,
    row.status,
    row.actualText,
    row.movedFromDate,
    row.note,
    row.tags,
    row.ingredientsJson,
    row.position,
    row.revision,
    row.createdBy,
    row.updatedBy,
    row.createdAt,
    row.updatedAt,
  );
}

function insertActualRow(db: Db, row: MealSlotActualRow): void {
  db.prepare(
    `INSERT INTO meal_slot_actuals (id, slotId, personId, mealId, what, eatenAt, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.slotId, row.personId, row.mealId, row.what, row.eatenAt, row.createdAt);
}

function insertSourceRow(db: Db, row: ShoppingItemSourceRow): void {
  db.prepare(
    `INSERT INTO shopping_item_sources (id, itemId, planId, slotId, dishId, normalizedName, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.itemId, row.planId, row.slotId, row.dishId, row.normalizedName, row.createdAt);
}

function recordPlanEvent(db: Db, planId: string, actor: PersonId, kind: string, before: PlanStateSnapshot): void {
  const after = capturePlanState(db, planId);
  db.prepare(
    `INSERT INTO meal_plan_events (id, planId, actor, kind, beforeJson, afterJson, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(randomId(), planId, actor, kind, JSON.stringify(before), JSON.stringify(after), nowIso());
}

/**
 * Keeps startDate/endDate on the first/last pinned day and, for date-range or generic titles, the title too.
 * Plans without pinned days keep their range. Returns whether anything changed.
 */
export function refreshPlanDateRange(db: Db, planId: string): boolean {
  const row = planRow(db, planId);
  if (!row) return false;
  const range = db
    .prepare("SELECT MIN(date) AS start, MAX(date) AS end FROM meal_slots WHERE planId = ? AND date IS NOT NULL")
    .get(planId) as { start: string | null; end: string | null };
  if (!range.start || !range.end) return false;
  const title = isAutoPlanTitle(row.title) ? germanDateRangeTitle(range.start, range.end) : row.title;
  if (row.startDate === range.start && row.endDate === range.end && row.title === title) return false;
  db.prepare("UPDATE meal_plans SET startDate = ?, endDate = ?, title = ?, updatedAt = ? WHERE id = ?").run(
    range.start,
    range.end,
    title,
    nowIso(),
    planId,
  );
  return true;
}

/** A plan is over once every pinned day lies before today (or, with no pinned days, its end date does). */
export function isPlanExpired(plan: Pick<MealPlan, "slots" | "endDate">, todayKey: string): boolean {
  const pinned = plan.slots.flatMap((slot) => (slot.date ? [slot.date] : []));
  if (pinned.length > 0) return pinned.every((date) => date < todayKey);
  return plan.endDate !== null && plan.endDate < todayKey;
}

function archivePlan(db: Db, planId: string): void {
  db.prepare("UPDATE meal_plans SET status = 'archived', updatedAt = ? WHERE id = ? AND status = 'active'").run(nowIso(), planId);
}

function finishPlanMutation(db: Db, planId: string, actor: PersonId, kind: string, before: PlanStateSnapshot): MealPlan {
  recordPlanEvent(db, planId, actor, kind, before);
  refreshPlanDateRange(db, planId);
  db.prepare("UPDATE meal_plans SET revision = revision + 1, updatedAt = ? WHERE id = ?").run(nowIso(), planId);
  const plan = mustLoadPlan(db, planId);
  syncPlanToLegacyMenu(db, plan);
  return mustLoadPlan(db, planId);
}

function slotRow(db: Db, planId: string, slotId: string): MealSlotRow | null {
  const row = db.prepare("SELECT * FROM meal_slots WHERE id = ? AND planId = ?").get(slotId, planId) as MealSlotRow | undefined;
  return row ?? null;
}

function maxPosition(db: Db, planId: string, date: string | null): number {
  const row = db
    .prepare(
      `SELECT COALESCE(MAX(position), -1) AS maxPosition FROM meal_slots
       WHERE planId = ? AND ${date === null ? "date IS NULL" : "date = ?"}`,
    )
    .get(...(date === null ? [planId] : [planId, date])) as { maxPosition: number };
  return row.maxPosition;
}

function compactPositions(db: Db, planId: string): void {
  const rows = db
    .prepare(
      `SELECT id, date FROM meal_slots WHERE planId = ?
       ORDER BY CASE WHEN date IS NULL THEN 1 ELSE 0 END, date ASC, position ASC, createdAt ASC, id ASC`,
    )
    .all(planId) as { id: string; date: string | null }[];
  const counters = new Map<string, number>();
  const update = db.prepare("UPDATE meal_slots SET position = ? WHERE id = ?");
  for (const row of rows) {
    const key = row.date ?? "__pool__";
    const position = counters.get(key) ?? 0;
    counters.set(key, position + 1);
    update.run(position, row.id);
  }
}

export function syncPlanToLegacyMenu(db: Db, plan: MealPlan): void {
  const slotPriority: Record<MealPlanSlotKind, number> = { abend: 0, mittag: 1, fruehstueck: 2, snack: 3 };
  const byDate = new Map<string, MealPlanSlot>();
  for (const slot of plan.slots) {
    if (!slot.date) continue;
    const existing = byDate.get(slot.date);
    if (!existing || slotPriority[slot.slot] < slotPriority[existing.slot]) byDate.set(slot.date, slot);
  }
  const days = [...byDate.values()]
    .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))
    .map((slot) => ({
      date: slot.date!,
      weekday: weekdayShort(slot.date!),
      dish: slot.title,
      time: slot.time,
      tags: slot.tags.filter((tag): tag is "vorgekocht" | "kochtag" => tag === "vorgekocht" || tag === "kochtag"),
      note: slot.note,
    }));
  const id = `reyhan-plan-${plan.id}`;
  const existing = db.prepare("SELECT id, createdAt FROM menus WHERE id = ?").get(id) as
    | { id: string; createdAt: string }
    | undefined;
  const timestamp = nowIso();
  if (existing) {
    db.prepare("UPDATE menus SET title = ?, subtitle = ?, days = ?, updatedAt = ? WHERE id = ?").run(
      plan.title,
      plan.subtitle,
      JSON.stringify(days),
      timestamp,
      id,
    );
  } else {
    db.prepare(
      "INSERT INTO menus (id, title, subtitle, days, createdBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(id, plan.title, plan.subtitle, JSON.stringify(days), plan.createdBy, timestamp, timestamp);
  }
}

function newSlotRow(planId: string, actor: PersonId, input: MealSlotInput, position: number): MealSlotRow {
  const timestamp = nowIso();
  const kind = input.slot ?? "abend";
  if (!SLOT_KINDS.has(kind)) throw new ReyhanError(400, "Die Mahlzeit ist ungültig.");
  if (input.date !== null) requireDate(input.date);
  if (!input.title.trim()) throw new ReyhanError(400, "Bitte einen Gerichtenamen angeben.");
  return {
    id: randomId(),
    planId,
    date: input.date,
    slot: kind,
    title: input.title.trim(),
    dishId: input.dishId ?? null,
    time: input.time ?? null,
    status: "planned",
    actualText: null,
    movedFromDate: null,
    note: input.note ?? null,
    tags: JSON.stringify(cleanStringArray(input.tags)),
    ingredientsJson: input.ingredients === undefined ? null : JSON.stringify(withPositions(cleanIngredients(input.ingredients))),
    position,
    revision: 0,
    createdBy: actor,
    updatedBy: actor,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function createMealPlan(db: Db, createdBy: PersonId, input: CreateMealPlanInput): MealPlan {
  if (!input.title.trim()) throw new ReyhanError(400, "Bitte einen Titel angeben.");
  requireDate(input.startDate, "Das Startdatum");
  const endDate = input.endDate ?? null;
  if (endDate !== null) {
    requireDate(endDate, "Das Enddatum");
    if (endDate < input.startDate) throw new ReyhanError(400, "Das Enddatum liegt vor dem Startdatum.");
  }

  const run = db.transaction(() => {
    const timestamp = nowIso();
    db.prepare(
      `UPDATE meal_plans SET status = 'archived', updatedAt = ?
       WHERE status = 'active' AND startDate <= ? AND (endDate IS NULL OR endDate >= ?)`,
    ).run(timestamp, endDate ?? "9999-12-31", input.startDate);
    const planId = randomId();
    db.prepare(
      `INSERT INTO meal_plans (id, title, subtitle, startDate, endDate, status, revision, createdBy, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, 'active', 0, ?, ?, ?)`,
    ).run(planId, input.title.trim(), input.subtitle?.trim() ?? "", input.startDate, endDate, createdBy, timestamp, timestamp);
    for (const [index, slot] of (input.slots ?? []).entries()) {
      const row = newSlotRow(planId, createdBy, slot, index);
      insertSlotRow(db, row);
    }
    compactPositions(db, planId);
    const plan = mustLoadPlan(db, planId);
    syncPlanToLegacyMenu(db, plan);
    return plan;
  });
  return run();
}

/** Archives every active plan that is already over, so new days never get appended to a past week. */
function archiveExpiredPlans(db: Db, today: string): void {
  const rows = db.prepare("SELECT * FROM meal_plans WHERE status = 'active'").all() as MealPlanRow[];
  for (const row of rows) {
    if (isPlanExpired(loadMealPlan(db, row), today)) archivePlan(db, row.id);
  }
}

export function ensureActiveMealPlan(
  db: Db,
  createdBy: PersonId,
  opts?: { title?: string; subtitle?: string; startDate?: string; endDate?: string; today?: string },
): MealPlan {
  const today = opts?.today ?? todayBerlin();
  const startDate = opts?.startDate ?? today;
  const run = db.transaction(() => {
    archiveExpiredPlans(db, today);
    const active = getActiveMealPlan(db, startDate);
    if (active && active.startDate <= startDate && (active.endDate === null || active.endDate >= startDate)) return active;
    if (!opts?.startDate && active) return active;
    const endDate = opts?.endDate ?? addDaysToDate(startDate, 6);
    return createMealPlan(db, createdBy, {
      title: opts?.title ?? germanDateRangeTitle(startDate, endDate),
      subtitle: opts?.subtitle ?? "",
      startDate,
      endDate,
      slots: [],
    });
  });
  return run();
}

/**
 * Starts a clean plan from these slots: every active plan is archived first, the range comes from the pinned days
 * and the title defaults to that range ("10.–16. Dezember").
 */
export function replaceMealPlan(
  db: Db,
  createdBy: PersonId,
  input: { title?: string; subtitle?: string; slots: MealSlotInput[]; today?: string },
): MealPlan {
  const pinned = input.slots.flatMap((slot) => (slot.date !== null ? [requireDate(slot.date)] : [])).sort();
  const startDate = pinned[0] ?? input.today ?? todayBerlin();
  const endDate = pinned[pinned.length - 1] ?? addDaysToDate(startDate, 6);
  const run = db.transaction(() => {
    db.prepare("UPDATE meal_plans SET status = 'archived', updatedAt = ? WHERE status = 'active'").run(nowIso());
    return createMealPlan(db, createdBy, {
      title: input.title?.trim() || germanDateRangeTitle(startDate, endDate),
      subtitle: input.subtitle ?? "",
      startDate,
      endDate,
      slots: input.slots,
    });
  });
  return run();
}

export function upsertMealSlots(db: Db, planId: string, actor: PersonId, slots: MealSlotInput[]): MealPlan {
  if (!planRow(db, planId)) throw new ReyhanError(404, "Essensplan nicht gefunden.");
  if (!Array.isArray(slots)) throw new ReyhanError(400, "slots muss eine Liste sein.");
  const run = db.transaction(() => {
    const before = capturePlanState(db, planId);
    for (const input of slots) {
      if (!input || typeof input.title !== "string" || !input.title.trim()) {
        throw new ReyhanError(400, "Jeder Eintrag braucht einen Gerichtenamen.");
      }
      const kind = input.slot ?? "abend";
      if (!SLOT_KINDS.has(kind)) throw new ReyhanError(400, "Die Mahlzeit ist ungültig.");
      if (input.date !== null) requireDate(input.date);
      let existing: MealSlotRow | undefined;
      if (input.date !== null) {
        existing = db
          .prepare("SELECT * FROM meal_slots WHERE planId = ? AND date = ? AND slot = ? ORDER BY position ASC LIMIT 1")
          .get(planId, input.date, kind) as MealSlotRow | undefined;
      } else {
        const poolRows = db
          .prepare("SELECT * FROM meal_slots WHERE planId = ? AND date IS NULL ORDER BY position ASC")
          .all(planId) as MealSlotRow[];
        existing = input.dishId
          ? poolRows.find((row) => row.dishId === input.dishId)
          : poolRows.find((row) => normalizeName(row.title) === normalizeName(input.title));
      }

      if (!existing) {
        insertSlotRow(db, newSlotRow(planId, actor, input, maxPosition(db, planId, input.date) + 1));
        continue;
      }

      const replace = input.replace === true;
      const timestamp = nowIso();
      const ingredientsJson =
        input.ingredients !== undefined
          ? JSON.stringify(withPositions(cleanIngredients(input.ingredients)))
          : replace
            ? null
            : existing.ingredientsJson;
      db.prepare(
        `UPDATE meal_slots SET
          title = ?, dishId = ?, time = ?, note = ?, tags = ?, ingredientsJson = ?,
          revision = revision + 1, updatedBy = ?, updatedAt = ?
         WHERE id = ?`,
      ).run(
        input.title.trim(),
        input.dishId !== undefined ? input.dishId : replace ? null : existing.dishId,
        input.time !== undefined ? input.time : replace ? null : existing.time,
        input.note !== undefined ? input.note : replace ? null : existing.note,
        input.tags !== undefined ? JSON.stringify(cleanStringArray(input.tags)) : replace ? "[]" : existing.tags,
        ingredientsJson,
        actor,
        timestamp,
        existing.id,
      );
    }
    compactPositions(db, planId);
    return finishPlanMutation(db, planId, actor, "upsert_slots", before);
  });
  return run();
}

function hasOwn<T extends object>(obj: T, key: keyof T): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function updateMealSlot(
  db: Db,
  planId: string,
  slotId: string,
  actor: PersonId,
  patch: Partial<{
    title: string;
    dishId: string | null;
    date: string | null;
    time: string | null;
    status: MealSlotStatus;
    actualText: string | null;
    note: string | null;
    tags: string[];
    ingredients: Omit<DishIngredient, "position">[];
  }>,
): MealPlan {
  const run = db.transaction(() => {
    const existing = slotRow(db, planId, slotId);
    if (!existing) throw new ReyhanError(404, "Essen nicht gefunden.");
    const before = capturePlanState(db, planId);
    const title = hasOwn(patch, "title") ? patch.title?.trim() : existing.title;
    if (!title) throw new ReyhanError(400, "Bitte einen Gerichtenamen angeben.");
    const date = hasOwn(patch, "date") ? patch.date ?? null : existing.date;
    if (date !== null) requireDate(date);
    const status = hasOwn(patch, "status") ? patch.status : (existing.status as MealSlotStatus);
    if (!status || !SLOT_STATUSES.has(status)) throw new ReyhanError(400, "Der Status ist ungültig.");
    const tags = hasOwn(patch, "tags") ? JSON.stringify(cleanStringArray(patch.tags)) : existing.tags;
    const ingredientsJson = hasOwn(patch, "ingredients")
      ? JSON.stringify(withPositions(cleanIngredients(patch.ingredients)))
      : existing.ingredientsJson;
    db.prepare(
      `UPDATE meal_slots SET
        title = ?, dishId = ?, date = ?, time = ?, status = ?, actualText = ?, note = ?, tags = ?, ingredientsJson = ?,
        revision = revision + 1, updatedBy = ?, updatedAt = ?
       WHERE id = ?`,
    ).run(
      title,
      hasOwn(patch, "dishId") ? patch.dishId ?? null : existing.dishId,
      date,
      hasOwn(patch, "time") ? patch.time ?? null : existing.time,
      status,
      hasOwn(patch, "actualText") ? patch.actualText ?? null : existing.actualText,
      hasOwn(patch, "note") ? patch.note ?? null : existing.note,
      tags,
      ingredientsJson,
      actor,
      nowIso(),
      slotId,
    );
    compactPositions(db, planId);
    return finishPlanMutation(db, planId, actor, "update_slot", before);
  });
  return run();
}

function occupantOnDate(db: Db, planId: string, date: string, slotKind: string, excludeId?: string): MealSlotRow[] {
  return db
    .prepare(
      `SELECT * FROM meal_slots
       WHERE planId = ? AND date = ? AND slot = ? AND id != ?
       ORDER BY position ASC, createdAt ASC, id ASC`,
    )
    .all(planId, date, slotKind, excludeId ?? "") as MealSlotRow[];
}

function firstFreeDateAfter(db: Db, planId: string, date: string, slotKind: string, movingId?: string): string | null {
  for (let i = 1; i <= 30; i++) {
    const candidate = addDaysToDate(date, i);
    if (occupantOnDate(db, planId, candidate, slotKind, movingId).length === 0) return candidate;
  }
  return null;
}

function moveRowToDate(db: Db, row: MealSlotRow, date: string | null, actor: PersonId): void {
  db.prepare(
    `UPDATE meal_slots SET date = ?, movedFromDate = ?, position = ?, revision = revision + 1, updatedBy = ?, updatedAt = ?
     WHERE id = ?`,
  ).run(
    date,
    date === null ? row.date : null,
    maxPosition(db, row.planId, date) + 1,
    actor,
    nowIso(),
    row.id,
  );
}

function displaceOccupants(db: Db, planId: string, date: string, slotKind: string, actor: PersonId, excludeId?: string): void {
  const occupants = occupantOnDate(db, planId, date, slotKind, excludeId);
  for (const occupant of occupants) {
    const free = firstFreeDateAfter(db, planId, date, slotKind, occupant.id);
    moveRowToDate(db, occupant, free, actor);
    if (free === null) {
      db.prepare("UPDATE meal_slots SET movedFromDate = ? WHERE id = ?").run(date, occupant.id);
    }
  }
}

export function moveMealSlot(
  db: Db,
  planId: string,
  slotId: string,
  actor: PersonId,
  target: { date: string | null; mode?: "move" | "swap" | "replace" },
): MealPlan {
  const run = db.transaction(() => {
    const row = slotRow(db, planId, slotId);
    if (!row) throw new ReyhanError(404, "Essen nicht gefunden.");
    if (target.date !== null) requireDate(target.date);
    const mode = target.mode ?? "move";
    if (!["move", "swap", "replace"].includes(mode)) throw new ReyhanError(400, "Der Verschiebemodus ist ungültig.");
    const before = capturePlanState(db, planId);
    const occupants = target.date === null ? [] : occupantOnDate(db, planId, target.date, row.slot, row.id);
    if (occupants.length && mode === "move") {
      throw new ReyhanError(409, "Auf diesem Tag liegt schon ein Essen.");
    }
    if (occupants.length && mode === "swap") {
      const occupant = occupants[0]!;
      const timestamp = nowIso();
      const rowDate = row.date;
      const rowPosition = row.position;
      db.prepare(
        `UPDATE meal_slots SET date = ?, position = ?, movedFromDate = NULL, revision = revision + 1, updatedBy = ?, updatedAt = ? WHERE id = ?`,
      ).run(target.date, occupant.position, actor, timestamp, row.id);
      db.prepare(
        `UPDATE meal_slots SET date = ?, position = ?, movedFromDate = ?, revision = revision + 1, updatedBy = ?, updatedAt = ? WHERE id = ?`,
      ).run(rowDate, rowPosition, rowDate === null ? target.date : null, actor, timestamp, occupant.id);
    } else {
      if (occupants.length && mode === "replace") {
        for (const occupant of occupants) moveRowToDate(db, occupant, null, actor);
      }
      moveRowToDate(db, row, target.date, actor);
    }
    compactPositions(db, planId);
    return finishPlanMutation(db, planId, actor, `move_${mode}`, before);
  });
  return run();
}

export function swapMealSlots(db: Db, planId: string, slotAId: string, slotBId: string, actor: PersonId): MealPlan {
  const run = db.transaction(() => {
    const a = slotRow(db, planId, slotAId);
    const b = slotRow(db, planId, slotBId);
    if (!a || !b) throw new ReyhanError(404, "Essen nicht gefunden.");
    if (a.id === b.id) return mustLoadPlan(db, planId);
    const before = capturePlanState(db, planId);
    const timestamp = nowIso();
    db.prepare(
      "UPDATE meal_slots SET date = ?, position = ?, revision = revision + 1, updatedBy = ?, updatedAt = ? WHERE id = ?",
    ).run(b.date, b.position, actor, timestamp, a.id);
    db.prepare(
      "UPDATE meal_slots SET date = ?, position = ?, revision = revision + 1, updatedBy = ?, updatedAt = ? WHERE id = ?",
    ).run(a.date, a.position, actor, timestamp, b.id);
    compactPositions(db, planId);
    return finishPlanMutation(db, planId, actor, "swap", before);
  });
  return run();
}

export function deleteMealSlot(db: Db, planId: string, slotId: string, actor: PersonId): MealPlan {
  const run = db.transaction(() => {
    const row = slotRow(db, planId, slotId);
    if (!row) throw new ReyhanError(404, "Essen nicht gefunden.");
    const before = capturePlanState(db, planId);
    db.prepare("DELETE FROM meal_slot_actuals WHERE slotId = ?").run(slotId);
    db.prepare("DELETE FROM shopping_item_sources WHERE slotId = ?").run(slotId);
    db.prepare("DELETE FROM meal_slots WHERE id = ?").run(slotId);
    compactPositions(db, planId);
    return finishPlanMutation(db, planId, actor, "delete_slot", before);
  });
  return run();
}

export interface DeleteMealSlotsFilter {
  slotIds?: string[];
  /** Every meal on these days. */
  dates?: string[];
  /** Every pinned meal strictly before this day. */
  beforeDate?: string;
}

/** Deletes every matching slot in one transaction with a single undo step. */
export function deleteMealSlots(
  db: Db,
  planId: string,
  actor: PersonId,
  filter: DeleteMealSlotsFilter,
): { plan: MealPlan; deletedCount: number; deletedTitles: string[] } {
  const slotIds = new Set(filter.slotIds ?? []);
  const dates = new Set((filter.dates ?? []).map((date) => requireDate(date)));
  const beforeDate = filter.beforeDate === undefined ? null : requireDate(filter.beforeDate, "beforeDate");
  if (!slotIds.size && !dates.size && beforeDate === null) {
    throw new ReyhanError(400, "Bitte slotIds, dates oder beforeDate angeben.");
  }
  const run = db.transaction(() => {
    if (!planRow(db, planId)) throw new ReyhanError(404, "Essensplan nicht gefunden.");
    const rows = slotRowsForPlan(db, planId).filter(
      (row) =>
        slotIds.has(row.id) ||
        (row.date !== null && dates.has(row.date)) ||
        (row.date !== null && beforeDate !== null && row.date < beforeDate),
    );
    if (!rows.length) throw new ReyhanError(404, "Keine passenden Essen gefunden.");
    const before = capturePlanState(db, planId);
    const deleteActuals = db.prepare("DELETE FROM meal_slot_actuals WHERE slotId = ?");
    const deleteSources = db.prepare("DELETE FROM shopping_item_sources WHERE slotId = ?");
    const deleteSlot = db.prepare("DELETE FROM meal_slots WHERE id = ?");
    for (const row of rows) {
      deleteActuals.run(row.id);
      deleteSources.run(row.id);
      deleteSlot.run(row.id);
    }
    compactPositions(db, planId);
    const plan = finishPlanMutation(db, planId, actor, "delete_slots", before);
    return { plan, deletedCount: rows.length, deletedTitles: rows.map((row) => row.title) };
  });
  return run();
}

export function undoLastPlanEvent(db: Db, planId: string, actor: PersonId): MealPlan {
  const run = db.transaction(() => {
    if (!planRow(db, planId)) throw new ReyhanError(404, "Essensplan nicht gefunden.");
    const event = db
      .prepare("SELECT * FROM meal_plan_events WHERE planId = ? ORDER BY rowid DESC LIMIT 1")
      .get(planId) as { id: string; beforeJson: string } | undefined;
    if (!event) throw new ReyhanError(404, "Es gibt nichts rückgängig zu machen.");
    const before = parseJson<PlanStateSnapshot | null>(event.beforeJson, null);
    if (!before || !Array.isArray(before.slots) || !Array.isArray(before.actuals)) {
      throw new ReyhanError(400, "Dieser Schritt kann nicht rückgängig gemacht werden.");
    }
    db.prepare("DELETE FROM meal_slot_actuals WHERE slotId IN (SELECT id FROM meal_slots WHERE planId = ?)").run(planId);
    db.prepare("DELETE FROM meal_slots WHERE planId = ?").run(planId);
    db.prepare("DELETE FROM shopping_item_sources WHERE planId = ?").run(planId);
    for (const slot of before.slots) insertSlotRow(db, slot);
    for (const actual of before.actuals) insertActualRow(db, actual);
    for (const source of before.sources ?? []) insertSourceRow(db, source);
    db.prepare("DELETE FROM meal_plan_events WHERE id = ?").run(event.id);
    refreshPlanDateRange(db, planId);
    db.prepare("UPDATE meal_plans SET revision = revision + 1, updatedAt = ? WHERE id = ?").run(nowIso(), planId);
    const plan = mustLoadPlan(db, planId);
    syncPlanToLegacyMenu(db, plan);
    void actor;
    return mustLoadPlan(db, planId);
  });
  return run();
}

function clonePlannedSlot(db: Db, source: MealSlotRow, targetDate: string | null, actor: PersonId): MealSlotRow {
  const timestamp = nowIso();
  return {
    ...source,
    id: randomId(),
    date: targetDate,
    status: "planned",
    actualText: null,
    movedFromDate: source.date,
    position: maxPosition(db, source.planId, targetDate) + 1,
    revision: 0,
    createdBy: actor,
    updatedBy: actor,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function insertDisplacingSlot(db: Db, row: MealSlotRow, actor: PersonId, excludeSlotId?: string): void {
  if (row.date !== null) displaceOccupants(db, row.planId, row.date, row.slot, actor, excludeSlotId ?? row.id);
  row.position = maxPosition(db, row.planId, row.date) + 1;
  insertSlotRow(db, row);
}

function mealTimeForSlot(slot: MealSlotRow): { h: number; mi: number } {
  if (slot.time && /^\d{1,2}:\d{2}/.test(slot.time)) {
    const [h, mi] = slot.time.split(":").map(Number);
    if ((h ?? 0) >= 0 && (h ?? 0) < 24 && (mi ?? 0) >= 0 && (mi ?? 0) < 60) return { h: h!, mi: mi! };
  }
  if (slot.slot === "fruehstueck") return { h: 8, mi: 0 };
  if (slot.slot === "mittag") return { h: 12, mi: 30 };
  if (slot.slot === "snack") return { h: 16, mi: 0 };
  return { h: 19, mi: 0 };
}

function slotEatenAt(slot: MealSlotRow): string {
  if (!slot.date) return nowIso();
  const [y, mo, d] = slot.date.split("-").map(Number);
  const time = mealTimeForSlot(slot);
  return wallToIso(y!, mo!, d!, time.h, time.mi);
}

function narMealSlot(slotKind: string): string {
  if (slotKind === "fruehstueck") return "fruehstueck";
  if (slotKind === "mittag") return "mittag";
  if (slotKind === "snack") return "nachmittag";
  return "abend";
}

function tableHasColumn(db: Db, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === column);
}

function insertNarMeal(db: Db, actor: PersonId, slot: MealSlotRow, what: string, eatenAt: string): string {
  const id = randomId();
  const timestamp = nowIso();
  const items = JSON.stringify([{ name: what, qty: null }]);
  if (tableHasColumn(db, "meals", "kcal") && tableHasColumn(db, "meals", "via")) {
    db.prepare(
      `INSERT INTO meals (id, personId, raw, what, items, eatenAt, slot, timeSource, kcal, via, createdAt, updatedAt, deletedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'text', ?, ?, NULL)`,
    ).run(id, actor, what, what, items, eatenAt, narMealSlot(slot.slot), "slot", timestamp, timestamp);
  } else {
    db.prepare(
      `INSERT INTO meals (id, personId, raw, what, items, eatenAt, slot, timeSource, createdAt, updatedAt, deletedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(id, actor, what, what, items, eatenAt, narMealSlot(slot.slot), "slot", timestamp, timestamp);
  }
  return id;
}

function matchingDishForSlot(db: Db, slot: MealSlotRow): DishRow | null {
  if (slot.dishId) {
    const linked = dishRow(db, slot.dishId);
    if (linked) return linked;
  }
  return dishRowByNormalizedName(db, normalizeName(slot.title));
}

export function logActualMeal(
  db: Db,
  planId: string,
  slotId: string,
  actor: PersonId,
  req: LogActualMealRequest,
): LogActualMealResponse {
  const run = db.transaction(() => {
    const slot = slotRow(db, planId, slotId);
    if (!slot) throw new ReyhanError(404, "Essen nicht gefunden.");
    if (!["cooked", "improvised", "skipped", "ate_out"].includes(req.status)) {
      throw new ReyhanError(400, "Der Status ist ungültig.");
    }
    const before = capturePlanState(db, planId);
    const timestamp = nowIso();
    const actualText = req.actualText?.trim() || (req.status === "cooked" ? slot.title : null);
    const wasCooked = slot.status === "cooked";
    db.prepare(
      `UPDATE meal_slots SET status = ?, actualText = ?, revision = revision + 1, updatedBy = ?, updatedAt = ? WHERE id = ?`,
    ).run(req.status, actualText, actor, timestamp, slotId);

    const dish = matchingDishForSlot(db, slot);
    if (req.status === "cooked" && dish && !wasCooked) {
      db.prepare("UPDATE dishes SET timesCooked = timesCooked + 1, lastCookedAt = ?, updatedAt = ? WHERE id = ?").run(
        timestamp,
        timestamp,
        dish.id,
      );
    }

    if (req.status === "cooked" && req.hasLeftovers === true && slot.date) {
      const tomorrow = addDaysToDate(slot.date, 1);
      const leftover: MealSlotRow = {
        ...slot,
        id: randomId(),
        date: tomorrow,
        title: `Reste: ${slot.title}`,
        status: "planned",
        actualText: null,
        movedFromDate: slot.date,
        tags: JSON.stringify([...new Set([...parseJson<string[]>(slot.tags, []), "reste"])]),
        ingredientsJson: "[]",
        position: 0,
        revision: 0,
        createdBy: actor,
        updatedBy: actor,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      insertDisplacingSlot(db, leftover, actor);
    }

    if (req.status !== "cooked") {
      const bumpMode = req.bumpMode ?? (slot.date ? "tomorrow" : "none");
      let targetDate: string | null | undefined;
      if (bumpMode === "tomorrow" && slot.date) targetDate = addDaysToDate(slot.date, 1);
      else if (bumpMode === "date") {
        if (!req.bumpDate || !validDate(req.bumpDate)) throw new ReyhanError(400, "Bitte ein gültiges Verschiebedatum angeben.");
        targetDate = req.bumpDate;
      } else if (bumpMode === "pool") targetDate = null;
      else if (bumpMode === "none" || bumpMode === "drop") targetDate = undefined;
      else throw new ReyhanError(400, "Der Verschiebemodus ist ungültig.");

      if (targetDate !== undefined) {
        const clone = clonePlannedSlot(db, slot, targetDate, actor);
        insertDisplacingSlot(db, clone, actor, slot.id);
      }
    }

    let narMealId: string | null = null;
    const eatenAt = slotEatenAt(slot);
    if (req.logToNar === true && actualText) {
      narMealId = insertNarMeal(db, actor, slot, actualText, eatenAt);
    }
    if (actualText || req.status === "cooked") {
      insertActualRow(db, {
        id: randomId(),
        slotId,
        personId: actor,
        mealId: narMealId,
        what: actualText ?? slot.title,
        eatenAt,
        createdAt: timestamp,
      });
    }

    compactPositions(db, planId);
    const plan = finishPlanMutation(db, planId, actor, "log_actual", before);
    const shoppingDiff = previewShoppingReconcile(db, planId);
    return { plan, narMealId, shoppingDiff };
  });
  return run();
}

export function listDishes(
  db: Db,
  filter?: { q?: string; tag?: string; favorite?: boolean; effort?: DishEffort },
): Dish[] {
  const rows = db.prepare("SELECT * FROM dishes WHERE archivedAt IS NULL ORDER BY favorite DESC, updatedAt DESC").all() as DishRow[];
  const q = filter?.q ? normalizeName(filter.q) : null;
  return rows
    .map((row) => rowToDish(db, row))
    .filter((dish) => {
      if (q && !normalizeName(dish.name).includes(q) && !normalizeName(dish.description).includes(q)) return false;
      if (filter?.tag && !dish.tags.includes(filter.tag)) return false;
      if (filter?.favorite !== undefined && dish.favorite !== filter.favorite) return false;
      if (filter?.effort && dish.effort !== filter.effort) return false;
      return true;
    });
}

export function getDish(db: Db, dishId: string): Dish | null {
  const row = dishRow(db, dishId);
  return row ? rowToDish(db, row) : null;
}

export function createOrUpdateDish(db: Db, actor: PersonId, input: CreateDishRequest): Dish {
  if (!input.name.trim()) throw new ReyhanError(400, "Bitte einen Gerichtenamen angeben.");
  const run = db.transaction(() => {
    const timestamp = nowIso();
    const normalized = normalizeName(input.name);
    const existing = dishRowByNormalizedName(db, normalized);
    const effort = input.effort ?? existing?.effort ?? "normal";
    if (!DISH_EFFORTS.has(effort as DishEffort)) throw new ReyhanError(400, "Der Aufwand ist ungültig.");
    const source = input.source ?? (existing?.source as DishSource | undefined) ?? "manual";
    if (!DISH_SOURCES.has(source)) throw new ReyhanError(400, "Die Quelle ist ungültig.");

    if (existing) {
      db.prepare(
        `UPDATE dishes SET
          name = ?, description = ?, tags = ?, effort = ?, prepMinutes = ?, cookMinutes = ?, servings = ?,
          source = ?, sourceUrl = ?, sourceAuthor = ?, favorite = ?, notes = ?, steps = ?, updatedAt = ?
         WHERE id = ?`,
      ).run(
        input.name.trim(),
        input.description ?? existing.description,
        JSON.stringify(input.tags ?? parseJson<string[]>(existing.tags, [])),
        effort,
        input.prepMinutes !== undefined ? input.prepMinutes : existing.prepMinutes,
        input.cookMinutes !== undefined ? input.cookMinutes : existing.cookMinutes,
        input.servings ?? existing.servings,
        source,
        input.sourceUrl !== undefined ? input.sourceUrl : existing.sourceUrl,
        input.sourceAuthor !== undefined ? input.sourceAuthor : existing.sourceAuthor,
        input.favorite === true || existing.favorite === 1 ? 1 : 0,
        input.notes !== undefined ? input.notes : existing.notes,
        input.steps !== undefined ? JSON.stringify(cleanSteps(input.steps)) : existing.steps,
        timestamp,
        existing.id,
      );
      if (input.ingredients !== undefined) writeDishIngredients(db, existing.id, input.ingredients);
      return rowToDish(db, dishRow(db, existing.id)!);
    }

    const id = randomId();
    db.prepare(
      `INSERT INTO dishes (
        id, name, normalizedName, description, tags, effort, prepMinutes, cookMinutes, servings, source,
        sourceUrl, sourceAuthor, favorite, timesCooked, lastCookedAt, notes, steps, createdBy, createdAt, updatedAt, archivedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, NULL)`,
    ).run(
      id,
      input.name.trim(),
      normalized,
      input.description ?? "",
      JSON.stringify(cleanStringArray(input.tags)),
      effort,
      input.prepMinutes ?? null,
      input.cookMinutes ?? null,
      input.servings ?? 2,
      source,
      input.sourceUrl ?? null,
      input.sourceAuthor ?? null,
      input.favorite === true ? 1 : 0,
      input.notes ?? null,
      JSON.stringify(cleanSteps(input.steps)),
      actor,
      timestamp,
      timestamp,
    );
    writeDishIngredients(db, id, input.ingredients ?? []);
    return rowToDish(db, dishRow(db, id)!);
  });
  return run();
}

export function updateDish(db: Db, dishId: string, patch: UpdateDishRequest): Dish | null {
  const existing = dishRow(db, dishId);
  if (!existing) return null;
  const run = db.transaction(() => {
    const name = patch.name?.trim() ?? existing.name;
    if (!name) throw new ReyhanError(400, "Bitte einen Gerichtenamen angeben.");
    const normalized = normalizeName(name);
    const clash = db
      .prepare("SELECT id FROM dishes WHERE normalizedName = ? AND archivedAt IS NULL AND id != ? LIMIT 1")
      .get(normalized, dishId) as { id: string } | undefined;
    if (clash) throw new ReyhanError(409, "Dieses Gericht ist schon gespeichert.");
    const effort = patch.effort ?? (existing.effort as DishEffort);
    if (!DISH_EFFORTS.has(effort)) throw new ReyhanError(400, "Der Aufwand ist ungültig.");
    db.prepare(
      `UPDATE dishes SET
        name = ?, normalizedName = ?, description = ?, tags = ?, effort = ?, prepMinutes = ?, cookMinutes = ?,
        servings = ?, favorite = ?, notes = ?, steps = ?, updatedAt = ?
       WHERE id = ?`,
    ).run(
      name,
      normalized,
      patch.description ?? existing.description,
      patch.tags !== undefined ? JSON.stringify(cleanStringArray(patch.tags)) : existing.tags,
      effort,
      patch.prepMinutes !== undefined ? patch.prepMinutes : existing.prepMinutes,
      patch.cookMinutes !== undefined ? patch.cookMinutes : existing.cookMinutes,
      patch.servings ?? existing.servings,
      patch.favorite !== undefined ? (patch.favorite ? 1 : 0) : existing.favorite,
      patch.notes !== undefined ? patch.notes : existing.notes,
      patch.steps !== undefined ? JSON.stringify(cleanSteps(patch.steps)) : existing.steps,
      nowIso(),
      dishId,
    );
    if (patch.ingredients !== undefined) writeDishIngredients(db, dishId, patch.ingredients);
    return rowToDish(db, dishRow(db, dishId)!);
  });
  return run();
}

export function deleteDish(db: Db, dishId: string): boolean {
  const result = db.prepare("UPDATE dishes SET archivedAt = ?, updatedAt = ? WHERE id = ? AND archivedAt IS NULL").run(
    nowIso(),
    nowIso(),
    dishId,
  );
  return result.changes > 0;
}

export function rateDish(db: Db, dishId: string, personId: PersonId, rating: number, note?: string | null): Dish | null {
  if (!dishRow(db, dishId)) return null;
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) throw new ReyhanError(400, "Die Bewertung muss zwischen 1 und 5 liegen.");
  const timestamp = nowIso();
  const rounded = Math.round(rating);
  db.prepare(
    `INSERT INTO dish_ratings (dishId, personId, rating, note, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(dishId, personId) DO UPDATE SET rating = excluded.rating, note = excluded.note, updatedAt = excluded.updatedAt`,
  ).run(dishId, personId, rounded, note ?? null, timestamp, timestamp);
  return getDish(db, dishId);
}

export function seedDishesFromHistory(db: Db, actor: PersonId): number {
  const run = db.transaction(() => {
    const names = new Map<string, { name: string; source: DishSource }>();
    const menus = db.prepare("SELECT days FROM menus ORDER BY createdAt ASC").all() as { days: string }[];
    for (const row of menus) {
      const menu = rowToMenu({ id: "", title: "", subtitle: "", days: row.days, createdBy: actor, createdAt: "", updatedAt: "" });
      for (const day of menu.days) {
        const key = normalizeName(day.dish);
        if (key && !names.has(key)) names.set(key, { name: day.dish, source: "reyhan" });
      }
    }
    const dinners = db
      .prepare(
        `SELECT what, COUNT(*) AS n FROM meals
         WHERE slot = 'abend' AND deletedAt IS NULL
         GROUP BY lower(trim(what)) HAVING COUNT(*) >= 2`,
      )
      .all() as { what: string; n: number }[];
    for (const dinner of dinners) {
      const key = normalizeName(dinner.what);
      if (key && !names.has(key)) names.set(key, { name: dinner.what, source: "nar" });
    }

    let created = 0;
    for (const candidate of names.values()) {
      if (dishRowByNormalizedName(db, normalizeName(candidate.name))) continue;
      createOrUpdateDish(db, actor, { name: candidate.name, source: candidate.source });
      created++;
    }
    return created;
  });
  return run();
}

interface FoodPrefRow {
  id: string;
  personId: string | null;
  kind: string;
  text: string;
  createdBy: string;
  createdAt: string;
}

function rowToFoodPref(row: FoodPrefRow): FoodPref {
  return {
    id: row.id,
    personId: row.personId,
    kind: PREF_KINDS.has(row.kind as FoodPrefKind) ? (row.kind as FoodPrefKind) : "preference",
    text: row.text,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

export function listFoodPrefs(db: Db): FoodPref[] {
  const rows = db.prepare("SELECT * FROM household_food_prefs ORDER BY createdAt ASC, rowid ASC").all() as FoodPrefRow[];
  return rows.map(rowToFoodPref);
}

export function addFoodPref(
  db: Db,
  actor: PersonId,
  input: { personId?: PersonId | null; kind: FoodPrefKind; text: string },
): FoodPref {
  if (!PREF_KINDS.has(input.kind)) throw new ReyhanError(400, "Die Art der Essensregel ist ungültig.");
  if (!input.text.trim()) throw new ReyhanError(400, "Bitte eine Essensregel angeben.");
  const normalizedText = normalizeName(input.text);
  const personId = input.personId ?? null;
  const existing = db
    .prepare(
      `SELECT * FROM household_food_prefs
       WHERE personId IS ? AND kind = ? AND normalizedText = ? ORDER BY createdAt ASC LIMIT 1`,
    )
    .get(personId, input.kind, normalizedText) as FoodPrefRow | undefined;
  if (existing) return rowToFoodPref(existing);
  const id = randomId();
  db.prepare(
    `INSERT INTO household_food_prefs (id, personId, kind, text, normalizedText, createdBy, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, personId, input.kind, input.text.trim(), normalizedText, actor, nowIso());
  const row = db.prepare("SELECT * FROM household_food_prefs WHERE id = ?").get(id) as FoodPrefRow;
  return rowToFoodPref(row);
}

export function deleteFoodPref(db: Db, id: string): boolean {
  return db.prepare("DELETE FROM household_food_prefs WHERE id = ?").run(id).changes > 0;
}

function rowToShoppingItem(row: ShoppingItemRow): ShoppingItem {
  return {
    id: row.id,
    name: row.name,
    qty: row.qty,
    category: row.category,
    checked: row.checked === 1,
    addedBy: row.addedBy,
    origin: row.origin === "plan" ? "plan" : "manual",
    sourceLabel: row.sourceLabel,
  };
}

function getReyhanShoppingList(db: Db, listId: string): ShoppingList | null {
  const row = db.prepare("SELECT * FROM shopping_lists WHERE id = ?").get(listId) as ShoppingListRow | undefined;
  if (!row) return null;
  const items = db.prepare("SELECT * FROM shopping_items WHERE listId = ? ORDER BY rowid ASC").all(listId) as ShoppingItemRow[];
  return {
    id: row.id,
    title: row.title,
    items: items.map(rowToShoppingItem),
    approvedBy: row.approvedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function latestShoppingListRow(db: Db): ShoppingListRow | null {
  const row = db.prepare("SELECT * FROM shopping_lists ORDER BY createdAt DESC, rowid DESC LIMIT 1").get() as
    | ShoppingListRow
    | undefined;
  return row ?? null;
}

function createShoppingList(db: Db, actor: PersonId): ShoppingListRow {
  const id = randomId();
  const timestamp = nowIso();
  db.prepare(
    `INSERT INTO shopping_lists (id, title, botId, approvedBy, createdBy, createdAt, updatedAt)
     VALUES (?, 'Einkaufsliste', 'reyhan', ?, ?, ?, ?)`,
  ).run(id, actor, actor, timestamp, timestamp);
  return db.prepare("SELECT * FROM shopping_lists WHERE id = ?").get(id) as ShoppingListRow;
}

function normalizeUnit(unit: string | null): string {
  return unit ? normalizeName(unit) : "";
}

function requirementKey(name: string, unit: string | null, category: string): string {
  return `${normalizeName(name)}|${normalizeUnit(unit)}|${normalizeName(category || "Sonstiges")}`;
}

interface RequirementSource {
  slotId: string;
  dishId: string | null;
  date: string | null;
}

interface ShoppingRequirement {
  key: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  display: string | null;
  category: string;
  qty: string | null;
  sources: Map<string, RequirementSource>;
}

function formatQuantity(quantity: number): string {
  const rounded = Math.round(quantity * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(".", ",");
}

function computeQty(quantity: number | null, unit: string | null, display: string | null): string | null {
  if (quantity !== null) return `${formatQuantity(quantity)}${unit ? ` ${unit}` : ""}`;
  return display;
}

function mergeQty(existing: ShoppingRequirement, ingredient: DishIngredient): void {
  if (ingredient.quantity !== null) {
    existing.quantity = (existing.quantity ?? 0) + ingredient.quantity;
    if (!existing.unit && ingredient.unit) existing.unit = ingredient.unit;
  } else if (existing.quantity === null && !existing.display && ingredient.display) {
    existing.display = ingredient.display;
  }
  existing.qty = computeQty(existing.quantity, existing.unit, existing.display);
}

function ingredientsForSlot(db: Db, slot: MealSlotRow): { ingredients: DishIngredient[]; dishId: string | null } {
  const explicit = ingredientsFromJson(slot.ingredientsJson);
  const dish = matchingDishForSlot(db, slot);
  if (explicit !== null) return { ingredients: explicit, dishId: dish?.id ?? slot.dishId };
  if (dish) return { ingredients: ingredientsForDish(db, dish.id), dishId: dish.id };
  return { ingredients: [], dishId: slot.dishId };
}

function collectShoppingRequirements(db: Db, planId: string, from: string, to: string): Map<string, ShoppingRequirement> {
  const rows = db
    .prepare(
      `SELECT * FROM meal_slots WHERE planId = ? AND status = 'planned'
       ORDER BY CASE WHEN date IS NULL THEN 1 ELSE 0 END, date ASC, position ASC, id ASC`,
    )
    .all(planId) as MealSlotRow[];
  const requirements = new Map<string, ShoppingRequirement>();
  for (const slot of rows) {
    if (slot.date !== null && (slot.date < from || slot.date > to)) continue;
    const { ingredients, dishId } = ingredientsForSlot(db, slot);
    for (const ingredient of ingredients) {
      if (ingredient.optional === true) continue;
      const key = requirementKey(ingredient.name, ingredient.unit, ingredient.category);
      let requirement = requirements.get(key);
      if (!requirement) {
        requirement = {
          key,
          name: ingredient.name,
          quantity: null,
          unit: ingredient.unit,
          display: null,
          category: ingredient.category || "Sonstiges",
          qty: null,
          sources: new Map(),
        };
        requirements.set(key, requirement);
      }
      mergeQty(requirement, ingredient);
      requirement.sources.set(slot.id, { slotId: slot.id, dishId, date: slot.date });
    }
  }
  return requirements;
}

function parseQtyText(qty: string | null): { quantity: number | null; unit: string | null } {
  if (!qty) return { quantity: null, unit: null };
  const match = qty.trim().match(/^(\d+(?:[.,]\d+)?)\s*([^\d\s].*)?$/);
  if (!match) return { quantity: null, unit: null };
  const quantity = Number(match[1]!.replace(",", "."));
  const unit = match[2]?.trim() || null;
  return { quantity: Number.isFinite(quantity) ? quantity : null, unit };
}

function normalizedQty(qty: string | null): string {
  return normalizeName(qty ?? "");
}

function sameQty(a: string | null, b: string | null): boolean {
  const pa = parseQtyText(a);
  const pb = parseQtyText(b);
  if (pa.quantity !== null && pb.quantity !== null) {
    return Math.abs(pa.quantity - pb.quantity) < 0.0001 && normalizeUnit(pa.unit) === normalizeUnit(pb.unit);
  }
  return normalizedQty(a) === normalizedQty(b);
}

function keyForItem(item: ShoppingItemRow): string {
  const parsed = parseQtyText(item.qty);
  return requirementKey(item.name, parsed.unit, item.category);
}

function looseKey(name: string, category: string): string {
  return `${normalizeName(name)}|${normalizeName(category || "Sonstiges")}`;
}

function findItemForRequirement(
  requirement: ShoppingRequirement,
  byKey: Map<string, ShoppingItemRow>,
  items: ShoppingItemRow[],
): ShoppingItemRow | undefined {
  const exact = byKey.get(requirement.key);
  if (exact) return exact;
  const wanted = looseKey(requirement.name, requirement.category);
  return items.find((item) => looseKey(item.name, item.category) === wanted);
}

function sourceLabel(requirement: ShoppingRequirement): string | null {
  const sources = [...requirement.sources.values()].sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  const labels: string[] = [];
  for (const source of sources) {
    const label = source.date ? weekdayShort(source.date) : "Pool";
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels.length ? labels.join(" · ") : null;
}

function shoppingItemRows(db: Db, listId: string): ShoppingItemRow[] {
  return db.prepare("SELECT * FROM shopping_items WHERE listId = ? ORDER BY rowid ASC").all(listId) as ShoppingItemRow[];
}

function emptyDiff(planId: string, listId: string | null): ShoppingReconcileDiff {
  return { listId, planId, add: [], update: [], remove: [], keep: [], unresolvedPastSlots: [] };
}

export function previewShoppingReconcile(
  db: Db,
  planId: string,
  opts?: { listId?: string; from?: string; to?: string },
): ShoppingReconcileDiff {
  if (!planRow(db, planId)) throw new ReyhanError(404, "Essensplan nicht gefunden.");
  const today = todayBerlin();
  const from = opts?.from ?? today;
  const to = opts?.to ?? addDaysToDate(today, 7);
  requireDate(from, "Das Startdatum");
  requireDate(to, "Das Enddatum");
  if (to < from) throw new ReyhanError(400, "Das Enddatum liegt vor dem Startdatum.");

  const listRow = opts?.listId
    ? (db.prepare("SELECT * FROM shopping_lists WHERE id = ?").get(opts.listId) as ShoppingListRow | undefined)
    : latestShoppingListRow(db);
  if (opts?.listId && !listRow) throw new ReyhanError(404, "Einkaufsliste nicht gefunden.");
  const diff = emptyDiff(planId, listRow?.id ?? null);
  const requirements = collectShoppingRequirements(db, planId, from, to);

  const past = db
    .prepare(
      `SELECT id, date, title FROM meal_slots
       WHERE planId = ? AND status = 'planned' AND date IS NOT NULL AND date < ?
       ORDER BY date ASC, position ASC`,
    )
    .all(planId, today) as { id: string; date: string; title: string }[];
  diff.unresolvedPastSlots = past.map((slot) => ({ slotId: slot.id, date: slot.date, title: slot.title }));

  if (!listRow) {
    diff.add = [...requirements.values()].map((requirement) => ({
      name: requirement.name,
      qty: requirement.qty,
      category: requirement.category,
      reason: "fehlt auf der Liste",
    }));
    return diff;
  }

  const items = shoppingItemRows(db, listRow.id);
  const byKey = new Map<string, ShoppingItemRow>();
  for (const item of items) {
    const key = keyForItem(item);
    if (!byKey.has(key)) byKey.set(key, item);
  }
  const matchedItems = new Set<string>();

  for (const requirement of requirements.values()) {
    const found = findItemForRequirement(requirement, byKey, items);
    const item = found && !matchedItems.has(found.id) ? found : undefined;
    if (!item) {
      diff.add.push({
        name: requirement.name,
        qty: requirement.qty,
        category: requirement.category,
        reason: "fehlt auf der Liste",
      });
      continue;
    }
    matchedItems.add(item.id);
    if (item.checked === 1) {
      diff.keep.push({
        itemId: item.id,
        name: item.name,
        qty: item.qty,
        category: item.category,
        reason: "schon abgehakt",
      });
      continue;
    }
    const origin = item.origin === "plan" ? "plan" : "manual";
    if (!sameQty(item.qty, requirement.qty)) {
      diff.update.push({
        itemId: item.id,
        name: requirement.name,
        qty: requirement.qty,
        oldQty: item.qty,
        category: requirement.category,
        reason: "Menge hat sich geändert",
      });
    } else {
      diff.keep.push({
        itemId: item.id,
        name: item.name,
        qty: item.qty,
        category: item.category,
        reason: origin === "manual" ? "manuell hinzugefügt" : "passt zum Plan",
      });
    }
  }

  for (const item of items) {
    if (matchedItems.has(item.id)) continue;
    if (item.checked === 1) {
      diff.keep.push({ itemId: item.id, name: item.name, qty: item.qty, category: item.category, reason: "schon abgehakt" });
    } else if (item.origin !== "plan") {
      diff.keep.push({
        itemId: item.id,
        name: item.name,
        qty: item.qty,
        category: item.category,
        reason: "manuell hinzugefügt",
      });
    } else {
      diff.remove.push({
        itemId: item.id,
        name: item.name,
        qty: item.qty,
        category: item.category,
        reason: "nicht mehr im Plan",
      });
    }
  }
  return diff;
}

function touchShoppingList(db: Db, listId: string): void {
  db.prepare("UPDATE shopping_lists SET updatedAt = ? WHERE id = ?").run(nowIso(), listId);
}

function insertPlanShoppingItem(
  db: Db,
  listId: string,
  actor: PersonId,
  requirement: ShoppingRequirement,
): string {
  const id = randomId();
  db.prepare(
    `INSERT INTO shopping_items (id, listId, name, qty, category, checked, addedBy, createdAt, origin, normalizedName, sourceLabel)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'plan', ?, ?)`,
  ).run(
    id,
    listId,
    requirement.name,
    requirement.qty,
    requirement.category,
    actor,
    nowIso(),
    normalizeName(requirement.name),
    sourceLabel(requirement),
  );
  return id;
}

function rebuildShoppingSources(db: Db, listId: string, planId: string, requirements: Map<string, ShoppingRequirement>): void {
  db.prepare(
    `DELETE FROM shopping_item_sources
     WHERE planId = ? AND itemId IN (SELECT id FROM shopping_items WHERE listId = ?)`,
  ).run(planId, listId);
  const items = shoppingItemRows(db, listId);
  const byKey = new Map<string, ShoppingItemRow>();
  for (const item of items) {
    const key = keyForItem(item);
    if (!byKey.has(key)) byKey.set(key, item);
  }
  const timestamp = nowIso();
  const insert = db.prepare(
    `INSERT INTO shopping_item_sources (id, itemId, planId, slotId, dishId, normalizedName, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const requirement of requirements.values()) {
    const item = findItemForRequirement(requirement, byKey, items);
    if (!item) continue;
    db.prepare("UPDATE shopping_items SET normalizedName = ?, sourceLabel = ? WHERE id = ?").run(
      normalizeName(requirement.name),
      sourceLabel(requirement),
      item.id,
    );
    for (const source of requirement.sources.values()) {
      insert.run(randomId(), item.id, planId, source.slotId, source.dishId, normalizeName(requirement.name), timestamp);
    }
  }
}

export function applyShoppingReconcile(
  db: Db,
  planId: string,
  actor: PersonId,
  opts?: { listId?: string; from?: string; to?: string; mode?: "all" | "add_only" },
): { list: ShoppingList; diff: ShoppingReconcileDiff } {
  const run = db.transaction(() => {
    if (!planRow(db, planId)) throw new ReyhanError(404, "Essensplan nicht gefunden.");
    let listRow = opts?.listId
      ? (db.prepare("SELECT * FROM shopping_lists WHERE id = ?").get(opts.listId) as ShoppingListRow | undefined)
      : latestShoppingListRow(db);
    if (opts?.listId && !listRow) throw new ReyhanError(404, "Einkaufsliste nicht gefunden.");
    if (!listRow) listRow = createShoppingList(db, actor);

    const diff = previewShoppingReconcile(db, planId, { listId: listRow.id, from: opts?.from, to: opts?.to });
    const today = todayBerlin();
    const requirements = collectShoppingRequirements(db, planId, opts?.from ?? today, opts?.to ?? addDaysToDate(today, 7));
    const mode = opts?.mode ?? "all";
    if (!["all", "add_only"].includes(mode)) throw new ReyhanError(400, "Der Abgleichmodus ist ungültig.");

    for (const requirement of requirements.values()) {
      const missing = diff.add.some(
        (entry) =>
          normalizeName(entry.name) === normalizeName(requirement.name) &&
          normalizeName(entry.category) === normalizeName(requirement.category) &&
          normalizedQty(entry.qty) === normalizedQty(requirement.qty),
      );
      if (missing) insertPlanShoppingItem(db, listRow.id, actor, requirement);
    }
    if (mode === "all") {
      for (const entry of diff.update) {
        if (!entry.itemId) continue;
        db.prepare(
          `UPDATE shopping_items SET name = ?, qty = ?, category = ?, normalizedName = ?, sourceLabel = ?
           WHERE id = ? AND listId = ?`,
        ).run(
          entry.name,
          entry.qty,
          entry.category,
          normalizeName(entry.name),
          null,
          entry.itemId,
          listRow.id,
        );
      }
      for (const entry of diff.remove) {
        if (!entry.itemId) continue;
        db.prepare("DELETE FROM shopping_item_sources WHERE itemId = ?").run(entry.itemId);
        db.prepare("DELETE FROM shopping_items WHERE id = ? AND listId = ?").run(entry.itemId, listRow.id);
      }
    }
    rebuildShoppingSources(db, listRow.id, planId, requirements);
    touchShoppingList(db, listRow.id);
    const list = getReyhanShoppingList(db, listRow.id)!;
    return { list, diff };
  });
  return run();
}

export function addIngredientsToShopping(
  db: Db,
  actor: PersonId,
  items: {
    name: string;
    qty?: string | null;
    category?: string;
    sourceLabel?: string;
    dishId?: string | null;
    slotId?: string | null;
  }[],
): ShoppingList {
  if (!Array.isArray(items) || !items.length) throw new ReyhanError(400, "Bitte mindestens eine Zutat angeben.");
  const run = db.transaction(() => {
    let listRow = latestShoppingListRow(db);
    if (!listRow) listRow = createShoppingList(db, actor);
    const timestamp = nowIso();
    const insert = db.prepare(
      `INSERT INTO shopping_items (id, listId, name, qty, category, checked, addedBy, createdAt, origin, normalizedName, sourceLabel)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    );
    const insertSource = db.prepare(
      `INSERT INTO shopping_item_sources (id, itemId, planId, slotId, dishId, normalizedName, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const input of items) {
      if (!input || typeof input.name !== "string" || !input.name.trim()) {
        throw new ReyhanError(400, "Jede Zutat braucht einen Namen.");
      }
      const name = input.name.trim();
      const normalized = normalizeName(name);
      const existingItems = db.prepare("SELECT * FROM shopping_items WHERE listId = ?").all(listRow.id) as ShoppingItemRow[];
      const item = existingItems.find((row) => normalizeName(row.name) === normalized);
      let itemId: string;
      if (item) {
        itemId = item.id;
        db.prepare("UPDATE shopping_items SET normalizedName = ?, sourceLabel = COALESCE(sourceLabel, ?) WHERE id = ?").run(
          normalized,
          input.sourceLabel ?? null,
          itemId,
        );
      } else {
        itemId = randomId();
        const origin = input.dishId || input.slotId || input.sourceLabel ? "plan" : "manual";
        insert.run(
          itemId,
          listRow.id,
          name,
          input.qty?.trim() || null,
          input.category?.trim() || "Sonstiges",
          actor,
          timestamp,
          origin,
          normalized,
          input.sourceLabel ?? null,
        );
      }
      if (input.dishId || input.slotId) {
        const slot = input.slotId
          ? (db.prepare("SELECT planId FROM meal_slots WHERE id = ?").get(input.slotId) as { planId: string } | undefined)
          : undefined;
        const existingSource = db
          .prepare(
            `SELECT id FROM shopping_item_sources
             WHERE itemId = ? AND planId IS ? AND slotId IS ? AND dishId IS ? AND normalizedName = ? LIMIT 1`,
          )
          .get(itemId, slot?.planId ?? null, input.slotId ?? null, input.dishId ?? null, normalized) as { id: string } | undefined;
        if (!existingSource) {
          insertSource.run(randomId(), itemId, slot?.planId ?? null, input.slotId ?? null, input.dishId ?? null, normalized, timestamp);
        }
      }
    }
    touchShoppingList(db, listRow.id);
    return getReyhanShoppingList(db, listRow.id)!;
  });
  return run();
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function jsonError(c: Context<AppEnv>, error: unknown) {
  if (error instanceof ReyhanError) return c.json({ error: error.message }, error.status);
  return c.json({ error: "Etwas ist schiefgelaufen." }, 500);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return stringValue(value);
}

function slotInputFromBody(value: unknown): MealSlotInput | null {
  if (typeof value !== "object" || value === null) return null;
  const o = value as Record<string, unknown>;
  const title = stringValue(o.title);
  if (!title) return null;
  const date = o.date === null ? null : stringValue(o.date) ?? null;
  return {
    date,
    slot: stringValue(o.slot) as MealPlanSlotKind | undefined,
    title,
    dishId: nullableString(o.dishId),
    time: nullableString(o.time),
    note: nullableString(o.note),
    tags: Array.isArray(o.tags) ? o.tags.filter((tag): tag is string => typeof tag === "string") : undefined,
    ingredients: Array.isArray(o.ingredients) ? (o.ingredients as Omit<DishIngredient, "position">[]) : undefined,
    replace: o.replace === true,
  };
}

export function registerReyhan(app: Hono<AppEnv>, deps: FeatureDeps): void {
  const { db } = deps;

  app.get("/api/reyhan/plan/current", (c) => {
    try {
      return c.json(getActiveMealPlan(db, c.req.query("date") ?? undefined));
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/plans", async (c) => {
    try {
      const body = await readJson(c);
      const title = stringValue(body?.title);
      const startDate = stringValue(body?.startDate);
      if (!body || !title || !startDate) return c.json({ error: "Bitte Titel und Startdatum angeben." }, 400);
      const slots = Array.isArray(body.slots) ? body.slots.map(slotInputFromBody) : [];
      if (slots.some((slot) => slot === null)) return c.json({ error: "Die Essen sind ungültig." }, 400);
      const plan = createMealPlan(db, c.get("person").id, {
        title,
        subtitle: stringValue(body.subtitle),
        startDate,
        endDate: nullableString(body.endDate) ?? null,
        slots: slots as MealSlotInput[],
      });
      return c.json(plan, 201);
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/plans/:planId/slots", async (c) => {
    try {
      const body = await readJson(c);
      if (!body) return c.json({ error: "Ungültige Anfrage." }, 400);
      const rawSlots = Array.isArray(body.slots) ? body.slots : [body];
      const slots = rawSlots.map(slotInputFromBody);
      if (!slots.length || slots.some((slot) => slot === null)) return c.json({ error: "Die Essen sind ungültig." }, 400);
      return c.json(upsertMealSlots(db, c.req.param("planId"), c.get("person").id, slots as MealSlotInput[]));
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.patch("/api/reyhan/plans/:planId/slots/:slotId", async (c) => {
    try {
      const body = await readJson(c);
      if (!body) return c.json({ error: "Ungültige Anfrage." }, 400);
      const patch: Parameters<typeof updateMealSlot>[4] = {};
      if ("title" in body) patch.title = stringValue(body.title);
      if ("dishId" in body) patch.dishId = nullableString(body.dishId) ?? null;
      if ("date" in body) patch.date = body.date === null ? null : stringValue(body.date);
      if ("time" in body) patch.time = nullableString(body.time) ?? null;
      if ("status" in body) patch.status = stringValue(body.status) as MealSlotStatus | undefined;
      if ("actualText" in body) patch.actualText = nullableString(body.actualText) ?? null;
      if ("note" in body) patch.note = nullableString(body.note) ?? null;
      if ("tags" in body && Array.isArray(body.tags)) {
        patch.tags = body.tags.filter((tag): tag is string => typeof tag === "string");
      }
      if ("ingredients" in body && Array.isArray(body.ingredients)) {
        patch.ingredients = body.ingredients as Omit<DishIngredient, "position">[];
      }
      return c.json(updateMealSlot(db, c.req.param("planId"), c.req.param("slotId"), c.get("person").id, patch));
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.delete("/api/reyhan/plans/:planId/slots/:slotId", (c) => {
    try {
      return c.json(deleteMealSlot(db, c.req.param("planId"), c.req.param("slotId"), c.get("person").id));
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/plans/:planId/slots/:slotId/move", async (c) => {
    try {
      const body = await readJson(c);
      if (!body || (!("date" in body) && !("targetDate" in body))) return c.json({ error: "Bitte ein Zieldatum angeben." }, 400);
      const rawDate = "date" in body ? body.date : body.targetDate;
      const date = rawDate === null ? null : stringValue(rawDate);
      if (date === undefined) return c.json({ error: "Bitte ein gültiges Zieldatum angeben." }, 400);
      return c.json(
        moveMealSlot(db, c.req.param("planId"), c.req.param("slotId"), c.get("person").id, {
          date,
          mode: stringValue(body.mode) as "move" | "swap" | "replace" | undefined,
        }),
      );
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/plans/:planId/slots/swap", async (c) => {
    try {
      const body = await readJson(c);
      const a = stringValue(body?.slotAId) ?? stringValue(body?.a);
      const b = stringValue(body?.slotBId) ?? stringValue(body?.b);
      if (!body || !a || !b) return c.json({ error: "Bitte zwei Essen angeben." }, 400);
      return c.json(swapMealSlots(db, c.req.param("planId"), a, b, c.get("person").id));
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/plans/:planId/slots/:slotId/log-actual", async (c) => {
    try {
      const body = await readJson(c);
      if (!body) return c.json({ error: "Ungültige Anfrage." }, 400);
      return c.json(
        logActualMeal(db, c.req.param("planId"), c.req.param("slotId"), c.get("person").id, {
          status: body.status as LogActualMealRequest["status"],
          actualText: nullableString(body.actualText),
          bumpMode: stringValue(body.bumpMode) as LogActualMealRequest["bumpMode"],
          bumpDate: nullableString(body.bumpDate),
          logToNar: body.logToNar === true,
          hasLeftovers: body.hasLeftovers === true,
        }),
      );
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/plans/:planId/undo", (c) => {
    try {
      return c.json(undoLastPlanEvent(db, c.req.param("planId"), c.get("person").id));
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.get("/api/reyhan/dishes", (c) => {
    try {
      return c.json(
        listDishes(db, {
          q: c.req.query("q") ?? undefined,
          tag: c.req.query("tag") ?? undefined,
          favorite: c.req.query("favorite") === undefined ? undefined : c.req.query("favorite") === "true",
          effort: c.req.query("effort") as DishEffort | undefined,
        }),
      );
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/dishes", async (c) => {
    try {
      const body = await readJson(c);
      const name = stringValue(body?.name);
      if (!body || !name) return c.json({ error: "Bitte einen Gerichtenamen angeben." }, 400);
      return c.json(
        createOrUpdateDish(db, c.get("person").id, { ...(body as unknown as CreateDishRequest), name }),
        201,
      );
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.get("/api/reyhan/dishes/:dishId", (c) => {
    try {
      const dish = getDish(db, c.req.param("dishId"));
      if (!dish) return c.json({ error: "Gericht nicht gefunden." }, 404);
      return c.json(dish);
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.patch("/api/reyhan/dishes/:dishId", async (c) => {
    try {
      const body = await readJson(c);
      if (!body) return c.json({ error: "Ungültige Anfrage." }, 400);
      const dish = updateDish(db, c.req.param("dishId"), body as unknown as UpdateDishRequest);
      if (!dish) return c.json({ error: "Gericht nicht gefunden." }, 404);
      return c.json(dish);
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.delete("/api/reyhan/dishes/:dishId", (c) => {
    try {
      if (!deleteDish(db, c.req.param("dishId"))) return c.json({ error: "Gericht nicht gefunden." }, 404);
      return c.body(null, 204);
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/dishes/:dishId/rating", async (c) => {
    try {
      const body = await readJson(c);
      const rating = typeof body?.rating === "number" ? body.rating : Number(body?.rating);
      if (!body || !Number.isFinite(rating)) return c.json({ error: "Bitte eine Bewertung angeben." }, 400);
      const dish = rateDish(db, c.req.param("dishId"), c.get("person").id, rating, nullableString(body.note) ?? null);
      if (!dish) return c.json({ error: "Gericht nicht gefunden." }, 404);
      return c.json(dish);
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/dishes/seed", (c) => {
    try {
      return c.json({ created: seedDishesFromHistory(db, c.get("person").id) });
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.get("/api/reyhan/prefs", (c) => {
    try {
      return c.json(listFoodPrefs(db));
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/prefs", async (c) => {
    try {
      const body = await readJson(c);
      const text = stringValue(body?.text);
      const kind = stringValue(body?.kind) as FoodPrefKind | undefined;
      if (!body || !text || !kind) return c.json({ error: "Bitte Art und Text angeben." }, 400);
      return c.json(
        addFoodPref(db, c.get("person").id, { personId: nullableString(body.personId) ?? null, kind, text }),
        201,
      );
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.delete("/api/reyhan/prefs/:id", (c) => {
    try {
      if (!deleteFoodPref(db, c.req.param("id"))) return c.json({ error: "Essensregel nicht gefunden." }, 404);
      return c.body(null, 204);
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/shopping/reconcile", async (c) => {
    try {
      const body = await readJson(c);
      if (!body) return c.json({ error: "Ungültige Anfrage." }, 400);
      const planId = stringValue(body.planId) ?? getActiveMealPlan(db)?.id;
      if (!planId) return c.json({ error: "Essensplan nicht gefunden." }, 404);
      const opts = {
        listId: stringValue(body.listId),
        from: stringValue(body.from),
        to: stringValue(body.to),
      };
      const mode = stringValue(body.mode) ?? "preview";
      if (mode === "preview") return c.json(previewShoppingReconcile(db, planId, opts));
      if (mode === "apply" || mode === "add_only") {
        return c.json(
          applyShoppingReconcile(db, planId, c.get("person").id, { ...opts, mode: mode === "add_only" ? "add_only" : "all" }),
        );
      }
      return c.json({ error: "Der Abgleichmodus ist ungültig." }, 400);
    } catch (error) {
      return jsonError(c, error);
    }
  });

  app.post("/api/reyhan/shopping/add-ingredients", async (c) => {
    try {
      const body = await readJson(c);
      if (!body || !Array.isArray(body.items)) return c.json({ error: "Bitte eine Zutatenliste angeben." }, 400);
      return c.json(
        addIngredientsToShopping(
          db,
          c.get("person").id,
          body.items as {
            name: string;
            qty?: string | null;
            category?: string;
            sourceLabel?: string;
            dishId?: string | null;
            slotId?: string | null;
          }[],
        ),
      );
    } catch (error) {
      return jsonError(c, error);
    }
  });
}
