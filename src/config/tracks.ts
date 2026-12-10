export type TrackId = 'sunset_circuit' | 'orbital_tube' | 'canyon_mirage' | 'temple_canopy';

export interface TrackMeta {
  readonly id: TrackId;
  readonly name: string;
  readonly theme: TrackId;
  readonly subtitle: string;
  readonly accentColor: string;
  readonly lengthLabel: string;
  readonly wallShoulderWidth: number;
  readonly hasOffRoadSlowdown: boolean;
}

export const TRACK_CATALOG: readonly TrackMeta[] = [
  {
    id: 'sunset_circuit',
    name: 'Sunset Circuit',
    theme: 'sunset_circuit',
    subtitle: 'Sunny Asphalt & Banked Corners',
    accentColor: '#fbbf24',
    lengthLabel: '~683 m',
    wallShoulderWidth: 2.0,
    hasOffRoadSlowdown: true,
  },
  {
    id: 'orbital_tube',
    name: 'Orbital Tube',
    theme: 'orbital_tube',
    subtitle: '3D Figure-8 Space Overpass',
    accentColor: '#00f5ff',
    lengthLabel: '~1,030 m',
    wallShoulderWidth: 1.5,
    hasOffRoadSlowdown: false,
  },
  {
    id: 'canyon_mirage',
    name: 'Canyon Mirage',
    theme: 'canyon_mirage',
    subtitle: 'Sun-Baked Canyon Switchbacks & Oasis',
    accentColor: '#f59e0b',
    lengthLabel: '~893 m',
    wallShoulderWidth: 2.5,
    hasOffRoadSlowdown: true,
  },
  {
    id: 'temple_canopy',
    name: 'Temple Canopy',
    theme: 'temple_canopy',
    subtitle: 'Ziggurat Spiral Climb & Flooded Gorge',
    accentColor: '#10b981',
    lengthLabel: '~1,021 m',
    wallShoulderWidth: 2.2,
    hasOffRoadSlowdown: true,
  },
];

export const TRACKS_BY_ID: Record<TrackId, TrackMeta> = {
  sunset_circuit: TRACK_CATALOG[0],
  orbital_tube: TRACK_CATALOG[1],
  canyon_mirage: TRACK_CATALOG[2],
  temple_canopy: TRACK_CATALOG[3],
};
