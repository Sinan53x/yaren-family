import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { captureSession, hasActiveSession, isStaleSessionError } from "./session";

/** Cache keys are `${signedInPersonId}|${GET path including query}`. */
export interface CacheEntry<T> {
  data: T;
  at: number;
}

interface MemoryEntry<T = unknown> extends CacheEntry<T> {
  text: string;
  persist: boolean;
}

interface PersistedEntry {
  v: 1;
  at: number;
  data: unknown;
}

interface IndexEntry {
  k: string;
  at: number;
  size: number;
}

const ENTRY_PREFIX = "yq1:";
const INDEX_KEY = "yq1:index";
const MAX_ENTRY_BYTES = 200 * 1024;
const MAX_TOTAL_BYTES = 2.5 * 1024 * 1024;

const memory = new Map<string, MemoryEntry>();
const misses = new Set<string>();
interface InflightRequest {
  promise: Promise<unknown>;
  cacheEpoch: number;
  keyEpoch: number;
}

const inflight = new Map<string, InflightRequest>();
type CacheNotice = "set" | "invalidate" | "clear";

const listeners = new Map<string, Set<(notice: CacheNotice) => void>>();
const pendingWrites = new Map<string, MemoryEntry>();
const keyEpochs = new Map<string, number>();
let cacheEpoch = 0;
let flushScheduled = false;
let indexEntries: IndexEntry[] | null = null;

export function cacheKey(personId: string, path: string): string {
  return `${personId}|${path}`;
}

function storageKey(key: string): string {
  return `${ENTRY_PREFIX}${key}`;
}

function keyEpoch(key: string): number {
  return keyEpochs.get(key) ?? 0;
}

function bumpKeyEpoch(key: string): void {
  keyEpochs.set(key, keyEpoch(key) + 1);
}

function storageAvailable(): boolean {
  try {
    return typeof localStorage !== "undefined";
  } catch {
    return false;
  }
}

function jsonText(data: unknown): string {
  return JSON.stringify(data) ?? "null";
}

function byteSize(s: string): number {
  return s.length * 2;
}

function pathForKey(key: string): string {
  const cut = key.indexOf("|");
  return cut === -1 ? key : key.slice(cut + 1);
}

function ownerForKey(key: string): string {
  const cut = key.indexOf("|");
  return cut === -1 ? "" : key.slice(0, cut);
}

function keyWritableInActiveSession(key: string): boolean {
  const personId = captureSession().personId;
  return personId !== null && ownerForKey(key) === personId;
}

function expectsArray(key: string): boolean {
  const path = pathForKey(key);
  return (
    path === "/api/people" ||
    path === "/api/bots" ||
    path === "/api/models" ||
    path === "/api/bots/status" ||
    path === "/api/connections" ||
    path === "/api/inbox" ||
    path === "/api/reminders" ||
    path === "/api/library" ||
    path === "/api/menus" ||
    path === "/api/shopping" ||
    path.startsWith("/api/activity") ||
    path.startsWith("/api/meals") ||
    /^\/api\/bots\/[^/]+\/messages$/.test(path)
  );
}

function validPersistedShape(key: string, data: unknown): boolean {
  if (typeof data !== "object") return false;
  if (expectsArray(key)) return Array.isArray(data);
  return data === null || !Array.isArray(data);
}

function readPersisted(key: string): MemoryEntry | null {
  if (!storageAvailable()) return null;
  try {
    const raw = localStorage.getItem(storageKey(key));
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedEntry>;
    if (parsed.v !== 1 || typeof parsed.at !== "number" || !("data" in parsed)) {
      localStorage.removeItem(storageKey(key));
      return null;
    }
    const data = parsed.data;
    if (!validPersistedShape(key, data)) {
      localStorage.removeItem(storageKey(key));
      forgetIndexKey(key);
      return null;
    }
    return {
      data,
      at: parsed.at,
      text: jsonText(data),
      persist: byteSize(raw) <= MAX_ENTRY_BYTES,
    };
  } catch {
    return null;
  }
}

function memoryEntry<T>(key: string): MemoryEntry<T> | undefined {
  const hit = memory.get(key);
  if (hit) return hit as MemoryEntry<T>;
  if (misses.has(key)) return undefined;
  const persisted = readPersisted(key);
  if (!persisted) {
    misses.add(key);
    return undefined;
  }
  memory.set(key, persisted);
  return persisted as MemoryEntry<T>;
}

/** Read a persisted entry into memory synchronously. With `data`, fill the key only when empty. */
export function prime<T>(key: string, data?: T): CacheEntry<T> | undefined {
  if (data !== undefined && !memoryEntry<T>(key)) set(key, data);
  const entry = memoryEntry<T>(key);
  return entry ? { data: entry.data, at: entry.at } : undefined;
}

