import * as THREE from 'three';

const MAX_PARTICLES = 180;

interface ParticleSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  startScale: number;
  endScale: number;
  life: number;
  maxLife: number;
  color: THREE.Color;
}

export class ParticlePool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly geometry = new THREE.IcosahedronGeometry(0.18, 0);
  private readonly material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  private readonly slots: ParticleSlot[] = [];
  private readonly dummy = new THREE.Object3D();
  private cursor = 0;

  constructor() {
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, MAX_PARTICLES);
    this.mesh.name = 'particle-pool';
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;

    const initColor = new THREE.Color(0xffffff);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.mesh.setColorAt(i, initColor);
      this.slots.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        gravity: 0,
        startScale: 1,
        endScale: 0.1,
        life: 0,
        maxLife: 0.3,
        color: new THREE.Color(0xffffff),
      });
    }
  }

  public spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    colorHex: number,
    startScale: number,
    endScale: number,
    lifeSec: number,
    gravity = -6.0,
  ): void {
    const slot = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % MAX_PARTICLES;

    slot.active = true;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.vx = vx;
    slot.vy = vy;
    slot.vz = vz;
    slot.gravity = gravity;
    slot.startScale = startScale;
    slot.endScale = endScale;
    slot.life = lifeSec;
    slot.maxLife = lifeSec;
    slot.color.setHex(colorHex);
  }

  public spawnBurst(
    x: number,
    y: number,
    z: number,
    colorHex: number,
    count: number,
    speed = 9,
  ): void {
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.4;
      const spd = speed * (0.55 + Math.random() * 0.65);
      this.spawn(
        x,
        y + 0.3,
        z,
        Math.cos(ang) * spd,
        2.5 + Math.random() * 4.5,
        Math.sin(ang) * spd,
        colorHex,
        1.1,
        0.1,
        0.35 + Math.random() * 0.25,
        -14,
      );
    }
  }

  public spawnExhaustShockRing(
    x: number,
    y: number,
    z: number,
    rightX: number,
    rightZ: number,
    fwdX: number,
    fwdZ: number,
    colorHex: number,
    count = 10,
  ): void {
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2;
      const radial = 5.5;
      const c = Math.cos(ang) * radial;
      const s = Math.sin(ang) * radial;
      this.spawn(
        x,
        y,
        z,
        rightX * c - fwdX * 4.5,
        s,
        rightZ * c - fwdZ * 4.5,
        colorHex,
        1.05,
        0.08,
        0.28,
        0,
      );
    }
  }

  public update(dt: number): void {
    let activeCount = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.slots[i];
      if (!p.active) continue;

      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        continue;
      }

      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      const t = 1 - p.life / p.maxLife;
      const scale = p.startScale + (p.endScale - p.startScale) * t;
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.scale.setScalar(Math.max(0.01, scale));
      this.dummy.updateMatrix();

      this.mesh.setMatrixAt(activeCount, this.dummy.matrix);
      this.mesh.setColorAt(activeCount, p.color);
      activeCount += 1;
    }

    this.mesh.count = activeCount;
    if (activeCount > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) {
        this.mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  public clear(): void {
    for (const p of this.slots) {
      p.active = false;
    }
    this.mesh.count = 0;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
