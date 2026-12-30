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
