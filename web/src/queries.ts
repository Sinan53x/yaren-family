import { BOTS } from "../../shared/bots";
import type {
  BotId,
  ChatMessage,
  InboxItem,
  Meal,
  Person,
  Prefs,
  Reminder,
  ShoppingList,
} from "../../shared/types";
import { api, MESSAGE_PAGE_SIZE, type ListDishesParams } from "./api";
import { stripBase } from "./base-path";
import { addDays, todayKey, dateKey } from "./format";
import { cacheKey, get, invalidate, invalidateKey, load, set } from "./query-cache";
import { captureSession, hasActiveSession, isSessionCurrent } from "./session";

export function mealsPath(personId: string | undefined, date: string): string {
  const params = new URLSearchParams({ date });
  if (personId) params.set("personId", personId);
  return `/api/meals?${params.toString()}`;
}

export function recentMealsPath(personId?: string): string {
  return `/api/meals/recent${personId ? `?personId=${encodeURIComponent(personId)}` : ""}`;
}

export function messagesPath(botId: BotId): string {
  return `/api/bots/${botId}/messages?limit=${MESSAGE_PAGE_SIZE}`;
}

export function activityPath(all?: boolean): string {
  const params = new URLSearchParams();
  if (all) params.set("all", "1");
  const q = params.toString();
  return `/api/activity${q ? `?${q}` : ""}`;
}

export const paths = {
  me: "/api/me",
  people: "/api/people",
  bots: "/api/bots",
  botStatus: "/api/bots/status",
  inbox: "/api/inbox",
  prefs: "/api/prefs",
  models: "/api/models",
  reminders: "/api/reminders",
  appleStatus: "/api/apple/status",
  connections: "/api/connections",
  calendarFeed: "/api/connections/calendar-feed",
  library: "/api/library",
  menus: "/api/menus",
  currentMenu: "/api/menus/current",
  shoppingLists: "/api/shopping",
  currentShopping: "/api/shopping/current",
  reyhanPlan: "/api/reyhan/plan/current",
  reyhanDishes: "/api/reyhan/dishes",
  reyhanPrefs: "/api/reyhan/prefs",
} as const;

export const keyFor = (personId: string, path: string) => cacheKey(personId, path);

export const meKey = (personId: string) => keyFor(personId, paths.me);
export const peopleKey = (personId: string) => keyFor(personId, paths.people);
export const botsKey = (personId: string) => keyFor(personId, paths.bots);
export const botStatusKey = (personId: string) => keyFor(personId, paths.botStatus);
export const inboxKey = (personId: string) => keyFor(personId, paths.inbox);
export const prefsKey = (personId: string) => keyFor(personId, paths.prefs);
export const modelsKey = (personId: string) => keyFor(personId, paths.models);
export const remindersKey = (personId: string) => keyFor(personId, paths.reminders);
export const appleStatusKey = (personId: string) => keyFor(personId, paths.appleStatus);
export const connectionsKey = (personId: string) => keyFor(personId, paths.connections);
export const calendarFeedKey = (personId: string) => keyFor(personId, paths.calendarFeed);
export const libraryKey = (personId: string) => keyFor(personId, paths.library);
export const menusKey = (personId: string) => keyFor(personId, paths.menus);
export const currentMenuKey = (personId: string) => keyFor(personId, paths.currentMenu);
export const shoppingListsKey = (personId: string) => keyFor(personId, paths.shoppingLists);
export const currentShoppingKey = (personId: string) => keyFor(personId, paths.currentShopping);
export const reyhanPlanKey = (personId: string) => keyFor(personId, paths.reyhanPlan);
export const reyhanPrefsKey = (personId: string) => keyFor(personId, paths.reyhanPrefs);

export function reyhanDishesPath(params?: ListDishesParams): string {
  const q = new URLSearchParams();
  if (params?.q) q.set("q", params.q);
  if (params?.tag) q.set("tag", params.tag);
  if (params?.favorite !== undefined) q.set("favorite", params.favorite ? "true" : "false");
  if (params?.effort) q.set("effort", params.effort);
  const suffix = q.toString();
  return `${paths.reyhanDishes}${suffix ? `?${suffix}` : ""}`;
}

export const reyhanDishesKey = (personId: string, params?: ListDishesParams) =>
  keyFor(personId, reyhanDishesPath(params));
export const activityKey = (personId: string, all?: boolean) => keyFor(personId, activityPath(all));
export const messagesKey = (personId: string, botId: BotId) => keyFor(personId, messagesPath(botId));

/** Nar normalises its own diary to the same key Home uses: no redundant personId for own meals. */
export function mealsKey(signedInId: string, viewedPersonId: string, date: string): string {
  const requested = viewedPersonId === signedInId ? undefined : viewedPersonId;
  return keyFor(signedInId, mealsPath(requested, date));
}

