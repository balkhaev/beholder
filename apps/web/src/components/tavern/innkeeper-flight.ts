export type FlightPhase = "parked" | "tracking" | "returning";
export type FlightMotion = (vx: number, vy: number, ax: number, ay: number, airborne: boolean) => void;
type Area = { left: number; top: number; right: number; bottom: number };
type Position = { x: number; y: number; scale: number };
type Pointer = { x: number; y: number; control?: Area };
type Size = { width: number; height: number };

const edge = 9;
const restAfter = 1600;
const spring = 16.5;
const protectedInput = '[type="password"], [autocomplete*="cc-" i], [autocomplete~="current-password" i], ' +
  '[autocomplete~="new-password" i], [autocomplete~="one-time-code" i], input[name*="card" i], input[name="cvv" i], input[name="cvc" i]';
const interaction = "button, input, select, textarea, a[href], summary, [role='button'], [contenteditable='true']";

export function allowFlightTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  const label = target.closest("label");
  return !target.closest(".trace-sidebar, .trace-trigger, dialog[open], [role='dialog'][aria-modal='true'], " + protectedInput)
    && !(label instanceof HTMLLabelElement && label.control?.matches(protectedInput))
    && !document.querySelector("dialog[open]");
}

export function mousePoint(event: MouseEvent): Pointer {
  const target = event.target instanceof Element ? event.target.closest(interaction) : null;
  const cluster = target?.closest(".quantity-stepper, .loot-controls, .checkout-payment");
  const rect = (cluster ?? target)?.getBoundingClientRect();
  return {
    x: event.clientX, y: event.clientY,
    ...(rect ? { control: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } } : {}),
  };
}

function allowedArea(): Area {
  const limits = { left: edge, top: edge, right: innerWidth - edge, bottom: innerHeight - edge };
  const sidebar = document.querySelector(".trace-sidebar:not([hidden])")?.getBoundingClientRect();
  if (sidebar?.width && sidebar.height) {
    if (sidebar.left > edge && sidebar.top < 20) limits.right = Math.min(limits.right, sidebar.left - edge);
    else if (sidebar.top > edge) limits.bottom = Math.min(limits.bottom, sidebar.top - edge);
  }
  return limits;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}
function confine(pose: Position, size: Size, area: Area): Position {
  return {
    x: clamp(pose.x, area.left, area.right - size.width * pose.scale),
    y: clamp(pose.y, area.top, area.bottom - size.height * pose.scale),
    scale: pose.scale,
  };
}

function destination(pointer: Pointer, size: Size, area: Area, previous?: Position): Position | undefined {
  if (!size.width || !size.height || pointer.x > area.right + edge || pointer.y > area.bottom + edge) return;
  const scale = Math.min(1.25, 92 / Math.min(size.width, size.height),
    (area.right - area.left) / size.width, (area.bottom - area.top) / size.height);
  if (scale <= 0.42) return;
  const w = size.width * scale;
  const h = size.height * scale;
  const visible = 0.92 * Math.min(w, h);
  const insetX = (w - visible) / 2;
  const insetY = (h - visible) / 2;
  const offset = 19;
  const { x, y, control } = pointer;
  const candidates = [
    { x: Math.max(x, control?.right ?? x) + offset - insetX, y: y - 0.57 * h, scale },
    { x: Math.min(x, control?.left ?? x) - offset + insetX - w, y: y - 0.57 * h, scale },
    { x: x - 0.38 * w, y: Math.min(y, control?.top ?? y) - offset + insetY - h, scale },
    { x: x - 0.38 * w, y: Math.max(y, control?.bottom ?? y) + offset - insetY, scale },
  ];
  let best: Position | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  candidates.forEach((candidate, i) => {
    const pose = confine(candidate, size, area);
    const left = pose.x + insetX;
    const top = pose.y + insetY;
    const right = left + visible;
    const bottom = top + visible;
    const overlap = control
      ? Math.max(0, Math.min(right, control.right) - Math.max(left, control.left))
        * Math.max(0, Math.min(bottom, control.bottom) - Math.max(top, control.top))
      : 0;
    const coversPointer = left - 12 <= x && right + 12 >= x && top - 12 <= y && bottom + 12 >= y;
    const score = Math.hypot((left + right) / 2 - x, (top + bottom) / 2 - y)
      + overlap / (visible * visible) * 640 + (coversPointer ? 860 : 0) + i * 7
      + (previous ? Math.hypot(pose.x - previous.x, pose.y - previous.y) * 0.15 : 0);
    if (score < bestScore) { best = pose; bestScore = score; }
  });
  return best;
}

