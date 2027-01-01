import { describe, expect, it } from "vitest";
import { boneWords, repairLines, stretchLine } from "../../components/scene/skin-copy";
import type { SkinReport } from "../../lib/skin/inspect";

const report = (over: Partial<SkinReport> = {}): SkinReport => ({
  joints: new Uint16Array(),
  weights: new Float32Array(),
  indices: new Uint32Array(),
  before: { perVertex: new Float32Array(), worst: 0.163, worstPose: 4, edges: 1367 },
  after: { perVertex: new Float32Array(), worst: 0.023, worstPose: 2, edges: 1 },
  worstClip: { before: "emote", after: "jump" },
  stiffened: [],
  cut: [],
  smoothed: 0,
  ...over,
});

describe("stretchLine", () => {
  it("gives the count, the worst and the clip it happens in", () => {
    expect(stretchLine(report(), "meshy")).toBe("1,367 edges overstretch. Worst: 16.3 cm, in the wave.");
    expect(stretchLine(report(), "repaired")).toBe("1 edge overstretches. Worst: 2.3 cm, in the jump.");
  });
  it("says so when there is nothing to find", () => {
    const clean = { perVertex: new Float32Array(), worst: 0, worstPose: -1, edges: 0 };
    expect(stretchLine(report({ after: clean }), "repaired")).toBe("Nothing overstretches in any clip.");
  });
});

describe("repairLines", () => {
  const bones = ["mixamorig:Spine", "mixamorigSpine1", "mixamorig:LeftHand", "RightHand"];
  it("names bones in words, whichever way the file spells them", () => {
    expect(bones.map(boneWords)).toEqual(["spine", "spine", "left hand", "right hand"]);
  });
  it("counts strands between the same two parts once, whichever way round", () => {
    const cut: SkinReport["cut"] = [{ bones: [2, 3], vertices: 14 }, { bones: [3, 2], vertices: 14 }];
    expect(repairLines(report({ cut }), bones)).toEqual(["2 strands cut between left hand and right hand."]);
  });
  it("adds up pieces on the same part and lists only what happened", () => {
    const stiffened = [{ bone: 0, vertices: 1000 }, { bone: 1, vertices: 200 }];
    expect(repairLines(report({ stiffened, cut: [{ bones: [2, 3], vertices: 28 }], smoothed: 1 }), bones)).toEqual([
      "1,200 points made solid, moving with the spine.",
      "1 strand cut between left hand and right hand.",
      "1 point blended with their neighbors.",
    ]);
    expect(repairLines(report(), bones)).toEqual(["Nothing to repair."]);
  });
});
