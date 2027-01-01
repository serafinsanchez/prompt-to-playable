"use client";

import { useGLTF } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import type * as THREE from "three";
import {
  assertCompleteClips,
  bindCharacterClips,
  clipsByName,
  clipUrls,
  type BoundCharacter,
  type CharacterSource,
  type ClipName,
} from "./clip-binding";
import { lightMappedMetals, normalizeMeshyMaterials } from "./meshy-material";
import { prepareClips, type PreparedClips } from "./prepare-clips";
import { readSkinSource, type SkinSource } from "./skin-source";

/**
 * Load a character's rig + clip GLBs and bind them through one mixer
 * (see `clip-binding.ts`). Suspends while GLBs load — call inside
 * <Suspense>. Both the idle display (US-01a) and the controller
 * (US-01b) build on this.
 */
export function useBoundCharacter(source: CharacterSource): {
  scene: THREE.Object3D;
  bound: BoundCharacter;
  /** What the clips' feet do, measured at load. Drives the locomotion blend. */
  motion: PreparedClips;
  /** Its skin as Meshy made it, for the repair and the skin check. */
  skin: SkinSource | null;
} {
  const rig = useGLTF(source.rig);
  const urls = useMemo(() => clipUrls(source), [source]);
  const clipGltfs = useGLTF(urls);

  const { bound, motion, skin } = useMemo(() => {
    const clips = clipsByName(source, clipGltfs);
    assertCompleteClips(clips);
    // Meshy rigs glow their own basecolor and default to full metal — undo both.
    normalizeMeshyMaterials(rig.scene);
    const skin = readSkinSource(rig.scene, clips);
    const motion = prepareClips(rig.scene, clips);
    return { skin, bound: bindCharacterClips(rig.scene, motion.clips), motion };
  }, [source, rig.scene, clipGltfs]);

  useEffect(
    () => () => {
      bound.mixer.stopAllAction();
    },
    [bound],
  );

  // The stage sets its environment in an effect that runs before this one.
  const stage = useThree((state) => state.scene);
  useEffect(() => lightMappedMetals(rig.scene, stage.environment), [rig.scene, stage]);

  return { scene: rig.scene, bound, motion, skin };
}

/**
 * Static display character: keeps the named clip playing. The
 * controllable knight lives in `character-body.tsx`.
 */
export function Character({
  source,
  clip = "idle",
}: {
  source: CharacterSource;
  clip?: ClipName;
}) {
  const { scene, bound } = useBoundCharacter(source);

  useEffect(() => {
    const action = bound.actions[clip];
    action.reset().fadeIn(0.2).play();
    return () => {
      action.fadeOut(0.2);
    };
  }, [bound, clip]);

  // The idle is content, not chrome — it keeps playing under reduced motion.
  useFrame((_, delta) => bound.mixer.update(delta));

  return <primitive object={scene} />;
}
