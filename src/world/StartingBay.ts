import * as THREE from 'three';
import { MAP_SCALE, SpawnPoint } from '../types';

export interface StartingBayColliderBox {
  center: THREE.Vector3;
  rotationY: number;
  halfExtents: { x: number; y: number; z: number };
}

export interface StartingBayHandle {
  group: THREE.Group;
  collider: StartingBayColliderBox;
  update: (dt: number) => void;
}

function createRedWhiteChevronTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 1024;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#e8edf2';
  ctx.fillRect(0, 0, w, h);

  // Diagonal reflective red & white highway closure stripes
  ctx.fillStyle = '#c81d25';
  const stripeW = 86;
  for (let x = -h; x < w + h; x += stripeW * 2) {
    ctx.beginPath();
    ctx.moveTo(x, h);
    ctx.lineTo(x + stripeW, h);
    ctx.lineTo(x + stripeW + h * 0.72, 0);
    ctx.lineTo(x + h * 0.72, 0);
    ctx.closePath();
    ctx.fill();
  }

  // Subtle dark border trim for crisp contrast at night
  ctx.strokeStyle = 'rgba(15, 18, 24, 0.78)';
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, w - 10, h - 10);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds the procedural concrete highway Starting Bay directly behind `uphillSpawn`
 * (~11.5 m back along the road tangent), sealing off the rear edge completely so nobody
 * can reverse off the map or see empty void behind spawn.
 *
 * Registered under `chunkIndex: 0` so it automatically culls once climbing past Chunk 1.
 */
