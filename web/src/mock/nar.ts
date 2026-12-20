import type { BarcodeProduct, ParsedMeal, RecentMeal } from "../../../shared/types";
import { ApiNetworkError, type Backend } from "../api";
import { isoFromDate, slotOf } from "../format";
import type { MockCtx } from "./ctx";

/** Nar capture mocks (photo, barcode, quick picks). Data follows the ios-nar-* frames.
 *  Dev flags: ?photo=fail makes the photo "not food", ?offline=1 kills the network like every other mock. */

/** "Zuletzt gegessen" as in ios-nar-leer. */
const RECENT: RecentMeal[] = [
  { what: "Haferflocken mit Beeren", count: 6 },
  { what: "Vollkornbrot mit Hüttenkäse", count: 4 },
  { what: "Joghurt mit Nüssen", count: 3 },
  { what: "Apfel", count: 3 },
];

/** A few real EANs so the manual field has something to find. Anything else is a 404 → null. */
const PRODUCTS: Record<string, Omit<BarcodeProduct, "ean">> = {
  "3017620422003": { name: "Nutella", brand: "Ferrero", kcalPer100g: 539 },
  "4001686301236": { name: "Goldbären", brand: "Haribo", kcalPer100g: 343 },
  "4008400402222": { name: "Hüttenkäse natur", brand: "Exquisa", kcalPer100g: 98 },
  "4006381333931": { name: "Haferflocken zart", brand: "Kölln", kcalPer100g: 372 },
};

export function narMock(ctx: MockCtx): Pick<Backend, "parsePhoto" | "barcode" | "recentMeals"> {
  const netFail = () => {
    throw new ApiNetworkError();
  };
  return {
    async parsePhoto(file) {
      if (ctx.offline) netFail();
      await ctx.sleep(1400);
      if (ctx.params.get("photo") === "fail") {
        throw new Error("Auf dem Foto sehe ich kein Essen. Mach es gern nochmal näher dran oder schreib kurz auf, was es ist.");
      }
      if (file.size === 0) throw new Error("Das Foto ist leer. Bitte versuch es nochmal.");
      const eatenAt = isoFromDate(new Date());
      const meal: ParsedMeal = {
        what: "Linsensuppe mit Vollkornbrot",
        items: [
          { name: "Linsensuppe", qty: "1 Teller" },
          { name: "Vollkornbrot", qty: "1 Scheibe" },
        ],
        source: "ai",
        kcal: 520,
        eatenAt,
        timeSource: "now",
        day: "heute",
        slot: slotOf(eatenAt),
      };
      return meal;
    },
    async barcode(ean) {
      if (ctx.offline) netFail();
      await ctx.sleep(500);
      const p = PRODUCTS[ean];
      return p ? { ean, ...p } : null;
    },
    async recentMeals() {
      if (ctx.offline) netFail();
      return RECENT;
    },
  };
}
