import { useMemo, useState } from "react";
import type { ChatMessage, LibraryEntry, LibraryKind, Person, ShoppingList, WeekMenu } from "../../../shared/types";
import { api } from "../api";
import { useQuery } from "../query-cache";
import { keyFor, libraryKey, menusKey, shoppingListsKey } from "../queries";
import { Bot } from "../Bot";
import { CardView } from "../cards";
import { Markdown } from "../markdown";
import { tr } from "../i18n";
import { CalendarGlyph, ChevronLeftGlyph, ChevronRightGlyph, ListGlyph, SearchGlyph } from "./glyphs";
import { PageHead } from "./PageHead";
import { relTime } from "./time";
import { useFirstVisit } from "./hooks";
import "./pages.css";

type Filter = "all" | LibraryKind;

function kindName(k: LibraryKind): string {
  return k === "menu"
    ? tr({ de: "Wochenmenü", en: "Weekly menu", tr: "Haftalık menü" })
    : k === "shopping"
      ? tr({ de: "Einkaufsliste", en: "Shopping list", tr: "Alışveriş listesi" })
      : tr({ de: "Recherche", en: "Research", tr: "Araştırma" });
}

function KindGlyph({ kind }: { kind: LibraryKind }) {
  return kind === "menu" ? <CalendarGlyph width={16} height={16} /> : kind === "shopping" ? <ListGlyph width={16} height={16} /> : <SearchGlyph width={16} height={16} />;
}

type Detail =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "menu"; menu: WeekMenu }
  | { state: "shopping"; list: ShoppingList }
  | { state: "research"; message: ChatMessage };

