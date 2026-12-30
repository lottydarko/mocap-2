/**
 * Adaptive One-Euro Filter (Casiez et al.) for ultra-low-latency, jitter-free live mocap.
 * - Low speed (actor sitting still): heavy smoothing -> rock-solid, zero wobble.
 * - High speed (quick head turn, blink, jaw snap, eye saccade): minimal lag -> instant response.
 */
export class OneEuroFilter {
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;
  private xPrev: number | null = null;
  private dxPrev = 0;
  private tPrev: number | null = null;

  constructor(minCutoff = 1.2, beta = 0.08, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1.0 / (2 * Math.PI * Math.max(cutoff, 0.001));
    return 1.0 / (1.0 + tau / Math.max(dt, 1e-4));
  }

  reset(value?: number): void {
    this.xPrev = value !== undefined ? value : null;
    this.dxPrev = 0;
    this.tPrev = null;
  }

  filter(x: number, timestampSec: number): number {
    if (this.xPrev === null || this.tPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      this.tPrev = timestampSec;
      return x;
    }

    const dt = Math.min(Math.max(timestampSec - this.tPrev, 1 / 240), 0.25);
    this.tPrev = timestampSec;

    const dx = (x - this.xPrev) / dt;
    const aD = this.alpha(this.dCutoff, dt);
    const edx = this.dxPrev + aD * (dx - this.dxPrev);
    this.dxPrev = edx;

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const a = this.alpha(cutoff, dt);
    const out = this.xPrev + a * (x - this.xPrev);
    this.xPrev = out;
    return out;
  }

  get last(): number {
    return this.xPrev ?? 0;
  }
}

export interface StabilizedActorPose {
  headYaw: number;
  headPitch: number;
  headRoll: number;
  jawOpen: number;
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
  isSittingStill: boolean;
  autoCalibrated: boolean;
}

/**
 * Stabilizes all head, jaw, eyelid, pupil, brow, and microexpression channels
 * using tuned One-Euro filters, sitting-still motion detection, hysteresis deadzones,
 * and automatic resting-posture calibration so the character stays calm & rock-solid
 * when the actor is sitting down looking at the screen, yet responds instantaneously to motion.
 */
export class MocapStabilizer {
  private fYaw = new OneEuroFilter(0.95, 2.8, 1.2);
  private fPitch = new OneEuroFilter(0.95, 2.8, 1.2);
  private fRoll = new OneEuroFilter(0.85, 2.4, 1.2);
  private fJaw = new OneEuroFilter(1.8, 6.5, 1.5);
  private fLBlink = new OneEuroFilter(4.5, 18.0, 2.0);
  private fRBlink = new OneEuroFilter(4.5, 18.0, 2.0);
  private fSquint = new OneEuroFilter(1.4, 4.5, 1.2);
  private fWide = new OneEuroFilter(1.8, 5.5, 1.4);
  private fGazeX = new OneEuroFilter(2.6, 8.5, 1.6);
  private fGazeY = new OneEuroFilter(2.4, 7.5, 1.6);
  private fPupil = new OneEuroFilter(1.1, 2.5, 1.0);
  private fLBrow = new OneEuroFilter(1.5, 5.2, 1.3);
  private fRBrow = new OneEuroFilter(1.5, 5.2, 1.3);
  private fFurrow = new OneEuroFilter(1.3, 4.5, 1.2);
  private fArch = new OneEuroFilter(1.2, 3.8, 1.2);
  private fCheek = new OneEuroFilter(1.2, 3.5, 1.2);
  private fNose = new OneEuroFilter(1.3, 4.0, 1.2);
  private fLArmRaise = new OneEuroFilter(1.15, 3.8, 1.2);
  private fLArmFwd = new OneEuroFilter(1.15, 3.6, 1.2);
  private fLElbow = new OneEuroFilter(1.3, 4.2, 1.2);
  private fRArmRaise = new OneEuroFilter(1.15, 3.8, 1.2);
  private fRArmFwd = new OneEuroFilter(1.15, 3.6, 1.2);
  private fRElbow = new OneEuroFilter(1.3, 4.2, 1.2);

