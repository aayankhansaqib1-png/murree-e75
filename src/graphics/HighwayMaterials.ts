import * as THREE from 'three';

export interface HighwayHardwareMaterials {
  guardrailSteel: THREE.MeshStandardMaterial;
  barrierConcrete: THREE.MeshStandardMaterial;
  antiGlareBlade: THREE.MeshStandardMaterial;
}

function heightToNormalDataTexture(
  height: Float32Array,
  width: number,
  heightPx: number,
  strength: number,
  maxAnisotropy: number,
  flipY = false
): THREE.DataTexture {
  const data = new Uint8Array(width * heightPx * 4);
  const at = (x: number, y: number): number => {
    const wx = ((x % width) + width) % width;
    const wy = ((y % heightPx) + heightPx) % heightPx;
    return height[wy * width + wx];
  };

  for (let y = 0; y < heightPx; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (at(x - 1, y) - at(x + 1, y)) * strength;
      const dy = (at(x, y - 1) - at(x, y + 1)) * strength;
      const dz = 1.0;
      const inv = 1.0 / Math.hypot(dx, dy, dz);
      const i = (y * width + x) * 4;
      data[i] = Math.round((dx * inv * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((dz * inv * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, width, heightPx, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  tex.flipY = flipY;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Clean Brushed Galvanized Steel Guardrail Material (Zero blinding white glare):
 * roughness: 0.42, metalness: 0.72, clearcoat: 0, envMapIntensity: 0.55
 */
function createGuardrailSteelMaterial(maxAnisotropy: number): THREE.MeshStandardMaterial {
  const size = 512;
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const hField = new Float32Array(size * size);

  const hash = (x: number, y: number): number => {
    const px = ((x % 64) + 64) % 64;
    const py = ((y % 64) + 64) % 64;
    const s = Math.sin(px * 127.1 + py * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };

  const noise = (u: number, v: number, px: number, py: number): number => {
    const gx = u * px;
    const gy = v * py;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const fx = gx - ix;
    const fy = gy - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = hash(ix % px, iy % py);
    const b = hash((ix + 1) % px, iy % py);
    const c = hash(ix % px, (iy + 1) % py);
    const d = hash((ix + 1) % px, (iy + 1) % py);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const spliceDist = Math.min(v, 1.0 - v);
    const spliceGroove = 1.0 - THREE.MathUtils.smoothstep(spliceDist, 0.0, 0.009);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const brush = noise(u, v, 64, 6) * 0.65 + noise(u, v, 32, 12) * 0.35;
      const spangle = Math.floor(noise(u, v, 18, 18) * 5.0) / 5.0;

      hField[y * size + x] = brush * 0.30 + spangle * 0.18 - spliceGroove * 0.85;

      const baseLum = 132 + spangle * 22 + (brush - 0.5) * 16 - spliceGroove * 48;
      const idx = (y * size + x) * 4;
      albedoData[idx] = Math.max(48, Math.min(185, Math.round(baseLum * 0.96)));
      albedoData[idx + 1] = Math.max(52, Math.min(190, Math.round(baseLum * 0.99)));
      albedoData[idx + 2] = Math.max(58, Math.min(200, Math.round(baseLum * 1.04)));
      albedoData[idx + 3] = 255;

      // Subtle brushed variation around roughness 0.42
      const rFactor = 0.88 + brush * 0.24;
      const rByte = Math.max(180, Math.min(255, Math.round(rFactor * 230)));
      roughData[idx] = rByte;
      roughData[idx + 1] = rByte;
      roughData[idx + 2] = rByte;
      roughData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = maxAnisotropy;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = maxAnisotropy;
  roughnessMap.generateMipmaps = true;
  roughnessMap.minFilter = THREE.LinearMipmapLinearFilter;
  roughnessMap.magFilter = THREE.LinearFilter;
  roughnessMap.needsUpdate = true;

  const normalMap = heightToNormalDataTexture(hField, size, size, 1.8, maxAnisotropy, false);

  return new THREE.MeshStandardMaterial({
    name: 'Guardrail_Steel',
    map,
    normalMap,
    normalScale: new THREE.Vector2(0.35, 0.35),
    roughnessMap,
    metalness: 0.72,
    roughness: 0.42,
    envMapIntensity: 0.55,
  });
}

/**
 * Clean Matte/Damp F-Shape Jersey Barrier Concrete Material (NO clearcoat glare):
 * roughness: 0.72..0.90, metalness: 0.0, clearcoat: 0, envMapIntensity: 0.50
 */
function createBarrierConcreteMaterial(maxAnisotropy: number): THREE.MeshStandardMaterial {
  const size = 512;
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const hField = new Float32Array(size * size);

  const hash = (x: number, y: number): number => {
    const px = ((x % 128) + 128) % 128;
    const py = ((y % 128) + 128) % 128;
    const s = Math.sin(px * 127.1 + py * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };

  const noise = (u: number, v: number, px: number, py: number): number => {
    const gx = u * px;
    const gy = v * py;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const fx = gx - ix;
    const fy = gy - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = hash(ix % px, iy % py);
    const b = hash((ix + 1) % px, iy % py);
    const c = hash(ix % px, (iy + 1) % py);
    const d = hash((ix + 1) % px, (iy + 1) % py);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const jointDist = Math.min(v, 1.0 - v);
    const expansionSeam = 1.0 - THREE.MathUtils.smoothstep(jointDist, 0.0, 0.008);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const distFromTop = Math.abs(u - 0.5) * 2.0;

      const macro = noise(u, v, 8, 8);
      const pores = noise(u, v, 48, 48);
      const fine = noise(u, v, 96, 96);

      const streakSignal = noise(v, u * 0.25, 24, 4);
      const wetDarken =
        THREE.MathUtils.smoothstep(streakSignal, 0.50, 0.78) *
        (1.0 - THREE.MathUtils.smoothstep(distFromTop, 0.35, 0.90));
      const toeSplash = THREE.MathUtils.smoothstep(distFromTop, 0.74, 0.98);

      const pit = pores < 0.16 ? -0.32 : 0.0;
      hField[y * size + x] = macro * 0.32 + fine * 0.22 + pit - expansionSeam * 1.2;

      let lum = 88 + macro * 20 + (fine - 0.5) * 14;
      lum *= THREE.MathUtils.lerp(1.0, 0.76, wetDarken);
      lum *= THREE.MathUtils.lerp(1.0, 0.62, toeSplash * 0.6);
      lum *= 1.0 - expansionSeam * 0.65;

      const idx = (y * size + x) * 4;
      albedoData[idx] = Math.max(20, Math.min(148, Math.round(lum * 0.96)));
      albedoData[idx + 1] = Math.max(22, Math.min(152, Math.round(lum * 0.99)));
      albedoData[idx + 2] = Math.max(24, Math.min(160, Math.round(lum * 1.04)));
      albedoData[idx + 3] = 255;

      const roughVal = THREE.MathUtils.lerp(0.88, 0.72, wetDarken);
      const rByte = Math.round(THREE.MathUtils.clamp(roughVal, 0.70, 0.94) * 255);
      roughData[idx] = rByte;
      roughData[idx + 1] = rByte;
      roughData[idx + 2] = rByte;
      roughData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = maxAnisotropy;
  map.flipY = false;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = maxAnisotropy;
  roughnessMap.flipY = false;
  roughnessMap.generateMipmaps = true;
  roughnessMap.minFilter = THREE.LinearMipmapLinearFilter;
  roughnessMap.magFilter = THREE.LinearFilter;
  roughnessMap.needsUpdate = true;

  const normalMap = heightToNormalDataTexture(hField, size, size, 2.4, maxAnisotropy, false);

  return new THREE.MeshStandardMaterial({
    name: 'Barrier_Concrete',
    map,
    normalMap,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughnessMap,
    roughness: 1.0, // Driven by roughnessMap (0.72 .. 0.88)
    metalness: 0.0,
    envMapIntensity: 0.48,
  });
}

export function createHighwayHardwareMaterials(maxAnisotropy = 8): HighwayHardwareMaterials {
  const guardrailSteel = createGuardrailSteelMaterial(maxAnisotropy);
  const barrierConcrete = createBarrierConcreteMaterial(maxAnisotropy);

  const antiGlareBlade = new THREE.MeshStandardMaterial({
    name: 'Mat_AntiGlare_Green',
    color: new THREE.Color(0x0c381d),
    metalness: 0.0,
    roughness: 0.60,
    envMapIntensity: 0.45,
  });

  return { guardrailSteel, barrierConcrete, antiGlareBlade };
}
