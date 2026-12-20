import { useEffect, useState } from "react";
import type { Locale } from "../../shared/types";
import { useSpeech, type SpeechProblem } from "./capture/speech";
import { speechLang } from "./capture/text";
import { tr } from "./i18n";
import { IconMic } from "./icons";

/** Dictation in the signed-in person's language. The recogniser itself lives in capture/speech.ts. */
export function useDictation(opts: {
  locale: Locale;
  onText: (full: string) => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const speech = useSpeech({
    lang: speechLang(opts.locale),
    onText: opts.onText,
    onProblem: (p) => {
      const msg = dictationProblemMessage(p);
      if (msg) setProblem(msg);
      else if (p === "none") setProblem(null);
    },
  });
  return {
    ...speech,
    problem,
    clearProblem: () => setProblem(null),
    start: (base: string) => {
      setProblem(null);
      speech.start(base);
    },
  };
}

export function dictationProblemMessage(p: SpeechProblem): string | null {
  switch (p) {
    case "denied":
      return tr({
        de: "Mikrofon nicht erlaubt.",
        en: "Microphone not allowed.",
        tr: "Mikrofona izin yok.",
      });
    case "network":
      return tr({
        de: "Zum Zuhören brauche ich Internet.",
        en: "I need internet to listen.",
        tr: "Dinlemek için internet gerekiyor.",
      });
    case "capture":
      return tr({
        de: "Ich finde kein Mikrofon.",
        en: "I cannot find a microphone.",
        tr: "Mikrofon bulunamadı.",
      });
    case "none":
      return null;
    case "other":
      return tr({
        de: "Zuhören hat nicht geklappt.",
        en: "Listening did not work.",
        tr: "Dinleme çalışmadı.",
      });
  }
}

/** Dictation state above the composer, with a stop action that does not rely on the mic glyph alone. */
export function ListeningBar({
  listening,
  onStop,
  problem = null,
  onDismiss,
}: {
  listening: boolean;
  onStop: () => void;
  problem?: string | null;
  onDismiss?: () => void;
}) {
  if (!listening && !problem) return null;
  if (!listening && problem) {
    return (
      <div className="listen-bar" role="status">
        <span>{problem}</span>
        {onDismiss && (
          <button className="btn btn-soft" onClick={onDismiss}>
            OK
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="listen-bar" role="status">
      <span className="listen-dot" aria-hidden="true" />
      <span>{tr({ de: "Ich höre zu …", en: "Listening …", tr: "Dinliyorum …" })}</span>
      <button className="btn btn-soft" onClick={onStop}>
        {tr({ de: "Fertig", en: "Done", tr: "Bitti" })}
      </button>
    </div>
  );
}

/** Mic button for chat composers. Unsupported platforms get no button at all.
 *  The ring pulse is driven by state + CSS transitions (no looping keyframe). */
export function DictationButton({
  supported,
  listening,
  onClick,
  className = "",
}: {
  supported: boolean;
  listening: boolean;
  onClick: () => void;
  className?: string;
}) {
  const [pulse, setPulse] = useState(false);

  useEffect(() => {
    if (!listening) {
      setPulse(false);
      return;
    }
    setPulse(true);
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = window.setInterval(() => setPulse((v) => !v), 900);
    return () => window.clearInterval(t);
  }, [listening]);

  if (!supported) return null;
  return (
    <button
      type="button"
      className={`dictation-btn${listening ? " listening" : ""}${pulse ? " pulse" : ""}${className ? ` ${className}` : ""}`}
      aria-label={
        listening
          ? tr({ de: "Diktat stoppen", en: "Stop dictation", tr: "Dikteyi durdur" })
          : tr({ de: "Diktieren", en: "Dictate", tr: "Dikte et" })
      }
      aria-pressed={listening}
      onClick={onClick}
    >
      <IconMic width={18} height={18} />
    </button>
  );
}
