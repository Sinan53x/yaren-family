import type {
  CreateDishRequest,
  Dish,
  DishEffort,
  DishIngredient,
  FoodPref,
  ImportRecipeResponse,
  MealPlan,
  MealPlanSlot,
  RecipeStep,
  ShoppingDiffEntry,
  ShoppingItem,
  ShoppingList,
  ShoppingReconcileDiff,
  SlotAlternativeOption,
} from "../../../shared/types";
import {
  ApiNetworkError,
  type ReconcileShoppingResponse,
  type ReyhanApi,
  type UpsertMealSlotRequest,
} from "../api";
import { addDays, berlinISO, isoFromDate, todayKey } from "../format";
import type { MockCtx } from "./ctx";
import { mockWeek } from "./household";

const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] as const;

function weekdayOf(date: string | null): string | null {
  if (!date) return null;
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0=Sun..6=Sat
  return WEEKDAYS[(dow + 6) % 7] ?? null;
}

function withPositions(items: Omit<DishIngredient, "position">[] | undefined): DishIngredient[] {
  return (items ?? []).map((item, position) => ({ ...item, position }));
}

function cloneDish(d: Dish): Dish {
  return {
    ...d,
    tags: [...d.tags],
    ingredients: d.ingredients.map((i) => ({ ...i })),
    steps: d.steps.map((s) => ({ ...s, ingredients: [...s.ingredients] })),
    ratings: d.ratings.map((r) => ({ ...r })),
  };
}

function cloneSlot(s: MealPlanSlot): MealPlanSlot {
  return {
    ...s,
    tags: [...s.tags],
    ingredients: s.ingredients.map((i) => ({ ...i })),
    actuals: s.actuals.map((a) => ({ ...a })),
  };
}

function clonePlan(p: MealPlan): MealPlan {
  return {
    ...p,
    slots: p.slots.map(cloneSlot),
  };
}

function cloneList(l: ShoppingList): ShoppingList {
  return {
    ...l,
    items: l.items.map((i) => ({ ...i })),
  };
}

function norm(s: string): string {
  return s.trim().toLocaleLowerCase("de-DE");
}

function formatQty(ing: DishIngredient): string | null {
  if (ing.display) return ing.display;
  if (ing.quantity !== null) return `${ing.quantity}${ing.unit ? ` ${ing.unit}` : ""}`;
  return null;
}

