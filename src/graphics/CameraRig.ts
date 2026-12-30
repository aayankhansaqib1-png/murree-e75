import * as THREE from 'three';
import { CameraMode, VehicleTelemetry } from '../types';

// Chase View is the default on spawn; C cycles Chase -> Cockpit -> Bumper -> Orbit
const CAMERA_MODES: CameraMode[] = ['chase', 'cockpit', 'bumper', 'orbit'];

function shortestAngleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Rock-Solid Zero-Shake Camera Rig:
 *  - Driven strictly AFTER interpolated `carVisualRoot` (`interpPos`, `interpQuat`) is applied!
 *  - Chase View extracts ONLY horizontal heading yaw from `interpQuat` (completely ignoring suspension
 *    pitch/roll micro-bounces!), smoothly damps horizontal heading (`lambda = 10`) and vertical elevation
 *    (`lambda = 14`), and computes BOTH camera position and look target directly from `(interpPos, smoothYaw)`
 *    so there is ZERO forward/backward spring-fight or vibration at 60–285 km/h!
 */
export class CameraRig {
  private modeIndex = 0;

  // Chase camera smooth horizontal heading & vertical elevation (zero dual-spring fight!)
  private smoothYaw = 0;
  private smoothCamY = 0;
  private smoothLateralOffset = 0;
  private orbitAngle = 0.55;
  private vibrationTime = 0;
  private snapped = false;

  // Real steering wheel center in unscaled carVisualRoot meter space
  private readonly wheelLocal = new THREE.Vector3(-0.36, 0.86, 0.25);

  // Cockpit G-Force Head Feel state (zero per-frame allocations)
  private readonly prevVel = new THREE.Vector3();
  private readonly accelVec = new THREE.Vector3();
  private readonly headUp = new THREE.Vector3(0, 1, 0);
  private hasPrevVel = false;
  private smoothLongG = 0;
  private smoothLatG = 0;

  // Pre-allocated scratch vectors (zero per-frame heap allocations!)
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly fwd = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();

  public getMode(): CameraMode {
    return CAMERA_MODES[this.modeIndex];
  }

  public getModeLabel(): string {
    switch (this.getMode()) {
      case 'chase':
        return 'CHASE';
      case 'cockpit':
        return 'COCKPIT';
      case 'bumper':
        return 'BUMPER';
      case 'orbit':
        return 'ORBIT';
    }
  }

  public setSteeringWheelLocal(wheelLocal: THREE.Vector3): void {
    this.wheelLocal.copy(wheelLocal);
  }

  public setMode(mode: CameraMode): CameraMode {
    const idx = CAMERA_MODES.indexOf(mode);
    if (idx >= 0) {
      this.modeIndex = idx;
      this.snapped = false;
    }
    return this.getMode();
  }

  public cycleMode(): CameraMode {
    this.modeIndex = (this.modeIndex + 1) % CAMERA_MODES.length;
    this.snapped = false;
    return this.getMode();
  }

  public resetSnap(): void {
    this.snapped = false;
    this.hasPrevVel = false;
    this.smoothLongG = 0;
    this.smoothLatG = 0;
    this.smoothLateralOffset = 0;
  }

