import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { createStormyNightEnvironment } from './ProceduralEnv';

export interface StreetlampBulbEntry {
  position: THREE.Vector3;
  chunkIndex: number;
}

export function detectMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const narrow = window.innerWidth <= 900 && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
  return coarse || narrow;
}

export class SceneManager {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly fog: THREE.FogExp2;
  public readonly renderTarget: THREE.WebGLRenderTarget;
  public readonly composer: EffectComposer;
  public readonly renderPass: RenderPass;
  public readonly bloomPass: UnrealBloomPass;
  public readonly skyMesh: THREE.Mesh;
  public readonly isMobileHardware: boolean;

  private readonly updateSkyFn: (dt: number) => void;
  private readonly lampPool: THREE.PointLight[] = [];
  private lampBulbs: StreetlampBulbEntry[] = [];
  private baseFogDensity = 0.0032;
  private weatherFogMultiplier = 1.0;

  constructor(container: HTMLElement) {
    this.isMobileHardware = detectMobileDevice();

    this.renderer = new THREE.WebGLRenderer({
      powerPreference: 'high-performance',
      antialias: this.isMobileHardware,
      stencil: false,
      depth: true,
    });
    const pr = this.computePixelRatio();
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // Clean, glare-free midnight exposure
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = !this.isMobileHardware;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    // Crisp midnight-indigo valley fog (#122238) at lighter 0.0032 density for clear scenic silhouettes
    this.fog = new THREE.FogExp2(0x122238, this.baseFogDensity);
    this.scene.fog = this.fog;
    this.scene.background = new THREE.Color(0x0b1526);

    // Tight 550 m far plane for locked 60 FPS forward chunk rendering (sky & valley lights project safely inside)
    this.camera = new THREE.PerspectiveCamera(
      70,
      window.innerWidth / window.innerHeight,
      0.22,
      550
    );

    const { envMap, skyMesh, updateSky } = createStormyNightEnvironment(this.renderer);
    this.scene.environment = envMap;
    this.scene.environmentIntensity = 0.55;
    this.skyMesh = skyMesh;
    this.updateSkyFn = updateSky;
    this.scene.add(this.skyMesh);

    // Clean, soft midnight mountain illumination (zero harsh glare washout)
    const hemi = new THREE.HemisphereLight(0x5276ab, 0x101c2c, 0.58);
    this.scene.add(hemi);

    const moonLight = new THREE.DirectionalLight(0x88b0e2, 0.48);
    moonLight.position.set(160, 260, 280);
    this.scene.add(moonLight);

    for (let i = 0; i < 4; i++) {
      const pl = new THREE.PointLight(0xffb45e, 0, 48, 1.7);
      pl.castShadow = false;
      pl.position.set(0, -500, 0);
      this.scene.add(pl);
      this.lampPool.push(pl);
    }

    // 4x MSAA WebGL2 RenderTarget on desktop; fast 2x MSAA + 1.25 DPR cap on mobile
    this.renderTarget = new THREE.WebGLRenderTarget(
      window.innerWidth,
      window.innerHeight,
      {
        samples: this.isMobileHardware ? 2 : 4,
        type: THREE.HalfFloatType,
      }
    );

    this.composer = new EffectComposer(this.renderer, this.renderTarget);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    // Kill blinding glare: selective bloom only on true emissives (threshold 1.05, strength 0.24, radius 0.30)
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.floor(window.innerWidth * pr), Math.floor(window.innerHeight * pr)),
      0.24,
      0.30,
      1.05
    );
    this.composer.addPass(this.bloomPass);

    const outputPass = new OutputPass();
    this.composer.addPass(outputPass);

    this.composer.setPixelRatio(pr);
    this.composer.setSize(window.innerWidth, window.innerHeight);
  }

  private computePixelRatio(): number {
    return Math.min(window.devicePixelRatio, this.isMobileHardware ? 1.25 : 1.75);
  }

  public getMaxAnisotropy(): number {
    return Math.min(this.isMobileHardware ? 4 : 8, this.renderer.capabilities.getMaxAnisotropy());
  }

  public setStreetlampBulbs(bulbs: StreetlampBulbEntry[]): void {
    this.lampBulbs = bulbs;
  }

  public setBaseFogDensity(density: number): void {
    this.baseFogDensity = density;
    this.fog.density = this.baseFogDensity * this.weatherFogMultiplier;
  }

  public setWeatherMode(heavyMistAndRain: boolean): void {
    this.weatherFogMultiplier = heavyMistAndRain ? 1.0 : 0.48;
    this.fog.density = this.baseFogDensity * this.weatherFogMultiplier;
  }

  public updateDynamicStreetlamps(
    carPos: THREE.Vector3,
    carForward: THREE.Vector3,
    minVisibleChunk = 0,
    maxVisibleChunk = 999
  ): void {
    if (this.lampBulbs.length === 0) return;

    let best0 = -1, best1 = -1, best2 = -1, best3 = -1;
    let s0 = 1e12, s1 = 1e12, s2 = 1e12, s3 = 1e12;

    for (let i = 0; i < this.lampBulbs.length; i++) {
      const entry = this.lampBulbs[i];
      if (entry.chunkIndex < minVisibleChunk || entry.chunkIndex > maxVisibleChunk) continue;

      const b = entry.position;
      const dx = b.x - carPos.x;
      const dy = b.y - carPos.y;
      const dz = b.z - carPos.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > 165 * 165) continue;

      const along = dx * carForward.x + dy * carForward.y + dz * carForward.z;
      if (along < -20) continue;

      const score = along >= 0 ? distSq * 0.55 : distSq * 1.9;

      if (score < s0) {
        s3 = s2; best3 = best2;
        s2 = s1; best2 = best1;
        s1 = s0; best1 = best0;
        s0 = score; best0 = i;
      } else if (score < s1) {
        s3 = s2; best3 = best2;
        s2 = s1; best2 = best1;
        s1 = score; best1 = i;
      } else if (score < s2) {
        s3 = s2; best3 = best2;
        s2 = score; best2 = i;
      } else if (score < s3) {
        s3 = score; best3 = i;
      }
    }

    const indices = [best0, best1, best2, best3];
    for (let k = 0; k < 4; k++) {
      const light = this.lampPool[k];
      const idx = indices[k];
      if (idx < 0) {
        light.intensity = 0;
        continue;
      }
      const bulb = this.lampBulbs[idx].position;
      light.position.copy(bulb);
      const dist = bulb.distanceTo(carPos);
      const fade = 1.0 - THREE.MathUtils.smoothstep(dist, 85, 160);
      light.intensity = 32.0 * fade;
    }
  }

  public onResize(width: number, height: number): void {
    const pr = this.computePixelRatio();
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(width, height);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(width, height);
    this.bloomPass.resolution.set(Math.floor(width * pr), Math.floor(height * pr));
  }

  public render(dt = 0.016): void {
    this.updateSkyFn(dt);
    this.skyMesh.position.copy(this.camera.position);
    this.composer.render();
  }
}
