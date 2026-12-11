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
import type { TrackId } from '../config/tracks.ts';
import type { PropId, PropLoader } from './PropLoader.ts';

export interface BuiltTrack {
  readonly group: THREE.Group;
  setEnergyPadsVisible(visible: boolean): void;
  update(timeSeconds: number, cameraPos?: Vec3): void;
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

  // Rich weathered asphalt base
  ctx.fillStyle = '#2d313a';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle darker rubberized racing-line grooves
  const leftGroove = ctx.createLinearGradient(110, 0, 220, 0);
  leftGroove.addColorStop(0, 'rgba(15, 18, 24, 0)');
  leftGroove.addColorStop(0.5, 'rgba(15, 18, 24, 0.28)');
  leftGroove.addColorStop(1, 'rgba(15, 18, 24, 0)');
  ctx.fillStyle = leftGroove;
  ctx.fillRect(110, 0, 110, 512);

  const rightGroove = ctx.createLinearGradient(292, 0, 402, 0);
  rightGroove.addColorStop(0, 'rgba(15, 18, 24, 0)');
  rightGroove.addColorStop(0.5, 'rgba(15, 18, 24, 0.28)');
  rightGroove.addColorStop(1, 'rgba(15, 18, 24, 0)');
  ctx.fillStyle = rightGroove;
  ctx.fillRect(292, 0, 110, 512);

  // Multi-scale asphalt aggregate grain
  for (let i = 0; i < 4800; i++) {
    const x = (i * 97 + 13) % 512;
    const y = (i * 193 + 29) % 512;
    const sz = i % 5 === 0 ? 3 : 2;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.09)';
    ctx.fillRect(x, y, sz, sz);
  }

  // Faint longitudinal tire scrub streaks
  ctx.fillStyle = 'rgba(10, 12, 16, 0.14)';
  for (let x of [154, 178, 334, 358]) {
    ctx.fillRect(x, 0, 3, 512);
  }

  // Crisp shoulder edge markings (outer white + inner warm amber accent)
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(10, 0, 12, 512);
  ctx.fillRect(490, 0, 12, 512);
  ctx.fillStyle = 'rgba(251, 191, 36, 0.55)';
  ctx.fillRect(26, 0, 4, 512);
  ctx.fillRect(482, 0, 4, 512);

  // Dashed golden centerline
  ctx.fillStyle = 'rgba(255, 224, 102, 0.88)';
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

  // Deep obsidian carbon hull deck
  ctx.fillStyle = '#0c1220';
  ctx.fillRect(0, 0, 512, 512);

  // Sharp glowing hexagonal lattice
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
  ctx.lineWidth = 2;
  const hexR = 32;
  const hexH = hexR * Math.sqrt(3);
  for (let row = -1; row < 12; row++) {
    for (let col = -1; col < 14; col++) {
      const cx = col * hexR * 1.5;
      const cy = row * hexH + (col % 2 !== 0 ? hexH * 0.5 : 0);
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const ang = (k * Math.PI) / 3;
        const px = cx + hexR * Math.cos(ang);
        const py = cy + hexR * Math.sin(ang);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }

  // Circuit-board longitudinal traces & glowing junction nodes
  ctx.strokeStyle = 'rgba(0, 245, 255, 0.28)';
  ctx.lineWidth = 2;
  for (const x of [96, 160, 352, 416]) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 512);
    ctx.stroke();
    ctx.fillStyle = 'rgba(165, 243, 252, 0.55)';
    for (let y = 64; y < 512; y += 128) {
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Glowing cyan/magenta side trims
  ctx.fillStyle = '#00f5ff';
  ctx.fillRect(10, 0, 12, 512);
  ctx.fillStyle = '#e879f9';
  ctx.fillRect(490, 0, 12, 512);

  // Dashed cyber centerline
  ctx.fillStyle = 'rgba(0, 245, 255, 0.78)';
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

function createDesertGroundTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#d48d4e';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle wind-swept sand ripples
  for (let y = 0; y < 256; y += 16) {
    ctx.fillStyle = y % 32 === 0 ? 'rgba(255, 224, 178, 0.08)' : 'rgba(138, 63, 28, 0.08)';
    ctx.fillRect(0, y, 256, 7);
  }

  for (let i = 0; i < 850; i++) {
    const x = (i * 83) % 256;
    const y = (i * 149) % 256;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,235,205,0.07)' : 'rgba(110,45,20,0.08)';
    ctx.fillRect(x, y, 3, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(64, 64);
  tex.anisotropy = 4;
  return tex;
}

function createDesertRoadTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Sun-baked warm charcoal-ochre rally tarmac
  ctx.fillStyle = '#3d352e';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle darker racing-line tire grooves
  const leftGroove = ctx.createLinearGradient(115, 0, 225, 0);
  leftGroove.addColorStop(0, 'rgba(24, 18, 14, 0)');
  leftGroove.addColorStop(0.5, 'rgba(24, 18, 14, 0.25)');
  leftGroove.addColorStop(1, 'rgba(24, 18, 14, 0)');
  ctx.fillStyle = leftGroove;
  ctx.fillRect(115, 0, 110, 512);

  const rightGroove = ctx.createLinearGradient(287, 0, 397, 0);
  rightGroove.addColorStop(0, 'rgba(24, 18, 14, 0)');
  rightGroove.addColorStop(0.5, 'rgba(24, 18, 14, 0.25)');
  rightGroove.addColorStop(1, 'rgba(24, 18, 14, 0)');
  ctx.fillStyle = rightGroove;
  ctx.fillRect(287, 0, 110, 512);

  // Wind-blown golden sand drifts encroaching along road edges
  const leftSand = ctx.createLinearGradient(0, 0, 86, 0);
  leftSand.addColorStop(0, 'rgba(218, 148, 82, 0.52)');
  leftSand.addColorStop(0.65, 'rgba(218, 148, 82, 0.14)');
  leftSand.addColorStop(1, 'rgba(218, 148, 82, 0)');
  ctx.fillStyle = leftSand;
  ctx.fillRect(0, 0, 86, 512);

  const rightSand = ctx.createLinearGradient(512, 0, 426, 0);
  rightSand.addColorStop(0, 'rgba(218, 148, 82, 0.52)');
  rightSand.addColorStop(0.65, 'rgba(218, 148, 82, 0.14)');
  rightSand.addColorStop(1, 'rgba(218, 148, 82, 0)');
  ctx.fillStyle = rightSand;
  ctx.fillRect(426, 0, 86, 512);

  // Warm aggregate grit
  for (let i = 0; i < 4200; i++) {
    const x = (i * 97 + 17) % 512;
    const y = (i * 193 + 31) % 512;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(245,205,155,0.06)' : 'rgba(18,12,8,0.08)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Faded sun-bleached white + warm amber rally edge stripes
  ctx.fillStyle = 'rgba(248, 241, 229, 0.86)';
  ctx.fillRect(10, 0, 11, 512);
  ctx.fillRect(491, 0, 11, 512);
  ctx.fillStyle = 'rgba(245, 158, 11, 0.72)';
  ctx.fillRect(25, 0, 4, 512);
  ctx.fillRect(483, 0, 4, 512);

  // Dashed desert amber centerline
  ctx.fillStyle = 'rgba(251, 191, 36, 0.82)';
  ctx.fillRect(251, 32, 10, 188);
  ctx.fillRect(251, 288, 10, 188);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function createJungleGroundTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Rich tropical rainforest mossy floor with warm loamy earth & undergrowth variation
  ctx.fillStyle = '#2d5e31';
  ctx.fillRect(0, 0, 512, 512);

  // Organic mossy pads & warm root-loam soil trails
  for (let i = 0; i < 220; i++) {
    const x = (i * 107 + 23) % 512;
    const y = (i * 163 + 41) % 512;
    const rad = 14 + (i % 24);
    ctx.fillStyle =
      i % 5 === 0
        ? 'rgba(72, 58, 40, 0.24)'
        : i % 2 === 0
          ? 'rgba(74, 148, 68, 0.18)'
          : 'rgba(28, 68, 34, 0.22)';
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // Sunlit fern fronds & fallen leaf litter specks
  for (let i = 0; i < 1400; i++) {
    const x = (i * 139) % 512;
    const y = (i * 211) % 512;
    ctx.fillStyle =
      i % 4 === 0
        ? 'rgba(134, 239, 172, 0.10)'
        : i % 4 === 1
          ? 'rgba(163, 198, 92, 0.08)'
          : 'rgba(18, 44, 22, 0.14)';
    ctx.fillRect(x, y, 3, 4);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(52, 52);
  tex.anisotropy = 4;
  return tex;
}

function createMossyCliffTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  // Warm weathered limestone/sandstone rock base
  ctx.fillStyle = '#7e7564';
  ctx.fillRect(0, 0, 256, 256);

  // Horizontal sedimentary rock strata & weathered crevices
  for (let y = 0; y < 256; y += 16) {
    const shade = ((y * 17) % 3) * 10;
    ctx.fillStyle = `rgb(${112 + shade}, ${104 + shade}, ${88 + shade})`;
    ctx.fillRect(0, y, 256, 13);
    ctx.fillStyle = 'rgba(48, 44, 36, 0.34)';
    ctx.fillRect(0, y + 13, 256, 3);
  }

  // Surface stone grain & cracks
  for (let i = 0; i < 650; i++) {
    const x = (i * 73) % 256;
    const y = (i * 137) % 256;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(220, 210, 190, 0.09)' : 'rgba(42, 38, 30, 0.14)';
    ctx.fillRect(x, y, 4, 2);
  }

  // Bright emerald moss ledges clinging to rock shelves
  for (let i = 0; i < 28; i++) {
    const mx = (i * 59) % 256;
    const my = (i * 37) % 240;
    const mw = 22 + (i % 4) * 12;
    const mh = 10 + (i % 3) * 6;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(67, 138, 66, 0.72)' : 'rgba(84, 162, 78, 0.58)';
    ctx.beginPath();
    ctx.ellipse(mx, my, mw * 0.5, mh * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.anisotropy = 4;
  return tex;
}

function createTempleMountainBackdropTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 1024, 256);

  // Far misty rainforest karst ridges + closer lush jungle ridges & distant stepped temple silhouettes
  for (let layer = 0; layer < 2; layer++) {
    ctx.fillStyle = layer === 0 ? '#558e7e' : '#356654';
    ctx.beginPath();
    ctx.moveTo(0, 256);
    const step = 16;
    for (let x = 0; x <= 1024; x += step) {
      const ang = (x / 1024) * Math.PI * 2;
      const peakA = Math.sin(ang * 3 + layer * 1.1) * (layer === 0 ? 44 : 32);
      const peakB = Math.cos(ang * 7 - layer * 0.7) * (layer === 0 ? 28 : 22);
      const peakC = Math.sin(ang * 13 + 0.5) * 11;
      const baseTop = layer === 0 ? 112 : 154;
      const y = Math.max(24, Math.min(240, baseTop - peakA - peakB - peakC));
      ctx.lineTo(x, y);
    }
    ctx.lineTo(1024, 256);
    ctx.closePath();
    ctx.fill();

    // Subtle distant ancient stepped pyramid silhouettes peeking from ridge tops
    if (layer === 0) {
      for (const tx of [180, 540, 860]) {
        ctx.fillStyle = '#487d6d';
        ctx.fillRect(tx - 16, 98, 32, 26);
        ctx.fillRect(tx - 11, 88, 22, 10);
        ctx.fillRect(tx - 6, 80, 12, 8);
      }
    }
  }

  // Seamless humid rainforest mist fade into fog (#7ab8a4)
  const fogGrad = ctx.createLinearGradient(0, 175, 0, 256);
  fogGrad.addColorStop(0, 'rgba(122, 184, 164, 0.0)');
  fogGrad.addColorStop(1, 'rgba(122, 184, 164, 0.96)');
  ctx.fillStyle = fogGrad;
  ctx.fillRect(0, 175, 1024, 81);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(3, 1);
  tex.anisotropy = 4;
  return tex;
}

function createJungleRoadTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Soft weathered warm limestone-basalt mortar (no harsh dark brown grid)
  ctx.fillStyle = '#4c5449';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle carved ancient flagstone pavers with soft weathered edges
  const rows = 8;
  const cols = 6;
  const rowH = 512 / rows;
  const colW = 512 / cols;
  for (let r = 0; r < rows; r++) {
    const stagger = (r % 2) * (colW * 0.5);
    for (let c = -1; c <= cols; c++) {
      const bx = c * colW + stagger;
      const by = r * rowH;
      const shade = ((r * 7 + c * 13 + 32) % 5) * 4;
      const cr = 88 + shade;
      const cg = 95 + shade;
      const cb = 83 + Math.floor(shade * 0.8);
      ctx.fillStyle = `rgb(${cr}, ${cg}, ${cb})`;
      ctx.fillRect(bx + 1.5, by + 1.5, colW - 3, rowH - 3);
    }
  }

  // Fine weathered stone speckle grain softening paver seams
  for (let i = 0; i < 1600; i++) {
    const x = (i * 157) % 512;
    const y = (i * 271) % 512;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(210, 215, 198, 0.05)' : 'rgba(32, 38, 30, 0.06)';
    ctx.fillRect(x, y, 2, 3);
  }

  // Worn central wheel tracks darkening center stones gently
  const leftTrack = ctx.createLinearGradient(115, 0, 225, 0);
  leftTrack.addColorStop(0, 'rgba(22, 28, 22, 0)');
  leftTrack.addColorStop(0.5, 'rgba(22, 28, 22, 0.16)');
  leftTrack.addColorStop(1, 'rgba(22, 28, 22, 0)');
  ctx.fillStyle = leftTrack;
  ctx.fillRect(115, 0, 110, 512);

  const rightTrack = ctx.createLinearGradient(287, 0, 397, 0);
  rightTrack.addColorStop(0, 'rgba(22, 28, 22, 0)');
  rightTrack.addColorStop(0.5, 'rgba(22, 28, 22, 0.16)');
  rightTrack.addColorStop(1, 'rgba(22, 28, 22, 0)');
  ctx.fillStyle = rightTrack;
  ctx.fillRect(287, 0, 110, 512);

  // Subtle weathered moss along outer stone edges
  const leftMoss = ctx.createLinearGradient(0, 0, 72, 0);
  leftMoss.addColorStop(0, 'rgba(54, 126, 62, 0.42)');
  leftMoss.addColorStop(0.65, 'rgba(54, 126, 62, 0.12)');
  leftMoss.addColorStop(1, 'rgba(54, 126, 62, 0)');
  ctx.fillStyle = leftMoss;
  ctx.fillRect(0, 0, 72, 512);

  const rightMoss = ctx.createLinearGradient(512, 0, 440, 0);
  rightMoss.addColorStop(0, 'rgba(54, 126, 62, 0.42)');
  rightMoss.addColorStop(0.65, 'rgba(54, 126, 62, 0.12)');
  rightMoss.addColorStop(1, 'rgba(54, 126, 62, 0)');
  ctx.fillStyle = rightMoss;
  ctx.fillRect(440, 0, 72, 512);

  // Subtle weathered ancient gold & muted jade border inlays
  ctx.fillStyle = 'rgba(212, 168, 76, 0.68)';
  ctx.fillRect(11, 0, 8, 512);
  ctx.fillRect(493, 0, 8, 512);
  ctx.fillStyle = 'rgba(42, 152, 118, 0.52)';
  ctx.fillRect(24, 0, 4, 512);
  ctx.fillRect(484, 0, 4, 512);

  // Subtle weathered ancient jade-gold carved center inlays (replaces bright neon-green dash)
  ctx.fillStyle = 'rgba(196, 168, 92, 0.46)';
  ctx.fillRect(250, 36, 12, 176);
  ctx.fillRect(250, 292, 12, 176);
  ctx.fillStyle = 'rgba(48, 168, 130, 0.42)';
  ctx.fillRect(253, 48, 6, 152);
  ctx.fillRect(253, 304, 6, 152);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function createTokyoCityGroundTextures(): {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = 512;
  diffCanvas.height = 512;
  const dCtx = diffCanvas.getContext('2d')!;

  const emitCanvas = document.createElement('canvas');
  emitCanvas.width = 512;
  emitCanvas.height = 512;
  const eCtx = emitCanvas.getContext('2d')!;

  // Deep midnight-indigo downtown floor & darker city block parcels
  dCtx.fillStyle = '#070a18';
  dCtx.fillRect(0, 0, 512, 512);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, 512, 512);

  const blockPads = [
    [16, 16, 100, 100],
    [140, 16, 102, 100],
    [270, 16, 102, 100],
    [396, 16, 100, 100],
    [16, 140, 100, 102],
    [140, 140, 102, 102],
    [270, 140, 102, 102],
    [396, 140, 100, 102],
    [16, 270, 100, 102],
    [140, 270, 102, 102],
    [270, 270, 102, 102],
    [396, 270, 100, 102],
    [16, 396, 100, 100],
    [140, 396, 102, 100],
    [270, 396, 102, 100],
    [396, 396, 100, 100],
  ];
  for (let i = 0; i < blockPads.length; i++) {
    const [bx, by, bw, bh] = blockPads[i];
    dCtx.fillStyle = i % 2 === 0 ? '#040610' : '#050814';
    dCtx.fillRect(bx, by, bw, bh);
    dCtx.fillStyle = '#0a0f22';
    dCtx.fillRect(bx + 12, by + 12, bw - 24, bh - 24);
  }

  // Avenue grids + glowing streetlamps & traffic specks
  for (const pos of [0, 128, 256, 384]) {
    const isMain = pos === 0 || pos === 256;
    const roadW = isMain ? 20 : 12;
    dCtx.fillStyle = isMain ? '#0f162b' : '#0b1122';
    dCtx.fillRect(pos, 0, roadW, 512);
    dCtx.fillRect(0, pos, 512, roadW);

    eCtx.fillStyle = isMain ? 'rgba(34, 211, 238, 0.24)' : 'rgba(99, 102, 241, 0.16)';
    eCtx.fillRect(pos + roadW * 0.5 - 1, 0, 2, 512);
    eCtx.fillRect(0, pos + roadW * 0.5 - 1, 512, 2);

    for (let s = 18; s < 512; s += 32) {
      eCtx.fillStyle = (s + pos) % 64 === 18 ? 'rgba(251, 191, 36, 0.6)' : 'rgba(125, 211, 252, 0.55)';
      eCtx.fillRect(pos + 2, s, 2, 2);
      eCtx.fillRect(pos + roadW - 4, s + 14, 2, 2);
      eCtx.fillStyle = (s + pos) % 96 === 18 ? 'rgba(236, 72, 153, 0.55)' : 'rgba(248, 250, 252, 0.42)';
      eCtx.fillRect(s, pos + 2, 2, 2);
    }
  }

  const map = new THREE.CanvasTexture(diffCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(34, 34);
  map.anisotropy = 4;

  const emissiveMap = new THREE.CanvasTexture(emitCanvas);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.wrapT = THREE.RepeatWrapping;
  emissiveMap.repeat.set(34, 34);
  emissiveMap.anisotropy = 4;

  return { map, emissiveMap };
}

function createTokyoWindowFacadeTextures(): {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = 512;
  diffCanvas.height = 512;
  const dCtx = diffCanvas.getContext('2d')!;

  const emitCanvas = document.createElement('canvas');
  emitCanvas.width = 512;
  emitCanvas.height = 512;
  const eCtx = emitCanvas.getContext('2d')!;

  // Dark slate-navy curtain-wall steel/glass cladding
  dCtx.fillStyle = '#0c1224';
  dCtx.fillRect(0, 0, 512, 512);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, 512, 512);

  const cols = 16;
  const rows = 24;
  const cellW = 512 / cols;
  const cellH = 512 / rows;

  const warmPal = ['#fbbf24', '#f59e0b', '#fde68a', '#fdba74'];
  const coolPal = ['#7dd3fc', '#bae6fd', '#38bdf8', '#e0f2fe'];

  for (let r = 0; r < rows; r++) {
    // Structural floor spandrel band
    dCtx.fillStyle = '#080c18';
    dCtx.fillRect(0, r * cellH, 512, 5);

    const floorSeed = ((r * 73 + 17) * 2654435761) >>> 0;
    const isSignStrip = r === 7 || r === 18;

    for (let c = 0; c < cols; c++) {
      const h = (((r * 131 + c * 97 + 31) * 1597334677) >>> 0) % 100;
      const wx = c * cellW + 4;
      const wy = r * cellH + 6;
      const ww = cellW - 8;
      const wh = cellH - 8;

      if (isSignStrip && (c % 5 === 1 || c % 5 === 2)) {
        const neonCol = r === 7 ? '#2dd4bf' : '#f472b6';
        dCtx.fillStyle = neonCol;
        dCtx.fillRect(wx, wy + 2, ww, wh - 4);
        eCtx.fillStyle = 'rgba(255, 255, 255, 0.7)';
        eCtx.fillRect(wx, wy + 2, ww, wh - 4);
        eCtx.fillStyle = neonCol;
        eCtx.fillRect(wx, wy + 2, ww, wh - 4);
        continue;
      }

      if (h < 54) {
        // Dark unlit smoked glass pane
        dCtx.fillStyle = h % 2 === 0 ? '#0f172d' : '#131d36';
        dCtx.fillRect(wx, wy, ww, wh);
      } else {
        const isWarm = (floorSeed + h) % 10 < 5;
        const pal = isWarm ? warmPal : coolPal;
        const paneCol = pal[h % pal.length];
        const alpha = 0.45 + (h % 5) * 0.11;
        dCtx.fillStyle = paneCol;
        dCtx.globalAlpha = alpha;
        dCtx.fillRect(wx, wy, ww, wh);
        dCtx.globalAlpha = 1.0;

        eCtx.fillStyle = paneCol;
        eCtx.globalAlpha = alpha * 0.92;
        eCtx.fillRect(wx, wy, ww, wh);
        eCtx.globalAlpha = 1.0;
      }
    }
  }

  const map = new THREE.CanvasTexture(diffCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;

  const emissiveMap = new THREE.CanvasTexture(emitCanvas);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.wrapT = THREE.RepeatWrapping;
  emissiveMap.anisotropy = 4;

  return { map, emissiveMap };
}

function createTokyoBillboardTextures(): {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  // Dark cyber display ground
  const bgGrad = ctx.createLinearGradient(0, 0, 512, 256);
  bgGrad.addColorStop(0, '#070b1a');
  bgGrad.addColorStop(0.5, '#130c28');
  bgGrad.addColorStop(1, '#071422');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, 512, 256);

  // Subtle horizontal tech grid
  ctx.fillStyle = 'rgba(34, 211, 238, 0.12)';
  for (let y = 16; y < 256; y += 16) {
    ctx.fillRect(0, y, 512, 1);
  }

  // Asymmetric cyber frame brackets & corner ticks
  ctx.fillStyle = '#22d3ee';
  ctx.fillRect(16, 16, 128, 6);
  ctx.fillRect(16, 16, 6, 72);
  ctx.fillRect(368, 234, 128, 6);
  ctx.fillRect(490, 168, 6, 72);

  ctx.fillStyle = '#ec4899';
  ctx.fillRect(340, 16, 156, 6);
  ctx.fillRect(16, 234, 156, 6);

  // Diagonal speed chevron stripes on right
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#ec4899' : '#22d3ee';
    ctx.beginPath();
    const ox = 365 + i * 26;
    ctx.moveTo(ox, 56);
    ctx.lineTo(ox + 16, 56);
    ctx.lineTo(ox - 6, 180);
    ctx.lineTo(ox - 22, 180);
    ctx.closePath();
    ctx.fill();
  }

  // Bold Tokyo Drift cyber typography & amber badge
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(36, 46, 122, 24);
  ctx.fillStyle = '#070b1a';
  ctx.font = 'bold 15px monospace';
  ctx.fillText('WANGAN // 05', 45, 63);

  ctx.fillStyle = '#e0f2fe';
  ctx.font = 'italic 900 44px sans-serif';
  ctx.fillText('NEO-TOKYO', 34, 126);

  ctx.fillStyle = '#ec4899';
  ctx.font = 'bold 24px monospace';
  ctx.fillText('NIGHT DRIFT GP', 36, 164);

  // Equalizer / speed bar blocks at bottom left
  const barColors = ['#22d3ee', '#22d3ee', '#38bdf8', '#f59e0b', '#ec4899', '#ec4899'];
  for (let i = 0; i < 12; i++) {
    ctx.fillStyle = barColors[i % barColors.length];
    ctx.fillRect(36 + i * 24, 188, 16, 10 + (i % 3) * 6);
  }

  // Scanline overlay across full LED panel
  ctx.fillStyle = 'rgba(4, 7, 16, 0.34)';
  for (let y = 0; y < 256; y += 4) {
    ctx.fillRect(0, y, 512, 2);
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = 4;

  const emissiveMap = new THREE.CanvasTexture(canvas);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.wrapS = THREE.ClampToEdgeWrapping;
  emissiveMap.wrapT = THREE.ClampToEdgeWrapping;
  emissiveMap.anisotropy = 4;

  return { map, emissiveMap };
}

function createTokyoSkylineBackdropTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 1024, 256);

  // Farther mist silhouettes first, closer darker silhouettes in front
  for (let layer = 0; layer < 2; layer++) {
    let x = 0;
    let idx = layer * 37;
    while (x < 1024) {
      const w = 18 + ((idx * 23) % 34);
      const h = layer === 0 ? 75 + ((idx * 41) % 130) : 52 + ((idx * 37) % 108);
      const topY = 256 - h;

      ctx.fillStyle = layer === 0 ? '#111432' : '#090c20';
      ctx.fillRect(x, topY, w + 1, h);

      // Stepped crown / spire on taller towers
      if (idx % 3 === 0) {
        ctx.fillRect(x + w * 0.2, topY - 12, w * 0.6, 12);
      }
      if (idx % 5 === 0) {
        ctx.fillRect(x + w * 0.48, topY - 26, 2, 16);
        ctx.fillStyle = '#ff3355';
        ctx.fillRect(x + w * 0.48, topY - 28, 2, 2);
      }

      // Tiny distant window lights scattered inside building silhouette
      const cols = Math.max(2, Math.floor((w - 6) / 5));
      for (let wy = topY + 8; wy < 228; wy += 6) {
        for (let c = 0; c < cols; c++) {
          const hash = ((idx * 53 + wy * 19 + c * 11) * 1103515245) >>> 0;
          if (hash % 7 === 0) {
            ctx.fillStyle =
              hash % 3 === 0 ? 'rgba(251, 191, 36, 0.65)' : 'rgba(125, 211, 252, 0.58)';
            ctx.fillRect(x + 3 + c * 5, wy, 2, 3);
          }
        }
      }

      x += w - 2;
      idx++;
    }
  }

  // Smooth horizon mist fade across bottom edge (seamless blend with fog #171636)
  const fogGrad = ctx.createLinearGradient(0, 175, 0, 256);
  fogGrad.addColorStop(0, 'rgba(23, 22, 54, 0.0)');
  fogGrad.addColorStop(1, 'rgba(23, 22, 54, 0.96)');
  ctx.fillStyle = fogGrad;
  ctx.fillRect(0, 175, 1024, 81);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(5, 1);
  tex.anisotropy = 4;
  return tex;
}

function createTokyoRoadTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Dark rain-slicked Tokyo expressway asphalt
  ctx.fillStyle = '#121622';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle wet aggregate sheen & tire lane darkening
  ctx.fillStyle = '#0c101b';
  ctx.fillRect(108, 0, 74, 512);
  ctx.fillRect(330, 0, 74, 512);

  for (let i = 0; i < 2400; i++) {
    const x = (i * 151) % 512;
    const y = (i * 293) % 512;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(148, 163, 184, 0.05)' : 'rgba(5, 8, 18, 0.28)';
    ctx.fillRect(x, y, 2, 10);
  }

  // Glowing cyan left & magenta right expressway edge stripes
  ctx.fillStyle = '#22d3ee';
  ctx.fillRect(10, 0, 10, 512);
  ctx.fillStyle = '#ec4899';
  ctx.fillRect(492, 0, 10, 512);

  // JDM crisp white outer shoulder lines
  ctx.fillStyle = 'rgba(248, 250, 252, 0.72)';
  ctx.fillRect(28, 0, 4, 512);
  ctx.fillRect(480, 0, 4, 512);

  // Amber & white expressway lane dashes down center
  ctx.fillStyle = '#fbbf24';
  ctx.fillRect(247, 28, 6, 196);
  ctx.fillRect(259, 28, 6, 196);
  ctx.fillRect(247, 284, 6, 196);
  ctx.fillRect(259, 284, 6, 196);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function createTokyoWetRoughnessTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Damp asphalt baseline roughness (~0.42 => ~107 / 255)
  ctx.fillStyle = 'rgb(108, 108, 108)';
  ctx.fillRect(0, 0, 512, 512);

  // Longitudinal tire-groove wet streaks (~0.16 => 40 / 255)
  ctx.fillStyle = 'rgba(34, 34, 34, 0.65)';
  ctx.fillRect(112, 0, 68, 512);
  ctx.fillRect(332, 0, 68, 512);

  // Glossy standing rain puddles (~0.08–0.14 => 20..36 / 255)
  for (let i = 0; i < 48; i++) {
    const px = 42 + ((i * 173) % 428);
    const py = (i * 197) % 512;
    const rx = 20 + ((i * 29) % 34);
    const ry = 28 + ((i * 41) % 48);
    const v = 20 + (i % 4) * 4;
    const grad = ctx.createRadialGradient(px, py, 2, px, py, Math.max(rx, ry));
    grad.addColorStop(0, `rgba(${v}, ${v}, ${v}, 0.94)`);
    grad.addColorStop(0.6, `rgba(${v + 12}, ${v + 12}, ${v + 12}, 0.72)`);
    grad.addColorStop(1, 'rgba(108, 108, 108, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(px, py, rx, ry, 0.2 * (i % 3 - 1), 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function createBoostPadShaderMaterial(theme: TrackId): THREE.ShaderMaterial {
  const isOrbital = theme === 'orbital_tube';
  const isCanyon = theme === 'canyon_mirage';
  const isTemple = theme === 'temple_canopy';
  const isTokyo = theme === 'neo_tokyo_drift';
  const baseBg = isOrbital
    ? new THREE.Color(0.03, 0.1, 0.2)
    : isCanyon
      ? new THREE.Color(0x281406)
      : isTemple
        ? new THREE.Color(0x062419)
        : isTokyo
          ? new THREE.Color(0x1b0724)
          : new THREE.Color(0x111c16);
  const chevStart = isOrbital
    ? new THREE.Color(1.0, 0.84, 0.15)
    : isCanyon
      ? new THREE.Color(0xf59e0b)
      : isTemple
        ? new THREE.Color(0x10b981)
        : isTokyo
          ? new THREE.Color(0xec4899)
          : new THREE.Color(0x22c55e);
  const chevCore = isOrbital
    ? new THREE.Color(0.0, 0.95, 1.0)
    : isCanyon
      ? new THREE.Color(0xfef08a)
      : isTemple
        ? new THREE.Color(0xfde047)
        : isTokyo
          ? new THREE.Color(0x22d3ee)
          : new THREE.Color(0x86efac);
  const borderCol = isOrbital
    ? new THREE.Color(0.0, 0.95, 1.0)
    : isCanyon
      ? new THREE.Color(0xfbbf24)
      : isTemple
        ? new THREE.Color(0x34d399)
        : isTokyo
          ? new THREE.Color(0x22d3ee)
          : new THREE.Color(0x22c55e);

  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uBaseBg: { value: baseBg },
      uChevStart: { value: chevStart },
      uChevCore: { value: chevCore },
      uBorderCol: { value: borderCol },
      uChevGain: { value: isOrbital || isTokyo ? 1.24 : isCanyon || isTemple ? 1.18 : 0.96 },
      uBorderGain: { value: isOrbital || isTokyo ? 1.08 : isCanyon || isTemple ? 0.95 : 0.55 },
      uBorderMix: { value: isOrbital || isTokyo ? 0.9 : isCanyon || isTemple ? 0.85 : 0.65 },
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
      uniform vec3 uBaseBg;
      uniform vec3 uChevStart;
      uniform vec3 uChevCore;
      uniform vec3 uBorderCol;
      uniform float uChevGain;
      uniform float uBorderGain;
      uniform float uBorderMix;
      varying vec2 vUv;
      void main() {
        float edgeX = smoothstep(0.42, 0.48, abs(vUv.x - 0.5));
        float edgeY = smoothstep(0.44, 0.49, abs(vUv.y - 0.5));
        float border = max(edgeX, edgeY);

        // Scrolling forward chevrons pointing & sweeping toward +vUv.y (forward +t)
        float dx = abs(vUv.x - 0.5) * 2.0;
        float chevCoord = vUv.y * 2.6 - uTime * 2.4 + dx * 0.95;
        float chevBand = fract(chevCoord);
        float chev = smoothstep(0.18, 0.28, chevBand) * (1.0 - smoothstep(0.62, 0.74, chevBand));
        chev *= smoothstep(0.94, 0.74, dx);

        float pulse = 0.82 + 0.18 * sin(uTime * 8.0 + vUv.y * 6.2831);
        vec3 chevCol = mix(uChevStart, uChevCore, smoothstep(0.22, 0.68, chevBand));

        vec3 col = uBaseBg;
        col = mix(col, chevCol * (uChevGain * pulse), chev);
        col = mix(col, uBorderCol * uBorderGain, border * uBorderMix);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createEnergyPadShaderMaterial(theme: TrackId): THREE.ShaderMaterial {
  const isCanyon = theme === 'canyon_mirage';
  const isTemple = theme === 'temple_canopy';
  const isTokyo = theme === 'neo_tokyo_drift';
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uBaseBg: {
        value: isCanyon
          ? new THREE.Color(0x061b26)
          : isTemple
            ? new THREE.Color(0x160929)
            : isTokyo
              ? new THREE.Color(0x1c1104)
              : new THREE.Color(0.09, 0.03, 0.2),
      },
      uRingCol: {
        value: isCanyon
          ? new THREE.Color(0x06b6d4)
          : isTemple
            ? new THREE.Color(0xa855f7)
            : isTokyo
              ? new THREE.Color(0xf59e0b)
              : new THREE.Color(0.68, 0.34, 0.98),
      },
      uCoreCol: {
        value: isCanyon
          ? new THREE.Color(0xc084fc)
          : isTemple
            ? new THREE.Color(0x22d3ee)
            : isTokyo
              ? new THREE.Color(0xfef08a)
              : new THREE.Color(0.88, 0.52, 1.0),
      },
      uAccentCol: {
        value: isCanyon
          ? new THREE.Color(0xa855f7)
          : isTemple
            ? new THREE.Color(0x38bdf8)
            : isTokyo
              ? new THREE.Color(0x22d3ee)
              : new THREE.Color(0.2, 0.9, 0.65),
      },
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
      uniform vec3 uBaseBg;
      uniform vec3 uRingCol;
      uniform vec3 uCoreCol;
      uniform vec3 uAccentCol;
      varying vec2 vUv;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float ang = atan(p.y, p.x);

        float edgeX = smoothstep(0.84, 0.96, abs(p.x));
        float edgeY = smoothstep(0.88, 0.98, abs(p.y));
        float border = max(edgeX, edgeY);

        float ringPhase = fract(r * 2.8 - uTime * 1.15);
        float ring = smoothstep(0.18, 0.34, ringPhase) * (1.0 - smoothstep(0.55, 0.75, ringPhase));
        float sweep = 0.5 + 0.5 * sin(ang * 4.0 + uTime * 3.8 + r * 4.0);
        float core = smoothstep(0.32, 0.08, r);

        vec3 energyCol = mix(uRingCol, uAccentCol, sweep * 0.36);
        vec3 col = uBaseBg;
        col = mix(col, energyCol * 1.18, ring * smoothstep(0.95, 0.7, r));
        col += uCoreCol * core * (0.65 + 0.25 * sin(uTime * 6.0));
        col = mix(col, uRingCol * 1.1, border * 0.9);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createFloodedCourtyardWaterShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      void main() {
        // Feathered organic puddle transition over first & last 14% of flooded courtyard
        float edgeWave = sin(vUv.x * 14.0 + vWorldPos.z * 0.22) * 0.038 + cos(vUv.x * 9.0 - vWorldPos.x * 0.18) * 0.025;
        float endFeather = smoothstep(0.0, 0.14, vUv.y + edgeWave) * (1.0 - smoothstep(0.86, 1.0, vUv.y + edgeWave));

        // Gentle clear tropical water ripples with subtle directional cross-current
        float warp = sin(vWorldPos.z * 0.32 + uTime * 1.5) * 0.07 + cos(vWorldPos.x * 0.25 - uTime * 1.2) * 0.05;
        float waveA = sin((vUv.x * 16.0 - uTime * 2.8) + warp * 5.0 + sin(vWorldPos.x * 0.32));
        float waveB = cos((vUv.y * 12.0 + uTime * 1.9) - vWorldPos.z * 0.35 + warp * 4.0);
        float ripple = 0.5 + 0.5 * (waveA * 0.55 + waveB * 0.45);

        // Delicate thin sunlit caustic shimmer (no frosted opaque white)
        float c1 = sin(vWorldPos.x * 1.25 - uTime * 1.9 + warp * 5.0);
        float c2 = cos(vWorldPos.z * 1.35 + uTime * 1.65 - warp * 4.0);
        float caustic = pow(clamp(0.5 + 0.5 * (c1 * c2), 0.0, 1.0), 5.2);
        float glint = pow(clamp(0.5 + 0.5 * sin(vWorldPos.x * 2.4 + uTime * 3.1) * cos(vWorldPos.z * 2.1 - uTime * 2.5), 0.0, 1.0), 22.0);

        // Subtle thin wet shoreline highlight along curbs (no thick white slush band)
        float edgePulse = 0.014 * sin(vUv.y * 64.0 + uTime * 3.0);
        float curbEdge = clamp(
          (1.0 - smoothstep(0.0, 0.045 + edgePulse, vUv.x)) +
          (1.0 - smoothstep(0.0, 0.045 - edgePulse, 1.0 - vUv.x)),
          0.0,
          1.0
        );

        // Grazing Fresnel reflection catching bright tropical sunlit mist sky
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 N = normalize(vWorldNormal);
        float fresnel = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.8);

        vec3 wetDarkStone = vec3(0.03, 0.19, 0.18);
        vec3 tropicalAqua = vec3(0.11, 0.65, 0.59);
        vec3 skySheen = mix(vec3(0.42, 0.88, 0.78), vec3(0.84, 0.96, 0.90), fresnel * 0.65);

        vec3 col = mix(wetDarkStone, tropicalAqua, ripple * 0.52);
        col = mix(col, skySheen, clamp(fresnel * 0.85, 0.0, 0.88));
        col += vec3(0.78, 1.0, 0.96) * caustic * 0.28;
        col += vec3(0.92, 1.0, 0.96) * glint * 0.68;
        col = mix(col, vec3(0.68, 0.95, 0.90), curbEdge * 0.34);

        // Crystal-clear top-down alpha (~0.22-0.36) so submerged stone pavers read sharply
        float topDownAlpha = 0.22 + ripple * 0.08 + curbEdge * 0.10;
        float alpha = clamp((topDownAlpha + fresnel * 0.34) * endFeather, 0.0, 0.72);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function createJungleGorgePoolShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float w1 = sin(vWorldPos.x * 0.38 + uTime * 1.8) * cos(vWorldPos.z * 0.36 - uTime * 1.4);
        float w2 = sin((vWorldPos.x + vWorldPos.z) * 0.52 - uTime * 2.1);
        float ripple = 0.5 + 0.5 * (w1 * 0.6 + w2 * 0.4);

        vec3 V = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - clamp(V.y, 0.0, 1.0), 3.0);
        float glint = pow(smoothstep(0.62, 0.98, ripple), 3.2);

        vec3 deepCenter = vec3(0.020, 0.220, 0.192);  // #053831
        vec3 midJade = vec3(0.059, 0.463, 0.431);     // #0f766e
        vec3 shoreFoam = vec3(0.369, 0.918, 0.831);   // #5eead4

        vec3 col = mix(deepCenter, midJade, smoothstep(0.15, 0.78, r) * 0.75 + ripple * 0.22);
        col = mix(col, vec3(0.35, 0.78, 0.68), fresnel * 0.45);
        col += vec3(0.95, 0.94, 0.76) * glint * 0.40;
        float shoreBand = smoothstep(0.76, 0.97, r + sin(atan(p.y, p.x) * 8.0 + uTime) * 0.03);
        col = mix(col, shoreFoam, shoreBand * 0.52);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createWaterfallSplashRingShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float ang = atan(p.y, p.x);

        float ring1 = fract(r * 2.2 - uTime * 1.15);
        float band1 = smoothstep(0.12, 0.30, ring1) * (1.0 - smoothstep(0.45, 0.72, ring1));
        float churn = 0.55 + 0.45 * sin(ang * 7.0 + uTime * 5.0 + r * 6.0);
        float coreFoam = smoothstep(0.45, 0.05, r);
        float outerFade = 1.0 - smoothstep(0.55, 0.98, r);

        vec3 foam = mix(vec3(0.37, 0.92, 0.85), vec3(0.94, 1.0, 0.99), clamp(coreFoam + band1 * 0.65, 0.0, 1.0));
        float alpha = clamp((coreFoam * 0.75 + band1 * churn * 0.68) * outerFade, 0.0, 0.88);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(foam, alpha);
      }
    `,
  });
}

function createBrazierFlameShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 p = position;
        float sway = sin(uTime * 11.0 + vUv.y * 5.0) * 0.14 * vUv.y;
        p.x += sway;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        float flicker = 0.78 + 0.22 * sin(uTime * 18.0 + vUv.y * 8.0);
        float dx = abs(vUv.x - 0.5) * 2.0;
        float taper = mix(0.9, 0.15, vUv.y);
        float shape = (1.0 - smoothstep(taper * 0.35, taper, dx)) * smoothstep(0.0, 0.15, vUv.y) * (1.0 - smoothstep(0.68, 1.0, vUv.y));
        vec3 outerOrange = vec3(1.0, 0.38, 0.04);
        vec3 innerGold = vec3(1.0, 0.92, 0.45);
        vec3 col = mix(outerOrange, innerGold, smoothstep(0.5, 0.0, dx) * (1.0 - vUv.y * 0.5)) * (1.35 * flicker);
        gl_FragColor = vec4(col, shape * 0.92);
      }
    `,
  });
}

function createOasisWaterShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float w1 = sin(vWorldPos.x * 0.45 + uTime * 2.2) * cos(vWorldPos.z * 0.42 - uTime * 1.7);
        float w2 = sin(r * 16.0 - uTime * 2.8);
        float ripple = 0.5 + 0.5 * (w1 * 0.65 + w2 * 0.35);
        float glint = pow(smoothstep(0.55, 0.98, ripple), 3.0);

        vec3 deepTurq = vec3(0.03, 0.44, 0.54);
        vec3 brightAqua = vec3(0.11, 0.80, 0.84);
        vec3 shoreFoam = vec3(0.68, 0.96, 0.94);

        vec3 col = mix(deepTurq, brightAqua, smoothstep(0.2, 0.9, r) * 0.55 + ripple * 0.35);
        col += vec3(1.0, 0.95, 0.80) * glint * 0.55;
        float shore = smoothstep(0.84, 0.99, r);
        col = mix(col, shoreFoam, shore * 0.55);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createJungleWaterfallShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
    },
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        float edgeFeatherX = smoothstep(0.0, 0.22, vUv.x) * (1.0 - smoothstep(0.78, 1.0, vUv.x));
        float topFeather = smoothstep(1.0, 0.92, vUv.y);
        float flowSlow = fract(vUv.y * 3.2 + uTime * 1.45 + sin(vUv.x * 11.0) * 0.25);
        float flowFast = fract(vUv.y * 6.0 + uTime * 2.75 + vUv.x * 1.8);
        float streak1 = smoothstep(0.28, 0.82, 1.0 - abs(flowSlow - 0.5) * 2.0);
        float streak2 = smoothstep(0.42, 0.94, 1.0 - abs(flowFast - 0.5) * 2.0);
        float sideFade = 0.65 + 0.35 * sin(vUv.x * 18.0 + uTime * 2.0);
        float crestLip = smoothstep(0.76, 0.91, vUv.y) * (1.0 - smoothstep(0.92, 1.0, vUv.y));
        float splashBase = pow(1.0 - clamp(vUv.y, 0.0, 1.0), 2.2);

        vec3 waterBody = mix(vec3(0.059, 0.463, 0.431), vec3(0.176, 0.831, 0.749), streak1 * 0.65);
        vec3 foamWhite = vec3(0.925, 0.996, 1.0);
        float foamMix = clamp(streak2 * 0.55 * sideFade + crestLip * 0.85 + splashBase * 0.85, 0.0, 1.0);
        vec3 col = mix(waterBody, foamWhite, foamMix);
        float alpha = clamp((0.52 + streak1 * 0.22 + foamMix * 0.32) * edgeFeatherX * (0.25 + 0.75 * topFeather), 0.0, 0.92);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function createGasGiantShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.6, 0.5, 0.6).normalize() },
    },
    vertexShader: `
      varying vec3 vLocalPos;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vLocalPos = normalize(position);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uSunDir;
      varying vec3 vLocalPos;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float lat = vLocalPos.y;
        float lon = atan(vLocalPos.z, vLocalPos.x);

        float swirl = sin(lon * 4.0 + lat * 9.0 + uTime * 0.14) * 0.08
                    + cos(lon * 7.0 - lat * 14.0 - uTime * 0.09) * 0.04;
        float band = lat * 10.0 + swirl * 6.0;
        float b1 = 0.5 + 0.5 * sin(band);
        float b2 = 0.5 + 0.5 * cos(band * 2.1 + 1.2);

        vec3 deepIndigo = vec3(0.16, 0.14, 0.45);
        vec3 royalViolet = vec3(0.45, 0.28, 0.82);
        vec3 warmAmber = vec3(0.92, 0.55, 0.25);
        vec3 cloudCream = vec3(0.88, 0.84, 0.98);

        vec3 albedo = mix(deepIndigo, royalViolet, b1);
        albedo = mix(albedo, warmAmber, smoothstep(0.65, 0.95, b2) * 0.6);
        albedo = mix(albedo, cloudCream, smoothstep(0.82, 0.99, b1 * b2) * 0.45);

        float ndotl = dot(N, normalize(uSunDir));
        float lit = smoothstep(-0.18, 0.45, ndotl);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

        vec3 col = albedo * (0.14 + 0.92 * lit) + vec3(0.28, 0.78, 1.0) * fresnel * (0.35 + 0.55 * lit);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createGasRingShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec3 vLocalPos;
      void main() {
        float r = length(vLocalPos.xz);
        float t = clamp((r - 46.0) / 24.0, 0.0, 1.0);
        float gap = smoothstep(0.42, 0.46, abs(t - 0.56));
        float ripples = 0.55 + 0.45 * sin(t * 42.0 + sin(uTime * 0.3) * 0.5);
        float edgeFade = smoothstep(0.0, 0.12, t) * (1.0 - smoothstep(0.86, 1.0, t));

        vec3 cCyan = vec3(0.40, 0.91, 0.98);
        vec3 cGold = vec3(0.98, 0.88, 0.55);
        vec3 cViolet = vec3(0.72, 0.48, 0.98);
        vec3 col = mix(cCyan, cGold, smoothstep(0.2, 0.65, t));
        col = mix(col, cViolet, smoothstep(0.65, 0.95, t));

        float alpha = edgeFade * gap * (0.28 + 0.42 * ripples);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function createIceMoonShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.6, 0.5, 0.6).normalize() },
    },
    vertexShader: `
      varying vec3 vLocalDir;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vLocalDir = normalize(position);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      varying vec3 vLocalDir;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      float crater(vec3 p, vec3 center, float rad) {
        float d = length(p - center) / rad;
        float bowl = smoothstep(1.0, 0.2, d) * 0.45;
        float rim = smoothstep(0.22, 0.0, abs(d - 0.88)) * 0.55;
        return rim - bowl;
      }

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        float c = 0.0;
        c += crater(vLocalDir, normalize(vec3(0.5, 0.4, 0.6)), 0.36);
        c += crater(vLocalDir, normalize(vec3(-0.6, 0.2, 0.5)), 0.28);
        c += crater(vLocalDir, normalize(vec3(0.2, -0.6, 0.4)), 0.32);
        c += crater(vLocalDir, normalize(vec3(-0.3, 0.6, -0.5)), 0.40);
        c += crater(vLocalDir, normalize(vec3(0.7, -0.2, -0.4)), 0.24);

        float frost = smoothstep(0.58, 0.92, abs(vLocalDir.y));
        vec3 iceBase = vec3(0.08, 0.58, 0.74);
        vec3 iceBright = vec3(0.68, 0.95, 1.0);
        vec3 craterDark = vec3(0.04, 0.24, 0.38);

        vec3 albedo = mix(iceBase, iceBright, clamp(frost * 0.7 + max(c, 0.0) * 0.9, 0.0, 1.0));
        albedo = mix(albedo, craterDark, clamp(-c, 0.0, 1.0));

        float ndotl = dot(N, normalize(uSunDir));
        float lit = smoothstep(-0.15, 0.4, ndotl);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);

        vec3 col = albedo * (0.12 + 0.96 * lit) + vec3(0.35, 0.95, 1.0) * fresnel * (0.28 + 0.52 * lit);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createDwarfPlanetShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.6, 0.5, 0.6).normalize() },
    },
    vertexShader: `
      varying vec3 vLocalDir;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vLocalDir = normalize(position);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      varying vec3 vLocalDir;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        float vein = sin(vLocalDir.x * 11.0 + vLocalDir.y * 8.0) * cos(vLocalDir.z * 10.0);
        float lava = smoothstep(0.68, 0.92, vein);
        vec3 rockCol = vec3(0.42, 0.18, 0.09);
        vec3 rustCol = vec3(0.95, 0.45, 0.12);
        vec3 lavaCol = vec3(1.0, 0.72, 0.20);

        float ndotl = dot(N, normalize(uSunDir));
        float lit = smoothstep(-0.15, 0.45, ndotl);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

        vec3 albedo = mix(rockCol, rustCol, 0.5 + 0.5 * vLocalDir.y);
        vec3 col = albedo * (0.14 + 0.9 * lit) + lavaCol * lava * 0.75 + vec3(1.0, 0.5, 0.15) * fresnel * 0.35;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function buildSplitRoadRibbonGeometry(
  samples: readonly TrackSample[],
  totalLength: number,
  centerGapHalfW: number,
): THREE.BufferGeometry {
  const ringCount = samples.length;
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
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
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
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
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
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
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

interface CurbTerrainPalette {
  readonly curbA: readonly [number, number, number];
  readonly curbB: readonly [number, number, number];
  readonly shoulder: readonly [number, number, number];
  readonly barrierA: readonly [number, number, number];
  readonly barrierB: readonly [number, number, number];
  readonly shoulderExtra: number;
  readonly skirtBottomY: number;
  readonly maxSkirtDrop?: number;
}

const SUNSET_CURB_PALETTE: CurbTerrainPalette = {
  curbA: [0.88, 0.14, 0.14],
  curbB: [0.96, 0.96, 0.96],
  shoulder: [0.27, 0.56, 0.24],
  barrierA: [0.86, 0.22, 0.22],
  barrierB: [0.92, 0.93, 0.95],
  shoulderExtra: SHOULDER_EXTRA,
  skirtBottomY: SKIRT_BOTTOM_Y,
};

const CANYON_CURB_PALETTE: CurbTerrainPalette = {
  curbA: [0.85, 0.34, 0.18],
  curbB: [0.96, 0.87, 0.72],
  shoulder: [0.78, 0.48, 0.26],
  barrierA: [0.46, 0.29, 0.17],
  barrierB: [0.86, 0.52, 0.12],
  shoulderExtra: 1.65,
  skirtBottomY: -5.5,
};

const TEMPLE_CURB_PALETTE: CurbTerrainPalette = {
  curbA: [0.14, 0.56, 0.34],
  curbB: [0.84, 0.73, 0.42],
  shoulder: [0.24, 0.38, 0.2],
  barrierA: [0.29, 0.33, 0.3],
  barrierB: [0.44, 0.52, 0.36],
  shoulderExtra: 1.45,
  skirtBottomY: -3.8,
  maxSkirtDrop: 2.35,
};

const TOKYO_CURB_PALETTE: CurbTerrainPalette = {
  curbA: [0.06, 0.74, 0.9],
  curbB: [0.92, 0.28, 0.6],
  shoulder: [0.07, 0.09, 0.15],
  barrierA: [0.1, 0.14, 0.22],
  barrierB: [0.15, 0.19, 0.29],
  shoulderExtra: 0.65,
  skirtBottomY: -1.8,
  maxSkirtDrop: 1.85,
};

function buildTokyoNeonTrimRailsGeometry(samples: readonly TrackSample[]): THREE.BufferGeometry {
  const n = samples.length;
  const positions: number[] = [];
  const colors: number[] = [];
  const railHalfH = 0.085;
  const railHalfW = 0.07;

  const pushStrip = (
    a0: Vec3,
    b0: Vec3,
    a1: Vec3,
    b1: Vec3,
    r: number,
    g: number,
    b: number,
  ) => {
    positions.push(a0.x, a0.y, a0.z, b0.x, b0.y, b0.z, a1.x, a1.y, a1.z);
    positions.push(b0.x, b0.y, b0.z, b1.x, b1.y, b1.z, a1.x, a1.y, a1.z);
    for (let k = 0; k < 6; k++) colors.push(r, g, b);
  };

  for (let i = 0; i < n; i++) {
    const s0 = samples[i];
    const s1 = samples[(i + 1) % n];

    const lOff0 = s0.roadWidth * 0.5 + CURB_WIDTH + TOKYO_CURB_PALETTE.shoulderExtra - railHalfW;
    const lOff1 = s1.roadWidth * 0.5 + CURB_WIDTH + TOKYO_CURB_PALETTE.shoulderExtra - railHalfW;
    const rOff0 = lOff0;
    const rOff1 = lOff1;

    // Left outer rail: electric cyan
    const lTop0 = addVec3(subOffset(s0.position, s0.right, lOff0), scaleVec3(s0.up, BARRIER_HEIGHT + 0.04));
    const lBot0 = addVec3(subOffset(s0.position, s0.right, lOff0), scaleVec3(s0.up, BARRIER_HEIGHT - railHalfH * 2));
    const lTop1 = addVec3(subOffset(s1.position, s1.right, lOff1), scaleVec3(s1.up, BARRIER_HEIGHT + 0.04));
    const lBot1 = addVec3(subOffset(s1.position, s1.right, lOff1), scaleVec3(s1.up, BARRIER_HEIGHT - railHalfH * 2));
    pushStrip(lTop0, lBot0, lTop1, lBot1, 0.14, 0.88, 0.98);

    // Right inner rail: hot magenta
    const rTop0 = addVec3(addVec3(s0.position, scaleVec3(s0.right, rOff0)), scaleVec3(s0.up, BARRIER_HEIGHT + 0.04));
    const rBot0 = addVec3(addVec3(s0.position, scaleVec3(s0.right, rOff0)), scaleVec3(s0.up, BARRIER_HEIGHT - railHalfH * 2));
    const rTop1 = addVec3(addVec3(s1.position, scaleVec3(s1.right, rOff1)), scaleVec3(s1.up, BARRIER_HEIGHT + 0.04));
    const rBot1 = addVec3(addVec3(s1.position, scaleVec3(s1.right, rOff1)), scaleVec3(s1.up, BARRIER_HEIGHT - railHalfH * 2));
    pushStrip(rBot0, rTop0, rBot1, rTop1, 0.96, 0.3, 0.64);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geo;
}

function createTokyoRainInstancedMesh(): {
  mesh: THREE.InstancedMesh;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
} {
  const dropCount = 420;
  const geo = new THREE.PlaneGeometry(0.036, 1.38);
  const seeds = new Float32Array(dropCount * 4);
  for (let i = 0; i < dropCount; i++) {
    seeds[i * 4 + 0] = ((i * 0.61803398875) % 1);
    seeds[i * 4 + 1] = ((i * 0.38196601125 + 0.17) % 1);
    seeds[i * 4 + 2] = ((i * 0.75487766625 + 0.31) % 1);
    seeds[i * 4 + 3] = (i % 7) / 6;
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3(0, 8, 20) },
    },
    vertexShader: `
      attribute vec4 aSeed;
      uniform float uTime;
      uniform vec3 uCamPos;
      varying vec2 vUv;
      varying float vFade;

      void main() {
        vUv = uv;
        vec3 boxSize = vec3(62.0, 26.0, 62.0);
        vec3 halfBox = boxSize * 0.5;
        float fallSpeed = 24.0 + aSeed.w * 11.0;

        vec3 raw = vec3(
          aSeed.x * boxSize.x + uTime * 3.1,
          aSeed.y * boxSize.y - uTime * fallSpeed,
          aSeed.z * boxSize.z
        );
        vec3 center = mod(raw - uCamPos + halfBox, boxSize) - halfBox + uCamPos;

        vec2 horiz = vec2(cameraPosition.z - center.z, -(cameraPosition.x - center.x));
        float hLen = length(horiz);
        vec3 rightDir = hLen > 0.001 ? vec3(horiz.x / hLen, 0.0, horiz.y / hLen) : vec3(1.0, 0.0, 0.0);
        vec3 streakDir = normalize(vec3(-0.125, 1.0, -0.04));

        vec3 worldPos = center + rightDir * position.x + streakDir * position.y;
        float dy = abs(center.y - uCamPos.y) / halfBox.y;
        vFade = 1.0 - smoothstep(0.62, 1.0, dy);

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      varying float vFade;

      void main() {
        float xMask = 1.0 - smoothstep(0.18, 0.5, abs(vUv.x - 0.5));
        float yMask = smoothstep(0.0, 0.25, vUv.y) * (1.0 - smoothstep(0.72, 1.0, vUv.y));
        float alpha = xMask * yMask * vFade * 0.42;
        if (alpha < 0.01) discard;
        vec3 col = mix(vec3(0.45, 0.85, 1.0), vec3(0.95, 0.65, 0.98), vUv.y * 0.35);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, dropCount);
  mesh.name = 'tokyo-gpu-rain';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  const ident = new THREE.Matrix4();
  for (let i = 0; i < dropCount; i++) {
    mesh.setMatrixAt(i, ident);
  }
  mesh.instanceMatrix.needsUpdate = true;

  return { mesh, geometry: geo, material: mat };
}

