import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import {
  E75PlacementsData,
  LandmarkPhysicsData,
  MAP_SCALE,
  PlacementTransform,
  StaticBoxCollider,
  StaticCylinderCollider,
} from '../types';
import { createWetAsphaltMaterial, WetAsphaltUniforms } from '../graphics/WetAsphaltMaterial';
import { createNHASignTexture } from '../graphics/NHASignTexture';
import { createFoliageMaterials, FoliageShaderHandle } from '../graphics/FoliageMaterial';
import {
  createMountainMaterial,
  createStoneRetainingWallMaterial,
  MountainShaderUniforms,
} from '../graphics/MountainMaterial';
import { createHighwayHardwareMaterials } from '../graphics/HighwayMaterials';
import { ValleyVista } from './ValleyVista';
import { ChunkStreamer } from './ChunkStreamer';
import { buildStartingBay, StartingBayHandle } from './StartingBay';
import { R34InteriorController } from '../car/R34Cluster';

export interface WheelCornerRig {
  /** Direct child of unscaled carVisualRoot (scale 1,1,1); positioned at local hub & rotates around Y for front steering */
  steerPivot: THREE.Group;
  /** Child of steerPivot at (0,0,0); rotates strictly around local +X for smooth tire + Nismo rim + disc spin */
  spinPivot: THREE.Group;
  /** Hub offset in unscaled carVisualRoot meter space (X/Z centered, lowest tire at Y=0) */
  restOffset: THREE.Vector3;
  /** Exact measured outer tire radius in meters */
  radius: number;
}

export interface HeroCarRig {
  /** Unscaled meter wrapper (scale strictly 1, 1, 1 — 1 unit = 1 real meter) */
  chassisRoot: THREE.Group;
  /** Complete R34 GT-R model normalized inside chassisRoot (visible in both Chase & Cockpit views) */
  r34Model: THREE.Group;
  wheelCorners: [WheelCornerRig, WheelCornerRig, WheelCornerRig, WheelCornerRig]; // FL, FR, RL, RR
  /** Fitted convex-hull vertex cloud extracted directly from normalized R34 body meshes */
  bodyHullPoints: Float32Array;
  /** Real `red_glass` classic R34 quad round taillight materials */
  brakelightMaterials: THREE.MeshStandardMaterial[];
  /** Real R34 extracted steering wheel + hard-clamped 0.30x0.11 m Nismo cluster */
  interior: R34InteriorController;
  hasSeparateWheels: boolean;
}

export interface TrimeshBuffer {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface LoadedWorld {
  placements: E75PlacementsData;
  roadCollider: TrimeshBuffer;
  landmarkPhysics: LandmarkPhysicsData;
  wetAsphaltUniforms: WetAsphaltUniforms;
  mountainUniforms: MountainShaderUniforms;
  foliageShaders: FoliageShaderHandle;
  valleyVista: ValleyVista;
  chunkStreamer: ChunkStreamer;
  startingBay: StartingBayHandle;
  heroCar: HeroCarRig;
}

interface PrimitivePart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  allowTint: boolean;
}

// Wheel corner labels in strict unscaled carVisualRoot meter space (+Z forward, +X left, -X right)
const WHEEL_CORNER_LABELS = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'] as const;

function enforceTextureAnisotropy(mat: THREE.Material, aniso: number): void {
  const m = mat as unknown as Record<string, unknown>;
  for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) {
    const tex = m[key];
    if (tex instanceof THREE.Texture) {
      tex.anisotropy = aniso;
      tex.needsUpdate = true;
    }
  }
}

function upgradeToClearcoatMaterial(
  src: THREE.MeshStandardMaterial,
  clearcoat: number,
  clearcoatRoughness: number,
  envMapIntensity: number
): THREE.MeshPhysicalMaterial {
  if (src instanceof THREE.MeshPhysicalMaterial) {
    src.clearcoat = clearcoat;
    src.clearcoatRoughness = clearcoatRoughness;
    src.envMapIntensity = envMapIntensity;
    src.roughness = Math.min(0.24, Math.max(0.12, src.roughness));
    src.needsUpdate = true;
    return src;
  }

  const phys = new THREE.MeshPhysicalMaterial({
    name: src.name,
    color: src.color.clone(),
    map: src.map,
    normalMap: src.normalMap,
    normalScale: src.normalScale.clone(),
    roughnessMap: src.roughnessMap,
    metalnessMap: src.metalnessMap,
    aoMap: src.aoMap,
    metalness: Math.max(0.35, src.metalness),
    roughness: 0.16,
    clearcoat,
    clearcoatRoughness,
    envMapIntensity,
  });
  return phys;
}

function extractMeshTrimesh(mesh: THREE.Mesh): TrimeshBuffer {
  const geom = mesh.geometry;
  const posAttr = geom.attributes.position;
  const vCount = posAttr.count;
  const vertices = new Float32Array(vCount * 3);

  mesh.updateWorldMatrix(true, false);
  const v = new THREE.Vector3();
  for (let i = 0; i < vCount; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
    vertices[i * 3] = v.x;
    vertices[i * 3 + 1] = v.y;
    vertices[i * 3 + 2] = v.z;
  }

  let indices: Uint32Array;
  if (geom.index) {
    const src = geom.index.array;
    indices = new Uint32Array(src.length);
    for (let i = 0; i < src.length; i++) {
      indices[i] = src[i];
    }
  } else {
    indices = new Uint32Array(vCount);
    for (let i = 0; i < vCount; i++) {
      indices[i] = i;
    }
  }

  return { vertices, indices };
}

function getRoadChunkAncestorIndex(obj: THREE.Object3D): number | null {
  let curr: THREE.Object3D | null = obj;
  while (curr) {
    const m = /^RoadChunk_(\d+)$/.exec(curr.name);
    if (m) return parseInt(m[1], 10);
    curr = curr.parent;
  }
  return null;
}

/**
 * Extracts a fitted, ground-cleared 3D point cloud directly from normalized R34 body meshes
 * (excluding wheels) for Rapier's `ColliderDesc.convexHull(...)`.
 */
function extractFittedBodyHullPoints(
  carVisualRoot: THREE.Group,
  r34Model: THREE.Object3D,
  excludedMeshes: Set<THREE.Object3D>
): Float32Array {
  const sampled: number[] = [];
  const tmp = new THREE.Vector3();
  carVisualRoot.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(carVisualRoot.matrixWorld).invert();

  r34Model.traverse((node) => {
    if (!(node instanceof THREE.Mesh) || excludedMeshes.has(node)) return;
    const pos = node.geometry.getAttribute('position');
    if (!pos || pos.count === 0) return;

    const stride = Math.max(1, Math.floor(pos.count / 90));
    for (let i = 0; i < pos.count; i += stride) {
      tmp.fromBufferAttribute(pos, i).applyMatrix4(node.matrixWorld).applyMatrix4(invRoot);
      // Keep generous underbody clearance (>= 0.40 m before 0.12 m roundRadius -> 0.28 m ground clearance!)
      if (tmp.y < 0.40) continue;
      sampled.push(tmp.x * 0.96, tmp.y, tmp.z * 0.985);
    }
  });

  if (sampled.length > 480 * 3) {
    const step = Math.ceil(sampled.length / 3 / 420);
    const reduced: number[] = [];
    for (let i = 0; i < sampled.length; i += step * 3) {
      reduced.push(sampled[i], sampled[i + 1], sampled[i + 2]);
    }
    return new Float32Array(reduced);
  }
  return new Float32Array(sampled);
}

