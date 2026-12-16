export type FlightPhase = "hidden" | "roaming" | "watching";
export type FlightMotion = (vx: number, vy: number, ax: number, ay: number, airborne: boolean) => void;
export type AttentionKind = "item" | "guest" | "quantity" | "pay" | "loot" | "inspect" | "caution" | "refresh";
type Attention = { node: HTMLElement; kind: AttentionKind };
type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Area = { left: number; top: number; right: number; bottom: number };
type Position = Point & { scale: number };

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

const patrol: Array<readonly [number, number]> = [
  [0.95, 0.21], [0.09, 0.14], [0.91, 0.7], [0.08, 0.79], [0.52, 0.09], [0.92, 0.46], [0.09, 0.52],
];

export function makeFlight(capsule: HTMLElement, changed: (phase: FlightPhase) => void, motion: FlightMotion) {
  let phase: FlightPhase = "hidden";
  let box = size();
  let bounds = area();
  let current: Position = { x: 0, y: 0, scale: 1 };
  let target = current;
  let observed: HTMLElement | undefined;
  let patrolIndex = 0;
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
  function step(now: number) {
    frame = 0;
    const dt = Math.max(0.001, (now - last) / 1000);
    last = now;
    const spring = phase === "watching" ? 11 : 7.5;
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
      still();
      last = 0;
    } else {
      const x = (current.x - previous.x + box.width * (current.scale - previous.scale) / 2) / dt;
      const y = (current.y - previous.y + box.height * (current.scale - previous.scale) / 2) / dt;
      motion(x, y, (x - previousVx) / dt, (y - previousVy) / dt, true);
      previousVx = x;
      previousVy = y;
      wake();
    }
    show(current);
  }
  function go(pose: Position, next: FlightPhase) {
    if (phase === next && Math.abs(target.x - pose.x) + Math.abs(target.y - pose.y) + Math.abs(target.scale - pose.scale) < 0.1) return;
    target = pose;
    if (phase === "hidden") {
      current = target;
      show(current);
      setPhase(next);
    } else {
      current = confine(current, box, bounds);
      setPhase(next);
      wake();
    }
  }
  function drift() {
    observed = undefined;
    const { scale, controls } = geometry();
    if (scale < 0.5 || !box.width || !box.height) { hide(); return; }
    for (let attempt = 0; attempt < patrol.length; attempt++) {
      const [x, y] = patrol[patrolIndex++ % patrol.length]!;
      const pose = confine({ x: bounds.left + (bounds.right - bounds.left) * x - box.width * scale / 2,
        y: bounds.top + (bounds.bottom - bounds.top) * y - box.height * scale / 2, scale }, box, bounds);
      if (clearance(pose, box, controls) && (phase === "hidden" || Math.hypot(current.x - pose.x, current.y - pose.y) > 85)) {
        go(pose, "roaming");
        return;
      }
    }
    if (phase !== "hidden" && clearance(confine(target, box, bounds), box, controls)) go(confine(target, box, bounds), "roaming");
    else hide();
  }
  function approach(node: HTMLElement) {
    if (!node.isConnected) return;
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
    go(chosen, "watching");
    return { x: Math.tanh((point.x - chosen.x - w / 2) / 86), y: Math.tanh((point.y - chosen.y - h / 2) / 74) };
  }
  function align() {
    if (phase === "hidden") return;
    if (observed && controlAt(observed) && approach(observed)) return;
    const { controls } = geometry();
    const pose = confine(target, box, bounds);
    if (clearance(pose, box, controls)) go(pose, "roaming");
    else drift();
  }
  function hide() {
    observed = undefined;
    unqueue();
    setPhase("hidden");
    still();
  }

  return { approach, drift, align, hide, dispose: unqueue };
}
