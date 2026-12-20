import { describe, expect, it } from "vitest";
import type { RunStep, StepKind } from "../../shared/types";
import { DONE_FACE_MS, faceOfRun } from "./bot-face";

function step(kind: StepKind, status: RunStep["status"] = "running"): RunStep {
  return {
    kind,
    label: kind,
    detail: "",
    startedAt: "2026-11-29T10:00:00+01:00",
    ms: status === "running" ? null : 100,
    status,
  };
}

describe("faceOfRun", () => {
  it.each([
    ["gedanke", "thinking"],
    ["befehl", "thinking"],
    ["suche", "searching"],
    ["lesen", "reading"],
    ["karte", "found"],
  ] as const)("maps a running %s step to %s", (kind, face) => {
    expect(faceOfRun({ phase: "running", steps: [step(kind)] })).toBe(face);
  });

  it("thinks while a run has no step yet", () => {
    expect(faceOfRun({ phase: "running", steps: [] })).toBe("thinking");
  });

  it("uses the latest in-flight step", () => {
    expect(faceOfRun({ phase: "running", steps: [step("suche", "done"), step("lesen")] })).toBe("reading");
  });

  it("shows an error when any step failed", () => {
    expect(faceOfRun({ phase: "running", steps: [step("suche", "error"), step("lesen")] })).toBe("error");
    expect(faceOfRun({ phase: "error" })).toBe("error");
  });

  it("keeps the error face when a finished run contains a failed step", () => {
    expect(faceOfRun({ phase: "done", steps: [step("suche", "error")], finishedAt: 10_000 }, 10_100)).toBe("error");
  });

  it("keeps done for 2.5 seconds after the run finishes", () => {
    const finishedAt = 10_000;
    expect(faceOfRun({ phase: "done", steps: [], finishedAt }, finishedAt)).toBe("done");
    expect(faceOfRun({ phase: "done", steps: [], finishedAt }, finishedAt + DONE_FACE_MS - 1)).toBe("done");
    expect(faceOfRun({ phase: "done", steps: [], finishedAt }, finishedAt + DONE_FACE_MS)).toBe("idle");
  });

  it("is idle without a run", () => {
    expect(faceOfRun({ phase: "idle" })).toBe("idle");
  });
});
