import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import JSZip from 'jszip';
import type { PuppetMouthShape, RigConfig, StoredModelRecord } from '../types/rig';
import { MOUTH_SHAPE_LABELS, PUPPET_MOUTH_SHAPES } from '../types/rig';

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Exports the rigged character + discrete puppet mouth shape swaps + head/neck/jaw bones
 * as a binary GLB with ZERO morph targets.
 */
export async function exportRiggedGLB(exportRoot: THREE.Object3D): Promise<ArrayBuffer> {
  // Clone export hierarchy cleanly and strip any stray morph attributes & stencil-only helper planes
  const clone = exportRoot.clone(true);
  const toRemove: THREE.Object3D[] = [];

  clone.traverse((obj) => {
    if (
      obj.name.startsWith('SlitRig_TraceGuide') ||
      obj.name.startsWith('SlitRig_CutawayHelper') ||
      obj.name.startsWith('SlitRig_LiveMarkerStroke') ||
      obj.name.startsWith('SlitPortal_')
    ) {
      toRemove.push(obj);
      return;
    }
    const m = obj as THREE.Mesh;
    if (m.isMesh) {
      if (m.geometry && m.geometry.morphAttributes) {
        delete m.geometry.morphAttributes.position;
        delete m.geometry.morphAttributes.normal;
        delete m.geometry.morphAttributes.color;
      }
      m.morphTargetInfluences = [];
      m.morphTargetDictionary = undefined;

      // Ensure exported pocket materials are portable standard PBR without stencil flags
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((mat) => {
        if (!mat) return;
        mat.stencilWrite = false;
        mat.stencilFunc = THREE.AlwaysStencilFunc;
      });
    }
  });
  toRemove.forEach((o) => o.parent?.remove(o));

  const exporter = new GLTFExporter();
  return new Promise((resolve, reject) => {
    exporter.parse(
      clone,
      (result) => {
        if (result instanceof ArrayBuffer) {
          resolve(result);
        } else {
          const json = JSON.stringify(result);
          resolve(new TextEncoder().encode(json).buffer);
        }
      },
      (err) => reject(err instanceof Error ? err : new Error(String(err))),
      {
        binary: true,
        onlyVisible: false,
        includeCustomExtensions: false,
      },
    );
  });
}

export async function downloadRiggedGLB(exportRoot: THREE.Object3D, modelName: string): Promise<void> {
  const glb = await exportRiggedGLB(exportRoot);
  const safeName = modelName.replace(/[^a-z0-9_-]+/gi, '_').replace(/^_|_$/g, '') || 'slitrig_model';
  downloadBlob(new Blob([glb], { type: 'model/gltf-binary' }), `${safeName}_rigged.glb`);
}

/**
 * Stitches 6 close-up renders (closed/small/open/wide/O/teeth) into a single crisp verification PNG.
 */
export function buildVerificationSheetCanvas(
  frames: Partial<Record<PuppetMouthShape, string>>,
  modelName: string,
): HTMLCanvasElement {
  const cellW = 360;
  const cellH = 260;
  const cols = 3;
  const rows = 2;
  const headerH = 56;
  const pad = 16;

  const canvas = document.createElement('canvas');
  canvas.width = cols * cellW + (cols + 1) * pad;
  canvas.height = headerH + rows * cellH + (rows + 1) * pad;

  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0d0f12';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#f1f5f9';
  ctx.font = '600 20px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(`Close-Up Verification — ${modelName}`, pad, 34);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 13px "JetBrains Mono", monospace';
  ctx.fillText('Zero morph targets · Discrete slit-and-pocket mouth swaps · Head/Neck/Jaw bones', pad + 420, 34);

  return canvas;
}

export async function renderVerificationSheetBlob(
  frames: Partial<Record<PuppetMouthShape, string>>,
  modelName: string,
): Promise<Blob> {
  const canvas = buildVerificationSheetCanvas(frames, modelName);
  const ctx = canvas.getContext('2d')!;
  const cellW = 360;
  const cellH = 260;
  const cols = 3;
  const headerH = 56;
  const pad = 16;

  for (let i = 0; i < PUPPET_MOUTH_SHAPES.length; i++) {
    const shape = PUPPET_MOUTH_SHAPES[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cellW + pad);
    const y = headerH + pad + row * (cellH + pad);

    ctx.fillStyle = '#15181e';
    ctx.fillRect(x, y, cellW, cellH);

    const url = frames[shape];
    if (url) {
      const img = await new Promise<HTMLImageElement | null>((resolve) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => resolve(null);
        el.src = url;
      });
      if (img) {
        ctx.drawImage(img, x, y, cellW, cellH - 34);
      }
    }

    ctx.fillStyle = '#0f1217';
    ctx.fillRect(x, y + cellH - 34, cellW, 34);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);

    ctx.fillStyle = '#f59e0b';
    ctx.font = '600 13px "JetBrains Mono", monospace';
    ctx.fillText(MOUTH_SHAPE_LABELS[shape].toUpperCase(), x + 12, y + cellH - 12);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '400 12px "JetBrains Mono", monospace';
    ctx.fillText(`PuppetMouthShape_${shape}`, x + 98, y + cellH - 12);
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode verification PNG'));
    }, 'image/png');
  });
}

