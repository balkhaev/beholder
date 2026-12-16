import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { clearGrabTarget, controlAt, makeFlight, protectedTarget, type FlightPhase } from "./innkeeper-flight";
import type { InnkeeperMotion, InnkeeperRenderer } from "./innkeeper-renderer";
import "./innkeeper-portrait.css";

export type InnkeeperCue = { kind: InnkeeperMotion; at: number };
type Presentation = "unavailable" | "loading" | "live";
type DeviceInfo = Navigator & {
  deviceMemory?: number;
  connection?: EventTarget & { saveData?: boolean };
};

function allowMotion(reduced: MediaQueryList, device: DeviceInfo) {
  const cores = device.hardwareConcurrency;
  return !reduced.matches && !device.connection?.saveData &&
    (!cores || cores > 2) && (!device.deviceMemory || device.deviceMemory > 2) &&
    typeof WebGL2RenderingContext !== "undefined";
}

export function InnkeeperPortrait({ cue }: { cue: InnkeeperCue | null }) {
  const capsule = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  const engine = useRef<InnkeeperRenderer | null>(null);
  const recent = useRef<InnkeeperCue | null>(cue);
  const reactionTimer = useRef(0);
  const [eligible, setEligible] = useState(false);
  const [presentation, setPresentation] = useState<Presentation>("unavailable");
  const [phase, setPhase] = useState<FlightPhase>("hidden");
  const [reaction, setReaction] = useState<InnkeeperMotion | "idle">("idle");

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const fine = window.matchMedia("(any-pointer: fine)");
    const device = navigator as DeviceInfo;
    const refresh = () => setEligible(fine.matches && allowMotion(reduced, device));
    refresh();
    reduced.addEventListener("change", refresh);
    fine.addEventListener("change", refresh);
    device.connection?.addEventListener?.("change", refresh);
    return () => {
      reduced.removeEventListener("change", refresh);
      fine.removeEventListener("change", refresh);
      device.connection?.removeEventListener?.("change", refresh);
    };
  }, []);

  const play = useCallback((kind: InnkeeperMotion, at: number) => {
    setReaction(kind);
    engine.current?.react(kind, at);
    clearTimeout(reactionTimer.current);
    reactionTimer.current = window.setTimeout(() => setReaction("idle"), kind === "measure" ? 520 : 790);
  }, []);

  useEffect(() => () => clearTimeout(reactionTimer.current), []);

  useEffect(() => {
    recent.current = cue;
    if (cue) play(cue.kind, cue.at);
  }, [cue, play]);

  useEffect(() => {
    setPresentation("unavailable");
    setPhase("hidden");
    const overlay = capsule.current;
    const canvas = surface.current;
    if (!eligible || !overlay || !canvas) return;

    const abort = new AbortController();

    let focused = true;
    let attempted = false;
    let unavailable = false;
    let drawn = false;
    let pointerProtected = false;
    let wasActive = false;
    let flightPhase: FlightPhase = "hidden";
    let hovered: ReturnType<typeof controlAt>;
    let hoverTimer = 0;
    let roamTimer = 0;
    let grabPointer: number | undefined;
    let ignoredDropTarget: HTMLElement | undefined;
    let suppressedClick: { id: number; x: number; y: number; until: number } | undefined;
    let cancelIdle: (() => void) | undefined;
    let context: WebGL2RenderingContext | null = null;
    const liveTab = () => focused && document.visibilityState === "visible" && !abort.signal.aborted;
    const active = () => liveTab() && innerWidth >= 760 && !pointerProtected && !protectedTarget(document.activeElement);
    const canDraw = () => active() && (!drawn || flightPhase !== "hidden");
    const flight = makeFlight(overlay, next => {
      flightPhase = next;
      setPhase(next);
      if (next === "hidden") engine.current?.aim(0, 0);
      visibility();
    }, (vx, vy, ax, ay, airborne) => engine.current?.drive(vx, vy, ax, ay, airborne));

    function approach(node: HTMLElement) {
      const gaze = flight.approach(node);
      if (!gaze) return false;
      engine.current?.aim(gaze.x, gaze.y);
      return true;
    }

    function roamAfter(delay: number) {
      clearTimeout(roamTimer);
      if (!active() || !drawn || unavailable || hovered || grabPointer !== undefined) return;
      roamTimer = window.setTimeout(() => {
        if (!active() || hovered || grabPointer !== undefined) return;
        const stop = flight.drift();
        engine.current?.aim(stop?.x ?? 0, stop?.y ?? 0);
        roamAfter(stop?.dwell ?? 1750);
      }, delay);
    }

    function setHover(next: ReturnType<typeof controlAt>) {
      if (hovered?.node === next?.node) return;
      clearTimeout(hoverTimer);
      hovered = next;
      if (!next) { roamAfter(580); return; }
      clearTimeout(roamTimer);
      hoverTimer = window.setTimeout(() => {
        if (!active() || !drawn || hovered?.node !== next.node || !controlAt(next.node) ||
            !next.node.matches(":hover") || !approach(next.node)) {
          hovered = undefined;
          roamAfter(520);
        }
      }, 240);
    }

    function recheck() {
      if (!active()) {
        wasActive = false;
        endGrab(undefined, true);
        clearTimeout(hoverTimer);
        clearTimeout(roamTimer);
        hovered = undefined;
        flight.hide();
        visibility();
        return;
      }
      const resumed = !wasActive;
      wasActive = true;
      flight.align();
      visibility();
      if (resumed && flightPhase === "hidden") roamAfter(220);
    }

    // Only enter/exit of real controls matters. Mouse coordinates in the
    // background are never captured or used as a destination.
    function pointerTarget(node: EventTarget | null) {
      const wasProtected = pointerProtected;
      pointerProtected = protectedTarget(node);
      if (pointerProtected || wasProtected) recheck();
      if (active() && drawn && !unavailable) {
        const next = controlAt(node);
        // Ending capture can synthesize pointerover on the control underneath
        // the drop. Don't turn that into a new hover and cancel the return leg.
        if (ignoredDropTarget && next?.node === ignoredDropTarget) return;
        ignoredDropTarget = undefined;
        setHover(next);
      }
    }
    function pointerOver(event: PointerEvent) {
      if (event.pointerType === "mouse" && grabPointer === undefined) pointerTarget(event.target);
    }
    function pointerOut(event: PointerEvent) {
      if (event.pointerType === "mouse" && grabPointer === undefined) pointerTarget(event.relatedTarget);
    }
    function click(event: MouseEvent) {
      if (event.isTrusted && event.detail > 0 && suppressedClick && performance.now() <= suppressedClick.until &&
          ("pointerId" in event ? event.pointerId === suppressedClick.id
            : Math.hypot(event.clientX - suppressedClick.x, event.clientY - suppressedClick.y) < 8)) {
        suppressedClick = undefined;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (!event.isTrusted || event.button !== 0 || !active() || !drawn || unavailable || grabPointer !== undefined) return;
      const hit = controlAt(event.target);
      if (!hit) return;
      approach(hit.node);
      if (hit.kind === "inspect" || hit.kind === "caution" || hit.kind === "refresh") play(hit.kind, performance.now());
      // Selection, quantity, purchases, loot, and confirmed reset react to
      // their real app events rather than the fact that a button was pressed.
    }
    function beginGrab(event: PointerEvent) {
      suppressedClick = undefined;
      ignoredDropTarget = undefined;
      if (!event.isTrusted || !event.isPrimary || event.pointerType !== "mouse" || event.button !== 0 ||
          grabPointer !== undefined || !active() || !drawn || flightPhase === "hidden" ||
          !clearGrabTarget(event.target) || !engine.current?.hits(event.clientX, event.clientY)) return;
      // The layer never participates in ordinary hit-testing. Capture is only
      // requested after the real mesh hit, and only for this left-mouse drag.
      try { overlay!.setPointerCapture(event.pointerId); } catch { return; }
      grabPointer = event.pointerId;
      clearTimeout(hoverTimer);
      clearTimeout(roamTimer);
      hovered = undefined;
      document.documentElement.dataset.beholderGrab = "";
      flight.grab({ x: event.clientX, y: event.clientY }, canvas!.getBoundingClientRect());
      engine.current.aim(0, 0);
      event.preventDefault();
      event.stopPropagation();
    }
    function drag(event: PointerEvent) {
      if (event.pointerId !== grabPointer) return;
      const outside = event.clientX < 0 || event.clientY < 0 || event.clientX >= innerWidth || event.clientY >= innerHeight;
      pointerProtected = protectedTarget(document.elementFromPoint(event.clientX, event.clientY));
      if (outside || pointerProtected || !(event.buttons & 1)) {
        endGrab(event, outside || pointerProtected);
        return;
      }
      flight.drag({ x: event.clientX, y: event.clientY });
      event.preventDefault();
    }
    function endGrab(event?: PointerEvent, cancel = false) {
      if (grabPointer === undefined || (event && event.pointerId !== grabPointer)) return;
      const id = grabPointer;
      grabPointer = undefined;
      delete document.documentElement.dataset.beholderGrab;
      if (event) {
        suppressedClick = { id, x: event.clientX, y: event.clientY, until: performance.now() + 450 };
        ignoredDropTarget = controlAt(document.elementFromPoint(event.clientX, event.clientY))?.node;
      }
      if (cancel) {
        if (!active()) wasActive = false;
        flight.hide();
      } else flight.release();
      roamAfter(cancel ? 420 : 580);
      if (overlay!.hasPointerCapture(id)) overlay!.releasePointerCapture(id);
    }
    function release(event: PointerEvent) {
      if (event.pointerId !== grabPointer) return;
      endGrab(event);
      event.preventDefault();
      event.stopPropagation();
    }
    function cancel(event: PointerEvent) { endGrab(event, true); }
    function pressed(event: KeyboardEvent) {
      if (event.key === "Escape" && grabPointer !== undefined) endGrab(undefined, true);
    }

    function blur() {
      focused = false;
      recheck();
    }
    function refocus() {
      focused = true;
      pointerProtected = false;
      recheck();
    }

    function load() {
      cancelIdle = undefined;
      if (!active() || attempted) return;
      attempted = true;
      try {
        context = canvas!.getContext("webgl2", { alpha: true, antialias: true, powerPreference: "low-power" });
      } catch { /* Decorative companion stays absent when WebGL is unavailable. */ }
      if (!context) { unavailable = true; flight.hide(); return; }
      const gl = context;
      setPresentation("loading");
      void import("./innkeeper-renderer").then(async ({ makeInnkeeper }) => {
        if (abort.signal.aborted) return;
        const renderer = await makeInnkeeper({
          host: overlay!, canvas: canvas!, context: gl, signal: abort.signal,
          onReady: () => {
            if (abort.signal.aborted) return;
            drawn = true;
            setPresentation("live");
            visibility();
            const actual = controlAt([...document.querySelectorAll(":hover")].at(-1) ?? null);
            if (actual) setHover(actual);
            else roamAfter(180);
          },
          onLost: () => {
            if (abort.signal.aborted) return;
            engine.current = null;
            unavailable = true;
            drawn = false;
            flight.hide();
            setPresentation("unavailable");
          },
        });
        if (abort.signal.aborted) {
          renderer.dispose();
          return;
        }
        engine.current = renderer;
        if (recent.current && performance.now() - recent.current.at < 650) renderer.react(recent.current.kind, recent.current.at);
        renderer.setVisible(canDraw());
      }).catch(() => {
        if (!gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext();
        if (!abort.signal.aborted) {
          unavailable = true;
          flight.hide();
          setPresentation("unavailable");
        }
      });
    }

    function visibility() {
      engine.current?.setVisible(canDraw());
      if (!active()) {
        cancelIdle?.();
        cancelIdle = undefined;
        return;
      }
      if (attempted || cancelIdle) return;
      if (typeof window.requestIdleCallback === "function") {
        const handle = window.requestIdleCallback(load, { timeout: 1250 });
        cancelIdle = () => window.cancelIdleCallback(handle);
      } else {
        const handle = window.setTimeout(load, 160);
        cancelIdle = () => window.clearTimeout(handle);
      }
    }
    function protectionChanged() {
      pointerProtected = protectedTarget([...document.querySelectorAll(":hover")].at(-1) ?? null);
      recheck();
    }
    const sidebar = document.querySelector(".trace-sidebar");
    const dock = new MutationObserver(protectionChanged);
    if (sidebar) dock.observe(sidebar, { attributes: true, attributeFilter: ["hidden", "data-collapsed"] });
    document.querySelectorAll("dialog").forEach(dialog => dock.observe(dialog, { attributes: true, attributeFilter: ["open"] }));
    document.addEventListener("visibilitychange", recheck);
    document.addEventListener("click", click, { capture: true, passive: true });
    document.addEventListener("focusin", protectionChanged);
    document.addEventListener("close", protectionChanged, true);
    window.addEventListener("pointerover", pointerOver, { passive: true });
    window.addEventListener("pointerout", pointerOut, { passive: true });
    window.addEventListener("pointerdown", beginGrab, true);
    window.addEventListener("pointermove", drag, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", cancel, true);
    overlay.addEventListener("lostpointercapture", cancel);
    window.addEventListener("keydown", pressed);
    window.addEventListener("scroll", recheck, { passive: true });
    window.addEventListener("resize", recheck);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", refocus);
    visibility();
    return () => {
      abort.abort();
      endGrab(undefined, true);
      cancelIdle?.();
      clearTimeout(hoverTimer);
      clearTimeout(roamTimer);
      dock.disconnect();
      flight.dispose();
      document.removeEventListener("visibilitychange", recheck);
      document.removeEventListener("click", click, true);
      document.removeEventListener("focusin", protectionChanged);
      document.removeEventListener("close", protectionChanged, true);
      window.removeEventListener("pointerover", pointerOver);
      window.removeEventListener("pointerout", pointerOut);
      window.removeEventListener("pointerdown", beginGrab, true);
      window.removeEventListener("pointermove", drag, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", cancel, true);
      overlay.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("keydown", pressed);
      window.removeEventListener("scroll", recheck);
      window.removeEventListener("resize", recheck);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", refocus);
      if (engine.current) engine.current.dispose();
      else if (context && !context.isContextLost()) context.getExtension("WEBGL_lose_context")?.loseContext();
      engine.current = null;
    };
  }, [eligible, play]);

  if (!eligible || typeof document === "undefined") return null;
  return createPortal(
    <div ref={capsule} className="innkeeper-flight" data-testid="beholder-flight" data-presentation={presentation}
      data-flight={phase} data-reaction={reaction} aria-hidden="true">
      <canvas ref={surface} className="innkeeper-canvas" data-testid="beholder-canvas" />
    </div>,
    document.body,
  );
}
