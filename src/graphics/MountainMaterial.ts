import * as THREE from 'three';

export interface MountainShaderUniforms {
  uHazeDensity: { value: number };
}

/**
 * v0.5 Golden-Hour Warm Sunlit Slate-Ochre Cliff & Mountain Slope Shader:
 *  - Steep cliffs & boulders (worldNormal.y < 0.72): warm sunlit slate-ochre rock, soft matte roughness 0.90
 *  - Gentler slopes (worldNormal.y >= 0.72): rich deep Himalayan pine-forest & warm highland earth
 *  - Subtle roadside shoulder contact AO so embankments sit cleanly against the asphalt
 *  - Smooth atmospheric rose-lavender haze fade matching scene.fog (0x9e7b8f, density 0.0011)
 */
export function createMountainMaterial(_maxAnisotropy = 8): {
  corridorMaterial: THREE.MeshStandardMaterial;
  boulderMaterial: THREE.MeshStandardMaterial;
  uniforms: MountainShaderUniforms;
} {
  const uniforms: MountainShaderUniforms = {
    uHazeDensity: { value: 1.0 },
  };

  const buildMaterial = (isRoadsideCorridor: boolean, cacheKey: string): THREE.MeshStandardMaterial => {
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xffffff),
      roughness: 0.90,
      metalness: 0.0,
      envMapIntensity: 0.35,
    });

    material.defines = material.defines || {};
    material.defines.USE_UV = '';

    material.onBeforeCompile = (shader) => {
      shader.uniforms.uHazeDensity = uniforms.uHazeDensity;
      shader.uniforms.uRoadsideAO = { value: isRoadsideCorridor ? 1.0 : 0.0 };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;
          varying float vLocalHeight;
          `
        )
        .replace(
          '#include <worldpos_vertex>',
          /* glsl */ `
          #include <worldpos_vertex>
          vec4 e75LocalPos = vec4(transformed, 1.0);
          vec3 e75LocalNrm = objectNormal;
          #ifdef USE_INSTANCING
            e75LocalPos = instanceMatrix * e75LocalPos;
            e75LocalNrm = mat3(instanceMatrix) * e75LocalNrm;
          #endif
          vWorldPos = (modelMatrix * e75LocalPos).xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * e75LocalNrm);
          vLocalHeight = transformed.y;
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uHazeDensity;
          uniform float uRoadsideAO;

          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;
          varying float vLocalHeight;

          float mtnHash(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.23);
            return fract(p.x * p.y);
          }

          float mtnNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(mtnHash(i), mtnHash(i + vec2(1.0, 0.0)), u.x),
              mix(mtnHash(i + vec2(0.0, 1.0)), mtnHash(i + vec2(1.0, 1.0)), u.x),
              u.y
            );
          }

          float mtnFbm(vec2 p) {
            float v = 0.0;
            float a = 0.52;
            mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
            for (int i = 0; i < 4; i++) {
              v += a * mtnNoise(p);
              p = rot * p * 2.05;
              a *= 0.5;
            }
            return v;
          }
          `
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>

          vec3 wNorm = normalize(vWorldNormal);
          float upDot = clamp(wNorm.y, 0.0, 1.0);

          vec2 pBroad = vWorldPos.xz * 0.018 + vec2(vWorldPos.y * 0.008, -vWorldPos.y * 0.006);
          vec2 pMid = vWorldPos.xz * 0.085 + vec2(vWorldPos.y * 0.045, vWorldPos.y * 0.035);
          vec2 pFine = vWorldPos.xz * 0.42 + vec2(vWorldPos.y * 0.28, -vWorldPos.y * 0.22);

          float nBroad = mtnFbm(pBroad);
          float nMid = mtnFbm(pMid);
          float nFine = mtnNoise(pFine);

          // Warm sunlit Himalayan slate-ochre rock palette
          vec3 slateShadow = vec3(0.115, 0.105, 0.118);
          vec3 slateOchre  = vec3(0.245, 0.195, 0.155);
          vec3 warmSand    = vec3(0.295, 0.220, 0.165);
          vec3 rockCol = mix(slateShadow, slateOchre, smoothstep(0.26, 0.74, nBroad * 0.62 + nMid * 0.38));
          rockCol = mix(rockCol, warmSand, smoothstep(0.52, 0.84, nMid) * 0.45);
          rockCol *= (0.86 + 0.24 * nFine);

          // Rich sunlit mountain pine-moss & highland earth slope palette
          vec3 pineDeep   = vec3(0.052, 0.098, 0.062);
          vec3 pineOlive  = vec3(0.088, 0.135, 0.078);
          vec3 warmEarth  = vec3(0.165, 0.130, 0.098);
          vec3 forestCol = mix(pineDeep, pineOlive, smoothstep(0.30, 0.74, nMid));
          forestCol = mix(forestCol, warmEarth, smoothstep(0.56, 0.84, nBroad) * 0.45);
          forestCol *= (0.86 + 0.26 * nFine);

          float slopeNoise = (nBroad - 0.5) * 0.14 + (nMid - 0.5) * 0.06;
          float slopeMask = smoothstep(0.62 + slopeNoise, 0.80 + slopeNoise, upDot);
          vec3 finalAlbedo = mix(rockCol, forestCol, slopeMask);

          if (uRoadsideAO > 0.5) {
            float lateralU = abs(vUv.x) * 16.0;
            float shoulderDist = abs(lateralU - 8.5);
            float contactAO = mix(0.62, 1.0, smoothstep(0.0, 2.8, shoulderDist));
            finalAlbedo *= contactAO;
          } else {
            float boulderBaseAO = mix(0.66, 1.0, smoothstep(-0.35, 0.75, vLocalHeight));
            finalAlbedo *= boulderBaseAO;
          }

          diffuseColor.rgb = finalAlbedo;
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          #include <roughnessmap_fragment>
          // Soft matte roughness ~0.90 across rock & mountain slopes
          roughnessFactor = mix(0.87, 0.94, nMid * 0.5 + nFine * 0.5);
          `
        );
    };

    material.customProgramCacheKey = () => cacheKey;
    return material;
  };

  return {
    corridorMaterial: buildMaterial(true, 'e75-golden-slate-ochre-corridor-v5'),
    boulderMaterial: buildMaterial(false, 'e75-golden-slate-ochre-boulder-v5'),
    uniforms,
  };
}

