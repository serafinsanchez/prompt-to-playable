/**
 * A skinned character as plain arrays, so the same code runs on a GLB in Node
 * (gltf-transform) and on a mesh in the browser (three.js).
 */
export interface SkinMesh {
  /** Bind-pose positions, xyz per vertex, in metres. */
  positions: Float32Array;
  /** Triangles. */
  indices: Uint32Array;
  /** Four bones per vertex. */
  joints: Uint16Array;
  /** Four weights per vertex, summing to 1. */
  weights: Float32Array;
}

/** One moment of one clip: a column-major 4x4 skin matrix per bone, back to back. */
export type Pose = Float32Array;

export interface Stretch {
  /** Per vertex: how far the worst edge touching it grew, in metres. 0 = fine. */
  perVertex: Float32Array;
  /** Longest growth on the character, in metres. */
  worst: number;
  /** The pose it happens in, or -1 when nothing stretches. */
  worstPose: number;
  /** Edges past the limits at any moment. */
  edges: number;
}

export interface SkinRepair {
  joints: Uint16Array;
  weights: Float32Array;
  /** `indices` with the triangles of cut strands collapsed to nothing. */
  indices: Uint32Array;
  before: Stretch;
  after: Stretch;
  /** Solid pieces bound to one bone each: the bone's index and the piece's vertex count. */
  stiffened: { bone: number; vertices: number }[];
  /** Strands that tied two limbs together. */
  cut: { bones: [number, number]; vertices: number }[];
  /** Vertices whose weights were evened out. */
  smoothed: number;
}
