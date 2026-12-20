import { useEffect, useRef } from "react";
import { Bot, type BotName } from "../Bot";
import { startLiveBot, type LiveBotHandle } from "./engine";
import type { BotFace as LifeBotFace } from "./life";
import "./bot-life.css";

/**
 * What a bot's face is doing. The page picks the face; the bot's own life
 * (springs, blinks, glances) decides how it moves into and through it.
 * Mapping from run steps: gedanke/befehl → thinking, suche → searching,
 * lesen → reading, karte → found, finished run → done, error → error.
 */
export type BotFace = LifeBotFace;

export interface LiveBotProps {
  name: BotName;
  size?: number;
  face?: BotFace;
  /** Taps squish it, and four quick taps make it dizzy. Off where the bot sits inside a link or button. */
  interactive?: boolean;
  /** Eyes follow the pointer when it is near. Default true. */
  follow?: boolean;
  className?: string;
  /** Spoken label; omitted → aria-hidden. */
  label?: string;
}

const ART: Record<BotName, { body: string; eyeX: number; eyeY: number; eyeScale: number }> = {
  lale: { body: "a-lale", eyeX: 32, eyeY: 37, eyeScale: 1 },
  nar: { body: "a-nar", eyeX: 28.5, eyeY: 31, eyeScale: 1 },
  reyhan: { body: "a-rey", eyeX: 38.5, eyeY: 36, eyeScale: 0.9 },
  papatya: { body: "a-pap", eyeX: 32, eyeY: 32.8, eyeScale: 0.78 },
  suembuel: { body: "a-sue", eyeX: 32, eyeY: 37, eyeScale: 1 },
};

function SmallLiveBot({ name, size, className, label }: Pick<LiveBotProps, "name" | "size" | "className" | "label">) {
  return (
    <span
      className={`live-bot-small${className ? ` ${className}` : ""}`}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <Bot name={name} size={size} small />
    </span>
  );
}

function LargeLiveBot({
  name,
  size = 56,
  face = "idle",
  interactive = false,
  follow = true,
  className = "",
  label,
}: LiveBotProps) {
  const rootRef = useRef<SVGSVGElement | null>(null);
  const bodyRef = useRef<SVGGElement | null>(null);
  const eyeMoveRef = useRef<SVGGElement | null>(null);
  const eyeBlinkRef = useRef<SVGGElement | null>(null);
  const thinkingARef = useRef<SVGCircleElement | null>(null);
  const thinkingBRef = useRef<SVGCircleElement | null>(null);
  const sparkleRef = useRef<SVGGElement | null>(null);
  const waitingRef = useRef<SVGGElement | null>(null);
  const sweatRef = useRef<SVGGElement | null>(null);
  const dizzyRef = useRef<SVGGElement | null>(null);
  const dizzyARef = useRef<SVGCircleElement | null>(null);
  const dizzyBRef = useRef<SVGCircleElement | null>(null);
  const dizzyCRef = useRef<SVGCircleElement | null>(null);
  const handleRef = useRef<LiveBotHandle | null>(null);
  const art = ART[name];
  const initialOptions = useRef({ face, follow, interactive, eye: { x: art.eyeX, y: art.eyeY, scale: art.eyeScale } });

  useEffect(() => {
    const handle = startLiveBot(
      {
        root: rootRef.current!,
        body: bodyRef.current!,
        eyeMove: eyeMoveRef.current!,
        eyeBlink: eyeBlinkRef.current!,
        thinkingA: thinkingARef.current!,
        thinkingB: thinkingBRef.current!,
        sparkle: sparkleRef.current!,
        waiting: waitingRef.current!,
        sweat: sweatRef.current!,
        dizzy: dizzyRef.current!,
        dizzyA: dizzyARef.current!,
        dizzyB: dizzyBRef.current!,
        dizzyC: dizzyCRef.current!,
      },
      initialOptions.current,
    );
    handleRef.current = handle;
    return () => {
      handle.stop();
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, []);

  useEffect(() => {
    handleRef.current?.set({ face, follow, interactive, eye: { x: art.eyeX, y: art.eyeY, scale: art.eyeScale } });
  }, [face, follow, interactive, art]);

  const labelled = Boolean(label);
  const interactiveClass = interactive ? " live-bot-interactive" : "";
  const eyeTransform = `translate(0 -1) scale(${art.eyeScale} ${art.eyeScale}) translate(0 1)`;

  return (
    <svg
      ref={rootRef}
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={`live-bot${interactiveClass}${className ? ` ${className}` : ""}`}
      role={labelled ? "img" : undefined}
      aria-label={labelled ? label : undefined}
      aria-hidden={labelled ? undefined : true}
    >
      <g ref={bodyRef}>
        <g filter={size >= 44 ? "url(#tx)" : undefined}>
          <use href={`#${art.body}`} />
        </g>
      </g>
      <g ref={eyeMoveRef} transform={`translate(${art.eyeX} ${art.eyeY})`}>
        <g ref={eyeBlinkRef} transform={eyeTransform}>
          <use href="#eyeB" />
        </g>
      </g>
      <g className="live-bot-marks" pointerEvents="none">
        <circle ref={thinkingARef} cx="51.5" cy="16" r="1.05" fill="currentColor" opacity="0" />
        <circle ref={thinkingBRef} cx="54.5" cy="12" r="0.78" fill="currentColor" opacity="0" />
        <g ref={sparkleRef} opacity="0" transform="translate(53.5 9)">
          <path d="M0 -3.1 L0.8 -0.8 L3.1 0 L0.8 0.8 L0 3.1 L-0.8 0.8 L-3.1 0 L-0.8 -0.8 Z" fill="currentColor" />
        </g>
        <g ref={waitingRef} opacity="0" transform="translate(52.5 11)">
          <path d="M0 0 L4 0 L0 4 L4 4" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
        </g>
        <g ref={sweatRef} opacity="0" transform="translate(48.5 21)">
          <path d="M0 -2.7 C1.8 -0.7 2.4 0.6 2.4 1.8 C2.4 3.1 1.3 4 0 4 C-1.3 4 -2.4 3.1 -2.4 1.8 C-2.4 0.6 -1.8 -0.7 0 -2.7 Z" fill="currentColor" />
        </g>
        <g ref={dizzyRef} opacity="0">
          <circle ref={dizzyARef} cx="0" cy="0" r="1.05" fill="currentColor" transform="translate(39 7)" />
          <circle ref={dizzyBRef} cx="0" cy="0" r="1.05" fill="currentColor" transform="translate(28.5 8.3)" />
          <circle ref={dizzyCRef} cx="0" cy="0" r="0.8" fill="currentColor" transform="translate(28.5 5.7)" />
        </g>
      </g>
    </svg>
  );
}

export function LiveBot(props: LiveBotProps) {
  if ((props.size ?? 56) < 36) return <SmallLiveBot {...props} />;
  return <LargeLiveBot {...props} />;
}
