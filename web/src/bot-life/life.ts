export type BotFace =
  | "idle"
  | "thinking"
  | "searching"
  | "reading"
  | "found"
  | "done"
  | "waiting"
  | "error";

export interface Clock {
  now(): number;
}

export type RandomSource = () => number;

export const performanceClock: Clock = {
  now: () => performance.now(),
};

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const between = (random: RandomSource, low: number, high: number) => low + random() * (high - low);
const smooth = (value: number) => value * value * (3 - 2 * value);

/** A damped spring that settles exactly, so a resting bot can stop writing frames. */
export class Spring {
  value: number;
  velocity = 0;
  target: number;

  constructor(
    value: number,
    readonly stiffness: number,
    readonly damping: number,
  ) {
    this.value = value;
    this.target = value;
  }

  step(dt: number): number {
    const force = this.stiffness * (this.target - this.value) - this.damping * this.velocity;
    this.velocity += force * dt;
    this.value += this.velocity * dt;
    if (Math.abs(this.target - this.value) < 0.002 && Math.abs(this.velocity) < 0.01) {
      this.value = this.target;
      this.velocity = 0;
    }
    return this.value;
  }

  get settled(): boolean {
    return this.value === this.target && this.velocity === 0;
  }
}

/** Randomly spaced blinks, with an occasional quick second blink. */
export class BlinkSchedule {
  private nextAt: number;
  private startedAt = Number.NEGATIVE_INFINITY;
  private checkedReducedStart = false;

  constructor(
    private readonly clock: Clock,
    private readonly random: RandomSource,
  ) {
    this.nextAt = clock.now() + between(random, 600, 4000);
  }

  get nextBlinkAt(): number {
    return this.nextAt;
  }

  openness(isReduced: boolean): number {
    const now = this.clock.now();
    if (isReduced && !this.checkedReducedStart && this.startedAt === Number.NEGATIVE_INFINITY) {
      this.checkedReducedStart = true;
      this.nextAt = now + between(this.random, 4000, 8000);
    }
    if (now >= this.nextAt) {
      this.startedAt = now;
      const isDouble = !isReduced && this.random() < 0.17;
      this.nextAt = isDouble ? now + 230 : now + between(this.random, isReduced ? 4000 : 2000, isReduced ? 8000 : 6000);
    }
    const duration = isReduced ? 0.32 : 0.17;
    const t = (now - this.startedAt) / 1000 / duration;
    if (t < 0 || t > 1) return 1;
    return t < 0.4 ? 1 - t / 0.4 : (t - 0.4) / 0.6;
  }

  isBlinkingOrDue(isReduced: boolean): boolean {
    const now = this.clock.now();
    const durationMs = (isReduced ? 0.32 : 0.17) * 1000;
    return now >= this.nextAt || (now >= this.startedAt && now - this.startedAt < durationMs);
  }
}

export const TAP_WINDOW_MS = 1400;
export const TAPS_TO_DIZZY = 4;
export const DIZZY_MS = 2400;
export const ANNOYED_AFTER_DIZZY_MS = 1900;

/** Counts taps in the dizzy window and owns the dizzy/annoyed timeline. */
export class TapDizzyCounter {
  private taps: number[] = [];
  private dizzyUntil = Number.NEGATIVE_INFINITY;
  private annoyedUntil = Number.NEGATIVE_INFINITY;

  constructor(private readonly clock: Clock) {}

  press(): boolean {
    const now = this.clock.now();
    this.taps = [...this.taps.filter((at) => now - at < TAP_WINDOW_MS), now];
    if (now < this.dizzyUntil) {
      this.dizzyUntil = Math.min(this.dizzyUntil + 500, now + 4000);
      return true;
    }
    if (this.taps.length < TAPS_TO_DIZZY) return false;
    this.dizzyUntil = now + DIZZY_MS;
    this.annoyedUntil = this.dizzyUntil + ANNOYED_AFTER_DIZZY_MS;
    this.taps = [];
    return true;
  }

  isDizzy(): boolean {
    return this.clock.now() < this.dizzyUntil;
  }

