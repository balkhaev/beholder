export type FlightPhase = "hidden" | "roaming" | "watching" | "grabbed";
export type FlightMotion = (vx: number, vy: number, ax: number, ay: number, airborne: boolean) => void;
export type AttentionKind = "item" | "guest" | "quantity" | "pay" | "loot" | "inspect" | "caution" | "refresh";
type Attention = { node: HTMLElement; kind: AttentionKind };
type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Area = { left: number; top: number; right: number; bottom: number };
type Position = Point & { scale: number };
type Turn = { start: Point; ux: number; uy: number; length: number; bend: number };
type Grip = { offset: Point; pointer: Point; speed: Point; movedAt: number };

const edge = 12;
const sensitiveInput = 'input[type="password"], input[autocomplete*="cc-" i], input[autocomplete~="current-password" i], ' +
  'input[autocomplete~="new-password" i], input[autocomplete~="one-time-code" i], input[name*="card" i], input[name="cvv" i], input[name="cvc" i]';
const protectedZone = '.trace-sidebar, dialog[open], [role="dialog"][aria-modal="true"], ' + sensitiveInput;
const interactive = "button, input, select, textarea, a[href], summary, [role='button'], [contenteditable='true']";
const attentionSelectors: ReadonlyArray<readonly [AttentionKind, string]> = [
  ["item", "button.item"], ["guest", "select#hero"], ["quantity", ".quantity-stepper button"],
  ["pay", "button[data-testid='order-submit']"], ["loot", "button[data-testid='loot-submit']"],
  ["inspect", ".trace-trigger, [data-testid='activity-toggle'], [data-testid='activity-trace-link']"],
  ["caution", "[data-testid='demo-reset-trigger']"], ["refresh", ".menu .section-toolbar button.quiet-button"],
];

export function protectedTarget(target: EventTarget | null) {
  const node = target instanceof Element ? target : null;
  const label = node?.closest("label");
  return Boolean(document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') || node?.closest(protectedZone)
    || (label instanceof HTMLLabelElement && label.control?.matches(sensitiveInput)));
}

export function clearGrabTarget(target: EventTarget | null) {
  return target instanceof Element && !protectedTarget(target) &&
    !target.closest(interactive + ", label, [role='link'], [role='option'], [role='menuitem'], [draggable='true']");
}

export function controlAt(target: EventTarget | null): Attention | undefined {
  if (!(target instanceof Element) || protectedTarget(target)) return;
  for (const [kind, selector] of attentionSelectors) {
    const node = target.closest<HTMLElement>(selector);
    if (!node) continue;
    if (node.matches(":disabled, [aria-disabled='true'], [aria-busy='true']") ||
        node.closest("[inert], [hidden], [aria-hidden='true']")) return;
    if (kind === "loot") {
      const field = node.closest("form")?.querySelector<HTMLInputElement>("input[type='number']");
      if (!field || !field.validity.valid || !(field.valueAsNumber > 0)) return;
    }
    return { kind, node };
  }
}