export function recentMealsKey(signedInId: string, viewedPersonId?: string): string {
  const requested = viewedPersonId === signedInId ? undefined : viewedPersonId;
  return keyFor(signedInId, recentMealsPath(requested));
}

export function loadMeals(signedInId: string, viewedPersonId: string, date: string): Promise<Meal[]> {
  const requested = viewedPersonId === signedInId ? undefined : viewedPersonId;
  return load(mealsKey(signedInId, viewedPersonId, date), () => api.meals(requested, date));
}

export function loadRecentMeals(signedInId: string, viewedPersonId?: string) {
  const requested = viewedPersonId === signedInId ? undefined : viewedPersonId;
  return load(recentMealsKey(signedInId, viewedPersonId), () => api.recentMeals(requested));
}

/** Everything a chat screen waits on before it can show its thread; Papatya also lists the reminders. */
export function prefetchChatMessages(personId: string, botId: BotId): Promise<void> {
  const loads: Promise<unknown>[] = [load(messagesKey(personId, botId), () => api.messages(botId))];
  if (botId === "papatya") loads.push(load(remindersKey(personId), () => api.reminders()));
  return Promise.all(loads).then(
    () => undefined,
    () => undefined,
  );
}

function sortedMeals(meals: Meal[]): Meal[] {
  return [...meals].sort((a, b) => Date.parse(a.eatenAt) - Date.parse(b.eatenAt));
}

/** Apply a meal write to every day it affects. Missing days are invalidated so a later read cannot join a pre-write request. */
export function upsertMealInCache(signedInId: string, meal: Meal, previousDate?: string): void {
  const mealDate = dateKey(meal.eatenAt);
  const dates = new Set([mealDate, previousDate].filter((x): x is string => !!x));
  for (const date of dates) {
    const key = mealsKey(signedInId, meal.personId, date);
    const entry = get<Meal[]>(key);
    if (!entry) {
      invalidateKey(key);
      continue;
    }
    const rest = entry.data.filter((m) => m.id !== meal.id);
    const next = date === mealDate ? sortedMeals([...rest, meal]) : rest;
    set(key, next);
  }
  invalidate(keyFor(signedInId, recentMealsPath().split("?")[0]!));
}

export function removeMealFromCache(signedInId: string, meal: Meal): void {
  const key = mealsKey(signedInId, meal.personId, dateKey(meal.eatenAt));
  const entry = get<Meal[]>(key);
  if (entry) set(key, entry.data.filter((m) => m.id !== meal.id));
  else invalidateKey(key);
  invalidate(keyFor(signedInId, recentMealsPath().split("?")[0]!));
}

export function updateReminderInCache(signedInId: string, reminder: Reminder): void {
  const key = remindersKey(signedInId);
  const entry = get<Reminder[]>(key);
  if (entry) set(key, entry.data.map((r) => (r.id === reminder.id ? reminder : r)));
}

export function removeReminderFromCache(signedInId: string, reminderId: string): void {
  const key = remindersKey(signedInId);
  const entry = get<Reminder[]>(key);
  if (entry) set(key, entry.data.filter((r) => r.id !== reminderId));
}

export function updateShoppingListCaches(signedInId: string, list: ShoppingList): void {
  const currentKey = currentShoppingKey(signedInId);
  const current = get<ShoppingList | null>(currentKey);
  if (current?.data?.id === list.id) set(currentKey, list);
  invalidateKey(shoppingListsKey(signedInId));
  invalidateKey(libraryKey(signedInId));
}

export function invalidateReyhan(personId: string): void {
  invalidateKey(reyhanPlanKey(personId));
  invalidate(reyhanDishesKey(personId));
  invalidateKey(reyhanPrefsKey(personId));
  invalidateKey(currentMenuKey(personId));
  invalidateKey(currentShoppingKey(personId));
  invalidateKey(shoppingListsKey(personId));
  invalidateKey(libraryKey(personId));
}

export function updateInboxItemCache(signedInId: string, item: InboxItem): void {
  const key = inboxKey(signedInId);
  const entry = get<InboxItem[]>(key);
  if (entry) set(key, entry.data.map((x) => (x.id === item.id ? item : x)));
}

export function updatePrefsCache(signedInId: string, prefs: Prefs): void {
  set(prefsKey(signedInId), prefs);
}

export function updateMeCaches(person: Person): void {
  set(meKey(person.id), person);
  const peopleEntry = get<Person[]>(peopleKey(person.id));
  if (peopleEntry) {
    set(peopleKey(person.id), peopleEntry.data.map((p) => (p.id === person.id ? person : p)));
  }
}

function ignore<T>(p: Promise<T>): Promise<void> {
  return p.then(
    () => undefined,
    () => undefined,
  );
}

function desktopShell(): boolean {
  try {
    return window.matchMedia("(min-width: 900px)").matches;
  } catch {
    return false;
  }
}

