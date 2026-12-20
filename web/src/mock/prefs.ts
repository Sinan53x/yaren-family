import type { ActivityEntry, BotId, BotStatus, CalendarInfo, ChatMessage, ConnectionKind, ConnectionStatus, LibraryEntry, ModelOption, Prefs, RunStep, StepKind } from "../../../shared/types";
import type { AppleSyncResult, AppleSyncStatus, Backend, ShortcutInstallResult } from "../api";
import { isoFromDate } from "../format";
import type { MockCtx } from "./ctx";
import { mockWeek } from "./household";

/** Mocks for prefs/models/me/status/activity/library. */

const MIN = 60_000;
const iso = (msAgo: number) => isoFromDate(new Date(Date.now() - msAgo));

const MODELS: ModelOption[] = [
  { id: "default", label: "Standard", note: "schnell, Standard" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "gründlich, gut bei Planung und Texten" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "sehr schnell, kurze Antworten" },
  { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", note: "stark bei Recherche und Zahlen" },
];

function step(kind: StepKind, label: string, detail: string, agoMs: number, ms: number): RunStep {
  return { kind, label, detail, startedAt: iso(agoMs), ms, status: "done" };
}

interface Run {
  messageId: string;
  botId: BotId;
  request: string;
  agoMs: number;
  model: string;
  steps: RunStep[];
}

function runs(): Run[] {
  const base = "default";
  const t = (agoMs: number) => agoMs;
  return [
    {
      messageId: "act-1",
      botId: "reyhan",
      request: "Plan mir die Woche, Mama mag kein scharfes Essen, Sonntag wird vorgekocht",
      agoMs: 14 * MIN,
      model: "claude-sonnet-5-5",
      steps: [
        step("gedanke", "Gedanke", "Plane Mo–So für zwei Personen, Sonntag als Kochtag.", t(14 * MIN), 400),
        step("lesen", "Gelesen", "Mahlzeiten der letzten 14 Tage gelesen", t(14 * MIN - 400), 300),
        step("befehl", "Befehl", "get_current_menu → kein Menü für diese Woche", t(14 * MIN - 700), 200),
        step("befehl", "Befehl", "save_week_menu(7 Tage, Kochtag So) → Menü gespeichert", t(14 * MIN - 900), 13300),
        step("karte", "Karte", "Wochenmenü", t(14 * MIN - 14200), 0),
      ],
    },
    {
      messageId: "act-2",
      botId: "reyhan",
      request: "Mach mir daraus eine Einkaufsliste",
      agoMs: 12 * MIN,
      model: "claude-sonnet-5-5",
      steps: [
        step("gedanke", "Gedanke", "Zutaten aus dem Wochenmenü zusammenfassen und nach Bereich sortieren.", t(12 * MIN), 500),
        step("befehl", "Befehl", "save_shopping_list(8 Artikel) → Liste gespeichert, Freigabe angefragt", t(12 * MIN - 500), 2600),
        step("karte", "Karte", "Einkaufsliste", t(12 * MIN - 3100), 0),
      ],
    },
    {
      messageId: "act-3",
      botId: "papatya",
      request: "Erinnere mich jeden Tag um 20 Uhr an die Tabletten",
      agoMs: 62 * MIN,
      model: base,
      steps: [
        step("gedanke", "Gedanke", "Tägliche Erinnerung um 20:00 anlegen.", t(62 * MIN), 600),
        step("befehl", "Befehl", "create_reminder(„Tabletten nehmen“, 20:00, täglich) → angelegt", t(62 * MIN - 600), 400),
        step("karte", "Karte", "Erinnerungen · Heute", t(62 * MIN - 1000), 0),
      ],
    },
    {
      messageId: "act-4",
      botId: "suembuel",
      request: "Wie viel Vitamin D braucht man im Winter?",
      agoMs: 26 * 60 * MIN,
      model: "gpt-6.1-sol",
      steps: [
        step("gedanke", "Gedanke", "Empfehlungen für Erwachsene suchen, deutsche Quellen bevorzugen.", t(26 * 60 * MIN), 700),
        step("suche", "Suche", "„vitamin d bedarf winter erwachsene“ → 6 Treffer", t(26 * 60 * MIN - 700), 2100),
        step("lesen", "Gelesen", "dge.de · Referenzwerte Vitamin D", t(26 * 60 * MIN - 2800), 3400),
        step("lesen", "Gelesen", "rki.de · Vitamin-D-Versorgung in Deutschland", t(26 * 60 * MIN - 6200), 4100),
        step("karte", "Karte", "Recherche · 4 Quellen", t(26 * 60 * MIN - 10300), 0),
      ],
    },
    {
      messageId: "act-5",
      botId: "lale",
      request: "Wie entkalke ich die Kaffeemaschine?",
      agoMs: 49 * 60 * MIN,
      model: base,
      steps: [step("gedanke", "Gedanke", "Einfache Schritt-für-Schritt-Anleitung, ohne Spezialmittel.", t(49 * 60 * MIN), 500)],
    },
  ];
}

const RESEARCH_ID = "act-4";

export function prefsMock(ctx: MockCtx): Pick<
  Backend,
  | "updateMe"
  | "prefs"
  | "updatePrefs"
  | "models"
  | "botStatus"
  | "activity"
  | "library"
  | "libraryResearch"
  | "appleStatus"
  | "appleConnect"
  | "appleSync"
  | "appleSetEnabled"
  | "connections"
  | "connectICloud"
  | "updateICloudConnection"
  | "deleteConnection"
  | "syncICloud"
  | "installShortcut"
  | "calendarFeed"
> {
  let prefs: Prefs = { pinned: ["nar", "papatya", "reyhan"], models: {}, notifications: false };
  const copy = (): Prefs => ({ ...prefs, pinned: [...prefs.pinned], models: { ...prefs.models } });

  let appleEnabled = true;
  let appleLastSyncAt: string | null = iso(20 * MIN);
  let appleLastError: string | null = null;

  const appleTitle = (personId: string, name: string) => (personId === "deniz" ? "Yaren" : `Yaren – ${name}`);
  const appleStatusValue = (): AppleSyncStatus => {
    const people = ctx.people.map((person) => {
      const title = appleTitle(person.id, person.name);
      return {
        id: person.id,
        name: person.name,
        reminderListId: `list-${person.id}`,
        calendarId: `cal-${person.id}`,
        reminderListTitle: title,
        calendarTitle: title,
        source: "iCloud",
      };
    });
    return {
      ok: true,
      helper: "built",
      permissions: { reminders: "fullAccess", calendars: "fullAccess" },
      connected: appleEnabled,
      enabled: appleEnabled,
      lastSyncAt: appleLastSyncAt,
      lastError: appleLastError,
      remindersByPerson: Object.fromEntries(people.map((p) => [p.id, p.reminderListId!])),
      calendarByPerson: Object.fromEntries(people.map((p) => [p.id, p.calendarId!])),
      people,
    };
  };

  // ---- connections (per person) ----
  interface MockConn {
    icloud: {
      connected: boolean;
      account: string | null;
      readCalendarIds: string[];
      writeCalendarId: string | null;
      calendars: CalendarInfo[];
      lastSyncAt: string | null;
      lastError: string | null;
    };
    shortcut: { connected: boolean; lastSeenAt: string | null };
    feedToken: string | null;
  }

  const MOCK_CALS: CalendarInfo[] = [
    { id: "cal-privat", name: "Privat", color: "#2156F5" },
    { id: "cal-yaren", name: "Yaren", color: "#1FAE6A" },
    { id: "cal-geb", name: "Geburtstage", color: "#E5483F" },
  ];
  const conns = new Map<string, MockConn>();
  const connFor = (personId: string): MockConn => {
    let c = conns.get(personId);
    if (!c) {
      c = {
        icloud: { connected: false, account: null, readCalendarIds: [], writeCalendarId: null, calendars: [], lastSyncAt: null, lastError: null },
        shortcut: { connected: false, lastSeenAt: null },
        feedToken: null,
      };
      conns.set(personId, c);
    }
    return c;
  };
  // Deniz starts connected so screenshots show the full state; Mama starts empty.
  {
    const s = connFor("deniz");
    s.icloud = {
      connected: true,
      account: "deniz@example.com",
      readCalendarIds: MOCK_CALS.map((c) => c.id),
      writeCalendarId: "cal-yaren",
      calendars: MOCK_CALS,
      lastSyncAt: iso(25 * MIN),
      lastError: null,
    };
    s.shortcut = { connected: true, lastSeenAt: iso(3 * 60 * MIN) };
    s.feedToken = "mock-feed-deniz";
  }

  const statusOf = (kind: ConnectionKind, c: MockConn): ConnectionStatus => {
    const base = { kind, account: null, readCalendarIds: [] as string[], writeCalendarId: null, calendars: [] as CalendarInfo[], lastSyncAt: null, lastError: null, lastSeenAt: null };
    if (kind === "icloud-calendar") {
      const i = c.icloud;
      return { ...base, connected: i.connected, account: i.account, readCalendarIds: i.readCalendarIds, writeCalendarId: i.writeCalendarId, calendars: i.calendars, lastSyncAt: i.lastSyncAt, lastError: i.lastError };
    }
    if (kind === "reminders-shortcut") {
      return { ...base, connected: c.shortcut.connected, lastSeenAt: c.shortcut.lastSeenAt };
    }
    return { ...base, connected: c.feedToken !== null };
  };
  const connectionsValue = (): ConnectionStatus[] => {
    const c = connFor(ctx.me().id);
    return (["icloud-calendar", "reminders-shortcut", "calendar-feed"] as ConnectionKind[]).map((k) => statusOf(k, c));
  };

  const GUIDE_STEPS = [
    { title: "Kurzbefehl installieren", detail: "Tippe auf „Kurzbefehl installieren“. iOS öffnet die Kurzbefehle-App, tippe dort auf „Fertig“." },
    { title: "Einmal ausführen", detail: "Öffne die Kurzbefehle-App, tippe auf den Yaren-Kurzbefehl und starte ihn einmal mit dem Pfeil." },
    { title: "Optional: täglich automatisch", detail: "In Kurzbefehle → Automation → „+“ → „Täglich“ → diesen Kurzbefehl wählen → „Sofort ausführen“ aktivieren." },
  ];

  return {
    async updateMe(req) {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(120);
      const p = { ...ctx.me(), ...req };
      ctx.setPerson(p);
      return p;
    },
    async prefs() {
      return copy();
    },
    async updatePrefs(req) {
      if (req.pinned && req.pinned.length > 3) throw new Error("Es können höchstens 3 Helferinnen angeheftet werden.");
      prefs = { ...prefs, ...req };
      return copy();
    },
    async models() {
      return MODELS;
    },
    async botStatus() {
      const { menu } = mockWeek();
      const today = menu.days.find((d) => d.tags.includes("heute"));
      const status: BotStatus[] = [
        { botId: "nar", lastActivityAt: iso(2 * 60 * MIN), status: "Mittagessen um 12:40 eingetragen" },
        { botId: "reyhan", lastActivityAt: iso(2 * MIN), status: today ? `Heute: ${today.dish}` : "Sonntag: 3 Gerichte geplant" },
        { botId: "papatya", lastActivityAt: iso(62 * MIN), status: "Nächste: Tabletten 20:00" },
        { botId: "lale", lastActivityAt: iso(49 * 60 * MIN), status: "Klar! So geht’s: Wasser mit etwas Zitronensäure einfüllen …" },
        { botId: "suembuel", lastActivityAt: iso(26 * 60 * MIN), status: "Für Erwachsene nennt die DGE 20 µg Vitamin D pro Tag …" },
      ];
      return status;
    },
    async activity(opts) {
      await ctx.sleep(150);
      const me = ctx.me();
      const mine = runs().map<ActivityEntry>((r) => ({
        messageId: r.messageId,
        botId: r.botId,
        personId: me.id,
        request: r.request.slice(0, 120),
        steps: r.steps,
        model: r.model,
        createdAt: iso(r.agoMs),
        totalMs: r.steps.reduce((sum, s) => sum + (s.ms ?? 0), 0),
      }));
      const others: ActivityEntry[] =
        opts?.all && me.role === "admin"
          ? [
              {
                messageId: "act-m1",
                botId: "papatya",
                personId: "mama",
                request: "Morgen um 15 Uhr Arzttermin",
                steps: [
                  step("gedanke", "Gedanke", "Einmalige Erinnerung für morgen 15:00.", 3 * 60 * MIN, 500),
                  step("befehl", "Befehl", "create_reminder(„Arzttermin“, morgen 15:00) → angelegt", 3 * 60 * MIN - 500, 400),
                ],
                model: "default",
                createdAt: iso(3 * 60 * MIN),
                totalMs: 900,
              },
            ]
          : [];
      return [...mine, ...others]
        .filter((e) => !opts?.botId || e.botId === opts.botId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async appleStatus() {
      await ctx.sleep(80);
      return appleStatusValue();
    },
    async appleConnect() {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(500);
      appleEnabled = true;
      appleLastError = null;
      appleLastSyncAt = isoFromDate(new Date());
      return appleStatusValue();
    },
    async appleSync(): Promise<AppleSyncResult> {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(450);
      appleLastError = null;
      appleLastSyncAt = isoFromDate(new Date());
      return { ok: true, pushed: 3, pulled: 1, deleted: 0 };
    },
    async appleSetEnabled(enabled) {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(120);
      appleEnabled = enabled;
      if (enabled) appleLastSyncAt = isoFromDate(new Date());
      return appleStatusValue();
    },
    async connections() {
      await ctx.sleep(80);
      return connectionsValue();
    },
    async connectICloud(req) {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(600);
      if (!req.email.includes("@")) throw new Error("Bitte eine gültige Apple-ID angeben.");
      if (req.appPassword.trim() === "falsch") throw new Error("Apple-ID oder app-spezifisches Passwort stimmt nicht.");
      const c = connFor(ctx.me().id);
      c.icloud = {
        connected: true,
        account: req.email.trim(),
        readCalendarIds: MOCK_CALS.map((x) => x.id),
        writeCalendarId: MOCK_CALS.some((x) => x.id === "cal-yaren") ? "cal-yaren" : MOCK_CALS[0]!.id,
        calendars: MOCK_CALS,
        lastSyncAt: null,
        lastError: null,
      };
      return statusOf("icloud-calendar", c);
    },
    async updateICloudConnection(req) {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(150);
      const c = connFor(ctx.me().id);
      if (!c.icloud.connected) throw new Error("Noch nicht verbunden.");
      if (req.readCalendarIds) c.icloud.readCalendarIds = req.readCalendarIds;
      if (req.writeCalendarId !== undefined) c.icloud.writeCalendarId = req.writeCalendarId;
      return statusOf("icloud-calendar", c);
    },
    async deleteConnection(kind) {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(150);
      const c = connFor(ctx.me().id);
      if (kind === "icloud-calendar") c.icloud = { ...c.icloud, connected: false, account: null, readCalendarIds: [], writeCalendarId: null, calendars: [], lastSyncAt: null, lastError: null };
      if (kind === "reminders-shortcut") c.shortcut = { connected: false, lastSeenAt: null };
      if (kind === "calendar-feed") c.feedToken = null;
    },
    async syncICloud() {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(500);
      const c = connFor(ctx.me().id);
      if (!c.icloud.connected) throw new Error("Noch nicht verbunden.");
      c.icloud.lastSyncAt = isoFromDate(new Date());
      c.icloud.lastError = null;
      return statusOf("icloud-calendar", c);
    },
    async installShortcut(): Promise<ShortcutInstallResult> {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(600);
      const c = connFor(ctx.me().id);
      c.shortcut.connected = true;
      c.shortcut.lastSeenAt = isoFromDate(new Date()); // pretend the first run already synced
      if (ctx.params.has("conn-guide")) return { mode: "guide", steps: GUIDE_STEPS };
      return { mode: "file" };
    },
    async calendarFeed() {
      if (ctx.offline) throw new Error("Keine Verbindung. Bitte versuch es gleich nochmal.");
      await ctx.sleep(120);
      const c = connFor(ctx.me().id);
      c.feedToken ??= `mock-${ctx.me().id}-${Math.random().toString(36).slice(2, 10)}`;
      return { url: `webcal://${location.host}/feed/${c.feedToken}.ics` };
    },
    async library() {
      await ctx.sleep(150);
      const { menu, list, prev } = mockWeek();
      const entries: LibraryEntry[] = [
        { id: menu.id, kind: "menu", botId: "reyhan", title: `Wochenmenü ${menu.title}`, subtitle: menu.subtitle, createdAt: iso(3 * 60 * MIN) },
        { id: list.id, kind: "shopping", botId: "reyhan", title: list.title, subtitle: `${list.items.length} Artikel`, createdAt: iso(3 * 60 * MIN) },
        { id: RESEARCH_ID, kind: "research", botId: "suembuel", title: "Wie viel Vitamin D braucht man im Winter?", subtitle: "4 Quellen", createdAt: iso(26 * 60 * MIN) },
        { id: prev.id, kind: "menu", botId: "reyhan", title: `Wochenmenü ${prev.title}`, subtitle: prev.subtitle, createdAt: iso(7 * 24 * 60 * MIN) },
        { id: "list-prev", kind: "shopping", botId: "reyhan", title: "Einkaufsliste letzte Woche", subtitle: "8 Artikel", createdAt: iso(7 * 24 * 60 * MIN) },
      ];
      return entries;
    },
    async libraryResearch(messageId): Promise<ChatMessage> {
      await ctx.sleep(150);
      if (messageId !== RESEARCH_ID) throw new Error("Nicht gefunden");
      return {
        id: RESEARCH_ID,
        botId: "suembuel",
        personId: ctx.me().id,
        role: "assistant",
        text: "Für Erwachsene nennt die DGE **20 µg (800 I. E.) Vitamin D pro Tag**, wenn die körpereigene Bildung fehlt [1]. Im Winter reicht die Sonne in Deutschland dafür nicht aus; viele Menschen liegen im Frühjahr unter dem empfohlenen Blutwert [2]. Ob ein Präparat sinnvoll ist, klärt am besten der Hausarzt mit einem Bluttest [3].",
        createdAt: iso(26 * 60 * MIN),
        cards: [
          {
            type: "research",
            query: "vitamin d bedarf winter erwachsene",
            sources: [
              { title: "Vitamin D: Referenzwerte", url: "https://www.dge.de/wissenschaft/referenzwerte/vitamin-d/", snippet: "Schätzwert für die Zufuhr bei fehlender endogener Synthese: 20 µg pro Tag." },
              { title: "Vitamin-D-Versorgung in Deutschland", url: "https://www.rki.de/DE/Themen/Gesundheit-und-Gesellschaft/Ernaehrung/vitamin-d.html", snippet: "Im Winterhalbjahr sinken die Blutwerte bei einem großen Teil der Bevölkerung." },
              { title: "Wann ein Vitamin-D-Test sinnvoll ist", url: "https://www.gesundheitsinformation.de/vitamin-d.html", snippet: "Routinemäßige Tests ohne Beschwerden oder Risikofaktoren werden nicht empfohlen." },
              { title: "Vitamin D — Fact Sheet", url: "https://ods.od.nih.gov/factsheets/VitaminD-Consumer/", snippet: "Recommended intake for adults is 600–800 IU daily." },
            ],
          },
        ],
        steps: runs().find((r) => r.messageId === RESEARCH_ID)!.steps,
        model: "gpt-6.1-sol",
        pinned: false,
      };
    },
  };
}
