import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { BOTS, isBotId } from "../../shared/bots";
import type { BotId, BotInfo } from "../../shared/types";
import { cleanPath, stripBase, withBase } from "./base-path";

export interface Route {
  path: string;
  query: URLSearchParams;
  params: Record<string, string>;
}

type NavDirection = "forward" | "back" | "none";

interface ViewTransitionLike {
  finished: Promise<void>;
  skipTransition(): void;
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => ViewTransitionLike;
};

interface NavEntry {
  index: number;
  path: string;
}

const NAV_STATE_KEY = "yarenNav";
const NAV_STACK_KEY = "yarenNavStack";
const NAV_INDEX_CEILING_KEY = "yarenNavIndexCeiling";

function parse(): Route {
  const u = new URL(window.location.href);
  const path = stripBase(u.pathname);
  const segments = path.split("/").filter(Boolean);
  const params: Record<string, string> = {};
  if (segments[0] === "bot" && segments[1]) params.botId = segments[1];
  return { path, query: u.searchParams, params };
}

function readNavIndex(state: unknown): number | null {
  if (!state || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[NAV_STATE_KEY];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readNavStack(state: unknown): NavEntry[] | null {
  if (!state || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[NAV_STACK_KEY];
  if (!Array.isArray(value) || value.length === 0) return null;
  const entries: NavEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const raw = item as Record<string, unknown>;
    if (typeof raw.index !== "number" || !Number.isFinite(raw.index) || typeof raw.path !== "string") return null;
    entries.push({ index: raw.index, path: cleanPath(raw.path) });
  }
  return entries;
}

function normaliseNavStack(entries: NavEntry[]): NavEntry[] {
  const byIndex = new Map<number, NavEntry>();
  for (const entry of entries) byIndex.set(entry.index, entry);
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

function stateWithNavEntry(entry: NavEntry, stack: NavEntry[]): Record<string, unknown> {
  const current = history.state;
  return {
    ...(current && typeof current === "object" ? current : {}),
    [NAV_STATE_KEY]: entry.index,
    [NAV_STACK_KEY]: normaliseNavStack(stack),
  };
}

function readIndexCeiling(fallback: number): number {
  try {
    const raw = sessionStorage.getItem(NAV_INDEX_CEILING_KEY);
    const value = raw === null ? NaN : Number(raw);
    return Number.isFinite(value) ? Math.max(value, fallback) : fallback;
  } catch {
    return fallback;
  }
}

function writeIndexCeiling(value: number): void {
  try {
    sessionStorage.setItem(NAV_INDEX_CEILING_KEY, String(value));
  } catch {}
}

if ("scrollRestoration" in history) history.scrollRestoration = "manual";

let currentNavIndex = readNavIndex(history.state) ?? 0;
let nextNavIndex = Math.max(readIndexCeiling(currentNavIndex), currentNavIndex);
const initialPath = stripBase(window.location.pathname);
let navStack = normaliseNavStack(readNavStack(history.state) ?? [{ index: currentNavIndex, path: initialPath }]);
let navPosition = navStack.findIndex((entry) => entry.index === currentNavIndex);
if (navPosition < 0) {
  navStack = normaliseNavStack([...navStack, { index: currentNavIndex, path: initialPath }]);
  navPosition = navStack.findIndex((entry) => entry.index === currentNavIndex);
} else {
  navStack[navPosition] = { index: currentNavIndex, path: initialPath };
}
writeIndexCeiling(nextNavIndex);

if (readNavIndex(history.state) === null || readNavStack(history.state) === null) {
  if (initialPath !== "/") {
    const initialUrl = window.location.href;
    const homeUrl = new URL(initialUrl);
    homeUrl.pathname = withBase("/");
    const homeEntry = { index: 0, path: "/" };
    const deepEntry = { index: 1, path: initialPath };
    currentNavIndex = deepEntry.index;
    nextNavIndex = Math.max(nextNavIndex, deepEntry.index);
    navStack = [homeEntry, deepEntry];
    navPosition = 1;
    writeIndexCeiling(nextNavIndex);
    history.replaceState(stateWithNavEntry(homeEntry, navStack), "", homeUrl);
    history.pushState(stateWithNavEntry(deepEntry, navStack), "", initialUrl);
  } else {
    history.replaceState(stateWithNavEntry(navStack[navPosition]!, navStack), "", window.location.href);
  }
}

function syncNavPosition(index: number) {
  const path = stripBase(window.location.pathname);
  const position = navStack.findIndex((entry) => entry.index === index);
  if (position >= 0) {
    navPosition = position;
    navStack[position] = { index, path };
    return;
  }
  navStack = normaliseNavStack([...navStack, { index, path }]);
  navPosition = navStack.findIndex((entry) => entry.index === index);
}

let pendingDirection: NavDirection | null = null;
let activeTransition: ViewTransitionLike | null = null;

function hasUAVisualTransition(event?: PopStateEvent): boolean {
  if (!event || !("hasUAVisualTransition" in event)) return false;
  return Boolean((event as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition);
}

function directionForPop(event?: PopStateEvent): NavDirection {
  const pending = pendingDirection;
  pendingDirection = null;
  const index = readNavIndex(history.state);
  if (index === null) return pending ?? "none";

  const previous = currentNavIndex;
  currentNavIndex = index;
  if (index > nextNavIndex) {
    nextNavIndex = index;
    writeIndexCeiling(nextNavIndex);
  }
  syncNavPosition(index);

  if (pending) return pending;
  if (index === previous) return "none";
  if (hasUAVisualTransition(event) || window.matchMedia("(pointer: coarse)").matches) return "none";
  return index < previous ? "back" : "forward";
}

function runRouteTransition(updateRoute: () => void, direction: NavDirection) {
  const doc = document as ViewTransitionDocument;
  // Desktop switches panes from the sidebar: instant, like tabs. Only the phone's push/pop slides.
  const desktop = window.matchMedia("(min-width: 900px)").matches;
  if (direction === "none" || desktop || typeof doc.startViewTransition !== "function") {
    updateRoute();
    return;
  }

  const root = document.documentElement;
  root.classList.toggle("nav-forward", direction === "forward");
  root.classList.toggle("nav-back", direction === "back");

  const cleanup = (transition: ViewTransitionLike) => {
    if (activeTransition !== transition) return;
    activeTransition = null;
    root.classList.remove("nav-forward", "nav-back");
  };

  try {
    activeTransition?.skipTransition();
    const transition = doc.startViewTransition(() => {
      flushSync(updateRoute);
    });
    activeTransition = transition;
    transition.finished.then(
      () => cleanup(transition),
      () => cleanup(transition),
    );
  } catch {
    activeTransition = null;
    root.classList.remove("nav-forward", "nav-back");
    updateRoute();
  }
}

export function botPath(bot: Pick<BotInfo, "id" | "kind">): string {
  return bot.kind === "diary" ? "/nar" : `/bot/${bot.id}`;
}

export function splitPath(l: BotId, r: BotId): string {
  return `/split?l=${l}&r=${r}`;
}

/** Default pair for "Nebeneinander", matching Chat.openSplit: the context bot
 *  sits left, Nar (or Reyhan on Nar) right. On Nar: [nar, reyhan] per the frame. */
export function splitPairFor(bot: BotId): [BotId, BotId] {
  return [bot, bot === "nar" ? "reyhan" : "nar"];
}

export function parseSplitPair(query: URLSearchParams): [BotId, BotId] | null {
  const l = query.get("l");
  const r = query.get("r");
  const live = (id: string | null): id is BotId =>
    !!id && isBotId(id) && BOTS.some((b) => b.id === id && b.status === "live");
  if (!live(l) || !live(r) || l === r) return null;
  return [l, r];
}

export function navigate(to: string, replace = false) {
  const resolved = new URL(to, "http://yaren.local");
  const targetPath = stripBase(resolved.pathname);
  const url = new URL(window.location.href);
  url.pathname = withBase(targetPath);
  url.search = resolved.search;
  url.hash = resolved.hash;
  const current = new URLSearchParams(window.location.search);
  // Keep the dev-mock / demo identity across in-app navigation; nothing else leaks.
  if (current.has("mock")) {
    if (!url.searchParams.has("mock")) url.searchParams.set("mock", "1");
  }
  const as = current.get("as");
  if ((current.has("mock") || import.meta.env.MODE === "demo") && as && !url.searchParams.has("as")) {
    url.searchParams.set("as", as);
  }

  const visualBack = !replace && targetPath === "/" && stripBase(window.location.pathname) !== "/";

  if (visualBack) {
    let homePosition = -1;
    for (let i = navPosition - 1; i >= 0; i--) {
      if (navStack[i]?.path === "/") {
        homePosition = i;
        break;
      }
    }
    if (homePosition >= 0) {
      pendingDirection = "back";
      history.go(homePosition - navPosition);
      return;
    }

    navStack[navPosition] = { index: currentNavIndex, path: targetPath };
    history.replaceState(stateWithNavEntry(navStack[navPosition]!, navStack), "", url);
    pendingDirection = "back";
    window.dispatchEvent(new PopStateEvent("popstate"));
    return;
  }

  if (replace) {
    navStack[navPosition] = { index: currentNavIndex, path: targetPath };
    history.replaceState(stateWithNavEntry(navStack[navPosition]!, navStack), "", url);
  } else {
    nextNavIndex += 1;
    writeIndexCeiling(nextNavIndex);
    currentNavIndex = nextNavIndex;
    navStack = navStack.slice(0, navPosition + 1);
    navStack.push({ index: currentNavIndex, path: targetPath });
    navPosition = navStack.length - 1;
    history.pushState(stateWithNavEntry(navStack[navPosition]!, navStack), "", url);
  }

  pendingDirection = replace ? "none" : "forward";
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(parse);
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const next = parse();
      const direction = directionForPop(event);
      runRouteTransition(() => setRoute(next), direction);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return route;
}
