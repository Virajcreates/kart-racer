import { TRACKS_BY_ID, type TrackId } from '../config/tracks.ts';

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface TrackControlPoint {
  readonly position: Vec3;
  /** Banking angle in radians around the forward tangent (positive = right edge up). */
  readonly bank: number;
  /** Road width in meters at this control point. */
  readonly width: number;
}

export interface TrackSample {
  /** Normalized spline parameter in [0, 1). */
  readonly t: number;
  /** Arc-length distance from start/finish line in meters. */
  readonly s: number;
  readonly position: Vec3;
  readonly tangent: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly bank: number;
  readonly roadWidth: number;
}

export interface CheckpointPlane {
  readonly index: number;
  readonly t: number;
  readonly s: number;
  readonly center: Vec3;
  /** Unit forward vector along the track direction. */
  readonly normal: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly halfWidth: number;
}

export interface BoostPadZone {
  readonly id: number;
  readonly tStart: number;
  readonly tEnd: number;
  readonly tCenter: number;
  readonly lateralOffset: number;
  readonly width: number;
  readonly length: number;
  readonly center: Vec3;
  readonly tangent: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly speedMultiplier: number;
  readonly durationSeconds: number;
}

export interface EnergyPadZone {
  readonly id: number;
  readonly tStart: number;
  readonly tEnd: number;
  readonly tCenter: number;
  readonly lateralOffset: number;
  readonly width: number;
  readonly length: number;
  readonly center: Vec3;
  readonly tangent: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly cooldownReductionSeconds: number;
}

export interface ClosestTrackQuery {
  readonly t: number;
  readonly s: number;
  readonly point: Vec3;
  readonly tangent: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly bank: number;
  readonly roadWidth: number;
  /** Signed lateral distance along `right` from track centerline (meters). */
  readonly lateralOffset: number;
  /** Signed vertical distance along `up` from road surface (meters). */
  readonly verticalOffset: number;
  /** Absolute lateral distance from centerline (meters). */
  readonly distanceFromCenter: number;
  readonly isOffRoad: boolean;
  /** Positive distance past the road half-width (0 when on road). */
  readonly offRoadDepth: number;
}

export interface GridTransform {
  readonly slotIndex: number;
  readonly position: Vec3;
  readonly forward: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
}

export interface TrackData {
  readonly id: TrackId;
  readonly wallShoulderWidth: number;
  readonly hasOffRoadSlowdown: boolean;
  readonly controlPoints: readonly TrackControlPoint[];
  readonly samples: readonly TrackSample[];
  readonly totalLength: number;
  readonly defaultRoadWidth: number;
  readonly checkpoints: readonly CheckpointPlane[];
  readonly boostPads: readonly BoostPadZone[];
  readonly energyPads: readonly EnergyPadZone[];
}

export const DEFAULT_ROAD_WIDTH = 18;
const LUT_SAMPLE_COUNT = 512;

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function addVec3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function subVec3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scaleVec3(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function dotVec3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function lengthSqVec3(v: Vec3): number {
  return v.x * v.x + v.y * v.y + v.z * v.z;
}

export function lengthVec3(v: Vec3): number {
  return Math.sqrt(lengthSqVec3(v));
}

export function normalizeVec3(v: Vec3): Vec3 {
  const len = lengthVec3(v);
  if (len <= 1e-8) {
    return { x: 0, y: 0, z: -1 };
  }
  const inv = 1 / len;
  return { x: v.x * inv, y: v.y * inv, z: v.z * inv };
}

function wrapUnit(t: number): number {
  const r = t % 1;
  return r < 0 ? r + 1 : r;
}

function catmullRomScalar(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * u +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
  );
}

function catmullRomDerivativeScalar(
  p0: number,
  p1: number,
  p2: number,
  p3: number,
  u: number,
): number {
  const u2 = u * u;
  return (
    0.5 *
    ((-p0 + p2) +
      2 * (2 * p0 - 5 * p1 + 4 * p2 - p3) * u +
      3 * (-p0 + 3 * p1 - 3 * p2 + p3) * u2)
  );
}

