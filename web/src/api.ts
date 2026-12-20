import type {
  ActivityEntry,
  BarcodeProduct,
  BotStatus,
  InboxItem,
  LibraryEntry,
  ModelOption,
  Prefs,
  RecentMeal,
  RunStep,
  Card,
  ShoppingList,
  UpdateMeRequest,
  UpdateShoppingItemRequest,
  AddShoppingItemRequest,
  WeekMenu,
  ApiError,
  BotId,
  BotsResponse,
  ChatMessage,
  Reminder,
  SendMessageRequest,
  UpdateReminderRequest,
  CreateMealRequest,
  LoginRequest,
  Meal,
  MealId,
  MeResponse,
  ParseRequest,
  ParsedMeal,
  PeopleResponse,
  Person,
  UpdateMealRequest,
  CalendarFeedResponse,
  ConnectICloudRequest,
  ConnectionKind,
  ConnectionStatus,
  ConnectionsResponse,
  UpdateCalendarConnectionRequest,
  MealPlan,
  MealPlanSlot,
  Dish,
  DishIngredient,
  DishEffort,
  CreateDishRequest,
  UpdateDishRequest,
  FoodPref,
  FoodPrefKind,
  PersonId,
  LogActualMealRequest,
  LogActualMealResponse,
  SlotAlternativeOption,
  ImportRecipeRequest,
  ImportRecipeResponse,
  ShoppingReconcileDiff,
} from "../../shared/types";
import { resetIdentityForMismatch, setMe, signOut } from "./me-store";
import { captureSession, isSessionCurrent, StaleSessionError, type SessionSnapshot } from "./session";

export const DEMO = import.meta.env.MODE === "demo";
export const MOCK = DEMO || (typeof location !== "undefined" && new URLSearchParams(location.search).has("mock"));

export interface ApplePersonStatus {
  id: string;
  name: string;
  reminderListId: string | null;
  calendarId: string | null;
  reminderListTitle: string | null;
  calendarTitle: string | null;
  source: string | null;
}

export interface AppleSyncStatus {
  ok: true;
  helper: "built" | "missing";
  permissions: { reminders: string; calendars: string } | null;
  connected: boolean;
  enabled: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  remindersByPerson: Record<string, string>;
  calendarByPerson: Record<string, string>;
  people: ApplePersonStatus[];
}

export interface AppleSyncResult {
  ok: boolean;
  skipped?: "disabled";
  pushed: number;
  pulled: number;
  deleted: number;
  error?: string;
  errors?: string[];
}

/** GET /api/connections/reminders-shortcut/guide step (shown when signing isn't possible). */
export interface ShortcutGuideStep {
  title: string;
  detail: string;
}

/** Installing the shortcut either downloads the signed .shortcut file or, in guide mode, returns build steps. */
export type ShortcutInstallResult = { mode: "file" } | { mode: "guide"; steps: ShortcutGuideStep[] };

export const MESSAGE_PAGE_SIZE = 40;

export interface MessagesRequest {
  before?: string;
  limit?: number;
}

export interface CreateMealPlanRequest {
  title: string;
  subtitle?: string;
  startDate: string;
  endDate?: string | null;
  slots?: UpsertMealSlotRequest[];
}

export interface UpsertMealSlotRequest {
  id?: string;
  date?: string | null;
  slot?: MealPlanSlot["slot"];
  title: string;
  dishId?: string | null;
  time?: string | null;
  note?: string | null;
  tags?: string[];
  ingredients?: Omit<DishIngredient, "position">[];
  position?: number;
  replace?: boolean;
}

export interface UpdateMealSlotRequest {
  date?: string | null;
  slot?: MealPlanSlot["slot"];
  title?: string;
  dishId?: string | null;
  time?: string | null;
  status?: MealPlanSlot["status"];
  actualText?: string | null;
  note?: string | null;
  tags?: string[];
  ingredients?: Omit<DishIngredient, "position">[];
  position?: number;
}

export interface MoveMealSlotRequest {
  date: string | null;
  mode?: "move" | "swap" | "replace";
}

export interface ReconcileShoppingRequest {
  planId?: string;
  listId?: string;
  from?: string;
  to?: string;
  mode: "preview" | "apply" | "add_only";
}

export interface ReconcileShoppingResponse {
  diff: ShoppingReconcileDiff;
  list?: ShoppingList;
}