export function get<T>(key: string): CacheEntry<T> | undefined {
  const entry = memoryEntry<T>(key);
  return entry ? { data: entry.data, at: entry.at } : undefined;
}

function notify(key: string, notice: CacheNotice): void {
  const subs = listeners.get(key);
  if (!subs) return;
  for (const fn of [...subs]) fn(notice);
}

function notifyAll(notice: CacheNotice): void {
  for (const key of [...listeners.keys()]) notify(key, notice);
}

export function subscribe(key: string, fn: (notice: CacheNotice) => void): () => void {
  let subs = listeners.get(key);
  if (!subs) {
    subs = new Set();
    listeners.set(key, subs);
  }
  subs.add(fn);
  return () => {
    subs.delete(fn);
    if (subs.size === 0) listeners.delete(key);
  };
}

function scheduleFlush(): void {
  if (flushScheduled) return;
  flushScheduled = true;
  const run = () => {
    flushScheduled = false;
    flushWrites();
  };
  const ric = (globalThis as typeof globalThis & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;
  if (typeof ric === "function") ric(run, { timeout: 1500 });
  else setTimeout(run, 0);
}

function loadIndex(): IndexEntry[] {
  if (indexEntries) return indexEntries;
  if (!storageAvailable()) return [];
  try {
    const raw = localStorage.getItem(INDEX_KEY);
    const parsed = raw ? (JSON.parse(raw) as IndexEntry[]) : [];
    indexEntries = Array.isArray(parsed)
      ? parsed.filter((x) => x && typeof x.k === "string" && typeof x.at === "number" && typeof x.size === "number")
      : [];
  } catch {
    indexEntries = [];
  }
  return indexEntries;
}

function writeIndex(entries: IndexEntry[]): void {
  indexEntries = entries;
  if (!storageAvailable()) return;
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(entries));
  } catch {
    /* quota or private mode: caching still works in memory */
  }
}

function forgetIndexKey(key: string): void {
  writeIndex(loadIndex().filter((x) => x.k !== key));
}

function removePersisted(key: string): void {
  if (!storageAvailable()) return;
  try {
    localStorage.removeItem(storageKey(key));
  } catch {
    /* ignore */
  }
  forgetIndexKey(key);
}

function isQuotaError(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED")
  );
}

function evictOldest(index: IndexEntry[], neededBytes: number): void {
  let total = index.reduce((n, x) => n + x.size, 0) + neededBytes;
  const oldestFirst = [...index].sort((a, b) => a.at - b.at);
  for (const item of oldestFirst) {
    if (total <= MAX_TOTAL_BYTES) break;
    removePersisted(item.k);
    memory.delete(item.k);
    misses.add(item.k);
    const at = index.indexOf(item);
    if (at !== -1) index.splice(at, 1);
    total -= item.size;
  }
}

/** Exported for tests and for the pagehide hook; production writes are otherwise lazy. */
export function flushWrites(): void {
  if (pendingWrites.size === 0) return;
  const writes = [...pendingWrites.entries()];
  pendingWrites.clear();
  if (!storageAvailable()) return;

  const index = loadIndex().filter((x) => !writes.some(([key]) => key === x.k));
  for (const [key, entry] of writes) {
    if (!entry.persist) {
      removePersisted(key);
      continue;
    }
    try {
      const raw = JSON.stringify({ v: 1, at: entry.at, data: entry.data } satisfies PersistedEntry);
      if (byteSize(raw) > MAX_ENTRY_BYTES) {
        removePersisted(key);
        continue;
      }
      try {
        localStorage.setItem(storageKey(key), raw);
        index.push({ k: key, at: entry.at, size: byteSize(storageKey(key)) + byteSize(raw) });
      } catch (error) {
        removePersisted(key);
        if (!isQuotaError(error)) continue;
        evictOldest(index, byteSize(raw));
        try {
          localStorage.setItem(storageKey(key), raw);
          index.push({ k: key, at: entry.at, size: byteSize(storageKey(key)) + byteSize(raw) });
        } catch {
          removePersisted(key);
        }
      }
    } catch {
      removePersisted(key);
    }
  }

  const byKey = new Map<string, IndexEntry>();
  for (const item of index) byKey.set(item.k, item);
  const merged = [...byKey.values()];
  const totalSize = (entries: IndexEntry[]) =>
    entries.reduce((n, x) => n + x.size, 0) + byteSize(JSON.stringify(entries));
  if (totalSize(merged) > MAX_TOTAL_BYTES) {
    merged.sort((a, b) => b.at - a.at);
    const keptNewestFirst: IndexEntry[] = [];
    const evicted: IndexEntry[] = [];
    for (const item of merged) {
      if (totalSize([item, ...keptNewestFirst]) <= MAX_TOTAL_BYTES) keptNewestFirst.unshift(item);
      else evicted.push(item);
    }
    for (const item of evicted) {
      memory.delete(item.k);
      misses.add(item.k);
      try {
        localStorage.removeItem(storageKey(item.k));
      } catch {
        /* ignore */
      }
    }
    writeIndex(keptNewestFirst);
    return;
  }
  writeIndex(merged);
}

