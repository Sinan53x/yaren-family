import { useCallback, useEffect, useRef, useState } from "react";
import type { Dish, InboxItem, Person, ShoppingItem, ShoppingList } from "../../../shared/types";
import { api } from "../api";
import { useQuery } from "../query-cache";
import {
  currentShoppingKey,
  inboxKey,
  invalidateReyhan,
  peopleKey,
  updateInboxItemCache,
  updateShoppingListCaches,
} from "../queries";
import { tr } from "../i18n";
import { navigate, useRoute } from "../router";
import { CheckGlyph, PlusGlyph, XGlyph } from "./glyphs";
import { useDesktop, useFirstVisit } from "./hooks";
import { INBOX_CHANGED } from "./InboxItemCard";
import { PageHead } from "./PageHead";
import { DishLibrary } from "../reyhan/DishLibrary";
import { LivingWeekPlan } from "../reyhan/LivingWeekPlan";
import { RecipeCookSheet } from "../reyhan/RecipeCookSheet";
import "./pages.css";

/** "500 g Linsen" / "2 Bund Petersilie" → { qty: "500 g", name: "Linsen" }; anything else is just a name. */
function splitQty(raw: string): { name: string; qty: string | null } {
  const m = raw.trim().match(/^(\d+(?:[.,]\d+)?\s?(?:g|kg|ml|l|Bund|Stück|Stk\.?|Packung(?:en)?|Pkg\.?|Dose[n]?|Flasche[n]?|Laib|Becher|x)?)\s+(.+)$/i);
  return m ? { qty: m[1]!.trim(), name: m[2]!.trim() } : { name: raw.trim(), qty: null };
}

function personName(id: string, people: Person[], me: Person): string {
  if (id === me.id) return me.name;
  return people.find((p) => p.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);
}

// ---- Einkaufsliste ---------------------------------------------------------------

