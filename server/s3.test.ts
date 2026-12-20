import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app";
import { createInvite, openDb, randomId, type Db } from "./db";
import { aiItems, aiPhotoVision } from "./nar-ai";
import type { Llm, LlmMessage } from "./llm";
import type { Meal, ParsedMeal, RecentMeal } from "../shared/types";

const NOW = new Date("2026-11-21T13:00:00.000Z"); // 14:00 Europe/Berlin

let db: Db;
let app: ReturnType<typeof createApp>;

function fakeLlm(jsonImpl?: (model: string, messages: LlmMessage[]) => Promise<string>): Llm {
  return {
    models: { fast: "fast-model", chat: "chat-model" },
    json: vi.fn(jsonImpl ?? (async () => "{}")),
    chat: vi.fn(async () => ({ role: "assistant" as const, content: "" })),
    stream: vi.fn(async function* () {}),
  };
}

beforeEach(() => {
  db = openDb(":memory:");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function sessionFor(app: ReturnType<typeof createApp>, personId: string): Promise<string> {
  const invite = createInvite(db, personId);
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: invite.code }),
  });
  expect(res.status).toBe(200);
  const pair = res.headers.get("set-cookie")!.split(";")[0]!;
  return pair;
}

function authed(cookie: string) {
  return { headers: { cookie } };
}

describe("aiItems kcal", () => {
  it("returns the model's kcal estimate", async () => {
    const llm = fakeLlm(async () =>
      JSON.stringify({
        what: "2 Spiegeleier mit Brot",
        items: [{ name: "Spiegeleier", qty: "2" }, { name: "Brot", qty: null }],
        kcal: 420.4,
      })
    );
    const r = await aiItems(llm, "2 Eier mit Brot");
    expect(r.ai).toBe(true);
    expect(r.kcal).toBe(420);
    expect(r.items).toHaveLength(2);
  });

  it("kcal null when unsure or missing; rules fallback keeps kcal null", async () => {
    const unsure = fakeLlm(async () =>
      JSON.stringify({ what: "Apfel", items: [{ name: "Apfel", qty: null }], kcal: null })
    );
    expect((await aiItems(unsure, "Apfel")).kcal).toBeNull();

    const junk = fakeLlm(async () => JSON.stringify({ what: "Apfel", items: [{ name: "Apfel" }], kcal: "viel" }));
    expect((await aiItems(junk, "Apfel")).kcal).toBeNull();

    const noLlm = await aiItems(null, "Apfel");
    expect(noLlm.ai).toBe(false);
    expect(noLlm.kcal).toBeNull();
  });

  it("rules fallback normalises articles and number words to digits", async () => {
    const r = await aiItems(null, "einer Banane und eine Handvoll Nüsse");
    expect(r.ai).toBe(false);
    expect(r.items).toEqual([
      { name: "Banane", qty: "1" },
      { name: "Nüsse", qty: "1 Handvoll" },
    ]);
  });
});

describe("parse + meals kcal/via", () => {
  it("POST /api/parse ai returns kcal", async () => {
    app = createApp(db, {
      llm: fakeLlm(async () =>
        JSON.stringify({ what: "Linsensuppe", items: [{ name: "Linsensuppe", qty: null }], kcal: 380 })
      ),
      now: () => NOW,
    });
    const cookie = await sessionFor(app, "mama");
    const res = await app.request("/api/parse", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ raw: "Linsensuppe", ai: true }),
    });
    expect(res.status).toBe(200);
    const parsed = (await res.json()) as ParsedMeal;
    expect(parsed.source).toBe("ai");
    expect(parsed.kcal).toBe(380);
  });

  it("POST /api/meals stores via and kcal", async () => {
    app = createApp(db, { llm: null, now: () => NOW });
    const cookie = await sessionFor(app, "mama");
    const res = await app.request("/api/meals", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        raw: "1 Portion Haferflocken",
        via: "barcode",
        kcal: 350,
        items: [{ name: "Haferflocken", qty: "1 Portion" }],
      }),
    });
    expect(res.status).toBe(201);
    const meal = (await res.json()) as Meal;
    expect(meal.via).toBe("barcode");
    expect(meal.kcal).toBe(350);
    expect(meal.items[0]!.name).toBe("Haferflocken");
  });

  it("rejects an unknown via and bad kcal", async () => {
    app = createApp(db, { llm: null, now: () => NOW });
    const cookie = await sessionFor(app, "mama");
    const badVia = await app.request("/api/meals", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ raw: "Apfel", via: "pigeon" }),
    });
    expect(badVia.status).toBe(400);
    const badKcal = await app.request("/api/meals", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ raw: "Apfel", kcal: -5 }),
    });
    expect(badKcal.status).toBe(400);
  });
});

