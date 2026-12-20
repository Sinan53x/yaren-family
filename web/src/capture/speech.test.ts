import { describe, expect, it } from "vitest";
import {
  createSpeechController,
  type Recognition,
  type RecognitionEvent,
  type SpeechProblem,
} from "./speech";

class FakeRecognition implements Recognition {
  static instances: FakeRecognition[] = [];

  lang = "";
  interimResults = false;
  continuous = true;
  onresult: ((e: RecognitionEvent) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  startCalls = 0;
  stopCalls = 0;
  abortCalls = 0;

  constructor() {
    FakeRecognition.instances.push(this);
  }

  start() {
    this.startCalls++;
  }

  stop() {
    this.stopCalls++;
  }

  abort() {
    this.abortCalls++;
  }

  result(parts: string[]) {
    this.onresult?.({ results: parts.map((transcript) => [{ transcript }]) });
  }

  error(error: string) {
    this.onerror?.({ error });
  }

  end() {
    this.onend?.();
  }
}

function harness() {
  FakeRecognition.instances = [];
  const texts: string[] = [];
  const problems: SpeechProblem[] = [];
  const listening: boolean[] = [];
  const controller = createSpeechController({
    recognitionCtor: () => FakeRecognition,
    lang: () => "de-DE",
    onText: (t) => texts.push(t),
    onProblem: (p) => problems.push(p),
    onListeningChange: (v) => listening.push(v),
  });
  return { controller, texts, problems, listening, instances: FakeRecognition.instances };
}

function last(texts: string[]): string | undefined {
  return texts.at(-1);
}

describe("speech controller iOS session semantics", () => {
  it("rebuilds cumulative results instead of appending them", () => {
    const h = harness();
    h.controller.start("Hallo");
    const rec = h.instances[0]!;

    rec.result(["Test"]);
    rec.result(["Test", "Test Test"]);

    expect(last(h.texts)).toBe("Hallo Test Test Test");
    expect(h.texts).toEqual(["Hallo Test", "Hallo Test Test Test"]);
    expect(rec.continuous).toBe(false);
    expect(rec.interimResults).toBe(true);
  });

  it("stop keeps the committed transcript when a late final is shorter", () => {
    const h = harness();
    h.controller.start("");
    const rec = h.instances[0]!;
    rec.result(["Test Test Test Test"]);

    h.controller.stop();

    expect(rec.stopCalls).toBe(1);
    expect(rec.abortCalls).toBe(0);
    expect(h.listening.at(-1)).toBe(false);
    rec.result(["Test"]);
    rec.end();

    expect(last(h.texts)).toBe("Test Test Test Test");
  });

  it("accepts a late final that completes the committed transcript", () => {
    const h = harness();
    h.controller.start("");
    const rec = h.instances[0]!;
    rec.result(["Test Test Tes"]);

    h.controller.stop();
    rec.result(["Test Test Test"]);
    rec.end();

    expect(last(h.texts)).toBe("Test Test Test");
  });

  it("auto-end commits what was heard and returns to idle", () => {
    const h = harness();
    h.controller.start("");
    const rec = h.instances[0]!;
    rec.result(["Ein Kaffee"]);

    rec.end();

    expect(last(h.texts)).toBe("Ein Kaffee");
    expect(h.listening).toEqual([true, false]);
    expect(h.problems).toEqual([]);
  });

  it("queues an immediate restart until the old instance ends", () => {
    const h = harness();
    h.controller.start("");
    const first = h.instances[0]!;
    first.result(["erster Text"]);
    h.controller.stop();

    h.controller.start("neu");

    expect(h.instances).toHaveLength(1);
    first.end();

    expect(h.instances).toHaveLength(2);
    expect(h.instances[1]).not.toBe(first);
    expect(h.instances[1]!.startCalls).toBe(1);
    expect(h.instances[1]!.continuous).toBe(false);
    expect(h.listening.at(-1)).toBe(true);
  });

  it("moves a queued restart base forward when a late final extends the old transcript", () => {
    const h = harness();
    h.controller.start("");
    const first = h.instances[0]!;
    first.result(["Test"]);
    h.controller.stop();

    h.controller.start("Test");
    first.result(["Test Test"]);
    first.end();
    h.instances[1]!.result(["neu"]);

    expect(last(h.texts)).toBe("Test Test neu");
  });

  it("guards a double start tap while listening", () => {
    const h = harness();
    h.controller.start("");
    h.controller.start("");

    expect(h.instances).toHaveLength(1);
    expect(h.instances[0]!.startCalls).toBe(1);
  });

  it("survives ten stop and restart cycles in a row", () => {
    const h = harness();
    h.controller.start("");

    for (let i = 0; i < 10; i++) {
      const rec = h.instances[i];
      expect(rec).toBeDefined();
      expect(rec!.startCalls).toBe(1);
      rec!.result([`Wort ${i}`]);
      h.controller.stop();
      if (i < 9) h.controller.start("");
      rec!.end();
      expect(last(h.texts)).toBe(`Wort ${i}`);
    }

    expect(h.instances).toHaveLength(10);
    expect(new Set(h.instances).size).toBe(10);
    expect(h.listening.filter(Boolean)).toHaveLength(10);
  });

  it("typing cancels without aborting and late recognition cannot overwrite the edit", () => {
    const h = harness();
    h.controller.start("");
    const rec = h.instances[0]!;
    rec.result(["Diktierter Text"]);

    h.controller.cancel();

    expect(rec.stopCalls).toBe(1);
    expect(rec.abortCalls).toBe(0);
    rec.result(["Diktierter Text mit spätem Final"]);
    rec.end();

    expect(last(h.texts)).toBe("Diktierter Text");
    expect(h.texts).toHaveLength(1);

    h.controller.start("");
    expect(h.instances).toHaveLength(2);
  });

  it.each([
    ["not-allowed", "denied"],
    ["no-speech", "none"],
    ["audio-capture", "capture"],
    ["network", "network"],
  ] as const)("error %s reports %s, goes idle, and allows the next try", (code, problem) => {
    const h = harness();
    h.controller.start("");
    const rec = h.instances[0]!;

    rec.error(code);

    expect(h.problems).toEqual([problem]);
    expect(h.listening.at(-1)).toBe(false);
    expect(rec.abortCalls).toBe(0);

    h.controller.start("");
    expect(h.instances).toHaveLength(1);
    rec.end();
    expect(h.instances).toHaveLength(2);
    expect(h.instances[1]!.startCalls).toBe(1);
  });
});
