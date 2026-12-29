import * as THREE from 'three';

export interface FoliageShaderHandle {
  needlesDarkMaterial: THREE.MeshStandardMaterial;
  needlesMidMaterial: THREE.MeshStandardMaterial;
  barkMaterial: THREE.MeshStandardMaterial;
  uTime: { value: number };
}

/**
 * Clean Matte Dark Forest-Green Foliage & Bark Materials for the Sculpted 3D Himalayan Pines:
 *  - Strictly matte (roughness: 0.92, metalness: 0.0, NO clearcoat/gloss) so tree crowns never
 *    reflect blinding white specular highlights under headlights or moonlight
 *  - Subtle vertex-shader nocturnal wind sway across instanced forest chunks
 */
export function createFoliageMaterials(maxAnisotropy = 8): FoliageShaderHandle {
  const uTime = { value: 0 };

  const attachWindShader = (
    mat: THREE.MeshStandardMaterial,
    swayAmp: number,
    cacheKey: string
  ): void => {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uTime;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uTime;
          `
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          vec3 instOrigin = vec3(0.0);
          #ifdef USE_INSTANCING
            instOrigin = instanceMatrix[3].xyz;
          #endif

          float hMask = smoothstep(0.6, 10.5, transformed.y);
          float gustPhase = uTime * 1.15 + instOrigin.x * 0.042 + instOrigin.z * 0.036;
          transformed.x += sin(gustPhase) * ${swayAmp.toFixed(3)} * hMask;
          transformed.z += cos(gustPhase * 0.85 + 1.1) * ${(swayAmp * 0.78).toFixed(3)} * hMask;
          `
        );
    };
    mat.customProgramCacheKey = () => cacheKey;
  };

  // Subtle tileable 256x256 organic pine needle micro-grain texture (matte, non-glossy)
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
      const r = s - Math.floor(s);
      const streak = Math.sin(x * 0.65 + r * 2.4) * 0.5 + 0.5;
      const shade = Math.round(188 + (r * 0.55 + streak * 0.45) * 67);
      const idx = (y * size + x) * 4;
      data[idx] = shade;
      data[idx + 1] = shade;
      data[idx + 2] = shade;
      data[idx + 3] = 255;
    }
  }
  const needleGrainMap = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  needleGrainMap.colorSpace = THREE.SRGBColorSpace;
  needleGrainMap.wrapS = THREE.RepeatWrapping;
  needleGrainMap.wrapT = THREE.RepeatWrapping;
  needleGrainMap.repeat.set(3, 3);
  needleGrainMap.anisotropy = maxAnisotropy;
  needleGrainMap.generateMipmaps = true;
  needleGrainMap.minFilter = THREE.LinearMipmapLinearFilter;
  needleGrainMap.magFilter = THREE.LinearFilter;
  needleGrainMap.needsUpdate = true;

  // Strictly matte dark forest-green materials (clearcoat: 0 via MeshStandardMaterial, roughness: 0.92)
  const needlesDarkMaterial = new THREE.MeshStandardMaterial({
    name: 'Matte_Pine_Foliage_Dark',
    color: new THREE.Color(0x163820),
    map: needleGrainMap,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.40,
  });
  attachWindShader(needlesDarkMaterial, 0.16, 'e75-matte-pine-dark-v4');

  const needlesMidMaterial = new THREE.MeshStandardMaterial({
    name: 'Matte_Pine_Foliage_Mid',
    color: new THREE.Color(0x214c2c),
    map: needleGrainMap,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.42,
  });
  attachWindShader(needlesMidMaterial, 0.18, 'e75-matte-pine-mid-v4');

  const barkMaterial = new THREE.MeshStandardMaterial({
    name: 'Murree_Pine_Bark',
    color: new THREE.Color(0x3a261a),
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.35,
  });
  attachWindShader(barkMaterial, 0.14, 'e75-matte-pine-bark-v4');

  return { needlesDarkMaterial, needlesMidMaterial, barkMaterial, uTime };
}