function hasWheelWellAncestorOrName(mesh: THREE.Mesh): boolean {
  let curr: THREE.Object3D | null = mesh;
  while (curr) {
    const n = (curr.name || '').toLowerCase();
    if (
      /^w[1-4]$/.test(n) ||
      n.includes('wheel') ||
      n.includes('tire') ||
      n.includes('rim') ||
      n.includes('caliper') ||
      n.includes('calliper') ||
      n.includes('brakedisc') ||
      n.includes('bolt') ||
      n.includes('nismo')
    ) {
      return true;
    }
    curr = curr.parent;
  }
  return false;
}

function isBrakeCaliperMesh(mesh: THREE.Mesh): boolean {
  let curr: THREE.Object3D | null = mesh;
  while (curr) {
    const n = (curr.name || '').toLowerCase();
    if (n.includes('caliper') || n.includes('calliper') || n.includes('polysurface98') || n.includes('polysurface100')) {
      return true;
    }
    curr = curr.parent;
  }
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.some((m) => (m?.name || '').toLowerCase().includes('calliper'));
}

/**
 * Builds the complete Nissan Skyline GT-R R34 rig inside an UNSCALED meter wrapper (`carVisualRoot`, scale strictly 1,1,1):
 *  1. Normalizes orientation (longest horizontal axis along Z, front hood/headlights facing +Z verified from mesh bounds),
 *     scales uniformly to 4.60 m length, centers X/Z at 0, and sits lowest tire flush at Y = 0.
 *  2. Collects wheel/rim/disc/caliper meshes strictly inside the 4 real wheel wells (localY < 0.55, |localX| > 0.55, |localZ| > 0.80),
 *     creates `steerPivot` -> `spinPivot` as direct children of unscaled `carVisualRoot`, and reparents via `.attach()` (NEVER `.add()`!).
 *  3. Keeps ALL pivots, gauges, steering wheel, and camera anchors strictly in unscaled `carVisualRoot` meter space.
 */
function createMobileContactShadowMesh(): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 128, 12, 64, 128, 62);
  grad.addColorStop(0, 'rgba(6, 5, 10, 0.82)');
  grad.addColorStop(0.55, 'rgba(6, 5, 10, 0.45)');
  grad.addColorStop(1, 'rgba(6, 5, 10, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2.35, 5.05), mat);
  mesh.rotation.x = -Math.PI * 0.5;
  mesh.position.set(0, 0.025, 0);
  mesh.name = 'R34_MobileContactShadow';
  return mesh;
}

