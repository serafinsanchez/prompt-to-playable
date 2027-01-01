/** Read a character's skin out of gltf-transform documents, as lib/skin wants it. */
import type { Accessor, Animation, Document, Node, Primitive } from "@gltf-transform/core";
import type { SkinClip, SkinRig } from "../skin/poses";
import type { SkinMesh } from "../skin/types";

/** Every element, normalized integers turned into the numbers they stand for. */
function read(accessor: Accessor): Float32Array {
  const size = accessor.getElementSize();
  const out = new Float32Array(accessor.getCount() * size);
  const element: number[] = [];
  for (let i = 0; i < accessor.getCount(); i++) out.set(accessor.getElement(i, element), i * size);
  return out;
}

/** The one skinned primitive a Meshy character has. Throws when a file has more, or none. */
export function skinnedPrimitive(document: Document): { node: Node; primitive: Primitive } {
  const nodes = document.getRoot().listNodes().filter((node) => node.getSkin() && node.getMesh());
  const primitives = nodes.flatMap((node) => node.getMesh()!.listPrimitives().map((primitive) => ({ node, primitive })));
  if (primitives.length !== 1) throw new Error(`expected 1 skinned mesh, got ${String(primitives.length)}`);
  return primitives[0];
}

/** Four weights that add up to 1. Files store them as bytes, so they can be a hair off. */
export function unitWeights(weights: Float32Array): Float32Array {
  for (let i = 0; i < weights.length; i += 4) {
    const sum = weights[i] + weights[i + 1] + weights[i + 2] + weights[i + 3];
    if (sum > 0) for (let k = 0; k < 4; k++) weights[i + k] /= sum;
  }
  return weights;
}

export function readSkin(document: Document, attributes = { joints: "JOINTS_0", weights: "WEIGHTS_0" }): SkinMesh {
  const { primitive } = skinnedPrimitive(document);
  return {
    positions: read(primitive.getAttribute("POSITION")!),
    indices: Uint32Array.from(primitive.getIndices()!.getArray()!),
    joints: Uint16Array.from(primitive.getAttribute(attributes.joints)!.getArray()!),
    weights: unitWeights(read(primitive.getAttribute(attributes.weights)!)),
  };
}

function orderedNodes(document: Document): Node[] {
  const roots = document.getRoot().listNodes().filter((node) => !node.getParentNode());
  const ordered: Node[] = [...roots];
  for (const node of ordered) ordered.push(...node.listChildren());
  return ordered;
}

export function readRig(document: Document): SkinRig {
  const nodes = orderedNodes(document);
  const index = new Map(nodes.map((node, i) => [node, i]));
  const skin = skinnedPrimitive(document).node.getSkin()!;
  return {
    nodes: nodes.map((node) => ({
      parent: index.get(node.getParentNode() as Node) ?? -1,
      translation: [...node.getTranslation()],
      rotation: [...node.getRotation()],
      scale: [...node.getScale()],
    })),
    bones: skin.listJoints().map((joint) => ({ node: index.get(joint)!, name: joint.getName() })),
    inverseBind: read(skin.getInverseBindMatrices()!),
  };
}

/** A clip's tracks, pointed at the rig's nodes by bone name. */
export function readClip(rig: Document, animation: Animation, name: string): SkinClip {
  const index = new Map(orderedNodes(rig).map((node, i) => [node.getName(), i]));
  return {
    name,
    tracks: animation.listChannels().flatMap((channel) => {
      const node = index.get(channel.getTargetNode()?.getName() ?? "");
      const sampler = channel.getSampler();
      const path = channel.getTargetPath();
      if (node === undefined || !sampler || path === null || path === "weights") return [];
      return [{ node, path, times: read(sampler.getInput()!), values: read(sampler.getOutput()!) }];
    }),
  };
}