export interface AddRecipeIngredientsRequest {
  items: {
    name: string;
    qty?: string | null;
    category?: string;
    sourceLabel?: string;
    dishId?: string | null;
    slotId?: string | null;
  }[];
}

export interface ListDishesParams {
  q?: string;
  tag?: string;
  favorite?: boolean;
  effort?: DishEffort;
}

export interface ReyhanApi {
  getActiveMealPlan(): Promise<MealPlan | null>;
  createMealPlan(body: CreateMealPlanRequest): Promise<MealPlan>;
  upsertMealSlots(planId: string, slots: UpsertMealSlotRequest[]): Promise<MealPlan>;
  updateMealSlot(planId: string, slotId: string, patch: UpdateMealSlotRequest): Promise<MealPlan>;
  deleteMealSlot(planId: string, slotId: string): Promise<MealPlan>;
  moveMealSlot(planId: string, slotId: string, body: MoveMealSlotRequest): Promise<MealPlan>;
  swapMealSlots(planId: string, slotAId: string, slotBId: string): Promise<MealPlan>;
  logActualMeal(planId: string, slotId: string, req: LogActualMealRequest): Promise<LogActualMealResponse>;
  undoMealPlan(planId: string): Promise<MealPlan>;
  getSlotAlternatives(planId: string, slotId: string): Promise<{ options: SlotAlternativeOption[] }>;
  listDishes(params?: ListDishesParams): Promise<Dish[]>;
  getDish(dishId: string): Promise<Dish>;
  createDish(body: CreateDishRequest): Promise<Dish>;
  updateDish(dishId: string, body: UpdateDishRequest): Promise<Dish>;
  deleteDish(dishId: string): Promise<void>;
  rateDish(dishId: string, rating: number, note?: string | null): Promise<Dish>;
  seedDishes(): Promise<{ seeded: number }>;
  generateDishSteps(dishId: string): Promise<Dish>;
  importRecipe(body: ImportRecipeRequest): Promise<ImportRecipeResponse>;
  listFoodPrefs(): Promise<FoodPref[]>;
  addFoodPref(body: { personId?: PersonId | null; kind: FoodPrefKind; text: string }): Promise<FoodPref>;
  deleteFoodPref(id: string): Promise<void>;
  reconcileShopping(body: ReconcileShoppingRequest): Promise<ReconcileShoppingResponse>;
  addRecipeIngredientsToShopping(items: AddRecipeIngredientsRequest["items"]): Promise<ShoppingList>;
}

export type Api = Backend & ReyhanApi;

