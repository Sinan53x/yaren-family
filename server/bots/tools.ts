import type { BotId, StepKind } from "../../shared/types";
import type { BotTool } from "../features/types";
import { PAPATYA_TOOLS } from "./papatya";
import { REYHAN_TOOLS, SHOPPING_ADD_TOOL } from "../features/household-tools";
import { REYHAN_V2_TOOLS } from "../features/reyhan-tools";
import { SUEMBUEL_TOOLS } from "./suembuel";
import { VISUAL_TOOLS } from "./visual";

function uniqueTools(tools: BotTool[]): BotTool[] {
  return tools.filter((tool, index) => tools.findIndex((other) => other.def.function.name === tool.def.function.name) === index);
}

/** Tool registry per bot. The generic runner (server/bots/chat.ts) offers exactly these to the model.
 *  Tests may replace an entry (e.g. Sümbül with a fake search). */
export const BOT_TOOLS: Partial<Record<BotId, BotTool[]>> = {
  papatya: uniqueTools([...PAPATYA_TOOLS, ...VISUAL_TOOLS]),
  reyhan: uniqueTools([...REYHAN_TOOLS, ...REYHAN_V2_TOOLS, ...VISUAL_TOOLS]),
  lale: uniqueTools([SHOPPING_ADD_TOOL, ...VISUAL_TOOLS]),
  suembuel: uniqueTools([...SUEMBUEL_TOOLS, ...VISUAL_TOOLS]),
};

/** Run-step kind of a tool call. Everything not listed is a plain "befehl". */
export const TOOL_STEP_KIND: Record<string, StepKind> = {
  web_search: "suche",
  read_page: "lesen",
  get_current_menu: "lesen",
  get_current_shopping_list: "lesen",
  get_meal_plan: "lesen",
  search_dishes: "suche",
  list_calendar: "lesen",
  visual_guide: "lesen",
  show_visual: "karte",
};
