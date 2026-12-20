import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { CreateDishRequest, ImportRecipeResponse, Person, SlotAlternativeOption } from "../shared/types";
import { openDb, type Db } from "./db";
import type { Llm } from "./llm";
import { buildShareRecipeShortcut, buildTimerShortcut } from "./shortcut";
import {
  extractRecipeJsonLd,
  extractSourceFromUrl,
  recipeTextFromJsonLd,
  registerRecipeImport,
  sanitizeExtractedRecipe,
  validatePublicHttpUrl,
} from "./features/recipe-import";
import type { AppEnv } from "./features/types";

const person: Person = {
  id: "deniz",
  name: "Deniz",
  role: "admin",
  simpleMode: false,
  locale: "de",
  textSize: "normal",
};

let db: Db;
let app: Hono<AppEnv>;
const prevYtDlp = process.env.YAREN_RECIPE_YTDLP;
const prevUnsigned = process.env.YAREN_SHORTCUT_UNSIGNED;

function migrateReyhanTestSchema(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      normalizedName TEXT NOT NULL,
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
      updatedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dish_ingredients (
      dishId TEXT NOT NULL,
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
    CREATE TABLE IF NOT EXISTS dish_ratings (
      dishId TEXT NOT NULL,
      personId TEXT NOT NULL,
      rating INTEGER NOT NULL,
      note TEXT,
      updatedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS household_food_prefs (
      id TEXT PRIMARY KEY,
      personId TEXT,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      createdBy TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meal_plans (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      startDate TEXT NOT NULL,
      endDate TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      revision INTEGER NOT NULL DEFAULT 1,
      createdBy TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meal_slots (
      id TEXT PRIMARY KEY,
      planId TEXT NOT NULL,
      date TEXT,
      weekday TEXT,
      slot TEXT NOT NULL DEFAULT 'abend',
      title TEXT NOT NULL,
      dishId TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1,
      createdBy TEXT NOT NULL,
      updatedBy TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `);
}

function makeLlm(payload: unknown): Llm {
  return {
    models: { fast: "fast-model", chat: "chat-model" },
    json: vi.fn(async () => JSON.stringify(payload)),
    chat: vi.fn(async () => ({ role: "assistant" as const, content: "" })),
    stream: async function* () {
      yield "";
    },
  } as Llm;
}

function createRecipePayload(): unknown {
  return {
    name: "Pasta mit Hähnchen",
    description: "Schnelle Pfanne mit parallel kochender Pasta",
    servings: "2",
    prepMinutes: "8",
    cookMinutes: "12",
    effort: "quick",
    tags: ["schnell", "familie"],
    ingredients: [
      { quantity: "180", unit: "g", name: "Pasta", category: "Vorrat" },
      { quantity: 250, unit: "g", name: "Hähnchenbrust", category: "Fleisch & Fisch" },
      { quantity: null, unit: null, name: "Salz", display: "Salz", category: "Vorrat" },
    ],
    steps: [
      {
        track: "Topf",
        title: "Pasta kochen",
        instruction: "Pasta in Salzwasser 9 Minuten kochen.",
        parallelHint: "Währenddessen Hähnchen braten",
        ingredients: ["Pasta", "Salz"],
        timerSeconds: "540",
        timerLabel: "Pasta",
        startMinute: 0,
        durationMinute: 9,
      },
      {
        track: "Pfanne",
        title: "Hähnchen anbraten",
        instruction: "Hähnchen 6 Minuten goldbraun anbraten.",
        parallelHint: "Läuft parallel zur Pasta",
        ingredients: ["Hähnchenbrust"],
        timerSeconds: 360,
        timerLabel: "Hähnchen",
        startMinute: 2,
        durationMinute: 6,
      },
    ],
  };
}

beforeEach(() => {
  process.env.YAREN_RECIPE_YTDLP = "0";
  process.env.YAREN_SHORTCUT_UNSIGNED = "1";
  db = openDb(":memory:");
  migrateReyhanTestSchema(db);
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("person", person);
    await next();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (prevYtDlp === undefined) delete process.env.YAREN_RECIPE_YTDLP;
  else process.env.YAREN_RECIPE_YTDLP = prevYtDlp;
  if (prevUnsigned === undefined) delete process.env.YAREN_SHORTCUT_UNSIGNED;
  else process.env.YAREN_SHORTCUT_UNSIGNED = prevUnsigned;
  db.close();
});

describe("recipe shortcuts", () => {
  it("builds a timer shortcut plist with number detection, fallback ask and timer action", async () => {
    const xml = (await buildTimerShortcut()).toString("utf8");
    expect(xml).toContain("WFWorkflowActions");
    expect(xml).toContain("Yaren Timer");
    expect(xml).toContain("is.workflow.actions.detect.number");
    expect(xml).toContain("is.workflow.actions.conditional");
    expect(xml).toContain("is.workflow.actions.ask");
    expect(xml).toContain("is.workflow.actions.timer.start");
    expect(xml).toContain("WFDuration");
    expect(xml).toContain("<string>min</string>");
  });

  it("builds a share-sheet shortcut that opens the encoded Reyhan import URL", async () => {
    const xml = (await buildShareRecipeShortcut("https://yaren.local")).toString("utf8");
    expect(xml).toContain("An Reyhan senden");
    expect(xml).toContain("ActionExtension");
    expect(xml).toContain("WFURLContentItem");
    expect(xml).toContain("WFStringContentItem");
    expect(xml).toContain("is.workflow.actions.urlencode");
    expect(xml).toContain("is.workflow.actions.openurl");
    expect(xml).toContain("https://yaren.local/menu?import=");
  });
});

describe("source extraction", () => {
  it("rejects local, private and non-HTTP URLs before fetching", async () => {
    for (const url of ["http://127.0.0.1", "http://192.168.1.1", "http://localhost", "file:///etc/passwd"]) {
      expect(validatePublicHttpUrl(url).ok).toBe(false);
      const extracted = await extractSourceFromUrl(url);
      expect(extracted.ok).toBe(false);
    }
  });

  it("extracts a schema.org Recipe from JSON-LD", () => {
    const html = `<html><head><script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Recipe","name":"Linsensuppe","author":{"@type":"Person","name":"Ayse"},
       "description":"Einfache Suppe","recipeIngredient":["250 g rote Linsen","1 Zwiebel"],
       "recipeInstructions":[{"@type":"HowToStep","text":"Zwiebel anschwitzen"},{"@type":"HowToStep","text":"20 Minuten kochen"}]}
    </script></head><body>noise</body></html>`;
    const recipe = extractRecipeJsonLd(html);
    expect(recipe?.name).toBe("Linsensuppe");
    const text = recipeTextFromJsonLd(recipe!);
    expect(text).toContain("250 g rote Linsen");
    expect(text).toContain("20 Minuten kochen");
    expect(text).toContain("Autor: Ayse");
  });
});

describe("sanitizeExtractedRecipe", () => {
  it("normalizes quantities, categories, parallel tracks, timers and defaults", () => {
    const recipe = sanitizeExtractedRecipe({
      name: "  Bulgurpfanne  ",
      servings: "4",
      prepMinutes: "10",
      cookMinutes: "bad",
      effort: "impossible",
      tags: ["Schnell", "schnell", "veggie"],
      ingredients: [
        { quantity: "250", unit: "g", name: "bulgur", category: "wrong" },
        { quantity: "1 1/2", unit: "EL", name: "Olivenöl", category: "Vorrat" },
        { name: "", quantity: 2 },
      ],
      steps: [
        {
          track: "Topf",
          instruction: "Bulgur zugedeckt garen.",
          timerMinutes: 12,
          timerLabel: "Bulgur",
          startMinute: "0",
          durationMinutes: "12",
          parallelHint: "Inzwischen Gemüse schneiden",
          ingredients: ["bulgur"],
        },
      ],
    });
    expect(recipe.name).toBe("Bulgurpfanne");
    expect(recipe.servings).toBe(4);
    expect(recipe.effort).toBe("quick");
    expect(recipe.tags).toEqual(["schnell", "veggie"]);
    expect(recipe.ingredients).toHaveLength(2);
    expect(recipe.ingredients?.[0]).toMatchObject({ quantity: 250, unit: "g", category: "Sonstiges" });
    expect(recipe.ingredients?.[1]?.quantity).toBe(1.5);
    expect(recipe.steps?.[0]).toMatchObject({
      track: "Topf",
      timerSeconds: 720,
      timerLabel: "Bulgur",
      startMinute: 0,
      durationMinute: 12,
      parallelHint: "Inzwischen Gemüse schneiden",
    });
  });
});

describe("recipe import route", () => {
  it("turns pasted caption text into a structured recipe with parallel steps and timers", async () => {
    registerRecipeImport(app, { db, llm: makeLlm(createRecipePayload()), now: () => new Date("2026-12-06T12:00:00+01:00") });
    const res = await app.request("/api/reyhan/import-recipe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Pasta mit Hähnchen: 180 g Pasta, 250 g Hähnchen. Pasta 9 Minuten kochen." }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ImportRecipeResponse;
    expect(body.needsFallback).toBeUndefined();
    const preview = body.preview as CreateDishRequest;
    expect(preview.name).toBe("Pasta mit Hähnchen");
    expect(preview.ingredients?.[0]).toMatchObject({ quantity: 180, unit: "g", name: "Pasta" });
    expect(preview.steps).toHaveLength(2);
    expect(preview.steps?.map((s) => s.track)).toEqual(["Topf", "Pfanne"]);
    expect(preview.steps?.[0]?.timerSeconds).toBe(540);
    expect(preview.steps?.[1]?.startMinute).toBe(2);
  });

  it("saves an imported recipe into dishes and ingredients when save is true", async () => {
    registerRecipeImport(app, { db, llm: makeLlm(createRecipePayload()), now: () => new Date("2026-12-06T12:00:00+01:00") });
    const res = await app.request("/api/reyhan/import-recipe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Pasta Rezept", save: true }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ImportRecipeResponse;
    expect(body.dish?.name).toBe("Pasta mit Hähnchen");
    expect(body.dish?.ingredients).toHaveLength(3);
    expect(db.prepare("SELECT COUNT(*) AS count FROM dishes").get()).toMatchObject({ count: 1 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM dish_ingredients").get()).toMatchObject({ count: 3 });
  });

  it("generates and stores guided steps for an existing dish without steps", async () => {
    registerRecipeImport(app, { db, llm: makeLlm(createRecipePayload()), now: () => new Date("2026-12-06T12:00:00+01:00") });
    db.prepare(
      `INSERT INTO dishes (id, name, normalizedName, description, tags, effort, prepMinutes, cookMinutes, servings, source, favorite, timesCooked, steps, createdBy, createdAt, updatedAt)
       VALUES ('dish-1', 'Pasta mit Hähnchen', 'pasta mit hähnchen', '', '[]', 'normal', NULL, NULL, 2, 'manual', 0, 0, '[]', 'deniz', '2026-12-01T10:00:00+01:00', '2026-12-01T10:00:00+01:00')`,
    ).run();

    const res = await app.request("/api/reyhan/dishes/dish-1/steps", { method: "POST" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { steps: { timerSeconds: number | null; track: string }[]; ingredients: unknown[] };
    expect(body.steps).toHaveLength(2);
    expect(body.steps[0]).toMatchObject({ track: "Topf", timerSeconds: 540 });
    expect(body.ingredients).toHaveLength(3);
    const stored = db.prepare("SELECT steps FROM dishes WHERE id = 'dish-1'").get() as { steps: string };
    expect(JSON.parse(stored.steps)).toHaveLength(2);
    expect(db.prepare("SELECT COUNT(*) AS count FROM dish_ingredients WHERE dishId = 'dish-1'").get()).toMatchObject({ count: 3 });
  });

  it("returns needsFallback instead of a 500 for a blocked Instagram link", async () => {
    registerRecipeImport(app, { db, llm: makeLlm(createRecipePayload()), now: () => new Date("2026-12-06T12:00:00+01:00") });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response("<html><head><meta property=\"og:title\" content=\"Instagram\"></head><body>Log in to continue</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      ),
    );
    const res = await app.request("/api/reyhan/import-recipe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.instagram.com/reel/abc123/" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ImportRecipeResponse;
    expect(body.needsFallback).toBe(true);
    expect(body.fallbackReason).toContain("Videobeschreibung");
    expect(body.preview).toBeUndefined();
  });
});

describe("slot alternatives", () => {
  function insertDish(id: string, name: string, favorite = 0): void {
    db.prepare(
      `INSERT INTO dishes (id, name, normalizedName, tags, effort, prepMinutes, cookMinutes, servings, source, favorite, timesCooked, steps, createdBy, createdAt, updatedAt)
       VALUES (?, ?, ?, '["schnell"]', 'quick', 10, 15, 2, 'manual', ?, 0, '[]', 'deniz', '2026-12-01T10:00:00+01:00', '2026-12-01T10:00:00+01:00')`,
    ).run(id, name, name.toLowerCase(), favorite);
    db.prepare(
      "INSERT INTO dish_ingredients (dishId, position, name, normalizedName, quantity, unit, display, category) VALUES (?, 0, 'Reis', 'reis', 150, 'g', '150 g Reis', 'Vorrat')",
    ).run(id);
  }

  function insertSlot(id: string, title: string, dishId: string | null, position: number): void {
    db.prepare(
      `INSERT INTO meal_slots (id, planId, date, weekday, slot, title, dishId, position, createdBy, updatedBy, createdAt, updatedAt)
       VALUES (?, 'plan-1', '2026-12-07', 'Mo', 'abend', ?, ?, ?, 'deniz', 'deniz', '2026-12-01T10:00:00+01:00', '2026-12-01T10:00:00+01:00')`,
    ).run(id, title, dishId, position);
  }

  it("returns exactly three valid deterministic library alternatives when no LLM is configured", async () => {
    registerRecipeImport(app, { db, llm: null, now: () => new Date("2026-12-06T12:00:00+01:00") });
    for (const [id, name, favorite] of [
      ["d-pizza", "Pizza", 0],
      ["d-burger", "Burger", 0],
      ["d-suppe", "Linsensuppe", 1],
      ["d-reis", "Gemüsereis", 0],
      ["d-wrap", "Halloumi Wraps", 0],
    ] as const) {
      insertDish(id, name, favorite);
    }
    db.prepare(
      `INSERT INTO meal_plans (id, title, startDate, createdBy, createdAt, updatedAt)
       VALUES ('plan-1', 'Woche', '2026-12-07', 'deniz', '2026-12-01T10:00:00+01:00', '2026-12-01T10:00:00+01:00')`,
    ).run();
    insertSlot("slot-current", "Pizza", "d-pizza", 0);
    insertSlot("slot-other", "Burger", "d-burger", 1);

    const res = await app.request("/api/reyhan/plans/plan-1/slots/slot-current/alternatives", { method: "POST" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { options: SlotAlternativeOption[] };
    expect(body.options).toHaveLength(3);
    expect(body.options.map((o) => o.name)).not.toContain("Pizza");
    expect(body.options.map((o) => o.name)).not.toContain("Burger");
    expect(body.options.map((o) => o.name)).toEqual(expect.arrayContaining(["Linsensuppe", "Gemüsereis", "Halloumi Wraps"]));
    expect(body.options.every((o) => o.saved && o.ingredients.length > 0 && o.why.length > 0)).toBe(true);
  });
});
