// Shared contract between server/ and web/. Change only with the owner's sign-off.
// All times are ISO 8601 strings with an offset, interpreted in Europe/Berlin (TIME_ZONE).

export const TIME_ZONE = "Europe/Berlin";

export type PersonId = string;
export type MealId = string;

export type Role = "admin" | "member";

export type Locale = "de" | "en" | "tr";
export type TextSize = "normal" | "gross" | "sehr-gross";

export interface Person {
  id: PersonId;
  name: string; // "Deniz", "Mama"
  role: Role;
  simpleMode: boolean; // Einfach-Modus: 19px body, only the helpers she uses
  locale: Locale;
  /** v0.3. Default "normal" ("gross" for simpleMode seeds). */
  textSize: TextSize;
}

/** Which part of the day a meal belongs to. Derived from eatenAt, never chosen by hand. */
export type MealSlot = "fruehstueck" | "mittag" | "nachmittag" | "abend" | "nacht";

/** How the time was determined, shown as a hint in the feedforward chip. */
export type TimeSource =
  | "explicit" // "um 11:00", "halb 12", "at 11am"
  | "relative" // "vor einer Stunde", "gerade"
  | "slot" // only a meal word: "zum Frühstück" → default time for that slot
  | "now"; // nothing said → the time she pressed send

/** One food in a meal. qty belongs only to this food: "2 Spiegeleier auf 3 Scheiben Brot" →
 *  [{name:"Spiegeleier", qty:"2"}, {name:"Sauerteigbrot", qty:"3 Scheiben"}]. */
export interface MealItem {
  name: string; // spelled properly, German nouns capitalised: "Champignons", "Spiegeleier"
  qty: string | null; // "2", "3 Scheiben", "1 Teller", "eine Handvoll"; null if not said
}

/** v0.3: ParsedMeal also carries kcal (AI estimate, null otherwise). */
/** "rules": the deterministic parser (instant, offline). "ai": the LLM split the foods (time/day still from rules). */
export type ParseSource = "rules" | "ai";

export interface ParsedMeal {
  /** What she ate, cleaned of time phrases and filler ("Hatte", "gegessen"). Never empty if input had food words.
   *  With source "ai" it is also spell-corrected ("Spiegel Eier" → "Spiegeleier"), otherwise her words. */
  what: string;
  /** The individual foods. Rules: split on "," / " und " / " and " / "+", leading number becomes qty.
   *  AI: every food separately with its own qty. */
  items: MealItem[];
  source: ParseSource;
  /** v0.3: AI kcal estimate for the whole meal (null for rules). */
  kcal: number | null;
  /** Resolved moment, ISO with offset in TIME_ZONE. */
  eatenAt: string;
  timeSource: TimeSource;
  /** Day word found: affects eatenAt's date. */
  day: "heute" | "gestern" | "vorgestern";
  slot: MealSlot;
}

export interface Meal {
  id: MealId;
  personId: PersonId;
  /** The original sentence exactly as typed, kept for trust and later re-parsing by Pi Durable. */
  raw: string;
  what: string;
  items: MealItem[];
  eatenAt: string;
  slot: MealSlot;
  timeSource: TimeSource;
  /** v0.3: AI estimate for the whole meal; null when unknown (rules parse, AI failure). */
  kcal: number | null;
  /** v0.3: how it was captured. */
  via: "text" | "photo" | "barcode" | "voice";
  createdAt: string;
  updatedAt: string;
}

// ---- HTTP API (JSON). All /api routes need the session cookie "yaren_session"; 401 otherwise.

/** GET /api/me → Person */
export type MeResponse = Person;

/** GET /api/people → Person[]  (admin sees everyone; member sees only self) */
export type PeopleResponse = Person[];

/** GET /api/meals?personId=<id>&date=YYYY-MM-DD → Meal[] sorted by eatenAt asc.
 *  personId defaults to me. A member may only read their own; admin may read anyone's. */
export type MealsResponse = Meal[];

/** POST /api/meals → 201 Meal.
 *  Server parses `raw` with parseMeal(raw, now). Client may override what/eatenAt after the user edited a chip. */
