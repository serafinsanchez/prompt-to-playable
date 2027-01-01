import type { SkinMesh } from "./types";

/** Vertices this close (metres) are the same point, split only for UVs or normals. */
const WELD = 2e-4;

/**
 * Points by position, for finding what lies near what. Cells are twice the
 * radius, so the eight around a point are all that can hold a neighbor.
 */
export class PointGrid {
  private readonly cells = new Map<number, number[]>();
  constructor(
    private readonly positions: Float32Array,
    private readonly radius: number,
  ) {}

  /** One number per cell: 17 bits an axis, plenty for a character at these radii. */
  private key(x: number, y: number, z: number): number {
    return ((x + 65536) * 131072 + y + 65536) * 131072 + z + 65536;
  }

  add(point: number): void {
    const [x, y, z] = [0, 1, 2].map((axis) => Math.floor(this.positions[point * 3 + axis] / (2 * this.radius)));
    const key = this.key(x, y, z);
    const cell = this.cells.get(key);
    if (cell) cell.push(point);
    else this.cells.set(key, [point]);
  }

  /** Call `visit` with every added point within the radius of `point`, and its distance. */
  near(point: number, visit: (other: number, distance: number) => void): void {
    const at = this.positions.subarray(point * 3, point * 3 + 3);
    const [x, y, z] = [0, 1, 2].map((axis) => Math.round(at[axis] / (2 * this.radius)));
    for (let corner = 0; corner < 8; corner++) {
      const cell = this.cells.get(this.key(x - (corner & 1), y - ((corner >> 1) & 1), z - (corner >> 2)));
      if (!cell) continue;
      for (const other of cell) {
        const distance = Math.hypot(
          this.positions[other * 3] - at[0],
          this.positions[other * 3 + 1] - at[1],
          this.positions[other * 3 + 2] - at[2],
        );
        if (distance <= this.radius) visit(other, distance);
      }
    }
  }
}

export interface Topology {
  /** Vertex → point. Vertices split at UV seams share one. */
  point: Uint32Array;
  /** A vertex for each point. */
  vertex: Uint32Array;
  /** Edges between points, two per edge. */
  edges: Uint32Array;
  /** Points of each connected piece, largest first. */
  pieces: Uint32Array[];
}

export function buildTopology({ positions, indices }: SkinMesh): Topology {
  const count = positions.length / 3;
  const point = new Uint32Array(count);
  const vertex: number[] = [];
  const grid = new PointGrid(positions, WELD);
  for (let v = 0; v < count; v++) {
    let twin = -1;
    grid.near(v, (other) => (twin = other));
    if (twin < 0) {
      point[v] = vertex.length;
      vertex.push(v);
      grid.add(v);
    } else {
      point[v] = point[twin];
    }
  }

  const points = vertex.length;
  const unique = new Set<number>();
  for (let i = 0; i < indices.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = point[indices[i + k]];
      const b = point[indices[i + ((k + 1) % 3)]];
      if (a !== b) unique.add(Math.min(a, b) * points + Math.max(a, b));
    }
  }
  const edges = new Uint32Array(unique.size * 2);
  const start = new Uint32Array(points + 1);
  let e = 0;
  for (const key of unique) {
    edges[e++] = Math.floor(key / points);
    edges[e++] = key % points;
  }
  for (const p of edges) start[p + 1]++;
  for (let p = 0; p < points; p++) start[p + 1] += start[p];
  // Neighbors of point p: `neighbors[start[p]]` up to `start[p + 1]`.
  const fill = start.slice();
  const neighbors = new Uint32Array(edges.length);
  for (let i = 0; i < edges.length; i += 2) {
    neighbors[fill[edges[i]]++] = edges[i + 1];
    neighbors[fill[edges[i + 1]]++] = edges[i];
  }

  const visited = new Uint8Array(points);
  const pieces: Uint32Array[] = [];
  for (let seed = 0; seed < points; seed++) {
    if (visited[seed]) continue;
    visited[seed] = 1;
    const piece = [seed];
    for (const p of piece) {
      for (let n = start[p]; n < start[p + 1]; n++) {
        const next = neighbors[n];
        if (!visited[next]) {
          visited[next] = 1;
          piece.push(next);
        }
      }
    }
    pieces.push(Uint32Array.from(piece));
  }
  pieces.sort((a, b) => b.length - a.length);
  return { point, vertex: Uint32Array.from(vertex), edges, pieces };
}
