import type { RunStep } from "../../shared/types";
import type { BotFace } from "./bot-life/LiveBot";

export const DONE_FACE_MS = 2500;

export type RunFaceState =
  | { phase: "idle" }
  | { phase: "running"; steps: RunStep[] }
  | { phase: "done"; steps: RunStep[]; finishedAt: number }
  | { phase: "error" };

export type RunOutcome = Extract<RunFaceState, { phase: "done" | "error" }>;

function faceOfStepKind(kind: RunStep["kind"]): BotFace {
  switch (kind) {
    case "suche":
      return "searching";
    case "lesen":
      return "reading";
    case "karte":
      return "found";
    case "gedanke":
    case "befehl":
      return "thinking";
  }
}

export function faceOfRun(run: RunFaceState, now = Date.now()): BotFace {
  if (run.phase === "error") return "error";
  if (run.phase === "idle") return "idle";
  if (run.steps.some((step) => step.status === "error")) return "error";
  if (run.phase === "done") return now - run.finishedAt < DONE_FACE_MS ? "done" : "idle";
  const current = [...run.steps].reverse().find((step) => step.status === "running");
  return current ? faceOfStepKind(current.kind) : "thinking";
}
