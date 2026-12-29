import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { HeroCarRig, TrimeshBuffer } from '../world/WorldLoader';
import { StartingBayColliderBox } from '../world/StartingBay';
import {
  PhysicsTuningParams,
  SpawnDirection,
  SpawnPoint,
  VehicleTelemetry,
} from '../types';

const FIXED_DT = 1 / 120;
const SUSPENSION_REST = 0.21;

// Real-world Mazda RX-7 FD3S (Series 8, 1999-2002) specifications
const RX7_MASS_KG = 1280;
const RX7_WHEELBASE = 2.425;
const RX7_TRACK_HALF = 0.77; // 1.54 m widebody track width
const RX7_WHEEL_RADIUS = 0.315;
const IDLE_RPM = 950;
const MAX_RPM = 8500;

// Authentic 5-speed close-ratio Mazda RX-7 FD3S gearbox + 4.100 final drive
const GEAR_RATIOS: Record<number, number> = {
  [-1]: -3.200,
  [0]: 0.0,
  [1]: 3.483,
  [2]: 2.015,
  [3]: 1.391,
  [4]: 1.000,
  [5]: 0.719,
};
const FINAL_DRIVE = 4.100;

// Rapier Collision Groups (high 16 bits = membership, low 16 bits = filter)
const MASK_ROAD = 0x0001;    // Group 1: Drivable asphalt surface
const MASK_WALLS = 0x0002;   // Group 2: Outer guardrails, center divider & rear starting bay wall
const MASK_CHASSIS = 0x0004; // Group 3: RX-7 chassis rigid-body shell

const GROUPS_ROAD = (MASK_ROAD << 16) | 0xffff;
const GROUPS_WALLS = (MASK_WALLS << 16) | 0xffff;
const GROUPS_CHASSIS = (MASK_CHASSIS << 16) | (MASK_ROAD | MASK_WALLS);
// Wheel raycasts ONLY hit Group 1 (asphalt) and completely ignore Group 2 (barrier walls)!
const WHEEL_RAYCAST_GROUPS = (MASK_CHASSIS << 16) | MASK_ROAD;

/**
 * Programmatically builds continuous 3.5 m tall, 0.6 m thick barrier wall trimeshes
 * along the left shoulder (u = -8.5 m), right shoulder (u = +8.5 m), and center divider (u = 0 m)
 * directly from `splinePoints` in `e75_placements.json`.
 */
function buildSplineWallColliderTrimesh(
  splinePoints: [number, number, number][]
): TrimeshBuffer {
  const n = splinePoints.length;
  if (n < 2) {
    return { vertices: new Float32Array(0), indices: new Uint32Array(0) };
  }

  const wallOffsets = [
    { u: -8.5, halfThick: 0.30 }, // Left shoulder outer wall (0.6 m thick)
    { u: 8.5, halfThick: 0.30 },  // Right shoulder outer wall (0.6 m thick)
    { u: 0.0, halfThick: 0.30 },  // Center Jersey barrier wall (0.6 m thick)
  ];
  const yBot = -0.5;
  const yTop = 3.0; // Total 3.5 m tall

  const verts: number[] = [];
  const idxs: number[] = [];

  // Precompute horizontal right vectors per station (+Z fwd x +Y up => right = (-fwd.z, 0, fwd.x))
  const rightX = new Float32Array(n);
  const rightZ = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p0 = splinePoints[Math.max(0, i - 1)];
    const p1 = splinePoints[Math.min(n - 1, i + 1)];
    const fx = p1[0] - p0[0];
    const fz = p1[2] - p0[2];
    const len = Math.max(1e-5, Math.hypot(fx, fz));
    // In Y-up right-handed space, vector to the driver's RIGHT of +fwd is (-fz, 0, fx)
    rightX[i] = -fz / len;
    rightZ[i] = fx / len;
  }

  for (const wall of wallOffsets) {
    const baseVertex = verts.length / 3;
    for (let i = 0; i < n; i++) {
      const p = splinePoints[i];
      const rx = rightX[i];
      const rz = rightZ[i];
      const uIn = wall.u - wall.halfThick;
      const uOut = wall.u + wall.halfThick;

      // 4 verts per station: inner-bottom, inner-top, outer-top, outer-bottom
      verts.push(p[0] + rx * uIn, p[1] + yBot, p[2] + rz * uIn);
      verts.push(p[0] + rx * uIn, p[1] + yTop, p[2] + rz * uIn);
      verts.push(p[0] + rx * uOut, p[1] + yTop, p[2] + rz * uOut);
      verts.push(p[0] + rx * uOut, p[1] + yBot, p[2] + rz * uOut);
    }

    for (let i = 0; i < n - 1; i++) {
      const r0 = baseVertex + i * 4;
      const r1 = baseVertex + (i + 1) * 4;

      // Inner face (0 -> 1)
      idxs.push(r0 + 0, r0 + 1, r1 + 1, r0 + 0, r1 + 1, r1 + 0);
      // Top cap (1 -> 2)
      idxs.push(r0 + 1, r0 + 2, r1 + 2, r0 + 1, r1 + 2, r1 + 1);
      // Outer face (2 -> 3)
      idxs.push(r0 + 2, r0 + 3, r1 + 3, r0 + 2, r1 + 3, r1 + 2);
    }
  }

  return {
    vertices: new Float32Array(verts),
    indices: new Uint32Array(idxs),
  };
}

