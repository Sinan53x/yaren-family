import { useState } from "react";
import { botById } from "../../../shared/bots";
import type { InboxItem, InboxKind } from "../../../shared/types";
import { api } from "../api";
import { Bot } from "../Bot";
import { CardView } from "../cards";
import { tr } from "../i18n";
import { getMe } from "../me-store";
import { invalidateKey } from "../query-cache";
import { currentShoppingKey, libraryKey, remindersKey, shoppingListsKey, updateInboxItemCache } from "../queries";
import { CheckGlyph, ChevronDownGlyph } from "./glyphs";
import { relTime } from "./time";
import "./pages.css";

/** Fired on window after any inbox item was resolved, so badges (sidebar, Home) can refetch. */
export const INBOX_CHANGED = "yaren:inbox-changed";

function kindLabel(kind: InboxKind): string {
  switch (kind) {
    case "approve_list":
      return tr({ de: "Freigabe", en: "Approval", tr: "Onay" });
    case "question":
      return tr({ de: "Frage", en: "Question", tr: "Soru" });
    case "overdue":
      return tr({ de: "Überfällig", en: "Overdue", tr: "Gecikmiş" });
    case "nudge":
      return tr({ de: "Nudge", en: "Nudge", tr: "Hatırlatma" });
  }
}

/** One "Wartet auf dich" item with its action buttons.
 *  variant "home" is the compact sentence + two big buttons from ios-home-mama. */
export function InboxItemCard({
  item,
  onResolved,
  variant = "page",
}: {
  item: InboxItem;
  onResolved?: (item: InboxItem) => void;
  variant?: "page" | "home";
}) {
  const [done, setDone] = useState<InboxItem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const cur = done ?? item;
  const bot = botById(cur.botId);
  const botName = bot?.name ?? cur.botId;
  const resolved = cur.resolvedAt !== null;

  async function act(actionId: string) {
    if (busy) return;
    setBusy(actionId);
    setError(null);
    try {
      const next = await api.resolveInbox(cur.id, actionId);
      const signedIn = getMe();
      if (signedIn) {
        updateInboxItemCache(signedIn.id, next);
        if (cur.kind === "overdue" || cur.kind === "nudge") invalidateKey(remindersKey(signedIn.id));
        if (cur.kind === "approve_list") {
          invalidateKey(currentShoppingKey(signedIn.id));
          invalidateKey(shoppingListsKey(signedIn.id));
          invalidateKey(libraryKey(signedIn.id));
        }
      }
      setDone(next);
      onResolved?.(next);
      window.dispatchEvent(new Event(INBOX_CHANGED));
    } catch (e) {
      setError(e instanceof Error ? e.message : tr({ de: "Das hat nicht geklappt. Versuch es gleich nochmal.", en: "That didn't work. Please try again.", tr: "Olmadı. Biraz sonra tekrar dene." }));
    } finally {
      setBusy(null);
    }
  }

  if (resolved) {
    const label = cur.actions.find((a) => a.id === cur.resolution)?.label ?? cur.resolution ?? "";
    return (
      <article className="pg-wait pg-wait-done" aria-label={cur.title}>
        <Bot name={cur.botId} size={22} small />
        <span className="pg-wait-donetx">
          <span className="pg-wait-donet">{cur.title}</span>
          <span className="pg-wait-dones">
            {label}
            {cur.resolvedAt ? ` · ${relTime(cur.resolvedAt)}` : ""}
          </span>
        </span>
        <CheckGlyph className="icon pg-wait-tick" width={18} height={18} />
      </article>
    );
  }

  if (variant === "home") {
    return (
      <div className="pg-home-it">
        <div className="pg-home-row">
          <Bot name={cur.botId} size={26} small />
          <p>{cur.title}</p>
        </div>
        <div className="pg-home-acts">
          {cur.actions.map((a) => (
            <button key={a.id} type="button" className={`btn btn-${a.style}`} disabled={busy !== null} onClick={() => act(a.id)}>
              {a.label}
            </button>
          ))}
        </div>
        {error && <p className="pg-err" role="alert">{error}</p>}
      </div>
    );
  }

  const urgent = cur.kind === "overdue";
  return (
    <article className="card pg-wait" aria-label={cur.title}>
      <div className="pg-wait-top">
        <Bot name={cur.botId} size={28} small className="pg-wait-bot" />
        <div className="pg-wait-w">
          <span className={`card-eyebrow pg-eb pg-eb-${urgent ? "danger" : cur.botId}`}>
            {botName} · {kindLabel(cur.kind)}
          </span>
          <h2 className="pg-wait-t">{cur.title}</h2>
          <p className="pg-wait-s">
            {cur.body}
            {cur.body ? " · " : ""}
            {relTime(cur.createdAt)}
          </p>
        </div>
        <span className={urgent ? "pg-fdot" : "pg-pdot"} aria-hidden="true" />
      </div>
      {cur.card && (
        <div className="pg-wait-preview">
          <button type="button" className="pg-link" aria-expanded={preview} onClick={() => setPreview((v) => !v)}>
            {preview ? tr({ de: "Vorschau ausblenden", en: "Hide preview", tr: "Önizlemeyi gizle" }) : tr({ de: "Vorschau ansehen", en: "Show preview", tr: "Önizlemeyi göster" })}
            <ChevronDownGlyph width={16} height={16} className={`icon pg-chev${preview ? " open" : ""}`} />
          </button>
          {preview && <CardView card={cur.card} compact />}
        </div>
      )}
      <div className="card-actions pg-wait-acts">
        {cur.actions.map((a) => (
          <button key={a.id} type="button" className={`btn btn-sm btn-${a.style}`} disabled={busy !== null} aria-busy={busy === a.id} onClick={() => act(a.id)}>
            {busy === a.id ? "…" : a.label}
          </button>
        ))}
      </div>
      {error && (
        <p className="pg-err pg-wait-err" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
