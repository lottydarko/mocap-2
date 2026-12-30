import * as THREE from 'three';
import type { MouthStyleConfig, Point3D, PuppetMouthShape } from '../types/rig';

interface ShapeMetrics {
  openWidthMul: number;
  upperOpen: number; // fraction of slitWidth opened upward from crease line
  lowerOpen: number; // fraction of slitWidth dropped downward from crease line
  roundness: number; // 0 = sharp crease slit, 1 = rounded O
  upperTeethVisible: number; // 0..1
  lowerTeethVisible: number; // 0..1
  teethClench: boolean;
  jawContribution: number; // default normalized jaw bone angle
}

export const SHAPE_METRICS: Record<PuppetMouthShape, ShapeMetrics> = {
  closed: {
    openWidthMul: 1.0,
    upperOpen: 0.0,
    lowerOpen: 0.0,
    roundness: 0.0,
    upperTeethVisible: 0,
    lowerTeethVisible: 0,
    teethClench: false,
    jawContribution: 0,
  },
  small: {
    openWidthMul: 0.78,
    upperOpen: 0.026,
    lowerOpen: 0.135,
    roundness: 0.32,
    upperTeethVisible: 0.72,
    lowerTeethVisible: 0.25,
    teethClench: false,
    jawContribution: 0.32,
  },
  open: {
    openWidthMul: 0.86,
    upperOpen: 0.036,
    lowerOpen: 0.285,
    roundness: 0.3,
    upperTeethVisible: 0.96,
    lowerTeethVisible: 0.84,
    teethClench: false,
    jawContribution: 0.84,
  },
  wide: {
    openWidthMul: 0.92,
    upperOpen: 0.038,
    lowerOpen: 0.195,
    roundness: 0.1,
    upperTeethVisible: 1.0,
    lowerTeethVisible: 0.72,
    teethClench: false,
    jawContribution: 0.5,
  },
  O: {
    openWidthMul: 0.54,
    upperOpen: 0.048,
    lowerOpen: 0.215,
    roundness: 0.92,
    upperTeethVisible: 0.4,
    lowerTeethVisible: 0.22,
    teethClench: false,
    jawContribution: 0.55,
  },
  teeth: {
    openWidthMul: 0.86,
    upperOpen: 0.028,
    lowerOpen: 0.105,
    roundness: 0.08,
    upperTeethVisible: 1.0,
    lowerTeethVisible: 1.0,
    teethClench: true,
    jawContribution: 0.24,
  },
};

export interface PuppetMouthRig {
  root: THREE.Group;
  shapeGroups: Record<PuppetMouthShape, THREE.Group>;
  slitGuideLine: THREE.Line;
  cutawayHelper: THREE.Group;
  setActiveShape: (shape: PuppetMouthShape, jawOpenAmount?: number) => void;
  setCutawayVisible: (visible: boolean) => void;
  setSlitGuideVisible: (visible: boolean) => void;
  updateStyleAndGeometry: (
    anchor: Point3D,
    normal: Point3D,
    slitWidth: number,
    style: MouthStyleConfig,
    curve3D?: Point3D[],
    options?: {
      mandiblePivotWorld?: THREE.Vector3;
      sampleSurfaceZ?: (localX: number, localY: number) => number | null;
    },
  ) => void;
  dispose: () => void;
}

export function buildUprightMouthQuat(normal: Point3D): {
  quat: THREE.Quaternion;
  front: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
} {
  const front = new THREE.Vector3(normal.x, normal.y, normal.z);
  if (front.lengthSq() < 1e-6) front.set(0, 0, 1);
  // Damp & clamp vertical pitch so curved noses/mustaches never tilt the mouth rig awkwardly
  front.y = THREE.MathUtils.clamp(front.y * 0.22, -0.16, 0.16);
  if (front.lengthSq() < 1e-6) front.set(0, 0, 1);
  front.normalize();

  const worldUp = new THREE.Vector3(0, 1, 0);
  if (Math.abs(front.dot(worldUp)) > 0.92) worldUp.set(0, 0, -1);
  const right = new THREE.Vector3().crossVectors(worldUp, front).normalize();
  const up = new THREE.Vector3().crossVectors(front, right).normalize();
  const mat = new THREE.Matrix4().makeBasis(right, up, front);
  const quat = new THREE.Quaternion().setFromRotationMatrix(mat);
  return { quat, front, right, up };
}