export function buildStartingBay(
  uphillSpawn: SpawnPoint,
  splinePoints: [number, number, number][],
  maxAnisotropy: number
): StartingBayHandle {
  const group = new THREE.Group();
  group.name = 'E75_StartingBay_Chunk0';

  // Find road tangent & centerline right behind uphillSpawn
  let nearestIdx = 12;
  let bestDistSq = Infinity;
  for (let i = 0; i < Math.min(splinePoints.length, 60); i++) {
    const p = splinePoints[i];
    const dx = p[0] - uphillSpawn.position[0];
    const dy = p[1] - uphillSpawn.position[1];
    const dz = p[2] - uphillSpawn.position[2];
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      nearestIdx = i;
    }
  }

  // Place barricade safely behind the spawn & start petrol pump entrance (~18 m back along road centerline)
  const backIdx = Math.max(1, nearestIdx - 5);
  const bPt = splinePoints[backIdx];
  const fPrev = splinePoints[Math.max(0, backIdx - 1)];
  const fNext = splinePoints[Math.min(splinePoints.length - 1, backIdx + 1)];

  const fwd = new THREE.Vector3(fNext[0] - fPrev[0], 0, fNext[2] - fPrev[2]).normalize();
  const yaw = Math.atan2(fwd.x, fwd.z);

  const centerPos = new THREE.Vector3(bPt[0], bPt[1], bPt[2]);
  group.position.copy(centerPos);
  group.rotation.y = yaw;

  // 1. Full-width concrete Jersey barricade blocks spanning the entire scaled dual-carriageway
  const concreteMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0x4a5059),
    roughness: 0.88,
    metalness: 0.0,
    envMapIntensity: 0.42,
  });

  const jShape = new THREE.Shape();
  jShape.moveTo(-0.42, -0.35);
  jShape.lineTo(0.42, -0.35);
  jShape.lineTo(0.42, 0.14);
  jShape.lineTo(0.24, 0.40);
  jShape.lineTo(0.16, 1.18);
  jShape.lineTo(-0.16, 1.18);
  jShape.lineTo(-0.24, 0.40);
  jShape.lineTo(-0.42, 0.14);
  jShape.closePath();

  const totalSpan = 17.8 * MAP_SCALE;
  const numBlocks = Math.max(6, Math.round(6 * MAP_SCALE));
  const spacing = totalSpan / numBlocks;
  const blockWidth = spacing - 0.10;
  const blockGeo = new THREE.ExtrudeGeometry(jShape, {
    depth: blockWidth,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.025,
    bevelSegments: 2,
  });
  blockGeo.translate(0, 0, -blockWidth * 0.5);
  blockGeo.rotateY(Math.PI * 0.5);

  for (let i = 0; i < numBlocks; i++) {
    const xPos = (i - (numBlocks - 1) * 0.5) * spacing;
    const block = new THREE.Mesh(blockGeo, concreteMat);
    block.position.set(xPos, 0, 0);
    block.receiveShadow = true;
    group.add(block);
  }

  // Dark concrete back-wall panel closing off the rear void behind spawn up to 2.8 m high
  const backdropGeo = new THREE.BoxGeometry(totalSpan + 0.8, 2.8, 0.55);
  const backdropMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0x1f2630),
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.30,
  });
  const backdrop = new THREE.Mesh(backdropGeo, backdropMat);
  backdrop.position.set(0, 1.15, -0.78);
  group.add(backdrop);

  // 2. Reflective Red-and-White Chevron Warning Boards mounted cleanly atop the barricade
  const chevronTex = createRedWhiteChevronTexture(maxAnisotropy);
  chevronTex.repeat.set(Math.round(3 * MAP_SCALE), 1);

  const boardMat = new THREE.MeshStandardMaterial({
    map: chevronTex,
    emissiveMap: chevronTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.28,
    roughness: 0.42,
    metalness: 0.05,
    envMapIntensity: 0.42,
  });
  const frameMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0x282d35),
    roughness: 0.65,
    metalness: 0.45,
    envMapIntensity: 0.4,
  });

  const boardWidth = 16.8 * MAP_SCALE;
  const boardGeo = new THREE.BoxGeometry(boardWidth, 0.68, 0.12);
  const board = new THREE.Mesh(boardGeo, [frameMat, frameMat, frameMat, frameMat, boardMat, frameMat]);
  board.position.set(0, 1.56, 0.08);
  group.add(board);

  // Vertical galvanized support posts connecting boards into Jersey barrier top
  const postGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.72, 8);
  for (const frac of [-0.42, -0.21, 0, 0.21, 0.42]) {
    const post = new THREE.Mesh(postGeo, frameMat);
    post.position.set(frac * boardWidth, 1.32, 0.04);
    group.add(post);
  }

  // 3. Two Subtle Pulsing Amber Road-Beacon Lights
  const beaconMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0xff9f1a),
    emissive: new THREE.Color(0xff8c00),
    emissiveIntensity: 2.2,
    roughness: 0.25,
    metalness: 0.05,
  });
  const beaconBaseGeo = new THREE.CylinderGeometry(0.11, 0.14, 0.14, 12);
  const beaconDomeGeo = new THREE.SphereGeometry(0.115, 14, 10);
  const beaconLights: THREE.PointLight[] = [];

  for (const bx of [-4.25 * MAP_SCALE, 4.25 * MAP_SCALE]) {
    const base = new THREE.Mesh(beaconBaseGeo, frameMat);
    base.position.set(bx, 1.97, 0.08);
    group.add(base);

    const dome = new THREE.Mesh(beaconDomeGeo, beaconMat);
    dome.position.set(bx, 2.09, 0.08);
    group.add(dome);

    const pl = new THREE.PointLight(0xff9d24, 1.4, 8.5, 2.0);
    pl.position.set(bx, 2.22, 0.35);
    pl.castShadow = false;
    group.add(pl);
    beaconLights.push(pl);
  }

  // 4. Matching 4 m tall solid Rapier Box Collider (Group 2 walls) sealing the scaled rear barricade
  const collider: StartingBayColliderBox = {
    center: new THREE.Vector3(centerPos.x, centerPos.y + 1.6, centerPos.z),
    rotationY: yaw,
    halfExtents: { x: 9.6 * MAP_SCALE, y: 2.2, z: 0.65 },
  };

  let elapsed = 0;
  const update = (dt: number): void => {
    elapsed += dt;
    // Gentle authentic amber highway hazard pulse (soft, never harsh glare)
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 3.8);
    beaconMat.emissiveIntensity = 0.8 + pulse * 1.4;
    const lightInt = 0.7 + pulse * 1.2;
    for (const pl of beaconLights) {
      pl.intensity = lightInt;
    }
  };

  return { group, collider, update };
}
