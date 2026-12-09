import * as THREE from 'three';
import { forwardFromYaw, type KartPose } from '../sim/KartSim.ts';
import type { Vec3 } from '../sim/TrackMath.ts';

export interface ChaosCameraTarget {
  readonly packCenter: Vec3;
  readonly packForward: Vec3;
  readonly focusPos: Vec3 | null;
  readonly focusStrength: number;
}

export class MenuCamera {
  private readonly camera: THREE.PerspectiveCamera;
  private currentPos = new THREE.Vector3();
  private currentLook = new THREE.Vector3();
  private currentFov = 58;
  private orbitClock = 0;
  private trauma = 0;
  private shakeClock = 0;
  private initialized = false;
  private reducedMotion = false;
  private shakeStrength = 1.0;

  private readonly tmpTarget = new THREE.Vector3();
  private readonly tmpFocus = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpDesiredPos = new THREE.Vector3();
  private readonly tmpDesiredLook = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  public setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    if (enabled) this.trauma = 0;
  }

  public setShakeStrength(strength: number): void {
    this.shakeStrength = Math.max(0, Math.min(1, strength));
  }

  public addTrauma(amount: number): void {
    if (this.reducedMotion || this.shakeStrength <= 0.01) return;
    this.trauma = Math.min(1, Math.max(0, this.trauma + amount));
  }

  public reset(center: Vec3, forward: Vec3): void {
    this.orbitClock = 0;
    this.trauma = 0;
    this.currentFov = 58;
    this.initialized = true;

    this.tmpFwd.set(forward.x, 0, forward.z).normalize();
    if (this.tmpFwd.lengthSq() < 0.01) this.tmpFwd.set(0, 0, -1);
    this.tmpRight.set(-this.tmpFwd.z, 0, this.tmpFwd.x);

    this.currentPos.set(
      center.x - this.tmpFwd.x * 12.6 + this.tmpRight.x * 7.0,
      center.y + 3.7,
      center.z - this.tmpFwd.z * 12.6 + this.tmpRight.z * 7.0,
    );
    const rightBias = window.innerWidth >= 820 ? 3.0 : 0;
    this.currentLook.set(
      center.x - this.tmpRight.x * rightBias,
      center.y + 1.0,
      center.z - this.tmpRight.z * rightBias,
    );

    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
  }

  public updateChaos(target: ChaosCameraTarget, dt: number): void {
    if (!this.initialized) {
      this.reset(target.packCenter, target.packForward);
      return;
    }

    const motionScale = this.reducedMotion ? 0.18 : 1.0;
    this.orbitClock += dt * motionScale;

    this.tmpTarget.set(
      target.packCenter.x,
      target.packCenter.y + 0.9,
      target.packCenter.z,
    );

    if (target.focusPos && target.focusStrength > 0.01) {
      this.tmpFocus.set(
        target.focusPos.x,
        target.focusPos.y + 0.9,
        target.focusPos.z,
      );
      this.tmpTarget.lerp(this.tmpFocus, 0.36 * target.focusStrength);
    }

    this.tmpFwd.set(target.packForward.x, 0, target.packForward.z);
    if (this.tmpFwd.lengthSq() < 0.001) {
      this.tmpFwd.set(0, 0, -1);
    } else {
      this.tmpFwd.normalize();
    }

    // Swooping orbital angle around the pack (mostly rear-quarter to front-quarter sweeps)
    const baseYaw = Math.atan2(-this.tmpFwd.x, -this.tmpFwd.z);
    const orbitAngle = baseYaw + Math.PI * 0.72 + Math.sin(this.orbitClock * 0.34) * 0.78;
    const distance = 12.8 + Math.sin(this.orbitClock * 0.52) * 1.6 - target.focusStrength * 1.4;
    const height = 3.5 + Math.sin(this.orbitClock * 0.45 + 0.8) * 1.1;

    const offsetX = -Math.sin(orbitAngle) * distance;
    const offsetZ = -Math.cos(orbitAngle) * distance;

    this.tmpDesiredPos.set(
      this.tmpTarget.x + offsetX,
      Math.max(target.packCenter.y + 2.0, this.tmpTarget.y + height),
      this.tmpTarget.z + offsetZ,
    );

    // Camera-right vector relative to look direction so all 5 karts sit cleanly in right 65% of viewport
    this.tmpFwd.subVectors(this.tmpTarget, this.tmpDesiredPos).normalize();
    this.tmpRight.set(-this.tmpFwd.z, 0, this.tmpFwd.x).normalize();
    const rightBias = window.innerWidth >= 820 ? 3.1 : 0;

    this.tmpDesiredLook.copy(this.tmpTarget).addScaledVector(this.tmpRight, -rightBias);

    const posAlpha = 1 - Math.exp(-4.8 * dt);
    const lookAlpha = 1 - Math.exp(-6.2 * dt);
    this.currentPos.lerp(this.tmpDesiredPos, posAlpha);
    this.currentLook.lerp(this.tmpDesiredLook, lookAlpha);

    const desiredFov = 58 - target.focusStrength * 6.5;
    this.currentFov += (desiredFov - this.currentFov) * (1 - Math.exp(-5.0 * dt));
    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();

    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);

    if (this.trauma > 0 && !this.reducedMotion) {
      this.trauma = Math.max(0, this.trauma - 1.4 * dt);
      this.shakeClock += dt * 28;
      const shake = this.trauma * this.trauma * this.shakeStrength;
      this.camera.position.x += 0.28 * shake * Math.sin(this.shakeClock * 1.7);
      this.camera.position.y += 0.18 * shake * Math.sin(this.shakeClock * 2.3);
      this.camera.rotation.z += 0.018 * shake * Math.sin(this.shakeClock * 1.1);
    }
  }

  public updateShowcase(pose: KartPose, dt: number): void {
    const motionScale = this.reducedMotion ? 0.15 : 1.0;
    this.orbitClock += dt * motionScale;

    const fwd = forwardFromYaw(pose.yaw);
    const baseYaw = Math.atan2(-fwd.x, -fwd.z);
    // Hero front-3/4 angle looking toward the selected kart on the starting grid
    const camYaw = baseYaw + 0.58 + Math.sin(this.orbitClock * 0.45) * 0.16;
    const dist = 5.4;
    const camX = pose.position.x - Math.sin(camYaw) * dist;
    const camZ = pose.position.z - Math.cos(camYaw) * dist;
    const camY = pose.position.y + 1.85 + Math.sin(this.orbitClock * 0.6) * 0.14;

    this.tmpDesiredPos.set(camX, camY, camZ);
    this.tmpTarget.set(pose.position.x, pose.position.y + 0.72, pose.position.z);

    this.tmpFwd.subVectors(this.tmpTarget, this.tmpDesiredPos).normalize();
    this.tmpRight.set(-this.tmpFwd.z, 0, this.tmpFwd.x).normalize();
    const rightBias = window.innerWidth >= 820 ? 1.15 : 0;
    this.tmpDesiredLook.copy(this.tmpTarget).addScaledVector(this.tmpRight, -rightBias);

    if (!this.initialized) {
      this.currentPos.copy(this.tmpDesiredPos);
      this.currentLook.copy(this.tmpDesiredLook);
      this.initialized = true;
    } else {
      const alpha = 1 - Math.exp(-7.5 * dt);
      this.currentPos.lerp(this.tmpDesiredPos, alpha);
      this.currentLook.lerp(this.tmpDesiredLook, alpha);
    }

    const desiredFov = 46;
    this.currentFov += (desiredFov - this.currentFov) * (1 - Math.exp(-6.0 * dt));
    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();

    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
  }
}
