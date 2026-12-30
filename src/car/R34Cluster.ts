import * as THREE from 'three';
import { VehicleTelemetry } from '../types';

// Exact R34 steering column tilt measured from r34_gtr.glb Interior_Geo (~20.8 deg)
const R34_STEER_TILT_RAD = 0.362;
const R34_CLUSTER_TILT_RAD = 0.332;

// 250-deg clockwise dial sweep (8 o'clock to 4 o'clock in 2D canvas coords)
const DIAL_START = (145 * Math.PI) / 180;
const DIAL_SWEEP = (250 * Math.PI) / 180;

// Classic 4-dial white-face R34 GT-R cluster layout inside lightweight 512x160 CanvasTexture (no mipmaps, 20 Hz)
const CLUSTER_CANVAS_W = 512;
const CLUSTER_CANVAS_H = 160;
const DIAL_BOOST = { cx: 56, cy: 92, r: 43 };
const DIAL_SPEEDO = { cx: 172, cy: 79, r: 69 };
const DIAL_TACH = { cx: 340, cy: 79, r: 69 };
const DIAL_TEMP = { cx: 456, cy: 92, r: 43 };

/**
 * Pre-renders the crisp 512x160 static white-face 4-dial R34 GT-R cluster backdrop ONCE at startup
 * (ZERO shadowBlur calls — crisp layered vector fills/strokes only!).
 */