export interface CreateMealRequest {
  raw: string;
  /** v0.3, default "text". */
  via?: "text" | "photo" | "barcode" | "voice";
  /** v0.3: client may pass the AI kcal it showed. */
  kcal?: number | null;
  what?: string;
  /** The items the client showed (from an "ai" parse). If absent the server runs the AI parse itself (rules on failure). */
  items?: MealItem[];
  eatenAt?: string;
  personId?: PersonId; // admin only; default me
}

/** PATCH /api/meals/:id → Meal. Only the owner or an admin. */
export interface UpdateMealRequest {
  what?: string; // changing what re-runs the AI item split (rules on failure)
  eatenAt?: string;
}

/** DELETE /api/meals/:id → 204 (soft delete, so "Rückgängig" works).
 *  POST /api/meals/:id/restore → Meal. */

/** POST /api/parse { raw, ai? } → ParsedMeal.
 *  ai false/absent: the same rules function the client runs locally.
 *  ai true: time/day/slot from rules, what+items from the LLM (timeout 6s → rules result, source "rules"). */
export interface ParseRequest {
  raw: string;
  ai?: boolean;
}

/** POST /api/login { code } → 200 Person and sets the session cookie; 401 { error } on a wrong or expired code.
 *  Codes are 6 digits, one-time, valid 24h. GET /join/:token does the same and redirects to "/". */
export interface LoginRequest {
  code: string;
}

/** POST /api/logout → 204, clears the cookie. */

export interface ApiError {
  error: string; // German, human-readable, safe to show
}

// ---- Bots (v0.2) ---------------------------------------------------------------

export type BotId = "lale" | "nar" | "reyhan" | "papatya" | "suembuel";

export interface BotInfo {
  id: BotId;
  name: string; // "Nar"
  /** Short German subtitle for lists and the chat header: "Essenstagebuch". */
  tagline: string;
  /** "diary" = Nar's custom screen; "chat" = generic chat screen. */
  kind: "diary" | "chat";
  /** "soon" shows the bot greyed with a "Bald" tag and no screen. */
  status: "live" | "soon";
  /** One-line intro shown in the empty chat, in the bot's voice. */
  intro: string;
  /** 2–3 tap-to-send example prompts for the empty chat. */
  suggestions: string[];
}

/** GET /api/bots → BotInfo[] in sidebar order. The registry lives in shared/bots.ts. */
export type BotsResponse = BotInfo[];

export type ChatRole = "user" | "assistant";

export interface ChatMessage {
  id: string;
  botId: BotId;
  /** Whose conversation this is (each person has their own thread per bot). */
  personId: PersonId;
  role: ChatRole;
  text: string; // plain text with light markdown: **bold**, "- " lists, line breaks
  createdAt: string;
  /** v0.3 (assistant only): structured cards rendered under/instead of text, in order. */
  cards: Card[];
  /** v0.3 (assistant only): what the bot actually did, for the work pill + Aktivität inspector. */
  steps: RunStep[];
  /** v0.3 (assistant only): model id that answered, e.g. "provider/model-name". */
  model: string | null;
  /** v0.3 (user only): pinned request shown with "Angeheftet" above the thread. */
  pinned: boolean;
}

/** GET /api/bots/:botId/messages → ChatMessage[] ascending, the last 100 of my thread. 404 for unknown/soon/diary bots. */
export type MessagesResponse = ChatMessage[];

/** POST /api/bots/:botId/messages { text } → 200 text/event-stream with these events (each `data:` is JSON):
 *    event: user   data: ChatMessage            (the stored user message, sent first)
 *    event: step   data: { index: number; step: RunStep }  (v0.3: new or updated step; same index = update)
 *    event: card   data: Card                   (v0.3: a card the reply will contain, as soon as it exists)
 *    event: delta  data: { text: string }       (assistant text chunks, in order)
 *    event: done   data: ChatMessage            (the stored assistant message, full text)
 *    event: error  data: ApiError               (German; the user message stays stored)
 *  Validation errors (empty text, >4000 chars, unknown bot) are plain 400/404 JSON before the stream starts. */
export interface SendMessageRequest {
  text: string;
}

/** DELETE /api/bots/:botId/messages → 204. Clears my thread with that bot ("Neues Gespräch"). */

