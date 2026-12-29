import * as THREE from 'three';

/**
 * Clean Midnight-Indigo HDRI Environment Map & Scenic Sky Dome:
 *  - Balanced HDRI reflections (zero blinding glare hotspots) for wet asphalt, car clearcoat & brushed steel
 *  - Deep crisp midnight-indigo sky gradient (#0b1526 -> #182942) with subtle moonlit clouds, stars,
 *    and layered blue Himalayan mountain silhouettes visible below and along the horizon
 *  - Sky sphere radius 460 m (safely inside camera.far = 550) rendered behind everything (depthTest: false)
 */
export function createStormyNightEnvironment(renderer: THREE.WebGLRenderer): {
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

  const fbm = (x: number, y: number): number => {
    return (
      0.5 * noise(x, y) +
      0.25 * noise(x * 2.1, y * 2.1) +
      0.15 * noise(x * 4.3, y * 4.3) +
      0.1 * noise(x * 8.7, y * 8.7)
    );
  };

  for (let y = 0; y < height; y++) {
    const v = 1.0 - y / (height - 1);
    const elevation = (v - 0.5) * Math.PI;

    for (let x = 0; x < width; x++) {
      const u = x / width;
      const azimuth = u * Math.PI * 2.0;

      const nx = Math.cos(azimuth) * 2.4 + 5.0;
      const nz = Math.sin(azimuth) * 2.4 + 5.0;
      const cloud = fbm(nx + elevation * 1.4, nz - elevation * 1.2);

      let r = 0.018;
      let g = 0.032;
      let b = 0.056;

      if (elevation >= -0.05) {
        const skyT = Math.max(0, Math.min(1, (elevation + 0.05) / (Math.PI * 0.5)));

        // Crisp midnight-indigo gradient (#182942 horizon -> #0b1526 zenith)
        r = THREE.MathUtils.lerp(0.052, 0.016, Math.pow(skyT, 0.65));
        g = THREE.MathUtils.lerp(0.088, 0.030, Math.pow(skyT, 0.65));
        b = THREE.MathUtils.lerp(0.152, 0.064, Math.pow(skyT, 0.65));

        const moonDirDiff = Math.acos(
          Math.max(
            -1,
            Math.min(
              1,
              Math.cos(elevation) * Math.cos(0.48) * Math.cos(azimuth - 1.15) +
                Math.sin(elevation) * Math.sin(0.48)
            )
          )
        );
        const moonHalo = Math.exp(-moonDirDiff * 2.6) * (0.45 + 0.55 * cloud);
        const moonCore = Math.exp(-moonDirDiff * 16.0) * 2.6;

        // Soft controlled silver-blue moonlight band (no blinding white blowout)
        const upperMoonBand =
          Math.exp(-Math.pow((elevation - 0.55) / 0.22, 2.0)) *
          (0.32 + 0.42 * cloud);

        r += moonHalo * 0.26 + moonCore * 0.42 + upperMoonBand * 0.22;
        g += moonHalo * 0.36 + moonCore * 0.50 + upperMoonBand * 0.30;
        b += moonHalo * 0.52 + moonCore * 0.64 + upperMoonBand * 0.44;

        // Subtle warm valley-horizon amber glow
        const horizonStreak = Math.exp(-Math.pow((elevation - 0.03) / 0.06, 2.0));
        const streakPattern =
          0.45 + 0.55 * Math.pow(Math.max(0, Math.sin(azimuth * 3.0 + 0.5) * 0.5 + 0.5), 1.6);
        const amber = horizonStreak * streakPattern * (0.42 + 0.38 * cloud);

        r += amber * 0.72;
        g += amber * 0.42;
        b += amber * 0.14;
      } else {
        const downT = Math.min(1, -elevation / (Math.PI * 0.5));
        r = THREE.MathUtils.lerp(0.030, 0.010, downT);
        g = THREE.MathUtils.lerp(0.044, 0.016, downT);
        b = THREE.MathUtils.lerp(0.072, 0.028, downT);
      }

      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 1.0;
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

  // Sky Dome kept at 460 m radius (strictly inside camera.far = 550) with depthTest: false so it never clips
  const uSkyTime = { value: 0 };
  const skyGeo = new THREE.SphereGeometry(460, 40, 24);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    uniforms: {
      uTime: uSkyTime,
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
      varying vec3 vDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      float hash31(vec3 p) {
        p = fract(p * 0.3183099 + 0.1);
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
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
        return 0.52 * noise(p) + 0.28 * noise(p * 2.13) + 0.13 * noise(p * 4.41) + 0.07 * noise(p * 8.9);
      }

      // Smooth Himalayan mountain ridge height profile along azimuth angle
      float ridgeLine(float az, float freq, float phase) {
        float x = az * freq + phase;
        float r1 = 1.0 - abs(sin(x) * 0.65 + sin(x * 2.3 + 1.1) * 0.35);
        float r2 = 1.0 - abs(cos(x * 4.1 - 0.7));
        return r1 * 0.70 + r2 * 0.30;
      }

      void main() {
        vec3 d = normalize(vDir);
        float elev = d.y;
        float az = atan(d.z, d.x);

        // Deep crisp midnight-indigo sky gradient: #0b1526 (zenith) -> #182942 (horizon)
        vec3 zenithCol = vec3(0.011, 0.025, 0.056);   // linear approx of #0b1526
        vec3 horizonCol = vec3(0.032, 0.068, 0.132);  // linear approx of #182942
        vec3 deepValleyCol = vec3(0.014, 0.028, 0.054);

        vec3 col = mix(horizonCol, zenithCol, smoothstep(-0.02, 0.62, elev));

        if (elev > -0.04) {
          vec2 cloudUv1 = d.xz / (max(0.10, elev + 0.24)) * 1.15 + vec2(uTime * 0.0028, uTime * 0.0014);
          vec2 cloudUv2 = d.xz / (max(0.10, elev + 0.28)) * 2.35 - vec2(uTime * 0.0018, 0.0);
          float c1 = fbm(cloudUv1);
          float c2 = fbm(cloudUv2);
          float cloudDensity = smoothstep(0.42, 0.78, c1 * 0.68 + c2 * 0.32) * smoothstep(-0.02, 0.16, elev);

          // Crisp stars peeking through clear midnight-indigo sky
          vec3 starCell = floor(d * 260.0);
          float starSeed = hash31(starCell);
          if (starSeed > 0.991 && elev > 0.07) {
            vec3 cellCenter = normalize(starCell + 0.5);
            float angDist = length(d - cellCenter) * 260.0;
            float starSpot = smoothstep(0.44, 0.05, angDist);
            float twinkle = 0.72 + 0.28 * sin(uTime * (2.0 + starSeed * 5.0) + starSeed * 40.0);
            float clearSkyMask = 1.0 - smoothstep(0.24, 0.64, cloudDensity);
            vec3 starTint = mix(vec3(0.76, 0.87, 1.0), vec3(1.0, 0.92, 0.78), fract(starSeed * 37.0));
            col += starTint * starSpot * twinkle * clearSkyMask * smoothstep(0.07, 0.24, elev) * 0.62;
          }

          vec3 moonDir = normalize(vec3(0.38, 0.42, 0.82));
          float mDot = max(0.0, dot(d, moonDir));
          vec3 silverCloud = vec3(0.048, 0.084, 0.148) + vec3(0.10, 0.16, 0.25) * pow(mDot, 4.0);
          col = mix(col, silverCloud, cloudDensity * 0.52);

          col += vec3(0.10, 0.15, 0.24) * pow(mDot, 10.0) * (1.0 - cloudDensity * 0.4);
          col += vec3(0.34, 0.44, 0.60) * pow(mDot, 180.0) * (1.0 - cloudDensity * 0.6);

          // Subtle warm golden city-glow mist on distant Islamabad valley horizon
          float cityDome = exp(-pow((elev - 0.005) / 0.075, 2.0)) * max(0.0, d.x * 0.65 + d.z * 0.35 + 0.35);
          col += vec3(0.085, 0.050, 0.018) * cityDome * (0.65 + 0.35 * c1);
        }

        // 3 Layered Distant Blue Himalayan Mountain Silhouettes framing the valley horizon
        // Far pale-indigo range
        float farPeak = 0.015 + 0.068 * ridgeLine(az, 3.0, 0.4);
        float farMask = 1.0 - smoothstep(farPeak - 0.006, farPeak + 0.006, elev);
        vec3 farRidgeCol = mix(vec3(0.022, 0.048, 0.095), vec3(0.036, 0.068, 0.125), smoothstep(-0.08, farPeak, elev));
        col = mix(col, farRidgeCol, farMask * 0.88);

        // Mid layered mountain range
        float midPeak = -0.025 + 0.060 * ridgeLine(az, 4.5, 2.1);
        float midMask = 1.0 - smoothstep(midPeak - 0.006, midPeak + 0.006, elev);
        vec3 midRidgeCol = mix(vec3(0.015, 0.034, 0.068), vec3(0.026, 0.052, 0.098), smoothstep(-0.14, midPeak, elev));
        col = mix(col, midRidgeCol, midMask * 0.94);

        // Lower foreground valley foothills blending cleanly into deep valley basin
        float lowPeak = -0.075 + 0.048 * ridgeLine(az, 6.0, 4.3);
        float lowMask = 1.0 - smoothstep(lowPeak - 0.007, lowPeak + 0.007, elev);
        vec3 lowRidgeCol = mix(deepValleyCol, vec3(0.018, 0.038, 0.072), smoothstep(-0.32, lowPeak, elev));
        col = mix(col, lowRidgeCol, lowMask);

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
