import * as THREE from 'three';
import { CameraMode, VehicleTelemetry } from '../types';

const CAMERA_MODES: CameraMode[] = ['chase', 'cockpit', 'bumper', 'orbit'];

export class CameraRig {
  private modeIndex = 0;
  private readonly springPos = new THREE.Vector3();
  private readonly springLook = new THREE.Vector3();
  private smoothedYawLookAhead = 0;
  private orbitAngle = 0.55;
  private vibrationTime = 0;
  private snapped = false;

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

  public cycleMode(): CameraMode {
    this.modeIndex = (this.modeIndex + 1) % CAMERA_MODES.length;
    this.snapped = false;
    return this.getMode();
  }

  public resetSnap(): void {
    this.snapped = false;
  }

  public update(
    dt: number,
    camera: THREE.PerspectiveCamera,
    chassisRoot: THREE.Object3D,
    carVelocity: THREE.Vector3,
    telemetry: VehicleTelemetry
  ): void {
    const mode = this.getMode();
    const carPos = chassisRoot.position;
    const carQuat = chassisRoot.quaternion;

    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(carQuat);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(carQuat);
    const right = new THREE.Vector3(-1, 0, 0).applyQuaternion(carQuat); // +Z fwd x +Y up = -X right

    const speedNorm = Math.min(1, telemetry.speedKmh / 230);
    this.vibrationTime += dt * (14 + telemetry.speedKmh * 0.35);

    if (mode === 'chase') {
      // Dynamic FOV widening smoothly 68 deg -> 98 deg with speed
      const targetFov = THREE.MathUtils.lerp(68, 98, Math.pow(speedNorm, 1.15));
      camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, 1 - Math.exp(-dt * 5.5));
      camera.updateProjectionMatrix();

      // Corner look-ahead tied to steering & lateral velocity
      const velDir = carVelocity.lengthSq() > 4.0 ? carVelocity.clone().normalize() : forward;
      const driftAngle = forward.clone().cross(velDir).y;
      const desiredLookYaw = -telemetry.steeringAngle * 1.45 - driftAngle * 1.25;
      this.smoothedYawLookAhead = THREE.MathUtils.lerp(
        this.smoothedYawLookAhead,
        desiredLookYaw,
        1 - Math.exp(-dt * 6.5)
      );

      // Spring-arm chase anchor framed low behind the VeilSide Fortune RX-7 FD widebody
      const armDist = THREE.MathUtils.lerp(5.45, 6.25, speedNorm);
      const armHeight = THREE.MathUtils.lerp(1.66, 1.52, speedNorm);

      const desiredPos = carPos
        .clone()
        .addScaledVector(forward, -armDist)
        .addScaledVector(new THREE.Vector3(0, 1, 0), armHeight * 0.72)
        .addScaledVector(up, armHeight * 0.28)
        .addScaledVector(right, this.smoothedYawLookAhead * 0.92);

      // Subtle high-speed road surface micro-vibration
      const vibAmp = speedNorm * 0.013 + Math.min(0.02, telemetry.lateralSlip * 0.015);
      desiredPos.y += Math.sin(this.vibrationTime * 1.7) * vibAmp;
      desiredPos.x += Math.cos(this.vibrationTime * 2.3) * vibAmp * 0.5;

      const desiredLook = carPos
        .clone()
        .addScaledVector(forward, 4.8 + speedNorm * 3.5)
        .addScaledVector(up, 0.72)
        .addScaledVector(right, this.smoothedYawLookAhead * 2.05);

      if (!this.snapped) {
        this.springPos.copy(desiredPos);
        this.springLook.copy(desiredLook);
        this.snapped = true;
      } else {
        const posAlpha = 1 - Math.exp(-dt * 10.5);
        const lookAlpha = 1 - Math.exp(-dt * 15.0);
        this.springPos.lerp(desiredPos, posAlpha);
        this.springLook.lerp(desiredLook, lookAlpha);
      }

      camera.position.copy(this.springPos);
      camera.up.set(0, 1, 0);
      camera.lookAt(this.springLook);
    } else if (mode === 'cockpit') {
      // First-Person Cockpit Cam: driver seat looking past steering wheel & hood into mountain mist
      camera.fov = THREE.MathUtils.lerp(camera.fov, 76 + speedNorm * 8, 1 - Math.exp(-dt * 8));
      camera.updateProjectionMatrix();

      // RHD RX-7 FD3S driver seat eye position looking low past VeilSide hood vents
      const vib = Math.sin(this.vibrationTime * 2.1) * (0.004 * speedNorm);
      const eyeOffset = new THREE.Vector3(-0.35, 0.96 + vib, -0.06).applyQuaternion(carQuat);
      camera.position.copy(carPos).add(eyeOffset);

      const lookTarget = camera.position
        .clone()
        .addScaledVector(forward, 24.0)
        .addScaledVector(up, -0.40)
        .addScaledVector(right, -telemetry.steeringAngle * 3.0);

      camera.up.copy(up);
      camera.lookAt(lookTarget);
      this.snapped = true;
    } else if (mode === 'bumper') {
      // Low Bumper / Asphalt Cam: VeilSide front lip height
      camera.fov = THREE.MathUtils.lerp(camera.fov, 82 + speedNorm * 16, 1 - Math.exp(-dt * 8));
      camera.updateProjectionMatrix();

      const vib = Math.sin(this.vibrationTime * 2.8) * (0.005 * speedNorm);
      const bumperOffset = new THREE.Vector3(0, 0.38 + vib, 2.26).applyQuaternion(carQuat);
      camera.position.copy(carPos).add(bumperOffset);

      const lookTarget = camera.position
        .clone()
        .addScaledVector(forward, 30.0)
        .addScaledVector(up, -0.35);

      camera.up.copy(up);
      camera.lookAt(lookTarget);
      this.snapped = true;
    } else {
      // Smooth Cinematic Orbit Cam: auto-circles car to flex wet puddle reflections & clearcoat
      camera.fov = THREE.MathUtils.lerp(camera.fov, 54, 1 - Math.exp(-dt * 6));
      camera.updateProjectionMatrix();

      this.orbitAngle += dt * 0.34;
      const radius = 5.6;
      const height = 1.62 + Math.sin(this.orbitAngle * 0.7) * 0.42;

      const localOrbit = new THREE.Vector3(
        Math.sin(this.orbitAngle) * radius,
        height,
        Math.cos(this.orbitAngle) * radius
      );
      // Orbit relative to car heading so it stays smoothly framed even while driving
      const baseYaw = Math.atan2(forward.x, forward.z);
      localOrbit.applyAxisAngle(new THREE.Vector3(0, 1, 0), baseYaw);

      camera.position.copy(carPos).add(localOrbit);
      camera.up.set(0, 1, 0);
      camera.lookAt(carPos.x, carPos.y + 0.62, carPos.z);
      this.snapped = true;
    }
  }
}
