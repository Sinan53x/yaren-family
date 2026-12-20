import { wallToIso } from "../shared/nar-parse";

export interface CalDavCalendar {
  /** CalDAV collection URL — the stable id stored in connections.config. */
  id: string;
  name: string;
  color: string | null;
  /** Supported components, e.g. ["VEVENT", "VTODO"]. Empty means unknown (treated as VEVENT-capable). */
  components: string[];
}

export interface CalDavObject {
  url: string;
  etag: string | null;
  /** Raw VCALENDAR/VEVENT iCalendar data. */
  ics: string;
}

export interface CalDavClient {
  calendars(): Promise<CalDavCalendar[]>;
  events(calendarId: string, fromIso: string, toIso: string): Promise<CalDavObject[]>;
  createEvent(calendarId: string, ics: string, filename: string): Promise<{ url: string; etag: string | null }>;
  updateEvent(objUrl: string, etag: string | null, ics: string): Promise<{ etag: string | null }>;
  deleteEvent(objUrl: string, etag?: string | null): Promise<void>;
}

export type CalDavClientFactory = (email: string, appPassword: string) => Promise<CalDavClient>;

let clientFactory: CalDavClientFactory | null = null;

/** Tests inject a fake factory; production uses iCloud CalDAV via tsdav. */
export function setCalDavClientFactory(factory: CalDavClientFactory | null): void {
  clientFactory = factory;
}

export function calDavClientFor(email: string, appPassword: string): Promise<CalDavClient> {
  return (clientFactory ?? createICloudClient)(email, appPassword);
}

/** True when the failure looks like rejected credentials (HTTP 401/403 or tsdav's auth errors). */
export function isCalDavAuthError(err: unknown): boolean {
  const e = err as { status?: number; statusCode?: number; message?: string } | null;
  const status = e?.status ?? e?.statusCode;
  if (status === 401 || status === 403) return true;
  const msg = typeof e?.message === "string" ? e.message : String(err ?? "");
  return /\b40[13]\b|unauthorized|forbidden|invalid credentials|authentication failed|authenticat/i.test(msg);
}

const ICLOUD_SERVER = "https://caldav.icloud.com";

async function createICloudClient(email: string, appPassword: string): Promise<CalDavClient> {
  const { DAVClient } = await import("tsdav");
  const client = new DAVClient({
    serverUrl: ICLOUD_SERVER,
    credentials: { username: email, password: appPassword },
    authMethod: "Basic",
    defaultAccountType: "caldav",
  });
  await client.login({ loadCollections: true, loadObjects: false });

  const davCalendars = () => client.account?.calendars ?? [];
  const findCalendar = (id: string) => {
    const cal = davCalendars().find((c) => c.url === id);
    if (!cal) throw new Error("Kalender nicht gefunden.");
    return cal;
  };

  return {
    async calendars() {
      return davCalendars().map((c) => ({
        id: c.url,
        name: typeof c.displayName === "string" ? c.displayName : "Kalender",
        color: typeof c.calendarColor === "string" ? c.calendarColor : null,
        components: c.components ?? [],
      }));
    },
    async events(calendarId, fromIso, toIso) {
      const calendar = findCalendar(calendarId);
      const objects = await client.fetchCalendarObjects({
        calendar,
        timeRange: { start: fromIso, end: toIso },
        expand: true,
      });
      return objects
        .filter((o) => typeof o.data === "string" && o.data.includes("BEGIN:VEVENT"))
        .map((o) => ({ url: o.url, etag: o.etag ?? null, ics: o.data as string }));
    },
    async createEvent(calendarId, ics, filename) {
      const calendar = findCalendar(calendarId);
      const res = await client.createCalendarObject({ calendar, iCalString: ics, filename });
      const location = res.headers.get("location");
      return {
        url: location ? new URL(location, calendar.url).href : "",
        etag: res.headers.get("etag"),
      };
    },
    async updateEvent(objUrl, etag, ics) {
      const res = await client.updateCalendarObject({
        calendarObject: { url: objUrl, etag: etag ?? undefined, data: ics },
      });
      return { etag: res.headers.get("etag") };
    },
    async deleteEvent(objUrl, etag) {
      await client.deleteCalendarObject({ calendarObject: { url: objUrl, etag: etag ?? undefined, data: "" } });
    },
  };
}

