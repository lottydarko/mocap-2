import { FilesetResolver, FaceLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { FaceLandmarks2D, MocapCalibration, Point2D, PuppetMouthShape } from '../types/rig';

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.17/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

let imageLandmarker: FaceLandmarker | null = null;
let videoLandmarker: FaceLandmarker | null = null;
let initImagePromise: Promise<FaceLandmarker> | null = null;
let initVideoPromise: Promise<FaceLandmarker> | null = null;

const TFLITE_INFO_PATTERNS = [
  /Created TensorFlow Lite XNNPACK delegate/i,
  /^INFO:\s*Created TensorFlow Lite/i,
  /^W\d{4}\s+\d{2}:\d{2}:\d{2}.*face_landmarker/i,
];

let consoleFilterInstalled = false;
function ensureTFLiteInfoFilter(): void {
  if (consoleFilterInstalled || typeof console === 'undefined') return;
  consoleFilterInstalled = true;
  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    const first = typeof args[0] === 'string' ? args[0] : '';
    if (TFLITE_INFO_PATTERNS.some((re) => re.test(first))) {
      console.info(...args);
      return;
    }
    origError(...args);
  };
}

async function createLandmarker(mode: 'IMAGE' | 'VIDEO'): Promise<FaceLandmarker> {
  ensureTFLiteInfoFilter();
  const vision = await FilesetResolver.forVisionTasks(WASM_CDN);
  return FaceLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: MODEL_URL,
      delegate: 'CPU',
    },
    runningMode: mode,
    numFaces: 1,
    outputFaceBlendshapes: false, // STRICT: No face morphs / blendshapes!
    outputFacialTransformationMatrixes: false,
    minFaceDetectionConfidence: 0.35,
    minFacePresenceConfidence: 0.35,
    minTrackingConfidence: 0.35,
  });
}

export async function getImageFaceLandmarker(): Promise<FaceLandmarker> {
  if (imageLandmarker) return imageLandmarker;
  if (!initImagePromise) {
    initImagePromise = createLandmarker('IMAGE')
      .then((lm) => {
        imageLandmarker = lm;
        return lm;
      })
      .catch((err) => {
        initImagePromise = null;
        throw err;
      });
  }
  return initImagePromise;
}

export async function getVideoFaceLandmarker(): Promise<FaceLandmarker> {
  if (videoLandmarker) return videoLandmarker;
  if (!initVideoPromise) {
    initVideoPromise = createLandmarker('VIDEO')
      .then((lm) => {
        videoLandmarker = lm;
        return lm;
      })
      .catch((err) => {
        initVideoPromise = null;
        throw err;
      });
  }
  return initVideoPromise;
}

function pick(lms: NormalizedLandmark[], idx: number): Point2D {
  const p = lms[idx];
  return { x: p.x, y: p.y };
}

function pickList(lms: NormalizedLandmark[], indices: number[]): Point2D[] {
  return indices.map((i) => pick(lms, i));
}

// MediaPipe 478-landmark indices for clean anatomical contours
const LEFT_BROW_IDX = [70, 63, 105, 66, 107];
const RIGHT_BROW_IDX = [336, 296, 334, 293, 300];
const LEFT_EYE_IDX = [33, 160, 158, 133, 153, 144];
const RIGHT_EYE_IDX = [362, 385, 387, 263, 373, 380];
const NOSE_BRIDGE_IDX = [168, 6, 197, 195, 5];
const OUTER_LIPS_IDX = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];
const INNER_LIPS_IDX = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191];

function midPoint(a: Point2D, b: Point2D): Point2D {
  return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
}

const OUTER_UPPER_IDX = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291];
const INNER_UPPER_REV_IDX = [308, 415, 310, 311, 312, 13, 82, 81, 80, 191, 78];
const INNER_LOWER_IDX = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308];
const OUTER_LOWER_REV_IDX = [291, 375, 321, 405, 314, 17, 84, 181, 91, 146, 61];

export function ensureCompleteLipShapes(lm: FaceLandmarks2D): {
  upperLipShape: Point2D[];
  lowerLipShape: Point2D[];
} {
  if (lm.upperLipShape && lm.upperLipShape.length >= 4 && lm.lowerLipShape && lm.lowerLipShape.length >= 4) {
    return { upperLipShape: lm.upperLipShape, lowerLipShape: lm.lowerLipShape };
  }
  const curve = lm.slitCurve.length >= 2 ? lm.slitCurve : [lm.leftCorner, lm.rightCorner];
  const width = Math.max(0.05, Math.abs(curve[curve.length - 1].x - curve[0].x));
  const upperLift = width * 0.14;
  const lowerDrop = width * 0.17;

  const upperOuter = curve.map((p, i) => {
    const u = (i / (curve.length - 1)) * 2 - 1;
    const arch = Math.sqrt(Math.max(0, 1 - u * u));
    // Subtle cupid's bow dip at center
    const dip = Math.exp(-Math.pow(u / 0.24, 2)) * upperLift * 0.28;
    return { x: p.x, y: Math.max(0.01, p.y - upperLift * arch + dip) };
  });
  const lowerOuter = [...curve].reverse().map((p, i) => {
    const u = (i / (curve.length - 1)) * 2 - 1;
    const arch = Math.sqrt(Math.max(0, 1 - u * u));
    return { x: p.x, y: Math.min(0.99, p.y + lowerDrop * arch) };
  });

  return {
    upperLipShape: [...upperOuter, ...[...curve].reverse().slice(1, -1)],
    lowerLipShape: [...curve, ...lowerOuter.slice(1, -1)],
  };
}

/**
 * Fits a smooth quadratic arc (y = a + b*u + c*u^2) through an ordered lip slit curve
 * and blends gently with a smoothed local residual to eliminate all zigzags/sawtooths.
 */
