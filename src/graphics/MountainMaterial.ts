import * as THREE from 'three';

export interface MountainShaderUniforms {
  uHazeDensity: { value: number };
}

/**
 * Clean Himalayan Dark-Slate Rock & Deep Pine-Green Slope Shader (NO zebra stripes):
 *  - Soft multi-scale world-space FBM rock & forest-slope blending (zero horizontal stripe bands!)
 *  - Steep cliffs (worldNormal.y < 0.72): clean dark slate rock with natural mineral variation & matte finish
 *  - Gentler slopes (worldNormal.y >= 0.72): deep pine-green mountain flora & damp earth
 *  - Subtle roadside contact shadowing right where the 10 m embankment meets the asphalt shoulder
 *  - Smooth atmospheric midnight-indigo fade before camera.far = 550 so mountain layers read clearly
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
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.45,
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

          // Soft isotropic multi-scale noise (zero horizontal striping / zebra artifacts)
          vec2 pBroad = vWorldPos.xz * 0.018 + vec2(vWorldPos.y * 0.008, -vWorldPos.y * 0.006);
          vec2 pMid = vWorldPos.xz * 0.085 + vec2(vWorldPos.y * 0.045, vWorldPos.y * 0.035);
          vec2 pFine = vWorldPos.xz * 0.42 + vec2(vWorldPos.y * 0.28, -vWorldPos.y * 0.22);

          float nBroad = mtnFbm(pBroad);
          float nMid = mtnFbm(pMid);
          float nFine = mtnNoise(pFine);

          // Clean dark-slate Himalayan rock palette
          vec3 slateDeep = vec3(0.034, 0.042, 0.056);
          vec3 slateMid = vec3(0.068, 0.080, 0.102);
          vec3 slateCool = vec3(0.050, 0.064, 0.088);
          vec3 rockCol = mix(slateDeep, slateMid, smoothstep(0.28, 0.74, nBroad * 0.65 + nMid * 0.35));
          rockCol = mix(rockCol, slateCool, smoothstep(0.45, 0.80, nMid) * 0.45);
          rockCol *= (0.86 + 0.26 * nFine);

          // Deep pine-green mountain slope & damp forest floor palette
          vec3 pineDark = vec3(0.018, 0.044, 0.026);
          vec3 pineRich = vec3(0.030, 0.070, 0.038);
          vec3 forestEarth = vec3(0.036, 0.038, 0.032);
          vec3 forestCol = mix(pineDark, pineRich, smoothstep(0.32, 0.72, nMid));
          forestCol = mix(forestCol, forestEarth, smoothstep(0.54, 0.82, nBroad) * 0.42);
          forestCol *= (0.85 + 0.28 * nFine);

          // Soft organic transition between steep dark-slate rock & gentler pine-green slopes
          float slopeNoise = (nBroad - 0.5) * 0.14 + (nMid - 0.5) * 0.06;
          float slopeMask = smoothstep(0.62 + slopeNoise, 0.80 + slopeNoise, upDot);
          vec3 finalAlbedo = mix(rockCol, forestCol, slopeMask);

          // Subtle roadside shoulder contact AO on the 10 m embankment
          if (uRoadsideAO > 0.5) {
            float lateralU = abs(vUv.x) * 16.0;
            float shoulderDist = abs(lateralU - 8.5);
            float contactAO = mix(0.48, 1.0, smoothstep(0.0, 2.8, shoulderDist));
            finalAlbedo *= contactAO;
          } else {
            float boulderBaseAO = mix(0.58, 1.0, smoothstep(-0.35, 0.75, vLocalHeight));
            finalAlbedo *= boulderBaseAO;
          }

          diffuseColor.rgb = finalAlbedo;
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          #include <roughnessmap_fragment>
          // Clean matte slate & forest slopes (zero specular fireflies or white streaks)
          float rockRough = mix(0.80, 0.92, nMid);
          float forestRough = mix(0.86, 0.95, nFine);
          roughnessFactor = mix(rockRough, forestRough, slopeMask);
          `
        )
        .replace(
          '#include <fog_fragment>',
          /* glsl */ `
          float camDist = length(vWorldPos - cameraPosition);
          // Smooth atmospheric indigo haze + clean fade-out right before camera.far = 550
          float expHaze = 1.0 - exp(-pow(camDist * 0.0022 * uHazeDensity, 1.35));
          float farFade = smoothstep(375.0, 535.0, camDist);
          float valleyDepth = smoothstep(30.0, -140.0, vWorldPos.y) * smoothstep(65.0, 360.0, camDist) * 0.34;
          float totalHaze = clamp(max(expHaze * 0.72 + valleyDepth, farFade), 0.0, 1.0);

          vec3 indigoHaze = vec3(0.028, 0.056, 0.108);
          vec3 lowerValleyHaze = vec3(0.032, 0.064, 0.120);
          vec3 hazeCol = mix(indigoHaze, lowerValleyHaze, smoothstep(10.0, -120.0, vWorldPos.y));

          gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeCol, totalHaze);
          `
        );
    };

    material.customProgramCacheKey = () => cacheKey;
    return material;
  };

  return {
    corridorMaterial: buildMaterial(true, 'e75-clean-slate-mountain-corridor-v4'),
    boulderMaterial: buildMaterial(false, 'e75-clean-slate-boulder-v4'),
    uniforms,
  };
}

/**
 * Clean matte Murree coursed limestone retaining wall shader (clearcoat: 0, zero glare).
 */
export function createStoneRetainingWallMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0xffffff),
    roughness: 0.86,
    metalness: 0.0,
    envMapIntensity: 0.45,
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

        vec3 limestone = mix(vec3(0.078, 0.084, 0.096), vec3(0.132, 0.130, 0.124), blockRand);
        limestone *= (0.88 + 0.22 * grain);
        vec3 mortarCol = vec3(0.028, 0.032, 0.038);

        diffuseColor.rgb = mix(mortarCol, limestone, mortar);
        `
      );
  };

  mat.customProgramCacheKey = () => 'e75-murree-stone-wall-matte-v3';
  return mat;
}
