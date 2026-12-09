import * as THREE from 'three';
import type { SkillWorldState } from '../sim/SkillSystem.ts';
import type { Vec3 } from '../sim/TrackMath.ts';
import type { PropLoader } from './PropLoader.ts';

interface BlinkStreakVisual {
  readonly group: THREE.Group;
  readonly beamMat: THREE.MeshBasicMaterial;
  readonly ringMat: THREE.MeshBasicMaterial;
  readonly spawnTime: number;
  readonly duration: number;
}

interface OrbVisual {
  readonly group: THREE.Group;
  readonly core: THREE.Object3D | null;
  readonly ringA: THREE.Object3D | null;
  readonly ringB: THREE.Object3D | null;
  readonly glowMesh: THREE.Mesh;
  readonly isFallback: boolean;
}

interface MineVisual {
  readonly group: THREE.Group;
  readonly pod: THREE.Object3D;
  readonly isFallback: boolean;
}

function createMineHazardMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uViolet: { value: new THREE.Color(0xa855f7) },
      uLime: { value: new THREE.Color(0xa3e635) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uViolet;
      uniform vec3 uLime;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        if (r > 1.0) discard;
        float ang = atan(p.y, p.x);

        float outerRing = smoothstep(0.055, 0.0, abs(r - 0.88));
        float pulseR = fract(r * 2.0 - uTime * 1.35);
        float innerWave = smoothstep(0.18, 0.0, abs(pulseR - 0.5)) * (1.0 - r);
        float dashes = 0.55 + 0.45 * sin(ang * 8.0 + uTime * 4.0);

        float beat = 0.72 + 0.28 * sin(uTime * 8.0);
        vec3 col = mix(uViolet, uLime, clamp(outerRing * dashes + innerWave * 0.65, 0.0, 1.0));
        float alpha = (outerRing * (0.45 + 0.55 * dashes) + innerWave * 0.42) * beat * smoothstep(1.0, 0.92, r);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

export class SkillViews {
  public readonly group = new THREE.Group();

  private readonly propLoader: PropLoader | null;

  // Fallback procedural geometries & shared VFX geometries
  private readonly orbCoreGeo = new THREE.IcosahedronGeometry(0.55, 1);
  private readonly orbRingGeo = new THREE.TorusGeometry(0.9, 0.075, 6, 16);
  private readonly orbGlowGeo = new THREE.SphereGeometry(1.15, 12, 10);
  private readonly mineBaseGeo = new THREE.CylinderGeometry(0.95, 1.15, 0.24, 10);
  private readonly mineCoreGeo = new THREE.OctahedronGeometry(0.52, 0);
  private readonly mineHazardGeo = new THREE.PlaneGeometry(4.8, 4.8);
  private readonly pulseRingGeo = new THREE.RingGeometry(0.68, 1.0, 28);
  private readonly pulseWallGeo = new THREE.CylinderGeometry(1.0, 1.0, 0.9, 28, 1, true);
  private readonly blinkBeamGeo = new THREE.CylinderGeometry(0.26, 0.52, 1.0, 10, 1, true);
  private readonly blinkPortalGeo = new THREE.RingGeometry(0.85, 1.38, 20);

  private readonly orbCoreMat = new THREE.MeshBasicMaterial({ color: 0x00f5ff });
  private readonly orbRingMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private readonly orbGlowMat = new THREE.MeshBasicMaterial({
    color: 0x00e5ff,
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  private readonly mineBaseMat = new THREE.MeshBasicMaterial({ color: 0x6b21a8 });
  private readonly mineCoreMat = new THREE.MeshBasicMaterial({ color: 0xe879f9 });
  private readonly mineHazardMat = createMineHazardMaterial();

  private readonly orbVisuals = new Map<number, OrbVisual>();
  private readonly mineVisuals = new Map<number, MineVisual>();
  private readonly pulseMeshes = new Map<number, THREE.Group>();
  private readonly blinkStreaks: BlinkStreakVisual[] = [];
  private lastSyncTimeSeconds = 0;

  constructor(propLoader: PropLoader | null = null) {
    this.group.name = 'skill-views';
    this.propLoader = propLoader;
    this.mineHazardGeo.rotateX(-Math.PI / 2);
    this.pulseRingGeo.rotateX(-Math.PI / 2);
    this.blinkBeamGeo.rotateX(Math.PI / 2);
  }

  public addBlinkStreak(from: Vec3, to: Vec3, colorHex = 0xf59e0b): void {
    const start = new THREE.Vector3(from.x, from.y + 0.65, from.z);
    const end = new THREE.Vector3(to.x, to.y + 0.65, to.z);
    const delta = new THREE.Vector3().subVectors(end, start);
    const dist = delta.length();
    if (dist < 0.5) return;

    const beamMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const streakGroup = new THREE.Group();
    const beam = new THREE.Mesh(this.blinkBeamGeo, beamMat);
    const mid = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5);
    beam.position.copy(mid);
    beam.lookAt(end);
    beam.scale.set(1, 1, dist);
    beam.renderOrder = 4;

    const portalStart = new THREE.Mesh(this.blinkPortalGeo, ringMat);
    portalStart.position.copy(start);
    portalStart.lookAt(end);
    portalStart.renderOrder = 4;

    const portalEnd = new THREE.Mesh(this.blinkPortalGeo, ringMat);
    portalEnd.position.copy(end);
    portalEnd.lookAt(start);
    portalEnd.renderOrder = 4;

    streakGroup.add(beam, portalStart, portalEnd);
    this.group.add(streakGroup);
    this.blinkStreaks.push({
      group: streakGroup,
      beamMat,
      ringMat,
      spawnTime: this.lastSyncTimeSeconds,
      duration: 0.44,
    });
  }

  private createOrbVisual(): OrbVisual {
    const root = new THREE.Group();
    const glowMesh = new THREE.Mesh(this.orbGlowGeo, this.orbGlowMat);
    glowMesh.renderOrder = 3;
    root.add(glowMesh);

    const model = this.propLoader?.cloneProp('homing_orb') ?? null;
    if (model) {
      model.position.set(0, -0.65, 0);
      model.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.renderOrder = 3;
          obj.castShadow = true;
        }
      });
      root.add(model);
      glowMesh.position.set(0, 0.2, 0);

      return {
        group: root,
        core: model.getObjectByName('Orb_Core') ?? null,
        ringA: model.getObjectByName('Orb_RingA') ?? null,
        ringB: model.getObjectByName('Orb_RingB') ?? null,
        glowMesh,
        isFallback: false,
      };
    }

    const core = new THREE.Mesh(this.orbCoreGeo, this.orbCoreMat);
    const ring = new THREE.Mesh(this.orbRingGeo, this.orbRingMat);
    core.renderOrder = 3;
    ring.renderOrder = 3;
    ring.rotation.x = Math.PI / 3;
    root.add(core, ring);

    return {
      group: root,
      core,
      ringA: ring,
      ringB: null,
      glowMesh,
      isFallback: true,
    };
  }

  private createMineVisual(): MineVisual {
    const root = new THREE.Group();
    const hazardRing = new THREE.Mesh(this.mineHazardGeo, this.mineHazardMat);
    hazardRing.position.y = -0.1;
    hazardRing.renderOrder = 2;
    root.add(hazardRing);

    const model = this.propLoader?.cloneProp('shock_mine') ?? null;
    if (model) {
      model.position.y = -0.14;
      model.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
      root.add(model);
      return { group: root, pod: model, isFallback: false };
    }

    const podGroup = new THREE.Group();
    const base = new THREE.Mesh(this.mineBaseGeo, this.mineBaseMat);
    const core = new THREE.Mesh(this.mineCoreGeo, this.mineCoreMat);
    core.position.y = 0.38;
    podGroup.add(base, core);
    root.add(podGroup);
    return { group: root, pod: podGroup, isFallback: true };
  }

  public sync(world: Readonly<SkillWorldState>, timeSeconds: number): void {
    this.lastSyncTimeSeconds = timeSeconds;
    this.mineHazardMat.uniforms.uTime.value = timeSeconds;

    // 1. Homing Orbs
    const activeOrbIds = new Set<number>();
    for (const orb of world.orbs) {
      activeOrbIds.add(orb.id);
      let vis = this.orbVisuals.get(orb.id);
      if (!vis) {
        vis = this.createOrbVisual();
        this.group.add(vis.group);
        this.orbVisuals.set(orb.id, vis);
      }
      vis.group.position.set(
        orb.position.x,
        orb.position.y + 0.14 * Math.sin(timeSeconds * 10 + orb.id),
        orb.position.z,
      );
      const glowPulse = 0.92 + 0.22 * Math.sin(timeSeconds * 14 + orb.id);
      vis.glowMesh.scale.setScalar(glowPulse);

      if (vis.isFallback) {
        vis.group.rotation.y = timeSeconds * 8;
        if (vis.ringA) vis.ringA.rotation.z = timeSeconds * 12;
      } else {
        if (vis.core) {
          vis.core.rotation.y = timeSeconds * 6;
        }
        if (vis.ringA) {
          vis.ringA.rotation.x = timeSeconds * 4.5;
          vis.ringA.rotation.y = timeSeconds * 3.0;
        }
        if (vis.ringB) {
          vis.ringB.rotation.y = -timeSeconds * 5.2;
          vis.ringB.rotation.z = timeSeconds * 6.0;
        }
      }
    }
    for (const [id, vis] of this.orbVisuals) {
      if (!activeOrbIds.has(id)) {
        this.group.remove(vis.group);
        this.orbVisuals.delete(id);
      }
    }

    // 2. Shock Mines
    const activeMineIds = new Set<number>();
    for (const mine of world.mines) {
      activeMineIds.add(mine.id);
      let vis = this.mineVisuals.get(mine.id);
      if (!vis) {
        vis = this.createMineVisual();
        this.group.add(vis.group);
        this.mineVisuals.set(mine.id, vis);
      }
      vis.group.position.set(mine.position.x, mine.position.y, mine.position.z);
      const pulse = 0.92 + 0.14 * Math.sin(timeSeconds * 9 + mine.id);
      vis.pod.rotation.y = timeSeconds * 1.8;
      vis.pod.scale.setScalar(pulse);
    }
    for (const [id, vis] of this.mineVisuals) {
      if (!activeMineIds.has(id)) {
        this.group.remove(vis.group);
        this.mineVisuals.delete(id);
      }
    }

    // 3. Pulse Shield expanding shockwave rings
    const activePulseIds = new Set<number>();
    for (const pulse of world.pulses) {
      activePulseIds.add(pulse.id);
      let pulseGroup = this.pulseMeshes.get(pulse.id);
      if (!pulseGroup) {
        const mat = new THREE.MeshBasicMaterial({
          color: pulse.colorHex,
          transparent: true,
          opacity: 0.78,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        pulseGroup = new THREE.Group();
        const ring = new THREE.Mesh(this.pulseRingGeo, mat);
        const wall = new THREE.Mesh(this.pulseWallGeo, mat);
        ring.renderOrder = 5;
        wall.renderOrder = 5;
        wall.position.y = 0.45;
        pulseGroup.add(ring, wall);
        this.group.add(pulseGroup);
        this.pulseMeshes.set(pulse.id, pulseGroup);
      }
      pulseGroup.position.set(pulse.center.x, pulse.center.y + 0.45, pulse.center.z);
      pulseGroup.scale.set(pulse.radius, 1, pulse.radius);
      const alpha = Math.max(0, pulse.remainingLife / pulse.maxLife);
      const firstMesh = pulseGroup.children[0] as THREE.Mesh;
      (firstMesh.material as THREE.MeshBasicMaterial).opacity = alpha * 0.78;
    }
    for (const [id, pulseGroup] of this.pulseMeshes) {
      if (!activePulseIds.has(id)) {
        this.group.remove(pulseGroup);
        const firstMesh = pulseGroup.children[0] as THREE.Mesh;
        (firstMesh.material as THREE.Material).dispose();
        this.pulseMeshes.delete(id);
      }
    }

    // 4. Phase Blink electric-amber warp streaks & afterimage portals
    for (let i = this.blinkStreaks.length - 1; i >= 0; i--) {
      const b = this.blinkStreaks[i];
      const elapsed = timeSeconds - b.spawnTime;
      if (elapsed >= b.duration || elapsed < -0.5) {
        this.group.remove(b.group);
        b.beamMat.dispose();
        b.ringMat.dispose();
        this.blinkStreaks.splice(i, 1);
        continue;
      }
      const alpha = Math.max(0, 1 - elapsed / b.duration);
      b.beamMat.opacity = alpha * 0.78;
      b.ringMat.opacity = alpha * 0.92;
      const beamMesh = b.group.children[0] as THREE.Mesh;
      beamMesh.scale.x = 0.65 + 0.7 * (1 - alpha);
      beamMesh.scale.y = 0.65 + 0.7 * (1 - alpha);
      const p0 = b.group.children[1] as THREE.Mesh;
      const p1 = b.group.children[2] as THREE.Mesh;
      const ringScale = 0.8 + (1 - alpha) * 0.7;
      p0.scale.setScalar(ringScale);
      p1.scale.setScalar(ringScale);
    }
  }

  public clearTransientVfx(): void {
    for (const b of this.blinkStreaks) {
      this.group.remove(b.group);
      b.beamMat.dispose();
      b.ringMat.dispose();
    }
    this.blinkStreaks.length = 0;
  }

  public dispose(): void {
    this.orbCoreGeo.dispose();
    this.orbRingGeo.dispose();
    this.orbGlowGeo.dispose();
    this.mineBaseGeo.dispose();
    this.mineCoreGeo.dispose();
    this.mineHazardGeo.dispose();
    this.pulseRingGeo.dispose();
    this.pulseWallGeo.dispose();
    this.blinkBeamGeo.dispose();
    this.blinkPortalGeo.dispose();
    this.orbCoreMat.dispose();
    this.orbRingMat.dispose();
    this.orbGlowMat.dispose();
    this.mineBaseMat.dispose();
    this.mineCoreMat.dispose();
    this.mineHazardMat.dispose();
    for (const pg of this.pulseMeshes.values()) {
      const firstMesh = pg.children[0] as THREE.Mesh;
      (firstMesh.material as THREE.Material).dispose();
    }
    for (const b of this.blinkStreaks) {
      this.group.remove(b.group);
      b.beamMat.dispose();
      b.ringMat.dispose();
    }
    this.orbVisuals.clear();
    this.mineVisuals.clear();
    this.pulseMeshes.clear();
    this.blinkStreaks.length = 0;
  }
}
