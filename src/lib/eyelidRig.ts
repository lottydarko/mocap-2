import * as THREE from 'three';
import type { Point3D } from '../types/rig';

export interface EyeRigParams {
  anchor: Point3D;
  normal: Point3D;
  width: number;
  curve3D: Point3D[];
}

export interface EyelidExpressionState {
  leftBlink: number;
  rightBlink: number;
  squint: number;
  eyeWide?: number;
  gazeX?: number;
  gazeY?: number;
  pupilDilation?: number;
}

export interface EyelidRig {
  root: THREE.Group;
  updateEyes: (
    left: EyeRigParams | null,
    right: EyeRigParams | null,
    eyelidColor: string,
    options?: {
      irisColor?: string;
      showPupilOverlay?: boolean;
    },
  ) => void;
  setBlinkSquint: (leftBlink: number, rightBlink: number, squint: number) => void;
  setEyeState: (state: EyelidExpressionState) => void;
  setGuidesVisible: (visible: boolean) => void;
  dispose: () => void;
}

interface BuiltEye {
  group: THREE.Group;
  upperLid: THREE.Mesh;
  lowerLid: THREE.Mesh;
  guideLine: THREE.Line;
  pupilGroup: THREE.Group | null;
  pupilMesh: THREE.Mesh | null;
  irisGroup: THREE.Group | null;
  eyeWidth: number;
  eyeHeight: number;
  closedDropY: number;
}

function disposeGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        mats.forEach((mat) => {
          if ('map' in mat && mat.map) (mat.map as THREE.Texture).dispose();
          if ('alphaMap' in mat && mat.alphaMap) (mat.alphaMap as THREE.Texture).dispose();
          mat.dispose();
        });
      }
    });
  }
}

/**
 * Procedural soft-feathered almond alpha mask so sclera & iris stay strictly inside the eye corners.
 */
function createAlmondAlphaTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, c.width, c.height);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(4, 32);
  ctx.quadraticCurveTo(64, -4, 124, 32);
  ctx.quadraticCurveTo(64, 68, 4, 32);
  ctx.closePath();
  ctx.fillStyle = '#fff';
  ctx.filter = 'blur(2.5px)';
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Subtle ambient-shaded sclera background with warm corner occlusion (never glaring flat white).
 */
function createScleraTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 32, 6, 64, 32, 66);
  grad.addColorStop(0, '#ebe6df');
  grad.addColorStop(0.55, '#dcd3c9');
  grad.addColorStop(1, '#98887f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, c.width, c.height);

  // Subtle upper-lid cast shadow along top edge for realistic eye socket recess
  const topShadow = ctx.createLinearGradient(0, 0, 0, 22);
  topShadow.addColorStop(0, 'rgba(28, 18, 14, 0.42)');
  topShadow.addColorStop(1, 'rgba(28, 18, 14, 0)');
  ctx.fillStyle = topShadow;
  ctx.fillRect(0, 0, c.width, 22);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Fibrous radial iris texture with dark limbal ring and warm inner halo.
 */
function createIrisTexture(irisHex: string): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const cx = size * 0.5;
  const cy = size * 0.5;
  const r = size * 0.46;

  ctx.clearRect(0, 0, size, size);
  const col = new THREE.Color(irisHex);
  const lightCol = col.clone().offsetHSL(0, 0.05, 0.14);
  const darkCol = col.clone().multiplyScalar(0.32);

  const grad = ctx.createRadialGradient(cx, cy, r * 0.18, cx, cy, r);
  grad.addColorStop(0, `#${lightCol.getHexString()}`);
  grad.addColorStop(0.55, `#${col.getHexString()}`);
  grad.addColorStop(0.84, `#${darkCol.getHexString()}`);
  grad.addColorStop(1, 'rgba(12, 8, 6, 0.96)');

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  // Subtle radial iris striations
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.92, 0, Math.PI * 2);
  ctx.clip();
  ctx.strokeStyle = `rgba(255, 240, 220, 0.14)`;
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r * 0.28, cy + Math.sin(a) * r * 0.28);
    ctx.lineTo(cx + Math.cos(a) * r * 0.88, cy + Math.sin(a) * r * 0.88);
    ctx.stroke();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds a single curved 3D eyelid shell wrapping cleanly along the traced eye contour.
 */
