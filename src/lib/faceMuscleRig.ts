import * as THREE from 'three';
import type { Point3D } from '../types/rig';

export interface FaceMuscleParams {
  leftEyeAnchor?: Point3D | null;
  rightEyeAnchor?: Point3D | null;
  leftEyeWidth?: number;
  rightEyeWidth?: number;
  leftBrowAnchor?: Point3D | null;
  rightBrowAnchor?: Point3D | null;
  leftBrowWidth?: number;
  rightBrowWidth?: number;
  mouthAnchor?: Point3D | null;
  mouthWidth?: number;
  normal?: Point3D | null;
  headBounds: THREE.Box3;
}

export interface FaceMuscleState {
  leftBrowRaise: number; // -1..+1
  rightBrowRaise: number; // -1..+1
  browFurrow: number; // 0..1
  browArch: number; // -1..+1
  cheekRaise: number; // 0..1
  noseScrunch: number; // 0..1
}

export interface FaceMuscleRig {
  isActive: boolean;
  totalAffectedVertices: number;
  setExpressions: (state: FaceMuscleState) => void;
  setEnabled: (enabled: boolean) => void;
  dispose: () => void;
}

interface MeshMuscleData {
  mesh: THREE.Mesh;
  indices: Uint32Array;
  basePositions: Float32Array;
  restoreAllPositions: Float32Array;
  // Packed per-vertex muscle weights (0..1)
  wLeftBrow: Float32Array;
  wRightBrow: Float32Array;
  wLeftArch: Float32Array;
  wRightArch: Float32Array;
  wLeftInner: Float32Array;
  wRightInner: Float32Array;
  wLeftCheek: Float32Array;
  wRightCheek: Float32Array;
  wNose: Float32Array;
  // Local-space displacement axes & scale
  rightLocal: THREE.Vector3;
  upLocal: THREE.Vector3;
  frontLocal: THREE.Vector3;
  dispScale: number;
}

const _v = new THREE.Vector3();

function gauss(d: number, sigma: number): number {
  const t = d / Math.max(sigma, 1e-4);
  return Math.exp(-t * t * 0.5);
}

function buildBasis(normal?: Point3D | null): {
  right: THREE.Vector3;
  up: THREE.Vector3;
  front: THREE.Vector3;
} {
  const front = normal
    ? new THREE.Vector3(normal.x, normal.y, normal.z)
    : new THREE.Vector3(0, 0, 1);
  if (front.lengthSq() < 1e-6) front.set(0, 0, 1);
  front.y = THREE.MathUtils.clamp(front.y * 0.2, -0.15, 0.15);
  front.normalize();

  const worldUp = new THREE.Vector3(0, 1, 0);
  if (Math.abs(front.dot(worldUp)) > 0.92) worldUp.set(0, 0, -1);
  const right = new THREE.Vector3().crossVectors(worldUp, front).normalize();
  const up = new THREE.Vector3().crossVectors(front, right).normalize();
  return { right, up, front };
}

