import { useEffect, useState } from "react";
import type { Reminder } from "../../shared/types";
import { dateKey, relDayLabel, timeHM, todayKey } from "./format";
import { tr } from "./i18n";
import { IconCheck, IconDots } from "./icons";

function byDue(a: Reminder, b: Reminder): number {
  return Date.parse(a.dueAt) - Date.parse(b.dueAt);
}

function repeatLabel(r: Reminder): string | null {
  if (r.repeat === "daily") return tr({ de: "täglich", en: "daily", tr: "her gün" });
  if (r.repeat === "weekly") return tr({ de: "wöchentlich", en: "weekly", tr: "her hafta" });
  return null;
}

function isOverdue(r: Reminder): boolean {
  return !r.done && Date.parse(r.dueAt) < Date.now();
}

function meta(r: Reminder, tk: string): string {
  const parts: string[] = [];
  if (isOverdue(r)) {
    parts.push(tr({ de: "überfällig", en: "overdue", tr: "gecikmiş" }));
  } else {
    const dk = dateKey(r.dueAt);
    if (dk !== tk) parts.push(relDayLabel(dk));
  }
  parts.push(timeHM(r.dueAt));
  const rep = repeatLabel(r);
  if (rep) parts.push(rep);
  return parts.join(" · ");
}

/** Papatya's "Deine Erinnerungen" card: Heute / Demnächst / Erledigt.
 *  Checkbox toggles done, the ⋯ menu deletes. */
export function Reminders({
  items,
  onToggle,
  onDelete,
}: {
  items: Reminder[];
  onToggle: (r: Reminder) => void;
  onDelete: (r: Reminder) => void;
}) {
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const tk = todayKey();

  // One open ⋯ menu at a time; outside tap or Escape closes it.
  useEffect(() => {
    if (!menuFor) return;
    const close = () => setMenuFor(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuFor]);

  const open = items.filter((r) => !r.done);
  const groups: { label: string; list: Reminder[] }[] = [
    { label: tr({ de: "Heute", en: "Today", tr: "Bugün" }), list: open.filter((r) => dateKey(r.dueAt) <= tk).sort(byDue) },
    { label: tr({ de: "Demnächst", en: "Upcoming", tr: "Yaklaşan" }), list: open.filter((r) => dateKey(r.dueAt) > tk).sort(byDue) },
    { label: tr({ de: "Erledigt", en: "Done", tr: "Tamamlanan" }), list: items.filter((r) => r.done).sort(byDue) },
  ];

  return (
    <div className="card rem-card">
      <div className="rem-title">{tr({ de: "Deine Erinnerungen", en: "Your reminders", tr: "Hatırlatmaların" })}</div>
      {items.length === 0 ? (
        <div className="rem-empty">{tr({ de: "Noch keine Erinnerungen.", en: "No reminders yet.", tr: "Henüz hatırlatma yok." })}</div>
      ) : (
        groups.map(
          (g) =>
            g.list.length > 0 && (
              <div className="rem-group" key={g.label}>
                <div className="rem-label">{g.label}</div>
                {g.list.map((r) => {
                  const overdue = isOverdue(r);
                  return (
                    <div className={`rem-row${r.done ? " done" : ""}`} key={r.id}>
                      <button
                        className={`check${r.done ? " done" : ""}`}
                        onClick={() => onToggle(r)}
                        aria-label={
                          r.done
                            ? tr({ de: "Als offen markieren", en: "Mark as open", tr: "Açık olarak işaretle" })
                            : tr({ de: "Als erledigt markieren", en: "Mark as done", tr: "Tamamlandı olarak işaretle" })
                        }
                        aria-pressed={r.done}
                      >
                        <IconCheck width={13} height={13} />
                      </button>
                      <div className="rem-text">
                        <div className="rem-what">{r.text}</div>
                        <div className={`rem-meta${overdue ? " overdue" : ""}`}>{meta(r, tk)}</div>
                      </div>
                      <div className="rem-menu">
                        <button
                          className="icon-btn icon-btn-sm rem-dots"
                          aria-label={tr({ de: `Optionen für „${r.text}“`, en: `Options for “${r.text}”`, tr: `“${r.text}” seçenekleri` })}
                          aria-expanded={menuFor === r.id}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMenuFor((cur) => (cur === r.id ? null : r.id));
                          }}
                        >
                          <IconDots width={18} height={18} />
                        </button>
                        {menuFor === r.id && (
                          <div
                            className="rem-pop"
                            onPointerDown={(e) => e.stopPropagation()}
                          >
                            <button
                              onClick={() => {
                                setMenuFor(null);
                                onDelete(r);
                              }}
                            >
                              {tr({ de: "Löschen", en: "Delete", tr: "Sil" })}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ),
        )
      )}
    </div>
  );
}
