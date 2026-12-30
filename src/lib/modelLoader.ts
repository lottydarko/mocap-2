import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import JSZip from 'jszip';
import type { BoneMapping, ModelFormat, RigConfig } from '../types/rig';

export interface LoadedModelResult {
  root: THREE.Group;
  modelGroup: THREE.Group;
  meshes: THREE.Mesh[];
  bones: THREE.Bone[];
  boneNames: string[];
  detectedMorphCount: number;
  headBounds: THREE.Box3;
  fullBounds: THREE.Box3;
  isHeadOnly: boolean;
  restRotations: Map<string, THREE.Quaternion>;
  syntheticNodes: {
    neck: THREE.Bone;
    head: THREE.Bone;
    jaw: THREE.Bone;
  };
  importedRigConfig?: Partial<RigConfig>;
  dispose: () => void;
}

export function detectModelFormat(fileName: string): ModelFormat | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.glb')) return 'glb';
  if (lower.endsWith('.gltf')) return 'gltf';
  if (lower.endsWith('.fbx')) return 'fbx';
  if (lower.endsWith('.zip')) return 'zip';
  return null;
}

function lockAndZeroMorphTargets(root: THREE.Object3D): number {
  let totalMorphs = 0;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.morphTargetInfluences && mesh.morphTargetInfluences.length > 0) {
      totalMorphs += mesh.morphTargetInfluences.length;
      mesh.morphTargetInfluences.fill(0);
      // Strictly forbid morph updates by locking influences to 0 on property access
      const geom = mesh.geometry;
      if (geom && geom.morphAttributes) {
        if (geom.morphAttributes.position) delete geom.morphAttributes.position;
        if (geom.morphAttributes.normal) delete geom.morphAttributes.normal;
        if (geom.morphAttributes.color) delete geom.morphAttributes.color;
      }
      mesh.morphTargetInfluences = [];
      mesh.morphTargetDictionary = undefined;
    }
  });
  return totalMorphs;
}

function upgradeMaterials(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach((mat) => {
      if (!mat) return;
      if ('side' in mat && mat.side === THREE.FrontSide) {
        // Keep FrontSide by default so stencil pocket looks cleanly recessed
      }
      if ('envMapIntensity' in mat) {
        (mat as THREE.MeshStandardMaterial).envMapIntensity = 0.7;
      }
      if ('map' in mat && mat.map) {
        const tex = mat.map as THREE.Texture;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
      }
      mat.needsUpdate = true;
    });
  });
}

function collectBones(root: THREE.Object3D): THREE.Bone[] {
  const seen = new Set<string>();
  const bones: THREE.Bone[] = [];
  root.traverse((obj) => {
    if ((obj as THREE.Bone).isBone && !seen.has(obj.uuid)) {
      seen.add(obj.uuid);
      bones.push(obj as THREE.Bone);
    }
    const skinned = obj as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh && skinned.skeleton) {
      skinned.skeleton.bones.forEach((b) => {
        if (!seen.has(b.uuid)) {
          seen.add(b.uuid);
          bones.push(b);
        }
      });
    }
  });
  return bones;
}

function matchBoneName(bones: THREE.Bone[], patterns: RegExp[], exclude: RegExp[] = []): string | null {
  for (const pat of patterns) {
    const found = bones.find((b) => {
      const n = b.name || '';
      if (exclude.some((ex) => ex.test(n))) return false;
      return pat.test(n);
    });
    if (found) return found.name;
  }
  return null;
}

