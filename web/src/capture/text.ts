import { TIME_ZONE, type Locale, type MealSlot } from "../../../shared/types";
import { dayOffsetOf } from "../format";
import { getLocale, intlLocale, tr } from "../i18n";

/** Localised helpers for the Nar screen. Everything the user reads goes through tr(). */

/** Short label above a time in the day overview grid ("Kaffee" is the afternoon slot, as in the frame). */
export function slotShort(slot: MealSlot): string {
  switch (slot) {
    case "fruehstueck":
      return tr({ de: "Frühstück", en: "Breakfast", tr: "Kahvaltı" });
    case "mittag":
      return tr({ de: "Mittag", en: "Lunch", tr: "Öğle" });
    case "nachmittag":
      return tr({ de: "Kaffee", en: "Coffee", tr: "Kahve" });
    case "abend":
      return tr({ de: "Abend", en: "Dinner", tr: "Akşam" });
    case "nacht":
      return tr({ de: "Nacht", en: "Night", tr: "Gece" });
  }
}

/** Full meal name for the feedforward chip ("Mittagessen"). */
export function slotName(slot: MealSlot): string {
  switch (slot) {
    case "fruehstueck":
      return tr({ de: "Frühstück", en: "Breakfast", tr: "Kahvaltı" });
    case "mittag":
      return tr({ de: "Mittagessen", en: "Lunch", tr: "Öğle yemeği" });
    case "nachmittag":
      return tr({ de: "Kaffee", en: "Coffee", tr: "Kahve" });
    case "abend":
      return tr({ de: "Abendessen", en: "Dinner", tr: "Akşam yemeği" });
    case "nacht":
      return tr({ de: "Snack", en: "Snack", tr: "Atıştırmalık" });
  }
}

/** Group headers in the entry list under the day overview. */
export function slotGroup(slot: MealSlot): string {
  switch (slot) {
    case "fruehstueck":
      return tr({ de: "Frühstück", en: "Breakfast", tr: "Kahvaltı" });
    case "mittag":
      return tr({ de: "Mittag", en: "Lunch", tr: "Öğle" });
    case "nachmittag":
      return tr({ de: "Nachmittag", en: "Afternoon", tr: "İkindi" });
    case "abend":
      return tr({ de: "Abend", en: "Dinner", tr: "Akşam" });
    case "nacht":
      return tr({ de: "Nacht", en: "Night", tr: "Gece" });
  }
}

/** "Heute" / "Gestern" / "Vorgestern" / short weekday, in the person's language. */
export function relDay(key: string): string {
  const diff = dayOffsetOf(key);
  if (diff === 0) return tr({ de: "Heute", en: "Today", tr: "Bugün" });
  if (diff === -1) return tr({ de: "Gestern", en: "Yesterday", tr: "Dün" });
  if (diff === -2) return tr({ de: "Vorgestern", en: "2 days ago", tr: "Evvelsi gün" });
  if (diff === 1) return tr({ de: "Morgen", en: "Tomorrow", tr: "Yarın" });
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat(intlLocale(), { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(y!, m! - 1, d!)),
  );
}

/** Relative day inside a sentence: "heute, 12:40" / "today, 12:40". */
export function relDayInline(key: string): string {
  const s = relDay(key);
  return s.charAt(0).toLocaleLowerCase(intlLocale()) + s.slice(1);
}

/** "Samstag, 21. November" in the person's language. */
export function longDay(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat(intlLocale(), {
    timeZone: TIME_ZONE,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(Date.UTC(y!, m! - 1, d!, 12)));
}

export function kcalNumber(n: number): string {
  return new Intl.NumberFormat(intlLocale()).format(Math.round(n));
}

/** BCP-47 tag the speech recogniser wants. */
export function speechLang(locale?: Locale): string {
  const l = locale ?? getLocale();
  return l === "de" ? "de-DE" : l === "tr" ? "tr-TR" : "en-GB";
}