export class VehiclePhysics {
  private world!: RAPIER.World;
  private chassisBody!: RAPIER.RigidBody;
  private vehicle!: RAPIER.DynamicRayCastVehicleController;

  private accumulator = 0;

  // 13B-REW Sequential Twin-Turbo Powertrain
  private gear = 1;
  private isManualGear = false;
  private shiftTimer = 0;
  private shiftCooldown = 0;
  private rpm = IDLE_RPM;
  private boostBar = -0.25;
  private revLimiterCut = false;

  private currentSteering = 0;
  private smoothedThrottle = 0;
  private smoothedBrake = 0;
  private smoothedHandbrake = 0;
  private rearDriftRelax = 1.0;
  private distanceMeters = 0;
  private flippedTimer = 0;

  private tuning: PhysicsTuningParams;
  private readonly splineSamples: [number, number, number, number, number, number][];

  // Zero-GC scratch vectors
  private readonly prevPos = new THREE.Vector3();
  private readonly currPos = new THREE.Vector3();
  private readonly prevQuat = new THREE.Quaternion();
  private readonly currQuat = new THREE.Quaternion();
  private readonly chassisVel = new THREE.Vector3();
  private readonly chassisAngVel = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);

  private readonly rearLeftContact = new THREE.Vector3();
  private readonly rearRightContact = new THREE.Vector3();
  private hasRLContact = false;
  private hasRRContact = false;

  private telemetry: VehicleTelemetry = {
    speedKmh: 0,
    rpm: IDLE_RPM,
    maxRpm: MAX_RPM,
    gear: 1,
    isManualGear: false,
    throttle: 0,
    brake: 0,
    handbrake: 0,
    boostBar: -0.25,
    gradePercent: 0,
    lateralSlip: 0,
    rearSlip: 0,
    wheelContactCount: 4,
    steeringAngle: 0,
    distanceKm: 0,
  };

  private constructor(
    private readonly heroCar: HeroCarRig,
    splineSamples: [number, number, number, number, number, number][],
    initialTuning: PhysicsTuningParams
  ) {
    this.tuning = { ...initialTuning };
    this.splineSamples = splineSamples;
  }

  public static async create(
    roadCollider: TrimeshBuffer,
    splinePoints: [number, number, number][],
    startingBayCollider: StartingBayColliderBox,
    heroCar: HeroCarRig,
    splineSamples: [number, number, number, number, number, number][],
    initialSpawn: SpawnPoint,
    initialTuning: PhysicsTuningParams
  ): Promise<VehiclePhysics> {
    await RAPIER.init();
    const instance = new VehiclePhysics(heroCar, splineSamples, initialTuning);
    instance.initWorld(roadCollider, splinePoints, startingBayCollider, initialSpawn);
    return instance;
  }

  private initWorld(
    roadCollider: TrimeshBuffer,
    splinePoints: [number, number, number][],
    startingBayCollider: StartingBayColliderBox,
    spawn: SpawnPoint
  ): void {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.integrationParameters.dt = FIXED_DT;

    const staticBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());

    // 1. Collision Group 1 (0x0001): Drivable Asphalt Trimesh
    const roadDesc = RAPIER.ColliderDesc.trimesh(roadCollider.vertices, roadCollider.indices)
      .setFriction(1.0)
      .setRestitution(0.0)
      .setCollisionGroups(GROUPS_ROAD);
    this.world.createCollider(roadDesc, staticBody);

    // 2. Collision Group 2 (0x0002): Programmatic 3.5 m tall, 0.6 m thick zero-friction barrier walls
    const wallMesh = buildSplineWallColliderTrimesh(splinePoints);
    if (wallMesh.vertices.length > 0) {
      const wallDesc = RAPIER.ColliderDesc.trimesh(wallMesh.vertices, wallMesh.indices)
        .setFriction(0.0)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0.04)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max)
        .setCollisionGroups(GROUPS_WALLS);
      this.world.createCollider(wallDesc, staticBody);
    }

    // 3. Collision Group 2 (0x0002): 4 m tall Solid Rear Starting-Bay Barricade Collider
    const bayQuat = new THREE.Quaternion().setFromAxisAngle(
      this.worldUp,
      startingBayCollider.rotationY
    );
    const bayDesc = RAPIER.ColliderDesc.cuboid(
      startingBayCollider.halfExtents.x,
      startingBayCollider.halfExtents.y,
      startingBayCollider.halfExtents.z
    )
      .setTranslation(
        startingBayCollider.center.x,
        startingBayCollider.center.y,
        startingBayCollider.center.z
      )
      .setRotation({ x: bayQuat.x, y: bayQuat.y, z: bayQuat.z, w: bayQuat.w })
      .setFriction(0.0)
      .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
      .setRestitution(0.04)
      .setCollisionGroups(GROUPS_WALLS);
    this.world.createCollider(bayDesc, staticBody);

    // 4. Dynamic 1,280 kg VeilSide RX-7 FD3S Chassis (50/50 balance, -0.26 m lowered COM)
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setCanSleep(false)
      .setLinearDamping(0.004)
      .setAngularDamping(0.55)
      .setCcdEnabled(true);

    this.chassisBody = this.world.createRigidBody(bodyDesc);

    const chassisColliderDesc = RAPIER.ColliderDesc.roundCuboid(0.82, 0.24, 2.04, 0.10)
      .setTranslation(0, 0.54, 0.0)
      .setMass(0)
      .setFriction(0.0)
      .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
      .setRestitution(0.04)
      .setCollisionGroups(GROUPS_CHASSIS);
    this.world.createCollider(chassisColliderDesc, this.chassisBody);

    // 1,280 kg, exact 50/50 front-rear balance (z = 0.0), lowered COM (-0.26 m below mid-body)
    this.chassisBody.setAdditionalMassProperties(
      RX7_MASS_KG,
      { x: 0.0, y: 0.14, z: 0.0 },
      { x: 2180, y: 2620, z: 1220 },
      { x: 0, y: 0, z: 0, w: 1 },
      true
    );

    // 5. Raycast Suspension bound to exact RX-7 FD3S geometry (2.425 m WB, 1.54 m track, 0.315 m radius)
    this.vehicle = this.world.createVehicleController(this.chassisBody);
    this.vehicle.indexUpAxis = 1;
    this.vehicle.setIndexForwardAxis = 2;

    const directionCs = { x: 0, y: -1, z: 0 };
    const axleCs = { x: -1, y: 0, z: 0 };

    const canonicalWheels = [
      { x: RX7_TRACK_HALF, z: RX7_WHEELBASE * 0.5 },   // FL (+X left, +Z front)
      { x: -RX7_TRACK_HALF, z: RX7_WHEELBASE * 0.5 },  // FR (-X right, +Z front)
      { x: RX7_TRACK_HALF, z: -RX7_WHEELBASE * 0.5 },  // RL (+X left, -Z rear)
      { x: -RX7_TRACK_HALF, z: -RX7_WHEELBASE * 0.5 }, // RR (-X right, -Z rear)
    ];

    for (let i = 0; i < 4; i++) {
      const visualOffset = this.heroCar.wheelRestOffsets[i];
      const connY = visualOffset ? visualOffset.y + 0.165 : RX7_WHEEL_RADIUS + 0.165;
      const connectionPoint = {
        x: this.heroCar.hasSeparateWheels ? visualOffset.x : canonicalWheels[i].x,
        y: connY,
        z: this.heroCar.hasSeparateWheels ? visualOffset.z : canonicalWheels[i].z,
      };
      this.vehicle.addWheel(
        connectionPoint,
        directionCs,
        axleCs,
        SUSPENSION_REST,
        RX7_WHEEL_RADIUS
      );
      this.vehicle.setWheelMaxSuspensionTravel(i, 0.18);
      this.vehicle.setWheelMaxSuspensionForce(i, 38000);
    }

    this.applyTuning(this.tuning);
    this.resetToSpawn(spawn, true);
  }

  public applyTuning(params: PhysicsTuningParams): void {
    this.tuning = { ...params };
    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      this.vehicle.setWheelSuspensionStiffness(i, params.suspensionStiffness);
      this.vehicle.setWheelSuspensionCompression(i, params.dampingCompression);
      this.vehicle.setWheelSuspensionRelaxation(i, params.dampingRelaxation);
      this.vehicle.setWheelFrictionSlip(i, isFront ? params.frontGrip : params.rearGrip);
      this.vehicle.setWheelSideFrictionStiffness(i, isFront ? 1.65 : 1.54);
    }
  }

  public resetToSpawn(
    spawn: SpawnPoint,
    resetDistance = true,
    dropHeight = 0.03,
    settleOnRoad = true
  ): void {
    const euler = new THREE.Euler(-(spawn.pitch || 0), spawn.yaw, 0, 'YXZ');
    const q = new THREE.Quaternion().setFromEuler(euler);

    this.chassisBody.setTranslation(
      {
        x: spawn.position[0],
        y: spawn.position[1] + dropHeight,
        z: spawn.position[2],
      },
      true
    );
    this.chassisBody.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.chassisBody.resetForces(true);
    this.chassisBody.resetTorques(true);
    this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);

    this.gear = 1;
    this.isManualGear = false;
    this.shiftTimer = 0;
    this.shiftCooldown = 0;
    this.revLimiterCut = false;
    this.rpm = IDLE_RPM;
    this.boostBar = -0.25;
    this.currentSteering = 0;
    this.smoothedThrottle = 0;
    this.smoothedBrake = 0;
    this.smoothedHandbrake = 0;
    this.rearDriftRelax = 1.0;
    this.flippedTimer = 0;
    if (resetDistance) {
      this.distanceMeters = 0;
    }

    for (let i = 0; i < 4; i++) {
      this.vehicle.setWheelEngineForce(i, 0);
      this.vehicle.setWheelBrake(i, settleOnRoad ? 35 : 0);
      this.vehicle.setWheelSteering(i, 0);
    }

    if (settleOnRoad) {
      for (let s = 0; s < 36; s++) {
        this.vehicle.updateVehicle(
          FIXED_DT,
          RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC,
          WHEEL_RAYCAST_GROUPS
        );
        this.world.step();
      }
      for (let i = 0; i < 4; i++) {
        this.vehicle.setWheelBrake(i, 0);
      }
      this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }

    const t = this.chassisBody.translation();
    const r = this.chassisBody.rotation();
    this.currPos.set(t.x, t.y, t.z);
    this.prevPos.copy(this.currPos);
    this.currQuat.set(r.x, r.y, r.z, r.w);
    this.prevQuat.copy(this.currQuat);
    this.syncVisualRig(1.0);
  }

  public recoverInPlace(
    direction: SpawnDirection,
    popHeight = 0.08,
    settleImmediately = true
  ): void {
    if (!this.splineSamples || this.splineSamples.length === 0) return;

    const pos = this.chassisBody.translation();
    let bestIdx = 0;
    let bestDistSq = Infinity;

    for (let i = 0; i < this.splineSamples.length; i++) {
      const s = this.splineSamples[i];
      const dx = s[0] - pos.x;
      const dy = s[1] - pos.y;
      const dz = s[2] - pos.z;
      const dSq = dx * dx + dy * dy * 0.5 + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }

    const sample = this.splineSamples[bestIdx];
    const [sx, sy, sz, sMeters, gradePct, uphillYaw] = sample;

    const leftX = Math.cos(uphillYaw);
    const leftZ = -Math.sin(uphillYaw);
    const laneSign = direction === 'uphill' ? 1.0 : -1.0;
    const laneOffset = 4.25 * laneSign;

    const spawnYaw = direction === 'uphill' ? uphillYaw : uphillYaw + Math.PI;
    const gradeAngle = Math.atan((gradePct / 100.0) * (direction === 'uphill' ? 1.0 : -1.0));

    this.distanceMeters = direction === 'uphill' ? sMeters : Math.max(0, 6510 - sMeters);

    this.resetToSpawn(
      {
        position: [sx + leftX * laneOffset, sy + 0.05, sz + leftZ * laneOffset],
        yaw: spawnYaw,
        pitch: gradeAngle,
      },
      false,
      popHeight,
      settleImmediately
    );
  }

  public shiftUp(): void {
    this.isManualGear = true;
    if (this.gear < 5 && this.shiftCooldown <= 0) {
      this.gear = this.gear === -1 ? 1 : this.gear + 1;
      this.shiftTimer = 0.085;
      this.shiftCooldown = 0.16;
    }
  }

  public shiftDown(): void {
    this.isManualGear = true;
    if (this.gear > -1 && this.shiftCooldown <= 0) {
      if (this.gear === 1) {
        if (Math.abs(this.vehicle.currentVehicleSpeed()) < 3.0) {
          this.gear = -1;
        }
      } else if (this.gear > 1) {
        this.gear -= 1;
      }
      this.shiftTimer = 0.08;
      this.shiftCooldown = 0.16;
    }
  }

  private computeMaxSteerAngle(speedKmh: number): number {
    if (speedKmh <= 120) {
      return THREE.MathUtils.lerp(0.50, 0.215, speedKmh / 120);
    }
    const t = Math.min(1, (speedKmh - 120) / 100);
    return THREE.MathUtils.lerp(0.215, 0.115, t);
  }

  /**
   * 13B-REW Sequential Twin-Turbo Torque Curve (Nm):
   *  - Smooth progressive primary-turbo pull starting at 2,500 RPM
   *  - Distinct secondary-turbo crossover surge past 4,500 RPM screaming to 8,200 RPM
   *  - Calibrated for real-world 0-100 km/h in ~5.1-5.3 s and ~255 km/h top speed in 5th gear
   */
  private evaluate13BEngineTorque(rpm: number, boostBar: number): number {
    const r = THREE.MathUtils.clamp(rpm, IDLE_RPM, MAX_RPM);
    // Low-end rotary base torque
    const baseLow = 148 + THREE.MathUtils.smoothstep(r, 1200, 3200) * 98;
    // Primary turbo spools smoothly from 2,500 RPM
    const primaryTurbo = THREE.MathUtils.smoothstep(r, 2300, 4200) * 44;
    // Distinct secondary sequential turbo surge kicking in past 4,500 RPM!
    const secondarySurge =
      THREE.MathUtils.smoothstep(r, 4450, 5600) *
      (1.0 - THREE.MathUtils.smoothstep(r, 7850, 8550) * 0.22) *
      66;
    const boostContrib = Math.max(0, boostBar) * 32;
    return (baseLow + primaryTurbo + secondarySurge + boostContrib) * this.tuning.enginePower;
  }

  private getNormalizedCompression(wheelIdx: number): number {
    if (!this.vehicle.wheelIsInContact(wheelIdx)) return 0;
    const len = this.vehicle.wheelSuspensionLength(wheelIdx) ?? SUSPENSION_REST;
    return THREE.MathUtils.clamp((SUSPENSION_REST - len) / SUSPENSION_REST, -0.25, 1.35);
  }

  private stepSingleSubstep(
    dt: number,
    rawThrottle: number,
    rawBackward: boolean,
    rawLeft: boolean,
    rawRight: boolean,
    rawHandbrake: boolean,
    activeDirection: SpawnDirection
  ): void {
    const lv = this.chassisBody.linvel();
    const av = this.chassisBody.angvel();
    this.chassisVel.set(lv.x, lv.y, lv.z);
    this.chassisAngVel.set(av.x, av.y, av.z);

    const speedMs = this.chassisVel.length();
    const speedKmh = speedMs * 3.6;

    const rot = this.chassisBody.rotation();
    const q = this.currQuat.set(rot.x, rot.y, rot.z, rot.w);

    const forwardVec = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const upVec = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const rightVec = new THREE.Vector3(-1, 0, 0).applyQuaternion(q);

    const vFwd = this.chassisVel.dot(forwardVec);
    const vLat = this.chassisVel.dot(rightVec);
    const yawRate = this.chassisAngVel.dot(upVec);
    const rollRate = this.chassisAngVel.dot(forwardVec);
    const pitchRate = this.chassisAngVel.dot(rightVec);

    const horizLen = Math.max(0.25, Math.hypot(forwardVec.x, forwardVec.z));
    const gradePct = (forwardVec.y / horizLen) * 100.0;

    // 1. Continuous Analog Throttle / ABS Brake / Reverse Resolution
    const clampedThrottle = THREE.MathUtils.clamp(rawThrottle, 0, 1);
    let targetThrottle = 0;
    let targetBrake = 0;

    if (!this.isManualGear) {
      if (this.gear >= 1) {
        if (rawBackward) {
          if (vFwd > 1.25) {
            targetBrake = 1.0;
          } else {
            this.gear = -1;
            targetThrottle = 0.72;
          }
        } else if (clampedThrottle > 0.001) {
          targetThrottle = clampedThrottle;
        }
      } else if (this.gear === -1) {
        if (clampedThrottle > 0.001) {
          if (vFwd < -1.0) {
            targetBrake = 1.0;
          } else {
            this.gear = 1;
            targetThrottle = clampedThrottle;
          }
        } else if (rawBackward) {
          targetThrottle = 0.72;
        }
      }
    } else {
      targetThrottle = clampedThrottle;
      targetBrake = rawBackward ? 1.0 : 0.0;
    }

    this.smoothedThrottle = THREE.MathUtils.lerp(
      this.smoothedThrottle,
      targetThrottle,
      1 - Math.exp(-dt * 22.0)
    );
    this.smoothedBrake = THREE.MathUtils.lerp(
      this.smoothedBrake,
      targetBrake,
      1 - Math.exp(-dt * 24.0)
    );
    this.smoothedHandbrake = THREE.MathUtils.lerp(
      this.smoothedHandbrake,
      rawHandbrake ? 1.0 : 0.0,
      1 - Math.exp(-dt * 24.0)
    );

    // 2. Authentic 5-Speed FD3S Gearbox (upshift 8,150 RPM, downshift 4,200 RPM, redline 8,500 RPM)
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);

    const activeRatio = GEAR_RATIOS[this.gear] ?? 3.483;
    const wheelOmega = Math.abs(vFwd) / RX7_WHEEL_RADIUS;
    const wheelDrivenRpm =
      (wheelOmega * Math.abs(activeRatio) * FINAL_DRIVE * 60) / (2 * Math.PI);
    const launchSlipRpm = IDLE_RPM + this.smoothedThrottle * 2900;
    const targetRpm = Math.min(MAX_RPM + 80, Math.max(IDLE_RPM, wheelDrivenRpm, launchSlipRpm));
    this.rpm = THREE.MathUtils.lerp(this.rpm, targetRpm, 1 - Math.exp(-dt * 26.0));

    if (!this.isManualGear && this.gear >= 1 && this.shiftCooldown <= 0) {
      const upshiftRpm = 8150;
      const downshiftRpm = 4200 + (this.smoothedThrottle > 0.75 ? 250 : 0);

      if (this.gear < 5 && this.rpm >= upshiftRpm && vFwd > 5.0 && this.smoothedHandbrake < 0.2) {
        this.gear += 1;
        this.shiftTimer = 0.09;
        this.shiftCooldown = 0.28;
      } else if (this.gear > 1 && this.rpm < downshiftRpm) {
        const lowerRatio = GEAR_RATIOS[this.gear - 1];
        const projectedRpm = wheelDrivenRpm * (lowerRatio / Math.abs(activeRatio));
        if (projectedRpm < 7750) {
          this.gear -= 1;
          this.shiftTimer = 0.07;
          this.shiftCooldown = 0.25;
        }
      }
    }

    if (this.rpm >= 8490) {
      this.revLimiterCut = true;
    } else if (this.rpm <= 8320) {
      this.revLimiterCut = false;
    }

    // Sequential twin-turbo boost profile: primary spool (~0.55 bar) -> secondary crossover (~0.98 bar > 4,500 RPM)
    const primarySpool = THREE.MathUtils.smoothstep(this.rpm, 2200, 4000) * 0.56;
    const secondarySpool = THREE.MathUtils.smoothstep(this.rpm, 4450, 5600) * 0.44;
    const desiredBoost =
      this.smoothedThrottle > 0.10 && this.shiftTimer <= 0
        ? -0.22 + this.smoothedThrottle * (0.28 + primarySpool + secondarySpool)
        : -0.35;
    this.boostBar = THREE.MathUtils.lerp(
      this.boostBar,
      desiredBoost,
      1 - Math.exp(-dt * (desiredBoost > this.boostBar ? 5.6 : 9.8))
    );

    const effectiveThrottle =
      this.shiftTimer > 0 || this.revLimiterCut ? 0.0 : this.smoothedThrottle;
    const engineTorque = this.evaluate13BEngineTorque(this.rpm, this.boostBar) * effectiveThrottle;
    let totalWheelForce = (engineTorque * activeRatio * FINAL_DRIVE * 0.90) / RX7_WHEEL_RADIUS;
    // Realistic FD3S RWD tire launch envelope for authentic ~5.1-5.3 s 0-100 km/h
    totalWheelForce = THREE.MathUtils.clamp(totalWheelForce, -7600, 7950);

    // Rotary engine braking on lift-off
    if (this.smoothedThrottle < 0.05 && Math.abs(vFwd) > 1.5 && this.gear !== 0) {
      totalWheelForce +=
        -Math.sign(vFwd) * (150 + (this.rpm / MAX_RPM) * 580 * (Math.abs(activeRatio) / 2.015));
    }

    // PURE RWD (0% front / 100% rear) with smooth Torsen LSD split
    const rearDrive = this.smoothedHandbrake > 0.25 ? 0 : totalWheelForce * 0.5;
    this.vehicle.setWheelEngineForce(0, 0);
    this.vehicle.setWheelEngineForce(1, 0);
    this.vehicle.setWheelEngineForce(2, rearDrive);
    this.vehicle.setWheelEngineForce(3, rearDrive);

    // 3. Sharp, Surgical Steering + Smooth FD Counter-Steer Recovery
    const maxSteer = this.computeMaxSteerAngle(speedKmh);
    const rawSteer = (rawLeft ? 1 : 0) - (rawRight ? 1 : 0);
    let targetSteer = rawSteer * maxSteer;

    const slipAngle = speedMs > 3.5 ? Math.atan2(vLat, Math.max(2.5, Math.abs(vFwd))) : 0;
    const absSlipDeg = THREE.MathUtils.radToDeg(Math.abs(slipAngle));
    if (speedMs > 6.0 && absSlipDeg > 6.5) {
      const slideFactor = THREE.MathUtils.smoothstep(absSlipDeg, 6.5, 19.0);
      const assistGain = (rawSteer === 0 ? 0.50 : 0.24) * slideFactor;
      const counterSteer = THREE.MathUtils.clamp(
        -slipAngle * assistGain,
        -maxSteer * 0.65,
        maxSteer * 0.65
      );
      targetSteer =
        rawSteer === 0
          ? counterSteer
          : THREE.MathUtils.clamp(targetSteer + counterSteer * 0.38, -maxSteer, maxSteer);
    }

    const steerRate = rawSteer !== 0 ? 15.5 : 24.0;
    this.currentSteering = THREE.MathUtils.lerp(
      this.currentSteering,
      targetSteer,
      1 - Math.exp(-dt * steerRate)
    );

    const leftAck = this.currentSteering > 0 ? 1.04 : 0.96;
    const rightAck = this.currentSteering < 0 ? 1.04 : 0.96;
    this.vehicle.setWheelSteering(0, this.currentSteering * leftAck);
    this.vehicle.setWheelSteering(1, this.currentSteering * rightAck);

    // 4. Balanced 65/35 ABS Brakes + Heavy Mid-Corner Throttle / Handbrake RWD Drift Control
    const maxBrakeImpulse = 128;
    const frontBrake = this.smoothedBrake * maxBrakeImpulse * this.tuning.brakeBias;
    const rearBrake = this.smoothedBrake * maxBrakeImpulse * (1.0 - this.tuning.brakeBias);
    const hbBrake = this.smoothedHandbrake * 92;

    this.vehicle.setWheelBrake(0, frontBrake);
    this.vehicle.setWheelBrake(1, frontBrake);
    this.vehicle.setWheelBrake(2, Math.max(rearBrake, hbBrake));
    this.vehicle.setWheelBrake(3, Math.max(rearBrake, hbBrake));

    // Heavy mid-corner throttle induces subtle controllable power-oversteer; Space/Handbrake opens smooth FD drift
    const powerOversteer =
      this.gear >= 1 &&
      this.gear <= 3 &&
      this.smoothedThrottle > 0.84 &&
      Math.abs(this.currentSteering) > 0.10 &&
      speedKmh > 38 &&
      speedKmh < 145
        ? 0.24 * ((this.smoothedThrottle - 0.84) / 0.16)
        : 0;
    const targetDriftRelax = rawHandbrake ? 0.38 : 1.0 - powerOversteer;
    this.rearDriftRelax = THREE.MathUtils.lerp(
      this.rearDriftRelax,
      targetDriftRelax,
      1 - Math.exp(-dt * (rawHandbrake ? 16.0 : 8.5))
    );
    for (const rw of [2, 3]) {
      this.vehicle.setWheelFrictionSlip(rw, this.tuning.rearGrip * this.rearDriftRelax);
      this.vehicle.setWheelSideFrictionStiffness(rw, 1.54 * this.rearDriftRelax);
    }

    // CRITICAL: Wheel raycasts ONLY query Group 1 (asphalt) — NEVER Group 2 (guardrails/barricades)!
    this.vehicle.updateVehicle(
      dt,
      RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC,
      WHEEL_RAYCAST_GROUPS
    );

    let grounded = 0;
    for (let i = 0; i < 4; i++) {
      if (this.vehicle.wheelIsInContact(i)) grounded++;
    }
    const groundRatio = grounded / 4.0;

    // 5. Anti-Roll Bars + Pitch Damping (weighty FD3S planted stance)
    const cFL = this.getNormalizedCompression(0);
    const cFR = this.getNormalizedCompression(1);
    const cRL = this.getNormalizedCompression(2);
    const cRR = this.getNormalizedCompression(3);

    const frontGrounded = this.vehicle.wheelIsInContact(0) || this.vehicle.wheelIsInContact(1);
    const rearGrounded = this.vehicle.wheelIsInContact(2) || this.vehicle.wheelIsInContact(3);

    let arbTorque = 0;
    if (frontGrounded) arbTorque += (cFL - cFR) * 7400;
    if (rearGrounded) arbTorque += (cRL - cRR) * 6800;

    if (frontGrounded || rearGrounded) {
      const netRollTorqueImpulse = (arbTorque - rollRate * 1580) * dt;
      const pitchDampImpulse = -pitchRate * 880 * dt;
      this.chassisBody.applyTorqueImpulse(
        {
          x: forwardVec.x * netRollTorqueImpulse + rightVec.x * pitchDampImpulse,
          y: forwardVec.y * netRollTorqueImpulse + rightVec.y * pitchDampImpulse,
          z: forwardVec.z * netRollTorqueImpulse + rightVec.z * pitchDampImpulse,
        },
        true
      );
    }

    // 6. Smooth LSD Traction, Pacejka Lateral Bite & Yaw-Damping Stabilizer
    if (grounded >= 2) {
      const gripNorm = (this.tuning.frontGrip + this.tuning.rearGrip) / 6.20;
      const pacejka = Math.sin(1.32 * Math.atan(9.6 * slipAngle));
      const driftCatch = THREE.MathUtils.smoothstep(absSlipDeg, 26, 40) * 0.90;
      const latStiffScale = THREE.MathUtils.lerp(0.32 + driftCatch, 1.0, this.rearDriftRelax);

      const latStabilizerForce = -pacejka * 12800 * gripNorm * groundRatio * latStiffScale;
      const maxCancelImpulse = Math.abs(vLat) * RX7_MASS_KG * 0.55;
      const latImpulseMag =
        Math.sign(latStabilizerForce) * Math.min(Math.abs(latStabilizerForce * dt), maxCancelImpulse);

      this.chassisBody.applyImpulse(
        {
          x: rightVec.x * latImpulseMag,
          y: rightVec.y * latImpulseMag,
          z: rightVec.z * latImpulseMag,
        },
        true
      );

      if (this.smoothedBrake > 0.04 && Math.abs(vFwd) > 0.8) {
        const absDecelForce = -Math.sign(vFwd) * this.smoothedBrake * 11400 * gripNorm * groundRatio;
        const absImp =
          Math.sign(absDecelForce) *
          Math.min(Math.abs(absDecelForce * dt), Math.abs(vFwd) * RX7_MASS_KG * 0.55);
        this.chassisBody.applyImpulse(
          {
            x: forwardVec.x * absImp,
            y: forwardVec.y * absImp,
            z: forwardVec.z * absImp,
          },
          true
        );
      }

      const kinematicYaw = (vFwd / RX7_WHEELBASE) * Math.tan(this.currentSteering * 0.94);
      const yawError = yawRate - kinematicYaw;
      const yawDampGain = THREE.MathUtils.lerp(1500, 3900, this.rearDriftRelax) * groundRatio;
      let yawTorqueImp = -yawError * yawDampGain * dt;

      if (
        (rawHandbrake || powerOversteer > 0.08) &&
        speedKmh > 28 &&
        Math.abs(this.currentSteering) > 0.04 &&
        absSlipDeg < 29
      ) {
        const kickScale = rawHandbrake ? 2900 : 1200 * (powerOversteer / 0.24);
        yawTorqueImp += Math.sign(this.currentSteering) * kickScale * (1 - absSlipDeg / 32) * dt;
      }

      this.chassisBody.applyTorqueImpulse(
        {
          x: upVec.x * yawTorqueImp,
          y: upVec.y * yawTorqueImp,
          z: upVec.z * yawTorqueImp,
        },
        true
      );
    }

    // 7. Speed-Scaled Aerodynamic Downforce + Calibrated Drag (~255 km/h terminal velocity in 5th)
    if (speedMs > 2.0) {
      const downforceMag = 0.36 * speedMs * speedMs;
      const dragCoeff = 0.58;
      this.chassisBody.applyImpulse(
        {
          x: (-upVec.x * downforceMag - this.chassisVel.x * dragCoeff * speedMs) * dt,
          y: (-upVec.y * downforceMag - this.chassisVel.y * 0.14 * speedMs) * dt,
          z: (-upVec.z * downforceMag - this.chassisVel.z * dragCoeff * speedMs) * dt,
        },
        true
      );
    }

    // 8. Soft Self-Righting Restoring Torque + Auto-Unflip
    if (upVec.y < 0.72) {
      const restoreAxis = upVec.clone().cross(this.worldUp);
      const tiltSeverity = THREE.MathUtils.clamp((0.72 - upVec.y) / 0.72, 0, 1);
      const rightingStrength = 9000 * tiltSeverity;
      this.chassisBody.applyTorqueImpulse(
        {
          x: (restoreAxis.x * rightingStrength - this.chassisAngVel.x * 900 * tiltSeverity) * dt,
          y: (restoreAxis.y * rightingStrength - this.chassisAngVel.y * 480 * tiltSeverity) * dt,
          z: (restoreAxis.z * rightingStrength - this.chassisAngVel.z * 900 * tiltSeverity) * dt,
        },
        true
      );
    }

    if (upVec.y < 0.25) {
      this.flippedTimer += dt;
      if (this.flippedTimer >= 1.5) {
        this.flippedTimer = 0;
        this.recoverInPlace(activeDirection, 1.2, false);
        return;
      }
    } else {
      this.flippedTimer = Math.max(0, this.flippedTimer - dt * 2.5);
    }

    this.world.step();

    this.distanceMeters += Math.abs(vFwd) * dt;

    this.hasRLContact = this.vehicle.wheelIsInContact(2);
    if (this.hasRLContact) {
      const cp = this.vehicle.wheelContactPoint(2);
      if (cp) this.rearLeftContact.set(cp.x, cp.y, cp.z);
    }
    this.hasRRContact = this.vehicle.wheelIsInContact(3);
    if (this.hasRRContact) {
      const cp = this.vehicle.wheelContactPoint(3);
      if (cp) this.rearRightContact.set(cp.x, cp.y, cp.z);
    }

    const latSlipRatio =
      speedMs > 2.5 ? Math.min(1.5, Math.abs(vLat) / Math.max(3.5, speedMs * 0.62)) : 0;
    const hbSlipBonus =
      this.smoothedHandbrake > 0.2 && speedMs > 4.0 ? this.smoothedHandbrake * 0.55 : 0;
    const rearSlip = Math.min(1.5, latSlipRatio + hbSlipBonus);

    this.telemetry = {
      speedKmh,
      rpm: this.rpm,
      maxRpm: MAX_RPM,
      gear: this.gear,
      isManualGear: this.isManualGear,
      throttle: this.smoothedThrottle,
      brake: this.smoothedBrake,
      handbrake: this.smoothedHandbrake,
      boostBar: this.boostBar,
      gradePercent: gradePct,
      lateralSlip: Math.max(latSlipRatio, rearSlip * 0.85),
      rearSlip,
      wheelContactCount: grounded,
      steeringAngle: this.currentSteering,
      distanceKm: this.distanceMeters / 1000.0,
      isRecovering: this.flippedTimer > 0.4,
    };
  }

  public update(
    frameDt: number,
    inputs: {
      forward: boolean;
      throttle?: number;
      backward: boolean;
      left: boolean;
      right: boolean;
      handbrake: boolean;
    },
    activeDirection: SpawnDirection = 'uphill'
  ): VehicleTelemetry {
    const clampedDt = Math.min(frameDt, 0.05);
    this.accumulator += clampedDt;
    const rawThrottle = inputs.throttle !== undefined ? inputs.throttle : inputs.forward ? 1.0 : 0.0;

    while (this.accumulator >= FIXED_DT) {
      this.prevPos.copy(this.currPos);
      this.prevQuat.copy(this.currQuat);

      this.stepSingleSubstep(
        FIXED_DT,
        rawThrottle,
        inputs.backward,
        inputs.left,
        inputs.right,
        inputs.handbrake,
        activeDirection
      );

      const t = this.chassisBody.translation();
      const r = this.chassisBody.rotation();
      this.currPos.set(t.x, t.y, t.z);
      this.currQuat.set(r.x, r.y, r.z, r.w);

      this.accumulator -= FIXED_DT;
    }

    const alpha = this.accumulator / FIXED_DT;
    this.syncVisualRig(alpha);
    return this.telemetry;
  }

  private syncVisualRig(alpha: number): void {
    const chassisRoot = this.heroCar.chassisRoot;
    chassisRoot.position.lerpVectors(this.prevPos, this.currPos, alpha);
    chassisRoot.quaternion.slerpQuaternions(this.prevQuat, this.currQuat, alpha);

    const wheelLocalPos = new THREE.Vector3();
    const localQuat = new THREE.Quaternion();
    const carrierQuat = new THREE.Quaternion();
    const euler = new THREE.Euler(0, 0, 0, 'YXZ');

    for (let i = 0; i < 4; i++) {
      const wheelObj = this.heroCar.wheels[i];
      const carrierObj = this.heroCar.caliperCarriers[i];
      const conn = this.vehicle.wheelChassisConnectionPointCs(i);
      const suspLen = this.vehicle.wheelSuspensionLength(i) ?? 0.165;
      const steer = this.vehicle.wheelSteering(i) ?? 0;
      const spin = this.vehicle.wheelRotation(i) ?? 0;

      if (conn) {
        wheelLocalPos.set(conn.x, conn.y - suspLen, conn.z);
      } else {
        wheelLocalPos.copy(this.heroCar.wheelRestOffsets[i]);
      }

      wheelLocalPos.applyQuaternion(chassisRoot.quaternion).add(chassisRoot.position);
      wheelObj.position.copy(wheelLocalPos);

      euler.set(spin, steer, 0, 'YXZ');
      localQuat.setFromEuler(euler);
      wheelObj.quaternion.copy(chassisRoot.quaternion).multiply(localQuat);

      // Keep brake caliper pinned to hub height & front steering angle WITHOUT spinning
      if (carrierObj) {
        carrierObj.position.copy(wheelLocalPos);
        euler.set(0, steer, 0, 'YXZ');
        carrierQuat.setFromEuler(euler);
        carrierObj.quaternion.copy(chassisRoot.quaternion).multiply(carrierQuat);
      }
    }

    // Running ruby taillight glow -> bright red brake glow when braking or pulling handbrake
    const isBraking = this.telemetry.brake > 0.08 || this.telemetry.handbrake > 0.2;
    const brakeGlow = isBraking ? 3.5 : 1.15;
    for (const bm of this.heroCar.brakelightMaterials) {
      bm.emissiveIntensity = brakeGlow;
    }
    this.heroCar.rearBounceLight.intensity = isBraking ? 4.5 : 2.1;
  }

  public getVelocity(): THREE.Vector3 {
    return this.chassisVel;
  }

  public getRearContactPoints(): { left: THREE.Vector3 | null; right: THREE.Vector3 | null } {
    return {
      left: this.hasRLContact ? this.rearLeftContact : null,
      right: this.hasRRContact ? this.rearRightContact : null,
    };
  }

  public getTelemetry(): VehicleTelemetry {
    return this.telemetry;
  }
}