function buildSeedDishes(now: string): Dish[] {
  const daysAgo = (n: number) => isoFromDate(new Date(Date.now() - n * 86_400_000));
  const ing = (
    name: string,
    quantity: number | null,
    unit: string | null,
    category: string,
    display: string | null = null,
    optional = false,
  ): Omit<DishIngredient, "position"> => ({
    name,
    quantity,
    unit,
    display: display ?? (quantity !== null ? `${quantity}${unit ? ` ${unit}` : ""}` : null),
    category,
    optional,
  });

  const base = (
    id: string,
    name: string,
    opts: Partial<Dish> & { rawIngredients?: Omit<DishIngredient, "position">[] },
  ): Dish => ({
    id,
    name,
    description: opts.description ?? "",
    tags: opts.tags ?? [],
    effort: opts.effort ?? "normal",
    prepMinutes: opts.prepMinutes ?? null,
    cookMinutes: opts.cookMinutes ?? null,
    servings: opts.servings ?? 2,
    source: opts.source ?? "reyhan",
    sourceUrl: opts.sourceUrl ?? null,
    sourceAuthor: opts.sourceAuthor ?? null,
    favorite: opts.favorite ?? false,
    timesCooked: opts.timesCooked ?? 0,
    lastCookedAt: opts.lastCookedAt ?? null,
    notes: opts.notes ?? null,
    ingredients: withPositions(opts.rawIngredients ?? opts.ingredients),
    steps: opts.steps ?? [],
    ratings: opts.ratings ?? [],
    createdBy: opts.createdBy ?? "reyhan",
    createdAt: opts.createdAt ?? now,
    updatedAt: opts.updatedAt ?? now,
  });

  return [
    base("dish-linsensuppe", "Linsensuppe mit Vollkornbrot", {
      description: "Milde rote Linsensuppe, wunderbar zum Vorkochen und Aufwärmen.",
      tags: ["vorgekocht", "Reste", "mild", "vegetarisch"],
      effort: "normal",
      prepMinutes: 10,
      cookMinutes: 25,
      servings: 4,
      favorite: true,
      timesCooked: 8,
      lastCookedAt: daysAgo(7),
      rawIngredients: [
        ing("Linsen, rot", 250, "g", "Vorrat"),
        ing("Möhren", 2, "Stück", "Gemüse"),
        ing("Zwiebel", 1, "Stück", "Gemüse"),
        ing("Gemüsebrühe", 800, "ml", "Vorrat"),
        ing("Tomatenmark", 1, "EL", "Vorrat"),
        ing("Olivenöl", 1, "EL", "Vorrat"),
        ing("Vollkornbrot", 4, "Scheiben", "Vorrat"),
        ing("Zitronensaft", 1, "EL", "Gemüse", null, true),
      ],
      steps: [
        {
          id: "ls-1",
          order: 1,
          track: "Vorbereitung",
          title: "Gemüse würfeln",
          instruction: "Zwiebel fein hacken, Möhren schälen und in kleine Stücke schneiden. Linsen unter kaltem Wasser abspülen.",
          parallelHint: null,
          ingredients: ["Zwiebel", "Möhren", "Linsen, rot"],
          timerSeconds: null,
          timerLabel: null,
          startMinute: 0,
          durationMinute: 8,
        },
        {
          id: "ls-2",
          order: 2,
          track: "Topf",
          title: "Anschwitzen & köcheln",
          instruction: "Olivenöl im Topf erhitzen, Zwiebel und Möhren 3 Minuten glasig dünsten. Tomatenmark einrühren, Linsen und Gemüsebrühe zugeben und zugedeckt sanft köcheln lassen.",
          parallelHint: null,
          ingredients: ["Olivenöl", "Tomatenmark", "Gemüsebrühe", "Linsen, rot"],
          timerSeconds: 1200,
          timerLabel: "Linsensuppe",
          startMinute: 8,
          durationMinute: 20,
        },
        {
          id: "ls-3",
          order: 3,
          track: "Finish",
          title: "Brot rösten & servieren",
          instruction: "Während die Suppe zieht, Vollkornbrot schneiden und nach Wunsch leicht toasten. Suppe fein pürieren, mit Salz und etwas Zitronensaft abschmecken.",
          parallelHint: "Läuft während die Suppe köchelt",
          ingredients: ["Vollkornbrot", "Zitronensaft"],
          timerSeconds: 180,
          timerLabel: "Brot toasten",
          startMinute: 22,
          durationMinute: 6,
        },
      ],
      ratings: [{ personId: "mama", rating: 5, note: "Schön mild und bekömmlich.", updatedAt: daysAgo(7) }],
    }),
    base("dish-ofengemuese", "Ofengemüse mit Feta", {
      description: "Buntes Gemüse vom Blech mit cremigem Feta — fast ohne Aufwand.",
      tags: ["vegetarisch", "Blech", "mild"],
      effort: "quick",
      prepMinutes: 10,
      cookMinutes: 25,
      servings: 2,
      favorite: true,
      timesCooked: 6,
      lastCookedAt: daysAgo(10),
      rawIngredients: [
        ing("Ofengemüse-Mix", 600, "g", "Gemüse"),
        ing("Feta", 200, "g", "Milchprodukte"),
        ing("Olivenöl", 2, "EL", "Vorrat"),
        ing("Oregano", 1, "TL", "Vorrat"),
        ing("Kräuterjoghurt", 150, "g", "Milchprodukte", null, true),
      ],
      steps: [
        {
          id: "og-1",
          order: 1,
          track: "Vorbereitung",
          title: "Ofen vorheizen & Gemüse mischen",
          instruction: "Backofen auf 200 °C Ober-/Unterhitze vorheizen. Ofengemüse auf einem Blech mit Olivenöl, Salz und Oregano vermengen.",
          parallelHint: null,
          ingredients: ["Ofengemüse-Mix", "Olivenöl", "Oregano"],
          timerSeconds: null,
          timerLabel: null,
          startMinute: 0,
          durationMinute: 8,
        },
        {
          id: "og-2",
          order: 2,
          track: "Ofen",
          title: "Gemüse backen",
          instruction: "Das Blech auf mittlerer Schiene 18 Minuten backen, bis das Gemüse weich wird.",
          parallelHint: null,
          ingredients: ["Ofengemüse-Mix"],
          timerSeconds: 1080,
          timerLabel: "Ofengemüse",
          startMinute: 8,
          durationMinute: 18,
        },
        {
          id: "og-3",
          order: 3,
          track: "Finish",
          title: "Feta darübergeben",
          instruction: "Feta grob über das Gemüse bröckeln und noch 7 Minuten im Ofen leicht bräunen. Nach Wunsch mit Kräuterjoghurt servieren.",
          parallelHint: null,
          ingredients: ["Feta", "Kräuterjoghurt"],
          timerSeconds: 420,
          timerLabel: "Feta gratinieren",
          startMinute: 26,
          durationMinute: 7,
        },
      ],
    }),
    base("dish-curry", "Hähnchen-Curry (mild) mit Reis", {
      description: "Cremiges, gar nicht scharfes Curry mit Kokosmilch und zartem Hähnchen.",
      tags: ["vorgekocht", "Reste", "mild"],
      effort: "normal",
      prepMinutes: 12,
      cookMinutes: 23,
      servings: 4,
      favorite: true,
      timesCooked: 5,
      lastCookedAt: daysAgo(12),
      rawIngredients: [
        ing("Hähnchenbrust", 400, "g", "Fleisch & Fisch"),
        ing("Reis", 250, "g", "Vorrat"),
        ing("Kokosmilch", 400, "ml", "Vorrat"),
        ing("Currypulver, mild", 1, "EL", "Vorrat"),
        ing("Zwiebel", 1, "Stück", "Gemüse"),
        ing("Möhren", 2, "Stück", "Gemüse"),
        ing("Olivenöl", 1, "EL", "Vorrat"),
      ],
      steps: [
        {
          id: "hc-1",
          order: 1,
          track: "Topf",
          title: "Reis aufsetzen",
          instruction: "Reis waschen, mit der doppelten Menge leicht gesalzenem Wasser aufkochen und auf kleiner Stufe quellen lassen.",
          parallelHint: null,
          ingredients: ["Reis"],
          timerSeconds: 900,
          timerLabel: "Reis",
          startMinute: 0,
          durationMinute: 18,
        },
        {
          id: "hc-2",
          order: 2,
          track: "Pfanne",
          title: "Hähnchen & Gemüse anbraten",
          instruction: "Hähnchen in Mundgerechte Stücke schneiden, Zwiebel und Möhren würfeln. In Öl sanft anbraten und das milde Currypulver kurz mitrösten.",
          parallelHint: "Läuft während der Reis kocht",
          ingredients: ["Hähnchenbrust", "Zwiebel", "Möhren", "Olivenöl", "Currypulver, mild"],
          timerSeconds: 420,
          timerLabel: "Hähnchen anbraten",
          startMinute: 4,
          durationMinute: 10,
        },
        {
          id: "hc-3",
          order: 3,
          track: "Pfanne",
          title: "Mit Kokosmilch ziehen lassen",
          instruction: "Kokosmilch angießen, umrühren und sanft köcheln lassen, bis das Hähnchen gar und die Soße cremig ist.",
          parallelHint: null,
          ingredients: ["Kokosmilch"],
          timerSeconds: 600,
          timerLabel: "Curry ziehen",
          startMinute: 14,
          durationMinute: 10,
        },
      ],
    }),
    base("dish-boerek", "Spinat-Börek mit Kräuterjoghurt", {
      description: "Knusprige Yufka-Röllchen mit Spinat-Feta-Füllung und kühlem Joghurt.",
      tags: ["vegetarisch", "mild"],
      effort: "normal",
      prepMinutes: 15,
      cookMinutes: 25,
      servings: 3,
      timesCooked: 4,
      lastCookedAt: daysAgo(14),
      rawIngredients: [
        ing("Spinat", 250, "g", "Gemüse"),
        ing("Feta", 150, "g", "Milchprodukte"),
        ing("Yufkateig", 1, "Packung", "Vorrat"),
        ing("Kräuterjoghurt", 250, "g", "Milchprodukte"),
        ing("Ei", 1, "Stück", "Milchprodukte"),
      ],
    }),
    base("dish-pasta-linsen", "Pasta mit Tomaten-Linsen-Soße", {
      description: "Herzhafte Vollkorn-Pasta mit milder Tomatensoße und roten Linsen.",
      tags: ["vorgekocht", "Reste", "vegetarisch", "mild"],
      effort: "quick",
      prepMinutes: 8,
      cookMinutes: 18,
      servings: 3,
      timesCooked: 7,
      lastCookedAt: daysAgo(9),
      rawIngredients: [
        ing("Pasta", 300, "g", "Vorrat"),
        ing("Tomaten, passiert", 400, "ml", "Vorrat"),
        ing("Linsen, rot", 100, "g", "Vorrat"),
        ing("Zwiebel", 1, "Stück", "Gemüse"),
        ing("Olivenöl", 1, "EL", "Vorrat"),
      ],
      steps: [
        {
          id: "pl-1",
          order: 1,
          track: "Topf",
          title: "Nudelwasser aufsetzen",
          instruction: "Salzwasser aufkochen und Pasta bissfest garen.",
          parallelHint: null,
          ingredients: ["Pasta"],
          timerSeconds: 600,
          timerLabel: "Pasta",
          startMinute: 0,
          durationMinute: 12,
        },
        {
          id: "pl-2",
          order: 2,
          track: "Pfanne",
          title: "Tomaten-Linsen-Soße kochen",
          instruction: "Zwiebel in Olivenöl anschwitzen, passierte Tomaten und gespülte rote Linsen zugeben und 15 Minuten sanft köcheln lassen.",
          parallelHint: "Läuft parallel zur Pasta",
          ingredients: ["Zwiebel", "Olivenöl", "Tomaten, passiert", "Linsen, rot"],
          timerSeconds: 900,
          timerLabel: "Soße",
          startMinute: 0,
          durationMinute: 16,
        },
        {
          id: "pl-3",
          order: 3,
          track: "Finish",
          title: "Mischen & anrichten",
          instruction: "Abgetropfte Pasta unter die Soße heben und warm servieren.",
          parallelHint: null,
          ingredients: ["Pasta"],
          timerSeconds: null,
          timerLabel: null,
          startMinute: 16,
          durationMinute: 3,
        },
      ],
    }),
    base("dish-abendbrot", "Abendbrot: Brot, Hüttenkäse, Gurke", {
      description: "Entspanntes kaltes Abendessen ohne Kochen.",
      tags: ["ohne Kochen", "kalt", "vegetarisch"],
      effort: "quick",
      prepMinutes: 5,
      cookMinutes: 0,
      servings: 2,
      timesCooked: 12,
      lastCookedAt: daysAgo(4),
      rawIngredients: [
        ing("Vollkornbrot", 4, "Scheiben", "Vorrat"),
        ing("Hüttenkäse", 200, "g", "Milchprodukte"),
        ing("Gurke", 1, "Stück", "Gemüse"),
      ],
    }),
    base("dish-kochtag", "Minestrone & Curry kochen", {
      description: "Sonntags-Kochsession: ein großer Topf Minestrone und das milde Curry für die Woche.",
      tags: ["kochtag", "vorgekocht", "Reste"],
      effort: "weekend",
      prepMinutes: 30,
      cookMinutes: 90,
      servings: 6,
      timesCooked: 3,
      lastCookedAt: daysAgo(7),
      rawIngredients: [
        ing("Tomaten, passiert", 800, "ml", "Vorrat"),
        ing("Hähnchenbrust", 400, "g", "Fleisch & Fisch"),
        ing("Kokosmilch", 400, "ml", "Vorrat"),
        ing("Gemüsebrühe", 1, "l", "Vorrat"),
        ing("Ofengemüse-Mix", 400, "g", "Gemüse"),
      ],
    }),
    base("dish-kartoffel-lauch", "Kartoffel-Lauch-Suppe", {
      description: "Samtige Hausmannskost, auch am nächsten Tag noch richtig gut.",
      tags: ["Reste", "vegetarisch", "mild"],
      effort: "normal",
      prepMinutes: 10,
      cookMinutes: 25,
      servings: 4,
      timesCooked: 3,
      lastCookedAt: daysAgo(11),
      rawIngredients: [
        ing("Kartoffeln", 600, "g", "Gemüse"),
        ing("Lauch", 2, "Stangen", "Gemüse"),
        ing("Gemüsebrühe", 800, "ml", "Vorrat"),
        ing("Sahne", 100, "ml", "Milchprodukte", null, true),
      ],
    }),
    base("dish-shakshuka", "Shakshuka mit Fladenbrot", {
      description: "Sanfte Tomatenpfanne mit pochierten Eiern und warmem Brot.",
      tags: ["vegetarisch", "Pfanne"],
      effort: "quick",
      prepMinutes: 8,
      cookMinutes: 18,
      servings: 2,
      favorite: true,
      timesCooked: 2,
      lastCookedAt: daysAgo(21),
      rawIngredients: [
        ing("Tomaten, passiert", 400, "ml", "Vorrat"),
        ing("Paprika", 1, "Stück", "Gemüse"),
        ing("Zwiebel", 1, "Stück", "Gemüse"),
        ing("Ei", 4, "Stück", "Milchprodukte"),
        ing("Fladenbrot", 1, "Stück", "Vorrat"),
      ],
    }),
  ];
}