/**
 * Warm sunlit Murree coursed limestone retaining wall shader (soft matte).
 */
export function createStoneRetainingWallMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0xffffff),
    roughness: 0.90,
    metalness: 0.0,
    envMapIntensity: 0.35,
  });

  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vWallWorldPos;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vWallWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vWallWorldPos;

        float swHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        float rowY = vWallWorldPos.y / 0.36;
        float rowIdx = floor(rowY);
        float along = (vWallWorldPos.x + vWallWorldPos.z) / 0.76 + mod(rowIdx, 2.0) * 0.5;
        float colIdx = floor(along);

        vec2 fUv = vec2(fract(along), fract(rowY));
        float mortar = smoothstep(0.0, 0.08, fUv.x) * smoothstep(0.0, 0.08, 1.0 - fUv.x)
                     * smoothstep(0.0, 0.11, fUv.y) * smoothstep(0.0, 0.11, 1.0 - fUv.y);

        float blockRand = swHash(vec2(colIdx, rowIdx));
        float grain = swHash(floor(vWallWorldPos.xz * 24.0 + vWallWorldPos.y * 24.0));

        vec3 limestone = mix(vec3(0.185, 0.165, 0.148), vec3(0.285, 0.242, 0.198), blockRand);
        limestone *= (0.88 + 0.22 * grain);
        vec3 mortarCol = vec3(0.075, 0.068, 0.064);

        diffuseColor.rgb = mix(mortarCol, limestone, mortar);
        `
      );
  };

  mat.customProgramCacheKey = () => 'e75-golden-stone-wall-v5';
  return mat;
}
