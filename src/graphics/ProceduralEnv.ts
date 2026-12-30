import * as THREE from 'three';

// Shared low golden-hour sunset direction (warm peach sun sitting low ahead-left over the Himalayan valley)
export const GOLDEN_SUN_DIR = new THREE.Vector3(-0.48, 0.19, 0.856).normalize();

/**
 * v0.5 Golden-Hour Semi-Realistic Sky Dome & PMREM Environment Map:
 *  - Smooth procedural shader sky dome: warm golden-peach horizon (#f5a97f / #e88d72)
 *    blending through soft dusty rose-lavender (#6b5b95) into deep twilight indigo (#1e2340) at zenith
 *  - Soft glowing low sunset disc + high-altitude backlit twilight cloud wisps
 *  - Matching PMREM HDRI so the R34 clearcoat paint reflects the golden-hour sky & warm horizon
 */
export function createGoldenHourEnvironment(renderer: THREE.WebGLRenderer): {
  envMap: THREE.Texture;
  skyMesh: THREE.Mesh;
  updateSky: (dt: number) => void;
} {
  const width = 512;
  const height = 256;
  const data = new Float32Array(width * height * 4);

  const hash = (x: number, y: number): number => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return s - Math.floor(s);
  };

  const noise = (x: number, y: number): number => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = hash(ix, iy);
    const b = hash(ix + 1, iy);
    const c = hash(ix, iy + 1);
    const d = hash(ix + 1, iy + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };

  const fbm = (x: number, y: number): number =>
    0.52 * noise(x, y) +
    0.26 * noise(x * 2.1, y * 2.1) +
    0.14 * noise(x * 4.3, y * 4.3) +
    0.08 * noise(x * 8.5, y * 8.5);

  // Linear color stops matching #f5a97f, #e88d72, #6b5b95, #1e2340
  const colPeach = new THREE.Color(0xf5a97f);
  const colCoral = new THREE.Color(0xe88d72);
  const colLavender = new THREE.Color(0x6b5b95);
  const colZenith = new THREE.Color(0x1e2340);
  const colGround = new THREE.Color(0x3a2e39);
  const tmpCol = new THREE.Color();
  const dir = new THREE.Vector3();

  for (let y = 0; y < height; y++) {
    const v = 1.0 - y / (height - 1);
    const elevation = (v - 0.5) * Math.PI;
    const cosElev = Math.cos(elevation);
    const sinElev = Math.sin(elevation);

    for (let x = 0; x < width; x++) {
      const u = x / width;
      const azimuth = u * Math.PI * 2.0;

      dir.set(cosElev * Math.cos(azimuth), sinElev, cosElev * Math.sin(azimuth));
      const sunDot = Math.max(0, dir.dot(GOLDEN_SUN_DIR));
      const cloud = fbm(dir.x * 2.4 + 4.2, dir.z * 2.4 - 1.7);

      if (elevation >= -0.04) {
        const t = THREE.MathUtils.clamp((elevation + 0.04) / (Math.PI * 0.5), 0, 1);

        // Horizon peach/coral -> rose-lavender mid-sky -> twilight indigo zenith
        const horizonMix = tmpCol.copy(colCoral).lerp(colPeach, Math.pow(sunDot, 1.5));
        if (t < 0.34) {
          horizonMix.lerp(colLavender, THREE.MathUtils.smoothstep(t, 0.02, 0.34));
        } else {
          horizonMix
            .copy(colLavender)
            .lerp(colZenith, THREE.MathUtils.smoothstep(t, 0.34, 0.88));
        }

        let r = horizonMix.r;
        let g = horizonMix.g;
        let b = horizonMix.b;

        // Soft glowing golden sunset halo & crisp solar reflection highlight for car clearcoat
        const sunHalo = Math.pow(sunDot, 5.0) * 0.72;
        const sunGlow = Math.pow(sunDot, 28.0) * 1.45;
        const sunCore = Math.pow(sunDot, 180.0) * 3.8;
        const cloudWarm = Math.exp(-Math.pow((t - 0.14) / 0.12, 2)) * cloud * 0.28;

        r += sunHalo * 1.0 + sunGlow * 1.05 + sunCore * 1.15 + cloudWarm * 0.95;
        g += sunHalo * 0.68 + sunGlow * 0.78 + sunCore * 0.96 + cloudWarm * 0.58;
        b += sunHalo * 0.44 + sunGlow * 0.52 + sunCore * 0.72 + cloudWarm * 0.45;

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 1.0;
      } else {
        const downT = THREE.MathUtils.clamp((-elevation - 0.04) / (Math.PI * 0.46), 0, 1);
        tmpCol.copy(colCoral).multiplyScalar(0.55).lerp(colGround, Math.pow(downT, 0.55));
        const idx = (y * width + x) * 4;
        data[idx] = tmpCol.r;
        data[idx + 1] = tmpCol.g;
        data[idx + 2] = tmpCol.b;
        data[idx + 3] = 1.0;
      }
    }
  }

  const equirect = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.colorSpace = THREE.LinearSRGBColorSpace;
  equirect.magFilter = THREE.LinearFilter;
  equirect.minFilter = THREE.LinearFilter;
  equirect.needsUpdate = true;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envRT = pmrem.fromEquirectangular(equirect);
  equirect.dispose();
  pmrem.dispose();

  // Procedural Golden-Hour Sky Dome (radius 360 m, safely inside mobile far=450 & desktop far=700, depthTest: false)
  const uSkyTime = { value: 0 };
  const skyGeo = new THREE.SphereGeometry(360, 40, 24);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    uniforms: {
      uTime: uSkyTime,
      uSunDir: { value: GOLDEN_SUN_DIR.clone() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      varying vec3 vDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float fbm(vec2 p) {
        return 0.52 * noise(p) + 0.27 * noise(p * 2.15) + 0.14 * noise(p * 4.4) + 0.07 * noise(p * 8.8);
      }

      void main() {
        vec3 d = normalize(vDir);
        float elev = d.y;
        float sunDot = max(0.0, dot(d, normalize(uSunDir)));

        // Linear approximations of requested v0.5 golden-hour palette:
        // #f5a97f (golden-peach), #e88d72 (warm coral-peach), #6b5b95 (dusty rose-lavender), #1e2340 (twilight indigo)
        vec3 peachCol    = vec3(0.915, 0.405, 0.215);
        vec3 coralCol    = vec3(0.810, 0.265, 0.168);
        vec3 lavenderCol = vec3(0.148, 0.105, 0.305);
        vec3 zenithCol   = vec3(0.013, 0.017, 0.052);
        vec3 lowerHaze   = vec3(0.320, 0.195, 0.255);

        vec3 horizonCol = mix(coralCol, peachCol, pow(sunDot, 1.4));

        // Smooth vertical sky gradient
        vec3 col = mix(horizonCol, lavenderCol, smoothstep(-0.01, 0.26, elev));
        col = mix(col, zenithCol, smoothstep(0.22, 0.72, elev));

        // Soft glowing low golden sunset disc + warm atmospheric scattering halo
        float sunGlowWide = pow(sunDot, 4.0) * 0.36;
        float sunGlowTight = pow(sunDot, 22.0) * 0.48;
        float sunDisc = smoothstep(0.9968, 0.9990, sunDot);
        vec3 sunWarm = vec3(1.00, 0.68, 0.40);
        vec3 sunCore = vec3(1.45, 1.18, 0.88);
        col += sunWarm * (sunGlowWide + sunGlowTight) * smoothstep(-0.06, 0.06, elev);
        col = mix(col, sunCore, sunDisc * smoothstep(-0.03, 0.03, elev));

        // Subtle sunlit high-altitude twilight cloud wisps
        if (elev > 0.01) {
          vec2 cUv1 = d.xz / (elev + 0.22) * 0.95 + vec2(uTime * 0.0022, uTime * 0.0010);
          vec2 cUv2 = d.xz / (elev + 0.26) * 2.10 - vec2(uTime * 0.0015, 0.0);
          float c = fbm(cUv1) * 0.68 + fbm(cUv2) * 0.32;
          float cloudMask = smoothstep(0.46, 0.78, c) * smoothstep(0.02, 0.14, elev) * (1.0 - smoothstep(0.42, 0.75, elev));
          vec3 cloudShadow = mix(vec3(0.20, 0.14, 0.28), vec3(0.68, 0.34, 0.28), pow(sunDot, 2.0));
          vec3 cloudLit = mix(vec3(0.88, 0.44, 0.30), vec3(1.12, 0.76, 0.48), pow(sunDot, 3.0));
          vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.48, 0.76, c) * (0.35 + 0.65 * pow(sunDot, 1.6)));
          col = mix(col, cloudCol, cloudMask * 0.46);
        }

        // Below-horizon soft dusty lavender-peach haze blending seamlessly with FogExp2(0x9e7b8f)
        if (elev < 0.02) {
          col = mix(lowerHaze, col, smoothstep(-0.18, 0.02, elev));
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -100;

  return {
    envMap: envRT.texture,
    skyMesh,
    updateSky: (dt: number) => {
      uSkyTime.value += dt;
    },
  };
}
