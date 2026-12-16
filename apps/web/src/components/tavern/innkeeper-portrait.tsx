import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { allowFlightTarget, makeFlight, mousePoint, type FlightPhase } from "./innkeeper-flight";
import type { InnkeeperMotion, InnkeeperRenderer } from "./innkeeper-renderer";
import "./innkeeper-portrait.css";

export type InnkeeperCue = { kind: InnkeeperMotion; at: number };
type Presentation = "static" | "loading" | "live";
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
  const host = useRef<HTMLDivElement>(null);
  const capsule = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  const engine = useRef<InnkeeperRenderer | null>(null);
  const recent = useRef<InnkeeperCue | null>(cue);
  const reactionTimer = useRef(0);
  const [eligible, setEligible] = useState(false);
  const [presentation, setPresentation] = useState<Presentation>("static");
  const [phase, setPhase] = useState<FlightPhase>("parked");
  const [reaction, setReaction] = useState<InnkeeperMotion | "idle">("idle");

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const device = navigator as DeviceInfo;
    const refresh = () => setEligible(allowMotion(reduced, device));
    refresh();
    reduced.addEventListener("change", refresh);
    device.connection?.addEventListener?.("change", refresh);
    return () => {
      reduced.removeEventListener("change", refresh);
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
    setPresentation("static");
    setPhase("parked");
    const box = host.current;
    const overlay = capsule.current;
    const canvas = surface.current;
    if (!eligible || !box || !overlay || !canvas) return;

    const abort = new AbortController();
    const fine = window.matchMedia("(any-pointer: fine)");
    let inView = typeof IntersectionObserver === "undefined";
    let focused = true;
    let attempted = false;
    let drawn = false;
    let flightPhase: FlightPhase = "parked";
    let cancelIdle: (() => void) | undefined;
    let context: WebGL2RenderingContext | null = null;
    const liveTab = () => focused && document.visibilityState === "visible" && !abort.signal.aborted;
    const canDraw = () => liveTab() && (inView || flightPhase !== "parked");
    const flight = makeFlight(box, overlay, next => {
      flightPhase = next;
      setPhase(next);
      if (next === "parked") engine.current?.aim(0, 0);
      visibility();
    }, (vx, vy, ax, ay, airborne) => engine.current?.drive(vx, vy, ax, ay, airborne));

    function follow(event: MouseEvent) {
      const gaze = flight.follow(mousePoint(event));
      engine.current?.aim(gaze?.x ?? 0, gaze?.y ?? 0);
    }
    function point(event: PointerEvent) {
      if (!liveTab() || !fine.matches || event.pointerType !== "mouse" || !drawn) return;
      if (!allowFlightTarget(event.target)) { shelter(); return; }
      follow(event);
    }
    function click(event: MouseEvent) {
      if (!liveTab() || !fine.matches || !drawn || !event.isTrusted || event.button !== 0 || !event.detail ||
          ("pointerType" in event && event.pointerType !== "" && event.pointerType !== "mouse")) return;
      if (!allowFlightTarget(event.target)) { shelter(); return; }
      follow(event);
      play("click", performance.now());
    }
    function neutral() {
      flight.park();
      engine.current?.aim(0, 0);
    }
    function shelter() {
      flight.park(true);
      engine.current?.aim(0, 0);
    }
    function blur() {
      focused = false;
      flight.park(true);
      visibility();
    }
    function refocus() {
      focused = true;
      flight.align();
      visibility();
    }

    function load() {
      cancelIdle = undefined;
      if (!inView || !liveTab() || attempted) return;
      attempted = true;
      try {
        context = canvas!.getContext("webgl2", { alpha: true, antialias: true, powerPreference: "low-power" });
      } catch { /* Missing driver or blocked canvas: keep the raster portrait. */ }
      if (!context) return;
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
          },
          onLost: () => {
            if (abort.signal.aborted) return;
            engine.current = null;
            drawn = false;
            flight.park(true);
            setPresentation("static");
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
        if (!abort.signal.aborted) setPresentation("static");
      });
    }

    function visibility() {
      engine.current?.setVisible(canDraw());
      overlay!.style.visibility = canDraw() ? "" : "hidden";
      if (!inView || !liveTab()) {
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
      if (document.visibilityState !== "visible") flight.park(true);
      else flight.align();
      visibility();
    }

    const intersection = typeof IntersectionObserver === "undefined" ? undefined
      : new IntersectionObserver(([entry]) => { inView = !!entry?.isIntersecting; visibility(); });
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(flight.align);
    const sidebar = document.querySelector(".trace-sidebar");
    const dock = sidebar && typeof MutationObserver !== "undefined"
      ? new MutationObserver(flight.align) : undefined;
    if (sidebar) dock?.observe(sidebar, { attributes: true, attributeFilter: ["hidden", "data-collapsed"] });
    intersection?.observe(box);
    resize?.observe(box);
    document.addEventListener("visibilitychange", tabChanged);
    document.addEventListener("click", click, { capture: true, passive: true });
    document.documentElement.addEventListener("pointerleave", neutral);
    window.addEventListener("pointermove", point, { passive: true });
    window.addEventListener("scroll", flight.align, { passive: true });
    window.addEventListener("resize", flight.align);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", refocus);
    fine.addEventListener("change", neutral);
    visibility();
    return () => {
      abort.abort();
      cancelIdle?.();
      intersection?.disconnect();
      resize?.disconnect();
      dock?.disconnect();
      flight.dispose();
      document.removeEventListener("visibilitychange", tabChanged);
      document.removeEventListener("click", click, true);
      document.documentElement.removeEventListener("pointerleave", neutral);
      window.removeEventListener("pointermove", point);
      window.removeEventListener("scroll", flight.align);
      window.removeEventListener("resize", flight.align);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", refocus);
      fine.removeEventListener("change", neutral);
      if (engine.current) engine.current.dispose();
      else if (context && !context.isContextLost()) context.getExtension("WEBGL_lose_context")?.loseContext();
      engine.current = null;
    };
  }, [eligible, play]);

  return (
    <>
      <div ref={host} className="innkeeper-portrait" data-testid="beholder-portrait" data-presentation={presentation}
        data-flight={phase} data-reaction={reaction} aria-hidden="true">
        <img className="innkeeper-poster" data-testid="beholder-poster" src="/beholder/portrait.webp"
          alt="" width="256" height="256" decoding="async" draggable={false} />
      </div>
      {eligible && typeof document !== "undefined" && createPortal(
        <div ref={capsule} className="innkeeper-flight" data-testid="beholder-flight" data-presentation={presentation}
          data-flight={phase} data-reaction={reaction} aria-hidden="true">
          <canvas ref={surface} className="innkeeper-canvas" data-testid="beholder-canvas" />
        </div>,
        document.body,
      )}
    </>
  );
}
