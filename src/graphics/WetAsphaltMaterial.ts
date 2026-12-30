import * as THREE from 'three';

export interface WetAsphaltUniforms {
  uTime: { value: number };
  uWetness: { value: number };
}

/**
 * v0.5 Golden-Hour Satin-Matte Charcoal Asphalt Material:
 *  - Clean satin-matte charcoal surface (roughness: 0.72, metalness: 0.05) — ZERO blinding wet-mirror glare
 *  - Crisp anti-aliased white dashed lane dividers, solid median lines & warm golden-yellow shoulder lines
 *  - Subtle aggregate micro-grain & subtle wheel-track tonal variation so E-75 tarmac feels grounded & crisp
 */
export function createWetAsphaltMaterial(): {
  material: THREE.MeshStandardMaterial;
  uniforms: WetAsphaltUniforms;
} {
  const uniforms: WetAsphaltUniforms = {
    uTime: { value: 0 },
    uWetness: { value: 0.0 },
  };

  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0xffffff),
    metalness: 0.05,
    roughness: 0.72,
    envMapIntensity: 0.42,
  });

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
          for (int i = 0; i < 3; i++) {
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

        // Subtle satin-matte charcoal asphalt aggregate & tire-wear variation
        float macroWear = e75Fbm(vWorldPos.xz * 0.065);
        float detailGrain = e75Noise(vWorldPos.xz * 2.4);
        float microGrain = e75Noise(vWorldPos.xz * 18.0);

        // Subtle darker tire-track bands down each lane
        float trackL = exp(-pow((abs(vUv.x - 0.16) - 0.04) / 0.045, 2.0));
        float trackR = exp(-pow((abs(vUv.x - 0.84) - 0.04) / 0.045, 2.0));
        float trackMidL = exp(-pow((abs(vUv.x - 0.36) - 0.04) / 0.045, 2.0));
        float trackMidR = exp(-pow((abs(vUv.x - 0.64) - 0.04) / 0.045, 2.0));
        float trackWear = max(max(trackL, trackR), max(trackMidL, trackMidR)) * 0.14;

        vec3 charcoalBase = vec3(0.085, 0.084, 0.092) * (0.86 + 0.24 * microGrain);
        vec3 charcoalWorn = vec3(0.066, 0.065, 0.072) * (0.88 + 0.20 * detailGrain);
        vec3 roadAlbedo = mix(charcoalBase, charcoalWorn, clamp(macroWear * 0.55 + trackWear, 0.0, 1.0));

        // Crisp road markings across 17 m dual-carriageway
        float yellowLeft = lineMaskAA(vUv.x, 0.056, 0.0054);
        float yellowRight = lineMaskAA(vUv.x, 0.944, 0.0054);
        float yellowMask = max(yellowLeft, yellowRight);

        float medLeft = lineMaskAA(vUv.x, 0.4635, 0.0048);
        float medRight = lineMaskAA(vUv.x, 0.5365, 0.0048);

        float dashPhase = fract(vUv.y);
        float dashFw = max(fwidth(vUv.y) * 1.2, 0.002);
        float dashGate = smoothstep(0.0, dashFw, dashPhase) * (1.0 - smoothstep(0.35 - dashFw, 0.35 + dashFw, dashPhase));
        float laneLeft = lineMaskAA(vUv.x, 0.260, 0.0048) * dashGate;
        float laneRight = lineMaskAA(vUv.x, 0.740, 0.0048) * dashGate;
        float whiteMask = max(max(medLeft, medRight), max(laneLeft, laneRight));

        float paintWear = 0.88 + 0.12 * detailGrain;
        vec3 yellowPaint = vec3(0.88, 0.62, 0.09) * paintWear;
        vec3 whitePaint = vec3(0.90, 0.89, 0.88) * paintWear;

        roadAlbedo = mix(roadAlbedo, yellowPaint, yellowMask * 0.94);
        roadAlbedo = mix(roadAlbedo, whitePaint, whiteMask * 0.94);

        diffuseColor.rgb = roadAlbedo;
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        // Clean satin-matte tarmac around 0.72 (zero mirror glare!)
        float tarmacRough = mix(0.75, 0.66, macroWear * 0.5 + trackWear);
        roughnessFactor = mix(tarmacRough, 0.52, max(yellowMask, whiteMask) * 0.65);
        `
      );
  };

  material.customProgramCacheKey = () => 'e75-golden-satin-asphalt-v5';
  return { material, uniforms };
}
