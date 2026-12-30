import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

export interface RadialMotionBlurHandle {
  pass: ShaderPass;
  isActive: () => boolean;
  setEnabled: (enabled: boolean) => void;
  update: (speedKmh: number, isCockpit: boolean) => void;
}

/**
 * 60 FPS Ultra-Lightweight 5-Sample Peripheral Radial Motion Blur ShaderPass:
 *  - Skips the pass completely (`pass.enabled = false`) whenever speed < 50 km/h or disabled
 *  - Sharp center windshield focus zone + masked lower cockpit dashboard so 4 R34 dials stay razor-sharp
 */
export function createRadialMotionBlurPass(): RadialMotionBlurHandle {
  const shader = {
    uniforms: {
      tDiffuse: { value: null },
      uStrength: { value: 0.0 },
      uIsCockpit: { value: 1.0 },
      uCenter: { value: new THREE.Vector2(0.5, 0.56) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float uStrength;
      uniform float uIsCockpit;
      uniform vec2 uCenter;
      varying vec2 vUv;

      void main() {
        vec4 baseColor = texture2D(tDiffuse, vUv);
        if (uStrength <= 0.0005) {
          gl_FragColor = baseColor;
          return;
        }

        vec2 delta = vUv - uCenter;
        float dist = length(delta);
        float radialMask = smoothstep(0.30, 0.78, dist);

        float cockpitMask = 1.0;
        if (uIsCockpit > 0.5) {
          float dashGuard = smoothstep(0.42, 0.56, vUv.y);
          float sideEdgeBoost = smoothstep(0.38, 0.50, abs(vUv.x - 0.5)) * smoothstep(0.28, 0.44, vUv.y);
          cockpitMask = max(dashGuard, sideEdgeBoost * 0.65);
        }

        float blurAmt = uStrength * radialMask * cockpitMask;
        if (blurAmt <= 0.0005) {
          gl_FragColor = baseColor;
          return;
        }

        // Strictly 5 texture samples total (1 center + 4 inward radial taps) for locked 60 FPS!
        vec2 stepVec = (delta / max(0.0001, dist)) * (blurAmt * 0.030);
        vec3 accum = baseColor.rgb * 0.30;
        accum += texture2D(tDiffuse, clamp(vUv - stepVec * 0.25, 0.001, 0.999)).rgb * 0.24;
        accum += texture2D(tDiffuse, clamp(vUv - stepVec * 0.52, 0.001, 0.999)).rgb * 0.20;
        accum += texture2D(tDiffuse, clamp(vUv - stepVec * 0.80, 0.001, 0.999)).rgb * 0.15;
        accum += texture2D(tDiffuse, clamp(vUv - stepVec * 1.10, 0.001, 0.999)).rgb * 0.11;

        gl_FragColor = vec4(accum, baseColor.a);
      }
    `,
  };

  const pass = new ShaderPass(shader);
  pass.enabled = false;
  let enabled = true;
  let active = false;

  return {
    pass,
    isActive: () => active,
    setEnabled: (flag: boolean) => {
      enabled = flag;
      if (!flag) {
        active = false;
        pass.enabled = false;
        pass.uniforms.uStrength.value = 0.0;
      }
    },
    update: (speedKmh: number, isCockpit: boolean) => {
      if (!enabled || speedKmh < 50) {
        active = false;
        pass.enabled = false;
        pass.uniforms.uStrength.value = 0.0;
        return;
      }
      active = true;
      pass.enabled = true;
      const speedNorm = THREE.MathUtils.clamp((speedKmh - 50) / 200, 0, 1);
      pass.uniforms.uStrength.value = Math.pow(speedNorm, 1.25) * 0.85;
      pass.uniforms.uIsCockpit.value = isCockpit ? 1.0 : 0.0;
      pass.uniforms.uCenter.value.set(0.5, isCockpit ? 0.57 : 0.50);
    },
  };
}
