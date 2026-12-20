import { BotLife, type BotFace, type BotPose } from "./life";
import { DEVICE_PIXEL_WRITE_THRESHOLD, shouldWriteDevicePixels, shouldWriteOpacity, snapToDevicePixels } from "./snap";

export interface LiveBotElements {
  root: SVGSVGElement;
  body: SVGGElement;
  eyeMove: SVGGElement;
  eyeBlink: SVGGElement;
  thinkingA: SVGCircleElement;
  thinkingB: SVGCircleElement;
  sparkle: SVGGElement;
  waiting: SVGGElement;
  sweat: SVGGElement;
  dizzy: SVGGElement;
  dizzyA: SVGCircleElement;
  dizzyB: SVGCircleElement;
  dizzyC: SVGCircleElement;
}

export interface LiveBotRuntime {
  face: BotFace;
  follow: boolean;
  interactive: boolean;
  eye: { x: number; y: number; scale: number };
}

export interface LiveBotHandle {
  set(options: LiveBotRuntime): void;
  stop(): void;
}

interface Instance {
  elements: LiveBotElements;
  life: BotLife;
  follow: boolean;
  interactive: boolean;
  eye: LiveBotRuntime["eye"];
  isVisible: boolean;
  box: { x: number; y: number; size: number };
  boxAt: number;
  poseAt: number;
  unitPx: number;
  cache: Map<string, string>;
  snaps: Map<string, number>;
  opacities: Map<string, number>;
  detach(): void;
}

const instances = new Set<Instance>();
let frameId = 0;
let pointer: { x: number; y: number } | null = null;
let pointerActiveUntil = 0;
let boxesStale = true;
let processIdleNext = true;

const BOX_REFRESH_MS = 400;
const NEIGHBOUR_REACH = 260;
const TOUCH_GLANCE_REACH = 320;
const POINTER_FOLLOW_ACTIVE_MS = 500;
const BODY_RADIUS_UNITS = 16;
const EYE_OPEN_RADIUS_UNITS = 4;
const SPARKLE_RADIUS_UNITS = 4;
const DEGREE_TO_RADIANS = Math.PI / 180;

const reducedMotion = typeof window === "undefined" ? undefined : window.matchMedia("(prefers-reduced-motion: reduce)");
const finePointer = typeof window === "undefined" ? undefined : window.matchMedia("(pointer: fine)");

const wakeLoop = () => {
  processIdleNext = true;
};

const onPointerMove = (event: PointerEvent) => {
  if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
  pointer = { x: event.clientX, y: event.clientY };
  pointerActiveUntil = performance.now() + POINTER_FOLLOW_ACTIVE_MS;
  wakeLoop();
};

const onPointerAway = () => {
  pointer = null;
};

const onLayoutChange = () => {
  boxesStale = true;
};

const onTouchTap = (event: PointerEvent) => {
  wakeLoop();
  if (event.pointerType !== "touch" || reducedMotion?.matches === true) return;
  for (const instance of instances) {
    const rect = instance.elements.root.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const dx = event.clientX - centerX;
    const dy = event.clientY - centerY;
    if (Math.hypot(dx, dy) < TOUCH_GLANCE_REACH) instance.life.glanceToward(dx, dy);
  }
};

const visibility =
  typeof IntersectionObserver === "undefined"
    ? undefined
    : new IntersectionObserver((entries) => {
        for (const entry of entries) {
          for (const instance of instances) {
            if (instance.elements.root === entry.target) instance.isVisible = entry.isIntersecting;
          }
        }
        wakeLoop();
      });

const startLoop = () => {
  if (frameId !== 0 || instances.size === 0 || document.hidden) return;
  processIdleNext = true;
  frameId = requestAnimationFrame(tick);
};

const stopLoop = () => {
  if (frameId !== 0) cancelAnimationFrame(frameId);
  frameId = 0;
};

const onVisibilityChange = () => {
  if (document.hidden) stopLoop();
  else {
    wakeLoop();
    startLoop();
  }
};

