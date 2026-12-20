import { useSyncExternalStore } from "react";
import type { Person } from "../../shared/types";
import { setLocale } from "./i18n";
import { cacheKey, clearAll, set as setQueryCache } from "./query-cache";
import { beginSession, endSession, isSessionCurrent } from "./session";

const ME_KEY = "yme1";

function readPersistedMe(): Person | undefined {
  try {
    const raw = localStorage.getItem(ME_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Person;
    if (!parsed || typeof parsed.id !== "string" || typeof parsed.name !== "string") return undefined;
    if (import.meta.env.MODE === "demo" && typeof location !== "undefined") {
      const as = new URLSearchParams(location.search).get("as");
      if (as && parsed.id !== as) return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

function persistMe(p: Person | null): void {
  try {
    if (p) localStorage.setItem(ME_KEY, JSON.stringify(p));
    else localStorage.removeItem(ME_KEY);
  } catch {
    /* private mode: the session just won't survive a restart */
  }
}

/** The signed-in person, shared app-wide (Settings changes language/text size/Einfach-Modus live).
 *  undefined = still loading, null = signed out. A persisted person is the synchronous launch state. */
let me: Person | null | undefined = readPersistedMe();
if (me) {
  setLocale(me.locale);
  beginSession(me.id);
}
const subs = new Set<() => void>();

function notify(): void {
  subs.forEach((f) => f());
}

export function getMe(): Person | null | undefined {
  return me;
}

function samePerson(a: Person | null | undefined, b: Person | null): boolean {
  return (a?.id ?? null) === (b?.id ?? null);
}

export function setMe(p: Person | null): void {
  const changedAccount = !samePerson(me, p);
  if (p) beginSession(p.id);
  else endSession();
  me = p;
  if (p) setLocale(p.locale);
  persistMe(p);
  if (changedAccount) clearAll();
  if (p) setQueryCache(cacheKey(p.id, "/api/me"), p);
  notify();
}

export function setMeIfCurrent(p: Person | null, generation: number): boolean {
  if (!isSessionCurrent(generation)) return false;
  setMe(p);
  return true;
}

/** An attribution mismatch is not a logout: keep the loading state while /api/me resolves the real person. */
export function resetIdentityForMismatch(): void {
  endSession();
  me = undefined;
  persistMe(null);
  clearAll();
  notify();
}

/** Sign out locally: the cached queries may contain the other family member's diary. */
export function signOut(): void {
  endSession();
  me = null;
  persistMe(null);
  clearAll();
  notify();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== ME_KEY) return;
    if (event.newValue === null) {
      signOut();
      return;
    }
    try {
      const parsed = JSON.parse(event.newValue) as Person;
      if (parsed && typeof parsed.id === "string" && typeof parsed.name === "string") setMe(parsed);
    } catch {
      /* another tab wrote a partial or corrupt value */
    }
  });
}

export function useMe(): Person | null | undefined {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => me,
  );
}
