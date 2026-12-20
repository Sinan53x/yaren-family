import { describe, expect, it } from "vitest";
import { BlinkSchedule, pickTapReaction, Spring, TapDizzyCounter, type Clock, type RandomSource, type TapReaction } from "./life";

class ManualClock implements Clock {
  constructor(public value = 0) {}

  now(): number {
    return this.value;
  }
}

function randomFrom(values: number[]): RandomSource {
  let index = 0;
  return () => values[index++ % values.length] ?? 0.5;
}

describe("Spring", () => {
  it("settles exactly on its target", () => {
    const spring = new Spring(0, 260, 12);
    spring.target = 1;
    for (let frame = 0; frame < 300; frame++) spring.step(1 / 60);

    expect(spring.value).toBe(1);
    expect(spring.velocity).toBe(0);
    expect(spring.settled).toBe(true);
  });
});

describe("BlinkSchedule", () => {
  it("closes fast and opens more slowly over about 170 ms", () => {
    const clock = new ManualClock(1000);
    const blinks = new BlinkSchedule(clock, randomFrom([0.5, 0.9, 0.5]));

    expect(blinks.nextBlinkAt).toBeCloseTo(3300);
    clock.value = 3299;
    expect(blinks.openness(false)).toBe(1);

    clock.value = 3300;
    expect(blinks.openness(false)).toBe(1);
    clock.value = 3334;
    expect(blinks.openness(false)).toBeCloseTo(0.5, 2);
    clock.value = 3368;
    expect(blinks.openness(false)).toBeCloseTo(0, 2);
    clock.value = 3402;
    expect(blinks.openness(false)).toBeCloseTo(1 / 3, 2);
    clock.value = 3471;
    expect(blinks.openness(false)).toBe(1);
  });

  it("sometimes schedules a quick double blink", () => {
    const clock = new ManualClock(0);
    const blinks = new BlinkSchedule(clock, randomFrom([0.5, 0.1]));

    clock.value = blinks.nextBlinkAt;
    blinks.openness(false);

    expect(blinks.nextBlinkAt).toBeCloseTo(clock.value + 230);
  });

  it("uses slow 4–8 second gaps with reduced motion", () => {
    const clock = new ManualClock(0);
    const blinks = new BlinkSchedule(clock, randomFrom([0.5, 0.5]));

    blinks.openness(true);
    const firstReducedBlink = blinks.nextBlinkAt;
    clock.value = firstReducedBlink;
    blinks.openness(true);

    expect(firstReducedBlink).toBeGreaterThanOrEqual(4000);
    expect(firstReducedBlink).toBeLessThanOrEqual(8000);
    expect(blinks.nextBlinkAt - clock.value).toBeGreaterThanOrEqual(4000);
    expect(blinks.nextBlinkAt - clock.value).toBeLessThanOrEqual(8000);
  });
});

describe("TapDizzyCounter", () => {
  it("sets dizzy after 4 presses within 1400 ms", () => {
    const clock = new ManualClock(0);
    const counter = new TapDizzyCounter(clock);

    counter.press();
    clock.value = 400;
    counter.press();
    clock.value = 800;
    counter.press();
    clock.value = 1200;
    const dizzy = counter.press();

    expect(dizzy).toBe(true);
    expect(counter.isDizzy()).toBe(true);
    clock.value = 3599;
    expect(counter.isDizzy()).toBe(true);
    clock.value = 3600;
    expect(counter.isDizzy()).toBe(false);
    expect(counter.isAnnoyed()).toBe(true);
  });

  it("does not set dizzy after only 3 presses", () => {
    const clock = new ManualClock(0);
    const counter = new TapDizzyCounter(clock);

    counter.press();
    clock.value = 400;
    counter.press();
    clock.value = 800;

    expect(counter.press()).toBe(false);
    expect(counter.isDizzy()).toBe(false);
  });

  it("drops a press exactly outside the 1400 ms window", () => {
    const clock = new ManualClock(0);
    const counter = new TapDizzyCounter(clock);

    counter.press();
    clock.value = 500;
    counter.press();
    clock.value = 1000;
    counter.press();
    clock.value = 1400;

    expect(counter.press()).toBe(false);
    expect(counter.isDizzy()).toBe(false);
  });
});

describe("pickTapReaction", () => {
  it("never repeats the previous reaction", () => {
    let last: TapReaction | "" = "";
    let previous: TapReaction | "" = "";
    for (const value of [0, 0, 0, 0.99, 0.99, 0, 0.99]) {
      last = pickTapReaction(last, () => value);
      expect(last).not.toBe(previous);
      previous = last;
    }
  });
});
