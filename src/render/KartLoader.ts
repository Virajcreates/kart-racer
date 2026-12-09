import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export type KartModelId = 'apex' | 'nova' | 'vex' | 'aegis' | 'kaze';

export const KART_MODEL_IDS: readonly KartModelId[] = ['apex', 'nova', 'vex', 'aegis', 'kaze'];

export interface LoadedKartNodes {
  readonly root: THREE.Group;
  readonly kartBody: THREE.Object3D;
  readonly driverRoot: THREE.Object3D;
  readonly wheelFL: THREE.Object3D;
  readonly wheelFR: THREE.Object3D;
  readonly wheelRL: THREE.Object3D;
  readonly wheelRR: THREE.Object3D;
  readonly exhaustL: THREE.Object3D;
  readonly exhaustR: THREE.Object3D;
  readonly geometries: readonly THREE.BufferGeometry[];
  readonly materials: readonly THREE.Material[];
}

export function getKartAssetKey(racerIdOrName: string): KartModelId {
  const lower = racerIdOrName.toLowerCase();
  if (lower.includes('nova')) return 'nova';
  if (lower.includes('vex')) return 'vex';
  if (lower.includes('aegis')) return 'aegis';
  if (lower.includes('kaze')) return 'kaze';
  return 'apex';
}

export function getKartAssetUrl(key: KartModelId): string {
  return `${import.meta.env.BASE_URL}assets/karts/${key}.glb`;
}

const REQUIRED_NODE_NAMES = [
  'Kart_Body',
  'Driver_Root',
  'Wheel_FL',
  'Wheel_FR',
  'Wheel_RL',
  'Wheel_RR',
  'Exhaust_L',
  'Exhaust_R',
] as const;

export class KartLoader {
  private readonly loader = new GLTFLoader();
  private readonly cache = new Map<KartModelId, THREE.Group>();
  private readonly inflight = new Map<KartModelId, Promise<THREE.Group | null>>();

  public async loadOne(key: KartModelId): Promise<THREE.Group | null> {
    const cached = this.cache.get(key);
    if (cached) return cached;

    const existingPromise = this.inflight.get(key);
    if (existingPromise) return existingPromise;

    const url = getKartAssetUrl(key);
    const promise = this.loader
      .loadAsync(url)
      .then((gltf) => {
        const scene = gltf.scene;
        const missing = REQUIRED_NODE_NAMES.filter((name) => !scene.getObjectByName(name));
        if (missing.length > 0) {
          console.warn(
            `[KartLoader] ${url} missing expected nodes (${missing.join(', ')}); keeping placeholder.`,
          );
          return null;
        }
        this.cache.set(key, scene);
        return scene;
      })
      .catch((err: unknown) => {
        console.warn(`[KartLoader] Failed to load ${url}; using procedural fallback.`, err);
        return null;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, promise);
    return promise;
  }

  public async loadAll(): Promise<Partial<Record<KartModelId, THREE.Group>>> {
    const entries = await Promise.all(
      KART_MODEL_IDS.map(async (key) => [key, await this.loadOne(key)] as const),
    );
    const result: Partial<Record<KartModelId, THREE.Group>> = {};
    for (const [key, scene] of entries) {
      if (scene) {
        result[key] = scene;
      }
    }
    return result;
  }

  public cloneKartModel(key: KartModelId): LoadedKartNodes | null {
    const base = this.cache.get(key);
    if (!base) return null;

    const root = base.clone(true);
    const kartBody = root.getObjectByName('Kart_Body');
    const driverRoot = root.getObjectByName('Driver_Root');
    const wheelFL = root.getObjectByName('Wheel_FL');
    const wheelFR = root.getObjectByName('Wheel_FR');
    const wheelRL = root.getObjectByName('Wheel_RL');
    const wheelRR = root.getObjectByName('Wheel_RR');
    const exhaustL = root.getObjectByName('Exhaust_L');
    const exhaustR = root.getObjectByName('Exhaust_R');

    if (
      !kartBody ||
      !driverRoot ||
      !wheelFL ||
      !wheelFR ||
      !wheelRL ||
      !wheelRR ||
      !exhaustL ||
      !exhaustR
    ) {
      return null;
    }

    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();

    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.renderOrder = 0;
        if (obj.geometry instanceof THREE.BufferGeometry) {
          geometries.add(obj.geometry);
        }
        const matList = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of matList) {
          if (mat instanceof THREE.Material) {
            materials.add(mat);
          }
        }
      }
    });

    return {
      root,
      kartBody,
      driverRoot,
      wheelFL,
      wheelFR,
      wheelRL,
      wheelRR,
      exhaustL,
      exhaustR,
      geometries: Array.from(geometries),
      materials: Array.from(materials),
    };
  }

  public dispose(): void {
    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    for (const scene of this.cache.values()) {
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (obj.geometry instanceof THREE.BufferGeometry && !disposedGeos.has(obj.geometry)) {
            disposedGeos.add(obj.geometry);
            obj.geometry.dispose();
          }
          const matList = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of matList) {
            if (mat instanceof THREE.Material && !disposedMats.has(mat)) {
              disposedMats.add(mat);
              mat.dispose();
            }
          }
        }
      });
    }
    this.cache.clear();
  }
}
