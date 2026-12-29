import './style.css';
import * as THREE from 'three';
import { SceneManager } from './graphics/SceneManager';
import { RainSystem } from './graphics/RainSystem';
import { TireSpraySystem } from './graphics/TireSpraySystem';
import { CameraRig } from './graphics/CameraRig';
import { loadE75World } from './world/WorldLoader';
import { VehiclePhysics } from './physics/VehiclePhysics';
import { CarAudio } from './audio/CarAudio';
import { HudController } from './ui/HudController';
import { InputManager } from './input/InputManager';
import { PhysicsTuningParams, SpawnDirection } from './types';

const DEFAULT_TUNING: PhysicsTuningParams = {
  suspensionStiffness: 56,
  dampingCompression: 6.4,
  dampingRelaxation: 7.0,
  frontGrip: 3.15,
  rearGrip: 3.00,
  brakeBias: 0.65,
  enginePower: 1.0,
  fogDensity: 0.0032,
};

async function bootstrap(): Promise<void> {
  const appEl = document.getElementById('app')!;
  const sceneManager = new SceneManager(appEl);
  const rainSystem = new RainSystem(sceneManager.isMobileHardware ? 800 : 1400);
  const tireSpray = new TireSpraySystem();
  const cameraRig = new CameraRig();
  const carAudio = new CarAudio();

  sceneManager.scene.add(rainSystem.mesh);
  sceneManager.scene.add(tireSpray.points);

  let physics: VehiclePhysics | null = null;
  let input: InputManager | null = null;
  let spawnDirection: SpawnDirection = 'uphill';
  let heavyRainAndFog = true;
  let worldData: Awaited<ReturnType<typeof loadE75World>> | null = null;

  const getActiveStartSpawn = () => {
    if (!worldData) {
      return { position: [0, 0.2, 0] as [number, number, number], yaw: 0, pitch: 0 };
    }
    return spawnDirection === 'uphill'
      ? worldData.placements.uphillSpawn
      : worldData.placements.downhillSpawn;
  };

  const hud = new HudController(appEl, DEFAULT_TUNING, {
    onToggleSpawn: () => {
      carAudio.init();
      spawnDirection = spawnDirection === 'uphill' ? 'downhill' : 'uphill';
      if (physics) {
        physics.resetToSpawn(getActiveStartSpawn(), true);
        cameraRig.resetSnap();
        worldData?.chunkStreamer.forceFullRescan();
      }
      return spawnDirection;
    },
    onRecoverInPlace: () => {
      carAudio.init();
      if (physics) {
        physics.recoverInPlace(spawnDirection, 0.06, true);
        worldData?.chunkStreamer.forceFullRescan();
      }
    },
    onFullRestart: () => {
      carAudio.init();
      if (physics) {
        physics.resetToSpawn(getActiveStartSpawn(), true);
        cameraRig.resetSnap();
        worldData?.chunkStreamer.forceFullRescan();
      }
    },
    onCycleCamera: () => {
      carAudio.init();
      cameraRig.cycleMode();
      return cameraRig.getModeLabel();
    },
    onToggleWeather: () => {
      carAudio.init();
      heavyRainAndFog = !heavyRainAndFog;
      rainSystem.setEnabled(heavyRainAndFog);
      sceneManager.setWeatherMode(heavyRainAndFog);
      if (worldData) {
        worldData.wetAsphaltUniforms.uWetness.value = heavyRainAndFog ? 1.0 : 0.45;
        worldData.mountainUniforms.uHazeDensity.value = heavyRainAndFog ? 1.0 : 0.55;
        for (const cone of worldData.heroCar.mistCones) {
          const mat = cone.material as THREE.ShaderMaterial;
          mat.uniforms.uIntensity.value = heavyRainAndFog ? 0.085 : 0.038;
        }
      }
      return heavyRainAndFog;
    },
    onToggleMute: () => {
      carAudio.init();
      return carAudio.toggleMute();
    },
    onTuningChange: (params) => {
      sceneManager.setBaseFogDensity(params.fogDensity);
      if (worldData) {
        worldData.mountainUniforms.uHazeDensity.value = params.fogDensity / 0.0032;
      }
      physics?.applyTuning(params);
    },
    onVirtualControl: (control, active) => {
      input?.setVirtualInput(control, active);
    },
    onVirtualThrottle: (value) => {
      input?.setVirtualThrottle(value);
    },
  });

  const maxAniso = sceneManager.getMaxAnisotropy();
  worldData = await loadE75World(sceneManager.scene, maxAniso, (label, pct) => {
    hud.setLoadingProgress(label, pct);
  });

  sceneManager.setStreetlampBulbs(worldData.streetlampBulbs);

  hud.setLoadingProgress('Initializing 13B-REW FD3S physics & collision groups...', 97);
  const splinePoints: [number, number, number][] =
    worldData.placements.splinePoints && worldData.placements.splinePoints.length > 0
      ? worldData.placements.splinePoints
      : worldData.placements.splineSamples.map((s) => [s[0], s[1], s[2]]);

  physics = await VehiclePhysics.create(
    worldData.roadCollider,
    splinePoints,
    worldData.startingBay.collider,
    worldData.heroCar,
    worldData.placements.splineSamples,
    worldData.placements.uphillSpawn,
    DEFAULT_TUNING
  );

  input = new InputManager({
    onAnyInteraction: () => carAudio.init(),
    onShiftUp: () => physics?.shiftUp(),
    onShiftDown: () => physics?.shiftDown(),
    onRecoverInPlace: () => {
      physics?.recoverInPlace(spawnDirection, 0.06, true);
      worldData?.chunkStreamer.forceFullRescan();
    },
    onFullRestart: () => {
      physics?.resetToSpawn(getActiveStartSpawn(), true);
      cameraRig.resetSnap();
      worldData?.chunkStreamer.forceFullRescan();
    },
    onToggleSpawn: () => hud.handleSpawnToggle(),
    onCycleCamera: () => hud.handleCameraCycle(),
    onToggleTuning: () => hud.toggleTuningDrawer(),
    onToggleWeather: () => hud.handleWeatherToggle(),
    onToggleMute: () => hud.handleMuteToggle(),
  });

  window.addEventListener('resize', () => {
    sceneManager.onResize(window.innerWidth, window.innerHeight);
    tireSpray.onResize(window.innerHeight);
    worldData?.valleyVista.onResize(window.innerHeight, sceneManager.renderer.getPixelRatio());
  });

  hud.setLoadingProgress('Ready on E-75 Charra Pani Climb', 100);
  requestAnimationFrame(() => hud.hideLoading());

  const carForward = new THREE.Vector3();
  let lastTime = performance.now();

  const animate = (now: number): void => {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, Math.max(0.0005, (now - lastTime) * 0.001));
    lastTime = now;

    if (!physics || !worldData || !input) return;

    const telemetry = physics.update(
      dt,
      {
        forward: input.isForwardPressed(),
        throttle: input.getThrottle(),
        backward: input.isBackwardPressed(),
        left: input.isLeftPressed(),
        right: input.isRightPressed(),
        handbrake: input.isHandbrakePressed(),
      },
      spawnDirection
    );

    // Out-of-bounds safety recovers cleanly onto nearest road station in place
    if (worldData.heroCar.chassisRoot.position.y < -95) {
      physics.recoverInPlace(spawnDirection, 0.3, true);
      worldData.chunkStreamer.forceFullRescan();
    }

    const carPos = worldData.heroCar.chassisRoot.position;
    carForward.set(0, 0, 1).applyQuaternion(worldData.heroCar.chassisRoot.quaternion);

    // Forward-only 250 m chunk culling (visible ONLY 1 chunk behind .. 3 chunks ahead!)
    const chunkWindow = worldData.chunkStreamer.update(carPos, carForward, spawnDirection);

    const carVel = physics.getVelocity();
    worldData.wetAsphaltUniforms.uTime.value += dt;
    worldData.foliageShaders.uTime.value += dt;
    worldData.valleyVista.update(dt);
    worldData.startingBay.update(dt);

    cameraRig.update(
      dt,
      sceneManager.camera,
      worldData.heroCar.chassisRoot,
      carVel,
      telemetry
    );

    const isCockpit = cameraRig.getMode() === 'cockpit';
    const glassObj = worldData.heroCar.chassisRoot.getObjectByName('Car_Glass');
    if (glassObj) {
      glassObj.visible = !isCockpit;
    }

    // Only activate streetlamp point lights inside the active forward chunk window
    sceneManager.updateDynamicStreetlamps(
      carPos,
      carForward,
      chunkWindow.minVisibleChunk,
      chunkWindow.maxVisibleChunk
    );

    rainSystem.update(dt, sceneManager.camera.position, carVel);
    const contacts = physics.getRearContactPoints();
    tireSpray.update(
      dt,
      contacts.left,
      contacts.right,
      carVel,
      telemetry.speedKmh,
      telemetry.rearSlip,
      heavyRainAndFog
    );

    carAudio.update(dt, telemetry, heavyRainAndFog);
    hud.updateTelemetry(telemetry);

    sceneManager.render(dt);
  };

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error('E-75 Fatal Bootstrap Error:', err);
  const statusEl = document.getElementById('e75-loading-status');
  if (statusEl) {
    statusEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
});
