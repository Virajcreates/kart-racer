import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BoostColorTier, DriftTier, KartPose, KartState } from '../sim/KartSim.ts';
import type { LoadedKartNodes } from './KartLoader.ts';

export interface KartView {
  readonly group: THREE.Group;
  attachModel(nodes: LoadedKartNodes): void;
  getExhaustWorldPositions(outLeft: THREE.Vector3, outRight: THREE.Vector3): boolean;
  sync(pose: KartPose, state: Readonly<KartState>, timeSeconds: number): void;
  dispose(): void;
}

const DRIFT_OUTER_COLORS: Record<Exclude<DriftTier, 0>, number> = {
  1: 0x38bdf8, // Tier 1 Electric Blue
  2: 0xf97316, // Tier 2 Blazing Orange
  3: 0xc084fc, // Tier 3 Plasma Purple
};

const DRIFT_CORE_COLORS: Record<Exclude<DriftTier, 0>, number> = {
  1: 0xe0f2fe,
  2: 0xfef08a,
  3: 0xffffff,
};

interface FlamePalette {
  readonly outer: number;
  readonly mid: number;
  readonly radiusScale: number;
  readonly lengthScale: number;
}

const BOOST_FLAME_PALETTES: Record<Exclude<BoostColorTier, 'none'>, FlamePalette> = {
  blue: { outer: 0x2563eb, mid: 0x38bdf8, radiusScale: 1.0, lengthScale: 1.05 },
  orange: { outer: 0xea580c, mid: 0xfbbf24, radiusScale: 1.18, lengthScale: 1.34 },
  purple: { outer: 0x9333ea, mid: 0xf0abfc, radiusScale: 1.38, lengthScale: 1.66 },
  pad: { outer: 0x00d8ff, mid: 0xfef08a, radiusScale: 1.22, lengthScale: 1.38 },
  dash: { outer: 0xff2d20, mid: 0xffd60a, radiusScale: 1.46, lengthScale: 1.72 },
};

const TRIM_BY_COLOR: Record<number, number> = {
  0xff3b30: 0xffd60a, // Apex: Crimson + Gold
  0x0ea5e9: 0xe0f2fe, // Nova: Cyan + Ice White
  0xa855f7: 0xa3e635, // Vex: Violet + Acid Lime
  0x10b981: 0xe2e8f0, // Aegis: Emerald + Silver
  0xf59e0b: 0xfef08a, // Kaze: Electric Amber + Neon Gold
};

