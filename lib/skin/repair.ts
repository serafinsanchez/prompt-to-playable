/**
 * Auto-rigging gives each vertex a share of the bones near it. Near is not the
 * same as attached, and three things go wrong:
 *
 * 1. Something carried on the torso (shield, backpack) lies near the arms, gets
 *    a share of them, and bends like rubber. It gets the one bone it already
 *    follows best, unless that would pull it off the body.
 * 2. A strand can join two limbs that move apart. No weights can save it, so
 *    it is cut.
 * 3. On the body, neighbors can follow very different bones (armpit, inner
 *    thigh), and the skin between them is pulled into a web. Those weights are
 *    drawn together until the pull is spread over the area.
 *
 * Only what measurably stretches in this character's own clips is touched.
 */
import { buildTopology } from "./topology";
import { bestBone, clusters, findContacts, gaps, inside, size, type Fit } from "./pieces";
import { relax } from "./relax";
import { bindTo, readRows, shiftRows, writeRows } from "./rows";
import { measurePoints, toVertices } from "./stretch";
import type { Pose, SkinMesh, SkinRepair } from "./types";

/** Above this share of arm and leg bones a piece is a sleeve, a cape or a joint, not something carried. */
const CARRIED_LIMB_SHARE = 0.25;
/** A carried piece may shift this far (root mean square) when it goes solid. */
const CARRIED_DRIFT = 0.1;
/** ...and come away from what it touches by this share of its own size. A part that falls off is worse than one that bends. */
const CARRIED_GAP = 0.2;
const LIMB = /(Arm|Hand|Leg|Foot|Toe)/;
/** Nothing carried goes solid on these: they swing, and what hangs from the torso doesn't. */
const SWINGS = /(Shoulder|Arm|Hand|Leg|Foot|Toe)/;
/**
 * Something that stays this close to any one bone hangs from it, and is no
 * strand. Stretch doesn't decide it: a rod between two hands crumples when
 * they meet.
 */
const STRAND_DRIFT = 0.15;
/** A strand is a sliver of the character, never a limb. */
const STRAND_SHARE = 0.01;

const carried = (fit: Fit): boolean => fit.limbs < CARRIED_LIMB_SHARE && fit.drift <= CARRIED_DRIFT;

