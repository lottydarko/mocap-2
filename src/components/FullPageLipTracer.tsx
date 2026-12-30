import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Crosshair,
  Eye,
  EyeOff,
  Hand,
  Minus,
  MousePointer2,
  PenTool,
  Plus,
  PlusCircle,
  RotateCcw,
  Scissors,
  Undo2,
} from 'lucide-react';
import { ensureCompleteLipShapes, snapSlitToLipCreaseSafe } from '../lib/faceLandmarker';
import type { FaceLandmarks2D, Point2D } from '../types/rig';

type TraceTool = 'edit' | 'freehand' | 'add' | 'pan';
type TraceLayer = 'upper' | 'opening' | 'lower';

interface FullPageLipTracerProps {
  modelName: string;
  snapshotDataUrl: string;
  initialLandmarks: FaceLandmarks2D;
  onApply: (next: FaceLandmarks2D) => void;
  onClose: () => void;
}

const LAYER_COLORS: Record<TraceLayer, { stroke: string; fill: string; label: string }> = {
  upper: { stroke: '#fb7185', fill: 'rgba(251, 113, 133, 0.22)', label: 'Upper Lip' },
  opening: { stroke: '#f59e0b', fill: 'none', label: 'Opening' },
  lower: { stroke: '#38bdf8', fill: 'rgba(56, 189, 248, 0.22)', label: 'Lower Lip' },
};

function resamplePolyline(raw: Point2D[], count = 13, closed = false): Point2D[] {
  if (raw.length < 2) return raw;
  const pts = closed ? [...raw, raw[0]] : raw[0].x <= raw[raw.length - 1].x ? raw : [...raw].reverse();

  const dists: number[] = [0];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    dists.push(total);
  }
  if (total < 0.005) return [pts[0], pts[pts.length - 1]];

  const out: Point2D[] = [];
  const sampleTotal = closed ? count : count - 1;
  for (let k = 0; k < count; k++) {
    const target = (k / Math.max(1, sampleTotal)) * total;
    let idx = 0;
    while (idx < dists.length - 2 && dists[idx + 1] < target) idx++;
    const segLen = Math.max(dists[idx + 1] - dists[idx], 0.00001);
    const t = Math.max(0, Math.min(1, (target - dists[idx]) / segLen));
    out.push({
      x: pts[idx].x + (pts[idx + 1].x - pts[idx].x) * t,
      y: pts[idx].y + (pts[idx + 1].y - pts[idx].y) * t,
    });
  }
  return out;
}

function computeLipCenter(landmarks: FaceLandmarks2D): Point2D {
  const pts =
    landmarks.slitCurve.length >= 2
      ? landmarks.slitCurve
      : [landmarks.leftCorner, landmarks.rightCorner];
  let sx = 0;
  let sy = 0;
  pts.forEach((p) => {
    sx += p.x;
    sy += p.y;
  });
  return { x: sx / pts.length, y: sy / pts.length };
}

function computeIdealLipZoom(landmarks: FaceLandmarks2D): number {
  const pts =
    landmarks.slitCurve.length >= 2
      ? landmarks.slitCurve
      : [landmarks.leftCorner, landmarks.rightCorner];
  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const lipSpan = Math.max(maxX - minX, 0.14);
  return Math.max(2.2, Math.min(5.2, 0.56 / lipSpan));
}

