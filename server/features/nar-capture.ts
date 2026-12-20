import type { Context } from "hono";
import { parseMeal } from "../../shared/nar-parse";
import type { BarcodeProduct, ParsedMeal, RecentMeal } from "../../shared/types";
import { getPerson } from "../db";
import { aiPhotoVision } from "../nar-ai";
import { addColumn, type AppEnv, type MigrateFeature, type RegisterFeature } from "./types";

const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
const EAN_RE = /^\d{8,14}$/;
const OFF_URL = "https://world.openfoodfacts.org/api/v2/product";
const OFF_TIMEOUT_MS = 8_000;
const RECENT_DAYS = 30;
const RECENT_LIMIT = 6;

/** Columns + cache table for Nar capture (v0.3). Idempotent. */
export const migrateNarCapture: MigrateFeature = (db) => {
  addColumn(db, "meals", "kcal", "INTEGER");
  addColumn(db, "meals", "via", "TEXT NOT NULL DEFAULT 'text'");
  db.exec(`
    CREATE TABLE IF NOT EXISTS barcode_cache (
      ean TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      brand TEXT,
      kcalPer100g REAL,
      fetchedAt TEXT NOT NULL
    )
  `);
};

interface OffProduct {
  product_name?: string;
  product_name_en?: string;
  generic_name?: string;
  brands?: string;
  nutriments?: Record<string, unknown>;
}

interface OffResponse {
  status?: number;
  product?: OffProduct;
}

function firstBrand(brands: string | undefined): string | null {
  if (!brands) return null;
  const first = brands.split(",")[0]?.trim();
  return first ? first : null;
}

function kcal100g(nutriments: Record<string, unknown> | undefined): number | null {
  const v = nutriments?.["energy-kcal_100g"];
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
}