function ShoppingPanel({
  list,
  me,
  people,
  approval,
  onList,
  onApprove,
  heading,
}: {
  list: ShoppingList;
  me: Person;
  people: Person[];
  approval: InboxItem | null;
  onList: (l: ShoppingList) => void;
  onApprove: () => Promise<void>;
  heading: "h2" | "h3";
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Heading = heading;
  const done = list.items.filter((i) => i.checked).length;

  async function toggle(item: ShoppingItem) {
    setError(null);
    const optimistic = { ...list, items: list.items.map((i) => (i.id === item.id ? { ...i, checked: !i.checked } : i)) };
    onList(optimistic);
    try {
      onList(await api.updateShoppingItem(list.id, item.id, { checked: !item.checked }));
    } catch (e) {
      onList(list);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function add(ev: React.FormEvent) {
    ev.preventDefault();
    const raw = draft.trim();
    if (!raw || busy) return;
    setBusy(true);
    setError(null);
    try {
      onList(await api.addShoppingItem(list.id, splitQty(raw)));
      setDraft("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(item: ShoppingItem) {
    setError(null);
    try {
      onList(await api.deleteShoppingItem(list.id, item.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function approve() {
    setBusy(true);
    setError(null);
    try {
      await onApprove();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const cats: string[] = [];
  for (const i of list.items) if (!cats.includes(i.category)) cats.push(i.category);

  return (
    <div className="pg-sl">
      <div className="pg-sl-hd">
        <Heading className="pg-sl-t">{list.title}</Heading>
        <span className="pg-sl-s">
          {tr({ de: `${list.items.length} Artikel`, en: `${list.items.length} items`, tr: `${list.items.length} ürün` })}
          {done > 0 ? ` · ${tr({ de: `${done} erledigt`, en: `${done} done`, tr: `${done} tamam` })}` : ""}
        </span>
      </div>

      <div className="pg-sl-status">
        {list.approvedBy ? (
          <span className="pg-pill pg-pill-ok">
            <CheckGlyph width={14} height={14} />
            {tr({ de: `Freigegeben von ${personName(list.approvedBy, people, me)}`, en: `Approved by ${personName(list.approvedBy, people, me)}`, tr: `${personName(list.approvedBy, people, me)} onayladı` })}
          </span>
        ) : approval ? (
          <>
            <span className="pg-pill pg-pill-wait">{tr({ de: "Wartet auf deine Freigabe", en: "Waiting for your approval", tr: "Onayını bekliyor" })}</span>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void approve()}>
              {tr({ de: "Freigeben", en: "Approve", tr: "Onayla" })}
            </button>
          </>
        ) : (
          <span className="pg-pill pg-pill-wait">{tr({ de: "Wartet auf Freigabe", en: "Waiting for approval", tr: "Onay bekliyor" })}</span>
        )}
      </div>

      <ul className="pg-sl-list">
        {cats.map((cat) => (
          <li key={cat} className="pg-sl-cat-wrap">
            <div className="pg-sl-cat caps">{cat}</div>
            <ul>
              {list.items
                .filter((i) => i.category === cat)
                .map((item) => (
                  <li key={item.id} className="pg-sl-item">
                    <label className="pg-sl-label">
                      <input type="checkbox" className="pg-sr" checked={item.checked} onChange={() => void toggle(item)} />
                      <span className={`check pg-check${item.checked ? " done" : ""}`} aria-hidden="true">
                        <CheckGlyph />
                      </span>
                      <span className={`pg-sl-nm${item.checked ? " done" : ""}`}>{item.name}</span>
                      {item.sourceLabel && <span className="tag tag-quiet" style={{ fontSize: 11, padding: "3px 7px", flex: "none" }}>{item.sourceLabel}</span>}
                      {item.qty && <span className="pg-sl-amt">{item.qty}</span>}
                    </label>
                    <button type="button" className="pg-sl-x" aria-label={tr({ de: `${item.name} entfernen`, en: `Remove ${item.name}`, tr: `${item.name} sil` })} onClick={() => void remove(item)}>
                      <XGlyph width={16} height={16} />
                    </button>
                  </li>
                ))}
            </ul>
          </li>
        ))}
        {list.items.length === 0 && <li className="pg-sl-empty">{tr({ de: "Die Liste ist noch leer.", en: "The list is empty.", tr: "Liste henüz boş." })}</li>}
      </ul>

      <form className="pg-sl-add" onSubmit={add}>
        <PlusGlyph width={18} height={18} />
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={tr({ de: "Artikel, z. B. 2 Bund Petersilie", en: "Item, e.g. 2 bunches parsley", tr: "Ürün, ör. 2 demet maydanoz" })}
          aria-label={tr({ de: "Artikel hinzufügen", en: "Add an item", tr: "Ürün ekle" })}
          enterKeyHint="done"
          maxLength={120}
        />
        <button type="submit" className="btn btn-soft btn-sm" disabled={!draft.trim() || busy}>
          {tr({ de: "Hinzufügen", en: "Add", tr: "Ekle" })}
        </button>
      </form>
      {error && (
        <p className="pg-err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Bottom sheet: 400 ms drawer curve in, 200 ms out, scrim tap / Escape / swipe-free close. */
function Sheet({ onClose, label, children }: { onClose: () => void; label: string; children: React.ReactNode }) {
  const [closing, setClosing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setClosing(true);
    window.setTimeout(onClose, 200);
  }, [onClose]);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [close]);

  return (
    <>
      <div className={`pg-scrim${closing ? " out" : ""}`} onClick={close} aria-hidden="true" />
      <div ref={ref} className={`pg-sheet${closing ? " out" : ""}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        <div className="pg-grab" aria-hidden="true" />
        <button type="button" className="pg-sheet-x" onClick={close} aria-label={tr({ de: "Schließen", en: "Close", tr: "Kapat" })}>
          <XGlyph width={18} height={18} />
        </button>
        {children}
      </div>
    </>
  );
}

// ---- Seite ----------------------------------------------------------------------

type CookState = {
  dish: Dish | null;
  slotContext: { planId: string; slotId: string } | null;
};

type CookRequest = {
  dishId?: string | null;
  title: string;
  slotId?: string;
  planId?: string;
};

export function WeekMenu({ me }: { me: Person }) {
  const desktop = useDesktop();
  const enter = useFirstVisit("week-menu");
  const route = useRoute();
  const listQuery = useQuery(currentShoppingKey(me.id), () => api.currentShopping(), { events: [INBOX_CHANGED], everyMs: 60000 });
  const inboxQuery = useQuery(inboxKey(me.id), () => api.inbox(), { events: [INBOX_CHANGED], everyMs: 60000 });
  const peopleQuery = useQuery(peopleKey(me.id), () => api.people(), { revalidate: me.role === "admin" });
  const list = listQuery.data;
  const approval = (inboxQuery.data ?? []).find((i) => i.resolvedAt === null && i.kind === "approve_list") ?? null;
  const people = me.role === "admin" ? (peopleQuery.data ?? []) : [];
  const [tab, setTab] = useState<"week" | "dishes">(() => {
    const q = new URLSearchParams(window.location.search);
    return q.get("tab") === "dishes" || q.get("import") ? "dishes" : "week";
  });
  const [sheet, setSheet] = useState(false);
  const [cook, setCook] = useState<CookState | null>(null);
  const [cookError, setCookError] = useState<string | null>(null);
  const openedDishParam = useRef<string | null>(null);

  const importUrl = route.query.get("import");
  const dishParam = route.query.get("dish");

  useEffect(() => {
    if (route.query.get("tab") === "dishes" || importUrl) setTab("dishes");
    else if (route.query.get("tab") === null) setTab((cur) => cur);
    else setTab("week");
  }, [route.query, importUrl]);

  async function openDish(dishId: string, slotContext: CookState["slotContext"] = null) {
    setCookError(null);
    try {
      const dish = await api.getDish(dishId);
      setCook({ dish, slotContext });
    } catch (e) {
      setCookError(e instanceof Error ? e.message : "Das Rezept konnte nicht geöffnet werden.");
    }
  }

  useEffect(() => {
    if (!dishParam || openedDishParam.current === dishParam) return;
    openedDishParam.current = dishParam;
    void openDish(dishParam);
  }, [dishParam]);

  async function openCook(request: CookRequest) {
    setCookError(null);
    const slotContext = request.planId && request.slotId ? { planId: request.planId, slotId: request.slotId } : null;
    try {
      if (request.dishId) {
        await openDish(request.dishId, slotContext);
        return;
      }
      const dish = await api.createDish({ name: request.title, source: "reyhan" });
      invalidateReyhan(me.id);
      setCook({ dish, slotContext });
    } catch (e) {
      setCookError(e instanceof Error ? e.message : "Das Rezept konnte nicht vorbereitet werden.");
    }
  }

  function askReyhan(prefill: string) {
    try {
      sessionStorage.setItem("yaren.reyhan-prefill", prefill);
    } catch {}
    navigate("/bot/reyhan");
  }

  function selectTab(next: "week" | "dishes") {
    setTab(next);
    const params = new URLSearchParams();
    if (next === "dishes") params.set("tab", "dishes");
    const suffix = params.toString();
    navigate(`/menu${suffix ? `?${suffix}` : ""}`, true);
  }

  const onList = useCallback(
    (next: ShoppingList) => {
      updateShoppingListCaches(me.id, next);
    },
    [me.id],
  );

  async function approve() {
    if (!approval) return;
    const resolved = await api.resolveInbox(approval.id, "approve");
    updateInboxItemCache(me.id, resolved);
    window.dispatchEvent(new Event(INBOX_CHANGED));
    const updatedList = await api.currentShopping();
    if (updatedList) updateShoppingListCaches(me.id, updatedList);
  }

  const approvalForList = approval && (!approval.card || approval.card.type !== "shopping" || approval.card.list.id === list?.id) ? approval : null;

  const shoppingPanel = list ? (
    <div className="card pg-slcard">
      <ShoppingPanel list={list} me={me} people={people} approval={approvalForList} onList={onList} onApprove={approve} heading="h2" />
    </div>
  ) : (
    <div className="card pg-slcard pg-sl-none">
      <p>{tr({ de: "Noch keine Einkaufsliste. Reyhan ergänzt sie, sobald euer Plan steht.", en: "No shopping list yet. Reyhan adds it once your plan is ready.", tr: "Henüz alışveriş listesi yok. Plan hazır olunca Reyhan ekler." })}</p>
    </div>
  );

  return (
    <div className="screen pg pg-menu-page">
      <div className="scroll pg-scroll">
        <div className="pg-inner pg-wide">
          <PageHead
            title={tr({ de: "Woche & Gerichte", en: "Week & dishes", tr: "Hafta ve yemekler" })}
            subtitle={tr({ de: "Reyhans lebendiger Plan passt sich dem echten Abend an.", en: "Reyhan's living plan adapts to the real evening.", tr: "Reyhan'ın canlı planı gerçek akşama uyum sağlar." })}
          />

          <div className="rh-seg" role="tablist" aria-label={tr({ de: "Bereich wählen", en: "Choose section", tr: "Bölüm seç" })} style={{ maxWidth: 420 }}>
            <button type="button" role="tab" aria-selected={tab === "week"} className={tab === "week" ? "on" : ""} onClick={() => selectTab("week")}>Woche</button>
            <button type="button" role="tab" aria-selected={tab === "dishes"} className={tab === "dishes" ? "on" : ""} onClick={() => selectTab("dishes")}>Gerichte</button>
          </div>

          {cookError && <p className="pg-err" role="alert">{cookError}</p>}

          {tab === "week" ? (
            <div className="pg-mgrid">
              <div className="pg-mcol">
                <div className={enter ? "pg-enter" : undefined} style={{ ["--i" as string]: 0 }}>
                  <LivingWeekPlan
                    onOpenCook={(request) => void openCook(request)}
                    onAskReyhan={askReyhan}
                  />
                </div>
                {!desktop && list && (
                  <div className={`card${enter ? " pg-enter" : ""}`} style={{ ["--i" as string]: 1, padding: 14 }}>
                    <button type="button" className="btn btn-primary" style={{ width: "100%" }} onClick={() => setSheet(true)}>
                      {tr({ de: "Einkaufsliste öffnen", en: "Open shopping list", tr: "Alışveriş listesini aç" })}
                    </button>
                  </div>
                )}
              </div>
              {desktop && (
                <aside className={`pg-mcol${enter ? " pg-enter" : ""}`} style={{ ["--i" as string]: 2 }} aria-label={tr({ de: "Einkaufsliste", en: "Shopping list", tr: "Alışveriş listesi" })}>
                  {shoppingPanel}
                </aside>
              )}
            </div>
          ) : (
            <div className={enter ? "pg-enter" : undefined} style={{ ["--i" as string]: 0 }}>
              <DishLibrary
                initialImportUrl={importUrl}
                onOpenRecipe={(dish) => setCook({ dish, slotContext: null })}
                onPlanned={() => invalidateReyhan(me.id)}
              />
            </div>
          )}
        </div>
      </div>

      {!desktop && sheet && list && (
        <Sheet label={list.title} onClose={() => setSheet(false)}>
          <ShoppingPanel list={list} me={me} people={people} approval={approvalForList} onList={onList} onApprove={approve} heading="h2" />
        </Sheet>
      )}

      {cook && (
        <RecipeCookSheet
          dish={cook.dish}
          slotContext={cook.slotContext}
          onClose={() => setCook(null)}
          onDishUpdated={(dish) => setCook((cur) => (cur ? { ...cur, dish } : cur))}
          onMarkedCooked={() => invalidateReyhan(me.id)}
        />
      )}
    </div>
  );
}
