import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Person } from "../../shared/types";

class MemoryStorage implements Storage {
  private data = new Map<string, string>();

  get length(): number {
    return this.data.size;
  }

  clear(): void {
    this.data.clear();
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }
}

let storage: MemoryStorage;

function person(id: "deniz" | "mama"): Person {
  return {
    id,
    name: id === "deniz" ? "Deniz" : "Mama",
    role: id === "deniz" ? "admin" : "member",
    simpleMode: id === "mama",
    locale: "de",
    textSize: "normal",
  };
}

function jsonResponse(body: unknown, personId: string): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", "x-yaren-person": personId },
  });
}

function persistedKeys(): string[] {
  const out: string[] = [];
  for (let i = 0; i < storage.length; i++) out.push(storage.key(i)!);
  return out;
}

beforeEach(() => {
  vi.resetModules();
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
  vi.restoreAllMocks();
  storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
});

describe("session identity", () => {
  it("drops an API response attributed to another account, wipes the cache and adopts /api/me", async () => {
    const { api } = await import("./api");
    const { getMe, setMe } = await import("./me-store");
    const { cacheKey, flushWrites, set } = await import("./query-cache");
    const deniz = person("deniz");
    const mama = person("mama");
    setMe(deniz);
    set(cacheKey("deniz", "/api/meals?date=2026-11-28"), [{ id: "deniz-meal" }]);
    flushWrites();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/people") return jsonResponse([], "mama");
      if (url === "/api/me") return jsonResponse(mama, "mama");
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.people()).rejects.toThrow();
    for (let i = 0; i < 20 && getMe()?.id !== "mama"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    expect(getMe()?.id).toBe("mama");
    expect(storage.getItem("yme1")).toContain("mama");
    expect(persistedKeys().some((key) => key.startsWith("yq1:deniz|"))).toBe(false);
    expect(persistedKeys().some((key) => key.startsWith("yq1:mama|/api/me"))).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/me")).toBe(true);
  });

  it("ignores a setMe result produced by an older session generation", async () => {
    const { sessionGeneration } = await import("./session");
    const { getMe, setMe, setMeIfCurrent, signOut } = await import("./me-store");
    const deniz = person("deniz");
    setMe(deniz);
    const generation = sessionGeneration();

    signOut();
    setMeIfCurrent(deniz, generation);

    expect(getMe()).toBeNull();
    expect(storage.getItem("yme1")).toBeNull();
  });



  it("does not accept a late cache write after sign-out", async () => {
    const { setMe, signOut } = await import("./me-store");
    const { cacheKey, get, set } = await import("./query-cache");
    setMe(person("deniz"));
    signOut();

    set(cacheKey("deniz", "/api/reminders"), [{ id: "late-rollback" }]);

    expect(get(cacheKey("deniz", "/api/reminders"))).toBeUndefined();
  });

  it("propagates logout through the yme1 storage event", async () => {
    const listeners = new Map<string, (event: { key: string; newValue: string | null }) => void>();
    Object.defineProperty(globalThis, "window", {
      value: { addEventListener: (type: string, fn: (event: { key: string; newValue: string | null }) => void) => listeners.set(type, fn) },
      configurable: true,
    });
    Object.defineProperty(globalThis, "document", { value: { addEventListener: () => {}, documentElement: { lang: "" } }, configurable: true });
    const { getMe, setMe } = await import("./me-store");
    setMe(person("deniz"));

    listeners.get("storage")?.({ key: "yme1", newValue: null });

    expect(getMe()).toBeNull();
    expect(storage.getItem("yme1")).toBeNull();
  });

  it("does not start a cache load for a key owned by another account", async () => {
    const { setMe } = await import("./me-store");
    const { cacheKey, get, load } = await import("./query-cache");
    setMe(person("mama"));
    const key = cacheKey("deniz", "/api/inbox");
    const fetcher = vi.fn(async () => [{ id: "mama-data" }]);

    await expect(load(key, fetcher)).rejects.toThrow();

    expect(fetcher).not.toHaveBeenCalled();
    expect(get(key)).toBeUndefined();
  });
});
