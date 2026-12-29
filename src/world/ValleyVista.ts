import * as THREE from 'three';

/**
 * Downhill Himalayan Valley Vista Atmosphere:
 *  - 2,150+ distant warm golden/amber hillside village & Islamabad/Barakahu city lights (THREE.Points)
 *    with soft circular atmospheric glow and crisp nocturnal twinkle.
 *  - Projects lights beyond 360 m along their exact view ray onto a 485 m depth shell so they stay
 *    100% visible with true perspective angles even with camera.far = 550!
 */
export class ValleyVista {
  public readonly group = new THREE.Group();
  private readonly uTime = { value: 0 };

  constructor(villageLights: [number, number, number, number][]) {
    this.group.name = 'E75_ValleyVistaAtmosphere';

    if (villageLights && villageLights.length > 0) {
      this.buildVillageLights(villageLights);
    }
    this.buildValleyMistLayers();
  }

  private buildVillageLights(lights: [number, number, number, number][]): void {
    const count = lights.length;
    const positions = new Float32Array(count * 3);
    const attribs = new Float32Array(count * 3); // (intensity, colorTemp, phaseSeed)

    for (let i = 0; i < count; i++) {
      const [x, y, z, intensity] = lights[i];
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;

      attribs[i * 3] = intensity;
      attribs[i * 3 + 1] = Math.random();
      attribs[i * 3 + 2] = Math.random() * Math.PI * 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aLightData', new THREE.BufferAttribute(attribs, 3));

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      fog: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: this.uTime,
        uPixelScale: { value: window.innerHeight * Math.min(window.devicePixelRatio, 1.5) },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aLightData;
        uniform float uTime;
        uniform float uPixelScale;

        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          float rawDist = length(mvPos.xyz);
          float dist = max(60.0, rawDist);

          // Subtle nocturnal atmospheric twinkle
          float twinkle = 0.80 + 0.20 * sin(uTime * (1.8 + aLightData.y * 2.5) + aLightData.z * 7.0);

          // Warm golden / sodium-amber distant hillside village light clusters
          vec3 deepAmber = vec3(1.00, 0.58, 0.16);
          vec3 warmGold = vec3(1.00, 0.80, 0.40);
          vec3 warmWhite = vec3(0.96, 0.94, 0.86);
          vec3 c = mix(deepAmber, warmGold, smoothstep(0.0, 0.78, aLightData.y));
          c = mix(c, warmWhite, smoothstep(0.88, 1.0, aLightData.y) * 0.55);
          vColor = c * (1.35 * aLightData.x);

          // Clear visibility across valley from 160 m out to 4.8 km
          float distFade = (1.0 - smoothstep(2800.0, 4900.0, dist)) * smoothstep(130.0, 260.0, dist);
          vAlpha = distFade * twinkle;

          float worldRadius = (7.2 + aLightData.x * 6.8);
          gl_PointSize = clamp(worldRadius * (uPixelScale * 0.42 / dist), 2.4, 18.0);

          // Keep exact screen perspective while clamping depth inside camera.far = 550
          vec3 clampedMv = mvPos.xyz;
          if (rawDist > 480.0) {
            clampedMv = (mvPos.xyz / rawDist) * 480.0;
          }
          gl_Position = projectionMatrix * vec4(clampedMv, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vec2 uv = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(uv, uv);
          if (r2 > 1.0) discard;

          float halo = exp(-r2 * 3.8) * 0.52;
          float core = exp(-r2 * 16.0) * 0.95;
          float strength = (halo + core) * vAlpha;

          gl_FragColor = vec4(vColor * strength, strength);
        }
      `,
    });

    const pts = new THREE.Points(geo, mat);
    pts.name = 'E75_HillsideVillageLights';
    pts.frustumCulled = false;
    pts.renderOrder = 2;
    this.group.add(pts);
  }

  private buildValleyMistLayers(): void {
    // Soft translucent low-valley mist sheet kept light so village lights & blue ridges stay clear
    const geo = new THREE.PlaneGeometry(4800, 4800, 1, 1);
    geo.rotateX(-Math.PI * 0.5);
    geo.translate(-650, -145, 1250);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: this.uTime,
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        varying vec2 vLocalUv;
        void main() {
          vLocalUv = uv;
          vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vWorldPos;
        varying vec2 vLocalUv;

        float cHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float cNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(cHash(i), cHash(i + vec2(1.0, 0.0)), u.x),
            mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float cFbm(vec2 p) {
          float v = 0.0;
          float a = 0.52;
          for (int i = 0; i < 3; i++) {
            v += a * cNoise(p);
            p = p * 2.05 + vec2(7.3, -4.1);
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec2 drift = vec2(uTime * 0.0025, uTime * 0.0016);
          float cloud = smoothstep(0.42, 0.78, cFbm(vWorldPos.xz * 0.0008 + drift));
          vec2 centered = vLocalUv * 2.0 - 1.0;
          float edgeFade = 1.0 - smoothstep(0.40, 0.95, length(centered));

          vec3 indigoMist = vec3(0.052, 0.092, 0.162);
          float alpha = cloud * edgeFade * 0.22;
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(indigoMist, alpha);
        }
      `,
    });

    const plane = new THREE.Mesh(geo, mat);
    plane.renderOrder = 3;
    this.group.add(plane);
  }

  public onResize(height: number, pixelRatio: number): void {
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Points) {
        const mat = obj.material as THREE.ShaderMaterial;
        mat.uniforms.uPixelScale.value = height * pixelRatio;
      }
    });
  }

  public update(dt: number): void {
    this.uTime.value += dt;
  }
}
