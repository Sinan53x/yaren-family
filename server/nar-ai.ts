import { splitWhatItems } from "../shared/nar-parse";
import type { MealItem } from "../shared/types";
import type { Llm, LlmMessage } from "./llm";

export interface AiItemsResult {
  what: string;
  items: MealItem[];
  /** Estimated kcal for the whole meal; null when unsure or on rules fallback. */
  kcal: number | null;
  /** true only when the LLM produced the split; false on rules fallback. */
  ai: boolean;
}

const SYSTEM = `Du zerlegst Essensnotizen in einzelne Lebensmittel. Du bekommst den Essenstext, den eine Person getippt oder diktiert hat (meist Deutsch, locker, oft mit Stottern und Wortwiederholungen).

Antworte NUR mit einem JSON-Objekt: {"what": "...", "items": [{"name": "...", "qty": "..."}], "kcal": 450}

Regeln:
- "items" enthält jedes Lebensmittel einzeln, mit seiner eigenen Menge. Verbindungen mit "mit"/"with" in zwei eigene Items zerlegen, wenn beide Teile eigene Lebensmittel sind.
- "qty" ist eine normalisierte Menge: Ziffer, optional mit Einheitswort ("2", "1 Handvoll", "3 Scheiben", "1 Glas"). Bestimmte und unbestimmte Artikel sowie Zahlwörter werden zu Ziffern: ein/eine/einer/einem/einen → 1, zwei → 2, drei → 3, vier → 4, fünf → 5 usw.; a/an/one → 1, two → 2 usw. null, wenn keine Menge genannt wurde.
- "name" ist nur der Lebensmittelname im Nominativ, Singular oder Plural wie üblich ("Banane", "Eier", "Nüsse"). Keine Artikel, Mengen oder Beschreibungen im Namen.
- Wiederholungen aus dem Diktat zu einem Eintrag zusammenführen: "Nüsse eine Handvoll Nüsse" ist EIN Item.
- Korrigiere offensichtliche Tippfehler bei Lebensmitteln ("Spiegel Eier" → "Spiegeleier", "Champingions" → "Champignons"). Deutsche Nomen groß.
- Erfinde nichts und ergänze keine Mengen, die nicht dastanden.
- "what" ist der korrigierte Essenstext ohne Zeitangaben.
- "kcal" ist eine grobe Schätzung der Kilokalorien für die GANZE Mahlzeit als ganze Zahl (typische Portionsgrößen annehmen). null, wenn du es nicht einschätzen kannst.

Beispiele:
- "Nüsse eine Handvoll Nüsse mit einer Banane" → {"what": "Nüsse mit Banane", "items": [{"name": "Nüsse", "qty": "1 Handvoll"}, {"name": "Banane", "qty": "1"}], "kcal": 150}
- "2 Spiegeleier mit Vollkornbrot und eine Tasse Tee" → {"what": "Spiegeleier mit Vollkornbrot und Tee", "items": [{"name": "Spiegeleier", "qty": "2"}, {"name": "Vollkornbrot", "qty": null}, {"name": "Tee", "qty": "1 Tasse"}], "kcal": 420}
- "a banana and two eggs" → {"what": "Banana and eggs", "items": [{"name": "Banana", "qty": "1"}, {"name": "Eggs", "qty": "2"}], "kcal": 160}`;

function rulesFallback(what: string): AiItemsResult {
  return { what, items: splitWhatItems(what), kcal: null, ai: false };
}

function isMealItem(v: unknown): v is MealItem {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.name === "string" && o.name.trim() !== "" && (o.qty === null || o.qty === undefined || typeof o.qty === "string");
}

/** kcal: a non-negative finite number rounds to an int; anything else becomes null. */
function parseKcal(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  return Math.round(v);
}

