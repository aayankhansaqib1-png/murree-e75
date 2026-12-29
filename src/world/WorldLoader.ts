import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { E75PlacementsData, PlacementTransform } from '../types';
import { createWetAsphaltMaterial, WetAsphaltUniforms } from '../graphics/WetAsphaltMaterial';
import { createNHASignTexture } from '../graphics/NHASignTexture';
import { createFoliageMaterials, FoliageShaderHandle } from '../graphics/FoliageMaterial';
import {
  createMountainMaterial,
  createStoneRetainingWallMaterial,
  MountainShaderUniforms,
} from '../graphics/MountainMaterial';
import { createHighwayHardwareMaterials } from '../graphics/HighwayMaterials';
import { StreetlampBulbEntry } from '../graphics/SceneManager';
import { ValleyVista } from './ValleyVista';
import { ChunkStreamer } from './ChunkStreamer';
import { buildStartingBay, StartingBayHandle } from './StartingBay';

export interface HeroCarRig {
  chassisRoot: THREE.Group;
  wheels: [THREE.Object3D, THREE.Object3D, THREE.Object3D, THREE.Object3D]; // FL, FR, RL, RR
  caliperCarriers: (THREE.Object3D | null)[]; // Non-spinning brake calipers anchored to hub height/steer
  wheelRestOffsets: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
  wheelRadii: [number, number, number, number];
  brakelightMaterials: THREE.MeshStandardMaterial[];
  rearBounceLight: THREE.PointLight;
  headlightSpots: [THREE.SpotLight, THREE.SpotLight];
  mistCones: THREE.Mesh[];
  hasSeparateWheels: boolean;
}

export interface TrimeshBuffer {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface LoadedWorld {
  placements: E75PlacementsData;
  roadCollider: TrimeshBuffer;
  wetAsphaltUniforms: WetAsphaltUniforms;
  mountainUniforms: MountainShaderUniforms;
  foliageShaders: FoliageShaderHandle;
  valleyVista: ValleyVista;
  chunkStreamer: ChunkStreamer;
  startingBay: StartingBayHandle;
  streetlampBulbs: StreetlampBulbEntry[];
  heroCar: HeroCarRig;
}

interface PrimitivePart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  allowTint: boolean;
}

// Inspected exact node names inside public/models/rx7_fd.glb (VeilSide Fortune Mazda RX-7 FD)
const RX7_WHEEL_NAMES = [
  '3DWheel Front L',
  '3DWheel Front R',
  '3DWheel Rear L',
  '3DWheel Rear R',
] as const;

const RX7_CALIPER_NAMES = [
  'Calliper Front L_02',
  'Calliper Front R_03',
  'Calliper Rear L_04',
  'Calliper Rear R_05',
] as const;

function createVolumetricMistCone(): THREE.Mesh {
  const length = 24;
  const radius = 3.8;
  const geo = new THREE.ConeGeometry(radius, length, 20, 1, true);
  geo.translate(0, -length * 0.5, 0);
  geo.rotateX(-Math.PI * 0.5);

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color(0xcce4ff) },
      uIntensity: { value: 0.08 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vLocalPos;
      varying vec3 vNormalView;
      void main() {
        vLocalPos = position;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec3 vLocalPos;
      varying vec3 vNormalView;

      void main() {
        float distFrac = clamp(vLocalPos.z / 24.0, 0.0, 1.0);
        float longFade = pow(1.0 - distFrac, 1.8) * smoothstep(0.0, 0.08, distFrac);
        float fresnel = pow(abs(vNormalView.z), 1.65);
        float alpha = longFade * fresnel * uIntensity;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 5;
  return mesh;
}

function extractMeshTrimesh(mesh: THREE.Mesh): TrimeshBuffer {
  const geom = mesh.geometry as THREE.BufferGeometry;
  const posAttr = geom.attributes.position;
  const vertices = new Float32Array(posAttr.count * 3);
  const vTmp = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    vTmp.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
    vertices[i * 3] = vTmp.x;
    vertices[i * 3 + 1] = vTmp.y;
    vertices[i * 3 + 2] = vTmp.z;
  }

  let indices: Uint32Array;
  if (geom.index) {
    const src = geom.index.array;
    indices = new Uint32Array(src.length);
    for (let i = 0; i < src.length; i++) indices[i] = src[i];
  } else {
    indices = new Uint32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i++) indices[i] = i;
  }

  return { vertices, indices };
}

