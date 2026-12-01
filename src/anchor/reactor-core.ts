/* A reactor core: what the Anchor's shell draws in its scene (the shell owns the renderer, bloom,
   background, boot ramp and standby). The shell hands it each frame's timing and light. */

import type * as THREE from "three";
/* What DAWN is doing (its state machine); the reactor's ReactorState. */
export type CoreState = "idle" | "listening" | "thinking" | "speaking" | "error";

export interface CoreFrame {
   dt: number; // seconds since the last frame (capped)
   motion: number; // 0 under reduced motion, else 1
   mt: number; // motion time: slows in standby, frozen under reduced motion
   bootGain: number; // the boot ramp, 0 to 1
   lightGain: number; // boot ramp x standby dim: scales every light
   dimCur: number; // the standby dim alone
   parallax: THREE.Vector2; // the pointer's eased parallax (-1 to 1)
}

export interface ReactorCore {
   readonly root: THREE.Object3D;
   setState(state: CoreState): void;
   setLevels(bins: Float32Array | null): void;
   setStrain(load: number): void;
   setHesitation(load: number): void;
   frame(f: CoreFrame): void;
   dispose(): void;
}
