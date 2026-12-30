import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Film,
  Mic,
  MicOff,
  Play,
  Square,
  Upload,
  Volume2,
} from 'lucide-react';
import {
  computeMocapMetrics,
  getVideoFaceLandmarker,
  type MocapFrameMetrics,
} from '../lib/faceLandmarker';
import { MocapStabilizer } from '../lib/mocapFilter';
import {
  computeArmPoseMetrics,
  drawPoseOverlay,
  getVideoPoseLandmarker,
  type ArmPoseMetrics,
} from '../lib/poseLandmarker';
import {
  buildPhonemeTimeline,
  classifyAudioFrame,
  getCueAtTime,
  getTotalTimelineDurationMs,
} from '../lib/lipSync';
import { EmotionDirectorPanel } from './EmotionDirectorPanel';
import { createDefaultEmotionDirector } from '../lib/emotionLibrary';
import type {
  BonePoseState,
  EmotionDirectorConfig,
  LipSyncCue,
  MocapCalibration,
  PuppetMouthShape,
} from '../types/rig';
import { MOUTH_SHAPE_LABELS } from '../types/rig';

interface MocapPanelProps {
  calibration: MocapCalibration;
  onCalibrationChange: (next: MocapCalibration) => void;
  emotionDirector?: EmotionDirectorConfig;
  onEmotionDirectorChange?: (next: EmotionDirectorConfig) => void;
  lipSyncText: string;
  lipSyncWpm: number;
  onLipSyncSettingsChange: (text: string, wpm: number) => void;
  onPoseFrame: (pose: BonePoseState, syncUi?: boolean) => void;
  onSourceStop: () => void;
}

const NEUTRAL_POSE: BonePoseState = {
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  jawOpen: 0,
  activeShape: 'closed',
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
};

