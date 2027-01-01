import { clusters, findContacts, gaps, size } from "./pieces";
import type { PointSkin } from "./stretch";
import type { Topology } from "./topology";
import type { Pose } from "./types";

/** Smaller parts are judged as if they were this big, in metres. */
const SMALL = 0.2;
/** Pairs of points that stand in for contact where a part only hovers, as a shield does over a back. */
const STAND_INS = 8;

/**
 * How far the loosest part strays from the body, as a share of its own size. A
 * head turns in its hood and a backpack slides on a jacket; neither may leave.
 *
 * A part may hang on another that hangs on the body, so this follows the chain
 * that holds best, and its weakest link counts. A shield that left with its
 * rivets is still a shield that left.
 */
export function loosest(rest: Float32Array, skin: PointSkin, topology: Topology, poses: readonly Pose[]): number {
  const { pieces } = topology;
  const contacts = findContacts(rest, topology);
  const [body, ...hovering] = clusters([...pieces.keys()], contacts);
  for (const group of hovering) hang(rest, pieces, group, body, contacts);

  const links = contacts.map((touching, i) => {
    const spans = gaps(rest, skin, touching, poses);
    return [...touching.keys()].map((other, k) => ({
      other,
      stray: spans[k] / Math.max(SMALL, size(rest, pieces[Math.max(i, other)])), // the smaller of the two
    }));
  });
  // Grow from the body, always along the link that holds best.
  const held = new Set([0]);
  let worst = 0;
  while (held.size < pieces.length) {
    let next = -1;
    let least = Infinity;
    for (const i of held) {
      for (const { other, stray } of links[i]) {
        if (!held.has(other) && stray < least) [next, least] = [other, stray];
      }
    }
    if (next < 0) break;
    held.add(next);
    worst = Math.max(worst, least);
  }
  return worst;
}

/**
 * Link a group that touches nothing to each part of the body it lies over, both
 * ways. To each, because one alone can mislead: in the T-pose a shield's rim is
 * closest to a shoulder that then swings away, and a boot to the other boot.
 */
function hang(
  rest: Float32Array,
  pieces: readonly Uint32Array[],
  group: readonly number[],
  body: readonly number[],
  contacts: Map<number, [number, number][]>[],
): void {
  const pairs: { from: number; to: number; p: number; q: number; apart: number }[] = [];
  for (const from of group) {
    for (const p of pieces[from]) {
      let best = { from, to: 0, p, q: 0, apart: Infinity };
      for (const to of body) {
        for (const q of pieces[to]) {
          const apart = Math.hypot(rest[p * 3] - rest[q * 3], rest[p * 3 + 1] - rest[q * 3 + 1], rest[p * 3 + 2] - rest[q * 3 + 2]);
          if (apart < best.apart) best = { from, to, p, q, apart };
        }
      }
      pairs.push(best);
    }
  }
  const over = new Map<string, typeof pairs>();
  for (const pair of pairs) {
    const key = `${pair.from} ${pair.to}`;
    over.set(key, [...(over.get(key) ?? []), pair]);
  }
  const enough = Math.min(STAND_INS, Math.max(...[...over.values()].map((some) => some.length)));
  for (const some of over.values()) {
    if (some.length < enough) continue;
    const near = some.sort((a, b) => a.apart - b.apart).slice(0, STAND_INS);
    const { from, to } = near[0];
    contacts[from].set(to, near.map(({ p, q }) => [p, q]));
    contacts[to].set(from, near.map(({ p, q }) => [q, p]));
  }
}