function buildStatic4DialR34Canvas(): HTMLCanvasElement {
  const w = CLUSTER_CANVAS_W;
  const h = CLUSTER_CANVAS_H;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
  bgGrad.addColorStop(0, '#040508');
  bgGrad.addColorStop(0.5, '#090c11');
  bgGrad.addColorStop(1, '#05070a');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  const drawWhiteDial = (
    cx: number,
    cy: number,
    r: number,
    majorCount: number,
    minorPerMajor: number,
    labels: string[],
    title: string,
    sub: string,
    redStartFrac: number | null
  ): void => {
    ctx.fillStyle = '#06080c';
    ctx.beginPath();
    ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
    ctx.fill();

    const ringGrad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    ringGrad.addColorStop(0, '#6a7486');
    ringGrad.addColorStop(0.45, '#252b36');
    ringGrad.addColorStop(1, '#4c5464');
    ctx.fillStyle = ringGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 1.2, 0, Math.PI * 2);
    ctx.fill();

    const faceGrad = ctx.createRadialGradient(cx, cy - r * 0.12, r * 0.08, cx, cy, r - 1.5);
    faceGrad.addColorStop(0, '#ffffff');
    faceGrad.addColorStop(0.76, '#eef1f7');
    faceGrad.addColorStop(0.93, '#d4dae6');
    faceGrad.addColorStop(1, '#a9b2c2');
    ctx.fillStyle = faceGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 1.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(10, 14, 22, 0.45)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 2.3, 0, Math.PI * 2);
    ctx.stroke();

    if (redStartFrac !== null) {
      const a0 = DIAL_START + redStartFrac * DIAL_SWEEP;
      const a1 = DIAL_START + DIAL_SWEEP;
      ctx.strokeStyle = '#e01224';
      ctx.lineWidth = r * 0.095;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.835, a0, a1);
      ctx.stroke();
    }

    const totalMinor = majorCount * minorPerMajor;
    for (let i = 0; i <= totalMinor; i++) {
      const frac = i / totalMinor;
      const ang = DIAL_START + frac * DIAL_SWEEP;
      const isMajor = i % minorPerMajor === 0;
      const isRed = redStartFrac !== null && frac >= redStartFrac - 0.001;

      const rOut = r * 0.885;
      const rIn = r * (isMajor ? 0.70 : 0.79);
      ctx.strokeStyle = isRed ? '#d90d20' : isMajor ? '#080a0f' : '#3a4252';
      ctx.lineWidth = isMajor ? Math.max(1.8, r * 0.032) : Math.max(1.0, r * 0.016);
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
      ctx.lineTo(cx + Math.cos(ang) * rOut, cy + Math.sin(ang) * rOut);
      ctx.stroke();

      if (isMajor) {
        const idx = Math.round(i / minorPerMajor);
        const label = labels[idx] ?? '';
        if (label) {
          const rTxt = r * 0.555;
          const fontSize = Math.max(7, Math.round(r * (labels.length > 9 ? 0.175 : 0.195)));
          ctx.font = `800 ${fontSize}px "Barlow Condensed", "Inter", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = isRed ? '#d90d20' : '#070a10';
          ctx.fillText(label, cx + Math.cos(ang) * rTxt, cy + Math.sin(ang) * rTxt);
        }
      }
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#cc1022';
    ctx.font = `800 ${Math.max(6, Math.round(r * 0.13))}px "Inter", sans-serif`;
    ctx.fillText(title, cx, cy - r * 0.25);
    if (sub) {
      ctx.fillStyle = '#181e2a';
      ctx.font = `700 ${Math.max(5, Math.round(r * 0.095))}px "JetBrains Mono", monospace`;
      ctx.fillText(sub, cx, cy + r * 0.30);
    }
  };

  drawWhiteDial(DIAL_BOOST.cx, DIAL_BOOST.cy, DIAL_BOOST.r, 4, 2, ['-.5', '0', '.5', '1.0', '1.4'], 'BOOST', 'BAR', 0.78);
  drawWhiteDial(DIAL_SPEEDO.cx, DIAL_SPEEDO.cy, DIAL_SPEEDO.r, 8, 2, ['0', '40', '80', '120', '160', '200', '240', '280', '320'], 'KM/H', '', null);
  drawWhiteDial(DIAL_TACH.cx, DIAL_TACH.cy, DIAL_TACH.r, 10, 2, ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'], 'NISMO', 'x1000', 0.8);
  drawWhiteDial(DIAL_TEMP.cx, DIAL_TEMP.cy, DIAL_TEMP.r, 4, 2, ['C', '', 'N', '', 'H'], 'TEMP', 'OIL', 0.82);

  return canvas;
}

/**
 * Connected-component (Union-Find) extraction of:
 *  - ALL MOMO steering wheel parts inside `Interior_Geo` as ONE SOLID PIECE in meter space
 *  - Exact 4-dial binnacle center & dimensions (hiding frozen static baked dials C23064..C23142)
 *  - Exact interior center rearview mirror glass bounds (C25274: center, width, height) for zero-overhang fit!
 */
function extractR34InteriorFeatures(
  carVisualRoot: THREE.Group,
  interiorMesh: THREE.Mesh
): {
  wheelGeo: THREE.BufferGeometry | null;
  wheelLocalCenter: THREE.Vector3;
  clusterCenter: THREE.Vector3;
  mirrorCenter: THREE.Vector3;
  mirrorWidth: number;
  mirrorHeight: number;
} {
  const srcGeo = interiorMesh.geometry;
  const posAttr = srcGeo.getAttribute('position');
  const normAttr = srcGeo.getAttribute('normal');
  const uvAttr = srcGeo.getAttribute('uv');
  const indexAttr = srcGeo.getIndex();

  const fallback = {
    wheelGeo: null,
    wheelLocalCenter: new THREE.Vector3(-0.36, 0.86, 0.25),
    clusterCenter: new THREE.Vector3(-0.36, 0.84, 0.53),
    mirrorCenter: new THREE.Vector3(0, 1.16, 0.27),
    mirrorWidth: 0.204,
    mirrorHeight: 0.052,
  };

  if (!posAttr || !indexAttr) return fallback;

  carVisualRoot.updateMatrixWorld(true);
  const toCarRoot = new THREE.Matrix4()
    .copy(carVisualRoot.matrixWorld)
    .invert()
    .multiply(interiorMesh.matrixWorld);
  const normMat = new THREE.Matrix3().getNormalMatrix(toCarRoot);

  const vCount = posAttr.count;
  const rootPos = new Float32Array(vCount * 3);
  const tmpV = new THREE.Vector3();

  for (let i = 0; i < vCount; i++) {
    tmpV.fromBufferAttribute(posAttr, i).applyMatrix4(toCarRoot);
    rootPos[i * 3] = tmpV.x;
    rootPos[i * 3 + 1] = tmpV.y;
    rootPos[i * 3 + 2] = tmpV.z;
  }

  const idxArr = indexAttr.array;
  const parent = new Int32Array(vCount).fill(-1);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] >= 0) r = parent[r];
    while (x !== r) {
      const next = parent[x];
      parent[x] = r;
      x = next;
    }
    return r;
  };
  const unite = (a: number, b: number): void => {
    let ra = find(a);
    let rb = find(b);
    if (ra === rb) return;
    if (parent[ra] > parent[rb]) {
      const t = ra;
      ra = rb;
      rb = t;
    }
    parent[ra] += parent[rb];
    parent[rb] = ra;
  };

  for (let i = 0; i < idxArr.length; i += 3) {
    unite(idxArr[i], idxArr[i + 1]);
    unite(idxArr[i + 1], idxArr[i + 2]);
  }

  interface CompStats {
    count: number;
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
  }

  const comps = new Map<number, CompStats>();
  for (let i = 0; i < vCount; i++) {
    const r = find(i);
    let c = comps.get(r);
    const x = rootPos[i * 3];
    const y = rootPos[i * 3 + 1];
    const z = rootPos[i * 3 + 2];
    if (!c) {
      c = { count: 0, minX: x, minY: y, minZ: z, maxX: x, maxY: y, maxZ: z };
      comps.set(r, c);
    }
    c.count++;
    if (x < c.minX) c.minX = x;
    if (y < c.minY) c.minY = y;
    if (z < c.minZ) c.minZ = z;
    if (x > c.maxX) c.maxX = x;
    if (y > c.maxY) c.maxY = y;
    if (z > c.maxZ) c.maxZ = z;
  }

  const refWheelHub = new THREE.Vector3(-0.359, 0.828, 0.348).applyMatrix4(toCarRoot);
  const clusterCenter = new THREE.Vector3(-0.3585, 0.835, 0.586).applyMatrix4(toCarRoot);
  const refMirror = new THREE.Vector3(0.0, 1.162, 0.332).applyMatrix4(toCarRoot);

  const tiltSlope = Math.tan(R34_STEER_TILT_RAD);
  const wheelCompRoots = new Set<number>();
  const staticDialCompRoots = new Set<number>();

  let exactMirrorCenter = refMirror.clone();
  let exactMirrorW = 0.204;
  let exactMirrorH = 0.052;
  let bestMirrorDist = Infinity;

  for (const [rootId, c] of comps.entries()) {
    const cx = (c.minX + c.maxX) * 0.5;
    const cy = (c.minY + c.maxY) * 0.5;
    const cz = (c.minZ + c.maxZ) * 0.5;
    const sizeX = c.maxX - c.minX;
    const sizeY = c.maxY - c.minY;
    const sizeZ = c.maxZ - c.minZ;

    // 1. Measure exact center interior rearview mirror glass (`C25274`: thin flat plane at top-center windshield)
    const mirrorDist = Math.hypot(cx - refMirror.x, cy - refMirror.y, cz - refMirror.z);
    if (
      mirrorDist < 0.05 &&
      sizeX > 0.16 &&
      sizeX < 0.25 &&
      sizeY > 0.04 &&
      sizeY < 0.08 &&
      sizeZ < 0.012 &&
      mirrorDist < bestMirrorDist
    ) {
      bestMirrorDist = mirrorDist;
      exactMirrorCenter.set(cx, cy, c.minZ); // frontmost driver-facing Z of mirror glass
      // Inset slightly (93%) so the reflection sits 100% INSIDE the R34 bezel with zero overhang!
      exactMirrorW = sizeX * 0.93;
      exactMirrorH = sizeY * 0.90;
    }

    // 2. MOMO steering wheel whole connected components
    const rad = Math.hypot(cx - refWheelHub.x, cy - refWheelHub.y);
    const zExpected = refWheelHub.z + (cy - refWheelHub.y) * tiltSlope;
    const dz = cz - zExpected;
    const maxForwardZ = c.maxZ - refWheelHub.z;

    const isMomoComponent =
      c.count >= 6 &&
      rad <= 0.185 &&
      sizeX < 0.38 &&
      sizeY < 0.38 &&
      sizeZ < 0.14 &&
      dz >= -0.055 &&
      dz <= (rad < 0.085 ? 0.078 : 0.042) &&
      maxForwardZ <= 0.095;

    if (isMomoComponent) {
      wheelCompRoots.add(rootId);
      continue;
    }

    // 3. Static baked 4-dial faces (`C23064`, `C23088`, `C23118`, `C23142`)
    const isStaticDialFace =
      c.count >= 16 &&
      c.count <= 60 &&
      Math.abs(cx - clusterCenter.x) < 0.175 &&
      Math.abs(cy - clusterCenter.y) < 0.055 &&
      Math.abs(cz - clusterCenter.z) < 0.025 &&
      sizeX <= 0.12 &&
      sizeY <= 0.11;

    if (isStaticDialFace) {
      staticDialCompRoots.add(rootId);
    }
  }

  const keepIndices: number[] = [];
  const wheelTriIndices: number[] = [];

  for (let i = 0; i < idxArr.length; i += 3) {
    const i0 = idxArr[i];
    const i1 = idxArr[i + 1];
    const i2 = idxArr[i + 2];
    const compRoot = find(i0);

    if (wheelCompRoots.has(compRoot)) {
      wheelTriIndices.push(i0, i1, i2);
    } else if (!staticDialCompRoots.has(compRoot)) {
      keepIndices.push(i0, i1, i2);
    }
  }

  if (wheelTriIndices.length < 300) {
    return {
      wheelGeo: null,
      wheelLocalCenter: refWheelHub,
      clusterCenter,
      mirrorCenter: exactMirrorCenter,
      mirrorWidth: exactMirrorW,
      mirrorHeight: exactMirrorH,
    };
  }

  const newKeepArr =
    vCount > 65535 ? new Uint32Array(keepIndices) : new Uint16Array(keepIndices);
  srcGeo.setIndex(new THREE.BufferAttribute(newKeepArr, 1));

  const vertRemap = new Map<number, number>();
  const wPos: number[] = [];
  const wNorm: number[] = [];
  const wUv: number[] = [];
  const wIdx: number[] = [];
  const nTmp = new THREE.Vector3();

  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);

  for (let i = 0; i < wheelTriIndices.length; i++) {
    const oldIdx = wheelTriIndices[i];
    let newIdx = vertRemap.get(oldIdx);
    if (newIdx === undefined) {
      newIdx = wPos.length / 3;
      vertRemap.set(oldIdx, newIdx);

      const x = rootPos[oldIdx * 3];
      const y = rootPos[oldIdx * 3 + 1];
      const z = rootPos[oldIdx * 3 + 2];
      wPos.push(x, y, z);

      if (x < min.x) min.x = x;
      if (y < min.y) min.y = y;
      if (z < min.z) min.z = z;
      if (x > max.x) max.x = x;
      if (y > max.y) max.y = y;
      if (z > max.z) max.z = z;

      if (normAttr) {
        nTmp.fromBufferAttribute(normAttr, oldIdx).applyMatrix3(normMat).normalize();
        wNorm.push(nTmp.x, nTmp.y, nTmp.z);
      }
      if (uvAttr) {
        wUv.push(uvAttr.getX(oldIdx), uvAttr.getY(oldIdx));
      }
    }
    wIdx.push(newIdx);
  }

  const wheelLocalCenter = min.clone().add(max).multiplyScalar(0.5);

  const wheelGeo = new THREE.BufferGeometry();
  wheelGeo.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
  if (wNorm.length === wPos.length) {
    wheelGeo.setAttribute('normal', new THREE.Float32BufferAttribute(wNorm, 3));
  } else {
    wheelGeo.computeVertexNormals();
  }
  if (wUv.length > 0) {
    wheelGeo.setAttribute('uv', new THREE.Float32BufferAttribute(wUv, 2));
  }
  wheelGeo.setIndex(wIdx);

  return {
    wheelGeo,
    wheelLocalCenter,
    clusterCenter,
    mirrorCenter: exactMirrorCenter,
    mirrorWidth: exactMirrorW,
    mirrorHeight: exactMirrorH,
  };
}

/**
 * Extracts the real curved rear-facing Left & Right exterior side mirror glass polygons directly from
 * `Kit2_Coloured_Geo` (`M9`) and applies a zero-cost glossy reflective dark-tinted glass material
 * (metalness: 0.92, roughness: 0.08, envMapIntensity: 1.2) — 0 extra render passes, 0 FPS cost!
 */
function buildGlossyReflectiveSideMirrors(
  carVisualRoot: THREE.Group,
  colouredMesh: THREE.Mesh,
  glossyMirrorMat: THREE.MeshStandardMaterial
): THREE.Mesh[] {
  const srcGeo = colouredMesh.geometry;
  const posAttr = srcGeo.getAttribute('position');
  const normAttr = srcGeo.getAttribute('normal');
  const indexAttr = srcGeo.getIndex();
  if (!posAttr || !normAttr || !indexAttr) return [];

  carVisualRoot.updateMatrixWorld(true);
  const toCarRoot = new THREE.Matrix4()
    .copy(carVisualRoot.matrixWorld)
    .invert()
    .multiply(colouredMesh.matrixWorld);
  const normMat = new THREE.Matrix3().getNormalMatrix(toCarRoot);

  const vCount = posAttr.count;
  const rootPos = new Float32Array(vCount * 3);
  const rootNrm = new Float32Array(vCount * 3);
  const tmpV = new THREE.Vector3();

  for (let i = 0; i < vCount; i++) {
    tmpV.fromBufferAttribute(posAttr, i).applyMatrix4(toCarRoot);
    rootPos[i * 3] = tmpV.x;
    rootPos[i * 3 + 1] = tmpV.y;
    rootPos[i * 3 + 2] = tmpV.z;

    tmpV.fromBufferAttribute(normAttr, i).applyMatrix3(normMat).normalize();
    rootNrm[i * 3] = tmpV.x;
    rootNrm[i * 3 + 1] = tmpV.y;
    rootNrm[i * 3 + 2] = tmpV.z;
  }

  const refMirrorZ = new THREE.Vector3(0, 0.94, 0.46).applyMatrix4(toCarRoot).z;
  const idxArr = indexAttr.array;

  const mirrorTris: number[] = [];
  const keepIndices: number[] = [];

  for (let i = 0; i < idxArr.length; i += 3) {
    const i0 = idxArr[i];
    const i1 = idxArr[i + 1];
    const i2 = idxArr[i + 2];

    const cx = (rootPos[i0 * 3] + rootPos[i1 * 3] + rootPos[i2 * 3]) / 3;
    const cy = (rootPos[i0 * 3 + 1] + rootPos[i1 * 3 + 1] + rootPos[i2 * 3 + 1]) / 3;
    const cz = (rootPos[i0 * 3 + 2] + rootPos[i1 * 3 + 2] + rootPos[i2 * 3 + 2]) / 3;
    const nz = (rootNrm[i0 * 3 + 2] + rootNrm[i1 * 3 + 2] + rootNrm[i2 * 3 + 2]) / 3;

    const isMirrorGlassTri =
      Math.abs(cx) > 0.795 &&
      Math.abs(cx) < 0.965 &&
      cy > 0.890 &&
      cy < 0.998 &&
      Math.abs(cz - refMirrorZ) < 0.055 &&
      nz < -0.70;

    if (isMirrorGlassTri) {
      mirrorTris.push(i0, i1, i2);
    } else {
      keepIndices.push(i0, i1, i2);
    }
  }

  if (mirrorTris.length < 3) return [];

  const newKeep = vCount > 65535 ? new Uint32Array(keepIndices) : new Uint16Array(keepIndices);
  srcGeo.setIndex(new THREE.BufferAttribute(newKeep, 1));

  const posOut = new Float32Array(mirrorTris.length * 3);
  const nrmOut = new Float32Array(mirrorTris.length * 3);
  for (let i = 0; i < mirrorTris.length; i++) {
    const vi = mirrorTris[i];
    posOut[i * 3] = rootPos[vi * 3];
    posOut[i * 3 + 1] = rootPos[vi * 3 + 1];
    posOut[i * 3 + 2] = rootPos[vi * 3 + 2] - 0.0015;
    nrmOut[i * 3] = rootNrm[vi * 3];
    nrmOut[i * 3 + 1] = rootNrm[vi * 3 + 1];
    nrmOut[i * 3 + 2] = rootNrm[vi * 3 + 2];
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrmOut, 3));

  const mesh = new THREE.Mesh(geo, glossyMirrorMat);
  mesh.name = 'R34_SideMirrors_GlossyGlass';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  carVisualRoot.add(mesh);
  return [mesh];
}

/**
 * Builds a sleek pair of matte-black racing-gloved driver hands wrapped smoothly around the MOMO steering
 * wheel rim at 9-o'clock (+X) and 3-o'clock (-X), strictly OUTSIDE the central gauge viewing window!
 * Uses smooth CapsuleGeometry & SphereGeometry (zero blocky cubes), attached directly to `steeringSpinPivot`.
 */
function buildRacingGlovedHands(rimRadius = 0.164): THREE.Group {
  const handsGroup = new THREE.Group();
  handsGroup.name = 'R34_DriverRacingGlovedHands';

  const gloveMat = new THREE.MeshStandardMaterial({
    name: 'Driver_RacingGlove_MatteBlack',
    color: new THREE.Color(0x161920),
    roughness: 0.78,
    metalness: 0.06,
    envMapIntensity: 0.35,
  });

  const knuckleMat = new THREE.MeshStandardMaterial({
    name: 'Driver_Glove_CarbonKnuckle',
    color: new THREE.Color(0x262c38),
    roughness: 0.42,
    metalness: 0.28,
    envMapIntensity: 0.55,
  });

  const sleeveMat = new THREE.MeshStandardMaterial({
    name: 'Driver_RacingSuit_Sleeve',
    color: new THREE.Color(0x1a1e26),
    roughness: 0.88,
    metalness: 0.02,
    envMapIntensity: 0.25,
  });

  const redStitchMat = new THREE.MeshStandardMaterial({
    name: 'Driver_Glove_RedAccent',
    color: new THREE.Color(0xb81824),
    roughness: 0.55,
    metalness: 0.05,
  });

  const buildHand = (side: 1 | -1): THREE.Group => {
    // side = +1 -> 9-o'clock (left hand, +X), side = -1 -> 3-o'clock (right hand, -X)
    const hand = new THREE.Group();
    hand.position.set(side * rimRadius, -0.008, 0.0);

    // Sculpted curved palm wrapping the outer face of the MOMO rim
    const palm = new THREE.Mesh(new THREE.CapsuleGeometry(0.026, 0.044, 6, 12), gloveMat);
    palm.scale.set(0.76, 1.0, 1.08);
    palm.position.set(side * 0.015, -0.004, -0.010);
    palm.rotation.z = side * 0.08;
    hand.add(palm);

    // Sculpted carbon knuckle armor along outer back of hand
    const knuckle = new THREE.Mesh(new THREE.CapsuleGeometry(0.011, 0.046, 5, 10), knuckleMat);
    knuckle.position.set(side * 0.030, 0.002, 0.002);
    knuckle.rotation.z = side * 0.06;
    hand.add(knuckle);

    // Subtle red racing cuff stripe
    const cuffStripe = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.003, 6, 16), redStitchMat);
    cuffStripe.position.set(side * 0.012, -0.038, -0.038);
    cuffStripe.rotation.set(0.85, side * -0.25, 0);
    hand.add(cuffStripe);

    // 4 Individually sculpted curled fingers wrapping cleanly over the forward (+Z) rim edge
    const fingerSpecs = [
      { dy: 0.024, r: 0.0082, len: 0.026 },
      { dy: 0.008, r: 0.0086, len: 0.028 },
      { dy: -0.009, r: 0.0082, len: 0.026 },
      { dy: -0.025, r: 0.0074, len: 0.022 },
    ];
    for (const f of fingerSpecs) {
      const fBase = new THREE.Mesh(new THREE.CapsuleGeometry(f.r, f.len, 5, 10), gloveMat);
      fBase.rotation.x = Math.PI * 0.5;
      fBase.position.set(side * 0.014, f.dy, 0.014);
      hand.add(fBase);

      const fTip = new THREE.Mesh(new THREE.CapsuleGeometry(f.r * 0.92, f.len * 0.72, 5, 10), gloveMat);
      fTip.rotation.z = Math.PI * 0.5;
      fTip.position.set(side * -0.004, f.dy, 0.022);
      hand.add(fTip);
    }

    // Sculpted thumb resting naturally inward along the 9-o'clock / 3-o'clock inner spoke
    // (reaches inward to ~0.128 m from hub center — 100% outside the 4-dial viewing window!)
    const thumbBase = new THREE.Mesh(new THREE.CapsuleGeometry(0.0095, 0.024, 5, 10), gloveMat);
    thumbBase.rotation.set(0.35, 0, side * 1.15);
    thumbBase.position.set(side * -0.012, 0.024, -0.014);
    hand.add(thumbBase);

    const thumbTip = new THREE.Mesh(new THREE.CapsuleGeometry(0.0086, 0.020, 5, 10), gloveMat);
    thumbTip.rotation.set(0.15, 0, side * 1.48);
    thumbTip.position.set(side * -0.032, 0.029, -0.006);
    hand.add(thumbTip);

    // Tapered dark-sleeved racing wrist & short forearm angling naturally back toward seat (-Z, -Y)
    const wrist = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.035, 0.16, 12), sleeveMat);
    wrist.position.set(side * 0.018, -0.072, -0.092);
    wrist.rotation.set(0.92, 0, side * -0.18);
    hand.add(wrist);

    return hand;
  };

  handsGroup.add(buildHand(1));  // Left gloved hand at 9-o'clock
  handsGroup.add(buildHand(-1)); // Right gloved hand at 3-o'clock

  handsGroup.traverse((o) => {
    o.castShadow = false;
    o.receiveShadow = false;
  });

  return handsGroup;
}

/**
 * Unscaled Meter-Space Nissan Skyline GT-R R34 Interior Controller:
 *  1. Unified 1-Piece MOMO Steering Wheel + Sleek Matte-Black Racing-Gloved Driver Hands (Cockpit Only)
 *  2. Razor-Sharp Live 4-Dial Classic White-Face R34 Instrument Cluster (1024x320, 6-speed LCD, -0.5..+1.4 BAR Boost)
 *  3. Exact Bezel-Fitted Center Interior Rearview Mirror + Planar-UV-Projected Left & Right Side Mirrors (0 Extra FPS)
 */
export class R34InteriorController {
  public readonly wheelLocal: THREE.Vector3;
  public readonly centerMirrorAspect: number;
  public readonly nismoClusterGroup = new THREE.Group();

  private readonly steeringSpinPivot = new THREE.Group();
  private readonly driverHandsGroup: THREE.Group;
  private readonly centerMirrorMesh: THREE.Mesh;
  private readonly glossyMirrorMat: THREE.MeshStandardMaterial;
  private readonly cabinAmbientFill: THREE.PointLight;

  // Lightweight 512x160 live 4-dial CanvasTexture (generateMipmaps: false, throttled strictly to 20 Hz!)
  private readonly staticDialBackdrop: HTMLCanvasElement;
  private readonly liveCanvas: HTMLCanvasElement;
  private readonly liveCtx: CanvasRenderingContext2D;
  private readonly liveTex: THREE.CanvasTexture;
  private clusterRedrawTimer = 0.05; // redraw on first Cockpit frame

  // Smoothed needle & wheel animation state (zero per-frame allocations)
  private smoothedRpm = 900;
  private smoothedSpeed = 0;
  private smoothedBoost = -0.30;
  private smoothedTemp = 0.44;
  private smoothedSteerRad = 0;
  private shiftFlashTimer = 0;
  private elapsedSeconds = 0;

  constructor(
    carVisualRoot: THREE.Group,
    interiorMesh: THREE.Mesh | null,
    colouredMesh: THREE.Mesh | null,
    maxAnisotropy = 4
  ) {
    // 1. Extract 1-Piece MOMO Steering Wheel + Exact Cluster & Center Mirror Bezel Bounds in Meter Space
    let wheelMesh: THREE.Mesh | null = null;
    let detectedCenter: THREE.Vector3 | null = null;
    let clusterCenter = new THREE.Vector3(-0.36, 0.84, 0.53);
    let mirrorCenter = new THREE.Vector3(0.0, 1.16, 0.27);
    let mirrorWidth = 0.204;
    let mirrorHeight = 0.052;

    if (interiorMesh) {
      const features = extractR34InteriorFeatures(carVisualRoot, interiorMesh);
      detectedCenter = features.wheelLocalCenter;
      clusterCenter = features.clusterCenter;
      mirrorCenter = features.mirrorCenter;
      mirrorWidth = features.mirrorWidth;
      mirrorHeight = features.mirrorHeight;

      if (features.wheelGeo) {
        wheelMesh = new THREE.Mesh(features.wheelGeo, interiorMesh.material);
        wheelMesh.name = 'R34_UnifiedMomoSteeringWheel';
        wheelMesh.castShadow = false;
        wheelMesh.receiveShadow = false;
        carVisualRoot.add(wheelMesh);
      }
    }

    this.centerMirrorAspect = mirrorWidth / Math.max(0.02, mirrorHeight);

    const isValidCenter =
      detectedCenter !== null &&
      Math.abs(detectedCenter.x) >= 0.26 &&
      Math.abs(detectedCenter.x) <= 0.46 &&
      detectedCenter.y >= 0.72 &&
      detectedCenter.y <= 1.02 &&
      detectedCenter.z >= -0.10 &&
      detectedCenter.z <= 0.70;

    this.wheelLocal = isValidCenter
      ? detectedCenter!.clone()
      : new THREE.Vector3(-0.36, 0.86, 0.25);

    // 2. Two-Level Tilted Pivot (`steeringColumnTilt` -> `steeringSpinPivot`) + Gloved Driver Hands
    const steeringColumnTilt = new THREE.Group();
    steeringColumnTilt.name = 'R34_SteeringColumnTilt';
    steeringColumnTilt.position.copy(this.wheelLocal);
    steeringColumnTilt.rotation.x = R34_STEER_TILT_RAD;
    carVisualRoot.add(steeringColumnTilt);

    this.steeringSpinPivot.name = 'R34_SteeringSpinPivot';
    steeringColumnTilt.add(this.steeringSpinPivot);

    if (wheelMesh) {
      carVisualRoot.updateMatrixWorld(true);
      this.steeringSpinPivot.attach(wheelMesh);
    }

    // Sleek matte-black racing-gloved hands mounted directly on `steeringSpinPivot` at 9 & 3 o'clock (Cockpit Only!)
    this.driverHandsGroup = buildRacingGlovedHands(0.164);
    this.driverHandsGroup.visible = false;
    this.steeringSpinPivot.add(this.driverHandsGroup);

    // 3. Lightweight 512x160 Live 4-Dial R34 Cluster (generateMipmaps: false, 20 Hz throttled, zero shadowBlur!)
    this.staticDialBackdrop = buildStatic4DialR34Canvas();
    this.liveCanvas = document.createElement('canvas');
    this.liveCanvas.width = CLUSTER_CANVAS_W;
    this.liveCanvas.height = CLUSTER_CANVAS_H;
    this.liveCtx = this.liveCanvas.getContext('2d')!;
    this.liveTex = new THREE.CanvasTexture(this.liveCanvas);
    this.liveTex.colorSpace = THREE.SRGBColorSpace;
    this.liveTex.generateMipmaps = false;
    this.liveTex.minFilter = THREE.LinearFilter;
    this.liveTex.magFilter = THREE.LinearFilter;
    this.liveTex.anisotropy = Math.min(4, maxAnisotropy);

    this.nismoClusterGroup.name = 'R34_Live4DialClusterGroup';
    this.nismoClusterGroup.position.set(
      clusterCenter.x,
      clusterCenter.y,
      clusterCenter.z - 0.004
    );
    this.nismoClusterGroup.rotation.x = R34_CLUSTER_TILT_RAD;
    this.nismoClusterGroup.visible = false;
    carVisualRoot.add(this.nismoClusterGroup);

    const clusterMat = new THREE.MeshStandardMaterial({
      map: this.liveTex,
      emissiveMap: this.liveTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 1.15,
      roughness: 0.70,
      metalness: 0.04,
      envMapIntensity: 0.08,
      toneMapped: false,
    });

    const clusterPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.340, 0.110), clusterMat);
    clusterPlane.rotation.y = Math.PI;
    clusterPlane.castShadow = false;
    clusterPlane.receiveShadow = false;
    this.nismoClusterGroup.add(clusterPlane);

    this.redrawLive4Dials(0, 900, 1, -0.30, 0.44, false);

    // Clean zero-cost glossy tinted mirror material reflecting the golden-hour sky cleanly at 0 FPS cost!
    this.glossyMirrorMat = new THREE.MeshStandardMaterial({
      name: 'R34_GlossySunsetMirrorGlass',
      color: new THREE.Color(0xb8c8dc),
      metalness: 0.95,
      roughness: 0.06,
      envMapIntensity: 1.3,
      side: THREE.DoubleSide,
    });

    // 4. Exact Bezel-Fitted Interior Center Rearview Mirror (zero-cost glossy tinted mirror, zero extra render pass!)
    this.centerMirrorMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(mirrorWidth, mirrorHeight),
      this.glossyMirrorMat
    );
    this.centerMirrorMesh.name = 'R34_CenterRearviewMirror_GlossyGlass';
    this.centerMirrorMesh.position.set(mirrorCenter.x, mirrorCenter.y, mirrorCenter.z - 0.002);
    this.centerMirrorMesh.rotation.y = Math.PI;
    this.centerMirrorMesh.castShadow = false;
    this.centerMirrorMesh.receiveShadow = false;
    this.centerMirrorMesh.visible = true;
    carVisualRoot.add(this.centerMirrorMesh);

    // 5. Zero-Cost Glossy Reflective Left & Right Side Mirrors (same glossy tinted sunset mirror material!)
    if (colouredMesh) {
      buildGlossyReflectiveSideMirrors(carVisualRoot, colouredMesh, this.glossyMirrorMat);
    }

    // 6. Ultra-subtle 0.2 ambient cabin fill strictly inside Cockpit View (zero orange glare!)
    this.cabinAmbientFill = new THREE.PointLight(0xd6def2, 0.2, 2.2, 2.0);
    this.cabinAmbientFill.position.set(
      this.wheelLocal.x * 0.5,
      this.wheelLocal.y + 0.28,
      this.wheelLocal.z - 0.18
    );
    this.cabinAmbientFill.castShadow = false;
    this.cabinAmbientFill.visible = false;
    carVisualRoot.add(this.cabinAmbientFill);
  }

  private drawNeedle(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    r: number,
    frac01: number
  ): void {
    const clamped = THREE.MathUtils.clamp(frac01, 0, 1);
    const ang = DIAL_START + clamped * DIAL_SWEEP;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const px = -sin;
    const py = cos;

    const tipLen = r * 0.80;
    const tailLen = r * 0.20;
    const baseHalfW = Math.max(1.5, r * 0.036);
    const tipHalfW = Math.max(0.7, r * 0.013);

    // Layered vector fill (zero shadowBlur!)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.30)';
    ctx.beginPath();
    ctx.moveTo(cx - cos * tailLen + px * baseHalfW + 1, cy - sin * tailLen + py * baseHalfW + 1.5);
    ctx.lineTo(cx - cos * tailLen - px * baseHalfW + 1, cy - sin * tailLen - py * baseHalfW + 1.5);
    ctx.lineTo(cx + cos * tipLen - px * tipHalfW + 1, cy + sin * tipLen - py * tipHalfW + 1.5);
    ctx.lineTo(cx + cos * tipLen + px * tipHalfW + 1, cy + sin * tipLen + py * tipHalfW + 1.5);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ff1822';
    ctx.beginPath();
    ctx.moveTo(cx - cos * tailLen + px * baseHalfW, cy - sin * tailLen + py * baseHalfW);
    ctx.lineTo(cx - cos * tailLen - px * baseHalfW, cy - sin * tailLen - py * baseHalfW);
    ctx.lineTo(cx + cos * tipLen - px * tipHalfW, cy + sin * tipLen - py * tipHalfW);
    ctx.lineTo(cx + cos * tipLen + px * tipHalfW, cy + sin * tipLen + py * tipHalfW);
    ctx.closePath();
    ctx.fill();

    const capR = Math.max(3.5, r * 0.115);
    ctx.fillStyle = '#141820';
    ctx.beginPath();
    ctx.arc(cx, cy, capR, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#4e586a';
    ctx.beginPath();
    ctx.arc(cx - capR * 0.2, cy - capR * 0.2, capR * 0.45, 0, Math.PI * 2);
    ctx.fill();
  }

  private redrawLive4Dials(
    speedKmh: number,
    rpm: number,
    gear: number,
    boostBar: number,
    tempFrac: number,
    shiftLedLit: boolean
  ): void {
    const ctx = this.liveCtx;
    ctx.drawImage(this.staticDialBackdrop, 0, 0);

    // Compact bottom digital GEAR (R, N, 1-6) + KM/H LED readout inside Center-Left Speedometer (512x160 coords)
    const lcdW = 66;
    const lcdH = 19;
    const lcdX = DIAL_SPEEDO.cx - lcdW * 0.5;
    const lcdY = DIAL_SPEEDO.cy + 29;
    ctx.fillStyle = '#090d14';
    ctx.fillRect(lcdX, lcdY, lcdW, lcdH);
    ctx.strokeStyle = '#485266';
    ctx.lineWidth = 1;
    ctx.strokeRect(lcdX, lcdY, lcdW, lcdH);

    ctx.fillStyle = '#ff9840';
    ctx.font = '700 13px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.round(speedKmh)).padStart(3, ' '), lcdX + 42, lcdY + 10);

    const gearStr = gear === -1 ? 'R' : gear === 0 ? 'N' : String(gear);
    ctx.fillStyle = '#e01426';
    ctx.fillRect(lcdX + 46, lcdY + 2, 17, 15);
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 12px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(gearStr, lcdX + 54.5, lcdY + 10);

    // Subtle red shift warning dot inside upper Center-Right Tachometer (> 7,750 RPM)
    ctx.beginPath();
    ctx.arc(DIAL_TACH.cx, DIAL_TACH.cy - 34, 3.8, 0, Math.PI * 2);
    ctx.fillStyle = shiftLedLit ? '#ff1828' : '#3a1418';
    ctx.fill();

    this.drawNeedle(ctx, DIAL_BOOST.cx, DIAL_BOOST.cy, DIAL_BOOST.r, (boostBar + 0.5) / 1.9);
    this.drawNeedle(ctx, DIAL_SPEEDO.cx, DIAL_SPEEDO.cy, DIAL_SPEEDO.r, speedKmh / 320);
    this.drawNeedle(ctx, DIAL_TACH.cx, DIAL_TACH.cy, DIAL_TACH.r, rpm / 10000);
    this.drawNeedle(ctx, DIAL_TEMP.cx, DIAL_TEMP.cy, DIAL_TEMP.r, tempFrac);

    this.liveTex.needsUpdate = true;
  }

  public setCockpitMode(isCockpit: boolean): void {
    this.nismoClusterGroup.visible = isCockpit;
    this.driverHandsGroup.visible = isCockpit;
    this.cabinAmbientFill.visible = isCockpit;
  }

  public update(
    dt: number,
    telemetry: VehicleTelemetry,
    isCockpit: boolean,
    maxLowSpeedSteerRad = (34 * Math.PI) / 180
  ): void {
    this.elapsedSeconds += dt;
    this.setCockpitMode(isCockpit);

    // 1. Smoothly rotate the unified 1-piece MOMO wheel + gloved hands (+-145 deg visual lock)
    const steerFraction = THREE.MathUtils.clamp(
      telemetry.steeringAngle / Math.max(0.25, maxLowSpeedSteerRad),
      -1,
      1
    );
    const maxVisualLockRad = (145 * Math.PI) / 180;
    const targetWheelZ = -steerFraction * maxVisualLockRad;
    this.smoothedSteerRad = THREE.MathUtils.damp(this.smoothedSteerRad, targetWheelZ, 10, dt);
    this.steeringSpinPivot.rotation.z = this.smoothedSteerRad;

    if (!isCockpit) return;

    // Smooth needle state every frame, but throttle CanvasTexture upload strictly to 20 Hz (50 ms)!
    this.smoothedRpm = THREE.MathUtils.damp(this.smoothedRpm, telemetry.rpm, 20, dt);
    this.smoothedSpeed = THREE.MathUtils.damp(this.smoothedSpeed, telemetry.speedKmh, 13, dt);
    this.smoothedBoost = THREE.MathUtils.damp(this.smoothedBoost, telemetry.boostBar, 14, dt);

    const targetTemp = THREE.MathUtils.clamp(
      0.46 + Math.min(0.08, this.elapsedSeconds * 0.002) + (this.smoothedRpm / 10000) * 0.16,
      0.35,
      0.74
    );
    this.smoothedTemp = THREE.MathUtils.damp(this.smoothedTemp, targetTemp, 3.0, dt);

    this.clusterRedrawTimer += dt;
    if (this.clusterRedrawTimer < 0.05) return; // Strictly 20 Hz (50 ms) max!
    this.clusterRedrawTimer = 0;

    let shiftLit = false;
    if (telemetry.rpm >= 7750 && telemetry.gear >= 1) {
      this.shiftFlashTimer += 0.05 * 22;
      shiftLit = Math.sin(this.shiftFlashTimer) > -0.2;
    } else {
      this.shiftFlashTimer = 0;
    }

    this.redrawLive4Dials(
      this.smoothedSpeed,
      this.smoothedRpm,
      telemetry.gear,
      this.smoothedBoost,
      this.smoothedTemp,
      shiftLit
    );
  }
}
