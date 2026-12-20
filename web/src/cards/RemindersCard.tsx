import { useEffect, useState } from "react";
import type { Reminder, RemindersCard as RemindersCardData } from "../../../shared/types";
import { api } from "../api";
import { Bot } from "../Bot";
import { tr } from "../i18n";
import { getMe } from "../me-store";
import { updateReminderInCache } from "../queries";
import { useCardActions } from "./context";
import { GlyphCheck, GlyphWrench } from "./glyphs";
import { dueFromLabel, whenLabel } from "./util";

type Group = RemindersCardData["groups"][number];

const isOverdue = (r: Reminder) => !r.done && Date.parse(r.dueAt) < Date.now();

function summaryOf(groups: Group[]): string {
  const all = groups.flatMap((g) => g.reminders);
  const over = all.filter(isOverdue).length;
  const done = all.filter((r) => r.done).length;
  const n = all.length;
  const parts = [
    n === 1
      ? tr({ de: "1 Erinnerung", en: "1 reminder", tr: "1 hatırlatma" })
      : tr({ de: `${n} Erinnerungen`, en: `${n} reminders`, tr: `${n} hatırlatma` }),
  ];
  if (over > 0) parts.push(tr({ de: `${over} überfällig`, en: `${over} overdue`, tr: `${over} gecikmiş` }));
  if (done > 0) parts.push(tr({ de: `${done} erledigt`, en: `${done} done`, tr: `${done} tamam` }));
  return parts.join(" · ");
}

/** "7 Erinnerungen · 2 überfällig · 1 erledigt": the overdue part is red and bold. */
function Summary({ text }: { text: string }) {
  const parts = text.split(" · ");
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && " · "}
          {/überfällig|overdue|gecik/i.test(p) ? <span className="rc-over">{p}</span> : p}
        </span>
      ))}
    </>
  );
}

