import * as THREE from 'three';
import {
  addVec3,
  getTrackPointAtT,
  lengthVec3,
  queryClosestTrackPoint,
  scaleVec3,
  subVec3,
  type BoostPadZone,
  type TrackData,
  type TrackSample,
  type Vec3,
} from '../sim/TrackMath.ts';

export interface BuiltTrack {
  readonly group: THREE.Group;
  dispose(): void;
}

const RIBBON_SEGMENTS = 280;
const CURB_WIDTH = 0.95;
const CURB_HEIGHT = 0.06;
const SHOULDER_EXTRA = 1.4;
const BARRIER_HEIGHT = 0.55;
const SKIRT_BOTTOM_Y = -0.5;

// Orbital Tube geometry constants (radius 12.6m, center +1.5m -> 14.1m ceiling)
const TUBE_CURB_WIDTH = 1.5;
const TUBE_GLASS_STRIP_HALF_W = 1.65;
const TUBE_RADIUS = 12.6;
const TUBE_CENTER_UP = 1.5;
const TUBE_RADIAL_SEGS = 24;

function toThreeVec(v: Vec3): THREE.Vector3 {
  return new THREE.Vector3(v.x, v.y, v.z);
}

function subOffset(origin: Vec3, dir: Vec3, amount: number): Vec3 {
  return {
    x: origin.x - dir.x * amount,
    y: origin.y - dir.y * amount,
    z: origin.z - dir.z * amount,
  };
}

function createGrassTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#4c9a3d';
  ctx.fillRect(0, 0, 256, 256);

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

  ctx.fillStyle = '#33373f';
  ctx.fillRect(0, 0, 512, 512);

  for (let i = 0; i < 3200; i++) {
    const x = (i * 97 + 13) % 512;
    const y = (i * 193 + 29) % 512;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(x, y, 2, 2);
  }

  ctx.fillStyle = '#e8edf2';
  ctx.fillRect(12, 0, 10, 512);
  ctx.fillRect(490, 0, 10, 512);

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

function createSpaceDeckTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Dark obsidian carbon-grid deck
  ctx.fillStyle = '#121826';
  ctx.fillRect(0, 0, 512, 512);

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
  ctx.lineWidth = 2;
  for (let x = 32; x < 512; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 512);
    ctx.stroke();
  }
  for (let y = 0; y < 512; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }

  // Glowing cyan/magenta side trims
  ctx.fillStyle = '#00f5ff';
  ctx.fillRect(10, 0, 12, 512);
  ctx.fillStyle = '#e879f9';
  ctx.fillRect(490, 0, 12, 512);

  // Dashed cyber centerline
  ctx.fillStyle = 'rgba(0, 245, 255, 0.72)';
  ctx.fillRect(252, 24, 8, 176);
  ctx.fillRect(252, 280, 8, 176);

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

  ctx.strokeStyle = '#00f0ff';
  ctx.lineWidth = 14;
  ctx.strokeRect(10, 10, 236, 492);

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

  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 14;
  ctx.strokeRect(10, 10, 236, 492);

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