function buildSkylineR34Rig(
  scene: THREE.Scene,
  r34Model: THREE.Group,
  isMobile: boolean,
  aniso: number
): HeroCarRig {
  // Strictly UNSCALED meter wrapper (scale = 1, 1, 1 — 1 unit = 1 real meter!)
  const carVisualRoot = new THREE.Group();
  carVisualRoot.name = 'Skyline_R34_CarVisualRoot';
  carVisualRoot.scale.set(1, 1, 1);

  carVisualRoot.add(r34Model);
  carVisualRoot.updateMatrixWorld(true);

  // 1a. Verify 90-deg orientation & front (+Z) vs rear (-Z) from real hood/wing/taillight bounds (never guess!)
  const rawBox = new THREE.Box3().setFromObject(r34Model);
  const rawSize = rawBox.getSize(new THREE.Vector3());

  if (rawSize.x > rawSize.z) {
    r34Model.rotation.y += Math.PI * 0.5;
    carVisualRoot.updateMatrixWorld(true);
  }

  // Verify front hood (`Hood2a`) has greater +Z than rear wing / `red_glass` taillights
  let hoodObj: THREE.Object3D | null = null;
  let rearObj: THREE.Object3D | null = null;
  r34Model.traverse((obj) => {
    const n = (obj.name || '').toLowerCase();
    if (!hoodObj && n.includes('hood2a_paint')) hoodObj = obj;
    if (!rearObj && (n.includes('wing2a_paint') || n.includes('red_glass'))) rearObj = obj;
  });
  if (hoodObj && rearObj) {
    const hoodCenter = new THREE.Box3().setFromObject(hoodObj).getCenter(new THREE.Vector3());
    const rearCenter = new THREE.Box3().setFromObject(rearObj).getCenter(new THREE.Vector3());
    if (hoodCenter.z < rearCenter.z) {
      r34Model.rotation.y += Math.PI;
      carVisualRoot.updateMatrixWorld(true);
    }
  }

  // 1b. Uniform real-world scale to exact 4.60 m length (applied ONLY to r34Model, NEVER carVisualRoot!)
  const orientedBox = new THREE.Box3().setFromObject(r34Model);
  const orientedSize = orientedBox.getSize(new THREE.Vector3());
  const longestHorizontalSize = Math.max(orientedSize.x, orientedSize.z);
  const uniformScale = longestHorizontalSize > 1e-5 ? 4.60 / longestHorizontalSize : 1.0;

  r34Model.scale.multiplyScalar(uniformScale);
  carVisualRoot.updateMatrixWorld(true);

  // 1c. Center X/Z at 0 and sit lowest tire vertex flush at Y = 0 in carVisualRoot meter space
  const scaledBox = new THREE.Box3().setFromObject(r34Model);
  const scaledCenter = scaledBox.getCenter(new THREE.Vector3());
  r34Model.position.set(
    r34Model.position.x - scaledCenter.x,
    r34Model.position.y - scaledBox.min.y,
    r34Model.position.z - scaledCenter.z
  );
  carVisualRoot.updateMatrixWorld(true);

  // 2. Refine real R34 PBR materials for v0.5 Golden-Hour semi-realism + locate Interior_Geo & Coloured_Geo (side mirrors)
  const brakelightMaterials: THREE.MeshStandardMaterial[] = [];
  const upgradedPaintMap = new Map<THREE.Material, THREE.MeshPhysicalMaterial>();
  let interiorMesh: THREE.Mesh | null = null;
  let colouredMesh: THREE.Mesh | null = null;

  r34Model.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const meshName = node.name || '';
    const isInterior = meshName.includes('Interior_Geo');
    const isGlass = meshName.includes('Window_Geo') || meshName.includes('WindowInside');

    node.castShadow = !isMobile && !isInterior && !isGlass;
    node.receiveShadow = false;

    if (isInterior && !interiorMesh) {
      interiorMesh = node;
    }
    if (meshName.includes('Kit2_Coloured_Geo') && !colouredMesh) {
      colouredMesh = node;
    }

    const srcMats = Array.isArray(node.material) ? node.material : [node.material];
    const outMats = srcMats.map((mat) => {
      if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;
      const mName = mat.name || '';

      if (mName.includes('PaintTNR_Material') || mName.includes('Paint')) {
        let phys = upgradedPaintMap.get(mat);
        if (!phys) {
          phys = upgradeToClearcoatMaterial(mat, 0.90, 0.12, 0.85);
          enforceTextureAnisotropy(phys, aniso);
          upgradedPaintMap.set(mat, phys);
        }
        return phys;
      }

      if (mName === 'red_glass') {
        mat.color = new THREE.Color(0x550408);
        mat.emissive = new THREE.Color(0xe00a14);
        mat.emissiveIntensity = 1.2;
        mat.opacity = 0.90;
        mat.roughness = 0.16;
        mat.envMapIntensity = 0.60;
        if (!brakelightMaterials.includes(mat)) {
          brakelightMaterials.push(mat);
        }
      } else if (mName === 'orange_glass') {
        mat.emissive = new THREE.Color(0x000000);
        mat.emissiveIntensity = 0.0;
        mat.roughness = 0.18;
        mat.envMapIntensity = 0.55;
      } else if (mName.includes('LightC_Material')) {
        mat.emissive = new THREE.Color(0x000000);
        mat.emissiveIntensity = 0.0;
        mat.envMapIntensity = 0.85;
      } else if (mName.includes('Window_Material')) {
        mat.transparent = true;
        mat.opacity = 0.20;
        mat.roughness = 0.06;
        mat.metalness = 0.05;
        mat.envMapIntensity = 0.72;
        mat.depthWrite = false;
      } else if (mName.includes('InteriorA_Material')) {
        mat.side = THREE.DoubleSide;
        mat.roughness = Math.max(0.76, mat.roughness);
        mat.envMapIntensity = 0.34;
      } else if (mName.includes('Nismo_alloy') || mName.includes('BrakeDisc')) {
        mat.envMapIntensity = 0.82;
        mat.roughness = Math.max(0.20, mat.roughness);
      } else {
        mat.envMapIntensity = 0.62;
      }

      enforceTextureAnisotropy(mat, aniso);
      return mat;
    });

    node.material = Array.isArray(node.material) ? outMats : outMats[0];
  });

  // 3. Collect wheel/rim/disc/caliper meshes STRICTLY inside the 4 real wheel wells:
  //    localY < 0.55, |localX| > 0.55, |localZ| > 0.80 (in unscaled carVisualRoot meter space!)
  carVisualRoot.updateMatrixWorld(true);
  const cornerSpinMeshes: [THREE.Mesh[], THREE.Mesh[], THREE.Mesh[], THREE.Mesh[]] = [[], [], [], []];
  const cornerCaliperMeshes: [THREE.Mesh[], THREE.Mesh[], THREE.Mesh[], THREE.Mesh[]] = [[], [], [], []];
  const allWheelMeshes = new Set<THREE.Object3D>();
  const meshBox = new THREE.Box3();
  const meshCenter = new THREE.Vector3();

  r34Model.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    if (!hasWheelWellAncestorOrName(node)) return;

    meshBox.setFromObject(node);
    if (meshBox.isEmpty()) return;
    meshBox.getCenter(meshCenter);
    carVisualRoot.worldToLocal(meshCenter);

    // Strict wheel-well spatial filter — interior, steering wheel, or roof parts can NEVER match!
    if (meshCenter.y >= 0.55 || Math.abs(meshCenter.x) <= 0.55 || Math.abs(meshCenter.z) <= 0.80) {
      return;
    }

    // Quadrant mapping for +Z forward, +X left, -X right:
    //   0 = FL (x > 0, z > 0), 1 = FR (x < 0, z > 0), 2 = RL (x > 0, z < 0), 3 = RR (x < 0, z < 0)
    const qIdx =
      meshCenter.z > 0
        ? meshCenter.x > 0
          ? 0
          : 1
        : meshCenter.x > 0
          ? 2
          : 3;

    allWheelMeshes.add(node);
    if (isBrakeCaliperMesh(node)) {
      cornerCaliperMeshes[qIdx].push(node);
    } else {
      cornerSpinMeshes[qIdx].push(node);
    }
  });

  // Extract fitted convex-hull vertex cloud strictly from non-wheel body meshes
  const bodyHullPoints = extractFittedBodyHullPoints(carVisualRoot, r34Model, allWheelMeshes);

  // 4. Create `steerPivot` (direct child of unscaled `carVisualRoot`) -> `spinPivot` (0,0,0),
  //    then move every wheel/rim mesh via `.attach(mesh)` (NEVER `.add(mesh)`!)
  const wheelCorners: WheelCornerRig[] = [];
  const fallbackOffsets = [
    new THREE.Vector3(0.763, 0.324, 1.335),
    new THREE.Vector3(-0.763, 0.324, 1.335),
    new THREE.Vector3(0.772, 0.324, -1.335),
    new THREE.Vector3(-0.772, 0.324, -1.335),
  ];

  let foundAllWheels = true;

  for (let i = 0; i < 4; i++) {
    const spinMeshes = cornerSpinMeshes[i];
    const caliperMeshes = cornerCaliperMeshes[i];

    const steerPivot = new THREE.Group();
    steerPivot.name = `${WHEEL_CORNER_LABELS[i]}_SteerPivot`;
    const spinPivot = new THREE.Group();
    spinPivot.name = `${WHEEL_CORNER_LABELS[i]}_SpinPivot`;
    steerPivot.add(spinPivot);
    carVisualRoot.add(steerPivot);

    if (spinMeshes.length === 0) {
      foundAllWheels = false;
      steerPivot.position.copy(fallbackOffsets[i]);
      wheelCorners.push({
        steerPivot,
        spinPivot,
        restOffset: fallbackOffsets[i].clone(),
        radius: 0.324,
      });
      continue;
    }

    // Combined carVisualRoot-local Box3 center (`hubPos`) & outer radius strictly from spinning wheel + rim meshes
    const cornerBox = new THREE.Box3();
    for (const m of spinMeshes) {
      cornerBox.expandByObject(m);
    }
    const hubPos = cornerBox.getCenter(new THREE.Vector3());
    carVisualRoot.worldToLocal(hubPos);
    const cornerSize = cornerBox.getSize(new THREE.Vector3());
    const radius = Math.max(0.28, Math.min(0.38, cornerSize.y * 0.5));

    steerPivot.position.copy(hubPos);
    carVisualRoot.updateMatrixWorld(true);

    // Reparent every wheel + rim + disc mesh via `.attach()` so exact world pose & scale are preserved!
    for (const m of spinMeshes) {
      spinPivot.attach(m);
    }
    for (const c of caliperMeshes) {
      steerPivot.attach(c);
    }

    wheelCorners.push({
      steerPivot,
      spinPivot,
      restOffset: hubPos.clone(),
      radius,
    });
  }

  // 5. Real 1-Piece MOMO Steering Wheel + Gloved Hands, Live 4-Dial Cluster & Glossy Sunset Mirrors
  const interior = new R34InteriorController(
    carVisualRoot,
    interiorMesh,
    colouredMesh,
    aniso
  );

  // Mobile 60 FPS: clean grounded contact shadow plane directly under the R34 (real-time shadow map disabled)
  if (isMobile) {
    carVisualRoot.add(createMobileContactShadowMesh());
  }

  scene.add(carVisualRoot);

  return {
    chassisRoot: carVisualRoot,
    r34Model,
    wheelCorners: wheelCorners as [WheelCornerRig, WheelCornerRig, WheelCornerRig, WheelCornerRig],
    bodyHullPoints,
    brakelightMaterials,
    interior,
    hasSeparateWheels: foundAllWheels,
  };
}

