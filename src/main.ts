import './style.css';
import * as THREE from 'three';
import { SceneManager } from './graphics/SceneManager';
import { TireSpraySystem } from './graphics/TireSpraySystem';
import { CameraRig } from './graphics/CameraRig';
import { loadE75World } from './world/WorldLoader';
import { VehiclePhysics } from './physics/VehiclePhysics';
import { CarAudio } from './audio/CarAudio';
import { HudController } from './ui/HudController';
import { registerServiceWorker } from './ui/MobilePwa';
import { InputManager, QaControlOverrides } from './input/InputManager';
import { CameraMode, PhysicsTuningParams, SpawnDirection, VehicleTelemetry } from './types';

interface E75QaHook {
  readonly speedKmh: number;
  readonly rpm: number;
  readonly gear: number;
  readonly pos: [number, number, number];
  readonly rotEuler: [number, number, number];
  readonly wheelSpins: [number, number, number, number];
  readonly steerAngle: number;
  readonly fps: number;
  readonly cameraMode: CameraMode;
  setCamera: (mode: CameraMode) => CameraMode;
  setControls: (controls: QaControlOverrides | null) => void;
}

declare global {
  interface Window {
    __E75_QA__?: E75QaHook;
  }
}

const MAX_STEER_LOW_RAD = (34 * Math.PI) / 180;