export function autoMapHeadNeckJaw(bones: THREE.Bone[]): BoneMapping {
  const head = matchBoneName(
    bones,
    [/^head$/i, /mixamorig.*head$/i, /[:_\-. ]head$/i, /\bhead\b/i, /cranium/i, /skull/i],
    [/top|end|tip|target|nub|bone_head/i],
  );
  const neck = matchBoneName(
    bones,
    [/^neck$/i, /mixamorig.*neck/i, /[:_\-. ]neck/i, /\bneck\b/i, /cervical/i],
    [/end|tip|nub/i],
  );
  const jaw = matchBoneName(
    bones,
    [/^jaw$/i, /mixamorig.*jaw/i, /[:_\-. ]jaw/i, /\bjaw\b/i, /mandible/i, /chin/i, /lower.?lip/i],
    [/end|tip|nub/i],
  );
  const armExclude = [/end|tip|nub|hand|wrist|finger|thumb|index|middle|ring|pinky|twist|roll|corrective|helper/i];
  const leftShoulder = matchBoneName(
    bones,
    [/left.*shoulder|left.*clavicle|shoulder[._ -]?l\b|clavicle[._ -]?l\b|l[._ -]?(shoulder|clavicle)/i],
    armExclude,
  );
  const rightShoulder = matchBoneName(
    bones,
    [/right.*shoulder|right.*clavicle|shoulder[._ -]?r\b|clavicle[._ -]?r\b|r[._ -]?(shoulder|clavicle)/i],
    armExclude,
  );
  const leftArm = matchBoneName(
    bones,
    [/left.*(upper.?arm|arm)|upper.?arm[._ -]?l\b|arm[._ -]?l\b|l[._ -]?(upper.?arm|arm)/i],
    [...armExclude, /fore|lower|elbow|shoulder|clavicle/i],
  );
  const rightArm = matchBoneName(
    bones,
    [/right.*(upper.?arm|arm)|upper.?arm[._ -]?r\b|arm[._ -]?r\b|r[._ -]?(upper.?arm|arm)/i],
    [...armExclude, /fore|lower|elbow|shoulder|clavicle/i],
  );
  const leftForeArm = matchBoneName(
    bones,
    [/left.*(fore.?arm|lower.?arm|elbow)|fore.?arm[._ -]?l\b|lower.?arm[._ -]?l\b|l[._ -]?(fore.?arm|lower.?arm)/i],
    armExclude,
  );
  const rightForeArm = matchBoneName(
    bones,
    [/right.*(fore.?arm|lower.?arm|elbow)|fore.?arm[._ -]?r\b|lower.?arm[._ -]?r\b|r[._ -]?(fore.?arm|lower.?arm)/i],
    armExclude,
  );

  return {
    head,
    neck,
    jaw,
    useSyntheticBones: !head && !neck && !jaw,
    leftShoulder,
    leftArm,
    leftForeArm,
    rightShoulder,
    rightArm,
    rightForeArm,
  };
}

/**
 * Always crops the head region from the top 25% of the model so T-pose/A-pose arms
 * or full-body aspect ratios never force face detection to frame the whole body.
 */
function estimateHeadBounds(
  fullBox: THREE.Box3,
  bones: THREE.Bone[],
  boneMap: BoneMapping,
  root: THREE.Object3D,
): { headBounds: THREE.Box3; isHeadOnly: boolean } {
  root.updateMatrixWorld(true);
  const size = fullBox.getSize(new THREE.Vector3());
  const center = fullBox.getCenter(new THREE.Vector3());

  // Always define the top 25% vertical head band
  const topSliceMinY = fullBox.max.y - size.y * 0.25;
  const topSliceMaxY = fullBox.max.y;

  // Measure actual horizontal/depth bounds strictly of vertices inside the top 25%
  const sliceBox = new THREE.Box3();
  const v = new THREE.Vector3();
  let sliceVertCount = 0;

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
    const pos = mesh.geometry.attributes.position;
    const stride = Math.max(1, Math.floor(pos.count / 1200));
    for (let i = 0; i < pos.count; i += stride) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      if (v.y >= topSliceMinY && v.y <= topSliceMaxY) {
        sliceBox.expandByPoint(v);
        sliceVertCount++;
      }
    }
  });

  // If the model has a mapped head bone near the top 35%, refine around its X/Z
  if (boneMap.head) {
    const headObj = bones.find((b) => b.name === boneMap.head);
    if (headObj) {
      const headWorld = new THREE.Vector3();
      headObj.getWorldPosition(headWorld);
      if (headWorld.y >= fullBox.max.y - size.y * 0.35) {
        const minY = Math.max(topSliceMinY, headWorld.y - size.y * 0.06);
        const maxY = topSliceMaxY;
        const headH = Math.max(maxY - minY, size.y * 0.14);
        const halfW = sliceVertCount > 12
          ? Math.min(Math.max(sliceBox.getSize(new THREE.Vector3()).x * 0.55, headH * 0.38), headH * 0.65)
          : Math.min(size.x * 0.24, headH * 0.5);
        const halfD = sliceVertCount > 12
          ? Math.min(Math.max(sliceBox.getSize(new THREE.Vector3()).z * 0.55, headH * 0.4), headH * 0.72)
          : Math.min(size.z * 0.55, headH * 0.58);

        return {
          headBounds: new THREE.Box3(
            new THREE.Vector3(headWorld.x - halfW, minY, headWorld.z - halfD),
            new THREE.Vector3(headWorld.x + halfW, maxY, headWorld.z + halfD),
          ),
          isHeadOnly: false,
        };
      }
    }
  }

  // Fallback directly to the top 25% vertex slice (excluding wide body arms/shoulders)
  const headH = topSliceMaxY - topSliceMinY;
  if (sliceVertCount > 12 && !sliceBox.isEmpty()) {
    const sCenter = sliceBox.getCenter(new THREE.Vector3());
    const sSize = sliceBox.getSize(new THREE.Vector3());
    const halfW = Math.min(Math.max(sSize.x * 0.52, headH * 0.38), headH * 0.68);
    return {
      headBounds: new THREE.Box3(
        new THREE.Vector3(sCenter.x - halfW, topSliceMinY, sliceBox.min.z),
        new THREE.Vector3(sCenter.x + halfW, topSliceMaxY, sliceBox.max.z),
      ),
      isHeadOnly: false,
    };
  }

  const halfW = Math.min(size.x * 0.22, headH * 0.52);
  return {
    headBounds: new THREE.Box3(
      new THREE.Vector3(center.x - halfW, topSliceMinY, fullBox.min.z),
      new THREE.Vector3(center.x + halfW, topSliceMaxY, fullBox.max.z),
    ),
    isHeadOnly: false,
  };
}

