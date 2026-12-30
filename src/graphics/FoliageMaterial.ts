import * as THREE from 'three';
import { GOLDEN_SUN_DIR } from './ProceduralEnv';

export interface FoliageShaderHandle {
  needlesDarkMaterial: THREE.MeshStandardMaterial;
  needlesMidMaterial: THREE.MeshStandardMaterial;
  barkMaterial: THREE.MeshStandardMaterial;
  uTime: { value: number };
}

/**
 * v0.5 Golden-Hour Himalayan Pine Foliage & Bark Materials:
 *  - Rich deep mountain pine green with subtle crisp sunset Fresnel rim-lighting in warm peach-gold
 *    (custom onBeforeCompile rim highlight so tree crowns pop crisply against the sunset sky!)
 *  - Strictly matte (roughness: 0.90, metalness: 0.0) + gentle breeze sway across instanced chunks
 */
export function createFoliageMaterials(maxAnisotropy = 8): FoliageShaderHandle {
  const uTime = { value: 0 };

  const attachGoldenRimAndWind = (
    mat: THREE.MeshStandardMaterial,
    swayAmp: number,
    rimStrength: number,
    cacheKey: string
  ): void => {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uTime;
      shader.uniforms.uSunDir = { value: GOLDEN_SUN_DIR.clone() };
      shader.uniforms.uRimStrength = { value: rimStrength };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uTime;
          varying vec3 vPineWorldPos;
          varying vec3 vPineWorldNormal;
          varying float vCrownHeight;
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
          vCrownHeight = hMask;
          `
        )
        .replace(
          '#include <worldpos_vertex>',
          /* glsl */ `
          #include <worldpos_vertex>
          vec4 pineLocalPos = vec4(transformed, 1.0);
          vec3 pineLocalNrm = objectNormal;
          #ifdef USE_INSTANCING
            pineLocalPos = instanceMatrix * pineLocalPos;
            pineLocalNrm = mat3(instanceMatrix) * pineLocalNrm;
          #endif
          vPineWorldPos = (modelMatrix * pineLocalPos).xyz;
          vPineWorldNormal = normalize(mat3(modelMatrix) * pineLocalNrm);
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform vec3 uSunDir;
          uniform float uRimStrength;
          varying vec3 vPineWorldPos;
          varying vec3 vPineWorldNormal;
          varying float vCrownHeight;
          `
        )
        .replace(
          '#include <dithering_fragment>',
          /* glsl */ `
          // Crisp warm peach-gold Fresnel sunset rim-highlight on outer pine edges
          vec3 viewDirW = normalize(cameraPosition - vPineWorldPos);
          vec3 normW = normalize(vPineWorldNormal);
          float fresnel = pow(1.0 - max(0.0, dot(viewDirW, normW)), 2.8);
          float sunSide = smoothstep(-0.25, 0.75, dot(normW, normalize(uSunDir))) * 0.65 + 0.35;
          float backlit = pow(max(0.0, dot(-viewDirW, normalize(uSunDir))), 2.2) * 0.45 + 0.55;
          vec3 peachGoldRim = vec3(1.00, 0.66, 0.38);
          gl_FragColor.rgb += peachGoldRim * fresnel * sunSide * backlit * (0.35 + 0.65 * vCrownHeight) * uRimStrength;
          #include <dithering_fragment>
          `
        );
    };
    mat.customProgramCacheKey = () => cacheKey;
  };

  // Organic pine needle micro-grain texture
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
      const r = s - Math.floor(s);
      const streak = Math.sin(x * 0.65 + r * 2.4) * 0.5 + 0.5;
      const shade = Math.round(186 + (r * 0.55 + streak * 0.45) * 69);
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

  // Deep mountain pine green with crisp warm peach-gold sunset rim highlights
  const needlesDarkMaterial = new THREE.MeshStandardMaterial({
    name: 'Matte_Pine_Foliage_Dark',
    color: new THREE.Color(0x1b4228),
    map: needleGrainMap,
    roughness: 0.90,
    metalness: 0.0,
    envMapIntensity: 0.36,
  });
  attachGoldenRimAndWind(needlesDarkMaterial, 0.14, 0.36, 'e75-golden-pine-dark-v5');

  const needlesMidMaterial = new THREE.MeshStandardMaterial({
    name: 'Matte_Pine_Foliage_Mid',
    color: new THREE.Color(0x275734),
    map: needleGrainMap,
    roughness: 0.90,
    metalness: 0.0,
    envMapIntensity: 0.38,
  });
  attachGoldenRimAndWind(needlesMidMaterial, 0.16, 0.44, 'e75-golden-pine-mid-v5');

  const barkMaterial = new THREE.MeshStandardMaterial({
    name: 'Murree_Pine_Bark',
    color: new THREE.Color(0x463123),
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.28,
  });
  attachGoldenRimAndWind(barkMaterial, 0.12, 0.14, 'e75-golden-pine-bark-v5');

  return { needlesDarkMaterial, needlesMidMaterial, barkMaterial, uTime };
}