// ---- Papatya reminders (v0.2; push notifications come in v0.3) ------------------

export interface Reminder {
  id: string;
  personId: PersonId;
  /** v0.3: grouping in the Erinnerungen card. Existing rows: "Allgemein". */
  category: string;
  text: string; // "Tabletten nehmen"
  dueAt: string; // ISO with offset in TIME_ZONE
  /** null = once; otherwise repeats. */
  repeat: null | "daily" | "weekly";
  /** "reminder" for Erinnerungen, "event" for Termine synced to Apple Calendar. */
  kind: "reminder" | "event";
  /** ISO end time for kind="event". */
  endAt: string | null;
  done: boolean; // for repeat reminders: done for the current occurrence
  createdAt: string;
}

/** GET /api/reminders → Reminder[] (mine, ascending dueAt, not done first).
 *  PATCH /api/reminders/:id { done?: boolean, text?: string, dueAt?: string } → Reminder.
 *  DELETE /api/reminders/:id → 204.
 *  Papatya creates/lists/deletes reminders itself via LLM tool calls during chat. */
export interface UpdateReminderRequest {
  done?: boolean;
  text?: string;
  dueAt?: string;
}
export type RemindersResponse = Reminder[];

// ==== v0.3 =======================================================================
// Everything below is new in v0.3.

// ---- Run steps (work pill "Reyhan braut … 14 s · 4 Schritte", Aktivität inspector) ----

/** Real things the server did while answering. Never invented. */
export type StepKind =
  | "gedanke" // a one-line summary of the model's reasoning (first sentence of reasoning_content, ≤140 chars)
  | "befehl" // a tool call: label = tool in German ("Erinnerung anlegen"), detail = args summary → result summary
  | "suche" // a web search: detail = query → n results
  | "lesen" // fetched a page or read data (e.g. "Mahlzeiten der letzten 14 Tage gelesen")
  | "karte"; // produced a card: detail = card title

export interface RunStep {
  kind: StepKind;
  label: string; // German, short: "Gedanke", "Befehl", "Suche", "Gelesen", "Karte"
  detail: string; // one or two lines, plain text
  startedAt: string;
  ms: number | null; // null while running
  status: "running" | "done" | "error";
}

// ---- Cards ----

export type Card = MenuCard | ShoppingCard | RemindersCard | MealCard | ResearchCard | DishCard | VisualCard;

export interface VisualCard {
  type: "visual";
  /** Unique id per visual (used for height caching and multi-visual turns). */
  id: string;
  /** Short human-readable title (accessibility, step detail, fullscreen header, filename). */
  title: string;
  /** Self-contained HTML fragment or inline <svg> markup rendered in a sandboxed iframe. */
  html: string;
  /** Suggested initial height in CSS pixels before live ResizeObserver measurement. */
  height?: number;
  /** Optional short caption shown in step timelines and compact previews. */
  caption?: string;
}

export type MenuDayTag = "vorgekocht" | "heute" | "kochtag";
export interface MenuDay {
  date: string; // YYYY-MM-DD
  weekday: string; // "Mo"
  dish: string;
  time: string | null; // "18:30"
  tags: MenuDayTag[];
  note: string | null;
}
export interface WeekMenu {
  id: string;
  title: string; // "16.–22. November"
  subtitle: string; // "7 Abendessen · ohne Schärfe · Kochtag Sonntag"
  days: MenuDay[];
  createdBy: PersonId;
  createdAt: string;
  updatedAt: string;
}
export interface MenuCard {
  type: "menu";
  menu: WeekMenu;
}

export interface ShoppingItem {
  id: string;
  name: string;
  qty: string | null; // "500 g", "2 Bund"
  category: string; // "Gemüse", "Milchprodukte", "Vorrat", "Sonstiges"
  checked: boolean;
  addedBy: BotId | PersonId;
  /** Optional v2 provenance metadata (manual vs plan-derived, e.g. "Mo · Sa"). */
  origin?: "manual" | "plan";
  sourceLabel?: string | null;
}
export interface ShoppingList {
  id: string;
  title: string; // "Einkaufsliste KW 47"
  items: ShoppingItem[];
  /** Set once someone approved it in "Wartet auf dich" (or created it themselves). */
  approvedBy: PersonId | null;
  createdAt: string;
  updatedAt: string;
}
export interface ShoppingCard {
  type: "shopping";
  list: ShoppingList;
}