export async function renderFrontProfileVerificationBlob(
  shots: { shape: 'closed' | 'open' | 'wide'; front: string; profile: string }[],
  modelName: string,
): Promise<Blob> {
  const cellW = 360;
  const cellH = 240;
  const labelH = 30;
  const headerH = 54;
  const pad = 14;
  const cols = 2;
  const rows = shots.length;

  const canvas = document.createElement('canvas');
  canvas.width = cols * cellW + (cols + 1) * pad;
  canvas.height = headerH + rows * (cellH + labelH) + (rows + 1) * pad;

  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0d0f12';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#f1f5f9';
  ctx.font = '600 18px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(`Front & Profile Verification — ${modelName}`, pad, 34);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 12px "JetBrains Mono", monospace';
  ctx.fillText('Closed / Open / Wide · Chin-only mandible hinge', pad + 380, 34);

  const loadImg = (src: string) =>
    new Promise<HTMLImageElement | null>((resolve) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => resolve(null);
      el.src = src;
    });

  for (let r = 0; r < shots.length; r++) {
    const shot = shots[r];
    const y = headerH + pad + r * (cellH + labelH + pad);
    const items: { url: string; label: string }[] = [
      { url: shot.front, label: `${shot.shape.toUpperCase()} — FRONT` },
      { url: shot.profile, label: `${shot.shape.toUpperCase()} — PROFILE` },
    ];
    for (let c = 0; c < items.length; c++) {
      const x = pad + c * (cellW + pad);
      ctx.fillStyle = '#15181e';
      ctx.fillRect(x, y, cellW, cellH + labelH);
      const img = await loadImg(items[c].url);
      if (img) ctx.drawImage(img, x, y, cellW, cellH);
      ctx.fillStyle = '#0f1217';
      ctx.fillRect(x, y + cellH, cellW, labelH);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH + labelH - 1);
      ctx.fillStyle = '#f59e0b';
      ctx.font = '600 12px "JetBrains Mono", monospace';
      ctx.fillText(items[c].label, x + 12, y + cellH + 19);
    }
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode front/profile verification PNG'));
    }, 'image/png');
  });
}

export interface BatchVerificationRow {
  name: string;
  closed: string;
  open: string;
  wide: string;
}

/**
 * Stitches Closed / Open / Wide close-ups for every uploaded model into one multi-row PNG contact sheet.
 */
export async function renderBatchVerificationBlob(
  rows: BatchVerificationRow[],
  title = 'Batch Model Verification — Closed / Open / Wide',
): Promise<Blob> {
  const cellW = 300;
  const cellH = 210;
  const labelH = 26;
  const rowTitleH = 26;
  const headerH = 54;
  const pad = 14;
  const cols = 3;

  const canvas = document.createElement('canvas');
  canvas.width = cols * cellW + (cols + 1) * pad;
  canvas.height = headerH + Math.max(1, rows.length) * (rowTitleH + cellH + labelH + pad) + pad;

  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0d0f12';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#f1f5f9';
  ctx.font = '600 18px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(title, pad, 34);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 12px "JetBrains Mono", monospace';
  ctx.fillText(`${rows.length} model${rows.length === 1 ? '' : 's'} · Chin-only mandible hinge · Zero morphs`, canvas.width - 390, 34);

  const loadImg = (src: string) =>
    new Promise<HTMLImageElement | null>((resolve) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => resolve(null);
      el.src = src;
    });

  const colDefs: { key: 'closed' | 'open' | 'wide'; label: string }[] = [
    { key: 'closed', label: 'CLOSED' },
    { key: 'open', label: 'OPEN' },
    { key: 'wide', label: 'WIDE' },
  ];

  for (let r = 0; r < rows.length; r++) {
    const item = rows[r];
    const rowY = headerH + pad + r * (rowTitleH + cellH + labelH + pad);

    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 14px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(item.name, pad, rowY + 18);

    const imgY = rowY + rowTitleH;
    for (let c = 0; c < colDefs.length; c++) {
      const x = pad + c * (cellW + pad);
      ctx.fillStyle = '#15181e';
      ctx.fillRect(x, imgY, cellW, cellH + labelH);
      const url = item[colDefs[c].key];
      if (url) {
        const img = await loadImg(url);
        if (img) ctx.drawImage(img, x, imgY, cellW, cellH);
      }
      ctx.fillStyle = '#0f1217';
      ctx.fillRect(x, imgY + cellH, cellW, labelH);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.strokeRect(x + 0.5, imgY + 0.5, cellW - 1, cellH + labelH - 1);
      ctx.fillStyle = colDefs[c].key === 'open' ? '#f59e0b' : '#cbd5e1';
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.fillText(colDefs[c].label, x + 10, imgY + cellH + 17);
    }
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode batch verification PNG'));
    }, 'image/png');
  });
}

