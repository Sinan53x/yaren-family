import { createContext, useContext } from "react";

/** What a card may ask its host (Chat) to do. Without a provider (Inbox, Library, Nar) cards render read-only. */
export interface CardActions {
  /** Send a message to the bot the card belongs to. */
  send(text: string): void;
  /** True while the chat already has a reply in flight. */
  isSending?: () => boolean;
  /** Put the cursor in the composer. */
  focusComposer(): void;
  /** Scroll the thread to Papatya's reminder list. */
  openReminders(): void;
}

export const CardActionsContext = createContext<CardActions | null>(null);

export function useCardActions(): CardActions | null {
  return useContext(CardActionsContext);
}
