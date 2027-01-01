/**
 * A character's skin as lib/skin wants it, read from a loaded three.js scene.
 * Everything here runs before the character is first animated: after that the
 * nodes no longer hold the rest pose.
 */
import * as THREE from "three";
import {
  ORIGINAL_JOINTS,
  ORIGINAL_TRIANGLES,
  ORIGINAL_WEIGHTS,
  restoreTriangles,
} from "../../lib/skin/original";
import type { SkinClip, SkinRig } from "../../lib/skin/poses";
import type { SkinMesh } from "../../lib/skin/types";

export interface SkinSource {
  mesh: THREE.SkinnedMesh;
  rig: SkinRig;
  clips: SkinClip[];
  /** Meshy's own weights, whatever the file ships with. */
  original: SkinMesh;
  /** The file came repaired (the gallery). A live character is repaired here. */
  shipsRepaired: boolean;
}

/** An attribute's elements as plain numbers, normalized integers included. */
function read(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Float32Array {
  const { count, itemSize } = attribute;
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < itemSize; k++) out[i * itemSize + k] = attribute.getComponent(i, k);
  }
  return out;
}

function readRig(mesh: THREE.SkinnedMesh, root: THREE.Object3D): { rig: SkinRig; nodes: THREE.Object3D[] } {
  const nodes: THREE.Object3D[] = [];
  root.traverse((node) => void nodes.push(node));
  const index = new Map(nodes.map((node, i) => [node, i]));
  const inverseBind = new Float32Array(mesh.skeleton.bones.length * 16);
  mesh.skeleton.boneInverses.forEach((matrix, b) => inverseBind.set(matrix.elements, b * 16));
  return {
    nodes,
    rig: {
      nodes: nodes.map((node) => ({
        parent: node === root ? -1 : (index.get(node.parent!) ?? -1),
        translation: node.position.toArray(),
        rotation: node.quaternion.toArray(),
        scale: node.scale.toArray(),
      })),
      bones: mesh.skeleton.bones.map((bone) => ({ node: index.get(bone)!, name: bone.name })),
      inverseBind,
    },
  };
}

const PATHS = { position: "translation", quaternion: "rotation", scale: "scale" } as const;

function readClip(name: string, clip: THREE.AnimationClip, nodes: THREE.Object3D[]): SkinClip {
  const byName = new Map(nodes.map((node, i) => [node.name, i]));
  return {
    name,
    tracks: clip.tracks.flatMap((track) => {
      const dot = track.name.lastIndexOf(".");
      const node = byName.get(track.name.slice(0, dot));
      const path = PATHS[track.name.slice(dot + 1) as keyof typeof PATHS];
      if (node === undefined || !path) return [];
      return [{ node, path, times: Float32Array.from(track.times), values: Float32Array.from(track.values) }];
    }),
  };
}

const sources = new WeakMap<THREE.Object3D, SkinSource | null>();

/** Null when the file isn't the one skinned mesh Meshy makes: there is nothing to repair. */
export function readSkinSource(
  root: THREE.Object3D,
  clips: Record<string, THREE.AnimationClip>,
): SkinSource | null {
  const known = sources.get(root);
  if (known !== undefined) return known;
  const meshes: THREE.SkinnedMesh[] = [];
  root.traverse((node) => {
    if ((node as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(node as THREE.SkinnedMesh);
  });
  const source = meshes.length === 1 && meshes[0].geometry.index ? readMesh(meshes[0], root, clips) : null;
  sources.set(root, source);
  return source;
}

function readMesh(
  mesh: THREE.SkinnedMesh,
  root: THREE.Object3D,
  clips: Record<string, THREE.AnimationClip>,
): SkinSource {
  const { geometry } = mesh;
  const [jointsName, weightsName] = [ORIGINAL_JOINTS.toLowerCase(), ORIGINAL_WEIGHTS.toLowerCase()];
  const shipsRepaired = geometry.hasAttribute(weightsName);
  const indices = Uint32Array.from(geometry.index!.array);
  const removed = mesh.userData[ORIGINAL_TRIANGLES] as number[] | undefined;
  const original: SkinMesh = {
    positions: read(geometry.getAttribute("position")),
    joints: Uint16Array.from(read(geometry.getAttribute(shipsRepaired ? jointsName : "skinIndex"))),
    weights: read(geometry.getAttribute(shipsRepaired ? weightsName : "skinWeight")),
    indices: removed ? restoreTriangles(indices, removed) : indices,
  };
  for (let i = 0; i < original.weights.length; i += 4) {
    const sum = original.weights.subarray(i, i + 4).reduce((total, w) => total + w, 0);
    if (sum > 0) for (let k = 0; k < 4; k++) original.weights[i + k] /= sum;
  }
  // Read, so they needn't go to the GPU.
  geometry.deleteAttribute(jointsName);
  geometry.deleteAttribute(weightsName);

  const { rig, nodes } = readRig(mesh, root);
  return {
    mesh,
    rig,
    clips: Object.entries(clips).map(([name, clip]) => readClip(name, clip, nodes)),
    original,
    shipsRepaired,
  };
}