function enforceTextureAnisotropy(mat: THREE.Material, maxAniso: number): void {
  const anyMat = mat as unknown as Record<string, unknown>;
  for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'bumpMap', 'aoMap']) {
    const tex = anyMat[key];
    if (tex instanceof THREE.Texture) {
      tex.anisotropy = maxAniso;
      tex.needsUpdate = true;
    }
  }
}

function getRoadChunkAncestorIndex(obj: THREE.Object3D): number | null {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    const m = /^RoadChunk_(\d+)$/.exec(cur.name);
    if (m) return parseInt(m[1], 10);
    cur = cur.parent;
  }
  return null;
}

/**
 * Loads, uniformly scales (length = 4.42 m), grounds (lowest tire vertex flush at Y = 0),
 * centers X/Z, refines materials, and binds the 4 actual wheel hubs + non-spinning calipers
 * from `public/models/rx7_fd.glb` (1997 VeilSide Fortune Mazda RX-7 FD).
 */
function buildVeilSideRX7Rig(
  scene: THREE.Scene,
  rx7Scene: THREE.Group,
  aniso: number
): HeroCarRig {
  const chassisRoot = new THREE.Group();
  chassisRoot.name = 'VeilSide_RX7_ChassisRoot';

  // 1. Measure raw model bounds accurately before normalizing (nose verified +Z forward from caliper & taillight coords)
  rx7Scene.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(rx7Scene);
  const rawSize = rawBox.getSize(new THREE.Vector3());
  const rawCenter = rawBox.getCenter(new THREE.Vector3());

  // UNIFORM SCALING ONLY so overall length is exactly 4.42 m (preserves VeilSide Fortune widebody proportions)
  const targetLength = 4.42;
  const uniformScale = rawSize.z > 0.0001 ? targetLength / rawSize.z : 1.0;

  // Center X/Z at 0 and sit lowest tire vertex flush at Y = 0
  const normalizedGroup = new THREE.Group();
  normalizedGroup.name = 'VeilSide_RX7_NormalizedBody';
  rx7Scene.position.set(-rawCenter.x, -rawBox.min.y, -rawCenter.z);
  normalizedGroup.add(rx7Scene);
  normalizedGroup.scale.setScalar(uniformScale);
  normalizedGroup.updateMatrixWorld(true);

  // 2. Refine loaded VeilSide RX-7 FD materials (midnight clearcoat, dark tinted glass, clean running/brake glows)
  const brakelightMaterials: THREE.MeshStandardMaterial[] = [];

  rx7Scene.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    node.castShadow = true;
    node.receiveShadow = true;

    const mats = Array.isArray(node.material) ? node.material : [node.material];
    const updatedMats = mats.map((origMat) => {
      if (!(origMat instanceof THREE.MeshStandardMaterial)) return origMat;
      const mName = origMat.name || '';
      const cloned = origMat.clone();

      if (mName.includes('Paint_Material')) {
        // Sleek midnight sapphire-gunmetal clearcoat (zero blinding glare)
        const paint = new THREE.MeshPhysicalMaterial({
          name: mName,
          color: new THREE.Color(0x0b1933),
          metalness: 0.78,
          roughness: 0.22,
          clearcoat: 0.85,
          clearcoatRoughness: 0.08,
          envMapIntensity: 0.85,
        });
        return paint;
      }

      if (mName.includes('WindowA_Material') || mName === 'glass_surr') {
        return new THREE.MeshPhysicalMaterial({
          name: mName,
          color: new THREE.Color(0x050910),
          metalness: 0.12,
          roughness: 0.08,
          clearcoat: 0.75,
          clearcoatRoughness: 0.05,
          transparent: true,
          opacity: 0.68,
          envMapIntensity: 0.72,
        });
      }

      if (mName === 'red_glass') {
        // Iconic RX-7 taillight lens: dim ruby running glow -> bright crimson when braking / handbraking
        cloned.color = new THREE.Color(0x700a0a);
        cloned.emissive = new THREE.Color(0xff140c);
        cloned.emissiveIntensity = 1.25;
        cloned.roughness = 0.14;
        cloned.metalness = 0.05;
        cloned.transparent = true;
        cloned.opacity = 0.90;
        cloned.envMapIntensity = 0.55;
        brakelightMaterials.push(cloned);
        return cloned;
      }

      if (mName === 'orange_glass') {
        cloned.color = new THREE.Color(0x9a3d00);
        cloned.emissive = new THREE.Color(0xff6a00);
        cloned.emissiveIntensity = 0.60;
        cloned.roughness = 0.18;
        cloned.transparent = true;
        cloned.opacity = 0.62;
        cloned.envMapIntensity = 0.45;
        return cloned;
      }

      if (mName === 'light_glass' || mName === 'dark_glass') {
        cloned.color = new THREE.Color(mName === 'dark_glass' ? 0x0a0d12 : 0x101722);
        cloned.roughness = 0.12;
        cloned.metalness = 0.1;
        cloned.transparent = true;
        cloned.opacity = mName === 'dark_glass' ? 0.78 : 0.36;
        cloned.envMapIntensity = 0.65;
        return cloned;
      }

      if (mName.includes('LightA_Material')) {
        cloned.emissive = new THREE.Color(0xfff4e6);
        cloned.emissiveIntensity = 0.42;
        cloned.roughness = 0.24;
        cloned.metalness = 0.62;
        cloned.envMapIntensity = 0.60;
        enforceTextureAnisotropy(cloned, aniso);
        return cloned;
      }

      if (mName.includes('Wheel1A_3D')) {
        cloned.roughness = 0.36;
        cloned.metalness = 0.68;
        cloned.envMapIntensity = 0.62;
        enforceTextureAnisotropy(cloned, aniso);
        return cloned;
      }

      if (mName.includes('Carbon')) {
        cloned.roughness = 0.38;
        cloned.metalness = 0.24;
        cloned.envMapIntensity = 0.52;
        enforceTextureAnisotropy(cloned, aniso);
        return cloned;
      }

      cloned.envMapIntensity = 0.50;
      enforceTextureAnisotropy(cloned, aniso);
      return cloned;
    });

    node.material = Array.isArray(node.material) ? updatedMats : updatedMats[0];
  });

  // 3. Bind the 4 actual wheel nodes into centered hub pivot groups (Wheel_FL, Wheel_FR, Wheel_RL, Wheel_RR)
  //    plus matching non-spinning brake caliper carriers so wheels steer & spin with zero wobble
  const wheelPivots: THREE.Object3D[] = [];
  const caliperCarriers: (THREE.Object3D | null)[] = [];
  const wheelRestOffsets: THREE.Vector3[] = [];
  const wheelRadii: number[] = [];
  const pivotNames = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'] as const;

  let foundAllWheels = true;
  const fallbackOffsets = [
    new THREE.Vector3(0.77, 0.315, 1.2125),
    new THREE.Vector3(-0.77, 0.315, 1.2125),
    new THREE.Vector3(0.77, 0.315, -1.2125),
    new THREE.Vector3(-0.77, 0.315, -1.2125),
  ];

  // Collect references before attaching so tree mutation never affects sibling lookup
  const wheelNodes = RX7_WHEEL_NAMES.map((n) => rx7Scene.getObjectByName(n));
  const caliperNodes = RX7_CALIPER_NAMES.map((n) => rx7Scene.getObjectByName(n));

  for (let i = 0; i < 4; i++) {
    const wNode = wheelNodes[i];
    if (!wNode) {
      foundAllWheels = false;
      const emptyPivot = new THREE.Group();
      emptyPivot.name = pivotNames[i];
      scene.add(emptyPivot);
      wheelPivots.push(emptyPivot);
      caliperCarriers.push(null);
      wheelRestOffsets.push(fallbackOffsets[i].clone());
      wheelRadii.push(0.315);
      continue;
    }

    const wBox = new THREE.Box3().setFromObject(wNode);
    const wCenter = wBox.getCenter(new THREE.Vector3());
    const wSize = wBox.getSize(new THREE.Vector3());
    const radius = Math.max(0.28, Math.min(0.38, wSize.y * 0.5));

    // Centered hub pivot group positioned at exact geometric wheel center in normalized chassis space
    const pivot = new THREE.Group();
    pivot.name = pivotNames[i];
    pivot.position.copy(wCenter);
    scene.add(pivot);
    pivot.updateMatrixWorld(true);
    pivot.attach(wNode); // preserves exact uniform scale, camber & 180° R-side flip!

    wheelPivots.push(pivot);
    wheelRestOffsets.push(wCenter.clone());
    wheelRadii.push(radius);

    // Optional non-spinning brake caliper carrier riding with hub height + front steering
    const calNode = caliperNodes[i];
    if (calNode) {
      const carrier = new THREE.Group();
      carrier.name = `CaliperCarrier_${i}`;
      carrier.position.copy(wCenter);
      scene.add(carrier);
      carrier.updateMatrixWorld(true);
      carrier.attach(calNode);
      caliperCarriers.push(carrier);
    } else {
      caliperCarriers.push(null);
    }
  }

  chassisRoot.add(normalizedGroup);

  // 4. Twin crisp subtle headlight projector orbs + SpotLights + soft mist cones at low VeilSide nose
  const projectorGeo = new THREE.SphereGeometry(0.052, 10, 10);
  const projectorMat = new THREE.MeshBasicMaterial({ color: 0xe8f4ff });

  const createHeadlight = (xOffset: number): { spot: THREE.SpotLight; cone: THREE.Mesh } => {
    const bulbMesh = new THREE.Mesh(projectorGeo, projectorMat);
    bulbMesh.position.set(xOffset, 0.53, 1.83);
    chassisRoot.add(bulbMesh);

    const spot = new THREE.SpotLight(0xdcecff, 82, 120, Math.PI * 0.24, 0.55, 1.32);
    spot.position.set(xOffset, 0.52, 2.04);
    spot.castShadow = false;
    const target = new THREE.Object3D();
    target.position.set(xOffset * 0.55, -0.32, 36.0);
    chassisRoot.add(target);
    spot.target = target;
    chassisRoot.add(spot);

    const cone = createVolumetricMistCone();
    cone.position.set(xOffset, 0.51, 2.06);
    cone.rotation.x = 0.032;
    chassisRoot.add(cone);

    return { spot, cone };
  };

  const leftHL = createHeadlight(0.64);
  const rightHL = createHeadlight(-0.64);

  // Soft rear red taillight asphalt bounce
  const rearBounceLight = new THREE.PointLight(0xff1e10, 2.2, 8.5, 1.7);
  rearBounceLight.position.set(0, 0.44, -2.35);
  chassisRoot.add(rearBounceLight);

  scene.add(chassisRoot);

  return {
    chassisRoot,
    wheels: wheelPivots as [THREE.Object3D, THREE.Object3D, THREE.Object3D, THREE.Object3D],
    caliperCarriers,
    wheelRestOffsets: wheelRestOffsets as [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3],
    wheelRadii: wheelRadii as [number, number, number, number],
    brakelightMaterials,
    rearBounceLight,
    headlightSpots: [leftHL.spot, rightHL.spot],
    mistCones: [leftHL.cone, rightHL.cone],
    hasSeparateWheels: foundAllWheels,
  };
}