  isAnnoyed(): boolean {
    const now = this.clock.now();
    return now >= this.dizzyUntil && now < this.annoyedUntil;
  }
}

export type TapReaction = "squish" | "boing" | "wobble";

export function pickTapReaction(last: TapReaction | "", random: RandomSource): TapReaction {
  const all: TapReaction[] = ["squish", "boing", "wobble"];
  const reactions = all.filter((name) => name !== last);
  return reactions[Math.min(reactions.length - 1, Math.floor(random() * reactions.length))] ?? "squish";
}

export interface BotWorld {
  readonly pointer: { readonly x: number; readonly y: number } | null;
  readonly box: { readonly x: number; readonly y: number; readonly size: number };
  readonly follow: boolean;
  readonly isReduced: boolean;
}

export interface BotPose {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly lean: number;
  readonly lift: number;
  readonly gazeX: number;
  readonly gazeY: number;
  readonly openness: number;
  readonly marks: {
    readonly thinkingA: { readonly opacity: number; readonly rise: number };
    readonly thinkingB: { readonly opacity: number; readonly rise: number };
    readonly sparkle: { readonly opacity: number; readonly scale: number };
    readonly waiting: { readonly opacity: number; readonly x: number; readonly y: number };
    readonly sweat: { readonly opacity: number; readonly y: number };
    readonly dizzy: { readonly opacity: number; readonly angle: number };
  };
}

interface GlancePoint {
  x: number;
  y: number;
  from: number;
  until: number;
}

/** One bot's behavior state. Rendering code only reads the pose and writes it to SVG. */
export class BotLife {
  private face: BotFace;
  private shownFace: BotFace;
  private faceSince: number;
  private faceBlinkAt = Number.NEGATIVE_INFINITY;

  private readonly squash = new Spring(0, 260, 12);
  private readonly lean = new Spring(0, 90, 9);
  private readonly gazeX = new Spring(0, 140, 20);
  private readonly gazeY = new Spring(0, 140, 20);

  private readonly blinks: BlinkSchedule;
  private readonly dizzyCounter: TapDizzyCounter;
  private glance = { x: 0, y: 0 };
  private glanceAt: number;
  private glancePoint: GlancePoint | null = null;
  private fidgetAt: number;
  private hopStart = Number.NEGATIVE_INFINITY;
  private hopHeight = 2;
  private wiggleStart = Number.NEGATIVE_INFINITY;
  private errorWobbleStart = Number.NEGATIVE_INFINITY;
  private breathStart: number;
  private breathPeriod: number;
  private breathDepth: number;
  private pressAt = Number.NEGATIVE_INFINITY;
  private lastReaction: TapReaction | "" = "";
  private sweatStart = Number.NEGATIVE_INFINITY;
  private sweatAt = Number.NEGATIVE_INFINITY;
  private readonly phase: number;
  private readonly markLevels = { thinking: 0, sparkle: 0, waiting: 0, sweat: 0, dizzy: 0 };

  constructor(
    face: BotFace,
    private readonly clock: Clock = performanceClock,
    private readonly random: RandomSource = Math.random,
  ) {
    const now = clock.now();
    this.face = face;
    this.shownFace = face;
    this.faceSince = now - 10_000;
    this.blinks = new BlinkSchedule(clock, random);
    this.dizzyCounter = new TapDizzyCounter(clock);
    this.glanceAt = now + between(random, 800, 3000);
    this.fidgetAt = now + between(random, 5000, 14_000);
    this.breathStart = now - random() * 3000;
    this.breathPeriod = between(random, 3400, 5200);
    this.breathDepth = between(random, 0.75, 1.2);
    this.phase = random() * 10;
  }

  setFace(face: BotFace): void {
    if (face === this.face) return;
    const now = this.clock.now();
    const wasError = this.face === "error";
    this.face = face;
    this.faceSince = now;
    this.faceBlinkAt = now;
    if (face === "done") this.hop(now, 2.2);
    if (face === "found") this.hop(now, 1.5);
    if (wasError && face !== "error") this.fidgetAt = now + between(this.random, 3000, 9000);
    if (face === "waiting") {
      this.breathStart = now;
      this.breathPeriod = between(this.random, 4800, 6800);
      this.breathDepth = between(this.random, 1.2, 1.5);
    }
    if (face === "error") {
      this.errorWobbleStart = now;
      this.hopStart = Number.NEGATIVE_INFINITY;
      this.wiggleStart = Number.NEGATIVE_INFINITY;
      this.glancePoint = null;
      this.squash.target = 0;
      this.sweatStart = Number.NEGATIVE_INFINITY;
      this.sweatAt = now + 500;
    }
  }

