import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { controlAt, makeFlight, protectedTarget, type FlightPhase } from "./innkeeper-flight";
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
    let sweep = 0;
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
      if (!active() || !drawn || unavailable || hovered) return;
      roamTimer = window.setTimeout(() => {
        if (!active() || hovered) return;
        engine.current?.aim(0, 0);
        flight.drift();
        roamAfter(3650 + (sweep++ % 3) * 650);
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
      if (active() && drawn && !unavailable) setHover(controlAt(node));
    }
    function pointerOver(event: PointerEvent) {
      if (event.pointerType === "mouse") pointerTarget(event.target);
    }
    function pointerOut(event: PointerEvent) {
      if (event.pointerType === "mouse") pointerTarget(event.relatedTarget);
    }
    function click(event: MouseEvent) {
      if (!event.isTrusted || event.button !== 0 || !active() || !drawn || unavailable) return;
      const hit = controlAt(event.target);
      if (!hit) return;
      approach(hit.node);
      if (hit.kind === "inspect" || hit.kind === "caution" || hit.kind === "refresh") play(hit.kind, performance.now());
      // Selection, quantity, purchases, loot, and confirmed reset react to
      // their real app events rather than the fact that a button was pressed.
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
    window.addEventListener("scroll", recheck, { passive: true });
    window.addEventListener("resize", recheck);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", refocus);
    visibility();
    return () => {
      abort.abort();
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