function DetailView({ entry, personId, onBack, backLabel }: { entry: LibraryEntry; personId: string; onBack: () => void; backLabel: string }) {
  const path =
    entry.kind === "menu"
      ? menusKey(personId)
      : entry.kind === "shopping"
        ? shoppingListsKey(personId)
        : keyFor(personId, `/api/library/research/${encodeURIComponent(entry.id)}`);
  const query = useQuery<WeekMenu[] | ShoppingList[] | ChatMessage>(path, () => {
    if (entry.kind === "menu") return api.menus();
    if (entry.kind === "shopping") return api.shoppingLists();
    return api.libraryResearch(entry.id);
  });

  let detail: Detail = { state: "loading" };
  if (query.error) detail = { state: "error", message: query.error.message };
  else if (query.data !== undefined) {
    if (entry.kind === "menu") {
      const menu = (query.data as WeekMenu[]).find((m) => m.id === entry.id);
      detail = menu
        ? { state: "menu", menu }
        : { state: "error", message: tr({ de: "Dieses Menü gibt es nicht mehr.", en: "This menu no longer exists.", tr: "Bu menü artık yok." }) };
    } else if (entry.kind === "shopping") {
      const list = (query.data as ShoppingList[]).find((l) => l.id === entry.id);
      detail = list
        ? { state: "shopping", list }
        : { state: "error", message: tr({ de: "Diese Liste gibt es nicht mehr.", en: "This list no longer exists.", tr: "Bu liste artık yok." }) };
    } else {
      detail = { state: "research", message: query.data as ChatMessage };
    }
  }

  return (
    <div className="pg-detail pg-enter">
      <button type="button" className="pg-back pg-detail-back" onClick={onBack}>
        <ChevronLeftGlyph width={22} height={22} />
        {backLabel}
      </button>
      <div className="pg-detail-hd">
        <Bot name={entry.botId} size={28} small />
        <div>
          <h2 className="pg-detail-t">{entry.title}</h2>
          <p className="pg-detail-s">
            {kindName(entry.kind)} · {entry.subtitle} · {relTime(entry.createdAt)}
          </p>
        </div>
      </div>
      {detail.state === "loading" && <div className="pg-skel" aria-hidden="true"><span /><span /></div>}
      {detail.state === "error" && (
        <p className="pg-err" role="alert">
          {detail.message}
        </p>
      )}
      {detail.state === "menu" && <CardView card={{ type: "menu", menu: detail.menu }} />}
      {detail.state === "shopping" && <CardView card={{ type: "shopping", list: detail.list }} />}
      {detail.state === "research" && (
        <div className="pg-research">
          {detail.message.text && (
            <div className="msg-bot pg-research-text">
              <Markdown text={detail.message.text} />
            </div>
          )}
          {detail.message.cards.map((c, i) => (
            <CardView key={i} card={c} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Bibliothek: menus, shopping lists and research answers, newest first, each opening a detail view. */
export function Library({ me }: { me: Person }) {
  const enter = useFirstVisit("library");
  const entriesQuery = useQuery(libraryKey(me.id), () => api.library(), { everyMs: 60000 });
  const entries = entriesQuery.data ?? null;
  const error = entriesQuery.error?.message ?? null;
  const [filter, setFilter] = useState<Filter>("all");
  const [openKey, setOpenKey] = useState<string | null>(null);

  const key = (e: LibraryEntry) => `${e.kind}:${e.id}`;
  const shown = useMemo(() => (entries ?? []).filter((e) => filter === "all" || e.kind === filter), [entries, filter]);
  const open = (entries ?? []).find((e) => key(e) === openKey) ?? null;

  const filters: { id: Filter; label: string }[] = [
    { id: "all", label: tr({ de: "Alle", en: "All", tr: "Hepsi" }) },
    { id: "menu", label: tr({ de: "Menüs", en: "Menus", tr: "Menüler" }) },
    { id: "shopping", label: tr({ de: "Listen", en: "Lists", tr: "Listeler" }) },
    { id: "research", label: tr({ de: "Recherchen", en: "Research", tr: "Araştırmalar" }) },
  ];
  const title = tr({ de: "Bibliothek", en: "Library", tr: "Kitaplık" });

  const list = (
    <>
      <div className="pg-chips" role="tablist" aria-label={tr({ de: "Filter", en: "Filter", tr: "Filtre" })}>
        {filters.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} className={`pg-chip${filter === f.id ? " on" : ""}`} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>

      {error && entries === null && (
        <p className="pg-err" role="alert">
          {error}
        </p>
      )}
      {entries === null && !error && <div className="pg-skel" aria-hidden="true"><span /><span /><span /></div>}
      {entries !== null && shown.length === 0 && (
        <div className="pg-empty">
          <Bot name="reyhan" size={64} />
          <h2>{tr({ de: "Noch nichts gesammelt", en: "Nothing collected yet", tr: "Henüz bir şey yok" })}</h2>
          <p>{tr({ de: "Wochenmenüs, Einkaufslisten und Recherchen deiner Helfer landen hier.", en: "Weekly menus, shopping lists and research from your helpers end up here.", tr: "Yardımcılarının haftalık menüleri, alışveriş listeleri ve araştırmaları burada toplanır." })}</p>
        </div>
      )}
      <ul className="pg-lib">
        {shown.map((e, i) => (
          <li key={key(e)} className={enter ? "pg-enter" : undefined} style={{ ["--i" as string]: Math.min(i, 8) }}>
            <button type="button" className={`pg-lib-row${key(e) === openKey ? " on" : ""}`} aria-current={key(e) === openKey} onClick={() => setOpenKey(key(e))}>
              <Bot name={e.botId} size={28} small />
              <span className="pg-lib-tx">
                <span className="pg-lib-t">{e.title}</span>
                <span className="pg-lib-s">
                  <KindGlyph kind={e.kind} />
                  <span className="pg-sr">{kindName(e.kind)}: </span>
                  <span className="pg-lib-st">{e.subtitle}</span>
                </span>
              </span>
              <span className="pg-lib-when">{relTime(e.createdAt)}</span>
              <ChevronRightGlyph className="icon pg-lib-cv" width={18} height={18} />
            </button>
          </li>
        ))}
      </ul>
    </>
  );

  return (
    <div className="screen pg">
      <div className="scroll pg-scroll">
        <div className={`pg-inner pg-wide pg-lib-page${open ? " has-open" : ""}`}>
          <PageHead title={title} subtitle={tr({ de: "Menüs, Listen und Recherchen der Familie", en: "Menus, lists and research of the family", tr: "Ailenin menüleri, listeleri ve araştırmaları" })} />
          <div className="pg-lib-grid">
            <div className="pg-lib-list">{list}</div>
            <div className="pg-lib-pane">
              {open ? (
                <DetailView key={key(open)} entry={open} personId={me.id} onBack={() => setOpenKey(null)} backLabel={title} />
              ) : (
                <p className="pg-lib-hint">{tr({ de: "Wähle links einen Eintrag.", en: "Pick an entry on the left.", tr: "Soldan bir kayıt seç." })}</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