export interface RemindersCard {
  type: "reminders";
  title: string; // "Heute"
  summary: string; // "7 Erinnerungen · 2 überfällig · 1 erledigt"
  groups: { label: string; reminders: Reminder[] }[]; // label = category ("Familie", "Arzt", …)
  /** Reminder ids changed by this reply, with the previous due time ("gestern, 18:00 → heute, 09:00"). */
  changed: { id: string; from: string; to: string }[];
}

export interface MealCard {
  type: "meal";
  meal: Meal;
}

export interface ResearchSource {
  title: string;
  url: string;
  snippet: string;
}
export interface ResearchCard {
  type: "research";
  query: string;
  sources: ResearchSource[];
}

// Reminder gains a category (v0.3). Existing rows: "Allgemein".
export interface ReminderV3Fields {
  category: string; // "Familie", "Arzt", "Haushalt", "Allgemein", …
}

// ---- Preferences & settings ----

/** Curated models from the configured LLM provider the user may pick per bot. */
export interface ModelOption {
  id: string; // provider model id
  label: string; // "Standard"
  note: string; // "schnell, Standard"
}

export interface Prefs {
  /** Max 3, ordered. Default ["nar","papatya","reyhan"]. */
  pinned: BotId[];
  /** Per-bot model override; absent = server default. */
  models: Partial<Record<BotId, string>>;
  notifications: boolean; // push enabled by the user (subscription may still be missing)
}

/** GET /api/prefs → Prefs.  PATCH /api/prefs Partial<Prefs> → Prefs (pinned >3 → 400). */
/** GET /api/models → ModelOption[] (curated list, first = default). */
/** PATCH /api/me { locale?, simpleMode?, textSize? } → Person. Member may change own; admin may PATCH /api/people/:id too. */
export interface UpdateMeRequest {
  locale?: Locale;
  simpleMode?: boolean;
  textSize?: TextSize;
}

/** Per-bot thread summary for the sidebar's recents and Home status lines. */
export interface BotStatus {
  botId: BotId;
  /** ISO of my last message in that thread, or null. Sidebar shows "jetzt", "vor 1 Std", "gestern", "Mo". */
  lastActivityAt: string | null;
  /** One German line for Home/sidebar: Nar "Mittag um 12:40 eingetragen", Papatya "Nächste: Tabletten 20:00",
   *  Reyhan "Heute: Linsensuppe", Lale/Sümbül: start of last answer. null if nothing yet. */
  status: string | null;
}
/** GET /api/bots/status → BotStatus[] (mine). */

// ---- Wartet auf dich (inbox) ----

export type InboxKind = "approve_list" | "question" | "overdue" | "nudge";
export interface InboxAction {
  id: string; // "approve" | "later" | "done" | "snooze" | free id for question answers
  label: string; // "Freigeben", "Später", "Erledigt", "+1 Std"
  style: "primary" | "soft" | "ghost";
}
export interface InboxItem {
  id: string;
  personId: PersonId; // who has to decide
  botId: BotId;
  kind: InboxKind;
  title: string;
  body: string;
  /** Optional preview card (e.g. the shopping list to approve). */
  card: Card | null;
  actions: InboxAction[];
  createdAt: string;
  resolvedAt: string | null;
  resolution: string | null; // action id
}
/** GET /api/inbox → InboxItem[] (mine, unresolved first, newest first; resolved from last 7 days).
 *  POST /api/inbox/:id/resolve { action } → InboxItem. Side effects by kind:
 *   approve_list/approve → list.approvedBy = me;  overdue/done → reminder done;  overdue/snooze → dueAt +1h;
 *   question/<id> → the answer is posted into that bot's thread as my message and the bot replies. */
export interface ResolveInboxRequest {
  action: string;
}