export function set<T>(key: string, data: T): CacheEntry<T> {
  const at = Date.now();
  const text = jsonText(data);
  if (!keyWritableInActiveSession(key)) return { data, at };
  const rawSize = byteSize(JSON.stringify({ v: 1, at, data } satisfies PersistedEntry));
  const previous = memoryEntry<T>(key);
  const entry: MemoryEntry<T> = { data, at, text, persist: rawSize <= MAX_ENTRY_BYTES };
  memory.set(key, entry);
  misses.delete(key);
  pendingWrites.set(key, entry as MemoryEntry);
  inflight.delete(key);
  // A newer write wins over any older in-flight read for this key.
  bumpKeyEpoch(key);
  scheduleFlush();
  if (previous?.text !== text) notify(key, "set");
  return { data, at };
}

export function invalidate(prefix: string): void {
  const keys = new Set<string>();
  for (const key of memory.keys()) if (key.startsWith(prefix)) keys.add(key);
  for (const key of inflight.keys()) if (key.startsWith(prefix)) keys.add(key);
  if (storageAvailable()) {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const sk = localStorage.key(i);
        if (!sk || !sk.startsWith(ENTRY_PREFIX) || sk === INDEX_KEY) continue;
        const key = sk.slice(ENTRY_PREFIX.length);
        if (key.startsWith(prefix)) keys.add(key);
      }
    } catch {
      /* ignore */
    }
  }
  for (const key of keys) invalidateKey(key);
}

/** Invalidate one exact key even when it has no cache entry yet. */
export function invalidateKey(key: string): void {
  bumpKeyEpoch(key);
  memory.delete(key);
  inflight.delete(key);
  misses.add(key);
  pendingWrites.delete(key);
  removePersisted(key);
  notify(key, "invalidate");
}

export function clearAll(): void {
  cacheEpoch++;
  memory.clear();
  misses.clear();
  inflight.clear();
  pendingWrites.clear();
  indexEntries = [];
  if (storageAvailable()) {
    try {
      const remove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(ENTRY_PREFIX)) remove.push(key);
      }
      for (const key of remove) localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
  notifyAll("clear");
}

export class StaleCacheError extends Error {
  constructor() {
    super("Ein älterer Laden wurde durch eine neuere Änderung ersetzt.");
    this.name = "StaleCacheError";
  }
}

export function isStaleCacheError(error: unknown): error is StaleCacheError {
  return error instanceof StaleCacheError;
}

/** Fetch through the cache. Concurrent callers of one key share the same request. */
export function load<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  if (!keyWritableInActiveSession(key)) return Promise.reject(new StaleCacheError());
  const existing = inflight.get(key);
  if (existing && existing.cacheEpoch === cacheEpoch && existing.keyEpoch === keyEpoch(key)) {
    return existing.promise as Promise<T>;
  }
  const requestMeta: InflightRequest = {
    cacheEpoch,
    keyEpoch: keyEpoch(key),
    promise: Promise.resolve()
      .then(fetcher)
      .then((data) => {
        if (requestMeta.cacheEpoch === cacheEpoch && requestMeta.keyEpoch === keyEpoch(key) && keyWritableInActiveSession(key)) {
          set(key, data);
          return data;
        }
        const accepted = get<T>(key);
        if (accepted) return accepted.data;
        throw new StaleCacheError();
      }),
  };
  const request = requestMeta.promise.finally(() => {
    if (inflight.get(key)?.promise === requestMeta.promise) inflight.delete(key);
  });
  requestMeta.promise = request;
  inflight.set(key, requestMeta);
  return request as Promise<T>;
}

export interface UseQueryOptions {
  events?: string[];
  everyMs?: number;
  revalidate?: boolean;
}

export interface UseQueryResult<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  refresh: () => void;
  mutate: (next: T | ((current: T | undefined) => T)) => void;
}

interface QueryState<T> {
  key: string;
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
}