export interface BatchFrontProfileRow {
  name: string;
  closedFront: string;
  closedProfile: string;
  openFront: string;
  openProfile: string;
  wideFront: string;
  wideProfile: string;
}

/**
 * Stitches Closed/Open/Wide × Front+Profile close-ups for ALL uploaded models into one PNG contact sheet.
 */
export async function renderBatchFrontProfileBlob(
  rows: BatchFrontProfileRow[],
  title = 'All Models Verification — Closed / Open / Wide (Front + Profile)',
): Promise<Blob> {
  const cellW = 240;
  const cellH = 180;
  const labelH = 24;
  const rowTitleH = 28;
  const headerH = 54;
  const pad = 10;
  const cols = 6;

  const canvas = document.createElement('canvas');
  canvas.width = cols * cellW + (cols + 1) * pad;
  canvas.height = headerH + Math.max(1, rows.length) * (rowTitleH + cellH + labelH + pad) + pad;

  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0d0f12';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#f1f5f9';
  ctx.font = '600 18px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(title, pad, 34);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 12px "JetBrains Mono", monospace';
  ctx.fillText(
    `${rows.length} model${rows.length === 1 ? '' : 's'} · Chin-only mandible hinge · Zero tears · Zero morphs`,
    canvas.width - 490,
    34,
  );

  const loadImg = (src: string) =>
    new Promise<HTMLImageElement | null>((resolve) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => resolve(null);
      el.src = src;
    });

  const colDefs: { key: keyof Omit<BatchFrontProfileRow, 'name'>; label: string; accent: string }[] = [
    { key: 'closedFront', label: 'CLOSED · FRONT', accent: '#cbd5e1' },
    { key: 'closedProfile', label: 'CLOSED · PROFILE', accent: '#94a3b8' },
    { key: 'openFront', label: 'OPEN · FRONT', accent: '#f59e0b' },
    { key: 'openProfile', label: 'OPEN · PROFILE', accent: '#fbbf24' },
    { key: 'wideFront', label: 'WIDE · FRONT', accent: '#38bdf8' },
    { key: 'wideProfile', label: 'WIDE · PROFILE', accent: '#7dd3fc' },
  ];

  for (let r = 0; r < rows.length; r++) {
    const item = rows[r];
    const rowY = headerH + pad + r * (rowTitleH + cellH + labelH + pad);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 14px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(item.name, pad, rowY + 19);

    const imgY = rowY + rowTitleH;
    for (let c = 0; c < colDefs.length; c++) {
      const def = colDefs[c];
      const x = pad + c * (cellW + pad);
      ctx.fillStyle = '#15181e';
      ctx.fillRect(x, imgY, cellW, cellH + labelH);
      const url = item[def.key];
      if (url) {
        const img = await loadImg(url);
        if (img) ctx.drawImage(img, x, imgY, cellW, cellH);
      }
      ctx.fillStyle = '#0f1217';
      ctx.fillRect(x, imgY + cellH, cellW, labelH);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.strokeRect(x + 0.5, imgY + 0.5, cellW - 1, cellH + labelH - 1);
      ctx.fillStyle = def.accent;
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillText(def.label, x + 8, imgY + cellH + 15);
    }
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode batch front+profile verification PNG'));
    }, 'image/png');
  });
}

export interface MultiAngleOpenRow {
  front: string;
  left34: string;
  right34: string;
  leftProfile: string;
  rightProfile: string;
  lowUp: string;
  highDown: string;
  macroGroove: string;
}

/**
 * Stitches 8 ultra-close macro angles of the OPEN mouth into a crisp 4x2 contact sheet PNG
 * so lip grooves, curvature wrap, teeth depth, and inner margins can be inspected from every angle.
 */