async function bootstrap(): Promise<void> {
  registerServiceWorker();

  const appEl = document.getElementById('app')!;
  const sceneManager = new SceneManager(appEl);
  const tireSpray = new TireSpraySystem();
  const cameraRig = new CameraRig();
  const carAudio = new CarAudio();

  const defaultTuning: PhysicsTuningParams = {
    suspensionStiffness: 70,
    dampingCompression: 8.4,
    dampingRelaxation: 9.2,
    frontGrip: 3.35,
    rearGrip: 3.20,
    brakeBias: 0.65,
    enginePower: 1.0,
    fogDensity: 0.0014,
    motionBlurEnabled: false, // Direct native MSAA by default for max sharpness & locked 60 FPS!
    bloomEnabled: false,
    renderScale: sceneManager.isMobileHardware ? 1.25 : 1.5,
  };

  sceneManager.scene.add(tireSpray.points);

  let physics: VehiclePhysics | null = null;
  let input: InputManager | null = null;
  let spawnDirection: SpawnDirection = 'uphill';
  let goldenHaze = true;
  let worldData: Awaited<ReturnType<typeof loadE75World>> | null = null;
  let latestTelemetry: VehicleTelemetry | null = null;
  let smoothedFps = 60;

  // Run Timer & Finish Gantry trigger state
  let runState: 'ready' | 'running' | 'finished' = 'ready';
  let runElapsedSec = 0;
  let runTopSpeedKmh = 0;

  const resetRunTimer = (): void => {
    runState = 'ready';
    runElapsedSec = 0;
    runTopSpeedKmh = 0;
    hud.hideFinishBanner();
    hud.updateRunTimer(0, 'ready');
  };

  const getActiveStartSpawn = () => {
    if (!worldData) {
      return { position: [0, 0.2, 0] as [number, number, number], yaw: 0, pitch: 0 };
    }
    return spawnDirection === 'uphill'
      ? worldData.placements.uphillSpawn
      : worldData.placements.downhillSpawn;
  };

  let lastCockpitFlag: boolean | null = null;
  const syncCockpitMode = (isCockpit: boolean): void => {
    if (lastCockpitFlag === isCockpit || !worldData) return;
    lastCockpitFlag = isCockpit;

    worldData.heroCar.interior.setCockpitMode(isCockpit);
    hud.setCockpitMode(isCockpit);
  };

  const hud = new HudController(appEl, defaultTuning, {
    onToggleSpawn: () => {
      carAudio.init();
      spawnDirection = spawnDirection === 'uphill' ? 'downhill' : 'uphill';
      if (physics) {
        physics.resetToSpawn(getActiveStartSpawn(), true);
        cameraRig.resetSnap();
        worldData?.chunkStreamer.forceFullRescan();
      }
      resetRunTimer();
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
      resetRunTimer();
    },
    onCycleCamera: () => {
      carAudio.init();
      cameraRig.cycleMode();
      syncCockpitMode(cameraRig.getMode() === 'cockpit');
      return cameraRig.getModeLabel();
    },
    onToggleWeather: () => {
      carAudio.init();
      goldenHaze = !goldenHaze;
      sceneManager.setWeatherMode(goldenHaze);
      if (worldData) {
        worldData.mountainUniforms.uHazeDensity.value = goldenHaze ? 1.0 : 0.62;
      }
      return goldenHaze;
    },
    onToggleWipers: () => false,
    onToggleMute: () => {
      carAudio.init();
      return carAudio.toggleMute();
    },
    onTuningChange: (params) => {
      sceneManager.setBaseFogDensity(params.fogDensity);
      sceneManager.setMotionBlurEnabled(params.motionBlurEnabled);
      sceneManager.setBloomEnabled(params.bloomEnabled);
      sceneManager.setRenderScale(params.renderScale);
      if (worldData) {
        worldData.mountainUniforms.uHazeDensity.value = params.fogDensity / 0.0014;
      }
      physics?.applyTuning(params);
    },
    onVirtualControl: (control, active) => {
      input?.setVirtualInput(control, active);
    },
    onVirtualThrottle: (value) => {
      input?.setVirtualThrottle(value);
    },
    onDriveStart: () => {
      carAudio.init();
    },
    onFinishFreeRoam: () => {
      carAudio.init();
    },
    onFinishRestart: () => {
      carAudio.init();
      spawnDirection = 'uphill';
      if (physics) {
        physics.resetToSpawn(getActiveStartSpawn(), true);
        cameraRig.resetSnap();
        worldData?.chunkStreamer.forceFullRescan();
      }
      resetRunTimer();
    },
  });

  const maxAniso = sceneManager.getMaxAnisotropy();
  worldData = await loadE75World(
    sceneManager.scene,
    maxAniso,
    sceneManager.isMobileHardware,
    (label, pct) => {
      hud.setLoadingProgress(label, pct);
    }
  );

  cameraRig.setSteeringWheelLocal(worldData.heroCar.interior.wheelLocal);

  hud.setLoadingProgress('Initializing Skyline GT-R R34 V-Spec II physics...', 97);
  const splinePoints: [number, number, number][] =
    worldData.placements.splinePoints && worldData.placements.splinePoints.length > 0
      ? worldData.placements.splinePoints
      : worldData.placements.splineSamples.map((s) => [s[0], s[1], s[2]]);

  physics = await VehiclePhysics.create(
    worldData.roadCollider,
    splinePoints,
    worldData.startingBay.collider,
    worldData.landmarkPhysics,
    worldData.heroCar,
    worldData.placements.splineSamples,
    worldData.placements.uphillSpawn,
    defaultTuning
  );

  syncCockpitMode(cameraRig.getMode() === 'cockpit');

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
      resetRunTimer();
    },
    onToggleSpawn: () => hud.handleSpawnToggle(),
    onCycleCamera: () => hud.handleCameraCycle(),
    onToggleTuning: () => hud.toggleTuningDrawer(),
    onToggleWeather: () => hud.handleWeatherToggle(),
    onToggleWipers: () => {},
    onToggleMute: () => hud.handleMuteToggle(),
    onToggleProfiler: () => {
      hud.toggleProfiler();
    },
  });

  const qaEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  window.__E75_QA__ = {
    get speedKmh() {
      return latestTelemetry ? latestTelemetry.speedKmh : 0;
    },
    get rpm() {
      return latestTelemetry ? latestTelemetry.rpm : 0;
    },
    get gear() {
      return latestTelemetry ? latestTelemetry.gear : 1;
    },
    get pos(): [number, number, number] {
      const p = worldData?.heroCar.chassisRoot.position;
      return p ? [p.x, p.y, p.z] : [0, 0, 0];
    },
    get rotEuler(): [number, number, number] {
      const q = worldData?.heroCar.chassisRoot.quaternion;
      if (!q) return [0, 0, 0];
      qaEuler.setFromQuaternion(q, 'YXZ');
      return [qaEuler.x, qaEuler.y, qaEuler.z];
    },
    get wheelSpins(): [number, number, number, number] {
      return physics ? physics.getWheelSpinAngles() : [0, 0, 0, 0];
    },
    get steerAngle() {
      return latestTelemetry ? latestTelemetry.steeringAngle : 0;
    },
    get fps() {
      return Math.round(smoothedFps * 10) / 10;
    },
    get cameraMode(): CameraMode {
      return cameraRig.getMode();
    },
    setCamera: (mode: CameraMode) => {
      const active = cameraRig.setMode(mode);
      syncCockpitMode(active === 'cockpit');
      return active;
    },
    setControls: (controls: QaControlOverrides | null) => {
      input?.setQaControls(controls);
    },
  };

  let orientationSettleTimer: number | null = null;
  const syncViewportSize = (): void => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    sceneManager.onResize(w, h);
    tireSpray.onResize(h);
    worldData?.valleyVista.onResize(h, sceneManager.renderer.getPixelRatio());
  };

  const scheduleViewportSettle = (): void => {
    syncViewportSize();
    if (orientationSettleTimer !== null) {
      window.clearTimeout(orientationSettleTimer);
    }
    orientationSettleTimer = window.setTimeout(() => {
      orientationSettleTimer = null;
      syncViewportSize();
    }, 150);
  };

  window.addEventListener('resize', scheduleViewportSettle);
  window.addEventListener('orientationchange', scheduleViewportSettle);
  document.addEventListener('fullscreenchange', scheduleViewportSettle);
  document.addEventListener('webkitfullscreenchange', scheduleViewportSettle);

  hud.setLoadingProgress('Ready on E-75 Golden-Hour Climb', 100);
  if (sceneManager.isMobileHardware) {
    hud.showMobileStartPrompt();
  } else {
    requestAnimationFrame(() => hud.hideLoading());
  }

  // Pre-allocated scratch objects for zero-GC 60 FPS render loop
  const carForward = new THREE.Vector3();
  const physicsInput = {
    forward: false,
    throttle: 0,
    backward: false,
    left: false,
    right: false,
    steerInput: 0,
    handbrake: false,
  };
  let lastTime = performance.now();
  let profilerAccumTime = 0;
  let smoothedFrameMs = 16.6;
  let smoothedPhysMs = 0.5;

  const animate = (now: number): void => {
    requestAnimationFrame(animate);
    const frameStartMs = performance.now();
    const rawDt = Math.max(0.0005, (now - lastTime) * 0.001);
    const dt = Math.min(0.05, rawDt);
    lastTime = now;

    smoothedFps = THREE.MathUtils.lerp(smoothedFps, Math.min(240, 1 / rawDt), 0.10);

    if (!physics || !worldData || !input) return;

    physicsInput.forward = input.isForwardPressed();
    physicsInput.throttle = input.getThrottle();
    physicsInput.backward = input.isBackwardPressed();
    physicsInput.left = input.isLeftPressed();
    physicsInput.right = input.isRightPressed();
    physicsInput.steerInput = input.sampleSteerInput(dt);
    physicsInput.handbrake = input.isHandbrakePressed();

    // 1. Step physics & apply ONE shared interpolated transform (interpPos, interpQuat) to carVisualRoot FIRST
    const physStart = performance.now();
    const telemetry = physics.update(dt, physicsInput, spawnDirection);
    const physElapsed = performance.now() - physStart;
    smoothedPhysMs = THREE.MathUtils.lerp(smoothedPhysMs, physElapsed, 0.15);
    latestTelemetry = telemetry;

    if (worldData.heroCar.chassisRoot.position.y < -95) {
      physics.recoverInPlace(spawnDirection, 0.3, true);
      worldData.chunkStreamer.forceFullRescan();
    }

    const carPos = worldData.heroCar.chassisRoot.position;
    carForward.set(0, 0, 1).applyQuaternion(worldData.heroCar.chassisRoot.quaternion);
    const carVel = physics.getVelocity();

    const isCockpit = cameraRig.getMode() === 'cockpit';
    syncCockpitMode(isCockpit);

    // 2. Animate real 1-piece MOMO wheel + gloved hands + 20 Hz live 4-dial cluster
    worldData.heroCar.interior.update(dt, telemetry, isCockpit, MAX_STEER_LOW_RAD);

    // 3. Update Camera strictly AFTER interpolated carVisualRoot transform is applied
    cameraRig.update(
      dt,
      sceneManager.camera,
      worldData.heroCar.chassisRoot,
      carVel,
      telemetry
    );

    // 4. Strict Per-Frame Forward View-Cone + Active Draw-Distance + Frustum Culling!
    worldData.chunkStreamer.update(
      sceneManager.camera,
      carPos,
      carForward,
      spawnDirection,
      sceneManager.isMobileHardware
    );
    worldData.valleyVista.update(sceneManager.camera);

    // 5. Update tight desktop sun shadow frustum, optional post-FX, particles, audio & HUD
    sceneManager.updateSunShadowTarget(carPos);
    sceneManager.updateMotionBlur(telemetry.speedKmh, isCockpit);

    worldData.wetAsphaltUniforms.uTime.value += dt;
    worldData.foliageShaders.uTime.value += dt;
    worldData.startingBay.update(dt);

    const contacts = physics.getRearContactPoints();
    tireSpray.update(
      dt,
      contacts.left,
      contacts.right,
      carVel,
      telemetry.speedKmh,
      telemetry.rearSlip,
      false
    );

    carAudio.update(dt, telemetry, false);
    hud.updateTelemetry(telemetry);

    // Run Timer & End Finish Gantry Crossing Check (auto-starts on acceleration from Petrol Pump)
    if (runState === 'ready') {
      if (telemetry.throttle > 0.05 || telemetry.speedKmh > 4.0) {
        runState = 'running';
      }
    }
    if (runState === 'running') {
      runElapsedSec += rawDt;
      if (telemetry.speedKmh > runTopSpeedKmh) {
        runTopSpeedKmh = telemetry.speedKmh;
      }

      const [gx, gy, gz] = worldData.landmarkPhysics.finishGantryPos;
      const [fx, , fz] = worldData.landmarkPhysics.finishGantryForward;
      const dx = carPos.x - gx;
      const dy = carPos.y - gy;
      const dz = carPos.z - gz;
      const alongFwd = dx * fx + dz * fz;
      const lateral = Math.abs(dx * -fz + dz * fx);

      if (Math.abs(alongFwd) < 9.0 && lateral < 10.5 && Math.abs(dy) < 8.0) {
        runState = 'finished';
        hud.updateRunTimer(runElapsedSec, 'finished');
        hud.showFinishBanner(runElapsedSec, runTopSpeedKmh);
      } else {
        hud.updateRunTimer(runElapsedSec, 'running');
      }
    }

    // 6. Direct native MSAA render (zero EffectComposer overhead by default, zero mirror render pass!)
    sceneManager.render(dt);

    const frameElapsed = performance.now() - frameStartMs;
    smoothedFrameMs = THREE.MathUtils.lerp(smoothedFrameMs, frameElapsed, 0.12);
    profilerAccumTime += rawDt;
    if (profilerAccumTime >= 0.25) {
      profilerAccumTime = 0;
      const info = sceneManager.renderer.info.render;
      hud.updateProfiler(smoothedFps, smoothedFrameMs, smoothedPhysMs, info.calls, info.triangles);
    }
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