export async function loadE75World(
  scene: THREE.Scene,
  maxAnisotropy: number,
  onProgress?: (label: string, pct: number) => void
): Promise<LoadedWorld> {
  const baseUrl = import.meta.env.BASE_URL;
  const aniso = Math.min(8, Math.max(1, maxAnisotropy));
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(`${baseUrl}draco/`);

  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  // Track real combined download completion across all 4 GLBs + placements JSON
  const progressWeights = {
    visual: 0,
    collider: 0,
    props: 0,
    rx7: 0,
    json: 0,
  };
  const reportAssetProgress = (label: string): void => {
    const pct =
      10 +
      (progressWeights.visual * 0.16 +
        progressWeights.collider * 0.22 +
        progressWeights.props * 0.08 +
        progressWeights.rx7 * 0.40 +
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

  reportAssetProgress('Streaming E-75 Expressway & VeilSide RX-7 FD3S...');

  const [visualGltf, colliderGltf, propsGltf, rx7Gltf, placements] = await Promise.all([
    trackLoad('visual', `${baseUrl}models/e75_visual.glb`, 'Loading E-75 highway chunks...'),
    trackLoad('collider', `${baseUrl}models/e75_collider.glb`, 'Loading physics road surface...'),
    trackLoad('props', `${baseUrl}models/e75_props.glb`, 'Loading Himalayan pines & hardware...'),
    trackLoad('rx7', `${baseUrl}models/rx7_fd.glb`, 'Loading 1997 VeilSide Fortune RX-7 FD...'),
    fetch(`${baseUrl}models/e75_placements.json`).then((r) => {
      if (!r.ok) throw new Error(`Failed to load e75_placements.json: ${r.status}`);
      progressWeights.json = 1;
      reportAssetProgress('Loading route placements...');
      return r.json() as Promise<E75PlacementsData>;
    }),
  ]);

  onProgress?.('Building midnight shaders & 250 m streaming chunks...', 91);

  const { material: wetAsphaltMat, uniforms: wetAsphaltUniforms } = createWetAsphaltMaterial();
  const { corridorMaterial, boulderMaterial, uniforms: mountainUniforms } = createMountainMaterial(aniso);
  const stoneWallMat = createStoneRetainingWallMaterial();
  const hwMats = createHighwayHardwareMaterials(aniso);
  const foliageShaders = createFoliageMaterials(aniso);
  const nhaSignTex = createNHASignTexture(aniso);

  const chunkSize = placements.chunkSize ?? 250;
  const chunkCount = placements.chunkCount ?? 27;
  const splinePoints: [number, number, number][] =
    placements.splinePoints && placements.splinePoints.length > 0
      ? placements.splinePoints
      : placements.splineSamples.map((s) => [s[0], s[1], s[2]]);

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
      chunkStreamer.registerChunkObject(Math.min(chunkCount - 1, Math.floor(250 / chunkSize)), node);
    } else if (node.name === 'E75_Overpass') {
      chunkStreamer.registerChunkObject(Math.min(chunkCount - 1, Math.floor(1800 / chunkSize)), node);
    }
  });

  visualGltf.scene.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.receiveShadow = true;

    const srcMat = Array.isArray(child.material) ? child.material[0] : child.material;
    const matName = srcMat?.name || '';
    const isRoadChunkChild = getRoadChunkAncestorIndex(child) !== null;

    if (child.name === 'E75_Asphalt' || matName.includes('E75_Asphalt')) {
      child.material = wetAsphaltMat;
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
        emissiveMap: nhaSignTex,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 0.36,
        roughness: 0.42,
        metalness: 0.04,
        envMapIntensity: 0.45,
      });
    } else {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          m.envMapIntensity = 0.52;
          if (m.name.includes('Lamp_Emissive')) {
            m.emissiveIntensity = 1.9;
          }
        }
        enforceTextureAnisotropy(m, aniso);
      }
    }
  });
  scene.add(visualGltf.scene);

  // Build walled concrete starting bay sealing the rear edge behind uphillSpawn (registered in chunkIndex 0!)
  const startingBay = buildStartingBay(placements.uphillSpawn, splinePoints, aniso);
  scene.add(startingBay.group);
  chunkStreamer.registerChunkObject(0, startingBay.group);

  const valleyVista = new ValleyVista(placements.villageLights || []);
  scene.add(valleyVista.group);

  // Extract drivable asphalt collider ONLY (walls are generated cleanly from splinePoints into Group 2!)
  let roadCollider: TrimeshBuffer = { vertices: new Float32Array(0), indices: new Uint32Array(0) };
  colliderGltf.scene.updateMatrixWorld(true);
  colliderGltf.scene.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    if (child.name.includes('Collider_Road')) {
      roadCollider = extractMeshTrimesh(child);
    } else if (!child.name.includes('Collider_Walls') && roadCollider.vertices.length === 0) {
      roadCollider = extractMeshTrimesh(child);
    }
  });

  // Per-chunk instanced props
  propsGltf.scene.updateMatrixWorld(true);
  const propChunkGroups: THREE.Group[] = [];
  for (let c = 0; c < chunkCount; c++) {
    const g = new THREE.Group();
    g.name = `PropChunk_${c}`;
    scene.add(g);
    propChunkGroups.push(g);
    chunkStreamer.registerChunkObject(c, g);
  }

  const sharedAmberMat = new THREE.MeshStandardMaterial({
    name: 'Shared_Reflector_Amber',
    color: new THREE.Color(0xffaa18),
    emissive: new THREE.Color(0xff9a0a),
    emissiveIntensity: 2.2,
    roughness: 0.28,
    metalness: 0.05,
    envMapIntensity: 0.5,
  });
  const sharedRedMat = new THREE.MeshStandardMaterial({
    name: 'Shared_CatsEye_Red',
    color: new THREE.Color(0xff2010),
    emissive: new THREE.Color(0xff1808),
    emissiveIntensity: 2.4,
    roughness: 0.28,
    metalness: 0.05,
    envMapIntensity: 0.5,
  });
  const sharedWhiteMat = new THREE.MeshStandardMaterial({
    name: 'Shared_CatsEye_White',
    color: new THREE.Color(0xf2f7ff),
    emissive: new THREE.Color(0xeef6ff),
    emissiveIntensity: 1.8,
    roughness: 0.28,
    metalness: 0.05,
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
          mat.envMapIntensity = 0.52;
          if (mName.includes('Lamp_Emissive')) {
            mat.emissive = new THREE.Color(0xffbe72);
            mat.emissiveIntensity = 1.95;
          } else if (mName.includes('Sign_Yellow')) {
            mat.emissive = new THREE.Color(0xe8a80c);
            mat.emissiveIntensity = 0.22;
            mat.roughness = 0.55;
          } else if (mName.includes('Galvanized')) {
            mat.roughness = 0.44;
            mat.metalness = 0.70;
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
        inst.receiveShadow = variationMode !== 'none';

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
            tint.setRGB(0.90 * lum + shift * 0.4, 0.96 * lum, 0.90 * lum - shift * 0.5);
            inst.setColorAt(i, tint);
          } else if (variationMode === 'rock' && part.allowTint) {
            const rSeed = Math.sin((i + c * 61) * 39.17 + item.scale * 53.7) * 24634.6345;
            const frac = rSeed - Math.floor(rSeed);
            const lum = 0.80 + frac * 0.36;
            tint.setRGB(lum * 0.97, lum * 1.0, lum * 1.04);
            inst.setColorAt(i, tint);
          }
        }

        inst.instanceMatrix.needsUpdate = true;
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
        inst.computeBoundingSphere();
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

  const streetlampBulbs: StreetlampBulbEntry[] = placements.highway_lamp.map((l) => ({
    position: l.bulb
      ? new THREE.Vector3(l.bulb[0], l.bulb[1], l.bulb[2])
      : new THREE.Vector3(l.position[0], l.position[1] + 9.2, l.position[2]),
    chunkIndex: Math.max(0, Math.min(chunkCount - 1, l.chunkIndex ?? 0)),
  }));

  onProgress?.('Mounting VeilSide Fortune RX-7 FD3S widebody rig...', 94);
  const heroCar = buildVeilSideRX7Rig(scene, rx7Gltf.scene, aniso);

  dracoLoader.dispose();

  return {
    placements,
    roadCollider,
    wetAsphaltUniforms,
    mountainUniforms,
    foliageShaders,
    valleyVista,
    chunkStreamer,
    startingBay,
    streetlampBulbs,
    heroCar,
  };
}