export function MocapPanel({
  calibration,
  onCalibrationChange,
  emotionDirector,
  onEmotionDirectorChange,
  lipSyncText,
  lipSyncWpm,
  onLipSyncSettingsChange,
  onPoseFrame,
  onSourceStop,
}: MocapPanelProps) {
  const [subMode, setSubMode] = useState<'camera' | 'emotions' | 'lipsync'>('camera');
  const [localDirector, setLocalDirector] = useState<EmotionDirectorConfig>(
    () => emotionDirector ?? createDefaultEmotionDirector(),
  );
  const activeDirector = emotionDirector ?? localDirector;
  const setDirector = (next: EmotionDirectorConfig) => {
    setLocalDirector(next);
    onEmotionDirectorChange?.(next);
  };

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const rvfcRef = useRef<number | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const prevShapeRef = useRef<PuppetMouthShape>('closed');
  const stabilizerRef = useRef<MocapStabilizer>(new MocapStabilizer());
  const lastRawRef = useRef<{
    yaw: number;
    pitch: number;
    roll: number;
    jaw: number;
    brow: number;
    furrow: number;
    gazeY: number;
    ear: number;
  }>({ yaw: 0, pitch: 0, roll: 0, jaw: 0.02, brow: 0.255, furrow: 0.245, gazeY: 0, ear: 0.275 });
  const calRef = useRef<MocapCalibration>(calibration);
  calRef.current = calibration;

  const [sourceKind, setSourceKind] = useState<'none' | 'webcam' | 'video'>('none');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [landmarkerStatus, setLandmarkerStatus] = useState<string | null>(null);
  const [liveMetrics, setLiveMetrics] = useState<MocapFrameMetrics | null>(null);
  const [liveArms, setLiveArms] = useState<ArmPoseMetrics | null>(null);
  const [isSittingStill, setIsSittingStill] = useState(false);
  const [autoCalibrated, setAutoCalibrated] = useState(false);
  const [fallbackFileName, setFallbackFileName] = useState<string | null>(null);
  const poseDetectorRef = useRef<Awaited<ReturnType<typeof getVideoPoseLandmarker>> | null>(null);
  const poseLoadingRef = useRef(false);

  // Audio / Phoneme lip-sync state
  const [cues, setCues] = useState<LipSyncCue[]>(() => buildPhonemeTimeline(lipSyncText, lipSyncWpm));
  const [isPlayingScript, setIsPlayingScript] = useState(false);
  const [scriptTimeMs, setScriptTimeMs] = useState(0);
  const [activeCue, setActiveCue] = useState<LipSyncCue | null>(null);
  const scriptRafRef = useRef<number>(0);
  const scriptStartRef = useRef<number>(0);

  // Web Audio Mic / File state
  const [audioSourceKind, setAudioSourceKind] = useState<'none' | 'mic' | 'file'>('none');
  const [audioError, setAudioError] = useState<string | null>(null);
  const [audioRms, setAudioRms] = useState(0);
  const [audioShape, setAudioShape] = useState<PuppetMouthShape>('closed');
  const [audioFileName, setAudioFileName] = useState<string | null>(null);
  const [audioSensitivity, setAudioSensitivity] = useState(1.1);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioRafRef = useRef<number>(0);
  const audioSensitivityRef = useRef<number>(audioSensitivity);
  audioSensitivityRef.current = audioSensitivity;

  const stopCameraOrVideo = () => {
    cancelAnimationFrame(rafRef.current);
    const v = videoRef.current as (HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void }) | null;
    if (v && rvfcRef.current !== null && v.cancelVideoFrameCallback) {
      v.cancelVideoFrameCallback(rvfcRef.current);
      rvfcRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (v) {
      v.pause();
      v.srcObject = null;
      v.removeAttribute('src');
      v.load();
    }
    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
    }
    stabilizerRef.current.reset();
    prevShapeRef.current = 'closed';
    setSourceKind('none');
    setLiveMetrics(null);
    setLiveArms(null);
    setIsSittingStill(false);
    setAutoCalibrated(false);
    setLandmarkerStatus(null);
    const ov = overlayRef.current;
    if (ov) ov.getContext('2d')?.clearRect(0, 0, ov.width, ov.height);
    onSourceStop();
  };

  const stopAudio = () => {
    cancelAnimationFrame(audioRafRef.current);
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((t) => t.stop());
      audioStreamRef.current = null;
    }
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setAudioSourceKind('none');
    setAudioRms(0);
    setAudioShape('closed');
  };

  const stopScript = () => {
    cancelAnimationFrame(scriptRafRef.current);
    setIsPlayingScript(false);
    setActiveCue(null);
  };

  useEffect(() => {
    return () => {
      stopCameraOrVideo();
      stopAudio();
      stopScript();
    };
  }, []);

  const drawOverlay = (
    metrics: MocapFrameMetrics | null,
    arms: ArmPoseMetrics | null,
    video: HTMLVideoElement,
  ) => {
    const canvas = overlayRef.current;
    if (!canvas) return;
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const w = canvas.width;
    const h = canvas.height;
    // Draw live upper-body arm tracking skeleton beneath face contour markers
    drawPoseOverlay(ctx, arms, w, h);
    if (!metrics) return;

    const lm = metrics.landmarks2D;

    const drawPoly = (pts: { x: number; y: number }[], color: string, close = false, lw = 1.6) => {
      if (pts.length < 2) return;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x * w, p.y * h);
        else ctx.lineTo(p.x * w, p.y * h);
      });
      if (close) ctx.closePath();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.stroke();
    };

    // Eyebrows glow brighter amber when furrowed/knitted
    const browColor = metrics.browFurrow > 0.35 ? '#fb923c' : '#38bdf8';
    drawPoly(lm.leftBrow, browColor, false, metrics.browFurrow > 0.35 ? 2.2 : 1.7);
    drawPoly(lm.rightBrow, browColor, false, metrics.browFurrow > 0.35 ? 2.2 : 1.7);
    drawPoly(lm.leftEye, '#34d399', true);
    drawPoly(lm.rightEye, '#34d399', true);
    drawPoly(lm.outerLips, '#fb7185', true, 1.3);
    drawPoly(lm.slitCurve, '#f59e0b', false, 1.8);

    // Live iris / pupil gaze reticle markers
    const drawIris = (pt?: { x: number; y: number }) => {
      if (!pt) return;
      const x = pt.x * w;
      const y = pt.y * h;
      const r = 3 + metrics.pupilDilation * 2.5;
      ctx.strokeStyle = '#67e8f9';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(x, y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    };
    drawIris(metrics.leftIris);
    drawIris(metrics.rightIris);

    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.arc(lm.noseTip.x * w, lm.noseTip.y * h, 2.5, 0, Math.PI * 2);
    ctx.fill();
  };

  const startTrackingLoop = async (kind: 'webcam' | 'video') => {
    setLandmarkerStatus('Loading MediaPipe FaceLandmarker...');
    let detector;
    try {
      detector = await getVideoFaceLandmarker();
      setLandmarkerStatus(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLandmarkerStatus(null);
      setCameraError(`FaceLandmarker error: ${msg}`);
      stopCameraOrVideo();
      return;
    }

    stabilizerRef.current.reset();
    let lastVideoTime = -1;
    let lastUiUpdate = 0;
    let active = true;

    // Lazily warm up PoseLandmarker in parallel without blocking face tracking
    const ensurePoseLandmarker = () => {
      if (poseDetectorRef.current || poseLoadingRef.current || calRef.current.trackArms === false) return;
      poseLoadingRef.current = true;
      getVideoPoseLandmarker()
        .then((pd) => {
          poseDetectorRef.current = pd;
        })
        .catch(() => {})
        .finally(() => {
          poseLoadingRef.current = false;
        });
    };
    ensurePoseLandmarker();

    const processFrame = (nowMs: number) => {
      const video = videoRef.current;
      if (!video || !active) return;
      if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        const result = detector.detectForVideo(video, nowMs);
        let armMetrics: ArmPoseMetrics | null = null;

        if (calRef.current.trackArms !== false) {
          ensurePoseLandmarker();
          if (poseDetectorRef.current) {
            try {
              const pRes = poseDetectorRef.current.detectForVideo(video, nowMs);
              if (pRes.landmarks && pRes.landmarks.length > 0) {
                armMetrics = computeArmPoseMetrics(pRes.landmarks[0], {
                  mirrorYaw: calRef.current.mirrorYaw,
                  armGain: calRef.current.armGain ?? 1.0,
                });
              }
            } catch {
              // Ignore occasional pose timestamp warnings
            }
          }
        }

        if (result.faceLandmarks && result.faceLandmarks.length > 0) {
          const base = stabilizerRef.current.neutralBaseline;
          const effCal: MocapCalibration = base
            ? {
                ...calRef.current,
                closedBaseline: base.jaw ?? calRef.current.closedBaseline,
                neutralBrowRatio: base.brow ?? calRef.current.neutralBrowRatio,
                neutralFurrowRatio: base.furrow ?? calRef.current.neutralFurrowRatio,
                neutralGazeY: base.gazeY ?? calRef.current.neutralGazeY,
                neutralEar: base.ear ?? calRef.current.neutralEar,
              }
            : calRef.current;

          const metrics = computeMocapMetrics(
            result.faceLandmarks[0],
            effCal,
            prevShapeRef.current,
          );
          lastRawRef.current = {
            yaw: metrics.headYaw,
            pitch: metrics.headPitch,
            roll: metrics.headRoll,
            jaw: metrics.rawJawRatio,
            brow: metrics.rawBrowRatio,
            furrow: metrics.rawFurrowRatio,
            gazeY: metrics.rawGazeY,
            ear: metrics.rawEar,
          };

          const stPose = stabilizerRef.current.update(
            {
              ...metrics,
              leftArmRaise: armMetrics?.leftArmRaise ?? 0,
              leftArmForward: armMetrics?.leftArmForward ?? 0,
              leftElbowBend: armMetrics?.leftElbowBend ?? 0,
              rightArmRaise: armMetrics?.rightArmRaise ?? 0,
              rightArmForward: armMetrics?.rightArmForward ?? 0,
              rightElbowBend: armMetrics?.rightElbowBend ?? 0,
            },
            nowMs,
            calRef.current.smoothing,
          );

          // Lock mouth closed cleanly when actor jaw sits still in neutral zone
          const finalShape: PuppetMouthShape =
            stPose.jawOpen <= 0.085 ? 'closed' : metrics.suggestedShape;
          const shapeChanged = finalShape !== prevShapeRef.current;
          prevShapeRef.current = finalShape;

          const uiDue = nowMs - lastUiUpdate > 110;
          // Direct imperative fast-path to Three.js (zero React re-render latency on every frame!)
          onPoseFrame(
            {
              headYaw: stPose.headYaw,
              headPitch: stPose.headPitch,
              headRoll: stPose.headRoll,
              jawOpen: stPose.jawOpen,
              activeShape: finalShape,
              leftBlink: stPose.leftBlink,
              rightBlink: stPose.rightBlink,
              squint: stPose.squint,
              eyeWide: stPose.eyeWide,
              gazeX: stPose.gazeX,
              gazeY: stPose.gazeY,
              pupilDilation: stPose.pupilDilation,
              leftBrowRaise: stPose.leftBrowRaise,
              rightBrowRaise: stPose.rightBrowRaise,
              browFurrow: stPose.browFurrow,
              browArch: stPose.browArch,
              cheekRaise: stPose.cheekRaise,
              noseScrunch: stPose.noseScrunch,
              leftArmRaise: stPose.leftArmRaise,
              leftArmForward: stPose.leftArmForward,
              leftElbowBend: stPose.leftElbowBend,
              rightArmRaise: stPose.rightArmRaise,
              rightArmForward: stPose.rightArmForward,
              rightElbowBend: stPose.rightElbowBend,
            },
            shapeChanged || uiDue,
          );

          drawOverlay(metrics, armMetrics, video);

          if (uiDue) {
            lastUiUpdate = nowMs;
            setLiveMetrics(metrics);
            setLiveArms(armMetrics);
            setIsSittingStill(stPose.isSittingStill);
            setAutoCalibrated(stPose.autoCalibrated);
          }
        } else {
          drawOverlay(null, armMetrics, video);
        }
      }
    };

    const videoEl = videoRef.current as (HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number) => void) => number;
    }) | null;

    if (videoEl && typeof videoEl.requestVideoFrameCallback === 'function') {
      const onVideoFrame = (now: number) => {
        if (!videoRef.current) {
          active = false;
          return;
        }
        processFrame(now || performance.now());
        rvfcRef.current = videoEl.requestVideoFrameCallback!(onVideoFrame);
      };
      rvfcRef.current = videoEl.requestVideoFrameCallback(onVideoFrame);
    } else {
      const loop = () => {
        if (!videoRef.current) {
          active = false;
          return;
        }
        processFrame(performance.now());
        if (kind === 'webcam' || !videoRef.current.ended) {
          rafRef.current = requestAnimationFrame(loop);
        } else {
          rafRef.current = requestAnimationFrame(loop);
        }
      };
      rafRef.current = requestAnimationFrame(loop);
    }
  };

  const handleStartWebcam = async () => {
    stopScript();
    stopAudio();
    stopCameraOrVideo();
    setCameraError(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'NotSupportedError: navigator.mediaDevices.getUserMedia is unavailable in this browser context. Use the Video Fallback upload below.',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 60, min: 24 },
        },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current!;
      video.srcObject = stream;
      video.muted = true;
      await video.play();
      setSourceKind('webcam');
      await startTrackingLoop('webcam');
    } catch (err) {
      const name = err instanceof DOMException ? err.name : 'Error';
      const message = err instanceof Error ? err.message : String(err);
      setCameraError(`${name}: ${message}`);
      stopCameraOrVideo();
    }
  };

  const handleVideoFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    stopScript();
    stopAudio();
    stopCameraOrVideo();
    setCameraError(null);

    try {
      const url = URL.createObjectURL(file);
      videoUrlRef.current = url;
      const video = videoRef.current!;
      video.src = url;
      video.loop = true;
      video.muted = true;
      await video.play();
      setFallbackFileName(file.name);
      setSourceKind('video');
      await startTrackingLoop('video');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCameraError(`VideoPlaybackError: ${msg}`);
      stopCameraOrVideo();
    }
  };

  const handleCalibrateNeutral = () => {
    const r = lastRawRef.current;
    stabilizerRef.current.captureNeutralNow(r);
    onCalibrationChange({
      ...calibration,
      closedBaseline: Number(r.jaw.toFixed(4)),
      neutralBrowRatio: Number(r.brow.toFixed(4)),
      neutralFurrowRatio: Number(r.furrow.toFixed(4)),
      neutralGazeY: Number(r.gazeY.toFixed(4)),
      neutralEar: Number(r.ear.toFixed(4)),
    });
    setAutoCalibrated(true);
    setIsSittingStill(true);
  };

  const handleToggleScript = () => {
    if (isPlayingScript) {
      stopScript();
      onPoseFrame(NEUTRAL_POSE, true);
      return;
    }

    stopCameraOrVideo();
    stopAudio();

    const freshCues = buildPhonemeTimeline(lipSyncText, lipSyncWpm);
    setCues(freshCues);
    const totalMs = getTotalTimelineDurationMs(freshCues);
    if (totalMs <= 0) return;

    setIsPlayingScript(true);
    scriptStartRef.current = performance.now();

    const step = (now: number) => {
      const elapsed = now - scriptStartRef.current;
      if (elapsed >= totalMs) {
        setScriptTimeMs(totalMs);
        setIsPlayingScript(false);
        setActiveCue(null);
        onPoseFrame(NEUTRAL_POSE, true);
        return;
      }
      const cue = getCueAtTime(freshCues, elapsed);
      setScriptTimeMs(elapsed);
      setActiveCue(cue);
      if (cue) {
        onPoseFrame(
          {
            ...NEUTRAL_POSE,
            headPitch: cue.jawOpen * 0.05,
            jawOpen: cue.jawOpen,
            activeShape: cue.shape,
            leftBrowRaise: cue.shape === 'open' || cue.shape === 'wide' ? cue.jawOpen * 0.25 : 0,
            rightBrowRaise: cue.shape === 'open' || cue.shape === 'wide' ? cue.jawOpen * 0.25 : 0,
            cheekRaise: cue.shape === 'wide' ? 0.35 : 0,
          },
          true,
        );
      }
      scriptRafRef.current = requestAnimationFrame(step);
    };

    scriptRafRef.current = requestAnimationFrame(step);
  };

  const startAudioAnalyserLoop = (analyser: AnalyserNode, sampleRate: number) => {
    const data = new Uint8Array(analyser.frequencyBinCount);
    let lastUi = 0;

    const tick = () => {
      analyser.getByteFrequencyData(data);
      const { shape, jawOpen, rms } = classifyAudioFrame(
        data,
        sampleRate,
        audioSensitivityRef.current,
      );
      const now = performance.now();
      const uiDue = now - lastUi > 80;
      onPoseFrame(
        {
          ...NEUTRAL_POSE,
          headPitch: jawOpen * 0.04,
          jawOpen,
          activeShape: shape,
        },
        uiDue,
      );
      if (uiDue) {
        lastUi = now;
        setAudioRms(rms);
        setAudioShape(shape);
      }
      audioRafRef.current = requestAnimationFrame(tick);
    };
    audioRafRef.current = requestAnimationFrame(tick);
  };

  const handleToggleMic = async () => {
    if (audioSourceKind === 'mic') {
      stopAudio();
      onPoseFrame(NEUTRAL_POSE, true);
      return;
    }

    stopCameraOrVideo();
    stopScript();
    stopAudio();
    setAudioError(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      audioStreamRef.current = stream;
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.45;
      src.connect(analyser);
      setAudioSourceKind('mic');
      startAudioAnalyserLoop(analyser, ctx.sampleRate);
    } catch (err) {
      const name = err instanceof DOMException ? err.name : 'Error';
      const message = err instanceof Error ? err.message : String(err);
      setAudioError(`${name}: ${message}`);
    }
  };

  const handleAudioFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    stopCameraOrVideo();
    stopScript();
    stopAudio();
    setAudioError(null);

    try {
      const url = URL.createObjectURL(file);
      const audio = new Audio(url);
      audio.loop = true;
      audioElRef.current = audio;
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaElementSource(audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.4;
      src.connect(analyser);
      analyser.connect(ctx.destination);
      await audio.play();
      setAudioFileName(file.name);
      setAudioSourceKind('file');
      startAudioAnalyserLoop(analyser, ctx.sampleRate);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAudioError(`AudioPlaybackError: ${msg}`);
    }
  };

  const totalScriptMs = getTotalTimelineDurationMs(cues);

  return (
    <div className="flex flex-col gap-4">
      {/* Sub-mode switcher */}
      <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#0d0f12] border border-white/10">
        <button
          type="button"
          onClick={() => setSubMode('camera')}
          className={`py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
            subMode === 'camera'
              ? 'bg-[#232934] text-white'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Actor Cam
        </button>
        <button
          type="button"
          onClick={() => {
            stopCameraOrVideo();
            stopAudio();
            stopScript();
            setSubMode('emotions');
          }}
          className={`py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
            subMode === 'emotions'
              ? 'bg-[#232934] text-amber-300'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Emotions
        </button>
        <button
          type="button"
          onClick={() => setSubMode('lipsync')}
          className={`py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
            subMode === 'lipsync'
              ? 'bg-[#232934] text-white'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Audio / Text
        </button>
      </div>

      {subMode === 'emotions' ? (
        <EmotionDirectorPanel
          config={activeDirector}
          onConfigChange={setDirector}
          onPoseFrame={onPoseFrame}
          onStop={() => onPoseFrame(NEUTRAL_POSE, true)}
        />
      ) : subMode === 'camera' ? (
        <div className="flex flex-col gap-3">
          <div className="relative w-full aspect-video rounded-lg overflow-hidden bg-[#0a0c10] border border-white/10">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${
                sourceKind === 'webcam' ? '-scale-x-100' : ''
              }`}
            />
            <canvas
              ref={overlayRef}
              className={`absolute inset-0 w-full h-full pointer-events-none ${
                sourceKind === 'webcam' ? '-scale-x-100' : ''
              }`}
            />
            {sourceKind === 'none' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center px-4">
                <Camera className="w-6 h-6 text-slate-500" />
                <p className="text-xs text-slate-400">
                  Low-latency adaptive mocap with automatic seated-posture lock, brow muscles, eyelids, pupils, and microexpressions.
                </p>
              </div>
            )}
            {landmarkerStatus && (
              <div className="absolute inset-x-2 bottom-2 px-2.5 py-1.5 rounded bg-[#0d0f12]/90 text-[11px] text-amber-300 border border-amber-500/30">
                {landmarkerStatus}
              </div>
            )}
          </div>

          {cameraError && (
            <div className="p-2.5 rounded-lg bg-red-950/50 border border-red-500/35 text-xs text-red-200 leading-relaxed">
              <div className="font-semibold text-red-300 mb-0.5">Webcam Error</div>
              <div className="font-mono text-[11px] break-words">{cameraError}</div>
              <div className="text-[11px] text-red-200/80 mt-1.5">
                Use the video fallback upload below to run the exact same MediaPipe mocap pipeline.
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            {sourceKind === 'webcam' ? (
              <button
                type="button"
                onClick={stopCameraOrVideo}
                className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-red-600/80 hover:bg-red-600 text-white text-xs font-medium transition-colors"
              >
                <CameraOff className="w-3.5 h-3.5" />
                Stop Webcam
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartWebcam}
                className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0d0f12] text-xs font-semibold transition-colors"
              >
                <Camera className="w-3.5 h-3.5" />
                Start Webcam
              </button>
            )}

            <label className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] border border-white/10 text-slate-200 text-xs font-medium cursor-pointer transition-colors">
              <Film className="w-3.5 h-3.5" />
              <span>Video Fallback</span>
              <input
                type="file"
                accept="video/mp4,video/webm,video/quicktime,video/*"
                className="hidden"
                onChange={handleVideoFileSelect}
              />
            </label>
          </div>

          {sourceKind === 'video' && fallbackFileName && (
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span className="truncate max-w-[200px]">Playing: {fallbackFileName}</span>
              <button
                type="button"
                onClick={stopCameraOrVideo}
                className="text-red-400 hover:text-red-300"
              >
                Stop
              </button>
            </div>
          )}

          {/* Live readout */}
          <div className="pt-2 border-t border-white/10 flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Actor posture</span>
              <span
                className={`font-mono font-medium ${
                  sourceKind === 'none'
                    ? 'text-slate-500'
                    : isSittingStill
                      ? 'text-emerald-300'
                      : 'text-amber-300'
                }`}
              >
                {sourceKind === 'none'
                  ? 'Idle'
                  : isSittingStill
                    ? `Sitting Still${autoCalibrated ? ' · Locked' : ''}`
                    : 'Active'}
              </span>
            </div>

            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Microexpression</span>
              <span className="font-mono text-sky-300 font-semibold">
                {liveMetrics ? liveMetrics.microexpression : 'Neutral'}
              </span>
            </div>

            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Matched shape</span>
              <span className="font-mono text-amber-400 font-semibold">
                {liveMetrics ? MOUTH_SHAPE_LABELS[liveMetrics.suggestedShape] : 'Closed'}
              </span>
            </div>

            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Actor jaw open</span>
              <span className="font-mono tabular-nums text-slate-200">
                {liveMetrics ? `${Math.round(liveMetrics.jawOpen * 100)}%` : '0%'}
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-amber-500 transition-[width] duration-75"
                style={{ width: `${liveMetrics ? Math.round(liveMetrics.jawOpen * 100) : 0}%` }}
              />
            </div>

            <div className="grid grid-cols-4 gap-1.5 pt-1 text-[10px]">
              <div className="flex flex-col">
                <span className="text-slate-500">L Blink</span>
                <span className="font-mono tabular-nums text-emerald-300">
                  {liveMetrics ? `${Math.round(liveMetrics.leftBlink * 100)}%` : '0%'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">R Blink</span>
                <span className="font-mono tabular-nums text-emerald-300">
                  {liveMetrics ? `${Math.round(liveMetrics.rightBlink * 100)}%` : '0%'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">Squint</span>
                <span className="font-mono tabular-nums text-sky-300">
                  {liveMetrics ? `${Math.round(liveMetrics.squint * 100)}%` : '0%'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">Wide</span>
                <span className="font-mono tabular-nums text-amber-300">
                  {liveMetrics ? `${Math.round(liveMetrics.eyeWide * 100)}%` : '0%'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">Brow L</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {liveMetrics ? `${Math.round(liveMetrics.leftBrowRaise * 100)}` : '0'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">Brow R</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {liveMetrics ? `${Math.round(liveMetrics.rightBrowRaise * 100)}` : '0'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">Furrow</span>
                <span className="font-mono tabular-nums text-orange-300">
                  {liveMetrics ? `${Math.round(liveMetrics.browFurrow * 100)}%` : '0%'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">Pupil</span>
                <span className="font-mono tabular-nums text-cyan-300">
                  {liveMetrics ? `${Math.round(liveMetrics.pupilDilation * 100)}%` : '50%'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">Arm L</span>
                <span className="font-mono tabular-nums text-sky-300">
                  {liveArms?.leftVisible ? `${Math.round(liveArms.leftArmRaise * 100)}%` : '—'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">Arm R</span>
                <span className="font-mono tabular-nums text-violet-300">
                  {liveArms?.rightVisible ? `${Math.round(liveArms.rightArmRaise * 100)}%` : '—'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">Elbow L</span>
                <span className="font-mono tabular-nums text-sky-300">
                  {liveArms?.leftVisible ? `${Math.round(liveArms.leftElbowBend * 100)}%` : '—'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-500">Elbow R</span>
                <span className="font-mono tabular-nums text-violet-300">
                  {liveArms?.rightVisible ? `${Math.round(liveArms.rightElbowBend * 100)}%` : '—'}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCalibrateNeutral}
              disabled={sourceKind === 'none'}
              className="mt-1 py-1.5 px-3 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] disabled:opacity-40 text-xs text-slate-200 border border-white/10 transition-colors"
            >
              Calibrate Seated Neutral Face
            </button>
          </div>

          {/* Adaptive filter & muscle gains */}
          <div className="pt-2 border-t border-white/10 flex flex-col gap-2.5 text-xs">
            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-slate-300">
                <span>Stillness damping</span>
                <span className="font-mono tabular-nums text-slate-400">
                  {Math.round(calibration.smoothing * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="0.05"
                max="0.9"
                step="0.05"
                value={calibration.smoothing}
                onChange={(e) => onCalibrationChange({ ...calibration, smoothing: Number(e.target.value) })}
                className="studio-slider"
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-slate-300">
                <span>Jaw match gain</span>
                <span className="font-mono tabular-nums text-slate-400">{calibration.jawGain.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min="0.5"
                max="2.0"
                step="0.05"
                value={calibration.jawGain}
                onChange={(e) => onCalibrationChange({ ...calibration, jawGain: Number(e.target.value) })}
                className="studio-slider"
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-slate-300">
                <span>Brow muscle gain</span>
                <span className="font-mono tabular-nums text-slate-400">
                  {(calibration.browGain ?? 1.0).toFixed(2)}×
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="2.0"
                step="0.05"
                value={calibration.browGain ?? 1.0}
                onChange={(e) => onCalibrationChange({ ...calibration, browGain: Number(e.target.value) })}
                className="studio-slider"
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-slate-300">
                <span>Eye & pupil gaze gain</span>
                <span className="font-mono tabular-nums text-slate-400">
                  {(calibration.gazeGain ?? 1.0).toFixed(2)}×
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="2.0"
                step="0.05"
                value={calibration.gazeGain ?? 1.0}
                onChange={(e) => onCalibrationChange({ ...calibration, gazeGain: Number(e.target.value) })}
                className="studio-slider"
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-slate-300">
                <span>Microexpression gain</span>
                <span className="font-mono tabular-nums text-slate-400">
                  {(calibration.microGain ?? 1.0).toFixed(2)}×
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="2.0"
                step="0.05"
                value={calibration.microGain ?? 1.0}
                onChange={(e) => onCalibrationChange({ ...calibration, microGain: Number(e.target.value) })}
                className="studio-slider"
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-slate-300">
                <span>Head bone gain</span>
                <span className="font-mono tabular-nums text-slate-400">{calibration.headGain.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min="0"
                max="1.8"
                step="0.05"
                value={calibration.headGain}
                onChange={(e) => onCalibrationChange({ ...calibration, headGain: Number(e.target.value) })}
                className="studio-slider"
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-slate-300">
                <span>Neck split ratio</span>
                <span className="font-mono tabular-nums text-slate-400">{Math.round(calibration.neckSplit * 100)}%</span>
              </div>
              <input
                type="range"
                min="0"
                max="0.7"
                step="0.05"
                value={calibration.neckSplit}
                onChange={(e) => onCalibrationChange({ ...calibration, neckSplit: Number(e.target.value) })}
                className="studio-slider"
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-slate-300">
                <span>Arm tracking gain</span>
                <span className="font-mono tabular-nums text-slate-400">
                  {(calibration.armGain ?? 1.0).toFixed(2)}×
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="2.0"
                step="0.05"
                value={calibration.armGain ?? 1.0}
                onChange={(e) => onCalibrationChange({ ...calibration, armGain: Number(e.target.value) })}
                className="studio-slider"
              />
            </label>

            <label className="flex items-center justify-between text-slate-300 cursor-pointer">
              <span>Track arms (upper body)</span>
              <input
                type="checkbox"
                checked={calibration.trackArms !== false}
                onChange={(e) => onCalibrationChange({ ...calibration, trackArms: e.target.checked })}
                className="accent-amber-500"
              />
            </label>

            <label className="flex items-center justify-between text-slate-300 cursor-pointer">
              <span>Mirror yaw (selfie cam)</span>
              <input
                type="checkbox"
                checked={calibration.mirrorYaw}
                onChange={(e) => onCalibrationChange({ ...calibration, mirrorYaw: e.target.checked })}
                className="accent-amber-500"
              />
            </label>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {/* Scripted Phoneme Timeline */}
          <div className="flex flex-col gap-2">
            <div className="text-xs font-medium text-slate-200">Text-to-Phoneme Shape Swaps</div>
            <textarea
              rows={2}
              value={lipSyncText}
              onChange={(e) => {
                onLipSyncSettingsChange(e.target.value, lipSyncWpm);
                setCues(buildPhonemeTimeline(e.target.value, lipSyncWpm));
              }}
              className="w-full rounded-lg bg-[#0d0f12] border border-white/10 px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-amber-500/60 resize-none"
              placeholder="Type dialogue to swap puppet shapes..."
            />

            <label className="flex flex-col gap-1 text-xs">
              <div className="flex justify-between text-slate-400">
                <span>Speaking pace</span>
                <span className="font-mono tabular-nums text-slate-200">{lipSyncWpm} WPM</span>
              </div>
              <input
                type="range"
                min="80"
                max="240"
                step="5"
                value={lipSyncWpm}
                onChange={(e) => {
                  const nextWpm = Number(e.target.value);
                  onLipSyncSettingsChange(lipSyncText, nextWpm);
                  setCues(buildPhonemeTimeline(lipSyncText, nextWpm));
                }}
                className="studio-slider"
              />
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleToggleScript}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold transition-colors ${
                  isPlayingScript
                    ? 'bg-red-600/85 hover:bg-red-600 text-white'
                    : 'bg-amber-500 hover:bg-amber-400 text-[#0d0f12]'
                }`}
              >
                {isPlayingScript ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {isPlayingScript ? 'Stop Sequence' : 'Play Phonemes'}
              </button>
              <span className="font-mono tabular-nums text-[11px] text-slate-400">
                {(scriptTimeMs / 1000).toFixed(1)}s / {(totalScriptMs / 1000).toFixed(1)}s
              </span>
            </div>

            <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto p-1.5 rounded-lg bg-[#0d0f12] border border-white/10">
              {cues.slice(0, 64).map((cue) => {
                const isActive = activeCue?.id === cue.id;
                return (
                  <button
                    key={cue.id}
                    type="button"
                    onClick={() =>
                      onPoseFrame(
                        {
                          ...NEUTRAL_POSE,
                          headPitch: cue.jawOpen * 0.05,
                          jawOpen: cue.jawOpen,
                          activeShape: cue.shape,
                        },
                        true,
                      )
                    }
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors ${
                      isActive
                        ? 'bg-amber-500 text-[#0d0f12] font-semibold'
                        : 'bg-[#1d222b] text-slate-300 hover:bg-[#272e3a]'
                    }`}
                  >
                    {cue.label}:{cue.shape}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-3 border-t border-white/10 flex flex-col gap-2.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
              <Volume2 className="w-3.5 h-3.5 text-amber-400" />
              Audio / Microphone Lip-Sync
            </div>

            {audioError && (
              <div className="p-2 rounded bg-red-950/50 border border-red-500/35 text-[11px] font-mono text-red-200 break-words">
                {audioError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleToggleMic}
                className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-medium transition-colors ${
                  audioSourceKind === 'mic'
                    ? 'bg-red-600/85 text-white'
                    : 'bg-[#1d222b] hover:bg-[#272e3a] border border-white/10 text-slate-200'
                }`}
              >
                {audioSourceKind === 'mic' ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                {audioSourceKind === 'mic' ? 'Stop Mic' : 'Live Mic'}
              </button>

              <label className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] border border-white/10 text-slate-200 text-xs font-medium cursor-pointer transition-colors">
                <Upload className="w-3.5 h-3.5" />
                Audio File
                <input
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={handleAudioFileUpload}
                />
              </label>
            </div>

            {audioSourceKind === 'file' && audioFileName && (
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span className="truncate max-w-[190px]">{audioFileName}</span>
                <button
                  type="button"
                  onClick={() => {
                    stopAudio();
                    onPoseFrame(NEUTRAL_POSE, true);
                  }}
                  className="text-red-400 hover:text-red-300"
                >
                  Stop
                </button>
              </div>
            )}

            <label className="flex flex-col gap-1 text-xs">
              <div className="flex justify-between text-slate-400">
                <span>Sensitivity</span>
                <span className="font-mono tabular-nums text-slate-200">{audioSensitivity.toFixed(1)}×</span>
              </div>
              <input
                type="range"
                min="0.5"
                max="2.5"
                step="0.1"
                value={audioSensitivity}
                onChange={(e) => setAudioSensitivity(Number(e.target.value))}
                className="studio-slider"
              />
            </label>

            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Audio shape swap</span>
              <span className="font-mono text-amber-400 font-semibold">
                {MOUTH_SHAPE_LABELS[audioShape]}
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-amber-500 transition-[width] duration-75"
                style={{ width: `${Math.min(100, Math.round(audioRms * 260))}%` }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
