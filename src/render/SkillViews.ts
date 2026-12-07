import * as THREE from 'three';
import type { SkillWorldState } from '../sim/SkillSystem.ts';

export class SkillViews {
  public readonly group = new THREE.Group();

  private readonly orbCoreGeo = new THREE.IcosahedronGeometry(0.62, 1);
  private readonly orbRingGeo = new THREE.TorusGeometry(0.95, 0.08, 6, 16);
  private readonly mineBaseGeo = new THREE.CylinderGeometry(0.95, 1.15, 0.24, 10);
  private readonly mineCoreGeo = new THREE.OctahedronGeometry(0.52, 0);
  private readonly pulseRingGeo = new THREE.RingGeometry(0.68, 1.0, 28);
  private readonly pulseWallGeo = new THREE.CylinderGeometry(1.0, 1.0, 0.9, 28, 1, true);

  private readonly orbCoreMat = new THREE.MeshBasicMaterial({ color: 0x00f5ff });
  private readonly orbRingMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private readonly mineBaseMat = new THREE.MeshBasicMaterial({ color: 0x6b21a8 });
  private readonly mineCoreMat = new THREE.MeshBasicMaterial({ color: 0xe879f9 });

  private readonly orbMeshes = new Map<number, THREE.Group>();
  private readonly mineMeshes = new Map<number, THREE.Group>();
  private readonly pulseMeshes = new Map<number, THREE.Group>();

  constructor() {
    this.group.name = 'skill-views';
    this.pulseRingGeo.rotateX(-Math.PI / 2);
  }

  public sync(world: Readonly<SkillWorldState>, timeSeconds: number): void {
    // 1. Homing Orbs
    const activeOrbIds = new Set<number>();
    for (const orb of world.orbs) {
      activeOrbIds.add(orb.id);
      let meshGroup = this.orbMeshes.get(orb.id);
      if (!meshGroup) {
        meshGroup = new THREE.Group();
        const core = new THREE.Mesh(this.orbCoreGeo, this.orbCoreMat);
        const ring = new THREE.Mesh(this.orbRingGeo, this.orbRingMat);
        core.renderOrder = 3;
        ring.renderOrder = 3;
        ring.rotation.x = Math.PI / 3;
        meshGroup.add(core, ring);
        this.group.add(meshGroup);
        this.orbMeshes.set(orb.id, meshGroup);
      }
      meshGroup.position.set(
        orb.position.x,
        orb.position.y + 0.15 * Math.sin(timeSeconds * 10 + orb.id),
        orb.position.z,
      );
      meshGroup.rotation.y = timeSeconds * 8;
      meshGroup.children[1].rotation.z = timeSeconds * 12;
    }
    for (const [id, meshGroup] of this.orbMeshes) {
      if (!activeOrbIds.has(id)) {
        this.group.remove(meshGroup);
        this.orbMeshes.delete(id);
      }
    }

    // 2. Shock Mines
    const activeMineIds = new Set<number>();
    for (const mine of world.mines) {
      activeMineIds.add(mine.id);
      let meshGroup = this.mineMeshes.get(mine.id);
      if (!meshGroup) {
        meshGroup = new THREE.Group();
        const base = new THREE.Mesh(this.mineBaseGeo, this.mineBaseMat);
        const core = new THREE.Mesh(this.mineCoreGeo, this.mineCoreMat);
        core.position.y = 0.38;
        meshGroup.add(base, core);
        this.group.add(meshGroup);
        this.mineMeshes.set(mine.id, meshGroup);
      }
      meshGroup.position.set(mine.position.x, mine.position.y, mine.position.z);
      const pulse = 0.85 + 0.25 * Math.sin(timeSeconds * 9 + mine.id);
      meshGroup.children[1].scale.setScalar(pulse);
      meshGroup.children[1].rotation.y = timeSeconds * 4;
    }
    for (const [id, meshGroup] of this.mineMeshes) {
      if (!activeMineIds.has(id)) {
        this.group.remove(meshGroup);
        this.mineMeshes.delete(id);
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
  }

  public dispose(): void {
    this.orbCoreGeo.dispose();
    this.orbRingGeo.dispose();
    this.mineBaseGeo.dispose();
    this.mineCoreGeo.dispose();
    this.pulseRingGeo.dispose();
    this.pulseWallGeo.dispose();
    this.orbCoreMat.dispose();
    this.orbRingMat.dispose();
    this.mineBaseMat.dispose();
    this.mineCoreMat.dispose();
    for (const pg of this.pulseMeshes.values()) {
      const firstMesh = pg.children[0] as THREE.Mesh;
      (firstMesh.material as THREE.Material).dispose();
    }
    this.orbMeshes.clear();
    this.mineMeshes.clear();
    this.pulseMeshes.clear();
  }
}
