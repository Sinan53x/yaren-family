import { describe, expect, it } from "vitest";
import { parseMeal } from "./nar-parse";
import type { MealItem, MealSlot, TimeSource } from "./types";

type Day = "heute" | "gestern" | "vorgestern";

// Fixed `now` values. Berlin is UTC+1 (CET) in winter, UTC+2 (CEST) in summer.
const WINTER_NOW = new Date("2026-11-21T13:00:00.000Z"); // Sat 21 Nov 2026, 14:00 Europe/Berlin
const SUMMER_NOW = new Date("2026-07-15T10:00:00.000Z"); // Wed 15 Jul 2026, 12:00 Europe/Berlin
const JAN_NOW = new Date("2026-01-15T11:00:00.000Z"); // Thu 15 Jan 2026, 12:00 Europe/Berlin

interface Row {
  raw: string;
  now?: Date;
  what: string;
  items: MealItem[];
  eatenAt: string;
  timeSource: TimeSource;
  day: Day;
  slot: MealSlot;
}

const W = "2026-11-21T14:00:00+01:00"; // WINTER_NOW rendered

const CASES: Row[] = [
  // ---- explicit times, German ----
  { raw: "2 Eier mit Brot um 11:00", what: "2 Eier mit Brot", items: [{ name: "Eier mit Brot", qty: "2" }], eatenAt: "2026-11-21T11:00:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "Hatte 2 Eier mit Brot um 11:00", what: "2 Eier mit Brot", items: [{ name: "Eier mit Brot", qty: "2" }], eatenAt: "2026-11-21T11:00:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "Linsensuppe 12.40", what: "Linsensuppe", items: [{ name: "Linsensuppe", qty: null }], eatenAt: "2026-11-21T12:40:00+01:00", timeSource: "explicit", day: "heute", slot: "mittag" },
  { raw: "um 13 Uhr Joghurt mit Nüssen", what: "Joghurt mit Nüssen", items: [{ name: "Joghurt mit Nüssen", qty: null }], eatenAt: "2026-11-21T13:00:00+01:00", timeSource: "explicit", day: "heute", slot: "mittag" },
  { raw: "halb 8 Haferflocken", what: "Haferflocken", items: [{ name: "Haferflocken", qty: null }], eatenAt: "2026-11-21T07:30:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "halb 12 Tee", what: "Tee", items: [{ name: "Tee", qty: null }], eatenAt: "2026-11-21T11:30:00+01:00", timeSource: "explicit", day: "heute", slot: "mittag" },
  { raw: "viertel nach 8 Kaffee und Simit", what: "Kaffee und Simit", items: [{ name: "Kaffee", qty: null }, { name: "Simit", qty: null }], eatenAt: "2026-11-21T08:15:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "viertel vor 9 Tee", what: "Tee", items: [{ name: "Tee", qty: null }], eatenAt: "2026-11-21T08:45:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "7 Uhr abends Ofengemüse mit Feta", what: "Ofengemüse mit Feta", items: [{ name: "Ofengemüse mit Feta", qty: null }], eatenAt: "2026-11-21T19:00:00+01:00", timeSource: "explicit", day: "heute", slot: "abend" },
  { raw: "3 nachmittags Kuchen", what: "Kuchen", items: [{ name: "Kuchen", qty: null }], eatenAt: "2026-11-21T15:00:00+01:00", timeSource: "explicit", day: "heute", slot: "nachmittag" },
  { raw: "heute 8:00 Milch", what: "Milch", items: [{ name: "Milch", qty: null }], eatenAt: "2026-11-21T08:00:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "20:15 Pizza", what: "Pizza", items: [{ name: "Pizza", qty: null }], eatenAt: "2026-11-21T20:15:00+01:00", timeSource: "explicit", day: "heute", slot: "abend" },
  { raw: "23:30 Snack", what: "Snack", items: [{ name: "Snack", qty: null }], eatenAt: "2026-11-21T23:30:00+01:00", timeSource: "explicit", day: "heute", slot: "nacht" },
  { raw: "00:30 Milch", what: "Milch", items: [{ name: "Milch", qty: null }], eatenAt: "2026-11-21T00:30:00+01:00", timeSource: "explicit", day: "heute", slot: "nacht" },
  { raw: "um 7 Kaffee", what: "Kaffee", items: [{ name: "Kaffee", qty: null }], eatenAt: "2026-11-21T07:00:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },

  // ---- day words ----
  { raw: "gestern 19:30 Hähnchen-Curry", what: "Hähnchen-Curry", items: [{ name: "Hähnchen-Curry", qty: null }], eatenAt: "2026-11-20T19:30:00+01:00", timeSource: "explicit", day: "gestern", slot: "abend" },
  { raw: "vorgestern Pizza", what: "Pizza", items: [{ name: "Pizza", qty: null }], eatenAt: "2026-11-19T14:00:00+01:00", timeSource: "now", day: "vorgestern", slot: "mittag" },
  { raw: "yesterday 7pm pasta", what: "Pasta", items: [{ name: "Pasta", qty: null }], eatenAt: "2026-11-20T19:00:00+01:00", timeSource: "explicit", day: "gestern", slot: "abend" },

  // ---- relative ----
  { raw: "vor einer Stunde Apfel", what: "Apfel", items: [{ name: "Apfel", qty: null }], eatenAt: "2026-11-21T13:00:00+01:00", timeSource: "relative", day: "heute", slot: "mittag" },
  { raw: "vor 30 Minuten Banane", what: "Banane", items: [{ name: "Banane", qty: null }], eatenAt: "2026-11-21T13:30:00+01:00", timeSource: "relative", day: "heute", slot: "mittag" },
  { raw: "vor 2 Stunden Brot", what: "Brot", items: [{ name: "Brot", qty: null }], eatenAt: "2026-11-21T12:00:00+01:00", timeSource: "relative", day: "heute", slot: "mittag" },
  { raw: "gerade Kaffee", what: "Kaffee", items: [{ name: "Kaffee", qty: null }], eatenAt: W, timeSource: "relative", day: "heute", slot: "mittag" },
  { raw: "now coffee", what: "Coffee", items: [{ name: "Coffee", qty: null }], eatenAt: W, timeSource: "relative", day: "heute", slot: "mittag" },
  { raw: "an hour ago coffee", what: "Coffee", items: [{ name: "Coffee", qty: null }], eatenAt: "2026-11-21T13:00:00+01:00", timeSource: "relative", day: "heute", slot: "mittag" },
  { raw: "2 hours ago rice", what: "Rice", items: [{ name: "Rice", qty: null }], eatenAt: "2026-11-21T12:00:00+01:00", timeSource: "relative", day: "heute", slot: "mittag" },
  { raw: "half an hour ago milk", what: "Milk", items: [{ name: "Milk", qty: null }], eatenAt: "2026-11-21T13:30:00+01:00", timeSource: "relative", day: "heute", slot: "mittag" },

  // ---- slot words only ----
  { raw: "zum Frühstück Müsli", what: "Müsli", items: [{ name: "Müsli", qty: null }], eatenAt: "2026-11-21T08:00:00+01:00", timeSource: "slot", day: "heute", slot: "fruehstueck" },
  { raw: "Mittagessen: Spinat-Börek", what: "Spinat-Börek", items: [{ name: "Spinat-Börek", qty: null }], eatenAt: "2026-11-21T12:30:00+01:00", timeSource: "slot", day: "heute", slot: "mittag" },
  { raw: "Abendessen Linsensuppe", what: "Linsensuppe", items: [{ name: "Linsensuppe", qty: null }], eatenAt: "2026-11-21T18:30:00+01:00", timeSource: "slot", day: "heute", slot: "abend" },
  { raw: "Mittag", what: "Mittag", items: [{ name: "Mittag", qty: null }], eatenAt: "2026-11-21T12:30:00+01:00", timeSource: "slot", day: "heute", slot: "mittag" },
  { raw: "Kaffee", what: "Kaffee", items: [{ name: "Kaffee", qty: null }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "zum Kaffee Baklava", what: "Baklava", items: [{ name: "Baklava", qty: null }], eatenAt: "2026-11-21T15:30:00+01:00", timeSource: "slot", day: "heute", slot: "nachmittag" },
  { raw: "04:59 Milch", what: "Milch", items: [{ name: "Milch", qty: null }], eatenAt: "2026-11-21T04:59:00+01:00", timeSource: "explicit", day: "heute", slot: "nacht" },
  { raw: "05:00 Tee", what: "Tee", items: [{ name: "Tee", qty: null }], eatenAt: "2026-11-21T05:00:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "for breakfast eggs", what: "Eggs", items: [{ name: "Eggs", qty: null }], eatenAt: "2026-11-21T08:00:00+01:00", timeSource: "slot", day: "heute", slot: "fruehstueck" },
  { raw: "lunch pasta", what: "Pasta", items: [{ name: "Pasta", qty: null }], eatenAt: "2026-11-21T12:30:00+01:00", timeSource: "slot", day: "heute", slot: "mittag" },
  { raw: "dinner Suppe", what: "Suppe", items: [{ name: "Suppe", qty: null }], eatenAt: "2026-11-21T18:30:00+01:00", timeSource: "slot", day: "heute", slot: "abend" },
  // slot words that are actually food stay food
  { raw: "2 Kaffee", what: "2 Kaffee", items: [{ name: "Kaffee", qty: "2" }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },

  // ---- nothing / now ----
  { raw: "Apfel", what: "Apfel", items: [{ name: "Apfel", qty: null }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "", what: "", items: [], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "   ", what: "", items: [], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },

  // ---- English explicit ----
  { raw: "had 2 eggs with bread at 11:00", what: "2 eggs with bread", items: [{ name: "Eggs with bread", qty: "2" }], eatenAt: "2026-11-21T11:00:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "11am toast", what: "Toast", items: [{ name: "Toast", qty: null }], eatenAt: "2026-11-21T11:00:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "at 11 eggs", what: "Eggs", items: [{ name: "Eggs", qty: null }], eatenAt: "2026-11-21T11:00:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },

  // ---- what cleanup ----
  { raw: "Brot mit Butter, Tee", what: "Brot mit Butter, Tee", items: [{ name: "Brot mit Butter", qty: null }, { name: "Tee", qty: null }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "Brot und Tee", what: "Brot und Tee", items: [{ name: "Brot", qty: null }, { name: "Tee", qty: null }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "Apfel!!!", what: "Apfel", items: [{ name: "Apfel", qty: null }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "milch", what: "Milch", items: [{ name: "Milch", qty: null }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "Ich habe gestern einen Apfel gegessen", what: "Apfel", items: [{ name: "Apfel", qty: null }], eatenAt: "2026-11-20T14:00:00+01:00", timeSource: "now", day: "gestern", slot: "mittag" },

  // ---- interior articles/prepositions survive; only edges get stripped ----
  { raw: "Brot mit der Butter von Oma", what: "Brot mit der Butter von Oma", items: [{ name: "Brot mit der Butter von Oma", qty: null }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "ein Stück Kuchen zum Kaffee", what: "Ein Stück Kuchen", items: [{ name: "Kuchen", qty: "1 Stück" }], eatenAt: "2026-11-21T15:30:00+01:00", timeSource: "slot", day: "heute", slot: "nachmittag" },
  { raw: "Ich habe einen Apfel gegessen", what: "Apfel", items: [{ name: "Apfel", qty: null }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "Ich habe eine Tasse Tee getrunken", what: "Eine Tasse Tee", items: [{ name: "Tee", qty: "1 Tasse" }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "Kaffee und ein Stück Kuchen um 15:00", what: "Kaffee und ein Stück Kuchen", items: [{ name: "Kaffee", qty: null }, { name: "Kuchen", qty: "1 Stück" }], eatenAt: "2026-11-21T15:00:00+01:00", timeSource: "explicit", day: "heute", slot: "nachmittag" },
  { raw: "Apfel mit einer Handvoll Walnüsse", what: "Apfel mit einer Handvoll Walnüsse", items: [{ name: "Apfel mit einer Handvoll Walnüsse", qty: null }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  // ---- qty normalisation: articles and number words become digits ----
  { raw: "einer Banane", what: "Einer Banane", items: [{ name: "Banane", qty: "1" }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "eine Handvoll Nüsse", what: "Eine Handvoll Nüsse", items: [{ name: "Nüsse", qty: "1 Handvoll" }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "zwei Äpfel", what: "Zwei Äpfel", items: [{ name: "Äpfel", qty: "2" }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "an apple", what: "An apple", items: [{ name: "Apple", qty: "1" }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  { raw: "Suppe aus dem Garten von Mama", what: "Suppe aus dem Garten von Mama", items: [{ name: "Suppe aus dem Garten von Mama", qty: null }], eatenAt: W, timeSource: "now", day: "heute", slot: "mittag" },
  {
    raw: "Ein sehr langer Entwurf zum Testen der Chips: 2 Eier mit Vollkornbrot, eine Handvoll Walnüsse und ein großes Glas Buttermilch um 11:30",
    what: "Ein sehr langer Entwurf zum Testen der Chips: 2 Eier mit Vollkornbrot, eine Handvoll Walnüsse und ein großes Glas Buttermilch",
    items: [
      { name: "Ein sehr langer Entwurf zum Testen der Chips: 2 Eier mit Vollkornbrot", qty: null },
      { name: "Walnüsse", qty: "1 Handvoll" },
      { name: "Ein großes Glas Buttermilch", qty: null },
    ],
    eatenAt: "2026-11-21T11:30:00+01:00",
    timeSource: "explicit",
    day: "heute",
    slot: "mittag",
  },

  // ---- slot boundaries (exact) ----
  { raw: "11:29 Joghurt", what: "Joghurt", items: [{ name: "Joghurt", qty: null }], eatenAt: "2026-11-21T11:29:00+01:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "11:30 Joghurt", what: "Joghurt", items: [{ name: "Joghurt", qty: null }], eatenAt: "2026-11-21T11:30:00+01:00", timeSource: "explicit", day: "heute", slot: "mittag" },
  { raw: "14:29 Joghurt", what: "Joghurt", items: [{ name: "Joghurt", qty: null }], eatenAt: "2026-11-21T14:29:00+01:00", timeSource: "explicit", day: "heute", slot: "mittag" },
  { raw: "14:30 Joghurt", what: "Joghurt", items: [{ name: "Joghurt", qty: null }], eatenAt: "2026-11-21T14:30:00+01:00", timeSource: "explicit", day: "heute", slot: "nachmittag" },
  { raw: "17:29 Joghurt", what: "Joghurt", items: [{ name: "Joghurt", qty: null }], eatenAt: "2026-11-21T17:29:00+01:00", timeSource: "explicit", day: "heute", slot: "nachmittag" },
  { raw: "17:30 Joghurt", what: "Joghurt", items: [{ name: "Joghurt", qty: null }], eatenAt: "2026-11-21T17:30:00+01:00", timeSource: "explicit", day: "heute", slot: "abend" },
  { raw: "21:59 Joghurt", what: "Joghurt", items: [{ name: "Joghurt", qty: null }], eatenAt: "2026-11-21T21:59:00+01:00", timeSource: "explicit", day: "heute", slot: "abend" },
  { raw: "22:00 Joghurt", what: "Joghurt", items: [{ name: "Joghurt", qty: null }], eatenAt: "2026-11-21T22:00:00+01:00", timeSource: "explicit", day: "heute", slot: "nacht" },

  // ---- DST / offsets ----
  { raw: "2 Eier mit Brot um 11:00", now: SUMMER_NOW, what: "2 Eier mit Brot", items: [{ name: "Eier mit Brot", qty: "2" }], eatenAt: "2026-07-15T11:00:00+02:00", timeSource: "explicit", day: "heute", slot: "fruehstueck" },
  { raw: "Abendessen Linsensuppe", now: SUMMER_NOW, what: "Linsensuppe", items: [{ name: "Linsensuppe", qty: null }], eatenAt: "2026-07-15T18:30:00+02:00", timeSource: "slot", day: "heute", slot: "abend" },
  { raw: "Pizza 20:00", now: JAN_NOW, what: "Pizza", items: [{ name: "Pizza", qty: null }], eatenAt: "2026-01-15T20:00:00+01:00", timeSource: "explicit", day: "heute", slot: "abend" },
  { raw: "gestern 20:00 Pizza", now: SUMMER_NOW, what: "Pizza", items: [{ name: "Pizza", qty: null }], eatenAt: "2026-07-14T20:00:00+02:00", timeSource: "explicit", day: "gestern", slot: "abend" },
];

describe("parseMeal", () => {
  for (const c of CASES) {
    it(JSON.stringify(c.raw) + (c.now ? " @" + c.now.toISOString() : ""), () => {
      const p = parseMeal(c.raw, c.now ?? WINTER_NOW);
      expect(p.what).toBe(c.what);
      expect(p.items).toEqual(c.items);
      expect(p.source).toBe("rules");
      expect(p.kcal).toBeNull();
      expect(p.eatenAt).toBe(c.eatenAt);
      expect(p.timeSource).toBe(c.timeSource);
      expect(p.day).toBe(c.day);
      expect(p.slot).toBe(c.slot);
    });
  }

  it("is deterministic", () => {
    const a = parseMeal("2 Eier mit Brot um 11:00", WINTER_NOW);
    const b = parseMeal("2 Eier mit Brot um 11:00", WINTER_NOW);
    expect(a).toEqual(b);
  });
});