export interface Backend {
  me(): Promise<MeResponse>;
  people(): Promise<PeopleResponse>;
  meals(personId: string | undefined, date: string): Promise<Meal[]>;
  createMeal(req: CreateMealRequest): Promise<Meal>;
  updateMeal(id: MealId, req: UpdateMealRequest): Promise<Meal>;
  deleteMeal(id: MealId): Promise<void>;
  restoreMeal(id: MealId): Promise<Meal>;
  /** ai: let the server's LLM split the foods (slower, ~1–2s). Without ai it's the local rules parser. */
  parse(raw: string, opts?: { ai?: boolean; signal?: AbortSignal }): Promise<ParsedMeal>;
  bots(): Promise<BotsResponse>;
  messages(botId: BotId, opts?: MessagesRequest): Promise<ChatMessage[]>;
  /** Streams the reply. Resolves after `done` or `error`; rejects with ApiNetworkError if the connection drops. */
  sendMessage(botId: BotId, text: string, handlers: StreamHandlers, signal?: AbortSignal): Promise<void>;
  clearMessages(botId: BotId): Promise<void>;
  reminders(): Promise<Reminder[]>;
  // ---- v0.3 ----
  updateMe(req: UpdateMeRequest): Promise<Person>;
  prefs(): Promise<Prefs>;
  updatePrefs(req: Partial<Prefs>): Promise<Prefs>;
  models(): Promise<ModelOption[]>;
  botStatus(): Promise<BotStatus[]>;
  inbox(): Promise<InboxItem[]>;
  resolveInbox(id: string, action: string): Promise<InboxItem>;
  currentMenu(): Promise<WeekMenu | null>;
  menus(): Promise<WeekMenu[]>;
  currentShopping(): Promise<ShoppingList | null>;
  shoppingLists(): Promise<ShoppingList[]>;
  updateShoppingItem(listId: string, itemId: string, req: UpdateShoppingItemRequest): Promise<ShoppingList>;
  addShoppingItem(listId: string, req: AddShoppingItemRequest): Promise<ShoppingList>;
  deleteShoppingItem(listId: string, itemId: string): Promise<ShoppingList>;
  activity(opts?: { botId?: BotId; all?: boolean }): Promise<ActivityEntry[]>;
  library(): Promise<LibraryEntry[]>;
  libraryResearch(messageId: string): Promise<ChatMessage>;
  parsePhoto(file: Blob, personId?: string): Promise<ParsedMeal>;
  barcode(ean: string): Promise<BarcodeProduct | null>;
  recentMeals(personId?: string): Promise<RecentMeal[]>;
  pushKey(): Promise<string>;
  pushSubscribe(sub: PushSubscriptionJSON): Promise<void>;
  pushUnsubscribe(endpoint: string): Promise<void>;
  pushTest(): Promise<void>;
  updateReminder(id: string, req: UpdateReminderRequest): Promise<Reminder>;
  deleteReminder(id: string): Promise<void>;
  appleStatus(): Promise<AppleSyncStatus>;
  appleConnect(): Promise<AppleSyncStatus>;
  appleSync(): Promise<AppleSyncResult>;
  appleSetEnabled(enabled: boolean): Promise<AppleSyncStatus>;
  // ---- connections (per person) ----
  connections(): Promise<ConnectionsResponse>;
  connectICloud(req: ConnectICloudRequest): Promise<ConnectionStatus>;
  updateICloudConnection(req: UpdateCalendarConnectionRequest): Promise<ConnectionStatus>;
  deleteConnection(kind: ConnectionKind): Promise<void>;
  syncICloud(): Promise<ConnectionStatus>;
  installShortcut(): Promise<ShortcutInstallResult>;
  calendarFeed(): Promise<CalendarFeedResponse>;
  login(code: string): Promise<Person>;
  logout(): Promise<void>;
}

export interface StreamHandlers {
  onUser?(m: ChatMessage): void;
  /** v0.3: a new (or updated, same index) run step. */
  onStep?(index: number, step: RunStep): void;
  /** v0.3: a card the reply contains. */
  onCard?(card: Card): void;
  onDelta?(text: string): void;
  onDone?(m: ChatMessage): void;
  onError?(error: string): void;
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class ApiNetworkError extends Error {
  constructor() {
    super("Keine Verbindung. Bitte versuch es gleich nochmal.");
    this.name = "ApiNetworkError";
  }
}

export function isNetworkError(e: unknown): e is ApiNetworkError {
  return e instanceof ApiNetworkError;
}

export class IdentityMismatchError extends Error {
  constructor() {
    super("Das Konto hat gewechselt.");
    this.name = "IdentityMismatchError";
  }
}

export function isIdentityMismatchError(error: unknown): error is IdentityMismatchError {
  return error instanceof IdentityMismatchError;
}

function personFromBody(body: unknown): Person | null {
  if (typeof body !== "object" || body === null) return null;
  const p = body as Partial<Person>;
  return typeof p.id === "string" && typeof p.name === "string" ? (p as Person) : null;
}

let adoptingIdentity: Promise<void> | null = null;

function adoptRealPerson(personId: string, body: unknown): void {
  if (adoptingIdentity) return;
  adoptingIdentity = (async () => {
    resetIdentityForMismatch();
    try {
      const direct = personFromBody(body);
      const real = direct?.id === personId ? direct : await call<Person>("/api/me");
      setMe(real);
    } catch {
      signOut();
    }
  })().finally(() => {
    adoptingIdentity = null;
  });
}

function checkResponseSession(res: Response, session: SessionSnapshot, body?: unknown): void {
  if (!isSessionCurrent(session.generation)) throw new StaleSessionError();
  const responsePerson = res.headers.get("x-yaren-person");
  if (responsePerson && session.personId && responsePerson !== session.personId) {
    adoptRealPerson(responsePerson, body);
    throw new IdentityMismatchError();
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const session = captureSession();
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      ...init,
    });
  } catch {
    throw new ApiNetworkError();
  }
  if (res.status === 204) {
    checkResponseSession(res, session);
    return undefined as T;
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* keep default message */
  }
  checkResponseSession(res, session, body);
  if (!res.ok) {
    const message =
      (body as ApiError | null)?.error ??
      (res.status === 401 ? "Bitte zuerst anmelden." : "Etwas ist schiefgelaufen");
    if (res.status === 401 && path !== "/api/login") onUnauthorized?.();
    throw new HttpError(res.status, message);
  }
  return body as T;
}