/** Open Food Facts lookup; returns the product or null when unknown. Throws on transport errors. */
async function fetchOffProduct(ean: string, fetchFn: typeof fetch): Promise<BarcodeProduct | null> {
  const res = await fetchFn(`${OFF_URL}/${ean}.json`, {
    headers: { "user-agent": "yaren/0.3 (family food diary)", accept: "application/json" },
    signal: AbortSignal.timeout(OFF_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`OFF-Fehler ${res.status}`);
  const data = (await res.json()) as OffResponse;
  if (data.status !== 1 || !data.product) return null;
  const p = data.product;
  const name = (p.product_name ?? "").trim() || (p.product_name_en ?? "").trim() || (p.generic_name ?? "").trim();
  if (!name) return null;
  return { ean, name, brand: firstBrand(p.brands), kcalPer100g: kcal100g(p.nutriments) };
}

export const registerNarCapture: RegisterFeature = (app, deps) => {
  const { db, now } = deps;

  function err(c: Context<AppEnv>, status: 400 | 403 | 404 | 413 | 422 | 502 | 503, message: string) {
    return c.json({ error: message }, status);
  }

  /** Same personId rule as POST /api/meals: members only themselves, admin anyone. */
  function resolvePersonId(
    c: Context<AppEnv>,
    requested: unknown,
  ): { personId: string } | { response: Response } {
    const me = c.get("person");
    if (typeof requested !== "string" || requested.trim() === "") return { personId: me.id };
    const personId = requested.trim();
    if (personId !== me.id) {
      if (me.role !== "admin") return { response: err(c, 403, "Das darf Mama nicht.") };
      if (!getPerson(db, personId)) return { response: err(c, 404, "Person nicht gefunden.") };
    }
    return { personId };
  }

  // ---- photo ----
  app.post("/api/nar/photo", async (c) => {
    let body: Record<string, unknown>;
    try {
      body = await c.req.parseBody();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    const file = body.file;
    if (!(file instanceof File)) return err(c, 400, "Bitte ein Foto senden.");
    if (file.size > PHOTO_MAX_BYTES) return err(c, 413, "Das Foto ist zu groß (max. 8 MB).");
    if (!file.type.startsWith("image/")) return err(c, 400, "Das ist kein Bild.");

    const resolved = resolvePersonId(c, body.personId);
    if ("response" in resolved) return resolved.response;

    const baseUrl = process.env.LLM_BASE_URL?.trim();
    const apiKey = process.env.LLM_API_KEY?.trim();
    const model = process.env.LLM_MODEL_VISION?.trim() || process.env.LLM_MODEL_CHAT?.trim();
    if (!baseUrl || !apiKey || !model) {
      return err(c, 503, "Die Fotoerkennung ist gerade nicht eingerichtet.");
    }

    const buf = Buffer.from(await file.arrayBuffer());
    if (buf.byteLength > PHOTO_MAX_BYTES) return err(c, 413, "Das Foto ist zu groß (max. 8 MB).");

    let result;
    try {
      result = await aiPhotoVision(
        { baseUrl, apiKey, model },
        { dataBase64: buf.toString("base64"), mime: file.type || "image/jpeg" },
      );
    } catch {
      return err(c, 502, "Das Foto konnte gerade nicht gelesen werden.");
    }
    if (result === null) return err(c, 502, "Das hat nicht geklappt. Versuch es nochmal.");
    if (!result.food) return err(c, 422, "Das sieht nicht nach Essen aus.");

    // Time and day always come from "now"; the vision model only names the food.
    const base = parseMeal("", now());
    const what = result.what || result.items.map((i) => i.name).join(", ");
    const parsed: ParsedMeal = {
      what,
      items: result.items,
      source: "ai",
      kcal: result.kcal,
      eatenAt: base.eatenAt,
      timeSource: base.timeSource,
      day: base.day,
      slot: base.slot,
    };
    return c.json(parsed);
  });

  // ---- barcode ----
  app.get("/api/nar/barcode/:ean", async (c) => {
    const ean = c.req.param("ean");
    if (!EAN_RE.test(ean)) return err(c, 400, "Der Barcode ist ungültig.");

    const cached = db
      .prepare("SELECT ean, name, brand, kcalPer100g FROM barcode_cache WHERE ean = ?")
      .get(ean) as { ean: string; name: string; brand: string | null; kcalPer100g: number | null } | undefined;
    if (cached) {
      return c.json<BarcodeProduct>({
        ean: cached.ean,
        name: cached.name,
        brand: cached.brand,
        kcalPer100g: cached.kcalPer100g,
      });
    }

    let product: BarcodeProduct | null;
    try {
      product = await fetchOffProduct(ean, fetch);
    } catch {
      return err(c, 502, "Der Barcode konnte gerade nicht nachgeschlagen werden.");
    }
    if (!product) return err(c, 404, "Dieses Produkt ist nicht im Katalog.");

    db.prepare(
      "INSERT OR REPLACE INTO barcode_cache (ean, name, brand, kcalPer100g, fetchedAt) VALUES (?, ?, ?, ?, ?)"
    ).run(product.ean, product.name, product.brand, product.kcalPer100g, now().toISOString());
    return c.json(product);
  });

  // ---- recent meals (quick picks) ----
  app.get("/api/meals/recent", (c) => {
    const me = c.get("person");
    const requested = c.req.query("personId");
    const personId = requested || me.id;
    if (personId !== me.id && me.role !== "admin") {
      return err(c, 403, "Das darf Mama nicht sehen.");
    }
    if (requested !== undefined && requested !== "" && requested !== me.id && !getPerson(db, requested)) {
      return err(c, 404, "Person nicht gefunden.");
    }

    const cutoff = now().getTime() - RECENT_DAYS * 24 * 60 * 60 * 1000;
    const rows = db
      .prepare("SELECT what, eatenAt FROM meals WHERE personId = ? AND deletedAt IS NULL")
      .all(personId) as { what: string; eatenAt: string }[];
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (Date.parse(row.eatenAt) < cutoff) continue;
      const what = row.what.trim();
      if (!what) continue;
      counts.set(what, (counts.get(what) ?? 0) + 1);
    }
    const recent: RecentMeal[] = [...counts.entries()]
      .map(([what, count]) => ({ what, count }))
      .sort((a, b) => b.count - a.count || a.what.localeCompare(b.what, "de"))
      .slice(0, RECENT_LIMIT);
    return c.json(recent);
  });
};