export function FullPageLipTracer({
  modelName,
  snapshotDataUrl,
  initialLandmarks,
  onApply,
  onClose,
}: FullPageLipTracerProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const [landmarks, setLandmarks] = useState<FaceLandmarks2D>(() => {
    const shapes = ensureCompleteLipShapes(initialLandmarks);
    return {
      ...initialLandmarks,
      upperLipShape: shapes.upperLipShape,
      lowerLipShape: shapes.lowerLipShape,
    };
  });
  const [history, setHistory] = useState<FaceLandmarks2D[]>([]);
  const [activeLayer, setActiveLayer] = useState<TraceLayer>('opening');
  const [tool, setTool] = useState<TraceTool>('edit');
  const [zoom, setZoom] = useState<number>(() => computeIdealLipZoom(initialLandmarks));
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [rotationDeg, setRotationDeg] = useState<number>(0);
  const [contrast, setContrast] = useState<number>(1.2);
  const [brightness, setBrightness] = useState<number>(1.05);
  const [showRefs, setShowRefs] = useState<boolean>(false);
  const [snapping, setSnapping] = useState<boolean>(false);
  const [spaceHeld, setSpaceHeld] = useState<boolean>(false);
  const [ctrlHeld, setCtrlHeld] = useState<boolean>(false);
  const [hint, setHint] = useState<string>(
    'Edit Upper Lip, Opening, or Lower Lip · Hold Ctrl + drag to rotate · Right-click handle to delete.',
  );

  const [draftStroke, setDraftStroke] = useState<Point2D[] | null>(null);

  const dragRef = useRef<
    | null
    | { kind: 'point'; layer: TraceLayer; index: number; pushedHistory: boolean }
    | { kind: 'all'; layer: TraceLayer; startPt: Point2D; origPts: Point2D[]; pushedHistory: boolean }
    | { kind: 'pan'; startX: number; startY: number; origPanX: number; origPanY: number }
    | { kind: 'rotate'; startAngleRad: number; origRotationDeg: number; centerX: number; centerY: number }
    | { kind: 'freehand'; layer: TraceLayer; pts: Point2D[] }
  >(null);

  const SVG_SIZE = 1024;
  const BASE_DIM = 720;

  const getLayerPoints = (lm: FaceLandmarks2D, layer: TraceLayer): Point2D[] => {
    const shapes = ensureCompleteLipShapes(lm);
    if (layer === 'upper') return shapes.upperLipShape;
    if (layer === 'lower') return shapes.lowerLipShape;
    return lm.slitCurve;
  };

  const setLayerPoints = (
    prev: FaceLandmarks2D,
    layer: TraceLayer,
    nextPts: Point2D[],
  ): FaceLandmarks2D => {
    if (layer === 'upper') {
      return { ...prev, upperLipShape: nextPts };
    }
    if (layer === 'lower') {
      return { ...prev, lowerLipShape: nextPts };
    }
    const mid = nextPts[Math.floor(nextPts.length / 2)];
    return {
      ...prev,
      leftCorner: nextPts[0],
      rightCorner: nextPts[nextPts.length - 1],
      upperLipCenter: { x: mid.x, y: Math.max(0.01, mid.y - 0.012) },
      lowerLipCenter: { x: mid.x, y: Math.min(0.99, mid.y + 0.012) },
      slitCurve: nextPts,
    };
  };

  const centerOnLips = (lm = landmarks, targetZoom?: number) => {
    const z = targetZoom ?? computeIdealLipZoom(lm);
    const lipCenter = computeLipCenter(lm);
    setZoom(z);
    setPan({
      x: (0.5 - lipCenter.x) * BASE_DIM * z,
      y: (0.5 - lipCenter.y) * BASE_DIM * z,
    });
  };

  useEffect(() => {
    centerOnLips(initialLandmarks, computeIdealLipZoom(initialLandmarks));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if (e.code === 'Space' && !e.repeat) {
        setSpaceHeld(true);
      } else if (e.key === 'Control') {
        setCtrlHeld(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
      if (e.key === 'Control') setCtrlHeld(false);
    };
    const onBlur = () => {
      setSpaceHeld(false);
      setCtrlHeld(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history]);

  const pushHistory = (snapshot: FaceLandmarks2D) => {
    setHistory((prev) => [...prev.slice(-24), snapshot]);
  };

  const handleUndo = () => {
    setHistory((prev) => {
      if (prev.length === 0) return prev;
      setLandmarks(prev[prev.length - 1]);
      return prev.slice(0, -1);
    });
  };

  const clientToNorm = (clientX: number, clientY: number): Point2D => {
    const stage = stageRef.current;
    if (!stage) return { x: 0.5, y: 0.5 };
    const rect = stage.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5 + pan.x;
    const cy = rect.top + rect.height * 0.5 + pan.y;
    const dx = clientX - cx;
    const dy = clientY - cy;
    const rad = (-rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const ux = (dx * cos - dy * sin) / zoom;
    const uy = (dx * sin + dy * cos) / zoom;
    return {
      x: Math.max(0.005, Math.min(0.995, 0.5 + ux / BASE_DIM)),
      y: Math.max(0.005, Math.min(0.995, 0.5 + uy / BASE_DIM)),
    };
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setZoom((prevZoom) => {
      const nextZoom = Math.max(1.0, Math.min(9.0, prevZoom * factor));
      const ratio = nextZoom / prevZoom;
      setPan((prevPan) => ({ x: prevPan.x * ratio, y: prevPan.y * ratio }));
      return nextZoom;
    });
  };

  const insertPointOnActiveLayer = (pt: Point2D) => {
    const pts = getLayerPoints(landmarks, activeLayer);
    const isClosed = activeLayer !== 'opening';
    pushHistory(landmarks);

    let bestIdx = pts.length;
    let bestDist = Infinity;
    const segCount = isClosed ? pts.length : pts.length - 1;
    for (let i = 0; i < segCount; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = Math.max(dx * dx + dy * dy, 0.00001);
      const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
      const d = Math.hypot(pt.x - (a.x + dx * t), pt.y - (a.y + dy * t));
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i + 1;
      }
    }
    if (!isClosed) {
      if (pt.x < pts[0].x - 0.015) bestIdx = 0;
      else if (pt.x > pts[pts.length - 1].x + 0.015) bestIdx = pts.length;
    }

    const nextPts = [...pts.slice(0, bestIdx), pt, ...pts.slice(bestIdx)];
    setLandmarks(setLayerPoints(landmarks, activeLayer, nextPts));
    setHint(`Added point to ${LAYER_COLORS[activeLayer].label} (${nextPts.length} pts).`);
  };

  const removePointAt = (layer: TraceLayer, index: number) => {
    const pts = getLayerPoints(landmarks, layer);
    const minPts = layer === 'opening' ? 2 : 4;
    if (pts.length <= minPts) {
      setHint(`${LAYER_COLORS[layer].label} needs at least ${minPts} points.`);
      return;
    }
    pushHistory(landmarks);
    const nextPts = pts.filter((_, i) => i !== index);
    setLandmarks(setLayerPoints(landmarks, layer, nextPts));
    setHint(`Removed point from ${LAYER_COLORS[layer].label}.`);
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.ctrlKey && e.button === 0) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const rect = e.currentTarget.getBoundingClientRect();
      const centerX = rect.left + rect.width * 0.5 + pan.x;
      const centerY = rect.top + rect.height * 0.5 + pan.y;
      dragRef.current = {
        kind: 'rotate',
        startAngleRad: Math.atan2(e.clientY - centerY, e.clientX - centerX),
        origRotationDeg: rotationDeg,
        centerX,
        centerY,
      };
      return;
    }
    if (e.button === 1 || tool === 'pan' || spaceHeld) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origPanX: pan.x,
        origPanY: pan.y,
      };
    }
  };

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.ctrlKey || e.button === 1 || tool === 'pan' || spaceHeld || e.button === 2) return;
    const pt = clientToNorm(e.clientX, e.clientY);
    if (tool === 'freehand') {
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = { kind: 'freehand', layer: activeLayer, pts: [pt] };
      setDraftStroke([pt]);
    } else if (tool === 'add') {
      e.stopPropagation();
      insertPointOnActiveLayer(pt);
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    e.preventDefault();

    if (d.kind === 'rotate') {
      const angle = Math.atan2(e.clientY - d.centerY, e.clientX - d.centerX);
      const deltaDeg = ((angle - d.startAngleRad) * 180) / Math.PI;
      let next = d.origRotationDeg + deltaDeg;
      if (Math.abs(next) < 1.8) next = 0;
      setRotationDeg(Math.max(-180, Math.min(180, Number(next.toFixed(1)))));
      return;
    }

    if (d.kind === 'pan') {
      setPan({ x: d.origPanX + (e.clientX - d.startX), y: d.origPanY + (e.clientY - d.startY) });
      return;
    }

    const pt = clientToNorm(e.clientX, e.clientY);

    if (d.kind === 'freehand') {
      const prev = d.pts[d.pts.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.003) {
        d.pts.push(pt);
        setDraftStroke([...d.pts]);
      }
    } else if (d.kind === 'point') {
      if (!d.pushedHistory) {
        pushHistory(landmarks);
        d.pushedHistory = true;
      }
      const curPts = getLayerPoints(landmarks, d.layer);
      const nextPts = curPts.map((p, i) => (i === d.index ? pt : p));
      setLandmarks(setLayerPoints(landmarks, d.layer, nextPts));
    } else if (d.kind === 'all') {
      if (!d.pushedHistory) {
        pushHistory(landmarks);
        d.pushedHistory = true;
      }
      const dx = pt.x - d.startPt.x;
      const dy = pt.y - d.startPt.y;
      const moved = d.origPts.map((p) => ({
        x: Math.max(0.005, Math.min(0.995, p.x + dx)),
        y: Math.max(0.005, Math.min(0.995, p.y + dy)),
      }));
      setLandmarks(setLayerPoints(landmarks, d.layer, moved));
    }
  };

  const handlePointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;

    if (d.kind === 'freehand') {
      setDraftStroke(null);
      if (d.pts.length >= 3) {
        pushHistory(landmarks);
        const closed = d.layer !== 'opening';
        const resampled = resamplePolyline(d.pts, closed ? 16 : 13, closed);
        setLandmarks(setLayerPoints(landmarks, d.layer, resampled));
        setTool('edit');
        setHint(
          closed
            ? `Traced complete ${LAYER_COLORS[d.layer].label} shape (${resampled.length} pts).`
            : `Traced lip Opening crease (${resampled.length} pts).`,
        );
      }
    }
  };

  const handleSnapCrease = async () => {
    setSnapping(true);
    try {
      const res = await snapSlitToLipCreaseSafe(snapshotDataUrl, landmarks, 0.036);
      if (res.applied) {
        pushHistory(landmarks);
        setLandmarks(res.landmarks);
        setHint(res.reason);
      } else {
        setHint(res.reason);
      }
    } finally {
      setSnapping(false);
    }
  };

  const polyPoints = (pts: Point2D[]) =>
    pts.map((p) => `${(p.x * SVG_SIZE).toFixed(2)},${(p.y * SVG_SIZE).toFixed(2)}`).join(' ');

  const screenHandleR = Math.max(1.8, (5.2 * (SVG_SIZE / BASE_DIM)) / zoom);
  const screenStrokeW = Math.max(0.8, (2.1 * (SVG_SIZE / BASE_DIM)) / zoom);

  const cursorClass = ctrlHeld
    ? 'cursor-alias'
    : tool === 'pan' || spaceHeld
      ? 'cursor-grab active:cursor-grabbing'
      : tool === 'freehand' || tool === 'add'
        ? 'cursor-crosshair'
        : 'cursor-default';

  const { upperLipShape, lowerLipShape } = ensureCompleteLipShapes(landmarks);
  const activePts = getLayerPoints(landmarks, activeLayer);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#0d0f12] text-[#f1f5f9] select-none">
      {/* Top Toolbar */}
      <header className="h-14 shrink-0 flex items-center justify-between gap-3 px-4 bg-[#12151b] border-b border-white/10">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] border border-white/10 text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back
          </button>
          <span className="text-xs font-semibold text-white truncate max-w-[160px] hidden lg:inline">
            {modelName}
          </span>
        </div>

        {/* Complete Lip Shape Layer Selector */}
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0d0f12] border border-white/10">
          {(['upper', 'opening', 'lower'] as const).map((layer) => {
            const isSel = activeLayer === layer;
            return (
              <button
                key={layer}
                type="button"
                onClick={() => {
                  setActiveLayer(layer);
                  setHint(
                    layer === 'opening'
                      ? 'Editing Opening crease between upper and lower lips.'
                      : `Editing complete closed ${LAYER_COLORS[layer].label} shape.`,
                  );
                }}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  isSel ? 'bg-[#252c38] text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: LAYER_COLORS[layer].stroke }}
                />
                {LAYER_COLORS[layer].label}
              </button>
            );
          })}
        </div>

        {/* Drawing & Edit Tools */}
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0d0f12] border border-white/10">
          {(
            [
              { id: 'edit', label: 'Move', icon: MousePointer2 },
              { id: 'freehand', label: 'Trace', icon: PenTool },
              { id: 'add', label: 'Add', icon: PlusCircle },
              { id: 'pan', label: 'Pan', icon: Hand },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTool(id)}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                tool === id ? 'bg-[#252c38] text-amber-400' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleSnapCrease}
            disabled={snapping}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] disabled:opacity-50 border border-white/10 text-xs font-medium text-amber-300 whitespace-nowrap"
          >
            <Scissors className="w-3.5 h-3.5" />
            Snap
          </button>

          <button
            type="button"
            onClick={handleUndo}
            disabled={history.length === 0}
            className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] disabled:opacity-35 border border-white/10 text-xs text-slate-200 whitespace-nowrap"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => onApply(landmarks)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0d0f12] text-xs font-semibold whitespace-nowrap transition-colors"
          >
            <Check className="w-3.5 h-3.5" />
            Apply & Return
          </button>
        </div>
      </header>

      {/* Main Zoomed Lip Canvas Stage */}
      <div
        ref={stageRef}
        className={`flex-1 relative overflow-hidden flex items-center justify-center bg-[#090b0f] ${cursorClass}`}
        onWheel={handleWheel}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div
          className="relative shrink-0"
          style={{
            width: `${BASE_DIM}px`,
            height: `${BASE_DIM}px`,
            transform: `translate(${pan.x}px, ${pan.y}px) rotate(${rotationDeg}deg) scale(${zoom})`,
            transformOrigin: 'center center',
          }}
        >
          <img
            src={snapshotDataUrl}
            alt="High-resolution zoomed face snapshot for manual lip shape tracing"
            className="w-full h-full object-contain pointer-events-none select-none block"
            style={{
              imageRendering: zoom > 4.2 ? 'pixelated' : 'auto',
              filter: `contrast(${contrast}) brightness(${brightness})`,
            }}
            draggable={false}
          />

          <svg
            ref={svgRef}
            viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
            className="absolute inset-0 w-full h-full touch-none"
            onPointerDown={handleSvgPointerDown}
          >
            {showRefs && (
              <g opacity="0.5" pointerEvents="none">
                {landmarks.leftEye.length > 2 && (
                  <polygon
                    points={polyPoints(landmarks.leftEye)}
                    fill="none"
                    stroke="#34d399"
                    strokeWidth={screenStrokeW * 0.6}
                  />
                )}
                {landmarks.rightEye.length > 2 && (
                  <polygon
                    points={polyPoints(landmarks.rightEye)}
                    fill="none"
                    stroke="#34d399"
                    strokeWidth={screenStrokeW * 0.6}
                  />
                )}
              </g>
            )}

            {/* Complete Closed Upper Lip Shape */}
            <polygon
              points={polyPoints(upperLipShape)}
              fill={activeLayer === 'upper' ? LAYER_COLORS.upper.fill : 'rgba(251, 113, 133, 0.11)'}
              stroke={LAYER_COLORS.upper.stroke}
              strokeWidth={activeLayer === 'upper' ? screenStrokeW * 1.15 : screenStrokeW * 0.65}
              opacity={activeLayer === 'upper' ? 1 : 0.72}
              className={tool === 'edit' && activeLayer === 'upper' && !spaceHeld ? 'cursor-move' : undefined}
              onPointerDown={(e) => {
                if (e.ctrlKey || tool !== 'edit' || activeLayer !== 'upper' || spaceHeld || e.button !== 0) return;
                e.stopPropagation();
                svgRef.current?.setPointerCapture(e.pointerId);
                dragRef.current = {
                  kind: 'all',
                  layer: 'upper',
                  startPt: clientToNorm(e.clientX, e.clientY),
                  origPts: upperLipShape.map((p) => ({ ...p })),
                  pushedHistory: false,
                };
              }}
            />

            {/* Complete Closed Lower Lip Shape */}
            <polygon
              points={polyPoints(lowerLipShape)}
              fill={activeLayer === 'lower' ? LAYER_COLORS.lower.fill : 'rgba(56, 189, 248, 0.11)'}
              stroke={LAYER_COLORS.lower.stroke}
              strokeWidth={activeLayer === 'lower' ? screenStrokeW * 1.15 : screenStrokeW * 0.65}
              opacity={activeLayer === 'lower' ? 1 : 0.72}
              className={tool === 'edit' && activeLayer === 'lower' && !spaceHeld ? 'cursor-move' : undefined}
              onPointerDown={(e) => {
                if (e.ctrlKey || tool !== 'edit' || activeLayer !== 'lower' || spaceHeld || e.button !== 0) return;
                e.stopPropagation();
                svgRef.current?.setPointerCapture(e.pointerId);
                dragRef.current = {
                  kind: 'all',
                  layer: 'lower',
                  startPt: clientToNorm(e.clientX, e.clientY),
                  origPts: lowerLipShape.map((p) => ({ ...p })),
                  pushedHistory: false,
                };
              }}
            />

            {/* Parting Opening Crease Line between both lips */}
            <polyline
              points={polyPoints(landmarks.slitCurve)}
              fill="none"
              stroke="rgba(0,0,0,0.72)"
              strokeWidth={screenStrokeW * 2.0}
              strokeLinecap="round"
              strokeLinejoin="round"
              pointerEvents="none"
            />
            <polyline
              points={polyPoints(landmarks.slitCurve)}
              fill="none"
              stroke={LAYER_COLORS.opening.stroke}
              strokeWidth={activeLayer === 'opening' ? screenStrokeW * 1.15 : screenStrokeW * 0.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              className={tool === 'edit' && activeLayer === 'opening' && !spaceHeld ? 'cursor-move' : undefined}
              onPointerDown={(e) => {
                if (e.ctrlKey || tool !== 'edit' || activeLayer !== 'opening' || spaceHeld || e.button !== 0) return;
                e.stopPropagation();
                svgRef.current?.setPointerCapture(e.pointerId);
                dragRef.current = {
                  kind: 'all',
                  layer: 'opening',
                  startPt: clientToNorm(e.clientX, e.clientY),
                  origPts: landmarks.slitCurve.map((p) => ({ ...p })),
                  pushedHistory: false,
                };
              }}
            />

            {/* Active Freehand Draft Stroke */}
            {draftStroke && draftStroke.length > 1 && (
              <polyline
                points={polyPoints(draftStroke)}
                fill={activeLayer !== 'opening' ? LAYER_COLORS[activeLayer].fill : 'none'}
                stroke={LAYER_COLORS[activeLayer].stroke}
                strokeWidth={screenStrokeW * 1.25}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* Editable Handles for ONLY the active layer so tracing stays crisp and uncluttered */}
            {activePts.map((p, idx) => {
              const isEndpoint = activeLayer === 'opening' && (idx === 0 || idx === activePts.length - 1);
              return (
                <circle
                  key={`${activeLayer}-${idx}`}
                  cx={p.x * SVG_SIZE}
                  cy={p.y * SVG_SIZE}
                  r={isEndpoint ? screenHandleR * 1.22 : screenHandleR}
                  fill={LAYER_COLORS[activeLayer].stroke}
                  stroke="#0d0f12"
                  strokeWidth={screenStrokeW * 0.55}
                  className={tool === 'edit' && !spaceHeld ? 'cursor-grab active:cursor-grabbing' : undefined}
                  onPointerDown={(e) => {
                    if (e.ctrlKey || tool !== 'edit' || spaceHeld || e.button !== 0) return;
                    e.stopPropagation();
                    svgRef.current?.setPointerCapture(e.pointerId);
                    dragRef.current = {
                      kind: 'point',
                      layer: activeLayer,
                      index: idx,
                      pushedHistory: false,
                    };
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    removePointAt(activeLayer, idx);
                  }}
                />
              );
            })}
          </svg>
        </div>
      </div>

      {/* Bottom Precision Bar */}
      <footer className="h-12 shrink-0 flex items-center justify-between gap-4 px-5 bg-[#12151b] border-t border-white/10 text-xs">
        <div className="text-slate-400 truncate max-w-md">{hint}</div>

        <div className="flex items-center gap-4 shrink-0">
          <label className="flex items-center gap-2 text-slate-400">
            <span>Contrast</span>
            <input
              type="range"
              min="0.8"
              max="2.2"
              step="0.05"
              value={contrast}
              onChange={(e) => setContrast(Number(e.target.value))}
              className="studio-slider w-18"
            />
          </label>
          <label className="flex items-center gap-2 text-slate-400">
            <span>Bright</span>
            <input
              type="range"
              min="0.7"
              max="1.8"
              step="0.05"
              value={brightness}
              onChange={(e) => setBrightness(Number(e.target.value))}
              className="studio-slider w-16"
            />
          </label>

          <button
            type="button"
            onClick={() => setRotationDeg(0)}
            className="font-mono tabular-nums text-[11px] px-2 py-1 rounded bg-[#1d222b] hover:bg-[#272e3a] text-slate-200 whitespace-nowrap"
            title="Reset rotation (Hold Ctrl + drag to rotate)"
          >
            {rotationDeg.toFixed(0)}°
          </button>

          <button
            type="button"
            onClick={() => setShowRefs((v) => !v)}
            className="flex items-center gap-1.5 text-slate-300 hover:text-white whitespace-nowrap"
          >
            {showRefs ? <Eye className="w-3.5 h-3.5 text-emerald-400" /> : <EyeOff className="w-3.5 h-3.5 text-slate-500" />}
            Ref
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setRotationDeg(0);
                centerOnLips(landmarks);
              }}
              className="p-1.5 rounded bg-[#1d222b] hover:bg-[#272e3a] text-amber-400"
              title="Re-center on lips"
            >
              <Crosshair className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom((z) => {
                  const nz = Math.max(1, z / 1.25);
                  setPan((p) => ({ x: p.x * (nz / z), y: p.y * (nz / z) }));
                  return nz;
                });
              }}
              className="p-1.5 rounded bg-[#1d222b] hover:bg-[#272e3a] text-slate-300"
              title="Zoom out"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono tabular-nums text-[11px] w-11 text-center text-slate-200">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => {
                setZoom((z) => {
                  const nz = Math.min(9, z * 1.25);
                  setPan((p) => ({ x: p.x * (nz / z), y: p.y * (nz / z) }));
                  return nz;
                });
              }}
              className="p-1.5 rounded bg-[#1d222b] hover:bg-[#272e3a] text-slate-300"
              title="Zoom in"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
                setRotationDeg(0);
              }}
              className="p-1.5 rounded bg-[#1d222b] hover:bg-[#272e3a] text-slate-300"
              title="Reset view (100%, 0°)"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
