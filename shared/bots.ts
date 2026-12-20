import type { BotId, BotInfo } from "./types";

/** The bot registry: sidebar/home order. Adding a bot = add an entry here (+ a sprite y-<id>/s-<id>
 *  and, for chat bots, a system prompt in server/bots/). Nothing else should hard-code bot lists. */
export const BOTS: BotInfo[] = [
  {
    id: "nar",
    name: "Nar",
    tagline: "Essenstagebuch",
    kind: "diary",
    status: "live",
    intro: "Schreib einfach, was du gegessen hast. Ich trage es ein.",
    suggestions: [],
  },
  {
    id: "lale",
    name: "Lale",
    tagline: "Fragen rund ums Haus",
    kind: "chat",
    status: "live",
    intro: "Merhaba! Frag mich alles – Haushalt, Briefe, Rezepte, Technik.",
    suggestions: ["Wie entkalke ich die Kaffeemaschine?", "Hilf mir, einen Brief an die Krankenkasse zu schreiben", "Was kann ich heute Abend kochen?"],
  },
  {
    id: "reyhan",
    name: "Reyhan",
    tagline: "Wochenmenü & Einkaufsliste",
    kind: "chat",
    status: "live",
    intro: "Ich plane mit dir die Woche – passend zu dem, was ihr gerne esst.",
    suggestions: ["Plan mir ein Wochenmenü", "Mach mir eine Einkaufsliste für 3 Tage", "Was koche ich mit Linsen?"],
  },
  {
    id: "papatya",
    name: "Papatya",
    tagline: "Erinnerungen & Termine",
    kind: "chat",
    status: "live",
    intro: "Sag mir, woran ich dich erinnern soll – ich behalte es für dich.",
    suggestions: ["Erinnere mich jeden Tag um 8 an meine Tabletten", "Morgen um 15 Uhr Arzttermin", "Was steht diese Woche an?"],
  },
  {
    id: "suembuel",
    name: "Sümbül",
    tagline: "Recherche",
    kind: "chat",
    status: "live",
    intro: "Ich suche für dich im Netz und sage dir, woher es stammt.",
    suggestions: ["Wie viel Vitamin D braucht man im Winter?", "Welcher E-Reader ist gut für große Schrift?", "Was hilft gegen trockene Heizungsluft?"],
  },
];

export function botById(id: string): BotInfo | undefined {
  return BOTS.find((b) => b.id === id);
}

export function isBotId(id: string): id is BotId {
  return BOTS.some((b) => b.id === id);
}
