import type { Card } from "../../../shared/types";
import { DishCardView } from "./DishCard";
import { MealCardView } from "./MealCard";
import { MenuCardView } from "./MenuCard";
import { RemindersCardView } from "./RemindersCard";
import { ResearchCardView } from "./ResearchCard";
import { ShoppingCardView } from "./ShoppingCard";
import { VisualCardView } from "./VisualCard";
import "./cards.css";

export { CardActionsContext, useCardActions, type CardActions } from "./context";

/** Renders any Card. Used by Chat (W3), Inbox/WeekMenu/Library pages (W2) and Nar (W4).
 *  `compact` trims the card for lists (Inbox preview, Library): no actions, fewer rows.
 *  Actions that talk to the bot (Einkaufsliste erstellen, Anpassen) only appear inside a Chat. */
export function CardView({ card, compact = false }: { card: Card; compact?: boolean }) {
  switch (card.type) {
    case "menu":
      return <MenuCardView card={card} compact={compact} />;
    case "shopping":
      return <ShoppingCardView card={card} compact={compact} />;
    case "reminders":
      return <RemindersCardView card={card} compact={compact} />;
    case "meal":
      return <MealCardView card={card} compact={compact} />;
    case "research":
      return <ResearchCardView card={card} compact={compact} />;
    case "dish":
      return <DishCardView card={card} compact={compact} />;
    case "visual":
      return <VisualCardView card={card} compact={compact} />;
  }
}
