import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { createGoldenHourEnvironment, GOLDEN_SUN_DIR } from './ProceduralEnv';
import { createRadialMotionBlurPass, RadialMotionBlurHandle } from './RadialMotionBlurPass';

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

/**
 * Crisp Native-MSAA Direct Renderer & Optional Post-FX Pipeline (Locked 60 FPS Desktop & Mobile):
 *  - Renders directly via `renderer.render(scene, camera)` by default with native WebGL MSAA (`antialias: true`),
 *    `ACESFilmicToneMapping` (`exposure: 1.08`), and crisp pixel ratio (`1.5x` desktop / `1.25x` mobile)
 *  - ZERO live rearview mirror render targets or secondary camera render passes!
 *  - Desktop: ONE tight car-tracking 1024x1024 sun shadow (`+-12 m`, `near: 1`, `far: 55`);
 *    Mobile: shadow maps disabled in favor of a zero-cost grounded contact-shadow plane under the R34
 *  - Tightened `camera.far` (`700 m` desktop / `450 m` mobile) blending smoothly into warm golden-hour FogExp2
 */
export class SceneManager {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly fog: THREE.FogExp2;
  public readonly skyMesh: THREE.Mesh;
  public readonly sunLight: THREE.DirectionalLight;
  public readonly isMobileHardware: boolean;

  // Optional lazy-friendly post-FX (both OFF by default so native MSAA direct render runs at 60 FPS!)
  private readonly renderTarget: THREE.WebGLRenderTarget;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly motionBlur: RadialMotionBlurHandle;

  private bloomEnabled = false;
  private motionBlurEnabled = false;
  private renderScaleCap: number;

  private readonly updateSkyFn: (dt: number) => void;
  private baseFogDensity = 0.0014;
  private hazeMultiplier = 1.0;

  constructor(container: HTMLElement) {
    this.isMobileHardware = detectMobileDevice();
    this.renderScaleCap = this.isMobileHardware ? 1.25 : 1.5;

    this.renderer = new THREE.WebGLRenderer({
      powerPreference: 'high-performance',
      antialias: true,
      stencil: false,
      depth: true,
    });
    const pr = this.computePixelRatio();
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    // Desktop: clean tight real-time car shadow; Mobile: disabled (grounded contact-shadow plane used instead)
    this.renderer.shadowMap.enabled = !this.isMobileHardware;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(0x9e7b8f, this.baseFogDensity);
    this.scene.fog = this.fog;
    this.scene.background = new THREE.Color(0x9e7b8f);

    this.camera = new THREE.PerspectiveCamera(
      68,
      window.innerWidth / window.innerHeight,
      0.05,
      this.isMobileHardware ? 450 : 700
    );

    // One-time PMREM environment map generated at startup from our procedural sunset sky dome
    const { envMap, skyMesh, updateSky } = createGoldenHourEnvironment(this.renderer);
    this.scene.environment = envMap;
    this.scene.environmentIntensity = 0.78;
    this.skyMesh = skyMesh;
    this.skyMesh.castShadow = false;
    this.skyMesh.receiveShadow = false;
    this.updateSkyFn = updateSky;
    this.scene.add(this.skyMesh);

    const hemi = new THREE.HemisphereLight(0x9ba8d8, 0x4a3b47, 0.95);
    this.scene.add(hemi);

    // ONE warm low-angle sunset DirectionalLight with tight +-12 m shadow frustum (desktop only)
    this.sunLight = new THREE.DirectionalLight(0xffd2a6, 2.4);
    this.sunLight.position.copy(GOLDEN_SUN_DIR).multiplyScalar(28);
    this.sunLight.castShadow = !this.isMobileHardware;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 55;
    const shadowHalf = 12;
    this.sunLight.shadow.camera.left = -shadowHalf;
    this.sunLight.shadow.camera.right = shadowHalf;
    this.sunLight.shadow.camera.top = shadowHalf;
    this.sunLight.shadow.camera.bottom = -shadowHalf;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Optional EffectComposer (bypassed completely by default until user enables Bloom or Motion Blur in T settings)
    this.renderTarget = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(window.innerWidth * pr)),
      Math.max(1, Math.floor(window.innerHeight * pr)),
      {
        samples: this.isMobileHardware ? 0 : 2,
        type: THREE.HalfFloatType,
      }
    );

    this.composer = new EffectComposer(this.renderer, this.renderTarget);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(
        Math.max(1, Math.floor(window.innerWidth * pr * 0.5)),
        Math.max(1, Math.floor(window.innerHeight * pr * 0.5))
      ),
      0.18,
      0.25,
      1.15
    );
    this.bloomPass.enabled = false;
    this.composer.addPass(this.bloomPass);

    this.motionBlur = createRadialMotionBlurPass();
    this.motionBlur.setEnabled(false);
    this.composer.addPass(this.motionBlur.pass);
    this.composer.addPass(new OutputPass());

    this.composer.setPixelRatio(pr);
    this.composer.setSize(window.innerWidth, window.innerHeight);
  }

  private computePixelRatio(): number {
    return Math.min(window.devicePixelRatio, this.renderScaleCap);
  }

  public getMaxAnisotropy(): number {
    return Math.min(this.isMobileHardware ? 4 : 8, this.renderer.capabilities.getMaxAnisotropy());
  }

  public setRenderScale(scale: number): void {
    const clamped = THREE.MathUtils.clamp(scale, 0.75, 1.5);
    if (Math.abs(this.renderScaleCap - clamped) < 0.01) return;
    this.renderScaleCap = clamped;
    this.onResize(window.innerWidth, window.innerHeight);
  }

  public setBloomEnabled(enabled: boolean): void {
    this.bloomEnabled = enabled;
    this.bloomPass.enabled = enabled;
  }

  public setMotionBlurEnabled(enabled: boolean): void {
    this.motionBlurEnabled = enabled;
    this.motionBlur.setEnabled(enabled);
  }

  public setBaseFogDensity(density: number): void {
    this.baseFogDensity = density;
    this.fog.density = this.baseFogDensity * this.hazeMultiplier;
  }

  public setWeatherMode(goldenHaze: boolean): void {
    this.hazeMultiplier = goldenHaze ? 1.0 : 0.62;
    this.fog.density = this.baseFogDensity * this.hazeMultiplier;
  }

  public updateMotionBlur(speedKmh: number, isCockpit: boolean): void {
    if (!this.motionBlurEnabled) return;
    this.motionBlur.update(speedKmh, isCockpit);
  }

  /** Locks tight +-12 m, near: 1, far: 55 desktop sun shadow frustum strictly around the R34 */
  public updateSunShadowTarget(carPos: THREE.Vector3): void {
    if (this.isMobileHardware) return;
    this.sunLight.target.position.copy(carPos);
    this.sunLight.position
      .copy(carPos)
      .addScaledVector(GOLDEN_SUN_DIR, 28);
  }

  public onResize(width: number, height: number): void {
    const pr = this.computePixelRatio();
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(width, height);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(width, height);
    this.bloomPass.resolution.set(
      Math.max(1, Math.floor(width * pr * 0.5)),
      Math.max(1, Math.floor(height * pr * 0.5))
    );
  }

  public render(dt = 0.016): void {
    this.updateSkyFn(dt);
    this.skyMesh.position.copy(this.camera.position);

    // Direct native MSAA rendering by default (bypasses EffectComposer completely for razor-sharp edges & 60 FPS!)
    if (!this.bloomEnabled && (!this.motionBlurEnabled || !this.motionBlur.isActive())) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }
  }
}