/** Launch fan-out, started before React renders. All requests go through in-flight dedupe. */
export function warmStartupCache(me: Person): void {
  const today = todayKey();
  void ignore(load(meKey(me.id), () => api.me()));
  void ignore(loadMeals(me.id, me.id, today));
  void ignore(load(peopleKey(me.id), () => api.people()));
  void ignore(load(botsKey(me.id), () => api.bots()));
  void ignore(load(botStatusKey(me.id), () => api.botStatus()));
  if (!desktopShell()) void ignore(load(inboxKey(me.id), () => api.inbox()));

  const path = stripBase(window.location.pathname);
  const query = new URLSearchParams(window.location.search);
  if (path === "/nar") {
    const viewed = query.get("person") ?? me.id;
    void ignore(loadMeals(me.id, viewed, today));
    void ignore(loadRecentMeals(me.id, viewed));
  } else if (path.startsWith("/bot/")) {
    const botId = path.split("/")[2] as BotId | undefined;
    if (botId && BOTS.some((b) => b.id === botId && b.kind === "chat" && b.status === "live")) {
      void ignore(load(messagesKey(me.id, botId), () => api.messages(botId)));
      if (botId === "papatya") void ignore(load(remindersKey(me.id), () => api.reminders()));
    }
  } else if (path === "/settings") {
    void ignore(load(prefsKey(me.id), () => api.prefs()));
    void ignore(load(modelsKey(me.id), () => api.models()));
  }
}

function idle(fn: () => void): void {
  const ric = (globalThis as typeof globalThis & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;
  if (typeof ric === "function") ric(fn, { timeout: 2500 });
  else setTimeout(fn, 0);
}

const EINFACH_BOTS: BotId[] = ["nar", "reyhan", "papatya", "lale"];
let idleWarmSession = -1;

/** One sequential low-priority warm pass per session. */
export function warmIdleCache(me: Person): void {
  const session = captureSession();
  if (idleWarmSession === session.generation) return;
  idleWarmSession = session.generation;
  const today = todayKey();
  const jobs: (() => Promise<void>)[] = [
    () => ignore(load(prefsKey(me.id), () => api.prefs())),
    () => ignore(load(modelsKey(me.id), () => api.models())),
    () => ignore(load(peopleKey(me.id), () => api.people())),
  ];
  if (me.role === "admin") jobs.push(() => ignore(load(appleStatusKey(me.id), () => api.appleStatus())));
  jobs.push(() => ignore(load(connectionsKey(me.id), () => api.connections())));
  jobs.push(
    () => ignore(load(libraryKey(me.id), () => api.library())),
    () => ignore(load(activityKey(me.id), () => api.activity())),
    () => ignore(load(currentMenuKey(me.id), () => api.currentMenu())),
    () => ignore(load(currentShoppingKey(me.id), () => api.currentShopping())),
    () => ignore(load(reyhanPlanKey(me.id), () => api.getActiveMealPlan())),
    () => ignore(load(reyhanDishesKey(me.id), () => api.listDishes())),
    () => ignore(load(reyhanPrefsKey(me.id), () => api.listFoodPrefs())),
    () => ignore(load(inboxKey(me.id), () => api.inbox())),
    () => ignore(loadMeals(me.id, me.id, today)),
    () => ignore(loadRecentMeals(me.id)),
  );
  const chatBots = BOTS.filter(
    (b) => b.kind === "chat" && b.status === "live" && (!me.simpleMode || EINFACH_BOTS.includes(b.id)),
  );
  for (const bot of chatBots) {
    jobs.push(() => ignore(load(messagesKey(me.id, bot.id), () => api.messages(bot.id))));
  }
  if (chatBots.some((b) => b.id === "papatya")) {
    jobs.push(() => ignore(load(remindersKey(me.id), () => api.reminders())));
  }

  const runNext = (index: number) => {
    if (index >= jobs.length || !hasActiveSession() || !isSessionCurrent(session.generation)) return;
    idle(() => {
      if (!hasActiveSession() || !isSessionCurrent(session.generation)) return;
      void jobs[index]!().finally(() => runNext(index + 1));
    });
  };
  runNext(0);
}

/** Nar's neighbourhood warm-up: two days back and one forward after the visible day has data. */
export function prefetchNarNeighbourhood(signedInId: string, viewedPersonId: string, date: string): void {
  const dates = [-2, -1, 1]
    .map((n) => addDays(date, n))
    .filter((day) => get(mealsKey(signedInId, viewedPersonId, day)) === undefined);
  idle(() => {
    void dates.reduce<Promise<void>>(
      (chain, day) => chain.then(() => ignore(loadMeals(signedInId, viewedPersonId, day))),
      Promise.resolve(),
    );
  });
}

export function cachedMessages(personId: string, botId: BotId): ChatMessage[] | undefined {
  return get<ChatMessage[]>(messagesKey(personId, botId))?.data;
}