// ---- Household: menus & shopping (Reyhan; Lale can add items) ----
/** GET /api/menus/current → WeekMenu | null (latest).  GET /api/menus → WeekMenu[] (Bibliothek).
 *  GET /api/shopping/current → ShoppingList | null.  GET /api/shopping → ShoppingList[].
 *  PATCH /api/shopping/:listId/items/:itemId { checked?: boolean, name?, qty? } → ShoppingList.
 *  POST /api/shopping/:listId/items { name, qty?, category? } → ShoppingList.
 *  DELETE /api/shopping/:listId/items/:itemId → ShoppingList. Lists/menus are shared by the family. */
export interface UpdateShoppingItemRequest {
  checked?: boolean;
  name?: string;
  qty?: string | null;
}
export interface AddShoppingItemRequest {
  name: string;
  qty?: string | null;
  category?: string;
}

// ---- Aktivität ----
export interface ActivityEntry {
  messageId: string;
  botId: BotId;
  personId: PersonId;
  /** The user request that started the run (first 120 chars). */
  request: string;
  steps: RunStep[];
  model: string | null;
  createdAt: string;
  totalMs: number | null;
}
/** GET /api/activity?botId= → ActivityEntry[] (mine, newest first, last 50; admin sees family with ?all=1). */

// ---- Bibliothek ----
export type LibraryKind = "menu" | "shopping" | "research";
export interface LibraryEntry {
  id: string; // entity id (menu id, list id, or assistant message id for research)
  kind: LibraryKind;
  botId: BotId;
  title: string;
  subtitle: string;
  createdAt: string;
}
/** GET /api/library → LibraryEntry[] (family-shared menus/lists + my research answers, newest first).
 *  GET /api/library/research/:messageId → ChatMessage (the full research answer with its card). */

// ---- Nar capture (v0.3) ----
/** POST /api/nar/photo  multipart form: file=<image>, personId? → ParsedMeal (source "ai", via photo).
 *    Uses the vision model; 413 if > 8 MB; German error if not food.
 *  GET /api/nar/barcode/:ean → { name: string; brand: string | null; kcalPer100g: number | null } | 404
 *    (Open Food Facts lookup, cached in DB).
 *  GET /api/meals/recent?personId= → MealItem-based quick picks: { what: string; count: number }[] top 6 last 30 days.
 *  Creating a meal accepts CreateMealRequest.via and returns Meal with kcal. */
export interface RecentMeal {
  what: string;
  count: number;
}
export interface BarcodeProduct {
  ean: string;
  name: string;
  brand: string | null;
  kcalPer100g: number | null;
}

// ---- Push (Papatya reminders, Nar nudge, inbox) ----
/** GET /api/push/key → { publicKey: string }.
 *  POST /api/push/subscribe PushSubscriptionJSON → 204.  DELETE /api/push/subscribe { endpoint } → 204.
 *  POST /api/push/test → 204 (sends "Mitteilungen sind an." to my devices).
 *  Server scheduler (every 60 s): due reminders (once per occurrence; daily/weekly roll dueAt forward after firing),
 *  Nar nudge for simpleMode people with no meal by 14:00 / 19:30 (once per day each),
 *  new inbox items. Payload: { title, body, url } — url opens the right screen. */

// ==== Connections (per person): own calendar + own reminders =========================
// Every family member connects THEIR OWN Apple calendar and reminders from Einstellungen → Verbindungen.
// - Calendar: iCloud CalDAV with Apple-ID + app-specific password (two-way; Papatya reads it and writes appointments).
// - Reminders: Apple has no internet API for (upgraded) Reminders, so a personal signed Apple Shortcut does it on
//   the person's iPhone: it pulls Yaren reminders into Apple Reminders and reports completions back.
// - Calendar feed: a private webcal:// subscription of the person's Yaren reminders/appointments (read-only, any app).

export type ConnectionKind = "icloud-calendar" | "reminders-shortcut" | "calendar-feed";

export interface CalendarInfo {
  id: string; // CalDAV collection URL
  name: string;
  color: string | null;
}

