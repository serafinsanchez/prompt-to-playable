import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { AnimationDriver } from "../../components/scene/animation-driver";
import { bindCharacterClips } from "../../components/scene/clip-binding";
import { prepareClips } from "../../components/scene/prepare-clips";
import { makeClips, makeRig, V1_LAYOUT, V2_LAYOUT, type RigLayout } from "./synthetic-rig";

const DT = 1 / 60;

function stage(layout: RigLayout = V1_LAYOUT) {
  const scene = makeRig(layout);
  const motion = prepareClips(scene, makeClips(layout));
  const bound = bindCharacterClips(scene, motion.clips);
  const driver = new AnimationDriver(bound, motion);
  const walkFor = (seconds: number, speed: number) => {
    for (let t = 0; t < seconds; t += DT) {
      driver.update(DT, { mode: "locomotion", speed, distance: speed * DT });
    }
  };
  return { scene, bound, driver, motion, walkFor };
}

/** Mean world speed of planted toes while the body travels +Z at `speed`, as a share of it. */
function footSlide(layout: RigLayout, speed: number): number {
  const { scene, driver, walkFor } = stage(layout);
  walkFor(2, speed);
  const toes = ["LeftToeBase", "RightToeBase"].map(
    (name) => scene.getObjectByName(`${layout.prefix}${name}`)!,
  );
  const paths = toes.map(() => [] as THREE.Vector3[]);
  for (let i = 0; i < 240; i++) {
    driver.update(DT, { mode: "locomotion", speed, distance: speed * DT });
    scene.updateMatrixWorld(true);
    toes.forEach((toe, side) => {
      const point = toe.getWorldPosition(new THREE.Vector3());
      point.z += speed * DT * i;
      paths[side].push(point);
    });
  }
  const slides: number[] = [];
  for (const path of paths) {
    const floor = Math.min(...path.map((point) => point.y));
    for (let i = 1; i < path.length; i++) {
      if (path[i].y > floor + 0.005 || path[i - 1].y > floor + 0.005) continue;
      slides.push(Math.abs(path[i].z - path[i - 1].z) / DT);
    }
  }
  return slides.reduce((a, b) => a + b, 0) / slides.length / speed;
}

describe("AnimationDriver", () => {
  it.each([
    ["v1", V1_LAYOUT],
    ["v2", V2_LAYOUT],
  ])("plants feet at both cruise speeds on a %s rig", (_, layout) => {
    // The synthetic clips plant perfectly, so any slide left would be ours.
    expect(footSlide(layout, 0.75)).toBeLessThan(0.03);
    expect(footSlide(layout, 4)).toBeLessThan(0.05);
  });

  it("starts in idle and keeps it playing", () => {
    const { bound, walkFor } = stage();
    walkFor(0.5, 0);
    expect(bound.actions.idle.getEffectiveWeight()).toBeCloseTo(1, 6);
    expect(bound.actions.idle.time).toBeGreaterThan(0.4);
  });

  it("eases weights instead of cutting, and keeps them summing to one", () => {
    const { bound, driver } = stage();
    driver.update(DT, { mode: "locomotion", speed: 4, distance: 4 * DT });
    expect(bound.actions.run.getEffectiveWeight()).toBeGreaterThan(0);
    expect(bound.actions.run.getEffectiveWeight()).toBeLessThan(0.3);
    const total = Object.values(bound.actions).reduce((sum, a) => sum + a.getEffectiveWeight(), 0);
    expect(total).toBeCloseTo(1, 6);
  });

  it("starts the jump at takeoff and touches the clip down when the body lands", () => {
    const { bound, driver, motion } = stage();
    driver.jump();
    expect(driver.jumpAction).toBe(bound.actions.jump);
    expect(bound.actions.jump.time).toBeCloseTo(motion.flight!.takeoff, 6);
    for (const airtime of [0.4, 0.9]) {
      driver.jump();
      for (let t = 0; t < airtime; t += DT) {
        driver.update(DT, { mode: "airborne", speed: 0, distance: 0, secondsToLand: airtime - t });
      }
      expect(driver.jumpAction.time).toBeCloseTo(motion.flight!.landing, 1);
    }
  });

  it("fades the old jump out under a re-jump instead of snapping it back to takeoff", () => {
    const { bound, driver, motion } = stage();
    const old = bound.actions.jump;
    const airborne = (seconds: number) => {
      for (let t = 0; t < seconds; t += DT) {
        driver.update(DT, { mode: "airborne", speed: 0, distance: 0, secondsToLand: 0.6 - t });
      }
    };
    driver.jump();
    airborne(0.6);
    const landed = old.time;

    driver.jump(); // Space is still held as the feet touch down
    expect(old.time).toBe(landed); // the pose on screen didn't jump
    expect(driver.jumpAction.time).toBeCloseTo(motion.flight!.takeoff, 6);
    expect(driver.jumpAction).not.toBe(old);

    airborne(DT / 2); // one frame: still mostly the landing
    expect(old.getEffectiveWeight()).toBeGreaterThan(0.6);
    airborne(0.3);
    expect(old.getEffectiveWeight()).toBeLessThan(0.01);
    expect(driver.jumpAction.getEffectiveWeight()).toBeGreaterThan(0.98);
  });

  it("plays the wave once, restarts it on a second cue, and reports when it's done", () => {
    const { bound, driver } = stage();
    const finished: THREE.AnimationAction[] = [];
    bound.mixer.addEventListener("finished", (event) => finished.push(event.action));
    const wave = (seconds: number) => {
      for (let t = 0; t < seconds; t += DT) {
        driver.update(DT, { mode: "emote", speed: 0, distance: 0 });
      }
    };
    driver.emote();
    wave(1);
    driver.emote();
    expect(bound.actions.emote.time).toBe(0);
    wave(1.5);
    expect(finished).toEqual([]);
    wave(1);
    expect(finished).toEqual([bound.actions.emote]);
  });
});
