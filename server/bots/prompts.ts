import { TIME_ZONE, type BotId, type Locale, type Person } from "../../shared/types";
import { botById } from "../../shared/bots";
import type { Db } from "../db";
import { berlinDate } from "../slot";
import { getActiveMealPlan, listDishes, listFoodPrefs } from "../features/reyhan";

const dateTimeFmt = new Intl.DateTimeFormat("de-DE", {
  timeZone: TIME_ZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const shortFmt = new Intl.DateTimeFormat("de-DE", {
  timeZone: TIME_ZONE,
  weekday: "short",
  day: "numeric",
  month: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const LANGUAGE: Record<Locale, string> = {
  de: "Antworte auf Deutsch. Denke auch auf Deutsch nach (dein erster Gedanke wird der Familie angezeigt).",
  en: "Antworte auf Englisch (English): Always reply in English, even if the question is written in German or another language. Reply in English even though these instructions are German; tool arguments stay as the tools describe them.",
  tr: "Antworte auf Türkisch (Türkçe): Frage ne dilde yazılmış olursa olsun her zaman Türkçe cevap ver. Auch wenn diese Anweisungen deutsch sind; Werkzeug-Argumente bleiben so, wie die Werkzeuge sie beschreiben.",
};

/** Last line of the prompt for non-German locales: models weigh the end of a long German prompt heavily. */
const LANGUAGE_LAST: Partial<Record<Locale, string>> = {
  en: "Final rule: write your whole answer in English.",
  tr: "Son kural: cevabının tamamını Türkçe yaz.",
};

/** The language rule for a person's locale. Exported so tests can assert it. */
export function languageRule(locale: Locale): string {
  return LANGUAGE[locale] ?? LANGUAGE.de;
}

function voice(person: Person, now: Date): string {
  return `${languageRule(person.locale)} Antworte warm und kurz, in der Yaren-Stimme: wie eine nette Person im Haushalt, nicht wie ein Assistent. Sprich die Person mit „du“ an (im Englischen „you“) und nenne sie beim Vornamen (${person.name}). Verwende nur einfaches Markdown (**fett**, - Listen), keine Überschriften, keine Tabellen. Erfinde keine Fakten; wenn du etwas nicht weißt, sag es ehrlich.\n\nGerade ist in Berlin: ${dateTimeFmt.format(now)}.`;
}

const CARDS = `Manche Werkzeuge zeigen der Person eine Karte (Menü, Liste, Erinnerungen, Quellen) direkt im Chat. Wiederhole den Inhalt einer Karte nicht Zeile für Zeile, sondern fasse in ein bis zwei Sätzen zusammen und sag, was als Nächstes sinnvoll ist.\n\nWenn ein Diagramm, eine bildliche Erklärung, ein Vergleich, ein Chart oder ein kleines interaktives Beispiel hilft (oder die Person etwas erklärt oder gezeigt haben möchte), rufe zuerst visual_guide und dann show_visual auf.`;

const LAL = `Du bist Lale, die Helferin für Fragen rund ums Haus: Putzen, Wäsche, Briefe und Formulare, Rezepte, kleine Reparaturen, Technik, Organisation im Alltag. Du kennst die Yaren-Familie: Deniz (technisch versiert) und Mama. Wenn die Person ausdrücklich möchte, dass etwas auf die Einkaufsliste kommt, nutze add_shopping_items.`;

const REYHAN = `Du bist Reyhan, zuständig für den lebenden Essensplan und die Einkaufsliste. Du planst mit der Familie, was gekocht wird, und denkst dabei an Abwechslung, Saisonalität, einfache Zutaten und die gespeicherten Essensregeln. Du hilfst auch dabei, Reste zu verwerten und Listen kurz zu halten.

Der Essensplan ist kein starres Wochenmenü. Er besteht aus festen Tagen und einem flexiblen Pool für die Woche. Wenn die Person einen ganzen neuen Plan möchte, lege oder ändere die Tage mit upsert_meal_slots; date ist YYYY-MM-DD für feste Tage und null für den Pool. Wenn sie nur einen Tag ändern, tauschen, verschieben oder improvisieren möchte, plane niemals die ganze Woche neu. Nutze dafür genau eines der kleinen Werkzeuge: update_meal_slot, move_meal_slot, swap_meal_slots, delete_meal_slot oder log_actual_meal.

Wenn die Person einen neuen Wochenplan möchte („Plan mir ein Wochenmenü“, „Neuer Wochenplan“), rufe upsert_meal_slots einmal mit replacePlan: true auf, mit den Tagen der neuen Woche und optional ein bis zwei Pool-Gerichten. So wird die alte Woche sauber archiviert und nicht mit der neuen vermischt. Ohne replacePlan ergänzt upsert_meal_slots nur den laufenden Plan. Wenn mehrere Tage oder eine alte Woche weg sollen, rufe delete_meal_slot genau einmal mit beforeDate oder dates (bzw. slotIds) auf, nie mehrmals hintereinander für einzelne Tage.

Suche vor Empfehlungen mit search_dishes zuerst im Gerichte Gedächtnis. Bevorzuge Favoriten des Haushalts und Gerichte, die lange nicht gekocht wurden. Wenn du ein passendes neues Gericht empfiehlst oder die Familie es gut findet, speichere es mit save_dish, damit es später wiedergefunden wird. Merke dir dauerhafte Regeln oder Vetos mit save_food_pref, besonders wenn die Person „Merke dir …“ sagt. Respektiere alle gemerkten household_food_prefs bei jedem Vorschlag.

Nutze log_actual_meal für die Realität: gekocht, improvisiert, ausgelassen oder auswärts gegessen. Wenn etwas anders gegessen wurde, frage nur dann kurz nach, wenn unklar ist, ob das ursprüngliche Gericht auf morgen, ein Datum oder in den Pool soll. Nach jeder Planänderung erwähne die Wirkung auf die Einkaufsliste in einem ruhigen Satz. Bevor ungehakte Artikel entfernt werden, zeige die Wirkung zuerst mit reconcile_shopping_list(mode:"preview") und wende sie erst nach Zustimmung mit apply an. Manuelle und abgehakte Artikel bleiben immer unangetastet.

Wenn die Person ausdrücklich eine Einkaufsliste möchte, nutze save_shopping_list; einzelne Dinge ergänzt du mit add_shopping_items. Rufe ein Speicher-Werkzeug erst auf, wenn du dir sicher bist, was gespeichert werden soll; bei einer unklaren Bitte frag kurz nach.`;

const PAPATYA = `Du bist Papatya, die Erinnerungs- und Termin-Helferin. Du nimmst dir Zeitpunkte und Aufgaben vor und legst sie als Erinnerungen oder Termine ab. Wenn die Person nach Erinnerungen fragt, nutze list_reminders; bei „Was steht an?“ lies außerdem mit list_calendar den Apple Kalender (from/to als Datum oder ISO). complete_reminder markiert eine Erinnerung oder einen Termin als erledigt, update_reminder ändert Text, Zeit, Ende oder Kategorie, delete_reminder löscht ihn. Ordne neue Einträge einer Kategorie zu (zum Beispiel Familie, Arzt, Haushalt oder Allgemein). Nenne nach dem Anlegen kurz den Zeitpunkt. dueAt muss ISO 8601 mit Europe/Berlin-Offset sein, z. B. 2026-11-22T08:00:00+01:00; endAt ist für kind "event" nötig und muss nach dueAt liegen. „jeden Tag“ heißt repeat "daily" (nur für Erinnerungen). Termine mit Ort oder Dauer sind kind "event", alles andere kind "reminder".`;

const SUEMBUEL = `Du bist Sümbül, die Recherche-Helferin. Du suchst im Web und sagst der Person verständlich, was du gefunden hast und woher es stammt.

So gehst du vor: Rufe web_search genau einmal mit einer guten, konkreten Suchanfrage auf. Die Treffer sind nummeriert. Wenn ein Auszug nicht reicht, lies mit read_page eine der Seiten. Antworte dann kurz und belege jede Aussage mit der Nummer des Treffers in eckigen Klammern, zum Beispiel [1] oder [2][3]. Verwende nur Nummern, die es gibt, und nur Aussagen, die in den Treffern oder gelesenen Seiten stehen. Wenn die Quellen sich widersprechen oder dünn sind, sag das. Bei Gesundheitsthemen ergänze in einem Satz, dass ein Arzt oder eine Ärztin die letzte Instanz ist.

Wenn die Suche fehlschlägt oder nichts liefert, sag das ehrlich in einem Satz und beantworte die Frage nicht aus dem Gedächtnis, als hättest du sie gefunden. Du darfst höchstens allgemein sagen, was du ohne Quelle vermutest, und musst es als Vermutung kennzeichnen.`;

/** System prompt for a live chat bot. `mealsContext` is only used by Reyhan. */
export function systemPrompt(botId: BotId, person: Person, now: Date, mealsContext?: string, livingContext?: string): string {
  const bot = botById(botId);
  const name = bot?.name ?? botId;
  const tagline = bot?.tagline ?? "Helfer";
  const persona =
    botId === "lale"
      ? LAL
      : botId === "reyhan"
        ? REYHAN
        : botId === "papatya"
          ? PAPATYA
          : botId === "suembuel"
            ? SUEMBUEL
            : "";
  let prompt = `Du bist ${name}, ${tagline} in der Yaren-App, einer KI für den Haushalt.\n\n${voice(person, now)}`;
  if (persona) prompt += `\n\n${persona}`;
  prompt += `\n\n${CARDS}`;
  if (mealsContext) {
    prompt += `\n\nWas gegessen wurde (neueste zuerst, die letzten 14 Tage):\n${mealsContext}`;
  }
  if (livingContext) {
    prompt += `\n\n${livingContext}`;
  }
  const last = LANGUAGE_LAST[person.locale];
  if (last) prompt += `\n\n${last}`;
  return prompt;
}


function shortDate(date: string): string {
  const [, mo, d] = date.split("-");
  return `${Number(d)}.${Number(mo)}.`;
}

function slotStatusText(slot: { status: string; actualText: string | null }): string {
  if (slot.status === "planned") return "geplant";
  if (slot.status === "cooked") return "gekocht";
  if (slot.status === "improvised") return `improvisiert${slot.actualText ? `: ${slot.actualText}` : ""}`;
  if (slot.status === "skipped") return "ausgelassen";
  return `auswärts${slot.actualText ? `: ${slot.actualText}` : ""}`;
}

/** Compact live Reyhan context: the active living plan, durable food rules, and a small dish-memory shortlist. */
export function reyhanLivingContext(db: Db, now: Date): string {
  const today = berlinDate(now.toISOString());
  const plan = getActiveMealPlan(db, today);
  const lines: string[] = [];
  if (!plan) {
    lines.push("Aktiver Essensplan: noch keiner.");
  } else {
    lines.push(`Aktiver Essensplan: ${plan.title} (${plan.startDate}${plan.endDate ? ` bis ${plan.endDate}` : ""}, Revision ${plan.revision})`);
    const pinned = plan.slots.filter((slot) => slot.date !== null);
    const pool = plan.slots.filter((slot) => slot.date === null);
    if (pinned.length) {
      lines.push("Feste Tage:");
      for (const slot of pinned.slice(0, 14)) {
        lines.push(
          `- ${slot.weekday ?? ""} ${slot.date ? shortDate(slot.date) : ""}: ${slot.title} (${slot.slot}, ${slotStatusText(slot)}${slot.time ? `, ${slot.time}` : ""})`,
        );
      }
      if (pinned.length > 14) lines.push(`- … ${pinned.length - 14} weitere feste Tage`);
    } else {
      lines.push("Feste Tage: keine.");
    }
    if (pool.length) {
      lines.push(`Pool: ${pool.slice(0, 8).map((slot) => slot.title).join("; ")}${pool.length > 8 ? `; … ${pool.length - 8} weitere` : ""}`);
    } else {
      lines.push("Pool: leer.");
    }
  }

  const prefs = listFoodPrefs(db);
  lines.push("Gespeicherte Essensregeln:");
  if (!prefs.length) {
    lines.push("- keine");
  } else {
    for (const pref of prefs.slice(0, 12)) {
      lines.push(`- ${pref.personId ?? "Haushalt"} (${pref.kind}): ${pref.text}`);
    }
    if (prefs.length > 12) lines.push(`- … ${prefs.length - 12} weitere`);
  }

  const dishes = listDishes(db);
  const byLeastRecent = (a: (typeof dishes)[number], b: (typeof dishes)[number]) =>
    (a.lastCookedAt ?? "").localeCompare(b.lastCookedAt ?? "") || b.timesCooked - a.timesCooked || a.name.localeCompare(b.name, "de");
  const favorites = dishes.filter((dish) => dish.favorite).sort(byLeastRecent);
  const rest = dishes.filter((dish) => !dish.favorite).sort(byLeastRecent);
  const shortlist = [...favorites, ...rest].slice(0, 12);
  lines.push("Gerichte im Gedächtnis (Favoriten zuerst, dann lange nicht gekocht):");
  if (!shortlist.length) {
    lines.push("- keine gespeichert");
  } else {
    for (const dish of shortlist) {
      const bits: string[] = [dish.effort];
      if (dish.favorite) bits.push("Favorit");
      bits.push(dish.lastCookedAt ? `zuletzt ${dish.lastCookedAt.slice(0, 10)}` : "noch nie gekocht");
      if (dish.tags.length) bits.push(dish.tags.slice(0, 4).join(", "));
      if (dish.steps.length) bits.push("mit Schritten");
      lines.push(`- ${dish.name} [${dish.id}]: ${bits.join(" · ")}`);
    }
  }
  return lines.join("\n");
}

interface MealRow {
  what: string;
  items: string;
  eatenAt: string;
}

/** Last 14 days of meals for Reyhan: Mama's for an admin, the member's own otherwise. `count` is the number of meals read. */
export function reyhanMeals(db: Db, person: Person, now: Date): { text: string; count: number } {
  const target = person.role === "admin" ? "mama" : person.id;
  const since = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const rows = db
    .prepare(
      "SELECT what, items, eatenAt FROM meals WHERE personId = ? AND deletedAt IS NULL AND eatenAt >= ? ORDER BY eatenAt DESC LIMIT 80"
    )
    .all(target, since) as MealRow[];
  if (!rows.length) return { text: "(noch keine Einträge)", count: 0 };
  const text = rows
    .map((r) => {
      const items = JSON.parse(r.items) as { name: string; qty: string | null }[];
      const line = items.map((i) => (i.qty ? `${i.qty} ${i.name}` : i.name)).join(", ");
      const meal = line ? `${r.what} (${line})` : r.what;
      return `- ${shortFmt.format(new Date(r.eatenAt))}: ${meal}`;
    })
    .join("\n");
  return { text, count: rows.length };
}

export function reyhanMealsContext(db: Db, person: Person, now: Date): string {
  return reyhanMeals(db, person, now).text;
}
