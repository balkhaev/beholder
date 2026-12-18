import {
  ACESFilmicToneMapping, DirectionalLight, Euler, HemisphereLight, Material, MathUtils, Matrix4, Mesh,
  Object3D, PerspectiveCamera, Quaternion, Raycaster, Scene, Texture, Vector2, WebGLRenderer, type BufferGeometry,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { FlightMotion } from "./innkeeper-flight";

export type InnkeeperMotion = "selected" | "guest" | "measure" | "inspect" | "caution" | "refresh" | "paid" | "loot" | "reset" | "error";
export type InnkeeperRenderer = {
  hits(x: number, y: number): boolean;
  aim(x: number, y: number): void;
  drive: FlightMotion;
  react(kind: InnkeeperMotion, at: number): void;
  setVisible(visible: boolean): void;
  dispose(): void;
};
const modelUrl = "/beholder/mascot.glb";
// Match the fallback framing at rest, but use a close perspective for actual
// near/far foreshortening when the rig rolls and presents a different side.
const cameraTarget = [0.018549, 0.167209, 0.006891] as const;
const frameSize = 0.307;
const cameraDistance = 0.83;
const cameraYaw = Math.atan(0.32);
const radToDeg = 180 / Math.PI;
const { clamp, damp } = MathUtils;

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
  return { node, rest: node.quaternion.clone(), y: node.position.y, z: node.position.z };
}

