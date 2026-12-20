import type { ResearchCard as ResearchCardData } from "../../../shared/types";
import { Bot } from "../Bot";
import { tr } from "../i18n";
import { GlyphChevronRight } from "./glyphs";
import { hostOf, safeHref } from "./util";

export function ResearchCardView({ card, compact }: { card: ResearchCardData; compact: boolean }) {
  const n = card.sources.length;
  const shown = compact ? card.sources.slice(0, 3) : card.sources;

  return (
    <div className="cardview cv-research">
      <div className={`card card-research${compact ? " compact" : ""}`}>
        <div className="card-eyebrow cv-eyebrow-suembuel">
          <Bot name="suembuel" size={18} small />
          {tr({ de: "Sümbül · Quellen", en: "Sümbül · Sources", tr: "Sümbül · Kaynaklar" })}
        </div>
        <div className="card-title rs-title">{card.query}</div>
        <div className="card-meta">
          {n === 1
            ? tr({ de: "1 Quelle", en: "1 source", tr: "1 kaynak" })
            : tr({ de: `${n} Quellen`, en: `${n} sources`, tr: `${n} kaynak` })}
        </div>
        {n === 0 && (
          <div className="cv-empty">
            {tr({ de: "Keine Quellen gefunden.", en: "No sources found.", tr: "Kaynak bulunamadı." })}
          </div>
        )}
        <ol className="rs-list">
          {shown.map((s, i) => {
            const href = safeHref(s.url);
            const inner = (
              <>
                <span className="rs-num">{i + 1}</span>
                <span className="rs-body">
                  <span className="rs-t">{s.title}</span>
                  <span className="rs-host">{hostOf(s.url)}</span>
                  {!compact && s.snippet && <span className="rs-snip">{s.snippet}</span>}
                </span>
                {href && <GlyphChevronRight className="rs-go" width={15} height={15} />}
              </>
            );
            return (
              <li key={`${s.url}-${i}`}>
                {href ? (
                  <a className="rs-row" href={href} target="_blank" rel="noopener noreferrer">
                    {inner}
                  </a>
                ) : (
                  <div className="rs-row">{inner}</div>
                )}
              </li>
            );
          })}
        </ol>
        {compact && n > shown.length && (
          <div className="rs-more">
            {tr({ de: `+ ${n - shown.length} weitere`, en: `+ ${n - shown.length} more`, tr: `+ ${n - shown.length} tane daha` })}
          </div>
        )}
      </div>
    </div>
  );
}