const listen = () => {
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerdown", onTouchTap, { passive: true, capture: true });
  document.documentElement.addEventListener("pointerleave", onPointerAway);
  window.addEventListener("blur", onPointerAway);
  window.addEventListener("scroll", onLayoutChange, { passive: true, capture: true });
  window.addEventListener("resize", onLayoutChange, { passive: true });
  document.addEventListener("visibilitychange", onVisibilityChange);
};

const unlisten = () => {
  window.removeEventListener("pointermove", onPointerMove);
  window.removeEventListener("pointerdown", onTouchTap, { capture: true });
  document.documentElement.removeEventListener("pointerleave", onPointerAway);
  window.removeEventListener("blur", onPointerAway);
  window.removeEventListener("scroll", onLayoutChange, { capture: true });
  window.removeEventListener("resize", onLayoutChange);
  document.removeEventListener("visibilitychange", onVisibilityChange);
};

const unit = (value: number) => {
  const rounded = Math.round(value * 100) / 100;
  return (rounded === 0 ? 0 : rounded).toFixed(2);
};

const amount = (value: number) => {
  const rounded = Math.round(value * 1000) / 1000;
  return (rounded === 0 ? 0 : rounded).toFixed(3);
};

const write = (instance: Instance, key: string, element: SVGElement, attribute: "transform" | "opacity", value: string) => {
  if (instance.cache.get(key) === value) return;
  instance.cache.set(key, value);
  element.setAttribute(attribute, value);
};

const writeOpacity = (instance: Instance, key: string, element: SVGElement, value: number) => {
  const last = instance.opacities.get(key);
  if (last !== undefined && !shouldWriteOpacity(last, value)) return;
  instance.opacities.set(key, value);
  write(instance, key, element, "opacity", amount(value));
};

const snapScalar = (instance: Instance, key: string, value: number, pxPerUnit: number, threshold = DEVICE_PIXEL_WRITE_THRESHOLD) => {
  const last = instance.snaps.get(key);
  if (last !== undefined && !shouldWriteDevicePixels(last, value, pxPerUnit, threshold)) return { value: last, changed: false };
  const snapped = snapToDevicePixels(value, pxPerUnit);
  instance.snaps.set(key, snapped);
  return { value: snapped, changed: true };
};

const refreshBox = (instance: Instance, now: number) => {
  const rect = instance.elements.root.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height);
  instance.box = { x: rect.left, y: rect.top, size };
  instance.boxAt = now;
  const unitPx = (size / 64) * (window.devicePixelRatio || 1);
  if (unitPx > 0 && Math.abs(unitPx - instance.unitPx) > 0.01) {
    instance.unitPx = unitPx;
    instance.snaps.clear();
  }
};

const writeOrbitDot = (instance: Instance, key: string, dot: SVGCircleElement, angle: number, unitPx: number) => {
  const x = snapScalar(instance, `${key}X`, 32 + Math.cos(angle) * 7, unitPx);
  const y = snapScalar(instance, `${key}Y`, 7 + Math.sin(angle) * 1.5, unitPx);
  if (x.changed || y.changed) write(instance, key, dot, "transform", `translate(${unit(x.value)} ${unit(y.value)})`);
};

