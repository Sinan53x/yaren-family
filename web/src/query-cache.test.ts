import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cacheKey,
  clearAll,
  flushWrites,
  get,
  invalidate,
  load,
  prime,
  set,
  subscribe,
} from "./query-cache";
import { mealsKey, upsertMealInCache } from "./queries";
import { beginSession } from "./session";
import type { Meal } from "../../shared/types";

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

beforeEach(() => {
  beginSession("mama");
  clearAll();
  storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  vi.restoreAllMocks();
});

function persistedKeys(): string[] {
  const out: string[] = [];
  for (let i = 0; i < storage.length; i++) out.push(storage.key(i)!);
  return out;
}

function persistedBytes(): number {
  let total = 0;
  for (const key of persistedKeys()) total += key.length * 2 + (storage.getItem(key)?.length ?? 0) * 2;
  return total;
}

describe("query-cache", () => {
  it("reads persisted data synchronously on first access", () => {
    const key = cacheKey("mama", "/api/meals?date=2026-11-28");
    const meals = [{ id: "m1", what: "Linsensuppe" }];
    storage.setItem(`yq1:${key}`, JSON.stringify({ v: 1, at: 123, data: meals }));

    expect(prime(key)?.data).toEqual(meals);
    expect(get(key)?.at).toBe(123);
  });

  it("dedupes concurrent loads of the same key", async () => {
    const key = cacheKey("mama", "/api/inbox");
    let calls = 0;
    const resolveFetch: ((value: unknown[]) => void)[] = [];
    const fetcher = () => {
      calls++;
      return new Promise<unknown[]>((resolve) => {
        resolveFetch.push(resolve);
      });
    };

    const a = load(key, fetcher);
    const b = load(key, fetcher);
    await Promise.resolve();
    expect(calls).toBe(1);
    resolveFetch[0]?.([{ id: "i1" }]);
    await expect(a).resolves.toEqual([{ id: "i1" }]);
    await expect(b).resolves.toEqual([{ id: "i1" }]);
    expect(calls).toBe(1);
  });

  it("does not notify when a revalidation returns identical JSON", async () => {
    const key = cacheKey("mama", "/api/people");
    set(key, [{ id: "mama", name: "Mama" }]);
    const listener = vi.fn();
    const unsubscribe = subscribe(key, listener);

    await load(key, async () => [{ id: "mama", name: "Mama" }]);
    expect(listener).not.toHaveBeenCalled();

    await load(key, async () => [{ id: "mama", name: "Mama", extra: true }]);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("evicts oldest entries until persisted size is under the cap", () => {
    const now = vi.spyOn(Date, "now");
    for (let i = 0; i < 15; i++) {
      now.mockReturnValue(1000 + i);
      set(cacheKey("mama", `/api/big-${i}`), { blob: "x".repeat(90_000) });
    }
    flushWrites();

    expect(persistedBytes()).toBeLessThanOrEqual(2.5 * 1024 * 1024);
    expect(get(cacheKey("mama", "/api/big-14"))).toBeDefined();
    expect(get(cacheKey("mama", "/api/big-0"))).toBeUndefined();
    expect(persistedKeys().some((k) => k.includes("/api/big-0"))).toBe(false);
  });

  it("does not let an invalidated in-flight load repopulate the key", async () => {
    const key = cacheKey("mama", "/api/reminders");
    const resolveFetch: ((value: unknown[]) => void)[] = [];
    const pending = load(key, () => new Promise<unknown[]>((resolve) => {
      resolveFetch.push(resolve);
    }));
    await Promise.resolve();
    invalidate(key);
    resolveFetch[0]?.([{ id: "old" }]);
    await expect(pending).rejects.toThrow();
    expect(get(key)).toBeUndefined();

    const replacement = load(key, async () => [{ id: "new" }]);
    await expect(replacement).resolves.toEqual([{ id: "new" }]);
    expect(get(key)?.data).toEqual([{ id: "new" }]);
  });

  it("sign-out clears the persisted person and every query-cache key", async () => {
    const queryKey = cacheKey("mama", "/api/inbox");
    set(queryKey, [{ id: "i1" }]);
    flushWrites();
    storage.setItem("yme1", JSON.stringify({ id: "mama", name: "Mama" }));

    vi.resetModules();
    const { signOut } = await import("./me-store");
    signOut();

    expect(storage.getItem("yme1")).toBeNull();
    expect(persistedKeys().some((k) => k.startsWith("yq1:"))).toBe(false);
  });

  it("an in-flight load that finishes after a write resolves to the accepted snapshot", async () => {
    const key = cacheKey("mama", "/api/bots/lale/messages");
    set(key, [{ id: "before" }]);
    let finish: ((value: unknown[]) => void) | undefined;
    const pending = load(key, () => new Promise<unknown[]>((resolve) => {
      finish = resolve;
    }));
    await Promise.resolve();

    set(key, [{ id: "write" }]);
    finish?.([{ id: "stale" }]);

    await expect(pending).resolves.toEqual([{ id: "write" }]);
    expect(get(key)?.data).toEqual([{ id: "write" }]);
  });

  it("a meal move invalidates a cold destination day instead of joining its pre-write load", async () => {
    beginSession("deniz");
    const destination = "2026-11-29";
    const key = mealsKey("deniz", "deniz", destination);
    let calls = 0;
    const finishers: ((value: Meal[]) => void)[] = [];
    const fetcher = () => {
      calls++;
      return new Promise<Meal[]>((resolve) => finishers.push(resolve));
    };
    const first = load(key, fetcher);
    await Promise.resolve();
    const meal: Meal = {
      id: "meal-1",
      personId: "deniz",
      raw: "Suppe",
      what: "Suppe",
      items: [],
      eatenAt: `${destination}T12:00:00+01:00`,
      slot: "mittag",
      timeSource: "explicit",
      kcal: null,
      via: "text",
      createdAt: `${destination}T12:00:00+01:00`,
      updatedAt: `${destination}T12:00:00+01:00`,
    };

    upsertMealInCache("deniz", meal, "2026-11-28");
    const second = load(key, fetcher);
    await Promise.resolve();
    expect(calls).toBe(2);
    finishers.forEach((finish) => finish([meal]));
    await Promise.allSettled([first, second]);
  });


  it("sorts cache meal updates by instant across the Berlin fall-back overlap", () => {
    beginSession("deniz");
    const day = "2026-10-25";
    const key = mealsKey("deniz", "deniz", day);
    const meal = (id: string, eatenAt: string): Meal => ({
      id,
      personId: "deniz",
      raw: id,
      what: id,
      items: [],
      eatenAt,
      slot: "nacht",
      timeSource: "explicit",
      kcal: null,
      via: "text",
      createdAt: eatenAt,
      updatedAt: eatenAt,
    });
    const later = meal("later", `${day}T02:10:00+01:00`);
    const earlier = meal("earlier", `${day}T02:50:00+02:00`);
    set(key, [later]);

    upsertMealInCache("deniz", earlier);

    expect(get<Meal[]>(key)?.data.map((m) => m.id)).toEqual(["earlier", "later"]);
  });

  it("a quota failure while replacing an entry removes the stale persisted value", () => {
    class QuotaStorage extends MemoryStorage {
      fail = false;
      setItem(key: string, value: string): void {
        if (this.fail) throw new Error("quota");
        super.setItem(key, value);
      }
    }
    storage = new QuotaStorage();
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
    const key = cacheKey("mama", "/api/reminders");
    set(key, [{ id: "old" }]);
    flushWrites();
    expect(storage.getItem(`yq1:${key}`)).toContain("old");

    set(key, [{ id: "new" }]);
    (storage as QuotaStorage).fail = true;
    flushWrites();

    expect(storage.getItem(`yq1:${key}`)).toBeNull();
  });

  it("drops a structurally invalid persisted array view", () => {
    const key = cacheKey("mama", "/api/reminders");
    storage.setItem(`yq1:${key}`, JSON.stringify({ v: 1, at: 123, data: { id: "not-an-array" } }));

    expect(get(key)).toBeUndefined();
    expect(storage.getItem(`yq1:${key}`)).toBeNull();
  });
});