  press(): void {
    const now = this.clock.now();
    this.pressAt = now;
    const reaction = pickTapReaction(this.lastReaction, this.random);
    this.lastReaction = reaction;
    if (reaction === "boing") this.hop(now, 4);
    if (reaction === "wobble") this.wiggleStart = now;
    this.squash.value = Math.max(this.squash.value, 0.35);
    this.squash.velocity += 7;
    this.dizzyCounter.press();
  }

  glanceToward(dx: number, dy: number, delayMs = 0): void {
    const from = this.clock.now() + delayMs;
    this.glancePoint = {
      x: Math.sign(dx),
      y: Math.abs(dy) > Math.abs(dx) ? Math.sign(dy) : 0,
      from,
      until: from + 900,
    };
  }

  push(movementX: number): void {
    this.lean.velocity += clamp(movementX, -40, 40) * 0.35;
  }

  hasActiveMotion(isReduced: boolean): boolean {
    const now = this.clock.now();
    const hopT = (now - this.hopStart) / 1000;
    const wiggleT = (now - this.wiggleStart) / 1000;
    const faceTransition = now >= this.faceBlinkAt && now - this.faceBlinkAt < 140;
    const continuousFace =
      !isReduced &&
      (this.shownFace === "thinking" || this.shownFace === "searching" || this.shownFace === "reading" || this.shownFace === "waiting");
    const sweatAge = now - this.sweatStart;
    const errorSweat = !isReduced && this.shownFace === "error" && (now >= this.sweatAt || (sweatAge >= 0 && sweatAge <= 1200));
    const fadingMarks = Object.values(this.markLevels).some((level) => level > 0 && level < 1);

    return (
      this.blinks.isBlinkingOrDue(isReduced) ||
      faceTransition ||
      (hopT >= 0 && hopT < 0.5) ||
      (wiggleT >= 0 && wiggleT < 0.8) ||
      !this.squash.settled ||
      !this.lean.settled ||
      this.dizzyCounter.isDizzy() ||
      continuousFace ||
      errorSweat ||
      fadingMarks
    );
  }

  private hop(now: number, height: number): void {
    this.hopStart = now;
    this.hopHeight = height;
  }

  private hopLift(now: number): number {
    const t = (now - this.hopStart) / 1000;
    if (t < 0 || t > 0.5) return 0;
    if (t < 0.08) {
      this.squash.target = 0.5;
      return 0;
    }
    if (t < 0.44) {
      this.squash.target = -0.35;
      return this.hopHeight * Math.sin((Math.PI * (t - 0.08)) / 0.36);
    }
    if (this.squash.target !== 0) {
      this.squash.target = 0;
      this.squash.velocity += 6;
    }
    return 0;
  }

  private breath(now: number): number {
    const elapsed = now - this.breathStart;
    if (elapsed < this.breathPeriod) {
      return ((1 - Math.cos((2 * Math.PI * elapsed) / this.breathPeriod)) / 2) * this.breathDepth;
    }
    const slow = this.face === "waiting";
    this.breathStart = now;
    this.breathPeriod = slow ? between(this.random, 4800, 6800) : between(this.random, 3200, 5200);
    this.breathDepth = slow ? between(this.random, 1.2, 1.5) : between(this.random, 0.75, 1.2);
    return 0;
  }

  private idleGlance(now: number): { x: number; y: number } {
    if (now < this.glanceAt) return this.glance;
    const roll = this.random();
    this.glance =
      roll < 0.38
        ? { x: 0, y: 0 }
        : roll < 0.58
          ? { x: -1, y: 0 }
          : roll < 0.78
            ? { x: 1, y: 0 }
            : roll < 0.88
              ? { x: this.random() < 0.5 ? -1 : 1, y: -1 }
              : { x: 0, y: 1 };
    this.glanceAt = now + between(this.random, 1200, 4800);
    return this.glance;
  }

