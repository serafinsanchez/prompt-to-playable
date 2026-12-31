import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  bindCharacterClips,
  CLIP_NAMES,
  clipsByName,
  clipUrls,
  type CharacterSource,
  type ClipName,
} from "../../components/scene/clip-binding";

function makeClip(name: string): THREE.AnimationClip {
  const track = new THREE.VectorKeyframeTrack(".position", [0, 1], [0, 0, 0, 0, 1, 0]);
  return new THREE.AnimationClip(name, 1, [track]);
}

function makeClipSet(): Record<ClipName, THREE.AnimationClip> {
  return Object.fromEntries(
    CLIP_NAMES.map((name) => [name, makeClip(`Armature|${name}`)]),
  ) as Record<ClipName, THREE.AnimationClip>;
}

describe("bindCharacterClips", () => {
  it("binds all five named actions through a single mixer rooted at the rig scene", () => {
    const rigScene = new THREE.Group();
    const { mixer, actions } = bindCharacterClips(rigScene, makeClipSet());

    expect(mixer.getRoot()).toBe(rigScene);
    for (const name of CLIP_NAMES) {
      const action = actions[name];
      expect(action).toBeDefined();
      expect(action.getMixer()).toBe(mixer);
    }
  });

  it("maps each named action to the clip it was given", () => {
    const rigScene = new THREE.Group();
    const clips = makeClipSet();
    const { actions } = bindCharacterClips(rigScene, clips);

    for (const name of CLIP_NAMES) {
      expect(actions[name].getClip()).toBe(clips[name]);
    }
  });

  it("throws naming the missing clip when a GLB had no animation", () => {
    const rigScene = new THREE.Group();
    const clips: Record<ClipName, THREE.AnimationClip | null> = {
      ...makeClipSet(),
      run: null,
    };

    expect(() => bindCharacterClips(rigScene, clips)).toThrowError(/run/);
  });
});

describe("clip sources", () => {
  const perClip: CharacterSource = {
    rig: "/rig.glb",
    clips: { idle: "/i.glb", walk: "/w.glb", run: "/r.glb", jump: "/j.glb", emote: "/e.glb" },
  };
  const bundled: CharacterSource = { rig: "/rig.glb", clips: "/all.glb" };
  const set = makeClipSet();

  it("reads one clip from each of the gallery's five files", () => {
    expect(clipUrls(perClip)).toEqual(["/i.glb", "/w.glb", "/r.glb", "/j.glb", "/e.glb"]);
    const gltfs = CLIP_NAMES.map((name) => ({ animations: [set[name]] }));
    expect(clipsByName(perClip, gltfs)).toEqual(set);
  });

  it("reads all five, in order, from a live run's single file", () => {
    expect(clipUrls(bundled)).toEqual(["/all.glb"]);
    const animations = CLIP_NAMES.map((name) => set[name]);
    expect(clipsByName(bundled, [{ animations }])).toEqual(set);
  });

  it("reports what a short file is missing instead of shifting clips", () => {
    const clips = clipsByName(bundled, [{ animations: [set.idle, set.walk] }]);
    expect(() => bindCharacterClips(new THREE.Group(), clips)).toThrowError(/run, jump, emote/);
  });
});