// Merge only compatible opaque parts sharing a rigid joint and a material.
// The source GLB and the five independent poses stay unmodified; fewer draw
// calls keep software WebGL from starving pointer input or the page compositor.
function batchRig(joints: Object3D[]) {
  const inputs = new Set<Mesh["geometry"]>();
  const members = new Set(joints);
  const local = new Matrix4();
  const model = joints[0]!;
  model.updateWorldMatrix(true, true);
  for (const joint of joints) {
    const inverse = joint.matrixWorld.clone().invert();
    const groups = new Map<Material, Map<string, Mesh[]>>();
    function visit(node: Object3D) {
      if (node !== joint && (members.has(node) || !node.visible)) return;
      if (node instanceof Mesh && node.type === "Mesh" && !node.children.length &&
          !Array.isArray(node.material) && !node.material.transparent && !node.morphTargetInfluences &&
          !node.geometry.groups.length && node.geometry.drawRange.start === 0 &&
          node.geometry.drawRange.count === Infinity && node.matrixWorld.determinant() > 0) {
        const geometry: BufferGeometry = node.geometry;
        const layout = Object.keys(geometry.attributes).sort().map(name => {
          const attr = geometry.getAttribute(name);
          return [name, attr.itemSize, attr.normalized, attr.array.constructor.name];
        });
        const key = JSON.stringify([Boolean(geometry.index), layout]);
        let layouts = groups.get(node.material);
        if (!layouts) groups.set(node.material, layouts = new Map());
        const list = layouts.get(key);
        if (list) list.push(node);
        else layouts.set(key, [node]);
      }
      node.children.forEach(visit);
    }
    visit(joint);
    for (const [material, layouts] of groups) for (const meshes of layouts.values()) {
      if (meshes.length < 2) continue;
      const copies = meshes.map(mesh => mesh.geometry.clone().applyMatrix4(local.multiplyMatrices(inverse, mesh.matrixWorld)));
      const geometry = mergeGeometries(copies);
      copies.forEach(copy => copy.dispose());
      if (!geometry) continue;
      joint.add(new Mesh(geometry, material));
      for (const mesh of meshes) {
        inputs.add(mesh.geometry);
        mesh.removeFromParent();
      }
    }
  }
  // In case meshes originally shared a geometry, retain it if still used.
  model.traverse(node => { if (node instanceof Mesh) inputs.delete(node.geometry); });
  inputs.forEach(geometry => geometry.dispose());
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
    const stalks = ["Left", "Top", "Right"].map(side => ({
      ...rig(model, "StalkPivot_" + side), pitch: 0, yaw: 0, roll: 0,
    }));
    const plinth = model.getObjectByName("PlinthPivot");
    if (plinth) plinth.visible = false;
    batchRig([body.node, gaze.node, ...stalks.map(stalk => stalk.node)]);
    const hittable: Mesh[] = [];
    body.node.traverseVisible(node => { if (node instanceof Mesh) hittable.push(node); });
    const ray = new Raycaster();
    const rayPoint = new Vector2();
    renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true, powerPreference: "low-power" });

    const scene = new Scene();
    const camera = new PerspectiveCamera(21, 1, 0.01, 5);
    const distance = cameraDistance / Math.hypot(0.32, 0.13, 1);
    camera.position.set(cameraTarget[0] + 0.32 * distance, cameraTarget[1] + 0.13 * distance, cameraTarget[2] + distance);
    camera.lookAt(...cameraTarget);
    scene.add(model, new HemisphereLight("#e9d8bd", "#483d49", 1.02));
    const key = new DirectionalLight("#ffe2b6", 3.25);
    key.position.set(-1.15, 1.7, 1.45);
    const rim = new DirectionalLight("#b9d1ff", 2.05);
    rim.position.set(1.65, 0.65, -1.3);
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
    let bufferWidth = 0;
    let bufferHeight = 0;
    let bufferRatio = 0;
    let frame = 0;
    let last = 0;
    let aimX = 0;
    let aimY = 0;
    let x = 0;
    let y = 0;
    let flightYaw = 0;
    let flightPitch = 0;
    let flightRoll = 0;
    let desiredYaw = 0;
    let desiredPitch = 0;
    let desiredRoll = 0;
    let heading = 0;
    let sidePush = 0;
    let verticalPush = 0;
    let gazeYaw = 0;
    let gazePitch = 0;
    let reaction: { kind: InnkeeperMotion; at: number } | null = null;
    const reduceFrame = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
    };

    function wake() {
      if (!visible || disposed || !sized || frame) return;
      if (!last) last = performance.now();
      frame = requestAnimationFrame(draw);
    }

    const resize = () => {
      const width = Math.floor(host.clientWidth);
      const height = Math.floor(host.clientHeight);
      const wasSized = sized;
      sized = width > 0 && height > 0;
      if (!sized || !renderer) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.4);
      if (width === bufferWidth && height === bufferHeight && ratio === bufferRatio) {
        if (!wasSized) wake();
        return;
      }
      bufferWidth = width;
      bufferHeight = height;
      bufferRatio = ratio;
      const aspect = width / height;
      const halfHeight = frameSize / (2 * Math.min(aspect, 1));
      camera.aspect = aspect;
      camera.fov = 2 * radToDeg * Math.atan(halfHeight / cameraDistance);
      camera.updateProjectionMatrix();
      renderer.setDrawingBufferSize(width, height, ratio);
      wake();
    };

    function draw(now: number) {
      frame = 0;
      if (!visible || disposed || !renderer) return;
      const step = Math.max(0.001, (now - last) / 1000);
      last = now;
      x = damp(x, aimX, 11, step);
      y = damp(y, aimY, 11, step);
      const lastYaw = flightYaw;
      flightYaw = damp(flightYaw, desiredYaw, 13, step);
      flightPitch = damp(flightPitch, desiredPitch, 11, step);
      flightRoll = damp(flightRoll, desiredRoll, 10, step);
      const turning = clamp((flightYaw - lastYaw) / Math.max(step, 0.001), -5, 5);
      const kind = reaction?.kind;
      const t = reaction ? Math.max(0, (now - reaction.at) / (kind === "measure" ? 520 : 790)) : 1;
      const lift = t < 1 ? Math.sin(Math.PI * t) : 0;
      const blink = kind === "caution" ? 0.64 * lift : kind === "reset" && t < 0.62 ? Math.sin(Math.PI * t / 0.62) ** 2 : 0;
      const nod = kind === "paid" ? 0.19 * lift : kind === "selected" ? 0.087 * lift
        : kind === "measure" ? 0.12 * lift * Math.cos(3 * Math.PI * t)
        : kind === "inspect" ? 0.16 * lift : kind === "caution" ? -0.19 * lift
        : kind === "reset" ? 0.07 * lift * Math.cos(2 * Math.PI * t) : 0;
      const tilt = kind === "error" ? Math.sin(t * Math.PI * 3) * 0.085 * lift
        : kind === "loot" ? 0.12 * lift : kind === "guest" ? -0.14 * lift
        : kind === "inspect" ? 0.075 * lift : kind === "reset" ? -0.075 * lift : 0;
      const height = kind === "loot" ? 0.015 : kind === "paid" ? 0.006 : kind === "refresh" ? 0.011 : kind === "reset" ? 0.012 : 0;
      body.node.position.y = body.y + height * lift;
      const quirk = kind === "guest" ? 0.16 * lift : kind === "refresh" ? 0.15 * lift * Math.sin(2 * Math.PI * t) : 0;
      turn(body, flightPitch - y * 0.036 + nod, flightYaw + x * 0.057 + quirk, flightRoll + tilt);
      // The central eye leads the heading; the three stalks each trail at a
      // different rate instead of sticking to the body's rotation like decals.
      const lookYaw = x * 0.18 - flightYaw * 0.29;
      const lookPitch = -y * 0.12 - flightPitch * 0.24;
      gazeYaw = damp(gazeYaw, lookYaw, 18, step);
      gazePitch = damp(gazePitch, lookPitch, 16, step);
      // Recess the globe behind the copper orbital rim during a blink.
      gaze.node.position.z = gaze.z - 0.23 * blink;
      turn(gaze, gazePitch, gazeYaw);
      // Stop after subpixel motion, not after summing many small per-joint
      // errors. A settled portrait shouldn't reserve even periodic GPU work.
      let settling = Math.max(Math.abs(x - aimX), Math.abs(y - aimY), Math.abs(flightYaw - desiredYaw),
        Math.abs(flightPitch - desiredPitch), Math.abs(flightRoll - desiredRoll),
        Math.abs(gazeYaw - lookYaw), Math.abs(gazePitch - lookPitch));
      for (let i = 0; i < stalks.length; i++) {
        const stalk = stalks[i]!;
        const side = i - 1;
        const pitch = -y * 0.047 - verticalPush * (0.18 + i * 0.047) - flightPitch * 0.29;
        const yaw = x * (0.06 + 0.02 * i) - turning * (0.042 + 0.012 * i) - sidePush * (0.09 + 0.029 * i);
        const roll = -flightRoll * (0.34 + 0.10 * Math.abs(side)) + sidePush * (0.07 + 0.04 * side);
        const drag = i === 1 ? 8 : i === 0 ? 11 : 9.5;
        stalk.pitch = damp(stalk.pitch, pitch, drag, step);
        stalk.yaw = damp(stalk.yaw, yaw, drag, step);
        stalk.roll = damp(stalk.roll, roll, drag, step);
        turn(stalk, stalk.pitch - 0.035 * lift, stalk.yaw, stalk.roll + tilt * side * 0.48);
        settling = Math.max(settling, Math.abs(stalk.pitch - pitch), Math.abs(stalk.yaw - yaw), Math.abs(stalk.roll - roll));
      }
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
      if (settling >= 0.004 || t < 1) wake();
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
      hits(clientX, clientY) {
        if (!visible || !displayed || disposed) return false;
        const rect = canvas.getBoundingClientRect();
        const x = (clientX - rect.left) / rect.width;
        const y = (clientY - rect.top) / rect.height;
        if (!(x > 0 && x < 1 && y > 0 && y < 1)) return false;
        // Exact ray/triangle intersection: transparent buffer and the hidden
        // display plinth don't become an invisible drag target.
        ray.setFromCamera(rayPoint.set(x * 2 - 1, 1 - y * 2), camera);
        return ray.intersectObjects(hittable, false).length > 0;
      },
      aim(nextX, nextY) {
        aimX = clamp(nextX, -1, 1);
        aimY = clamp(nextY, -1, 1);
        wake();
      },
      drive(vx, vy, ax, ay, airborne) {
        if (!airborne) {
          heading = desiredYaw = desiredPitch = desiredRoll = sidePush = verticalPush = 0;
        } else {
          const speed = Math.hypot(vx, vy);
          // Do not let the final correction by a few pixels steal the pose
          // from a deliberate sweep. Turning is driven by substantial travel.
          if (speed > 125) heading = vx / speed;
          const velocityX = Math.tanh(vx / 860);
          const velocityY = Math.tanh(vy / 730);
          sidePush = Math.tanh(ax / 5700);
          verticalPush = Math.tanh(ay / 5100);
          const corner = clamp((vx * ay - vy * ax) / (Math.max(speed, 140) * 7300), -1, 1);
          const braking = clamp(-(vx * ax + vy * ay) / (Math.max(speed, 450) * 6500), 0, 1);
          // Hold a three-quarter pose briefly after slowing, then level out
          // only on return to the sign. Normal lateral flight is ~30–45°.
          desiredYaw = cameraYaw + heading * (0.50 + 0.25 * Math.min(speed / 880, 1)) + sidePush * 0.11;
          desiredPitch = clamp(velocityY * 0.24 + verticalPush * 0.15 - braking * 0.19, -0.43, 0.43);
          desiredRoll = clamp(-velocityX * 0.21 - corner * 0.25 - sidePush * 0.10, -0.41, 0.41);
        }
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
          aimX = aimY = heading = desiredYaw = desiredPitch = desiredRoll = sidePush = verticalPush = 0;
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