const EXTRA_SEED_SPECS: { id: string; name: string; effort: DishEffort; tags: string[]; prep: number; cook: number }[] = [
  { id: "dish-paprika", name: "Gefüllte Paprika mit Reis", effort: "normal", tags: ["mild", "Reste"], prep: 15, cook: 35 },
  { id: "dish-bulgur", name: "Bulgur-Pilaf mit Joghurt", effort: "quick", tags: ["vegetarisch", "mild"], prep: 5, cook: 20 },
  { id: "dish-ruehrei", name: "Rührei mit Tomaten und Brot", effort: "quick", tags: ["vegetarisch", "mild"], prep: 5, cook: 10 },
];

const WEEK_SLOT_DISH_IDS = [
  "dish-linsensuppe",
  "dish-ofengemuese",
  "dish-curry",
  "dish-boerek",
  "dish-pasta-linsen",
  "dish-abendbrot",
  "dish-kochtag",
] as const;

export interface ReyhanMockDeps {
  shoppingLists: ShoppingList[];
  logMeal: (what: string) => Promise<string | null>;
}

export function reyhanMock(ctx: MockCtx, deps: ReyhanMockDeps): ReyhanApi {
  const netFail = () => {
    throw new ApiNetworkError();
  };
  const now = () => isoFromDate(new Date());
  const stamp = now();

  const dishes = new Map<string, Dish>();
  for (const d of buildSeedDishes(stamp)) dishes.set(d.id, d);

  const foodPrefs: FoodPref[] = [
    {
      id: "pref-1",
      personId: "mama",
      kind: "veto",
      text: "nicht scharf",
      createdBy: "deniz",
      createdAt: stamp,
    },
    {
      id: "pref-2",
      personId: null,
      kind: "rule",
      text: "Sonntag ist Kochtag (vorkochen für die Woche)",
      createdBy: "reyhan",
      createdAt: stamp,
    },
    {
      id: "pref-3",
      personId: null,
      kind: "preference",
      text: "Gerne Reste für den nächsten Tag",
      createdBy: "deniz",
      createdAt: stamp,
    },
  ];

  // Reuse the exact week menu shown in mock/chat.ts and mock/household.ts.
  const { menu } = mockWeek();
  const planId = "plan-current";
  const initialSlots: MealPlanSlot[] = menu.days.map((day, idx) => {
    const dishId = WEEK_SLOT_DISH_IDS[idx] ?? null;
    const dish = dishId ? dishes.get(dishId) : undefined;
    return {
      id: `slot-${idx + 1}`,
      planId,
      date: day.date,
      weekday: day.weekday,
      slot: "abend",
      title: day.dish,
      dishId,
      time: day.time,
      status: "planned",
      actualText: null,
      movedFromDate: null,
      note: day.note,
      tags: day.tags.filter((t) => t !== "heute"),
      ingredients: dish ? dish.ingredients.map((i) => ({ ...i })) : [],
      position: idx,
      revision: 1,
      actuals: [],
      hasRecipeSteps: Boolean(dish?.steps.length),
      dishFavorite: Boolean(dish?.favorite),
      createdBy: "reyhan",
      updatedBy: "reyhan",
      createdAt: stamp,
      updatedAt: stamp,
    };
  });

  // Seed two flexible pool slots so "Diese Woche im Pool" is immediately useful.
  const poolSeed: [string, string, string][] = [
    ["pool-1", "Kartoffel-Lauch-Suppe", "dish-kartoffel-lauch"],
    ["pool-2", "Shakshuka mit Fladenbrot", "dish-shakshuka"],
  ];
  poolSeed.forEach(([id, title, dishId], i) => {
    const dish = dishes.get(dishId);
    initialSlots.push({
      id,
      planId,
      date: null,
      weekday: null,
      slot: "abend",
      title,
      dishId,
      time: "18:30",
      status: "planned",
      actualText: null,
      movedFromDate: null,
      note: null,
      tags: dish ? [...dish.tags] : [],
      ingredients: dish ? dish.ingredients.map((x) => ({ ...x })) : [],
      position: i,
      revision: 1,
      actuals: [],
      hasRecipeSteps: Boolean(dish?.steps.length),
      dishFavorite: Boolean(dish?.favorite),
      createdBy: "reyhan",
      updatedBy: "reyhan",
      createdAt: stamp,
      updatedAt: stamp,
    });
  });

  const plans = new Map<string, MealPlan>([
    [
      planId,
      {
        id: planId,
        title: menu.title,
        subtitle: menu.subtitle,
        startDate: menu.days[0]?.date ?? todayKey(),
        endDate: menu.days[menu.days.length - 1]?.date ?? null,
        status: "active",
        revision: 1,
        slots: initialSlots,
        createdBy: "reyhan",
        createdAt: stamp,
        updatedAt: stamp,
        canUndo: false,
      },
    ],
  ]);

  const undoStacks = new Map<string, MealPlan[]>();

  function getUndoStack(id: string): MealPlan[] {
    let stack = undoStacks.get(id);
    if (!stack) {
      stack = [];
      undoStacks.set(id, stack);
    }
    return stack;
  }

  function snapshotPlan(plan: MealPlan): void {
    const stack = getUndoStack(plan.id);
    stack.push(clonePlan(plan));
    if (stack.length > 20) stack.shift();
  }

  function serializePlan(plan: MealPlan): MealPlan {
    const stack = getUndoStack(plan.id);
    return {
      ...plan,
      canUndo: stack.length > 0,
      slots: plan.slots.map((s) => {
        const dish = s.dishId ? dishes.get(s.dishId) : undefined;
        return {
          ...cloneSlot(s),
          weekday: weekdayOf(s.date),
          hasRecipeSteps: Boolean(dish?.steps.length),
          dishFavorite: Boolean(dish?.favorite),
        };
      }),
    };
  }

  function findActivePlan(): MealPlan | null {
    for (const p of plans.values()) {
      if (p.status === "active") return p;
    }
    return null;
  }

  function requirePlan(id: string): MealPlan {
    const p = plans.get(id);
    if (!p) throw new Error("Wochenplan nicht gefunden.");
    return p;
  }

  function requireSlot(plan: MealPlan, slotId: string): MealPlanSlot {
    const s = plan.slots.find((x) => x.id === slotId);
    if (!s) throw new Error("Gericht im Plan nicht gefunden.");
    return s;
  }

  function touchPlan(plan: MealPlan): void {
    plan.revision += 1;
    plan.updatedAt = now();
  }

  function createSlotFromReq(plan: MealPlan, req: UpsertMealSlotRequest, who: string, positionFallback: number): MealPlanSlot {
    const dish = req.dishId ? dishes.get(req.dishId) : undefined;
    const t = now();
    return {
      id: req.id ?? `slot-${crypto.randomUUID().slice(0, 8)}`,
      planId: plan.id,
      date: req.date ?? null,
      weekday: weekdayOf(req.date ?? null),
      slot: req.slot ?? "abend",
      title: req.title,
      dishId: req.dishId ?? null,
      time: req.time ?? (req.date ? "18:30" : null),
      status: "planned",
      actualText: null,
      movedFromDate: null,
      note: req.note ?? null,
      tags: req.tags ? [...req.tags] : dish ? [...dish.tags] : [],
      ingredients: req.ingredients ? withPositions(req.ingredients) : dish ? dish.ingredients.map((i) => ({ ...i })) : [],
      position: req.position ?? positionFallback,
      revision: 1,
      actuals: [],
      hasRecipeSteps: Boolean(dish?.steps.length),
      dishFavorite: Boolean(dish?.favorite),
      createdBy: who,
      updatedBy: who,
      createdAt: t,
      updatedAt: t,
    };
  }

  function computeShoppingDiff(plan: MealPlan, list: ShoppingList | undefined, from?: string, to?: string): ShoppingReconcileDiff {
    const today = todayKey();
    const plannedNeeded = new Map<string, { name: string; qty: string | null; category: string; days: string[] }>();
    const unresolvedPastSlots: { slotId: string; date: string; title: string }[] = [];

    for (const s of plan.slots) {
      if (!s.date) continue;
      if (s.date < today && s.status === "planned") {
        unresolvedPastSlots.push({ slotId: s.id, date: s.date, title: s.title });
        continue;
      }
      if (from && s.date < from) continue;
      if (to && s.date > to) continue;
      if (s.status !== "planned") continue;
      const wd = weekdayOf(s.date) ?? s.date;
      for (const ing of s.ingredients) {
        if (ing.optional) continue;
        const k = norm(ing.name);
        const existing = plannedNeeded.get(k);
        if (existing) {
          if (!existing.days.includes(wd)) existing.days.push(wd);
        } else {
          plannedNeeded.set(k, {
            name: ing.name,
            qty: formatQty(ing),
            category: ing.category || "Sonstiges",
            days: [wd],
          });
        }
      }
    }

    const add: ShoppingDiffEntry[] = [];
    const update: ShoppingDiffEntry[] = [];
    const remove: ShoppingDiffEntry[] = [];
    const keep: ShoppingDiffEntry[] = [];
    const matchedKeys = new Set<string>();

    for (const item of list?.items ?? []) {
      const k = norm(item.name);
      const needed = plannedNeeded.get(k);
      if (item.checked || item.origin !== "plan") {
        keep.push({
          itemId: item.id,
          name: item.name,
          qty: item.qty,
          category: item.category,
          reason: item.checked ? "Schon abgehakt" : "Manuell auf der Liste",
        });
        if (needed) matchedKeys.add(k);
        continue;
      }
      if (!needed) {
        remove.push({
          itemId: item.id,
          name: item.name,
          qty: item.qty,
          category: item.category,
          reason: "Nicht mehr im Plan",
        });
      } else {
        matchedKeys.add(k);
        if (item.qty !== needed.qty) {
          update.push({
            itemId: item.id,
            name: item.name,
            qty: needed.qty,
            oldQty: item.qty,
            category: needed.category,
            reason: `Aktualisiert für ${needed.days.join(" · ")}`,
          });
        } else {
          keep.push({
            itemId: item.id,
            name: item.name,
            qty: item.qty,
            category: item.category,
            reason: `Im Plan (${needed.days.join(" · ")})`,
          });
        }
      }
    }

    for (const [k, needed] of plannedNeeded) {
      if (matchedKeys.has(k)) continue;
      add.push({
        name: needed.name,
        qty: needed.qty,
        category: needed.category,
        reason: `Für ${needed.days.join(" · ")}`,
      });
    }

    return {
      listId: list?.id ?? null,
      planId: plan.id,
      add,
      update,
      remove,
      keep,
      unresolvedPastSlots,
    };
  }

  function resolveList(listId?: string): ShoppingList | undefined {
    if (listId) return deps.shoppingLists.find((l) => l.id === listId);
    return deps.shoppingLists[0];
  }

  function generateStepsForDish(dish: Dish): RecipeStep[] {
    const firstIngs = dish.ingredients.slice(0, 3).map((i) => i.name);
    const restIngs = dish.ingredients.slice(3).map((i) => i.name);
    const prep = Math.max(5, dish.prepMinutes ?? 10);
    const cook = Math.max(10, dish.cookMinutes ?? 20);
    return [
      {
        id: `${dish.id}-s1`,
        order: 1,
        track: "Vorbereitung",
        title: "Zutaten bereitstellen & schneiden",
        instruction: firstIngs.length
          ? `${firstIngs.join(", ")} abmessen, waschen und klein schneiden.`
          : "Alle Zutaten bereitlegen, abwiegen und bei Bedarf schneiden.",
        parallelHint: null,
        ingredients: firstIngs,
        timerSeconds: null,
        timerLabel: null,
        startMinute: 0,
        durationMinute: prep,
      },
      {
        id: `${dish.id}-s2`,
        order: 2,
        track: "Topf",
        title: `${dish.name} zubereiten`,
        instruction: "Zutaten sanft anbraten oder aufkochen und zugedeckt bei mittlerer Hitze garen, bis alles weich und aromatisch ist.",
        parallelHint: null,
        ingredients: restIngs.length ? restIngs : firstIngs,
        timerSeconds: cook * 60,
        timerLabel: dish.name.slice(0, 24),
        startMinute: prep,
        durationMinute: cook,
      },
      {
        id: `${dish.id}-s3`,
        order: 3,
        track: "Finish",
        title: "Abschmecken & anrichten",
        instruction: "Mild abschmecken, auf warme Teller geben und direkt servieren.",
        parallelHint: "Kurz vor Ende der Garzeit",
        ingredients: [],
        timerSeconds: null,
        timerLabel: null,
        startMinute: prep + Math.max(1, cook - 3),
        durationMinute: 4,
      },
    ];
  }

  return {
    async getActiveMealPlan() {
      ctx.me();
      await ctx.sleep(100);
      const active = findActivePlan();
      return active ? serializePlan(active) : null;
    },

    async createMealPlan(body) {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(140);
      for (const p of plans.values()) {
        if (p.status === "active") p.status = "archived";
      }
      const id = `plan-${crypto.randomUUID().slice(0, 8)}`;
      const t = now();
      const plan: MealPlan = {
        id,
        title: body.title,
        subtitle: body.subtitle ?? "7 Abendessen · flexibel planbar",
        startDate: body.startDate,
        endDate: body.endDate ?? addDays(body.startDate, 6),
        status: "active",
        revision: 1,
        slots: [],
        createdBy: u.id,
        createdAt: t,
        updatedAt: t,
        canUndo: false,
      };
      if (body.slots?.length) {
        plan.slots = body.slots.map((s, i) => createSlotFromReq(plan, s, u.id, i));
      }
      plans.set(id, plan);
      return serializePlan(plan);
    },

    async upsertMealSlots(id, reqSlots) {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(140);
      const plan = requirePlan(id);
      snapshotPlan(plan);
      for (const req of reqSlots) {
        const slotKind = req.slot ?? "abend";
        let existing: MealPlanSlot | undefined;
        if (req.id) {
          existing = plan.slots.find((s) => s.id === req.id);
        } else if (req.replace && req.date !== undefined && req.date !== null) {
          existing = plan.slots.find((s) => s.date === req.date && s.slot === slotKind);
        }
        if (existing) {
          const dish = req.dishId ? dishes.get(req.dishId) : req.dishId === null ? undefined : existing.dishId ? dishes.get(existing.dishId) : undefined;
          existing.date = req.date !== undefined ? req.date : existing.date;
          existing.weekday = weekdayOf(existing.date);
          existing.slot = slotKind;
          existing.title = req.title;
          existing.dishId = req.dishId !== undefined ? req.dishId : existing.dishId;
          if (req.time !== undefined) existing.time = req.time;
          if (req.note !== undefined) existing.note = req.note;
          if (req.tags !== undefined) existing.tags = [...req.tags];
          else if (dish) existing.tags = [...dish.tags];
          if (req.ingredients !== undefined) existing.ingredients = withPositions(req.ingredients);
          else if (dish) existing.ingredients = dish.ingredients.map((i) => ({ ...i }));
          if (req.position !== undefined) existing.position = req.position;
          existing.revision += 1;
          existing.updatedBy = u.id;
          existing.updatedAt = now();
        } else {
          const maxPos = plan.slots
            .filter((s) => s.date === (req.date ?? null))
            .reduce((m, s) => Math.max(m, s.position), -1);
          plan.slots.push(createSlotFromReq(plan, req, u.id, maxPos + 1));
        }
      }
      touchPlan(plan);
      return serializePlan(plan);
    },

    async updateMealSlot(id, slotId, patch) {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(120);
      const plan = requirePlan(id);
      const slot = requireSlot(plan, slotId);
      snapshotPlan(plan);
      if (patch.date !== undefined && patch.date !== slot.date) {
        slot.movedFromDate = slot.date;
        slot.date = patch.date;
        slot.weekday = weekdayOf(patch.date);
      }
      if (patch.slot !== undefined) slot.slot = patch.slot;
      if (patch.title !== undefined) slot.title = patch.title;
      if (patch.dishId !== undefined) {
        slot.dishId = patch.dishId;
        const dish = patch.dishId ? dishes.get(patch.dishId) : undefined;
        if (dish && patch.ingredients === undefined) slot.ingredients = dish.ingredients.map((i) => ({ ...i }));
      }
      if (patch.time !== undefined) slot.time = patch.time;
      if (patch.status !== undefined) slot.status = patch.status;
      if (patch.actualText !== undefined) slot.actualText = patch.actualText;
      if (patch.note !== undefined) slot.note = patch.note;
      if (patch.tags !== undefined) slot.tags = [...patch.tags];
      if (patch.ingredients !== undefined) slot.ingredients = withPositions(patch.ingredients);
      if (patch.position !== undefined) slot.position = patch.position;
      slot.revision += 1;
      slot.updatedBy = u.id;
      slot.updatedAt = now();
      touchPlan(plan);
      return serializePlan(plan);
    },

    async deleteMealSlot(id, slotId) {
      if (ctx.offline) netFail();
      ctx.me();
      await ctx.sleep(120);
      const plan = requirePlan(id);
      snapshotPlan(plan);
      plan.slots = plan.slots.filter((s) => s.id !== slotId);
      touchPlan(plan);
      return serializePlan(plan);
    },

    async moveMealSlot(id, slotId, body) {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(120);
      const plan = requirePlan(id);
      const slot = requireSlot(plan, slotId);
      snapshotPlan(plan);
      const oldDate = slot.date;
      const mode = body.mode ?? "move";
      const t = now();

      if (body.date !== null && (mode === "swap" || mode === "replace")) {
        const other = plan.slots.find((s) => s.id !== slot.id && s.date === body.date && s.slot === slot.slot);
        if (other) {
          other.movedFromDate = other.date;
          other.date = mode === "replace" && oldDate === null ? null : oldDate;
          other.weekday = weekdayOf(other.date);
          other.revision += 1;
          other.updatedBy = u.id;
          other.updatedAt = t;
        }
      }

      slot.movedFromDate = oldDate;
      slot.date = body.date;
      slot.weekday = weekdayOf(body.date);
      slot.revision += 1;
      slot.updatedBy = u.id;
      slot.updatedAt = t;
      touchPlan(plan);
      return serializePlan(plan);
    },

    async swapMealSlots(id, slotAId, slotBId) {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(120);
      const plan = requirePlan(id);
      const a = requireSlot(plan, slotAId);
      const b = requireSlot(plan, slotBId);
      snapshotPlan(plan);
      const t = now();
      const aDate = a.date;
      const bDate = b.date;
      const aPos = a.position;
      const bPos = b.position;

      a.movedFromDate = aDate;
      b.movedFromDate = bDate;
      a.date = bDate;
      b.date = aDate;
      a.weekday = weekdayOf(a.date);
      b.weekday = weekdayOf(b.date);
      a.position = bPos;
      b.position = aPos;
      a.revision += 1;
      b.revision += 1;
      a.updatedBy = u.id;
      b.updatedBy = u.id;
      a.updatedAt = t;
      b.updatedAt = t;
      touchPlan(plan);
      return serializePlan(plan);
    },

    async logActualMeal(id, slotId, req) {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(160);
      const plan = requirePlan(id);
      const slot = requireSlot(plan, slotId);
      snapshotPlan(plan);
      const t = now();
      const originalTitle = slot.title;
      const originalDishId = slot.dishId;
      const originalDate = slot.date;

      slot.status = req.status;
      if (req.actualText !== undefined) slot.actualText = req.actualText;

      let narMealId: string | null = null;
      if (req.logToNar && req.status !== "skipped") {
        const what = req.actualText?.trim() || slot.title;
        narMealId = await deps.logMeal(what);
      }

      slot.actuals.push({
        id: `act-${crypto.randomUUID().slice(0, 8)}`,
        slotId: slot.id,
        personId: u.id,
        mealId: narMealId,
        what: req.actualText?.trim() || slot.title,
        eatenAt: originalDate ? berlinISO(originalDate, slot.time ?? "18:30") : t,
        createdAt: t,
      });

      if (req.status === "cooked" && originalDishId) {
        const dish = dishes.get(originalDishId);
        if (dish) {
          dish.timesCooked += 1;
          dish.lastCookedAt = t;
          dish.updatedAt = t;
        }
      }

      if (req.status === "cooked" && req.hasLeftovers && originalDate) {
        const tomorrow = addDays(originalDate, 1);
        const target = plan.slots.find((s) => s.date === tomorrow && s.slot === "abend");
        const restTitle = originalTitle.startsWith("Reste:") ? originalTitle : `Reste: ${originalTitle}`;
        if (target) {
          // Move displaced tomorrow meal to pool so it isn't lost.
          target.movedFromDate = target.date;
          target.date = null;
          target.weekday = null;
          target.updatedAt = t;
        }
        plan.slots.push(
          createSlotFromReq(
            plan,
            {
              date: tomorrow,
              slot: "abend",
              title: restTitle,
              dishId: originalDishId,
              time: slot.time,
              tags: ["Reste"],
              ingredients: [],
            },
            u.id,
            plan.slots.length,
          ),
        );
      }

      if (req.status !== "cooked" && req.bumpMode && req.bumpMode !== "none" && req.bumpMode !== "drop") {
        let dest: string | null = null;
        if (req.bumpMode === "tomorrow") dest = addDays(originalDate ?? todayKey(), 1);
        else if (req.bumpMode === "date") dest = req.bumpDate ?? null;
        else if (req.bumpMode === "pool") dest = null;

        if (dest !== null) {
          const existing = plan.slots.find((s) => s.id !== slot.id && s.date === dest && s.slot === slot.slot);
          if (existing) {
            existing.movedFromDate = existing.date;
            existing.date = null;
            existing.weekday = null;
            existing.updatedAt = t;
          }
        }
        const bumped = createSlotFromReq(
          plan,
          {
            date: dest,
            slot: slot.slot,
            title: originalTitle,
            dishId: originalDishId,
            time: slot.time,
            tags: slot.tags,
            ingredients: slot.ingredients.map(({ position: _p, ...rest }) => rest),
          },
          u.id,
          plan.slots.length,
        );
        bumped.movedFromDate = originalDate;
        plan.slots.push(bumped);
      }

      slot.revision += 1;
      slot.updatedBy = u.id;
      slot.updatedAt = t;
      touchPlan(plan);

      const diff = computeShoppingDiff(plan, resolveList());
      const hasDiff = diff.add.length > 0 || diff.update.length > 0 || diff.remove.length > 0;
      return {
        plan: serializePlan(plan),
        narMealId,
        shoppingDiff: hasDiff ? diff : null,
      };
    },

    async undoMealPlan(id) {
      if (ctx.offline) netFail();
      ctx.me();
      await ctx.sleep(120);
      requirePlan(id);
      const stack = getUndoStack(id);
      const prev = stack.pop();
      if (!prev) throw new Error("Nichts zum Rückgängigmachen.");
      plans.set(id, prev);
      return serializePlan(prev);
    },

    async getSlotAlternatives(id, slotId) {
      ctx.me();
      await ctx.sleep(350);
      const plan = requirePlan(id);
      const slot = requireSlot(plan, slotId);
      const currentName = norm(slot.title);

      const candidates: SlotAlternativeOption[] = [
        {
          dishId: "dish-shakshuka",
          name: "Shakshuka mit Fladenbrot",
          why: "Schnell aus Vorrat & Eiern, ohne Schärfe.",
          effort: "quick",
          prepMinutes: 8,
          cookMinutes: 18,
          tags: ["vegetarisch", "Pfanne"],
          ingredients: (dishes.get("dish-shakshuka")?.ingredients ?? []).map(({ position: _p, ...rest }) => rest),
          saved: dishes.has("dish-shakshuka"),
        },
        {
          dishId: "dish-kartoffel-lauch",
          name: "Kartoffel-Lauch-Suppe",
          why: "Warm, mild und gibt gut Reste für morgen.",
          effort: "normal",
          prepMinutes: 10,
          cookMinutes: 25,
          tags: ["Reste", "vegetarisch", "mild"],
          ingredients: (dishes.get("dish-kartoffel-lauch")?.ingredients ?? []).map(({ position: _p, ...rest }) => rest),
          saved: dishes.has("dish-kartoffel-lauch"),
        },
        {
          dishId: null,
          name: "Zucchini-Omelett mit Bauernbrot",
          why: "In 15 Minuten fertig, leicht und gut verträglich.",
          effort: "quick",
          prepMinutes: 5,
          cookMinutes: 10,
          tags: ["vegetarisch", "schnell", "mild"],
          ingredients: [
            { name: "Zucchini", quantity: 1, unit: "Stück", display: "1 Stück", category: "Gemüse" },
            { name: "Ei", quantity: 4, unit: "Stück", display: "4 Stück", category: "Milchprodukte" },
            { name: "Bauernbrot", quantity: 2, unit: "Scheiben", display: "2 Scheiben", category: "Vorrat" },
          ],
          saved: false,
        },
        {
          dishId: "dish-ofengemuese",
          name: "Ofengemüse mit Feta",
          why: "Einfach aufs Blech und fast kein Abwasch.",
          effort: "quick",
          prepMinutes: 10,
          cookMinutes: 25,
          tags: ["vegetarisch", "Blech"],
          ingredients: (dishes.get("dish-ofengemuese")?.ingredients ?? []).map(({ position: _p, ...rest }) => rest),
          saved: dishes.has("dish-ofengemuese"),
        },
      ];

      return { options: candidates.filter((c) => norm(c.name) !== currentName).slice(0, 3) };
    },

    async listDishes(params) {
      ctx.me();
      await ctx.sleep(80);
      const q = params?.q ? norm(params.q) : null;
      const tag = params?.tag ? norm(params.tag) : null;
      return [...dishes.values()]
        .filter((d) => {
          if (params?.favorite !== undefined && d.favorite !== params.favorite) return false;
          if (params?.effort && d.effort !== params.effort) return false;
          if (tag && !d.tags.some((t) => norm(t) === tag)) return false;
          if (q) {
            const hay = norm(`${d.name} ${d.description} ${d.tags.join(" ")}`);
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt.localeCompare(a.updatedAt))
        .map(cloneDish);
    },

    async getDish(dishId) {
      ctx.me();
      await ctx.sleep(60);
      const d = dishes.get(dishId);
      if (!d) throw new Error("Gericht nicht gefunden.");
      return cloneDish(d);
    },

    async createDish(body) {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(120);
      const t = now();
      const dish: Dish = {
        id: `dish-${crypto.randomUUID().slice(0, 8)}`,
        name: body.name.trim(),
        description: body.description ?? "",
        tags: body.tags ? [...body.tags] : [],
        effort: body.effort ?? "normal",
        prepMinutes: body.prepMinutes ?? null,
        cookMinutes: body.cookMinutes ?? null,
        servings: body.servings ?? 2,
        source: body.source ?? "manual",
        sourceUrl: body.sourceUrl ?? null,
        sourceAuthor: body.sourceAuthor ?? null,
        favorite: body.favorite ?? false,
        timesCooked: 0,
        lastCookedAt: null,
        notes: body.notes ?? null,
        ingredients: withPositions(body.ingredients),
        steps: body.steps ? body.steps.map((s) => ({ ...s, ingredients: [...s.ingredients] })) : [],
        ratings: [],
        createdBy: u.id,
        createdAt: t,
        updatedAt: t,
      };
      dishes.set(dish.id, dish);
      return cloneDish(dish);
    },

    async updateDish(dishId, body) {
      if (ctx.offline) netFail();
      ctx.me();
      await ctx.sleep(100);
      const dish = dishes.get(dishId);
      if (!dish) throw new Error("Gericht nicht gefunden.");
      if (body.name !== undefined) dish.name = body.name.trim();
      if (body.description !== undefined) dish.description = body.description;
      if (body.tags !== undefined) dish.tags = [...body.tags];
      if (body.effort !== undefined) dish.effort = body.effort;
      if (body.prepMinutes !== undefined) dish.prepMinutes = body.prepMinutes;
      if (body.cookMinutes !== undefined) dish.cookMinutes = body.cookMinutes;
      if (body.servings !== undefined) dish.servings = body.servings;
      if (body.favorite !== undefined) dish.favorite = body.favorite;
      if (body.notes !== undefined) dish.notes = body.notes;
      if (body.ingredients !== undefined) dish.ingredients = withPositions(body.ingredients);
      if (body.steps !== undefined) dish.steps = body.steps.map((s) => ({ ...s, ingredients: [...s.ingredients] }));
      dish.updatedAt = now();
      return cloneDish(dish);
    },

    async deleteDish(dishId) {
      if (ctx.offline) netFail();
      ctx.me();
      await ctx.sleep(100);
      dishes.delete(dishId);
      for (const plan of plans.values()) {
        for (const s of plan.slots) {
          if (s.dishId === dishId) s.dishId = null;
        }
      }
    },

    async rateDish(dishId, rating, note) {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(100);
      const dish = dishes.get(dishId);
      if (!dish) throw new Error("Gericht nicht gefunden.");
      const clamped = Math.max(1, Math.min(5, Math.round(rating)));
      const t = now();
      const existing = dish.ratings.find((r) => r.personId === u.id);
      if (existing) {
        existing.rating = clamped;
        existing.note = note ?? null;
        existing.updatedAt = t;
      } else {
        dish.ratings.push({ personId: u.id, rating: clamped, note: note ?? null, updatedAt: t });
      }
      dish.updatedAt = t;
      return cloneDish(dish);
    },

    async seedDishes() {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(150);
      let seeded = 0;
      const t = now();
      for (const spec of EXTRA_SEED_SPECS) {
        if (dishes.has(spec.id)) continue;
        dishes.set(spec.id, {
          id: spec.id,
          name: spec.name,
          description: "",
          tags: [...spec.tags],
          effort: spec.effort,
          prepMinutes: spec.prep,
          cookMinutes: spec.cook,
          servings: 2,
          source: "reyhan",
          sourceUrl: null,
          sourceAuthor: null,
          favorite: false,
          timesCooked: 0,
          lastCookedAt: null,
          notes: null,
          ingredients: [],
          steps: [],
          ratings: [],
          createdBy: u.id,
          createdAt: t,
          updatedAt: t,
        });
        seeded += 1;
      }
      return { seeded };
    },

    async generateDishSteps(dishId) {
      if (ctx.offline) netFail();
      ctx.me();
      await ctx.sleep(500);
      const dish = dishes.get(dishId);
      if (!dish) throw new Error("Gericht nicht gefunden.");
      dish.steps = generateStepsForDish(dish);
      dish.updatedAt = now();
      return cloneDish(dish);
    },

    async importRecipe(body): Promise<ImportRecipeResponse> {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(450);
      const url = body.url?.trim();
      const text = body.text?.trim();
      if (url && !text && !body.imageDataUrl && /instagram|tiktok/i.test(url) && /private|hidden/i.test(url)) {
        return {
          needsFallback: true,
          fallbackReason: "Dieser Beitrag enthält keinen lesbaren Text. Kopier kurz die Caption oder füg einen Screenshot ein.",
        };
      }

      const source: CreateDishRequest["source"] = url
        ? /instagram/i.test(url)
          ? "instagram"
          : /tiktok/i.test(url)
            ? "tiktok"
            : "url"
        : "manual";

      const titleFromText = text?.split(/\r?\n/)[0]?.trim().slice(0, 60);
      const preview: CreateDishRequest = {
        name: titleFromText || "Cremige Tomaten-Gnocchi-Pfanne",
        description: "Importiertes Rezept (Demo-Vorschau) — mild, schnell und familientauglich.",
        tags: ["vegetarisch", "Pfanne", "mild"],
        effort: "quick",
        prepMinutes: 8,
        cookMinutes: 15,
        servings: 2,
        source,
        sourceUrl: url ?? null,
        sourceAuthor: source === "instagram" ? "@familienkueche" : null,
        ingredients: [
          { name: "Gnocchi", quantity: 500, unit: "g", display: "500 g", category: "Vorrat" },
          { name: "Cherrytomaten", quantity: 250, unit: "g", display: "250 g", category: "Gemüse" },
          { name: "Spinat", quantity: 100, unit: "g", display: "100 g", category: "Gemüse" },
          { name: "Frischkäse", quantity: 100, unit: "g", display: "100 g", category: "Milchprodukte" },
        ],
      };

      if (body.save === false) return { preview };

      const t = now();
      const dish: Dish = {
        id: `dish-${crypto.randomUUID().slice(0, 8)}`,
        name: preview.name,
        description: preview.description ?? "",
        tags: [...(preview.tags ?? [])],
        effort: preview.effort ?? "normal",
        prepMinutes: preview.prepMinutes ?? null,
        cookMinutes: preview.cookMinutes ?? null,
        servings: preview.servings ?? 2,
        source: preview.source ?? "url",
        sourceUrl: preview.sourceUrl ?? null,
        sourceAuthor: preview.sourceAuthor ?? null,
        favorite: false,
        timesCooked: 0,
        lastCookedAt: null,
        notes: null,
        ingredients: withPositions(preview.ingredients),
        steps: [],
        ratings: [],
        createdBy: u.id,
        createdAt: t,
        updatedAt: t,
      };
      dish.steps = generateStepsForDish(dish);
      dishes.set(dish.id, dish);
      return { dish: cloneDish(dish), preview };
    },

    async listFoodPrefs() {
      ctx.me();
      await ctx.sleep(60);
      return foodPrefs.map((p) => ({ ...p }));
    },

    async addFoodPref(body) {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(100);
      const pref: FoodPref = {
        id: `pref-${crypto.randomUUID().slice(0, 8)}`,
        personId: body.personId ?? null,
        kind: body.kind,
        text: body.text.trim(),
        createdBy: u.id,
        createdAt: now(),
      };
      foodPrefs.push(pref);
      return { ...pref };
    },

    async deleteFoodPref(id) {
      if (ctx.offline) netFail();
      ctx.me();
      await ctx.sleep(80);
      const idx = foodPrefs.findIndex((p) => p.id === id);
      if (idx >= 0) foodPrefs.splice(idx, 1);
    },

    async reconcileShopping(body): Promise<ReconcileShoppingResponse> {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(180);
      const plan = body.planId ? requirePlan(body.planId) : findActivePlan();
      if (!plan) throw new Error("Kein aktiver Wochenplan gefunden.");
      const list = resolveList(body.listId);
      const diff = computeShoppingDiff(plan, list, body.from, body.to);
      if (body.mode === "preview" || !list) return { diff };

      if (body.mode === "apply") {
        const removeIds = new Set(diff.remove.map((r) => r.itemId).filter((x): x is string => Boolean(x)));
        if (removeIds.size > 0) list.items = list.items.filter((i) => !removeIds.has(i.id));
        for (const upd of diff.update) {
          const item = list.items.find((i) => i.id === upd.itemId);
          if (item) {
            item.qty = upd.qty;
            item.sourceLabel = upd.reason.replace(/^Aktualisiert für\s*/, "");
          }
        }
      }

      for (const entry of diff.add) {
        const newItem: ShoppingItem = {
          id: `${list.id}-p-${crypto.randomUUID().slice(0, 8)}`,
          name: entry.name,
          qty: entry.qty,
          category: entry.category,
          checked: false,
          addedBy: u.id,
          origin: "plan",
          sourceLabel: entry.reason.replace(/^Für\s*/, ""),
        };
        list.items.push(newItem);
      }

      list.updatedAt = now();
      return { diff, list: cloneList(list) };
    },

    async addRecipeIngredientsToShopping(items) {
      if (ctx.offline) netFail();
      const u = ctx.me();
      await ctx.sleep(140);
      const list = resolveList();
      if (!list) throw new Error("Keine Einkaufsliste gefunden.");
      for (const raw of items) {
        const existing = list.items.find((i) => !i.checked && norm(i.name) === norm(raw.name));
        if (existing) {
          if (raw.sourceLabel && !existing.sourceLabel) existing.sourceLabel = raw.sourceLabel;
          if (raw.qty && !existing.qty) existing.qty = raw.qty;
          continue;
        }
        list.items.push({
          id: `${list.id}-r-${crypto.randomUUID().slice(0, 8)}`,
          name: raw.name,
          qty: raw.qty ?? null,
          category: raw.category ?? "Sonstiges",
          checked: false,
          addedBy: u.id,
          origin: "plan",
          sourceLabel: raw.sourceLabel ?? null,
        });
      }
      list.updatedAt = now();
      return cloneList(list);
    },
  };
}
