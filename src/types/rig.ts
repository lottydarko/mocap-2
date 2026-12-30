export type ModelFormat = 'glb' | 'gltf' | 'fbx' | 'zip';

export type PuppetMouthShape = 'closed' | 'small' | 'open' | 'wide' | 'O' | 'teeth';

export const PUPPET_MOUTH_SHAPES: PuppetMouthShape[] = [
  'closed',
  'small',
  'open',
  'wide',
  'O',
  'teeth',
];

export const MOUTH_SHAPE_LABELS: Record<PuppetMouthShape, string> = {
  closed: 'Closed',
  small: 'Small',
  open: 'Open',
  wide: 'Wide',
  O: 'O',
  teeth: 'Teeth',
};

export const MOUTH_SHAPE_HINTS: Record<PuppetMouthShape, string> = {
  closed: 'M · B · P · rest',
  small: 'UH · IH · gentle',
  open: 'A · AH · vowel',
  wide: 'E · I · smile',
  O: 'O · U · W',
  teeth: 'F · V · S · Z · TH',
};

export type RigTab = 'models' | 'trace' | 'mouth' | 'mocap' | 'export';

export type CameraPreset = 'full' | 'face' | 'mouth' | 'profile' | 'cutaway';

export interface Point2D {
  x: number; // normalized 0..1 relative to snapshot image
  y: number; // normalized 0..1 relative to snapshot image
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface FaceLandmarks2D {
  source: 'mediapipe' | 'manual';
  leftBrow: Point2D[];
  rightBrow: Point2D[];
  leftEye: Point2D[];
  rightEye: Point2D[];
  noseTip: Point2D;
  noseBridge: Point2D[];
  outerLips: Point2D[];
  innerLips: Point2D[];
  /** Complete closed shape of the upper lip (outer crest -> inner opening -> closed) */
  upperLipShape?: Point2D[];
  /** Complete closed shape of the lower lip (inner opening -> lower border -> closed) */
  lowerLipShape?: Point2D[];
  leftCorner: Point2D;
  rightCorner: Point2D;
  upperLipCenter: Point2D;
  lowerLipCenter: Point2D;
  /** Editable slit parting opening line control points (ordered left -> right) */
  slitCurve: Point2D[];
}

export interface BoneMapping {
  head: string | null;
  neck: string | null;
  jaw: string | null;
  useSyntheticBones: boolean;
  leftShoulder?: string | null;
  leftArm?: string | null;
  leftForeArm?: string | null;
  rightShoulder?: string | null;
  rightArm?: string | null;
  rightForeArm?: string | null;
}

export interface MouthStyleConfig {
  mode: 'slit-and-pocket' | 'swap-only';
  widthScale: number;
  heightScale: number;
  depthOffset: number;
  pocketDepth: number;
  lipThickness: number;
  curveBend: number;
  jawPivotDrop: number;
  jawOpenAngleDeg: number;
  lipColor: string;
  collarColor: string;
  cavityColor: string;
  tongueColor: string;
  teethColor: string;
  useStencilCutout: boolean;
  showPocketInterior: boolean;
  mandibleHingeEnabled?: boolean;
}

export interface MocapCalibration {
  closedBaseline: number;
  maxOpenDelta: number;
  jawGain: number;
  headGain: number;
  neckSplit: number; // 0..0.7 share of head rotation pushed to neck bone
  smoothing: number; // 0.05..0.95
  invertJaw: boolean;
  mirrorYaw: boolean;
  browGain?: number; // 0..2.0 eyebrow muscle gain
  gazeGain?: number; // 0..2.0 iris/pupil tracking gain
  microGain?: number; // 0..2.0 cheek/nose/furrow microexpression gain
  armGain?: number; // 0..2.0 arm tracking gain
  trackArms?: boolean; // enable MediaPipe PoseLandmarker arm tracking
  neutralBrowRatio?: number; // calibrated mid-brow height / eyeDist
  neutralFurrowRatio?: number; // calibrated inner-brow gap / eyeDist
  neutralGazeY?: number; // calibrated vertical iris resting offset
  neutralEar?: number; // calibrated open-eye EAR
}

export interface LipSyncCue {
  id: string;
  label: string;
  shape: PuppetMouthShape;
  jawOpen: number;
  startMs: number;
  durationMs: number;
}

export type EmotionId =
  | 'neutral'
  | 'happy'
  | 'excited'
  | 'sad'
  | 'angry'
  | 'fearful'
  | 'surprised'
  | 'disgusted'
  | 'skeptical'
  | 'sleepy';

export type EyeBehaviorMode = 'manual' | 'focus' | 'reading' | 'scanning' | 'shy' | 'darting';

export interface EyeMovementRange {
  mode: EyeBehaviorMode;
  rangeX: number; // 0..1 max horizontal gaze travel
  rangeY: number; // 0..1 max vertical gaze travel
  blinkRatePerMin: number; // 0..36 blinks/min
  saccadeRate: number; // 0..1 frequency of autonomous glances
  pupilReactivity: number; // 0..1 dilation responsiveness
}

export interface EmotionCue {
  id: string;
  emotion: EmotionId;
  intensity: number; // 0..1.5
  durationSec: number; // 0.3..10
}

export interface EmotionDirectorConfig {
  activeEmotion: EmotionId;
  intensity: number;
  transitionSec: number;
  autoLife: boolean;
  eyeRange: EyeMovementRange;
  sequence: EmotionCue[];
}

export interface RigConfig {
  version: number;
  frontRotationYDeg: number;
  modelScaleMultiplier: number;
  landmarks: FaceLandmarks2D | null;
  /** Computed/projected 3D anchor center for the slit aperture in normalized model space */
  slitAnchor3D: Point3D | null;
  slitNormal3D: Point3D | null;
  slitWidth3D: number;
  slitCurve3D: Point3D[];
  /** Optional wrapped 3D eyelid contour traces (left & right eyes) */
  leftEyeAnchor3D?: Point3D | null;
  leftEyeNormal3D?: Point3D | null;
  leftEyeWidth3D?: number;
  leftEyeCurve3D?: Point3D[];
  rightEyeAnchor3D?: Point3D | null;
  rightEyeNormal3D?: Point3D | null;
  rightEyeWidth3D?: number;
  rightEyeCurve3D?: Point3D[];
  /** Optional wrapped 3D eyebrow anchors & curves for brow muscle deformation */
  leftBrowAnchor3D?: Point3D | null;
  leftBrowWidth3D?: number;
  leftBrowCurve3D?: Point3D[];
  rightBrowAnchor3D?: Point3D | null;
  rightBrowWidth3D?: number;
  rightBrowCurve3D?: Point3D[];
  eyelidColor?: string;
  irisColor?: string;
  enableFaceMuscles?: boolean;
  enablePupilOverlay?: boolean;
  enableArmRig?: boolean;
  emotionDirector?: EmotionDirectorConfig;
  boneMap: BoneMapping;
  mouthStyle: MouthStyleConfig;
  mocap: MocapCalibration;
  detectedMorphCount: number;
  morphsLocked: boolean;
  snapshotDataUrl: string | null;
  snapshotBounds: {
    center: Point3D;
    width: number;
    height: number;
    camZ: number;
  } | null;
  lastShape: PuppetMouthShape;
  lipSyncText: string;
  lipSyncWpm: number;
}

export interface StoredModelRecord {
  id: string;
  name: string;
  fileName: string;
  format: ModelFormat;
  sizeBytes: number;
  uploadedAt: number;
  updatedAt: number;
  thumbnailDataUrl: string | null;
  buffer: ArrayBuffer;
  rig: RigConfig;
}

export interface BonePoseState {
  headYaw: number; // radians
  headPitch: number;
  headRoll: number;
  jawOpen: number; // 0..1 normalized aperture
  activeShape: PuppetMouthShape;
  leftBlink?: number; // 0..1 eyelid closure
  rightBlink?: number;
  squint?: number; // 0..1 lower-lid raise
  eyeWide?: number; // 0..1 upper-lid lift (alert/surprise)
  gazeX?: number; // -1 (left) .. +1 (right)
  gazeY?: number; // -1 (down) .. +1 (up)
  pupilDilation?: number; // 0 (constricted) .. 0.5 (neutral) .. 1 (dilated)
  leftBrowRaise?: number; // -1 (lower) .. +1 (raise)
  rightBrowRaise?: number; // -1 .. +1
  browFurrow?: number; // 0..1 corrugator inner knit
  browArch?: number; // -1 (sad inner tilt) .. +1 (arched surprise)
  cheekRaise?: number; // 0..1 Duchenne micro-squint / cheek lift
  noseScrunch?: number; // 0..1 micro nose wrinkle
  leftArmRaise?: number; // -1 (down against body) .. 0 (neutral) .. +1 (raised high)
  leftArmForward?: number; // -1 (back) .. +1 (forward toward camera)
  leftElbowBend?: number; // 0 (straight) .. 1 (bent ~120 deg)
  rightArmRaise?: number; // -1 .. +1
  rightArmForward?: number; // -1 .. +1
  rightElbowBend?: number; // 0..1
}

export function createDefaultMouthStyle(): MouthStyleConfig {
  return {
    mode: 'slit-and-pocket',
    widthScale: 1.0,
    heightScale: 1.0,
    depthOffset: 0.002,
    pocketDepth: 0.036,
    lipThickness: 0.007,
    curveBend: 0.0,
    jawPivotDrop: 0.045,
    jawOpenAngleDeg: 14,
    lipColor: '#8d4c4c',
    collarColor: '#c9a68f',
    cavityColor: '#120508',
    tongueColor: '#b84b58',
    teethColor: '#e4ddd0',
    useStencilCutout: true,
    showPocketInterior: true,
    mandibleHingeEnabled: true,
  };
}

export function createDefaultMocapCalibration(): MocapCalibration {
  return {
    closedBaseline: 0.02,
    maxOpenDelta: 0.16,
    jawGain: 1.0,
    headGain: 1.0,
    neckSplit: 0.35,
    smoothing: 0.25,
    invertJaw: false,
    mirrorYaw: true,
    browGain: 1.0,
    gazeGain: 1.0,
    microGain: 1.0,
    armGain: 1.0,
    trackArms: true,
  };
}

export function createDefaultRigConfig(): RigConfig {
  return {
    version: 1,
    frontRotationYDeg: 0,
    modelScaleMultiplier: 1,
    landmarks: null,
    slitAnchor3D: null,
    slitNormal3D: null,
    slitWidth3D: 0.12,
    slitCurve3D: [],
    boneMap: {
      head: null,
      neck: null,
      jaw: null,
      useSyntheticBones: false,
    },
    mouthStyle: createDefaultMouthStyle(),
    mocap: createDefaultMocapCalibration(),
    detectedMorphCount: 0,
    morphsLocked: true,
    snapshotDataUrl: null,
    snapshotBounds: null,
    lastShape: 'closed',
    lipSyncText: 'Hello world! Watch my puppet mouth swap cleanly.',
    lipSyncWpm: 145,
  };
}

export function createDefaultManualLandmarks(): FaceLandmarks2D {
  return {
    source: 'manual',
    leftBrow: [
      { x: 0.31, y: 0.35 },
      { x: 0.37, y: 0.33 },
      { x: 0.43, y: 0.345 },
    ],
    rightBrow: [
      { x: 0.57, y: 0.345 },
      { x: 0.63, y: 0.33 },
      { x: 0.69, y: 0.35 },
    ],
    leftEye: [
      { x: 0.33, y: 0.42 },
      { x: 0.38, y: 0.402 },
      { x: 0.43, y: 0.42 },
      { x: 0.38, y: 0.438 },
    ],
    rightEye: [
      { x: 0.57, y: 0.42 },
      { x: 0.62, y: 0.402 },
      { x: 0.67, y: 0.42 },
      { x: 0.62, y: 0.438 },
    ],
    noseBridge: [
      { x: 0.5, y: 0.42 },
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.57 },
    ],
    noseTip: { x: 0.5, y: 0.585 },
    outerLips: [
      { x: 0.39, y: 0.715 },
      { x: 0.445, y: 0.694 },
      { x: 0.5, y: 0.7 },
      { x: 0.555, y: 0.694 },
      { x: 0.61, y: 0.715 },
      { x: 0.555, y: 0.744 },
      { x: 0.5, y: 0.75 },
      { x: 0.445, y: 0.744 },
    ],
    innerLips: [
      { x: 0.4, y: 0.715 },
      { x: 0.45, y: 0.712 },
      { x: 0.5, y: 0.713 },
      { x: 0.55, y: 0.712 },
      { x: 0.6, y: 0.715 },
      { x: 0.55, y: 0.72 },
      { x: 0.5, y: 0.721 },
      { x: 0.45, y: 0.72 },
    ],
    leftCorner: { x: 0.39, y: 0.715 },
    rightCorner: { x: 0.61, y: 0.715 },
    upperLipCenter: { x: 0.5, y: 0.706 },
    lowerLipCenter: { x: 0.5, y: 0.733 },
    upperLipShape: [
      { x: 0.39, y: 0.715 },
      { x: 0.43, y: 0.699 },
      { x: 0.47, y: 0.692 },
      { x: 0.5, y: 0.699 },
      { x: 0.53, y: 0.692 },
      { x: 0.57, y: 0.699 },
      { x: 0.61, y: 0.715 },
      { x: 0.555, y: 0.716 },
      { x: 0.5, y: 0.717 },
      { x: 0.445, y: 0.716 },
    ],
    lowerLipShape: [
      { x: 0.39, y: 0.715 },
      { x: 0.445, y: 0.716 },
      { x: 0.5, y: 0.717 },
      { x: 0.555, y: 0.716 },
      { x: 0.61, y: 0.715 },
      { x: 0.565, y: 0.742 },
      { x: 0.5, y: 0.75 },
      { x: 0.435, y: 0.742 },
    ],
    slitCurve: [
      { x: 0.39, y: 0.715 },
      { x: 0.445, y: 0.716 },
      { x: 0.5, y: 0.717 },
      { x: 0.555, y: 0.716 },
      { x: 0.61, y: 0.715 },
    ],
  };
}