function buildLidMesh(
  curveLocal: THREE.Vector3[],
  height: number,
  isUpper: boolean,
  colorHex: string,
): THREE.Mesh {
  const segs = 20;
  const rows = 5;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const baseCol = new THREE.Color(colorHex);
  const lashCol = baseCol.clone().multiplyScalar(0.24);
  const tmpCol = new THREE.Color();

  const sampleCurve = (t: number): THREE.Vector3 => {
    const scaled = THREE.MathUtils.clamp(t, 0, 1) * (curveLocal.length - 1);
    const i0 = Math.min(curveLocal.length - 2, Math.floor(scaled));
    const frac = scaled - i0;
    return curveLocal[i0].clone().lerp(curveLocal[i0 + 1], frac);
  };

  for (let r = 0; r <= rows; r++) {
    const v = r / rows; // 0 = lid margin (lash edge), 1 = outer socket rim
    tmpCol.copy(lashCol).lerp(baseCol, Math.min(1, v * 2.8));

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const u = t * 2 - 1;
      const p = sampleCurve(t);
      const arch = Math.pow(Math.max(0, 1 - u * u), 0.58);
      const dy = (isUpper ? 1 : -1) * v * height * (0.35 + 0.65 * arch);
      // Slight forward bulge sitting cleanly over the moving iris/pupil layer
      const dz = 0.0038 + Math.sin(arch * Math.PI * 0.5) * 0.0036 - v * 0.0016;
      positions.push(p.x, p.y + dy, p.z + dz);
      colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
    }
  }

  for (let r = 0; r < rows; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * (segs + 1) + s;
      const b = a + segs + 1;
      const c = b + 1;
      const d = a + 1;
      if (isUpper) {
        indices.push(a, d, b, b, d, c);
      } else {
        indices.push(a, b, d, b, c, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.0,
    envMapIntensity: 0.35,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 3.5;
  mesh.visible = false;
  return mesh;
}

function buildSingleEye(
  params: EyeRigParams,
  colorHex: string,
  name: string,
  irisHex: string,
  showPupilOverlay: boolean,
): BuiltEye | null {
  if (!params.curve3D || params.curve3D.length < 2) return null;

  const anchor = new THREE.Vector3(params.anchor.x, params.anchor.y, params.anchor.z);
  const normal = new THREE.Vector3(params.normal.x, params.normal.y, params.normal.z);
  if (normal.lengthSq() < 1e-5) normal.set(0, 0, 1);
  // Keep eyes mostly upright so gaze shifts cleanly left/right/up/down
  normal.y = THREE.MathUtils.clamp(normal.y * 0.35, -0.24, 0.24);
  normal.normalize();

  const worldUp = new THREE.Vector3(0, 1, 0);
  if (Math.abs(normal.dot(worldUp)) > 0.92) worldUp.set(0, 0, -1);
  const right = new THREE.Vector3().crossVectors(worldUp, normal).normalize();
  const up = new THREE.Vector3().crossVectors(normal, right).normalize();
  const lookQuat = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(right, up, normal),
  );

  const group = new THREE.Group();
  group.name = name;
  group.position.copy(anchor);
  group.quaternion.copy(lookQuat);
  const invQuat = lookQuat.clone().invert();

  const localPts = params.curve3D.map((p) =>
    new THREE.Vector3(p.x, p.y, p.z).sub(anchor).applyQuaternion(invQuat),
  );
  if (localPts[0].x > localPts[localPts.length - 1].x) {
    localPts.reverse();
  }

  const spanW = Math.max(params.width, Math.abs(localPts[localPts.length - 1].x - localPts[0].x), 0.025);
  const eyeH = Math.max(spanW * 0.44, 0.011);

  // Subtle green guide line matching traced eye curve (editor-only, hidden when off / exported)
  const guidePts = localPts.map((p) => new THREE.Vector3(p.x, p.y, p.z + 0.0055));
  const guideLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(guidePts),
    new THREE.LineBasicMaterial({ color: 0x34d399, depthTest: false, transparent: true, opacity: 0.78 }),
  );
  guideLine.name = `SlitRig_TraceGuide_${name}`;
  guideLine.renderOrder = 21;
  group.add(guideLine);

  // Moving Sclera + Iris + Pupil + Specular Catchlight overlay (sits underneath eyelids!)
  let pupilGroup: THREE.Group | null = null;
  let pupilMesh: THREE.Mesh | null = null;
  let irisGroup: THREE.Group | null = null;

  if (showPupilOverlay) {
    pupilGroup = new THREE.Group();
    pupilGroup.name = `PupilGaze_${name}`;

    // Stencil mask strictly shaped to the soft almond eye aperture
    const maskTex = createAlmondAlphaTexture();
    const scleraTex = createScleraTexture();
    const lensGeom = new THREE.PlaneGeometry(spanW * 0.96, eyeH * 0.96, 8, 4);
    // Curve gently forward at center to hug eyeball socket
    const lPos = lensGeom.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < lPos.count; i++) {
      const nx = lPos.getX(i) / (spanW * 0.48);
      const ny = lPos.getY(i) / (eyeH * 0.48);
      lPos.setZ(i, Math.max(0, 1 - nx * nx * 0.65 - ny * ny * 0.4) * spanW * 0.08);
    }
    lensGeom.computeVertexNormals();

    const scleraMat = new THREE.MeshBasicMaterial({
      map: scleraTex,
      alphaMap: maskTex,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const scleraMesh = new THREE.Mesh(lensGeom, scleraMat);
    scleraMesh.position.z = 0.0022;
    scleraMesh.renderOrder = 2.6;
    pupilGroup.add(scleraMesh);

    // Iris + scaling Pupil + live Catchlight
    irisGroup = new THREE.Group();
    irisGroup.position.set(0, 0, 0.0031 + spanW * 0.055);

    const irisRadius = Math.min(eyeH * 0.44, spanW * 0.22);
    const irisTex = createIrisTexture(irisHex);
    const irisMesh = new THREE.Mesh(
      new THREE.CircleGeometry(irisRadius, 24),
      new THREE.MeshBasicMaterial({
        map: irisTex,
        transparent: true,
        opacity: 0.96,
        depthWrite: false,
      }),
    );
    irisMesh.renderOrder = 2.8;
    irisGroup.add(irisMesh);

    const pupilRadius = irisRadius * 0.44;
    pupilMesh = new THREE.Mesh(
      new THREE.CircleGeometry(pupilRadius, 20),
      new THREE.MeshBasicMaterial({
        color: '#070608',
        depthWrite: false,
      }),
    );
    pupilMesh.position.z = 0.0003;
    pupilMesh.renderOrder = 2.9;
    irisGroup.add(pupilMesh);

    // Crisp specular eye catchlight (gives immediate life & gaze readability!)
    const catchlight = new THREE.Mesh(
      new THREE.CircleGeometry(irisRadius * 0.2, 12),
      new THREE.MeshBasicMaterial({
        color: '#fffbf2',
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
      }),
    );
    catchlight.position.set(-irisRadius * 0.28, irisRadius * 0.28, 0.0005);
    catchlight.renderOrder = 3.0;
    irisGroup.add(catchlight);

    pupilGroup.add(irisGroup);
    group.add(pupilGroup);
  }

  const upperLid = buildLidMesh(localPts, eyeH * 0.98, true, colorHex);
  upperLid.name = `UpperEyelid_${name}`;
  const lowerLid = buildLidMesh(localPts, eyeH * 0.64, false, colorHex);
  lowerLid.name = `LowerEyelid_${name}`;

  upperLid.position.y = eyeH * 0.48;
  lowerLid.position.y = -eyeH * 0.34;

  group.add(upperLid);
  group.add(lowerLid);

  return {
    group,
    upperLid,
    lowerLid,
    guideLine,
    pupilGroup,
    pupilMesh,
    irisGroup,
    eyeWidth: spanW,
    eyeHeight: eyeH,
    closedDropY: eyeH * 0.48,
  };
}

/**
 * Zero-morph curved 3D eyelid blink, squint, eye-wide, gaze tracking, and dynamic pupil dilation rig.
 */
export function createEyelidRig(): EyelidRig {
  const root = new THREE.Group();
  root.name = 'SlitRig_EyelidRoot';

  let leftEye: BuiltEye | null = null;
  let rightEye: BuiltEye | null = null;
  let guidesVisible = true;
  let lastState: EyelidExpressionState = {
    leftBlink: 0,
    rightBlink: 0,
    squint: 0,
    eyeWide: 0,
    gazeX: 0,
    gazeY: 0,
    pupilDilation: 0.5,
  };

  function updateEyePose(
    eye: BuiltEye | null,
    blink: number,
    squint: number,
    eyeWide: number,
    gazeX: number,
    gazeY: number,
    pupilDilation: number,
  ) {
    if (!eye) return;
    const b = THREE.MathUtils.clamp(blink, 0, 1);
    const sq = THREE.MathUtils.clamp(squint, 0, 1);
    const wd = THREE.MathUtils.clamp(eyeWide, 0, 1);
    const gx = THREE.MathUtils.clamp(gazeX, -1, 1);
    const gy = THREE.MathUtils.clamp(gazeY, -1, 1);
    const dil = THREE.MathUtils.clamp(pupilDilation, 0, 1);

    const upperClose = THREE.MathUtils.clamp(b + sq * 0.35 - wd * 0.28, 0, 1);
    const lowerRaise = THREE.MathUtils.clamp(b * 0.28 + sq * 0.52 - wd * 0.14, 0, 1);

    eye.upperLid.visible = upperClose > 0.04;
    eye.lowerLid.visible = lowerRaise > 0.04;

    eye.upperLid.position.y = THREE.MathUtils.lerp(
      eye.eyeHeight * (0.48 + wd * 0.12),
      -eye.eyeHeight * 0.14,
      upperClose,
    );
    eye.upperLid.scale.set(1, THREE.MathUtils.lerp(0.55, 1.18, upperClose), 1);

    eye.lowerLid.position.y = THREE.MathUtils.lerp(
      -eye.eyeHeight * 0.34,
      eye.eyeHeight * 0.05,
      lowerRaise,
    );
    eye.lowerLid.scale.set(1, THREE.MathUtils.lerp(0.45, 1.05, lowerRaise), 1);

    if (eye.irisGroup) {
      // Shift iris cleanly inside the almond aperture boundaries
      const maxX = eye.eyeWidth * 0.18;
      const maxY = eye.eyeHeight * 0.18;
      eye.irisGroup.position.x = gx * maxX;
      eye.irisGroup.position.y = gy * maxY;
      // Hide iris gently when eye is fully squeezed shut
      eye.irisGroup.visible = upperClose < 0.88;
    }

    if (eye.pupilMesh) {
      // Microexpression pupil constriction (0.60x) -> neutral (1.0x) -> dilation (1.42x)
      const pScale = THREE.MathUtils.lerp(0.6, 1.42, dil);
      eye.pupilMesh.scale.set(pScale, pScale, 1);
    }
  }

  function applyAll() {
    updateEyePose(
      leftEye,
      lastState.leftBlink,
      lastState.squint,
      lastState.eyeWide ?? 0,
      lastState.gazeX ?? 0,
      lastState.gazeY ?? 0,
      lastState.pupilDilation ?? 0.5,
    );
    updateEyePose(
      rightEye,
      lastState.rightBlink,
      lastState.squint,
      lastState.eyeWide ?? 0,
      lastState.gazeX ?? 0,
      lastState.gazeY ?? 0,
      lastState.pupilDilation ?? 0.5,
    );
  }

  function updateEyes(
    left: EyeRigParams | null,
    right: EyeRigParams | null,
    eyelidColor: string,
    options?: {
      irisColor?: string;
      showPupilOverlay?: boolean;
    },
  ) {
    disposeGroup(root);
    const irisHex = options?.irisColor ?? '#4a3525';
    const showPupil = options?.showPupilOverlay ?? true;

    leftEye = left ? buildSingleEye(left, eyelidColor, 'LeftEye', irisHex, showPupil) : null;
    rightEye = right ? buildSingleEye(right, eyelidColor, 'RightEye', irisHex, showPupil) : null;
    if (leftEye) {
      leftEye.guideLine.visible = guidesVisible;
      root.add(leftEye.group);
    }
    if (rightEye) {
      rightEye.guideLine.visible = guidesVisible;
      root.add(rightEye.group);
    }
    applyAll();
  }

  function setBlinkSquint(leftBlink: number, rightBlink: number, squint: number) {
    lastState = {
      ...lastState,
      leftBlink,
      rightBlink,
      squint,
    };
    applyAll();
  }

  function setEyeState(state: EyelidExpressionState) {
    lastState = {
      leftBlink: state.leftBlink,
      rightBlink: state.rightBlink,
      squint: state.squint,
      eyeWide: state.eyeWide ?? 0,
      gazeX: state.gazeX ?? 0,
      gazeY: state.gazeY ?? 0,
      pupilDilation: state.pupilDilation ?? 0.5,
    };
    applyAll();
  }

  function setGuidesVisible(visible: boolean) {
    guidesVisible = visible;
    if (leftEye) leftEye.guideLine.visible = visible;
    if (rightEye) rightEye.guideLine.visible = visible;
  }

  function dispose() {
    disposeGroup(root);
    leftEye = null;
    rightEye = null;
  }

  return {
    root,
    updateEyes,
    setBlinkSquint,
    setEyeState,
    setGuidesVisible,
    dispose,
  };
}
