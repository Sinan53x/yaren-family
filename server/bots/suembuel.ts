import type { ResearchSource } from "../../shared/types";
import type { BotTool, ToolContext } from "../features/types";
import { createSearch, type SearchApi } from "../search";

/** One research run = one web_search. Its sources become the numbered [1]… the answer cites and the
 *  research card shows, so a second search in the same run is refused and the model is told to read pages instead. */
interface RunState {
  sources: ResearchSource[];
}
const runs = new WeakMap<ToolContext["emitCard"], RunState>();

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Sümbül's tools. `search` is injectable so tests never touch the network. */
export function suembuelTools(search: SearchApi = createSearch()): BotTool[] {
  const webSearch: BotTool = {
    label: "Websuche",
    def: {
      type: "function",
      function: {
        name: "web_search",
        description:
          "Sucht im Web und liefert bis zu 6 nummerierte Treffer (Titel, Adresse, Auszug). Pro Antwort nur EINE Suche; fasse die Frage in einer guten Suchanfrage zusammen.",
        parameters: {
          type: "object",
          properties: { query: { type: "string", description: "Die Suchanfrage, am besten in der Sprache der Frage" } },
          required: ["query"],
        },
      },
    },
    async run(args, ctx) {
      const query = text(args.query);
      if (!query) return { result: { error: "query fehlt." }, summary: "keine Suchanfrage" };
      if (runs.has(ctx.emitCard)) {
        return {
          result: { error: "Pro Antwort ist nur eine Suche möglich. Nutze die bisherigen Treffer oder lies eine Seite mit read_page." },
          summary: "zweite Suche abgelehnt",
        };
      }
      let sources: ResearchSource[];
      try {
        sources = await search.webSearch(query);
      } catch (e) {
        const why = e instanceof Error ? e.message : "unbekannter Fehler";
        return {
          result: { error: `Die Websuche ist fehlgeschlagen: ${why} Sag der Person ehrlich, dass die Suche nicht geklappt hat, und erfinde nichts.` },
          summary: "Suche fehlgeschlagen",
        };
      }
      if (!sources.length) {
        return {
          result: { error: "Die Suche hat keine Treffer geliefert. Sag das ehrlich; du darfst eine andere Suchanfrage nur mit einer neuen Antwort versuchen." },
          summary: "keine Treffer",
        };
      }
      runs.set(ctx.emitCard, { sources });
      ctx.emitCard({ type: "research", query, sources });
      return {
        result: { sources: sources.map((s, i) => ({ n: i + 1, title: s.title, url: s.url, site: host(s.url), snippet: s.snippet })) },
        summary: `${sources.length} Treffer`,
      };
    },
  };

  const readPage: BotTool = {
    label: "Seite lesen",
    def: {
      type: "function",
      function: {
        name: "read_page",
        description: "Liest den Text einer Webseite (bis 8000 Zeichen). Nur für Adressen aus den Treffern oder vom Nutzer.",
        parameters: {
          type: "object",
          properties: { url: { type: "string", description: "Vollständige http(s)-Adresse" } },
          required: ["url"],
        },
      },
    },
    async run(args) {
      const url = text(args.url);
      if (!url) return { result: { error: "url fehlt." }, summary: "keine Adresse" };
      try {
        const content = await search.fetchPage(url);
        return { result: { url, content }, summary: `${host(url)} gelesen (${content.length} Zeichen)` };
      } catch (e) {
        const why = e instanceof Error ? e.message : "unbekannter Fehler";
        return { result: { error: `Die Seite konnte nicht gelesen werden: ${why}` }, summary: `${host(url)} nicht lesbar` };
      }
    },
  };

  return [webSearch, readPage];
}

export const SUEMBUEL_TOOLS: BotTool[] = suembuelTools();
