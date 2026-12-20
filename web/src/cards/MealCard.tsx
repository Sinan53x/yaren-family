import { useState } from "react";
import type { MealCard as MealCardData } from "../../../shared/types";
import { api } from "../api";
import { Bot } from "../Bot";
import { dateKey, timeHM } from "../format";
import { tr } from "../i18n";
import { getMe } from "../me-store";
import { removeMealFromCache, upsertMealInCache } from "../queries";
import { GlyphUndo } from "./glyphs";
import { whenLabel } from "./util";

/** Food sits on the bot's tint until a photo exists (components: "Karte · Mahlzeit"). */
function FoodThumb() {
  return (
    <svg className="ml-thumb" viewBox="0 0 44 44" aria-hidden="true">
      <rect width="44" height="44" rx="12" fill="var(--color-bot-nar-tint)" />
      <circle cx="20" cy="25" r="13" fill="#FBF6EC" />
      <circle cx="20" cy="25" r="9.5" fill="#B2682A" />
      <circle cx="16" cy="22.5" r="1.5" fill="#7C4A1E" />
      <circle cx="23.5" cy="21" r="1.3" fill="#7C4A1E" />
      <circle cx="25" cy="26.5" r="1.6" fill="#7C4A1E" />
      <circle cx="17" cy="28" r="1.2" fill="#8A5420" />
      <rect x="14.5" y="24" width="4" height="1.8" rx=".9" fill="#D98F3F" transform="rotate(18 16.5 25)" />
      <circle cx="21.5" cy="25" r="1" fill="#5F7A3A" />
      <rect x="30" y="6.5" width="11" height="7.5" rx="2.5" fill="#A97B4F" />
      <rect x="30.8" y="7.3" width="9.4" height="5.9" rx="2" fill="#C89A6B" />
    </svg>
  );
}

export function MealCardView({ card, compact }: { card: MealCardData; compact: boolean }) {
  const { meal } = card;
  const [removed, setRemoved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const items = meal.items
    .map((i) => [i.qty, i.name].filter(Boolean).join(" "))
    .filter((s) => s && s.toLowerCase() !== meal.what.toLowerCase());
  const when = meal.eatenAt ? whenLabel(meal.eatenAt) : `${dateKey(meal.createdAt)} ${timeHM(meal.createdAt)}`;

  async function flip(remove: boolean) {
    setBusy(true);
    setError(null);
    try {
      const signedIn = getMe();
      if (remove) {
        await api.deleteMeal(meal.id);
        if (signedIn) removeMealFromCache(signedIn.id, meal);
      } else {
        const restored = await api.restoreMeal(meal.id);
        if (signedIn) upsertMealInCache(signedIn.id, restored);
      }
      setRemoved(remove);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr({ de: "Das hat nicht geklappt.", en: "That didn't work.", tr: "Olmadı." }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cardview cv-meal">
      <div className={`card card-meal${compact ? " compact" : ""}${removed ? " removed" : ""}`}>
        <div className="card-eyebrow cv-eyebrow-nar">
          <Bot name="nar" size={16} small />
          {removed
            ? tr({ de: "Mahlzeit · entfernt", en: "Meal · removed", tr: "Öğün · kaldırıldı" })
            : tr({ de: "Mahlzeit · eingetragen", en: "Meal · logged", tr: "Öğün · kaydedildi" })}
        </div>
        <div className="ml-top">
          <FoodThumb />
          <div className="ml-txt">
            <div className="ml-tt">{meal.what}</div>
            <div className="ml-m1">{[when, ...items].join(" · ")}</div>
            {meal.kcal !== null && (
              <div className="ml-m2">
                {meal.via === "barcode"
                  ? tr({ de: `${meal.kcal} kcal`, en: `${meal.kcal} kcal`, tr: `${meal.kcal} kcal` })
                  : tr({ de: `~${meal.kcal} kcal (Schätzung)`, en: `~${meal.kcal} kcal (estimate)`, tr: `~${meal.kcal} kcal (tahmin)` })}
              </div>
            )}
          </div>
        </div>
        {!compact && (
          <div className="card-actions">
            {removed ? (
              <button type="button" className="btn btn-soft" onClick={() => void flip(false)} disabled={busy}>
                {tr({ de: "Wieder eintragen", en: "Log it again", tr: "Tekrar kaydet" })}
              </button>
            ) : (
              <button type="button" className="btn btn-soft" onClick={() => void flip(true)} disabled={busy}>
                <GlyphUndo width={15} height={15} />
                {tr({ de: "Rückgängig", en: "Undo", tr: "Geri al" })}
              </button>
            )}
          </div>
        )}
        {error && (
          <div className="cv-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
