import type { Locale } from "../../shared/types";

/** Tiny i18n: write strings inline as tr({ de, en, tr }). German is required; missing en/tr fall back to de.
 *  App calls setLocale(me.locale) before rendering, so every render reads the current language. */
let current: Locale = "de";

export function setLocale(l: Locale): void {
  current = l;
  if (typeof document !== "undefined") document.documentElement.lang = l;
}

export function getLocale(): Locale {
  return current;
}

export function tr(s: { de: string; en?: string; tr?: string }): string {
  return s[current] ?? s.de;
}

/** Intl locale tag for dates/times. */
export function intlLocale(): string {
  return current === "de" ? "de-DE" : current === "tr" ? "tr-TR" : "en-GB";
}
