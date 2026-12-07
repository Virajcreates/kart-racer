import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { DriftTier, KartPose, KartState } from '../sim/KartSim.ts';

export interface KartView {
  readonly group: THREE.Group;
  sync(pose: KartPose, state: Readonly<KartState>, timeSeconds: number): void;
  dispose(): void;
}

const DRIFT_COLORS: Record<Exclude<DriftTier, 0>, number> = {
  1: 0x38bdf8, // Tier 1 Blue
  2: 0xf97316, // Tier 2 Orange
  3: 0xc084fc, // Tier 3 Purple
};

const TRIM_BY_COLOR: Record<number, number> = {
  0xff3b30: 0xffd60a, // Apex: Crimson + Gold
  0x0ea5e9: 0xe0f2fe, // Nova: Cyan + Ice White
  0xa855f7: 0xa3e635, // Vex: Violet + Acid Lime
  0x10b981: 0xe2e8f0, // Aegis: Emerald + Silver
};

function mergeSubparts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized = parts.map((g) => {
    const nonIndexed = g.index ? g.toNonIndexed() : g.clone();
    // Ensure consistent attributes (position + normal)
    for (const key of Object.keys(nonIndexed.attributes)) {
      if (key !== 'position' && key !== 'normal') {
        nonIndexed.deleteAttribute(key);
      }
    }
    g.dispose();
    return nonIndexed;
  });
  const merged = mergeGeometries(normalized, false);
  for (const g of normalized) g.dispose();
  return merged;
}