interface PadSpec {
  readonly tCenter: number;
  readonly lateralOffset: number;
  readonly width: number;
  readonly length: number;
}

interface TrackBlueprint {
  readonly controlPoints: readonly TrackControlPoint[];
  readonly boostPadSpecs: readonly PadSpec[];
  readonly energyPadSpecs: readonly PadSpec[];
}

const SUNSET_CIRCUIT_BLUEPRINT: TrackBlueprint = {
  controlPoints: [
    // Main start/finish straight heading -Z
    { position: vec3(0, 0.35, 28), bank: 0, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(0, 0.35, -52), bank: 0, width: DEFAULT_ROAD_WIDTH },
    // Sweeping banked Turn 1 & 2 (right-handers)
    { position: vec3(38, 3.2, -112), bank: -0.15, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(106, 5.0, -110), bank: -0.16, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(142, 3.4, -52), bank: -0.11, width: DEFAULT_ROAD_WIDTH },
    // Mid-track chicane (left kink)
    { position: vec3(104, 2.2, 2), bank: 0.12, width: DEFAULT_ROAD_WIDTH },
    // Back banked sweeper returning to the main straight
    { position: vec3(136, 2.4, 66), bank: -0.14, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(94, 2.4, 120), bank: -0.16, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(34, 2.0, 128), bank: -0.12, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(0, 0.5, 92), bank: 0, width: DEFAULT_ROAD_WIDTH },
  ],
  boostPadSpecs: [
    { tCenter: 0.31, lateralOffset: -2.5, width: 4.5, length: 9.0 },
    { tCenter: 0.58, lateralOffset: 2.5, width: 4.5, length: 9.0 },
    { tCenter: 0.85, lateralOffset: 0.0, width: 5.0, length: 9.5 },
  ],
  energyPadSpecs: [
    { tCenter: 0.17, lateralOffset: 3.5, width: 4.0, length: 7.5 },
    { tCenter: 0.44, lateralOffset: -3.2, width: 4.0, length: 7.5 },
    { tCenter: 0.7, lateralOffset: -3.4, width: 4.0, length: 7.5 },
    { tCenter: 0.93, lateralOffset: 2.8, width: 4.0, length: 7.5 },
  ],
};

const ORBITAL_TUBE_BLUEPRINT: TrackBlueprint = {
  controlPoints: [
    // Sector 1: Start/Finish straight heading -Z -> Launch & Spiral Climb to +32m
    { position: vec3(0, 0, -64), bank: 0, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(14, 8, -130), bank: -0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(92, 21, -138), bank: -0.24, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(120, 31, -66), bank: -0.2, width: DEFAULT_ROAD_WIDTH },
    // Sector 2: High-altitude Skybridge Overpass directly above lower deck (+32m)
    { position: vec3(64, 32, -18), bank: -0.04, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(0, 32, 0), bank: 0, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-68, 32, 20), bank: 0.04, width: DEFAULT_ROAD_WIDTH },
    // Sector 3: Zero-G Dive back to 0m + Left-Right Drift S-Chicane & Hairpin
    { position: vec3(-132, 18, 62), bank: 0.22, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-128, 2, 132), bank: 0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-62, 0, 140), bank: -0.16, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-14, 0, 182), bank: 0.2, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(48, 0, 148), bank: 0.22, width: DEFAULT_ROAD_WIDTH },
    // Sector 4: Underpass Sprint at 0m passing underneath the +32m Skybridge
    { position: vec3(12, 0, 76), bank: 0.06, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(0, 0, 0), bank: 0, width: DEFAULT_ROAD_WIDTH },
  ],
  boostPadSpecs: [
    { tCenter: 0.11, lateralOffset: 0.0, width: 5.0, length: 9.5 },
    { tCenter: 0.32, lateralOffset: 0.0, width: 5.0, length: 9.5 },
    { tCenter: 0.89, lateralOffset: -3.0, width: 4.5, length: 9.0 },
    { tCenter: 0.95, lateralOffset: 3.0, width: 4.5, length: 9.0 },
  ],
  energyPadSpecs: [
    { tCenter: 0.19, lateralOffset: 4.0, width: 4.2, length: 7.5 },
    { tCenter: 0.51, lateralOffset: -4.0, width: 4.2, length: 7.5 },
    { tCenter: 0.64, lateralOffset: 4.0, width: 4.2, length: 7.5 },
    { tCenter: 0.77, lateralOffset: -4.0, width: 4.2, length: 7.5 },
  ],
};