function buildLandCurbsAndSkirtGeometry(
  samples: readonly TrackSample[],
  palette: CurbTerrainPalette,
): {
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

    const isA = i % 2 === 0;
    const [r, g, b] = isA ? palette.curbA : palette.curbB;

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

    const [sr, sg, sb] = palette.shoulder;
    const lShOuter0 = subOffset(s0.position, s0.right, hw0 + CURB_WIDTH + palette.shoulderExtra);
    const lShOuter1 = subOffset(s1.position, s1.right, hw1 + CURB_WIDTH + palette.shoulderExtra);
    pushQuad(shoulderPositions, shoulderColors, lShOuter0, lOuter0, lShOuter1, lOuter1, sr, sg, sb);

    const rShOuter0 = addVec3(s0.position, scaleVec3(s0.right, hw0 + CURB_WIDTH + palette.shoulderExtra));
    const rShOuter1 = addVec3(s1.position, scaleVec3(s1.right, hw1 + CURB_WIDTH + palette.shoulderExtra));
    pushQuad(shoulderPositions, shoulderColors, rOuter0, rShOuter0, rOuter1, rShOuter1, sr, sg, sb);

    const isAlt = i % 4 < 2;
    const [br, bg, bb] = isAlt ? palette.barrierA : palette.barrierB;

    const lWallTop0 = addVec3(lShOuter0, scaleVec3(s0.up, BARRIER_HEIGHT));
    const lWallTop1 = addVec3(lShOuter1, scaleVec3(s1.up, BARRIER_HEIGHT));
    pushQuad(barrierPositions, barrierColors, lWallTop0, lShOuter0, lWallTop1, lShOuter1, br, bg, bb);

    const rWallTop0 = addVec3(rShOuter0, scaleVec3(s0.up, BARRIER_HEIGHT));
    const rWallTop1 = addVec3(rShOuter1, scaleVec3(s1.up, BARRIER_HEIGHT));
    pushQuad(barrierPositions, barrierColors, rShOuter0, rWallTop0, rShOuter1, rWallTop1, br, bg, bb);

    const baseY0 =
      palette.maxSkirtDrop !== undefined
        ? Math.max(palette.skirtBottomY, s0.position.y - palette.maxSkirtDrop)
        : palette.skirtBottomY;
    const baseY1 =
      palette.maxSkirtDrop !== undefined
        ? Math.max(palette.skirtBottomY, s1.position.y - palette.maxSkirtDrop)
        : palette.skirtBottomY;

    const lBase0: Vec3 = { x: lShOuter0.x, y: baseY0, z: lShOuter0.z };
    const lBase1: Vec3 = { x: lShOuter1.x, y: baseY1, z: lShOuter1.z };
    skirtPositions.push(
      lBase0.x, lBase0.y, lBase0.z,
      lBase1.x, lBase1.y, lBase1.z,
      lWallTop0.x, lWallTop0.y, lWallTop0.z,
      lBase1.x, lBase1.y, lBase1.z,
      lWallTop0.x, lWallTop0.y, lWallTop0.z,
      lWallTop1.x, lWallTop1.y, lWallTop1.z,
    );

    const rBase0: Vec3 = { x: rShOuter0.x, y: baseY0, z: rShOuter0.z };
    const rBase1: Vec3 = { x: rShOuter1.x, y: baseY1, z: rShOuter1.z };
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

function sampleDesertTerrainHeight(
  track: TrackData,
  x: number,
  z: number,
  oasisX: number,
  oasisZ: number,
  oasisRadius: number,
): number {
  const wave =
    Math.sin(x * 0.022) * Math.cos(z * 0.019) * 4.2 +
    Math.sin((x + z) * 0.013) * 2.4;

  // Sunken oasis basin
  const dOasis = Math.hypot(x - oasisX, z - oasisZ);
  let oasisCarve = 0;
  if (dOasis < oasisRadius + 10) {
    const t = Math.max(0, Math.min(1, 1 - (dOasis - oasisRadius * 0.6) / (oasisRadius * 0.4 + 10)));
    oasisCarve = t * t * 3.8;
  }

  // Keep terrain strictly below road surface near the track corridor (zero Z-fighting or road clipping)
  const q = queryClosestTrackPoint(track, { x, y: 0, z });
  const clearRadius = q.roadWidth * 0.5 + 8.5;
  const blendRadius = clearRadius + 18.0;
  const dist = q.distanceFromCenter;
  const rawY = Math.max(-3.6, wave - oasisCarve);
  const trackSafeFloor = q.point.y - 0.65;

  if (dist <= clearRadius) {
    return Math.min(trackSafeFloor, -0.35);
  }
  if (dist < blendRadius) {
    const blend = (dist - clearRadius) / (blendRadius - clearRadius);
    const smooth = blend * blend * (3 - 2 * blend);
    const floor = Math.min(trackSafeFloor, -0.35);
    return floor + (Math.min(rawY, trackSafeFloor + smooth * 14) - floor) * smooth;
  }
  return rawY;
}

function sampleJungleTerrainHeight(
  track: TrackData,
  x: number,
  z: number,
  zigX: number,
  zigZ: number,
): number {
  const wave =
    Math.sin(x * 0.02 + 0.5) * Math.cos(z * 0.018 - 0.3) * 3.8 +
    Math.sin((x - z) * 0.015) * 1.9;

  // Keep central Ziggurat courtyard floor level and sunken Flooded Courtyard basin around y = -0.35
  const dZig = Math.hypot(x - zigX, z - zigZ);
  let courtyardFlatten = 0;
  if (dZig < 56) {
    courtyardFlatten = Math.max(0, Math.min(1, 1 - (dZig - 28) / 28));
  }

  const q = queryClosestTrackPoint(track, { x, y: 0, z });
  const clearRadius = q.roadWidth * 0.5 + 8.5;
  const blendRadius = clearRadius + 18.0;
  const dist = q.distanceFromCenter;
  const rawY = Math.max(-2.8, wave * (1 - courtyardFlatten * 0.85) - courtyardFlatten * 1.1);
  const trackSafeFloor = q.point.y - 0.8;

  if (dist <= clearRadius) {
    // Low corridor floor beneath elevated viaduct showcases jungle canopy underneath
    return Math.min(trackSafeFloor, q.point.y > 6.5 ? -1.4 : -0.35);
  }
  if (dist < blendRadius) {
    const blend = (dist - clearRadius) / (blendRadius - clearRadius);
    const smooth = blend * blend * (3 - 2 * blend);
    const floor = Math.min(trackSafeFloor, q.point.y > 6.5 ? -1.4 : -0.35);
    return floor + (Math.min(rawY, trackSafeFloor + smooth * 12) - floor) * smooth;
  }
  return rawY;
}

function buildJungleValleyTerrainGeometry(
  track: TrackData,
  zigX: number,
  zigZ: number,
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(920, 920, 80, 80);
  geo.rotateX(-Math.PI / 2);
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    posAttr.setY(i, sampleJungleTerrainHeight(track, vx, vz, zigX, zigZ));
  }
  posAttr.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function buildFloodedRoadWaterGeometry(
  samples: readonly TrackSample[],
  tStart: number,
  tEnd: number,
): THREE.BufferGeometry {
  const n = samples.length;
  const iStart = Math.max(0, Math.floor(tStart * n));
  const iEnd = Math.min(n - 1, Math.ceil(tEnd * n));
  const count = Math.max(2, iEnd - iStart + 1);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let idx = 0; idx < count; idx++) {
    const s = samples[iStart + idx];
    const frac = idx / Math.max(1, count - 1);
    const halfW = s.roadWidth * 0.5;
    const center = addVec3(s.position, scaleVec3(s.up, 0.035));
    const left = subOffset(center, s.right, halfW);
    const right = addVec3(center, scaleVec3(s.right, halfW));

    positions.push(left.x, left.y, left.z, right.x, right.y, right.z);
    normals.push(s.up.x, s.up.y, s.up.z, s.up.x, s.up.y, s.up.z);
    uvs.push(0, frac, 1, frac);

    if (idx < count - 1) {
      const a = idx * 2;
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
  return geo;
}

function buildSculptedMossyCliffGeometry(): THREE.BufferGeometry {
  // Multi-tiered faceted limestone cliff outcrop with jagged crags (zero pitch-black smooth boxes)
  const geo = new THREE.CylinderGeometry(7.2, 13.8, 22.0, 11, 5, false);
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const uvAttr = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const ang = Math.atan2(z, x);
    const rXZ = Math.hypot(x, z);
    if (rXZ > 0.5) {
      const hNorm = (y + 11.0) / 22.0;
      const shelfStep = Math.floor(hNorm * 3.4) * 0.12;
      const crag =
        1.0 +
        Math.sin(ang * 3.0 + hNorm * 4.5) * 0.16 +
        Math.cos(ang * 5.0 - hNorm * 2.8) * 0.11 -
        shelfStep;
      posAttr.setXYZ(i, x * crag, y + Math.sin(ang * 4.0) * 0.45 * (1 - hNorm), z * crag);
      uvAttr.setXY(i, (ang / Math.PI + 1.0) * 1.5, hNorm * 2.2);
    }
  }
  posAttr.needsUpdate = true;
  uvAttr.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function buildCurvedWaterfallGeometry(width: number, height: number): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, height, 6, 12);
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const halfH = height * 0.5;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const v = (y + halfH) / height; // 0 = bottom plunge, 1 = top crest
    // Tuck upper crest back into basalt cliff & bow/flare cascade smoothly into pool
    const curveZ =
      v > 0.78
        ? -Math.pow((v - 0.78) / 0.22, 1.6) * 2.2 + 0.65
        : (1 - v) * 2.0 + Math.sin(v * Math.PI) * 0.85;
    const flareX = x * (1.26 - v * 0.34);
    posAttr.setXYZ(i, flareX, y, curveZ);
  }
  posAttr.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function buildDesertDuneTerrainGeometry(
  track: TrackData,
  oasisX: number,
  oasisZ: number,
  oasisRadius: number,
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(860, 860, 76, 76);
  geo.rotateX(-Math.PI / 2);
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    posAttr.setY(i, sampleDesertTerrainHeight(track, vx, vz, oasisX, oasisZ, oasisRadius));
  }
  posAttr.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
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

    const lRailTop0 = addVec3(lOut0, scaleVec3(s0.up, 0.62));
    const lRailTop1 = addVec3(lOut1, scaleVec3(s1.up, 0.62));
    pushQuad(railPositions, railColors, lRailTop0, lOut0, lRailTop1, lOut1, 0.06, 0.85, 0.98);

    const rRailTop0 = addVec3(rOut0, scaleVec3(s0.up, 0.62));
    const rRailTop1 = addVec3(rOut1, scaleVec3(s1.up, 0.62));
    pushQuad(railPositions, railColors, rOut0, rRailTop0, rOut1, rRailTop1, 0.85, 0.25, 0.96);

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

