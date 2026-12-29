import * as THREE from 'three';

interface SprayParticle {
  alive: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  size: number;
  opacity: number;
}

/**
 * Rear-tire wet water spray & drift tire-smoke plume particle system (1 draw call Points shader).
 * Emits fine road-mist spray when speed > 80 km/h on wet asphalt, and thicker smoke/spray plumes when lateral slip spikes.
 */
export class TireSpraySystem {
  public readonly points: THREE.Points;
  private readonly maxParticles = 260;
  private readonly pool: SprayParticle[] = [];
  private cursor = 0;
  private spawnAccum = 0;

  private readonly posAttr: THREE.BufferAttribute;
  private readonly dataAttr: THREE.BufferAttribute; // (size, alpha)

  constructor() {
    const positions = new Float32Array(this.maxParticles * 3);
    const data = new Float32Array(this.maxParticles * 2);

    for (let i = 0; i < this.maxParticles; i++) {
      this.pool.push({
        alive: false,
        age: 0,
        life: 1,
        pos: new THREE.Vector3(0, -1000, 0),
        vel: new THREE.Vector3(),
        size: 1,
        opacity: 0,
      });
      positions[i * 3 + 1] = -1000;
    }

    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(positions, 3);
    this.dataAttr = new THREE.BufferAttribute(data, 2);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.dataAttr.setUsage(THREE.DynamicDrawUsage);

    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aData', this.dataAttr);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uScale: { value: window.innerHeight * 0.55 },
      },
      vertexShader: /* glsl */ `
        attribute vec2 aData;
        uniform float uScale;
        varying float vAlpha;

        void main() {
          vAlpha = aData.y;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aData.x * (uScale / max(1.0, -mvPosition.z)), 1.0, 128.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;

        void main() {
          vec2 uv = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(uv, uv);
          if (r2 > 1.0) discard;
          float soft = pow(1.0 - r2, 1.85);
          // Cool mist-grey tinted slightly by rear taillight bounce
          vec3 col = vec3(0.42, 0.45, 0.50);
          gl_FragColor = vec4(col, soft * vAlpha);
        }
      `,
    });

    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
  }

  public onResize(height: number): void {
    const mat = this.points.material as THREE.ShaderMaterial;
    mat.uniforms.uScale.value = height * 0.55;
  }

  private emit(origin: THREE.Vector3, carVel: THREE.Vector3, slipIntensity: number, speedFactor: number): void {
    const p = this.pool[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxParticles;

    p.alive = true;
    p.age = 0;
    p.life = 0.55 + Math.random() * 0.45 + slipIntensity * 0.35;
    p.pos.copy(origin);
    p.pos.x += (Math.random() - 0.5) * 0.22;
    p.pos.y += 0.06 + Math.random() * 0.08;
    p.pos.z += (Math.random() - 0.5) * 0.22;

    // Drift behind car with upward turbulent swirl
    p.vel.set(
      carVel.x * 0.32 + (Math.random() - 0.5) * 1.9,
      0.85 + Math.random() * 1.35 + speedFactor * 0.8,
      carVel.z * 0.32 + (Math.random() - 0.5) * 1.9
    );

    p.size = 0.55 + slipIntensity * 0.65 + speedFactor * 0.35;
    p.opacity = Math.min(0.36, 0.10 * speedFactor + 0.26 * slipIntensity);
  }

  public update(
    dt: number,
    rearLeftContact: THREE.Vector3 | null,
    rearRightContact: THREE.Vector3 | null,
    carVelocity: THREE.Vector3,
    speedKmh: number,
    rearSlip: number,
    isWet: boolean
  ): void {
    const speedFactor = isWet && speedKmh > 80 ? Math.min(1, (speedKmh - 80) / 110) : 0;
    const slipFactor = rearSlip > 0.26 ? Math.min(1, (rearSlip - 0.26) / 0.65) : 0;
    const activity = Math.max(speedFactor, slipFactor);

    if (activity > 0.02) {
      const rate = 26 + activity * 64; // particles/sec across rear tires
      this.spawnAccum += dt * rate;
      while (this.spawnAccum >= 1) {
        this.spawnAccum -= 1;
        if (rearLeftContact) this.emit(rearLeftContact, carVelocity, slipFactor, speedFactor);
        if (rearRightContact) this.emit(rearRightContact, carVelocity, slipFactor, speedFactor);
      }
    }

    const posArr = this.posAttr.array as Float32Array;
    const dataArr = this.dataAttr.array as Float32Array;

    for (let i = 0; i < this.maxParticles; i++) {
      const p = this.pool[i];
      if (!p.alive) continue;

      p.age += dt;
      if (p.age >= p.life) {
        p.alive = false;
        posArr[i * 3 + 1] = -1000;
        dataArr[i * 2 + 1] = 0;
        continue;
      }

      const t = p.age / p.life;
      p.pos.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(Math.max(0, 1 - dt * 1.9));
      p.vel.y += dt * 0.45;

      const grow = p.size * (1.0 + t * 2.4);
      const fade = Math.sin(Math.min(1, t * 4.5) * Math.PI * 0.5) * Math.pow(1.0 - t, 1.35);

      posArr[i * 3] = p.pos.x;
      posArr[i * 3 + 1] = p.pos.y;
      posArr[i * 3 + 2] = p.pos.z;

      dataArr[i * 2] = grow;
      dataArr[i * 2 + 1] = p.opacity * fade;
    }

    this.posAttr.needsUpdate = true;
    this.dataAttr.needsUpdate = true;
  }
}