const CANYON_MIRAGE_BLUEPRINT: TrackBlueprint = {
  controlPoints: [
    // Sector 1: Archway Launch Straight heading -Z
    { position: vec3(0, 0.35, 32), bank: 0, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(0, 0.35, -46), bank: 0, width: DEFAULT_ROAD_WIDTH },
    // Sector 2: Rolling Dune Crests (0m -> +13m smooth undulations)
    { position: vec3(26, 8.5, -106), bank: -0.14, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(85, 13.0, -120), bank: -0.16, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(140, 4.5, -86), bank: -0.14, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(168, 1.5, -26), bank: -0.12, width: DEFAULT_ROAD_WIDTH },
    // Sector 3: Red-Rock Canyon Switchbacks (left-right-left drift hairpins)
    { position: vec3(120, 4.0, 11), bank: 0.16, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(76, 7.2, -14), bank: 0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(58, 5.5, 38), bank: -0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(110, 2.2, 66), bank: -0.16, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(132, 0.8, 114), bank: 0.14, width: DEFAULT_ROAD_WIDTH },
    // Sector 4: Turquoise Oasis Horseshoe & Twin-Boost Finish Straight
    { position: vec3(86, 0.2, 156), bank: 0.16, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(20, 0.2, 148), bank: 0.14, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-12, 0.4, 102), bank: 0.08, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(0, 0.35, 68), bank: 0, width: DEFAULT_ROAD_WIDTH },
  ],
  boostPadSpecs: [
    { tCenter: 0.19, lateralOffset: 0.0, width: 5.0, length: 9.5 },
    { tCenter: 0.62, lateralOffset: -2.0, width: 4.5, length: 9.0 },
    { tCenter: 0.9, lateralOffset: -3.2, width: 4.5, length: 9.0 },
    { tCenter: 0.95, lateralOffset: 3.2, width: 4.5, length: 9.0 },
  ],
  energyPadSpecs: [
    { tCenter: 0.11, lateralOffset: 3.6, width: 4.0, length: 7.5 },
    { tCenter: 0.41, lateralOffset: -4.2, width: 4.0, length: 7.5 },
    { tCenter: 0.53, lateralOffset: 4.2, width: 4.0, length: 7.5 },
    { tCenter: 0.77, lateralOffset: -4.2, width: 4.2, length: 7.5 },
  ],
};