export function smoothSlitCurve(pts: Point2D[], sampleCount = 9): Point2D[] {
  if (pts.length < 2) return pts;
  const ordered = pts[0].x <= pts[pts.length - 1].x ? pts : [...pts].reverse();
  const leftX = ordered[0].x;
  const rightX = ordered[ordered.length - 1].x;
  const spanX = Math.max(rightX - leftX, 1e-4);

  // Resample to evenly spaced u in [-1, 1]
  const res: Point2D[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const t = i / (sampleCount - 1);
    const x = leftX + spanX * t;
    let idx = 0;
    while (idx < ordered.length - 2 && ordered[idx + 1].x < x) idx++;
    const segX = Math.max(ordered[idx + 1].x - ordered[idx].x, 1e-5);
    const f = Math.max(0, Math.min(1, (x - ordered[idx].x) / segX));
    const y = ordered[idx].y * (1 - f) + ordered[idx + 1].y * f;
    res.push({ x, y });
  }

  // Exact least-squares quadratic fit in u = [-1, 1] (3x3 normal equations)
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  let sy = 0;
  let suy = 0;
  let su2y = 0;
  for (let i = 0; i < sampleCount; i++) {
    const u = (i / (sampleCount - 1)) * 2 - 1;
    const u2 = u * u;
    const y = res[i].y;
    s0 += 1;
    s1 += u;
    s2 += u2;
    s3 += u2 * u;
    s4 += u2 * u2;
    sy += y;
    suy += u * y;
    su2y += u2 * y;
  }

  // Solve symmetric 3x3 matrix via Cramer's rule
  const det3 = (
    m00: number, m01: number, m02: number,
    m10: number, m11: number, m12: number,
    m20: number, m21: number, m22: number,
  ) =>
    m00 * (m11 * m22 - m12 * m21) -
    m01 * (m10 * m22 - m12 * m20) +
    m02 * (m10 * m21 - m11 * m20);

  const D = det3(s0, s1, s2, s1, s2, s3, s2, s3, s4);
  let qa = sy / s0;
  let qb = 0;
  let qc = 0;
  if (Math.abs(D) > 1e-9) {
    qa = det3(sy, s1, s2, suy, s2, s3, su2y, s3, s4) / D;
    qb = det3(s0, sy, s2, s1, suy, s3, s2, su2y, s4) / D;
    qc = det3(s0, s1, sy, s1, s2, suy, s2, s3, su2y) / D;
  }

  // Gentle 2-pass smoothed original for preserving natural soft lip wave without spikes
  let smoothY = res.map((p) => p.y);
  for (let pass = 0; pass < 2; pass++) {
    const next = [...smoothY];
    for (let i = 1; i < sampleCount - 1; i++) {
      next[i] = smoothY[i - 1] * 0.25 + smoothY[i] * 0.5 + smoothY[i + 1] * 0.25;
    }
    smoothY = next;
  }

  return res.map((p, i) => {
    const u = (i / (sampleCount - 1)) * 2 - 1;
    const fitY = qa + qb * u + qc * u * u;
    const blendY = fitY * 0.72 + smoothY[i] * 0.28;
    return { x: p.x, y: Math.max(0.01, Math.min(0.99, blendY)) };
  });
}

export function extractFaceLandmarks2D(lms: NormalizedLandmark[]): FaceLandmarks2D {
  const outerLeft = pick(lms, 61);
  const outerRight = pick(lms, 291);
  const innerLeft = pick(lms, 78);
  const innerRight = pick(lms, 308);
  const upperInner = pick(lms, 13);
  const lowerInner = pick(lms, 14);

  // Pull corners halfway inward toward the inner commissures so slits never poke past mouth corners
  const leftCorner: Point2D = {
    x: outerLeft.x * 0.42 + innerLeft.x * 0.58,
    y: outerLeft.y * 0.42 + innerLeft.y * 0.58,
  };
  const rightCorner: Point2D = {
    x: outerRight.x * 0.42 + innerRight.x * 0.58,
    y: outerRight.y * 0.42 + innerRight.y * 0.58,
  };
  const blendPt = (a: Point2D, b: Point2D, wb: number): Point2D => ({
    x: a.x * (1 - wb) + b.x * wb,
    y: a.y * (1 - wb) + b.y * wb,
  });

  // Smooth 9-point parting crease slightly weighted toward the lower lip edge to stay clear of mustaches
  const rawSlitCurve: Point2D[] = [
    leftCorner,                                     // 0: left commissure
    blendPt(innerLeft, midPoint(pick(lms, 191), pick(lms, 95)), 0.35),
    blendPt(pick(lms, 191), pick(lms, 95), 0.58),   // 2: left crease
    blendPt(pick(lms, 81), pick(lms, 178), 0.58),   // 3: mid-left crease
    blendPt(upperInner, lowerInner, 0.58),          // 4: center parting crease
    blendPt(pick(lms, 311), pick(lms, 402), 0.58),  // 5: mid-right crease
    blendPt(pick(lms, 415), pick(lms, 324), 0.58),  // 6: right crease
    blendPt(innerRight, midPoint(pick(lms, 415), pick(lms, 324)), 0.35),
    rightCorner,                                    // 8: right commissure
  ];
  const slitCurve = smoothSlitCurve(rawSlitCurve, 9);

  // Complete closed upper lip shape and lower lip shape
  const upperLipShape = [
    ...pickList(lms, OUTER_UPPER_IDX),
    ...pickList(lms, INNER_UPPER_REV_IDX),
  ];
  const lowerLipShape = [
    ...pickList(lms, INNER_LOWER_IDX),
    ...pickList(lms, OUTER_LOWER_REV_IDX),
  ];

  const center = slitCurve[Math.floor(slitCurve.length / 2)];
  return {
    source: 'mediapipe',
    leftBrow: pickList(lms, LEFT_BROW_IDX),
    rightBrow: pickList(lms, RIGHT_BROW_IDX),
    leftEye: pickList(lms, LEFT_EYE_IDX),
    rightEye: pickList(lms, RIGHT_EYE_IDX),
    noseBridge: pickList(lms, NOSE_BRIDGE_IDX),
    noseTip: pick(lms, 1),
    outerLips: pickList(lms, OUTER_LIPS_IDX),
    innerLips: pickList(lms, INNER_LIPS_IDX),
    upperLipShape,
    lowerLipShape,
    leftCorner: slitCurve[0],
    rightCorner: slitCurve[slitCurve.length - 1],
    upperLipCenter: { x: center.x, y: Math.min(upperInner.y, center.y - 0.006) },
    lowerLipCenter: { x: center.x, y: Math.max(lowerInner.y, center.y + 0.006) },
    slitCurve,
  };
}

