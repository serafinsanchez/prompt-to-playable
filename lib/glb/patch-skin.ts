/**
 * Put repaired weights into a GLB without decoding the rest of it: the new
 * data is appended and the mesh pointed at it. Small enough to run in the
 * browser, where a full glTF library would cost more than the feature.
 * Spec: https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#glb-file-format-specification
 */
import type { SkinRepair } from "../skin/types";

const MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BINARY_CHUNK = 0x004e4942;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const FLOAT = 5126;

interface Gltf {
  buffers: { byteLength: number }[];
  bufferViews: object[];
  accessors: { count?: number; [key: string]: unknown }[];
  nodes: { mesh?: number; skin?: number }[];
  meshes: { primitives: { attributes: Record<string, number>; indices?: number }[] }[];
}

const padded = (length: number): number => (length + 3) & ~3;

export function patchSkin(
  glb: Uint8Array,
  repair: Pick<SkinRepair, "joints" | "weights" | "indices">,
): Uint8Array<ArrayBuffer> {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = view.byteLength >= 20 && view.getUint32(0, true) === MAGIC ? view.getUint32(12, true) : 0;
  const binaryHeader = 20 + jsonLength;
  if (
    jsonLength === 0 ||
    view.getUint32(16, true) !== JSON_CHUNK ||
    binaryHeader + 8 > view.byteLength ||
    view.getUint32(binaryHeader + 4, true) !== BINARY_CHUNK
  ) {
    throw new Error("Not a GLB with its data inside.");
  }
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, binaryHeader))) as Gltf;
  const binary = glb.subarray(binaryHeader + 8, binaryHeader + 8 + view.getUint32(binaryHeader, true));

  const primitives = gltf.nodes
    .filter((node) => node.skin !== undefined && node.mesh !== undefined)
    .flatMap((node) => gltf.meshes[node.mesh!].primitives);
  if (primitives.length !== 1) throw new Error(`Expected 1 skinned mesh, got ${String(primitives.length)}.`);
  const [primitive] = primitives;
  const count = repair.joints.length / 4;
  if (gltf.accessors[primitive.attributes.POSITION]?.count !== count) {
    throw new Error("These weights are for a different mesh.");
  }

  const parts: { offset: number; data: Uint8Array }[] = [];
  let end = padded(binary.byteLength);
  const append = (
    data: Uint16Array | Uint32Array | Float32Array,
    accessor: { componentType: number; type: string; count: number },
    target: number,
  ): number => {
    parts.push({ offset: end, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) });
    gltf.bufferViews.push({ buffer: 0, byteOffset: end, byteLength: data.byteLength, target });
    end += padded(data.byteLength);
    return gltf.accessors.push({ bufferView: gltf.bufferViews.length - 1, ...accessor }) - 1;
  };
  primitive.attributes.JOINTS_0 = append(repair.joints, { componentType: UNSIGNED_SHORT, type: "VEC4", count }, ARRAY_BUFFER);
  primitive.attributes.WEIGHTS_0 = append(repair.weights, { componentType: FLOAT, type: "VEC4", count }, ARRAY_BUFFER);
  primitive.indices = append(
    repair.indices,
    { componentType: UNSIGNED_INT, type: "SCALAR", count: repair.indices.length },
    ELEMENT_ARRAY_BUFFER,
  );
  gltf.buffers[0].byteLength = end;

  const json = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonEnd = 20 + padded(json.byteLength);
  const out = new Uint8Array(jsonEnd + 8 + end);
  const header = new DataView(out.buffer);
  header.setUint32(0, MAGIC, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, out.byteLength, true);
  header.setUint32(12, jsonEnd - 20, true);
  header.setUint32(16, JSON_CHUNK, true);
  out.fill(0x20, 20, jsonEnd); // JSON is padded with spaces
  out.set(json, 20);
  header.setUint32(jsonEnd, end, true);
  header.setUint32(jsonEnd + 4, BINARY_CHUNK, true);
  out.set(binary, jsonEnd + 8);
  for (const { offset, data } of parts) out.set(data, jsonEnd + 8 + offset);
  return out;
}