const TEMPLE_CANOPY_BLUEPRINT: TrackBlueprint = {
  controlPoints: [
    // Sector 1: Shaded Temple Colonnade (+4m) heading -Z along X = -12
    { position: vec3(-12, 4.0, 84), bank: 0, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-12, 4.0, -4), bank: 0, width: DEFAULT_ROAD_WIDTH },
    // Sector 2: Stepped Ziggurat Spiral Climb (+4m -> +26m CCW coil around Ziggurat at (44, -64))
    { position: vec3(48, 8.2, 8), bank: 0.14, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(120, 13.8, -64), bank: 0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(48, 20.0, -138), bank: 0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-38, 24.8, -124), bank: 0.16, width: DEFAULT_ROAD_WIDTH },
    // Sector 3: Treetop Stone Viaduct (+26m suspended above jungle canopy)
    { position: vec3(-94, 26.0, -62), bank: 0.04, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-100, 26.0, 28), bank: 0, width: DEFAULT_ROAD_WIDTH },
    // Sector 4: Waterfall Gorge Plunge & Flooded Temple Plaza (+26m -> 0.2m -> +4m)
    { position: vec3(-126, 16.5, 102), bank: 0.16, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-142, 2.5, 166), bank: 0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-76, 0.2, 196), bank: 0.1, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-12, 0.2, 182), bank: 0.14, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(-12, 3.4, 128), bank: 0, width: DEFAULT_ROAD_WIDTH },
  ],
  boostPadSpecs: [
    { tCenter: 0.06, lateralOffset: 0.0, width: 5.0, length: 9.5 },
    { tCenter: 0.27, lateralOffset: -1.5, width: 5.0, length: 9.5 },
    { tCenter: 0.54, lateralOffset: 1.5, width: 5.0, length: 9.5 },
    { tCenter: 0.78, lateralOffset: -2.0, width: 4.5, length: 9.0 },
  ],
  energyPadSpecs: [
    { tCenter: 0.19, lateralOffset: 4.0, width: 4.0, length: 7.5 },
    { tCenter: 0.41, lateralOffset: -4.0, width: 4.0, length: 7.5 },
    { tCenter: 0.67, lateralOffset: 4.2, width: 4.0, length: 7.5 },
    { tCenter: 0.87, lateralOffset: -4.0, width: 4.2, length: 7.5 },
  ],
};

const NEO_TOKYO_DRIFT_BLUEPRINT: TrackBlueprint = {
  controlPoints: [
    // Sector 1: Torii Expressway Launch (+8m flat straight heading -Z along X = 0)
    { position: vec3(0, 8.0, 20), bank: 0, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(0, 8.0, -70), bank: 0, width: DEFAULT_ROAD_WIDTH },
    // Sector 2: Wangan Skyline Sweeper (+8m -> +16m)
    { position: vec3(28, 11.2, -135), bank: -0.14, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(95, 15.0, -162), bank: -0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(168, 16.0, -125), bank: -0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(195, 12.5, -52), bank: -0.15, width: DEFAULT_ROAD_WIDTH },
    // Sector 3: Shibuya Neon Hairpin District (+12.5m -> +2m street-level double-hairpin)
    { position: vec3(190, 4.5, 36), bank: 0.06, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(166, 2.0, 108), bank: -0.16, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(118, 2.0, 106), bank: -0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(118, 2.0, 38), bank: 0.16, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(68, 2.2, 34), bank: 0.18, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(68, 2.5, 108), bank: -0.14, width: DEFAULT_ROAD_WIDTH },
    // Sector 4: Overpass Climb & Twin-Boost Finish Straight (+2.5m -> +8m)
    { position: vec3(22, 5.2, 134), bank: -0.12, width: DEFAULT_ROAD_WIDTH },
    { position: vec3(0, 8.0, 82), bank: 0, width: DEFAULT_ROAD_WIDTH },
  ],
  boostPadSpecs: [
    // Wangan Skyline Sweeper boost launch
    { tCenter: 0.25, lateralOffset: 0.0, width: 5.0, length: 9.5 },
    // Shibuya back-straight boost between hairpins
    { tCenter: 0.62, lateralOffset: 0.0, width: 4.5, length: 9.0 },
    // Twin-boost finish straight
    { tCenter: 0.91, lateralOffset: -3.0, width: 4.5, length: 9.0 },
    { tCenter: 0.96, lateralOffset: 3.0, width: 4.5, length: 9.0 },
  ],
  energyPadSpecs: [
    // Inside apex of Wangan exit
    { tCenter: 0.38, lateralOffset: 4.2, width: 4.0, length: 7.5 },
    // Risky inside apex of Hairpin 1
    { tCenter: 0.54, lateralOffset: 4.4, width: 4.0, length: 7.5 },
    // Risky inside apex of Hairpin 2
    { tCenter: 0.72, lateralOffset: -4.4, width: 4.0, length: 7.5 },
    // Overpass climb entry
    { tCenter: 0.84, lateralOffset: 3.8, width: 4.0, length: 7.5 },
  ],
};

