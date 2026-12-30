import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { HeroCarRig, TrimeshBuffer } from '../world/WorldLoader';
import { StartingBayColliderBox } from '../world/StartingBay';
import {
  LandmarkPhysicsData,
  MAP_SCALE,
  PhysicsTuningParams,
  SpawnDirection,
  SpawnPoint,
  VehicleTelemetry,
} from '../types';

const FIXED_DT = 1 / 120;
const SUSPENSION_REST = 0.21;

// Authentic Nissan Skyline GT-R R34 V-Spec II + Stage 1 RB26DETT (480 HP / 530 Nm)
const R34_MASS_KG = 1560;
const R34_WHEELBASE = 2.665;
const R34_TRACK_HALF = 0.77; // 1.54 m track width
const R34_WHEEL_RADIUS = 0.325;
const IDLE_RPM = 900;
const MAX_RPM = 8200;

// Speed-sensitive steering lock: 34 deg at low speed -> 7.5 deg at 240 km/h
const MAX_STEER_LOW_RAD = (34 * Math.PI) / 180;
const MAX_STEER_HIGH_RAD = (7.5 * Math.PI) / 180;

// Real aerodynamic drag (Cd ~0.34, frontal area 2.04 m^2, air density 1.225 -> ~0.425 N/(m/s)^2)
const AERO_DRAG_COEFF = 0.5 * 1.225 * 0.34 * 2.04;

// Authentic Getrag 233 6-speed close-ratio gearbox + 3.545 final drive
const GEAR_RATIOS: Record<number, number> = {
  [-1]: -3.303,
  [0]: 0.0,
  [1]: 3.827,
  [2]: 2.360,
  [3]: 1.685,
  [4]: 1.312,
  [5]: 1.000,
  [6]: 0.793,
};
const FINAL_DRIVE = 3.545;

// Rapier Collision Groups (high 16 bits = membership, low 16 bits = filter)
const MASK_ROAD = 0x0001;    // Group 1: Drivable asphalt surface
const MASK_WALLS = 0x0002;   // Group 2: Outer guardrails, center divider & rear starting bay wall
const MASK_CHASSIS = 0x0004; // Group 3: R34 chassis rigid-body shell

const GROUPS_ROAD = (MASK_ROAD << 16) | 0xffff;
const GROUPS_WALLS = (MASK_WALLS << 16) | 0xffff;
const GROUPS_CHASSIS = (MASK_CHASSIS << 16) | (MASK_ROAD | MASK_WALLS);
// Wheel raycasts ONLY hit Group 1 (asphalt) and completely ignore Group 2 (barrier walls)!
const WHEEL_RAYCAST_GROUPS = (MASK_CHASSIS << 16) | MASK_ROAD;

/**
 * Programmatically builds continuous 3.5 m tall, 0.6 m thick barrier wall trimeshes
 * along scaled left shoulder (-8.5 * MAP_SCALE), right shoulder (+8.5 * MAP_SCALE), and center divider (0 m)
 * directly from scaled `splinePoints`, leaving an open drive-in gap at the Start Petrol Pump forecourt
 * and terminating cleanly before the End Overlook Turnaround Plaza!
 */
