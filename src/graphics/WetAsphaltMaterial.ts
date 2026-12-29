import * as THREE from 'three';

export interface WetAsphaltUniforms {
  uTime: { value: number };
  uWetness: { value: number };
}

/**
 * CarX Street wet-night custom MeshPhysicalMaterial via onBeforeCompile:
 * - World-space FBM puddle masks: dry damp tarmac roughness 0.78 -> mirror puddles roughness 0.045
 * - Darkened wet porous albedo + crisp clearcoat reflections + subtle rain micro-ripples
 * - Crisp painted white dashed lane dividers, solid median edge lines, and solid yellow shoulder lines via road UVs
 */
export function createWetAsphaltMaterial(): {
  material: THREE.MeshPhysicalMaterial;
  uniforms: WetAsphaltUniforms;
} {
  const uniforms: WetAsphaltUniforms = {
    uTime: { value: 0 },
    uWetness: { value: 1.0 },
  };

  const material = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xffffff),
    metalness: 0.02,
    roughness: 1.0, // Driven dynamically per-fragment in shader (0.10 .. 0.78)
    clearcoat: 0.46,
    clearcoatRoughness: 0.12,
    envMapIntensity: 0.58,
    reflectivity: 0.65,
  });

  // Ensure vUv is defined by MeshPhysicalMaterial even without a color map
  material.defines = material.defines || {};
  material.defines.USE_UV = '';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWetness = uniforms.uWetness;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vWorldPos;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uTime;
        uniform float uWetness;
        varying vec3 vWorldPos;

        float e75Hash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float e75Noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(e75Hash(i), e75Hash(i + vec2(1.0, 0.0)), u.x),
            mix(e75Hash(i + vec2(0.0, 1.0)), e75Hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        float e75Fbm(vec2 p) {
          float v = 0.0;
          float a = 0.52;
          mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          for (int i = 0; i < 4; i++) {
            v += a * e75Noise(p);
            p = rot * p * 2.08;
            a *= 0.5;
          }
          return v;
        }

        float lineMaskAA(float coord, float center, float halfWidth) {
          float d = abs(coord - center);
          float fw = max(fwidth(coord) * 1.15, 0.0008);
          return 1.0 - smoothstep(halfWidth - fw, halfWidth + fw, d);
        }
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>

        // World-space multi-scale puddle & aggregate noise
        float macroFbm = e75Fbm(vWorldPos.xz * 0.075);
        float detailNoise = e75Noise(vWorldPos.xz * 1.85);
        float microGrain = e75Noise(vWorldPos.xz * 16.0);

        // Water pools slightly more in subtle tire tracks and near drainage verges
        float shoulderPool = smoothstep(0.34, 0.48, abs(vUv.x - 0.5)) * 0.14;
        float puddleSignal = macroFbm * 0.82 + detailNoise * 0.18 + shoulderPool;
        float e75PuddleMask = smoothstep(0.47, 0.63, puddleSignal) * uWetness;
        float e75DampStreaks = smoothstep(0.35, 0.52, puddleSignal) * uWetness;

        // Dry-damp tarmac charcoal vs saturated mirror puddle darkened albedo
        vec3 dryTarmac = vec3(0.058, 0.061, 0.068) * (0.86 + 0.28 * microGrain);
        vec3 dampTarmac = vec3(0.033, 0.036, 0.042) * (0.90 + 0.20 * microGrain);
        vec3 puddleAlbedo = vec3(0.014, 0.016, 0.021);

        vec3 roadAlbedo = mix(dryTarmac, dampTarmac, e75DampStreaks);
        roadAlbedo = mix(roadAlbedo, puddleAlbedo, e75PuddleMask);

        // Road UV markings across 17m dual-carriageway (vUv.x: 0..1, vUv.y: s / 12m)
        // 1. Solid yellow outer shoulder lines (u = +-7.55m -> uv.x = 0.056 & 0.944)
        float yellowLeft = lineMaskAA(vUv.x, 0.056, 0.0052);
        float yellowRight = lineMaskAA(vUv.x, 0.944, 0.0052);
        float yellowMask = max(yellowLeft, yellowRight);

        // 2. Solid white median edge lines (u = +-0.62m -> uv.x = 0.4635 & 0.5365)
        float medLeft = lineMaskAA(vUv.x, 0.4635, 0.0046);
        float medRight = lineMaskAA(vUv.x, 0.5365, 0.0046);

        // 3. Crisp dashed white lane dividers splitting each 2-lane carriageway (uv.x = 0.260 & 0.740)
        float dashPhase = fract(vUv.y);
        float dashFw = max(fwidth(vUv.y) * 1.2, 0.002);
        float dashGate = smoothstep(0.0, dashFw, dashPhase) * (1.0 - smoothstep(0.35 - dashFw, 0.35 + dashFw, dashPhase));
        float laneLeft = lineMaskAA(vUv.x, 0.260, 0.0046) * dashGate;
        float laneRight = lineMaskAA(vUv.x, 0.740, 0.0046) * dashGate;
        float whiteMask = max(max(medLeft, medRight), max(laneLeft, laneRight));

        // Subtle weathering on painted road markings
        float paintWear = 0.82 + 0.18 * detailNoise;
        vec3 yellowPaint = vec3(0.76, 0.53, 0.06) * paintWear;
        vec3 whitePaint = vec3(0.78, 0.80, 0.83) * paintWear;

        roadAlbedo = mix(roadAlbedo, yellowPaint, yellowMask * 0.92);
        roadAlbedo = mix(roadAlbedo, whitePaint, whiteMask * 0.92);

        diffuseColor.rgb = roadAlbedo;
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        // Dry-damp tarmac roughness 0.78 -> mirror puddles roughness 0.045
        float baseRough = mix(0.78, 0.46, e75DampStreaks * 0.65);
        float paintRough = 0.34;
        baseRough = mix(baseRough, paintRough, max(yellowMask, whiteMask) * 0.7);
        roughnessFactor = mix(baseRough, 0.045, e75PuddleMask);
        `
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
        #include <normal_fragment_maps>
        // Subtle asphalt aggregate micro-bump attenuated to glass-flat inside puddles + raindrop shimmer
        float grainStrength = mix(0.045, 0.002, e75PuddleMask);
        vec2 gEps = vec2(0.03, 0.0);
        float gx = e75Noise((vWorldPos.xz + gEps.xy) * 18.0) - e75Noise((vWorldPos.xz - gEps.xy) * 18.0);
        float gz = e75Noise((vWorldPos.xz + gEps.yx) * 18.0) - e75Noise((vWorldPos.xz - gEps.yx) * 18.0);

        // Subtle animated raindrop ripple rings inside puddles
        float ripplePhase = e75Noise(vWorldPos.xz * 3.4 + vec2(uTime * 0.8, -uTime * 0.6));
        float ripple = sin(ripplePhase * 25.13 + uTime * 9.0) * 0.006 * e75PuddleMask * uWetness;

        normal = normalize(normal + vec3(gx * grainStrength + ripple, 0.0, gz * grainStrength + ripple));
        `
      );
  };

  material.customProgramCacheKey = () => 'e75-wet-asphalt-v1';
  return { material, uniforms };
}