const BLUEPRINTS_BY_ID: Record<TrackId, TrackBlueprint> = {
  sunset_circuit: SUNSET_CIRCUIT_BLUEPRINT,
  orbital_tube: ORBITAL_TUBE_BLUEPRINT,
  canyon_mirage: CANYON_MIRAGE_BLUEPRINT,
  temple_canopy: TEMPLE_CANOPY_BLUEPRINT,
  neo_tokyo_drift: NEO_TOKYO_DRIFT_BLUEPRINT,
};

function evaluateRawSpline(
  controlPoints: readonly TrackControlPoint[],
  t: number,
): Omit<TrackSample, 's'> {
  const n = controlPoints.length;
  const wrapped = wrapUnit(t);
  const scaled = wrapped * n;
  const seg = Math.floor(scaled) % n;
  const u = scaled - Math.floor(scaled);

  const p0 = controlPoints[(seg - 1 + n) % n];
  const p1 = controlPoints[seg];
  const p2 = controlPoints[(seg + 1) % n];
  const p3 = controlPoints[(seg + 2) % n];

  const position: Vec3 = {
    x: catmullRomScalar(p0.position.x, p1.position.x, p2.position.x, p3.position.x, u),
    y: catmullRomScalar(p0.position.y, p1.position.y, p2.position.y, p3.position.y, u),
    z: catmullRomScalar(p0.position.z, p1.position.z, p2.position.z, p3.position.z, u),
  };

  const rawTangent: Vec3 = {
    x: catmullRomDerivativeScalar(
      p0.position.x,
      p1.position.x,
      p2.position.x,
      p3.position.x,
      u,
    ),
    y: catmullRomDerivativeScalar(
      p0.position.y,
      p1.position.y,
      p2.position.y,
      p3.position.y,
      u,
    ),
    z: catmullRomDerivativeScalar(
      p0.position.z,
      p1.position.z,
      p2.position.z,
      p3.position.z,
      u,
    ),
  };

  const bank = catmullRomScalar(p0.bank, p1.bank, p2.bank, p3.bank, u);
  const roadWidth = catmullRomScalar(p0.width, p1.width, p2.width, p3.width, u);

  const tangent = normalizeVec3(rawTangent);
  const worldUp: Vec3 = { x: 0, y: 1, z: 0 };
  const flatRight = normalizeVec3(crossVec3(tangent, worldUp));
  const flatUp = normalizeVec3(crossVec3(flatRight, tangent));

  const cosB = Math.cos(bank);
  const sinB = Math.sin(bank);
  const right = normalizeVec3(addVec3(scaleVec3(flatRight, cosB), scaleVec3(flatUp, sinB)));
  const up = normalizeVec3(crossVec3(right, tangent));

  return {
    t: wrapped,
    position,
    tangent,
    right,
    up,
    bank,
    roadWidth,
  };
}

function buildTrackSamples(
  controlPoints: readonly TrackControlPoint[],
  sampleCount: number,
): { samples: TrackSample[]; totalLength: number } {
  const rawSamples: Array<Omit<TrackSample, 's'>> = [];
  for (let i = 0; i < sampleCount; i++) {
    rawSamples.push(evaluateRawSpline(controlPoints, i / sampleCount));
  }

  const samples: TrackSample[] = [];
  let accumLength = 0;
  for (let i = 0; i < sampleCount; i++) {
    if (i > 0) {
      accumLength += lengthVec3(subVec3(rawSamples[i].position, rawSamples[i - 1].position));
    }
    samples.push({
      ...rawSamples[i],
      s: accumLength,
    });
  }

  const closingDist = lengthVec3(
    subVec3(rawSamples[0].position, rawSamples[sampleCount - 1].position),
  );
  const totalLength = accumLength + closingDist;

  return { samples, totalLength };
}

