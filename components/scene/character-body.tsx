"use client";

import { useKeyboardControls } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useGame, type CustomEcctrlRigidBody, type userDataType } from "ecctrl";
import { useEffect, useMemo, useRef, type RefObject } from "react";
import * as THREE from "three";
import { AnimationDriver } from "./animation-driver";
import { ARRIVAL_MS, arrivalScale } from "./arrival";
import { useBoundCharacter } from "./character";
import type { CharacterSource } from "./clip-binding";
import { CONTROL } from "./controls";
import { STANDING, stepFooting } from "./footing";
import { GROUNDED, stepAirState, timeToLand } from "./jump";
import type { MotionMode } from "./locomotion";
import { usePrefersReducedMotion } from "./use-prefers-reduced-motion";
import { useSkinCheck } from "./use-skin-check";

declare global {
  interface Window {
    /** Test bridge: the knight's world position, updated every frame (Playwright reads it). */
    __ptpCharacterPosition?: [number, number, number];
    /** Test bridge: rig URL of the character currently on stage (set once its GLBs are bound). */
    __ptpCharacterRig?: string;
    /** Test bridge: the live skeleton, so tests can measure where feet and hips really are. */
    __ptpCharacterScene?: THREE.Object3D;
  }
}

/**
 * ecctrl state names → our clip names. We only read "emote" back: the store
 * gates it to idle and drops it on movement. Gait and airtime come from the
 * physics body, which knows better (see `jump.ts`).
 */
const ANIMATION_SET = {
  idle: "idle",
  walk: "walk",
  run: "run",
  jump: "jump",
  jumpIdle: "jump",
  jumpLand: "idle",
  action1: "emote",
} as const;

/** Smoothing for the measured ground speed — physics jitter stays out of the blend. */
const SPEED_DAMP = 12;

/**
 * The rigged knight inside ecctrl's capsule: feeds the animation driver from
 * the physics body and measured ground travel.
 */
export function CharacterBody({
  source,
  body,
  onFirstFrames,
}: {
  source: CharacterSource;
  body: RefObject<CustomEcctrlRigidBody | null>;
  /** Fires once, after the body has been simulated facing its start direction. */
  onFirstFrames: () => void;
}) {
  const { scene, bound, motion, skin } = useBoundCharacter(source);
  useSkinCheck(skin, source.rig);
  /** Origin at the capsule's centre. */
  const center = useRef<THREE.Group>(null);
  /** Origin at the soles, so the arrival scale grows from the floor up. */
  const feet = useRef<THREE.Group>(null);
  const driver = useRef<AnimationDriver | null>(null);
  const lastPosition = useRef<THREE.Vector3 | null>(null);
  const smoothedSpeed = useRef(0);
  const air = useRef(GROUNDED);
  const footing = useRef(STANDING);
  const frames = useRef(0);
  const worldPosition = useMemo(() => new THREE.Vector3(), []);
  // US-07 swap-in arrival: one 380ms scale settle per mount — the boundary is
  // keyed by rig, so every character taking the stage gets its entrance.
  const arrivalElapsedMs = useRef(0);
  const reducedMotion = usePrefersReducedMotion();

  const [subscribeKeys] = useKeyboardControls();

  useEffect(() => {
    driver.current = new AnimationDriver(bound, motion);
  }, [bound, motion]);

  // Hand ecctrl our clip names so its state machine speaks them back. Its
  // store outlives a gallery swap, so clear the last character's state too:
  // one swapped in mid-wave would otherwise wave forever.
  useEffect(() => {
    useGame.getState().initializeAnimationSet(ANIMATION_SET);
    useGame.getState().reset();
  }, []);

  // Gallery swaps (US-02) assert against this — it flips only after the new rig is bound.
  useEffect(() => {
    window.__ptpCharacterRig = source.rig;
    window.__ptpCharacterScene = scene;
  }, [source, scene]);

  // ecctrl only fires action1 from gamepads — wire the emote key ourselves.
  // The store gates it to idle, so movement naturally blocks the wave.
  useEffect(() => {
    if (!subscribeKeys) return;
    return subscribeKeys(
      (state) => state[CONTROL.emote],
      (pressed) => {
        if (pressed) useGame.getState().action1?.();
      },
    );
  }, [subscribeKeys]);

  // The wave restarts each time its state begins, and hands back to idle when done.
  useEffect(
    () =>
      useGame.subscribe(
        (state) => state.curAnimation,
        (curAnimation) => {
          if (curAnimation === "emote") driver.current?.emote();
        },
      ),
    [],
  );

  useEffect(() => {
    const onFinished = (event: { action: THREE.AnimationAction }) => {
      if (event.action === bound.actions.emote) useGame.getState().reset();
    };
    bound.mixer.addEventListener("finished", onFinished);
    return () => bound.mixer.removeEventListener("finished", onFinished);
  }, [bound]);

  useFrame((_, delta) => {
    const rigidBody = body.current?.group;
    if (!center.current || !feet.current || !driver.current || !rigidBody) return;

    frames.current += 1;
    if (frames.current === 3) onFirstFrames();

    if (arrivalElapsedMs.current < ARRIVAL_MS) {
      arrivalElapsedMs.current += delta * 1000;
      feet.current.scale.setScalar(arrivalScale(arrivalElapsedMs.current, reducedMotion));
    }

    // Measured planar ground travel: its speed picks the blend, its length moves the feet.
    center.current.getWorldPosition(worldPosition);
    const distance = lastPosition.current
      ? Math.hypot(
          worldPosition.x - lastPosition.current.x,
          worldPosition.z - lastPosition.current.z,
        )
      : 0;
    if (delta > 0) {
      smoothedSpeed.current = THREE.MathUtils.damp(
        smoothedSpeed.current,
        distance / delta,
        SPEED_DAMP,
        delta,
      );
    }
    lastPosition.current = (lastPosition.current ?? new THREE.Vector3()).copy(worldPosition);
    window.__ptpCharacterPosition = [worldPosition.x, worldPosition.y, worldPosition.z];

    const verticalSpeed = rigidBody.linvel().y;
    const grounded = (rigidBody.userData as userDataType | undefined)?.canJump ?? true;
    air.current = stepAirState(air.current, verticalSpeed, grounded);
    if (air.current.launched) driver.current.jump();

    footing.current = stepFooting(footing.current, worldPosition.y, air.current.airborne, delta);
    feet.current.position.y = footing.current.lift - worldPosition.y;

    let mode: MotionMode = "locomotion";
    if (air.current.airborne) mode = "airborne";
    else if (useGame.getState().curAnimation === "emote") mode = "emote";
    driver.current.update(delta, {
      mode,
      speed: smoothedSpeed.current,
      distance,
      secondsToLand: timeToLand(verticalSpeed, footing.current.lift),
    });
  });

  return (
    // Meshy clips and ecctrl both face +Z, so the rig needs no turn of its own.
    <group ref={center}>
      <group ref={feet} position={[0, -1, 0]}>
        <primitive object={scene} />
      </group>
    </group>
  );
}
