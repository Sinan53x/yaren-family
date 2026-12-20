import { useState } from "react";
import type { InboxItem, Person } from "../../../shared/types";
import { api } from "../api";
import { useQuery } from "../query-cache";
import { inboxKey } from "../queries";
import { Bot } from "../Bot";
import { tr } from "../i18n";
import { ChevronDownGlyph } from "./glyphs";
import { INBOX_CHANGED, InboxItemCard } from "./InboxItemCard";
import { PageHead } from "./PageHead";
import { longDay } from "./time";
import { useFirstVisit } from "./hooks";
import "./pages.css";

/** "Wartet auf dich": everything that needs a decision, resolved ones collapsed below. */
export function Inbox({ me }: { me: Person }) {
  const enter = useFirstVisit("inbox");
  const itemsQuery = useQuery(inboxKey(me.id), () => api.inbox(), { events: [INBOX_CHANGED] });
  const items = itemsQuery.data ?? null;
  const error = itemsQuery.error?.message ?? null;
  const [showDone, setShowDone] = useState(false);
  const load = itemsQuery.refresh;

  const open = (items ?? []).filter((i) => i.resolvedAt === null);
  const resolved = (items ?? []).filter((i) => i.resolvedAt !== null).sort((a, b) => Date.parse(b.resolvedAt!) - Date.parse(a.resolvedAt!));

  const n = open.length;
  const subtitle =
    items === null
      ? ""
      : n === 0
        ? tr({ de: "Gerade wartet nichts auf dich", en: "Nothing is waiting for you right now", tr: "Şu an seni bekleyen bir şey yok" })
        : n === 1
          ? tr({ de: "1 Ding braucht deine Entscheidung", en: "1 thing needs your decision", tr: "1 şey kararını bekliyor" })
          : tr({ de: `${n} Dinge brauchen deine Entscheidung`, en: `${n} things need your decision`, tr: `${n} şey kararını bekliyor` });

  return (
    <div className="screen pg">
      <div className="scroll pg-scroll">
        <div className="pg-inner pg-narrow">
          <PageHead
            title={tr({ de: "Wartet auf dich", en: "Waiting for you", tr: "Seni bekleyenler" })}
            subtitle={subtitle ? `${subtitle} · ${longDay()}` : undefined}
          />

          {error && items === null && (
            <p className="pg-err" role="alert">
              {error}{" "}
              <button type="button" className="pg-link" onClick={load}>
                {tr({ de: "Nochmal versuchen", en: "Try again", tr: "Tekrar dene" })}
              </button>
            </p>
          )}

          {items === null && !error && <div className="pg-skel" aria-hidden="true"><span /><span /><span /></div>}

          {items !== null && n === 0 && (
            <div className="pg-empty">
              <Bot name="papatya" size={64} />
              <h2>{tr({ de: "Alles erledigt", en: "All done", tr: "Hepsi tamam" })}</h2>
              <p>{tr({ de: "Sobald ein Helfer etwas von dir braucht, steht es hier.", en: "As soon as a helper needs something from you, it shows up here.", tr: "Bir yardımcı senden bir şey isteyince burada görünür." })}</p>
            </div>
          )}

          {n > 0 && (
            <div className="pg-wl">
              {open.map((it, i) => (
                <div className={enter ? "pg-enter" : undefined} style={{ ["--i" as string]: i }} key={it.id}>
                  <InboxItemCard item={it} onResolved={(next) => itemsQuery.mutate((cur) => (cur ?? []).map((x) => (x.id === next.id ? next : x)))} />
                </div>
              ))}
            </div>
          )}

          {resolved.length > 0 && (
            <section className="pg-done" aria-label={tr({ de: "Erledigt", en: "Done", tr: "Tamamlananlar" })}>
              <button type="button" className="pg-done-h" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
                <span>
                  {tr({ de: "Erledigt", en: "Done", tr: "Tamamlananlar" })} · {resolved.length}
                </span>
                <ChevronDownGlyph width={18} height={18} className={`icon pg-chev${showDone ? " open" : ""}`} />
              </button>
              {showDone && (
                <div className="pg-wl pg-wl-done">
                  {resolved.map((it) => (
                    <InboxItemCard key={it.id} item={it} />
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