function buildCheckpoints(
  trackSamples: readonly TrackSample[],
  totalLength: number,
): CheckpointPlane[] {
  const checkpointCount = 6;
  const checkpoints: CheckpointPlane[] = [];
  for (let i = 0; i < checkpointCount; i++) {
    const t = i / checkpointCount;
    const sample = sampleFromLutByT(trackSamples, t);
    checkpoints.push({
      index: i,
      t,
      s: t * totalLength,
      center: sample.position,
      normal: sample.tangent,
      right: sample.right,
      up: sample.up,
      halfWidth: sample.roadWidth * 0.5 + 2.0,
    });
  }
  return checkpoints;
}

function buildBoostPads(
  controlPoints: readonly TrackControlPoint[],
  totalLength: number,
  specs: readonly PadSpec[],
): BoostPadZone[] {
  return specs.map((spec, id) => {
    const halfT = (spec.length * 0.5) / totalLength;
    const sample = evaluateRawSpline(controlPoints, spec.tCenter);
    const center = addVec3(sample.position, scaleVec3(sample.right, spec.lateralOffset));
    return {
      id,
      tStart: wrapUnit(spec.tCenter - halfT),
      tEnd: wrapUnit(spec.tCenter + halfT),
      tCenter: spec.tCenter,
      lateralOffset: spec.lateralOffset,
      width: spec.width,
      length: spec.length,
      center,
      tangent: sample.tangent,
      right: sample.right,
      up: sample.up,
      speedMultiplier: 1.45,
      durationSeconds: 1.2,
    };
  });
}

function buildEnergyPads(
  controlPoints: readonly TrackControlPoint[],
  totalLength: number,
  specs: readonly PadSpec[],
): EnergyPadZone[] {
  return specs.map((spec, id) => {
    const halfT = (spec.length * 0.5) / totalLength;
    const sample = evaluateRawSpline(controlPoints, spec.tCenter);
    const center = addVec3(sample.position, scaleVec3(sample.right, spec.lateralOffset));
    return {
      id,
      tStart: wrapUnit(spec.tCenter - halfT),
      tEnd: wrapUnit(spec.tCenter + halfT),
      tCenter: spec.tCenter,
      lateralOffset: spec.lateralOffset,
      width: spec.width,
      length: spec.length,
      center,
      tangent: sample.tangent,
      right: sample.right,
      up: sample.up,
      cooldownReductionSeconds: 3.0,
    };
  });
}

function lerpVec3(a: Vec3, b: Vec3, alpha: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
    z: a.z + (b.z - a.z) * alpha,
  };
}

function sampleFromLutByT(samples: readonly TrackSample[], t: number): TrackSample {
  const n = samples.length;
  const wrapped = wrapUnit(t);
  const scaled = wrapped * n;
  const idx0 = Math.floor(scaled) % n;
  const idx1 = (idx0 + 1) % n;
  const alpha = scaled - Math.floor(scaled);
  const a = samples[idx0];
  const b = samples[idx1];

  const tangent = normalizeVec3(lerpVec3(a.tangent, b.tangent, alpha));
  const right = normalizeVec3(lerpVec3(a.right, b.right, alpha));
  const up = normalizeVec3(crossVec3(right, tangent));

  return {
    t: wrapped,
    s: a.s + (b.s >= a.s ? b.s - a.s : 0) * alpha,
    position: lerpVec3(a.position, b.position, alpha),
    tangent,
    right,
    up,
    bank: a.bank + (b.bank - a.bank) * alpha,
    roadWidth: a.roadWidth + (b.roadWidth - a.roadWidth) * alpha,
  };
}