const writePose = (instance: Instance, pose: BotPose) => {
  const { elements, eye } = instance;
  const unitPx = instance.unitPx || 1;
  const bodyScalePx = unitPx * BODY_RADIUS_UNITS;
  const bodyDegreePx = unitPx * BODY_RADIUS_UNITS * DEGREE_TO_RADIANS;
  const eyeScalePx = unitPx * EYE_OPEN_RADIUS_UNITS;
  const sparkleScalePx = unitPx * SPARKLE_RADIUS_UNITS;

  const lift = snapScalar(instance, "bodyLift", -pose.lift, unitPx);
  const rotate = snapScalar(instance, "bodyRotate", pose.lean * 0.35, bodyDegreePx);
  const skew = snapScalar(instance, "bodySkew", pose.lean, bodyDegreePx);
  const scaleX = snapScalar(instance, "bodyScaleX", pose.scaleX, bodyScalePx);
  const scaleY = snapScalar(instance, "bodyScaleY", pose.scaleY, bodyScalePx);
  if (lift.changed || rotate.changed || skew.changed || scaleX.changed || scaleY.changed) {
    write(
      instance,
      "body",
      elements.body,
      "transform",
      `translate(0 ${unit(lift.value)}) translate(32 53) rotate(${unit(rotate.value)}) skewX(${unit(skew.value)}) scale(${unit(scaleX.value)} ${unit(scaleY.value)}) translate(-32 -53)`,
    );
  }

  const gazeX = snapScalar(instance, "eyeMoveX", eye.x + pose.gazeX, unitPx);
  const gazeY = snapScalar(instance, "eyeMoveY", eye.y + pose.gazeY, unitPx);
  if (gazeX.changed || gazeY.changed) {
    write(instance, "eyeMove", elements.eyeMove, "transform", `translate(${unit(gazeX.value)} ${unit(gazeY.value)})`);
  }

  const openScale = 0.12 + 0.88 * pose.openness;
  const eyeScaleX = snapScalar(instance, "eyeBlinkScaleX", eye.scale, eyeScalePx);
  const eyeScaleY = snapScalar(instance, "eyeBlinkScaleY", eye.scale * openScale, eyeScalePx);
  if (eyeScaleX.changed || eyeScaleY.changed) {
    write(
      instance,
      "eyeBlink",
      elements.eyeBlink,
      "transform",
      `translate(0 -1) scale(${unit(eyeScaleX.value)} ${unit(eyeScaleY.value)}) translate(0 1)`,
    );
  }

  const marks = pose.marks;
  writeOpacity(instance, "thinkingAOpacity", elements.thinkingA, marks.thinkingA.opacity);
  const thinkingARise = snapScalar(instance, "thinkingARise", -marks.thinkingA.rise, unitPx);
  if (thinkingARise.changed) write(instance, "thinkingATransform", elements.thinkingA, "transform", `translate(0 ${unit(thinkingARise.value)})`);

  writeOpacity(instance, "thinkingBOpacity", elements.thinkingB, marks.thinkingB.opacity);
  const thinkingBRise = snapScalar(instance, "thinkingBRise", -marks.thinkingB.rise, unitPx);
  if (thinkingBRise.changed) write(instance, "thinkingBTransform", elements.thinkingB, "transform", `translate(0 ${unit(thinkingBRise.value)})`);

  writeOpacity(instance, "sparkleOpacity", elements.sparkle, marks.sparkle.opacity);
  const sparkleScale = snapScalar(instance, "sparkleScale", marks.sparkle.scale, sparkleScalePx);
  if (sparkleScale.changed) write(instance, "sparkleTransform", elements.sparkle, "transform", `translate(53.5 9) scale(${unit(sparkleScale.value)})`);

  writeOpacity(instance, "waitingOpacity", elements.waiting, marks.waiting.opacity);
  const waitingX = snapScalar(instance, "waitingX", 52.5 + marks.waiting.x, unitPx);
  const waitingY = snapScalar(instance, "waitingY", 11 + marks.waiting.y, unitPx);
  if (waitingX.changed || waitingY.changed) {
    write(instance, "waitingTransform", elements.waiting, "transform", `translate(${unit(waitingX.value)} ${unit(waitingY.value)})`);
  }

  writeOpacity(instance, "sweatOpacity", elements.sweat, marks.sweat.opacity);
  const sweatY = snapScalar(instance, "sweatY", 20 + marks.sweat.y, unitPx);
  if (sweatY.changed) write(instance, "sweatTransform", elements.sweat, "transform", `translate(48.5 ${unit(sweatY.value)})`);

  writeOpacity(instance, "dizzyOpacity", elements.dizzy, marks.dizzy.opacity);
  const orbit = (marks.dizzy.angle * Math.PI) / 180;
  writeOrbitDot(instance, "dizzyA", elements.dizzyA, orbit, unitPx);
  writeOrbitDot(instance, "dizzyB", elements.dizzyB, orbit + (Math.PI * 2) / 3, unitPx);
  writeOrbitDot(instance, "dizzyC", elements.dizzyC, orbit + (Math.PI * 4) / 3, unitPx);
};