function normalizeAndAssemble(
  sourceScene: THREE.Object3D,
  importedRigConfig?: Partial<RigConfig>,
  extraUrlsToRevoke: string[] = [],
): LoadedModelResult {
  const detectedMorphCount = lockAndZeroMorphTargets(sourceScene);
  upgradeMaterials(sourceScene);

  // Wrap in pivot group for clean normalization
  const root = new THREE.Group();
  root.name = 'SlitRig_CharacterRoot';

  const modelGroup = new THREE.Group();
  modelGroup.name = 'SlitRig_UploadedModel';
  modelGroup.add(sourceScene);
  root.add(modelGroup);

  // Compute raw bounding box and stand Z-up flat models upright automatically
  root.updateMatrixWorld(true);
  let rawBox = new THREE.Box3().setFromObject(sourceScene);
  let rawSize = rawBox.getSize(new THREE.Vector3());
  if (rawSize.z > rawSize.y * 1.45 && rawSize.z > rawSize.x * 1.15) {
    sourceScene.rotation.x = -Math.PI / 2;
    root.updateMatrixWorld(true);
    rawBox = new THREE.Box3().setFromObject(sourceScene);
    rawSize = rawBox.getSize(new THREE.Vector3());
  }
  const rawCenter = rawBox.getCenter(new THREE.Vector3());

  const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z, 0.0001);
  const targetSize = 1.65;
  const scaleFactor = targetSize / maxDim;

  sourceScene.scale.multiplyScalar(scaleFactor);
  sourceScene.position.set(
    -rawCenter.x * scaleFactor,
    -rawBox.min.y * scaleFactor,
    -rawCenter.z * scaleFactor,
  );

  // Apply user saved orientation tweak if any
  if (importedRigConfig?.frontRotationYDeg) {
    modelGroup.rotation.y = THREE.MathUtils.degToRad(importedRigConfig.frontRotationYDeg);
  }

  root.updateMatrixWorld(true);
  const fullBounds = new THREE.Box3().setFromObject(modelGroup);
  const bones = collectBones(modelGroup);
  const autoMap = autoMapHeadNeckJaw(bones);
  const { headBounds, isHeadOnly } = estimateHeadBounds(fullBounds, bones, autoMap, modelGroup);

  // Collect all visible meshes for surface raycasting
  const meshes: THREE.Mesh[] = [];
  modelGroup.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.isMesh && m.geometry && m.geometry.attributes.position) {
      meshes.push(m);
    }
  });

  // Record rest quaternions for existing bones
  const restRotations = new Map<string, THREE.Quaternion>();
  bones.forEach((b) => {
    restRotations.set(b.name, b.quaternion.clone());
  });

  // Build synthetic 3-bone puppet hierarchy (Neck -> Head -> Jaw) strictly as clean pivots
  const headCenter = headBounds.getCenter(new THREE.Vector3());
  const headSize = headBounds.getSize(new THREE.Vector3());

  const neckBone = new THREE.Bone();
  neckBone.name = 'SlitRig_NeckBone';
  neckBone.position.set(headCenter.x, Math.max(fullBounds.min.y, headBounds.min.y - headSize.y * 0.05), headCenter.z);

  const headBone = new THREE.Bone();
  headBone.name = 'SlitRig_HeadBone';
  headBone.position.set(0, headCenter.y - neckBone.position.y, 0);

  const jawBone = new THREE.Bone();
  jawBone.name = 'SlitRig_JawBone';
  jawBone.position.set(0, -headSize.y * 0.12, headSize.z * 0.14);

  neckBone.add(headBone);
  headBone.add(jawBone);
  root.add(neckBone);

  restRotations.set(neckBone.name, neckBone.quaternion.clone());
  restRotations.set(headBone.name, headBone.quaternion.clone());
  restRotations.set(jawBone.name, jawBone.quaternion.clone());

  const dispose = () => {
    extraUrlsToRevoke.forEach((u) => URL.revokeObjectURL(u));
    root.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh) return;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((mat) => {
        if (!mat) return;
        for (const key of Object.keys(mat)) {
          const val = (mat as unknown as Record<string, unknown>)[key];
          if (val && typeof val === 'object' && 'isTexture' in val) {
            (val as THREE.Texture).dispose();
          }
        }
        mat.dispose();
      });
    });
  };

  return {
    root,
    modelGroup,
    meshes,
    bones,
    boneNames: bones.map((b) => b.name).filter(Boolean),
    detectedMorphCount,
    headBounds,
    fullBounds,
    isHeadOnly,
    restRotations,
    syntheticNodes: {
      neck: neckBone,
      head: headBone,
      jaw: jawBone,
    },
    importedRigConfig,
    dispose,
  };
}

