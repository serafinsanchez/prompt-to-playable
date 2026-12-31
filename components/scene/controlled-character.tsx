"use client";

import { useThree } from "@react-three/fiber";
import Ecctrl, { type CustomEcctrlRigidBody } from "ecctrl";
import { useCallback, useRef, useState } from "react";
import { CharacterBody } from "./character-body";
import type { CharacterSource } from "./clip-binding";
import {
  CAM_DISTANCE,
  CAM_DISTANCE_PORTRAIT,
  FALL_GRAVITY_SCALE,
  JUMP_VELOCITY,
  SPRINT_MULT,
  WALK_FULL_SPEED,
} from "./controls";
import { StageColliders } from "./stage-colliders";
import { usePrefersReducedMotion } from "./use-prefers-reduced-motion";

/**
 * Start turned to the camera, which rests at −Z: a cold visitor meets a
 * face, not a back. The first W press turns the character around.
 */
const START_YAW = Math.PI;

/** Turn rates (rad/s). High enough is a cut: used for reduced motion and to settle the start pose. */
const TURN_SPEED = 15;
const TURN_SPEED_CUT = 1000;

/**
 * ecctrl-driven playable knight (US-01b): WASD/arrows walk, Shift runs,
 * Space jumps, E waves; smooth-damped follow cam that respects
 * `prefers-reduced-motion` by cutting instead of gliding.
 */
export function ControlledCharacter({ source }: { source: CharacterSource }) {
  const reducedMotion = usePrefersReducedMotion();
  const body = useRef<CustomEcctrlRigidBody>(null);
  const size = useThree((state) => state.size);
  // Frozen at mount: ecctrl reads camInitDis once, and remounting would teleport the knight.
  const [camDistance] = useState(() =>
    size.width / size.height < 0.75 ? CAM_DISTANCE_PORTRAIT : CAM_DISTANCE,
  );
  // characterInitDir only sets ecctrl's target heading; its actual heading starts
  // at 0 and would pirouette on arrival. Cut straight to the target, then turn normally.
  const [settled, setSettled] = useState(false);
  const onFirstFrames = useCallback(() => setSettled(true), []);

  return (
    <>
      <StageColliders />
      <Ecctrl
        ref={body}
        animated
        ccd
        position={[0, 1.2, 0]}
        characterInitDir={START_YAW}
        // Off, ecctrl turns the model directly. On, it chases the heading with a
        // torque per rendered frame, which spins the character out below about 10 fps.
        autoBalance={false}
        capsuleHalfHeight={0.55}
        capsuleRadius={0.3}
        floatHeight={0.2}
        maxVelLimit={WALK_FULL_SPEED}
        sprintMult={SPRINT_MULT}
        jumpVel={JUMP_VELOCITY}
        fallingGravityScale={FALL_GRAVITY_SCALE}
        camInitDis={-camDistance}
        camMaxDis={-camDistance - 2}
        camMinDis={-1.4}
        camTargetPos={{ x: 0, y: -0.2, z: 0 }}
        // Start above and behind, pitched down — the lit floor pool stays in frame.
        camInitDir={{ x: 0.3, y: 0 }}
        // Camera pitch floor stays above the horizon — it can never dip under the stage.
        camLowLimit={0.12}
        camUpLimit={1.2}
        camCollision
        // Reduced motion: lerp factors this high are cuts, not glides (DESIGN.md).
        camFollowMult={reducedMotion ? 1000 : 11}
        camLerpMult={reducedMotion ? 1000 : 25}
        turnSpeed={reducedMotion || !settled ? TURN_SPEED_CUT : TURN_SPEED}
      >
        <CharacterBody source={source} body={body} onFirstFrames={onFirstFrames} />
      </Ecctrl>
    </>
  );
}
