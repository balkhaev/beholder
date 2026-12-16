import {
  ACESFilmicToneMapping, DirectionalLight, Euler, HemisphereLight, Material, MathUtils, Mesh,
  Object3D, OrthographicCamera, Quaternion, Scene, Texture, WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

export type InnkeeperMotion = "selected" | "paid" | "loot" | "error" | "click";
export type InnkeeperRenderer = {
  aim(x: number, y: number): void;
  react(kind: InnkeeperMotion, at: number): void;
  setVisible(visible: boolean): void;
  dispose(): void;
};
const modelUrl = "/beholder/mascot.glb";
// Same camera as the offline transparent fallback from the rigged mesh.
const cameraTarget = [0.018549, 0.167209, 0.006891] as const;
const frameSize = 0.29542;

function releaseModel(model: Object3D) {
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const geometries = new Set<Mesh["geometry"]>();
  const bitmaps = new Set<ImageBitmap>();
  model.traverse(object => {
    if (!(object instanceof Mesh)) return;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material);
    }
  });
  geometries.forEach(geometry => geometry.dispose());
  materials.forEach(material => {
    for (const resource of Object.values(material)) {
      if (resource instanceof Texture) textures.add(resource);
    }
    material.dispose();
  });
  textures.forEach(texture => {
    if (typeof ImageBitmap !== "undefined" && texture.source.data instanceof ImageBitmap) bitmaps.add(texture.source.data);
    texture.dispose();
  });
  bitmaps.forEach(bitmap => bitmap.close());
}

function rig(model: Object3D, name: string) {
  const node = model.getObjectByName(name);
  if (!node) throw new Error("Missing portrait rig");
  return { node, rest: node.quaternion.clone(), y: node.position.y, scaleY: node.scale.y };
}