  private workGlance(face: BotFace, now: number): { x: number; y: number } {
    const since = (now - this.faceSince) / 1000;
    if (face === "thinking") {
      return { x: Math.sin(since * 0.9 + this.phase) * 0.85, y: -1 };
    }
    if (face === "searching") {
      const cycle = (since % 2.2) / 2.2;
      if (cycle < 0.32) return { x: -1, y: 0 };
      if (cycle < 0.5) return { x: -1 + 2 * smooth((cycle - 0.32) / 0.18), y: 0 };
      if (cycle < 0.82) return { x: 1, y: 0 };
      return { x: 1 - 2 * smooth((cycle - 0.82) / 0.18), y: 0 };
    }
    if (face === "reading") {
      const cycle = (since % 1.8) / 1.8;
      if (cycle < 0.72) return { x: -1 + 2 * (cycle / 0.72), y: 1 };
      return { x: 1 - 2 * ((cycle - 0.72) / 0.28), y: 1 };
    }
    if (face === "error") return { x: 0, y: 0 };
    return this.idleGlance(now);
  }

  private fadeMark(key: keyof typeof this.markLevels, on: boolean, dt: number): number {
    const next = this.markLevels[key] + (on ? dt * 5 : -dt * 4);
    this.markLevels[key] = clamp(next, 0, 1);
    return this.markLevels[key];
  }

  private marks(now: number, dt: number, face: BotFace, isReduced: boolean): BotPose["marks"] {
    const isDizzy = this.dizzyCounter.isDizzy();
    const thinkingLevel = this.fadeMark("thinking", face === "thinking" && !isDizzy, dt);
    const thinkingDot = (offset: number, distance: number, strength: number) => {
      if (thinkingLevel === 0) return { opacity: 0, rise: 0 };
      if (isReduced) return { opacity: thinkingLevel * strength, rise: 0 };
      const progress = ((now / 1000 + this.phase + offset) % 2.4) / 2.4;
      const fade = progress < 0.15 ? progress / 0.15 : progress > 0.75 ? (1 - progress) / 0.25 : 1;
      return { opacity: thinkingLevel * strength * fade, rise: progress * distance };
    };

    const sinceFace = (now - this.faceSince) / 1000;
    const sparkleOn = face === "found" || (face === "done" && sinceFace < 2.6);
    const sparkleLevel = this.fadeMark("sparkle", sparkleOn && !isDizzy, dt);
    const sparklePop = !isReduced && sinceFace < 0.28 ? Math.sin((sinceFace / 0.28) * Math.PI) * 0.12 : 0;

    const waitingLevel = this.fadeMark("waiting", face === "waiting", dt);
    let waiting = { opacity: waitingLevel * 0.78, x: 0, y: 0 };
    if (!isReduced && waitingLevel > 0) {
      const progress = (sinceFace % 2.8) / 2.8;
      const fade = progress < 0.14 ? progress / 0.14 : progress > 0.68 ? (1 - progress) / 0.32 : 1;
      waiting = { opacity: waitingLevel * 0.78 * fade, x: Math.sin(progress * Math.PI) * 0.8, y: -4.2 * progress };
    }

    const sweatLevel = this.fadeMark("sweat", face === "error", dt);
    let sweat = { opacity: sweatLevel * 0.8, y: 1 };
    if (!isReduced && sweatLevel > 0) {
      if (now >= this.sweatAt) {
        this.sweatStart = now;
        this.sweatAt = now + between(this.random, 2400, 4200);
      }
      const age = (now - this.sweatStart) / 1200;
      if (age >= 0 && age <= 1) {
        sweat = { opacity: sweatLevel * (age > 0.72 ? (1 - age) / 0.28 : 0.85), y: 1 + age * 3.5 };
      } else {
        sweat = { opacity: 0, y: 1 };
      }
    }

    const dizzyLevel = this.fadeMark("dizzy", isDizzy, dt);
    return {
      thinkingA: thinkingDot(0, 4.8, 0.72),
      thinkingB: thinkingDot(1.1, 3.8, 0.56),
      sparkle: { opacity: sparkleLevel * 0.9, scale: 0.88 + sparkleLevel * 0.12 + sparklePop },
      waiting,
      sweat,
      dizzy: { opacity: dizzyLevel, angle: isReduced || dizzyLevel === 0 ? 0 : ((now / 1000) * 220) % 360 },
    };
  }

