import * as THREE from 'three';
import { SpawnDirection } from '../types';

export interface ActiveChunkWindow {
  currentChunk: number;
  direction: SpawnDirection;
  minVisibleChunk: number;
  maxVisibleChunk: number;
}

/**
 * Forward-Only 250m Chunk Streaming & Culling Controller:
 *  - Uses exact 4 m road centerline `splinePoints` to find the car's current `chunkIndex` in O(1) amortized time
 *  - Determines active driving direction (uphill vs downhill) from car heading vs road tangent
 *  - Sets `visible = false` on ALL RoadChunk_* meshes, per-chunk instanced prop groups, and landmarks
 *    more than 1 chunk BEHIND the car OR more than 3 chunks AHEAD of the car!
 */
export class ChunkStreamer {
  private readonly splinePoints: [number, number, number][];
  private readonly chunkSize: number;
  private readonly chunkCount: number;
  private readonly chunkBuckets: THREE.Object3D[][];

  private lastSplineIdx = 0;
  private lastChunk = -1;
  private lastDir: SpawnDirection | null = null;
  private activeWindow: ActiveChunkWindow;

  private readonly roadTangent = new THREE.Vector3();

  constructor(
    splinePoints: [number, number, number][],
    chunkSize: number,
    chunkCount: number
  ) {
    this.splinePoints = splinePoints;
    this.chunkSize = Math.max(1, chunkSize);
    this.chunkCount = Math.max(1, chunkCount);
    this.chunkBuckets = Array.from({ length: this.chunkCount }, () => []);
    this.activeWindow = {
      currentChunk: 0,
      direction: 'uphill',
      minVisibleChunk: 0,
      maxVisibleChunk: Math.min(this.chunkCount - 1, 3),
    };
  }

  public registerChunkObject(chunkIndex: number, obj: THREE.Object3D): void {
    const idx = Math.max(0, Math.min(this.chunkCount - 1, chunkIndex));
    this.chunkBuckets[idx].push(obj);
  }

  public forceFullRescan(): void {
    this.lastChunk = -1;
    this.lastDir = null;
  }

  public update(
    carPos: THREE.Vector3,
    carForward: THREE.Vector3,
    fallbackDirection: SpawnDirection
  ): ActiveChunkWindow {
    const n = this.splinePoints.length;
    if (n === 0) return this.activeWindow;

    // 1. Fast local window search around lastSplineIdx; fallback to full scan if car jumped/teleported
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

    // If car teleported (Uphill/Downhill toggle, Reset, or off-road recovery), do a full scan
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

    // Exact road distance: stations are resampled every 4.0 meters
    const sMeters = bestIdx * 4.0;
    const currentChunk = Math.max(
      0,
      Math.min(this.chunkCount - 1, Math.floor(sMeters / this.chunkSize))
    );

    // 2. Determine driving direction (uphill vs downhill) from carForward . roadTangent
    const iPrev = Math.max(0, bestIdx - 1);
    const iNext = Math.min(n - 1, bestIdx + 1);
    const pPrev = this.splinePoints[iPrev];
    const pNext = this.splinePoints[iNext];
    this.roadTangent.set(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]).normalize();

    const headingDot = carForward.dot(this.roadTangent);
    let direction: SpawnDirection;
    if (headingDot > 0.15) {
      direction = 'uphill';
    } else if (headingDot < -0.15) {
      direction = 'downhill';
    } else {
      direction = this.lastDir ?? fallbackDirection;
    }

    // 3. Apply visibility ONLY when chunkIndex or direction changes
    if (currentChunk !== this.lastChunk || direction !== this.lastDir) {
      this.lastChunk = currentChunk;
      this.lastDir = direction;

      const minVisible =
        direction === 'uphill'
          ? Math.max(0, currentChunk - 1)
          : Math.max(0, currentChunk - 3);
      const maxVisible =
        direction === 'uphill'
          ? Math.min(this.chunkCount - 1, currentChunk + 3)
          : Math.min(this.chunkCount - 1, currentChunk + 1);

      for (let c = 0; c < this.chunkCount; c++) {
        const vis = c >= minVisible && c <= maxVisible;
        const bucket = this.chunkBuckets[c];
        for (let k = 0; k < bucket.length; k++) {
          bucket[k].visible = vis;
        }
      }

      this.activeWindow = {
        currentChunk,
        direction,
        minVisibleChunk: minVisible,
        maxVisibleChunk: maxVisible,
      };
    }

    return this.activeWindow;
  }
}
