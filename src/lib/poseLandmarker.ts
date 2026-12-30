import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { Point2D } from '../types/rig';

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.17/wasm';
const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

let videoPoseLandmarker: PoseLandmarker | null = null;
let initPosePromise: Promise<PoseLandmarker> | null = null;

export async function getVideoPoseLandmarker(): Promise<PoseLandmarker> {
  if (videoPoseLandmarker) return videoPoseLandmarker;
  if (!initPosePromise) {
    initPosePromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(WASM_CDN);
      return PoseLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: POSE_MODEL_URL,
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: 0.45,
        minPosePresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
      });
    })()
      .then((pl) => {
        videoPoseLandmarker = pl;
        return pl;
      })
      .catch((err) => {
        initPosePromise = null;
        throw err;
      });
  }
  return initPosePromise;
}

export interface ArmPoseMetrics {
  leftArmRaise: number; // -1..+1
  leftArmForward: number; // -1..+1
  leftElbowBend: number; // 0..1
  rightArmRaise: number; // -1..+1
  rightArmForward: number; // -1..+1
  rightElbowBend: number; // 0..1
  leftVisible: boolean;
  rightVisible: boolean;
  segments2D: {
    left: [Point2D, Point2D, Point2D] | null; // shoulder -> elbow -> wrist
    right: [Point2D, Point2D, Point2D] | null;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function computeSingleArm(
  shoulder: NormalizedLandmark,
  elbow: NormalizedLandmark,
  wrist: NormalizedLandmark,
  shoulderSpan: number,
  gain: number,
): { raise: number; forward: number; elbowBend: number; visible: boolean; pts: [Point2D, Point2D, Point2D] | null } {
  const sVis = shoulder.visibility ?? 1;
  const eVis = elbow.visibility ?? 1;
  const wVis = wrist.visibility ?? 1;
  if (sVis < 0.35 || eVis < 0.25) {
    return { raise: 0, forward: 0, elbowBend: 0, visible: false, pts: null };
  }

  // Vector from shoulder to elbow (normalized by shoulder width for distance invariance)
  const ux = elbow.x - shoulder.x;
  const uy = elbow.y - shoulder.y; // +y is down in image coordinates
  const uz = elbow.z - shoulder.z;
  const uLen = Math.hypot(ux, uy, uz) || 1e-4;

  // Vertical raise: 0 when arm hangs relaxed at ~35° downward; +1 when raised horizontal or above head
  const elev = -uy / uLen; // -1 (straight down) .. 0 (horizontal T-pose) .. +1 (straight up)
  const raise = clamp(((elev + 0.72) / 1.15) * gain, -0.35, 1.0);

  // Forward swing toward camera (-z in MediaPipe pose space)
  const fwdRaw = -uz / Math.max(shoulderSpan * 0.85, 0.08);
  const forward = clamp(fwdRaw * 0.85 * gain, -0.7, 1.0);

  // Elbow bend angle between upper arm (elbow->shoulder) and forearm (elbow->wrist)
  let elbowBend = 0;
  if (wVis >= 0.25) {
    const v1x = shoulder.x - elbow.x;
    const v1y = shoulder.y - elbow.y;
    const v1z = (shoulder.z - elbow.z) * 0.55;
    const v2x = wrist.x - elbow.x;
    const v2y = wrist.y - elbow.y;
    const v2z = (wrist.z - elbow.z) * 0.55;
    const d1 = Math.hypot(v1x, v1y, v1z) || 1e-4;
    const d2 = Math.hypot(v2x, v2y, v2z) || 1e-4;
    const cosAng = clamp((v1x * v2x + v1y * v2y + v1z * v2z) / (d1 * d2), -1, 1);
    const angleRad = Math.acos(cosAng); // PI = straight, PI/2 = 90 deg, 0.6 = tightly bent
    elbowBend = clamp(((Math.PI - angleRad) / (Math.PI * 0.68)) * gain, 0, 1);
  }

  return {
    raise,
    forward,
    elbowBend,
    visible: true,
    pts: [
      { x: shoulder.x, y: shoulder.y },
      { x: elbow.x, y: elbow.y },
      { x: wrist.x, y: wrist.y },
    ],
  };
}

/**
 * Computes left/right shoulder raise, forward swing, and elbow bend strictly from
 * MediaPipe PoseLandmarker upper-body keypoints (11-16).
 */
export function computeArmPoseMetrics(
  lms: NormalizedLandmark[],
  options: { mirrorYaw: boolean; armGain?: number },
): ArmPoseMetrics {
  const gain = options.armGain ?? 1.0;
  const lShoulder = lms[11];
  const rShoulder = lms[12];
  const lElbow = lms[13];
  const rElbow = lms[14];
  const lWrist = lms[15];
  const rWrist = lms[16];

  const shoulderSpan = Math.max(Math.hypot(lShoulder.x - rShoulder.x, lShoulder.y - rShoulder.y), 0.12);

  const rawL = computeSingleArm(lShoulder, lElbow, lWrist, shoulderSpan, gain);
  const rawR = computeSingleArm(rShoulder, rElbow, rWrist, shoulderSpan, gain);

  // When selfie cam is mirrored, swap screen left/right so the character mirrors the actor naturally
  const left = options.mirrorYaw ? rawR : rawL;
  const right = options.mirrorYaw ? rawL : rawR;

  return {
    leftArmRaise: left.raise,
    leftArmForward: left.forward,
    leftElbowBend: left.elbowBend,
    rightArmRaise: right.raise,
    rightArmForward: right.forward,
    rightElbowBend: right.elbowBend,
    leftVisible: left.visible,
    rightVisible: right.visible,
    segments2D: {
      left: rawL.pts,
      right: rawR.pts,
    },
  };
}

export function drawPoseOverlay(
  ctx: CanvasRenderingContext2D,
  arms: ArmPoseMetrics | null,
  w: number,
  h: number,
): void {
  if (!arms) return;
  const drawLimb = (pts: [Point2D, Point2D, Point2D] | null, color: string) => {
    if (!pts) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x * w, pts[0].y * h);
    ctx.lineTo(pts[1].x * w, pts[1].y * h);
    ctx.lineTo(pts[2].x * w, pts[2].y * h);
    ctx.stroke();

    pts.forEach((p, idx) => {
      ctx.fillStyle = idx === 2 ? '#fde047' : color;
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, idx === 0 ? 4.2 : 3.5, 0, Math.PI * 2);
      ctx.fill();
    });
  };

  drawLimb(arms.segments2D.left, '#38bdf8');
  drawLimb(arms.segments2D.right, '#a78bfa');

  // Subtle clavicle connector bar when both shoulders are detected
  if (arms.segments2D.left && arms.segments2D.right) {
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.5)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(arms.segments2D.left[0].x * w, arms.segments2D.left[0].y * h);
    ctx.lineTo(arms.segments2D.right[0].x * w, arms.segments2D.right[0].y * h);
    ctx.stroke();
  }
}