export interface SnapCreaseResult {
  landmarks: FaceLandmarks2D;
  applied: boolean;
  mustacheDetected: boolean;
  confidence: number; // 0..1
  reason: string;
}

/**
 * Mustache-safe lip crease detector using global dynamic programming continuity
 * + strict confidence gating + smooth quadratic arc output (zero zigzags).
 * Automatically refuses to snap if dark mustache/facial hair dominates above the lip
 * or if the detected path is noisy/inaccurate.
 */
export async function snapSlitToLipCreaseSafe(
  snapshotDataUrl: string,
  landmarks: FaceLandmarks2D,
  searchHalfBandNorm = 0.036,
): Promise<SnapCreaseResult> {
  const baseSmoothCurve = smoothSlitCurve(
    landmarks.slitCurve.length >= 2
      ? landmarks.slitCurve
      : [landmarks.leftCorner, landmarks.rightCorner],
    9,
  );
  const baseCenter = baseSmoothCurve[Math.floor(baseSmoothCurve.length / 2)];
  const baseSafeLandmarks: FaceLandmarks2D = {
    ...landmarks,
    leftCorner: baseSmoothCurve[0],
    rightCorner: baseSmoothCurve[baseSmoothCurve.length - 1],
    upperLipCenter: { x: baseCenter.x, y: Math.max(0.02, baseCenter.y - 0.01) },
    lowerLipCenter: { x: baseCenter.x, y: Math.min(0.98, baseCenter.y + 0.01) },
    slitCurve: baseSmoothCurve,
  };

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to load snapshot for crease tracing'));
      el.src = snapshotDataUrl;
    });

    const w = img.width || 512;
    const h = img.height || 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return {
        landmarks: baseSafeLandmarks,
        applied: false,
        mustacheDetected: false,
        confidence: 0,
        reason: 'Canvas unavailable — keeping smooth landmark curve.',
      };
    }
    ctx.drawImage(img, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h).data;

    const sampleRgb = (x: number, y: number): [number, number, number] => {
      const px = Math.max(0, Math.min(w - 1, Math.round(x)));
      const py = Math.max(0, Math.min(h - 1, Math.round(y)));
      const i = (py * w + px) * 4;
      return [pixels[i], pixels[i + 1], pixels[i + 2]];
    };
    const lumaAt = (x: number, y: number): number => {
      const [r, g, b] = sampleRgb(x, y);
      return r * 0.299 + g * 0.587 + b * 0.114;
    };
    const warmthAt = (x: number, y: number): number => {
      const [r, g, b] = sampleRgb(x, y);
      return r - (g + b) * 0.5;
    };

    const sampleCount = baseSmoothCurve.length; // 9
    // Estimate local reference skin luminance below the lower lip / upper chin (away from mustache)
    const skinSamples: number[] = [];
    for (let i = 1; i < sampleCount - 1; i++) {
      const p = baseSmoothCurve[i];
      for (const frac of [0.04, 0.065, 0.09]) {
        skinSamples.push(lumaAt(p.x * w, (p.y + frac) * h));
      }
    }
    skinSamples.sort((a, b) => a - b);
    const refSkinLuma = Math.max(70, skinSamples[Math.floor(skinSamples.length * 0.72)] ?? 160);
    const hairThresh = refSkinLuma * 0.58;

    const searchPx = Math.max(6, Math.round(searchHalfBandNorm * h));
    const upperScanPx = Math.max(12, Math.round(0.055 * h));

    // Step 1: Detect dark mustache/hair band above the baseline per column
    let darkUpperCount = 0;
    let totalUpperCount = 0;
    const minValidDyByCol: number[] = [];

    for (let i = 0; i < sampleCount; i++) {
      const p = baseSmoothCurve[i];
      const cx = p.x * w;
      const cy = p.y * h;

      let lowestDarkHairDy = -Infinity;
      let colDarkHits = 0;
      let colTotal = 0;

      // Scan above the baseline (upper lip/philtrum/mustache area)
      for (let dy = -upperScanPx; dy <= -2; dy += 2) {
        const l = (lumaAt(cx - 2, cy + dy) + lumaAt(cx, cy + dy) + lumaAt(cx + 2, cy + dy)) / 3;
        const wm = (warmthAt(cx - 2, cy + dy) + warmthAt(cx, cy + dy) + warmthAt(cx + 2, cy + dy)) / 3;
        colTotal++;
        // Facial hair is significantly darker than cheek/chin skin and low-warmth (not red lipstick)
        if (l < hairThresh && wm < 38) {
          colDarkHits++;
          if (dy > lowestDarkHairDy) lowestDarkHairDy = dy;
        }
      }
      if (i >= 1 && i <= sampleCount - 2) {
        darkUpperCount += colDarkHits;
        totalUpperCount += colTotal;
      }

      // If dark hair extends near or over the baseline in this column, restrict search strictly below it
      if (colDarkHits >= 3 && lowestDarkHairDy > -searchPx) {
        minValidDyByCol.push(Math.min(searchPx - 2, Math.max(1, lowestDarkHairDy + 4)));
      } else {
        // Never allow jumping far upward for MediaPipe faces where landmark height is already anatomical
        minValidDyByCol.push(landmarks.source === 'mediapipe' ? -Math.round(searchPx * 0.4) : -searchPx);
      }
    }

    const hairFraction = totalUpperCount > 0 ? darkUpperCount / totalUpperCount : 0;
    const mustacheDetected = hairFraction >= 0.22;

    // For MediaPipe faces WITH a mustache/heavy upper hair shadow, disable automatic pixel snap
    // because MediaPipe's geometry is already accurately placed under the mustache!
    if (mustacheDetected && landmarks.source === 'mediapipe') {
      return {
        landmarks: baseSafeLandmarks,
        applied: false,
        mustacheDetected: true,
        confidence: 0.15,
        reason: 'Mustache/facial hair detected above lips — auto-snap disabled to keep smooth curve under the mustache.',
      };
    }

    // Step 2: Score every (column, dy) candidate using crease valley + warm lip borders
    const numStates = searchPx * 2 + 1;
    const scores: number[][] = [];
    for (let i = 0; i < sampleCount; i++) {
      const p = baseSmoothCurve[i];
      const cx = p.x * w;
      const cy = p.y * h;
      const colScores = new Array<number>(numStates).fill(-1e6);
      const minDy = mustacheDetected ? Math.max(0, minValidDyByCol[i]) : minValidDyByCol[i];

      for (let dy = minDy; dy <= searchPx; dy++) {
        const y = cy + dy;
        if (y < 6 || y >= h - 6) continue;
        const lMid = (lumaAt(cx - 3, y) + lumaAt(cx, y) + lumaAt(cx + 3, y)) / 3;
        const lUp = (lumaAt(cx - 3, y - 4) + lumaAt(cx, y - 4) + lumaAt(cx + 3, y - 4)) / 3;
        const lDn = (lumaAt(cx - 3, y + 4) + lumaAt(cx, y + 4) + lumaAt(cx + 3, y + 4)) / 3;
        const wmMid = (warmthAt(cx - 3, y) + warmthAt(cx, y) + warmthAt(cx + 3, y)) / 3;
        const wmDn = (warmthAt(cx - 3, y + 5) + warmthAt(cx, y + 5) + warmthAt(cx + 3, y + 5)) / 3;

        // True lip parting crease is a thin valley darker than BOTH lip ridges immediately above & below it
        const upDrop = Math.max(0, lUp - lMid);
        const dnDrop = Math.max(0, lDn - lMid);
        // Require balanced contrast on both sides (rejects single-sided mustache edges!)
        const valley = Math.min(upDrop, dnDrop) * 1.45 + (upDrop + dnDrop) * 0.25;
        // Mild preference for warm lip flesh below the crease (not dark hair)
        const lipWarmth = Math.max(0, Math.min(28, wmDn - 6)) * 0.35 + (wmMid < 2 ? -8 : 0);
        // Proximity bias keeps MediaPipe/manual curves anchored close to the lip zone
        const proximity = -Math.abs(dy) * (landmarks.source === 'mediapipe' ? 0.55 : 0.28);

        colScores[dy + searchPx] = valley + lipWarmth + proximity;
      }
      scores.push(colScores);
    }

    // Step 3: Global Dynamic Programming path (prevents zigzag jumps between adjacent points!)
    const jumpPenalty = 0.85;
    const dp: number[][] = Array.from({ length: sampleCount }, () => new Array<number>(numStates).fill(-1e9));
    const back: number[][] = Array.from({ length: sampleCount }, () => new Array<number>(numStates).fill(searchPx));

    for (let s = 0; s < numStates; s++) dp[0][s] = scores[0][s];
    for (let i = 1; i < sampleCount; i++) {
      for (let s = 0; s < numStates; s++) {
        if (scores[i][s] < -1e5) continue;
        let bestPrev = -1e9;
        let bestIdx = s;
        for (let ps = 0; ps < numStates; ps++) {
          if (dp[i - 1][ps] < -1e5) continue;
          const diff = s - ps;
          const val = dp[i - 1][ps] - jumpPenalty * diff * diff;
          if (val > bestPrev) {
            bestPrev = val;
            bestIdx = ps;
          }
        }
        dp[i][s] = bestPrev + scores[i][s];
        back[i][s] = bestIdx;
      }
    }

    let bestEnd = searchPx;
    let bestTotal = -1e9;
    for (let s = 0; s < numStates; s++) {
      if (dp[sampleCount - 1][s] > bestTotal) {
        bestTotal = dp[sampleCount - 1][s];
        bestEnd = s;
      }
    }

    const bestDys = new Array<number>(sampleCount).fill(0);
    let cur = bestEnd;
    for (let i = sampleCount - 1; i >= 0; i--) {
      bestDys[i] = cur - searchPx;
      cur = back[i][cur];
    }

    // Step 4: Strict confidence & smoothness validation ("Disable snap if inaccurate")
    const rawPts: Point2D[] = baseSmoothCurve.map((p, i) => ({
      x: p.x,
      y: p.y + bestDys[i] / h,
    }));
    const smoothPts = smoothSlitCurve(rawPts, sampleCount);

    let valleySum = 0;
    let maxRes = 0;
    const absShifts: number[] = [];
    for (let i = 0; i < sampleCount; i++) {
      const s = bestDys[i] + searchPx;
      valleySum += scores[i][s] ?? 0;
      maxRes = Math.max(maxRes, Math.abs(rawPts[i].y - smoothPts[i].y));
      absShifts.push(Math.abs(bestDys[i]) / h);
    }
    const avgScore = valleySum / sampleCount;
    absShifts.sort((a, b) => a - b);
    const medianShift = absShifts[Math.floor(absShifts.length / 2)] ?? 0;
    const avgDyNorm = bestDys.reduce((a, b) => a + b, 0) / sampleCount / h;

    const confidence = Math.max(0, Math.min(1, avgScore / 42));
    if (
      !Number.isFinite(avgScore) ||
      avgScore < 12 ||
      maxRes > 0.014 ||
      (landmarks.source === 'mediapipe' && medianShift > 0.022) ||
      (mustacheDetected && avgDyNorm < -0.004)
    ) {
      return {
        landmarks: baseSafeLandmarks,
        applied: false,
        mustacheDetected,
        confidence,
        reason: mustacheDetected
          ? 'Mustache edge interfered with lip crease — snap disabled. Keeping smooth curve.'
          : 'Crease contrast was too weak or uneven — snap disabled to avoid zigzag.',
      };
    }

    const center = smoothPts[Math.floor(smoothPts.length / 2)];
    return {
      landmarks: {
        ...landmarks,
        leftCorner: smoothPts[0],
        rightCorner: smoothPts[smoothPts.length - 1],
        upperLipCenter: { x: center.x, y: Math.max(0.02, center.y - 0.011) },
        lowerLipCenter: { x: center.x, y: Math.min(0.98, center.y + 0.011) },
        slitCurve: smoothPts,
      },
      applied: true,
      mustacheDetected,
      confidence,
      reason: 'Snapped smoothly along the lip parting crease (no mustache interference).',
    };
  } catch {
    return {
      landmarks: baseSafeLandmarks,
      applied: false,
      mustacheDetected: false,
      confidence: 0,
      reason: 'Could not read snapshot pixels — keeping smooth landmark curve.',
    };
  }
}

