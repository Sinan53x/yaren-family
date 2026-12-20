import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { ShoppingCard as ShoppingCardData, ShoppingItem, ShoppingList } from "../../../shared/types";
import { api } from "../api";
import { Bot } from "../Bot";
import { tr } from "../i18n";
import { getMe } from "../me-store";
import { updateShoppingListCaches } from "../queries";
import { GlyphCheck } from "./glyphs";

/** Live checklist state shared by the card and the mobile sheet.
 *  Tapping a box flips it at once and syncs through updateShoppingItem; a failure flips it back. */
export function useShoppingList(initial: ShoppingList) {
  const [list, setList] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setList(initial);
  }, [initial]);

  async function toggle(item: ShoppingItem) {
    const next = !item.checked;
    const flip = (checked: boolean) => (l: ShoppingList) => ({
      ...l,
      items: l.items.map((i) => (i.id === item.id ? { ...i, checked } : i)),
    });
    setError(null);
    setList(flip(next));
    try {
      const updated = await api.updateShoppingItem(list.id, item.id, { checked: next });
      const signedIn = getMe();
      if (signedIn) updateShoppingListCaches(signedIn.id, updated);
      setList(updated);
    } catch (e) {
      setList(flip(item.checked));
      setError(e instanceof Error ? e.message : tr({ de: "Das hat nicht geklappt.", en: "That didn't work.", tr: "Olmadı." }));
    }
  }

  return { list, toggle, error };
}

export function itemCount(n: number): string {
  return n === 1
    ? tr({ de: "1 Artikel", en: "1 item", tr: "1 ürün" })
    : tr({ de: `${n} Artikel`, en: `${n} items`, tr: `${n} ürün` });
}

function groupByCategory(items: ShoppingItem[]): { category: string; items: ShoppingItem[] }[] {
  const out: { category: string; items: ShoppingItem[] }[] = [];
  for (const it of items) {
    const g = out.find((x) => x.category === it.category);
    if (g) g.items.push(it);
    else out.push({ category: it.category, items: [it] });
  }
  return out;
}

function Row({ item, onToggle }: { item: ShoppingItem; onToggle: (i: ShoppingItem) => void }) {
  return (
    <div className="sl-row">
      <button
        type="button"
        role="checkbox"
        aria-checked={item.checked}
        aria-label={item.name}
        className={`sl-check${item.checked ? " done" : ""}`}
        onClick={() => onToggle(item)}
      >
        <GlyphCheck width={13} height={13} strokeWidth={2.6} />
      </button>
      <span className={`sl-name${item.checked ? " done" : ""}`}>{item.name}</span>
      {item.sourceLabel && <span className="tag tag-quiet" style={{ fontSize: 11, padding: "3px 7px" }}>{item.sourceLabel}</span>}
      {item.qty && <span className="sl-amt">{item.qty}</span>}
    </div>
  );
}

export function ShoppingCardView({ card, compact }: { card: ShoppingCardData; compact: boolean }) {
  const { list, toggle, error } = useShoppingList(card.list);
  const done = list.items.filter((i) => i.checked).length;
  const groups = groupByCategory(list.items);
  const approved = list.approvedBy !== null;

  return (
    <div className="cardview">
      <div className={`card card-shopping${compact ? " compact" : ""}`}>
        <div className="card-eyebrow cv-eyebrow-reyhan">
          <Bot name="reyhan" size={18} small />
          {tr({ de: "Reyhan · Einkaufsliste", en: "Reyhan · Shopping list", tr: "Reyhan · Alışveriş listesi" })}
        </div>
        <div className="card-title">{list.title}</div>
        <div className="card-meta sl-meta">
          <span>
            {itemCount(list.items.length)}
            {done > 0 && ` · ${tr({ de: `${done} erledigt`, en: `${done} done`, tr: `${done} tamam` })}`}
          </span>
          {approved ? (
            <span className="tag tag-reyhan">{tr({ de: "Freigegeben", en: "Approved", tr: "Onaylandı" })}</span>
          ) : (
            <span className="tag tag-wait">{tr({ de: "Wartet auf Freigabe", en: "Awaiting approval", tr: "Onay bekliyor" })}</span>
          )}
        </div>
        {groups.map((g) => (
          <div className="sl-group" key={g.category}>
            <div className="caps sl-cat">{g.category}</div>
            {g.items.map((it) => (
              <Row key={it.id} item={it} onToggle={toggle} />
            ))}
          </div>
        ))}
        {list.items.length === 0 && (
          <div className="cv-empty">{tr({ de: "Noch nichts auf der Liste.", en: "Nothing on the list yet.", tr: "Listede henüz bir şey yok." })}</div>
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

/** Bottom sheet with the live list (ios-reyhan-wochenmenue). Portaled so it covers the whole screen. */
export function ShoppingSheet({ list: initial, onClose }: { list: ShoppingList; onClose: () => void }) {
  const { list, toggle, error } = useShoppingList(initial);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sub = [list.title.replace(/^Einkaufsliste\s*/i, "").trim(), itemCount(list.items.length)]
    .filter(Boolean)
    .join(" · ");

  return createPortal(
    <div className="csheet-scrim" onClick={onClose}>
      <div className="csheet" role="dialog" aria-label={tr({ de: "Einkaufsliste", en: "Shopping list", tr: "Alışveriş listesi" })} onClick={(e) => e.stopPropagation()}>
        <div className="csheet-grab" />
        <div className="csheet-hd">
          <span className="csheet-t">{tr({ de: "Einkaufsliste", en: "Shopping list", tr: "Alışveriş listesi" })}</span>
          <span className="csheet-s">{sub}</span>
        </div>
        <div className="csheet-list">
          {list.items.map((it) => (
            <Row key={it.id} item={it} onToggle={toggle} />
          ))}
        </div>
        {error && (
          <div className="cv-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