export function patchMessagePin(botId: BotId, id: string, pinned: boolean): Promise<void> {
  return call(`/api/bots/${botId}/messages/${id}`, { method: "PATCH", body: JSON.stringify({ pinned }) });
}

const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

/** POST + read the text/event-stream body (EventSource can't POST). */
async function streamMessage(botId: BotId, text: string, h: StreamHandlers, signal?: AbortSignal): Promise<void> {
  const session = captureSession();
  const body: SendMessageRequest & { clientRequestId: string } = {
    text,
    clientRequestId: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  };
  let res: Response;
  try {
    res = await fetch(`/api/bots/${botId}/messages`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
    throw new ApiNetworkError();
  }
  checkResponseSession(res, session);
  if (!res.ok || !res.body) {
    let message = "Etwas ist schiefgelaufen";
    try {
      message = ((await res.json()) as ApiError).error ?? message;
    } catch {
      /* keep default */
    }
    if (res.status === 401) onUnauthorized?.();
    h.onError?.(message);
    return;
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let cut: number;
      while ((cut = buf.indexOf("\n\n")) !== -1) {
        const frame = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        let event = "message";
        let data = "";
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (!data) continue;
        if (!isSessionCurrent(session.generation)) throw new StaleSessionError();
        const payload = JSON.parse(data);
        if (event === "user") h.onUser?.(payload as ChatMessage);
        else if (event === "step") h.onStep?.((payload as { index: number }).index, (payload as { step: RunStep }).step);
        else if (event === "card") h.onCard?.(payload as Card);
        else if (event === "delta") h.onDelta?.((payload as { text: string }).text);
        else if (event === "done") h.onDone?.(payload as ChatMessage);
        else if (event === "error") h.onError?.((payload as ApiError).error);
      }
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
    if (e instanceof StaleSessionError) throw e;
    throw new ApiNetworkError();
  }
}

const httpBackend: Backend = {
  me: () => call("/api/me"),
  people: () => call("/api/people"),
  meals: (personId, date) => {
    const params = new URLSearchParams({ date });
    if (personId) params.set("personId", personId);
    return call(`/api/meals?${params.toString()}`);
  },
  createMeal: (req) => call("/api/meals", json(req)),
  updateMeal: (id, req) => call(`/api/meals/${id}`, { method: "PATCH", body: JSON.stringify(req) }),
  deleteMeal: (id) => call(`/api/meals/${id}`, { method: "DELETE" }),
  restoreMeal: (id) => call(`/api/meals/${id}/restore`, { method: "POST" }),
  parse: (raw, opts) => {
    const body: ParseRequest = { raw, ai: opts?.ai };
    return call("/api/parse", { ...json(body), signal: opts?.signal });
  },
  bots: () => call("/api/bots"),
  messages: (botId, opts) => {
    const params = new URLSearchParams({ limit: String(opts?.limit ?? MESSAGE_PAGE_SIZE) });
    if (opts?.before) params.set("before", opts.before);
    return call(`/api/bots/${botId}/messages?${params.toString()}`);
  },
  sendMessage: (botId, text, h, signal) => streamMessage(botId, text, h, signal),
  clearMessages: (botId) => call(`/api/bots/${botId}/messages`, { method: "DELETE" }),
  reminders: () => call("/api/reminders"),
  updateReminder: (id, req) => call(`/api/reminders/${id}`, { method: "PATCH", body: JSON.stringify(req) }),
  deleteReminder: (id) => call(`/api/reminders/${id}`, { method: "DELETE" }),
  updateMe: (req) => call("/api/me", { method: "PATCH", body: JSON.stringify(req) }),
  prefs: () => call("/api/prefs"),
  updatePrefs: (req) => call("/api/prefs", { method: "PATCH", body: JSON.stringify(req) }),
  models: () => call("/api/models"),
  botStatus: () => call("/api/bots/status"),
  inbox: () => call("/api/inbox"),
  resolveInbox: (id, action) => call(`/api/inbox/${id}/resolve`, json({ action })),
  currentMenu: () => call("/api/menus/current"),
  menus: () => call("/api/menus"),
  currentShopping: () => call("/api/shopping/current"),
  shoppingLists: () => call("/api/shopping"),
  updateShoppingItem: (l, i, req) => call(`/api/shopping/${l}/items/${i}`, { method: "PATCH", body: JSON.stringify(req) }),
  addShoppingItem: (l, req) => call(`/api/shopping/${l}/items`, json(req)),
  deleteShoppingItem: (l, i) => call(`/api/shopping/${l}/items/${i}`, { method: "DELETE" }),
  activity: (opts) => {
    const p = new URLSearchParams();
    if (opts?.botId) p.set("botId", opts.botId);
    if (opts?.all) p.set("all", "1");
    return call(`/api/activity?${p.toString()}`);
  },
  library: () => call("/api/library"),
  libraryResearch: (id) => call(`/api/library/research/${id}`),
  parsePhoto: async (file, personId) => {
    const session = captureSession();
    const form = new FormData();
    form.set("file", file);
    if (personId) form.set("personId", personId);
    let res: Response;
    try {
      res = await fetch("/api/nar/photo", { method: "POST", body: form, credentials: "same-origin" });
    } catch {
      throw new ApiNetworkError();
    }
    const body = await res.json().catch(() => null);
    checkResponseSession(res, session, body);
    if (!res.ok) throw new HttpError(res.status, (body as ApiError | null)?.error ?? "Etwas ist schiefgelaufen");
    return body as ParsedMeal;
  },
  barcode: async (ean) => {
    try {
      return await call<BarcodeProduct>(`/api/nar/barcode/${encodeURIComponent(ean)}`);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return null;
      throw e;
    }
  },
  recentMeals: (personId) => call(`/api/meals/recent${personId ? `?personId=${encodeURIComponent(personId)}` : ""}`),
  pushKey: async () => (await call<{ publicKey: string }>("/api/push/key")).publicKey,
  pushSubscribe: (sub) => call("/api/push/subscribe", json(sub)),
  pushUnsubscribe: (endpoint) => call("/api/push/subscribe", { method: "DELETE", body: JSON.stringify({ endpoint }) }),
  pushTest: () => call("/api/push/test", { method: "POST" }),
  appleStatus: () => call("/api/apple/status"),
  appleConnect: () => call("/api/apple/connect", { method: "POST" }),
  appleSync: () => call("/api/apple/sync", { method: "POST" }),
  appleSetEnabled: (enabled) => call("/api/apple/config", { method: "PATCH", body: JSON.stringify({ enabled }) }),
  connections: () => call("/api/connections"),
  connectICloud: (req) => call("/api/connections/icloud-calendar", json(req)),
  updateICloudConnection: (req) => call("/api/connections/icloud-calendar", { method: "PATCH", body: JSON.stringify(req) }),
  deleteConnection: (kind) => call(`/api/connections/${kind}`, { method: "DELETE" }),
  syncICloud: () => call("/api/connections/icloud-calendar/sync", { method: "POST" }),
  calendarFeed: () => call("/api/connections/calendar-feed"),
  installShortcut: async () => {
    const session = captureSession();
    let res: Response;
    try {
      res = await fetch("/api/connections/reminders-shortcut/install", { credentials: "same-origin" });
    } catch {
      throw new ApiNetworkError();
    }
    checkResponseSession(res, session);
    const ctype = res.headers.get("content-type") ?? "";
    if (!res.ok) {
      let message = "Etwas ist schiefgelaufen";
      try {
        message = ((await res.json()) as ApiError).error ?? message;
      } catch {
        /* keep default */
      }
      if (res.status === 401) onUnauthorized?.();
      throw new HttpError(res.status, message);
    }
    if (ctype.includes("application/json")) {
      const body = (await res.json()) as { steps?: ShortcutGuideStep[] };
      return { mode: "guide", steps: body.steps ?? [] };
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "Yaren Erinnerungen.shortcut";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return { mode: "file" };
  },
  login: (code: string) => {
    const body: LoginRequest = { code };
    return call("/api/login", json(body));
  },
  logout: () => call("/api/logout", { method: "POST" }),
};

function dishesPath(params?: ListDishesParams): string {
  const q = new URLSearchParams();
  if (params?.q) q.set("q", params.q);
  if (params?.tag) q.set("tag", params.tag);
  if (params?.favorite !== undefined) q.set("favorite", params.favorite ? "true" : "false");
  if (params?.effort) q.set("effort", params.effort);
  const suffix = q.toString();
  return `/api/reyhan/dishes${suffix ? `?${suffix}` : ""}`;
}

const reyhanBackend: ReyhanApi = {
  getActiveMealPlan: () => call("/api/reyhan/plan/current"),
  createMealPlan: (body) => call("/api/reyhan/plans", json(body)),
  upsertMealSlots: (planId, slots) => call(`/api/reyhan/plans/${encodeURIComponent(planId)}/slots`, json({ slots })),
  updateMealSlot: (planId, slotId, patch) =>
    call(`/api/reyhan/plans/${encodeURIComponent(planId)}/slots/${encodeURIComponent(slotId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteMealSlot: (planId, slotId) =>
    call(`/api/reyhan/plans/${encodeURIComponent(planId)}/slots/${encodeURIComponent(slotId)}`, { method: "DELETE" }),
  moveMealSlot: (planId, slotId, body) =>
    call(`/api/reyhan/plans/${encodeURIComponent(planId)}/slots/${encodeURIComponent(slotId)}/move`, json(body)),
  swapMealSlots: (planId, slotAId, slotBId) =>
    call(`/api/reyhan/plans/${encodeURIComponent(planId)}/slots/swap`, json({ slotAId, slotBId })),
  logActualMeal: (planId, slotId, req) =>
    call(`/api/reyhan/plans/${encodeURIComponent(planId)}/slots/${encodeURIComponent(slotId)}/log-actual`, json(req)),
  undoMealPlan: (planId) => call(`/api/reyhan/plans/${encodeURIComponent(planId)}/undo`, { method: "POST" }),
  getSlotAlternatives: (planId, slotId) =>
    call(`/api/reyhan/plans/${encodeURIComponent(planId)}/slots/${encodeURIComponent(slotId)}/alternatives`, { method: "POST" }),
  listDishes: (params) => call(dishesPath(params)),
  getDish: (dishId) => call(`/api/reyhan/dishes/${encodeURIComponent(dishId)}`),
  createDish: (body) => call("/api/reyhan/dishes", json(body)),
  updateDish: (dishId, body) =>
    call(`/api/reyhan/dishes/${encodeURIComponent(dishId)}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteDish: (dishId) => call(`/api/reyhan/dishes/${encodeURIComponent(dishId)}`, { method: "DELETE" }),
  rateDish: (dishId, rating, note) =>
    call(`/api/reyhan/dishes/${encodeURIComponent(dishId)}/rating`, json({ rating, note })),
  seedDishes: async () => {
    const raw = await call<{ seeded?: number; created?: number }>("/api/reyhan/dishes/seed", { method: "POST" });
    return { seeded: raw.seeded ?? raw.created ?? 0 };
  },
  generateDishSteps: (dishId) => call(`/api/reyhan/dishes/${encodeURIComponent(dishId)}/steps`, { method: "POST" }),
  importRecipe: (body) => call("/api/reyhan/import-recipe", json(body)),
  listFoodPrefs: () => call("/api/reyhan/prefs"),
  addFoodPref: (body) => call("/api/reyhan/prefs", json(body)),
  deleteFoodPref: (id) => call(`/api/reyhan/prefs/${encodeURIComponent(id)}`, { method: "DELETE" }),
  reconcileShopping: async (body) => {
    const raw = await call<ReconcileShoppingResponse | ShoppingReconcileDiff>("/api/reyhan/shopping/reconcile", json(body));
    return "diff" in raw ? raw : { diff: raw };
  },
  addRecipeIngredientsToShopping: (items) => call("/api/reyhan/shopping/add-ingredients", json({ items })),
};

let mockBackendPromise: Promise<Api> | null = null;

function loadMockBackend(): Promise<Api> {
  mockBackendPromise ??= import("./dev-mock").then((m) => m.createMockBackend());
  return mockBackendPromise;
}

const lazyMockBackend = new Proxy({} as Api, {
  get(_target, prop) {
    if (typeof prop === "symbol") return undefined;
    return (...args: unknown[]) =>
      loadMockBackend().then((backend): Promise<unknown> => {
        if (!(prop in backend)) {
          throw new Error(`Mock backend is missing API method "${prop}"`);
        }
        const method = backend[prop as keyof Api] as (...a: unknown[]) => Promise<unknown>;
        return method.apply(backend, args);
      });
  },
});

export const api: Api = MOCK ? lazyMockBackend : { ...httpBackend, ...reyhanBackend };