function parseGLTFBuffer(buffer: ArrayBuffer, manager?: THREE.LoadingManager): Promise<THREE.Object3D> {
  return new Promise((resolve, reject) => {
    const loader = new GLTFLoader(manager);
    loader.parse(
      buffer,
      '',
      (gltf) => resolve(gltf.scene),
      (err) => reject(err instanceof Error ? err : new Error(String(err))),
    );
  });
}

function parseFBXBuffer(buffer: ArrayBuffer, manager?: THREE.LoadingManager): THREE.Object3D {
  const loader = new FBXLoader(manager);
  return loader.parse(buffer, '');
}

function normalizeZipPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

export async function loadModelFromBuffer(
  buffer: ArrayBuffer,
  format: ModelFormat,
  fileName: string,
): Promise<LoadedModelResult> {
  if (format === 'glb' || format === 'gltf') {
    const obj = await parseGLTFBuffer(buffer.slice(0));
    return normalizeAndAssemble(obj);
  }

  if (format === 'fbx') {
    const obj = parseFBXBuffer(buffer.slice(0));
    return normalizeAndAssemble(obj);
  }

  // ZIP archive: may contain GLB/GLTF/FBX + textures + optional rig_config.json
  const zip = await JSZip.loadAsync(buffer);
  const blobUrls = new Map<string, string>();
  const urlList: string[] = [];
  let mainEntryPath: string | null = null;
  let mainEntryExt: 'glb' | 'gltf' | 'fbx' | null = null;
  let importedRigConfig: Partial<RigConfig> | undefined;

  const entries = Object.values(zip.files).filter((f) => !f.dir && !f.name.startsWith('__MACOSX/'));

  // Prefer model_rigged.glb or model_original.* if reopening an exported project zip
  const candidates = entries.filter((f) => /\.(glb|gltf|fbx)$/i.test(f.name));
  const preferred =
    candidates.find((f) => /model_original\.(glb|gltf|fbx)$/i.test(f.name)) ??
    candidates.find((f) => /\.glb$/i.test(f.name)) ??
    candidates.find((f) => /\.gltf$/i.test(f.name)) ??
    candidates.find((f) => /\.fbx$/i.test(f.name)) ??
    null;

  if (!preferred) {
    throw new Error(`No .glb, .gltf, or .fbx model found inside "${fileName}".`);
  }

  mainEntryPath = preferred.name;
  const extMatch = preferred.name.toLowerCase().match(/\.(glb|gltf|fbx)$/);
  mainEntryExt = (extMatch?.[1] as 'glb' | 'gltf' | 'fbx') ?? 'glb';

  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (lower.endsWith('rig_config.json')) {
      try {
        const text = await entry.async('string');
        importedRigConfig = JSON.parse(text) as Partial<RigConfig>;
      } catch {
        // ignore invalid json sidecar
      }
      continue;
    }
    if (entry.name === mainEntryPath) continue;
    const blob = await entry.async('blob');
    const url = URL.createObjectURL(blob);
    urlList.push(url);
    const norm = normalizeZipPath(entry.name);
    blobUrls.set(norm, url);
    const baseName = norm.split('/').pop();
    if (baseName && !blobUrls.has(baseName)) {
      blobUrls.set(baseName, url);
    }
  }

  const manager = new THREE.LoadingManager();
  manager.setURLModifier((requestedUrl) => {
    if (requestedUrl.startsWith('blob:') || requestedUrl.startsWith('data:')) {
      return requestedUrl;
    }
    const clean = normalizeZipPath(decodeURIComponent(requestedUrl.split('?')[0]));
    if (blobUrls.has(clean)) return blobUrls.get(clean)!;
    const base = clean.split('/').pop() ?? clean;
    if (blobUrls.has(base)) return blobUrls.get(base)!;
    // Try suffix match
    for (const [k, v] of blobUrls.entries()) {
      if (k.endsWith('/' + base) || clean.endsWith(k)) return v;
    }
    return requestedUrl;
  });

  const mainBuffer = await preferred.async('arraybuffer');
  let sceneObj: THREE.Object3D;
  if (mainEntryExt === 'fbx') {
    sceneObj = parseFBXBuffer(mainBuffer, manager);
  } else {
    sceneObj = await parseGLTFBuffer(mainBuffer, manager);
  }

  return normalizeAndAssemble(sceneObj, importedRigConfig, urlList);
}
