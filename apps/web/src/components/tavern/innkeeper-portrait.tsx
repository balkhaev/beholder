import { useEffect, useRef, useState } from "react";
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
  const surface = useRef<HTMLCanvasElement>(null);
  const engine = useRef<InnkeeperRenderer | null>(null);
  const recent = useRef<InnkeeperCue | null>(cue);
  const [eligible, setEligible] = useState(false);
  const [presentation, setPresentation] = useState<Presentation>("static");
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

  useEffect(() => {
    recent.current = cue;
    if (!cue) return;
    setReaction(cue.kind);
    engine.current?.react(cue.kind, cue.at);
    const timer = window.setTimeout(() => setReaction("idle"), 790);
    return () => window.clearTimeout(timer);
  }, [cue]);

  useEffect(() => {
    setPresentation("static");
    const box = host.current;
    const canvas = surface.current;
    if (!eligible || !box || !canvas) return;

    const abort = new AbortController();
    const fine = window.matchMedia("(any-pointer: fine)");
    let inView = typeof IntersectionObserver === "undefined";
    let attempted = false;
    let cancelIdle: (() => void) | undefined;
    let context: WebGL2RenderingContext | null = null;
    const canDraw = () => inView && document.visibilityState === "visible" && !abort.signal.aborted;

    function point(event: PointerEvent) {
      if (!canDraw() || !fine.matches || event.pointerType !== "mouse" || !engine.current) return;
      const rect = box!.getBoundingClientRect();
      engine.current.aim(
        Math.tanh((event.clientX - rect.x - rect.width / 2) / Math.max(160, window.innerWidth * 0.26)),
        Math.tanh((event.clientY - rect.y - rect.height / 2) / 145),
      );
    }
    function neutral() { engine.current?.aim(0, 0); }

    function load() {
      cancelIdle = undefined;
      if (!canDraw() || attempted) return;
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
          host: box!, canvas: canvas!, context: gl, signal: abort.signal,
          onReady: () => { if (!abort.signal.aborted) setPresentation("live"); },
          onLost: () => {
            engine.current = null;
            if (!abort.signal.aborted) setPresentation("static");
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
      if (!canDraw()) {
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

    const intersection = typeof IntersectionObserver === "undefined" ? undefined
      : new IntersectionObserver(([entry]) => { inView = !!entry?.isIntersecting; visibility(); });
    intersection?.observe(box);
    document.addEventListener("visibilitychange", visibility);
    document.documentElement.addEventListener("pointerleave", neutral);
    window.addEventListener("pointermove", point, { passive: true });
    window.addEventListener("blur", neutral);
    fine.addEventListener("change", neutral);
    visibility();
    return () => {
      abort.abort();
      cancelIdle?.();
      intersection?.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      document.documentElement.removeEventListener("pointerleave", neutral);
      window.removeEventListener("pointermove", point);
      window.removeEventListener("blur", neutral);
      fine.removeEventListener("change", neutral);
      if (engine.current) engine.current.dispose();
      else if (context && !context.isContextLost()) context.getExtension("WEBGL_lose_context")?.loseContext();
      engine.current = null;
    };
  }, [eligible]);

  return (
    <div ref={host} className="innkeeper-portrait" data-testid="beholder-portrait" data-presentation={presentation}
      data-reaction={reaction} aria-hidden="true">
      <img className="innkeeper-poster" data-testid="beholder-poster" src="/beholder/portrait.webp"
        alt="" width="256" height="256" decoding="async" draggable={false} />
      {eligible && <canvas ref={surface} className="innkeeper-canvas" data-testid="beholder-canvas" />}
    </div>
  );
}
