/** Small cross-screen UI preferences that are intentionally session-only. */
let lastChatWidth = 0;
let lastDocked = false;

export function getLastChatWidth(): number {
  return lastChatWidth;
}

export function setLastChatWidth(w: number): void {
  if (w > 0) lastChatWidth = w;
}

export function wasInspectorDocked(): boolean {
  return lastDocked;
}

export function setInspectorDocked(v: boolean): void {
  lastDocked = v;
}