// ---- iCalendar helpers -------------------------------------------------------

function icsEscape(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function unfoldIcs(ics: string): string[] {
  return ics
    .replace(/\r\n[ \t]/g, "")
    .replace(/\n[ \t]/g, "")
    .split(/\r?\n/);
}

function icsUnescape(text: string): string {
  return text.replace(/\\n|\\N/g, "\n").replace(/\\([\\;,])/g, "$1");
}

function icsStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function compactToIso(value: string): string | null {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?Z?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return `${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}`;
}

/** Parses one DTSTART/DTEND value. TZID (or a floating value) is read as Europe/Berlin wall time. */
export function icsDateTime(value: string, params: string): string | null {
  const v = value.trim();
  if (/^\d{8}$/.test(v)) {
    const y = Number(v.slice(0, 4));
    const mo = Number(v.slice(4, 6));
    const d = Number(v.slice(6, 8));
    return wallToIso(y, mo, d, 0, 0, 0);
  }
  const iso = compactToIso(v);
  if (!iso) return null;
  if (v.endsWith("Z")) return `${iso}Z`;
  const [y, mo, d] = [Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10))];
  const [h, mi, s] = [Number(iso.slice(11, 13)), Number(iso.slice(14, 16)), Number(iso.slice(17, 19))];
  return wallToIso(y, mo, d, h, mi, s);
}

function parseDuration(value: string): number | null {
  const m = value.trim().match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return null;
  return (
    Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0)
  );
}

export interface ParsedVEvent {
  uid: string | null;
  title: string;
  start: string | null;
  end: string | null;
  cancelled: boolean;
}

/** Minimal VEVENT reader: enough for list_calendar. Recurrence expansion is done server-side by CalDAV. */
export function parseVEvent(ics: string): ParsedVEvent | null {
  const lines = unfoldIcs(ics);
  const startIdx = lines.findIndex((l) => l === "BEGIN:VEVENT");
  if (startIdx < 0) return null;
  const endIdx = lines.findIndex((l, i) => i > startIdx && l === "END:VEVENT");
  if (endIdx < 0) return null;

  const props = new Map<string, { value: string; params: string }>();
  for (const line of lines.slice(startIdx + 1, endIdx)) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const head = line.slice(0, colon);
    const name = head.split(";")[0]!.toUpperCase();
    if (props.has(name)) continue;
    props.set(name, { value: line.slice(colon + 1), params: head.includes(";") ? head.slice(head.indexOf(";") + 1) : "" });
  }

  const status = (props.get("STATUS")?.value ?? "").toUpperCase();
  const dtstart = props.get("DTSTART");
  const dtend = props.get("DTEND");
  const duration = props.get("DURATION");

  let start: string | null = null;
  let end: string | null = null;
  if (dtstart) start = icsDateTime(dtstart.value, dtstart.params);
  if (dtend) end = icsDateTime(dtend.value, dtend.params);
  if (start && !end && duration) {
    const secs = parseDuration(duration.value);
    if (secs !== null) end = new Date(Date.parse(start) + secs * 1000).toISOString();
  }
  if (start && !end) end = new Date(Date.parse(start) + 3600_000).toISOString();

  return {
    uid: props.get("UID")?.value ?? null,
    title: icsUnescape(props.get("SUMMARY")?.value ?? "(ohne Titel)"),
    start,
    end,
    cancelled: status === "CANCELLED",
  };
}

export interface VEventInput {
  uid: string;
  title: string;
  startIso: string;
  endIso: string;
  /** Stable per-person marker so the event is recognisable in the owner's calendar. */
  description?: string;
}

/** Builds a minimal VCALENDAR with one VEVENT, UTC times. */
export function buildVEvent(input: VEventInput): string {
  const stamp = icsStamp(new Date());
  const toCal = (iso: string) => icsStamp(new Date(iso));
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Yaren//Familienhelfer//DE",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${input.uid}`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${toCal(input.startIso)}`,
    `DTEND:${toCal(input.endIso)}`,
    `SUMMARY:${icsEscape(input.title)}`,
  ];
  if (input.description) lines.push(`DESCRIPTION:${icsEscape(input.description)}`);
  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.join("\r\n");
}
