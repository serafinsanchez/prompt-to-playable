import * as THREE from "three";
import { CLIP_NAMES, type BoundCharacter } from "./clip-binding";
import { gaitClipTime } from "./gait";
import { jumpRate } from "./jump";
import { advanceGaitPhase, computeClipWeights, type ClipWeights, type MotionMode } from "./locomotion";
import type { PreparedClips } from "./prepare-clips";

/** How fast blend weights chase their targets (exponential damping λ). */
const WEIGHT_DAMP = 10;
/** Below this weight the old jump pose is too faint to need fading out. */
const VISIBLE_WEIGHT = 0.05;
/** Takeoff is instant in physics, so the jump pose has to arrive sooner than a gait change. */
const TAKEOFF_DAMP = 20;

export interface MotionStep {
  mode: MotionMode;
  /** Smoothed ground speed, m/s. Picks the blend. */
  speed: number;
  /** Metres actually covered on the ground this frame. Drives the feet. */
  distance: number;
  /** While airborne: seconds until the body is back on the floor. */
  secondsToLand?: number;
}

/**
 * Plays one bound character: owns the mixer's weights and clock. Idle is
 * the floor of the blend, so the character is never frozen.
 */
export class AnimationDriver {
  private readonly weights: ClipWeights = { idle: 1, walk: 0, run: 0, jump: 0, emote: 0 };
  /** Shared by walk and run, in stride cycles. */
  private gaitPhase = 0;
  /**
   * Two copies of the jump. Holding Space jumps again on landing, and one
   * action can't be at its landing and its takeoff at once: restarting it
   * snaps the pose. The spare fades the old jump out under the new one.
   */
  private jumping: THREE.AnimationAction;
  private spare: THREE.AnimationAction;
  /** The current jump's share of the jump weight. */
  private jumpShare = 1;

  constructor(
    private readonly bound: BoundCharacter,
    private readonly motion: Pick<PreparedClips, "gaits" | "flight">,
  ) {
    // Every clip runs from frame one; weights decide who owns the pose.
    for (const name of CLIP_NAMES) {
      const action = bound.actions[name];
      action.reset().play();
      action.setEffectiveWeight(this.weights[name]);
    }
    this.jumping = bound.actions.jump;
    // A clone, because the mixer hands back the same action for the same clip.
    this.spare = bound.mixer.clipAction(this.jumping.getClip().clone());
    this.spare.reset().play();
    this.spare.setEffectiveWeight(0);
    // Gait clips are posed by phase, not by the clock.
    bound.actions.walk.setEffectiveTimeScale(0);
    bound.actions.run.setEffectiveTimeScale(0);
  }

  /**
   * Restart the jump clip at its takeoff. The crouch before it is skipped:
   * the body is already rising on the frame the key goes down.
   */
  jump(): void {
    if (this.weights.jump > VISIBLE_WEIGHT) {
      [this.jumping, this.spare] = [this.spare, this.jumping];
      this.jumpShare = 0;
    }
    this.playOnce(this.jumping, this.motion.flight?.takeoff ?? 0);
  }

  emote(): void {
    this.playOnce(this.bound.actions.emote, 0);
  }

  /** The jump action that owns the pose now. */
  get jumpAction(): THREE.AnimationAction {
    return this.jumping;
  }

  private playOnce(action: THREE.AnimationAction, start: number): void {
    action.reset().setLoop(THREE.LoopOnce, 1).play();
    action.clampWhenFinished = true;
    action.time = start;
    action.setEffectiveTimeScale(1);
  }

  update(delta: number, { mode, speed, distance, secondsToLand }: MotionStep): void {
    const { actions, mixer } = this.bound;
    const { gaits, flight } = this.motion;
    const targets = computeClipWeights(mode, speed, gaits);
    const damp = mode === "airborne" ? TAKEOFF_DAMP : WEIGHT_DAMP;
    for (const name of CLIP_NAMES) {
      this.weights[name] = THREE.MathUtils.damp(this.weights[name], targets[name], damp, delta);
      if (name !== "jump") actions[name].setEffectiveWeight(this.weights[name]);
    }
    this.jumpShare = THREE.MathUtils.damp(this.jumpShare, 1, TAKEOFF_DAMP, delta);
    this.jumping.setEffectiveWeight(this.weights.jump * this.jumpShare);
    this.spare.setEffectiveWeight(this.weights.jump * (1 - this.jumpShare));

    // The stride has to match the blend on screen, not the one being chased.
    const moving = this.weights.walk + this.weights.run;
    const runShare = moving > 1e-3 ? this.weights.run / moving : 0;
    if (mode === "airborne") {
      if (flight && secondsToLand !== undefined) {
        this.jumping.setEffectiveTimeScale(jumpRate(flight, this.jumping.time, secondsToLand));
      }
    } else {
      this.gaitPhase = advanceGaitPhase(this.gaitPhase, distance, delta, runShare, gaits);
      // Down: play on through the clip's landing crouch while it fades out.
      this.jumping.setEffectiveTimeScale(1);
    }
    actions.walk.time = gaitClipTime(gaits.walk, this.gaitPhase);
    actions.run.time = gaitClipTime(gaits.run, this.gaitPhase);

    mixer.update(delta);
  }
}
