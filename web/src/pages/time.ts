import { TIME_ZONE } from "../../../shared/types";
import { dateKey, dayOffsetOf } from "../format";
import { intlLocale, tr } from "../i18n";

/** "jetzt", "vor 12 Min", "vor 1 Std", "gestern", "Mo", "12. Nov" (Berlin days). */
export function relTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const mins = Math.floor((now - t) / 60000);
  if (mins < 1) return tr({ de: "jetzt", en: "now", tr: "şimdi" });
  if (mins < 60) return tr({ de: `vor ${mins} Min`, en: `${mins} min ago`, tr: `${mins} dk önce` });
  const off = dayOffsetOf(dateKey(iso));
  if (off === 0) {
    const h = Math.floor(mins / 60);
    return tr({ de: `vor ${h} Std`, en: `${h} h ago`, tr: `${h} sa önce` });
  }
  if (off === -1) return tr({ de: "gestern", en: "yesterday", tr: "dün" });
  const d = new Date(iso);
  if (off > -7) return new Intl.DateTimeFormat(intlLocale(), { weekday: "short", timeZone: TIME_ZONE }).format(d).replace(/\.$/, "");
  return new Intl.DateTimeFormat(intlLocale(), { day: "numeric", month: "short", timeZone: TIME_ZONE }).format(d);
}

/** "Dienstag, 17. November" in the person's language, Berlin day. */
export function longDay(d: Date = new Date()): string {
  return new Intl.DateTimeFormat(intlLocale(), { weekday: "long", day: "numeric", month: "long", timeZone: TIME_ZONE }).format(d);
}

/** Duration for timelines: 0,4 s · 14 s · 1 min 5 s. null = still running. */
export function fmtMs(ms: number | null): string {
  if (ms === null) return "…";
  if (ms < 100) return "<0,1 s".replace(",", new Intl.NumberFormat(intlLocale()).format(1.1).charAt(1));
  const s = ms / 1000;
  if (s < 10) return `${new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 1, minimumFractionDigits: s < 1 ? 1 : 0 }).format(s)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

/** "Mo", "Di" … for a YYYY-MM-DD in the person's language (no trailing dot). */
export function weekdayShort(date: string): string {
  return new Intl.DateTimeFormat(intlLocale(), { weekday: "short", timeZone: "UTC" })
    .format(new Date(`${date}T00:00:00Z`))
    .replace(/\.$/, "");
}

export function weekdayLong(date: string): string {
  return new Intl.DateTimeFormat(intlLocale(), { weekday: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

/** ISO calendar week of a YYYY-MM-DD. */
export function isoWeek(date: string): number {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - yearStart) / 86400000 + 1) / 7);
}