/**
 * Backward-compatible wrapper returning snapped landmarks ONLY when confidence gates pass.
 */
export async function snapSlitToLipCrease(
  snapshotDataUrl: string,
  landmarks: FaceLandmarks2D,
  searchHalfBandNorm = 0.036,
): Promise<FaceLandmarks2D | null> {
  const res = await snapSlitToLipCreaseSafe(snapshotDataUrl, landmarks, searchHalfBandNorm);
  return res.applied ? res.landmarks : null;
}

export async function detectLandmarksInDataUrl(dataUrl: string): Promise<{
  landmarks: FaceLandmarks2D | null;
  error: string | null;
}> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode model front snapshot image.'));
      el.src = dataUrl;
    });

    const detector = await getImageFaceLandmarker();
    const result = detector.detect(img);
    if (!result.faceLandmarks || result.faceLandmarks.length === 0) {
      return {
        landmarks: null,
        error:
          'MediaPipe did not detect a human face on this model snapshot. Drag the manual guides to trace the eyes, nose, brows, and lip slit directly.',
      };
    }

    return {
      landmarks: extractFaceLandmarks2D(result.faceLandmarks[0]),
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      landmarks: null,
      error: `MediaPipe FaceLandmarker failed to initialize: ${message}. You can still trace the lip slit manually.`,
    };
  }
}

