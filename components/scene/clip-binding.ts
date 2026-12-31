import * as THREE from "three";

/**
 * The five clips every character ships with. Same names, same order as
 * ANIMATION_CLIPS in lib/meshy/types.ts — the order Meshy's one-file
 * animate output is bound by.
 */
export const CLIP_NAMES = ["idle", "walk", "run", "jump", "emote"] as const;
export type ClipName = (typeof CLIP_NAMES)[number];

/**
 * Manifest-shaped pointer to a character's GLBs. US-02 swaps sources
 * (spike knight → gallery manifest entries) without touching the loaders.
 */
export interface CharacterSource {
  rig: string;
  /**
   * One GLB per clip (the gallery), or a single GLB holding all five in
   * CLIP_NAMES order (Meshy's v2 `action_ids` output, used by live runs).
   */
  clips: Record<ClipName, string> | string;
}

/** The clip GLBs to load — also the exact cache key `useGLTF` stores them under. */
export function clipUrls(source: CharacterSource): string[] {
  const { clips } = source;
  return typeof clips === "string" ? [clips] : CLIP_NAMES.map((name) => clips[name]);
}

/**
 * Pair loaded GLBs' animations with clip names. By position, not by name:
 * Meshy guarantees `action_ids` order, while clip names are library keys.
 */
export function clipsByName(
  source: CharacterSource,
  gltfs: ReadonlyArray<{ animations: THREE.AnimationClip[] }>,
): Record<ClipName, THREE.AnimationClip | null> {
  const bundled = typeof source.clips === "string";
  return Object.fromEntries(
    CLIP_NAMES.map((name, i) => [
      name,
      (bundled ? gltfs[0]?.animations[i] : gltfs[i]?.animations[0]) ?? null,
    ]),
  ) as Record<ClipName, THREE.AnimationClip | null>;
}

export interface BoundCharacter {
  mixer: THREE.AnimationMixer;
  actions: Record<ClipName, THREE.AnimationAction>;
}

/** Throw naming every clip that didn't come out of its GLB. */
export function assertCompleteClips(
  clips: Record<ClipName, THREE.AnimationClip | null | undefined>,
): asserts clips is Record<ClipName, THREE.AnimationClip> {
  const missing = CLIP_NAMES.filter((name) => !clips[name]);
  if (missing.length > 0) {
    throw new Error(
      `Character clips missing from their GLBs: ${missing.join(", ")}. ` +
        "Expected one AnimationClip per clip GLB, or all five in one GLB in CLIP_NAMES order.",
    );
  }
}

/**
 * Bind the five animation clips to a rigged scene through a single
 * AnimationMixer. Proven in the TASK-05 spike: Meshy's animate clips have
 * tracks that target the rig skeleton directly, so binding is zero-retarget.
 */
export function bindCharacterClips(
  rigScene: THREE.Object3D,
  clips: Record<ClipName, THREE.AnimationClip | null | undefined>,
): BoundCharacter {
  assertCompleteClips(clips);
  const mixer = new THREE.AnimationMixer(rigScene);
  const actions = Object.fromEntries(
    CLIP_NAMES.map((name) => [name, mixer.clipAction(clips[name])]),
  ) as Record<ClipName, THREE.AnimationAction>;

  return { mixer, actions };
}
