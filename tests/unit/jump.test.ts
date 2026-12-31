import { describe, expect, it } from "vitest";
import {
  FALL_GRAVITY_SCALE,
  GRAVITY,
  JUMP_VELOCITY,
} from "../../components/scene/controls";
import { STANDING, stepFooting } from "../../components/scene/footing";
import {
  findFlight,
  GROUNDED,
  jumpRate,
  stepAirState,
  timeToLand,
  type AirState,
} from "../../components/scene/jump";
import { probeSkeleton, sampleClip } from "../../components/scene/skeleton";
import { jumpPose, makeClip, makeRig, stridePose, V1_LAYOUT, WALK_SPEC } from "./synthetic-rig";

describe("findFlight", () => {
  const probe = probeSkeleton(makeRig(V1_LAYOUT));

  it("finds when both feet are up", () => {
    const flight = findFlight(sampleClip(probe, makeClip("jump", V1_LAYOUT, 1.6, jumpPose), 96));
    expect(flight!.takeoff).toBeCloseTo(0.5, 1);
    expect(flight!.landing).toBeCloseTo(1.1, 1);
  });

  it("is null for a clip that always has a foot down", () => {
    const walk = makeClip("walk", V1_LAYOUT, 4.2, stridePose(WALK_SPEC));
    expect(findFlight(sampleClip(probe, walk, 120))).toBeNull();
  });
});

describe("timeToLand", () => {
  it("matches a stepped simulation of ecctrl's rise and heavier fall", () => {
    for (const launch of [1.5, 3.6, 4.3]) {
      let [speed, height, time] = [launch, 0.001, 0];
      const dt = 1e-4;
      while (height > 0) {
        speed -= GRAVITY * (speed < 0 ? FALL_GRAVITY_SCALE : 1) * dt;
        height += speed * dt;
        time += dt;
      }
      expect(timeToLand(launch, 0)).toBeCloseTo(time, 2);
    }
  });

  it("counts down through the fall to zero on the floor", () => {
    expect(timeToLand(-2, 0.3)).toBeLessThan(timeToLand(0, 0.3));
    expect(timeToLand(-3, 0)).toBe(0);
  });
});

describe("jumpRate", () => {
  const flight = { takeoff: 0.5, landing: 1.1 };

  it("spreads what's left of the clip's airtime over what's left of the real one", () => {
    expect(jumpRate(flight, 0.5, 0.6)).toBeCloseTo(1, 6);
    expect(jumpRate(flight, 0.8, 0.6)).toBeCloseTo(0.5, 6);
  });

  it("caps the speed of a tiny hop and holds the reach if the clip gets there first", () => {
    expect(jumpRate(flight, 0.5, 0.01)).toBeLessThanOrEqual(2);
    expect(jumpRate(flight, 1.1, 0.2)).toBe(0);
  });
});

describe("stepAirState", () => {
  const run = (steps: Array<[number, boolean]>) => {
    const states: AirState[] = [];
    let state = GROUNDED;
    for (const [speed, grounded] of steps) states.push((state = stepAirState(state, speed, grounded)));
    return states;
  };

  it("launches once, even while the ground ray still hits", () => {
    const states = run([[0, true], [JUMP_VELOCITY, true], [3.2, true], [2.8, false], [-2, false], [-3, true]]);
    expect(states.map((s) => s.launched)).toEqual([false, true, false, false, false, false]);
    expect(states.map((s) => s.airborne)).toEqual([false, true, true, true, true, false]);
  });

  it("launches again on a bunny hop that never settles between jumps", () => {
    const states = run([[JUMP_VELOCITY, true], [1, false], [-4, false], [JUMP_VELOCITY, true]]);
    expect(states.map((s) => s.launched)).toEqual([true, false, false, true]);
  });

  it("ignores the float spring bobbing the capsule", () => {
    expect(run([[0.8, true], [-0.6, true], [0.9, false]]).every((s) => !s.airborne)).toBe(true);
  });
});

describe("stepFooting", () => {
  const dt = 1 / 60;

  it("keeps the soles on the floor wherever the capsule happens to ride", () => {
    for (const ride of [0.86, 1.0, 1.02]) {
      expect(stepFooting(STANDING, ride, false, dt).lift).toBe(0);
    }
  });

  it("carries the soles up with a jump, and never below the floor on the way back", () => {
    let footing = stepFooting(STANDING, 1, false, dt);
    footing = stepFooting(footing, 1.4, true, dt);
    expect(footing.lift).toBeCloseTo(0.4, 6);
    footing = stepFooting(footing, 0.9, true, dt);
    expect(footing.lift).toBe(0);
  });

  it("settles instead of snapping when ecctrl calls it landed early", () => {
    let footing = stepFooting({ ride: 1, lift: 0.1 }, 1.1, false, dt);
    expect(footing.lift).toBeGreaterThan(0.05);
    for (let i = 0; i < 30; i++) footing = stepFooting(footing, 1, false, dt);
    expect(footing.lift).toBeLessThan(0.001);
  });
});
