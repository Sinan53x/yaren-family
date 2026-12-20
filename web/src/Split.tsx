import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { BotId, Person } from "../../shared/types";
import { botById } from "../../shared/bots";
import { Chat } from "./Chat";
import { Nar } from "./Nar";
import { navigate } from "./router";

function Pane({ me, botId, onClose }: { me: Person; botId: BotId; onClose: () => void }) {
  const bot = botById(botId);
  if (!bot || bot.status !== "live") return null;
  if (bot.kind === "diary") {
    return (
      <section className="pane">
        <Nar me={me} embedded onClose={onClose} />
      </section>
    );
  }
  return (
    <section className="pane">
      <Chat me={me} botId={botId} embedded onClose={onClose} />
    </section>
  );
}

/** /split?l=<bot>&r=<bot>: two panes with a draggable divider (web-split-nar-reyhan).
 *  Each pane hosts <Chat> or <Nar>; closing a pane returns to the other bot's page. */
export function Split({ me, left, right }: { me: Person; left: BotId; right: BotId }) {
  const [pct, setPct] = useState(50);
  const drag = useRef(false);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    drag.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  }, []);

  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const rect = e.currentTarget.parentElement!.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    setPct(Math.min(70, Math.max(30, x)));
  }, []);

  const onPointerUp = useCallback(() => {
    drag.current = false;
  }, []);

  const closeTo = (keep: BotId) => {
    const bot = botById(keep);
    if (bot?.kind === "diary") navigate("/nar");
    else if (bot) navigate(`/bot/${bot.id}`);
    else navigate("/");
  };

  return (
    <div className="split">
      <div className="pane-wrap" style={{ flexBasis: `${pct}%` }}>
        <Pane me={me} botId={left} onClose={() => closeTo(right)} />
      </div>
      <div
        className="split-divider"
        role="separator"
        aria-orientation="vertical"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
      <div className="pane-wrap" style={{ flexBasis: `${100 - pct}%` }}>
        <Pane me={me} botId={right} onClose={() => closeTo(left)} />
      </div>
    </div>
  );
}
