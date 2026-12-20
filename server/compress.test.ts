import { describe, expect, it } from "vitest";
import { gunzipSync } from "node:zlib";
import { createApp } from "./app";
import { createInvite, openDb, type Db } from "./db";
import type { Llm } from "./llm";

function sessionCookie(setCookie: string | null): string {
  expect(setCookie).toBeTruthy();
  return setCookie!.split(";")[0]!;
}

async function login(db: Db, app: ReturnType<typeof createApp>, personId: string): Promise<string> {
  const invite = createInvite(db, personId);
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: invite.code }),
  });
  expect(res.status).toBe(200);
  return sessionCookie(res.headers.get("set-cookie"));
}

describe("API JSON compression", () => {
  it("compresses JSON responses of at least 1 KB", async () => {
    const db = openDb(":memory:");
    const app = createApp(db);
    const cookie = await login(db, app, "mama");
    const res = await app.request("/api/bots", {
      headers: { cookie, "accept-encoding": "gzip" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("vary")).toMatch(/accept-encoding/i);
    const plain = gunzipSync(Buffer.from(await res.arrayBuffer())).toString("utf8");
    expect(JSON.parse(plain)).toHaveLength(5);
    expect(Buffer.byteLength(plain)).toBeGreaterThanOrEqual(1024);
  });

  it("leaves JSON responses under 1 KB uncompressed", async () => {
    const db = openDb(":memory:");
    const app = createApp(db);
    const cookie = await login(db, app, "mama");
    const res = await app.request("/api/me", {
      headers: { cookie, "accept-encoding": "gzip" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBeNull();
    expect((await res.json() as { id: string }).id).toBe("mama");
  });

  it("does not compress when gzip is refused", async () => {
    const db = openDb(":memory:");
    const app = createApp(db);
    const cookie = await login(db, app, "mama");
    const res = await app.request("/api/bots", {
      headers: { cookie, "accept-encoding": "gzip;q=0, br" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBeNull();
  });

  it("honours an explicit gzip q=0 over a wildcard and still varies identity responses", async () => {
    const db = openDb(":memory:");
    const app = createApp(db);
    const cookie = await login(db, app, "mama");
    const res = await app.request("/api/bots", {
      headers: { cookie, "accept-encoding": "gzip;q=0, *;q=1" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("vary")).toMatch(/accept-encoding/i);
    expect(await res.json()).toHaveLength(5);
  });

  it("uses gzip for a positive wildcard when gzip is not explicitly refused", async () => {
    const db = openDb(":memory:");
    const app = createApp(db);
    const cookie = await login(db, app, "mama");
    const res = await app.request("/api/bots", {
      headers: { cookie, "accept-encoding": "br, *;q=0.5" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("vary")).toMatch(/accept-encoding/i);
  });

  it("marks small identity JSON responses with Vary: Accept-Encoding", async () => {
    const db = openDb(":memory:");
    const app = createApp(db);
    const cookie = await login(db, app, "mama");
    const res = await app.request("/api/me", {
      headers: { cookie, "accept-encoding": "gzip" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("vary")).toMatch(/accept-encoding/i);
  });

  it("compresses even a small response when identity is refused but gzip is acceptable", async () => {
    const db = openDb(":memory:");
    const app = createApp(db);
    const cookie = await login(db, app, "mama");
    const res = await app.request("/api/me", {
      headers: { cookie, "accept-encoding": "identity;q=0, gzip" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("vary")).toMatch(/accept-encoding/i);
    const plain = gunzipSync(Buffer.from(await res.arrayBuffer())).toString("utf8");
    expect((JSON.parse(plain) as { id: string }).id).toBe("mama");
  });

  it("returns 406 when both identity and gzip are refused", async () => {
    const db = openDb(":memory:");
    const app = createApp(db);
    const cookie = await login(db, app, "mama");
    const res = await app.request("/api/bots", {
      headers: { cookie, "accept-encoding": "identity;q=0, gzip;q=0, *;q=1" },
    });
    expect(res.status).toBe(406);
    expect(res.headers.get("vary")).toMatch(/accept-encoding/i);
    expect(((await res.json()) as { error: string }).error).toBeTruthy();
  });

  it("keeps SSE chat replies uncompressed and incremental", async () => {
    const db = openDb(":memory:");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const llm: Llm = {
      models: { fast: "fast", chat: "chat" },
      json: async () => "{}",
      chat: async () => ({ role: "assistant", content: "" }),
      stream: async function* () {
        yield "erster Teil";
        await gate;
        yield "zweiter Teil";
      },
    };
    const app = createApp(db, { llm });
    const cookie = await login(db, app, "mama");
    const res = await app.request("/api/bots/lale/messages", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "accept-encoding": "gzip" },
      body: JSON.stringify({ text: "Hallo Lale" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.body).toBeTruthy();

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let beforeRelease = "";
    try {
      const deadline = Date.now() + 1000;
      while (!beforeRelease.includes("erster Teil") && Date.now() < deadline) {
        const next = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("stream read timed out")), 250)),
        ]);
        if (next.done) break;
        beforeRelease += decoder.decode(next.value, { stream: true });
      }
      expect(beforeRelease).toContain("erster Teil");
      expect(beforeRelease).not.toContain("zweiter Teil");
    } finally {
      release();
    }

    let afterRelease = "";
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      afterRelease += decoder.decode(next.value, { stream: true });
    }
    expect(afterRelease).toContain("zweiter Teil");
    expect(afterRelease).toContain("event: done");
  });
});