function buildMeshMuscleData(
  mesh: THREE.Mesh,
  rootInvWorld: THREE.Matrix4,
  params: FaceMuscleParams,
  basis: { right: THREE.Vector3; up: THREE.Vector3; front: THREE.Vector3 },
): MeshMuscleData | null {
  const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!posAttr || posAttr.count < 3) return null;

  const meshToRoot = new THREE.Matrix4().multiplyMatrices(rootInvWorld, mesh.matrixWorld);
  const rootToMesh = meshToRoot.clone().invert();
  const rootToMeshNormal = new THREE.Matrix3().getNormalMatrix(rootToMesh);

  const rightLocal = basis.right.clone().applyMatrix3(rootToMeshNormal).normalize();
  const upLocal = basis.up.clone().applyMatrix3(rootToMeshNormal).normalize();
  const frontLocal = basis.front.clone().applyMatrix3(rootToMeshNormal).normalize();
  const s = Math.max(basis.right.clone().applyMatrix3(rootToMeshNormal).length(), 1e-4);

  const hSize = params.headBounds.getSize(new THREE.Vector3());
  const hCenter = params.headBounds.getCenter(new THREE.Vector3());

  // Determine anatomical landmarks in mesh local space (with smart fallbacks from headBounds)
  const fallbackSpanX = Math.max(hSize.x * 0.28, 0.04);
  const eyeLeftRoot = params.leftEyeAnchor
    ? new THREE.Vector3(params.leftEyeAnchor.x, params.leftEyeAnchor.y, params.leftEyeAnchor.z)
    : new THREE.Vector3(hCenter.x - fallbackSpanX * 0.55, hCenter.y + hSize.y * 0.08, params.headBounds.max.z * 0.84);
  const eyeRightRoot = params.rightEyeAnchor
    ? new THREE.Vector3(params.rightEyeAnchor.x, params.rightEyeAnchor.y, params.rightEyeAnchor.z)
    : new THREE.Vector3(hCenter.x + fallbackSpanX * 0.55, hCenter.y + hSize.y * 0.08, params.headBounds.max.z * 0.84);

  // Make sure left is viewer-left (-X) and right is viewer-right (+X)
  const eL = eyeLeftRoot.x <= eyeRightRoot.x ? eyeLeftRoot : eyeRightRoot;
  const eR = eyeLeftRoot.x <= eyeRightRoot.x ? eyeRightRoot : eyeLeftRoot;
  const eyeMid = eL.clone().lerp(eR, 0.5);
  const eyeDist = Math.max(eL.distanceTo(eR), hSize.x * 0.22, 0.04);

  const browH = Math.max(eyeDist * 0.34, hSize.y * 0.085);
  const browLRoot = params.leftBrowAnchor
    ? new THREE.Vector3(params.leftBrowAnchor.x, params.leftBrowAnchor.y, params.leftBrowAnchor.z)
    : eL.clone().addScaledVector(basis.up, browH);
  const browRRoot = params.rightBrowAnchor
    ? new THREE.Vector3(params.rightBrowAnchor.x, params.rightBrowAnchor.y, params.rightBrowAnchor.z)
    : eR.clone().addScaledVector(basis.up, browH);

  const bL = browLRoot.x <= browRRoot.x ? browLRoot : browRRoot;
  const bR = browLRoot.x <= browRRoot.x ? browRRoot : browLRoot;
  const bW = Math.max(
    params.leftBrowWidth ?? params.leftEyeWidth ?? eyeDist * 0.52,
    eyeDist * 0.42,
  );
  const bInnerL = bL.clone().addScaledVector(basis.right, bW * 0.38);
  const bInnerR = bR.clone().addScaledVector(basis.right, -bW * 0.38);

  const mouthRoot = params.mouthAnchor
    ? new THREE.Vector3(params.mouthAnchor.x, params.mouthAnchor.y, params.mouthAnchor.z)
    : eyeMid.clone().addScaledVector(basis.up, -eyeDist * 0.92);
  const mouthFloorY = mouthRoot.clone().applyMatrix4(rootToMesh).dot(upLocal) + (params.mouthWidth ?? eyeDist * 0.65) * 0.14 * s;

  const cheekLRoot = eL.clone().addScaledVector(basis.up, -eyeDist * 0.36).addScaledVector(basis.right, -eyeDist * 0.08);
  const cheekRRoot = eR.clone().addScaledVector(basis.up, -eyeDist * 0.36).addScaledVector(basis.right, eyeDist * 0.08);
  const noseRoot = eyeMid.clone().lerp(mouthRoot, 0.48);

  // Convert centers to mesh local coordinates
  const toLocal = (p: THREE.Vector3) => p.clone().applyMatrix4(rootToMesh);
  const bLL = toLocal(bL);
  const bRL = toLocal(bR);
  const bInLL = toLocal(bInnerL);
  const bInRL = toLocal(bInnerR);
  const chLL = toLocal(cheekLRoot);
  const chRL = toLocal(cheekRRoot);
  const nL = toLocal(noseRoot);
  const midFaceZ = toLocal(eyeMid).dot(frontLocal);

  // Muscle falloff radii in mesh local space
  const browSigmaX = eyeDist * 0.46 * s;
  const browSigmaY = eyeDist * 0.24 * s;
  const innerSigma = eyeDist * 0.26 * s;
  const cheekSigmaX = eyeDist * 0.36 * s;
  const cheekSigmaY = eyeDist * 0.25 * s;
  const noseSigmaX = eyeDist * 0.24 * s;
  const noseSigmaY = eyeDist * 0.2 * s;
  const frontCutoff = -eyeDist * 0.55 * s;

  const idxList: number[] = [];
  const wbL: number[] = [];
  const wbR: number[] = [];
  const waL: number[] = [];
  const waR: number[] = [];
  const wiL: number[] = [];
  const wiR: number[] = [];
  const wcL: number[] = [];
  const wcR: number[] = [];
  const wn: number[] = [];

  const relDist = (vx: THREE.Vector3, center: THREE.Vector3) => {
    const dx = vx.x - center.x;
    const dy = vx.y - center.y;
    const dz = vx.z - center.z;
    return {
      rx: dx * rightLocal.x + dy * rightLocal.y + dz * rightLocal.z,
      ry: dx * upLocal.x + dy * upLocal.y + dz * upLocal.z,
      rz: dx * frontLocal.x + dy * frontLocal.y + dz * frontLocal.z,
    };
  };

  for (let i = 0; i < posAttr.count; i++) {
    _v.fromBufferAttribute(posAttr, i);

    // Strictly keep face muscle rig disjoint from mandibleRig (above mouth!)
    const vy = _v.dot(upLocal);
    if (vy < mouthFloorY) continue;

    // Front face only (never distort back of head or ears)
    const vz = _v.dot(frontLocal) - midFaceZ;
    if (vz < frontCutoff) continue;
    const frontMask = THREE.MathUtils.clamp((vz - frontCutoff) / (eyeDist * 0.48 * s), 0, 1);

    const dBL = relDist(_v, bLL);
    const dBR = relDist(_v, bRL);
    const dInL = relDist(_v, bInLL);
    const dInR = relDist(_v, bInRL);
    const dCL = relDist(_v, chLL);
    const dCR = relDist(_v, chRL);
    const dN = relDist(_v, nL);

    const wBL = gauss(dBL.rx, browSigmaX) * gauss(dBL.ry, browSigmaY) * frontMask;
    const wBR = gauss(dBR.rx, browSigmaX) * gauss(dBR.ry, browSigmaY) * frontMask;
    // Arch lobe peaks sharply in center of each brow, dips slightly at edges
    const wAL = gauss(dBL.rx, browSigmaX * 0.55) * gauss(dBL.ry, browSigmaY * 0.85) * frontMask;
    const wAR = gauss(dBR.rx, browSigmaX * 0.55) * gauss(dBR.ry, browSigmaY * 0.85) * frontMask;
    // Inner corrugator lobes
    const wIL = gauss(Math.hypot(dInL.rx, dInL.ry), innerSigma) * frontMask;
    const wIR = gauss(Math.hypot(dInR.rx, dInR.ry), innerSigma) * frontMask;
    // Cheek / Duchenne raise
    const wCL = gauss(dCL.rx, cheekSigmaX) * gauss(dCL.ry, cheekSigmaY) * frontMask;
    const wCR = gauss(dCR.rx, cheekSigmaX) * gauss(dCR.ry, cheekSigmaY) * frontMask;
    // Nose bridge / nostril levator scrunch
    const wNs = gauss(dN.rx, noseSigmaX) * gauss(dN.ry, noseSigmaY) * frontMask;

    const maxW = Math.max(wBL, wBR, wAL, wAR, wIL, wIR, wCL, wCR, wNs);
    if (maxW < 0.015) continue;

    idxList.push(i);
    wbL.push(wBL);
    wbR.push(wBR);
    waL.push(wAL);
    waR.push(wAR);
    wiL.push(wIL);
    wiR.push(wIR);
    wcL.push(wCL);
    wcR.push(wCR);
    wn.push(wNs);
  }

  if (idxList.length === 0) return null;

  const indices = new Uint32Array(idxList);
  const basePositions = new Float32Array(idxList.length * 3);
  for (let k = 0; k < idxList.length; k++) {
    const vi = indices[k];
    basePositions[k * 3] = posAttr.getX(vi);
    basePositions[k * 3 + 1] = posAttr.getY(vi);
    basePositions[k * 3 + 2] = posAttr.getZ(vi);
  }

  return {
    mesh,
    indices,
    basePositions,
    restoreAllPositions: (posAttr.array as Float32Array).slice(),
    wLeftBrow: new Float32Array(wbL),
    wRightBrow: new Float32Array(wbR),
    wLeftArch: new Float32Array(waL),
    wRightArch: new Float32Array(waR),
    wLeftInner: new Float32Array(wiL),
    wRightInner: new Float32Array(wiR),
    wLeftCheek: new Float32Array(wcL),
    wRightCheek: new Float32Array(wcR),
    wNose: new Float32Array(wn),
    rightLocal,
    upLocal,
    frontLocal,
    dispScale: eyeDist * s,
  };
}

