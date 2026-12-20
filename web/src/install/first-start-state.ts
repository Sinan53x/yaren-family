import { MOCK } from "../api";
import { isStandalone, pushSupported } from "../push";

/** "Erster Start & Mitteilungen": shown once, in the installed PWA only. */
const DONE_KEY = "yaren.firstStartDone";

let finished = false;
const subs = new Set<() => void>();

function flagSet(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) === "1";
  } catch {
    return false;
  }
}

function forced(): boolean {
  return MOCK && new URLSearchParams(location.search).has("firststart");
}

/** True when the first-start screen should cover the app right now. */
export function shouldShowFirstStart(): boolean {
  if (finished) return false;
  if (forced()) return true;
  if (!isStandalone() || flagSet()) return false;
  // Nothing to ask where push doesn't exist or the person already decided in the system dialog.
  if (!pushSupported() || Notification.permission !== "default") return false;
  return true;
}

export function firstStartFinished(): boolean {
  return finished;
}

export function subscribeFirstStart(f: () => void): () => void {
  subs.add(f);
  return () => subs.delete(f);
}

export function finishFirstStart(): void {
  finished = true;
  try {
    localStorage.setItem(DONE_KEY, "1");
  } catch {
    /* private mode: the screen just won't be remembered */
  }
  subs.forEach((f) => f());
  // App.tsx re-reads shouldShowFirstStart() when its route state changes.
  window.dispatchEvent(new PopStateEvent("popstate"));
}
