import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export type PropId =
  | 'pine_tree'
  | 'grandstand'
  | 'start_gantry_sunset'
  | 'asteroid_rock'
  | 'orbital_beacon'
  | 'shock_mine'
  | 'homing_orb'
  | 'sandstone_arch'
  | 'desert_mesa'
  | 'saguaro_cactus'
  | 'desert_palm'
  | 'desert_boulder_cluster'
  | 'start_gantry_desert'
  | 'temple_arch'
  | 'jungle_tree'
  | 'stone_totem'
  | 'ruin_pillar'
  | 'giant_fern_cluster'
  | 'start_gantry_jungle'
  | 'temple_brazier'
  | 'temple_ziggurat'
  | 'torii_neon_gate'
  | 'start_gantry_tokyo'
  | 'cyber_tower_a'
  | 'cyber_tower_b'
  | 'highway_lamp'
  | 'holo_billboard';

export const PROP_IDS: readonly PropId[] = [
  'pine_tree',
  'grandstand',
  'start_gantry_sunset',
  'asteroid_rock',
  'orbital_beacon',
  'shock_mine',
  'homing_orb',
  'sandstone_arch',
  'desert_mesa',
  'saguaro_cactus',
  'desert_palm',
  'desert_boulder_cluster',
  'start_gantry_desert',
  'temple_arch',
  'jungle_tree',
  'stone_totem',
  'ruin_pillar',
  'giant_fern_cluster',
  'start_gantry_jungle',
  'temple_brazier',
  'temple_ziggurat',
  'torii_neon_gate',
  'start_gantry_tokyo',
  'cyber_tower_a',
  'cyber_tower_b',
  'highway_lamp',
  'holo_billboard',
];

export interface MeshPart {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  readonly localMatrix: THREE.Matrix4;
}

export class PropLoader {
  private readonly loader = new GLTFLoader();
  private readonly cache = new Map<PropId, THREE.Group>();
  private readonly inflight = new Map<PropId, Promise<THREE.Group | null>>();

  public getCached(id: PropId): THREE.Group | null {
    return this.cache.get(id) ?? null;
  }

  public async loadOne(id: PropId): Promise<THREE.Group | null> {
    const cached = this.cache.get(id);
    if (cached) return cached;

    const existing = this.inflight.get(id);
    if (existing) return existing;

    const url = `${import.meta.env.BASE_URL}assets/props/${id}.glb`;
    const promise = this.loader
      .loadAsync(url)
      .then((gltf) => {
        const root = gltf.scene;
        root.updateMatrixWorld(true);
        this.cache.set(id, root);
        return root;
      })
      .catch((err: unknown) => {
        console.warn(`[PropLoader] Failed to load ${url}; using fallback.`, err);
        return null;
      })
      .finally(() => {
        this.inflight.delete(id);
      });

    this.inflight.set(id, promise);
    return promise;
  }

  public async preloadAll(): Promise<void> {
    await Promise.all(PROP_IDS.map((id) => this.loadOne(id)));
  }

  public cloneProp(id: PropId): THREE.Group | null {
    const base = this.cache.get(id);
    if (!base) return null;
    return base.clone(true);
  }

  /** Extract individual Mesh parts with baked local transforms for InstancedMesh batching. */
  public extractMeshParts(id: PropId): MeshPart[] {
    const base = this.cache.get(id);
    if (!base) return [];
    base.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(base.matrixWorld).invert();
    const parts: MeshPart[] = [];
    base.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
        const localMatrix = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
        const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        if (mat instanceof THREE.Material) {
          parts.push({
            geometry: obj.geometry,
            material: mat,
            localMatrix,
          });
        }
      }
    });
    return parts;
  }

  public dispose(): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    for (const group of this.cache.values()) {
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (obj.geometry instanceof THREE.BufferGeometry && !geos.has(obj.geometry)) {
            geos.add(obj.geometry);
            obj.geometry.dispose();
          }
          const matList = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of matList) {
            if (mat instanceof THREE.Material && !mats.has(mat)) {
              mats.add(mat);
              mat.dispose();
            }
          }
        }
      });
    }
    this.cache.clear();
  }
}