export interface MocapFrameMetrics {
  rawJawRatio: number; // inner lip gap / face height
  rawBrowRatio: number; // mid-brow lift / eyeDist (for calibration)
  rawFurrowRatio: number; // inner-brow gap / eyeDist (for calibration)
  rawGazeY: number; // vertical iris resting offset (for calibration)
  rawEar: number; // average open-eye EAR (for calibration)
  jawOpen: number; // calibrated 0..1 opening mapped to puppet mouth & jaw bone
  leftBlink: number; // 0..1 left eyelid closure (from EAR, zero blendshapes)
  rightBlink: number; // 0..1 right eyelid closure
  squint: number; // 0..1 lower-lid raise squint
  eyeWide: number; // 0..1 upper-lid lift (alert/surprise)
  gazeX: number; // -1 (left) .. +1 (right)
  gazeY: number; // -1 (down) .. +1 (up)
  pupilDilation: number; // 0..1 (0.5 neutral)
  leftBrowRaise: number; // -1..+1
  rightBrowRaise: number; // -1..+1
  browFurrow: number; // 0..1 inner-brow knit
  browArch: number; // -1..+1
  cheekRaise: number; // 0..1 Duchenne cheek lift
  noseScrunch: number; // 0..1 levator nose wrinkle
  microexpression: string; // concise human label
  leftIris?: Point2D;
  rightIris?: Point2D;
  lipAspect: number; // inner lip width / inner lip height (detects wide vs O)
  lipWidthNorm: number; // lip width / inter-ocular width
  headYaw: number; // radians
  headPitch: number; // radians
  headRoll: number; // radians
  suggestedShape: PuppetMouthShape;
  landmarks2D: FaceLandmarks2D;
}

