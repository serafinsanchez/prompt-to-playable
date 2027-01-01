import { describe, expect, it } from "vitest";
import { measureSkin } from "../measure";
import { repairSkin } from "../repair";
import type { SkinMesh } from "../types";
import { BONES, join, LEFT, RIGHT, sheet, SPINE, spread, trunk } from "./fixtures";

const POSES = [spread(0), spread(0.2)];
const shareOf = ({ joints, weights }: Pick<SkinMesh, "joints" | "weights">, vertex: number, bone: number) => {
  let share = 0;
  for (let k = vertex * 4; k < vertex * 4 + 4; k++) if (joints[k] === bone) share += weights[k];
  return share;
};

describe("repairSkin", () => {
  it("leaves a skin alone when nothing overstretches", () => {
    const mesh = trunk();
    const repair = repairSkin(mesh, BONES, POSES);
    expect(repair.before.edges).toBe(0);
    expect(repair).toMatchObject({ stiffened: [], cut: [], smoothed: 0 });
    expect(repair.weights).toEqual(mesh.weights);
    expect(repair.indices).toEqual(mesh.indices);
  });

  it("makes a shield the arm was pulling on solid, on the spine", () => {
    // One side of it follows the arm by 60%: 15% of the whole shield.
    const shield = sheet(-0.2, 0.3, 0.01, 9, 9, 0.05, (x) => (x < -0.13 ? { [SPINE]: 0.4, [LEFT]: 0.6 } : { [SPINE]: 1 }));
    const mesh = join(trunk(), shield);
    const repair = repairSkin(mesh, BONES, POSES);
    expect(repair.before.edges).toBeGreaterThan(0);
    expect(repair.before.worst).toBeCloseTo(0.12, 3); // 60% of the arm's 20 cm
    expect(repair.after.edges).toBe(0);
    expect(repair.stiffened).toEqual([{ bone: SPINE, vertices: 81 }]);
    for (let v = 41 * 41; v < 41 * 41 + 81; v++) expect(shareOf(repair, v, SPINE)).toBe(1);
  });

  it("never binds a carried thing to a shoulder, even when it follows it best", () => {
    const bones = ["mixamorig:Spine", "mixamorig:LeftShoulder", "mixamorig:RightArm"];
    const spear = sheet(-0.2, 0.3, 0.01, 9, 9, 0.05, (x) => (x < -0.03 ? { [SPINE]: 0.3, 1: 0.7 } : { [SPINE]: 0.45, 1: 0.55 }));
    // Wide enough a swing to stretch it, small enough to stay within the drift a carried piece may have.
    const repair = repairSkin(join(trunk(), spear), bones, [spread(0), spread(0.14)]);
    for (const { bone } of repair.stiffened) expect(bones[bone]).not.toMatch(/Shoulder/);
  });

  it("cuts a strand that joins two hands moving apart", () => {
    const rod = sheet(-0.3, 0.5, 0.2, 7, 2, 0.1, (x) => (x < 0 ? { [LEFT]: 1 } : { [RIGHT]: 1 }));
    const mesh = join(trunk(), rod);
    const repair = repairSkin(mesh, BONES, [spread(0), spread(0.5)]);
    expect(repair.cut).toHaveLength(1);
    expect([...repair.cut[0].bones].sort()).toEqual([LEFT, RIGHT]);
    expect(repair.after.edges).toBe(0);
    // Its triangles collapse. Nothing else loses any.
    const flat = (at: number) => repair.indices[at] === repair.indices[at + 1];
    const removed = [...Array(mesh.indices.length / 3).keys()].filter((t) => flat(t * 3));
    expect(removed).toHaveLength(12);
    expect(Math.min(...removed)).toBe(trunk().indices.length / 3);
  });

  it("keeps an armband that only leans a little on the spine", () => {
    // It hangs from the arm. That the spine has a 6% share doesn't make it a strand.
    const band = sheet(-0.45, 0.5, 0.01, 4, 4, 0.02, () => ({ [LEFT]: 0.94, [SPINE]: 0.06 }));
    const repair = repairSkin(join(trunk(), band), BONES, [spread(0), spread(0.3)]);
    expect(repair.cut).toEqual([]);
  });

  it("takes along a rivet on the shield, and leaves a button on the jacket where it is", () => {
    const pulled = (x: number) => (x < -0.13 ? { [SPINE]: 0.4, [LEFT]: 0.6 } : { [SPINE]: 1 });
    const shield = sheet(-0.2, 0.3, 0.1, 9, 9, 0.05, pulled);
    const rivet = sheet(-0.2, 0.35, 0.11, 2, 2, 0.01, pulled);
    // Within the shield's bounds, give or take, but lying on the trunk, which follows the left arm here.
    const jacket = sheet(-0.5, 0, 0.085, 41, 41, 0.025, () => ({ [RIGHT]: 0.2, [SPINE]: 0.8 }));
    const button = sheet(0, 0.5, 0.084, 2, 2, 0.01, () => ({ [RIGHT]: 0.2, [SPINE]: 0.8 }));
    const [first, second] = [41 * 41 + 81, 41 * 41 + 85];
    const repair = repairSkin(join(jacket, shield, rivet, button), BONES, [spread(0), spread(0.2)]);
    expect(repair.stiffened).toEqual([{ bone: SPINE, vertices: 81 }]);
    expect(shareOf(repair, first, SPINE)).toBe(1);
    expect(shareOf(repair, second, RIGHT)).toBeCloseTo(0.2, 5);
  });

  it("takes a rivet along together with the cap on it", () => {
    const pulled = (x: number) => (x < -0.13 ? { [SPINE]: 0.4, [LEFT]: 0.6 } : { [SPINE]: 1 });
    const shield = sheet(-0.2, 0.3, 0.1, 9, 9, 0.05, pulled);
    const rivet = sheet(-0.2, 0.35, 0.11, 2, 2, 0.01, pulled);
    const cap = sheet(-0.2, 0.35, 0.12, 2, 2, 0.01, pulled);
    const mesh = join(trunk(), shield, rivet, cap);
    const repair = repairSkin(mesh, BONES, POSES);
    for (let v = 41 * 41 + 81; v < 41 * 41 + 89; v++) expect(shareOf(repair, v, SPINE)).toBe(1);
  });

  it("moves a buckle with the skin it lies on when that skin is evened out", () => {
    const body = sheet(-0.5, 0, 0, 41, 41, 0.025, (x) => (x < -0.2 ? { [LEFT]: 1 } : { [SPINE]: 1 }));
    const buckle = sheet(-0.225, 0.5, 0.01, 2, 2, 0.01, () => ({ [LEFT]: 1 }));
    const mesh = join(body, buckle);
    const repair = repairSkin(mesh, BONES, [spread(0), spread(0.15)]);
    const under = 20 * 41 + 11; // the body's point at (-0.225, 0.5)
    expect(shareOf(repair, under, LEFT)).toBeLessThan(0.9);
    expect(Math.abs(shareOf(repair, 41 * 41, LEFT) - shareOf(repair, under, LEFT))).toBeLessThan(0.1);
  });

  it("doesn't make a head solid when its braids would leave the body they lie on", () => {
    // Too far to follow the head, and not trim: the collar reaches past the braid.
    const braid = sheet(-0.2, 0.3, 0.1, 9, 9, 0.02, (x) => (x < -0.17 ? { [SPINE]: 0.5, [LEFT]: 0.5 } : { [SPINE]: 1 }));
    const collar = sheet(-0.3, 0.25, 0.11, 7, 4, 0.05, () => ({ [LEFT]: 1 }));
    const repair = repairSkin(join(trunk(), braid, collar), BONES, [spread(0), spread(0.2)]);
    expect(repair.before.edges).toBeGreaterThan(0);
    expect(repair.stiffened).toEqual([]);
  });

  it("spreads a hard seam on the body over the skin beside it", () => {
    const mesh = sheet(-0.5, 0, 0, 41, 41, 0.025, (x) => (x < -0.2 ? { [LEFT]: 1 } : { [SPINE]: 1 }));
    const poses = [spread(0), spread(0.08)];
    const repair = repairSkin(mesh, BONES, poses);
    expect(repair.before.edges).toBeGreaterThan(0);
    expect(repair.smoothed).toBeGreaterThan(0);
    expect(repair.after.worst).toBeLessThan(repair.before.worst / 2);
    // Far from the seam, the arm is still the arm's and the trunk the trunk's.
    expect(shareOf(repair, 0, LEFT)).toBeCloseTo(1, 5);
    expect(shareOf(repair, 40, SPINE)).toBeCloseTo(1, 5);
  });

  it("keeps every vertex at a total weight of one, and reports what the repaired skin measures", () => {
    const mesh = sheet(-0.5, 0, 0, 41, 41, 0.025, (x) => (x < -0.2 ? { [LEFT]: 1 } : { [SPINE]: 1 }));
    const repair = repairSkin(mesh, BONES, POSES);
    for (let i = 0; i < repair.weights.length; i += 4) {
      expect(repair.weights.subarray(i, i + 4).reduce((sum, w) => sum + w, 0)).toBeCloseTo(1, 5);
    }
    const again = measureSkin({ ...mesh, ...repair }, BONES.length, POSES);
    expect(again.edges).toBe(repair.after.edges);
    expect(again.worst).toBeCloseTo(repair.after.worst, 4);
  });
});

describe("loosest", () => {
  const shield = (bone: number) => join(
    sheet(-0.2, 0.3, 0.05, 9, 9, 0.05, () => ({ [bone]: 1 })), // hovers: touches nothing but its rivet
    sheet(0, 0.5, 0.06, 2, 2, 0.01, () => ({ [bone]: 1 })),
  );
  it("sees a shield that leaves together with its rivet", () => {
    expect(measureSkin(join(trunk(), shield(SPINE)), BONES.length, [spread(0), spread(0.3)]).loosest).toBeLessThan(0.15);
    expect(measureSkin(join(trunk(), shield(LEFT)), BONES.length, [spread(0), spread(0.3)]).loosest).toBeGreaterThan(0.45);
  });
});