function buildMergedPadsGeometry(
  track: TrackData,
  pads: ReadonlyArray<Pick<BoostPadZone, 'tStart' | 'tEnd' | 'lateralOffset' | 'width'>>,
): THREE.BufferGeometry {
  const segs = 6;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (const pad of pads) {
    const baseVertex = positions.length / 3;
    const halfW = pad.width * 0.5;
    const spanT = pad.tEnd >= pad.tStart ? pad.tEnd - pad.tStart : 1 - pad.tStart + pad.tEnd;

    for (let i = 0; i <= segs; i++) {
      const frac = i / segs;
      const t = (pad.tStart + spanT * frac) % 1;
      const s = getTrackPointAtT(track, t);
      const center = addVec3(
        addVec3(s.position, scaleVec3(s.right, pad.lateralOffset)),
        scaleVec3(s.up, 0.042),
      );
      const left = subOffset(center, s.right, halfW);
      const right = addVec3(center, scaleVec3(s.right, halfW));

      positions.push(left.x, left.y, left.z, right.x, right.y, right.z);
      normals.push(s.up.x, s.up.y, s.up.z, s.up.x, s.up.y, s.up.z);
      uvs.push(0, frac, 1, frac);

      if (i < segs) {
        const a = baseVertex + i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function buildInstancedPropGroup(
  propLoader: PropLoader,
  propId: PropId,
  transforms: readonly THREE.Matrix4[],
  options: {
    castShadow: boolean;
    receiveShadow: boolean;
    namePrefix: string;
    instanceColors?: readonly THREE.Color[];
    colorMaterialPattern?: RegExp;
    materialModifier?: (mat: THREE.Material) => THREE.Material | null;
    createdMaterials?: THREE.Material[];
  },
): { group: THREE.Group; instances: THREE.InstancedMesh[] } | null {
  const parts = propLoader.extractMeshParts(propId);
  if (parts.length === 0 || transforms.length === 0) return null;

  const container = new THREE.Group();
  container.name = options.namePrefix;
  const instances: THREE.InstancedMesh[] = [];
  const combined = new THREE.Matrix4();
  const whiteColor = new THREE.Color(0xffffff);

  for (let pIdx = 0; pIdx < parts.length; pIdx++) {
    const part = parts[pIdx];
    const overrideMat = options.materialModifier ? options.materialModifier(part.material) : null;
    if (overrideMat && options.createdMaterials) {
      options.createdMaterials.push(overrideMat);
    }
    const inst = new THREE.InstancedMesh(
      part.geometry,
      overrideMat ?? part.material,
      transforms.length,
    );
    inst.name = `${options.namePrefix}-part-${pIdx}`;
    inst.castShadow = options.castShadow;
    inst.receiveShadow = options.receiveShadow;

    const applyColor =
      options.instanceColors &&
      options.instanceColors.length === transforms.length &&
      (!options.colorMaterialPattern || options.colorMaterialPattern.test(part.material.name));

    for (let i = 0; i < transforms.length; i++) {
      combined.multiplyMatrices(transforms[i], part.localMatrix);
      inst.setMatrixAt(i, combined);
      if (applyColor) {
        inst.setColorAt(i, options.instanceColors![i]);
      } else if (options.instanceColors) {
        inst.setColorAt(i, whiteColor);
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) {
      inst.instanceColor.needsUpdate = true;
    }
    container.add(inst);
    instances.push(inst);
  }

  return { group: container, instances };
}

export function buildTrackScene(
  track: TrackData,
  propLoader: PropLoader | null = null,
): BuiltTrack {
  const group = new THREE.Group();
  group.name = `track-root-${track.id}`;

  let disposed = false;
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const instancedMeshes: THREE.InstancedMesh[] = [];
  const animatedShaderMats: THREE.ShaderMaterial[] = [];

  const renderSamples: TrackSample[] = [];
  for (let i = 0; i < RIBBON_SEGMENTS; i++) {
    renderSamples.push(getTrackPointAtT(track, i / RIBBON_SEGMENTS));
  }

  const isOrbital = track.id === 'orbital_tube';
  const isCanyon = track.id === 'canyon_mirage';
  const isTemple = track.id === 'temple_canopy';
  const isTokyo = track.id === 'neo_tokyo_drift';

  // 1. Road ribbon
  const roadTex = isOrbital
    ? createSpaceDeckTexture()
    : isCanyon
      ? createDesertRoadTexture()
      : isTemple
        ? createJungleRoadTexture()
        : isTokyo
          ? createTokyoRoadTexture()
          : createRoadTexture();
  textures.push(roadTex);
  const roadRoughnessTex = isTokyo ? createTokyoWetRoughnessTexture() : null;
  if (roadRoughnessTex) {
    textures.push(roadRoughnessTex);
  }
  const roadGeo = isOrbital
    ? buildSplitRoadRibbonGeometry(renderSamples, track.totalLength, TUBE_GLASS_STRIP_HALF_W)
    : buildRoadRibbonGeometry(renderSamples, track.totalLength);
  geometries.push(roadGeo);
  const roadMat = new THREE.MeshStandardMaterial({
    map: roadTex,
    roughnessMap: roadRoughnessTex ?? undefined,
    roughness: isOrbital ? 0.45 : isTokyo ? 1.0 : isCanyon || isTemple ? 0.88 : 0.85,
    metalness: isOrbital ? 0.32 : isTokyo ? 0.24 : 0.05,
    envMapIntensity: isTokyo ? 1.55 : 1.0,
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

  const buildFallbackGantry = () => {
    const gantryGroup = new THREE.Group();
    gantryGroup.name = 'start-gantry';
    gantryGroup.position.copy(toThreeVec(startSample.position));
    gantryGroup.quaternion.setFromRotationMatrix(startBasis);

    const pillarGeo = new THREE.BoxGeometry(0.7, 6.2, 0.7);
    const bannerGeo = new THREE.BoxGeometry(startSample.roadWidth + 2.4, 1.4, 0.6);
    const pillarMat = new THREE.MeshStandardMaterial({
      color: isOrbital ? 0x06b6d4 : isCanyon ? 0x6d4528 : isTemple ? 0x4f564d : 0xd93838,
      emissive: isOrbital ? 0x064e63 : isTemple ? 0x064e3b : 0x000000,
      roughness: isCanyon || isTemple ? 0.84 : 0.45,
    });
    const bannerMat = new THREE.MeshStandardMaterial({
      map: checkerTex,
      emissive: isOrbital ? 0x164e63 : 0x000000,
      roughness: 0.45,
    });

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
    return {
      gantryGroup,
      dispose() {
        pillarGeo.dispose();
        bannerGeo.dispose();
        pillarMat.dispose();
        bannerMat.dispose();
      },
    };
  };

  if (isOrbital) {
    const fallback = buildFallbackGantry();
    group.add(fallback.gantryGroup);
    // Track fallback resources via materials/geometries arrays for cleanup
    geometries.push(
      (fallback.gantryGroup.children[0] as THREE.Mesh).geometry,
      (fallback.gantryGroup.children[2] as THREE.Mesh).geometry,
    );
    materials.push(
      (fallback.gantryGroup.children[0] as THREE.Mesh).material as THREE.Material,
      (fallback.gantryGroup.children[2] as THREE.Mesh).material as THREE.Material,
    );
  } else {
    const gantryPropId: PropId = isCanyon
      ? 'start_gantry_desert'
      : isTemple
        ? 'start_gantry_jungle'
        : isTokyo
          ? 'start_gantry_tokyo'
          : 'start_gantry_sunset';
    const mountGantryGlb = (model: THREE.Group) => {
      model.name = isCanyon
        ? 'start-gantry-desert'
        : isTemple
          ? 'start-gantry-jungle'
          : isTokyo
            ? 'start-gantry-tokyo'
            : 'start-gantry-sunset';
      model.position.copy(toThreeVec(startSample.position));
      model.quaternion.setFromRotationMatrix(startBasis);
      model.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
      group.add(model);
    };

    const cachedGantry = propLoader?.cloneProp(gantryPropId) ?? null;
    if (cachedGantry) {
      mountGantryGlb(cachedGantry);
    } else {
      const fb = buildFallbackGantry();
      group.add(fb.gantryGroup);
      if (propLoader) {
        void propLoader.loadOne(gantryPropId).then((loaded) => {
          if (disposed || !loaded) return;
          const clone = propLoader.cloneProp(gantryPropId);
          if (!clone) return;
          group.remove(fb.gantryGroup);
          fb.dispose();
          mountGantryGlb(clone);
        });
      } else {
        geometries.push(
          (fb.gantryGroup.children[0] as THREE.Mesh).geometry,
          (fb.gantryGroup.children[2] as THREE.Mesh).geometry,
        );
        materials.push(
          (fb.gantryGroup.children[0] as THREE.Mesh).material as THREE.Material,
          (fb.gantryGroup.children[2] as THREE.Mesh).material as THREE.Material,
        );
      }
    }
  }

  // 3. Merged Boost Pads + Energy Charge Pads (animated ShaderMaterials, 2 draw calls total!)
  if (track.boostPads.length > 0) {
    const boostGeo = buildMergedPadsGeometry(track, track.boostPads);
    const boostMat = createBoostPadShaderMaterial(track.id);
    geometries.push(boostGeo);
    materials.push(boostMat);
    animatedShaderMats.push(boostMat);
    const boostMesh = new THREE.Mesh(boostGeo, boostMat);
    boostMesh.name = 'boost-pads-merged';
    group.add(boostMesh);
  }

  let energyPadsMesh: THREE.Mesh | null = null;
  if (track.energyPads.length > 0) {
    const energyGeo = buildMergedPadsGeometry(track, track.energyPads);
    const energyMat = createEnergyPadShaderMaterial(track.id);
    geometries.push(energyGeo);
    materials.push(energyMat);
    animatedShaderMats.push(energyMat);
    const energyMesh = new THREE.Mesh(energyGeo, energyMat);
    energyMesh.name = 'energy-pads-merged';
    energyPadsMesh = energyMesh;
    group.add(energyMesh);
  }

  // 4. Track-specific geometry & exterior environment
  if (isCanyon) {
    // --- CANYON MIRAGE (DESERT CANYON & OASIS) ---
    const oasisX = 48;
    const oasisZ = 108;
    const oasisRadius = 26;

    const desertTex = createDesertGroundTexture();
    textures.push(desertTex);
    const groundGeo = buildDesertDuneTerrainGeometry(track, oasisX, oasisZ, oasisRadius);
    geometries.push(groundGeo);
    const groundMat = new THREE.MeshStandardMaterial({
      map: desertTex,
      roughness: 0.94,
      metalness: 0.02,
    });
    materials.push(groundMat);
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    groundMesh.name = 'desert-ground';
    groundMesh.receiveShadow = true;
    group.add(groundMesh);

    // Shimmering Turquoise Oasis Lagoon
    const waterGeo = new THREE.CircleGeometry(oasisRadius, 36);
    waterGeo.rotateX(-Math.PI / 2);
    geometries.push(waterGeo);
    const waterMat = createOasisWaterShaderMaterial();
    materials.push(waterMat);
    animatedShaderMats.push(waterMat);
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.name = 'canyon-oasis-lagoon';
    waterMesh.position.set(oasisX, -1.55, oasisZ);
    group.add(waterMesh);

    const { curbGeo, shoulderGeo, barrierGeo, skirtGeo } =
      buildLandCurbsAndSkirtGeometry(renderSamples, CANYON_CURB_PALETTE);
    geometries.push(curbGeo, shoulderGeo, barrierGeo, skirtGeo);
    const curbMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.04,
    });
    const shoulderMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
    });
    const barrierMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.68,
      metalness: 0.12,
    });
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0xa64d2b,
      roughness: 0.92,
      metalness: 0.02,
    });
    materials.push(curbMat, shoulderMat, barrierMat, skirtMat);

    const curbMesh = new THREE.Mesh(curbGeo, curbMat);
    curbMesh.name = 'track-curbs';
    curbMesh.receiveShadow = true;
    const shoulderMesh = new THREE.Mesh(shoulderGeo, shoulderMat);
    shoulderMesh.name = 'track-shoulder';
    shoulderMesh.receiveShadow = true;
    const barrierMesh = new THREE.Mesh(barrierGeo, barrierMat);
    barrierMesh.name = 'track-barriers';
    barrierMesh.receiveShadow = true;
    const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
    skirtMesh.name = 'track-skirt';
    skirtMesh.receiveShadow = true;
    group.add(curbMesh, shoulderMesh, barrierMesh, skirtMesh);

    const mountInstancedDesertProp = (
      propId: PropId,
      transforms: readonly THREE.Matrix4[],
      options: { castShadow: boolean; receiveShadow: boolean; namePrefix: string },
    ) => {
      if (!propLoader || transforms.length === 0) return;
      const built = buildInstancedPropGroup(propLoader, propId, transforms, options);
      if (built) {
        group.add(built.group);
        instancedMeshes.push(...built.instances);
      } else {
        void propLoader.loadOne(propId).then((loaded) => {
          if (disposed || !loaded) return;
          const inst = buildInstancedPropGroup(propLoader, propId, transforms, options);
          if (!inst) return;
          group.add(inst.group);
          instancedMeshes.push(...inst.instances);
        });
      }
    };

    // 2 Towering Sandstone Arches straddling straight/gentle road sections (inner span 27.7m, height 14m)
    const archTransforms: THREE.Matrix4[] = [];
    const archBasis = new THREE.Matrix4();
    for (const archT of [0.055, 0.89]) {
      const s = getTrackPointAtT(track, archT);
      archBasis.makeBasis(
        toThreeVec(s.right),
        toThreeVec(s.up),
        toThreeVec(scaleVec3(s.tangent, -1)),
      );
      archBasis.setPosition(s.position.x, s.position.y - 0.15, s.position.z);
      archTransforms.push(archBasis.clone());
    }
    mountInstancedDesertProp('sandstone_arch', archTransforms, {
      castShadow: true,
      receiveShadow: true,
      namePrefix: 'canyon-sandstone-arches',
    });

    // Instanced Distant Canyon Mesas (perimeter skyline, strictly >= 36m from road)
    const mesaTransforms: THREE.Matrix4[] = [];
    const dDummy = new THREE.Object3D();
    for (let i = 0; i < 26 && mesaTransforms.length < 18; i++) {
      const ang = (i / 26) * Math.PI * 2 + 0.12;
      const rad = 185 + ((i * 37) % 95);
      const cx = 64 + Math.cos(ang) * rad;
      const cz = 18 + Math.sin(ang) * rad;
      const q = queryClosestTrackPoint(track, { x: cx, y: 0, z: cz });
      if (q.distanceFromCenter >= 36) {
        const y = sampleDesertTerrainHeight(track, cx, cz, oasisX, oasisZ, oasisRadius) - 0.5;
        dDummy.position.set(cx, y, cz);
        dDummy.rotation.set(0, (i * 1.13) % (Math.PI * 2), 0);
        const sc = 2.6 + ((i * 17) % 6) * 0.55;
        dDummy.scale.set(sc, sc * (0.9 + (i % 3) * 0.28), sc);
        dDummy.updateMatrix();
        mesaTransforms.push(dDummy.matrix.clone());
      }
    }
    mountInstancedDesertProp('desert_mesa', mesaTransforms, {
      castShadow: false,
      receiveShadow: true,
      namePrefix: 'canyon-mesas',
    });

    // Instanced Saguaro Cacti along desert roadsides (clearance >= roadWidth/2 + 6m, outside oasis water)
    const cactusTransforms: THREE.Matrix4[] = [];
    for (let i = 0; i < 64 && cactusTransforms.length < 44; i++) {
      const t = i / 64;
      const s = getTrackPointAtT(track, t);
      const side = i % 2 === 0 ? 1 : -1;
      const dist = 16 + ((i * 19 + (side > 0 ? 5 : 11)) % 22);
      const cx = s.position.x + s.right.x * side * dist;
      const cz = s.position.z + s.right.z * side * dist;
      const q = queryClosestTrackPoint(track, { x: cx, y: 0, z: cz });
      const dOasis = Math.hypot(cx - oasisX, cz - oasisZ);
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 6.0 && dOasis >= oasisRadius + 4.5) {
        const y = sampleDesertTerrainHeight(track, cx, cz, oasisX, oasisZ, oasisRadius) - 0.1;
        dDummy.position.set(cx, y, cz);
        dDummy.rotation.set(0, (i * 1.71) % (Math.PI * 2), 0);
        dDummy.scale.setScalar(0.95 + ((i * 11) % 5) * 0.16);
        dDummy.updateMatrix();
        cactusTransforms.push(dDummy.matrix.clone());
      }
    }
    mountInstancedDesertProp('saguaro_cactus', cactusTransforms, {
      castShadow: true,
      receiveShadow: true,
      namePrefix: 'canyon-cacti',
    });

    // Instanced Desert Palms ringing the Oasis Lagoon shoreline
    const palmTransforms: THREE.Matrix4[] = [];
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2 + (i % 2) * 0.14;
      const r = oasisRadius + 1.8 + (i % 3) * 2.8;
      const px = oasisX + Math.cos(ang) * r;
      const pz = oasisZ + Math.sin(ang) * r;
      const q = queryClosestTrackPoint(track, { x: px, y: 0, z: pz });
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 5.5) {
        const y = sampleDesertTerrainHeight(track, px, pz, oasisX, oasisZ, oasisRadius) - 0.15;
        dDummy.position.set(px, y, pz);
        dDummy.rotation.set(0, ang + Math.PI * 0.5, 0);
        dDummy.scale.setScalar(0.92 + (i % 4) * 0.12);
        dDummy.updateMatrix();
        palmTransforms.push(dDummy.matrix.clone());
      }
    }
    mountInstancedDesertProp('desert_palm', palmTransforms, {
      castShadow: true,
      receiveShadow: true,
      namePrefix: 'canyon-oasis-palms',
    });

    // Instanced Sandstone Boulder Clusters along canyon curves & oasis shore
    const boulderTransforms: THREE.Matrix4[] = [];
    for (let i = 0; i < 52 && boulderTransforms.length < 36; i++) {
      const t = (i + 0.35) / 52;
      const s = getTrackPointAtT(track, t);
      const side = i % 2 === 0 ? -1 : 1;
      const dist = 15 + ((i * 23) % 20);
      const bx = s.position.x + s.right.x * side * dist;
      const bz = s.position.z + s.right.z * side * dist;
      const q = queryClosestTrackPoint(track, { x: bx, y: 0, z: bz });
      const dOasis = Math.hypot(bx - oasisX, bz - oasisZ);
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 5.5 && dOasis >= oasisRadius + 1.0) {
        const y = sampleDesertTerrainHeight(track, bx, bz, oasisX, oasisZ, oasisRadius) - 0.25;
        dDummy.position.set(bx, y, bz);
        dDummy.rotation.set(0, (i * 2.17) % (Math.PI * 2), 0);
        dDummy.scale.setScalar(1.35 + ((i * 7) % 6) * 0.32);
        dDummy.updateMatrix();
        boulderTransforms.push(dDummy.matrix.clone());
      }
    }
    mountInstancedDesertProp('desert_boulder_cluster', boulderTransforms, {
      castShadow: true,
      receiveShadow: true,
      namePrefix: 'canyon-boulders',
    });
  } else if (isTemple) {
    // --- TEMPLE CANOPY (SUNLIT MISTY RAINFOREST, ZIGGURAT SPIRAL, MOSSY CLIFFS & CLEAR COURTYARD WATER) ---
    const zigX = 44;
    const zigZ = -64;

    const jungleTex = createJungleGroundTexture();
    const mountainTex = createTempleMountainBackdropTexture();
    const cliffTex = createMossyCliffTexture();
    textures.push(jungleTex, mountainTex, cliffTex);

    const groundGeo = buildJungleValleyTerrainGeometry(track, zigX, zigZ);
    geometries.push(groundGeo);
    const groundMat = new THREE.MeshStandardMaterial({
      map: jungleTex,
      roughness: 0.94,
      metalness: 0.02,
    });
    materials.push(groundMat);
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    groundMesh.name = 'jungle-ground';
    groundMesh.receiveShadow = true;
    group.add(groundMesh);

    // 1-Draw-Call 360° Distant Rainforest Mountain & Karst Ridge Cylinder fading into humid mist (#7ab8a4)
    const mountainGeo = new THREE.CylinderGeometry(305, 305, 110, 48, 1, true);
    geometries.push(mountainGeo);
    const mountainMat = new THREE.MeshBasicMaterial({
      map: mountainTex,
      transparent: true,
      alphaTest: 0.08,
      side: THREE.BackSide,
      depthWrite: false,
      fog: true,
    });
    materials.push(mountainMat);
    const mountainMesh = new THREE.Mesh(mountainGeo, mountainMat);
    mountainMesh.name = 'temple-distant-mountains';
    mountainMesh.position.set(-32, 34, 22);
    mountainMesh.castShadow = false;
    mountainMesh.receiveShadow = false;
    group.add(mountainMesh);

    // 1) Crystal-Clear Surface-Conforming Flooded Stone Road Overlay
    const floodedRoadGeo = buildFloodedRoadWaterGeometry(renderSamples, 0.72, 0.91);
    geometries.push(floodedRoadGeo);
    const floodedWaterMat = createFloodedCourtyardWaterShaderMaterial();
    materials.push(floodedWaterMat);
    animatedShaderMats.push(floodedWaterMat);
    const floodedRoadMesh = new THREE.Mesh(floodedRoadGeo, floodedWaterMat);
    floodedRoadMesh.name = 'temple-flooded-road';
    floodedRoadMesh.renderOrder = 2;
    group.add(floodedRoadMesh);

    // 2) Deep Gorge River Pool recessed cleanly below flooded road margins (y = -0.38m)
    const poolCenterX = -72;
    const poolCenterZ = 176;
    const poolRadius = 96;
    const poolScaleX = 1.36;
    const poolScaleZ = 0.72;
    const floodedPlazaGeo = new THREE.CircleGeometry(poolRadius, 48);
    floodedPlazaGeo.rotateX(-Math.PI / 2);
    geometries.push(floodedPlazaGeo);
    const gorgePoolMat = createJungleGorgePoolShaderMaterial();
    materials.push(gorgePoolMat);
    animatedShaderMats.push(gorgePoolMat);
    const floodedPlazaMesh = new THREE.Mesh(floodedPlazaGeo, gorgePoolMat);
    floodedPlazaMesh.name = 'temple-flooded-courtyard-basin';
    floodedPlazaMesh.position.set(poolCenterX, -0.38, poolCenterZ);
    floodedPlazaMesh.scale.set(poolScaleX, 1, poolScaleZ);
    group.add(floodedPlazaMesh);

    // 3) Sculpted Lit Mossy Waterfall Cliffs, Prominent Gorge Plunge Cascades & Pool Splash Rings
    const wfMat = createJungleWaterfallShaderMaterial();
    const splashMat = createWaterfallSplashRingShaderMaterial();
    materials.push(wfMat, splashMat);
    animatedShaderMats.push(wfMat, splashMat);
    const cliffMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: cliffTex,
      roughness: 0.88,
      metalness: 0.0,
      flatShading: true,
    });
    const cliffGeo = buildSculptedMossyCliffGeometry();
    const wfGeo = buildCurvedWaterfallGeometry(9.2, 20.4);
    const splashGeo = new THREE.PlaneGeometry(15.5, 15.5);
    splashGeo.rotateX(-Math.PI / 2);
    geometries.push(cliffGeo, wfGeo, splashGeo);
    materials.push(cliffMat);

    const gorgeSpecs = [
      { t: 0.695, side: -1, dist: 24.5 },
      { t: 0.735, side: 1, dist: 25.0 },
    ];
    const cliffInst = new THREE.InstancedMesh(cliffGeo, cliffMat, gorgeSpecs.length);
    cliffInst.name = 'temple-gorge-cliffs';
    cliffInst.castShadow = true;
    cliffInst.receiveShadow = true;
    const cliffDummy = new THREE.Object3D();

    for (let gIdx = 0; gIdx < gorgeSpecs.length; gIdx++) {
      const gs = gorgeSpecs[gIdx];
      const sp = getTrackPointAtT(track, gs.t);
      const cx = sp.position.x + sp.right.x * gs.side * gs.dist;
      const cz = sp.position.z + sp.right.z * gs.side * gs.dist;
      const faceYaw = Math.atan2(sp.position.x - cx, sp.position.z - cz);

      cliffDummy.position.set(cx, 8.8, cz);
      cliffDummy.rotation.set(0, faceYaw, 0);
      cliffDummy.scale.set(1.25, 1.0, 0.96);
      cliffDummy.updateMatrix();
      cliffInst.setMatrixAt(gIdx, cliffDummy.matrix);

      // Curved cascading chutes mounted prominently on road-facing rock ledges
      for (const offset of [-3.6, 3.4]) {
        const rx = cx + Math.cos(faceYaw) * offset + Math.sin(faceYaw) * 9.8;
        const rz = cz - Math.sin(faceYaw) * offset + Math.cos(faceYaw) * 9.8;
        const wf = new THREE.Mesh(wfGeo, wfMat);
        wf.name = `temple-waterfall-${gIdx}-${offset}`;
        wf.position.set(rx, 8.9, rz);
        wf.rotation.set(-0.08, faceYaw, 0, 'YXZ');
        wf.renderOrder = 2;
        group.add(wf);

        const sx = rx + Math.sin(faceYaw) * 2.4;
        const sz = rz + Math.cos(faceYaw) * 2.4;
        const splash = new THREE.Mesh(splashGeo, splashMat);
        splash.name = `temple-waterfall-splash-${gIdx}-${offset}`;
        splash.position.set(sx, -0.32, sz);
        splash.renderOrder = 3;
        group.add(splash);
      }
    }
    cliffInst.instanceMatrix.needsUpdate = true;
    instancedMeshes.push(cliffInst);
    group.add(cliffInst);

    // 3b) Natural Mossy Riverbank Boulders framing the sunken River Basin (1 instanced draw call)
    const bankRockGeo = new THREE.IcosahedronGeometry(1.0, 0);
    geometries.push(bankRockGeo);
    const bankRockTransforms: THREE.Matrix4[] = [];
    for (let i = 0; i < 48; i++) {
      const ang = (i / 48) * Math.PI * 2 + 0.04;
      const radJitter = 0.88 + ((i * 19) % 5) * 0.04;
      const bx = poolCenterX + Math.cos(ang) * poolRadius * poolScaleX * radJitter;
      const bz = poolCenterZ + Math.sin(ang) * poolRadius * poolScaleZ * radJitter;
      const q = queryClosestTrackPoint(track, { x: bx, y: 0, z: bz });
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 3.8) {
        const groundY = sampleJungleTerrainHeight(track, bx, bz, zigX, zigZ);
        cliffDummy.position.set(bx, Math.max(-0.55, groundY - 0.15), bz);
        cliffDummy.rotation.set((i * 0.4) % 1, i * 1.17, (i * 0.3) % 1);
        const rScale = 1.6 + ((i * 7) % 5) * 0.55;
        cliffDummy.scale.set(rScale * 1.25, rScale * 0.72, rScale);
        cliffDummy.updateMatrix();
        bankRockTransforms.push(cliffDummy.matrix.clone());
      }
    }
    if (bankRockTransforms.length > 0) {
      const bankRockInst = new THREE.InstancedMesh(
        bankRockGeo,
        cliffMat,
        bankRockTransforms.length,
      );
      bankRockInst.name = 'temple-riverbank-boulders';
      bankRockInst.castShadow = false;
      bankRockInst.receiveShadow = true;
      for (let i = 0; i < bankRockTransforms.length; i++) {
        bankRockInst.setMatrixAt(i, bankRockTransforms[i]);
      }
      bankRockInst.instanceMatrix.needsUpdate = true;
      instancedMeshes.push(bankRockInst);
      group.add(bankRockInst);
    }

    const { curbGeo, shoulderGeo, barrierGeo, skirtGeo } =
      buildLandCurbsAndSkirtGeometry(renderSamples, TEMPLE_CURB_PALETTE);
    geometries.push(curbGeo, shoulderGeo, barrierGeo, skirtGeo);
    const curbMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.04,
    });
    const shoulderMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
    });
    const barrierMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.06,
    });
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x3b4239,
      roughness: 0.9,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    materials.push(curbMat, shoulderMat, barrierMat, skirtMat);

    const curbMesh = new THREE.Mesh(curbGeo, curbMat);
    curbMesh.name = 'track-curbs';
    curbMesh.receiveShadow = true;
    const shoulderMesh = new THREE.Mesh(shoulderGeo, shoulderMat);
    shoulderMesh.name = 'track-shoulder';
    shoulderMesh.receiveShadow = true;
    const barrierMesh = new THREE.Mesh(barrierGeo, barrierMat);
    barrierMesh.name = 'track-barriers';
    barrierMesh.receiveShadow = true;
    const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
    skirtMesh.name = 'track-skirt';
    skirtMesh.receiveShadow = true;
    group.add(curbMesh, shoulderMesh, barrierMesh, skirtMesh);

    const mountInstancedJungleProp = (
      propId: PropId,
      transforms: readonly THREE.Matrix4[],
      options: {
        castShadow: boolean;
        receiveShadow: boolean;
        namePrefix: string;
        instanceColors?: readonly THREE.Color[];
        colorMaterialPattern?: RegExp;
      },
    ) => {
      if (!propLoader || transforms.length === 0) return;
      const built = buildInstancedPropGroup(propLoader, propId, transforms, options);
      if (built) {
        group.add(built.group);
        instancedMeshes.push(...built.instances);
      } else {
        void propLoader.loadOne(propId).then((loaded) => {
          if (disposed || !loaded) return;
          const inst = buildInstancedPropGroup(propLoader, propId, transforms, options);
          if (!inst) return;
          group.add(inst.group);
          instancedMeshes.push(...inst.instances);
        });
      }
    };

    const jDummy = new THREE.Object3D();

    // 1) Monumental Stepped Temple Ziggurat rising dead-center inside the 270° Spiral Climb
    jDummy.position.set(zigX, -1.2, zigZ);
    jDummy.rotation.set(0, Math.PI * 0.25, 0);
    jDummy.scale.setScalar(1.65);
    jDummy.updateMatrix();
    mountInstancedJungleProp('temple_ziggurat', [jDummy.matrix.clone()], {
      castShadow: true,
      receiveShadow: true,
      namePrefix: 'temple-ziggurat',
    });

    // 2) Sector 1 Shaded Temple Colonnade: 5 repeating stone arches over launch/finish straight
    const templeArchTransforms: THREE.Matrix4[] = [];
    const tArchBasis = new THREE.Matrix4();
    for (const archT of [0.968, 0.985, 0.024, 0.050, 0.076]) {
      const s = getTrackPointAtT(track, archT);
      tArchBasis.makeBasis(
        toThreeVec(s.right),
        toThreeVec(s.up),
        toThreeVec(scaleVec3(s.tangent, -1)),
      );
      tArchBasis.setPosition(s.position.x, s.position.y - 0.15, s.position.z);
      templeArchTransforms.push(tArchBasis.clone());
    }
    mountInstancedJungleProp('temple_arch', templeArchTransforms, {
      castShadow: true,
      receiveShadow: true,
      namePrefix: 'temple-colonnade-arches',
    });

    // 3) Temple Fire Braziers lining the Colonnade + Ziggurat entry + flickering animated flames
    const brazierTransforms: THREE.Matrix4[] = [];
    const flameTransforms: THREE.Matrix4[] = [];
    for (const bt of [0.965, 0.988, 0.018, 0.042, 0.068, 0.095]) {
      const s = getTrackPointAtT(track, bt);
      for (const side of [-1, 1] as const) {
        const dist = s.roadWidth * 0.5 + 1.5;
        const bx = s.position.x + s.right.x * side * dist;
        const bz = s.position.z + s.right.z * side * dist;
        const by = s.position.y - 0.05;
        jDummy.position.set(bx, by, bz);
        jDummy.rotation.set(0, bt * 8.0 + side, 0);
        jDummy.scale.setScalar(1.1);
        jDummy.updateMatrix();
        brazierTransforms.push(jDummy.matrix.clone());

        jDummy.position.set(bx, by + 2.55, bz);
        jDummy.rotation.set(0, side > 0 ? 0.4 : -0.4, 0);
        jDummy.scale.setScalar(1.0);
        jDummy.updateMatrix();
        flameTransforms.push(jDummy.matrix.clone());
      }
    }
    mountInstancedJungleProp('temple_brazier', brazierTransforms, {
      castShadow: false,
      receiveShadow: true,
      namePrefix: 'temple-braziers',
    });
    if (flameTransforms.length > 0) {
      const flameGeo = new THREE.PlaneGeometry(1.15, 1.45, 1, 4);
      const flameMat = createBrazierFlameShaderMaterial();
      geometries.push(flameGeo);
      materials.push(flameMat);
      animatedShaderMats.push(flameMat);
      const flameInst = new THREE.InstancedMesh(flameGeo, flameMat, flameTransforms.length * 2);
      flameInst.name = 'temple-brazier-flames';
      flameInst.renderOrder = 3;
      const rot90 = new THREE.Matrix4().makeRotationY(Math.PI * 0.5);
      const crossMat = new THREE.Matrix4();
      for (let i = 0; i < flameTransforms.length; i++) {
        flameInst.setMatrixAt(i * 2, flameTransforms[i]);
        crossMat.multiplyMatrices(flameTransforms[i], rot90);
        flameInst.setMatrixAt(i * 2 + 1, crossMat);
      }
      flameInst.instanceMatrix.needsUpdate = true;
      instancedMeshes.push(flameInst);
      group.add(flameInst);
    }

    // 4) Elevated Viaduct Support Piers rising from terrain floor underneath high +10..+26m causeway
    const viaductPierTransforms: THREE.Matrix4[] = [];
    for (let i = 0; i < 42; i++) {
      const t = i / 42;
      const s = getTrackPointAtT(track, t);
      if (s.position.y < 8.5) continue;
      for (const side of [-1, 1] as const) {
        const px = s.position.x + s.right.x * side * 7.8;
        const pz = s.position.z + s.right.z * side * 7.8;
        const groundY = sampleJungleTerrainHeight(track, px, pz, zigX, zigZ) - 0.35;
        const spanH = s.position.y - 1.2 - groundY;
        if (spanH < 3.5) continue;
        jDummy.position.set(px, groundY, pz);
        jDummy.rotation.set(0, i * 0.7 + side, 0);
        jDummy.scale.set(1.25, spanH / 5.8, 1.25);
        jDummy.updateMatrix();
        viaductPierTransforms.push(jDummy.matrix.clone());
      }
    }
    mountInstancedJungleProp('ruin_pillar', viaductPierTransforms, {
      castShadow: true,
      receiveShadow: true,
      namePrefix: 'temple-viaduct-piers',
    });

    // 5) Dense Rainforest Trees below the +26m Viaduct & around the jungle valley
    const treeTransforms: THREE.Matrix4[] = [];
    const treeColors: THREE.Color[] = [];
    // First seed dense canopy directly below & beside high-altitude Viaduct & Spiral (y >= 20m -> crowns stay <= y - 4.5m)
    for (let i = 0; i < 36 && treeTransforms.length < 24; i++) {
      const t = 0.24 + (i / 36) * 0.42;
      const s = getTrackPointAtT(track, t);
      if (s.position.y < 18.0) continue;
      const side = i % 2 === 0 ? 1 : -1;
      const dist = 10.5 + ((i * 19) % 22);
      const tx = s.position.x + s.right.x * side * dist;
      const tz = s.position.z + s.right.z * side * dist;
      const dZig = Math.hypot(tx - zigX, tz - zigZ);
      if (dZig < 34) continue;
      const y = sampleJungleTerrainHeight(track, tx, tz, zigX, zigZ) - 0.25;
      const treeScale = Math.min(1.35, Math.max(0.85, (s.position.y - y - 5.5) / 11.5));
      jDummy.position.set(tx, y, tz);
      jDummy.rotation.set(0, (i * 2.13) % (Math.PI * 2), 0);
      jDummy.scale.setScalar(treeScale);
      jDummy.updateMatrix();
      treeTransforms.push(jDummy.matrix.clone());
      treeColors.push(
        new THREE.Color().setHSL(0.32 + ((i * 11) % 7) * 0.012, 0.28, 0.85 + (i % 4) * 0.04),
      );
    }
    // Perimeter & valley jungle forest
    for (let i = 0; i < 56 && treeTransforms.length < 56; i++) {
      const t = (i + 0.3) / 56;
      const s = getTrackPointAtT(track, t);
      const side = i % 2 === 0 ? -1 : 1;
      const dist = 21 + ((i * 27) % 28);
      const tx = s.position.x + s.right.x * side * dist;
      const tz = s.position.z + s.right.z * side * dist;
      const q = queryClosestTrackPoint(track, { x: tx, y: 0, z: tz });
      const dZig = Math.hypot(tx - zigX, tz - zigZ);
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 9.5 && dZig >= 34) {
        const y = sampleJungleTerrainHeight(track, tx, tz, zigX, zigZ) - 0.2;
        jDummy.position.set(tx, y, tz);
        jDummy.rotation.set(0, (i * 1.93) % (Math.PI * 2), 0);
        jDummy.scale.setScalar(1.05 + ((i * 7) % 5) * 0.18);
        jDummy.updateMatrix();
        treeTransforms.push(jDummy.matrix.clone());
        treeColors.push(
          new THREE.Color().setHSL(0.33 + ((i * 9) % 6) * 0.012, 0.25, 0.86 + (i % 4) * 0.04),
        );
      }
    }
    mountInstancedJungleProp('jungle_tree', treeTransforms, {
      castShadow: true,
      receiveShadow: true,
      namePrefix: 'temple-jungle-trees',
      instanceColors: treeColors,
      colorMaterialPattern: /Canopy/i,
    });

    // 5b) Dense Outer Jungle Canopy filling right-hand / outer valley & horizon (castShadow = false)
    const outerTreeTransforms: THREE.Matrix4[] = [];
    const outerTreeColors: THREE.Color[] = [];
    for (let i = 0; i < 84 && outerTreeTransforms.length < 72; i++) {
      const ang = (i / 84) * Math.PI * 2 + 0.03;
      const ring = i % 3;
      const rad = 118 + ring * 44 + ((i * 29) % 28);
      const tx = -20 + Math.cos(ang) * rad;
      const tz = 18 + Math.sin(ang) * rad;
      const q = queryClosestTrackPoint(track, { x: tx, y: 0, z: tz });
      const dZig = Math.hypot(tx - zigX, tz - zigZ);
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 11.5 && dZig >= 34) {
        const y = sampleJungleTerrainHeight(track, tx, tz, zigX, zigZ) - 0.25;
        jDummy.position.set(tx, y, tz);
        jDummy.rotation.set(0, (i * 1.41) % (Math.PI * 2), 0);
        jDummy.scale.setScalar(1.22 + ((i * 13) % 6) * 0.22);
        jDummy.updateMatrix();
        outerTreeTransforms.push(jDummy.matrix.clone());
        outerTreeColors.push(
          new THREE.Color().setHSL(0.32 + ((i * 7) % 6) * 0.014, 0.26, 0.88 + (i % 4) * 0.04),
        );
      }
    }
    // Extra dense east/right-side jungle infill beside Ziggurat Spiral & Courtyard
    for (let i = 0; i < 24; i++) {
      const tx = 135 + ((i * 31) % 95);
      const tz = -150 + ((i * 47) % 310);
      const q = queryClosestTrackPoint(track, { x: tx, y: 0, z: tz });
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 12.0) {
        const y = sampleJungleTerrainHeight(track, tx, tz, zigX, zigZ) - 0.25;
        jDummy.position.set(tx, y, tz);
        jDummy.rotation.set(0, (i * 2.07) % (Math.PI * 2), 0);
        jDummy.scale.setScalar(1.25 + (i % 4) * 0.2);
        jDummy.updateMatrix();
        outerTreeTransforms.push(jDummy.matrix.clone());
        outerTreeColors.push(new THREE.Color().setHSL(0.34, 0.28, 0.9));
      }
    }
    mountInstancedJungleProp('jungle_tree', outerTreeTransforms, {
      castShadow: false,
      receiveShadow: true,
      namePrefix: 'temple-outer-canopy',
      instanceColors: outerTreeColors,
      colorMaterialPattern: /Canopy/i,
    });

    // 6) Giant Fern Undergrowth Clusters along valley floor, spiral base & courtyard riverbanks
    const fernTransforms: THREE.Matrix4[] = [];
    const fernColors: THREE.Color[] = [];
    for (let i = 0; i < 80 && fernTransforms.length < 56; i++) {
      const t = (i + 0.5) / 80;
      const s = getTrackPointAtT(track, t);
      const side = i % 2 === 0 ? -1 : 1;
      const dist = 15.5 + ((i * 17) % 16);
      const fx = s.position.x + s.right.x * side * dist;
      const fz = s.position.z + s.right.z * side * dist;
      const q = queryClosestTrackPoint(track, { x: fx, y: 0, z: fz });
      const dZig = Math.hypot(fx - zigX, fz - zigZ);
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 5.2 && dZig >= 32) {
        const y = sampleJungleTerrainHeight(track, fx, fz, zigX, zigZ) - 0.12;
        jDummy.position.set(fx, y, fz);
        jDummy.rotation.set(0, (i * 1.77) % (Math.PI * 2), 0);
        jDummy.scale.setScalar(1.0 + ((i * 5) % 4) * 0.2);
        jDummy.updateMatrix();
        fernTransforms.push(jDummy.matrix.clone());
        fernColors.push(
          new THREE.Color().setHSL(0.33 + (i % 5) * 0.015, 0.24, 0.88 + (i % 3) * 0.05),
        );
      }
    }
    // Shoreline fern tufts around the Flooded Courtyard River Basin
    for (let i = 0; i < 24; i++) {
      const ang = (i / 24) * Math.PI * 2 + 0.12;
      const fx = poolCenterX + Math.cos(ang) * poolRadius * poolScaleX * 0.94;
      const fz = poolCenterZ + Math.sin(ang) * poolRadius * poolScaleZ * 0.94;
      const q = queryClosestTrackPoint(track, { x: fx, y: 0, z: fz });
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 4.0) {
        const y = sampleJungleTerrainHeight(track, fx, fz, zigX, zigZ) - 0.15;
        jDummy.position.set(fx, Math.max(-0.4, y), fz);
        jDummy.rotation.set(0, ang, 0);
        jDummy.scale.setScalar(1.25 + (i % 3) * 0.22);
        jDummy.updateMatrix();
        fernTransforms.push(jDummy.matrix.clone());
        fernColors.push(new THREE.Color().setHSL(0.34, 0.24, 0.92));
      }
    }
    mountInstancedJungleProp('giant_fern_cluster', fernTransforms, {
      castShadow: false,
      receiveShadow: true,
      namePrefix: 'temple-ferns',
      instanceColors: fernColors,
    });

    // 7) Stone Totem Landmarks framing Flooded Courtyard 90-degree chicane & Ziggurat approaches
    const totemTransforms: THREE.Matrix4[] = [];
    for (const totemT of [0.14, 0.34, 0.48, 0.65, 0.78, 0.88, 0.93]) {
      const s = getTrackPointAtT(track, totemT);
      const side = Math.round(totemT * 10) % 2 === 0 ? 1 : -1;
      const dist = s.roadWidth * 0.5 + 6.4;
      const kx = s.position.x + s.right.x * side * dist;
      const kz = s.position.z + s.right.z * side * dist;
      const q = queryClosestTrackPoint(track, { x: kx, y: 0, z: kz });
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 5.8) {
        const groundY = sampleJungleTerrainHeight(track, kx, kz, zigX, zigZ) - 0.15;
        const totemBaseY = s.position.y > 10 ? s.position.y - 0.35 : groundY;
        jDummy.position.set(kx, totemBaseY, kz);
        jDummy.rotation.set(0, Math.atan2(s.position.x - kx, s.position.z - kz), 0);
        jDummy.scale.setScalar(1.28);
        jDummy.updateMatrix();
        totemTransforms.push(jDummy.matrix.clone());
      }
    }
    mountInstancedJungleProp('stone_totem', totemTransforms, {
      castShadow: true,
      receiveShadow: true,
      namePrefix: 'temple-stone-totems',
    });
  } else if (isTokyo) {
    // --- NEO-TOKYO DRIFT (MIDNIGHT WANGAN EXPRESSWAY, WINDOWED SKYLINE, CITY GRID & GPU RAIN) ---
    const { map: cityGroundTex, emissiveMap: cityGroundEmitTex } =
      createTokyoCityGroundTextures();
    textures.push(cityGroundTex, cityGroundEmitTex);
    const groundGeo = new THREE.PlaneGeometry(1080, 1080);
    groundGeo.rotateX(-Math.PI / 2);
    geometries.push(groundGeo);
    const groundMat = new THREE.MeshStandardMaterial({
      map: cityGroundTex,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: cityGroundEmitTex,
      emissiveIntensity: 0.78,
      roughness: 0.62,
      metalness: 0.14,
    });
    materials.push(groundMat);
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    groundMesh.name = 'tokyo-city-ground';
    groundMesh.position.set(84, -0.35, -10);
    groundMesh.receiveShadow = true;
    group.add(groundMesh);

    // 1-Draw-Call 360° Distant Skyline Silhouette Cylinder fading into horizon fog (#171636)
    const skylineTex = createTokyoSkylineBackdropTexture();
    textures.push(skylineTex);
    const skylineGeo = new THREE.CylinderGeometry(315, 315, 96, 48, 1, true);
    geometries.push(skylineGeo);
    const skylineMat = new THREE.MeshBasicMaterial({
      map: skylineTex,
      transparent: true,
      alphaTest: 0.08,
      side: THREE.BackSide,
      depthWrite: false,
      fog: true,
    });
    materials.push(skylineMat);
    const skylineMesh = new THREE.Mesh(skylineGeo, skylineMat);
    skylineMesh.name = 'tokyo-distant-skyline';
    skylineMesh.position.set(84, 34, -10);
    skylineMesh.castShadow = false;
    skylineMesh.receiveShadow = false;
    group.add(skylineMesh);

    const { curbGeo, shoulderGeo, barrierGeo, skirtGeo } =
      buildLandCurbsAndSkirtGeometry(renderSamples, TOKYO_CURB_PALETTE);
    const neonRailGeo = buildTokyoNeonTrimRailsGeometry(renderSamples);
    geometries.push(curbGeo, shoulderGeo, barrierGeo, skirtGeo, neonRailGeo);

    const curbMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.35,
      metalness: 0.25,
    });
    const shoulderMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.55,
      metalness: 0.2,
    });
    const barrierMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.35,
    });
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x161b29,
      roughness: 0.72,
      metalness: 0.28,
      side: THREE.DoubleSide,
    });
    const neonRailMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      fog: false,
    });
    materials.push(curbMat, shoulderMat, barrierMat, skirtMat, neonRailMat);

    const curbMesh = new THREE.Mesh(curbGeo, curbMat);
    curbMesh.name = 'track-curbs';
    curbMesh.receiveShadow = true;
    const shoulderMesh = new THREE.Mesh(shoulderGeo, shoulderMat);
    shoulderMesh.name = 'track-shoulder';
    shoulderMesh.receiveShadow = true;
    const barrierMesh = new THREE.Mesh(barrierGeo, barrierMat);
    barrierMesh.name = 'track-barriers';
    barrierMesh.receiveShadow = true;
    const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
    skirtMesh.name = 'track-skirt';
    const neonRailMesh = new THREE.Mesh(neonRailGeo, neonRailMat);
    neonRailMesh.name = 'tokyo-neon-trim-rails';
    group.add(curbMesh, shoulderMesh, barrierMesh, skirtMesh, neonRailMesh);

    // Elevated Expressway Concrete Piers (1 instanced draw call, castShadow = false)
    const pierTransforms: THREE.Matrix4[] = [];
    const pierDummy = new THREE.Object3D();
    for (let i = 0; i < 48; i++) {
      const s = getTrackPointAtT(track, i / 48);
      if (s.position.y >= 4.0) {
        const height = s.position.y - 1.35 + 0.35;
        if (height > 1.2) {
          pierDummy.position.set(s.position.x, -0.35 + height * 0.5, s.position.z);
          pierDummy.rotation.set(0, Math.atan2(s.tangent.x, s.tangent.z), 0);
          pierDummy.scale.set(1, height, 1);
          pierDummy.updateMatrix();
          pierTransforms.push(pierDummy.matrix.clone());
        }
      }
    }
    if (pierTransforms.length > 0) {
      const pierGeo = new THREE.BoxGeometry(3.2, 1.0, 2.2);
      geometries.push(pierGeo);
      const pierMat = new THREE.MeshStandardMaterial({
        color: 0x1e2538,
        roughness: 0.78,
        metalness: 0.18,
      });
      materials.push(pierMat);
      const pierInst = new THREE.InstancedMesh(pierGeo, pierMat, pierTransforms.length);
      pierInst.name = 'tokyo-expressway-piers';
      pierInst.castShadow = false;
      pierInst.receiveShadow = true;
      for (let i = 0; i < pierTransforms.length; i++) {
        pierInst.setMatrixAt(i, pierTransforms[i]);
      }
      pierInst.instanceMatrix.needsUpdate = true;
      instancedMeshes.push(pierInst);
      group.add(pierInst);
    }

    const mountInstancedTokyoProp = (
      propId: PropId,
      transforms: readonly THREE.Matrix4[],
      options: {
        castShadow: boolean;
        receiveShadow: boolean;
        namePrefix: string;
        instanceColors?: readonly THREE.Color[];
        colorMaterialPattern?: RegExp;
        materialModifier?: (mat: THREE.Material) => THREE.Material | null;
      },
    ) => {
      if (!propLoader || transforms.length === 0) return;
      const fullOpts = { ...options, createdMaterials: materials };
      const built = buildInstancedPropGroup(propLoader, propId, transforms, fullOpts);
      if (built) {
        group.add(built.group);
        instancedMeshes.push(...built.instances);
      } else {
        void propLoader.loadOne(propId).then((loaded) => {
          if (disposed || !loaded) return;
          const inst = buildInstancedPropGroup(propLoader, propId, transforms, fullOpts);
          if (!inst) return;
          group.add(inst.group);
          instancedMeshes.push(...inst.instances);
        });
      }
    };

    // 2 Towering Neon Torii Gates spanning cleanly over Expressway Launch & Overpass Return
    const toriiTransforms: THREE.Matrix4[] = [];
    const toriiBasis = new THREE.Matrix4();
    for (const archT of [0.068, 0.895]) {
      const s = getTrackPointAtT(track, archT);
      toriiBasis.makeBasis(
        toThreeVec(s.right),
        toThreeVec(s.up),
        toThreeVec(scaleVec3(s.tangent, -1)),
      );
      toriiBasis.setPosition(s.position.x, s.position.y - 0.25, s.position.z);
      toriiTransforms.push(toriiBasis.clone());
    }
    mountInstancedTokyoProp('torii_neon_gate', toriiTransforms, {
      castShadow: true,
      receiveShadow: true,
      namePrefix: 'tokyo-torii-gates',
    });

    // Instanced Expressway Streetlamps along outer curb edge (castShadow = false)
    const lampTransforms: THREE.Matrix4[] = [];
    const lampDummy = new THREE.Object3D();
    for (let i = 0; i < 36; i++) {
      const s = getTrackPointAtT(track, (i + 0.25) / 36);
      const side = i % 2 === 0 ? 1 : -1;
      const dist = s.roadWidth * 0.5 + CURB_WIDTH + TOKYO_CURB_PALETTE.shoulderExtra + 0.55;
      const lx = s.position.x + s.right.x * side * dist;
      const lz = s.position.z + s.right.z * side * dist;
      const q = queryClosestTrackPoint(track, { x: lx, y: s.position.y, z: lz });
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 0.9) {
        lampDummy.position.set(lx, s.position.y - 0.1, lz);
        // Aim overhanging lamp head horizontally inward toward centerline
        lampDummy.rotation.set(0, Math.atan2(s.position.x - lx, s.position.z - lz), 0);
        lampDummy.scale.setScalar(1.0);
        lampDummy.updateMatrix();
        lampTransforms.push(lampDummy.matrix.clone());
      }
    }
    mountInstancedTokyoProp('highway_lamp', lampTransforms, {
      castShadow: false,
      receiveShadow: false,
      namePrefix: 'tokyo-highway-lamps',
    });

    // Instanced Holo Billboards framing Shibuya hairpins & Wangan curve (castShadow = false)
    const billboardTransforms: THREE.Matrix4[] = [];
    const bbDummy = new THREE.Object3D();
    for (const bbSpec of [
      { t: 0.14, side: -1, dist: 16.5 },
      { t: 0.24, side: 1, dist: 17.5 },
      { t: 0.42, side: 1, dist: 16.0 },
      { t: 0.49, side: 1, dist: 16.0 },
      { t: 0.56, side: -1, dist: 16.0 },
      { t: 0.65, side: -1, dist: 16.0 },
      { t: 0.72, side: 1, dist: 16.0 },
      { t: 0.79, side: -1, dist: 16.5 },
      { t: 0.85, side: 1, dist: 17.0 },
      { t: 0.94, side: -1, dist: 17.0 },
    ]) {
      const s = getTrackPointAtT(track, bbSpec.t);
      const bx = s.position.x + s.right.x * bbSpec.side * bbSpec.dist;
      const bz = s.position.z + s.right.z * bbSpec.side * bbSpec.dist;
      const q = queryClosestTrackPoint(track, { x: bx, y: 0, z: bz });
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 10.0) {
        bbDummy.position.set(bx, Math.max(-0.2, s.position.y - 2.0), bz);
        bbDummy.rotation.set(0, Math.atan2(s.position.x - bx, s.position.z - bz), 0);
        bbDummy.scale.setScalar(1.35);
        bbDummy.updateMatrix();
        billboardTransforms.push(bbDummy.matrix.clone());
      }
    }
    const { map: billMap, emissiveMap: billEmit } = createTokyoBillboardTextures();
    textures.push(billMap, billEmit);
    mountInstancedTokyoProp('holo_billboard', billboardTransforms, {
      castShadow: false,
      receiveShadow: false,
      namePrefix: 'tokyo-holo-billboards',
      materialModifier: (mat) => {
        if (!mat.name.includes('Bill_Screen') || !(mat instanceof THREE.MeshStandardMaterial)) {
          return null;
        }
        const m = mat.clone();
        m.color.setHex(0xffffff);
        m.map = billMap;
        m.emissive.setHex(0xffffff);
        m.emissiveMap = billEmit;
        m.emissiveIntensity = 1.05;
        m.roughness = 0.28;
        m.metalness = 0.1;
        m.needsUpdate = true;
        return m;
      },
    });

    // Instanced Cyber Skyline Towers A & B (dense mid-rise blocks + tall outer skyline + inner infill, castShadow = false)
    const { map: winMap, emissiveMap: winEmit } = createTokyoWindowFacadeTextures();
    textures.push(winMap, winEmit);

    const towerATransforms: THREE.Matrix4[] = [];
    const towerAColors: THREE.Color[] = [];
    const towerBTransforms: THREE.Matrix4[] = [];
    const towerBColors: THREE.Color[] = [];
    const twDummy = new THREE.Object3D();

    const towerTintPalette = [
      new THREE.Color(0xffffff),
      new THREE.Color(0xe6f6ff),
      new THREE.Color(0xffeaf6),
      new THREE.Color(0xf2eaff),
    ];

    // Dense mid-rise city perimeter ring (closes empty ground gaps cleanly without crowding road)
    for (let i = 0; i < 60; i++) {
      const ang = (i / 60) * Math.PI * 2 + 0.02;
      const rad = 112 + (i % 3) * 26 + ((i * 19) % 18);
      const tx = 86 + Math.cos(ang) * rad;
      const tz = -10 + Math.sin(ang) * rad;
      const q = queryClosestTrackPoint(track, { x: tx, y: 0, z: tz });
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 15.5) {
        const scXZ = 0.92 + ((i * 7) % 4) * 0.16;
        const scY = 0.52 + ((i * 11) % 5) * 0.14;
        twDummy.position.set(tx, -0.35, tz);
        twDummy.rotation.set(0, ((i % 4) * Math.PI) * 0.5, 0);
        twDummy.scale.set(scXZ, scY, scXZ);
        twDummy.updateMatrix();
        if (i % 2 === 0) {
          towerATransforms.push(twDummy.matrix.clone());
          towerAColors.push(towerTintPalette[i % towerTintPalette.length]);
        } else {
          towerBTransforms.push(twDummy.matrix.clone());
          towerBColors.push(towerTintPalette[(i + 1) % towerTintPalette.length]);
        }
      }
    }

    // Tall outer skyscraper skyline rings
    for (let i = 0; i < 64; i++) {
      const ang = (i / 64) * Math.PI * 2 + 0.05;
      const ring = i % 3;
      const rad = 164 + ring * 44 + ((i * 29) % 30);
      const tx = 86 + Math.cos(ang) * rad;
      const tz = -10 + Math.sin(ang) * rad;
      const q = queryClosestTrackPoint(track, { x: tx, y: 0, z: tz });
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 20.0) {
        const scXZ = 1.15 + ((i * 7) % 5) * 0.24;
        const scY = 1.05 + ((i * 13) % 7) * 0.25;
        twDummy.position.set(tx, -0.35, tz);
        twDummy.rotation.set(0, ((i % 4) * Math.PI) * 0.5, 0);
        twDummy.scale.set(scXZ, scY, scXZ);
        twDummy.updateMatrix();
        if (i % 2 === 0) {
          towerATransforms.push(twDummy.matrix.clone());
          towerAColors.push(towerTintPalette[i % towerTintPalette.length]);
        } else {
          towerBTransforms.push(twDummy.matrix.clone());
          towerBColors.push(towerTintPalette[(i + 1) % towerTintPalette.length]);
        }
      }
    }

    // Inner-district downtown blocks around Wangan & Shibuya courtyard gaps
    for (const spot of [
      { x: 48, z: -52, sc: 1.05, scY: 1.1, b: false },
      { x: 92, z: -82, sc: 1.25, scY: 1.35, b: true },
      { x: 136, z: -46, sc: 1.15, scY: 1.22, b: false },
      { x: 152, z: 24, sc: 1.0, scY: 0.9, b: true },
      { x: 152, z: 58, sc: 0.9, scY: 0.7, b: false },
      { x: 93, z: 72, sc: 0.9, scY: 0.78, b: false },
      { x: 34, z: 42, sc: 1.05, scY: 1.0, b: true },
      { x: 34, z: -8, sc: 0.92, scY: 0.75, b: false },
      { x: -34, z: -38, sc: 1.05, scY: 0.95, b: true },
      { x: -36, z: 36, sc: 0.98, scY: 0.85, b: false },
    ]) {
      const q = queryClosestTrackPoint(track, { x: spot.x, y: 0, z: spot.z });
      if (q.distanceFromCenter >= q.roadWidth * 0.5 + 14.5) {
        twDummy.position.set(spot.x, -0.35, spot.z);
        twDummy.rotation.set(0, (Math.abs(spot.x) % 4) * (Math.PI * 0.5), 0);
        twDummy.scale.set(spot.sc, spot.scY, spot.sc);
        twDummy.updateMatrix();
        if (spot.b) {
          towerBTransforms.push(twDummy.matrix.clone());
          towerBColors.push(towerTintPalette[2]);
        } else {
          towerATransforms.push(twDummy.matrix.clone());
          towerAColors.push(towerTintPalette[1]);
        }
      }
    }

    const modifyTowerWindowMat = (mat: THREE.Material): THREE.Material | null => {
      if (!mat.name.includes('WindowWall') || !(mat instanceof THREE.MeshStandardMaterial)) {
        return null;
      }
      const m = mat.clone();
      m.color.setHex(0xffffff);
      m.map = winMap;
      m.emissive.setHex(0xffffff);
      m.emissiveMap = winEmit;
      m.emissiveIntensity = 0.95;
      m.roughness = 0.28;
      m.metalness = 0.35;
      m.needsUpdate = true;
      return m;
    };

    mountInstancedTokyoProp('cyber_tower_a', towerATransforms, {
      castShadow: false,
      receiveShadow: false,
      namePrefix: 'tokyo-skyline-a',
      instanceColors: towerAColors,
      colorMaterialPattern: /WindowWall/,
      materialModifier: modifyTowerWindowMat,
    });
    mountInstancedTokyoProp('cyber_tower_b', towerBTransforms, {
      castShadow: false,
      receiveShadow: false,
      namePrefix: 'tokyo-skyline-b',
      instanceColors: towerBColors,
      colorMaterialPattern: /WindowWall/,
      materialModifier: modifyTowerWindowMat,
    });

    // 1-Draw-Call GPU Midnight Rain
    const gpuRain = createTokyoRainInstancedMesh();
    geometries.push(gpuRain.geometry);
    materials.push(gpuRain.material);
    instancedMeshes.push(gpuRain.mesh);
    animatedShaderMats.push(gpuRain.material);
    group.add(gpuRain.mesh);
  } else if (!isOrbital) {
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
      buildLandCurbsAndSkirtGeometry(renderSamples, SUNSET_CURB_PALETTE);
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

    // Instanced pine trees (clearance-checked via TrackMath)
    const treeTransforms: THREE.Matrix4[] = [];
    const sampleCount = 72;
    const treeDummy = new THREE.Object3D();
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
          treeDummy.position.set(candX, 0, candZ);
          treeDummy.rotation.set(0, (i * 1.37) % (Math.PI * 2), 0);
          treeDummy.scale.setScalar(0.85 + ((i * 13) % 7) * 0.1);
          treeDummy.updateMatrix();
          treeTransforms.push(treeDummy.matrix.clone());
        }
      }
    }

    if (treeTransforms.length > 0) {
      const mountFallbackTrees = () => {
        const trunkGeo = new THREE.CylinderGeometry(0.32, 0.45, 2.2, 6);
        trunkGeo.translate(0, 1.1, 0);
        const canopyGeo = new THREE.ConeGeometry(2.1, 5.4, 7);
        canopyGeo.translate(0, 4.4, 0);
        const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4226, roughness: 0.9 });
        const canopyMat = new THREE.MeshStandardMaterial({ color: 0x266b32, roughness: 0.82 });

        const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeTransforms.length);
        const canopyInst = new THREE.InstancedMesh(canopyGeo, canopyMat, treeTransforms.length);
        trunkInst.name = 'scenery-tree-trunks';
        canopyInst.name = 'scenery-tree-canopies';
        canopyInst.castShadow = true;
        canopyInst.receiveShadow = true;

        for (let i = 0; i < treeTransforms.length; i++) {
          trunkInst.setMatrixAt(i, treeTransforms[i]);
          canopyInst.setMatrixAt(i, treeTransforms[i]);
        }
        trunkInst.instanceMatrix.needsUpdate = true;
        canopyInst.instanceMatrix.needsUpdate = true;

        const treeGroup = new THREE.Group();
        treeGroup.add(trunkInst, canopyInst);
        return {
          treeGroup,
          dispose() {
            trunkInst.dispose();
            canopyInst.dispose();
            trunkGeo.dispose();
            canopyGeo.dispose();
            trunkMat.dispose();
            canopyMat.dispose();
          },
        };
      };

      const builtTrees = propLoader
        ? buildInstancedPropGroup(propLoader, 'pine_tree', treeTransforms, {
            castShadow: true,
            receiveShadow: true,
            namePrefix: 'scenery-pine-trees',
          })
        : null;

      if (builtTrees) {
        group.add(builtTrees.group);
        instancedMeshes.push(...builtTrees.instances);
      } else {
        const fbTrees = mountFallbackTrees();
        group.add(fbTrees.treeGroup);
        if (propLoader) {
          void propLoader.loadOne('pine_tree').then((loaded) => {
            if (disposed || !loaded) return;
            const inst = buildInstancedPropGroup(propLoader, 'pine_tree', treeTransforms, {
              castShadow: true,
              receiveShadow: true,
              namePrefix: 'scenery-pine-trees',
            });
            if (!inst) return;
            group.remove(fbTrees.treeGroup);
            fbTrees.dispose();
            group.add(inst.group);
            instancedMeshes.push(...inst.instances);
          });
        } else {
          instancedMeshes.push(...(fbTrees.treeGroup.children as THREE.InstancedMesh[]));
        }
      }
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
    instancedMeshes.push(postInst, capInst);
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

    // Spectator grandstand (Blender GLB with procedural fallback)
    const mountGrandstandGlb = (model: THREE.Group) => {
      model.name = 'spectator-grandstand';
      model.position.set(-22, 0, 2);
      model.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
      group.add(model);
    };

    const cachedStand = propLoader?.cloneProp('grandstand') ?? null;
    if (cachedStand) {
      mountGrandstandGlb(cachedStand);
    } else {
      const standGroup = new THREE.Group();
      standGroup.name = 'spectator-grandstand';
      standGroup.position.set(-22, 0, 2);
      const standBaseGeo = new THREE.BoxGeometry(7.5, 4.2, 28);
      const standRoofGeo = new THREE.BoxGeometry(8.8, 0.5, 29);
      const standTrimGeo = new THREE.BoxGeometry(0.4, 0.8, 28.2);
      const standBaseMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.8 });
      const standRoofMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.5 });
      const standTrimMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.45 });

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

      if (propLoader) {
        void propLoader.loadOne('grandstand').then((loaded) => {
          if (disposed || !loaded) return;
          const clone = propLoader.cloneProp('grandstand');
          if (!clone) return;
          group.remove(standGroup);
          standBaseGeo.dispose();
          standRoofGeo.dispose();
          standTrimGeo.dispose();
          standBaseMat.dispose();
          standRoofMat.dispose();
          standTrimMat.dispose();
          mountGrandstandGlb(clone);
        });
      } else {
        geometries.push(standBaseGeo, standRoofGeo, standTrimGeo);
        materials.push(standBaseMat, standRoofMat, standTrimMat);
      }
    }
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

    // Instanced structural tunnel support ribs (1 draw call)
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
    instancedMeshes.push(ribInst);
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

    // Custom Procedural Shader Planets
    const gasGiantGeo = new THREE.IcosahedronGeometry(36, 3);
    const ringGeo = new THREE.RingGeometry(46, 70, 48);
    ringGeo.rotateX(Math.PI / 2 - 0.35);
    const moonGeo = new THREE.IcosahedronGeometry(18, 3);
    const dwarfGeo = new THREE.IcosahedronGeometry(15, 2);
    geometries.push(gasGiantGeo, ringGeo, moonGeo, dwarfGeo);

    const gasGiantMat = createGasGiantShaderMaterial();
    const ringMat = createGasRingShaderMaterial();
    const moonMat = createIceMoonShaderMaterial();
    const dwarfMat = createDwarfPlanetShaderMaterial();
    materials.push(gasGiantMat, ringMat, moonMat, dwarfMat);
    animatedShaderMats.push(gasGiantMat, ringMat);

    const gasGiant = new THREE.Mesh(gasGiantGeo, gasGiantMat);
    gasGiant.name = 'orbital-gas-giant';
    gasGiant.position.set(-245, 66, -75);
    const gasRing = new THREE.Mesh(ringGeo, ringMat);
    gasRing.name = 'orbital-gas-rings';
    gasRing.position.copy(gasGiant.position);
    gasRing.rotation.z = 0.25;

    const cyanMoon = new THREE.Mesh(moonGeo, moonMat);
    cyanMoon.name = 'orbital-ice-moon';
    cyanMoon.position.set(255, 58, 95);

    const dwarfPlanet = new THREE.Mesh(dwarfGeo, dwarfMat);
    dwarfPlanet.name = 'orbital-dwarf-planet';
    dwarfPlanet.position.set(60, -52, 310);

    group.add(gasGiant, gasRing, cyanMoon, dwarfPlanet);

    // Instanced Blender Asteroid Rocks (>32m 3D clearance from tunnel)
    const asteroidTransforms: THREE.Matrix4[] = [];
    const astDummy = new THREE.Object3D();
    for (let i = 0; i < 120 && asteroidTransforms.length < 64; i++) {
      const t = (i * 0.61803398) % 1;
      const s = getTrackPointAtT(track, t);
      const side = i % 2 === 0 ? 1 : -1;
      const lat = (36 + ((i * 23) % 58)) * side;
      const vert = ((i * 37) % 50) - 25;
      const cand: Vec3 = {
        x: s.position.x + s.right.x * lat,
        y: s.position.y + vert,
        z: s.position.z + s.right.z * lat,
      };
      const q = queryClosestTrackPoint(track, cand);
      const dist3d = lengthVec3(subVec3(cand, q.point));
      if (dist3d >= 32) {
        astDummy.position.set(cand.x, cand.y, cand.z);
        astDummy.rotation.set((i * 0.7) % (Math.PI * 2), (i * 1.1) % (Math.PI * 2), 0);
        astDummy.scale.setScalar(1.6 + ((i * 11) % 7) * 0.55);
        astDummy.updateMatrix();
        asteroidTransforms.push(astDummy.matrix.clone());
      }
    }

    if (asteroidTransforms.length > 0) {
      const builtAsteroids = propLoader
        ? buildInstancedPropGroup(propLoader, 'asteroid_rock', asteroidTransforms, {
            castShadow: false,
            receiveShadow: false,
            namePrefix: 'orbital-asteroids',
          })
        : null;

      if (builtAsteroids) {
        group.add(builtAsteroids.group);
        instancedMeshes.push(...builtAsteroids.instances);
      } else {
        const astGeo = new THREE.DodecahedronGeometry(1.0, 0);
        const astMat = new THREE.MeshStandardMaterial({
          color: 0x64748b,
          roughness: 0.88,
          metalness: 0.12,
          flatShading: true,
        });
        const astInst = new THREE.InstancedMesh(astGeo, astMat, asteroidTransforms.length);
        astInst.name = 'orbital-asteroids';
        for (let i = 0; i < asteroidTransforms.length; i++) {
          astInst.setMatrixAt(i, asteroidTransforms[i]);
        }
        astInst.instanceMatrix.needsUpdate = true;
        group.add(astInst);

        if (propLoader) {
          void propLoader.loadOne('asteroid_rock').then((loaded) => {
            if (disposed || !loaded) return;
            const inst = buildInstancedPropGroup(propLoader, 'asteroid_rock', asteroidTransforms, {
              castShadow: false,
              receiveShadow: false,
              namePrefix: 'orbital-asteroids',
            });
            if (!inst) return;
            group.remove(astInst);
            astInst.dispose();
            astGeo.dispose();
            astMat.dispose();
            group.add(inst.group);
            instancedMeshes.push(...inst.instances);
          });
        } else {
          geometries.push(astGeo);
          materials.push(astMat);
          instancedMeshes.push(astInst);
        }
      }
    }

    // 6 Sci-Fi Orbital Beacon Landmarks outside the glass tube (3 instanced draw calls total!)
    const beaconTransforms: THREE.Matrix4[] = [];
    const beaconDummy = new THREE.Object3D();
    for (let i = 0; i < 6; i++) {
      const t = (i / 6 + 0.08) % 1;
      const s = getTrackPointAtT(track, t);
      const side = i % 2 === 0 ? 1 : -1;
      const cand: Vec3 = {
        x: s.position.x + s.right.x * side * 34,
        y: s.position.y - 6 + (i % 3) * 4,
        z: s.position.z + s.right.z * side * 34,
      };
      const q = queryClosestTrackPoint(track, cand);
      const dist3d = lengthVec3(subVec3(cand, q.point));
      if (dist3d >= 26) {
        beaconDummy.position.set(cand.x, cand.y, cand.z);
        beaconDummy.rotation.set(0.06 * side, i * 1.1, -0.05 * side);
        beaconDummy.scale.setScalar(1.35);
        beaconDummy.updateMatrix();
        beaconTransforms.push(beaconDummy.matrix.clone());
      }
    }

    if (beaconTransforms.length > 0 && propLoader) {
      const builtBeacons = buildInstancedPropGroup(propLoader, 'orbital_beacon', beaconTransforms, {
        castShadow: false,
        receiveShadow: false,
        namePrefix: 'orbital-beacons',
      });
      if (builtBeacons) {
        group.add(builtBeacons.group);
        instancedMeshes.push(...builtBeacons.instances);
      } else {
        void propLoader.loadOne('orbital_beacon').then((loaded) => {
          if (disposed || !loaded) return;
          const inst = buildInstancedPropGroup(propLoader, 'orbital_beacon', beaconTransforms, {
            castShadow: false,
            receiveShadow: false,
            namePrefix: 'orbital-beacons',
          });
          if (!inst) return;
          group.add(inst.group);
          instancedMeshes.push(...inst.instances);
        });
      }
    }
  }

  return {
    group,
    setEnergyPadsVisible(visible: boolean) {
      if (energyPadsMesh) {
        energyPadsMesh.visible = visible;
      }
    },
    update(timeSeconds: number, cameraPos?: Vec3) {
      for (const mat of animatedShaderMats) {
        if (mat.uniforms.uTime) {
          mat.uniforms.uTime.value = timeSeconds;
        }
        if (cameraPos && mat.uniforms.uCamPos) {
          mat.uniforms.uCamPos.value.set(cameraPos.x, cameraPos.y, cameraPos.z);
        }
      }
    },
    dispose() {
      disposed = true;
      for (const inst of instancedMeshes) {
        inst.dispose();
      }
      for (const geo of geometries) geo.dispose();
      for (const mat of materials) mat.dispose();
      for (const tex of textures) tex.dispose();
    },
  };
}
