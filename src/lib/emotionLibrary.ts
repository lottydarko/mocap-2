import type {
  BonePoseState,
  EmotionCue,
  EmotionDirectorConfig,
  EmotionId,
  EyeBehaviorMode,
  EyeMovementRange,
  PuppetMouthShape,
} from '../types/rig';

export interface EmotionPresetDef {
  id: EmotionId;
  label: string;
  hint: string;
  accent: string;
  mouthShape: PuppetMouthShape;
  jawOpen: number;
  headPitch: number;
  headYaw: number;
  headRoll: number;
  leftBlink: number;
  rightBlink: number;
  squint: number;
  eyeWide: number;
  gazeX: number;
  gazeY: number;
  pupilDilation: number;
  leftBrowRaise: number;
  rightBrowRaise: number;
  browFurrow: number;
  browArch: number;
  cheekRaise: number;
  noseScrunch: number;
  leftArmRaise: number;
  leftArmForward: number;
  leftElbowBend: number;
  rightArmRaise: number;
  rightArmForward: number;
  rightElbowBend: number;
}

export const EMOTION_PRESETS: Record<EmotionId, EmotionPresetDef> = {
  neutral: {
    id: 'neutral',
    label: 'Neutral',
    hint: 'Calm relaxed rest',
    accent: '#94a3b8',
    mouthShape: 'closed',
    jawOpen: 0,
    headPitch: 0,
    headYaw: 0,
    headRoll: 0,
    leftBlink: 0,
    rightBlink: 0,
    squint: 0,
    eyeWide: 0,
    gazeX: 0,
    gazeY: 0,
    pupilDilation: 0.5,
    leftBrowRaise: 0,
    rightBrowRaise: 0,
    browFurrow: 0,
    browArch: 0,
    cheekRaise: 0,
    noseScrunch: 0,
    leftArmRaise: 0,
    leftArmForward: 0,
    leftElbowBend: 0,
    rightArmRaise: 0,
    rightArmForward: 0,
    rightElbowBend: 0,
  },
  happy: {
    id: 'happy',
    label: 'Happy',
    hint: 'Warm Duchenne smile',
    accent: '#34d399',
    mouthShape: 'wide',
    jawOpen: 0.36,
    headPitch: -0.05,
    headYaw: 0,
    headRoll: 0.06,
    leftBlink: 0,
    rightBlink: 0,
    squint: 0.38,
    eyeWide: 0,
    gazeX: 0,
    gazeY: 0.04,
    pupilDilation: 0.66,
    leftBrowRaise: 0.28,
    rightBrowRaise: 0.28,
    browFurrow: 0,
    browArch: 0.2,
    cheekRaise: 0.85,
    noseScrunch: 0.14,
    leftArmRaise: 0.12,
    leftArmForward: 0.15,
    leftElbowBend: 0.25,
    rightArmRaise: 0.12,
    rightArmForward: 0.15,
    rightElbowBend: 0.25,
  },
  excited: {
    id: 'excited',
    label: 'Excited',
    hint: 'Open joy + raised brows',
    accent: '#f59e0b',
    mouthShape: 'open',
    jawOpen: 0.72,
    headPitch: -0.08,
    headYaw: 0,
    headRoll: -0.04,
    leftBlink: 0,
    rightBlink: 0,
    squint: 0.16,
    eyeWide: 0.58,
    gazeX: 0,
    gazeY: 0.12,
    pupilDilation: 0.86,
    leftBrowRaise: 0.76,
    rightBrowRaise: 0.76,
    browFurrow: 0,
    browArch: 0.48,
    cheekRaise: 0.82,
    noseScrunch: 0.12,
    leftArmRaise: 0.65,
    leftArmForward: 0.38,
    leftElbowBend: 0.55,
    rightArmRaise: 0.65,
    rightArmForward: 0.38,
    rightElbowBend: 0.55,
  },
  sad: {
    id: 'sad',
    label: 'Sad',
    hint: 'Inner brow lift, low gaze',
    accent: '#60a5fa',
    mouthShape: 'closed',
    jawOpen: 0.04,
    headPitch: 0.14,
    headYaw: -0.05,
    headRoll: 0.1,
    leftBlink: 0.22,
    rightBlink: 0.22,
    squint: 0.12,
    eyeWide: 0,
    gazeX: -0.1,
    gazeY: -0.36,
    pupilDilation: 0.4,
    leftBrowRaise: 0.24,
    rightBrowRaise: 0.24,
    browFurrow: 0.44,
    browArch: -0.78,
    cheekRaise: 0,
    noseScrunch: 0.1,
    leftArmRaise: -0.15,
    leftArmForward: 0.05,
    leftElbowBend: 0.1,
    rightArmRaise: -0.15,
    rightArmForward: 0.05,
    rightElbowBend: 0.1,
  },
  angry: {
    id: 'angry',
    label: 'Angry',
    hint: 'Deep furrow + glare',
    accent: '#f87171',
    mouthShape: 'teeth',
    jawOpen: 0.24,
    headPitch: 0.1,
    headYaw: 0,
    headRoll: -0.03,
    leftBlink: 0,
    rightBlink: 0,
    squint: 0.52,
    eyeWide: 0,
    gazeX: 0,
    gazeY: 0.1,
    pupilDilation: 0.28,
    leftBrowRaise: -0.68,
    rightBrowRaise: -0.68,
    browFurrow: 0.96,
    browArch: -0.58,
    cheekRaise: 0.25,
    noseScrunch: 0.65,
    leftArmRaise: 0.22,
    leftArmForward: 0.32,
    leftElbowBend: 0.65,
    rightArmRaise: 0.22,
    rightArmForward: 0.32,
    rightElbowBend: 0.65,
  },
  fearful: {
    id: 'fearful',
    label: 'Fearful',
    hint: 'Wide eyes + tense recoil',
    accent: '#c084fc',
    mouthShape: 'small',
    jawOpen: 0.44,
    headPitch: -0.06,
    headYaw: 0.06,
    headRoll: -0.08,
    leftBlink: 0,
    rightBlink: 0,
    squint: 0,
    eyeWide: 0.92,
    gazeX: 0.18,
    gazeY: 0.14,
    pupilDilation: 0.94,
    leftBrowRaise: 0.72,
    rightBrowRaise: 0.72,
    browFurrow: 0.54,
    browArch: -0.32,
    cheekRaise: 0,
    noseScrunch: 0.22,
    leftArmRaise: 0.35,
    leftArmForward: 0.52,
    leftElbowBend: 0.88,
    rightArmRaise: 0.35,
    rightArmForward: 0.52,
    rightElbowBend: 0.88,
  },
  surprised: {
    id: 'surprised',
    label: 'Surprised',
    hint: 'High brows + O mouth',
    accent: '#38bdf8',
    mouthShape: 'O',
    jawOpen: 0.58,
    headPitch: -0.1,
    headYaw: 0,
    headRoll: 0,
    leftBlink: 0,
    rightBlink: 0,
    squint: 0,
    eyeWide: 0.95,
    gazeX: 0,
    gazeY: 0.06,
    pupilDilation: 0.88,
    leftBrowRaise: 0.96,
    rightBrowRaise: 0.96,
    browFurrow: 0,
    browArch: 0.72,
    cheekRaise: 0,
    noseScrunch: 0,
    leftArmRaise: 0.3,
    leftArmForward: 0.2,
    leftElbowBend: 0.5,
    rightArmRaise: 0.3,
    rightArmForward: 0.2,
    rightElbowBend: 0.5,
  },
  disgusted: {
    id: 'disgusted',
    label: 'Disgusted',
    hint: 'Nose scrunch + squint',
    accent: '#a3e635',
    mouthShape: 'teeth',
    jawOpen: 0.18,
    headPitch: -0.04,
    headYaw: 0.14,
    headRoll: -0.06,
    leftBlink: 0.1,
    rightBlink: 0.1,
    squint: 0.62,
    eyeWide: 0,
    gazeX: -0.25,
    gazeY: -0.1,
    pupilDilation: 0.34,
    leftBrowRaise: -0.35,
    rightBrowRaise: -0.2,
    browFurrow: 0.72,
    browArch: -0.28,
    cheekRaise: 0.65,
    noseScrunch: 0.95,
    leftArmRaise: 0.15,
    leftArmForward: 0.42,
    leftElbowBend: 0.7,
    rightArmRaise: 0.08,
    rightArmForward: 0.25,
    rightElbowBend: 0.4,
  },
  skeptical: {
    id: 'skeptical',
    label: 'Skeptical',
    hint: 'One brow raised, side look',
    accent: '#fbbf24',
    mouthShape: 'closed',
    jawOpen: 0.02,
    headPitch: -0.02,
    headYaw: -0.14,
    headRoll: 0.12,
    leftBlink: 0,
    rightBlink: 0.16,
    squint: 0.34,
    eyeWide: 0.2,
    gazeX: 0.48,
    gazeY: 0.08,
    pupilDilation: 0.46,
    leftBrowRaise: 0.92,
    rightBrowRaise: -0.38,
    browFurrow: 0.28,
    browArch: 0.35,
    cheekRaise: 0.08,
    noseScrunch: 0.18,
    leftArmRaise: 0,
    leftArmForward: 0.18,
    leftElbowBend: 0.55,
    rightArmRaise: 0.05,
    rightArmForward: 0.12,
    rightElbowBend: 0.2,
  },
  sleepy: {
    id: 'sleepy',
    label: 'Sleepy',
    hint: 'Heavy lids + slow droop',
    accent: '#818cf8',
    mouthShape: 'small',
    jawOpen: 0.14,
    headPitch: 0.16,
    headYaw: 0,
    headRoll: 0.14,
    leftBlink: 0.66,
    rightBlink: 0.66,
    squint: 0.24,
    eyeWide: 0,
    gazeX: 0,
    gazeY: -0.28,
    pupilDilation: 0.24,
    leftBrowRaise: -0.26,
    rightBrowRaise: -0.26,
    browFurrow: 0,
    browArch: -0.2,
    cheekRaise: 0,
    noseScrunch: 0,
    leftArmRaise: -0.2,
    leftArmForward: 0,
    leftElbowBend: 0,
    rightArmRaise: -0.2,
    rightArmForward: 0,
    rightElbowBend: 0,
  },
};

