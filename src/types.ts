/**
 * Uniform E-75 map scale factor relative to the 1:1 4.60 m R34 GT-R:
 * Raw single carriageway measures ~7.9 m barrier-to-barrier; scaling uniformly by 1.45x
 * produces a true ~11.45 m Pakistani dual-lane motorway carriageway + shoulders
 * and expands the Charra Pani -> Ghora Gali route from 6.51 km to 9.44 km.
 */
export const MAP_SCALE = 1.45;

export interface StaticBoxCollider {
  center: [number, number, number];
  rotationY: number;
  halfExtents: [number, number, number];
}

export interface StaticCylinderCollider {
  center: [number, number, number];
  halfHeight: number;
  radius: number;
}

export interface LandmarkPhysicsData {
  /** Extra Group 1 (drivable road surface) trimesh buffers (petrol forecourt & overlook plaza deck) */
  drivableDecks: { vertices: Float32Array; indices: Uint32Array }[];
  /** Extra Group 2 (solid barrier/building) oriented box colliders */
  wallBoxes: StaticBoxCollider[];
  /** Extra Group 2 (solid cylinder) obstacle colliders (center planter island, etc.) */
  wallCylinders: StaticCylinderCollider[];
  /** Spline station index range [startIdx, endIdx] where outer +X guardrail wall opens into the Petrol Pump forecourt */
  pumpWallGapRange: [number, number];
  /** Spline station index where spline barrier walls end so cars enter the End Overlook Turnaround Plaza cleanly */
  endWallCutoffIndex: number;
  /** Exact world-space Finish Gantry trigger anchor & forward tangent */
  finishGantryPos: [number, number, number];
  finishGantryForward: [number, number, number];
}

export interface PlacementTransform {
  position: [number, number, number];
  yaw: number;
  scale: number;
  tilt?: [number, number];
  bulb?: [number, number, number];
  chunkIndex?: number;
}

export interface SpawnPoint {
  position: [number, number, number];
  yaw: number;
  pitch: number;
}

export interface E75PlacementsData {
  chunkSize?: number;
  chunkCount?: number;
  uphillSpawn: SpawnPoint;
  downhillSpawn: SpawnPoint;
  /** Exact 4 m road centerline points [x, y, z] in glTF Y-up coordinates */
  splinePoints?: [number, number, number][];
  chir_pine_tall_a: PlacementTransform[];
  chir_pine_tall_b: PlacementTransform[];
  chir_pine_young_c: PlacementTransform[];
  deodar_cedar_a: PlacementTransform[];
  hillside_shrub_a: PlacementTransform[];
  guardrail_post: PlacementTransform[];
  guardrail_reflector_l: PlacementTransform[];
  guardrail_reflector_r: PlacementTransform[];
  antiglare_blade: PlacementTransform[];
  median_reflector: PlacementTransform[];
  cliff_rock_a: PlacementTransform[];
  cliff_rock_b: PlacementTransform[];
  cliff_rock_c: PlacementTransform[];
  highway_lamp: PlacementTransform[];
  chevron_board: PlacementTransform[];
  cats_eye_red: PlacementTransform[];
  cats_eye_white: PlacementTransform[];
  /** [x, y, z, intensity] in Three.js Y-up coordinates */
  villageLights: [number, number, number, number][];
  /** [x, y, z, sMeters, gradePct, uphillYaw] every 8 meters along E-75 */
  splineSamples: [number, number, number, number, number, number][];
}

export interface VehicleTelemetry {
  speedKmh: number;
  rpm: number;
  maxRpm: number;
  gear: number; // -1 = R, 0 = N, 1..6 = forward gears
  isManualGear: boolean;
  throttle: number;
  brake: number;
  handbrake: number;
  boostBar: number;
  gradePercent: number;
  lateralSlip: number;
  rearSlip: number;
  wheelContactCount: number;
  steeringAngle: number;
  distanceKm: number;
  isRecovering?: boolean;
  /** Subtle barrier impact camera jolt (0..1, decays cleanly over 0.18 s) */
  impactJolt?: number;
  /** Punchy gear-change camera jolt (0..1, decays cleanly over 0.14 s) */
  shiftJolt?: number;
}

export interface PhysicsTuningParams {
  suspensionStiffness: number;
  dampingCompression: number;
  dampingRelaxation: number;
  frontGrip: number;
  rearGrip: number;
  brakeBias: number;
  enginePower: number;
  fogDensity: number;
  motionBlurEnabled: boolean;
  bloomEnabled: boolean;
  renderScale: number;
}

export type CameraMode = 'chase' | 'cockpit' | 'bumper' | 'orbit';

export type SpawnDirection = 'uphill' | 'downhill';
