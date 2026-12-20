import type { ReactNode } from "react";
import "./install.css";
import { LiveBot } from "../bot-life/LiveBot";
import { tr } from "../i18n";

// Step glyphs, drawn in the guide's primary colour like the design.
// Safari's page-menu icon at the left of the address bar (iOS 26+ compact layout).
function PageMenuGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
      <rect x="3.5" y="4" width="6" height="5" rx="1.2" fill="currentColor" stroke="none" />
      <path d="M12.5 6.5h8M3.5 12.5h17M3.5 18h11" />
    </svg>
  );
}

function ShareGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.5v10" />
      <path d="M8.5 6.5 12 3l3.5 3.5" />
      <path d="M5.5 10.5v8a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-8" />
    </svg>
  );
}

function AddHomeGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4.5" y="4.5" width="15" height="15" rx="3.4" />
      <path d="M12 8.5v7M8.5 12h7" />
    </svg>
  );
}

function AppIconGlyph() {
  return (
    <svg viewBox="0 0 180 180" aria-hidden="true">
      <use href="#app-icon" />
    </svg>
  );
}

/** The four Safari steps. Each is [prefix, bold term, middle, bold term, suffix]
 *  fragments so the <b> emphasis survives translation (word order differs per language). */
function installSteps(): { icon: ReactNode; parts: [string, string, string, string, string] }[] {
  return [
    {
      icon: <PageMenuGlyph />,
      parts: [
        tr({ de: "Tippe unten in der Adresszeile auf das ", en: "Tap the ", tr: "En alttaki adres çubuğunda " }),
        tr({ de: "Symbol links", en: "icon on the left", tr: "soldaki simgeye" }),
        tr({ de: " – oder auf ", en: " in the address bar at the bottom – or ", tr: " dokun – ya da görüyorsan " }),
        "⋯",
        tr({ de: ", falls du es siehst", en: " if you see it", tr: "'e dokun." }),
      ],
    },
    {
      icon: <ShareGlyph />,
      parts: [
        tr({ de: "Tippe auf ", en: "Tap ", tr: "" }),
        tr({ de: "Teilen", en: "Share", tr: "Paylaş" }),
        tr({ de: "", en: "", tr: "'a dokun." }),
        "",
        "",
      ],
    },
    {
      icon: <AddHomeGlyph />,
      parts: [
        tr({ de: "Scrolle nach unten und tippe auf ", en: "Scroll down and tap ", tr: "Aşağı kaydır ve " }),
        tr({ de: "„Zum Home-Bildschirm“", en: "“Add to Home Screen”", tr: "“Ana Ekrana Ekle”" }),
        tr({ de: "", en: "", tr: "'ye dokun." }),
        "",
        "",
      ],
    },
    {
      icon: <AppIconGlyph />,
      parts: [
        tr({ de: "Lass ", en: "Keep ", tr: "" }),
        tr({ de: "„Als Web-App öffnen“", en: "“Open as Web App”", tr: "“Web Uygulaması Olarak Aç”" }),
        tr({ de: " an und tippe oben rechts auf ", en: " on and tap ", tr: " açık kalsın ve sağ üstteki " }),
        tr({ de: "„Hinzufügen“", en: "“Add”", tr: "“Ekle”" }),
        tr({ de: "", en: "at the top right", tr: "'ye dokun." }),
      ],
    },
  ];
}

function StepText({ parts }: { parts: [string, string, string, string, string] }) {
  const [p1, b1, mid, b2, s] = parts;
  return (
    <>
      {p1}
      <b>{b1}</b>
      {mid}
      {b2 && <b>{b2}</b>}
      {s}
    </>
  );
}

export function InstallGuide({ onSkip }: { onSkip: () => void }) {
  const steps = installSteps();
  return (
    <div className="install">
      <button type="button" className="install-skip" onClick={onSkip}>
        {tr({ de: "Im Browser weiter", en: "Continue in browser", tr: "Tarayıcıda devam et" })}
      </button>

      <div className="install-inner">
        <div className="install-hero">
          <svg className="install-aicon" viewBox="0 0 180 180" aria-hidden="true">
            <use href="#app-icon" />
          </svg>
          <h1 className="install-title display">{tr({ de: "Yaren installieren", en: "Install Yaren", tr: "Yaren’i yükle" })}</h1>
          <p className="install-sub">
            {tr({ de: "Auf deinen Home-Bildschirm.", en: "To your Home Screen.", tr: "Ana ekranına." })}
            <br />
            {tr({ de: "Kein App Store nötig.", en: "No App Store needed.", tr: "App Store gerekmez." })}
          </p>
          <div className="install-cast" aria-hidden="true">
            <LiveBot name="lale" size={44} face="idle" interactive />
            <LiveBot name="reyhan" size={48} face="idle" interactive />
            <span className="install-halo">
              <LiveBot name="nar" size={66} face="idle" interactive />
            </span>
            <LiveBot name="papatya" size={48} face="idle" interactive />
            <LiveBot name="suembuel" size={44} face="idle" interactive />
          </div>
        </div>

        <ol className="install-steps">
          {steps.map((step, i) => (
            <li className="install-step" key={i}>
              <span className="install-num" aria-hidden="true">
                {i + 1}
              </span>
              <span className="install-sic">{step.icon}</span>
              <span className="install-tx">
                <StepText parts={step.parts} />
              </span>
            </li>
          ))}
        </ol>

        <p className="install-alt">
          {tr({ de: "Ältere iPhones: Teilen-Symbol in der Mitte unten", en: "Older iPhones: Share icon at the bottom center", tr: "Eski iPhone’lar: paylaş simgesi en altta ortada" })}
        </p>

        <div className="install-hint">
          <span className="install-hint-tx">
            {tr({ de: "Das Menü ist ", en: "The menu is at the ", tr: "Menü " })}
            <b>{tr({ de: "unten", en: "bottom", tr: "altta" })}</b>
          </span>
          <svg className="install-hint-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 4v15" />
            <path d="M6 13l6 6 6-6" />
          </svg>
        </div>
      </div>
    </div>
  );
}