  pose(dt: number, world: BotWorld): BotPose {
    const now = this.clock.now();
    const isReduced = world.isReduced;
    const sinceFaceBlink = now - this.faceBlinkAt;
    if (sinceFaceBlink >= 70) this.shownFace = this.face;
    const transitionOpen = sinceFaceBlink < 140 ? Math.abs(sinceFaceBlink - 70) / 70 : 1;

    let lift = 0;
    if (isReduced) {
      this.squash.target = 0;
    } else {
      lift = this.hopLift(now);
      if (this.face !== "error" && now >= this.fidgetAt) {
        const roll = this.random();
        if (roll < 0.4) this.hop(now, this.random() < 0.3 ? 3 : 1.7);
        else if (roll < 0.75) this.wiggleStart = now;
        else this.glanceAt = now;
        this.fidgetAt = now + between(this.random, 7000, 19_000);
      }
    }
    this.squash.step(dt);
    const breath = isReduced ? 0 : this.breath(now);

    const wiggleT = (now - this.wiggleStart) / 1000;
    const wiggle = !isReduced && wiggleT >= 0 && wiggleT < 0.8 ? Math.sin(wiggleT * Math.PI * 6) * 1.6 * (1 - wiggleT / 0.8) : 0;
    const sway = !isReduced && this.dizzyCounter.isDizzy() ? Math.sin(now / 160) * 1.8 : 0;
    const errorT = (now - this.errorWobbleStart) / 1000;
    const errorWobble =
      !isReduced && this.face === "error" && errorT >= 0 && errorT < 0.7 ? Math.sin(errorT * Math.PI * 5) * 1.8 * (1 - errorT / 0.7) : 0;
    this.lean.target = clamp(wiggle + sway + errorWobble, -3, 3);
    this.lean.step(dt);

    const squash = this.squash.value;
    const scaleY = clamp(1 - 0.3 * squash - 0.045 * breath, 0.82, 1.12);
    const scaleX = clamp(1 + 0.24 * squash + 0.018 * breath, 0.92, 1.12);

    let target = isReduced ? { x: 0, y: 0 } : this.workGlance(this.shownFace, now);
    if (!isReduced && world.follow && world.pointer !== null && !this.dizzyCounter.isDizzy()) {
      const centerX = world.box.x + world.box.size / 2;
      const centerY = world.box.y + world.box.size / 2;
      const dx = world.pointer.x - centerX;
      const dy = world.pointer.y - centerY;
      if (Math.hypot(dx, dy) < 260) {
        const scale = Math.max(world.box.size * 0.9, 48);
        target = { x: clamp(dx / scale, -1, 1), y: clamp(dy / scale, -1, 1) };
      }
    }
    const point = this.glancePoint;
    if (!isReduced && point !== null && now >= point.from && now < point.until) target = point;
    if (!isReduced && this.dizzyCounter.isAnnoyed()) target = { x: 1, y: 0 };
    this.gazeX.target = clamp(target.x, -1, 1) * 2.2;
    this.gazeY.target = clamp(target.y, -1, 1) * 1.6;
    this.gazeX.step(dt);
    this.gazeY.step(dt);

    let openness = Math.min(this.blinks.openness(isReduced), transitionOpen);
    if (!isReduced && now - this.pressAt < 130) openness = Math.min(openness, 0.08);

    return {
      scaleX,
      scaleY,
      lean: clamp(this.lean.value, -3, 3),
      lift,
      gazeX: this.gazeX.value,
      gazeY: this.gazeY.value,
      openness,
      marks: this.marks(now, dt, this.shownFace, isReduced),
    };
  }
}
