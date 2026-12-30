import { useRef, useState } from 'react';
import { Maximize2, Minus, Plus, RotateCcw } from 'lucide-react';
import { ensureCompleteLipShapes } from '../lib/faceLandmarker';
import type { FaceLandmarks2D, Point2D } from '../types/rig';

interface LipTracerCanvasProps {
  snapshotDataUrl: string;
  landmarks: FaceLandmarks2D;
  onChange: (next: FaceLandmarks2D) => void;
  onExpandFullPage?: () => void;
}

type DragTarget =
  | { kind: 'slit'; index: number }
  | { kind: 'allSlit'; startX: number; startY: number; orig: Point2D[] }
  | { kind: 'noseTip' }
  | { kind: 'leftCorner' }
  | { kind: 'rightCorner' }
  | { kind: 'upperLip' }
  | { kind: 'lowerLip' };

function pointsToSvgPolyline(pts: Point2D[], size: number): string {
  return pts.map((p) => `${(p.x * size).toFixed(1)},${(p.y * size).toFixed(1)}`).join(' ');
}

export function LipTracerCanvas({ snapshotDataUrl, landmarks, onChange, onExpandFullPage }: LipTracerCanvasProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [drag, setDrag] = useState<DragTarget | null>(null);
  const [zoom, setZoom] = useState(1);

  const SIZE = 300;
  const { upperLipShape, lowerLipShape } = ensureCompleteLipShapes(landmarks);

  const clientToNorm = (clientX: number, clientY: number): Point2D => {
    const svg = svgRef.current;
    if (!svg) return { x: 0.5, y: 0.5 };
    const rect = svg.getBoundingClientRect();
    return {
      x: Math.max(0.02, Math.min(0.98, (clientX - rect.left) / rect.width)),
      y: Math.max(0.02, Math.min(0.98, (clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    e.preventDefault();
    const pt = clientToNorm(e.clientX, e.clientY);

    if (drag.kind === 'slit') {
      const nextCurve = landmarks.slitCurve.map((p, i) => (i === drag.index ? pt : p));
      const nextLeft = drag.index === 0 ? pt : landmarks.leftCorner;
      const nextRight = drag.index === nextCurve.length - 1 ? pt : landmarks.rightCorner;
      onChange({
        ...landmarks,
        leftCorner: nextLeft,
        rightCorner: nextRight,
        slitCurve: nextCurve,
      });
    } else if (drag.kind === 'allSlit') {
      const dx = pt.x - drag.startX;
      const dy = pt.y - drag.startY;
      const moved = drag.orig.map((p) => ({
        x: Math.max(0.02, Math.min(0.98, p.x + dx)),
        y: Math.max(0.02, Math.min(0.98, p.y + dy)),
      }));
      onChange({
        ...landmarks,
        leftCorner: moved[0],
        rightCorner: moved[moved.length - 1],
        upperLipCenter: {
          x: Math.max(0.02, Math.min(0.98, landmarks.upperLipCenter.x + dx * 0.05)),
          y: landmarks.upperLipCenter.y,
        },
        slitCurve: moved,
      });
    } else if (drag.kind === 'noseTip') {
      onChange({ ...landmarks, noseTip: pt });
    } else if (drag.kind === 'upperLip') {
      onChange({ ...landmarks, upperLipCenter: pt });
    } else if (drag.kind === 'lowerLip') {
      onChange({ ...landmarks, lowerLipCenter: pt });
    }
  };

  const handlePointerUp = () => {
    setDrag(null);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-xs text-slate-400">
        <span>
          Source:{' '}
          <strong className="font-medium text-slate-200">
            {landmarks.source === 'mediapipe' ? 'MediaPipe 478-pt' : 'Manual guides'}
          </strong>
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, Number((z - 0.35).toFixed(2))))}
            className="p-1 rounded bg-[#1d222b] hover:bg-[#272e3a] text-slate-300"
            title="Zoom out"
          >
            <Minus className="w-3 h-3" />
          </button>
          <span className="font-mono tabular-nums text-[11px] w-9 text-center text-slate-300">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.75, Number((z + 0.35).toFixed(2))))}
            className="p-1 rounded bg-[#1d222b] hover:bg-[#272e3a] text-slate-300"
            title="Zoom in"
          >
            <Plus className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="p-1 rounded bg-[#1d222b] hover:bg-[#272e3a] text-slate-300"
            title="Reset zoom"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
          {onExpandFullPage && (
            <button
              type="button"
              onClick={onExpandFullPage}
              className="p-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 ml-1"
              title="Open full-page zoomed lip tracer"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      <div className="relative w-full aspect-square rounded-lg overflow-hidden border border-white/10 bg-[#181c24]">
        <div
          className="w-full h-full origin-center overflow-auto"
          style={{ display: 'grid', placeItems: 'center' }}
        >
          <div
            className="relative shrink-0"
            style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}
          >
            <img
              src={snapshotDataUrl}
              alt="Front face snapshot for lip slit tracing"
              className="w-full h-full object-contain select-none pointer-events-none"
              draggable={false}
            />

            <svg
              ref={svgRef}
              viewBox={`0 0 ${SIZE} ${SIZE}`}
              className="absolute inset-0 w-full h-full touch-none select-none cursor-crosshair"
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onPointerLeave={handlePointerUp}
            >
              {/* Brows */}
              {landmarks.leftBrow.length > 1 && (
                <polyline
                  points={pointsToSvgPolyline(landmarks.leftBrow, SIZE)}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="1.4"
                  strokeDasharray="3 2"
                  opacity="0.75"
                />
              )}
              {landmarks.rightBrow.length > 1 && (
                <polyline
                  points={pointsToSvgPolyline(landmarks.rightBrow, SIZE)}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="1.4"
                  strokeDasharray="3 2"
                  opacity="0.75"
                />
              )}

              {/* Eyes */}
              {landmarks.leftEye.length > 2 && (
                <polygon
                  points={pointsToSvgPolyline(landmarks.leftEye, SIZE)}
                  fill="rgba(52, 211, 153, 0.08)"
                  stroke="#34d399"
                  strokeWidth="1.3"
                  opacity="0.85"
                />
              )}
              {landmarks.rightEye.length > 2 && (
                <polygon
                  points={pointsToSvgPolyline(landmarks.rightEye, SIZE)}
                  fill="rgba(52, 211, 153, 0.08)"
                  stroke="#34d399"
                  strokeWidth="1.3"
                  opacity="0.85"
                />
              )}

              {/* Nose bridge */}
              {landmarks.noseBridge.length > 1 && (
                <polyline
                  points={pointsToSvgPolyline(landmarks.noseBridge, SIZE)}
                  fill="none"
                  stroke="#cbd5e1"
                  strokeWidth="1.2"
                  opacity="0.65"
                />
              )}
              <circle
                cx={landmarks.noseTip.x * SIZE}
                cy={landmarks.noseTip.y * SIZE}
                r="3.2"
                fill="#e2e8f0"
                stroke="#0d0f12"
                strokeWidth="1"
                className="cursor-grab active:cursor-grabbing"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDrag({ kind: 'noseTip' });
                }}
              />

              {/* Complete Upper Lip & Lower Lip closed shapes */}
              <polygon
                points={pointsToSvgPolyline(upperLipShape, SIZE)}
                fill="rgba(251, 113, 133, 0.2)"
                stroke="#fb7185"
                strokeWidth="1.2"
                opacity="0.88"
                pointerEvents="none"
              />
              <polygon
                points={pointsToSvgPolyline(lowerLipShape, SIZE)}
                fill="rgba(56, 189, 248, 0.2)"
                stroke="#38bdf8"
                strokeWidth="1.2"
                opacity="0.88"
                pointerEvents="none"
              />

              {/* Draggable slit parting line */}
              <polyline
                points={pointsToSvgPolyline(landmarks.slitCurve, SIZE)}
                fill="none"
                stroke="rgba(0,0,0,0.62)"
                strokeWidth="3.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <polyline
                points={pointsToSvgPolyline(landmarks.slitCurve, SIZE)}
                fill="none"
                stroke="#f59e0b"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="cursor-move"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  svgRef.current?.setPointerCapture(e.pointerId);
                  const p = clientToNorm(e.clientX, e.clientY);
                  setDrag({
                    kind: 'allSlit',
                    startX: p.x,
                    startY: p.y,
                    orig: landmarks.slitCurve.map((c) => ({ ...c })),
                  });
                }}
              />

              {/* Upper/lower lip centers */}
              <circle
                cx={landmarks.upperLipCenter.x * SIZE}
                cy={landmarks.upperLipCenter.y * SIZE}
                r="2.4"
                fill="#fb7185"
                className="cursor-ns-resize"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  svgRef.current?.setPointerCapture(e.pointerId);
                  setDrag({ kind: 'upperLip' });
                }}
              />
              <circle
                cx={landmarks.lowerLipCenter.x * SIZE}
                cy={landmarks.lowerLipCenter.y * SIZE}
                r="2.4"
                fill="#38bdf8"
                className="cursor-ns-resize"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  svgRef.current?.setPointerCapture(e.pointerId);
                  setDrag({ kind: 'lowerLip' });
                }}
              />

              {/* Editable slit control points */}
              {landmarks.slitCurve.map((p, idx) => (
                <circle
                  key={idx}
                  cx={p.x * SIZE}
                  cy={p.y * SIZE}
                  r={idx === 0 || idx === landmarks.slitCurve.length - 1 ? 3.2 : 2.3}
                  fill="#f59e0b"
                  stroke="#0d0f12"
                  strokeWidth="1.0"
                  className="cursor-grab active:cursor-grabbing"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    svgRef.current?.setPointerCapture(e.pointerId);
                    setDrag({ kind: 'slit', index: idx });
                  }}
                />
              ))}
            </svg>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
        <span><span className="text-rose-400">■</span> Upper lip</span>
        <span><span className="text-sky-400">■</span> Lower lip</span>
        <span><span className="text-amber-400">—</span> Opening slit</span>
      </div>
    </div>
  );
}