function mergeSubparts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized = parts.map((g) => {
    const nonIndexed = g.index ? g.toNonIndexed() : g.clone();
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

function wrapFrontWheelInSteerPivot(wheel: THREE.Object3D): THREE.Group {
  const parent = wheel.parent;
  const steerPivot = new THREE.Group();
  steerPivot.name = `${wheel.name}_SteerPivot`;
  steerPivot.position.copy(wheel.position);
  wheel.position.set(0, 0, 0);
  if (parent) {
    parent.add(steerPivot);
  }
  steerPivot.add(wheel);
  return steerPivot;
}

function createBoostPlumeShaderMaterial(): {
  material: THREE.ShaderMaterial;
  uniforms: {
    uTime: { value: number };
    uColorOuter: { value: THREE.Color };
    uColorMid: { value: THREE.Color };
  };
} {
  const uniforms = {
    uTime: { value: 0 },
    uColorOuter: { value: new THREE.Color(0x2563eb) },
    uColorMid: { value: new THREE.Color(0x38bdf8) },
  };
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColorOuter;
      uniform vec3 uColorMid;
      varying vec2 vUv;
      void main() {
        // vUv.y = 0 at base (exhaust tip), 1 at tail tip
        float axial = clamp(1.0 - vUv.y, 0.0, 1.0);
        float tongue = 0.55 + 0.45 * sin(vUv.x * 18.8495 - uTime * 28.0 + vUv.y * 9.0);
        float flicker = 0.8 + 0.2 * sin(uTime * 46.0 + vUv.y * 12.0);
        vec3 col = mix(uColorOuter, uColorMid, smoothstep(0.15, 0.78, axial * tongue));
        col = mix(col, vec3(1.0), smoothstep(0.68, 0.98, axial) * 0.6);
        float alpha = smoothstep(0.0, 0.25, axial) * pow(axial, 0.65) * (0.68 + 0.32 * tongue) * flicker;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  return { material, uniforms };
}

export function createPlaceholderKart(color = 0xff3b30): KartView {
  const group = new THREE.Group();
  group.name = 'arcade-kart';

  const chassisPivot = new THREE.Group();
  group.add(chassisPivot);

  const placeholderRoot = new THREE.Group();
  placeholderRoot.name = 'placeholder-kart-rig';
  chassisPivot.add(placeholderRoot);

  let driverPivot: THREE.Object3D = new THREE.Group();
  driverPivot.position.set(0, 0.56, 0.08);
  placeholderRoot.add(driverPivot);

  const placeholderGeometries: THREE.BufferGeometry[] = [];
  const placeholderMaterials: THREE.Material[] = [];
  const vfxGeometries: THREE.BufferGeometry[] = [];
  const vfxMaterials: THREE.Material[] = [];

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
  placeholderMaterials.push(
    bodyMat,
    trimMat,
    darkMetalMat,
    chromeMat,
    visorMat,
    helmetMat,
    wheelMat,
  );

  const sparkOuterMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const sparkCoreMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe });
  const flameCoreMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const { material: flamePlumeMat, uniforms: flameUniforms } =
    createBoostPlumeShaderMaterial();
  const shockRingMat = new THREE.MeshBasicMaterial({
    color: 0xf0abfc,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const shieldUniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0.72 },
    uColorCore: { value: new THREE.Color(0x10b981) },
    uColorRim: { value: new THREE.Color(0x6ee7b7) },
  };
  const shieldMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: shieldUniforms,
    vertexShader: `
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying vec3 vLocalDir;
      void main() {
        vLocalDir = normalize(position);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uColorCore;
      uniform vec3 uColorRim;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying vec3 vLocalDir;

      float hexDist(vec2 p) {
        p = abs(p);
        float c = dot(p, normalize(vec2(1.0, 1.73205)));
        return max(c, p.x);
      }

      float hexGrid(vec2 uv) {
        vec2 r = vec2(1.0, 1.73205);
        vec2 h = r * 0.5;
        vec2 a = mod(uv, r) - h;
        vec2 b = mod(uv - h, r) - h;
        vec2 gv = dot(a, a) < dot(b, b) ? a : b;
        float d = 0.5 - hexDist(gv);
        return smoothstep(0.06, 0.0, d);
      }

      void main() {
        vec3 N = normalize(vNormalView);
        vec3 V = normalize(vViewPos);
        float fresnel = pow(1.0 - abs(dot(N, V)), 2.2);

        vec3 w = abs(vLocalDir);
        w = pow(w, vec3(4.0));
        w /= (w.x + w.y + w.z + 1e-4);
        float hx = hexGrid(vLocalDir.yz * 5.2);
        float hy = hexGrid(vLocalDir.xz * 5.2);
        float hz = hexGrid(vLocalDir.xy * 5.2);
        float hexLine = hx * w.x + hy * w.y + hz * w.z;

        float wave = 0.5 + 0.5 * sin(vLocalDir.y * 10.0 - uTime * 6.0);
        vec3 col = mix(uColorCore, uColorRim, clamp(fresnel * 0.85 + hexLine * 0.65 + wave * 0.2, 0.0, 1.0));
        float alpha = clamp(0.08 + fresnel * 0.58 + hexLine * (0.28 + 0.16 * wave), 0.0, 0.92) * uOpacity;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  vfxMaterials.push(
    sparkOuterMat,
    sparkCoreMat,
    flameCoreMat,
    flamePlumeMat,
    shockRingMat,
    shieldMat,
  );

  // Wheel geometry (merged tire + hub)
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
  placeholderGeometries.push(wheelGeo);

  const wheelMats = [wheelMat, trimMat];
  let frontPivots: THREE.Object3D[] = [];
  let wheelMeshes: THREE.Object3D[] = [];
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
    placeholderRoot.add(steerPivot);
    if (cfg.isFront) frontPivots.push(steerPivot);
    wheelMeshes.push(wheelMesh);
  }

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
  placeholderGeometries.push(bodyGeo);
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  placeholderRoot.add(bodyMesh);

  const frontWingPart = new THREE.BoxGeometry(1.36, 0.08, 0.34);
  frontWingPart.translate(0, 0.22, -1.24);
  const lPodPart = new THREE.BoxGeometry(0.26, 0.24, 1.02);
  lPodPart.translate(-0.56, 0.3, 0.02);
  const rPodPart = new THREE.BoxGeometry(0.26, 0.24, 1.02);
  rPodPart.translate(0.56, 0.3, 0.02);
  const wingPart = new THREE.BoxGeometry(1.34, 0.09, 0.34);
  wingPart.translate(0, 0.85, 0.96);

  const trimGeo = mergeSubparts([frontWingPart, lPodPart, rPodPart, wingPart]);
  placeholderGeometries.push(trimGeo);
  const trimMesh = new THREE.Mesh(trimGeo, trimMat);
  trimMesh.castShadow = true;
  trimMesh.receiveShadow = true;
  placeholderRoot.add(trimMesh);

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
  placeholderGeometries.push(metalGeo);
  const metalMesh = new THREE.Mesh(metalGeo, darkMetalMat);
  metalMesh.castShadow = true;
  placeholderRoot.add(metalMesh);

  const lPipePart = new THREE.CylinderGeometry(0.08, 0.1, 0.46, 8);
  lPipePart.rotateX(Math.PI / 2 - 0.25);
  lPipePart.translate(-0.26, 0.48, 1.14);
  const rPipePart = new THREE.CylinderGeometry(0.08, 0.1, 0.46, 8);
  rPipePart.rotateX(Math.PI / 2 - 0.25);
  rPipePart.translate(0.26, 0.48, 1.14);
  const pipesGeo = mergeSubparts([lPipePart, rPipePart]);
  placeholderGeometries.push(pipesGeo);
  placeholderRoot.add(new THREE.Mesh(pipesGeo, chromeMat));

  const steerWheelGeo = new THREE.TorusGeometry(0.14, 0.03, 6, 12);
  placeholderGeometries.push(steerWheelGeo);
  let steerWheelMesh: THREE.Mesh | null = new THREE.Mesh(steerWheelGeo, darkMetalMat);
  steerWheelMesh.position.set(0, 0.68, -0.34);
  steerWheelMesh.rotation.x = -0.5;
  placeholderRoot.add(steerWheelMesh);

  const torsoGeo = new THREE.CylinderGeometry(0.22, 0.26, 0.44, 8);
  const helmetGeo = new THREE.IcosahedronGeometry(0.24, 1);
  const visorGeo = new THREE.BoxGeometry(0.34, 0.12, 0.16);
  placeholderGeometries.push(torsoGeo, helmetGeo, visorGeo);

  const torso = new THREE.Mesh(torsoGeo, bodyMat);
  torso.position.set(0, 0.2, 0);
  torso.castShadow = true;
  const helmet = new THREE.Mesh(helmetGeo, helmetMat);
  helmet.position.set(0, 0.56, -0.02);
  helmet.castShadow = true;
  const visor = new THREE.Mesh(visorGeo, visorMat);
  visor.position.set(0, 0.56, -0.18);
  driverPivot.add(torso, helmet, visor);

  // Exhaust tip anchors (rebound to Exhaust_L / Exhaust_R once GLB loads)
  let exhaustLeftAnchor = new THREE.Object3D();
  exhaustLeftAnchor.position.set(-0.26, 0.48, 1.24);
  let exhaustRightAnchor = new THREE.Object3D();
  exhaustRightAnchor.position.set(0.26, 0.48, 1.24);
  chassisPivot.add(exhaustLeftAnchor, exhaustRightAnchor);

  // Layered drift charge spark flares (outer jagged flare + inner bright core)
  const sparkOuterGeo = new THREE.OctahedronGeometry(0.25, 0);
  const sparkCoreGeo = new THREE.IcosahedronGeometry(0.13, 0);
  vfxGeometries.push(sparkOuterGeo, sparkCoreGeo);

  const makeSparkCluster = (offsetX: number) => {
    const cluster = new THREE.Group();
    cluster.position.set(offsetX, -0.18, -0.32);
    cluster.visible = false;
    const outer = new THREE.Mesh(sparkOuterGeo, sparkOuterMat);
    const core = new THREE.Mesh(sparkCoreGeo, sparkCoreMat);
    outer.renderOrder = 2;
    core.renderOrder = 3;
    cluster.add(outer, core);
    return { cluster, outer, core };
  };
  const leftSpark = makeSparkCluster(-0.44);
  const rightSpark = makeSparkCluster(0.44);
  exhaustLeftAnchor.add(leftSpark.cluster);
  exhaustRightAnchor.add(rightSpark.cluster);

  // 2-Layer animated shader exhaust flames (inner white-hot core + flickering outer plume)
  const flamePlumeGeo = new THREE.ConeGeometry(0.18, 0.96, 10, 1, true);
  flamePlumeGeo.translate(0, -0.48, 0);
  flamePlumeGeo.rotateX(-Math.PI / 2); // Tip at Z = +0.96 (trailing backward), base at Z = 0
  const flameCoreGeo = new THREE.ConeGeometry(0.082, 0.52, 8);
  flameCoreGeo.translate(0, -0.26, 0);
  flameCoreGeo.rotateX(-Math.PI / 2);
  vfxGeometries.push(flamePlumeGeo, flameCoreGeo);

  const makeFlameGroup = () => {
    const flameGroup = new THREE.Group();
    flameGroup.visible = false;
    const plume = new THREE.Mesh(flamePlumeGeo, flamePlumeMat);
    const core = new THREE.Mesh(flameCoreGeo, flameCoreMat);
    plume.renderOrder = 2;
    core.renderOrder = 2;
    flameGroup.add(plume, core);
    return flameGroup;
  };
  const leftFlame = makeFlameGroup();
  const rightFlame = makeFlameGroup();
  exhaustLeftAnchor.add(leftFlame);
  exhaustRightAnchor.add(rightFlame);

  // Purple Ultra-Turbo exhaust shock-ring pop
  const shockRingGeo = new THREE.RingGeometry(0.14, 0.28, 16);
  vfxGeometries.push(shockRingGeo);
  const leftShockRing = new THREE.Mesh(shockRingGeo, shockRingMat);
  leftShockRing.renderOrder = 3;
  leftShockRing.visible = false;
  const rightShockRing = new THREE.Mesh(shockRingGeo, shockRingMat);
  rightShockRing.renderOrder = 3;
  rightShockRing.visible = false;
  exhaustLeftAnchor.add(leftShockRing);
  exhaustRightAnchor.add(rightShockRing);

  // Translucent Aegis Pulse Shield dome (renderOrder=6 < orbital-glass-tube renderOrder=10)
  const shieldGeo = new THREE.SphereGeometry(1.65, 20, 14);
  vfxGeometries.push(shieldGeo);
  const shieldMesh = new THREE.Mesh(shieldGeo, shieldMat);
  shieldMesh.position.set(0, 0.65, 0);
  shieldMesh.renderOrder = 6;
  shieldMesh.visible = false;
  group.add(shieldMesh);

  // Kaze Phase Blink electric-amber afterimage shell (reuses shieldGeo)
  const phaseMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    wireframe: true,
  });
  vfxMaterials.push(phaseMat);
  const phaseMesh = new THREE.Mesh(shieldGeo, phaseMat);
  phaseMesh.position.set(0, 0.62, 0);
  phaseMesh.scale.set(0.95, 0.68, 1.32);
  phaseMesh.renderOrder = 6;
  phaseMesh.visible = false;
  group.add(phaseMesh);

  let loadedNodes: LoadedKartNodes | null = null;
  let placeholderDisposed = false;
  let prevBoostTier: BoostColorTier = 'none';
  let purpleShockStartTime = -10;

  const disposePlaceholder = () => {
    if (placeholderDisposed) return;
    placeholderDisposed = true;
    chassisPivot.remove(placeholderRoot);
    for (const geo of placeholderGeometries) geo.dispose();
    for (const mat of placeholderMaterials) mat.dispose();
  };

  return {
    group,
    attachModel(nodes: LoadedKartNodes) {
      if (loadedNodes) {
        chassisPivot.remove(loadedNodes.root);
      }
      disposePlaceholder();
      steerWheelMesh = null;

      loadedNodes = nodes;
      chassisPivot.add(nodes.root);

      const steerFL = wrapFrontWheelInSteerPivot(nodes.wheelFL);
      const steerFR = wrapFrontWheelInSteerPivot(nodes.wheelFR);
      frontPivots = [steerFL, steerFR];
      wheelMeshes = [nodes.wheelFL, nodes.wheelFR, nodes.wheelRL, nodes.wheelRR];
      driverPivot = nodes.driverRoot;

      chassisPivot.remove(exhaustLeftAnchor, exhaustRightAnchor);
      exhaustLeftAnchor = nodes.exhaustL;
      exhaustRightAnchor = nodes.exhaustR;

      // Attach flames, shock rings, and rear-wheel/exhaust drift spark clusters cleanly
      leftFlame.position.set(0, 0, 0);
      rightFlame.position.set(0, 0, 0);
      leftShockRing.position.set(0, 0, 0.04);
      rightShockRing.position.set(0, 0, 0.04);
      leftSpark.cluster.position.set(-0.44, -0.18, -0.34);
      rightSpark.cluster.position.set(0.44, -0.18, -0.34);
      exhaustLeftAnchor.add(leftFlame, leftShockRing, leftSpark.cluster);
      exhaustRightAnchor.add(rightFlame, rightShockRing, rightSpark.cluster);
    },
    getExhaustWorldPositions(outLeft: THREE.Vector3, outRight: THREE.Vector3): boolean {
      exhaustLeftAnchor.updateWorldMatrix(true, false);
      exhaustRightAnchor.updateWorldMatrix(true, false);
      exhaustLeftAnchor.getWorldPosition(outLeft);
      exhaustRightAnchor.getWorldPosition(outRight);
      return true;
    },
    sync(pose: KartPose, state: Readonly<KartState>, timeSeconds: number) {
      group.position.set(
        pose.position.x,
        pose.position.y + pose.hopOffset,
        pose.position.z,
      );
      group.rotation.order = 'YXZ';
      group.rotation.set(pose.pitch, pose.yaw, pose.roll);

      chassisPivot.rotation.set(0, pose.visualSlipYaw + state.spinoutVisualAngle, 0);

      const driftLean = state.isDrifting ? state.driftDir * 0.06 : 0;
      driverPivot.rotation.z = -(state.steerVisual * 0.24 + driftLean);
      if (steerWheelMesh) {
        steerWheelMesh.rotation.z = -state.steerVisual * 0.65;
      }

      const frontAngle = -state.steerVisual * 0.42;
      for (const fp of frontPivots) {
        fp.rotation.y = frontAngle;
      }
      for (const wm of wheelMeshes) {
        wm.rotation.x = -state.wheelSpin;
      }

      // Escalating Tier 1/2/3 Drift Charge Spark Flares
      const tier = state.driftTier;
      if (state.isDrifting && tier !== 0) {
        sparkOuterMat.color.setHex(DRIFT_OUTER_COLORS[tier]);
        sparkCoreMat.color.setHex(DRIFT_CORE_COLORS[tier]);
        const tierScale = tier === 3 ? 1.55 : tier === 2 ? 1.18 : 0.84;
        const pulse = tierScale * (0.86 + 0.34 * Math.sin(timeSeconds * (22 + tier * 8)));
        const spinSpeed = 10 + tier * 6;

        leftSpark.cluster.visible = true;
        rightSpark.cluster.visible = true;
        leftSpark.cluster.scale.setScalar(pulse);
        rightSpark.cluster.scale.setScalar(pulse);
        leftSpark.outer.rotation.y = timeSeconds * spinSpeed;
        rightSpark.outer.rotation.y = -timeSeconds * spinSpeed;
        leftSpark.core.scale.setScalar(tier === 3 ? 1.25 + 0.35 * Math.sin(timeSeconds * 36) : 1.0);
        rightSpark.core.scale.setScalar(tier === 3 ? 1.25 + 0.35 * Math.sin(timeSeconds * 36) : 1.0);
      } else {
        leftSpark.cluster.visible = false;
        rightSpark.cluster.visible = false;
      }

      // Tier-matched 2-Layer Animated Shader Flames
      const activeTier: BoostColorTier =
        state.dashTimer > 0
          ? 'dash'
          : state.boostTimer > 0
            ? state.boostColorTier !== 'none'
              ? state.boostColorTier
              : state.onBoostPad
                ? 'pad'
                : 'blue'
            : 'none';

      if (activeTier === 'purple' && prevBoostTier !== 'purple') {
        purpleShockStartTime = timeSeconds;
      }
      prevBoostTier = activeTier;

      if (activeTier !== 'none') {
        const pal = BOOST_FLAME_PALETTES[activeTier];
        flameUniforms.uTime.value = timeSeconds;
        flameUniforms.uColorOuter.value.setHex(pal.outer);
        flameUniforms.uColorMid.value.setHex(pal.mid);

        const flicker = 0.88 + 0.24 * Math.sin(timeSeconds * 38);
        leftFlame.visible = true;
        rightFlame.visible = true;
        leftFlame.scale.set(pal.radiusScale, pal.radiusScale, pal.lengthScale * flicker);
        rightFlame.scale.set(pal.radiusScale, pal.radiusScale, pal.lengthScale * flicker);
      } else {
        leftFlame.visible = false;
        rightFlame.visible = false;
      }

      // Purple Ultra-Turbo expanding exhaust shock-ring pop
      const shockElapsed = timeSeconds - purpleShockStartTime;
      if (shockElapsed >= 0 && shockElapsed < 0.36) {
        const t = shockElapsed / 0.36;
        const ringScale = 0.9 + t * 3.4;
        shockRingMat.opacity = (1.0 - t) * 0.9;
        leftShockRing.visible = true;
        rightShockRing.visible = true;
        leftShockRing.scale.setScalar(ringScale);
        rightShockRing.scale.setScalar(ringScale);
      } else {
        leftShockRing.visible = false;
        rightShockRing.visible = false;
      }

      if (state.shieldTimer > 0) {
        shieldMesh.visible = true;
        const pulse = 1.0 + 0.04 * Math.sin(timeSeconds * 12);
        shieldMesh.scale.setScalar(pulse);
        shieldUniforms.uTime.value = timeSeconds;
        shieldUniforms.uOpacity.value = 0.72 + 0.2 * Math.sin(timeSeconds * 10);
      } else {
        shieldMesh.visible = false;
      }

      if (state.phaseTimer > 0) {
        phaseMesh.visible = true;
        const frac = Math.min(1, state.phaseTimer / 0.45);
        phaseMat.opacity = 0.2 + 0.32 * frac * (0.7 + 0.3 * Math.sin(timeSeconds * 48));
        phaseMesh.rotation.y = timeSeconds * 7.5;
      } else {
        phaseMesh.visible = false;
      }
    },
    dispose() {
      disposePlaceholder();
      for (const geo of vfxGeometries) geo.dispose();
      for (const mat of vfxMaterials) mat.dispose();
    },
  };
}
