import { useState } from "react";
import type { BotName } from "../Bot";
import { LiveBot, type BotFace } from "./LiveBot";
import "./bot-life-demo.css";

const BOTS: Array<{ id: BotName; label: string }> = [
  { id: "lale", label: "Lale" },
  { id: "nar", label: "Nar" },
  { id: "reyhan", label: "Reyhan" },
  { id: "papatya", label: "Papatya" },
  { id: "suembuel", label: "Sümbül" },
];

const FACES: Array<{ id: BotFace; label: string }> = [
  { id: "idle", label: "Ruhig" },
  { id: "thinking", label: "Denkt" },
  { id: "searching", label: "Sucht" },
  { id: "reading", label: "Liest" },
  { id: "found", label: "Gefunden" },
  { id: "done", label: "Fertig" },
  { id: "waiting", label: "Wartet" },
  { id: "error", label: "Problem" },
];

export function BotLifeDemo() {
  const [face, setFace] = useState<BotFace>("idle");
  return (
    <main className="bot-life-demo">
      <header>
        <p className="caps">Yaren</p>
        <h1 className="display">Deine Helfer leben</h1>
        <p>Tippe einen Helfer an. Vier schnelle Taps machen ihn schwindelig, und die Nachbarn schauen rüber.</p>
      </header>
      <section className="bot-life-demo-row" aria-label="Alle fünf Helfer">
        {BOTS.map((bot) => (
          <div className="bot-life-demo-bot" key={bot.id}>
            <LiveBot name={bot.id} size={96} face={face} interactive label={bot.label} />
            <span>{bot.label}</span>
          </div>
        ))}
      </section>
      <section className="bot-life-demo-faces" aria-label="Gesicht für alle Helfer wählen">
        {FACES.map((next) => (
          <button
            type="button"
            key={next.id}
            className={`btn btn-sm ${next.id === face ? "btn-primary" : "btn-soft"}`}
            aria-pressed={next.id === face}
            onClick={() => setFace(next.id)}
          >
            {next.label}
          </button>
        ))}
      </section>
    </main>
  );
}
