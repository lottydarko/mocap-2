import type { LipSyncCue, PuppetMouthShape } from '../types/rig';
import { SHAPE_METRICS } from './puppetMouth';

/**
 * Deterministic rule-based English text-to-phoneme mapper producing discrete puppet mouth shape swaps.
 * Zero AI/LLM calls, instant offline execution.
 */
export function buildPhonemeTimeline(text: string, wpm = 145): LipSyncCue[] {
  const cleaned = text.trim();
  if (!cleaned) return [];

  const msPerCharBase = Math.max(48, Math.min(145, 60000 / Math.max(60, wpm) / 5.2));
  const cues: LipSyncCue[] = [];
  let t = 0;

  const pushCue = (label: string, shape: PuppetMouthShape, weight = 1.0) => {
    const durationMs = Math.round(msPerCharBase * weight);
    const prev = cues[cues.length - 1];
    // Merge consecutive identical shapes cleanly unless it's a brief pause
    if (prev && prev.shape === shape && label !== 'pause' && prev.label !== 'pause') {
      prev.durationMs += Math.round(durationMs * 0.72);
      prev.label = `${prev.label}${label}`;
      t = prev.startMs + prev.durationMs;
      return;
    }
    cues.push({
      id: `${cues.length}-${shape}-${t}`,
      label,
      shape,
      jawOpen: SHAPE_METRICS[shape].jawContribution,
      startMs: t,
      durationMs,
    });
    t += durationMs;
  };

  let i = 0;
  const s = cleaned.toLowerCase();
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1] ?? '';
    const pair = ch + next;

    // Punctuation pauses
    if (ch === '.' || ch === '!' || ch === '?') {
      pushCue('pause', 'closed', 2.4);
      i++;
      continue;
    }
    if (ch === ',' || ch === ';' || ch === ':') {
      pushCue('pause', 'closed', 1.45);
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      pushCue('pause', 'closed', 0.65);
      i++;
      continue;
    }

    // Digraphs first
    if (pair === 'th' || pair === 'sh' || pair === 'ch' || pair === 'zz' || pair === 'ss') {
      pushCue(pair.toUpperCase(), 'teeth', 1.25);
      i += 2;
      continue;
    }
    if (pair === 'oo' || pair === 'ou' || pair === 'ow' || pair === 'qu' || pair === 'oh') {
      pushCue(pair.toUpperCase(), 'O', 1.35);
      i += 2;
      continue;
    }
    if (pair === 'ee' || pair === 'ea' || pair === 'ie' || pair === 'ey' || pair === 'ai') {
      pushCue(pair.toUpperCase(), 'wide', 1.3);
      i += 2;
      continue;
    }
    if (pair === 'ah' || pair === 'aw' || pair === 'ar') {
      pushCue(pair.toUpperCase(), 'open', 1.4);
      i += 2;
      continue;
    }

    // Single letters
    if ('mbp'.includes(ch)) {
      pushCue(ch.toUpperCase(), 'closed', 0.9);
    } else if ('fvszcdgtjx'.includes(ch)) {
      pushCue(ch.toUpperCase(), 'teeth', 0.92);
    } else if ('ouwq'.includes(ch)) {
      pushCue(ch.toUpperCase(), 'O', 1.15);
    } else if ('ei'.includes(ch)) {
      pushCue(ch.toUpperCase(), 'wide', 1.08);
    } else if (ch === 'a') {
      pushCue('A', 'open', 1.25);
    } else if ('y'.includes(ch)) {
      pushCue('Y', 'wide', 0.95);
    } else if ('lrnkh'.includes(ch)) {
      pushCue(ch.toUpperCase(), 'small', 0.85);
    }
    i++;
  }

  // Always close mouth cleanly at end
  pushCue('rest', 'closed', 1.5);
  return cues;
}

export function getCueAtTime(cues: LipSyncCue[], timeMs: number): LipSyncCue | null {
  if (cues.length === 0) return null;
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (timeMs >= c.startMs && timeMs < c.startMs + c.durationMs) {
      return c;
    }
  }
  return cues[cues.length - 1];
}

export function getTotalTimelineDurationMs(cues: LipSyncCue[]): number {
  if (cues.length === 0) return 0;
  const last = cues[cues.length - 1];
  return last.startMs + last.durationMs;
}

/**
 * Classifies live FFT audio spectrum into a discrete puppet mouth shape + jaw openness.
 */
export function classifyAudioFrame(
  freqData: Uint8Array,
  sampleRate: number,
  sensitivity = 1.0,
): { shape: PuppetMouthShape; jawOpen: number; rms: number } {
  const binCount = freqData.length;
  const nyquist = sampleRate * 0.5;
  const hzPerBin = nyquist / binCount;

  let total = 0;
  let lowSum = 0;
  let lowCount = 0;
  let midSum = 0;
  let midCount = 0;
  let highSum = 0;
  let highCount = 0;

  for (let i = 0; i < binCount; i++) {
    const val = freqData[i] / 255;
    const hz = i * hzPerBin;
    total += val * val;
    if (hz >= 140 && hz < 750) {
      lowSum += val;
      lowCount++;
    } else if (hz >= 750 && hz < 2600) {
      midSum += val;
      midCount++;
    } else if (hz >= 2800 && hz < 7800) {
      highSum += val;
      highCount++;
    }
  }

  const rms = Math.sqrt(total / Math.max(1, binCount)) * sensitivity;
  const lowE = lowCount ? lowSum / lowCount : 0;
  const midE = midCount ? midSum / midCount : 0;
  const highE = highCount ? highSum / highCount : 0;

  if (rms < 0.055) {
    return { shape: 'closed', jawOpen: 0, rms };
  }

  const jawOpen = Math.max(0.08, Math.min(1, (rms - 0.04) * 2.2));

  // Sibilants / fricatives (strong high band energy relative to low) -> teeth
  if (highE > lowE * 0.78 && highE > 0.14) {
    return { shape: 'teeth', jawOpen: Math.min(jawOpen, 0.25), rms };
  }
  // Low dominant rounded vowels (O/U) -> O
  if (lowE > midE * 1.48 && rms > 0.11) {
    return { shape: 'O', jawOpen: Math.max(0.32, Math.min(0.65, jawOpen)), rms };
  }
  // Bright mid formants (E/I) -> wide
  if (midE > lowE * 1.08 && rms > 0.1) {
    return { shape: 'wide', jawOpen: Math.min(0.45, jawOpen), rms };
  }
  // Strong energy -> open vowel (A/AH)
  if (rms > 0.22) {
    return { shape: 'open', jawOpen: Math.max(0.55, jawOpen), rms };
  }
  return { shape: 'small', jawOpen: Math.min(0.38, jawOpen), rms };
}