function initialState<T>(key: string): QueryState<T> {
  const entry = get<T>(key);
  return { key, data: entry?.data, error: undefined, loading: entry === undefined };
}

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

function sameJson(a: unknown, b: unknown): boolean {
  return jsonText(a) === jsonText(b);
}

/** stale-while-revalidate for one GET key: cached data is the synchronous first state,
 *  fresh data replaces it only when the JSON actually differs. */
export function useQuery<T>(
  key: string | null,
  fetcher: () => Promise<T>,
  opts: UseQueryOptions = {},
): UseQueryResult<T> {
  const boundFetcher = useMemo(() => fetcher, [key]);
  const eventsRef = useRef(opts.events ?? []);
  eventsRef.current = opts.events ?? [];
  const mounted = useRef(true);
  const [state, setState] = useState<QueryState<T> | { key: null }>(() => (key ? initialState<T>(key) : { key: null }));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(() => {
    if (!key || opts.revalidate === false || !hasActiveSession()) return;
    const hadCached = get<T>(key) !== undefined;
    if (!hadCached) {
      setState((cur) => {
        if (cur.key !== key) return cur;
        if ((cur as QueryState<T>).loading) return cur;
        return { ...(cur as QueryState<T>), loading: true };
      });
    }
    load(key, boundFetcher).then(
      () => {
        if (!mounted.current) return;
        const entry = get<T>(key);
        setState((cur) => {
          if (cur.key !== key) return cur;
          const typed = cur as QueryState<T>;
          if (!entry) return { key, data: typed.data, error: undefined, loading: true };
          if (
            typed.data !== undefined &&
            sameJson(typed.data, entry.data) &&
            typed.error === undefined &&
            !typed.loading
          ) {
            return cur;
          }
          return { key, data: entry.data, error: undefined, loading: false };
        });
      },
      (error) => {
        if (!mounted.current || isStaleCacheError(error) || isStaleSessionError(error)) return;
        setState((cur) => {
          if (cur.key !== key) return cur;
          const typed = cur as QueryState<T>;
          return { key, data: typed.data, error: asError(error), loading: false };
        });
      },
    );
    // The key is part of the fetcher closure in every caller; options are stable enough not to resubscribe per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (!key) {
      setState({ key: null });
      return;
    }
    const syncFromCache = () => {
      const entry = get<T>(key);
      setState((cur) => {
        if (cur.key !== key) return initialState<T>(key);
        if (!entry) return { key, data: undefined, error: undefined, loading: true };
        const typed = cur as QueryState<T>;
        if (typed.data === entry.data && typed.error === undefined && !typed.loading) return cur;
        return { key, data: entry.data, error: undefined, loading: false };
      });
    };

    setState((cur) => (cur.key === key ? cur : initialState<T>(key)));
    const unsubscribe = subscribe(key, (notice) => {
      if (get<T>(key)) {
        syncFromCache();
        return;
      }
      setState((cur) => (cur.key === key ? { key, data: undefined, error: undefined, loading: true } : cur));
      if (notice === "invalidate") refresh();
    });
    refresh();

    const onVis = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVis);
    const events = eventsRef.current;
    for (const event of events) window.addEventListener(event, refresh);
    const every = opts.everyMs;
    const interval = every && every > 0 ? window.setInterval(refresh, every) : null;
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onVis);
      for (const event of events) window.removeEventListener(event, refresh);
      if (interval !== null) window.clearInterval(interval);
    };
    // events are stable screen constants; everyMs is primitive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, opts.everyMs, refresh]);

  const mutate = useCallback(
    (next: T | ((current: T | undefined) => T)) => {
      if (!key) return;
      const current = get<T>(key)?.data;
      const value = typeof next === "function" ? (next as (current: T | undefined) => T)(current) : next;
      const entry = set(key, value);
      setState((cur) => {
        if (cur.key !== key) return { key, data: entry.data, error: undefined, loading: false };
        const typed = cur as QueryState<T>;
        if (typed.data === entry.data && typed.error === undefined && !typed.loading) return cur;
        return { key, data: entry.data, error: undefined, loading: false };
      });
    },
    [key],
  );

  const derived: QueryState<T> =
    key === null
      ? { key: "", data: undefined, error: undefined, loading: false }
      : state.key === key
        ? (state as QueryState<T>)
        : initialState<T>(key);

  return {
    data: key === null ? undefined : derived.data,
    error: key === null ? undefined : derived.error,
    loading: key !== null && derived.loading,
    refresh,
    mutate,
  };
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushWrites);
  window.addEventListener("beforeunload", flushWrites);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushWrites();
  });
}