  public update(
    dt: number,
    camera: THREE.PerspectiveCamera,
    chassisRoot: THREE.Object3D,
    carVelocity: THREE.Vector3,
    telemetry: VehicleTelemetry
  ): void {
    const mode = this.getMode();
    // Read strictly from the already-interpolated `carVisualRoot` transform
    const interpPos = chassisRoot.position;
    const interpQuat = chassisRoot.quaternion;

    this.fwd.set(0, 0, 1).applyQuaternion(interpQuat);
    this.up.set(0, 1, 0).applyQuaternion(interpQuat);
    this.right.set(-1, 0, 0).applyQuaternion(interpQuat);

    const speedNorm = Math.min(1, telemetry.speedKmh / 245);
    const fovSpeedNorm = Math.min(1, telemetry.speedKmh / 240);
    this.vibrationTime += dt * (14 + telemetry.speedKmh * 0.35);

    if (this.hasPrevVel && dt > 0.0004) {
      this.accelVec.copy(carVelocity).sub(this.prevVel).divideScalar(Math.max(dt, 0.004));
      const rawLongG = THREE.MathUtils.clamp(this.accelVec.dot(this.fwd) / 9.81, -1.6, 1.2);
      const rawLatG = THREE.MathUtils.clamp(this.accelVec.dot(this.right) / 9.81, -1.6, 1.6);
      this.smoothLongG = THREE.MathUtils.damp(this.smoothLongG, rawLongG, 7.2, dt);
      this.smoothLatG = THREE.MathUtils.damp(this.smoothLatG, rawLatG, 6.4, dt);
    } else {
      this.smoothLongG = 0;
      this.smoothLatG = 0;
    }
    this.prevVel.copy(carVelocity);
    this.hasPrevVel = true;

    if (mode === 'chase') {
      // 1. ROCK-SOLID CHASE CAM (zero forward/backward vibration, zero suspension pitch jitter!):
      //    Smooth speed-reactive FOV (68 deg idle -> 84 deg at 240+ km/h)
      const targetFov = THREE.MathUtils.lerp(68, 84, Math.pow(fovSpeedNorm, 1.08));
      if (Math.abs(camera.fov - targetFov) > 0.015) {
        camera.fov = THREE.MathUtils.damp(camera.fov, targetFov, 6.0, dt);
        camera.updateProjectionMatrix();
      }

      // Extract pure horizontal heading yaw from interpQuat (ignoring pitch/roll micro-bounces!)
      const rawCarYaw = Math.atan2(this.fwd.x, this.fwd.z);

      // Blend subtly toward horizontal velocity vector during high-speed slides/drifts
      let targetYaw = rawCarYaw;
      const horizSpeedSq = carVelocity.x * carVelocity.x + carVelocity.z * carVelocity.z;
      if (horizSpeedSq > 16.0) {
        const velYaw = Math.atan2(carVelocity.x, carVelocity.z);
        const velDiff = shortestAngleDelta(rawCarYaw, velYaw);
        // Only blend forward velocity (not reverse!)
        if (Math.abs(velDiff) < 1.1) {
          targetYaw = rawCarYaw + velDiff * 0.35;
        }
      }

      const desiredCamY = interpPos.y + 1.85;
      const desiredLatShift = -telemetry.steeringAngle * 0.55;

      if (!this.snapped) {
        this.smoothYaw = targetYaw;
        this.smoothCamY = desiredCamY;
        this.smoothLateralOffset = desiredLatShift;
        this.snapped = true;
      } else {
        // Frame-rate-independent angular damp (lambda = 10 horizontal heading, lambda = 14 vertical)
        const yawDelta = shortestAngleDelta(this.smoothYaw, targetYaw);
        this.smoothYaw += yawDelta * (1 - Math.exp(-10.0 * dt));
        this.smoothCamY = THREE.MathUtils.damp(this.smoothCamY, desiredCamY, 14.0, dt);
        this.smoothLateralOffset = THREE.MathUtils.damp(
          this.smoothLateralOffset,
          desiredLatShift,
          10.0,
          dt
        );
      }

      const sinY = Math.sin(this.smoothYaw);
      const cosY = Math.cos(this.smoothYaw);
      // Horizontal right vector for smoothYaw (+Z fwd x +Y up = -X right -> (-cosY, 0, sinY))
      const rightX = -cosY;
      const rightZ = sinY;

      const jolt = telemetry.impactJolt ?? 0;
      const joltShakeY = jolt > 0.001 ? Math.sin(this.vibrationTime * 6.5) * 0.07 * jolt : 0;
      const joltShakeX = jolt > 0.001 ? Math.cos(this.vibrationTime * 8.2) * 0.08 * jolt : 0;

      // Strictly locked 5.6 m chase distance behind `interpPos` along `(sinY, cosY)` -> ZERO Z-axis jitter!
      const chaseDist = 5.6;
      camera.position.set(
        interpPos.x - sinY * chaseDist + rightX * (this.smoothLateralOffset + joltShakeX),
        this.smoothCamY + joltShakeY,
        interpPos.z - cosY * chaseDist + rightZ * (this.smoothLateralOffset + joltShakeX)
      );

      // Compute lookAt cleanly from the EXACT same (interpPos, smoothYaw) -> ZERO spring fight!
      this.desiredLook.set(
        interpPos.x + sinY * 3.5 + rightX * (this.smoothLateralOffset * 0.5),
        this.smoothCamY - 0.90,
        interpPos.z + cosY * 3.5 + rightZ * (this.smoothLateralOffset * 0.5)
      );

      camera.up.copy(this.worldUp);
      camera.lookAt(this.desiredLook);
    } else if (mode === 'cockpit') {
      // 2. Cockpit View: speed-reactive FOV (68 deg -> 84 deg), accel squat, braking nose-dive & shift jolt
      const targetFov = THREE.MathUtils.lerp(68, 84, Math.pow(fovSpeedNorm, 1.05));
      if (Math.abs(camera.fov - targetFov) > 0.015) {
        camera.fov = THREE.MathUtils.damp(camera.fov, targetFov, 6.0, dt);
        camera.updateProjectionMatrix();
      }

      const vib = Math.sin(this.vibrationTime * 2.1) * (0.0020 * speedNorm);
      const jolt = telemetry.impactJolt ?? 0;
      const shiftKick = telemetry.shiftJolt ?? 0;
      const joltX = jolt > 0.001 ? Math.cos(this.vibrationTime * 9.0) * 0.020 * jolt : 0;
      const joltY = jolt > 0.001 ? Math.sin(this.vibrationTime * 7.5) * 0.015 * jolt : 0;
      const longShiftZ =
        (this.smoothLongG >= 0
          ? -Math.min(0.045, this.smoothLongG * 0.055)
          : Math.min(0.035, -this.smoothLongG * 0.034)) -
        shiftKick * 0.018;
      const accelSquatY =
        this.smoothLongG >= 0
          ? -Math.min(0.012, this.smoothLongG * 0.012) - shiftKick * 0.005
          : Math.min(0.008, -this.smoothLongG * 0.008);
      const latSwayX = THREE.MathUtils.clamp(this.smoothLatG * 0.009, -0.010, 0.010);
      const brakePitchDip =
        this.smoothLongG < 0
          ? Math.min(0.32, -this.smoothLongG * 0.24)
          : -Math.min(0.14, this.smoothLongG * 0.12) - shiftKick * 0.08;

      this.offset
        .set(
          this.wheelLocal.x + latSwayX + joltX,
          this.wheelLocal.y + 0.18 + vib + accelSquatY + joltY,
          this.wheelLocal.z - 0.42 + longShiftZ
        )
        .applyQuaternion(interpQuat);
      camera.position.copy(interpPos).add(this.offset);

      this.offset
        .set(
          this.wheelLocal.x,
          this.wheelLocal.y + 0.12 - brakePitchDip,
          this.wheelLocal.z + 10.0
        )
        .applyQuaternion(interpQuat);
      this.desiredLook.copy(interpPos).add(this.offset);

      const maxRollRad = (2.2 * Math.PI) / 180;
      const headRollRad = THREE.MathUtils.clamp(this.smoothLatG * 0.028, -maxRollRad, maxRollRad);
      this.headUp.copy(this.up).applyAxisAngle(this.fwd, headRollRad);
      camera.up.copy(this.headUp);
      camera.lookAt(this.desiredLook);
      this.snapped = true;
    } else if (mode === 'bumper') {
      // 3. Bumper / Hood View: locked strictly at local (0, 0.92, +1.35) looking at (0, 0.85, +15.0)
      const targetFov = THREE.MathUtils.lerp(76, 90, fovSpeedNorm);
      if (Math.abs(camera.fov - targetFov) > 0.02) {
        camera.fov = THREE.MathUtils.damp(camera.fov, targetFov, 7.5, dt);
        camera.updateProjectionMatrix();
      }

      const vib = Math.sin(this.vibrationTime * 2.6) * (0.003 * speedNorm);
      this.offset.set(0, 0.92 + vib, 1.35).applyQuaternion(interpQuat);
      camera.position.copy(interpPos).add(this.offset);

      this.offset.set(0, 0.85, 15.0).applyQuaternion(interpQuat);
      this.desiredLook.copy(interpPos).add(this.offset);

      camera.up.copy(this.up);
      camera.lookAt(this.desiredLook);
      this.snapped = true;
    } else {
      const targetFov = 54;
      if (Math.abs(camera.fov - targetFov) > 0.02) {
        camera.fov = THREE.MathUtils.damp(camera.fov, targetFov, 6.0, dt);
        camera.updateProjectionMatrix();
      }

      this.orbitAngle += dt * 0.34;
      const radius = 5.4;
      const height = 1.54 + Math.sin(this.orbitAngle * 0.7) * 0.40;
      const baseYaw = Math.atan2(this.fwd.x, this.fwd.z);

      this.offset
        .set(Math.sin(this.orbitAngle) * radius, height, Math.cos(this.orbitAngle) * radius)
        .applyAxisAngle(this.worldUp, baseYaw);

      camera.position.copy(interpPos).add(this.offset);
      camera.up.copy(this.worldUp);
      camera.lookAt(interpPos.x, interpPos.y + 0.65, interpPos.z);
      this.snapped = true;
    }
  }
}