/** Validate the model's JSON; returns null on any shape problem. */
function parseAiResult(text: string, fallbackWhat: string): AiItemsResult | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const o = data as Record<string, unknown>;
  if (!Array.isArray(o.items) || !o.items.every(isMealItem)) return null;
  const items = (o.items as MealItem[])
    .map((i) => ({ name: i.name.trim(), qty: typeof i.qty === "string" && i.qty.trim() !== "" ? i.qty.trim() : null }))
    .filter((i) => i.name !== "")
    .slice(0, 30);
  if (!items.length) return null;
  const what = typeof o.what === "string" && o.what.trim() !== "" ? o.what.trim() : fallbackWhat;
  return { what, items, kcal: parseKcal(o.kcal), ai: true };
}

/**
 * Splits `what` into MealItems with the LLM (FAST model, JSON mode).
 * `what` should already be the rules-cleaned food text (no times/days).
 * Any failure — no LLM, timeout, bad JSON, bad shape — falls back to the
 * deterministic rules split, so callers never have to handle errors.
 */
export async function aiItems(llm: Llm | null, what: string): Promise<AiItemsResult> {
  const model = llm?.models.fast;
  if (!llm || !model || !what.trim()) return rulesFallback(what);
  const messages: LlmMessage[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: what },
  ];
  try {
    const text = await llm.json(model, messages);
    return parseAiResult(text, what) ?? rulesFallback(what);
  } catch {
    return rulesFallback(what);
  }
}

// ---- photo (vision model) ----

export interface VisionConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface PhotoResult {
  /** false when the image is not food (route answers with a German error). */
  food: boolean;
  what: string;
  items: MealItem[];
  kcal: number | null;
}

const PHOTO_SYSTEM = `Du analysierst Fotos von Essen für ein Essenstagebuch. Antworte NUR mit einem JSON-Objekt.

Wenn das Foto Essen oder ein Getränk zeigt: {"food": true, "what": "kurze deutsche Beschreibung des Gerichts", "items": [{"name": "...", "qty": "..."}], "kcal": 450}
- "items" enthält die sichtbaren Lebensmittel einzeln; "qty" nur, wenn die Menge erkennbar ist (z. B. "1 Teller"), sonst null.
- Deutsche Nomen groß. Erfinde keine Mengen.
- "kcal" ist eine grobe Schätzung der Kilokalorien für die Portion als ganze Zahl; null, wenn unsicher.

Wenn das Foto kein Essen zeigt: {"food": false}`;

function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("kein JSON");
  return JSON.parse(text.slice(start, end + 1));
}

function parsePhotoResult(text: string): PhotoResult | null {
  let data: unknown;
  try {
    data = extractJson(text);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const o = data as Record<string, unknown>;
  if (o.food === false) return { food: false, what: "", items: [], kcal: null };
  if (o.food !== true) return null;
  if (!Array.isArray(o.items) || !o.items.every(isMealItem)) return null;
  const items = (o.items as MealItem[])
    .map((i) => ({ name: i.name.trim(), qty: typeof i.qty === "string" && i.qty.trim() !== "" ? i.qty.trim() : null }))
    .filter((i) => i.name !== "")
    .slice(0, 30);
  const what = typeof o.what === "string" && o.what.trim() !== "" ? o.what.trim() : "";
  if (!what && !items.length) return null;
  return { food: true, what, items, kcal: parseKcal(o.kcal) };
}

const PHOTO_TIMEOUT_MS = 25_000;

/**
 * Sends one food photo to the vision model (OpenAI-compatible image_url).
 * Returns null on transport/parse failure; `food:false` when it isn't food.
 */
export async function aiPhotoVision(
  cfg: VisionConfig,
  image: { dataBase64: string; mime: string },
  fetchFn: typeof fetch = fetch,
): Promise<PhotoResult | null> {
  const res = await fetchFn(`${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({
      model: cfg.model,
      messages: [
        { role: "system", content: PHOTO_SYSTEM },
        {
          role: "user",
          content: [
            { type: "text", text: "Was ist auf diesem Foto?" },
            { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.dataBase64}` } },
          ],
        },
      ],
      response_format: { type: "json_object" },
    }),
    signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Vision-Fehler ${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string | null } }[] };
  const text = data.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) return null;
  return parsePhotoResult(text);
}