export function createPlaceholderKart(color = 0xff3b30): KartView {
  const group = new THREE.Group();
  group.name = 'arcade-kart';

  const chassisPivot = new THREE.Group();
  group.add(chassisPivot);

  const driverPivot = new THREE.Group();
  driverPivot.position.set(0, 0.56, 0.08);
  chassisPivot.add(driverPivot);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const accentHex = TRIM_BY_COLOR[color] ?? 0xffd60a;

  const bodyMat = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.38,
    metalness: 0.2,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    roughness: 0.35,
    metalness: 0.18,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: 0x2a2f3a,
    roughness: 0.5,
    metalness: 0.55,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xd1d5db,
    roughness: 0.25,
    metalness: 0.75,
  });
  const visorMat = new THREE.MeshStandardMaterial({
    color: 0x111827,
    roughness: 0.15,
    metalness: 0.65,
  });
  const helmetMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.35,
    metalness: 0.1,
  });
  const wheelMat = new THREE.MeshStandardMaterial({
    color: 0x181a20,
    roughness: 0.88,
    metalness: 0.05,
  });
  const sparkMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const boostMat = new THREE.MeshBasicMaterial({ color: 0xffaa00 });
  const shieldMat = new THREE.MeshBasicMaterial({
    color: 0x10b981,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  materials.push(
    bodyMat,
    trimMat,
    darkMetalMat,
    chromeMat,
    visorMat,
    helmetMat,
    wheelMat,
    sparkMat,
    boostMat,
    shieldMat,
  );

  // Wheel geometry (merged tire + hub with 2 material groups = 1 draw call per wheel!)
  const tireRaw = new THREE.CylinderGeometry(0.28, 0.28, 0.27, 12);
  tireRaw.rotateZ(Math.PI / 2);
  const hubRaw = new THREE.CylinderGeometry(0.14, 0.14, 0.29, 8);
  hubRaw.rotateZ(Math.PI / 2);
  const tireNonIdx = tireRaw.toNonIndexed();
  const hubNonIdx = hubRaw.toNonIndexed();
  tireRaw.dispose();
  hubRaw.dispose();
  tireNonIdx.deleteAttribute('uv');
  hubNonIdx.deleteAttribute('uv');
  const wheelGeo = mergeGeometries([tireNonIdx, hubNonIdx], true);
  tireNonIdx.dispose();
  hubNonIdx.dispose();
  geometries.push(wheelGeo);

  const wheelMats = [wheelMat, trimMat];
  const frontPivots: THREE.Group[] = [];
  const wheelMeshes: THREE.Mesh[] = [];
  const wheelConfigs: ReadonlyArray<{
    pos: readonly [number, number, number];
    isFront: boolean;
    rearScale: number;
  }> = [
    { pos: [-0.74, 0.28, -0.78], isFront: true, rearScale: 1.0 },
    { pos: [0.74, 0.28, -0.78], isFront: true, rearScale: 1.0 },
    { pos: [-0.8, 0.3, 0.72], isFront: false, rearScale: 1.08 },
    { pos: [0.8, 0.3, 0.72], isFront: false, rearScale: 1.08 },
  ];

  for (const cfg of wheelConfigs) {
    const steerPivot = new THREE.Group();
    steerPivot.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);

    const wheelMesh = new THREE.Mesh(wheelGeo, wheelMats);
    wheelMesh.scale.setScalar(cfg.rearScale);
    wheelMesh.castShadow = true;
    wheelMesh.receiveShadow = true;

    steerPivot.add(wheelMesh);
    chassisPivot.add(steerPivot);
    if (cfg.isFront) frontPivots.push(steerPivot);
    wheelMeshes.push(wheelMesh);
  }

  // Merged primary body shell (tub + tapered nose + rear wing endplates) -> 1 draw call
  const tubPart = new THREE.BoxGeometry(0.96, 0.3, 1.75);
  tubPart.translate(0, 0.33, 0.05);

  const nosePart = new THREE.CylinderGeometry(0.24, 0.48, 0.82, 4);
  nosePart.rotateY(Math.PI / 4);
  nosePart.rotateX(-Math.PI / 2);
  nosePart.scale(1.15, 0.45, 1.0);
  nosePart.translate(0, 0.33, -1.06);

  const lEndPart = new THREE.BoxGeometry(0.07, 0.24, 0.38);
  lEndPart.translate(-0.68, 0.86, 0.96);
  const rEndPart = new THREE.BoxGeometry(0.07, 0.24, 0.38);
  rEndPart.translate(0.68, 0.86, 0.96);

  const bodyGeo = mergeSubparts([tubPart, nosePart, lEndPart, rEndPart]);
  geometries.push(bodyGeo);
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  chassisPivot.add(bodyMesh);

  // Merged accent trim (front wing + left/right side pods + rear spoiler wing) -> 1 draw call
  const frontWingPart = new THREE.BoxGeometry(1.36, 0.08, 0.34);
  frontWingPart.translate(0, 0.22, -1.24);
  const lPodPart = new THREE.BoxGeometry(0.26, 0.24, 1.02);
  lPodPart.translate(-0.56, 0.3, 0.02);
  const rPodPart = new THREE.BoxGeometry(0.26, 0.24, 1.02);
  rPodPart.translate(0.56, 0.3, 0.02);
  const wingPart = new THREE.BoxGeometry(1.34, 0.09, 0.34);
  wingPart.translate(0, 0.85, 0.96);

  const trimGeo = mergeSubparts([frontWingPart, lPodPart, rPodPart, wingPart]);
  geometries.push(trimGeo);
  const trimMesh = new THREE.Mesh(trimGeo, trimMat);
  trimMesh.castShadow = true;
  trimMesh.receiveShadow = true;
  chassisPivot.add(trimMesh);

  // Merged dark metal frame (rear engine block + wing struts + steering column) -> 1 draw call
  const enginePart = new THREE.BoxGeometry(0.76, 0.34, 0.52);
  enginePart.translate(0, 0.44, 0.8);
  const lStrutPart = new THREE.BoxGeometry(0.08, 0.34, 0.16);
  lStrutPart.translate(-0.34, 0.66, 0.92);
  const rStrutPart = new THREE.BoxGeometry(0.08, 0.34, 0.16);
  rStrutPart.translate(0.34, 0.66, 0.92);
  const steerColPart = new THREE.CylinderGeometry(0.04, 0.04, 0.34, 6);
  steerColPart.rotateX(0.5);
  steerColPart.translate(0, 0.55, -0.44);

  const metalGeo = mergeSubparts([enginePart, lStrutPart, rStrutPart, steerColPart]);
  geometries.push(metalGeo);
  const metalMesh = new THREE.Mesh(metalGeo, darkMetalMat);
  metalMesh.castShadow = true;
  chassisPivot.add(metalMesh);

  // Merged dual chrome exhaust pipes -> 1 draw call
  const lPipePart = new THREE.CylinderGeometry(0.08, 0.1, 0.46, 8);
  lPipePart.rotateX(Math.PI / 2 - 0.25);
  lPipePart.translate(-0.26, 0.48, 1.14);
  const rPipePart = new THREE.CylinderGeometry(0.08, 0.1, 0.46, 8);
  rPipePart.rotateX(Math.PI / 2 - 0.25);
  rPipePart.translate(0.26, 0.48, 1.14);
  const pipesGeo = mergeSubparts([lPipePart, rPipePart]);
  geometries.push(pipesGeo);
  chassisPivot.add(new THREE.Mesh(pipesGeo, chromeMat));

  // Steering wheel (rotates with steerVisual)
  const steerWheelGeo = new THREE.TorusGeometry(0.14, 0.03, 6, 12);
  geometries.push(steerWheelGeo);
  const steerWheelMesh = new THREE.Mesh(steerWheelGeo, darkMetalMat);
  steerWheelMesh.position.set(0, 0.68, -0.34);
  steerWheelMesh.rotation.x = -0.5;
  chassisPivot.add(steerWheelMesh);

  // Stylized Driver torso + helmet + visor (leans into turns)
  const torsoGeo = new THREE.CylinderGeometry(0.22, 0.26, 0.44, 8);
  const helmetGeo = new THREE.IcosahedronGeometry(0.24, 1);
  const visorGeo = new THREE.BoxGeometry(0.34, 0.12, 0.16);
  geometries.push(torsoGeo, helmetGeo, visorGeo);

  const torso = new THREE.Mesh(torsoGeo, bodyMat);
  torso.position.set(0, 0.2, 0);
  torso.castShadow = true;
  const helmet = new THREE.Mesh(helmetGeo, helmetMat);
  helmet.position.set(0, 0.56, -0.02);
  helmet.castShadow = true;
  const visor = new THREE.Mesh(visorGeo, visorMat);
  visor.position.set(0, 0.56, -0.18);
  driverPivot.add(torso, helmet, visor);

  // Rear drift sparks
  const sparkGeo = new THREE.OctahedronGeometry(0.25, 0);
  geometries.push(sparkGeo);
  const leftSpark = new THREE.Mesh(sparkGeo, sparkMat);
  leftSpark.position.set(-0.96, 0.24, 0.92);
  leftSpark.visible = false;
  const rightSpark = new THREE.Mesh(sparkGeo, sparkMat);
  rightSpark.position.set(0.96, 0.24, 0.92);
  rightSpark.visible = false;
  chassisPivot.add(leftSpark, rightSpark);

  // Dual exhaust boost flames
  const flameGeo = new THREE.ConeGeometry(0.16, 0.82, 8);
  flameGeo.rotateX(Math.PI / 2);
  geometries.push(flameGeo);
  const leftFlame = new THREE.Mesh(flameGeo, boostMat);
  leftFlame.position.set(-0.26, 0.52, 1.48);
  leftFlame.visible = false;
  const rightFlame = new THREE.Mesh(flameGeo, boostMat);
  rightFlame.position.set(0.26, 0.52, 1.48);
  rightFlame.visible = false;
  chassisPivot.add(leftFlame, rightFlame);

  // Translucent Aegis Pulse Shield dome
  const shieldGeo = new THREE.SphereGeometry(1.65, 16, 12);
  geometries.push(shieldGeo);
  const shieldMesh = new THREE.Mesh(shieldGeo, shieldMat);
  shieldMesh.position.set(0, 0.65, 0);
  shieldMesh.renderOrder = 6;
  shieldMesh.visible = false;
  group.add(shieldMesh);

  return {
    group,
    sync(pose: KartPose, state: Readonly<KartState>, timeSeconds: number) {
      group.position.set(
        pose.position.x,
        pose.position.y + pose.hopOffset,
        pose.position.z,
      );
      group.rotation.order = 'YXZ';
      group.rotation.set(pose.pitch, pose.yaw, pose.roll);

      chassisPivot.rotation.set(0, pose.visualSlipYaw + state.spinoutVisualAngle, 0);
      driverPivot.rotation.z = -state.steerVisual * 0.24;
      steerWheelMesh.rotation.z = -state.steerVisual * 0.65;

      const frontAngle = -state.steerVisual * 0.42;
      for (const fp of frontPivots) {
        fp.rotation.y = frontAngle;
      }
      for (const wm of wheelMeshes) {
        wm.rotation.x = -state.wheelSpin;
      }

      const tier = state.driftTier;
      if (state.isDrifting && tier !== 0) {
        const sparkColor = DRIFT_COLORS[tier];
        sparkMat.color.setHex(sparkColor);
        const pulse = 0.88 + 0.38 * Math.sin(timeSeconds * 28);
        leftSpark.visible = true;
        rightSpark.visible = true;
        leftSpark.scale.setScalar(pulse);
        rightSpark.scale.setScalar(pulse);
        leftSpark.rotation.y = timeSeconds * 12;
        rightSpark.rotation.y = -timeSeconds * 12;
      } else {
        leftSpark.visible = false;
        rightSpark.visible = false;
      }

      const isDashing = state.dashTimer > 0;
      if (state.boostTimer > 0 || isDashing) {
        const flicker = 0.85 + 0.42 * Math.sin(timeSeconds * 36);
        boostMat.color.setHex(
          isDashing ? 0xff453a : state.onBoostPad ? 0x00f0ff : 0xffaa00,
        );
        const flameScale = isDashing ? 1.55 : 1.05;
        leftFlame.visible = true;
        rightFlame.visible = true;
        leftFlame.scale.set(flameScale, flameScale, flicker * flameScale);
        rightFlame.scale.set(flameScale, flameScale, flicker * flameScale);
      } else {
        leftFlame.visible = false;
        rightFlame.visible = false;
      }

      if (state.shieldTimer > 0) {
        shieldMesh.visible = true;
        const pulse = 1.0 + 0.05 * Math.sin(timeSeconds * 12);
        shieldMesh.scale.setScalar(pulse);
        shieldMat.opacity = 0.28 + 0.1 * Math.sin(timeSeconds * 10);
      } else {
        shieldMesh.visible = false;
      }
    },
    dispose() {
      for (const geo of geometries) geo.dispose();
      for (const mat of materials) mat.dispose();
    },
  };
}