function tick(time: number) {
  if (document.hidden) {
    frameId = 0;
    return;
  }
  const now = performance.now();
  const isReduced = reducedMotion?.matches === true;
  const canFollow = finePointer?.matches !== false;

  const processIdle = processIdleNext;
  processIdleNext = !processIdleNext;
  let boxesRefreshed = false;
  for (const instance of instances) {
    if (!instance.isVisible) continue;
    const pointerFollow = instance.follow && canFollow && pointer !== null && now < pointerActiveUntil;
    const active = pointerFollow || instance.life.hasActiveMotion(isReduced);
    if (!active && !processIdle) continue;
    const needsPointerBox = instance.follow && canFollow && pointer !== null;
    if (instance.boxAt === Number.NEGATIVE_INFINITY || boxesStale || (needsPointerBox && now - instance.boxAt > BOX_REFRESH_MS)) {
      refreshBox(instance, now);
      boxesRefreshed = true;
    }
    const dt = Math.min(0.05, Math.max(0, (time - instance.poseAt) / 1000));
    instance.poseAt = time;
    const pose = instance.life.pose(dt, {
      pointer: canFollow ? pointer : null,
      box: instance.box,
      follow: instance.follow,
      isReduced,
    });
    writePose(instance, pose);
  }
  if (boxesRefreshed) boxesStale = false;
  frameId = instances.size > 0 ? requestAnimationFrame(tick) : 0;
}

/** Registers one SVG with the shared page loop. React owns the nodes; this loop owns their transform attributes. */
export function startLiveBot(elements: LiveBotElements, initial: LiveBotRuntime): LiveBotHandle {
  const life = new BotLife(initial.face);
  const onMove = (event: PointerEvent) => {
    if (reducedMotion?.matches !== true && Math.abs(event.movementX) > 2) life.push(event.movementX);
  };
  const onDown = () => {
    if (!instance.interactive || reducedMotion?.matches === true) return;
    wakeLoop();
    life.press();
    const rect = elements.root.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    for (const other of instances) {
      if (other === instance || !other.isVisible) continue;
      const otherRect = other.elements.root.getBoundingClientRect();
      const dx = centerX - (otherRect.left + otherRect.width / 2);
      const dy = centerY - (otherRect.top + otherRect.height / 2);
      const distance = Math.hypot(dx, dy);
      if (distance < NEIGHBOUR_REACH) other.life.glanceToward(dx, dy, 120 + distance * 1.6);
    }
  };

  const instance: Instance = {
    elements,
    life,
    follow: initial.follow,
    interactive: initial.interactive,
    eye: initial.eye,
    isVisible: visibility === undefined,
    box: { x: 0, y: 0, size: 0 },
    boxAt: Number.NEGATIVE_INFINITY,
    poseAt: performance.now(),
    unitPx: 0,
    cache: new Map(),
    snaps: new Map(),
    opacities: new Map(),
    detach: () => {
      elements.root.removeEventListener("pointermove", onMove);
      elements.root.removeEventListener("pointerdown", onDown);
    },
  };

  elements.root.addEventListener("pointermove", onMove);
  elements.root.addEventListener("pointerdown", onDown);

  if (instances.size === 0) listen();
  instances.add(instance);
  visibility?.observe(elements.root);
  boxesStale = true;
  wakeLoop();
  startLoop();

  return {
    set: (options) => {
      instance.follow = options.follow;
      instance.interactive = options.interactive;
      instance.eye = options.eye;
      life.setFace(options.face);
      wakeLoop();
    },
    stop: () => {
      instance.detach();
      visibility?.unobserve(elements.root);
      instances.delete(instance);
      if (instances.size === 0) {
        unlisten();
        stopLoop();
      }
    },
  };
}