interface LocalCreasePoint {
  x: number;
  y: number;
  z: number;
  u: number; // -1 (left corner) .. +1 (right corner)
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function sampleCreaseLine(
  crease: LocalCreasePoint[],
  uNorm: number,
  fallbackHalfW: number,
  curveBend: number,
): THREE.Vector3 {
  if (crease.length < 2) {
    const x = uNorm * fallbackHalfW;
    const y = curveBend * uNorm * uNorm * fallbackHalfW * 0.24;
    // Stronger natural muzzle circumference wrap for fallback curves
    const z = -(uNorm * uNorm) * fallbackHalfW * 0.34;
    return new THREE.Vector3(x, y, z);
  }
  const t = THREE.MathUtils.clamp((uNorm + 1) * 0.5, 0, 1);
  const scaled = t * (crease.length - 1);
  const i1 = Math.min(crease.length - 2, Math.floor(scaled));
  const frac = scaled - i1;
  const i0 = Math.max(0, i1 - 1);
  const i2 = Math.min(crease.length - 1, i1 + 1);
  const i3 = Math.min(crease.length - 1, i1 + 2);
  const bend = curveBend * uNorm * uNorm * fallbackHalfW * 0.22;
  return new THREE.Vector3(
    THREE.MathUtils.lerp(crease[i1].x, crease[i2].x, frac),
    catmullRom(crease[i0].y, crease[i1].y, crease[i2].y, crease[i3].y, frac) + bend,
    catmullRom(crease[i0].z, crease[i1].z, crease[i2].z, crease[i3].z, frac),
  );
}

/**
 * Compact, crisp aperture strictly hugging the traced lip opening crease curve.
 * Corners stay tightly pinned to the traced crease ends (profile = 0 at u = ±1).
 */
function buildCreaseApertureSplit(
  crease: LocalCreasePoint[],
  halfW: number,
  upperAmp: number,
  lowerAmp: number,
  widthMul: number,
  roundness: number,
  curveBend: number,
  segs = 28,
): { upper: THREE.Vector3[]; lower: THREE.Vector3[]; loop: THREE.Vector3[] } {
  const upper: THREE.Vector3[] = [];
  const lower: THREE.Vector3[] = [];

  for (let i = 0; i <= segs; i++) {
    const u = (i / segs) * 2 - 1;
    const sampleU = THREE.MathUtils.clamp(u * widthMul, -1, 1);
    const base = sampleCreaseLine(crease, sampleU, halfW, curveBend);
    // Keep narrow/wide shapes strictly tracing the real curved surface inside the commissures
    if (widthMul < 0.999) {
      base.x = THREE.MathUtils.lerp(base.x, u * halfW * widthMul, 0.35);
    }

    const exp = THREE.MathUtils.lerp(0.68, 0.44, roundness);
    const profile = Math.pow(Math.max(0, 1 - u * u), exp);

    upper.push(new THREE.Vector3(base.x, base.y + upperAmp * profile, base.z));
    lower.push(new THREE.Vector3(base.x, base.y - lowerAmp * profile, base.z));
  }

  const loop: THREE.Vector3[] = [];
  for (let i = 0; i <= segs; i++) loop.push(upper[i]);
  for (let i = segs - 1; i >= 1; i--) loop.push(lower[i]);
  return { upper, lower, loop };
}

/**
 * Builds a vertically subdivided 3D aperture surface conforming tightly over the face mesh's
 * real convex lip heightfield so protruding lower lips NEVER slice a skin bar across the mouth hole.
 */
function buildWrappedApertureGeometry(
  upper: THREE.Vector3[],
  lower: THREE.Vector3[],
  width: number,
  sampleSurfaceZ?: (localX: number, localY: number) => number | null,
  extraLift = 0,
): THREE.BufferGeometry {
  const segs = upper.length - 1;
  const vRows = 8;
  const positions: number[] = [];
  const indices: number[] = [];

  const baseLift = Math.max(0.0022, width * 0.024) + extraLift;
  const domePad = Math.max(0.0014, width * 0.012);

  for (let i = 0; i <= segs; i++) {
    const up = upper[i];
    const dn = lower[i];
    const u = (i / segs) * 2 - 1;
    const centerBell = Math.max(0, 1 - u * u);

    for (let r = 0; r <= vRows; r++) {
      const v = r / vRows;
      const x = THREE.MathUtils.lerp(up.x, dn.x, v);
      const y = THREE.MathUtils.lerp(up.y, dn.y, v);
      const baseZ = THREE.MathUtils.lerp(up.z, dn.z, v);
      const surfZ = sampleSurfaceZ ? sampleSurfaceZ(x, y) : null;
      // Follow the proudest surface point (protects against recessed crease vs protruding lip hump)
      const zFace = surfZ !== null ? Math.max(baseZ, surfZ) : baseZ;
      const vertBell = Math.sin(v * Math.PI);
      const z = zFace + baseLift + domePad * centerBell * (0.4 + 0.6 * vertBell);
      positions.push(x, y, z);
    }
  }

  const stride = vRows + 1;
  for (let i = 0; i < segs; i++) {
    for (let r = 0; r < vRows; r++) {
      const a = i * stride + r;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds a small, deeply recessed dark oral cavity pocket strictly behind the traced crease opening.
 * Vertex colors darken aggressively inward so studio environment lighting never washes the mouth grey.
 */
function buildRecessedPocketGeometry(
  loop: THREE.Vector3[],
  depth: number,
  cavityColorHex: string,
): THREE.BufferGeometry {
  const rings = 14;
  const segs = loop.length;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const center = new THREE.Vector3();
  loop.forEach((p) => center.add(p));
  center.divideScalar(Math.max(1, segs));

  const rimColor = new THREE.Color(cavityColorHex).multiplyScalar(0.86);
  const frontColor = new THREE.Color(cavityColorHex).multiplyScalar(0.45);
  const backColor = new THREE.Color('#020001');
  const tmpColor = new THREE.Color();

  for (let r = 0; r <= rings; r++) {
    const v = r / rings;
    // Soft anatomical inner lip-margin roll (v: 0..0.14) before opening slightly into dark cheeks
    const lipRollIn = v < 0.14 ? Math.sin((v / 0.14) * Math.PI * 0.5) * 0.04 : 0.04;
    const radialScale =
      v < 0.14
        ? 1 - lipRollIn * 0.28
        : v < 0.34
          ? 0.99 + ((v - 0.14) / 0.2) * 0.26
          : Math.max(0.04, (1 - (v - 0.34) / 0.66) * 1.25);
    const zOffset = -Math.pow(v, 0.72) * depth;

    if (v < 0.16) {
      tmpColor.copy(rimColor).lerp(frontColor, v / 0.16);
    } else {
      tmpColor.copy(frontColor).lerp(backColor, Math.pow((v - 0.16) / 0.84, 0.58));
    }

    for (let s = 0; s <= segs; s++) {
      const p = loop[s % segs];
      const dx = (p.x - center.x) * radialScale;
      const dy = (p.y - center.y) * radialScale;
      positions.push(center.x + dx, center.y + dy, p.z + zOffset);
      colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
    }
  }

  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * (segs + 1) + s;
      const b = a + segs + 1;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds a recessed 3D curved dental horseshoe arch (front enamel + chewing rim thickness + AO corner shading)
 * tucked deeply inside the dark mouth pocket — never a flat white ribbon!
 */
function build3DRecessedTeethArch(
  crease: LocalCreasePoint[],
  halfW: number,
  toothHeight: number,
  depth: number,
  isUpper: boolean,
  verticalOffset: number,
  widthMul: number,
  curveBend: number,
): THREE.BufferGeometry {
  const segs = 28;
  const thickness = Math.max(toothHeight * 0.44, 0.0028);
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  // Tuck teeth naturally inside the dark pocket with a balanced horseshoe arch so both rows read cleanly
  const frontRecess = Math.max(depth * 0.14, halfW * 0.075);
  const archBack = Math.max(depth * 0.34, halfW * 0.25);

  const pushVert = (x: number, y: number, z: number, u: number, v: number, shade: number) => {
    positions.push(x, y, z);
    uvs.push(u, v);
    colors.push(shade, shade * 0.97, shade * 0.92);
  };

  // Emit 3 longitudinal strips per column: root -> front tip -> inner chewing edge
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const u = (t * 2 - 1) * 0.84;
    const base = sampleCreaseLine(crease, THREE.MathUtils.clamp(u * widthMul, -1, 1), halfW, curveBend);
    const x = base.x * 0.96;
    const zFront = base.z - frontRecess - u * u * archBack;
    const zInner = zFront - thickness;

    // Gentle corner ambient occlusion: corners recede naturally into shadow while front teeth stay crisp
    const ao = THREE.MathUtils.lerp(1.0, 0.54, Math.pow(Math.abs(u), 1.75));
    const scallop = Math.pow(Math.abs(Math.sin(t * Math.PI * 8)), 0.35);
    const tipMod = toothHeight * (0.12 * (1 - scallop));

    const yRoot = base.y + (isUpper ? verticalOffset + toothHeight * 0.95 : verticalOffset - toothHeight * 0.95);
    const yTip = base.y + (isUpper ? verticalOffset - toothHeight * 0.05 + tipMod : verticalOffset + toothHeight * 0.05 - tipMod);

    // 0: root (softly shaded near gum/lip)
    pushVert(x, yRoot, zFront - thickness * 0.12, t, 0.05, ao * 0.72);
    // 1: front enamel edge (cleanly readable ivory inside dark pocket)
    pushVert(x, yTip, zFront, t, 0.88, ao * 0.98);
    // 2: inner chewing edge (recesses smoothly into mouth shadow)
    pushVert(x, yTip + (isUpper ? toothHeight * 0.08 : -toothHeight * 0.08), zInner, t, 1.0, ao * 0.48);
  }

  for (let i = 0; i < segs; i++) {
    const b0 = i * 3;
    const b1 = b0 + 3;
    if (isUpper) {
      indices.push(b0, b0 + 1, b1, b0 + 1, b1 + 1, b1);
      indices.push(b0 + 1, b0 + 2, b1 + 1, b0 + 2, b1 + 2, b1 + 1);
    } else {
      indices.push(b0, b1, b0 + 1, b0 + 1, b1, b1 + 1);
      indices.push(b0 + 1, b1 + 1, b0 + 2, b0 + 2, b1 + 1, b1 + 2);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function createTeethEnamelTexture(baseHex: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const col = new THREE.Color(baseHex);
  const r = Math.min(250, Math.round(col.r * 255));
  const g = Math.min(246, Math.round(col.g * 255));
  const b = Math.min(238, Math.round(col.b * 255));

  const grad = ctx.createLinearGradient(0, 0, 0, c.height);
  grad.addColorStop(0, `rgb(${Math.max(0, r - 38)},${Math.max(0, g - 42)},${Math.max(0, b - 46)})`);
  grad.addColorStop(0.22, `rgb(${Math.max(0, r - 10)},${Math.max(0, g - 12)},${Math.max(0, b - 14)})`);
  grad.addColorStop(0.86, `rgb(${r},${g},${b})`);
  grad.addColorStop(1, `rgb(${Math.max(0, r - 22)},${Math.max(0, g - 25)},${Math.max(0, b - 28)})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, c.width, c.height);

  // Clean recessed enamel grooves between individual teeth
  ctx.strokeStyle = 'rgba(30, 14, 12, 0.55)';
  ctx.lineWidth = 2.4;
  const teethCount = 8;
  for (let i = 1; i < teethCount; i++) {
    const x = (i / teethCount) * c.width;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, c.height);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTeethBumpTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#cfcfcf';
  ctx.fillRect(0, 0, c.width, c.height);

  // Curved crown highlight per tooth + recessed inter-dental groove
  const teethCount = 8;
  const cellW = c.width / teethCount;
  for (let i = 0; i < teethCount; i++) {
    const cx = (i + 0.5) * cellW;
    const g = ctx.createRadialGradient(cx, c.height * 0.5, 2, cx, c.height * 0.5, cellW * 0.6);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.75, '#c4c4c4');
    g.addColorStop(1, '#3c3c3c');
    ctx.fillStyle = g;
    ctx.fillRect(i * cellW, 0, cellW, c.height);
  }

  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 3.2;
  for (let i = 1; i < teethCount; i++) {
    const x = i * cellW;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, c.height);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  return tex;
}

/**
 * Zero-morph, zero-false-lips, zero-tongue stencil slit-and-pocket mouth rig.
 * - Unzips strictly along the traced lip crease curve with zero cheek bleed or pale grey glare.
 * - Paired with the tear-free chin-only mandible hinge that gently drops the chin underneath.
 * - 3D curved horseshoe teeth arches sit deeply recessed inside the dark pocket with corner AO shading.
 */
export function createPuppetMouthRig(): PuppetMouthRig {
  const root = new THREE.Group();
  root.name = 'SlitRig_PuppetMouthRoot';

  const shapeGroups: Record<PuppetMouthShape, THREE.Group> = {
    closed: new THREE.Group(),
    small: new THREE.Group(),
    open: new THREE.Group(),
    wide: new THREE.Group(),
    O: new THREE.Group(),
    teeth: new THREE.Group(),
  };

  (Object.keys(shapeGroups) as PuppetMouthShape[]).forEach((k) => {
    shapeGroups[k].name = `PuppetMouthShape_${k}`;
    root.add(shapeGroups[k]);
  });

  const guideGeom = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-0.06, 0, 0.005),
    new THREE.Vector3(0.06, 0, 0.005),
  ]);
  const guideMat = new THREE.LineBasicMaterial({
    color: 0xf59e0b,
    depthTest: false,
    transparent: true,
    opacity: 0.9,
  });
  const slitGuideLine = new THREE.Line(guideGeom, guideMat);
  slitGuideLine.name = 'SlitRig_TraceGuide';
  slitGuideLine.renderOrder = 20;
  slitGuideLine.visible = false;
  root.add(slitGuideLine);

  const cutawayHelper = new THREE.Group();
  cutawayHelper.name = 'SlitRig_CutawayHelper';
  cutawayHelper.visible = false;
  root.add(cutawayHelper);

  let currentShape: PuppetMouthShape = 'closed';
  let currentStyle: MouthStyleConfig | null = null;
  let activeStencilMeshes: THREE.Mesh[] = [];
  let activePocketMeshes: THREE.Object3D[] = [];
  let jawPivotGroups: Partial<Record<PuppetMouthShape, THREE.Group>> = {};

  function clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      child.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        if (m.material) {
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          mats.forEach((mat) => {
            if ('map' in mat && mat.map) {
              (mat.map as THREE.Texture).dispose();
            }
            mat.dispose();
          });
        }
      });
    }
  }

  function applyShapeVisibility(shape: PuppetMouthShape): void {
    currentShape = shape;
    (Object.keys(shapeGroups) as PuppetMouthShape[]).forEach((k) => {
      shapeGroups[k].visible = k === shape;
    });
  }

  function updateStyleAndGeometry(
    anchor: Point3D,
    normal: Point3D,
    baseSlitWidth: number,
    style: MouthStyleConfig,
    curve3D?: Point3D[],
    options?: {
      mandiblePivotWorld?: THREE.Vector3;
      sampleSurfaceZ?: (localX: number, localY: number) => number | null;
    },
  ): void {
    currentStyle = style;
    activeStencilMeshes = [];
    activePocketMeshes = [];
    jawPivotGroups = {};

    const anchorVec = new THREE.Vector3(anchor.x, anchor.y, anchor.z);
    const { quat: lookQuat, front: nVec } = buildUprightMouthQuat(normal);

    root.position.set(
      anchorVec.x + nVec.x * style.depthOffset,
      anchorVec.y + nVec.y * style.depthOffset,
      anchorVec.z + nVec.z * style.depthOffset,
    );
    root.quaternion.copy(lookQuat);
    const invQuat = lookQuat.clone().invert();

    const width = Math.max(0.025, baseSlitWidth * style.widthScale);
    const halfW = width * 0.5;
    // Allow generous circumference wrap on rounded muzzles/jaws (never flatten cheeks!)
    const maxNegZ = -Math.max(0.055, width * 0.55);
    const maxPosZ = Math.max(0.012, width * 0.14);

    const localCrease: LocalCreasePoint[] = [];
    if (curve3D && curve3D.length >= 2) {
      const n = curve3D.length;
      for (let i = 0; i < n; i++) {
        const pt = new THREE.Vector3(curve3D[i].x, curve3D[i].y, curve3D[i].z)
          .sub(anchorVec)
          .applyQuaternion(invQuat);
        localCrease.push({
          x: pt.x * style.widthScale,
          y: pt.y,
          z: THREE.MathUtils.clamp(pt.z, maxNegZ, maxPosZ),
          u: (i / (n - 1)) * 2 - 1,
        });
      }
      if (localCrease[0].x > localCrease[localCrease.length - 1].x) {
        localCrease.reverse();
        localCrease.forEach((p, idx) => {
          p.u = (idx / (localCrease.length - 1)) * 2 - 1;
        });
      }
      // Smooth 3-pass Y/Z filter to eliminate triangle-edge kinks and jagged curves
      for (let pass = 0; pass < 3; pass++) {
        const prevY = localCrease.map((p) => p.y);
        const prevZ = localCrease.map((p) => p.z);
        for (let i = 1; i < localCrease.length - 1; i++) {
          localCrease[i].y = prevY[i - 1] * 0.25 + prevY[i] * 0.5 + prevY[i + 1] * 0.25;
          localCrease[i].z = prevZ[i - 1] * 0.25 + prevZ[i] * 0.5 + prevZ[i + 1] * 0.25;
        }
      }
      // Ensure corners wrap naturally backward around the muzzle circumference
      const centerZ = localCrease[Math.floor(localCrease.length / 2)].z;
      localCrease.forEach((p) => {
        const arcZ = centerZ - p.u * p.u * halfW * 0.24;
        p.z = Math.min(p.z, arcZ + Math.max(0.002, width * 0.03));
      });
    }

    // Keep pocket compact and recessed — proportional to mouth width!
    const depth = THREE.MathUtils.clamp(style.pocketDepth, 0.022, Math.max(0.048, width * 0.52));

    let pivotLocalY = -style.jawPivotDrop;
    let pivotLocalZ = -depth * 1.15;
    if (options?.mandiblePivotWorld) {
      const pLocal = options.mandiblePivotWorld.clone().sub(root.position).applyQuaternion(invQuat);
      pivotLocalY = pLocal.y;
      pivotLocalZ = pLocal.z;
    }

    // Cutaway helper showing compact pocket bounds & hinge axis
    clearGroup(cutawayHelper);
    const cageGeom = new THREE.BoxGeometry(width * 0.96, width * 0.4, depth);
    const cageEdges = new THREE.EdgesGeometry(cageGeom);
    cageGeom.dispose();
    const cageLines = new THREE.LineSegments(
      cageEdges,
      new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.72 }),
    );
    cageLines.position.set(0, -width * 0.08, -depth * 0.5);
    cutawayHelper.add(cageLines);

    const hingeBar = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-width * 0.8, pivotLocalY, pivotLocalZ),
        new THREE.Vector3(width * 0.8, pivotLocalY, pivotLocalZ),
      ]),
      new THREE.LineBasicMaterial({ color: 0xf97316, depthTest: false }),
    );
    hingeBar.renderOrder = 24;
    cutawayHelper.add(hingeBar);

    const pivotDot = new THREE.Mesh(
      new THREE.SphereGeometry(Math.max(0.003, width * 0.04), 10, 10),
      new THREE.MeshBasicMaterial({ color: 0xf97316, depthTest: false }),
    );
    pivotDot.position.set(0, pivotLocalY, pivotLocalZ);
    pivotDot.renderOrder = 25;
    cutawayHelper.add(pivotDot);

    // Update amber editor guide line to wrap cleanly over the face surface along the crease
    const guidePts: THREE.Vector3[] = [];
    const guideSegs = 28;
    const guideLift = Math.max(0.0035, width * 0.032);
    for (let i = 0; i <= guideSegs; i++) {
      const u = (i / guideSegs) * 2 - 1;
      const gp = sampleCreaseLine(localCrease, u, halfW, style.curveBend);
      const surfZ = options?.sampleSurfaceZ ? options.sampleSurfaceZ(gp.x, gp.y) : null;
      gp.z = (surfZ !== null ? Math.max(gp.z, surfZ) : gp.z) + guideLift;
      guidePts.push(gp);
    }
    slitGuideLine.geometry.dispose();
    slitGuideLine.geometry = new THREE.BufferGeometry().setFromPoints(guidePts);

    const teethTex = createTeethEnamelTexture(style.teethColor);
    const teethBump = createTeethBumpTexture();

    (Object.keys(shapeGroups) as PuppetMouthShape[]).forEach((shapeKey) => {
      const group = shapeGroups[shapeKey];
      clearGroup(group);

      // CLOSED state: model's sculpted lips stay 100% untouched — zero overlaid geometry!
      if (shapeKey === 'closed') {
        return;
      }

      const m = SHAPE_METRICS[shapeKey];
      const upperAmp = Math.max(0.001, width * m.upperOpen * style.heightScale);
      const lowerAmp = Math.max(0.001, width * m.lowerOpen * style.heightScale);
      const { upper, lower, loop } = buildCreaseApertureSplit(
        localCrease,
        halfW,
        upperAmp,
        lowerAmp,
        m.openWidthMul,
        m.roundness,
        style.curveBend,
        40,
      );
      const apertureGeom = buildWrappedApertureGeometry(
        upper,
        lower,
        width,
        options?.sampleSurfaceZ,
        0,
      );

      // Always mask strictly inside the curved 3D surface-conforming lip opening via stencil cutout
      const useStencil = style.mode === 'slit-and-pocket' && style.useStencilCutout;

      if (useStencil) {
        const portalMat = new THREE.MeshBasicMaterial({
          colorWrite: false,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
          side: THREE.DoubleSide,
          stencilWrite: true,
          stencilRef: 1,
          stencilFunc: THREE.AlwaysStencilFunc,
          stencilZPass: THREE.ReplaceStencilOp,
          stencilFail: THREE.KeepStencilOp,
          stencilZFail: THREE.KeepStencilOp,
        });
        const portalMesh = new THREE.Mesh(apertureGeom, portalMat);
        portalMesh.name = `SlitPortal_${shapeKey}`;
        portalMesh.renderOrder = 2;
        group.add(portalMesh);
        activeStencilMeshes.push(portalMesh);

        // Reset depth behind stencil == 1 so the recessed pocket & 3D teeth render inside the face hole
        const depthResetMat = new THREE.MeshBasicMaterial({
          colorWrite: false,
          depthWrite: true,
          depthTest: true,
          depthFunc: THREE.AlwaysDepth,
          side: THREE.DoubleSide,
          stencilWrite: true,
          stencilRef: 1,
          stencilFunc: THREE.EqualStencilFunc,
          stencilFail: THREE.KeepStencilOp,
          stencilZFail: THREE.KeepStencilOp,
          stencilZPass: THREE.KeepStencilOp,
        });
        const depthResetMesh = new THREE.Mesh(apertureGeom.clone(), depthResetMat);
        depthResetMesh.name = `SlitPortal_DepthReset_${shapeKey}`;
        depthResetMesh.position.z = -depth * 1.45;
        depthResetMesh.scale.set(1.25, 1.25, 1);
        depthResetMesh.renderOrder = 2.5;
        group.add(depthResetMesh);
        activeStencilMeshes.push(depthResetMesh);
      }

      // Deep dark recessed oral pocket (envMapIntensity = 0 so studio lighting NEVER turns it grey!)
      const pocketMat =
        style.mode === 'slit-and-pocket' && style.showPocketInterior
          ? new THREE.MeshBasicMaterial({
              vertexColors: true,
              side: THREE.DoubleSide,
              stencilWrite: useStencil,
              stencilRef: 1,
              stencilFunc: useStencil ? THREE.EqualStencilFunc : THREE.AlwaysStencilFunc,
            })
          : new THREE.MeshBasicMaterial({
              color: new THREE.Color(style.cavityColor).multiplyScalar(0.55),
              side: THREE.DoubleSide,
              stencilWrite: useStencil,
              stencilRef: 1,
              stencilFunc: useStencil ? THREE.EqualStencilFunc : THREE.AlwaysStencilFunc,
            });

      const pocketGeom =
        style.mode === 'slit-and-pocket' && style.showPocketInterior
          ? buildRecessedPocketGeometry(loop, depth, style.cavityColor)
          : apertureGeom.clone();
      const pocketMesh = new THREE.Mesh(pocketGeom, pocketMat);
      pocketMesh.name = `MouthPocket_${shapeKey}`;
      pocketMesh.position.z = style.mode === 'slit-and-pocket' ? -0.0005 : 0.0008;
      pocketMesh.renderOrder = 3;
      group.add(pocketMesh);
      activePocketMeshes.push(pocketMesh);

      // Recessed 3D UPPER teeth horseshoe arch — framed cleanly beneath the upper lip edge inside dark pocket
      if (m.upperTeethVisible > 0) {
        const maxGap = upperAmp + lowerAmp;
        const toothH =
          Math.min(maxGap * 0.3, Math.max(width * 0.052, maxGap * 0.24)) *
          Math.max(0.55, m.upperTeethVisible);
        const teethEmissive = new THREE.Color(style.teethColor);
        const teethMat = new THREE.MeshStandardMaterial({
          map: teethTex.clone(),
          bumpMap: teethBump.clone(),
          bumpScale: Math.max(0.0012, width * 0.012),
          vertexColors: true,
          roughness: 0.34,
          metalness: 0.0,
          envMapIntensity: 0.45,
          emissive: teethEmissive,
          emissiveIntensity: 0.24,
          side: THREE.DoubleSide,
          stencilWrite: useStencil,
          stencilRef: 1,
          stencilFunc: useStencil ? THREE.EqualStencilFunc : THREE.AlwaysStencilFunc,
        });
        teethMat.map!.needsUpdate = true;
        teethMat.bumpMap!.needsUpdate = true;

        const upperTeeth = new THREE.Mesh(
          build3DRecessedTeethArch(
            localCrease,
            halfW,
            toothH,
            depth,
            true,
            m.teethClench ? 0.0008 : upperAmp * 0.25 - toothH * 0.45,
            m.openWidthMul,
            style.curveBend,
          ),
          teethMat,
        );
        upperTeeth.name = `UpperTeeth_${shapeKey}`;
        upperTeeth.renderOrder = 4;
        group.add(upperTeeth);
        activePocketMeshes.push(upperTeeth);
      }

      // Hinged lower teeth arch tucked cleanly inside the bottom pocket edge (NO tongue!)
      const jawPivot = new THREE.Group();
      jawPivot.name = `JawPocketPivot_${shapeKey}`;
      jawPivot.position.set(0, pivotLocalY, pivotLocalZ);
      group.add(jawPivot);
      jawPivotGroups[shapeKey] = jawPivot;

      if (m.lowerTeethVisible > 0) {
        const maxGap = upperAmp + lowerAmp;
        const toothH =
          Math.min(maxGap * 0.24, Math.max(width * 0.044, maxGap * 0.19)) *
          Math.max(0.55, m.lowerTeethVisible);
        const lowerTint = new THREE.Color(style.teethColor).lerp(new THREE.Color('#cfc6b4'), 0.25);
        const lowerMat = new THREE.MeshStandardMaterial({
          map: teethTex.clone(),
          bumpMap: teethBump.clone(),
          bumpScale: Math.max(0.001, width * 0.01),
          color: lowerTint,
          vertexColors: true,
          roughness: 0.36,
          metalness: 0.0,
          envMapIntensity: 0.4,
          emissive: lowerTint,
          emissiveIntensity: 0.2,
          side: THREE.DoubleSide,
          stencilWrite: useStencil,
          stencilRef: 1,
          stencilFunc: useStencil ? THREE.EqualStencilFunc : THREE.AlwaysStencilFunc,
        });
        lowerMat.map!.needsUpdate = true;
        lowerMat.bumpMap!.needsUpdate = true;

        const lowerTeeth = new THREE.Mesh(
          build3DRecessedTeethArch(
            localCrease,
            halfW * 0.88,
            toothH,
            depth,
            false,
            m.teethClench ? -0.0008 : -lowerAmp * 0.78,
            m.openWidthMul,
            style.curveBend,
          ),
          lowerMat,
        );
        lowerTeeth.position.set(0, -pivotLocalY, -pivotLocalZ);
        lowerTeeth.name = `LowerTeeth_${shapeKey}`;
        lowerTeeth.renderOrder = 4;
        jawPivot.add(lowerTeeth);
        activePocketMeshes.push(lowerTeeth);
      }
    });

    teethTex.dispose();
    teethBump.dispose();
    applyShapeVisibility(currentShape);
  }

  function setActiveShape(shape: PuppetMouthShape, jawOpenAmount?: number): void {
    applyShapeVisibility(shape);
    const active = shapeGroups[shape];
    if (!active || shape === 'closed' || !currentStyle) return;

    const baseContrib = SHAPE_METRICS[shape].jawContribution || 0.3;
    const jawVal = jawOpenAmount !== undefined ? jawOpenAmount : baseContrib;
    const openRatio = THREE.MathUtils.clamp(jawVal / Math.max(baseContrib, 0.16), 0.4, 1.15);

    // Subtle vertical scaling pinned to the lip crease line without squashing teeth away
    active.scale.set(1, openRatio, 1);

    const pivot = jawPivotGroups[shape];
    if (pivot) {
      const clampedDeg = Math.min(currentStyle.jawOpenAngleDeg ?? 14, 20);
      const maxRad = THREE.MathUtils.degToRad(clampedDeg);
      // Gentle downward hinge keeping lower teeth squarely inside the bottom lip rim
      pivot.rotation.x = jawVal * maxRad * 0.28;
    }
  }

  function setCutawayVisible(visible: boolean): void {
    cutawayHelper.visible = visible;
    activeStencilMeshes.forEach((m) => {
      m.visible = !visible;
    });
    activePocketMeshes.forEach((obj) => {
      const m = obj as THREE.Mesh;
      if (m.material && !Array.isArray(m.material)) {
        const mat = m.material as THREE.MeshStandardMaterial;
        mat.stencilWrite =
          !visible &&
          Boolean(currentStyle?.useStencilCutout && currentStyle?.mode === 'slit-and-pocket');
        mat.stencilFunc = mat.stencilWrite ? THREE.EqualStencilFunc : THREE.AlwaysStencilFunc;
        mat.transparent = visible;
        mat.opacity = visible ? 0.92 : 1;
        mat.needsUpdate = true;
      }
    });
  }

  function setSlitGuideVisible(visible: boolean): void {
    slitGuideLine.visible = visible;
  }

  function dispose(): void {
    (Object.keys(shapeGroups) as PuppetMouthShape[]).forEach((k) => clearGroup(shapeGroups[k]));
    clearGroup(cutawayHelper);
    slitGuideLine.geometry.dispose();
    (slitGuideLine.material as THREE.Material).dispose();
  }

  return {
    root,
    shapeGroups,
    slitGuideLine,
    cutawayHelper,
    setActiveShape,
    setCutawayVisible,
    setSlitGuideVisible,
    updateStyleAndGeometry,
    dispose,
  };
}
