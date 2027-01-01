/** Puts a skin on the character: Meshy's weights or the repaired ones, plain or painted. */
import * as THREE from "three";
import type { SkinReport } from "../../lib/skin/inspect";
import { STRETCH_METRES } from "../../lib/skin/stretch";
import { SCENE_COLOR } from "./colors";
import type { SkinSource } from "./skin-source";
import type { SkinRequest, SkinResponse } from "./skin-worker";

export type SkinWeights = "meshy" | "repaired";

let worker: Worker | null = null;
let requests = 0;
const reports = new WeakMap<SkinSource, Promise<SkinReport>>();

/** Measure and repair once per character. A failure is forgotten, so asking again tries again. */
export function reportSkin(source: SkinSource): Promise<SkinReport> {
  const known = reports.get(source);
  if (known) return known;
  const pending = new Promise<SkinReport>((resolve, reject) => {
    worker ??= new Worker(new URL("./skin-worker.ts", import.meta.url), { type: "module" });
    const target = worker;
    const id = ++requests;
    const settle = (finish: () => void) => {
      target.removeEventListener("message", onMessage);
      target.removeEventListener("error", onError);
      finish();
    };
    const onMessage = ({ data }: MessageEvent<SkinResponse>) => {
      if (data.id !== id) return;
      settle(() => ("report" in data ? resolve(data.report) : reject(new Error(data.error))));
    };
    const onError = () => {
      worker = null; // it never loaded, or it crashed: start a new one next time
      settle(() => reject(new Error("The skin worker stopped.")));
    };
    target.addEventListener("message", onMessage);
    target.addEventListener("error", onError);
    const request: SkinRequest = { id, mesh: source.original, rig: source.rig, clips: source.clips };
    target.postMessage(request);
  });
  reports.set(source, pending);
  pending.catch(() => reports.delete(source));
  return pending;
}

export function wearSkin({ mesh, original }: SkinSource, report: SkinReport, weights: SkinWeights): void {
  mesh.userData.skinWeights = weights;
  const skin = weights === "meshy" ? original : report;
  mesh.geometry.setAttribute("skinIndex", new THREE.BufferAttribute(skin.joints, 4));
  mesh.geometry.setAttribute("skinWeight", new THREE.BufferAttribute(skin.weights, 4));
  mesh.geometry.setIndex(new THREE.BufferAttribute(skin.indices, 1));
}

/** Growth that gets the full color, in metres. */
const FULL_COLOR = 0.06;
/** Anything over the limit shows at least this much of it. */
const FAINTEST = 0.35;

/** The stage lights turn plain muted gray nearly white, and red drowns in it. */
const CALM = 0.45;

/** Gray character, red wherever the skin overstretches in any of the five clips. Returns the undo. */
export function paintStretch({ mesh }: SkinSource, perVertex: Float32Array): () => void {
  const calm = new THREE.Color(SCENE_COLOR.muted).multiplyScalar(CALM);
  const hot = new THREE.Color(SCENE_COLOR.error);
  const color = new THREE.Color();
  const colors = new Float32Array(perVertex.length * 3);
  perVertex.forEach((grown, v) => {
    const heat = grown < STRETCH_METRES ? 0 : Math.max(FAINTEST, Math.min(1, grown / FULL_COLOR));
    color.lerpColors(calm, hot, heat).toArray(colors, v * 3);
  });
  const material = mesh.material;
  // Same sides as the original: capes are one sheet, and their inside stretches too.
  const { side } = Array.isArray(material) ? material[0] : material;
  const paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, side });
  mesh.geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  mesh.material = paint;
  return () => {
    mesh.material = material;
    mesh.geometry.deleteAttribute("color");
    paint.dispose();
  };
}
