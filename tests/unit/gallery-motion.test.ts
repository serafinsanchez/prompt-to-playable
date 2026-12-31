/**
 * The scene's motion promises, checked on every committed character with the
 * real Meshy clips. Synthetic rigs prove the maths; these prove the maths
 * describes what Meshy actually ships.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { AnimationDriver } from "../../components/scene/animation-driver";
import { bindCharacterClips, CLIP_NAMES, type ClipName } from "../../components/scene/clip-binding";
import { RUN_FULL_SPEED, WALK_FULL_SPEED } from "../../components/scene/controls";
import { nativeSpeed } from "../../components/scene/gait";
import { prepareClips, type PreparedClips } from "../../components/scene/prepare-clips";

const PUBLIC = join(__dirname, "../../public");
const DT = 1 / 120;

interface ManifestEntry {
  slug: string;
  clipPaths: Record<ClipName, string>;
}
const manifest = JSON.parse(
  readFileSync(join(PUBLIC, "gallery/manifest.json"), "utf8"),
) as ManifestEntry[];

async function load(entry: ManifestEntry) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const clips = {} as Record<ClipName, THREE.AnimationClip>;
  let scene = new THREE.Group();
  for (const name of CLIP_NAMES) {
    const file = readFileSync(join(PUBLIC, entry.clipPaths[name]));
    const gltf = await loader.parseAsync(new Uint8Array(file).buffer, "");
    clips[name] = gltf.animations[0];
    // Clip GLBs keep the full node tree, which spares the test a textured rig load.
    if (name === "idle") scene = gltf.scene;
  }
  return { scene, clips };
}

/** World position of a bone. v2 rigs prefix every name; three drops the colon from "mixamorig:". */
const at = (scene: THREE.Object3D, name: string) => {
  const bone = scene.getObjectByName(`mixamorig${name}`) ?? scene.getObjectByName(name);
  if (!bone) throw new Error(`no bone "${name}"`);
  return bone.getWorldPosition(new THREE.Vector3());
};
const UP = new THREE.Vector3(0, 1, 0);

describe.each(manifest.map((entry) => [entry.slug, entry] as const))("%s", (_, entry) => {
  let scene: THREE.Object3D;
  let motion: PreparedClips;
  let driver: AnimationDriver;

  beforeAll(async () => {
    const character = await load(entry);
    scene = character.scene;
    motion = prepareClips(scene, character.clips);
    driver = new AnimationDriver(bindCharacterClips(scene, motion.clips), motion);
  });

  /** Travel +Z at `speed` for two seconds after settling; collect both toes and the chest's facing. */
  function travel(speed: number) {
    const step = () => driver.update(DT, { mode: "locomotion", speed, distance: speed * DT });
    for (let i = 0; i < 240; i++) step();
    const toes: Record<"Left" | "Right", THREE.Vector3[]> = { Left: [], Right: [] };
    const facing = new THREE.Vector3();
    for (let i = 0; i < 480; i++) {
      step();
      scene.updateMatrixWorld(true);
      for (const side of ["Left", "Right"] as const) {
        const toe = at(scene, `${side}ToeBase`);
        toe.z += speed * DT * i;
        toes[side].push(toe);
      }
      // Square to the shoulders, averaged over whole strides so the arm swing cancels.
      const across = at(scene, "LeftArm").sub(at(scene, "RightArm")).setY(0).normalize();
      facing.add(across.cross(UP));
    }
    let slide = 0;
    let planted = 0;
    for (const path of Object.values(toes)) {
      const floor = Math.min(...path.map((point) => point.y));
      for (let i = 1; i < path.length; i++) {
        if (path[i].y > floor + 0.025) continue;
        slide += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z) / DT;
        planted += 1;
      }
    }
    return {
      slide: slide / planted / speed,
      yaw: THREE.MathUtils.radToDeg(Math.atan2(facing.x, facing.z)),
    };
  }

  it("ships the gait the scene is tuned for", () => {
    expect(motion.gaits.walk.cycles).toBe(3);
    expect(motion.gaits.run.cycles).toBe(1);
    expect(nativeSpeed(motion.gaits.walk)).toBeGreaterThan(0.6);
    expect(nativeSpeed(motion.gaits.walk)).toBeLessThan(0.8);
    expect(nativeSpeed(motion.gaits.run)).toBeGreaterThan(3.6);
    expect(nativeSpeed(motion.gaits.run)).toBeLessThan(4.8);
    expect(motion.flight!.takeoff).toBeCloseTo(0.5, 1);
  });

  it("looks where it's going and plants its feet, walking and sprinting", () => {
    const walk = travel(WALK_FULL_SPEED);
    expect(Math.abs(walk.yaw)).toBeLessThan(8);
    // Was 0.66 to 0.71 with the walk clip played at rate 1 for 2.1 m/s.
    expect(walk.slide).toBeLessThan(0.22);

    const run = travel(RUN_FULL_SPEED);
    expect(Math.abs(run.yaw)).toBeLessThan(8);
    // Mostly the run clip's own uneven foot speed; no playback rate removes it.
    expect(run.slide).toBeLessThan(0.32);
  });
});
