import { useEffect, useRef, useState } from 'react';
import { Copy, Play, Plus, Square, Trash2 } from 'lucide-react';
import {
  blendPoses,
  composeEmotionPose,
  EMOTION_LIST,
  EMOTION_PRESETS,
  EYE_BEHAVIOR_MODES,
  getSequenceTotalSec,
} from '../lib/emotionLibrary';
import type {
  BonePoseState,
  EmotionCue,
  EmotionDirectorConfig,
  EmotionId,
  EyeBehaviorMode,
} from '../types/rig';

interface EmotionDirectorPanelProps {
  config: EmotionDirectorConfig;
  onConfigChange: (next: EmotionDirectorConfig) => void;
  onPoseFrame: (pose: BonePoseState, syncUi?: boolean) => void;
  onStop: () => void;
}

export function EmotionDirectorPanel({
  config,
  onConfigChange,
  onPoseFrame,
  onStop,
}: EmotionDirectorPanelProps) {
  const [isPlayingSeq, setIsPlayingSeq] = useState(false);
  const [activeCueIdx, setActiveCueIdx] = useState<number | null>(null);
  const [seqElapsedSec, setSeqElapsedSec] = useState(0);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [newDuration, setNewDuration] = useState(1.8);

  const configRef = useRef(config);
  configRef.current = config;
  const poseRef = useRef<BonePoseState | null>(null);
  const blendFromRef = useRef<BonePoseState | null>(null);
  const blendStartRef = useRef<number>(0);
  const prevEmotionRef = useRef<EmotionId>(config.activeEmotion);
  const seqStartRef = useRef<number>(0);
  const playingSeqRef = useRef(false);
  playingSeqRef.current = isPlayingSeq;

  // Detect emotion switches for smooth cross-fade transition
  useEffect(() => {
    if (prevEmotionRef.current !== config.activeEmotion) {
      prevEmotionRef.current = config.activeEmotion;
      blendFromRef.current = poseRef.current;
      blendStartRef.current = performance.now();
    }
  }, [config.activeEmotion]);

  // Autonomous life & smooth emotion cross-fade loop (zero webcam/actor needed!)
  useEffect(() => {
    let rafId = 0;
    let lastUiSync = 0;
    const bootTime = performance.now();

    const tick = (now: number) => {
      const cfg = configRef.current;
      const tSec = (now - bootTime) * 0.001;

      if (playingSeqRef.current && cfg.sequence.length > 0) {
        const total = getSequenceTotalSec(cfg.sequence);
        const elapsed = ((now - seqStartRef.current) * 0.001) % Math.max(total, 0.2);

        let acc = 0;
        let idx = 0;
        let cueLocalSec = 0;
        for (let i = 0; i < cfg.sequence.length; i++) {
          const d = Math.max(0.2, cfg.sequence[i].durationSec);
          if (elapsed < acc + d) {
            idx = i;
            cueLocalSec = elapsed - acc;
            break;
          }
          acc += d;
        }

        const cue = cfg.sequence[idx];
        const prevIdx = (idx - 1 + cfg.sequence.length) % cfg.sequence.length;
        const prevCue = cfg.sequence[prevIdx];
        const target = composeEmotionPose(cue.emotion, cue.intensity, tSec, cfg.eyeRange, cfg.autoLife);
        const trans = Math.max(0.08, cfg.transitionSec);
        const pose =
          cueLocalSec < trans
            ? blendPoses(
                composeEmotionPose(prevCue.emotion, prevCue.intensity, tSec, cfg.eyeRange, cfg.autoLife),
                target,
                cueLocalSec / trans,
              )
            : target;

        poseRef.current = pose;
        const uiDue = now - lastUiSync > 90;
        onPoseFrame(pose, uiDue);
        if (uiDue) {
          lastUiSync = now;
          setActiveCueIdx(idx);
          setSeqElapsedSec(elapsed);
        }
        rafId = requestAnimationFrame(tick);
        return;
      }

      if (cfg.autoLife) {
        const target = composeEmotionPose(
          cfg.activeEmotion,
          cfg.intensity,
          tSec,
          cfg.eyeRange,
          true,
        );
        const transMs = Math.max(60, cfg.transitionSec * 1000);
        const elapsedTrans = now - blendStartRef.current;
        const pose =
          blendFromRef.current && elapsedTrans < transMs
            ? blendPoses(blendFromRef.current, target, elapsedTrans / transMs)
            : target;

        poseRef.current = pose;
        const uiDue = now - lastUiSync > 140;
        onPoseFrame(pose, uiDue);
        if (uiDue) lastUiSync = now;
        rafId = requestAnimationFrame(tick);
        return;
      }

      // Static mode: still apply pose once immediately when emotion/intensity/eye range changes
      const staticPose = composeEmotionPose(
        cfg.activeEmotion,
        cfg.intensity,
        0,
        cfg.eyeRange,
        false,
      );
      poseRef.current = staticPose;
      onPoseFrame(staticPose, true);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    config.autoLife,
    config.activeEmotion,
    config.intensity,
    config.transitionSec,
    config.eyeRange,
    isPlayingSeq,
  ]);

  const handleSelectEmotion = (id: EmotionId) => {
    setIsPlayingSeq(false);
    setActiveCueIdx(null);
    onConfigChange({ ...config, activeEmotion: id });
    if (!config.autoLife) {
      const p = composeEmotionPose(id, config.intensity, 0, config.eyeRange, false);
      poseRef.current = p;
      onPoseFrame(p, true);
    }
  };

  const handleToggleSequence = () => {
    if (isPlayingSeq) {
      setIsPlayingSeq(false);
      setActiveCueIdx(null);
      return;
    }
    if (config.sequence.length === 0) return;
    seqStartRef.current = performance.now();
    setIsPlayingSeq(true);
  };

  const handleAddCue = () => {
    const cue: EmotionCue = {
      id: `cue_${Date.now()}`,
      emotion: config.activeEmotion,
      intensity: config.intensity,
      durationSec: newDuration,
    };
    onConfigChange({ ...config, sequence: [...config.sequence, cue] });
  };

  const handleRemoveCue = (id: string) => {
    onConfigChange({
      ...config,
      sequence: config.sequence.filter((c) => c.id !== id),
    });
  };

  const handleCopyJson = async () => {
    const payload = {
      director: config,
      eyeRanges: config.eyeRange,
      emotionRecipes: EMOTION_PRESETS,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopiedNotice(true);
      setTimeout(() => setCopiedNotice(false), 1800);
    } catch {
      // Ignore clipboard permission errors inside restricted sandboxes
    }
  };

  const totalSec = getSequenceTotalSec(config.sequence);

  return (
    <div className="flex flex-col gap-3.5 text-xs">
      {/* Emotion preset selector */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-slate-200">General Emotions (No Actor)</span>
          <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
            <span>Auto-life</span>
            <input
              type="checkbox"
              checked={config.autoLife}
              onChange={(e) => onConfigChange({ ...config, autoLife: e.target.checked })}
              className="accent-amber-500"
            />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {EMOTION_LIST.map((em) => {
            const active = !isPlayingSeq && config.activeEmotion === em.id;
            return (
              <button
                key={em.id}
                type="button"
                onClick={() => handleSelectEmotion(em.id)}
                className={`flex flex-col items-start px-2.5 py-1.5 rounded-lg border text-left transition-colors ${
                  active
                    ? 'bg-amber-500/15 border-amber-500/60 text-white'
                    : 'bg-[#141820] hover:bg-[#1d232f] border-white/10 text-slate-300'
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-[11px]">
                  <span
                    className="inline-block w-2 h-2 rounded-sm shrink-0"
                    style={{ backgroundColor: em.accent }}
                  />
                  {em.label}
                </div>
                <span className="text-[10px] text-slate-500 truncate w-full">{em.hint}</span>
              </button>
            );
          })}
        </div>

        <label className="flex flex-col gap-1 pt-1">
          <div className="flex justify-between text-slate-300">
            <span>Emotion intensity</span>
            <span className="font-mono tabular-nums text-slate-400">
              {Math.round(config.intensity * 100)}%
            </span>
          </div>
          <input
            type="range"
            min="0"
            max="1.5"
            step="0.05"
            value={config.intensity}
            onChange={(e) => onConfigChange({ ...config, intensity: Number(e.target.value) })}
            className="studio-slider"
          />
        </label>

        <label className="flex flex-col gap-1">
          <div className="flex justify-between text-slate-300">
            <span>Cross-fade speed</span>
            <span className="font-mono tabular-nums text-slate-400">
              {config.transitionSec.toFixed(2)}s
            </span>
          </div>
          <input
            type="range"
            min="0.08"
            max="1.5"
            step="0.02"
            value={config.transitionSec}
            onChange={(e) => onConfigChange({ ...config, transitionSec: Number(e.target.value) })}
            className="studio-slider"
          />
        </label>
      </div>

      {/* Eye Movement Ranges & Autonomous Behavior */}
      <div className="flex flex-col gap-2 pt-2.5 border-t border-white/10">
        <span className="font-semibold text-slate-200">Eye Movement Ranges & Behavior</span>
        <div className="grid grid-cols-3 gap-1">
          {EYE_BEHAVIOR_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              title={m.hint}
              onClick={() =>
                onConfigChange({
                  ...config,
                  eyeRange: { ...config.eyeRange, mode: m.id as EyeBehaviorMode },
                })
              }
              className={`py-1 px-1.5 rounded text-[11px] border transition-colors ${
                config.eyeRange.mode === m.id
                  ? 'bg-sky-500/20 border-sky-400/60 text-sky-200 font-medium'
                  : 'bg-[#141820] hover:bg-[#1e2430] border-white/10 text-slate-400'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {(
          [
            ['rangeX', 'Horizontal range (X)', 0, 1, 0.02, (v: number) => `${Math.round(v * 100)}%`],
            ['rangeY', 'Vertical range (Y)', 0, 1, 0.02, (v: number) => `${Math.round(v * 100)}%`],
            ['blinkRatePerMin', 'Auto blink rate', 0, 36, 1, (v: number) => `${Math.round(v)}/min`],
            ['saccadeRate', 'Glance frequency', 0, 1, 0.05, (v: number) => `${Math.round(v * 100)}%`],
            ['pupilReactivity', 'Pupil reactivity', 0, 1, 0.05, (v: number) => `${Math.round(v * 100)}%`],
          ] as const
        ).map(([key, label, minV, maxV, step, fmt]) => (
          <label key={key} className="flex flex-col gap-0.5">
            <div className="flex justify-between text-slate-400">
              <span>{label}</span>
              <span className="font-mono tabular-nums text-slate-200">
                {fmt(config.eyeRange[key])}
              </span>
            </div>
            <input
              type="range"
              min={minV}
              max={maxV}
              step={step}
              value={config.eyeRange[key]}
              onChange={(e) =>
                onConfigChange({
                  ...config,
                  eyeRange: { ...config.eyeRange, [key]: Number(e.target.value) },
                })
              }
              className="studio-slider"
            />
          </label>
        ))}
      </div>

      {/* Programmable Emotion Sequence */}
      <div className="flex flex-col gap-2 pt-2.5 border-t border-white/10">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-slate-200">Programmed Sequence</span>
          <span className="font-mono tabular-nums text-[10px] text-slate-400">
            {isPlayingSeq ? `${seqElapsedSec.toFixed(1)}s / ` : ''}
            {totalSec.toFixed(1)}s loop
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleToggleSequence}
            disabled={config.sequence.length === 0}
            className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold transition-colors ${
              isPlayingSeq
                ? 'bg-red-600/85 hover:bg-red-600 text-white'
                : 'bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-[#0d0f12]'
            }`}
          >
            {isPlayingSeq ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {isPlayingSeq ? 'Stop Loop' : 'Play Sequence'}
          </button>
          <button
            type="button"
            onClick={() => {
              setIsPlayingSeq(false);
              setActiveCueIdx(null);
              onConfigChange({ ...config, autoLife: false, activeEmotion: 'neutral' });
              onStop();
            }}
            className="py-2 px-2.5 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] border border-white/10 text-slate-300 text-xs transition-colors"
          >
            Reset
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleAddCue}
            className="flex-1 flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-lg bg-[#1a202a] hover:bg-[#242c39] border border-white/10 text-slate-200 text-[11px] transition-colors"
          >
            <Plus className="w-3 h-3 text-amber-400" />
            Add {EMOTION_PRESETS[config.activeEmotion].label}
          </button>
          <input
            type="number"
            min="0.3"
            max="10"
            step="0.1"
            value={newDuration}
            onChange={(e) => setNewDuration(Math.max(0.3, Math.min(10, Number(e.target.value) || 1)))}
            className="w-16 rounded-lg bg-[#0d0f12] border border-white/10 px-2 py-1.5 text-[11px] font-mono text-slate-200 text-right"
            title="Cue duration in seconds"
          />
          <span className="text-[10px] text-slate-500">sec</span>
        </div>

        <div className="flex flex-col gap-1 max-h-32 overflow-y-auto">
          {config.sequence.map((cue, idx) => {
            const def = EMOTION_PRESETS[cue.emotion];
            const isActive = activeCueIdx === idx;
            return (
              <div
                key={cue.id}
                className={`flex items-center justify-between px-2 py-1 rounded border text-[11px] ${
                  isActive
                    ? 'bg-amber-500/15 border-amber-500/50 text-white'
                    : 'bg-[#12161d] border-white/8 text-slate-300'
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="w-1.5 h-1.5 rounded-sm shrink-0" style={{ backgroundColor: def.accent }} />
                  <span className="truncate font-medium">{def.label}</span>
                  <span className="font-mono text-[10px] text-slate-500">
                    {Math.round(cue.intensity * 100)}% · {cue.durationSec.toFixed(1)}s
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoveCue(cue.id)}
                  className="p-0.5 text-slate-500 hover:text-red-400"
                  title="Remove cue"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={handleCopyJson}
          className="flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] border border-white/10 text-[11px] text-slate-200 transition-colors"
        >
          <Copy className="w-3 h-3 text-sky-400" />
          {copiedNotice ? 'Copied Emotion & Eye-Range JSON' : 'Copy Programmatic JSON'}
        </button>
      </div>
    </div>
  );
}