export async function renderMultiAngleOpenSheetBlob(
  shots: MultiAngleOpenRow,
  modelName: string,
): Promise<Blob> {
  const cellW = 320;
  const cellH = 240;
  const labelH = 28;
  const headerH = 54;
  const pad = 12;
  const cols = 4;
  const rows = 2;

  const canvas = document.createElement('canvas');
  canvas.width = cols * cellW + (cols + 1) * pad;
  canvas.height = headerH + rows * (cellH + labelH) + (rows + 1) * pad;

  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0d0f12';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#f1f5f9';
  ctx.font = '600 18px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(`Open Mouth Macro All-Angles — ${modelName}`, pad, 34);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 12px "JetBrains Mono", monospace';
  ctx.fillText('21x15 curvature · 40x8 portal · 14-ring bevel pocket · 28-seg teeth', canvas.width - 470, 34);

  const loadImg = (src: string) =>
    new Promise<HTMLImageElement | null>((resolve) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => resolve(null);
      el.src = src;
    });

  const defs: { key: keyof MultiAngleOpenRow; label: string; accent: string }[] = [
    { key: 'front', label: 'FRONT · OPEN', accent: '#f59e0b' },
    { key: 'left34', label: 'LEFT 3/4', accent: '#38bdf8' },
    { key: 'right34', label: 'RIGHT 3/4', accent: '#38bdf8' },
    { key: 'macroGroove', label: 'MACRO GROOVE', accent: '#34d399' },
    { key: 'leftProfile', label: 'LEFT PROFILE', accent: '#fbbf24' },
    { key: 'rightProfile', label: 'RIGHT PROFILE', accent: '#fbbf24' },
    { key: 'lowUp', label: 'LOW-UP UNDER', accent: '#c084fc' },
    { key: 'highDown', label: 'HIGH-DOWN OVER', accent: '#c084fc' },
  ];

  for (let i = 0; i < defs.length; i++) {
    const d = defs[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cellW + pad);
    const y = headerH + pad + row * (cellH + labelH + pad);

    ctx.fillStyle = '#15181e';
    ctx.fillRect(x, y, cellW, cellH + labelH);
    const img = await loadImg(shots[d.key]);
    if (img) ctx.drawImage(img, x, y, cellW, cellH);

    ctx.fillStyle = '#0f1217';
    ctx.fillRect(x, y + cellH, cellW, labelH);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH + labelH - 1);
    ctx.fillStyle = d.accent;
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillText(d.label, x + 10, y + cellH + 18);
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode multi-angle open verification PNG'));
    }, 'image/png');
  });
}

export async function downloadProjectZip(
  record: StoredModelRecord,
  rig: RigConfig,
  exportRoot: THREE.Object3D,
  verificationFrames?: Partial<Record<PuppetMouthShape, string>>,
): Promise<void> {
  const zip = new JSZip();
  const safeName = record.name.replace(/[^a-z0-9_-]+/gi, '_').replace(/^_|_$/g, '') || 'slitrig_project';

  // 1. Original uploaded binary
  zip.file(`model_original.${record.format}`, record.buffer);

  // 2. Rigged GLB (zero morph targets)
  const riggedGlb = await exportRiggedGLB(exportRoot);
  zip.file('model_rigged.glb', riggedGlb);

  // 3. Complete editable rig configuration JSON
  zip.file(
    'rig_config.json',
    JSON.stringify(
      {
        app: 'SlitRig',
        exportedAt: new Date().toISOString(),
        modelName: record.name,
        originalFileName: record.fileName,
        originalFormat: record.format,
        ...rig,
      },
      null,
      2,
    ),
  );

  // 4. Close-up verification contact sheet PNG if available
  if (verificationFrames && Object.keys(verificationFrames).length > 0) {
    const pngBlob = await renderVerificationSheetBlob(verificationFrames, record.name);
    zip.file('mouth_verification_closeup.png', pngBlob);
  }

  // 5. Concise plain-language readme
  zip.file(
    'README.txt',
    [
      `SlitRig Project Archive: ${record.name}`,
      `Exported: ${new Date().toISOString()}`,
      '',
      'Contents:',
      `- model_original.${record.format} : Unmodified source model uploaded to SlitRig`,
      '- model_rigged.glb : Exported 3D rig with ZERO face morph targets, discrete puppet mouth shapes',
      '  (PuppetMouthShape_closed, _small, _open, _wide, _O, _teeth), recessed pocket geometry,',
      '  and head/neck/jaw bones only.',
      '- rig_config.json : Saved MediaPipe face landmarks, editable lip slit curve, bone mapping,',
      '  mouth style configuration, and mocap calibration. Re-upload this ZIP into SlitRig to resume.',
      '- mouth_verification_closeup.png : Close-up contact sheet verifying all 6 mouth shapes.',
    ].join('\n'),
  );

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  downloadBlob(zipBlob, `${safeName}_slitrig_project.zip`);
}