function dist2D(a: NormalizedLandmark, b: NormalizedLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Computes head/neck/jaw angles, discrete puppet mouth shape, eyebrow muscles,
 * iris/pupil gaze, pupil dilation, and microexpressions strictly from MediaPipe
 * 478 anatomical landmarks (zero face morphs / zero blendshape weights).
 */
export function computeMocapMetrics(
  lms: NormalizedLandmark[],
  cal: MocapCalibration,
  prevShape: PuppetMouthShape,
): MocapFrameMetrics {
  const forehead = lms[10];
  const chin = lms[152];
  const leftEyeOuter = lms[33];
  const rightEyeOuter = lms[263];
  const leftCheek = lms[234];
  const rightCheek = lms[454];
  const noseTip = lms[1];

  const upperInner = lms[13];
  const lowerInner = lms[14];
  const leftCorner = lms[61];
  const rightCorner = lms[291];

  const faceHeight = Math.max(dist2D(forehead, chin), 0.08);
  const eyeDist = Math.max(dist2D(leftEyeOuter, rightEyeOuter), 0.04);

  const lipGap = dist2D(upperInner, lowerInner);
  const lipWidth = dist2D(leftCorner, rightCorner);

  const rawJawRatio = lipGap / faceHeight;
  const normalizedDelta =
    (rawJawRatio - cal.closedBaseline) / Math.max(cal.maxOpenDelta, 0.03);
  let jawOpen = Math.max(0, Math.min(1, normalizedDelta * cal.jawGain));
  if (cal.invertJaw) jawOpen = 1 - jawOpen;

  const lipWidthNorm = lipWidth / eyeDist;
  const lipAspect = lipWidth / Math.max(lipGap, 0.002);

  // Head pose approximation from bilateral symmetry and vertical nose offset
  const eyeMidX = (leftEyeOuter.x + rightEyeOuter.x) * 0.5;
  const eyeMidY = (leftEyeOuter.y + rightEyeOuter.y) * 0.5;
  const cheekMidX = (leftCheek.x + rightCheek.x) * 0.5;
  const cheekSpan = Math.max(Math.abs(rightCheek.x - leftCheek.x), 0.05);

  const yawRaw = ((noseTip.x - cheekMidX) / (cheekSpan * 0.5)) * 0.85;
  const headYaw = (cal.mirrorYaw ? -yawRaw : yawRaw) * cal.headGain;

  const neutralNoseDrop = 0.28 * faceHeight;
  const pitchRaw = ((noseTip.y - eyeMidY - neutralNoseDrop) / (faceHeight * 0.28)) * 0.55;
  const headPitch = Math.max(-0.55, Math.min(0.55, pitchRaw * cal.headGain));

  const rollRaw = Math.atan2(rightEyeOuter.y - leftEyeOuter.y, rightEyeOuter.x - leftEyeOuter.x);
  const headRoll = (cal.mirrorYaw ? -rollRaw : rollRaw) * cal.headGain;

  // Discrete puppet mouth shape classifier with mild hysteresis
  let suggestedShape: PuppetMouthShape;
  const closeCut = prevShape === 'closed' ? 0.095 : 0.065;
  if (jawOpen < closeCut) {
    suggestedShape = 'closed';
  } else if (lipWidthNorm < 0.62 && jawOpen >= 0.14) {
    // Pursed narrow lips -> O shape
    suggestedShape = 'O';
  } else if (jawOpen < 0.27 && lipWidthNorm > 0.78 && lipAspect > 4.2) {
    // Tight horizontal parting showing enamel -> teeth
    suggestedShape = 'teeth';
  } else if (jawOpen < 0.48 && lipWidthNorm > 0.84) {
    // Broad stretched opening -> wide
    suggestedShape = 'wide';
  } else if (jawOpen >= 0.5) {
    suggestedShape = 'open';
  } else {
    suggestedShape = 'small';
  }

  // Eye blink, squint & eye-wide strictly from anatomical Eye Aspect Ratio (EAR) — zero blendshapes!
  const leftEyeOuterPt = lms[33];
  const leftEyeInnerPt = lms[133];
  const rightEyeInnerPt = lms[362];
  const rightEyeOuterPt = lms[263];

  const leftEyeW = Math.max(dist2D(leftEyeOuterPt, leftEyeInnerPt), 0.01);
  const leftEyeH = (dist2D(lms[159], lms[145]) + dist2D(lms[158], lms[153])) * 0.5;
  const leftEar = leftEyeH / leftEyeW;
  const rightEyeW = Math.max(dist2D(rightEyeInnerPt, rightEyeOuterPt), 0.01);
  const rightEyeH = (dist2D(lms[386], lms[374]) + dist2D(lms[385], lms[380])) * 0.5;
  const rightEar = rightEyeH / rightEyeW;
  const rawEar = (leftEar + rightEar) * 0.5;

  const baseEar = cal.neutralEar ?? 0.275;
  const earToBlink = (ear: number) => clamp((baseEar - 0.025 - ear) / Math.max(baseEar - 0.12, 0.08), 0, 1);
  const leftBlink = earToBlink(leftEar);
  const rightBlink = earToBlink(rightEar);

  // Subtle squint detected when eyes narrow partially without full blink
  const squint =
    leftBlink > 0.72 && rightBlink > 0.72
      ? 0
      : clamp((baseEar + 0.008 - rawEar) / 0.11, 0, 1);

  // Eye-wide microexpression (upper lid lifted above neutral rest)
  const eyeWide = clamp((rawEar - (baseEar + 0.022)) / 0.095, 0, 1);

  // Iris / pupil gaze tracking from MediaPipe 478 iris landmarks (468 left, 473 right)
  const gazeGain = cal.gazeGain ?? 1.0;
  const leftIrisLm = lms[468] ?? midPoint(leftEyeOuterPt, leftEyeInnerPt);
  const rightIrisLm = lms[473] ?? midPoint(rightEyeInnerPt, rightEyeOuterPt);
  const leftIrisPt: Point2D = { x: leftIrisLm.x, y: leftIrisLm.y };
  const rightIrisPt: Point2D = { x: rightIrisLm.x, y: rightIrisLm.y };

  const computeSingleGaze = (
    iris: Point2D,
    pA: NormalizedLandmark,
    pB: NormalizedLandmark,
    pTop: NormalizedLandmark,
    pBot: NormalizedLandmark,
  ) => {
    const minX = Math.min(pA.x, pB.x);
    const maxX = Math.max(pA.x, pB.x);
    const minY = Math.min(pTop.y, pBot.y);
    const maxY = Math.max(pTop.y, pBot.y);
    const spanX = Math.max(maxX - minX, 0.01);
    const spanY = Math.max(maxY - minY, 0.006);
    const nx = ((iris.x - (minX + maxX) * 0.5) / (spanX * 0.24));
    const ny = (((minY + maxY) * 0.5 - iris.y) / (spanY * 0.34));
    return { nx, ny };
  };

  const gL = computeSingleGaze(leftIrisPt, leftEyeOuterPt, leftEyeInnerPt, lms[159], lms[145]);
  const gR = computeSingleGaze(rightIrisPt, rightEyeInnerPt, rightEyeOuterPt, lms[386], lms[374]);
  const rawGazeX = (gL.nx + gR.nx) * 0.5;
  const rawGazeY = (gL.ny + gR.ny) * 0.5;
  const neutralGazeY = cal.neutralGazeY ?? 0;

  // When both eyes blink nearly shut, freeze gaze near neutral so lids don't cause jumps
  const gazeMask = Math.max(0, 1 - Math.max(leftBlink, rightBlink) * 1.15);
  const gazeX = clamp((cal.mirrorYaw ? -rawGazeX : rawGazeX) * gazeGain * gazeMask, -1, 1);
  const gazeY = clamp((rawGazeY - neutralGazeY) * gazeGain * gazeMask, -1, 1);

  // Subtle pupil dilation driven by iris landmark diameter & alert/surprise arousal
  let irisSpanRatio = 0.42;
  if (lms[469] && lms[471] && lms[474] && lms[476]) {
    const lDia = dist2D(lms[469], lms[471]) / leftEyeW;
    const rDia = dist2D(lms[474], lms[476]) / rightEyeW;
    irisSpanRatio = (lDia + rDia) * 0.5;
  }
  const microGain = cal.microGain ?? 1.0;
  const browGain = cal.browGain ?? 1.0;

  // Eyebrow muscles (frontalis raise, corrugator furrow, arch/tilt) — strictly scale-invariant!
  const lEyeCenterY = (lms[159].y + lms[145].y) * 0.5;
  const rEyeCenterY = (lms[386].y + lms[374].y) * 0.5;
  const lBrowMidY = (lms[105].y + lms[66].y) * 0.5;
  const rBrowMidY = (lms[334].y + lms[296].y) * 0.5;
  const lBrowInnerY = lms[107].y;
  const rBrowInnerY = lms[336].y;
  const lBrowOuterY = lms[70].y;
  const rBrowOuterY = lms[300].y;

  const lBrowRatio = (lEyeCenterY - lBrowMidY) / eyeDist;
  const rBrowRatio = (rEyeCenterY - rBrowMidY) / eyeDist;
  const rawBrowRatio = (lBrowRatio + rBrowRatio) * 0.5;
  const baseBrow = cal.neutralBrowRatio ?? 0.255;

  const leftBrowRaiseRaw = clamp(((lBrowRatio - baseBrow) / 0.085) * browGain, -1, 1);
  const rightBrowRaiseRaw = clamp(((rBrowRatio - baseBrow) / 0.085) * browGain, -1, 1);
  // Swap left/right labels cleanly when mirrored selfie webcam is enabled
  const leftBrowRaise = cal.mirrorYaw ? rightBrowRaiseRaw : leftBrowRaiseRaw;
  const rightBrowRaise = cal.mirrorYaw ? leftBrowRaiseRaw : rightBrowRaiseRaw;

  // Corrugator furrow: inner brows pull closer horizontally & tilt downward
  const rawFurrowRatio = dist2D(lms[107], lms[336]) / eyeDist;
  const baseFurrow = cal.neutralFurrowRatio ?? 0.245;
  const innerClose = clamp((baseFurrow - rawFurrowRatio) / 0.055, 0, 1);
  const innerDrop = clamp((((lBrowInnerY - lBrowOuterY) + (rBrowInnerY - rBrowOuterY)) * 0.5) / eyeDist / 0.045, 0, 1);
  const browFurrow = clamp((innerClose * 0.65 + innerDrop * 0.55) * browGain, 0, 1);

  // Arch vs sad inner tilt
  const lArchRaw = ((lBrowOuterY + lBrowInnerY) * 0.5 - lBrowMidY) / eyeDist;
  const rArchRaw = ((rBrowOuterY + rBrowInnerY) * 0.5 - rBrowMidY) / eyeDist;
  const browArch = clamp((((lArchRaw + rArchRaw) * 0.5 - 0.042) / 0.045) * browGain, -1, 1);

  // Cheek raise (Duchenne smile / orbicularis) & nose scrunch (levator labii) microexpressions
  const lCheekDist = dist2D(lms[145], lms[205]) / eyeDist;
  const rCheekDist = dist2D(lms[374], lms[425]) / eyeDist;
  const avgCheekDist = (lCheekDist + rCheekDist) * 0.5;
  const cheekRaise = clamp(((0.34 - avgCheekDist) / 0.085) * microGain, 0, 1);

  const lNoseLift = dist2D(lms[133], lms[48]) / eyeDist;
  const rNoseLift = dist2D(lms[362], lms[278]) / eyeDist;
  const avgNoseLift = (lNoseLift + rNoseLift) * 0.5;
  const noseScrunch = clamp(((0.43 - avgNoseLift) / 0.065) * microGain, 0, 1);

  // Arousal-driven pupil dilation (neutral 0.5, widens with surprise/wide eyes/brow raise)
  const arousal = Math.max(eyeWide, (leftBrowRaise + rightBrowRaise) * 0.35) - browFurrow * 0.18;
  const pupilDilation = clamp(0.5 + (arousal * 0.38 + (irisSpanRatio - 0.42) * 1.4) * microGain, 0.1, 1);

  // Concise microexpression readout label
  let microexpression = 'Neutral';
  if (leftBlink > 0.72 && rightBlink < 0.32) microexpression = 'Left Wink';
  else if (rightBlink > 0.72 && leftBlink < 0.32) microexpression = 'Right Wink';
  else if (leftBlink > 0.75 && rightBlink > 0.75) microexpression = 'Blink';
  else if (eyeWide > 0.45 && (leftBrowRaise + rightBrowRaise) * 0.5 > 0.35) microexpression = 'Alert / Surprise';
  else if (browFurrow > 0.42 && noseScrunch > 0.35) microexpression = 'Disgust / Scrunch';
  else if (browFurrow > 0.42) microexpression = 'Focused / Furrow';
  else if (Math.abs(leftBrowRaise - rightBrowRaise) > 0.42) microexpression = 'Skeptical';
  else if (cheekRaise > 0.45 && squint > 0.28) microexpression = 'Duchenne Smile';
  else if (squint > 0.45) microexpression = 'Squint';

  return {
    rawJawRatio,
    rawBrowRatio,
    rawFurrowRatio,
    rawGazeY,
    rawEar,
    jawOpen,
    leftBlink,
    rightBlink,
    squint,
    eyeWide,
    gazeX,
    gazeY,
    pupilDilation,
    leftBrowRaise,
    rightBrowRaise,
    browFurrow,
    browArch,
    cheekRaise,
    noseScrunch,
    microexpression,
    leftIris: leftIrisPt,
    rightIris: rightIrisPt,
    lipAspect,
    lipWidthNorm,
    headYaw,
    headPitch,
    headRoll,
    suggestedShape,
    landmarks2D: extractFaceLandmarks2D(lms),
  };
}

/**
 * Samples a hex skin tone right near a normalized point on the snapshot (for auto-matching eyelids).
 */
export async function sampleSkinToneAtPoint(
  snapshotDataUrl: string,
  pt: Point2D,
): Promise<string | null> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode failed'));
      el.src = snapshotDataUrl;
    });
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    const px = Math.max(2, Math.min(c.width - 3, Math.round(pt.x * c.width)));
    const py = Math.max(2, Math.min(c.height - 3, Math.round(pt.y * c.height)));
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const d = ctx.getImageData(px + dx, py + dy, 1, 1).data;
        if (d[3] > 20) {
          r += d[0];
          g += d[1];
          b += d[2];
          n++;
        }
      }
    }
    if (n === 0) return null;
    const hx = (v: number) => Math.round(v / n).toString(16).padStart(2, '0');
    return `#${hx(r)}${hx(g)}${hx(b)}`;
  } catch {
    return null;
  }
}