export function RemindersCardView({ card, compact }: { card: RemindersCardData; compact: boolean }) {
  const actions = useCardActions();
  const [groups, setGroups] = useState<Group[]>(card.groups);
  const [touched, setTouched] = useState(false);
  const [undone, setUndone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setGroups(card.groups);
    setTouched(false);
    setUndone(false);
  }, [card]);

  const byId = new Map(groups.flatMap((g) => g.reminders).map((r) => [r.id, r]));
  const changed = undone ? [] : card.changed.filter((c) => byId.has(c.id));
  const changedIds = new Set(changed.map((c) => c.id));

  function replace(r: Reminder) {
    setGroups((gs) => gs.map((g) => ({ ...g, reminders: g.reminders.map((x) => (x.id === r.id ? r : x)) })));
  }

  async function toggle(r: Reminder) {
    setError(null);
    setTouched(true);
    replace({ ...r, done: !r.done });
    try {
      const updated = await api.updateReminder(r.id, { done: !r.done });
      const signedIn = getMe();
      if (signedIn) updateReminderInCache(signedIn.id, updated);
      replace(updated);
    } catch (e) {
      replace(r);
      setError(e instanceof Error ? e.message : tr({ de: "Das hat nicht geklappt.", en: "That didn't work.", tr: "Olmadı." }));
    }
  }

  async function undo() {
    setBusy(true);
    setError(null);
    let failed = 0;
    for (const c of card.changed) {
      const due = dueFromLabel(c.from);
      if (!due) {
        failed++;
        continue;
      }
      try {
        const updated = await api.updateReminder(c.id, { dueAt: due });
        const signedIn = getMe();
        if (signedIn) updateReminderInCache(signedIn.id, updated);
        replace(updated);
      } catch {
        failed++;
      }
    }
    setBusy(false);
    setTouched(true);
    if (failed < card.changed.length) setUndone(true);
    if (failed > 0) {
      setError(
        tr({
          de: "Nicht alles ließ sich zurücksetzen.",
          en: "Not everything could be reverted.",
          tr: "Her şey geri alınamadı.",
        }),
      );
    }
  }

  const limit = compact ? 3 : 5;
  const visibleGroups = groups
    .map((g) => ({ ...g, reminders: g.reminders.filter((r) => !changedIds.has(r.id)) }))
    .filter((g) => g.reminders.length > 0);
  const total = visibleGroups.reduce((n, g) => n + g.reminders.length, 0);
  let room = expanded ? Infinity : limit;
  const shown = visibleGroups
    .map((g) => {
      const rows = g.reminders.slice(0, Math.max(0, room));
      room -= rows.length;
      return { label: g.label, rows };
    })
    .filter((g) => g.rows.length > 0);
  const hidden = total - shown.reduce((n, g) => n + g.rows.length, 0);
  const summary = touched ? summaryOf(groups) : card.summary;

  return (
    <div className="cardview cv-rem">
      <div className={`card card-reminders${compact ? " compact" : ""}`}>
        <div className="card-eyebrow cv-eyebrow-papatya">
          <Bot name="papatya" size={15} small />
          {tr({ de: "Erinnerungen", en: "Reminders", tr: "Hatırlatmalar" })}
        </div>
        <div className="card-title">{card.title}</div>
        <div className="card-meta">
          <Summary text={summary} />
        </div>

        {changed.map((c, i) => (
          <div className="card-row rc-changed" key={c.id} style={i === 0 ? { marginTop: 6 } : undefined}>
            <span className="rc-chg-ic">
              <GlyphWrench width={16} height={16} />
            </span>
            <div className="rc-chg-txt">
              <div className="rc-chg-what">{byId.get(c.id)?.text}</div>
              <div className="rc-chg-when">
                <s>{c.from}</s>
                {" → "}
                <b>{c.to}</b>
              </div>
            </div>
            <span className="tag tag-quiet">{tr({ de: "Geändert", en: "Changed", tr: "Değişti" })}</span>
          </div>
        ))}

        {shown.map((g) => (
          <div className="rc-group" key={g.label}>
            <div className="caps rc-label">{g.label}</div>
            {g.rows.map((r) => {
              const over = isOverdue(r);
              return (
                <div className="rc-row" key={r.id}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={r.done}
                    aria-label={r.text}
                    className={`rc-check${r.done ? " done" : ""}`}
                    onClick={() => void toggle(r)}
                  >
                    <GlyphCheck width={13} height={13} strokeWidth={2.6} />
                  </button>
                  <span className={`rc-text${r.done ? " done" : ""}`}>{r.text}</span>
                  <span className={`rc-meta${over ? " over" : ""}`}>
                    {r.done
                      ? tr({ de: "erledigt", en: "done", tr: "tamam" })
                      : over
                        ? `${tr({ de: "überfällig", en: "overdue", tr: "gecikmiş" })} · ${whenLabel(r.dueAt)}`
                        : whenLabel(r.dueAt)}
                  </span>
                </div>
              );
            })}
          </div>
        ))}

        {hidden > 0 && (
          <button type="button" className="rc-more" onClick={() => setExpanded(true)}>
            {tr({ de: `${hidden} weitere anzeigen`, en: `Show ${hidden} more`, tr: `${hidden} tane daha göster` })}
            <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}

        {error && (
          <div className="cv-error" role="alert">
            {error}
          </div>
        )}

        {(card.changed.length > 0 || (actions && !compact)) && (
          <div className="card-actions">
            {card.changed.length > 0 &&
              (undone ? (
                <span className="rc-undone">{tr({ de: "Rückgängig gemacht", en: "Reverted", tr: "Geri alındı" })}</span>
              ) : (
                <button type="button" className="btn btn-soft btn-sm" onClick={() => void undo()} disabled={busy}>
                  {tr({ de: "Rückgängig", en: "Undo", tr: "Geri al" })}
                </button>
              ))}
            {actions && !compact && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => actions.openReminders()}>
                {tr({ de: "In Erinnerungen öffnen", en: "Open in Reminders", tr: "Hatırlatmalarda aç" })}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