export function createTrack(trackId: TrackId = 'sunset_circuit'): TrackData {
  const meta = TRACKS_BY_ID[trackId] ?? TRACKS_BY_ID.sunset_circuit;
  const blueprint = BLUEPRINTS_BY_ID[meta.id];
  const { samples, totalLength } = buildTrackSamples(
    blueprint.controlPoints,
    LUT_SAMPLE_COUNT,
  );
  const checkpoints = buildCheckpoints(samples, totalLength);
  const boostPads = buildBoostPads(
    blueprint.controlPoints,
    totalLength,
    blueprint.boostPadSpecs,
  );
  const energyPads = buildEnergyPads(
    blueprint.controlPoints,
    totalLength,
    blueprint.energyPadSpecs,
  );

  return {
    id: meta.id,
    wallShoulderWidth: meta.wallShoulderWidth,
    hasOffRoadSlowdown: meta.hasOffRoadSlowdown,
    controlPoints: blueprint.controlPoints,
    samples,
    totalLength,
    defaultRoadWidth: DEFAULT_ROAD_WIDTH,
    checkpoints,
    boostPads,
    energyPads,
  };
}

export function createDefaultTrack(): TrackData {
  return createTrack('sunset_circuit');
}

export function getTrackPointAtT(track: TrackData, t: number): TrackSample {
  const raw = evaluateRawSpline(track.controlPoints, t);
  const lutSample = sampleFromLutByT(track.samples, t);
  return {
    ...raw,
    s: lutSample.s,
  };
}

export function getTrackPointAtDistance(track: TrackData, distanceMeters: number): TrackSample {
  const len = track.totalLength;
  const wrappedS = ((distanceMeters % len) + len) % len;
  const samples = track.samples;
  const n = samples.length;

  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (samples[mid].s <= wrappedS) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const a = samples[lo];
  const b = samples[(lo + 1) % n];
  const segLen = lo === n - 1 ? len - a.s : b.s - a.s;
  const alpha = segLen > 1e-6 ? (wrappedS - a.s) / segLen : 0;
  const t0 = lo / n;
  const t = wrapUnit(t0 + alpha / n);
  return {
    ...evaluateRawSpline(track.controlPoints, t),
    s: wrappedS,
  };
}

export function getRoadWidthAtT(track: TrackData, t: number): number {
  return evaluateRawSpline(track.controlPoints, t).roadWidth;
}

function projectOntoTrackNeighborhood(
  samples: readonly TrackSample[],
  pos: Vec3,
  centerIdx: number,
  initialDistSq: number,
): { bestT: number; minProjDistSq: number } {
  const n = samples.length;
  const prevIdx = (centerIdx - 1 + n) % n;
  const nextIdx = (centerIdx + 1) % n;
  const candidateSegs = [
    [prevIdx, centerIdx],
    [centerIdx, nextIdx],
  ] as const;

  let bestT = centerIdx / n;
  let minProjDistSq = initialDistSq;

  for (const [iA, iB] of candidateSegs) {
    const a = samples[iA].position;
    const b = samples[iB].position;
    const ab = subVec3(b, a);
    const abLenSq = lengthSqVec3(ab);
    if (abLenSq <= 1e-8) continue;
    const ap = subVec3(pos, a);
    const u = Math.max(0, Math.min(1, dotVec3(ap, ab) / abLenSq));
    const proj = addVec3(a, scaleVec3(ab, u));
    const distSq = lengthSqVec3(subVec3(pos, proj));
    if (distSq < minProjDistSq) {
      minProjDistSq = distSq;
      bestT = wrapUnit((iA + u) / n);
    }
  }

  return { bestT, minProjDistSq };
}

const LOCAL_QUERY_HALF_WINDOW_T = 0.08;
const LOCAL_QUERY_FALLBACK_DIST_SQ = 22 * 22;