describe("nar photo", () => {
  const ENV = { LLM_BASE_URL: "https://llm.test", LLM_API_KEY: "test-key", LLM_MODEL_VISION: "vision-test" };

  function visionFetch(payload: unknown, calls?: { n: number }) {
    return vi.fn(async () => {
      if (calls) calls.n++;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });
  }

  function photoForm(bytes = new Uint8Array([1, 2, 3]), type = "image/jpeg"): FormData {
    const form = new FormData();
    form.set("file", new Blob([bytes], { type }), "photo.jpg");
    return form;
  }

  it("returns a ParsedMeal from the vision model", async () => {
    vi.stubEnv("LLM_BASE_URL", ENV.LLM_BASE_URL);
    vi.stubEnv("LLM_API_KEY", ENV.LLM_API_KEY);
    vi.stubEnv("LLM_MODEL_VISION", ENV.LLM_MODEL_VISION);
    const calls = { n: 0 };
    vi.stubGlobal("fetch", visionFetch({
      food: true,
      what: "Haferflocken mit Joghurt",
      items: [
        { name: "Haferflocken", qty: "1 Portion" },
        { name: "Joghurt", qty: null },
      ],
      kcal: 320,
    }, calls));
    app = createApp(db, { llm: null, now: () => NOW });
    const cookie = await sessionFor(app, "mama");
    const res = await app.request("/api/nar/photo", {
      method: "POST",
      headers: { cookie },
      body: photoForm(),
    });
    expect(res.status).toBe(200);
    const parsed = (await res.json()) as ParsedMeal;
    expect(parsed.source).toBe("ai");
    expect(parsed.kcal).toBe(320);
    expect(parsed.what).toBe("Haferflocken mit Joghurt");
    expect(parsed.eatenAt).toBe("2026-11-21T14:00:00+01:00");
    expect(parsed.timeSource).toBe("now");
    expect(calls.n).toBe(1);
  });

  it("422 when the image is not food", async () => {
    vi.stubEnv("LLM_BASE_URL", ENV.LLM_BASE_URL);
    vi.stubEnv("LLM_API_KEY", ENV.LLM_API_KEY);
    vi.stubEnv("LLM_MODEL_VISION", ENV.LLM_MODEL_VISION);
    vi.stubGlobal("fetch", visionFetch({ food: false }));
    app = createApp(db, { llm: null, now: () => NOW });
    const cookie = await sessionFor(app, "mama");
    const res = await app.request("/api/nar/photo", {
      method: "POST",
      headers: { cookie },
      body: photoForm(),
    });
    expect(res.status).toBe(422);
  });

  it("413 over 8 MB, 400 without a file, 503 without env", async () => {
    app = createApp(db, { llm: null, now: () => NOW });
    const cookie = await sessionFor(app, "mama");

    const big = new Uint8Array(8 * 1024 * 1024 + 1);
    const resBig = await app.request("/api/nar/photo", {
      method: "POST",
      headers: { cookie },
      body: photoForm(big),
    });
    expect(resBig.status).toBe(413);

    const form = new FormData();
    const resNone = await app.request("/api/nar/photo", {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(resNone.status).toBe(400);

    vi.stubEnv("LLM_BASE_URL", "");
    vi.stubEnv("LLM_API_KEY", "");
    const resNoEnv = await app.request("/api/nar/photo", {
      method: "POST",
      headers: { cookie },
      body: photoForm(),
    });
    expect(resNoEnv.status).toBe(503);
  });
});

describe("nar barcode", () => {
  const OFF_PRODUCT = {
    status: 1,
    product: {
      product_name: "Haferflocken", 
      brands: "Ja!, Fitness",
      nutriments: { "energy-kcal_100g": 377.4 },
    },
  };

  it("looks up, caches, and 404s unknown codes", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
      calls++;
      const u = String(url);
      if (u.includes("4000417025005")) {
        return new Response(JSON.stringify(OFF_PRODUCT), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 0 }), { status: 200 });
    }));
    app = createApp(db, { llm: null, now: () => NOW });
    const cookie = await sessionFor(app, "mama");

    const first = await app.request("/api/nar/barcode/4000417025005", authed(cookie));
    expect(first.status).toBe(200);
    const product = (await first.json()) as { name: string; brand: string | null; kcalPer100g: number | null };
    expect(product.name).toBe("Haferflocken");
    expect(product.brand).toBe("Ja!");
    expect(product.kcalPer100g).toBe(377);

    const second = await app.request("/api/nar/barcode/4000417025005", authed(cookie));
    expect(second.status).toBe(200);
    expect(calls).toBe(1); // served from barcode_cache

    const unknown = await app.request("/api/nar/barcode/0000000000000", authed(cookie));
    expect(unknown.status).toBe(404);

    const bad = await app.request("/api/nar/barcode/abc", authed(cookie));
    expect(bad.status).toBe(400);
  });
});

