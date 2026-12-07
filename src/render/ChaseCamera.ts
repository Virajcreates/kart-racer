import * as THREE from 'three';
import { forwardFromYaw, type KartPose } from '../sim/KartSim.ts';

export interface ChaseCameraOptions {
  readonly baseFov?: number;
  readonly boostFov?: number;
  readonly followDistance?: number;
  readonly followHeight?: number;
  readonly lookAheadDistance?: number;
  readonly lookHeight?: number;
  readonly positionRate?: number;
  readonly lookRate?: number;
  readonly headingRate?: number;
}

export class ChaseCamera {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly baseFov: number;
  private readonly boostFov: number;
  private readonly followDistance: number;
  private readonly followHeight: number;
  private readonly lookAheadDistance: number;
  private readonly lookHeight: number;
  private readonly positionRate: number;
  private readonly lookRate: number;
  private readonly headingRate: number;

  private currentPos = new THREE.Vector3();
  private currentLookAt = new THREE.Vector3();
  private smoothedYaw = 0;
  private currentFov: number;
  private initialized = false;
  private trauma = 0;
  private shakeClock = 0;
  private reducedMotion = false;
  private shakeStrength = 1.0;

  public setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    if (enabled) this.trauma = 0;
  }

  public setShakeStrength(strength: number): void {
    this.shakeStrength = Math.max(0, Math.min(1, strength));
    if (this.shakeStrength <= 0.001) this.trauma = 0;
  }

  constructor(camera: THREE.PerspectiveCamera, options: ChaseCameraOptions = {}) {
    this.camera = camera;
    this.baseFov = options.baseFov ?? 60;
    this.boostFov = options.boostFov ?? 70;
    this.followDistance = options.followDistance ?? 7.4;
    this.followHeight = options.followHeight ?? 3.1;
    this.lookAheadDistance = options.lookAheadDistance ?? 9.0;
    this.lookHeight = options.lookHeight ?? 1.25;
    this.positionRate = options.positionRate ?? 10.5;
    this.lookRate = options.lookRate ?? 15.0;
    this.headingRate = options.headingRate ?? 7.5;
    this.currentFov = this.baseFov;
  }

  public reset(pose: KartPose): void {
    this.smoothedYaw = pose.yaw;
    const fwd = forwardFromYaw(pose.yaw);

    this.currentPos.set(
      pose.position.x - fwd.x * this.followDistance,
      pose.position.y + pose.hopOffset + this.followHeight,
      pose.position.z - fwd.z * this.followDistance,
    );
    this.currentLookAt.set(
      pose.position.x + fwd.x * this.lookAheadDistance,
      pose.position.y + pose.hopOffset + this.lookHeight,
      pose.position.z + fwd.z * this.lookAheadDistance,
    );
    this.currentFov = this.baseFov;
    this.trauma = 0;
    this.initialized = true;

    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLookAt);
  }

  public addTrauma(amount: number): void {
    if (this.reducedMotion) return;
    this.trauma = Math.min(1, Math.max(0, this.trauma + amount));
  }

  public update(pose: KartPose, speed: number, isBoosting: boolean, dt: number): void {
    if (!this.initialized) {
      this.reset(pose);
      return;
    }

    // Wrap shortest angle delta for frame-rate-independent heading smoothing
    const targetYaw = pose.yaw + pose.visualSlipYaw * 0.15;
    let yawDiff = (targetYaw - this.smoothedYaw + Math.PI) % (Math.PI * 2);
    if (yawDiff < 0) yawDiff += Math.PI * 2;
    yawDiff -= Math.PI;

    const headingAlpha = 1 - Math.exp(-this.headingRate * dt);
    this.smoothedYaw += yawDiff * headingAlpha;

    const fwd = forwardFromYaw(this.smoothedYaw);
    const speedZoom = Math.min(1, Math.max(0, speed / 38));
    const desiredDist = this.followDistance + (isBoosting ? 0.85 : speedZoom * 0.35);

    const desiredPos = new THREE.Vector3(
      pose.position.x - fwd.x * desiredDist,
      pose.position.y + this.followHeight + pose.hopOffset * 0.35,
      pose.position.z - fwd.z * desiredDist,
    );
    // Clamp camera height so it never clips below road/ground plane
    desiredPos.y = Math.max(pose.position.y + 1.2, desiredPos.y);

    const desiredLook = new THREE.Vector3(
      pose.position.x + fwd.x * this.lookAheadDistance,
      pose.position.y + this.lookHeight + pose.hopOffset * 0.25,
      pose.position.z + fwd.z * this.lookAheadDistance,
    );

    const posAlpha = 1 - Math.exp(-this.positionRate * dt);
    const lookAlpha = 1 - Math.exp(-this.lookRate * dt);
    this.currentPos.lerp(desiredPos, posAlpha);
    this.currentLookAt.lerp(desiredLook, lookAlpha);

    const targetFov = isBoosting ? this.boostFov : this.baseFov + speedZoom * 3.5;
    const fovAlpha = 1 - Math.exp(-7.5 * dt);
    if (Math.abs(targetFov - this.currentFov) > 0.02) {
      this.currentFov += (targetFov - this.currentFov) * fovAlpha;
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLookAt);

    // Trauma-based camera shake offset (visual only)
    if (this.trauma > 0) {
      this.trauma = Math.max(0, this.trauma - 1.5 * dt);
      this.shakeClock += dt * 32;
      const shake = this.trauma * this.trauma * this.shakeStrength;
      this.camera.position.x += 0.45 * shake * Math.sin(this.shakeClock * 1.7);
      this.camera.position.y += 0.3 * shake * Math.sin(this.shakeClock * 2.3);
      this.camera.rotation.z += 0.03 * shake * Math.sin(this.shakeClock * 1.1);
    }
  }
}