export function queryClosestTrackPoint(
  track: TrackData,
  pos: Vec3,
  hintT?: number,
): ClosestTrackQuery {
  const samples = track.samples;
  const n = samples.length;

  let bestT = 0;
  let resolvedLocally = false;

  if (hintT !== undefined && Number.isFinite(hintT)) {
    const centerIdx = Math.round(wrapUnit(hintT) * n) % n;
    const halfSpan = Math.ceil(LOCAL_QUERY_HALF_WINDOW_T * n);
    let localBestIdx = centerIdx;
    let localBestDistSq = Infinity;

    for (let offset = -halfSpan; offset <= halfSpan; offset++) {
      const idx = (centerIdx + offset + n) % n;
      const dSq = lengthSqVec3(subVec3(pos, samples[idx].position));
      if (dSq < localBestDistSq) {
        localBestDistSq = dSq;
        localBestIdx = idx;
      }
    }

    const projected = projectOntoTrackNeighborhood(samples, pos, localBestIdx, localBestDistSq);
    if (projected.minProjDistSq <= LOCAL_QUERY_FALLBACK_DIST_SQ) {
      bestT = projected.bestT;
      resolvedLocally = true;
    }
  }

  if (!resolvedLocally) {
    let bestIdx = 0;
    let bestDistSq = Infinity;
    for (let i = 0; i < n; i++) {
      const dSq = lengthSqVec3(subVec3(pos, samples[i].position));
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    bestT = projectOntoTrackNeighborhood(samples, pos, bestIdx, bestDistSq).bestT;
  }

  const sample = getTrackPointAtT(track, bestT);
  const delta = subVec3(pos, sample.position);
  const lateralOffset = dotVec3(delta, sample.right);
  const verticalOffset = dotVec3(delta, sample.up);
  const distanceFromCenter = Math.abs(lateralOffset);
  const halfWidth = sample.roadWidth * 0.5;
  const offRoadDepth = Math.max(0, distanceFromCenter - halfWidth);

  return {
    t: sample.t,
    s: sample.s,
    point: sample.position,
    tangent: sample.tangent,
    right: sample.right,
    up: sample.up,
    bank: sample.bank,
    roadWidth: sample.roadWidth,
    lateralOffset,
    verticalOffset,
    distanceFromCenter,
    isOffRoad: offRoadDepth > 0,
    offRoadDepth,
  };
}

export function isOffRoad(track: TrackData, pos: Vec3): boolean {
  return queryClosestTrackPoint(track, pos).isOffRoad;
}

export function queryBoostPad(track: TrackData, pos: Vec3): BoostPadZone | null {
  for (const pad of track.boostPads) {
    const delta = subVec3(pos, pad.center);
    const along = dotVec3(delta, pad.tangent);
    const across = dotVec3(delta, pad.right);
    const vertical = dotVec3(delta, pad.up);
    if (
      Math.abs(along) <= pad.length * 0.5 &&
      Math.abs(across) <= pad.width * 0.5 &&
      Math.abs(vertical) <= 2.5
    ) {
      return pad;
    }
  }
  return null;
}

export function queryEnergyPad(track: TrackData, pos: Vec3): EnergyPadZone | null {
  for (const pad of track.energyPads) {
    const delta = subVec3(pos, pad.center);
    const along = dotVec3(delta, pad.tangent);
    const across = dotVec3(delta, pad.right);
    const vertical = dotVec3(delta, pad.up);
    if (
      Math.abs(along) <= pad.length * 0.5 &&
      Math.abs(across) <= pad.width * 0.5 &&
      Math.abs(vertical) <= 2.5
    ) {
      return pad;
    }
  }
  return null;
}

export function getStartGridTransform(track: TrackData, slotIndex: number): GridTransform {
  const row = Math.floor(slotIndex / 2);
  const col = slotIndex % 2;
  const isTrailingCenter = slotIndex === 4;
  const backMeters = 6.5 + row * 6.0 + (isTrailingCenter ? 0 : col * 1.6);
  const lateralMeters = isTrailingCenter ? 0.0 : col === 0 ? -3.4 : 3.4;

  const sample = getTrackPointAtDistance(track, track.totalLength - backMeters);
  const position = addVec3(sample.position, scaleVec3(sample.right, lateralMeters));

  return {
    slotIndex,
    position,
    forward: sample.tangent,
    right: sample.right,
    up: sample.up,
  };
}