describe("recent meals", () => {
  function seedMeal(personId: string, what: string, eatenAt: string) {
    const ts = NOW.toISOString();
    db.prepare(
      `INSERT INTO meals (id, personId, raw, what, items, eatenAt, slot, timeSource, kcal, via, createdAt, updatedAt, deletedAt)
       VALUES (?, ?, ?, ?, '[]', ?, 'mittag', 'now', NULL, 'text', ?, ?, NULL)`
    ).run(randomId(), personId, what, what, eatenAt, ts, ts);
  }

  it("returns top 6 what values from the last 30 days", async () => {
    app = createApp(db, { llm: null, now: () => NOW });
    const cookie = await sessionFor(app, "mama");
    const recent = "2026-11-20T12:00:00+01:00";
    const old = "2026-09-01T12:00:00+02:00"; // > 30 days before NOW
    for (let i = 0; i < 3; i++) seedMeal("mama", "Haferflocken", recent);
    seedMeal("mama", "Apfel", recent);
    seedMeal("mama", "Alt", old);
    seedMeal("deniz", "Deniz' Ding", recent);

    const res = await app.request("/api/meals/recent", authed(cookie));
    expect(res.status).toBe(200);
    const list = (await res.json()) as RecentMeal[];
    expect(list[0]).toEqual({ what: "Haferflocken", count: 3 });
    expect(list).toHaveLength(2); // "Alt" is outside the window, Deniz' meal is another person
    expect(list.map((r) => r.what)).toContain("Apfel");
  });

  it("member cannot read someone else's recent meals", async () => {
    app = createApp(db, { llm: null, now: () => NOW });
    const cookie = await sessionFor(app, "mama");
    const res = await app.request("/api/meals/recent?personId=deniz", authed(cookie));
    expect(res.status).toBe(403);
  });
});

describe("aiPhotoVision", () => {
  it("posts an image_url message and parses the JSON", async () => {
    let seen: { url: string; body: string } | null = null;
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen = { url: String(url), body: String(init?.body) };
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"food":true,"what":"Pizza","items":[{"name":"Pizza","qty":null}],"kcal":800}' } }] }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;
    const r = await aiPhotoVision(
      { baseUrl: "https://llm.test/", apiKey: "k", model: "vision-x" },
      { dataBase64: "aGk=", mime: "image/jpeg" },
      fetchFn
    );
    expect(r?.food).toBe(true);
    expect(r?.what).toBe("Pizza");
    expect(r?.kcal).toBe(800);
    expect(seen!.url).toBe("https://llm.test/chat/completions");
    expect(seen!.body).toContain("data:image/jpeg;base64,aGk=");
    expect(seen!.body).toContain("vision-x");
  });

  it("returns null on malformed content and throws on HTTP errors", async () => {
    const bad = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "kein json" } }] }), { status: 200 })
    ) as unknown as typeof fetch;
    const r = await aiPhotoVision({ baseUrl: "https://x", apiKey: "k", model: "m" }, { dataBase64: "eA==", mime: "image/png" }, bad);
    expect(r).toBeNull();

    const errFetch = vi.fn(async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    await expect(
      aiPhotoVision({ baseUrl: "https://x", apiKey: "k", model: "m" }, { dataBase64: "eA==", mime: "image/png" }, errFetch)
    ).rejects.toThrow("Vision-Fehler 500");
  });
});
