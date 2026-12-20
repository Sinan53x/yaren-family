import type { ReactNode } from "react";
import { navigate } from "../router";
import { tr } from "../i18n";
import { ChevronLeftGlyph } from "./glyphs";

/** Title block shared by the W2 pages: iOS-style back + large title on phones, plain heading on desktop. */
export function PageHead({
  title,
  subtitle,
  backLabel,
  onBack,
  right,
}: {
  title: string;
  subtitle?: string;
  backLabel?: string;
  onBack?: () => void;
  right?: ReactNode;
}) {
  return (
    <header className="pg-head">
      <div className="pg-nav">
        <button type="button" className="pg-back" onClick={onBack ?? (() => navigate("/"))}>
          <ChevronLeftGlyph width={22} height={22} />
          {backLabel ?? tr({ de: "Home", en: "Home", tr: "Ana sayfa" })}
        </button>
        {right && <span className="pg-nav-right">{right}</span>}
      </div>
      <h1 className="pg-title display">{title}</h1>
      {subtitle && <p className="pg-sub">{subtitle}</p>}
    </header>
  );
}
