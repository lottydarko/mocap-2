import * as THREE from 'three';

export interface ArmPoseState {
  leftArmRaise: number; // -1..+1
  leftArmForward: number; // -1..+1
  leftElbowBend: number; // 0..1
  rightArmRaise: number; // -1..+1
  rightArmForward: number; // -1..+1
  rightElbowBend: number; // 0..1
}

export interface ArmRig {
  isActive: boolean;
  setArmPose: (pose: ArmPoseState) => void;
  setEnabled: (enabled: boolean) => void;
  dispose: () => void;
}

interface MeshArmBuffer {
  mesh: THREE.Mesh;
  posAttr: THREE.BufferAttribute;
  restPos: Float32Array;
  // Compact list of affected vertices (zero cost on head, face, legs, or torso core!)
  indices: Int32Array;
  sideSign: Int8Array; // -1 = left side (-X), +1 = right side (+X)
  upperWeight: Float32Array; // 0..1 shoulder rotation influence
  foreWeight: Float32Array; // 0..1 elbow rotation influence
}

const _p = new THREE.Vector3();
const _v = new THREE.Vector3();
const _qUpperL = new THREE.Quaternion();
const _qUpperR = new THREE.Quaternion();
const _qForeL = new THREE.Quaternion();
const _qForeR = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / Math.max(edge1 - edge0, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Tear-free soft-weight 3D arm rig for unrigged baked meshes (zero bones required).
 * - Strictly excludes head, face, neck, torso core, and legs.
 * - Detects left/right shoulder and elbow pivots automatically from silhouette proportions.
 * - Supports independent upper-arm raise, forward swing, and forearm elbow flexion.
 */
export function buildSoftArmRig(
  root: THREE.Object3D,
  meshes: THREE.Mesh[],
  fullBounds: THREE.Box3,
  headBounds: THREE.Box3,
): ArmRig {
  const size = fullBounds.getSize(new THREE.Vector3());
  const center = fullBounds.getCenter(new THREE.Vector3());

  // Only engage for bodies tall enough to contain shoulders/arms (not isolated head busts)
  const fullH = Math.max(size.y, 0.2);
  const fullW = Math.max(size.x, 0.2);
  if (fullH < fullW * 0.45 && headBounds.getSize(new THREE.Vector3()).y > fullH * 0.72) {
    return {
      isActive: false,
      setArmPose: () => {},
      setEnabled: () => {},
      dispose: () => {},
    };
  }

  // Estimate anatomical shoulder / torso boundaries cleanly in root local space
  const shoulderY = fullBounds.max.y - fullH * 0.22;
  const armBandTop = fullBounds.max.y - fullH * 0.14; // strictly below chin/head
  const armBandBot = fullBounds.max.y - fullH * 0.62; // above knees
  const headHalfW = Math.max(headBounds.getSize(new THREE.Vector3()).x * 0.5, fullH * 0.085);
  const torsoHalfW = THREE.MathUtils.clamp(headHalfW * 1.15, fullW * 0.14, fullW * 0.26);

  const lShoulderPivot = new THREE.Vector3(center.x - torsoHalfW, shoulderY, center.z);
  const rShoulderPivot = new THREE.Vector3(center.x + torsoHalfW, shoulderY, center.z);

  // Measure actual arm reach outward on left/right so elbow pivot lands mid-arm
  let maxAbsX = torsoHalfW + fullH * 0.14;
  let minArmY = shoulderY - fullH * 0.18;
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const tmpW = new THREE.Vector3();

  for (const m of meshes) {
    const pos = m.geometry?.attributes?.position;
    if (!pos) continue;
    const matToRoot = new THREE.Matrix4().multiplyMatrices(invRoot, m.matrixWorld);
    const stride = Math.max(1, Math.floor(pos.count / 1200));
    for (let i = 0; i < pos.count; i += stride) {
      tmpW.fromBufferAttribute(pos, i).applyMatrix4(matToRoot);
      if (tmpW.y <= armBandTop && tmpW.y >= armBandBot && Math.abs(tmpW.x - center.x) > torsoHalfW) {
        maxAbsX = Math.max(maxAbsX, Math.abs(tmpW.x - center.x));
        minArmY = Math.min(minArmY, tmpW.y);
      }
    }
  }

  // If the model silhouette doesn't extend meaningfully outside the torso, no soft arms to deform
  if (maxAbsX < torsoHalfW + fullH * 0.06) {
    return {
      isActive: false,
      setArmPose: () => {},
      setEnabled: () => {},
      dispose: () => {},
    };
  }

  // Detect A-pose/T-pose vs arms-down pose for accurate elbow placement
  const armSpanX = maxAbsX - torsoHalfW;
  const armDropY = Math.max(0.05, shoulderY - minArmY);
  const isTPoseLike = armSpanX > armDropY * 0.85;

  const lElbowPivot = new THREE.Vector3(
    lShoulderPivot.x - (isTPoseLike ? armSpanX * 0.48 : armSpanX * 0.35),
    lShoulderPivot.y - (isTPoseLike ? armDropY * 0.25 : armDropY * 0.5),
    center.z,
  );
  const rElbowPivot = new THREE.Vector3(
    rShoulderPivot.x + (isTPoseLike ? armSpanX * 0.48 : armSpanX * 0.35),
    rShoulderPivot.y - (isTPoseLike ? armDropY * 0.25 : armDropY * 0.5),
    center.z,
  );

  const lAxis = new THREE.Vector3().subVectors(lElbowPivot, lShoulderPivot);
  const lLen = Math.max(lAxis.length(), 0.05);
  const rAxis = new THREE.Vector3().subVectors(rElbowPivot, rShoulderPivot);
  const rLen = Math.max(rAxis.length(), 0.05);

  const buffers: MeshArmBuffer[] = [];

  for (const mesh of meshes) {
    const pos = mesh.geometry?.attributes?.position as THREE.BufferAttribute | undefined;
    if (!pos) continue;
    const matToRoot = new THREE.Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld);
    const matFromRoot = matToRoot.clone().invert();
    const idxArr: number[] = [];
    const sideArr: number[] = [];
    const upArr: number[] = [];
    const foreArr: number[] = [];

    for (let i = 0; i < pos.count; i++) {
      _p.fromBufferAttribute(pos, i).applyMatrix4(matToRoot);
      if (_p.y > armBandTop || _p.y < armBandBot) continue;

      const dx = _p.x - center.x;
      const absDx = Math.abs(dx);
      if (absDx <= torsoHalfW * 0.86) continue;

      // Smooth fade at torso seam, top shoulder cap, and lower cuff so torso never tears
      const seamW = smoothstep(torsoHalfW * 0.86, torsoHalfW * 1.16, absDx);
      const topW = 1 - smoothstep(shoulderY + fullH * 0.02, armBandTop, _p.y);
      const botW = smoothstep(armBandBot, armBandBot + fullH * 0.06, _p.y);
      const upperW = seamW * topW * botW;
      if (upperW < 0.02) continue;

      const side = dx < 0 ? -1 : 1;
      // Compute forearm factor along shoulder->elbow vector
      const shoulder = side < 0 ? lShoulderPivot : rShoulderPivot;
      const axis = side < 0 ? lAxis : rAxis;
      const len = side < 0 ? lLen : rLen;
      const along = _v.subVectors(_p, shoulder).dot(axis) / (len * len);
      const foreW = upperW * smoothstep(0.75, 1.32, along);

      idxArr.push(i);
      sideArr.push(side);
      upArr.push(upperW);
      foreArr.push(foreW);
    }

    if (idxArr.length > 0) {
      // Cache exact root-space rest positions? Better: keep original local-space positions & transform cleanly
      const restPos = new Float32Array(pos.array.length);
      restPos.set(pos.array as Float32Array);
      // Pre-check that inverse exists
      if (Number.isFinite(matFromRoot.elements[0])) {
        buffers.push({
          mesh,
          posAttr: pos,
          restPos,
          indices: Int32Array.from(idxArr),
          sideSign: Int8Array.from(sideArr),
          upperWeight: Float32Array.from(upArr),
          foreWeight: Float32Array.from(foreArr),
        });
      }
    }
  }

  if (buffers.length === 0) {
    return {
      isActive: false,
      setArmPose: () => {},
      setEnabled: () => {},
      dispose: () => {},
    };
  }

  let enabled = true;
  let lastKey = '';

  const resetAll = () => {
    for (const b of buffers) {
      (b.posAttr.array as Float32Array).set(b.restPos);
      b.posAttr.needsUpdate = true;
      b.mesh.geometry.computeVertexNormals();
    }
  };

  const applyPose = (pose: ArmPoseState) => {
    if (!enabled) return;
    const key = [
      pose.leftArmRaise.toFixed(3),
      pose.leftArmForward.toFixed(3),
      pose.leftElbowBend.toFixed(3),
      pose.rightArmRaise.toFixed(3),
      pose.rightArmForward.toFixed(3),
      pose.rightElbowBend.toFixed(3),
    ].join(',');
    if (key === lastKey) return;
    lastKey = key;

    const zero =
      Math.abs(pose.leftArmRaise) < 0.005 &&
      Math.abs(pose.leftArmForward) < 0.005 &&
      Math.abs(pose.leftElbowBend) < 0.005 &&
      Math.abs(pose.rightArmRaise) < 0.005 &&
      Math.abs(pose.rightArmForward) < 0.005 &&
      Math.abs(pose.rightElbowBend) < 0.005;

    if (zero) {
      resetAll();
      return;
    }

    // Build clean anatomical Euler rotations relative to model rest pose
    _euler.set(-pose.leftArmForward * 0.95, 0, -pose.leftArmRaise * 1.05, 'XYZ');
    _qUpperL.setFromEuler(_euler);
    _euler.set(-pose.rightArmForward * 0.95, 0, pose.rightArmRaise * 1.05, 'XYZ');
    _qUpperR.setFromEuler(_euler);

    _euler.set(-pose.leftElbowBend * 1.35, 0, 0, 'XYZ');
    _qForeL.setFromEuler(_euler);
    _euler.set(-pose.rightElbowBend * 1.35, 0, 0, 'XYZ');
    _qForeR.setFromEuler(_euler);

    root.updateMatrixWorld(true);
    const invR = root.matrixWorld.clone().invert();
    const toRoot = new THREE.Matrix4();
    const fromRoot = new THREE.Matrix4();
    const targetPt = new THREE.Vector3();
    const restPt = new THREE.Vector3();

    for (const b of buffers) {
      toRoot.multiplyMatrices(invR, b.mesh.matrixWorld);
      fromRoot.copy(toRoot).invert();
      const arr = b.posAttr.array as Float32Array;
      const rest = b.restPos;

      for (let k = 0; k < b.indices.length; k++) {
        const vi = b.indices[k];
        const off = vi * 3;
        restPt.set(rest[off], rest[off + 1], rest[off + 2]).applyMatrix4(toRoot);
        targetPt.copy(restPt);

        const isLeft = b.sideSign[k] < 0;
        const elbow = isLeft ? lElbowPivot : rElbowPivot;
        const shoulder = isLeft ? lShoulderPivot : rShoulderPivot;
        const qFore = isLeft ? _qForeL : _qForeR;
        const qUpper = isLeft ? _qUpperL : _qUpperR;

        // Forearm bend around elbow pivot
        const fw = b.foreWeight[k];
        if (fw > 0.01) {
          _v.subVectors(targetPt, elbow).applyQuaternion(qFore).add(elbow);
          targetPt.lerp(_v, fw);
        }

        // Upper arm swing & raise around shoulder pivot
        const uw = b.upperWeight[k];
        if (uw > 0.01) {
          _v.subVectors(targetPt, shoulder).applyQuaternion(qUpper).add(shoulder);
          targetPt.lerp(_v, uw);
        }

        targetPt.applyMatrix4(fromRoot);
        arr[off] = targetPt.x;
        arr[off + 1] = targetPt.y;
        arr[off + 2] = targetPt.z;
      }

      b.posAttr.needsUpdate = true;
    }
  };

  return {
    isActive: true,
    setArmPose: applyPose,
    setEnabled: (flag: boolean) => {
      if (enabled === flag) return;
      enabled = flag;
      lastKey = '';
      if (!flag) resetAll();
    },
    dispose: () => {
      resetAll();
    },
  };
}