/**
 * Samples average skin tone around the lip corners from a front snapshot image data URL
 * so the slit collar blends naturally onto any uploaded model.
 */
export async function sampleLipCollarColor(
  snapshotDataUrl: string,
  landmarks: FaceLandmarks2D,
): Promise<{ collarColor: string; lipColor: string } | null> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image decode failed'));
      el.src = snapshotDataUrl;
    });
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);

    const avgAt = (pts: Point2D[]): [number, number, number] => {
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (const p of pts) {
        const px = Math.max(0, Math.min(c.width - 1, Math.round(p.x * c.width)));
        const py = Math.max(0, Math.min(c.height - 1, Math.round(p.y * c.height)));
        const d = ctx.getImageData(px, py, 1, 1).data;
        if (d[3] > 20) {
          r += d[0];
          g += d[1];
          b += d[2];
          count++;
        }
      }
      if (count === 0) return [195, 160, 140];
      return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
    };

    const toHex = ([r, g, b]: [number, number, number]) =>
      `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;

    const lc = landmarks.leftCorner;
    const rc = landmarks.rightCorner;
    const ul = landmarks.upperLipCenter;
    const ll = landmarks.lowerLipCenter;

    const skinPts: Point2D[] = [
      { x: Math.max(0.02, lc.x - 0.045), y: lc.y },
      { x: Math.min(0.98, rc.x + 0.045), y: rc.y },
      { x: ul.x, y: Math.max(0.02, ul.y - 0.045) },
      { x: ll.x, y: Math.min(0.98, ll.y + 0.055) },
    ];
    const lipPts: Point2D[] = [ul, ll, { x: (lc.x + ul.x) * 0.5, y: ul.y }];

    return {
      collarColor: toHex(avgAt(skinPts)),
      lipColor: toHex(avgAt(lipPts)),
    };
  } catch {
    return null;
  }
}

export interface OrientationDetectionResult {
  bestYawDeg: number;
  viewClass: 'front' | 'three-quarter' | 'profile' | 'undetected';
  symmetry: number; // 0..1 (1 = dead-on front)
  landmarks: FaceLandmarks2D | null;
  snapshotDataUrl: string | null;
  error: string | null;
}

function classifyFaceSymmetry(lms: NormalizedLandmark[]): { symmetry: number; viewClass: 'front' | 'three-quarter' | 'profile'; score: number } {
  const leftEyeOuter = lms[33];
  const rightEyeOuter = lms[263];
  const leftCheek = lms[234];
  const rightCheek = lms[454];
  const noseTip = lms[1];

  const eyeMidX = (leftEyeOuter.x + rightEyeOuter.x) * 0.5;
  const cheekSpan = Math.max(Math.abs(rightCheek.x - leftCheek.x), 0.05);
  const eyeDist = Math.max(dist2D(leftEyeOuter, rightEyeOuter), 0.04);

  const noseOffset = Math.abs(noseTip.x - eyeMidX) / eyeDist;
  const symmetry = Math.max(0, Math.min(1, 1 - noseOffset * 1.45));
  const uprightBonus = lms[10].y < lms[152].y ? 20 : -50;
  const score = 100 + symmetry * 45 + (eyeDist / cheekSpan) * 20 + uprightBonus;

  const viewClass: 'front' | 'three-quarter' | 'profile' =
    symmetry >= 0.78 ? 'front' : symmetry >= 0.45 ? 'three-quarter' : 'profile';
  return { symmetry, viewClass, score };
}

/**
 * Tests cardinal Y yaw angles (0, 180, 90, -90) plus 3/4 refinement (±35 deg)
 * using MediaPipe FaceLandmarker to find the true upright Front facing the camera (+Z).
 */
export async function autoDetectFrontOrientation(
  captureAtYaw: (yawDeg: number) => string | null,
  currentYawDeg = 0,
): Promise<OrientationDetectionResult> {
  try {
    const detector = await getImageFaceLandmarker();
    const decodeImg = (dataUrl: string) =>
      new Promise<HTMLImageElement | null>((resolve) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => resolve(null);
        el.src = dataUrl;
      });

    const normalizeDeg = (d: number) => {
      let r = ((d + 180) % 360 + 360) % 360 - 180;
      if (r === -180) r = 180;
      return r;
    };

    const tried = new Set<number>();
    const testYaw = async (yawDeg: number) => {
      const y = normalizeDeg(yawDeg);
      if (tried.has(y)) return null;
      tried.add(y);
      const url = captureAtYaw(y);
      if (!url) return null;
      const img = await decodeImg(url);
      if (!img) return null;
      const result = detector.detect(img);
      if (!result.faceLandmarks || result.faceLandmarks.length === 0) {
        return { yawDeg: y, url, score: -1, symmetry: 0, viewClass: 'profile' as const, lms: null };
      }
      const lms = result.faceLandmarks[0];
      const metrics = classifyFaceSymmetry(lms);
      return { yawDeg: y, url, ...metrics, lms };
    };

    // Always test current orientation first — if it's already a clean front face, return fast!
    const candidates = [currentYawDeg, 0, 180, 90, -90];
    let best: Awaited<ReturnType<typeof testYaw>> = null;
    for (const c of candidates) {
      const res = await testYaw(c);
      if (res && res.score > (best?.score ?? -999)) {
        best = res;
      }
      if (best && best.score > 145 && best.symmetry >= 0.96) {
        break;
      }
    }

    // Fine yaw refinement so front orientation lands dead-on centered facing the camera
    if (best && best.lms) {
      if (best.symmetry < 0.82) {
        for (const offset of [-35, 35, -18, 18, -8, 8]) {
          const res = await testYaw(best.yawDeg + offset);
          if (res && res.score > best.score) best = res;
        }
      } else if (best.symmetry < 0.96) {
        for (const offset of [-10, 10]) {
          const res = await testYaw(best.yawDeg + offset);
          if (res && res.score > best.score) best = res;
        }
      }
    }

    if (!best || !best.lms) {
      return {
        bestYawDeg: currentYawDeg,
        viewClass: 'undetected',
        symmetry: 0,
        landmarks: null,
        snapshotDataUrl: best?.url ?? null,
        error: 'Could not detect a face at 0°/90°/180°/-90°. Adjust Front rotation (Y) manually.',
      };
    }

    return {
      bestYawDeg: best.yawDeg,
      viewClass: best.viewClass,
      symmetry: best.symmetry,
      landmarks: extractFaceLandmarks2D(best.lms),
      snapshotDataUrl: best.url,
      error: null,
    };
  } catch (err) {
    return {
      bestYawDeg: currentYawDeg,
      viewClass: 'undetected',
      symmetry: 0,
      landmarks: null,
      snapshotDataUrl: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

