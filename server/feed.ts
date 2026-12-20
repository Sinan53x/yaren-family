import type { Db } from "./db";

export interface FeedItem {
  id: string;
  text: string;
  dueAt: string;
  endAt: string | null;
  kind: string | null;
  done: number;
}

function icsEscape(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/** "2026-11-23T09:00:00.000Z" → "20261123T090000Z" */
export function icsUtc(iso: string): string | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function fold(line: string): string {
  // ICS lines SHOULD stay under 75 octets; fold at 74 chars to be safe.
  if (line.length <= 74) return line;
  const parts: string[] = [];
  let rest = line;
  parts.push(rest.slice(0, 74));
  rest = rest.slice(74);
  while (rest.length) {
    parts.push(" " + rest.slice(0, 73));
    rest = rest.slice(73);
  }
  return parts.join("\r\n");
}

/**
 * VCALENDAR with the person's open reminders/events as VEVENTs.
 * kind="event" rows (with endAt) become normal events; everything else becomes
 * a 15-minute event with a VALARM so calendar apps alert at the due time.
 */
export function buildCalendarFeed(
  items: FeedItem[],
  opts: { calName?: string; prodId?: string } = {},
): string {
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Yaren//Erinnerungen//DE",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscape(opts.calName ?? "Yaren")}`,
    "X-WR-TIMEZONE:Europe/Berlin",
  ];
  const now = icsUtc(new Date().toISOString())!;
  for (const item of items) {
    if (item.done) continue;
    const start = icsUtc(item.dueAt);
    if (!start) continue;
    const isEvent = item.kind === "event" && item.endAt && icsUtc(item.endAt);
    lines.push("BEGIN:VEVENT", `UID:yaren-${item.id}@yaren`, `DTSTAMP:${now}`, `DTSTART:${start}`);
    if (isEvent) {
      lines.push(`DTEND:${icsUtc(item.endAt!)}`);
    } else {
      const end = new Date(Date.parse(item.dueAt) + 15 * 60_000);
      lines.push(`DTEND:${end.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`);
      lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsEscape(item.text)}`, "TRIGGER:-PT15M", "END:VALARM");
    }
    lines.push(`SUMMARY:${icsEscape(item.text)}`, "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

interface ReminderFeedRow {
  id: string;
  text: string;
  dueAt: string;
  endAt: string | null;
  kind: string | null;
  done: number;
}

/** All open reminders of a person, for the feed route. */
export function feedItemsFor(db: Db, personId: string): FeedItem[] {
  const rows = db
    .prepare(
      "SELECT id, text, dueAt, endAt, kind, done FROM reminders WHERE personId = ? AND done = 0 ORDER BY dueAt ASC",
    )
    .all(personId) as ReminderFeedRow[];
  return rows;
}
