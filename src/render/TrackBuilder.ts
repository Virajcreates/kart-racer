import * as THREE from 'three';
import {
  addVec3,
  getTrackPointAtT,
  queryClosestTrackPoint,
  scaleVec3,
  type BoostPadZone,
  type TrackData,
  type TrackSample,
  type Vec3,
} from '../sim/TrackMath.ts';

export interface BuiltTrack {
  readonly group: THREE.Group;
  dispose(): void;
}

const RIBBON_SEGMENTS = 240;
const CURB_WIDTH = 0.95;
const CURB_HEIGHT = 0.06;
const SHOULDER_EXTRA = 1.4;
const BARRIER_HEIGHT = 0.55;
const SKIRT_BOTTOM_Y = -0.5;

function toThreeVec(v: Vec3): THREE.Vector3 {
  return new THREE.Vector3(v.x, v.y, v.z);
}

function createGrassTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#4c9a3d';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle checkerboard mowing bands + speckles so speed/scale read clearly
  ctx.fillStyle = '#448d36';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillRect(128, 128, 128, 128);

  for (let i = 0; i < 650; i++) {
    const x = (i * 73) % 256;
    const y = (i * 137) % 256;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.06)';
    ctx.fillRect(x, y, 3, 3);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(85, 85);
  tex.anisotropy = 4;
  return tex;
}

function createRoadTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Asphalt base
  ctx.fillStyle = '#33373f';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle asphalt grain
  for (let i = 0; i < 3200; i++) {
    const x = (i * 97 + 13) % 512;
    const y = (i * 193 + 29) % 512;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Crisp white outer lane lines
  ctx.fillStyle = '#e8edf2';
  ctx.fillRect(12, 0, 10, 512);
  ctx.fillRect(490, 0, 10, 512);

  // Dashed center line
  ctx.fillStyle = 'rgba(255, 224, 102, 0.85)';
  ctx.fillRect(251, 32, 10, 192);
  ctx.fillRect(251, 288, 10, 192);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function createCheckerTexture(cols: number, rows: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size * 2;
  canvas.height = size / 2;
  const ctx = canvas.getContext('2d')!;
  const cellW = canvas.width / cols;
  const cellH = canvas.height / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#f7f7f7' : '#16181d';
      ctx.fillRect(c * cellW, r * cellH, cellW, cellH);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.anisotropy = 4;
  return tex;
}

function createBoostPadTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#071b2e';
  ctx.fillRect(0, 0, 256, 512);

  // Neon cyan border
  ctx.strokeStyle = '#00f0ff';
  ctx.lineWidth = 14;
  ctx.strokeRect(10, 10, 236, 492);

  // Three glowing forward chevrons (pointing toward -V / top of canvas)
  const colors = ['#ffae00', '#ffe600', '#00f5ff'];
  for (let i = 0; i < 3; i++) {
    const baseY = 120 + i * 135;
    ctx.fillStyle = colors[i];
    ctx.beginPath();
    ctx.moveTo(128, baseY - 58);
    ctx.lineTo(216, baseY + 18);
    ctx.lineTo(216, baseY + 62);
    ctx.lineTo(128, baseY - 12);
    ctx.lineTo(40, baseY + 62);
    ctx.lineTo(40, baseY + 18);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createEnergyPadTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#1b0933';
  ctx.fillRect(0, 0, 256, 512);

  // Violet/emerald energy border
  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 14;
  ctx.strokeRect(10, 10, 236, 492);

  // Glowing lightning bolt icon in center
  ctx.fillStyle = '#a855f7';
  ctx.beginPath();
  ctx.moveTo(148, 66);
  ctx.lineTo(66, 266);
  ctx.lineTo(126, 266);
  ctx.lineTo(106, 446);
  ctx.lineTo(192, 236);
  ctx.lineTo(132, 236);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 6;
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function buildRoadRibbonGeometry(samples: readonly TrackSample[], totalLength: number): THREE.BufferGeometry {
  const ringCount = samples.length;
  const positions = new Float32Array((ringCount + 1) * 2 * 3);
  const normals = new Float32Array((ringCount + 1) * 2 * 3);
  const uvs = new Float32Array((ringCount + 1) * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i <= ringCount; i++) {
    const sample = samples[i % ringCount];
    const halfW = sample.roadWidth * 0.5;
    const left = subOffset(sample.position, sample.right, halfW);
    const right = addVec3(sample.position, scaleVec3(sample.right, halfW));
    const vCoord = (i === ringCount ? totalLength : sample.s) / 14;

    const baseV = i * 2;
    positions[baseV * 3 + 0] = left.x;
    positions[baseV * 3 + 1] = left.y;
    positions[baseV * 3 + 2] = left.z;

    positions[(baseV + 1) * 3 + 0] = right.x;
    positions[(baseV + 1) * 3 + 1] = right.y;
    positions[(baseV + 1) * 3 + 2] = right.z;

    normals[baseV * 3 + 0] = sample.up.x;
    normals[baseV * 3 + 1] = sample.up.y;
    normals[baseV * 3 + 2] = sample.up.z;

    normals[(baseV + 1) * 3 + 0] = sample.up.x;
    normals[(baseV + 1) * 3 + 1] = sample.up.y;
    normals[(baseV + 1) * 3 + 2] = sample.up.z;

    uvs[baseV * 2 + 0] = 0;
    uvs[baseV * 2 + 1] = vCoord;

    uvs[(baseV + 1) * 2 + 0] = 1;
    uvs[(baseV + 1) * 2 + 1] = vCoord;

    if (i < ringCount) {
      const a = baseV;
      const b = baseV + 1;
      const c = baseV + 2;
      const d = baseV + 3;
      // Right-handed CCW facing +up
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function subOffset(origin: Vec3, dir: Vec3, amount: number): Vec3 {
  return {
    x: origin.x - dir.x * amount,
    y: origin.y - dir.y * amount,
    z: origin.z - dir.z * amount,
  };
}

function pushQuad(
  positions: number[],
  colors: number[],
  a: Vec3,
  b: Vec3,
  c: Vec3,
  d: Vec3,
  r: number,
  g: number,
  bl: number,
): void {
  // Two triangles facing +up: (a, b, c) and (b, d, c)
  positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  positions.push(b.x, b.y, b.z, d.x, d.y, d.z, c.x, c.y, c.z);
  for (let k = 0; k < 6; k++) {
    colors.push(r, g, bl);
  }
}

function buildCurbsAndSkirtGeometry(samples: readonly TrackSample[]): {
  curbGeo: THREE.BufferGeometry;
  shoulderGeo: THREE.BufferGeometry;
  barrierGeo: THREE.BufferGeometry;
  skirtGeo: THREE.BufferGeometry;
} {
  const n = samples.length;
  const curbPositions: number[] = [];
  const curbColors: number[] = [];
  const shoulderPositions: number[] = [];
  const shoulderColors: number[] = [];
  const barrierPositions: number[] = [];
  const barrierColors: number[] = [];
  const skirtPositions: number[] = [];

  for (let i = 0; i < n; i++) {
    const s0 = samples[i];
    const s1 = samples[(i + 1) % n];

    const isRed = i % 2 === 0;
    const r = isRed ? 0.88 : 0.96;
    const g = isRed ? 0.14 : 0.96;
    const b = isRed ? 0.14 : 0.96;

    const hw0 = s0.roadWidth * 0.5;
    const hw1 = s1.roadWidth * 0.5;

    // Left curb (outer is further -right, inner meets road edge)
    const lInner0 = addVec3(subOffset(s0.position, s0.right, hw0), scaleVec3(s0.up, CURB_HEIGHT));
    const lOuter0 = addVec3(
      subOffset(s0.position, s0.right, hw0 + CURB_WIDTH),
      scaleVec3(s0.up, CURB_HEIGHT * 0.4),
    );
    const lInner1 = addVec3(subOffset(s1.position, s1.right, hw1), scaleVec3(s1.up, CURB_HEIGHT));
    const lOuter1 = addVec3(
      subOffset(s1.position, s1.right, hw1 + CURB_WIDTH),
      scaleVec3(s1.up, CURB_HEIGHT * 0.4),
    );
    pushQuad(curbPositions, curbColors, lOuter0, lInner0, lOuter1, lInner1, r, g, b);

    // Right curb (inner meets road edge, outer is +right)
    const rInner0 = addVec3(s0.position, addVec3(scaleVec3(s0.right, hw0), scaleVec3(s0.up, CURB_HEIGHT)));
    const rOuter0 = addVec3(
      s0.position,
      addVec3(scaleVec3(s0.right, hw0 + CURB_WIDTH), scaleVec3(s0.up, CURB_HEIGHT * 0.4)),
    );
    const rInner1 = addVec3(s1.position, addVec3(scaleVec3(s1.right, hw1), scaleVec3(s1.up, CURB_HEIGHT)));
    const rOuter1 = addVec3(
      s1.position,
      addVec3(scaleVec3(s1.right, hw1 + CURB_WIDTH), scaleVec3(s1.up, CURB_HEIGHT * 0.4)),
    );
    pushQuad(curbPositions, curbColors, rInner0, rOuter0, rInner1, rOuter1, r, g, b);

    // Off-road turf/gravel shoulder outside curbs up to the guardrail
    const lShOuter0 = subOffset(s0.position, s0.right, hw0 + CURB_WIDTH + SHOULDER_EXTRA);
    const lShOuter1 = subOffset(s1.position, s1.right, hw1 + CURB_WIDTH + SHOULDER_EXTRA);
    pushQuad(shoulderPositions, shoulderColors, lShOuter0, lOuter0, lShOuter1, lOuter1, 0.27, 0.56, 0.24);

    const rShOuter0 = addVec3(s0.position, scaleVec3(s0.right, hw0 + CURB_WIDTH + SHOULDER_EXTRA));
    const rShOuter1 = addVec3(s1.position, scaleVec3(s1.right, hw1 + CURB_WIDTH + SHOULDER_EXTRA));
    pushQuad(shoulderPositions, shoulderColors, rOuter0, rShOuter0, rOuter1, rShOuter1, 0.27, 0.56, 0.24);

    // Low outer guardrail walls facing inward toward the track
    const isAlt = i % 4 < 2;
    const br = isAlt ? 0.86 : 0.92;
    const bg = isAlt ? 0.22 : 0.93;
    const bb = isAlt ? 0.22 : 0.95;

    const lWallTop0 = addVec3(lShOuter0, scaleVec3(s0.up, BARRIER_HEIGHT));
    const lWallTop1 = addVec3(lShOuter1, scaleVec3(s1.up, BARRIER_HEIGHT));
    pushQuad(barrierPositions, barrierColors, lWallTop0, lShOuter0, lWallTop1, lShOuter1, br, bg, bb);

    const rWallTop0 = addVec3(rShOuter0, scaleVec3(s0.up, BARRIER_HEIGHT));
    const rWallTop1 = addVec3(rShOuter1, scaleVec3(s1.up, BARRIER_HEIGHT));
    pushQuad(barrierPositions, barrierColors, rShOuter0, rWallTop0, rShOuter1, rWallTop1, br, bg, bb);

    // Embankment skirts dropping down to y = SKIRT_BOTTOM_Y from outer wall edge
    const lBase0: Vec3 = { x: lShOuter0.x, y: SKIRT_BOTTOM_Y, z: lShOuter0.z };
    const lBase1: Vec3 = { x: lShOuter1.x, y: SKIRT_BOTTOM_Y, z: lShOuter1.z };
    skirtPositions.push(
      lBase0.x, lBase0.y, lBase0.z,
      lBase1.x, lBase1.y, lBase1.z,
      lWallTop0.x, lWallTop0.y, lWallTop0.z,
      lBase1.x, lBase1.y, lBase1.z,
      lWallTop0.x, lWallTop0.y, lWallTop0.z,
      lWallTop1.x, lWallTop1.y, lWallTop1.z,
    );

    const rBase0: Vec3 = { x: rShOuter0.x, y: SKIRT_BOTTOM_Y, z: rShOuter0.z };
    const rBase1: Vec3 = { x: rShOuter1.x, y: SKIRT_BOTTOM_Y, z: rShOuter1.z };
    skirtPositions.push(
      rWallTop0.x, rWallTop0.y, rWallTop0.z,
      rBase0.x, rBase0.y, rBase0.z,
      rWallTop1.x, rWallTop1.y, rWallTop1.z,
      rBase0.x, rBase0.y, rBase0.z,
      rBase1.x, rBase1.y, rBase1.z,
      rWallTop1.x, rWallTop1.y, rWallTop1.z,
    );
  }

  const curbGeo = new THREE.BufferGeometry();
  curbGeo.setAttribute('position', new THREE.Float32BufferAttribute(curbPositions, 3));
  curbGeo.setAttribute('color', new THREE.Float32BufferAttribute(curbColors, 3));
  curbGeo.computeVertexNormals();

  const shoulderGeo = new THREE.BufferGeometry();
  shoulderGeo.setAttribute('position', new THREE.Float32BufferAttribute(shoulderPositions, 3));
  shoulderGeo.setAttribute('color', new THREE.Float32BufferAttribute(shoulderColors, 3));
  shoulderGeo.computeVertexNormals();

  const barrierGeo = new THREE.BufferGeometry();
  barrierGeo.setAttribute('position', new THREE.Float32BufferAttribute(barrierPositions, 3));
  barrierGeo.setAttribute('color', new THREE.Float32BufferAttribute(barrierColors, 3));
  barrierGeo.computeVertexNormals();

  const skirtGeo = new THREE.BufferGeometry();
  skirtGeo.setAttribute('position', new THREE.Float32BufferAttribute(skirtPositions, 3));
  skirtGeo.computeVertexNormals();

  return { curbGeo, shoulderGeo, barrierGeo, skirtGeo };
}

function buildSplinePadMesh(
  track: TrackData,
  pad: Pick<BoostPadZone, 'id' | 'tStart' | 'tEnd' | 'lateralOffset' | 'width'>,
  material: THREE.Material,
  namePrefix: string,
): THREE.Mesh {
  const segs = 6;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const halfW = pad.width * 0.5;
  const spanT = pad.tEnd >= pad.tStart ? pad.tEnd - pad.tStart : 1 - pad.tStart + pad.tEnd;

  for (let i = 0; i <= segs; i++) {
    const frac = i / segs;
    const t = (pad.tStart + spanT * frac) % 1;
    const s = getTrackPointAtT(track, t);
    const center = addVec3(
      addVec3(s.position, scaleVec3(s.right, pad.lateralOffset)),
      scaleVec3(s.up, 0.04),
    );
    const left = subOffset(center, s.right, halfW);
    const right = addVec3(center, scaleVec3(s.right, halfW));

    positions.push(left.x, left.y, left.z, right.x, right.y, right.z);
    normals.push(s.up.x, s.up.y, s.up.z, s.up.x, s.up.y, s.up.z);
    uvs.push(0, frac, 1, frac);

    if (i < segs) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);

  const mesh = new THREE.Mesh(geo, material);
  mesh.name = `${namePrefix}-${pad.id}`;
  mesh.receiveShadow = true;
  return mesh;
}

export function buildTrackScene(track: TrackData): BuiltTrack {
  const group = new THREE.Group();
  group.name = 'track-root';

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  // 1. Grass ground plane
  const grassTex = createGrassTexture();
  textures.push(grassTex);
  const groundGeo = new THREE.PlaneGeometry(900, 900);
  groundGeo.rotateX(-Math.PI / 2);
  geometries.push(groundGeo);
  const groundMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    roughness: 0.95,
    metalness: 0.0,
  });
  materials.push(groundMat);
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.name = 'grass-ground';
  groundMesh.receiveShadow = true;
  group.add(groundMesh);

  // Sample closed loop uniformly in t for rendering
  const renderSamples: TrackSample[] = [];
  for (let i = 0; i < RIBBON_SEGMENTS; i++) {
    renderSamples.push(getTrackPointAtT(track, i / RIBBON_SEGMENTS));
  }

  // 2. Road ribbon
  const roadTex = createRoadTexture();
  textures.push(roadTex);
  const roadGeo = buildRoadRibbonGeometry(renderSamples, track.totalLength);
  geometries.push(roadGeo);
  const roadMat = new THREE.MeshStandardMaterial({
    map: roadTex,
    roughness: 0.85,
    metalness: 0.05,
  });
  materials.push(roadMat);
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.name = 'track-road';
  roadMesh.receiveShadow = true;
  group.add(roadMesh);

  // 3. Alternating red/white road curbs, runoff shoulder, guardrails & embankment skirt
  const { curbGeo, shoulderGeo, barrierGeo, skirtGeo } = buildCurbsAndSkirtGeometry(renderSamples);
  geometries.push(curbGeo, shoulderGeo, barrierGeo, skirtGeo);
  const curbMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.65,
    metalness: 0.05,
  });
  const shoulderMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    metalness: 0.0,
  });
  const barrierMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.55,
    metalness: 0.15,
  });
  const skirtMat = new THREE.MeshStandardMaterial({
    color: 0x5c636e,
    roughness: 0.9,
    metalness: 0.05,
  });
  materials.push(curbMat, shoulderMat, barrierMat, skirtMat);

  const curbMesh = new THREE.Mesh(curbGeo, curbMat);
  curbMesh.name = 'track-curbs';
  curbMesh.receiveShadow = true;
  group.add(curbMesh);

  const shoulderMesh = new THREE.Mesh(shoulderGeo, shoulderMat);
  shoulderMesh.name = 'track-shoulder';
  shoulderMesh.receiveShadow = true;
  group.add(shoulderMesh);

  const barrierMesh = new THREE.Mesh(barrierGeo, barrierMat);
  barrierMesh.name = 'track-barriers';
  barrierMesh.receiveShadow = true;
  group.add(barrierMesh);

  const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
  skirtMesh.name = 'track-skirt';
  skirtMesh.receiveShadow = true;
  group.add(skirtMesh);

  // 4. Checkered start/finish line + low-poly gantry arch at t = 0
  const startSample = getTrackPointAtT(track, 0);
  const checkerTex = createCheckerTexture(18, 3);
  textures.push(checkerTex);

  const startLineGeo = new THREE.PlaneGeometry(startSample.roadWidth, 3.2);
  startLineGeo.rotateX(-Math.PI / 2);
  geometries.push(startLineGeo);

  const startLineMat = new THREE.MeshStandardMaterial({
    map: checkerTex,
    roughness: 0.6,
    metalness: 0.05,
  });
  materials.push(startLineMat);

  const startBasis = new THREE.Matrix4().makeBasis(
    toThreeVec(startSample.right),
    toThreeVec(startSample.up),
    toThreeVec(scaleVec3(startSample.tangent, -1)),
  );
  const startLineMesh = new THREE.Mesh(startLineGeo, startLineMat);
  startLineMesh.name = 'start-finish-line';
  startLineMesh.position.copy(
    toThreeVec(addVec3(startSample.position, scaleVec3(startSample.up, 0.03))),
  );
  startLineMesh.quaternion.setFromRotationMatrix(startBasis);
  startLineMesh.receiveShadow = true;
  group.add(startLineMesh);

  // Start/finish gantry pillars and overhead banner
  const gantryGroup = new THREE.Group();
  gantryGroup.name = 'start-gantry';
  gantryGroup.position.copy(toThreeVec(startSample.position));
  gantryGroup.quaternion.setFromRotationMatrix(startBasis);

  const pillarGeo = new THREE.BoxGeometry(0.7, 6.2, 0.7);
  const bannerGeo = new THREE.BoxGeometry(startSample.roadWidth + 2.4, 1.4, 0.6);
  geometries.push(pillarGeo, bannerGeo);

  const pillarMat = new THREE.MeshStandardMaterial({ color: 0xd93838, roughness: 0.5 });
  const bannerMat = new THREE.MeshStandardMaterial({ map: checkerTex, roughness: 0.45 });
  materials.push(pillarMat, bannerMat);

  const halfSpan = startSample.roadWidth * 0.5 + 0.9;
  const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
  leftPillar.position.set(-halfSpan, 3.1, 0);
  leftPillar.castShadow = true;
  leftPillar.receiveShadow = true;

  const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
  rightPillar.position.set(halfSpan, 3.1, 0);
  rightPillar.castShadow = true;
  rightPillar.receiveShadow = true;

  const topBanner = new THREE.Mesh(bannerGeo, bannerMat);
  topBanner.position.set(0, 6.2, 0);
  topBanner.castShadow = true;

  gantryGroup.add(leftPillar, rightPillar, topBanner);
  group.add(gantryGroup);

  // 5. Three glowing boost pads
  const boostTex = createBoostPadTexture();
  textures.push(boostTex);
  const boostMat = new THREE.MeshStandardMaterial({
    map: boostTex,
    emissiveMap: boostTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.2,
    roughness: 0.35,
    metalness: 0.1,
  });
  materials.push(boostMat);

  for (const pad of track.boostPads) {
    const padMesh = buildSplinePadMesh(track, pad, boostMat, 'boost-pad');
    geometries.push(padMesh.geometry);
    group.add(padMesh);
  }

  // 6. Four Energy Charge Pads (-3s skill cooldown)
  const energyTex = createEnergyPadTexture();
  textures.push(energyTex);
  const energyMat = new THREE.MeshStandardMaterial({
    map: energyTex,
    emissiveMap: energyTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.05,
    roughness: 0.35,
    metalness: 0.1,
  });
  materials.push(energyMat);

  for (const epad of track.energyPads) {
    const epadMesh = buildSplinePadMesh(track, epad, energyMat, 'energy-pad');
    geometries.push(epadMesh.geometry);
    group.add(epadMesh);
  }

  // 7. InstancedMesh trackside scenery (pine trees + bollards) safely outside guardrails
  const treeCandidates: Array<{ x: number; z: number; scale: number; rotY: number }> = [];
  const sampleCount = 72;
  for (let i = 0; i < sampleCount; i++) {
    const t = i / sampleCount;
    const s = getTrackPointAtT(track, t);
    for (const side of [-1, 1] as const) {
      const dist = 17 + ((i * 19 + (side > 0 ? 7 : 3)) % 24);
      const candX = s.position.x + s.right.x * side * dist;
      const candZ = s.position.z + s.right.z * side * dist;
      // Verify clearance from ALL segments of the closed loop + grandstand area
      const q = queryClosestTrackPoint(track, { x: candX, y: 0, z: candZ });
      const nearGrandstand = candX < -10 && candX > -34 && candZ > -20 && candZ < 24;
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 5.2 && !nearGrandstand) {
        treeCandidates.push({
          x: candX,
          z: candZ,
          scale: 0.85 + ((i * 13) % 7) * 0.1,
          rotY: (i * 1.37) % (Math.PI * 2),
        });
      }
    }
  }

  if (treeCandidates.length > 0) {
    const trunkGeo = new THREE.CylinderGeometry(0.32, 0.45, 2.2, 6);
    trunkGeo.translate(0, 1.1, 0);
    const canopyGeo = new THREE.ConeGeometry(2.1, 5.4, 7);
    canopyGeo.translate(0, 4.4, 0);
    geometries.push(trunkGeo, canopyGeo);

    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4226, roughness: 0.9 });
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x266b32, roughness: 0.82 });
    materials.push(trunkMat, canopyMat);

    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCandidates.length);
    const canopyInst = new THREE.InstancedMesh(canopyGeo, canopyMat, treeCandidates.length);
    trunkInst.name = 'scenery-tree-trunks';
    canopyInst.name = 'scenery-tree-canopies';
    canopyInst.castShadow = true;
    canopyInst.receiveShadow = true;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < treeCandidates.length; i++) {
      const c = treeCandidates[i];
      dummy.position.set(c.x, 0, c.z);
      dummy.rotation.set(0, c.rotY, 0);
      dummy.scale.setScalar(c.scale);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(i, dummy.matrix);
      canopyInst.setMatrixAt(i, dummy.matrix);
    }
    trunkInst.instanceMatrix.needsUpdate = true;
    canopyInst.instanceMatrix.needsUpdate = true;
    group.add(trunkInst, canopyInst);
  }

  // Trackside racing bollards along outer barriers (48 instances, 2 draw calls)
  const bollardCount = 48;
  const postGeo = new THREE.CylinderGeometry(0.14, 0.16, 1.15, 6);
  postGeo.translate(0, 0.575, 0);
  const capGeo = new THREE.BoxGeometry(0.34, 0.24, 0.34);
  capGeo.translate(0, 1.22, 0);
  geometries.push(postGeo, capGeo);

  const postMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.5 });
  const capMat = new THREE.MeshStandardMaterial({
    color: 0xff453a,
    emissive: 0x551100,
    roughness: 0.4,
  });
  materials.push(postMat, capMat);

  const postInst = new THREE.InstancedMesh(postGeo, postMat, bollardCount);
  const capInst = new THREE.InstancedMesh(capGeo, capMat, bollardCount);
  postInst.name = 'scenery-bollard-posts';
  capInst.name = 'scenery-bollard-caps';
  const bDummy = new THREE.Object3D();
  for (let i = 0; i < bollardCount; i++) {
    const t = i / bollardCount;
    const s = getTrackPointAtT(track, t);
    const side = i % 2 === 0 ? 1 : -1;
    const offset = s.roadWidth * 0.5 + CURB_WIDTH + SHOULDER_EXTRA + 0.35;
    bDummy.position.set(
      s.position.x + s.right.x * side * offset,
      s.position.y,
      s.position.z + s.right.z * side * offset,
    );
    bDummy.rotation.set(0, 0, 0);
    bDummy.scale.setScalar(1);
    bDummy.updateMatrix();
    postInst.setMatrixAt(i, bDummy.matrix);
    capInst.setMatrixAt(i, bDummy.matrix);
  }
  postInst.instanceMatrix.needsUpdate = true;
  capInst.instanceMatrix.needsUpdate = true;
  group.add(postInst, capInst);

  // 8. Start/Finish Spectator Grandstand (outside main straight at x = -22, z = 2)
  const standGroup = new THREE.Group();
  standGroup.name = 'spectator-grandstand';
  standGroup.position.set(-22, 0, 2);

  const standBaseGeo = new THREE.BoxGeometry(7.5, 4.2, 28);
  const standRoofGeo = new THREE.BoxGeometry(8.8, 0.5, 29);
  const standTrimGeo = new THREE.BoxGeometry(0.4, 0.8, 28.2);
  geometries.push(standBaseGeo, standRoofGeo, standTrimGeo);

  const standBaseMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.8 });
  const standRoofMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.5 });
  const standTrimMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.45 });
  materials.push(standBaseMat, standRoofMat, standTrimMat);

  const standBase = new THREE.Mesh(standBaseGeo, standBaseMat);
  standBase.position.set(0, 2.1, 0);
  standBase.castShadow = true;
  standBase.receiveShadow = true;

  const standRoof = new THREE.Mesh(standRoofGeo, standRoofMat);
  standRoof.position.set(0.6, 6.8, 0);
  standRoof.castShadow = true;

  const standTrim = new THREE.Mesh(standTrimGeo, standTrimMat);
  standTrim.position.set(4.1, 4.4, 0);

  standGroup.add(standBase, standRoof, standTrim);
  group.add(standGroup);

  return {
    group,
    dispose() {
      for (const geo of geometries) geo.dispose();
      for (const mat of materials) mat.dispose();
      for (const tex of textures) tex.dispose();
    },
  };
}
