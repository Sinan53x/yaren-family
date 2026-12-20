import { useEffect, useRef, useState } from "react";
import { speechLang } from "./text";

/** Minimal shape of the (webkit-prefixed) Web Speech recogniser; lib.dom doesn't ship it everywhere. */
export interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export interface RecognitionEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}
export type RecognitionCtor = new () => Recognition;

function ctor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export type SpeechProblem = "denied" | "network" | "capture" | "none" | "other";

type SessionState = "listening" | "stopping" | "cancelled" | "error";

interface Session {
  rec: Recognition;
  lead: string;
  transcript: string;
  committed: string | null;
  state: SessionState;
}

export interface SpeechController {
  start(base: string): void;
  stop(): void;
  cancel(): void;
  destroy(): void;
}

function transcriptFromEvent(e: RecognitionEvent): string {
  let said = "";
  for (let i = 0; i < e.results.length; i++) {
    const part = e.results[i]?.[0]?.transcript ?? "";
    if (!part) continue;
    if (said && !/\s$/.test(said) && !/^\s/.test(part)) said += " ";
    said += part;
  }
  return said.trim();
}

function leadFor(base: string): string {
  return base && !/\s$/.test(base) ? `${base} ` : base;
}

function problemFor(error: string): SpeechProblem | null {
  if (error === "not-allowed" || error === "service-not-allowed") return "denied";
  if (error === "network") return "network";
  if (error === "audio-capture") return "capture";
  if (error === "no-speech") return "none";
  if (error === "aborted") return null;
  return "other";
}

/** One dictation controller, independent from React so iOS session timing is directly testable.
 *  A recognition object is never reused. A restart asked for while one is ending is queued for its onend. */
export function createSpeechController(opts: {
  recognitionCtor?: () => RecognitionCtor | null;
  lang?: () => string;
  onText: (full: string) => void;
  onProblem: (p: SpeechProblem) => void;
  onListeningChange?: (listening: boolean) => void;
}): SpeechController {
  const getCtor = opts.recognitionCtor ?? ctor;
  let active: Session | null = null;
  let queuedBase: string | null = null;
  let listening = false;

  function setListening(next: boolean) {
    if (listening === next) return;
    listening = next;
    opts.onListeningChange?.(next);
  }

  function emit(s: Session) {
    if (!s.transcript) return;
    opts.onText(s.lead + s.transcript);
  }

  function begin(base: string) {
    const C = getCtor();
    if (!C) return;
    let rec: Recognition;
    try {
      rec = new C();
    } catch {
      opts.onProblem("other");
      return;
    }
    const s: Session = {
      rec,
      lead: leadFor(base),
      transcript: "",
      committed: null,
      state: "listening",
    };
    active = s;
    rec.lang = opts.lang?.() ?? speechLang();
    rec.interimResults = true;
    rec.continuous = false;

    rec.onresult = (e) => {
      if (active !== s || s.state === "cancelled" || s.state === "error") return;
      const said = transcriptFromEvent(e);
      if (!said) return;
      if (s.state === "listening") {
        s.transcript = said;
        emit(s);
        return;
      }
      const floor = s.committed ?? "";
      if (said.length >= floor.length) {
        s.transcript = said;
        s.committed = said;
        emit(s);
        if (queuedBase !== null) queuedBase = s.lead + said;
      }
    };

    rec.onerror = (e) => {
      if (active !== s || s.state === "cancelled") return;
      const problem = problemFor(e.error);
      if (!problem) return;
      s.state = "error";
      s.committed = s.committed ?? s.transcript;
      setListening(false);
      opts.onProblem(problem);
    };

    rec.onend = () => {
      if (active !== s) return;
      if (s.state === "listening") {
        s.committed = s.transcript;
        emit(s);
      }
      active = null;
      setListening(false);
      if (queuedBase !== null) {
        const base = queuedBase;
        queuedBase = null;
        begin(base);
      }
    };

    try {
      rec.start();
      setListening(true);
    } catch {
      if (active === s) active = null;
      setListening(false);
      opts.onProblem("other");
    }
  }

  return {
    start(base) {
      if (!active) {
        begin(base);
        return;
      }
      if (active.state === "listening") return;
      queuedBase = base;
    },

    stop() {
      const s = active;
      if (!s || s.state !== "listening") return;
      s.state = "stopping";
      s.committed = s.transcript;
      setListening(false);
      emit(s);
      try {
        s.rec.stop();
      } catch {
        /* a recogniser that already ended still finishes through onend */
      }
    },

    cancel() {
      queuedBase = null;
      const s = active;
      if (!s) return;
      if (s.state === "cancelled") return;
      s.state = "cancelled";
      s.committed = s.committed ?? s.transcript;
      setListening(false);
      try {
        s.rec.stop();
      } catch {
        /* cancellation is already final for this controller */
      }
    },

    destroy() {
      queuedBase = null;
      const s = active;
      active = null;
      setListening(false);
      if (!s) return;
      s.state = "cancelled";
      try {
        s.rec.abort();
      } catch {
        /* teardown does not need the recogniser's cooperation */
      }
    },
  };
}

export function speechSupported(): boolean {
  return typeof window !== "undefined" && ctor() !== null;
}

/** Dictation into the composer. `onText` receives the whole draft (what was there + what's being said),
 *  interim words included, so the caller can just setText(). */
export function useSpeech(opts: {
  lang?: string;
  onText: (full: string) => void;
  onProblem: (p: SpeechProblem) => void;
}) {
  const [listening, setListening] = useState(false);
  const cb = useRef(opts);
  cb.current = opts;
  const [controller] = useState(() =>
    createSpeechController({
      lang: () => cb.current.lang ?? speechLang(),
      onText: (full) => cb.current.onText(full),
      onProblem: (p) => cb.current.onProblem(p),
      onListeningChange: setListening,
    })
  );

  useEffect(() => () => controller.destroy(), [controller]);

  return {
    supported: speechSupported(),
    listening,
    start: (base: string) => controller.start(base),
    stop: () => controller.stop(),
    cancel: () => controller.cancel(),
  };
}