export const EMOTION_LIST: EmotionPresetDef[] = Object.values(EMOTION_PRESETS);

export const EYE_BEHAVIOR_MODES: { id: EyeBehaviorMode; label: string; hint: string }[] = [
  { id: 'focus', label: 'Focus', hint: 'Steady center contact with tiny micro-saccades' },
  { id: 'reading', label: 'Reading', hint: 'Smooth left-to-right scanning lines' },
  { id: 'scanning', label: 'Scanning', hint: 'Calm room awareness across full X/Y range' },
  { id: 'shy', label: 'Shy', hint: 'Frequent gentle downward/side glances' },
  { id: 'darting', label: 'Darting', hint: 'Quick nervous alert saccades' },
  { id: 'manual', label: 'Manual', hint: 'Locks eye direction strictly to emotion recipe' },
];

export function createDefaultEyeRange(): EyeMovementRange {
  return {
    mode: 'focus',
    rangeX: 0.72,
    rangeY: 0.55,
    blinkRatePerMin: 14,
    saccadeRate: 0.45,
    pupilReactivity: 0.65,
  };
}

export function createDefaultEmotionDirector(): EmotionDirectorConfig {
  return {
    activeEmotion: 'neutral',
    intensity: 1.0,
    transitionSec: 0.35,
    autoLife: true,
    eyeRange: createDefaultEyeRange(),
    sequence: [
      { id: 'cue_1', emotion: 'neutral', intensity: 1.0, durationSec: 1.4 },
      { id: 'cue_2', emotion: 'surprised', intensity: 1.0, durationSec: 1.6 },
      { id: 'cue_3', emotion: 'skeptical', intensity: 1.0, durationSec: 2.0 },
      { id: 'cue_4', emotion: 'happy', intensity: 1.0, durationSec: 2.4 },
    ],
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Deterministic pseudo-random smooth step value in [-1, 1] for organic saccades without flicker */
function hashNoise(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return (s - Math.floor(s)) * 2 - 1;
}

function computeAutonomousEyeOffsets(
  timeSec: number,
  range: EyeMovementRange,
): { gx: number; gy: number; blink: number; pupilDelta: number } {
  // Natural double-cosine blink pulse tied to blinkRatePerMin
  let blink = 0;
  if (range.blinkRatePerMin > 0.5) {
    const period = 60 / range.blinkRatePerMin;
    const slot = Math.floor(timeSec / period);
    const local = timeSec - slot * period;
    // Slight per-blink timing jitter so it feels organic instead of robotic
    const jitter = ((hashNoise(slot + 17) + 1) * 0.5) * Math.min(0.9, period * 0.3);
    const blinkCenter = 0.25 + jitter;
    const dt = local - blinkCenter;
    if (Math.abs(dt) < 0.085) {
      blink = Math.cos((dt / 0.085) * Math.PI * 0.5);
      blink = blink * blink;
    }
  }

  const rate = 0.3 + range.saccadeRate * 2.1;
  const rx = clamp(range.rangeX, 0, 1);
  const ry = clamp(range.rangeY, 0, 1);

  let gx = 0;
  let gy = 0;
  let pupilDelta = 0;

  switch (range.mode) {
    case 'manual':
      gx = 0;
      gy = 0;
      break;
    case 'focus': {
      const idx = Math.floor(timeSec * (0.45 + range.saccadeRate * 0.65));
      gx = hashNoise(idx * 3.1) * rx * 0.16;
      gy = hashNoise(idx * 7.7 + 19) * ry * 0.14;
      pupilDelta = Math.sin(timeSec * 0.85) * 0.06 * range.pupilReactivity;
      break;
    }
    case 'reading': {
      const linePhase = (timeSec * (0.45 + range.saccadeRate * 0.5)) % 1;
      // Sweep left -> right, crisp return snap
      gx = lerp(-0.75, 0.75, Math.min(1, linePhase * 1.12)) * rx;
      const lineRow = Math.floor(timeSec * (0.45 + range.saccadeRate * 0.5)) % 4;
      gy = (0.35 - lineRow * 0.25) * ry;
      pupilDelta = -0.04 * range.pupilReactivity;
      break;
    }
    case 'scanning': {
      const idx = Math.floor(timeSec * rate * 0.55);
      const frac = (timeSec * rate * 0.55) % 1;
      const smooth = frac < 0.2 ? frac / 0.2 : 1;
      gx = lerp(hashNoise((idx - 1) * 5.3), hashNoise(idx * 5.3), smooth) * rx * 0.92;
      gy = lerp(hashNoise((idx - 1) * 9.1 + 11), hashNoise(idx * 9.1 + 11), smooth) * ry * 0.78;
      pupilDelta = Math.abs(gx) * 0.08 * range.pupilReactivity;
      break;
    }
    case 'shy': {
      const idx = Math.floor(timeSec * rate * 0.42);
      gx = hashNoise(idx * 4.7 + 3) * rx * 0.82;
      gy = -Math.abs(hashNoise(idx * 6.3 + 21)) * ry * 0.88;
      pupilDelta = -0.05 * range.pupilReactivity;
      break;
    }
    case 'darting': {
      const idx = Math.floor(timeSec * (1.4 + range.saccadeRate * 3.0));
      gx = hashNoise(idx * 13.7) * rx * 1.0;
      gy = hashNoise(idx * 19.3 + 5) * ry * 0.85;
      pupilDelta = (0.14 + Math.abs(hashNoise(idx * 2.3)) * 0.14) * range.pupilReactivity;
      break;
    }
  }

  return { gx, gy, blink, pupilDelta };
}

/**
 * Generates a pure programmatic BonePoseState for an emotion + intensity + optional autonomous life
 * (blinks, micro head breathing, eye saccades strictly constrained inside eyeRange bounds).
 */
export function composeEmotionPose(
  emotionId: EmotionId,
  intensity: number,
  timeSec: number,
  eyeRange: EyeMovementRange,
  autoLife: boolean,
): BonePoseState {
  const e = EMOTION_PRESETS[emotionId];
  const k = clamp(intensity, 0, 1.5);

  const eyeAuto = autoLife
    ? computeAutonomousEyeOffsets(timeSec, eyeRange)
    : { gx: 0, gy: 0, blink: 0, pupilDelta: 0 };

  const breathePitch = autoLife ? Math.sin(timeSec * 1.15) * 0.022 : 0;
  const breatheYaw = autoLife ? Math.sin(timeSec * 0.47) * 0.025 : 0;
  const breatheRoll = autoLife ? Math.cos(timeSec * 0.62) * 0.015 : 0;
  const breatheArm = autoLife ? Math.sin(timeSec * 1.15) * 0.025 : 0;

  const baseGazeX = clamp(e.gazeX * k + eyeAuto.gx, -eyeRange.rangeX, eyeRange.rangeX);
  const baseGazeY = clamp(e.gazeY * k + eyeAuto.gy, -eyeRange.rangeY, eyeRange.rangeY);

  const jawOpen = clamp(e.jawOpen * k, 0, 1);
  const activeShape: PuppetMouthShape = jawOpen < 0.07 ? 'closed' : e.mouthShape;

  return {
    headYaw: clamp(e.headYaw * k + breatheYaw, -0.7, 0.7),
    headPitch: clamp(e.headPitch * k + breathePitch, -0.45, 0.45),
    headRoll: clamp(e.headRoll * k + breatheRoll, -0.4, 0.4),
    jawOpen,
    activeShape,
    leftBlink: clamp(Math.max(e.leftBlink * k, eyeAuto.blink), 0, 1),
    rightBlink: clamp(Math.max(e.rightBlink * k, eyeAuto.blink), 0, 1),
    squint: clamp(e.squint * k, 0, 1),
    eyeWide: clamp(e.eyeWide * k, 0, 1),
    gazeX: baseGazeX,
    gazeY: baseGazeY,
    pupilDilation: clamp(
      0.5 + (e.pupilDilation - 0.5) * k * eyeRange.pupilReactivity + eyeAuto.pupilDelta,
      0.08,
      1,
    ),
    leftBrowRaise: clamp(e.leftBrowRaise * k, -1, 1),
    rightBrowRaise: clamp(e.rightBrowRaise * k, -1, 1),
    browFurrow: clamp(e.browFurrow * k, 0, 1),
    browArch: clamp(e.browArch * k, -1, 1),
    cheekRaise: clamp(e.cheekRaise * k, 0, 1),
    noseScrunch: clamp(e.noseScrunch * k, 0, 1),
    leftArmRaise: clamp(e.leftArmRaise * k + breatheArm, -0.35, 1),
    leftArmForward: clamp(e.leftArmForward * k, -0.7, 1),
    leftElbowBend: clamp(e.leftElbowBend * k, 0, 1),
    rightArmRaise: clamp(e.rightArmRaise * k + breatheArm, -0.35, 1),
    rightArmForward: clamp(e.rightArmForward * k, -0.7, 1),
    rightElbowBend: clamp(e.rightElbowBend * k, 0, 1),
  };
}

/**
 * Smoothly cross-fades two BonePoseState snapshots for cinematic emotion transitions.
 */
export function blendPoses(a: BonePoseState, b: BonePoseState, t: number): BonePoseState {
  const s = clamp(t, 0, 1);
  // Smooth cubic ease
  const e = s * s * (3 - 2 * s);
  const ln = (va: number | undefined, vb: number | undefined, fb = 0) => lerp(va ?? fb, vb ?? fb, e);
  return {
    headYaw: ln(a.headYaw, b.headYaw),
    headPitch: ln(a.headPitch, b.headPitch),
    headRoll: ln(a.headRoll, b.headRoll),
    jawOpen: ln(a.jawOpen, b.jawOpen),
    activeShape: e < 0.5 ? a.activeShape : b.activeShape,
    leftBlink: ln(a.leftBlink, b.leftBlink),
    rightBlink: ln(a.rightBlink, b.rightBlink),
    squint: ln(a.squint, b.squint),
    eyeWide: ln(a.eyeWide, b.eyeWide),
    gazeX: ln(a.gazeX, b.gazeX),
    gazeY: ln(a.gazeY, b.gazeY),
    pupilDilation: ln(a.pupilDilation, b.pupilDilation, 0.5),
    leftBrowRaise: ln(a.leftBrowRaise, b.leftBrowRaise),
    rightBrowRaise: ln(a.rightBrowRaise, b.rightBrowRaise),
    browFurrow: ln(a.browFurrow, b.browFurrow),
    browArch: ln(a.browArch, b.browArch),
    cheekRaise: ln(a.cheekRaise, b.cheekRaise),
    noseScrunch: ln(a.noseScrunch, b.noseScrunch),
    leftArmRaise: ln(a.leftArmRaise, b.leftArmRaise),
    leftArmForward: ln(a.leftArmForward, b.leftArmForward),
    leftElbowBend: ln(a.leftElbowBend, b.leftElbowBend),
    rightArmRaise: ln(a.rightArmRaise, b.rightArmRaise),
    rightArmForward: ln(a.rightArmForward, b.rightArmForward),
    rightElbowBend: ln(a.rightElbowBend, b.rightElbowBend),
  };
}

export function getSequenceTotalSec(seq: EmotionCue[]): number {
  return seq.reduce((acc, c) => acc + Math.max(0.2, c.durationSec), 0);
}