function buildSplitRoadRibbonGeometry(
  samples: readonly TrackSample[],
  totalLength: number,
  centerGapHalfW: number,
): THREE.BufferGeometry {
  const ringCount = samples.length;
  // Two opaque lane strips per ring: [-halfW .. -gap] and [+gap .. +halfW]
  const positions = new Float32Array((ringCount + 1) * 4 * 3);
  const normals = new Float32Array((ringCount + 1) * 4 * 3);
  const uvs = new Float32Array((ringCount + 1) * 4 * 2);
  const indices: number[] = [];

  for (let i = 0; i <= ringCount; i++) {
    const sample = samples[i % ringCount];
    const halfW = sample.roadWidth * 0.5;
    const gap = Math.min(centerGapHalfW, halfW - 1.0);
    const lOut = subOffset(sample.position, sample.right, halfW);
    const lIn = subOffset(sample.position, sample.right, gap);
    const rIn = addVec3(sample.position, scaleVec3(sample.right, gap));
    const rOut = addVec3(sample.position, scaleVec3(sample.right, halfW));
    const vCoord = (i === ringCount ? totalLength : sample.s) / 14;

    const pts = [lOut, lIn, rIn, rOut];
    const uCoords = [0, 0.42, 0.58, 1];
    const baseV = i * 4;

    for (let k = 0; k < 4; k++) {
      const vIdx = baseV + k;
      positions[vIdx * 3 + 0] = pts[k].x;
      positions[vIdx * 3 + 1] = pts[k].y;
      positions[vIdx * 3 + 2] = pts[k].z;
      normals[vIdx * 3 + 0] = sample.up.x;
      normals[vIdx * 3 + 1] = sample.up.y;
      normals[vIdx * 3 + 2] = sample.up.z;
      uvs[vIdx * 2 + 0] = uCoords[k];
      uvs[vIdx * 2 + 1] = vCoord;
    }

    if (i < ringCount) {
      const a0 = baseV;
      const b0 = baseV + 1;
      const c0 = baseV + 4;
      const d0 = baseV + 5;
      indices.push(a0, b0, c0, b0, d0, c0);

      const a1 = baseV + 2;
      const b1 = baseV + 3;
      const c1 = baseV + 6;
      const d1 = baseV + 7;
      indices.push(a1, b1, c1, b1, d1, c1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function buildCenterGlassStripGeometry(
  samples: readonly TrackSample[],
  totalLength: number,
  halfW: number,
): THREE.BufferGeometry {
  const ringCount = samples.length;
  const positions = new Float32Array((ringCount + 1) * 2 * 3);
  const normals = new Float32Array((ringCount + 1) * 2 * 3);
  const uvs = new Float32Array((ringCount + 1) * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i <= ringCount; i++) {
    const sample = samples[i % ringCount];
    const left = addVec3(subOffset(sample.position, sample.right, halfW), scaleVec3(sample.up, 0.01));
    const right = addVec3(
      addVec3(sample.position, scaleVec3(sample.right, halfW)),
      scaleVec3(sample.up, 0.01),
    );
    const vCoord = (i === ringCount ? totalLength : sample.s) / 10;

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

function createCenterGlassStripMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        float edgeTrim = smoothstep(0.84, 0.96, abs(vUv.x * 2.0 - 1.0));
        float crossBar = smoothstep(0.92, 0.99, abs(sin(vUv.y * 3.14159265)));
        vec3 baseCol = vec3(0.06, 0.55, 0.85);
        vec3 trimCol = vec3(0.15, 0.96, 1.0);
        vec3 col = mix(baseCol, trimCol, clamp(edgeTrim + crossBar * 0.65, 0.0, 1.0));
        float alpha = 0.2 + edgeTrim * 0.55 + crossBar * 0.22;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function buildRoadRibbonGeometry(
  samples: readonly TrackSample[],
  totalLength: number,
): THREE.BufferGeometry {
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
  positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  positions.push(b.x, b.y, b.z, d.x, d.y, d.z, c.x, c.y, c.z);
  for (let k = 0; k < 6; k++) {
    colors.push(r, g, bl);
  }
}

function buildSunsetCurbsAndSkirtGeometry(samples: readonly TrackSample[]): {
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

    const rInner0 = addVec3(
      s0.position,
      addVec3(scaleVec3(s0.right, hw0), scaleVec3(s0.up, CURB_HEIGHT)),
    );
    const rOuter0 = addVec3(
      s0.position,
      addVec3(scaleVec3(s0.right, hw0 + CURB_WIDTH), scaleVec3(s0.up, CURB_HEIGHT * 0.4)),
    );
    const rInner1 = addVec3(
      s1.position,
      addVec3(scaleVec3(s1.right, hw1), scaleVec3(s1.up, CURB_HEIGHT)),
    );
    const rOuter1 = addVec3(
      s1.position,
      addVec3(scaleVec3(s1.right, hw1 + CURB_WIDTH), scaleVec3(s1.up, CURB_HEIGHT * 0.4)),
    );
    pushQuad(curbPositions, curbColors, rInner0, rOuter0, rInner1, rOuter1, r, g, b);

    const lShOuter0 = subOffset(s0.position, s0.right, hw0 + CURB_WIDTH + SHOULDER_EXTRA);
    const lShOuter1 = subOffset(s1.position, s1.right, hw1 + CURB_WIDTH + SHOULDER_EXTRA);
    pushQuad(shoulderPositions, shoulderColors, lShOuter0, lOuter0, lShOuter1, lOuter1, 0.27, 0.56, 0.24);

    const rShOuter0 = addVec3(s0.position, scaleVec3(s0.right, hw0 + CURB_WIDTH + SHOULDER_EXTRA));
    const rShOuter1 = addVec3(s1.position, scaleVec3(s1.right, hw1 + CURB_WIDTH + SHOULDER_EXTRA));
    pushQuad(shoulderPositions, shoulderColors, rOuter0, rShOuter0, rOuter1, rShOuter1, 0.27, 0.56, 0.24);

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

function buildOrbitalDeckStructures(samples: readonly TrackSample[]): {
  curbGeo: THREE.BufferGeometry;
  railGeo: THREE.BufferGeometry;
  underHullGeo: THREE.BufferGeometry;
} {
  const n = samples.length;
  const curbPositions: number[] = [];
  const curbColors: number[] = [];
  const railPositions: number[] = [];
  const railColors: number[] = [];
  const hullPositions: number[] = [];
  const hullColors: number[] = [];

  for (let i = 0; i < n; i++) {
    const s0 = samples[i];
    const s1 = samples[(i + 1) % n];

    const isCyan = i % 2 === 0;
    const cr = isCyan ? 0.05 : 0.85;
    const cg = isCyan ? 0.85 : 0.25;
    const cb = isCyan ? 0.98 : 0.95;

    const hw0 = s0.roadWidth * 0.5;
    const hw1 = s1.roadWidth * 0.5;

    // 1.5m glowing neon curb strips on both edges
    const lIn0 = addVec3(subOffset(s0.position, s0.right, hw0), scaleVec3(s0.up, 0.04));
    const lOut0 = addVec3(subOffset(s0.position, s0.right, hw0 + TUBE_CURB_WIDTH), scaleVec3(s0.up, 0.05));
    const lIn1 = addVec3(subOffset(s1.position, s1.right, hw1), scaleVec3(s1.up, 0.04));
    const lOut1 = addVec3(subOffset(s1.position, s1.right, hw1 + TUBE_CURB_WIDTH), scaleVec3(s1.up, 0.05));
    pushQuad(curbPositions, curbColors, lOut0, lIn0, lOut1, lIn1, cr, cg, cb);

    const rIn0 = addVec3(s0.position, addVec3(scaleVec3(s0.right, hw0), scaleVec3(s0.up, 0.04)));
    const rOut0 = addVec3(s0.position, addVec3(scaleVec3(s0.right, hw0 + TUBE_CURB_WIDTH), scaleVec3(s0.up, 0.05)));
    const rIn1 = addVec3(s1.position, addVec3(scaleVec3(s1.right, hw1), scaleVec3(s1.up, 0.04)));
    const rOut1 = addVec3(s1.position, addVec3(scaleVec3(s1.right, hw1 + TUBE_CURB_WIDTH), scaleVec3(s1.up, 0.05)));
    pushQuad(curbPositions, curbColors, rIn0, rOut0, rIn1, rOut1, cr, cg, cb);

    // Plasma side-rail walls at +/- (halfWidth + 1.5m)
    const lRailTop0 = addVec3(lOut0, scaleVec3(s0.up, 0.62));
    const lRailTop1 = addVec3(lOut1, scaleVec3(s1.up, 0.62));
    pushQuad(railPositions, railColors, lRailTop0, lOut0, lRailTop1, lOut1, 0.06, 0.85, 0.98);

    const rRailTop0 = addVec3(rOut0, scaleVec3(s0.up, 0.62));
    const rRailTop1 = addVec3(rOut1, scaleVec3(s1.up, 0.62));
    pushQuad(railPositions, railColors, rOut0, rRailTop0, rOut1, rRailTop1, 0.85, 0.25, 0.96);

    // Twin side structural under-hull beams leaving the center glass strip open to space below
    const lBeamOuter0 = addVec3(lOut0, scaleVec3(s0.up, -0.15));
    const lBeamOuter1 = addVec3(lOut1, scaleVec3(s1.up, -0.15));
    const lBeamBot0 = addVec3(subOffset(s0.position, s0.right, hw0 * 0.58), scaleVec3(s0.up, -1.35));
    const lBeamBot1 = addVec3(subOffset(s1.position, s1.right, hw1 * 0.58), scaleVec3(s1.up, -1.35));
    const lBeamInner0 = addVec3(subOffset(s0.position, s0.right, TUBE_GLASS_STRIP_HALF_W), scaleVec3(s0.up, -0.12));
    const lBeamInner1 = addVec3(subOffset(s1.position, s1.right, TUBE_GLASS_STRIP_HALF_W), scaleVec3(s1.up, -0.12));
    pushQuad(hullPositions, hullColors, lBeamOuter0, lBeamBot0, lBeamOuter1, lBeamBot1, 0.14, 0.18, 0.28);
    pushQuad(hullPositions, hullColors, lBeamBot0, lBeamInner0, lBeamBot1, lBeamInner1, 0.12, 0.2, 0.34);

    const rBeamOuter0 = addVec3(rOut0, scaleVec3(s0.up, -0.15));
    const rBeamOuter1 = addVec3(rOut1, scaleVec3(s1.up, -0.15));
    const rBeamBot0 = addVec3(s0.position, addVec3(scaleVec3(s0.right, hw0 * 0.58), scaleVec3(s0.up, -1.35)));
    const rBeamBot1 = addVec3(s1.position, addVec3(scaleVec3(s1.right, hw1 * 0.58), scaleVec3(s1.up, -1.35)));
    const rBeamInner0 = addVec3(s0.position, addVec3(scaleVec3(s0.right, TUBE_GLASS_STRIP_HALF_W), scaleVec3(s0.up, -0.12)));
    const rBeamInner1 = addVec3(s1.position, addVec3(scaleVec3(s1.right, TUBE_GLASS_STRIP_HALF_W), scaleVec3(s1.up, -0.12)));
    pushQuad(hullPositions, hullColors, rBeamInner0, rBeamBot0, rBeamInner1, rBeamBot1, 0.12, 0.2, 0.34);
    pushQuad(hullPositions, hullColors, rBeamBot0, rBeamOuter0, rBeamBot1, rBeamOuter1, 0.14, 0.18, 0.28);
  }

  const curbGeo = new THREE.BufferGeometry();
  curbGeo.setAttribute('position', new THREE.Float32BufferAttribute(curbPositions, 3));
  curbGeo.setAttribute('color', new THREE.Float32BufferAttribute(curbColors, 3));
  curbGeo.computeVertexNormals();

  const railGeo = new THREE.BufferGeometry();
  railGeo.setAttribute('position', new THREE.Float32BufferAttribute(railPositions, 3));
  railGeo.setAttribute('color', new THREE.Float32BufferAttribute(railColors, 3));
  railGeo.computeVertexNormals();

  const underHullGeo = new THREE.BufferGeometry();
  underHullGeo.setAttribute('position', new THREE.Float32BufferAttribute(hullPositions, 3));
  underHullGeo.setAttribute('color', new THREE.Float32BufferAttribute(hullColors, 3));
  underHullGeo.computeVertexNormals();

  return { curbGeo, railGeo, underHullGeo };
}

function buildGlassTubeGeometry(samples: readonly TrackSample[]): THREE.BufferGeometry {
  const n = samples.length;
  const rSegs = TUBE_RADIAL_SEGS;
  const positions = new Float32Array((n + 1) * (rSegs + 1) * 3);
  const normals = new Float32Array((n + 1) * (rSegs + 1) * 3);
  const uvs = new Float32Array((n + 1) * (rSegs + 1) * 2);
  const indices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const center = addVec3(s.position, scaleVec3(s.up, TUBE_CENTER_UP));

    for (let j = 0; j <= rSegs; j++) {
      const frac = j / rSegs;
      const theta = frac * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      const nx = s.right.x * cosT + s.up.x * sinT;
      const ny = s.right.y * cosT + s.up.y * sinT;
      const nz = s.right.z * cosT + s.up.z * sinT;

      const idx = i * (rSegs + 1) + j;
      positions[idx * 3 + 0] = center.x + nx * TUBE_RADIUS;
      positions[idx * 3 + 1] = center.y + ny * TUBE_RADIUS;
      positions[idx * 3 + 2] = center.z + nz * TUBE_RADIUS;

      normals[idx * 3 + 0] = nx;
      normals[idx * 3 + 1] = ny;
      normals[idx * 3 + 2] = nz;

      uvs[idx * 2 + 0] = i / n;
      uvs[idx * 2 + 1] = frac;
    }

    if (i < n) {
      for (let j = 0; j < rSegs; j++) {
        const a = i * (rSegs + 1) + j;
        const b = a + 1;
        const c = (i + 1) * (rSegs + 1) + j;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function createFresnelGlassMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    uniforms: {
      tintCore: { value: new THREE.Color(0x52c8ff) },
      tintRim: { value: new THREE.Color(0x00f5ff) },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 tintCore;
      uniform vec3 tintRim;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vUv;
      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 N = normalize(vWorldNormal);
        float fresnel = pow(1.0 - abs(dot(N, V)), 2.5);
        float panelLine = smoothstep(0.95, 1.0, abs(sin(vUv.x * 3.14159265 * 56.0)));
        vec3 col = mix(tintCore, tintRim, clamp(fresnel + panelLine * 0.4, 0.0, 1.0));
        float alpha = 0.05 + fresnel * 0.32 + panelLine * 0.08;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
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
  group.name = `track-root-${track.id}`;

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  const renderSamples: TrackSample[] = [];
  for (let i = 0; i < RIBBON_SEGMENTS; i++) {
    renderSamples.push(getTrackPointAtT(track, i / RIBBON_SEGMENTS));
  }

  const isOrbital = track.id === 'orbital_tube';

  // 1. Road ribbon (split with semi-transparent center sky-window on Orbital Tube)
  const roadTex = isOrbital ? createSpaceDeckTexture() : createRoadTexture();
  textures.push(roadTex);
  const roadGeo = isOrbital
    ? buildSplitRoadRibbonGeometry(renderSamples, track.totalLength, TUBE_GLASS_STRIP_HALF_W)
    : buildRoadRibbonGeometry(renderSamples, track.totalLength);
  geometries.push(roadGeo);
  const roadMat = new THREE.MeshStandardMaterial({
    map: roadTex,
    roughness: isOrbital ? 0.5 : 0.85,
    metalness: isOrbital ? 0.3 : 0.05,
  });
  materials.push(roadMat);
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.name = 'track-road';
  roadMesh.receiveShadow = true;
  group.add(roadMesh);

  if (isOrbital) {
    const centerGlassGeo = buildCenterGlassStripGeometry(
      renderSamples,
      track.totalLength,
      TUBE_GLASS_STRIP_HALF_W,
    );
    const centerGlassMat = createCenterGlassStripMaterial();
    geometries.push(centerGlassGeo);
    materials.push(centerGlassMat);
    const centerGlassMesh = new THREE.Mesh(centerGlassGeo, centerGlassMat);
    centerGlassMesh.name = 'orbital-center-glass-strip';
    centerGlassMesh.renderOrder = 1;
    group.add(centerGlassMesh);
  }

  // 2. Checkered start/finish line + gantry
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

  const gantryGroup = new THREE.Group();
  gantryGroup.name = 'start-gantry';
  gantryGroup.position.copy(toThreeVec(startSample.position));
  gantryGroup.quaternion.setFromRotationMatrix(startBasis);

  const pillarGeo = new THREE.BoxGeometry(0.7, 6.2, 0.7);
  const bannerGeo = new THREE.BoxGeometry(startSample.roadWidth + 2.4, 1.4, 0.6);
  geometries.push(pillarGeo, bannerGeo);

  const pillarMat = new THREE.MeshStandardMaterial({
    color: isOrbital ? 0x06b6d4 : 0xd93838,
    emissive: isOrbital ? 0x064e63 : 0x000000,
    roughness: 0.45,
  });
  const bannerMat = new THREE.MeshStandardMaterial({
    map: checkerTex,
    emissive: isOrbital ? 0x164e63 : 0x000000,
    roughness: 0.45,
  });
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

  // 3. Boost Pads + Energy Charge Pads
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

  // 4. Track-specific geometry & exterior environment
  if (!isOrbital) {
    // --- SUNSET CIRCUIT ---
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

    const { curbGeo, shoulderGeo, barrierGeo, skirtGeo } =
      buildSunsetCurbsAndSkirtGeometry(renderSamples);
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

    // Instanced pine trees
    const treeCandidates: Array<{ x: number; z: number; scale: number; rotY: number }> = [];
    const sampleCount = 72;
    for (let i = 0; i < sampleCount; i++) {
      const t = i / sampleCount;
      const s = getTrackPointAtT(track, t);
      for (const side of [-1, 1] as const) {
        const dist = 17 + ((i * 19 + (side > 0 ? 7 : 3)) % 24);
        const candX = s.position.x + s.right.x * side * dist;
        const candZ = s.position.z + s.right.z * side * dist;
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

    // Trackside bollards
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

    // Spectator grandstand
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
  } else {
    // --- ORBITAL TUBE (SPACE TRANSPARENT TUNNEL) ---
    const { curbGeo, railGeo, underHullGeo } = buildOrbitalDeckStructures(renderSamples);
    geometries.push(curbGeo, railGeo, underHullGeo);

    const neonCurbMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      emissive: new THREE.Color(0x0a2b3d),
      roughness: 0.35,
      metalness: 0.25,
    });
    const plasmaRailMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      emissive: new THREE.Color(0x133852),
      roughness: 0.25,
      metalness: 0.4,
    });
    const underHullMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.6,
      metalness: 0.55,
    });
    materials.push(neonCurbMat, plasmaRailMat, underHullMat);

    const curbMesh = new THREE.Mesh(curbGeo, neonCurbMat);
    curbMesh.name = 'orbital-neon-curbs';
    curbMesh.receiveShadow = true;
    group.add(curbMesh);

    const railMesh = new THREE.Mesh(railGeo, plasmaRailMat);
    railMesh.name = 'orbital-plasma-rails';
    group.add(railMesh);

    const hullMesh = new THREE.Mesh(underHullGeo, underHullMat);
    hullMesh.name = 'orbital-under-hull';
    group.add(hullMesh);

    // Transparent Fresnel Glass Tunnel
    const glassGeo = buildGlassTubeGeometry(renderSamples);
    geometries.push(glassGeo);
    const glassMat = createFresnelGlassMaterial();
    materials.push(glassMat);

    const glassMesh = new THREE.Mesh(glassGeo, glassMat);
    glassMesh.name = 'orbital-glass-tube';
    glassMesh.renderOrder = 10;
    group.add(glassMesh);

    // Instanced structural tunnel support ribs (every ~15m -> 68 rings, 1 draw call)
    const ribCount = 68;
    const ribGeo = new THREE.TorusGeometry(TUBE_RADIUS + 0.16, 0.26, 6, 24);
    geometries.push(ribGeo);
    const ribMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0c4a6e,
      roughness: 0.3,
      metalness: 0.65,
    });
    materials.push(ribMat);

    const ribInst = new THREE.InstancedMesh(ribGeo, ribMat, ribCount);
    ribInst.name = 'orbital-tunnel-ribs';
    const ribMat4 = new THREE.Matrix4();
    const ribBasis = new THREE.Matrix4();
    for (let i = 0; i < ribCount; i++) {
      const s = getTrackPointAtT(track, i / ribCount);
      const center = addVec3(s.position, scaleVec3(s.up, TUBE_CENTER_UP));
      ribBasis.makeBasis(
        toThreeVec(s.right),
        toThreeVec(s.up),
        toThreeVec(scaleVec3(s.tangent, -1)),
      );
      ribMat4.copy(ribBasis);
      ribMat4.setPosition(center.x, center.y, center.z);
      ribInst.setMatrixAt(i, ribMat4);
    }
    ribInst.instanceMatrix.needsUpdate = true;
    group.add(ribInst);

    // Deep-Space Starfield (1,800 stars, 1 draw call)
    const starCount = 1800;
    const starPos = new Float32Array(starCount * 3);
    const starCol = new Float32Array(starCount * 3);
    const palette = [
      new THREE.Color(0xffffff),
      new THREE.Color(0xbae6fd),
      new THREE.Color(0xfef08a),
      new THREE.Color(0xf5d0fe),
    ];
    for (let i = 0; i < starCount; i++) {
      // Deterministic Fibonacci-like sphere distribution with pseudo-jitter
      const u = ((i * 0.61803398875) % 1) * 2 - 1;
      const phi = (i * 2.39996323) % (Math.PI * 2);
      const rad = 340 + ((i * 47) % 130);
      const sq = Math.sqrt(Math.max(0, 1 - u * u));
      starPos[i * 3 + 0] = rad * sq * Math.cos(phi);
      starPos[i * 3 + 1] = rad * u;
      starPos[i * 3 + 2] = rad * sq * Math.sin(phi);

      const c = palette[i % palette.length];
      const bright = 0.55 + ((i * 31) % 45) / 100;
      starCol[i * 3 + 0] = c.r * bright;
      starCol[i * 3 + 1] = c.g * bright;
      starCol[i * 3 + 2] = c.b * bright;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(starCol, 3));
    geometries.push(starGeo);

    const starMat = new THREE.PointsMaterial({
      size: 2.4,
      vertexColors: true,
      fog: false,
      sizeAttenuation: true,
    });
    materials.push(starMat);
    const stars = new THREE.Points(starGeo, starMat);
    stars.name = 'orbital-starfield';
    group.add(stars);

    // Low-poly cosmic planets outside the track loop
    const gasGiantGeo = new THREE.IcosahedronGeometry(36, 2);
    const ringGeo = new THREE.RingGeometry(46, 70, 32);
    ringGeo.rotateX(Math.PI / 2 - 0.35);
    const moonGeo = new THREE.IcosahedronGeometry(18, 2);
    const dwarfGeo = new THREE.IcosahedronGeometry(15, 1);
    geometries.push(gasGiantGeo, ringGeo, moonGeo, dwarfGeo);

    const gasGiantMat = new THREE.MeshStandardMaterial({
      color: 0x6366f1,
      emissive: 0x1e1b4b,
      roughness: 0.7,
      flatShading: true,
    });
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x67e8f9,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.55,
      fog: false,
    });
    const moonMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x083344,
      roughness: 0.6,
      flatShading: true,
    });
    const dwarfMat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      emissive: 0x431407,
      roughness: 0.75,
      flatShading: true,
    });
    materials.push(gasGiantMat, ringMat, moonMat, dwarfMat);

    const gasGiant = new THREE.Mesh(gasGiantGeo, gasGiantMat);
    gasGiant.position.set(-245, 66, -75);
    const gasRing = new THREE.Mesh(ringGeo, ringMat);
    gasRing.position.copy(gasGiant.position);
    gasRing.rotation.z = 0.25;

    const cyanMoon = new THREE.Mesh(moonGeo, moonMat);
    cyanMoon.position.set(255, 58, 95);

    const dwarfPlanet = new THREE.Mesh(dwarfGeo, dwarfMat);
    dwarfPlanet.position.set(60, -52, 310);

    group.add(gasGiant, gasRing, cyanMoon, dwarfPlanet);

    // Instanced low-poly floating asteroids (>32m 3D clearance from tunnel)
    const asteroidPositions: Array<{ pos: Vec3; scale: number; rx: number; ry: number }> = [];
    for (let i = 0; i < 120 && asteroidPositions.length < 64; i++) {
      const t = (i * 0.61803398) % 1;
      const s = getTrackPointAtT(track, t);
      const side = i % 2 === 0 ? 1 : -1;
      const lat = (36 + ((i * 23) % 58)) * side;
      const vert = (((i * 37) % 50) - 25);
      const cand: Vec3 = {
        x: s.position.x + s.right.x * lat,
        y: s.position.y + vert,
        z: s.position.z + s.right.z * lat,
      };
      const q = queryClosestTrackPoint(track, cand);
      const dist3d = lengthVec3(subVec3(cand, q.point));
      if (dist3d >= 32) {
        asteroidPositions.push({
          pos: cand,
          scale: 1.6 + ((i * 11) % 7) * 0.55,
          rx: (i * 0.7) % (Math.PI * 2),
          ry: (i * 1.1) % (Math.PI * 2),
        });
      }
    }

    if (asteroidPositions.length > 0) {
      const astGeo = new THREE.DodecahedronGeometry(1.0, 0);
      geometries.push(astGeo);
      const astMat = new THREE.MeshStandardMaterial({
        color: 0x64748b,
        roughness: 0.88,
        metalness: 0.12,
        flatShading: true,
      });
      materials.push(astMat);

      const astInst = new THREE.InstancedMesh(astGeo, astMat, asteroidPositions.length);
      astInst.name = 'orbital-asteroids';
      const dummy = new THREE.Object3D();
      for (let i = 0; i < asteroidPositions.length; i++) {
        const a = asteroidPositions[i];
        dummy.position.set(a.pos.x, a.pos.y, a.pos.z);
        dummy.rotation.set(a.rx, a.ry, 0);
        dummy.scale.setScalar(a.scale);
        dummy.updateMatrix();
        astInst.setMatrixAt(i, dummy.matrix);
      }
      astInst.instanceMatrix.needsUpdate = true;
      group.add(astInst);
    }
  }

  return {
    group,
    dispose() {
      for (const geo of geometries) geo.dispose();
      for (const mat of materials) mat.dispose();
      for (const tex of textures) tex.dispose();
    },
  };
}
