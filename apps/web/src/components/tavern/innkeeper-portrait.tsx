import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { allowFlightTarget, makeFlight, mousePoint, type FlightPhase } from "./innkeeper-flight";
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
    reactionTimer.current = window.setTimeout(() => setReaction("idle"), kind === "click" ? 420 : 790);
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
    let flightPhase: FlightPhase = "hidden";
    let cancelIdle: (() => void) | undefined;
    let context: WebGL2RenderingContext | null = null;
    const liveTab = () => focused && document.visibilityState === "visible" && !abort.signal.aborted;
    const canDraw = () => liveTab() && (!drawn || flightPhase === "tracking");
    const flight = makeFlight(overlay, next => {
      flightPhase = next;
      setPhase(next);
      if (next === "hidden") engine.current?.aim(0, 0);
      visibility();
    }, (vx, vy, ax, ay, airborne) => engine.current?.drive(vx, vy, ax, ay, airborne));

    function follow(event: MouseEvent) {
      const gaze = flight.follow(mousePoint(event));
      engine.current?.aim(gaze?.x ?? 0, gaze?.y ?? 0);
    }
    function point(event: PointerEvent) {
      if (!liveTab() || unavailable || event.pointerType !== "mouse") return;
      if (!allowFlightTarget(event.target)) { shelter(); return; }
      follow(event);
    }
    function click(event: MouseEvent) {
      if (!liveTab() || !drawn || !event.isTrusted || event.button !== 0 || !event.detail ||
          ("pointerType" in event && event.pointerType !== "" && event.pointerType !== "mouse")) return;
      if (!allowFlightTarget(event.target)) { shelter(); return; }
      follow(event);
      play("click", performance.now());
    }
    function shelter() {
      flight.hide();
    }
    function focusIn(event: FocusEvent) {
      if (!allowFlightTarget(event.target)) shelter();
    }
    function blur() {
      focused = false;
      flight.hide();
      visibility();
    }
    function refocus() {
      focused = true;
      flight.align();
      visibility();
    }

    function load() {
      cancelIdle = undefined;
      if (!liveTab() || attempted) return;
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
      if (!liveTab()) {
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
    function tabChanged() {
      if (document.visibilityState !== "visible") flight.hide();
      else flight.align();
      visibility();
    }

    const sidebar = document.querySelector(".trace-sidebar");
    const dock = sidebar && typeof MutationObserver !== "undefined"
      ? new MutationObserver(flight.align) : undefined;
    if (sidebar) dock?.observe(sidebar, { attributes: true, attributeFilter: ["hidden", "data-collapsed"] });
    document.addEventListener("visibilitychange", tabChanged);
    document.addEventListener("click", click, { capture: true, passive: true });
    document.addEventListener("focusin", focusIn);
    document.documentElement.addEventListener("pointerleave", shelter);
    window.addEventListener("pointermove", point, { passive: true });
    window.addEventListener("scroll", flight.align, { passive: true });
    window.addEventListener("resize", flight.align);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", refocus);
    visibility();
    return () => {
      abort.abort();
      cancelIdle?.();
      dock?.disconnect();
      flight.dispose();
      document.removeEventListener("visibilitychange", tabChanged);
      document.removeEventListener("click", click, true);
      document.removeEventListener("focusin", focusIn);
      document.documentElement.removeEventListener("pointerleave", shelter);
      window.removeEventListener("pointermove", point);
      window.removeEventListener("scroll", flight.align);
      window.removeEventListener("resize", flight.align);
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