function buildSplineWallColliderTrimesh(
  splinePoints: [number, number, number][],
  pumpWallGapRange: [number, number],
  endWallCutoffIndex: number
): TrimeshBuffer {
  const n = Math.min(splinePoints.length, Math.max(2, endWallCutoffIndex + 1));
  if (n < 2) {
    return { vertices: new Float32Array(0), indices: new Uint32Array(0) };
  }

  const scaledOuter = 8.5 * MAP_SCALE;
  const wallOffsets = [
    { u: -scaledOuter, halfThick: 0.30, isUphillOuter: true },
    { u: scaledOuter, halfThick: 0.30, isUphillOuter: false },
    { u: 0.0, halfThick: 0.30 * MAP_SCALE, isUphillOuter: false },
  ];
  const yBot = -0.6;
  const yTop = 3.0;

  const verts: number[] = [];
  const idxs: number[] = [];

  const rightX = new Float32Array(n);
  const rightZ = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p0 = splinePoints[Math.max(0, i - 1)];
    const p1 = splinePoints[Math.min(n - 1, i + 1)];
    const fx = p1[0] - p0[0];
    const fz = p1[2] - p0[2];
    const len = Math.max(1e-5, Math.hypot(fx, fz));
    rightX[i] = -fz / len;
    rightZ[i] = fx / len;
  }

  const [gapStart, gapEnd] = pumpWallGapRange;

  for (const wall of wallOffsets) {
    const baseVertex = verts.length / 3;
    for (let i = 0; i < n; i++) {
      const p = splinePoints[i];
      const rx = rightX[i];
      const rz = rightZ[i];
      const uIn = wall.u - wall.halfThick;
      const uOut = wall.u + wall.halfThick;

      verts.push(p[0] + rx * uIn, p[1] + yBot, p[2] + rz * uIn);
      verts.push(p[0] + rx * uIn, p[1] + yTop, p[2] + rz * uIn);
      verts.push(p[0] + rx * uOut, p[1] + yTop, p[2] + rz * uOut);
      verts.push(p[0] + rx * uOut, p[1] + yBot, p[2] + rz * uOut);
    }

    for (let i = 0; i < n - 1; i++) {
      // Open drive-in/drive-out forecourt gap across the Start Petrol Pump apron!
      if (wall.isUphillOuter && i >= gapStart && i < gapEnd) {
        continue;
      }
      const r0 = baseVertex + i * 4;
      const r1 = baseVertex + (i + 1) * 4;
      idxs.push(r0 + 0, r0 + 1, r1 + 1, r0 + 0, r1 + 1, r1 + 0);
      idxs.push(r0 + 1, r0 + 2, r1 + 2, r0 + 1, r1 + 2, r1 + 1);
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

  // Stage 1 RB26DETT 6-Speed Getrag 233 + ATTESA E-TS PRO Dynamic AWD
  private gear = 1;
  private isManualGear = false;
  private shiftTimer = 0;
  private shiftCooldown = 0;
  private revMatchTimer = 0;
  private revMatchTargetRpm = IDLE_RPM;
  private rpm = IDLE_RPM;
  private boostBar = -0.30;
  private revLimiterCut = false;
  private attesaFrontSplit = 0.15; // 15% front / 85% rear default -> dynamically up to 45% front / 55% rear!

  private currentSteering = 0;
  private smoothedThrottle = 0;
  private smoothedBrake = 0;
  private smoothedHandbrake = 0;
  private rearDriftRelax = 1.0;
  private distanceMeters = 0;
  private flippedTimer = 0;
  private taillightGlow = 1.2;
  private impactJolt = 0;
  private shiftJolt = 0;
  private readonly wheelSpinAngles: [number, number, number, number] = [0, 0, 0, 0];
  private readonly wheelSpinsOut: [number, number, number, number] = [0, 0, 0, 0];
  private readonly wheelRadii: [number, number, number, number] = [
    R34_WHEEL_RADIUS,
    R34_WHEEL_RADIUS,
    R34_WHEEL_RADIUS,
    R34_WHEEL_RADIUS,
  ];

  private tuning: PhysicsTuningParams;
  private readonly splineSamples: [number, number, number, number, number, number][];

  // Zero-GC pre-allocated scratch vectors & quaternions
  private readonly prevPos = new THREE.Vector3();
  private readonly currPos = new THREE.Vector3();
  private readonly prevQuat = new THREE.Quaternion();
  private readonly currQuat = new THREE.Quaternion();
  private readonly chassisVel = new THREE.Vector3();
  private readonly chassisAngVel = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly scratchFwd = new THREE.Vector3();
  private readonly scratchUp = new THREE.Vector3();
  private readonly scratchRight = new THREE.Vector3();
  private readonly scratchRestoreAxis = new THREE.Vector3();
  private readonly preStepVel = new THREE.Vector3();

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
    boostBar: -0.30,
    gradePercent: 0,
    lateralSlip: 0,
    rearSlip: 0,
    wheelContactCount: 4,
    steeringAngle: 0,
    distanceKm: 0,
    impactJolt: 0,
    shiftJolt: 0,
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
    landmarkPhysics: LandmarkPhysicsData,
    heroCar: HeroCarRig,
    splineSamples: [number, number, number, number, number, number][],
    initialSpawn: SpawnPoint,
    initialTuning: PhysicsTuningParams
  ): Promise<VehiclePhysics> {
    await RAPIER.init();
    const instance = new VehiclePhysics(heroCar, splineSamples, initialTuning);
    instance.initWorld(roadCollider, splinePoints, startingBayCollider, landmarkPhysics, initialSpawn);
    return instance;
  }

  private initWorld(
    roadCollider: TrimeshBuffer,
    splinePoints: [number, number, number][],
    startingBayCollider: StartingBayColliderBox,
    landmarkPhysics: LandmarkPhysicsData,
    spawn: SpawnPoint
  ): void {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.integrationParameters.dt = FIXED_DT;

    const staticBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());

    // 1. Collision Group 1 (0x0001): Scaled Drivable Asphalt Trimesh + Petrol Forecourt & Overlook Plaza Decks
    const roadDesc = RAPIER.ColliderDesc.trimesh(roadCollider.vertices, roadCollider.indices)
      .setFriction(1.0)
      .setRestitution(0.0)
      .setCollisionGroups(GROUPS_ROAD);
    this.world.createCollider(roadDesc, staticBody);

    for (const deck of landmarkPhysics.drivableDecks) {
      if (deck.vertices.length === 0 || deck.indices.length === 0) continue;
      const deckDesc = RAPIER.ColliderDesc.trimesh(deck.vertices, deck.indices)
        .setFriction(1.0)
        .setRestitution(0.0)
        .setCollisionGroups(GROUPS_ROAD);
      this.world.createCollider(deckDesc, staticBody);
    }

    // 2. Collision Group 2 (0x0002): Scaled Continuous Barrier Walls (open at Petrol Pump forecourt & End Overlook)
    const wallMesh = buildSplineWallColliderTrimesh(
      splinePoints,
      landmarkPhysics.pumpWallGapRange,
      landmarkPhysics.endWallCutoffIndex
    );
    if (wallMesh.vertices.length > 0) {
      const wallDesc = RAPIER.ColliderDesc.trimesh(wallMesh.vertices, wallMesh.indices)
        .setFriction(0.15)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0.05)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups(GROUPS_WALLS);
      this.world.createCollider(wallDesc, staticBody);
    }

    // 2b. Collision Group 2: Solid Obstacle & Parapet Wall Colliders for Start Petrol Pump & End Overlook Plaza
    const wallQuat = new THREE.Quaternion();
    for (const box of landmarkPhysics.wallBoxes) {
      wallQuat.setFromAxisAngle(this.worldUp, box.rotationY);
      const desc = RAPIER.ColliderDesc.cuboid(
        box.halfExtents[0],
        box.halfExtents[1],
        box.halfExtents[2]
      )
        .setTranslation(box.center[0], box.center[1], box.center[2])
        .setRotation({ x: wallQuat.x, y: wallQuat.y, z: wallQuat.z, w: wallQuat.w })
        .setFriction(0.15)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0.05)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups(GROUPS_WALLS);
      this.world.createCollider(desc, staticBody);
    }

    for (const cyl of landmarkPhysics.wallCylinders) {
      const desc = RAPIER.ColliderDesc.cylinder(cyl.halfHeight, cyl.radius)
        .setTranslation(cyl.center[0], cyl.center[1], cyl.center[2])
        .setFriction(0.15)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0.05)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups(GROUPS_WALLS);
      this.world.createCollider(desc, staticBody);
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
      .setFriction(0.15)
      .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
      .setRestitution(0.05)
      .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
      .setCollisionGroups(GROUPS_WALLS);
    this.world.createCollider(bayDesc, staticBody);

    // 4. Dynamic 1,560 kg R34 GT-R V-Spec II Chassis:
    //    Low linearDamping (0.02) & angularDamping (0.35) so acceleration & 285 km/h top speed are never choked!
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setCanSleep(false)
      .setLinearDamping(0.02)
      .setAngularDamping(0.35)
      .setCcdEnabled(true);

    this.chassisBody = this.world.createRigidBody(bodyDesc);

    // Smooth chamfered/rounded hull (roundRadius: 0.12) with generous underbody clearance so it NEVER drags over hills!
    let chassisColliderDesc =
      this.heroCar.bodyHullPoints.length >= 12
        ? RAPIER.ColliderDesc.roundConvexHull(this.heroCar.bodyHullPoints, 0.12)
        : null;

    if (chassisColliderDesc) {
      chassisColliderDesc
        .setMass(0)
        .setFriction(0.18)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0.05)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups(GROUPS_CHASSIS);
      this.world.createCollider(chassisColliderDesc, this.chassisBody);
    } else {
      const lowerSill = RAPIER.ColliderDesc.roundCuboid(0.84, 0.22, 2.04, 0.12)
        .setTranslation(0, 0.62, 0.0)
        .setMass(0)
        .setFriction(0.18)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0.05)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups(GROUPS_CHASSIS);
      this.world.createCollider(lowerSill, this.chassisBody);

      const greenhouse = RAPIER.ColliderDesc.roundCuboid(0.64, 0.19, 0.92, 0.12)
        .setTranslation(0, 1.02, -0.20)
        .setMass(0)
        .setFriction(0.18)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0.05)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups(GROUPS_CHASSIS);
      this.world.createCollider(greenhouse, this.chassisBody);
    }

    // 1,560 kg R34 V-Spec II, balanced sports inertia, lowered COM (-0.28 m below geometric mid-body -> y = 0.16 m)
    this.chassisBody.setAdditionalMassProperties(
      R34_MASS_KG,
      { x: 0.0, y: 0.16, z: 0.06 },
      { x: 2580, y: 3120, z: 1420 },
      { x: 0, y: 0, z: 0, w: 1 },
      true
    );

    // 5. Raycast Suspension bound to exact R34 geometry (2.665 m WB, 1.54 m track, 0.325 m radius, >= 40,000 N max force)
    this.vehicle = this.world.createVehicleController(this.chassisBody);
    this.vehicle.indexUpAxis = 1;
    this.vehicle.setIndexForwardAxis = 2;

    const directionCs = { x: 0, y: -1, z: 0 };
    const axleCs = { x: -1, y: 0, z: 0 };

    const canonicalWheels = [
      { x: R34_TRACK_HALF, z: R34_WHEELBASE * 0.5 },
      { x: -R34_TRACK_HALF, z: R34_WHEELBASE * 0.5 },
      { x: R34_TRACK_HALF, z: -R34_WHEELBASE * 0.5 },
      { x: -R34_TRACK_HALF, z: -R34_WHEELBASE * 0.5 },
    ];

    for (let i = 0; i < 4; i++) {
      const corner = this.heroCar.wheelCorners[i];
      const wheelRadius = this.heroCar.hasSeparateWheels ? corner.radius : R34_WHEEL_RADIUS;
      this.wheelRadii[i] = wheelRadius;
      const connY = corner.restOffset.y + SUSPENSION_REST * 0.80;
      const connectionPoint = {
        x: this.heroCar.hasSeparateWheels ? corner.restOffset.x : canonicalWheels[i].x,
        y: connY,
        z: this.heroCar.hasSeparateWheels ? corner.restOffset.z : canonicalWheels[i].z,
      };
      this.vehicle.addWheel(
        connectionPoint,
        directionCs,
        axleCs,
        SUSPENSION_REST,
        wheelRadius
      );
      this.vehicle.setWheelMaxSuspensionTravel(i, 0.18);
      // >= 40,000 N per wheel so heavy compressions over E-75 crests never collapse suspension!
      this.vehicle.setWheelMaxSuspensionForce(i, 52000);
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
      this.vehicle.setWheelSideFrictionStiffness(i, isFront ? 1.85 : 1.72);
    }
  }

  public resetToSpawn(
    spawn: SpawnPoint,
    resetDistance = true,
    dropHeight = 0.04,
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
    this.revMatchTimer = 0;
    this.revMatchTargetRpm = IDLE_RPM;
    this.revLimiterCut = false;
    this.rpm = IDLE_RPM;
    this.boostBar = -0.30;
    this.attesaFrontSplit = 0.15;
    this.currentSteering = 0;
    this.smoothedThrottle = 0;
    this.smoothedBrake = 0;
    this.smoothedHandbrake = 0;
    this.rearDriftRelax = 1.0;
    this.flippedTimer = 0;
    this.impactJolt = 0;
    this.shiftJolt = 0;
    this.wheelSpinAngles[0] = 0;
    this.wheelSpinAngles[1] = 0;
    this.wheelSpinAngles[2] = 0;
    this.wheelSpinAngles[3] = 0;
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
    const laneOffset = 4.25 * MAP_SCALE * laneSign;

    const spawnYaw = direction === 'uphill' ? uphillYaw : uphillYaw + Math.PI;
    const gradeAngle = Math.atan((gradePct / 100.0) * (direction === 'uphill' ? 1.0 : -1.0));

    this.distanceMeters = direction === 'uphill' ? sMeters : Math.max(0, 6510 * MAP_SCALE - sMeters);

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
    if (this.gear < 6 && this.shiftCooldown <= 0) {
      this.gear = this.gear === -1 ? 1 : this.gear + 1;
      this.shiftTimer = 0.075;
      this.shiftCooldown = 0.16;
      this.shiftJolt = 0.85;
    }
  }

  private triggerDownshiftRevMatch(newGear: number, speedFwdMs: number): void {
    const newRatio = Math.abs(GEAR_RATIOS[newGear] ?? 3.827);
    const wheelOmega = Math.abs(speedFwdMs) / R34_WHEEL_RADIUS;
    const projectedRpm = (wheelOmega * newRatio * FINAL_DRIVE * 60) / (2 * Math.PI);
    this.revMatchTimer = 0.17;
    this.revMatchTargetRpm = THREE.MathUtils.clamp(
      Math.max(projectedRpm + 650, this.rpm + 900),
      IDLE_RPM + 1200,
      MAX_RPM - 140
    );
    this.shiftJolt = 0.65;
  }

  public shiftDown(): void {
    this.isManualGear = true;
    if (this.gear > -1 && this.shiftCooldown <= 0) {
      const currSpeed = this.vehicle.currentVehicleSpeed();
      if (this.gear === 1) {
        if (Math.abs(currSpeed) < 3.0) {
          this.gear = -1;
        }
      } else if (this.gear > 1) {
        this.gear -= 1;
        this.triggerDownshiftRevMatch(this.gear, currSpeed);
      }
      this.shiftTimer = 0.07;
      this.shiftCooldown = 0.16;
    }
  }

  private computeMaxSteerAngle(speedKmh: number): number {
    // Taper smoothly from 34 deg at low speed down to 7.5 deg at 240 km/h
    const t = Math.pow(THREE.MathUtils.clamp(speedKmh / 240, 0, 1), 0.78);
    return THREE.MathUtils.lerp(MAX_STEER_LOW_RAD, MAX_STEER_HIGH_RAD, t);
  }

  /**
   * Stage 1 RB26DETT 2.6L Inline-6 Twin-Turbo Torque Curve (480 HP / 530 Nm peak):
   *  - Immediate crisp response off the line, twin-turbos spooling hard past 3,400 RPM
   *  - Broad 530 Nm plateau across 4,200..6,800 RPM carrying 480 HP all the way to 8,200 RPM redline!
   *  - Calibrated for 0-100 km/h in ~3.8-4.0 s, fierce 160-220 km/h pull, and ~285 km/h top speed
   */
  private evaluateRB26Torque(rpm: number, boostBar: number): number {
    const r = THREE.MathUtils.clamp(rpm, IDLE_RPM, MAX_RPM);
    // Strong inline-6 off-boost torque + rapid twin-turbo hit from 3,000-4,400 RPM
    const baseCurve = 250 + THREE.MathUtils.smoothstep(r, 1200, 3200) * 115;
    const twinTurboSurge =
      THREE.MathUtils.smoothstep(r, 2900, 4400) *
      (1.0 - THREE.MathUtils.smoothstep(r, 7500, 8250) * 0.15) *
      125;
    const boostBonus = Math.max(0, boostBar) * 34; // +47 Nm at 1.4 BAR -> ~535 Nm peak!
    return (baseCurve + twinTurboSurge + boostBonus) * this.tuning.enginePower;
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
    rawSteerInput: number,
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

    const forwardVec = this.scratchFwd.set(0, 0, 1).applyQuaternion(q);
    const upVec = this.scratchUp.set(0, 1, 0).applyQuaternion(q);
    const rightVec = this.scratchRight.set(-1, 0, 0).applyQuaternion(q);

    const vFwd = this.chassisVel.dot(forwardVec);
    const vLat = this.chassisVel.dot(rightVec);
    const yawRate = this.chassisAngVel.dot(upVec);
    const rollRate = this.chassisAngVel.dot(forwardVec);
    const pitchRate = this.chassisAngVel.dot(rightVec);

    const horizLen = Math.max(0.25, Math.hypot(forwardVec.x, forwardVec.z));
    const gradePct = (forwardVec.y / horizLen) * 100.0;

    // 1. Clean Throttle / Brake / Reverse Resolution (GUARANTEED zero stuck brakes!)
    const clampedThrottle = THREE.MathUtils.clamp(rawThrottle, 0, 1);
    let targetThrottle = 0;
    let targetBrake = 0;

    if (!this.isManualGear) {
      if (this.gear >= 1) {
        if (rawBackward && clampedThrottle < 0.02) {
          if (vFwd > 1.2) {
            targetBrake = 1.0;
          } else {
            this.gear = -1;
            targetThrottle = 0.72;
          }
        } else if (clampedThrottle > 0.001) {
          targetThrottle = clampedThrottle;
          targetBrake = 0.0;
        }
      } else if (this.gear === -1) {
        if (clampedThrottle > 0.001) {
          if (vFwd < -1.0) {
            targetBrake = 1.0;
          } else {
            this.gear = 1;
            targetThrottle = clampedThrottle;
            targetBrake = 0.0;
          }
        } else if (rawBackward) {
          targetThrottle = 0.72;
          targetBrake = 0.0;
        }
      }
    } else {
      targetThrottle = clampedThrottle;
      targetBrake = rawBackward && clampedThrottle < 0.02 ? 1.0 : 0.0;
    }

    this.smoothedThrottle = THREE.MathUtils.lerp(
      this.smoothedThrottle,
      targetThrottle,
      1 - Math.exp(-dt * 26.0)
    );
    // Instant brake release whenever throttle > 0 so brakes NEVER stick!
    this.smoothedBrake =
      targetThrottle > 0.02
        ? 0.0
        : THREE.MathUtils.lerp(this.smoothedBrake, targetBrake, 1 - Math.exp(-dt * 28.0));
    this.smoothedHandbrake = rawHandbrake
      ? THREE.MathUtils.lerp(this.smoothedHandbrake, 1.0, 1 - Math.exp(-dt * 26.0))
      : THREE.MathUtils.lerp(this.smoothedHandbrake, 0.0, 1 - Math.exp(-dt * 34.0));
    if (!rawHandbrake && this.smoothedHandbrake < 0.02) {
      this.smoothedHandbrake = 0.0;
    }

    // 2. Getrag 233 6-Speed Close-Ratio Gearbox (upshift 7,950 RPM, aggressive downshift 4,400 RPM, redline 8,200 RPM)
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    this.revMatchTimer = Math.max(0, this.revMatchTimer - dt);
    if (this.shiftJolt > 0) {
      this.shiftJolt = Math.max(0, this.shiftJolt - dt / 0.14);
    }

    const activeRatio = GEAR_RATIOS[this.gear] ?? 3.827;
    const wheelOmega = Math.abs(vFwd) / R34_WHEEL_RADIUS;
    const wheelDrivenRpm =
      (wheelOmega * Math.abs(activeRatio) * FINAL_DRIVE * 60) / (2 * Math.PI);
    const launchSlipRpm = IDLE_RPM + this.smoothedThrottle * 3350;
    const blipRpm = this.revMatchTimer > 0 ? this.revMatchTargetRpm : 0;
    const targetRpm = Math.min(
      MAX_RPM + 80,
      Math.max(IDLE_RPM, wheelDrivenRpm, launchSlipRpm, blipRpm)
    );
    const rpmLerpRate = this.revMatchTimer > 0 ? 38.0 : 28.0;
    this.rpm = THREE.MathUtils.lerp(this.rpm, targetRpm, 1 - Math.exp(-dt * rpmLerpRate));

    if (!this.isManualGear && this.gear >= 1 && this.shiftCooldown <= 0) {
      const upshiftRpm = 7950;
      const downshiftRpm =
        4400 + (this.smoothedThrottle > 0.7 ? 380 : 0) + (this.smoothedBrake > 0.35 ? 450 : 0);

      if (this.gear < 6 && this.rpm >= upshiftRpm && vFwd > 5.0 && this.smoothedHandbrake < 0.2) {
        this.gear += 1;
        this.shiftTimer = 0.072;
        this.shiftCooldown = 0.24;
        this.shiftJolt = 0.85;
      } else if (this.gear > 1 && this.rpm < downshiftRpm) {
        const lowerRatio = GEAR_RATIOS[this.gear - 1];
        const projectedRpm = wheelDrivenRpm * (lowerRatio / Math.abs(activeRatio));
        if (projectedRpm < 7550) {
          this.gear -= 1;
          this.shiftTimer = 0.068;
          this.shiftCooldown = 0.24;
          this.triggerDownshiftRevMatch(this.gear, vFwd);
        }
      }
    }

    if (this.rpm >= MAX_RPM - 15) {
      this.revLimiterCut = true;
    } else if (this.rpm <= MAX_RPM - 180) {
      this.revLimiterCut = false;
    }

    // Stage 1 Twin-Turbo Boost Profile (-0.35 BAR vacuum -> +1.40 BAR full boost past 3,600 RPM)
    const spoolCurve = THREE.MathUtils.smoothstep(this.rpm, 2400, 4400);
    const desiredBoost =
      this.smoothedThrottle > 0.08 && this.shiftTimer <= 0
        ? -0.25 + this.smoothedThrottle * (0.35 + spoolCurve * 1.30)
        : -0.38;
    this.boostBar = THREE.MathUtils.lerp(
      this.boostBar,
      desiredBoost,
      1 - Math.exp(-dt * (desiredBoost > this.boostBar ? 6.8 : 11.0))
    );

    const effectiveThrottle =
      this.shiftTimer > 0 || this.revLimiterCut ? 0.0 : this.smoothedThrottle;
    const engineTorque = this.evaluateRB26Torque(this.rpm, this.boostBar) * effectiveThrottle;
    let totalWheelForce = (engineTorque * activeRatio * FINAL_DRIVE * 0.91) / R34_WHEEL_RADIUS;
    // ATTESA E-TS PRO 4-tire launch traction envelope (~0.93 g launch -> 0-100 km/h in ~3.8-4.0 s!)
    totalWheelForce = THREE.MathUtils.clamp(totalWheelForce, -10500, 14600);

    // Inline-6 engine braking on throttle lift-off
    if (this.smoothedThrottle < 0.04 && Math.abs(vFwd) > 1.5 && this.gear !== 0) {
      totalWheelForce +=
        -Math.sign(vFwd) * (160 + (this.rpm / MAX_RPM) * 520 * (Math.abs(activeRatio) / 2.36));
    }

    // 3. ATTESA E-TS PRO Dynamic AWD Split:
    //    Default 15% Front / 85% Rear -> shifts smoothly up to 45% Front / 55% Rear under hard launch or slip!
    const slipAngle = speedMs > 3.0 ? Math.atan2(vLat, Math.max(2.5, Math.abs(vFwd))) : 0;
    const absSlipDeg = THREE.MathUtils.radToDeg(Math.abs(slipAngle));

    const launchDemand =
      this.gear <= 2 && this.smoothedThrottle > 0.65 && speedKmh < 85
        ? 0.30 * (1 - speedKmh / 95)
        : 0;
    const slipDemand =
      !rawHandbrake && this.smoothedThrottle > 0.35
        ? THREE.MathUtils.smoothstep(absSlipDeg, 7.5, 22.0) * 0.28
        : 0;
    const targetFrontSplit = rawHandbrake
      ? 0.10
      : THREE.MathUtils.clamp(0.15 + Math.max(launchDemand, slipDemand), 0.15, 0.45);
    this.attesaFrontSplit = THREE.MathUtils.lerp(
      this.attesaFrontSplit,
      targetFrontSplit,
      1 - Math.exp(-dt * 12.0)
    );

    const frontPerWheel = Number.isFinite(totalWheelForce)
      ? (totalWheelForce * this.attesaFrontSplit) * 0.5
      : 0;
    const rearPerWheel =
      this.smoothedHandbrake > 0.25 || !Number.isFinite(totalWheelForce)
        ? 0
        : (totalWheelForce * (1.0 - this.attesaFrontSplit)) * 0.5;

    this.vehicle.setWheelEngineForce(0, frontPerWheel);
    this.vehicle.setWheelEngineForce(1, frontPerWheel);
    this.vehicle.setWheelEngineForce(2, rearPerWheel);
    this.vehicle.setWheelEngineForce(3, rearPerWheel);

    // 4. Speed-Sensitive Steering (34 deg -> 7.5 deg at 240 km/h) + Smart Drift Counter-Steer Assist
    const maxSteer = this.computeMaxSteerAngle(speedKmh);
    const clampedSteerInput = THREE.MathUtils.clamp(rawSteerInput, -1, 1);
    let targetSteer = clampedSteerInput * maxSteer;

    if (speedMs > 5.0 && absSlipDeg > 5.0) {
      const slideFactor = THREE.MathUtils.smoothstep(absSlipDeg, 5.0, 17.5);
      const isNeutral = Math.abs(clampedSteerInput) < 0.08;
      const assistGain = (isNeutral ? 0.60 : 0.30) * slideFactor;
      const counterSteer = THREE.MathUtils.clamp(
        -slipAngle * assistGain,
        -maxSteer * 0.74,
        maxSteer * 0.74
      );
      targetSteer = isNeutral
        ? counterSteer
        : THREE.MathUtils.clamp(targetSteer + counterSteer * 0.44, -maxSteer, maxSteer);
    }

    const steerTrackRate = Math.abs(clampedSteerInput) > 0.05 ? 18.5 : 23.0;
    this.currentSteering = THREE.MathUtils.lerp(
      this.currentSteering,
      targetSteer,
      1 - Math.exp(-dt * steerTrackRate)
    );

    const leftAck = this.currentSteering > 0 ? 1.04 : 0.96;
    const rightAck = this.currentSteering < 0 ? 1.04 : 0.96;
    this.vehicle.setWheelSteering(0, this.currentSteering * leftAck);
    this.vehicle.setWheelSteering(1, this.currentSteering * rightAck);

    // 5. Brembo 65/35 ABS Brakes (strictly 0 when accelerating!) + Playful Spacebar Drift Handbrake
    const maxBrakeImpulse = 148;
    const frontBrake =
      this.smoothedThrottle > 0.02 ? 0.0 : this.smoothedBrake * maxBrakeImpulse * this.tuning.brakeBias;
    const rearBrake =
      this.smoothedThrottle > 0.02
        ? 0.0
        : this.smoothedBrake * maxBrakeImpulse * (1.0 - this.tuning.brakeBias);
    const hbBrake = this.smoothedHandbrake > 0.02 ? this.smoothedHandbrake * 104 : 0.0;

    this.vehicle.setWheelBrake(0, frontBrake);
    this.vehicle.setWheelBrake(1, frontBrake);
    this.vehicle.setWheelBrake(2, Math.max(rearBrake, hbBrake));
    this.vehicle.setWheelBrake(3, Math.max(rearBrake, hbBrake));

    const powerOversteer =
      this.gear >= 1 &&
      this.gear <= 3 &&
      this.smoothedThrottle > 0.85 &&
      Math.abs(this.currentSteering) > 0.10 &&
      speedKmh > 42 &&
      speedKmh < 160
        ? 0.22 * ((this.smoothedThrottle - 0.85) / 0.15)
        : 0;
    const targetDriftRelax = rawHandbrake ? 0.34 : 1.0 - powerOversteer;
    this.rearDriftRelax = THREE.MathUtils.lerp(
      this.rearDriftRelax,
      targetDriftRelax,
      1 - Math.exp(-dt * (rawHandbrake ? 16.0 : 9.0))
    );
    for (const rw of [2, 3]) {
      this.vehicle.setWheelFrictionSlip(rw, this.tuning.rearGrip * this.rearDriftRelax);
      this.vehicle.setWheelSideFrictionStiffness(rw, 1.72 * this.rearDriftRelax);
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

    // 6. High-Bite Anti-Roll Bars + Pitch Damping (strictly clamped to [-8000, 8000] N + NaN-guarded!)
    const cFL = this.getNormalizedCompression(0);
    const cFR = this.getNormalizedCompression(1);
    const cRL = this.getNormalizedCompression(2);
    const cRR = this.getNormalizedCompression(3);

    const frontGrounded = this.vehicle.wheelIsInContact(0) || this.vehicle.wheelIsInContact(1);
    const rearGrounded = this.vehicle.wheelIsInContact(2) || this.vehicle.wheelIsInContact(3);

    let arbForce = 0;
    if (frontGrounded) arbForce += (cFL - cFR) * 7600;
    if (rearGrounded) arbForce += (cRL - cRR) * 7000;
    arbForce = THREE.MathUtils.clamp(Number.isFinite(arbForce) ? arbForce : 0, -8000, 8000);

    if (frontGrounded || rearGrounded) {
      const netRollTorqueImpulse = (arbForce - rollRate * 2100) * dt;
      const pitchDampImpulse = -pitchRate * 1150 * dt;
      const tx = forwardVec.x * netRollTorqueImpulse + rightVec.x * pitchDampImpulse;
      const ty = forwardVec.y * netRollTorqueImpulse + rightVec.y * pitchDampImpulse;
      const tz = forwardVec.z * netRollTorqueImpulse + rightVec.z * pitchDampImpulse;
      if (Number.isFinite(tx) && Number.isFinite(ty) && Number.isFinite(tz)) {
        this.chassisBody.applyTorqueImpulse({ x: tx, y: ty, z: tz }, true);
      }
    }

    // 7. High-Bite Lateral Cornering Grip, Brembo ABS Braking & Yaw-Stabilization
    if (grounded >= 2) {
      const gripNorm = (this.tuning.frontGrip + this.tuning.rearGrip) / 6.20;
      const pacejka = Math.sin(1.34 * Math.atan(10.2 * slipAngle));
      const driftCatch = THREE.MathUtils.smoothstep(absSlipDeg, 25, 39) * 0.92;
      const latStiffScale = THREE.MathUtils.lerp(0.30 + driftCatch, 1.0, this.rearDriftRelax);

      const latStabilizerForce = -pacejka * 16400 * gripNorm * groundRatio * latStiffScale;
      const maxCancelImpulse = Math.abs(vLat) * R34_MASS_KG * 0.58;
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

      if (this.smoothedBrake > 0.04 && this.smoothedThrottle < 0.02 && Math.abs(vFwd) > 0.8) {
        const absDecelForce = -Math.sign(vFwd) * this.smoothedBrake * 15600 * gripNorm * groundRatio;
        const absImp =
          Math.sign(absDecelForce) *
          Math.min(Math.abs(absDecelForce * dt), Math.abs(vFwd) * R34_MASS_KG * 0.58);
        this.chassisBody.applyImpulse(
          {
            x: forwardVec.x * absImp,
            y: forwardVec.y * absImp,
            z: forwardVec.z * absImp,
          },
          true
        );
      }

      const kinematicYaw = (vFwd / R34_WHEELBASE) * Math.tan(this.currentSteering * 0.95);
      const yawError = yawRate - kinematicYaw;
      const yawDampGain = THREE.MathUtils.lerp(1850, 4800, this.rearDriftRelax) * groundRatio;
      let yawTorqueImp = -yawError * yawDampGain * dt;

      if (
        (rawHandbrake || powerOversteer > 0.08) &&
        speedKmh > 28 &&
        Math.abs(this.currentSteering) > 0.04 &&
        absSlipDeg < 30
      ) {
        const kickScale = rawHandbrake ? 3600 : 1450 * (powerOversteer / 0.22);
        yawTorqueImp += Math.sign(this.currentSteering) * kickScale * (1 - absSlipDeg / 34) * dt;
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

    // 8. Speed-Scaled Aerodynamic Downforce + Realistic Cd ~0.34 Aero Drag (~285 km/h top speed, NaN-guarded)
    if (speedMs > 0.8 && Number.isFinite(speedMs)) {
      const clampedSpd = Math.min(speedMs, 110);
      const downforceMag = 0.44 * clampedSpd * clampedSpd;
      const rollingAndDrivetrain = (210 + 11.5 * clampedSpd) / Math.max(clampedSpd, 1.0);
      const totalDragOverV = AERO_DRAG_COEFF * clampedSpd + rollingAndDrivetrain;
      const ix = (-upVec.x * downforceMag - this.chassisVel.x * totalDragOverV) * dt;
      const iy = (-upVec.y * downforceMag - this.chassisVel.y * 0.14 * clampedSpd) * dt;
      const iz = (-upVec.z * downforceMag - this.chassisVel.z * totalDragOverV) * dt;
      if (Number.isFinite(ix) && Number.isFinite(iy) && Number.isFinite(iz)) {
        this.chassisBody.applyImpulse({ x: ix, y: iy, z: iz }, true);
      }
    }

    // 9. Soft Self-Righting Restoring Torque + Auto-Unflip
    if (upVec.y < 0.72) {
      const restoreAxis = this.scratchRestoreAxis.copy(upVec).cross(this.worldUp);
      const tiltSeverity = THREE.MathUtils.clamp((0.72 - upVec.y) / 0.72, 0, 1);
      const rightingStrength = 10800 * tiltSeverity;
      this.chassisBody.applyTorqueImpulse(
        {
          x: (restoreAxis.x * rightingStrength - this.chassisAngVel.x * 1050 * tiltSeverity) * dt,
          y: (restoreAxis.y * rightingStrength - this.chassisAngVel.y * 520 * tiltSeverity) * dt,
          z: (restoreAxis.z * rightingStrength - this.chassisAngVel.z * 1050 * tiltSeverity) * dt,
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

    // Record pre-step velocity so we can detect & stabilize sudden guardrail / barrier impacts
    this.preStepVel.copy(this.chassisVel);
    const preFwdSpeed = vFwd;

    this.world.step();

    // 10. Glancing Wall-Scrape Stabilization (zero pinball spinning, ~80% tangential glide, 0.18 s impact jolt)
    const postLv = this.chassisBody.linvel();
    const postAv = this.chassisBody.angvel();
    const dvx = postLv.x - this.preStepVel.x;
    const dvz = postLv.z - this.preStepVel.z;
    const deltaH = Math.hypot(dvx, dvz);

    if (deltaH > 1.85 && Number.isFinite(deltaH)) {
      const clampedYaw = THREE.MathUtils.clamp(postAv.y, -2.2, 2.2);
      const ax = postAv.x * 0.30;
      const az = postAv.z * 0.30;
      if (Number.isFinite(ax) && Number.isFinite(clampedYaw) && Number.isFinite(az)) {
        this.chassisBody.setAngvel({ x: ax, y: clampedYaw, z: az }, true);
      }

      const postFwd = postLv.x * forwardVec.x + postLv.y * forwardVec.y + postLv.z * forwardVec.z;
      const postLat = postLv.x * rightVec.x + postLv.y * rightVec.y + postLv.z * rightVec.z;
      const dampedLat = postLat * 0.35;
      const glideFwd =
        Math.abs(preFwdSpeed) > 3.5 && Math.sign(postFwd) === Math.sign(preFwdSpeed)
          ? Math.sign(preFwdSpeed) * Math.max(Math.abs(postFwd), Math.abs(preFwdSpeed) * 0.80)
          : postFwd * 0.85;

      const vx = forwardVec.x * glideFwd + rightVec.x * dampedLat;
      const vy = Math.min(postLv.y, 1.2);
      const vz = forwardVec.z * glideFwd + rightVec.z * dampedLat;
      if (Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz)) {
        this.chassisBody.setLinvel({ x: vx, y: vy, z: vz }, true);
      }

      const impactSeverity = THREE.MathUtils.clamp((deltaH - 1.5) / 8.5, 0.24, 1.0);
      if (impactSeverity > this.impactJolt) {
        this.impactJolt = impactSeverity;
      }
    } else if (Math.abs(postAv.y) > 2.4 && Number.isFinite(postAv.y)) {
      this.chassisBody.setAngvel(
        {
          x: postAv.x * 0.6,
          y: THREE.MathUtils.clamp(postAv.y, -2.2, 2.2),
          z: postAv.z * 0.6,
        },
        true
      );
    } else if (!Number.isFinite(postLv.x) || !Number.isFinite(postAv.y)) {
      // Emergency NaN recovery guard: zero velocities instead of stalling Rapier
      this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }

    if (this.impactJolt > 0) {
      this.impactJolt = Math.max(0, this.impactJolt - dt / 0.18);
    }

    // Integrate wheel angular velocities so tires + Nismo rims + brake discs spin smoothly
    const frontBrakeLock = 1.0 - this.smoothedBrake * 0.28;
    const rearLaunchSlip =
      this.gear === 1 && effectiveThrottle > 0.72 && Math.abs(vFwd) < 16
        ? (effectiveThrottle - 0.72) * 14.0
        : 0.0;

    for (let i = 0; i < 4; i++) {
      const r = this.wheelRadii[i];
      const omega =
        i < 2
          ? (vFwd / r) * frontBrakeLock
          : this.smoothedHandbrake > 0.25
            ? 0
            : vFwd / r + Math.sign(vFwd || 1) * rearLaunchSlip;
      this.wheelSpinAngles[i] = (this.wheelSpinAngles[i] + omega * dt) % (Math.PI * 2000);
    }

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
    const revMatchAudioPulse = this.revMatchTimer > 0 ? 0.62 * (this.revMatchTimer / 0.17) : 0;

    // Mutate telemetry in-place (zero per-substep heap allocations!)
    const tel = this.telemetry;
    tel.speedKmh = speedKmh;
    tel.rpm = this.rpm;
    tel.maxRpm = MAX_RPM;
    tel.gear = this.gear;
    tel.isManualGear = this.isManualGear;
    tel.throttle = Math.max(this.smoothedThrottle, revMatchAudioPulse);
    tel.brake = this.smoothedBrake;
    tel.handbrake = this.smoothedHandbrake;
    tel.boostBar = this.boostBar;
    tel.gradePercent = gradePct;
    tel.lateralSlip = Math.max(latSlipRatio, rearSlip * 0.85);
    tel.rearSlip = rearSlip;
    tel.wheelContactCount = grounded;
    tel.steeringAngle = this.currentSteering;
    tel.distanceKm = this.distanceMeters / 1000.0;
    tel.isRecovering = this.flippedTimer > 0.4;
    tel.impactJolt = this.impactJolt;
    tel.shiftJolt = this.shiftJolt;
  }

  public update(
    frameDt: number,
    inputs: {
      forward: boolean;
      throttle?: number;
      backward: boolean;
      left: boolean;
      right: boolean;
      steerInput?: number;
      handbrake: boolean;
    },
    activeDirection: SpawnDirection = 'uphill'
  ): VehicleTelemetry {
    const clampedDt = Math.min(frameDt, 0.05);
    this.accumulator += clampedDt;
    const rawThrottle = inputs.throttle !== undefined ? inputs.throttle : inputs.forward ? 1.0 : 0.0;
    const rawSteerInput =
      inputs.steerInput !== undefined
        ? inputs.steerInput
        : (inputs.left ? 1 : 0) - (inputs.right ? 1 : 0);

    // Strict max 2 substeps per frame so low FPS can NEVER trigger a spiral-of-death tab freeze!
    let substeps = 0;
    while (this.accumulator >= FIXED_DT && substeps < 2) {
      this.prevPos.copy(this.currPos);
      this.prevQuat.copy(this.currQuat);

      this.stepSingleSubstep(
        FIXED_DT,
        rawThrottle,
        inputs.backward,
        rawSteerInput,
        inputs.handbrake,
        activeDirection
      );

      const t = this.chassisBody.translation();
      const r = this.chassisBody.rotation();
      if (Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.z)) {
        this.currPos.set(t.x, t.y, t.z);
        this.currQuat.set(r.x, r.y, r.z, r.w);
      }

      this.accumulator -= FIXED_DT;
      substeps++;
    }

    if (substeps === 2 && this.accumulator > FIXED_DT) {
      this.accumulator = FIXED_DT;
    }

    const alpha = THREE.MathUtils.clamp(this.accumulator / FIXED_DT, 0, 1);
    this.syncVisualRig(alpha);
    return this.telemetry;
  }

  private syncVisualRig(alpha: number): void {
    const chassisRoot = this.heroCar.chassisRoot;
    chassisRoot.position.lerpVectors(this.prevPos, this.currPos, alpha);
    chassisRoot.quaternion.slerpQuaternions(this.prevQuat, this.currQuat, alpha);

    for (let i = 0; i < 4; i++) {
      const corner = this.heroCar.wheelCorners[i];
      const conn = this.vehicle.wheelChassisConnectionPointCs(i);
      const suspLen = this.vehicle.wheelSuspensionLength(i) ?? SUSPENSION_REST * 0.80;
      const steer = i < 2 ? (this.vehicle.wheelSteering(i) ?? 0) : 0;

      if (conn) {
        corner.steerPivot.position.set(conn.x, conn.y - suspLen, conn.z);
      } else {
        corner.steerPivot.position.copy(corner.restOffset);
      }
      corner.steerPivot.rotation.set(0, steer, 0);
      corner.spinPivot.rotation.x = this.wheelSpinAngles[i];
    }

    // Real R34 `red_glass` classic quad round taillights: 1.2 running -> 3.0 braking/handbrake
    const isBraking = this.telemetry.brake > 0.08 || this.telemetry.handbrake > 0.2;
    const targetBrakeGlow = isBraking ? 3.0 : 1.2;
    this.taillightGlow = THREE.MathUtils.lerp(this.taillightGlow, targetBrakeGlow, 0.24);
    for (const bm of this.heroCar.brakelightMaterials) {
      bm.emissiveIntensity = this.taillightGlow;
    }
  }

  public getWheelSpinAngles(): [number, number, number, number] {
    this.wheelSpinsOut[0] = this.wheelSpinAngles[0];
    this.wheelSpinsOut[1] = this.wheelSpinAngles[1];
    this.wheelSpinsOut[2] = this.wheelSpinAngles[2];
    this.wheelSpinsOut[3] = this.wheelSpinAngles[3];
    return this.wheelSpinsOut;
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
