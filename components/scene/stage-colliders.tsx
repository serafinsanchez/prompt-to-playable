"use client";

import { CuboidCollider, RigidBody } from "@react-three/rapier";
import { STAGE_BOUNDS } from "./controls";

/** Invisible floor + four walls: the knight stays on the lit stage (US-01b req 4). */
export function StageColliders() {
  const wall = STAGE_BOUNDS + 0.5;
  return (
    <RigidBody type="fixed" colliders={false}>
      <CuboidCollider args={[wall + 2, 1, wall + 2]} position={[0, -1, 0]} />
      <CuboidCollider args={[0.5, 4, wall + 2]} position={[wall, 4, 0]} />
      <CuboidCollider args={[0.5, 4, wall + 2]} position={[-wall, 4, 0]} />
      <CuboidCollider args={[wall + 2, 4, 0.5]} position={[0, 4, wall]} />
      <CuboidCollider args={[wall + 2, 4, 0.5]} position={[0, 4, -wall]} />
    </RigidBody>
  );
}