  // Deadzone-latched outputs to stop micro-tremors completely while seated
  private locked = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    jaw: 0,
    lBlink: 0,
    rBlink: 0,
    squint: 0,
    wide: 0,
    gazeX: 0,
    gazeY: 0,
    pupil: 0.5,
    lBrow: 0,
    rBrow: 0,
    furrow: 0,
    arch: 0,
    cheek: 0,
    nose: 0,
    lArmRaise: 0,
    lArmFwd: 0,
    lElbow: 0,
    rArmRaise: 0,
    rArmFwd: 0,
    rElbow: 0,
  };

  // Sitting-posture neutral offsets (calibrated quietly once actor holds steady)
  private restHeadYaw = 0;
  private restHeadPitch = 0;
  private restHeadRoll = 0;
  private calibFrames: {
    yaw: number;
    pitch: number;
    roll: number;
    jaw: number;
    brow: number;
    furrow: number;
    gazeY: number;
    ear: number;
  }[] = [];
  private isAutoCalibrated = false;
  private stillCounter = 0;
  private prevRawYaw = 0;
  private prevRawPitch = 0;
  private prevRawJaw = 0;

  // Derived auto-calibration offsets for MediaPipe baseline
  public neutralBaseline: {
    jaw?: number;
    brow?: number;
    furrow?: number;
    gazeY?: number;
    ear?: number;
  } | null = null;

  reset(): void {
    [
      this.fYaw, this.fPitch, this.fRoll, this.fJaw,
      this.fLBlink, this.fRBlink, this.fSquint, this.fWide,
      this.fGazeX, this.fGazeY, this.fPupil,
      this.fLBrow, this.fRBrow, this.fFurrow, this.fArch,
      this.fCheek, this.fNose,
      this.fLArmRaise, this.fLArmFwd, this.fLElbow,
      this.fRArmRaise, this.fRArmFwd, this.fRElbow,
    ].forEach((f) => f.reset());
    this.locked = {
      yaw: 0, pitch: 0, roll: 0, jaw: 0,
      lBlink: 0, rBlink: 0, squint: 0, wide: 0,
      gazeX: 0, gazeY: 0, pupil: 0.5,
      lBrow: 0, rBrow: 0, furrow: 0, arch: 0, cheek: 0, nose: 0,
      lArmRaise: 0, lArmFwd: 0, lElbow: 0,
      rArmRaise: 0, rArmFwd: 0, rElbow: 0,
    };
    this.calibFrames = [];
    this.isAutoCalibrated = false;
    this.neutralBaseline = null;
    this.restHeadYaw = 0;
    this.restHeadPitch = 0;
    this.restHeadRoll = 0;
    this.stillCounter = 0;
  }

  captureNeutralNow(raw: {
    yaw: number;
    pitch: number;
    roll: number;
    jaw: number;
    brow: number;
    furrow: number;
    gazeY: number;
    ear: number;
  }): void {
    this.restHeadYaw = raw.yaw;
    this.restHeadPitch = raw.pitch;
    this.restHeadRoll = raw.roll;
    this.neutralBaseline = {
      jaw: raw.jaw,
      brow: raw.brow,
      furrow: raw.furrow,
      gazeY: raw.gazeY,
      ear: raw.ear,
    };
    this.isAutoCalibrated = true;
    this.locked.yaw = 0;
    this.locked.pitch = 0;
    this.locked.roll = 0;
    this.locked.jaw = 0;
    this.locked.lBlink = 0;
    this.locked.rBlink = 0;
    this.locked.squint = 0;
    this.locked.wide = 0;
    this.locked.gazeX = 0;
    this.locked.gazeY = 0;
    this.locked.lBrow = 0;
    this.locked.rBrow = 0;
    this.locked.furrow = 0;
  }

  private deadzone(val: number, prev: number, zone: number, zeroSnap = 0): number {
    if (zeroSnap > 0 && Math.abs(val) < zeroSnap) return 0;
    if (Math.abs(val - prev) < zone) return prev;
    return val;
  }

  update(
    raw: {
      headYaw: number;
      headPitch: number;
      headRoll: number;
      jawOpen: number;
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
      leftArmRaise?: number;
      leftArmForward?: number;
      leftElbowBend?: number;
      rightArmRaise?: number;
      rightArmForward?: number;
      rightElbowBend?: number;
      rawJawRatio: number;
      rawBrowRatio: number;
      rawFurrowRatio: number;
      rawGazeY: number;
      rawEar: number;
    },
    timestampMs: number,
    smoothingAmount = 0.25,
  ): StabilizedActorPose {
    const tSec = timestampMs * 0.001;

    // Detect if actor is sitting relatively still (low frame-to-frame head & jaw delta)
    const dHead =
      Math.abs(raw.headYaw - this.prevRawYaw) + Math.abs(raw.headPitch - this.prevRawPitch);
    const dJaw = Math.abs(raw.jawOpen - this.prevRawJaw);
    this.prevRawYaw = raw.headYaw;
    this.prevRawPitch = raw.headPitch;
    this.prevRawJaw = raw.jawOpen;

    const frameQuiet = dHead < 0.022 && dJaw < 0.045;
    if (frameQuiet) this.stillCounter = Math.min(60, this.stillCounter + 1);
    else this.stillCounter = Math.max(0, this.stillCounter - 3);
    const isSittingStill = this.stillCounter >= 10;

    // Auto-calibrate seated posture silently across the first 12 quiet frames!
    if (!this.isAutoCalibrated && frameQuiet && raw.leftBlink < 0.35 && raw.rightBlink < 0.35) {
      this.calibFrames.push({
        yaw: raw.headYaw,
        pitch: raw.headPitch,
        roll: raw.headRoll,
        jaw: raw.rawJawRatio,
        brow: raw.rawBrowRatio,
        furrow: raw.rawFurrowRatio,
        gazeY: raw.rawGazeY,
        ear: raw.rawEar,
      });
      if (this.calibFrames.length >= 12) {
        const avg = (fn: (f: (typeof this.calibFrames)[number]) => number) =>
          this.calibFrames.reduce((a, b) => a + fn(b), 0) / this.calibFrames.length;
        this.restHeadYaw = avg((f) => f.yaw);
        this.restHeadPitch = avg((f) => f.pitch);
        this.restHeadRoll = avg((f) => f.roll);
        this.neutralBaseline = {
          jaw: Math.max(0.005, avg((f) => f.jaw)),
          brow: avg((f) => f.brow),
          furrow: avg((f) => f.furrow),
          gazeY: avg((f) => f.gazeY),
          ear: Math.max(0.2, Math.min(0.36, avg((f) => f.ear))),
        };
        this.isAutoCalibrated = true;
      }
    }

    // Center head pose on actor's seated posture so leaning slightly back/down reads neutral
    const relYaw = raw.headYaw - this.restHeadYaw;
    const relPitch = raw.headPitch - this.restHeadPitch;
    const relRoll = raw.headRoll - this.restHeadRoll;

    // Extra stillness damping scale derived from smoothing slider
    const st = Math.max(0.5, Math.min(1.8, 0.7 + smoothingAmount * 1.4));

    const y = this.fYaw.filter(relYaw, tSec);
    const p = this.fPitch.filter(relPitch, tSec);
    const r = this.fRoll.filter(relRoll, tSec);
    const j = this.fJaw.filter(raw.jawOpen, tSec);
    const lb = this.fLBlink.filter(raw.leftBlink, tSec);
    const rb = this.fRBlink.filter(raw.rightBlink, tSec);
    const sq = this.fSquint.filter(raw.squint, tSec);
    const wd = this.fWide.filter(raw.eyeWide, tSec);
    const gx = this.fGazeX.filter(raw.gazeX, tSec);
    const gy = this.fGazeY.filter(raw.gazeY, tSec);
    const pd = this.fPupil.filter(raw.pupilDilation, tSec);
    const bl = this.fLBrow.filter(raw.leftBrowRaise, tSec);
    const br = this.fRBrow.filter(raw.rightBrowRaise, tSec);
    const fur = this.fFurrow.filter(raw.browFurrow, tSec);
    const ar = this.fArch.filter(raw.browArch, tSec);
    const ch = this.fCheek.filter(raw.cheekRaise, tSec);
    const ns = this.fNose.filter(raw.noseScrunch, tSec);
    const lar = this.fLArmRaise.filter(raw.leftArmRaise ?? 0, tSec);
    const laf = this.fLArmFwd.filter(raw.leftArmForward ?? 0, tSec);
    const leb = this.fLElbow.filter(raw.leftElbowBend ?? 0, tSec);
    const rar = this.fRArmRaise.filter(raw.rightArmRaise ?? 0, tSec);
    const raf = this.fRArmFwd.filter(raw.rightArmForward ?? 0, tSec);
    const reb = this.fRElbow.filter(raw.rightElbowBend ?? 0, tSec);

    // Tighter stillness deadzones when seated still — eliminates phantom shaking/twitching!
    const headDz = (isSittingStill ? 0.02 : 0.008) * st;
    const headZero = isSittingStill ? 0.032 : 0.014;
    this.locked.yaw = this.deadzone(y, this.locked.yaw, headDz, headZero);
    this.locked.pitch = this.deadzone(p, this.locked.pitch, headDz, headZero);
    this.locked.roll = this.deadzone(r, this.locked.roll, headDz * 0.9, headZero);

    // Jaw strictly locked to 0 while actor mouth is closed/relaxed
    const jawDz = isSittingStill ? 0.032 : 0.012;
    this.locked.jaw = this.deadzone(j, this.locked.jaw, jawDz, 0.085);

    // Eyelid noise floor: ignore tiny EAR jitter so eyes don't flicker while reading screen!
    const blinkDz = isSittingStill ? 0.045 : 0.022;
    this.locked.lBlink = this.deadzone(lb, this.locked.lBlink, blinkDz, 0.14);
    this.locked.rBlink = this.deadzone(rb, this.locked.rBlink, blinkDz, 0.14);
    this.locked.squint = this.deadzone(sq, this.locked.squint, 0.055, 0.16);
    this.locked.wide = this.deadzone(wd, this.locked.wide, 0.055, 0.16);

    // Responsive eye saccades with calm center deadzone
    const gazeDz = isSittingStill ? 0.055 : 0.025;
    this.locked.gazeX = this.deadzone(gx, this.locked.gazeX, gazeDz, 0.08);
    this.locked.gazeY = this.deadzone(gy, this.locked.gazeY, gazeDz, 0.08);
    this.locked.pupil = this.deadzone(pd, this.locked.pupil, 0.035);

    // Eyebrow & microexpression deadzones so seated face stays calm & natural
    const browDz = isSittingStill ? 0.065 : 0.028;
    const browZero = isSittingStill ? 0.11 : 0.06;
    this.locked.lBrow = this.deadzone(bl, this.locked.lBrow, browDz, browZero);
    this.locked.rBrow = this.deadzone(br, this.locked.rBrow, browDz, browZero);
    this.locked.furrow = this.deadzone(fur, this.locked.furrow, 0.055, 0.14);
    this.locked.arch = this.deadzone(ar, this.locked.arch, 0.065, 0.12);
    this.locked.cheek = this.deadzone(ch, this.locked.cheek, 0.06, 0.16);
    this.locked.nose = this.deadzone(ns, this.locked.nose, 0.06, 0.16);

    // Arm deadzones keep shoulders & elbows calm while actor sits resting
    const armDz = isSittingStill ? 0.055 : 0.024;
    const armZero = isSittingStill ? 0.09 : 0.04;
    this.locked.lArmRaise = this.deadzone(lar, this.locked.lArmRaise, armDz, armZero);
    this.locked.lArmFwd = this.deadzone(laf, this.locked.lArmFwd, armDz, armZero);
    this.locked.lElbow = this.deadzone(leb, this.locked.lElbow, armDz, armZero);
    this.locked.rArmRaise = this.deadzone(rar, this.locked.rArmRaise, armDz, armZero);
    this.locked.rArmFwd = this.deadzone(raf, this.locked.rArmFwd, armDz, armZero);
    this.locked.rElbow = this.deadzone(reb, this.locked.rElbow, armDz, armZero);

    return {
      headYaw: this.locked.yaw,
      headPitch: this.locked.pitch,
      headRoll: this.locked.roll,
      jawOpen: this.locked.jaw,
      leftBlink: this.locked.lBlink,
      rightBlink: this.locked.rBlink,
      squint: this.locked.squint,
      eyeWide: this.locked.wide,
      gazeX: this.locked.gazeX,
      gazeY: this.locked.gazeY,
      pupilDilation: this.locked.pupil,
      leftBrowRaise: this.locked.lBrow,
      rightBrowRaise: this.locked.rBrow,
      browFurrow: this.locked.furrow,
      browArch: this.locked.arch,
      cheekRaise: this.locked.cheek,
      noseScrunch: this.locked.nose,
      leftArmRaise: this.locked.lArmRaise,
      leftArmForward: this.locked.lArmFwd,
      leftElbowBend: this.locked.lElbow,
      rightArmRaise: this.locked.rArmRaise,
      rightArmForward: this.locked.rArmFwd,
      rightElbowBend: this.locked.rElbow,
      isSittingStill,
      autoCalibrated: this.isAutoCalibrated,
    };
  }
}