/**
 * Tear-free, uncut upper-face muscle rig (zero morph targets, zero triangle cutting).
 * Supports independent asymmetric eyebrow raise/lower, brow arch, corrugator glabella furrow,
 * Duchenne cheek raise, and nose scrunch microexpressions.
 */
export function buildFaceMuscleRig(
  root: THREE.Object3D,
  meshes: THREE.Mesh[],
  params: FaceMuscleParams,
): FaceMuscleRig {
  root.updateMatrixWorld(true);
  const rootInvWorld = root.matrixWorld.clone().invert();
  const basis = buildBasis(params.normal);

  const items: MeshMuscleData[] = [];
  let totalAffectedVertices = 0;

  for (const m of meshes) {
    if (
      m.name.startsWith('SlitRig_') ||
      m.name.startsWith('SlitPortal_') ||
      m.name.startsWith('MouthPocket_') ||
      m.name.startsWith('UpperTeeth_') ||
      m.name.startsWith('LowerTeeth_') ||
      m.name.startsWith('UpperEyelid_') ||
      m.name.startsWith('LowerEyelid_') ||
      m.name.startsWith('PupilGaze_')
    ) {
      continue;
    }
    const data = buildMeshMuscleData(m, rootInvWorld, params, basis);
    if (data) {
      items.push(data);
      totalAffectedVertices += data.indices.length;
    }
  }

  let enabled = true;
  let lastKey = '';

  const applyState = (st: FaceMuscleState) => {
    const lB = enabled ? THREE.MathUtils.clamp(st.leftBrowRaise, -1, 1) : 0;
    const rB = enabled ? THREE.MathUtils.clamp(st.rightBrowRaise, -1, 1) : 0;
    const fur = enabled ? THREE.MathUtils.clamp(st.browFurrow, 0, 1) : 0;
    const arch = enabled ? THREE.MathUtils.clamp(st.browArch, -1, 1) : 0;
    const chk = enabled ? THREE.MathUtils.clamp(st.cheekRaise, 0, 1) : 0;
    const nos = enabled ? THREE.MathUtils.clamp(st.noseScrunch, 0, 1) : 0;

    const key = `${lB.toFixed(3)}|${rB.toFixed(3)}|${fur.toFixed(3)}|${arch.toFixed(3)}|${chk.toFixed(3)}|${nos.toFixed(3)}`;
    if (key === lastKey) return;
    lastKey = key;

    for (const d of items) {
      const posAttr = d.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const { rightLocal: r, upLocal: u, frontLocal: f, dispScale: ds } = d;

      const browAmp = ds * 0.145;
      const archAmp = ds * 0.085;
      const furrowInAmp = ds * 0.068;
      const furrowDnAmp = ds * 0.082;
      const cheekAmp = ds * 0.072;
      const noseAmp = ds * 0.056;

      for (let k = 0; k < d.indices.length; k++) {
        const vi = d.indices[k];
        const bx = d.basePositions[k * 3];
        const by = d.basePositions[k * 3 + 1];
        const bz = d.basePositions[k * 3 + 2];

        const wBL = d.wLeftBrow[k];
        const wBR = d.wRightBrow[k];
        const wAL = d.wLeftArch[k];
        const wAR = d.wRightArch[k];
        const wIL = d.wLeftInner[k];
        const wIR = d.wRightInner[k];
        const wCL = d.wLeftCheek[k];
        const wCR = d.wRightCheek[k];
        const wN = d.wNose[k];

        // Local right/up/front displacements
        const dxRight = (wIL - wIR) * fur * furrowInAmp;
        const dyUp =
          wBL * lB * browAmp +
          wBR * rB * browAmp +
          (wAL + wAR) * arch * archAmp -
          (wIL + wIR) * fur * furrowDnAmp +
          (wCL + wCR) * chk * cheekAmp +
          wN * nos * noseAmp;
        const dzFront =
          (wCL + wCR) * chk * cheekAmp * 0.38 -
          (wIL + wIR) * fur * furrowDnAmp * 0.3 +
          wN * nos * noseAmp * 0.25;

        posAttr.setXYZ(
          vi,
          bx + r.x * dxRight + u.x * dyUp + f.x * dzFront,
          by + r.y * dxRight + u.y * dyUp + f.y * dzFront,
          bz + r.z * dxRight + u.z * dyUp + f.z * dzFront,
        );
      }
      posAttr.needsUpdate = true;
      d.mesh.geometry.computeBoundingSphere();
    }
  };

  const setEnabled = (next: boolean) => {
    enabled = next;
    if (!next) {
      applyState({
        leftBrowRaise: 0,
        rightBrowRaise: 0,
        browFurrow: 0,
        browArch: 0,
        cheekRaise: 0,
        noseScrunch: 0,
      });
    }
  };

  const dispose = () => {
    for (const d of items) {
      const posAttr = d.mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (posAttr && posAttr.array.length === d.restoreAllPositions.length) {
        (posAttr.array as Float32Array).set(d.restoreAllPositions);
        posAttr.needsUpdate = true;
        d.mesh.geometry.computeBoundingSphere();
      }
    }
    items.length = 0;
  };

  return {
    isActive: items.length > 0 && totalAffectedVertices > 0,
    totalAffectedVertices,
    setExpressions: applyState,
    setEnabled,
    dispose,
  };
}