export function makeFlight(anchor: HTMLElement, capsule: HTMLElement, changed: (phase: FlightPhase) => void, motion: FlightMotion) {
  let phase: FlightPhase = "parked";
  let box = anchor.getBoundingClientRect();
  let area = allowedArea();
  let current: Position = { x: box.left, y: box.top, scale: 1 };
  let target = current;
  let pointer: Pointer | undefined;
  let frame = 0;
  let last = 0;
  let timeout = 0;
  let vx = 0;
  let vy = 0;
  let previousVx = 0;
  let previousVy = 0;

  function still() {
    vx = vy = previousVx = previousVy = 0;
    motion(0, 0, 0, 0, phase !== "parked");
  }

  function setPhase(next: FlightPhase) {
    if (next === phase) return;
    phase = next;
    changed(next);
  }
  function show(pose: Position) {
    capsule.style.transform = "translate3d(" + pose.x.toFixed(2) + "px," + pose.y.toFixed(2) + "px,0) scale(" + pose.scale.toFixed(4) + ")";
  }
  function unqueue() {
    cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
  }
  function wake() {
    if (!frame) frame = requestAnimationFrame(step);
  }
  function step(now: number) {
    frame = 0;
    const dt = last ? Math.max(0.001, Math.min((now - last) / 1000, 0.06)) : 1 / 60;
    last = now;
    // Closed-form critically damped tracking: changing the pointer target does
    // not instantaneously change velocity. The creature accelerates and brakes.
    const falloff = Math.exp(-spring * dt);
    const dx = current.x - target.x;
    const dy = current.y - target.y;
    const impulseX = (vx + spring * dx) * dt;
    const impulseY = (vy + spring * dy) * dt;
    vx = (vx - spring * impulseX) * falloff;
    vy = (vy - spring * impulseY) * falloff;
    const next = {
      x: target.x + (dx + impulseX) * falloff,
      y: target.y + (dy + impulseY) * falloff,
      scale: target.scale + (current.scale - target.scale) * Math.exp(-15 * dt),
    };
    const previous = current;
    current = phase === "tracking" ? confine(next, box, area) : next;
    if (current.x !== next.x) vx = 0;
    if (current.y !== next.y) vy = 0;
    if (Math.abs(current.x - target.x) + Math.abs(current.y - target.y) + Math.abs(current.scale - target.scale) * 30 < 0.62
        && Math.abs(vx) + Math.abs(vy) < 14) {
      current = target;
      if (phase === "returning") setPhase("parked");
      still();
      last = 0;
    } else {
      // Measure the motion of the *visible centre* after viewport clamping,
      // including scale changes. Pointer direction alone would turn a stopped
      // creature, or turn it the wrong way when it is avoiding a control.
      const observedX = (current.x - previous.x + box.width * (current.scale - previous.scale) / 2) / dt;
      const observedY = (current.y - previous.y + box.height * (current.scale - previous.scale) / 2) / dt;
      motion(observedX, observedY, (observedX - previousVx) / dt, (observedY - previousVy) / dt, true);
      previousVx = observedX;
      previousVy = observedY;
      wake();
    }
    show(current);
  }
  function align() {
    box = anchor.getBoundingClientRect();
    area = allowedArea();
    capsule.style.width = box.width + "px";
    capsule.style.height = box.height + "px";
    if (phase === "parked") {
      target = current = { x: box.left, y: box.top, scale: 1 };
      show(current);
    } else if (phase === "returning") {
      park();
    } else if (pointer) {
      const next = destination(pointer, box, area, target);
      if (next) { target = next; wake(); }
      else park();
    }
  }
  function park(immediate = false) {
    clearTimeout(timeout);
    pointer = undefined;
    target = { x: box.left, y: box.top, scale: 1 };
    const homeVisible = box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth;
    if (immediate || !homeVisible || phase === "parked") {
      unqueue();
      current = target;
      show(current);
      setPhase("parked");
      still();
    } else {
      setPhase("returning");
      wake();
    }
  }
  align();
  return {
    follow(point: Pointer) {
      area = allowedArea();
      const next = destination(point, box, area, phase === "tracking" ? target : undefined);
      if (!next) { park(); return; }
      pointer = point;
      target = next;
      current = confine(current, box, area);
      setPhase("tracking");
      clearTimeout(timeout);
      timeout = window.setTimeout(park, restAfter);
      wake();
      return {
        x: Math.tanh((point.x - next.x - box.width * next.scale / 2) / 93),
        y: Math.tanh((point.y - next.y - box.height * next.scale / 2) / 84),
      };
    },
    align,
    park,
    dispose() {
      clearTimeout(timeout);
      unqueue();
      pointer = undefined;
    },
  };
}
