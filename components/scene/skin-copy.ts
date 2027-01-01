/** Words for the skin check. Pure, so the numbers in them are unit-tested. */
import type { ClipName } from "./clip-binding";
import type { SkinWeights } from "./skin-view";
import type { SkinReport } from "../../lib/skin/inspect";

const CLIP_WORDS: Record<ClipName, string> = { idle: "idle", walk: "walk", run: "run", jump: "jump", emote: "wave" };

const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** "mixamorig:LeftHand" → "left hand". three drops the colon, files keep it. */
export const boneWords = (name: string): string =>
  name
    .replace(/^mixamorig:?/, "")
    .replace(/(?<=[a-z])(?=[A-Z])/g, " ")
    .replace(/\d+$/, "")
    .toLowerCase();

/** "375 edges overstretch. Worst: 13.3 cm, in the idle." */
export function stretchLine(report: SkinReport, weights: SkinWeights): string {
  const [stretch, clip] =
    weights === "meshy" ? [report.before, report.worstClip.before] : [report.after, report.worstClip.after];
  if (stretch.edges === 0) return "Nothing overstretches in any clip.";
  const where = clip ? `, in the ${CLIP_WORDS[clip as ClipName] ?? clip}` : "";
  const edges = count(stretch.edges, "edge");
  return `${edges} ${stretch.edges === 1 ? "overstretches" : "overstretch"}. Worst: ${(stretch.worst * 100).toFixed(1)} cm${where}.`;
}

/** What the repair did, one line each. Never empty. */
export function repairLines(report: SkinReport, bones: readonly string[]): string[] {
  const byBone = new Map<string, number>();
  for (const { bone, vertices } of report.stiffened) {
    const name = boneWords(bones[bone]);
    byBone.set(name, (byBone.get(name) ?? 0) + vertices);
  }
  const strands = new Map<string, number>();
  for (const { bones: pair } of report.cut) {
    const between = pair.map((bone) => boneWords(bones[bone])).sort().join(" and ");
    strands.set(between, (strands.get(between) ?? 0) + 1);
  }
  const lines = [
    ...[...byBone].map(([bone, points]) => `${count(points, "point")} made solid, moving with the ${bone}.`),
    ...[...strands].map(([between, n]) => `${count(n, "strand")} cut between ${between}.`),
    ...(report.smoothed > 0 ? [`${count(report.smoothed, "point")} blended with their neighbors.`] : []),
  ];
  return lines.length > 0 ? lines : ["Nothing to repair."];
}
