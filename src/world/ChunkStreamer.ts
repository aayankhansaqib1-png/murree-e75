import * as THREE from 'three';
import { MAP_SCALE, SpawnDirection } from '../types';

export interface ActiveChunkWindow {
  currentChunk: number;
  direction: SpawnDirection;
  minVisibleChunk: number;
  maxVisibleChunk: number;
}

interface SpatialChunkEntry {
  obj: THREE.Object3D;
  chunkIndex: number;
  boundingSphere: THREE.Sphere;
  customMaxDist?: number;
}

/**
 * True Forward-Only View-Cone & Spatial Frustum Culling Controller (Zero Per-Frame GC):
 *  - Precomputes exact world bounding spheres (`center`, `radius`) for every road chunk, guardrail chunk,
 *    terrain chunk, prop chunk (`InstancedMesh` pools), overpass, gantry, and starting bay.
 *  - Every frame, hides any chunk (`visible = false`) if:
 *      1. Behind the camera: `toChunk.dot(camForward) < -sphere.radius - 12`, OR
 *      2. Farther than active draw distance: `dist > (isMobile ? 280 : 420) + sphere.radius`, OR
 *      3. Outside Three.js camera view frustum: `!frustum.intersectsSphere(sphere)`
 *    so geometry behind or outside view is NEVER submitted to the GPU!
 */
export class ChunkStreamer {
  private readonly splinePoints: [number, number, number][];
  private readonly chunkSize: number;
  private readonly chunkCount: number;
  private readonly entries: SpatialChunkEntry[] = [];

  private lastSplineIdx = 0;
  private activeWindow: ActiveChunkWindow;

  // Zero-GC scratch objects
  private readonly roadTangent = new THREE.Vector3();
  private readonly camPos = new THREE.Vector3();
  private readonly camForward = new THREE.Vector3();
  private readonly toChunk = new THREE.Vector3();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();
  private readonly tmpBox = new THREE.Box3();

  constructor(
    splinePoints: [number, number, number][],
    chunkSize: number,
    chunkCount: number
  ) {
    this.splinePoints = splinePoints;
    this.chunkSize = Math.max(1, chunkSize);
    this.chunkCount = Math.max(1, chunkCount);
    this.activeWindow = {
      currentChunk: 0,
      direction: 'uphill',
      minVisibleChunk: 0,
      maxVisibleChunk: Math.min(this.chunkCount - 1, 3),
    };
  }

  public registerChunkObject(
    chunkIndex: number,
    obj: THREE.Object3D,
    customMaxDist?: number
  ): void {
    const idx = Math.max(0, Math.min(this.chunkCount - 1, chunkIndex));
    obj.updateWorldMatrix(true, true);
    this.tmpBox.setFromObject(obj);
    const sphere = new THREE.Sphere();
    if (!this.tmpBox.isEmpty()) {
      this.tmpBox.getBoundingSphere(sphere);
    } else {
      const stationStep = 4.0 * MAP_SCALE;
      const midStation = Math.min(
        this.splinePoints.length - 1,
        Math.max(0, Math.floor(((idx + 0.5) * this.chunkSize) / stationStep))
      );
      const p = this.splinePoints[midStation] ?? [0, 0, 0];
      sphere.set(new THREE.Vector3(p[0], p[1], p[2]), this.chunkSize * 0.65);
    }

    this.entries.push({
      obj,
      chunkIndex: idx,
      boundingSphere: sphere,
      customMaxDist,
    });
  }

  public forceFullRescan(): void {
    this.lastSplineIdx = 0;
  }

  public update(
    camera: THREE.PerspectiveCamera,
    carPos: THREE.Vector3,
    carForward: THREE.Vector3,
    fallbackDirection: SpawnDirection,
    isMobile: boolean
  ): ActiveChunkWindow {
    const n = this.splinePoints.length;
    if (n > 0) {
      let bestIdx = this.lastSplineIdx;
      let bestDistSq = Infinity;
      const localRadius = 55;
      const lo = Math.max(0, this.lastSplineIdx - localRadius);
      const hi = Math.min(n - 1, this.lastSplineIdx + localRadius);

      for (let i = lo; i <= hi; i++) {
        const p = this.splinePoints[i];
        const dx = p[0] - carPos.x;
        const dy = p[1] - carPos.y;
        const dz = p[2] - carPos.z;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
        }
      }

      if (bestDistSq > 45 * 45) {
        bestDistSq = Infinity;
        for (let i = 0; i < n; i++) {
          const p = this.splinePoints[i];
          const dx = p[0] - carPos.x;
          const dy = p[1] - carPos.y;
          const dz = p[2] - carPos.z;
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = i;
          }
        }
      }

      this.lastSplineIdx = bestIdx;
      const sMeters = bestIdx * (4.0 * MAP_SCALE);
      const currentChunk = Math.max(
        0,
        Math.min(this.chunkCount - 1, Math.floor(sMeters / this.chunkSize))
      );

      const pPrev = this.splinePoints[Math.max(0, bestIdx - 1)];
      const pNext = this.splinePoints[Math.min(n - 1, bestIdx + 1)];
      this.roadTangent
        .set(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2])
        .normalize();

      const headingDot = carForward.dot(this.roadTangent);
      const direction: SpawnDirection =
        headingDot > 0.15 ? 'uphill' : headingDot < -0.15 ? 'downhill' : fallbackDirection;

      this.activeWindow.currentChunk = currentChunk;
      this.activeWindow.direction = direction;
    }

    // Strict Per-Frame Forward View-Cone + Draw-Distance + Frustum Culling!
    camera.updateMatrixWorld();
    camera.getWorldPosition(this.camPos);
    camera.getWorldDirection(this.camForward);
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const defaultMaxDrawDist = isMobile ? 320 : 480;
    let minVis = this.chunkCount - 1;
    let maxVis = 0;

    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      const sphere = entry.boundingSphere;
      const r = sphere.radius;
      const maxDrawDist = entry.customMaxDist ?? defaultMaxDrawDist;

      this.toChunk.subVectors(sphere.center, this.camPos);
      const forwardDot = this.toChunk.dot(this.camForward);

      // 1. Behind camera check
      if (forwardDot < -r - 14.0) {
        entry.obj.visible = false;
        continue;
      }

      // 2. Active draw-distance check (custom landmark limit or active chunk limit)
      const dist = this.toChunk.length();
      if (dist > maxDrawDist + r) {
        entry.obj.visible = false;
        continue;
      }

      // 3. Three.js View-Frustum intersection check
      if (!this.frustum.intersectsSphere(sphere)) {
        entry.obj.visible = false;
        continue;
      }

      entry.obj.visible = true;
      if (entry.chunkIndex < minVis) minVis = entry.chunkIndex;
      if (entry.chunkIndex > maxVis) maxVis = entry.chunkIndex;
    }

    this.activeWindow.minVisibleChunk = Math.min(minVis, maxVis);
    this.activeWindow.maxVisibleChunk = Math.max(minVis, maxVis);
    return this.activeWindow;
  }
}