export interface ConnectionStatus {
  kind: ConnectionKind;
  connected: boolean;
  /** icloud-calendar: the Apple-ID email; others: null. Never the password. */
  account: string | null;
  /** icloud-calendar: calendars Papatya reads (ids). */
  readCalendarIds: string[];
  /** icloud-calendar: calendar new appointments go to. */
  writeCalendarId: string | null;
  calendars: CalendarInfo[];
  lastSyncAt: string | null;
  lastError: string | null; // German
  /** reminders-shortcut: when the shortcut last checked in. */
  lastSeenAt: string | null;
}

/** GET /api/connections → ConnectionStatus[] (mine, one per kind, connected or not). */
export type ConnectionsResponse = ConnectionStatus[];

/** POST /api/connections/icloud-calendar { email, appPassword } → ConnectionStatus (verifies by listing calendars;
 *  400 German error on bad credentials). The password is stored encrypted (AES-GCM, key from .env CONNECTIONS_KEY). */
export interface ConnectICloudRequest {
  email: string;
  appPassword: string; // xxxx-xxxx-xxxx-xxxx
}
/** PATCH /api/connections/icloud-calendar { readCalendarIds?, writeCalendarId? } → ConnectionStatus. */
export interface UpdateCalendarConnectionRequest {
  readCalendarIds?: string[];
  writeCalendarId?: string | null;
}
/** DELETE /api/connections/:kind → 204 (forget credentials/token).
 *  POST /api/connections/icloud-calendar/sync → ConnectionStatus.
 *  GET /api/connections/reminders-shortcut/install → the person's signed .shortcut file (Content-Disposition: attachment;
 *    filename="Yaren Erinnerungen.shortcut"). Creates/rotates the personal sync token embedded in it.
 *  GET /api/connections/calendar-feed → { url: "webcal://…/feed/<token>.ics" } (creates the token on first call). */
export interface CalendarFeedResponse {
  url: string;
}

// ==== Reyhan v2: Living Meal Plan, Dish Memory, Video-to-Recipe & Cook Mode ==========

export type DishEffort = "quick" | "normal" | "weekend";
export type DishSource = "manual" | "reyhan" | "instagram" | "tiktok" | "url" | "nar";

export interface DishIngredient {
  position: number;
  name: string;
  quantity: number | null;
  unit: string | null;
  display: string | null; // fallback human text like "1 Prise" or "300 g"
  category: string; // "Gemüse", "Milchprodukte", "Fleisch & Fisch", "Vorrat", "Sonstiges"
  optional?: boolean;
}

export interface RecipeStep {
  id: string;
  order: number;
  track: string; // e.g. "Topf", "Pfanne", "Ofen", "Vorbereitung", "Finish"
  title: string;
  instruction: string;
  parallelHint: string | null; // e.g. "Läuft während die Pasta kocht"
  ingredients: string[]; // ingredient names used in this step
  timerSeconds: number | null;
  timerLabel: string | null; // e.g. "Pasta", "Hähnchen"
  startMinute: number | null; // for parallel Gantt preview
  durationMinute: number | null;
}

export interface DishRating {
  personId: PersonId;
  rating: number; // 1..5
  note: string | null;
  updatedAt: string;
}