export async function loadE75World(
  scene: THREE.Scene,
  maxAnisotropy: number,
  isMobile = false,
  onProgress?: (label: string, pct: number) => void
): Promise<LoadedWorld> {
  const baseUrl = import.meta.env.BASE_URL;
  const aniso = Math.min(8, Math.max(1, maxAnisotropy));
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(`${baseUrl}draco/`);

  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  const progressWeights = {
    visual: 0,
    collider: 0,
    props: 0,
    r34: 0,
    startPump: 0,
    endPlaza: 0,
    json: 0,
  };
  const reportAssetProgress = (label: string): void => {
    const pct =
      10 +
      (progressWeights.visual * 0.16 +
        progressWeights.collider * 0.20 +
        progressWeights.props * 0.08 +
        progressWeights.r34 * 0.36 +
        progressWeights.startPump * 0.08 +
        progressWeights.endPlaza * 0.08 +
        progressWeights.json * 0.04) *
        82;
    onProgress?.(label, Math.min(90, pct));
  };

  const trackLoad = (
    key: keyof typeof progressWeights,
    url: string,
    label: string
  ) =>
    gltfLoader
      .loadAsync(url, (evt) => {
        if (evt.total > 0) {
          progressWeights[key] = Math.min(1, evt.loaded / evt.total);
          reportAssetProgress(label);
        }
      })
      .then((res) => {
        progressWeights[key] = 1;
        reportAssetProgress(label);
        return res;
      });

  reportAssetProgress('Streaming E-75 Expressway, Landmarks & Skyline GT-R R34...');

  const [visualGltf, colliderGltf, propsGltf, r34Gltf, startPumpGltf, endPlazaGltf, rawPlacements] =
    await Promise.all([
      trackLoad('visual', `${baseUrl}models/e75_visual.glb`, 'Loading E-75 highway chunks...'),
      trackLoad('collider', `${baseUrl}models/e75_collider.glb`, 'Loading physics road surface...'),
      trackLoad('props', `${baseUrl}models/e75_props.glb`, 'Loading Himalayan pines & hardware...'),
      trackLoad('r34', `${baseUrl}models/r34_gtr.glb`, 'Loading Nissan Skyline GT-R R34...'),
      trackLoad('startPump', `${baseUrl}models/e75_start_pump.glb`, 'Loading E-75 Start Petrol Pump...'),
      trackLoad('endPlaza', `${baseUrl}models/e75_end_plaza.glb`, 'Loading Murree Finish Overlook Plaza...'),
      fetch(`${baseUrl}models/e75_placements.json`).then((r) => {
        if (!r.ok) throw new Error(`Failed to load e75_placements.json: ${r.status}`);
        progressWeights.json = 1;
        reportAssetProgress('Loading route placements...');
        return r.json() as Promise<E75PlacementsData>;
      }),
    ]);

  onProgress?.('Scaling E-75 Expressway & aligning landmarks...', 91);

  // =========================================================================
  // 1. UNIFORM MAP_SCALE (1.45x) ACROSS VISUALS, COLLIDERS, SPLINES & PROPS
  // =========================================================================
  const scalePropList = (list?: PlacementTransform[]): PlacementTransform[] =>
    (list ?? []).map((item) => ({
      ...item,
      position: [
        item.position[0] * MAP_SCALE,
        item.position[1] * MAP_SCALE,
        item.position[2] * MAP_SCALE,
      ],
      scale: item.scale * MAP_SCALE,
      bulb: item.bulb
        ? [item.bulb[0] * MAP_SCALE, item.bulb[1] * MAP_SCALE, item.bulb[2] * MAP_SCALE]
        : undefined,
    }));

  const rawSplinePoints: [number, number, number][] =
    rawPlacements.splinePoints && rawPlacements.splinePoints.length > 0
      ? rawPlacements.splinePoints
      : rawPlacements.splineSamples.map((s) => [s[0], s[1], s[2]]);

  const splinePoints: [number, number, number][] = rawSplinePoints.map((p) => [
    p[0] * MAP_SCALE,
    p[1] * MAP_SCALE,
    p[2] * MAP_SCALE,
  ]);

  const splineSamples: [number, number, number, number, number, number][] =
    rawPlacements.splineSamples.map((s) => [
      s[0] * MAP_SCALE,
      s[1] * MAP_SCALE,
      s[2] * MAP_SCALE,
      s[3] * MAP_SCALE,
      s[4], // gradePct invariant under uniform scale
      s[5], // uphillYaw invariant under uniform scale
    ]);

  const chunkSize = (rawPlacements.chunkSize ?? 250) * MAP_SCALE;
  const chunkCount = rawPlacements.chunkCount ?? 27;

  const placements: E75PlacementsData = {
    ...rawPlacements,
    chunkSize,
    chunkCount,
    splinePoints,
    splineSamples,
    uphillSpawn: {
      position: [
        rawPlacements.uphillSpawn.position[0] * MAP_SCALE,
        rawPlacements.uphillSpawn.position[1] * MAP_SCALE,
        rawPlacements.uphillSpawn.position[2] * MAP_SCALE,
      ],
      yaw: rawPlacements.uphillSpawn.yaw,
      pitch: rawPlacements.uphillSpawn.pitch,
    },
    downhillSpawn: {
      position: [
        rawPlacements.downhillSpawn.position[0] * MAP_SCALE,
        rawPlacements.downhillSpawn.position[1] * MAP_SCALE,
        rawPlacements.downhillSpawn.position[2] * MAP_SCALE,
      ],
      yaw: rawPlacements.downhillSpawn.yaw,
      pitch: rawPlacements.downhillSpawn.pitch,
    },
    chir_pine_tall_a: scalePropList(rawPlacements.chir_pine_tall_a),
    chir_pine_tall_b: scalePropList(rawPlacements.chir_pine_tall_b),
    chir_pine_young_c: scalePropList(rawPlacements.chir_pine_young_c),
    deodar_cedar_a: scalePropList(rawPlacements.deodar_cedar_a),
    hillside_shrub_a: scalePropList(rawPlacements.hillside_shrub_a),
    guardrail_post: scalePropList(rawPlacements.guardrail_post),
    guardrail_reflector_l: scalePropList(rawPlacements.guardrail_reflector_l),
    guardrail_reflector_r: scalePropList(rawPlacements.guardrail_reflector_r),
    antiglare_blade: scalePropList(rawPlacements.antiglare_blade),
    median_reflector: scalePropList(rawPlacements.median_reflector),
    cliff_rock_a: scalePropList(rawPlacements.cliff_rock_a),
    cliff_rock_b: scalePropList(rawPlacements.cliff_rock_b),
    cliff_rock_c: scalePropList(rawPlacements.cliff_rock_c),
    highway_lamp: scalePropList(rawPlacements.highway_lamp),
    chevron_board: scalePropList(rawPlacements.chevron_board),
    cats_eye_red: scalePropList(rawPlacements.cats_eye_red),
    cats_eye_white: scalePropList(rawPlacements.cats_eye_white),
    villageLights: (rawPlacements.villageLights ?? []).map((v) => [
      v[0] * MAP_SCALE,
      v[1] * MAP_SCALE,
      v[2] * MAP_SCALE,
      v[3],
    ]),
  };

  // Scale e75_visual.glb & e75_collider.glb uniformly by MAP_SCALE BEFORE extracting trimeshes or bounding spheres!
  visualGltf.scene.scale.setScalar(MAP_SCALE);
  visualGltf.scene.updateMatrixWorld(true);

  colliderGltf.scene.scale.setScalar(MAP_SCALE);
  colliderGltf.scene.updateMatrixWorld(true);

  let roadCollider: TrimeshBuffer = { vertices: new Float32Array(0), indices: new Uint32Array(0) };
  let colliderRoadMesh: THREE.Mesh | null = null;
  colliderGltf.scene.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    if (child.name.includes('Collider_Road')) {
      colliderRoadMesh = child;
      roadCollider = extractMeshTrimesh(child);
    } else if (!child.name.includes('Collider_Walls') && roadCollider.vertices.length === 0) {
      colliderRoadMesh = child;
      roadCollider = extractMeshTrimesh(child);
    }
  });

  // Helper: Raycast straight down onto the scaled Group 1 road surface for exact groundY
  const roadRaycaster = new THREE.Raycaster();
  const downDir = new THREE.Vector3(0, -1, 0);
  const raycastRoadSurfaceY = (x: number, approxY: number, z: number): number => {
    if (!colliderRoadMesh) return approxY;
    roadRaycaster.set(new THREE.Vector3(x, approxY + 30.0, z), downDir);
    const hits = roadRaycaster.intersectObject(colliderRoadMesh, false);
    if (hits.length > 0) {
      return hits[0].point.y;
    }
    return approxY;
  };

  const { material: asphaltMat, uniforms: wetAsphaltUniforms } = createWetAsphaltMaterial();
  const { corridorMaterial, boulderMaterial, uniforms: mountainUniforms } = createMountainMaterial(aniso);
  const stoneWallMat = createStoneRetainingWallMaterial();
  const hwMats = createHighwayHardwareMaterials(aniso);
  const foliageShaders = createFoliageMaterials(aniso);
  const nhaSignTex = createNHASignTexture(aniso);

  const chunkStreamer = new ChunkStreamer(splinePoints, chunkSize, chunkCount);

  const registeredChunks = new Set<number>();
  visualGltf.scene.traverse((node) => {
    const chunkMatch = /^RoadChunk_(\d+)$/.exec(node.name);
    if (chunkMatch) {
      const idx = parseInt(chunkMatch[1], 10);
      if (!registeredChunks.has(idx)) {
        registeredChunks.add(idx);
        chunkStreamer.registerChunkObject(idx, node);
      }
    } else if (node.name === 'E75_NHA_Gantry' || node.name === 'NHA_Sign_Face') {
      chunkStreamer.registerChunkObject(
        Math.min(chunkCount - 1, Math.floor((250 * MAP_SCALE) / chunkSize)),
        node
      );
    } else if (node.name === 'E75_Overpass') {
      chunkStreamer.registerChunkObject(
        Math.min(chunkCount - 1, Math.floor((1800 * MAP_SCALE) / chunkSize)),
        node
      );
    }
  });

  visualGltf.scene.traverse((child) => {
    child.updateMatrix();
    child.matrixAutoUpdate = false;
    if (!(child instanceof THREE.Mesh)) return;
    child.frustumCulled = true;
    child.castShadow = false;
    child.receiveShadow = false;

    const srcMat = Array.isArray(child.material) ? child.material[0] : child.material;
    const matName = srcMat?.name || '';
    const isRoadChunkChild = getRoadChunkAncestorIndex(child) !== null;

    if (child.name === 'E75_Asphalt' || matName.includes('E75_Asphalt')) {
      child.material = asphaltMat;
      child.receiveShadow = !isMobile;
    } else if (child.name === 'E75_ValleyTerrain' || child.name === 'E75_VistaMountains') {
      child.material = boulderMaterial;
    } else if (
      child.name === 'E75_MountainCliffs' ||
      (isRoadChunkChild && matName.includes('Himalayan_Mountain'))
    ) {
      child.material = corridorMaterial;
    } else if (
      child.name.startsWith('E75_Guardrail_L') ||
      child.name.startsWith('E75_Guardrail_R') ||
      matName.includes('Guardrail_Steel')
    ) {
      child.material = hwMats.guardrailSteel;
    } else if (matName.includes('Barrier_Concrete')) {
      child.material = hwMats.barrierConcrete;
    } else if (matName.includes('Stone_Masonry')) {
      child.material = stoneWallMat;
    } else if (child.name === 'NHA_Sign_Face' || matName.includes('NHA_Sign_Face')) {
      child.material = new THREE.MeshStandardMaterial({
        map: nhaSignTex,
        roughness: 0.58,
        metalness: 0.04,
        envMapIntensity: 0.40,
      });
    } else {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          m.envMapIntensity = 0.45;
          if (m.name.includes('Lamp_Emissive')) {
            m.emissive = new THREE.Color(0xffc994);
            m.emissiveIntensity = 0.35;
          }
        }
        enforceTextureAnisotropy(m, aniso);
      }
    }
  });
  scene.add(visualGltf.scene);

  // =========================================================================
  // 2. START PETROL PUMP (`e75_start_pump.glb` at 1.0x real meters) & LAUNCH SPAWN
  // =========================================================================
  const drivableDecks: { vertices: Float32Array; indices: Uint32Array }[] = [];
  const wallBoxes: StaticBoxCollider[] = [];
  const wallCylinders: StaticCylinderCollider[] = [];

  const localToWorldPos = (
    origin: THREE.Vector3,
    yaw: number,
    lx: number,
    ly: number,
    lz: number
  ): [number, number, number] => {
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    return [
      origin.x + lx * cosY + lz * sinY,
      origin.y + ly,
      origin.z - lx * sinY + lz * cosY,
    ];
  };

  const addLocalDeckQuad = (
    origin: THREE.Vector3,
    yaw: number,
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    yOff: number
  ): void => {
    const p00 = localToWorldPos(origin, yaw, x0, yOff, z0);
    const p10 = localToWorldPos(origin, yaw, x1, yOff, z0);
    const p11 = localToWorldPos(origin, yaw, x1, yOff, z1);
    const p01 = localToWorldPos(origin, yaw, x0, yOff, z1);
    drivableDecks.push({
      vertices: new Float32Array([...p00, ...p10, ...p11, ...p01]),
      indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
    });
  };

  const addLocalWallBox = (
    origin: THREE.Vector3,
    yaw: number,
    lx: number,
    ly: number,
    lz: number,
    hx: number,
    hy: number,
    hz: number,
    extraYaw = 0
  ): void => {
    wallBoxes.push({
      center: localToWorldPos(origin, yaw, lx, ly, lz),
      rotationY: yaw + extraYaw,
      halfExtents: [hx, hy, hz],
    });
  };

  // Start Petrol Pump sits cleanly on the open valley shoulder beside the uphill launch lane (~81 m from road start)
  const startStationIdx = Math.min(splinePoints.length - 10, 14);
  const spCurr = splinePoints[startStationIdx];
  const spPrev = splinePoints[Math.max(0, startStationIdx - 2)];
  const spNext = splinePoints[Math.min(splinePoints.length - 1, startStationIdx + 2)];
  const startTangent = new THREE.Vector3(spNext[0] - spPrev[0], 0, spNext[2] - spPrev[2]).normalize();
  const startYaw = Math.atan2(startTangent.x, startTangent.z);
  const startLocalX = new THREE.Vector3(Math.cos(startYaw), 0, -Math.sin(startYaw));
  const startGradePitch = Math.atan2(
    spNext[1] - spPrev[1],
    Math.max(1e-3, Math.hypot(spNext[0] - spPrev[0], spNext[2] - spPrev[2]))
  );

  // Align apron inner edge (local X = +5.50 m) flush with scaled uphill outer shoulder (+8.5 * MAP_SCALE = 12.325 m)
  const scaledOuterEdge = 8.5 * MAP_SCALE;
  const pumpLatShift = scaledOuterEdge - 5.50;
  const pumpShoulderX = spCurr[0] + startLocalX.x * (scaledOuterEdge - 0.8);
  const pumpShoulderZ = spCurr[2] + startLocalX.z * (scaledOuterEdge - 0.8);
  const startGroundY = raycastRoadSurfaceY(pumpShoulderX, spCurr[1], pumpShoulderZ);

  const startPumpOrigin = new THREE.Vector3(
    spCurr[0] + startLocalX.x * pumpLatShift,
    startGroundY,
    spCurr[2] + startLocalX.z * pumpLatShift
  );

  const startPumpGroup = startPumpGltf.scene;
  startPumpGroup.name = 'Landmark_E75_Start_Pump';
  startPumpGroup.scale.setScalar(1.0); // Real 1:1 meters for the R34!
  startPumpGroup.position.copy(startPumpOrigin);
  startPumpGroup.rotation.set(0, startYaw, 0, 'YXZ');

  // Deep mountain retaining masonry foundation below the outer slope so zero corner floats on steep terrain
  const pumpSubBase = new THREE.Mesh(
    new THREE.BoxGeometry(16.4, 14.0, 27.8),
    stoneWallMat
  );
  pumpSubBase.position.set(13.75, -8.8, 0.0);
  startPumpGroup.add(pumpSubBase);

  startPumpGroup.traverse((node) => {
    node.updateMatrix();
    node.matrixAutoUpdate = false;
    if (!(node instanceof THREE.Mesh)) return;
    node.castShadow = !isMobile;
    node.receiveShadow = !isMobile;
    node.frustumCulled = true;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const m of mats) {
      if (m instanceof THREE.MeshStandardMaterial) {
        m.envMapIntensity = 0.65;
      }
      enforceTextureAnisotropy(m, aniso);
    }
  });
  scene.add(startPumpGroup);
  chunkStreamer.registerChunkObject(0, startPumpGroup, 450);

  // Group 1 drivable concrete forecourt floor + smooth shoulder transition ramp
  addLocalDeckQuad(startPumpOrigin, startYaw, 4.4, 22.1, -14.2, 14.2, 0.02);

  // Group 2 solid colliders for Petrol Pump canopy columns, 2 fuel islands, Chai Mart, Price Pylon & outer retaining edge
  addLocalWallBox(startPumpOrigin, startYaw, 8.6, 1.15, 0.0, 0.62, 1.25, 5.35);   // Inner Fuel Island + 2 pumps + bollards
  addLocalWallBox(startPumpOrigin, startYaw, 14.2, 1.15, 0.0, 0.62, 1.25, 5.35);  // Outer Fuel Island + 2 pumps + bollards
  for (const cx of [8.6, 14.2]) {
    for (const cz of [-4.2, 4.2]) {
      addLocalWallBox(startPumpOrigin, startYaw, cx, 2.4, cz, 0.32, 2.45, 0.32);  // 4 Canopy columns
    }
  }
  addLocalWallBox(startPumpOrigin, startYaw, 19.45, 2.0, 0.0, 2.58, 2.1, 6.08);   // Mountain Tuck Shop / Chai Mart
  addLocalWallBox(startPumpOrigin, startYaw, 7.10, 3.5, -12.20, 0.94, 3.6, 0.38); // 7 m Roadside Price Pylon
  // Outer perimeter safety walls around back/ends of forecourt so player cannot drive off the hillside
  addLocalWallBox(startPumpOrigin, startYaw, 22.1, 1.5, 0.0, 0.35, 1.8, 14.2);
  addLocalWallBox(startPumpOrigin, startYaw, 14.8, 1.5, -14.1, 7.2, 1.8, 0.35);
  addLocalWallBox(startPumpOrigin, startYaw, 14.8, 1.5, 14.1, 7.2, 1.8, 0.35);

  const pumpWallGapRange: [number, number] = [
    Math.max(2, startStationIdx - 3),
    Math.min(splinePoints.length - 6, startStationIdx + 3),
  ];

  // Position R34's launch spawn cleanly in the uphill launch lane beside the Petrol Pump forecourt!
  const launchX = spCurr[0] + startLocalX.x * (scaledOuterEdge * 0.52) - startTangent.x * 6.5;
  const launchZ = spCurr[2] + startLocalX.z * (scaledOuterEdge * 0.52) - startTangent.z * 6.5;
  const launchGroundY = raycastRoadSurfaceY(launchX, spCurr[1], launchZ);
  placements.uphillSpawn = {
    position: [launchX, launchGroundY + 0.06, launchZ],
    yaw: startYaw,
    pitch: startGradePitch,
  };

  // =========================================================================
  // 3. END FINISH ARCH & MURREE OVERLOOK PLAZA (`e75_end_plaza.glb` at 1.0x real meters)
  // =========================================================================
  const endStationIdx = splinePoints.length - 3;
  const epCurr = splinePoints[endStationIdx];
  const epPrev = splinePoints[Math.max(0, endStationIdx - 4)];
  const epNext = splinePoints[Math.min(splinePoints.length - 1, endStationIdx + 2)];
  const endTangent = new THREE.Vector3(epNext[0] - epPrev[0], 0, epNext[2] - epPrev[2]).normalize();
  const endYaw = Math.atan2(endTangent.x, endTangent.z);
  const endLocalX = new THREE.Vector3(Math.cos(endYaw), 0, -Math.sin(endYaw));

  // Center the 14.58 m Finish Gantry & 26 m Turnaround Plaza squarely over the uphill carriageway (+6.38 m)
  const uphillMidX = scaledOuterEdge * 0.52;
  const endAnchorX = epCurr[0] + endLocalX.x * uphillMidX;
  const endAnchorZ = epCurr[2] + endLocalX.z * uphillMidX;
  const endGroundY = raycastRoadSurfaceY(
    endAnchorX - endTangent.x * 2.5,
    epCurr[1],
    endAnchorZ - endTangent.z * 2.5
  );
  const endPlazaOrigin = new THREE.Vector3(endAnchorX, endGroundY, endAnchorZ);

  const endPlazaGroup = endPlazaGltf.scene;
  endPlazaGroup.name = 'Landmark_E75_End_Plaza';
  endPlazaGroup.scale.setScalar(1.0); // Real 1:1 meters for the R34!
  endPlazaGroup.position.copy(endPlazaOrigin);
  endPlazaGroup.rotation.set(0, endYaw, 0, 'YXZ');

  // Deep dark-stone mountain cliff masonry foundation skirt beneath turnaround plaza so zero void gap appears
  const plazaSubDisc = new THREE.Mesh(
    new THREE.CylinderGeometry(13.0, 14.2, 16.0, 16),
    stoneWallMat
  );
  plazaSubDisc.position.set(0, -9.8, 21.0);
  endPlazaGroup.add(plazaSubDisc);

  const plazaSubNeck = new THREE.Mesh(
    new THREE.BoxGeometry(15.2, 16.0, 19.0),
    stoneWallMat
  );
  plazaSubNeck.position.set(0, -9.8, 10.5);
  endPlazaGroup.add(plazaSubNeck);

  endPlazaGroup.traverse((node) => {
    node.updateMatrix();
    node.matrixAutoUpdate = false;
    if (!(node instanceof THREE.Mesh)) return;
    node.castShadow = !isMobile;
    node.receiveShadow = !isMobile;
    node.frustumCulled = true;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const m of mats) {
      if (m instanceof THREE.MeshStandardMaterial) {
        m.envMapIntensity = 0.62;
      }
      enforceTextureAnisotropy(m, aniso);
    }
  });
  scene.add(endPlazaGroup);
  chunkStreamer.registerChunkObject(chunkCount - 1, endPlazaGroup, 500);

  // Group 1 Drivable Turnaround Plaza Deck Trimesh (entry neck Z=-3..+21 + 26 m diameter semicircular deck Z=+21..+34)
  {
    const deckVerts: number[] = [];
    const deckIdx: number[] = [];
    const yDeck = 0.015;

    // Fan around plaza center (0, yDeck, 18.0) covering the full outer polygon cleanly
    const centerWorld = localToWorldPos(endPlazaOrigin, endYaw, 0, yDeck, 18.0);
    deckVerts.push(...centerWorld);

    const rimLocal: [number, number][] = [
      [-7.4, -3.5],
      [7.4, -3.5],
      [8.8, 8.5],
      [11.4, 14.8],
    ];
    const segs = 16;
    for (let i = 0; i <= segs; i++) {
      const ang = Math.PI * (i / segs); // 0 (+X) -> PI (-X) through +PI/2 (+Z far rim)
      rimLocal.push([13.0 * Math.cos(ang), 21.0 + 13.0 * Math.sin(ang)]);
    }
    rimLocal.push([-11.4, 14.8], [-8.8, 8.5]);

    for (const [rx, rz] of rimLocal) {
      deckVerts.push(...localToWorldPos(endPlazaOrigin, endYaw, rx, yDeck, rz));
    }
    const rimCount = rimLocal.length;
    for (let i = 0; i < rimCount; i++) {
      const a = 1 + i;
      const b = 1 + ((i + 1) % rimCount);
      // Upward-facing winding (+Y)
      deckIdx.push(0, b, a);
    }
    drivableDecks.push({
      vertices: new Float32Array(deckVerts),
      indices: new Uint32Array(deckIdx),
    });

    // Group 2 Curved Stone Parapet Rim Barrier Wall Colliders wrapping full perimeter (i=1..rimCount-1; i=0 is open entry)
    for (let i = 1; i < rimCount; i++) {
      const p0 = rimLocal[i];
      const p1 = rimLocal[(i + 1) % rimCount];
      const mx = (p0[0] + p1[0]) * 0.5;
      const mz = (p0[1] + p1[1]) * 0.5;
      const dx = p1[0] - p0[0];
      const dz = p1[1] - p0[1];
      const segLen = Math.hypot(dx, dz);
      const segYaw = Math.atan2(dx, dz);
      addLocalWallBox(endPlazaOrigin, endYaw, mx, 1.35, mz, 0.35, 1.6, segLen * 0.52, segYaw);
    }
  }

  // Group 2 Obstacles at End Plaza: Center Planter Island Cylinder, 2 Gantry Legs, Viewing Gazebo
  wallCylinders.push({
    center: localToWorldPos(endPlazaOrigin, endYaw, 0.0, 1.3, 19.5),
    halfHeight: 1.5,
    radius: 4.25,
  });
  addLocalWallBox(endPlazaOrigin, endYaw, -7.60, 2.8, 0.0, 0.45, 3.0, 0.48); // Left NHA Gantry Leg
  addLocalWallBox(endPlazaOrigin, endYaw, 7.60, 2.8, 0.0, 0.45, 3.0, 0.48);  // Right NHA Gantry Leg
  addLocalWallBox(endPlazaOrigin, endYaw, 8.5, 1.8, 28.6, 2.4, 2.0, 2.0, Math.PI * 0.25); // Viewing Gazebo

  const endWallCutoffIndex = Math.max(20, endStationIdx - 2);

  const landmarkPhysics: LandmarkPhysicsData = {
    drivableDecks,
    wallBoxes,
    wallCylinders,
    pumpWallGapRange,
    endWallCutoffIndex,
    finishGantryPos: [endPlazaOrigin.x, endPlazaOrigin.y, endPlazaOrigin.z],
    finishGantryForward: [endTangent.x, 0, endTangent.z],
  };

  // Starting Bay rear barricade sits cleanly behind the petrol pump spawn
  const startingBay = buildStartingBay(placements.uphillSpawn, splinePoints, aniso);
  startingBay.group.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = false;
      o.frustumCulled = true;
    }
  });
  scene.add(startingBay.group);
  chunkStreamer.registerChunkObject(0, startingBay.group);

  const valleyVista = new ValleyVista(isMobile);
  scene.add(valleyVista.group);

  // Helper to filter out trees/rocks/guardrail posts overlapping Start Petrol Pump or End Overlook Plaza footprints
  const isInsideLandmarkExclusion = (pos: [number, number, number]): boolean => {
    // Check Start Petrol Pump footprint (local X in [4.5..24.0], local Z in [-16.0..+16.0])
    const dpX = pos[0] - startPumpOrigin.x;
    const dpZ = pos[2] - startPumpOrigin.z;
    const cosS = Math.cos(-startYaw);
    const sinS = Math.sin(-startYaw);
    const lpx = dpX * cosS + dpZ * sinS;
    const lpz = -dpX * sinS + dpZ * cosS;
    if (lpx > 4.2 && lpx < 24.5 && Math.abs(lpz) < 16.0) {
      return true;
    }

    // Check End Overlook Plaza footprint (local X in [-15..+15], local Z in [-3..+36])
    const deX = pos[0] - endPlazaOrigin.x;
    const deZ = pos[2] - endPlazaOrigin.z;
    const cosE = Math.cos(-endYaw);
    const sinE = Math.sin(-endYaw);
    const lex = deX * cosE + deZ * sinE;
    const lez = -deX * sinE + deZ * cosE;
    if (lez > -3.5 && lez < 36.5 && Math.abs(lex) < 15.5) {
      return true;
    }
    return false;
  };

  propsGltf.scene.updateMatrixWorld(true);
  const propChunkGroups: THREE.Group[] = [];
  for (let c = 0; c < chunkCount; c++) {
    const g = new THREE.Group();
    g.name = `PropChunk_${c}`;
    scene.add(g);
    propChunkGroups.push(g);
  }

  // Subtle golden-hour reflective road studs & delineators (no neon bloom blowouts!)
  const sharedAmberMat = new THREE.MeshStandardMaterial({
    name: 'Shared_Reflector_Amber',
    color: new THREE.Color(0xd98e1e),
    emissive: new THREE.Color(0xd98a18),
    emissiveIntensity: 0.45,
    roughness: 0.35,
    metalness: 0.08,
    envMapIntensity: 0.5,
  });
  const sharedRedMat = new THREE.MeshStandardMaterial({
    name: 'Shared_CatsEye_Red',
    color: new THREE.Color(0xb81a14),
    emissive: new THREE.Color(0xcc1812),
    emissiveIntensity: 0.55,
    roughness: 0.35,
    metalness: 0.08,
    envMapIntensity: 0.5,
  });
  const sharedWhiteMat = new THREE.MeshStandardMaterial({
    name: 'Shared_CatsEye_White',
    color: new THREE.Color(0xe6ecf5),
    emissive: new THREE.Color(0xdde6f2),
    emissiveIntensity: 0.35,
    roughness: 0.35,
    metalness: 0.08,
    envMapIntensity: 0.5,
  });

  const extractPropPrimitives = (propName: string): PrimitivePart[] => {
    const root = propsGltf.scene.getObjectByName(propName);
    if (!root) return [];
    const parts: PrimitivePart[] = [];
    const invRoot = root.matrixWorld.clone().invert();

    root.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const geom = (node.geometry as THREE.BufferGeometry).clone();
      const relMat = invRoot.clone().multiply(node.matrixWorld);
      geom.applyMatrix4(relMat);

      const srcMat = node.material as THREE.Material;
      const mName = srcMat.name || '';
      let mat: THREE.Material;
      let allowTint = false;

      if (mName.includes('Matte_Pine_Foliage_Dark') || mName.includes('Murree_Pine_Needles')) {
        mat = foliageShaders.needlesDarkMaterial;
        allowTint = true;
      } else if (mName.includes('Matte_Pine_Foliage_Mid')) {
        mat = foliageShaders.needlesMidMaterial;
        allowTint = true;
      } else if (mName.includes('Murree_Pine_Bark')) {
        mat = foliageShaders.barkMaterial;
        allowTint = true;
      } else if (mName.includes('Guardrail_Steel')) {
        mat = hwMats.guardrailSteel;
      } else if (mName.includes('AntiGlare_Green')) {
        mat = hwMats.antiGlareBlade;
      } else if (mName.includes('Himalayan_Mountain')) {
        mat = boulderMaterial;
        allowTint = true;
      } else if (mName.includes('Reflector_Amber')) {
        mat = sharedAmberMat;
      } else if (mName.includes('CatsEye_Red')) {
        mat = sharedRedMat;
      } else if (mName.includes('CatsEye_White')) {
        mat = sharedWhiteMat;
      } else {
        mat = srcMat.clone();
        if (mat instanceof THREE.MeshStandardMaterial) {
          mat.envMapIntensity = 0.45;
          if (mName.includes('Lamp_Emissive')) {
            // Subtle warm dusk bulb without blinding neon halo
            mat.color = new THREE.Color(0xffe0be);
            mat.emissive = new THREE.Color(0xffc994);
            mat.emissiveIntensity = 0.40;
          } else if (mName.includes('Sign_Yellow')) {
            mat.emissive = new THREE.Color(0x000000);
            mat.emissiveIntensity = 0.0;
            mat.roughness = 0.58;
          } else if (mName.includes('Galvanized')) {
            mat.roughness = 0.46;
            mat.metalness = 0.68;
          }
        }
        enforceTextureAnisotropy(mat, aniso);
      }

      parts.push({ geometry: geom, material: mat, allowTint });
    });
    return parts;
  };

  const buildChunkedInstancedProp = (
    propName: string,
    list: PlacementTransform[],
    variationMode: 'none' | 'foliage' | 'rock' = 'none'
  ): void => {
    if (!list || list.length === 0) return;
    const parts = extractPropPrimitives(propName);
    if (parts.length === 0) return;

    const buckets: PlacementTransform[][] = Array.from({ length: chunkCount }, () => []);
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (isInsideLandmarkExclusion(item.position)) continue;
      const ci = Math.max(0, Math.min(chunkCount - 1, item.chunkIndex ?? 0));
      buckets[ci].push(item);
    }

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();

    for (let c = 0; c < chunkCount; c++) {
      const chunkList = buckets[c];
      if (chunkList.length === 0) continue;

      for (const part of parts) {
        const inst = new THREE.InstancedMesh(part.geometry, part.material, chunkList.length);
        inst.name = `Instanced_${propName}_C${c}`;
        inst.instanceMatrix.setUsage(THREE.StaticDrawUsage);
        inst.castShadow = false;
        inst.receiveShadow = false;

        for (let i = 0; i < chunkList.length; i++) {
          const item = chunkList[i];
          dummy.position.set(item.position[0], item.position[1], item.position[2]);
          const tx = item.tilt ? item.tilt[0] : 0;
          const tz = item.tilt ? item.tilt[1] : 0;
          dummy.rotation.set(tx, item.yaw, tz, 'YXZ');
          dummy.scale.setScalar(item.scale);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);

          if (variationMode === 'foliage' && part.allowTint) {
            const hSeed = Math.sin((i + c * 97) * 12.9898 + item.yaw * 78.233) * 43758.5453;
            const frac = hSeed - Math.floor(hSeed);
            const lum = 0.84 + frac * 0.30;
            const shift = (frac - 0.5) * 0.06;
            tint.setRGB(0.92 * lum + shift * 0.4, 0.96 * lum, 0.88 * lum - shift * 0.5);
            inst.setColorAt(i, tint);
          } else if (variationMode === 'rock' && part.allowTint) {
            const rSeed = Math.sin((i + c * 61) * 39.17 + item.scale * 53.7) * 24634.6345;
            const frac = rSeed - Math.floor(rSeed);
            const lum = 0.82 + frac * 0.34;
            tint.setRGB(lum * 1.03, lum * 0.99, lum * 0.94);
            inst.setColorAt(i, tint);
          }
        }

        inst.instanceMatrix.needsUpdate = true;
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
        inst.computeBoundingSphere();
        inst.frustumCulled = true;
        inst.updateMatrix();
        inst.matrixAutoUpdate = false;
        propChunkGroups[c].add(inst);
      }
    }
  };

  buildChunkedInstancedProp('Chir_Pine_Tall_A', placements.chir_pine_tall_a, 'foliage');
  buildChunkedInstancedProp('Chir_Pine_Tall_B', placements.chir_pine_tall_b, 'foliage');
  buildChunkedInstancedProp('Chir_Pine_Young_C', placements.chir_pine_young_c, 'foliage');
  buildChunkedInstancedProp('Deodar_Cedar_A', placements.deodar_cedar_a, 'foliage');
  buildChunkedInstancedProp('Hillside_Shrub_A', placements.hillside_shrub_a, 'foliage');

  buildChunkedInstancedProp('Guardrail_Post', placements.guardrail_post, 'none');
  buildChunkedInstancedProp('Guardrail_Reflector_L', placements.guardrail_reflector_l, 'none');
  buildChunkedInstancedProp('Guardrail_Reflector_R', placements.guardrail_reflector_r, 'none');
  buildChunkedInstancedProp('AntiGlare_Blade', placements.antiglare_blade, 'none');
  buildChunkedInstancedProp('Median_Reflector', placements.median_reflector, 'none');

  buildChunkedInstancedProp('Cliff_Rock_A', placements.cliff_rock_a, 'rock');
  buildChunkedInstancedProp('Cliff_Rock_B', placements.cliff_rock_b, 'rock');
  buildChunkedInstancedProp('Cliff_Rock_C', placements.cliff_rock_c, 'rock');

  buildChunkedInstancedProp('Highway_Lamp', placements.highway_lamp, 'none');
  buildChunkedInstancedProp('Chevron_Board', placements.chevron_board, 'none');
  buildChunkedInstancedProp('Cats_Eye_Red', placements.cats_eye_red, 'none');
  buildChunkedInstancedProp('Cats_Eye_White', placements.cats_eye_white, 'none');

  // Register every populated PropChunk_* AFTER instancing so ChunkStreamer computes exact world bounding spheres!
  for (let c = 0; c < chunkCount; c++) {
    const g = propChunkGroups[c];
    if (g.children.length > 0) {
      g.updateMatrix();
      g.matrixAutoUpdate = false;
      chunkStreamer.registerChunkObject(c, g);
    }
  }

  onProgress?.('Mounting Nissan Skyline GT-R R34 & Live 4-Dial Cluster...', 94);
  const heroCar = buildSkylineR34Rig(scene, r34Gltf.scene, isMobile, aniso);

  dracoLoader.dispose();

  return {
    placements,
    roadCollider,
    landmarkPhysics,
    wetAsphaltUniforms,
    mountainUniforms,
    foliageShaders,
    valleyVista,
    chunkStreamer,
    startingBay,
    heroCar,
  };
}
