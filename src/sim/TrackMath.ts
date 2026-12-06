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

const DEFAULT_CONTROL_POINTS: readonly TrackControlPoint[] = [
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
];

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

function buildCheckpoints(trackSamples: readonly TrackSample[], totalLength: number): CheckpointPlane[] {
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

interface BoostPadSpec {
  readonly tCenter: number;
  readonly lateralOffset: number;
  readonly width: number;
  readonly length: number;
}

const BOOST_PAD_SPECS: readonly BoostPadSpec[] = [
  // Pad 0: End of Turn 2 exit onto the back chicane approach
  { tCenter: 0.31, lateralOffset: -2.5, width: 4.5, length: 9.0 },
  // Pad 1: Mid-circuit back straight after chicane
  { tCenter: 0.58, lateralOffset: 2.5, width: 4.5, length: 9.0 },
  // Pad 2: Final corner exit onto the main straight
  { tCenter: 0.85, lateralOffset: 0.0, width: 5.0, length: 9.5 },
];

const ENERGY_PAD_SPECS: readonly BoostPadSpec[] = [
  { tCenter: 0.17, lateralOffset: 3.5, width: 4.0, length: 7.5 },
  { tCenter: 0.44, lateralOffset: -3.2, width: 4.0, length: 7.5 },
  { tCenter: 0.7, lateralOffset: -3.4, width: 4.0, length: 7.5 },
  { tCenter: 0.93, lateralOffset: 2.8, width: 4.0, length: 7.5 },
];

function buildEnergyPads(
  controlPoints: readonly TrackControlPoint[],
  totalLength: number,
): EnergyPadZone[] {
  return ENERGY_PAD_SPECS.map((spec, id) => {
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

function buildBoostPads(
  controlPoints: readonly TrackControlPoint[],
  totalLength: number,
): BoostPadZone[] {
  return BOOST_PAD_SPECS.map((spec, id) => {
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

export function createDefaultTrack(): TrackData {
  const controlPoints = DEFAULT_CONTROL_POINTS;
  const { samples, totalLength } = buildTrackSamples(controlPoints, LUT_SAMPLE_COUNT);
  const checkpoints = buildCheckpoints(samples, totalLength);
  const boostPads = buildBoostPads(controlPoints, totalLength);
  const energyPads = buildEnergyPads(controlPoints, totalLength);

  return {
    controlPoints,
    samples,
    totalLength,
    defaultRoadWidth: DEFAULT_ROAD_WIDTH,
    checkpoints,
    boostPads,
    energyPads,
  };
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

export function queryClosestTrackPoint(track: TrackData, pos: Vec3): ClosestTrackQuery {
  const samples = track.samples;
  const n = samples.length;

  let bestIdx = 0;
  let bestDistSq = Infinity;
  for (let i = 0; i < n; i++) {
    const d = subVec3(pos, samples[i].position);
    const dSq = lengthSqVec3(d);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }

  // Refine along the best neighboring segment by projecting onto tangent
  const prevIdx = (bestIdx - 1 + n) % n;
  const nextIdx = (bestIdx + 1) % n;
  const candidateSegs = [
    [prevIdx, bestIdx],
    [bestIdx, nextIdx],
  ] as const;

  let bestT = bestIdx / n;
  let minProjDistSq = bestDistSq;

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
  // Staggered 2x2 starting grid behind the start/finish line (t = 0)
  const row = Math.floor(slotIndex / 2);
  const col = slotIndex % 2;
  const backMeters = 6.5 + row * 6.0;
  const lateralMeters = col === 0 ? -3.2 : 3.2;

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