function area(): Area {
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
function confine(pose: Position, size: Size, allowed: Area): Position {
  return {
    x: clamp(pose.x, allowed.left, allowed.right - size.width * pose.scale),
    y: clamp(pose.y, allowed.top, allowed.bottom - size.height * pose.scale),
    scale: pose.scale,
  };
}
function centre(rect: Area): Point {
  return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
}
function inArea(rect: Area, bounds: Area) {
  return rect.right > bounds.left && rect.left < bounds.right && rect.bottom > bounds.top && rect.top < bounds.bottom;
}
function clearance(pose: Position, box: Size, controls: DOMRect[]) {
  // The head is centred inside a transparent buffer. Leave a safety margin
  // around the opaque part and don't choose a resting point over any control.
  const padX = box.width * pose.scale * 0.14 - 7;
  const padY = box.height * pose.scale * 0.08 - 7;
  const body = { left: pose.x + padX, top: pose.y + padY,
    right: pose.x + box.width * pose.scale - padX, bottom: pose.y + box.height * pose.scale - padY };
  return !controls.some(rect => inArea(body, rect));
}

const stations = [
  { name: "stock", region: ".counter > .menu", landmark: "#stock-heading", bias: 1, dwell: 1600 },
  { name: "cashier", region: ".counter > .ledger", landmark: "#checkout-heading", bias: -1, dwell: 1050 },
  { name: "loot", region: ".counter > .loot", landmark: "#loot-heading", bias: -1, dwell: 1850 },
  { name: "journal", region: ".counter > .activity-log", landmark: "#activity-heading", bias: 1, dwell: 2300 },
] as const;

export function makeFlight(capsule: HTMLElement, changed: (phase: FlightPhase) => void, motion: FlightMotion) {
  let phase: FlightPhase = "hidden";
  let box = size();
  let bounds = area();
  let current: Position = { x: 0, y: 0, scale: 1 };
  let target = current;
  let presented = current;
  let turn: Turn | undefined;
  let grip: Grip | undefined;
  let gripIdle = 0;
  let observed: HTMLElement | undefined;
  let stationIndex = 0;
  let frame = 0;
  let last = 0;
  let vx = 0;
  let vy = 0;
  let previousVx = 0;
  let previousVy = 0;

  function size() {
    return { width: capsule.clientWidth, height: capsule.clientHeight };
  }
  function geometry() {
    box = size();
    bounds = area();
    const scale = Math.min(1, 86 / Math.max(1, box.height),
      (bounds.right - bounds.left) / Math.max(1, box.width), (bounds.bottom - bounds.top) / Math.max(1, box.height));
    const controls = Array.from(document.querySelectorAll(interactive), node => node.getBoundingClientRect())
      .filter(rect => rect.width && rect.height && inArea(rect, bounds));
    return { scale, controls };
  }
  function still() {
    vx = vy = previousVx = previousVy = 0;
    motion(0, 0, 0, 0, phase !== "hidden");
  }
  function setPhase(next: FlightPhase) {
    if (next === phase) return;
    phase = next;
    changed(next);
  }
  function show(pose: Position) {
    presented = pose;
    capsule.style.transform = "translate3d(" + pose.x.toFixed(2) + "px," + pose.y.toFixed(2) + "px,0) scale(" + pose.scale.toFixed(4) + ")";
  }
  function unqueue() {
    cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
  }
  function wake() {
    if (frame) return;
    if (!last) last = performance.now();
    frame = requestAnimationFrame(step);
  }
  function report(pose: Position, dt: number) {
    const x = (pose.x - presented.x + box.width * (pose.scale - presented.scale) / 2) / dt;
    const y = (pose.y - presented.y + box.height * (pose.scale - presented.scale) / 2) / dt;
    motion(x, y, (x - previousVx) / dt, (y - previousVy) / dt, true);
    previousVx = x;
    previousVy = y;
    show(pose);
    return { x, y };
  }
  function carry(now: number) {
    if (!grip) return;
    const dt = clamp((now - grip.movedAt) / 1000, 0.012, 0.09);
    current = confine({ x: grip.pointer.x - grip.offset.x, y: grip.pointer.y - grip.offset.y, scale: current.scale }, box, bounds);
    const observed = report(current, dt);
    const blend = 1 - Math.exp(-19 * dt);
    grip.speed.x += (observed.x - grip.speed.x) * blend;
    grip.speed.y += (observed.y - grip.speed.y) * blend;
    grip.movedAt = now;
  }
  function step(now: number) {
    frame = 0;
    const dt = Math.max(0.001, (now - last) / 1000);
    last = now;
    if (grip) { carry(now); last = 0; return; }
    const spring = phase === "watching" ? 10.5 : 6.9;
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
      scale: target.scale + (current.scale - target.scale) * Math.exp(-9 * dt),
    };
    const previous = current;
    current = confine(next, box, bounds);
    if (current.x !== next.x) vx = 0;
    if (current.y !== next.y) vy = 0;
    if (Math.abs(current.x - target.x) + Math.abs(current.y - target.y) + Math.abs(current.scale - target.scale) * 30 < 0.62
        && Math.abs(vx) + Math.abs(vy) < 14) {
      current = target;
      turn = undefined;
      still();
      last = 0;
      show(current);
      return;
    }
    let pose = current;
    if (turn) {
      // The centre drifts into a true turn, flattening the lane at both ends.
      const progress = clamp(((current.x - turn.start.x) * turn.ux + (current.y - turn.start.y) * turn.uy) / turn.length, 0, 1);
      const bend = turn.bend * Math.sin(Math.PI * progress) ** 2;
      pose = confine({ ...current, x: current.x - turn.uy * bend, y: current.y + turn.ux * bend }, box, bounds);
    }
    report(pose, dt);
    wake();
  }
  function go(pose: Position, next: FlightPhase, bend = 0) {
    if (phase === next && Math.abs(target.x - pose.x) + Math.abs(target.y - pose.y) + Math.abs(target.scale - pose.scale) < 0.1) return;
    target = pose;
    if (phase === "hidden") {
      current = target;
      show(current);
      setPhase(next);
    } else {
      current = confine(presented, box, bounds);
      const dx = pose.x - current.x;
      const dy = pose.y - current.y;
      const length = Math.hypot(dx, dy);
      turn = length > 64 && bend ? { start: current, ux: dx / length, uy: dy / length, length, bend } : undefined;
      setPhase(next);
      wake();
    }
  }
  function inspect(point: Point, pose: Position) {
    return { x: Math.tanh((point.x - pose.x - box.width * pose.scale / 2) / 86),
      y: Math.tanh((point.y - pose.y - box.height * pose.scale / 2) / 74) };
  }
  function drift() {
    if (grip) return;
    observed = undefined;
    const { scale, controls } = geometry();
    if (scale < 0.5 || !box.width || !box.height) { hide(); return; }
    const routeScale = scale * 0.92;
    const w = box.width * routeScale;
    const h = box.height * routeScale;
    for (let attempt = 0; attempt < stations.length; attempt++) {
      const station = stations[stationIndex++ % stations.length]!;
      const region = document.querySelector(station.region)?.getBoundingClientRect();
      const heading = document.querySelector(station.landmark)?.getBoundingClientRect();
      if (!region || !heading || !inArea(region, bounds)) continue;
      const y = clamp(heading.top + Math.min(heading.height, 45) / 2, bounds.top + h / 2, bounds.bottom - h / 2);
      const point = { x: clamp((heading.right + heading.left) / 2, region.left + 12, region.right - 12), y };
      const side = station.bias > 0 ? region.right - w - 24 : region.left + 24;
      const far = station.bias > 0 ? region.left + 25 : region.right - w - 25;
      // Look for ledges around the room's actual headings and service gaps,
      // not fixed percentages of the screen or the user's cursor position.
      const options = [
        [point.x + 23, y - h * 0.45], [point.x - w - 23, y - h * 0.45],
        [side, y - h * 0.45], [side, y - h - 15], [side, y + 31], [far, y + 26],
        [point.x - w / 2, y - h - 22], [point.x - w / 2, y + 32],
        [region.left + (region.width - w) * 0.62, y - h - 16],
      ].map(([x, top]) => confine({ x: x!, y: top!, scale: routeScale }, box, bounds));
      const chosen = options.find(pose => clearance(pose, box, controls) &&
        (phase === "hidden" || Math.hypot(presented.x - pose.x, presented.y - pose.y) > 48));
      if (!chosen) continue;
      capsule.dataset.station = station.name;
      const length = Math.hypot(presented.x - chosen.x, presented.y - chosen.y);
      go(chosen, "roaming", (stationIndex % 2 ? 1 : -1) * Math.min(48, length * 0.21));
      return { ...inspect(point, chosen), dwell: station.dwell + Math.min(650, Math.round(length * 0.85)) };
    }
    if (phase !== "hidden" && clearance(confine(target, box, bounds), box, controls)) go(confine(target, box, bounds), "roaming");
    else hide();
  }
  function approach(node: HTMLElement) {
    if (grip || !node.isConnected) return;
    const { scale, controls } = geometry();
    if (scale < 0.5 || !box.width || !box.height) return;
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height || !inArea(rect, bounds)) return;
    const point = centre(rect);
    const w = box.width * scale;
    const h = box.height * scale;
    const gap = 18;
    const raw = [[rect.right + gap, point.y - h / 2], [rect.left - w - gap, point.y - h / 2],
      [point.x - w / 2, rect.top - h - gap], [point.x - w / 2, rect.bottom + gap]];
    // Try nearby diagonal perches too, especially in densely packed rows.
    const options = raw.flatMap(([x, y], i) => [-38, 0, 38].map(shift => confine({
      x: x! + (i >= 2 ? shift : 0), y: y! + (i < 2 ? shift : 0), scale,
    }, box, bounds)));
    const distance = (pose: Position) => Math.hypot(pose.x + w / 2 - point.x, pose.y + h / 2 - point.y);
    const chosen = options.filter(pose => clearance(pose, box, controls) && distance(pose) > 38)
      .sort((a, b) => distance(a) - distance(b))[0];
    if (!chosen || distance(chosen) > Math.max(185, rect.width / 2 + w)) return;
    observed = node;
    delete capsule.dataset.station;
    go(chosen, "watching");
    return inspect(point, chosen);
  }
  function align() {
    if (phase === "hidden") return;
    if (grip) { box = size(); bounds = area(); wake(); return; }
    if (observed && controlAt(observed) && approach(observed)) return;
    const { controls } = geometry();
    const pose = confine(target, box, bounds);
    if (clearance(pose, box, controls)) go(pose, "roaming");
    else drift();
  }
  function grab(pointer: Point, canvas: DOMRect) {
    observed = undefined;
    delete capsule.dataset.station;
    unqueue();
    turn = undefined;
    box = size();
    bounds = area();
    current = confine({ x: canvas.left, y: canvas.top, scale: presented.scale }, box, bounds);
    grip = { pointer, offset: { x: pointer.x - current.x, y: pointer.y - current.y },
      speed: { x: 0, y: 0 }, movedAt: performance.now() };
    vx = vy = previousVx = previousVy = 0;
    show(current);
    setPhase("grabbed");
    motion(0, 0, 0, 0, true);
  }
  function drag(pointer: Point) {
    if (!grip) return;
    grip.pointer = pointer;
    clearTimeout(gripIdle);
    gripIdle = window.setTimeout(() => {
      if (!grip) return;
      grip.speed = { x: 0, y: 0 };
      previousVx = previousVy = 0;
      motion(0, 0, 0, 0, true);
    }, 140);
    wake();
  }
  function release() {
    if (!grip) return;
    const now = performance.now();
    if (frame) carry(now);
    unqueue();
    clearTimeout(gripIdle);
    const speed = now - grip.movedAt <= 140 ? grip.speed : { x: 0, y: 0 };
    grip = undefined;
    const bound = Math.min(1, 620 / Math.max(1, Math.hypot(speed.x, speed.y)));
    vx = speed.x * bound;
    vy = speed.y * bound;
    setPhase("roaming");
    go(confine({ x: current.x + vx * 0.14, y: current.y + vy * 0.14, scale: current.scale }, box, bounds), "roaming");
    if (Math.hypot(vx, vy) < 1) still();
  }
  function hide() {
    observed = undefined;
    grip = undefined;
    turn = undefined;
    delete capsule.dataset.station;
    clearTimeout(gripIdle);
    unqueue();
    setPhase("hidden");
    still();
  }
  function dispose() {
    clearTimeout(gripIdle);
    unqueue();
  }

  return { approach, drift, align, hide, grab, drag, release, dispose };
}