export function repairSkin(mesh: SkinMesh, boneNames: readonly string[], poses: readonly Pose[]): SkinRepair {
  const bones = boneNames.length;
  const limb = boneNames.map((name) => LIMB.test(name));
  const swings = boneNames.map((name) => SWINGS.test(name));
  const topology = buildTopology(mesh);
  const rest = new Float32Array(topology.vertex.length * 3);
  topology.vertex.forEach((v, p) => rest.set(mesh.positions.subarray(v * 3, v * 3 + 3), p * 3));
  const skin = readRows(mesh, topology, bones);
  const before = measurePoints(rest, skin, topology, poses);

  const stiffened: SkinRepair["stiffened"] = [];
  const cut: SkinRepair["cut"] = [];
  const gone = new Uint8Array(topology.vertex.length);
  const body = topology.pieces[0];
  const fits = new Map<Uint32Array, Fit>();
  const stiff = new Set<Uint32Array>();
  const contacts = findContacts(rest, topology);
  const stretches = (piece: Uint32Array) => piece.some((p) => before.perPoint[p] > 0);
  /** How far pieces come away from what they touch, apart from each other and anything `ignore`d. */
  const widestGap = (group: readonly number[], ignore: (other: number) => boolean = () => false) =>
    Math.max(
      0,
      ...group.flatMap((i) => {
        const others = [...contacts[i]].filter(([o]) => !group.includes(o) && !gone[topology.pieces[o][0]] && !ignore(o));
        return gaps(rest, skin, new Map(others), poses);
      }),
    );
  /** Change some pieces' weights, and put them back unless `keep` likes where that leaves them. */
  const attempt = (group: readonly number[], change: (piece: Uint32Array) => void, keep: () => boolean): boolean => {
    const pieces = group.map((i) => topology.pieces[i]);
    const was = pieces.map((piece) => Array.from(piece, (p) => skin.rows.slice(p * bones, (p + 1) * bones)));
    pieces.forEach(change);
    if (keep()) return true;
    pieces.forEach((piece, i) => piece.forEach((p, k) => skin.rows.set(was[i][k], p * bones)));
    return false;
  };
  for (const piece of topology.pieces) {
    if (piece === body) continue;
    const fit = bestBone(rest, skin, piece, poses, limb, swings);
    fits.set(piece, fit);
    const sliver = piece.length < topology.vertex.length * STRAND_SHARE;
    if (sliver && fit.leastDrift > STRAND_DRIFT) {
      for (const p of piece) gone[p] = 1;
      cut.push({ bones: fit.top, vertices: piece.length });
    }
  }
  topology.pieces.forEach((piece, index) => {
    const fit = fits.get(piece);
    if (!fit || gone[piece[0]] || stiff.has(piece) || !carried(fit)) return;
    if (!stretches(piece)) return;
    const liesOn = (o: number) => o > index && inside(rest, topology.pieces[o], piece);
    const bind = (part: Uint32Array) => bindTo(skin, part, fit.bone);
    // Trim lying on it doesn't count yet: it gets its chance to come along below.
    if (!attempt([index], bind, () => widestGap([index], liesOn) <= CARRIED_GAP * size(rest, piece))) return;
    stiff.add(piece);
    stiffened.push({ bone: fit.bone, vertices: piece.length });
    // Rivets, straps and trim have to come along, or they float off. A collar
    // that only happens to be within its bounds must not. So trim comes along
    // if that leaves it closer to what it touches: all that hangs together
    // first (a rivet and its cap), then whatever is left one by one.
    const trim = topology.pieces.flatMap((o, i) => (liesOn(i) && !stiff.has(o) && !gone[o[0]] ? [i] : []));
    for (const group of [...clusters(trim, contacts), ...trim.map((i) => [i])]) {
      if (group.some((i) => stiff.has(topology.pieces[i]))) continue;
      const apart = widestGap(group);
      if (attempt(group, bind, () => widestGap(group) < apart)) for (const i of group) stiff.add(topology.pieces[i]);
    }
  });

  const fixed = gone.slice();
  for (const piece of stiff) for (const p of piece) fixed[p] = 1;
  const rigged = skin.rows.slice();
  const evened = relax(rest, skin, topology, poses, fixed);
  // Small parts lying on skin that was evened out take the same change, or the skin moves out from under them.
  topology.pieces.forEach((piece, index) => {
    if (piece === body || fixed[piece[0]] || piece.some((p) => evened[p])) return;
    const under = [...contacts[index].values()].flat().map(([, q]) => q);
    if (!under.some((q) => evened[q])) return;
    const shift = new Float32Array(bones);
    for (const q of under) {
      for (let b = 0; b < bones; b++) shift[b] += (skin.rows[q * bones + b] - rigged[q * bones + b]) / under.length;
    }
    const apart = widestGap([index]);
    attempt([index], () => shiftRows(skin, piece, shift), () => widestGap([index]) < apart);
  });
  // What was cut is no longer there to stretch.
  const left = Uint32Array.from(before.growth.keys()).filter((e) => !gone[topology.edges[e * 2]]);
  const after = measurePoints(rest, skin, topology, poses, left);

  const indices = mesh.indices.slice();
  for (let i = 0; i < indices.length; i += 3) {
    if (gone[topology.point[indices[i]]]) indices[i + 1] = indices[i + 2] = indices[i];
  }
  return {
    ...writeRows(skin, topology),
    indices,
    before: toVertices(before, topology),
    after: toVertices(after, topology),
    stiffened,
    cut,
    smoothed: evened.reduce((sum, e) => sum + e, 0),
  };
}

