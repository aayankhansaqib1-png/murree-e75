import * as THREE from 'three';

/**
 * GPU-driven continuous rain streaks wrapped around the active camera in a 1-draw-call LineSegments pass.
 * Zero per-frame CPU vertex updates.
 */
export class RainSystem {
  public readonly mesh: THREE.LineSegments;
  private readonly uniforms: {
    uTime: { value: number };
    uCamPos: { value: THREE.Vector3 };
    uWind: { value: THREE.Vector3 };
    uOpacity: { value: number };
  };

  constructor(count = 1500) {
    const positions = new Float32Array(count * 2 * 3);
    const ends = new Float32Array(count * 2);
    const seeds = new Float32Array(count * 2);

    for (let i = 0; i < count; i++) {
      const rx = (Math.random() - 0.5) * 44;
      const ry = Math.random() * 24;
      const rz = (Math.random() - 0.5) * 44;
      const seed = Math.random();

      const i6 = i * 6;
      positions[i6] = rx;
      positions[i6 + 1] = ry;
      positions[i6 + 2] = rz;

      positions[i6 + 3] = rx;
      positions[i6 + 4] = ry;
      positions[i6 + 5] = rz;

      ends[i * 2] = 0.0;
      ends[i * 2 + 1] = 1.0;

      seeds[i * 2] = seed;
      seeds[i * 2 + 1] = seed;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aEnd', new THREE.BufferAttribute(ends, 1));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

    this.uniforms = {
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
      uWind: { value: new THREE.Vector3(1.6, -24.0, 2.2) },
      uOpacity: { value: 0.24 },
    };

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute float aEnd;
        attribute float aSeed;
        uniform float uTime;
        uniform vec3 uCamPos;
        uniform vec3 uWind;
        varying float vAlpha;

        void main() {
          vec3 boxSize = vec3(44.0, 24.0, 44.0);
          float speed = 0.88 + aSeed * 0.35;
          vec3 offset = position + uWind * (uTime * speed);

          // Wrap seamlessly around camera position
          vec3 rel = mod(offset - uCamPos + boxSize * 0.5, boxSize) - boxSize * 0.5;
          vec3 worldPos = uCamPos + rel;

          // Stretch streak tail along relative rainfall vector
          worldPos -= normalize(uWind) * (aEnd * (0.48 + aSeed * 0.28));

          float dist = length(rel.xz);
          vAlpha = (1.0 - smoothstep(14.0, 22.0, dist)) * smoothstep(1.2, 3.2, dist) * (0.45 + 0.55 * aEnd);

          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying float vAlpha;

        void main() {
          gl_FragColor = vec4(0.68, 0.78, 0.90, vAlpha * uOpacity);
        }
      `,
    });

    this.mesh = new THREE.LineSegments(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
  }

  public setEnabled(enabled: boolean): void {
    this.mesh.visible = enabled;
  }

  public update(dt: number, cameraPos: THREE.Vector3, carVelocity: THREE.Vector3): void {
    if (!this.mesh.visible) return;
    this.uniforms.uTime.value += dt;
    this.uniforms.uCamPos.value.copy(cameraPos);
    // Tilt streaks subtly against vehicle motion for high-speed rain rush
    this.uniforms.uWind.value.set(
      1.6 - carVelocity.x * 0.28,
      -25.0,
      2.2 - carVelocity.z * 0.28
    );
  }
}