export async function makeInnkeeper({
  host, canvas, context, signal, onReady, onLost,
}: {
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  context: WebGL2RenderingContext;
  signal: AbortSignal;
  onReady: () => void;
  onLost: () => void;
}): Promise<InnkeeperRenderer> {
  const response = await fetch(modelUrl, { signal, mode: "same-origin", credentials: "same-origin" });
  if (!response.ok) throw new Error("Portrait is unavailable");
  const buffer = await response.arrayBuffer();
  signal.throwIfAborted();
  const { scene: model } = await new GLTFLoader().parseAsync(buffer, "/beholder/");
  let renderer: WebGLRenderer | undefined;
  try {
    signal.throwIfAborted();
    const body = rig(model, "MascotPivot");
    const gaze = rig(model, "GazePivot_Main");
    const stalks = ["Left", "Top", "Right"].map(side => rig(model, "StalkPivot_" + side));
    const plinth = model.getObjectByName("PlinthPivot");
    if (plinth) plinth.visible = false;
    renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true, powerPreference: "low-power" });

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 5);
    const distance = 0.86 / Math.hypot(0.32, 0.13, 1);
    camera.position.set(cameraTarget[0] + 0.32 * distance, cameraTarget[1] + 0.13 * distance, cameraTarget[2] + distance);
    camera.lookAt(...cameraTarget);
    scene.add(model, new HemisphereLight("#fff1d2", "#66574a", 1.85));
    const key = new DirectionalLight("#ffe4bd", 3);
    key.position.set(1, 2, 1.5);
    const rim = new DirectionalLight("#fed39c", 1.25);
    rim.position.set(-1.5, 0.8, -0.3);
    scene.add(key, rim);
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;

    const angle = new Euler(0, 0, 0, "YXZ");
    const delta = new Quaternion();
    function turn(target: ReturnType<typeof rig>, pitch: number, yaw: number, roll = 0) {
      angle.set(pitch, yaw, roll, "YXZ");
      target.node.quaternion.copy(target.rest).multiply(delta.setFromEuler(angle));
    }

    let disposed = false;
    let visible = false;
    let sized = false;
    let displayed = false;
    let frame = 0;
    let last = 0;
    let aimX = 0;
    let aimY = 0;
    let x = 0;
    let y = 0;
    let reaction: { kind: InnkeeperMotion; at: number } | null = null;
    const reduceFrame = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
    };

    function wake() {
      if (visible && !disposed && sized && !frame) frame = requestAnimationFrame(draw);
    }

    const resize = () => {
      const width = Math.floor(host.clientWidth);
      const height = Math.floor(host.clientHeight);
      sized = width > 0 && height > 0;
      if (!sized || !renderer) return;
      const aspect = width / height;
      const halfHeight = frameSize / (2 * Math.min(aspect, 1));
      camera.left = -halfHeight * aspect;
      camera.right = halfHeight * aspect;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.updateProjectionMatrix();
      renderer.setDrawingBufferSize(width, height, Math.min(window.devicePixelRatio || 1, 1.4));
      wake();
    };

    function draw(now: number) {
      frame = 0;
      if (!visible || disposed || !renderer) return;
      const step = last ? Math.min((now - last) / 1000, 0.05) : 1 / 60;
      last = now;
      x = MathUtils.damp(x, aimX, 10, step);
      y = MathUtils.damp(y, aimY, 10, step);
      const kind = reaction?.kind;
      const t = reaction ? Math.max(0, (now - reaction.at) / (kind === "click" ? 420 : 790)) : 1;
      const lift = t < 1 ? Math.sin(Math.PI * t) : 0;
      const blink = kind === "click" && t < 0.6 ? Math.sin(Math.PI * t / 0.6) ** 2 : 0;
      const nod = kind === "paid" ? 0.15 * lift : kind === "selected" ? 0.056 * lift : kind === "click" ? 0.086 * lift : 0;
      const tilt = kind === "error" ? Math.sin(t * Math.PI * 3) * 0.052 * lift : kind === "loot" ? 0.066 * lift : 0;
      const height = kind === "loot" ? 0.008 : kind === "paid" ? 0.004 : kind === "click" ? 0.010 : 0;
      body.node.position.y = body.y + height * lift;
      turn(body, -y * 0.023 + nod, x * 0.057, tilt);
      gaze.node.scale.y = gaze.scaleY * (1 - 0.56 * blink);
      turn(gaze, -y * 0.065, x * 0.10);
      stalks.forEach((stalk, index) => turn(stalk, -y * 0.022 - 0.026 * lift, x * (0.028 + 0.009 * index), tilt * (index - 1) * 0.48));
      try {
        renderer.render(scene, camera);
      } catch {
        lose();
        return;
      }
      if (!displayed) {
        displayed = true;
        onReady();
      }
      if (Math.abs(x - aimX) + Math.abs(y - aimY) >= 0.004 || t < 1) wake();
      else last = 0;
    }

    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
    function dispose() {
      if (disposed) return;
      disposed = true;
      reduceFrame();
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      canvas.removeEventListener("webglcontextlost", lose);
      releaseModel(model);
      renderer?.dispose();
      if (!context.isContextLost()) renderer?.forceContextLoss();
    }

    function lose() {
      dispose();
      onLost();
    }

    canvas.addEventListener("webglcontextlost", lose);
    observer?.observe(host);
    window.addEventListener("resize", resize);
    resize();
    return {
      aim(nextX, nextY) {
        aimX = MathUtils.clamp(nextX, -1, 1);
        aimY = MathUtils.clamp(nextY, -1, 1);
        wake();
      },
      react(kind, at) {
        reaction = { kind, at };
        wake();
      },
      setVisible(next) {
        if (next === visible) return;
        visible = next;
        if (visible) wake();
        else {
          aimX = 0;
          aimY = 0;
          reduceFrame();
        }
      },
      dispose,
    };
  } catch (error) {
    releaseModel(model);
    renderer?.dispose();
    throw error;
  }
}
