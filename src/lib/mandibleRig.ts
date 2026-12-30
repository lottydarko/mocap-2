import * as THREE from 'three';
import type { Point3D } from '../types/rig';

export interface MandibleParams {
  anchor: Point3D;
  normal: Point3D;
  slitWidth: number;
  curve3D: Point3D[];
  headBounds: THREE.Box3;
  hingeOffsetY?: number;
  hingeBackZ?: number;
}

export interface MeshMandibleState {
  mesh: THREE.Mesh;
  affectedIndices: Uint32Array;
  weights: Float32Array;
  basePositions: Float32Array;
  baseNormals: Float32Array | null;
  pivotLocal: THREE.Vector3;
  axisLocal: THREE.Vector3;
  restoreAllPositions: Float32Array;
  restoreAllNormals: Float32Array | null;
}

export interface MandibleRig {
  isActive: boolean;
  totalAffectedVertices: number;
  pivotWorld: THREE.Vector3;
  setJawAngle: (angleRad: number) => void;
  dispose: () => void;
}

const _v = new THREE.Vector3();

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / Math.max(edge1 - edge0, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Checks if a named bone actually carries non-zero vertex weights in any SkinnedMesh.
 */
export function hasWeightedBone(meshes: THREE.Mesh[], boneName: string | null): boolean {
  if (!boneName) return false;
  for (const m of meshes) {
    const sm = m as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh || !sm.skeleton) continue;
    const boneIdx = sm.skeleton.bones.findIndex((b) => b.name === boneName);
    if (boneIdx < 0) continue;
    const skinIdx = sm.geometry.getAttribute('skinIndex');
    const skinWt = sm.geometry.getAttribute('skinWeight');
    if (!skinIdx || !skinWt) continue;
    let weightedCount = 0;
    const stride = Math.max(1, Math.floor(skinIdx.count / 6000));
    for (let i = 0; i < skinIdx.count; i += stride) {
      for (let k = 0; k < 4; k++) {
        if (skinIdx.getComponent(i, k) === boneIdx && skinWt.getComponent(i, k) > 0.05) {
          weightedCount++;
          if (weightedCount >= 6) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Computes a gentle TMJ (mandible hinge) pivot behind and slightly above the mouth crease.
 */
export function computeMandiblePivot(params: MandibleParams): {
  pivot: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  front: THREE.Vector3;
} {
  const headSize = params.headBounds.getSize(new THREE.Vector3());
  const front = new THREE.Vector3(params.normal.x, params.normal.y, params.normal.z);
  if (front.lengthSq() < 1e-6) front.set(0, 0, 1);
  front.y = THREE.MathUtils.clamp(front.y * 0.22, -0.16, 0.16);
  if (front.lengthSq() < 1e-6) front.set(0, 0, 1);
  front.normalize();

  const worldUp = new THREE.Vector3(0, 1, 0);
  if (Math.abs(front.dot(worldUp)) > 0.92) {
    worldUp.set(0, 0, -1);
  }
  const right = new THREE.Vector3().crossVectors(worldUp, front).normalize();
  const up = new THREE.Vector3().crossVectors(front, right).normalize();

  const slitW = Math.max(params.slitWidth, 0.03);
  const hingeUp = params.hingeOffsetY !== undefined ? params.hingeOffsetY : slitW * 0.22;
  const hingeBack =
    params.hingeBackZ !== undefined
      ? params.hingeBackZ
      : Math.max(slitW * 1.15, headSize.z * 0.38, 0.06);

  const pivot = new THREE.Vector3(params.anchor.x, params.anchor.y, params.anchor.z)
    .addScaledVector(up, hingeUp)
    .addScaledVector(front, -hingeBack);

  return { pivot, right, up, front };
}

function sampleCreaseY(crease2D: { x: number; y: number }[], lx: number): number {
  if (crease2D.length === 0) return 0;
  if (crease2D.length === 1 || lx <= crease2D[0].x) return crease2D[0].y;
  const last = crease2D.length - 1;
  if (lx >= crease2D[last].x) return crease2D[last].y;
  for (let i = 0; i < last; i++) {
    const a = crease2D[i];
    const b = crease2D[i + 1];
    if (lx >= a.x && lx <= b.x) {
      const t = (lx - a.x) / Math.max(b.x - a.x, 1e-6);
      return a.y + (b.y - a.y) * t;
    }
  }
  return crease2D[last].y;
}

/**
 * Tear-free, uncut chin-only mandible rig:
 * - NEVER splits triangles or duplicates vertices, keeping original mesh topology 100% watertight.
 * - Zero cheek tears, zero jagged beard spikes, zero upper-lip distortion.
 * - Smooth chin-only bell weights drop the chin slightly & naturally as the jaw opens while
 *   the recessed slit-and-pocket mouth cavity opens strictly along the traced lip crease line.
 */
function buildMeshMandibleState(
  mesh: THREE.Mesh,
  rootInvWorld: THREE.Matrix4,
  params: MandibleParams,
  basis: { pivot: THREE.Vector3; right: THREE.Vector3; up: THREE.Vector3; front: THREE.Vector3 },
): MeshMandibleState | null {
  const geo = mesh.geometry;
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!posAttr || posAttr.count < 3) return null;

  const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;

  const meshToRoot = new THREE.Matrix4().multiplyMatrices(rootInvWorld, mesh.matrixWorld);
  const rootToMesh = meshToRoot.clone().invert();
  const rootToMeshNormal = new THREE.Matrix3().getNormalMatrix(rootToMesh);

  const anchorLocal = new THREE.Vector3(params.anchor.x, params.anchor.y, params.anchor.z).applyMatrix4(rootToMesh);
  const pivotLocal = basis.pivot.clone().applyMatrix4(rootToMesh);
  const rightLocal = basis.right.clone().applyMatrix3(rootToMeshNormal).normalize();
  const upLocal = basis.up.clone().applyMatrix3(rootToMeshNormal).normalize();
  const frontLocal = basis.front.clone().applyMatrix3(rootToMeshNormal).normalize();

  const scaleSample = basis.right.clone().applyMatrix3(rootToMeshNormal).length();
  const s = Math.max(scaleSample, 1e-4);

  const headSizeRoot = params.headBounds.getSize(new THREE.Vector3());
  const slitWidthLocal = Math.max(params.slitWidth, 0.03) * s;
  const halfW = slitWidthLocal * 0.5;
  const headHeightLocal = Math.max(headSizeRoot.y * s, slitWidthLocal * 2.2);

  const toMouthFrame = (pLocal: THREE.Vector3, out: { lx: number; ly: number; lz: number }) => {
    const dx = pLocal.x - anchorLocal.x;
    const dy = pLocal.y - anchorLocal.y;
    const dz = pLocal.z - anchorLocal.z;
    out.lx = dx * rightLocal.x + dy * rightLocal.y + dz * rightLocal.z;
    out.ly = dx * upLocal.x + dy * upLocal.y + dz * upLocal.z;
    out.lz = dx * frontLocal.x + dy * frontLocal.y + dz * frontLocal.z;
  };

  let crease2D: { x: number; y: number }[] = [];
  const tmpM = { lx: 0, ly: 0, lz: 0 };
  if (params.curve3D && params.curve3D.length >= 2) {
    crease2D = params.curve3D.map((p) => {
      const pl = new THREE.Vector3(p.x, p.y, p.z).applyMatrix4(rootToMesh);
      toMouthFrame(pl, tmpM);
      return { x: tmpM.lx, y: tmpM.ly };
    });
    crease2D.sort((a, b) => a.x - b.x);
  } else {
    crease2D = [
      { x: -halfW, y: 0 },
      { x: halfW, y: 0 },
    ];
  }

  const xLeft = crease2D[0].x;
  const xRight = crease2D[crease2D.length - 1].x;
  const xMid = (xLeft + xRight) * 0.5;
  const effHalfW = Math.max((xRight - xLeft) * 0.5, halfW * 0.72);

  // Tight chin-only envelope — never reaches cheekbones, ears, or back of neck,
  // but drops the lower lip & chin unmistakably in both front and side profile views
  const chinHalfW = effHalfW * 1.28;
  const topRamp = Math.max(slitWidthLocal * 0.14, 0.006 * s);
  const chinPeak = Math.max(slitWidthLocal * 0.82, headHeightLocal * 0.21);
  const chinBottomFade = Math.max(slitWidthLocal * 1.85, headHeightLocal * 0.42);
  const zBackFade = -Math.max(slitWidthLocal * 1.15, headSizeRoot.z * 0.4 * s);
  const zFrontFull = -Math.max(slitWidthLocal * 0.12, 0.008 * s);

  const affectedList: number[] = [];
  const weightList: number[] = [];

  for (let i = 0; i < posAttr.count; i++) {
    _v.fromBufferAttribute(posAttr, i);
    toMouthFrame(_v, tmpM);

    const dx = tmpM.lx - xMid;
    const creaseY = sampleCreaseY(crease2D, tmpM.lx);
    const depthBelow = creaseY - tmpM.ly;

    // Strictly chin-only: zero movement at or above the lip crease line!
    if (depthBelow <= 0.0005 * s) continue;
    if (depthBelow >= chinBottomFade) continue;

    // Soft lateral bell strictly under the mouth & chin (never pulls cheeks sideways)
    const uLat = Math.abs(dx) / Math.max(chinHalfW, 1e-4);
    if (uLat >= 1) continue;
    const latWeight = Math.pow(1 - uLat * uLat, 1.45);

    // Smooth entry below crease so uncut skin stretches seamlessly with zero tears or steps,
    // peaking cleanly on the chin and fading softly into the neck
    const entryRamp = smoothstep(0, topRamp, depthBelow);
    const exitFade = 1 - smoothstep(chinPeak, chinBottomFade, depthBelow);
    const vertWeight = entryRamp * exitFade;
    if (vertWeight <= 0.004) continue;

    // Front chin only (keeps throat/back-of-head/shoulders completely anchored)
    const depthZWeight = smoothstep(zBackFade, zFrontFull, tmpM.lz);
    if (depthZWeight <= 0.004) continue;

    const w = THREE.MathUtils.clamp(latWeight * vertWeight * depthZWeight, 0, 1);
    if (w > 0.004) {
      affectedList.push(i);
      weightList.push(w);
    }
  }

  if (affectedList.length === 0) return null;

  const affectedIndices = new Uint32Array(affectedList);
  const weights = new Float32Array(weightList);
  const basePositions = new Float32Array(affectedList.length * 3);
  const baseNormals = normAttr ? new Float32Array(affectedList.length * 3) : null;

  for (let k = 0; k < affectedList.length; k++) {
    const vi = affectedIndices[k];
    basePositions[k * 3] = posAttr.getX(vi);
    basePositions[k * 3 + 1] = posAttr.getY(vi);
    basePositions[k * 3 + 2] = posAttr.getZ(vi);
    if (baseNormals && normAttr) {
      baseNormals[k * 3] = normAttr.getX(vi);
      baseNormals[k * 3 + 1] = normAttr.getY(vi);
      baseNormals[k * 3 + 2] = normAttr.getZ(vi);
    }
  }

  return {
    mesh,
    affectedIndices,
    weights,
    basePositions,
    baseNormals,
    pivotLocal,
    axisLocal: rightLocal,
    restoreAllPositions: (posAttr.array as Float32Array).slice(),
    restoreAllNormals: normAttr ? (normAttr.array as Float32Array).slice() : null,
  };
}

/**
 * Builds a tear-free, smooth chin-only mandible hinge across uploaded meshes.
 * Zero mesh cutting, zero cheek tears, original topology stays 100% intact.
 */
export function buildMandibleRig(
  root: THREE.Object3D,
  meshes: THREE.Mesh[],
  params: MandibleParams,
): MandibleRig {
  root.updateMatrixWorld(true);
  const rootInvWorld = root.matrixWorld.clone().invert();
  const basis = computeMandiblePivot(params);

  const states: MeshMandibleState[] = [];
  let totalAffectedVertices = 0;

  for (const m of meshes) {
    if (
      m.name.startsWith('SlitRig_') ||
      m.name.startsWith('SlitPortal_') ||
      m.name.startsWith('MouthPocket_') ||
      m.name.startsWith('UpperTeeth_') ||
      m.name.startsWith('LowerTeeth_')
    ) {
      continue;
    }
    const st = buildMeshMandibleState(m, rootInvWorld, params, basis);
    if (st) {
      states.push(st);
      totalAffectedVertices += st.affectedIndices.length;
    }
  }

  let lastAngle = Number.NaN;

  const setJawAngle = (angleRad: number) => {
    if (Math.abs(angleRad - lastAngle) < 0.0001) return;
    lastAngle = angleRad;

    for (const st of states) {
      const posAttr = st.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const normAttr = st.baseNormals
        ? (st.mesh.geometry.getAttribute('normal') as THREE.BufferAttribute)
        : null;
      const { affectedIndices, weights, basePositions, baseNormals, pivotLocal, axisLocal } = st;
      const px = pivotLocal.x;
      const py = pivotLocal.y;
      const pz = pivotLocal.z;
      const ax = axisLocal.x;
      const ay = axisLocal.y;
      const az = axisLocal.z;

      for (let k = 0; k < affectedIndices.length; k++) {
        const vi = affectedIndices[k];
        const theta = angleRad * weights[k];
        const bx = basePositions[k * 3];
        const by = basePositions[k * 3 + 1];
        const bz = basePositions[k * 3 + 2];

        if (Math.abs(theta) < 1e-6) {
          posAttr.setXYZ(vi, bx, by, bz);
          if (normAttr && baseNormals) {
            normAttr.setXYZ(vi, baseNormals[k * 3], baseNormals[k * 3 + 1], baseNormals[k * 3 + 2]);
          }
          continue;
        }

        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const oneMinusCos = 1 - cosT;

        const vx = bx - px;
        const vy = by - py;
        const vz = bz - pz;
        const dotAV = ax * vx + ay * vy + az * vz;
        const cx = ay * vz - az * vy;
        const cy = az * vx - ax * vz;
        const cz = ax * vy - ay * vx;

        posAttr.setXYZ(
          vi,
          px + vx * cosT + cx * sinT + ax * dotAV * oneMinusCos,
          py + vy * cosT + cy * sinT + ay * dotAV * oneMinusCos,
          pz + vz * cosT + cz * sinT + az * dotAV * oneMinusCos,
        );

        if (normAttr && baseNormals) {
          const nx = baseNormals[k * 3];
          const ny = baseNormals[k * 3 + 1];
          const nz = baseNormals[k * 3 + 2];
          const dotAN = ax * nx + ay * ny + az * nz;
          const ncx = ay * nz - az * ny;
          const ncy = az * nx - ax * nz;
          const ncz = ax * ny - ay * nx;
          normAttr.setXYZ(
            vi,
            nx * cosT + ncx * sinT + ax * dotAN * oneMinusCos,
            ny * cosT + ncy * sinT + ay * dotAN * oneMinusCos,
            nz * cosT + ncz * sinT + az * dotAN * oneMinusCos,
          );
        }
      }

      posAttr.needsUpdate = true;
      if (normAttr) normAttr.needsUpdate = true;
      st.mesh.geometry.computeBoundingSphere();
    }
  };

  const dispose = () => {
    for (const st of states) {
      const posAttr = st.mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (posAttr && posAttr.array.length === st.restoreAllPositions.length) {
        (posAttr.array as Float32Array).set(st.restoreAllPositions);
        posAttr.needsUpdate = true;
      }
      const normAttr = st.mesh.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
      if (normAttr && st.restoreAllNormals && normAttr.array.length === st.restoreAllNormals.length) {
        (normAttr.array as Float32Array).set(st.restoreAllNormals);
        normAttr.needsUpdate = true;
      }
      st.mesh.geometry.computeBoundingSphere();
    }
    states.length = 0;
  };

  return {
    isActive: states.length > 0 && totalAffectedVertices > 0,
    totalAffectedVertices,
    pivotWorld: basis.pivot.clone(),
    setJawAngle,
    dispose,
  };
}