export interface Dish {
  id: string;
  name: string;
  description: string;
  tags: string[];
  effort: DishEffort;
  prepMinutes: number | null;
  cookMinutes: number | null;
  servings: number;
  source: DishSource;
  sourceUrl: string | null;
  sourceAuthor: string | null;
  favorite: boolean;
  timesCooked: number;
  lastCookedAt: string | null;
  notes: string | null;
  ingredients: DishIngredient[];
  steps: RecipeStep[];
  ratings: DishRating[];
  createdBy: PersonId;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDishRequest {
  name: string;
  description?: string;
  tags?: string[];
  effort?: DishEffort;
  prepMinutes?: number | null;
  cookMinutes?: number | null;
  servings?: number;
  source?: DishSource;
  sourceUrl?: string | null;
  sourceAuthor?: string | null;
  favorite?: boolean;
  notes?: string | null;
  ingredients?: Omit<DishIngredient, "position">[];
  steps?: RecipeStep[];
}

export interface UpdateDishRequest {
  name?: string;
  description?: string;
  tags?: string[];
  effort?: DishEffort;
  prepMinutes?: number | null;
  cookMinutes?: number | null;
  servings?: number;
  favorite?: boolean;
  notes?: string | null;
  ingredients?: Omit<DishIngredient, "position">[];
  steps?: RecipeStep[];
}

export type FoodPrefKind = "veto" | "preference" | "rule";
export interface FoodPref {
  id: string;
  personId: PersonId | null; // null = household-wide
  kind: FoodPrefKind;
  text: string;
  createdBy: PersonId;
  createdAt: string;
}

export type MealPlanSlotKind = "fruehstueck" | "mittag" | "abend" | "snack";
export type MealSlotStatus = "planned" | "cooked" | "improvised" | "skipped" | "ate_out";

export interface MealSlotActual {
  id: string;
  slotId: string;
  personId: PersonId;
  mealId: string | null;
  what: string;
  eatenAt: string;
  createdAt: string;
}

export interface MealPlanSlot {
  id: string;
  planId: string;
  /** YYYY-MM-DD when pinned to a day; null when sitting in "Diese Woche im Pool". */
  date: string | null;
  weekday: string | null; // derived from date ("Mo".."So"), null for pool
  slot: MealPlanSlotKind;
  title: string;
  dishId: string | null;
  time: string | null;
  status: MealSlotStatus;
  actualText: string | null;
  movedFromDate: string | null;
  note: string | null;
  tags: string[];
  ingredients: DishIngredient[];
  position: number;
  revision: number;
  actuals: MealSlotActual[];
  hasRecipeSteps: boolean;
  dishFavorite: boolean;
  createdBy: PersonId;
  updatedBy: PersonId;
  createdAt: string;
  updatedAt: string;
}

export interface MealPlan {
  id: string;
  title: string;
  subtitle: string;
  startDate: string; // YYYY-MM-DD
  endDate: string | null;
  status: "active" | "archived";
  revision: number;
  slots: MealPlanSlot[];
  /** Convenience split: slots with date != null vs date == null (pool). */
  createdBy: PersonId;
  createdAt: string;
  updatedAt: string;
  canUndo: boolean;
}

export interface DishCard {
  type: "dish";
  title?: string;
  dishes: {
    dishId: string | null;
    name: string;
    effort: DishEffort;
    prepMinutes: number | null;
    cookMinutes: number | null;
    tags: string[];
    why?: string | null;
    saved: boolean;
    hasSteps?: boolean;
  }[];
}

export interface ShoppingDiffEntry {
  itemId?: string;
  name: string;
  qty: string | null;
  oldQty?: string | null;
  category: string;
  reason: string;
}

export interface ShoppingReconcileDiff {
  listId: string | null;
  planId: string;
  add: ShoppingDiffEntry[];
  update: ShoppingDiffEntry[];
  remove: ShoppingDiffEntry[];
  keep: ShoppingDiffEntry[];
  unresolvedPastSlots: { slotId: string; date: string; title: string }[];
}

export interface LogActualMealRequest {
  status: "cooked" | "improvised" | "skipped" | "ate_out";
  actualText?: string | null;
  /** What happens to the originally planned dish if status != cooked. */
  bumpMode?: "none" | "tomorrow" | "date" | "pool" | "drop";
  bumpDate?: string | null; // YYYY-MM-DD when bumpMode === "date"
  /** If true, also logs a linked meal in Nar for the current person. */
  logToNar?: boolean;
  /** If true and status === "cooked", schedules leftovers for tomorrow. */
  hasLeftovers?: boolean;
}

export interface LogActualMealResponse {
  plan: MealPlan;
  narMealId: string | null;
  shoppingDiff: ShoppingReconcileDiff | null;
}

export interface SlotAlternativeOption {
  dishId: string | null;
  name: string;
  why: string;
  effort: DishEffort;
  prepMinutes: number | null;
  cookMinutes: number | null;
  tags: string[];
  ingredients: Omit<DishIngredient, "position">[];
  saved: boolean;
}

export interface ImportRecipeRequest {
  url?: string;
  text?: string;
  imageDataUrl?: string;
  save?: boolean;
}

export interface ImportRecipeResponse {
  needsFallback?: boolean;
  fallbackReason?: string;
  dish?: Dish;
  preview?: CreateDishRequest;
}
