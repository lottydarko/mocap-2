import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  buildUprightMouthQuat,
  createPuppetMouthRig,
  SHAPE_METRICS,
  type PuppetMouthRig,
} from '../lib/puppetMouth';
import { createEyelidRig, type EyelidRig } from '../lib/eyelidRig';
import { buildMandibleRig, hasWeightedBone, type MandibleRig } from '../lib/mandibleRig';
import { buildFaceMuscleRig, type FaceMuscleRig } from '../lib/faceMuscleRig';
import { buildSoftArmRig, type ArmRig } from '../lib/armRig';
import type { LoadedModelResult } from '../lib/modelLoader';
import type {
  BonePoseState,
  CameraPreset,
  FaceLandmarks2D,
  Point3D,
  PuppetMouthShape,
  RigConfig,
} from '../types/rig';
import { PUPPET_MOUTH_SHAPES } from '../types/rig';

export interface SnapshotResult {
  dataUrl: string;
  center: Point3D;
  width: number;
  height: number;
  camZ: number;
}

export interface ProjectionResult {
  anchor: Point3D;
  normal: Point3D;
  width: number;
  curve3D: Point3D[];
}

export interface FrontProfileShot {
  shape: 'closed' | 'open' | 'wide';
  front: string;
  profile: string;
}

export type TraceTarget3D = null | 'lip' | 'leftEye' | 'rightEye';

export interface ClosedOpenWideFrontProfile {
  closedFront: string;
  closedProfile: string;
  openFront: string;
  openProfile: string;
  wideFront: string;
  wideProfile: string;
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

export interface Viewport3DHandle {
  setCameraPreset: (preset: CameraPreset) => void;
  captureFrontSnapshot: (resolution?: number) => SnapshotResult | null;
  captureFrontAtYaw: (yawDeg: number, resolution?: number) => string | null;
  captureAngleViews: (resolution?: number) => { front: string; threeQuarter: string; profile: string } | null;
  captureThumbnail: () => string | null;
  projectLandmarksTo3D: (landmarks: FaceLandmarks2D, snapBounds?: RigConfig['snapshotBounds']) => ProjectionResult | null;
  projectEyeLandmarksTo3D: (
    landmarks: FaceLandmarks2D,
    snapBounds?: RigConfig['snapshotBounds'],
  ) => { left: ProjectionResult | null; right: ProjectionResult | null };
  projectBrowLandmarksTo3D: (
    landmarks: FaceLandmarks2D,
    snapBounds?: RigConfig['snapshotBounds'],
  ) => { left: ProjectionResult | null; right: ProjectionResult | null };
  captureAllMouthCloseUps: () => Partial<Record<PuppetMouthShape, string>>;
  captureFrontProfileVerification: () => FrontProfileShot[];
  captureClosedOpenWideRow: () => { closed: string; open: string; wide: string } | null;
  captureClosedOpenWideFrontProfileRow: () => ClosedOpenWideFrontProfile | null;
  captureMultiAngleOpenRow: () => MultiAngleOpenRow | null;
  getExportRoot: () => THREE.Object3D | null;
  setPose: (pose: BonePoseState) => void;
  resetView: () => void;
}

interface Viewport3DProps {
  loadedModel: LoadedModelResult | null;
  rig: RigConfig | null;
  showWireframe: boolean;
  showSkeleton: boolean;
  showCutaway: boolean;
  showSlitGuide: boolean;
  activePose: BonePoseState;
  traceTarget?: TraceTarget3D;
  onFreehandTrace3D?: (target: 'lip' | 'leftEye' | 'rightEye', result: ProjectionResult) => void;
  onWebGLContextLost?: () => void;
}

// Module-scope reusable math helpers (zero GC in render ticks)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export const Viewport3D = forwardRef<Viewport3DHandle, Viewport3DProps>(function Viewport3D(
  {
    loadedModel,
    rig,
    showWireframe,
    showSkeleton,
    showCutaway,
    showSlitGuide,
    activePose,
    traceTarget = null,
    onFreehandTrace3D,
    onWebGLContextLost,
  },
  ref,
) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const mouthRigRef = useRef<PuppetMouthRig | null>(null);
  const eyelidRigRef = useRef<EyelidRig | null>(null);
  const mandibleRigRef = useRef<MandibleRig | null>(null);
  const mandibleKeyRef = useRef<string>('');
  const faceMuscleRigRef = useRef<FaceMuscleRig | null>(null);
  const muscleKeyRef = useRef<string>('');
  const armRigRef = useRef<ArmRig | null>(null);
  const armKeyRef = useRef<string>('');
  const liveMarkerLineRef = useRef<THREE.Line | null>(null);
  const markerCursorRef = useRef<THREE.Mesh | null>(null);
  const skeletonHelperRef = useRef<THREE.SkeletonHelper | null>(null);
  const isSoftwareGlRef = useRef<boolean>(false);
  const loadedModelRef = useRef<LoadedModelResult | null>(null);
  const rigRef = useRef<RigConfig | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});
  const poseRef = useRef<BonePoseState>(activePose);
  const camGoalRef = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const cutawayRef = useRef(showCutaway);
  const traceTargetRef = useRef<TraceTarget3D>(traceTarget);
  const onFreehandTrace3DRef = useRef(onFreehandTrace3D);
  const traceStrokeRef = useRef<{ points: THREE.Vector3[]; normals: THREE.Vector3[] } | null>(null);

  loadedModelRef.current = loadedModel;
  rigRef.current = rig;
  poseRef.current = activePose;
  cutawayRef.current = showCutaway;
  traceTargetRef.current = traceTarget;
  onFreehandTrace3DRef.current = onFreehandTrace3D;

  // Apply head/neck/jaw bones ONLY + discrete puppet mouth shape swap
  const applyBoneAndMouthPose = (pose: BonePoseState) => {
    const lm = loadedModelRef.current;
    const currentRig = rigRef.current;
    const mouth = mouthRigRef.current;
    if (!lm || !currentRig) return;

    const { head: headName, neck: neckName, jaw: jawName, useSyntheticBones } = currentRig.boneMap;
    const neckSplit = currentRig.mocap.neckSplit ?? 0.35;
    const headFrac = 1 - neckSplit;
    // Cap mandible angle at 20 deg so jaw visibly drops & lips split cleanly without cheek tears
    const maxJawRad = THREE.MathUtils.degToRad(Math.min(currentRig.mouthStyle.jawOpenAngleDeg ?? 14, 20));

    const findBone = (name: string | null): THREE.Bone | null => {
      if (!name) return null;
      return lm.bones.find((b) => b.name === name) ?? null;
    };

    const headBone = useSyntheticBones ? lm.syntheticNodes.head : findBone(headName);
    const neckBone = useSyntheticBones ? lm.syntheticNodes.neck : findBone(neckName);
    const jawBone = useSyntheticBones ? lm.syntheticNodes.jaw : findBone(jawName);

    // If model has no real skeleton (synthetic mode), rotate the model group subtly around its head/neck pivot
    if (useSyntheticBones || (!headBone && !neckBone)) {
      _euler.set(pose.headPitch * 0.65, pose.headYaw * 0.72, pose.headRoll * 0.65, 'YXZ');
      lm.root.quaternion.setFromEuler(_euler);
    } else {
      lm.root.quaternion.identity();
      if (neckBone) {
        const rest = lm.restRotations.get(neckBone.name) ?? new THREE.Quaternion();
        _euler.set(pose.headPitch * neckSplit, pose.headYaw * neckSplit, pose.headRoll * neckSplit, 'YXZ');
        _q1.setFromEuler(_euler);
        neckBone.quaternion.copy(rest).multiply(_q1);
      }
      if (headBone) {
        const rest = lm.restRotations.get(headBone.name) ?? new THREE.Quaternion();
        _euler.set(pose.headPitch * headFrac, pose.headYaw * headFrac, pose.headRoll * headFrac, 'YXZ');
        _q2.setFromEuler(_euler);
        headBone.quaternion.copy(rest).multiply(_q2);
      }
    }

    const mandible = mandibleRigRef.current;
    const jawAngleRad = pose.jawOpen * maxJawRad;

    if (mandible && mandible.isActive) {
      mandible.setJawAngle(jawAngleRad);
      // Avoid double-rotating if a real bone was weighted
      if (jawBone) {
        const rest = lm.restRotations.get(jawBone.name);
        if (rest) jawBone.quaternion.copy(rest);
      }
    } else if (jawBone) {
      const rest = lm.restRotations.get(jawBone.name) ?? new THREE.Quaternion();
      _euler.set(jawAngleRad, 0, 0, 'XYZ');
      _q1.setFromEuler(_euler);
      jawBone.quaternion.copy(rest).multiply(_q1);
    }

    // Update puppet mouth shape swap cleanly (zero morph targets, zero tongue)
    if (mouth) {
      mouth.setActiveShape(pose.activeShape, pose.jawOpen);
    }

    // Update curved 3D eyelids, gaze, pupil dilation & eye-wide microexpression
    if (eyelidRigRef.current) {
      eyelidRigRef.current.setEyeState({
        leftBlink: pose.leftBlink ?? 0,
        rightBlink: pose.rightBlink ?? 0,
        squint: pose.squint ?? 0,
        eyeWide: pose.eyeWide ?? 0,
        gazeX: pose.gazeX ?? 0,
        gazeY: pose.gazeY ?? 0,
        pupilDilation: pose.pupilDilation ?? 0.5,
      });
    }

    // Update tear-free upper-face muscles (brows, furrow, arch, cheek raise, nose scrunch)
    if (faceMuscleRigRef.current && faceMuscleRigRef.current.isActive) {
      faceMuscleRigRef.current.setExpressions({
        leftBrowRaise: pose.leftBrowRaise ?? 0,
        rightBrowRaise: pose.rightBrowRaise ?? 0,
        browFurrow: pose.browFurrow ?? 0,
        browArch: pose.browArch ?? 0,
        cheekRaise: pose.cheekRaise ?? 0,
        noseScrunch: pose.noseScrunch ?? 0,
      });
    }

    // Update arms: drive real skeleton arm bones when present, else tear-free soft-mesh arm rig
    const enableArms = currentRig.enableArmRig !== false;
    if (enableArms) {
      const lArmBone = findBone(currentRig.boneMap.leftArm ?? null);
      const rArmBone = findBone(currentRig.boneMap.rightArm ?? null);
      const lForeBone = findBone(currentRig.boneMap.leftForeArm ?? null);
      const rForeBone = findBone(currentRig.boneMap.rightForeArm ?? null);
      const lRaise = pose.leftArmRaise ?? 0;
      const lFwd = pose.leftArmForward ?? 0;
      const lBend = pose.leftElbowBend ?? 0;
      const rRaise = pose.rightArmRaise ?? 0;
      const rFwd = pose.rightArmForward ?? 0;
      const rBend = pose.rightElbowBend ?? 0;

      if (lArmBone || rArmBone) {
        if (lArmBone) {
          const rest = lm.restRotations.get(lArmBone.name) ?? new THREE.Quaternion();
          _euler.set(-lFwd * 0.9, 0, -lRaise * 1.05, 'XYZ');
          _q1.setFromEuler(_euler);
          lArmBone.quaternion.copy(rest).multiply(_q1);
        }
        if (rArmBone) {
          const rest = lm.restRotations.get(rArmBone.name) ?? new THREE.Quaternion();
          _euler.set(-rFwd * 0.9, 0, rRaise * 1.05, 'XYZ');
          _q2.setFromEuler(_euler);
          rArmBone.quaternion.copy(rest).multiply(_q2);
        }
        if (lForeBone) {
          const rest = lm.restRotations.get(lForeBone.name) ?? new THREE.Quaternion();
          _euler.set(-lBend * 1.3, 0, 0, 'XYZ');
          _q1.setFromEuler(_euler);
          lForeBone.quaternion.copy(rest).multiply(_q1);
        }
        if (rForeBone) {
          const rest = lm.restRotations.get(rForeBone.name) ?? new THREE.Quaternion();
          _euler.set(-rBend * 1.3, 0, 0, 'XYZ');
          _q2.setFromEuler(_euler);
          rForeBone.quaternion.copy(rest).multiply(_q2);
        }
      } else if (armRigRef.current && armRigRef.current.isActive) {
        armRigRef.current.setArmPose({
          leftArmRaise: lRaise,
          leftArmForward: lFwd,
          leftElbowBend: lBend,
          rightArmRaise: rRaise,
          rightArmForward: rFwd,
          rightElbowBend: rBend,
        });
      }
    }
  };

  // Mount Three.js scene once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    isSoftwareGlRef.current = isSoftwareGl;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      stencil: true, // Required for real slit-and-pocket aperture cutout
      preserveDrawingBuffer: false,
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0f1217');
    scene.fog = new THREE.Fog('#0f1217', 6, 18);
    sceneRef.current = scene;

    // Procedural studio environment map (zero 404s)
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(
      34,
      (container.clientWidth || 800) / Math.max(container.clientHeight || 600, 1),
      0.01,
      40,
    );
    camera.position.set(0, 1.38, 2.25);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.minDistance = 0.06; // Macro close-up inspection for intricate lip grooves!
    controls.maxDistance = 8.0;
    controls.maxPolarAngle = Math.PI * 0.56;
    controls.target.set(0, 1.15, 0);
    controlsRef.current = controls;

    // Warm/cool 3-point studio lighting rig
    const hemi = new THREE.HemisphereLight('#dce7f7', '#262320', 0.95);
    scene.add(hemi);

    const key = new THREE.DirectionalLight('#fff3e0', 2.05);
    key.position.set(2.2, 3.2, 2.6);
    key.castShadow = !isSoftwareGl;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.02;
    key.shadow.camera.left = -2;
    key.shadow.camera.right = 2;
    key.shadow.camera.top = 2.5;
    key.shadow.camera.bottom = -0.5;
    scene.add(key);

    const fill = new THREE.DirectionalLight('#bfd5f5', 0.85);
    fill.position.set(-2.4, 1.6, 1.4);
    scene.add(fill);

    const rim = new THREE.DirectionalLight('#f8d5a8', 1.15);
    rim.position.set(-1.2, 2.2, -2.5);
    scene.add(rim);

    // Subtle studio floor + drafting grid (offset cleanly on Y to avoid z-fighting)
    const floorGeom = new THREE.CircleGeometry(7, 48);
    const floorMat = new THREE.MeshStandardMaterial({
      color: '#13161c',
      roughness: 0.92,
      metalness: 0.05,
    });
    const floor = new THREE.Mesh(floorGeom, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.002;
    floor.receiveShadow = true;
    scene.add(floor);

    const grid = new THREE.GridHelper(6, 24, '#333b4a', '#1d222c');
    grid.position.y = 0.001;
    scene.add(grid);

    // Soft radial contact shadow directly beneath model center
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = 128;
    shadowCanvas.height = 128;
    const sCtx = shadowCanvas.getContext('2d')!;
    const grad = sCtx.createRadialGradient(64, 64, 6, 64, 64, 62);
    grad.addColorStop(0, 'rgba(0,0,0,0.6)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, 128, 128);
    const shadowTex = new THREE.CanvasTexture(shadowCanvas);
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(1.15, 1.15),
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.55 }),
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.003;
    scene.add(shadowPlane);

    // Coalesced on-demand renderer with software WebGL fence sync
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let lastTime = performance.now();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (!gl || !gl.fenceSync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function requestRender() {
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame((now) => {
        const dt = Math.min((now - lastTime) / 1000, 0.05);
        lastTime = now;
        renderDirty = false;

        // Smooth camera preset transitions
        const goal = camGoalRef.current;
        if (goal) {
          const lambda = isSoftwareGl ? 24 : 9.5;
          camera.position.x = THREE.MathUtils.damp(camera.position.x, goal.pos.x, lambda, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, goal.pos.y, lambda, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, goal.pos.z, lambda, dt);
          controls.target.x = THREE.MathUtils.damp(controls.target.x, goal.target.x, lambda, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, goal.target.y, lambda, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, goal.target.z, lambda, dt);

          const dist =
            camera.position.distanceTo(goal.pos) + controls.target.distanceTo(goal.target);
          if (dist < 0.004) {
            camera.position.copy(goal.pos);
            controls.target.copy(goal.target);
            camGoalRef.current = null;
          } else {
            renderDirty = true;
          }
        }

        controls.update();
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    requestRenderRef.current = requestRender;

    controls.addEventListener('start', () => {
      // Cancel any scripted camera transition immediately when user orbits/zooms
      camGoalRef.current = null;
    });
    controls.addEventListener('change', requestRender);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      onWebGLContextLost?.();
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);

    const resizeObs = new ResizeObserver(() => {
      const w = container.clientWidth || 800;
      const h = Math.max(container.clientHeight || 600, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    resizeObs.observe(container);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }
    requestRender();

    return () => {
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObs.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      mandibleRigRef.current?.dispose();
      mandibleRigRef.current = null;
      faceMuscleRigRef.current?.dispose();
      faceMuscleRigRef.current = null;
      armRigRef.current?.dispose();
      armRigRef.current = null;
      eyelidRigRef.current?.dispose();
      eyelidRigRef.current = null;
      mouthRigRef.current?.dispose();
      if (liveMarkerLineRef.current) {
        liveMarkerLineRef.current.geometry.dispose();
        (liveMarkerLineRef.current.material as THREE.Material).dispose();
        liveMarkerLineRef.current = null;
      }
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  // Attach/swap loaded model and puppet mouth rig inside scene
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    // Remove previous model root & skeleton helper
    const existing = scene.getObjectByName('SlitRig_CharacterRoot');
    if (existing) scene.remove(existing);
    if (skeletonHelperRef.current) {
      scene.remove(skeletonHelperRef.current);
      skeletonHelperRef.current.dispose();
      skeletonHelperRef.current = null;
    }
    if (mandibleRigRef.current) {
      mandibleRigRef.current.dispose();
      mandibleRigRef.current = null;
      mandibleKeyRef.current = '';
    }
    if (faceMuscleRigRef.current) {
      faceMuscleRigRef.current.dispose();
      faceMuscleRigRef.current = null;
      muscleKeyRef.current = '';
    }
    if (armRigRef.current) {
      armRigRef.current.dispose();
      armRigRef.current = null;
      armKeyRef.current = '';
    }
    if (eyelidRigRef.current) {
      eyelidRigRef.current.root.parent?.remove(eyelidRigRef.current.root);
      eyelidRigRef.current.dispose();
      eyelidRigRef.current = null;
    }
    if (mouthRigRef.current) {
      mouthRigRef.current.root.parent?.remove(mouthRigRef.current.root);
      mouthRigRef.current.dispose();
      mouthRigRef.current = null;
    }

    if (!loadedModel) {
      requestRenderRef.current();
      return;
    }

    scene.add(loadedModel.root);

    // Build puppet mouth rig + eyelid rig
    const mouthRig = createPuppetMouthRig();
    mouthRigRef.current = mouthRig;
    loadedModel.root.add(mouthRig.root);

    const eyelidRig = createEyelidRig();
    eyelidRigRef.current = eyelidRig;
    loadedModel.root.add(eyelidRig.root);

    // Live 3D freehand surface marker preview line (created once per model)
    if (liveMarkerLineRef.current) {
      liveMarkerLineRef.current.parent?.remove(liveMarkerLineRef.current);
      liveMarkerLineRef.current.geometry.dispose();
      (liveMarkerLineRef.current.material as THREE.Material).dispose();
    }
    const markerLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xf59e0b, depthTest: false, linewidth: 2 }),
    );
    markerLine.name = 'SlitRig_LiveMarkerStroke';
    markerLine.renderOrder = 30;
    markerLine.visible = false;
    liveMarkerLineRef.current = markerLine;
    loadedModel.root.add(markerLine);

    // Live 3D surface marker nib cursor (shows exact surface contact point while tracing)
    if (markerCursorRef.current) {
      markerCursorRef.current.parent?.remove(markerCursorRef.current);
      markerCursorRef.current.geometry.dispose();
      (markerCursorRef.current.material as THREE.Material).dispose();
    }
    const nib = new THREE.Mesh(
      new THREE.SphereGeometry(0.0045, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false, transparent: true, opacity: 0.92 }),
    );
    nib.name = 'SlitRig_LiveMarkerStroke_Cursor';
    nib.renderOrder = 31;
    nib.visible = false;
    markerCursorRef.current = nib;
    loadedModel.root.add(nib);

    // Optional skeleton helper
    const helper = new THREE.SkeletonHelper(loadedModel.root);
    helper.visible = showSkeleton;
    skeletonHelperRef.current = helper;
    scene.add(helper);

    // Focus camera cleanly onto the loaded model
    const fullSize = loadedModel.fullBounds.getSize(new THREE.Vector3());
    const fullCenter = loadedModel.fullBounds.getCenter(new THREE.Vector3());
    const cam = cameraRef.current;
    const controls = controlsRef.current;
    if (cam && controls) {
      const dist = Math.max(fullSize.y * 1.45, fullSize.x * 1.9, 1.35);
      controls.target.copy(fullCenter);
      cam.position.set(fullCenter.x, fullCenter.y + fullSize.y * 0.08, loadedModel.fullBounds.max.z + dist * 0.85);
      camGoalRef.current = null;
    }

    requestRenderRef.current();
  }, [loadedModel]);

  // Sync orientation rotation, wireframe, skeleton, and mouth rig geometry whenever rig changes
  useEffect(() => {
    if (!loadedModel || !rig) return;

    loadedModel.modelGroup.rotation.y = THREE.MathUtils.degToRad(rig.frontRotationYDeg || 0);
    loadedModel.root.updateMatrixWorld(true);

    // Toggle wireframe overlay on uploaded meshes
    loadedModel.meshes.forEach((m) => {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((mat) => {
        if ('wireframe' in mat) {
          (mat as THREE.MeshStandardMaterial).wireframe = showWireframe;
        }
      });
    });

    if (skeletonHelperRef.current) {
      skeletonHelperRef.current.visible = showSkeleton;
    }

    const mouth = mouthRigRef.current;
    if (mouth) {
      const headSize = loadedModel.headBounds.getSize(new THREE.Vector3());
      const headCenter = loadedModel.headBounds.getCenter(new THREE.Vector3());

      const anchor: Point3D = rig.slitAnchor3D ?? {
        x: headCenter.x,
        y: headCenter.y - headSize.y * 0.16,
        z: loadedModel.headBounds.max.z * 0.88,
      };
      const normal: Point3D = rig.slitNormal3D ?? { x: 0, y: 0, z: 1 };
      const width = rig.slitWidth3D > 0.01 ? rig.slitWidth3D : Math.max(0.06, headSize.x * 0.34);

      const useAutoMandible = rig.mouthStyle.mandibleHingeEnabled !== false;
      const realJawWeighted =
        !rig.boneMap.useSyntheticBones && hasWeightedBone(loadedModel.meshes, rig.boneMap.jaw);
      const shouldBuildMandible = useAutoMandible && (!realJawWeighted || rig.boneMap.useSyntheticBones);

      const nextMandibleKey = JSON.stringify({
        modelUuid: loadedModel.root.uuid,
        rotY: rig.frontRotationYDeg || 0,
        anchor: [anchor.x.toFixed(4), anchor.y.toFixed(4), anchor.z.toFixed(4)],
        normal: [normal.x.toFixed(3), normal.y.toFixed(3), normal.z.toFixed(3)],
        width: width.toFixed(4),
        widthScale: rig.mouthStyle.widthScale.toFixed(2),
        curve: (rig.slitCurve3D || []).map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}`),
        shouldBuildMandible,
      });

      if (nextMandibleKey !== mandibleKeyRef.current) {
        mandibleKeyRef.current = nextMandibleKey;
        if (mandibleRigRef.current) {
          mandibleRigRef.current.dispose();
          mandibleRigRef.current = null;
        }
        if (shouldBuildMandible) {
          const prevQuat = loadedModel.root.quaternion.clone();
          loadedModel.root.quaternion.identity();
          loadedModel.root.updateMatrixWorld(true);
          mandibleRigRef.current = buildMandibleRig(loadedModel.root, loadedModel.meshes, {
            anchor,
            normal,
            slitWidth: width * rig.mouthStyle.widthScale,
            curve3D: rig.slitCurve3D || [],
            headBounds: loadedModel.headBounds,
          });
          loadedModel.root.quaternion.copy(prevQuat);
          loadedModel.root.updateMatrixWorld(true);
        }
      }

      const activeMandible = mandibleRigRef.current;

      // Sample a compact closed-face front-surface Z heightfield in upright mouth space
      // so the subdivided stencil portal wraps skin-tight over convex lips with zero flesh slicing!
      const buildSurfaceSampler = (): ((lx: number, ly: number) => number | null) | undefined => {
        if (loadedModel.meshes.length === 0) return undefined;
        const { front, right, up } = buildUprightMouthQuat(normal);
        const effW = Math.max(0.025, width * rig.mouthStyle.widthScale);
        const mouthOrigin = new THREE.Vector3(anchor.x, anchor.y, anchor.z).addScaledVector(
          front,
          rig.mouthStyle.depthOffset,
        );
        const xMin = -effW * 0.62;
        const xMax = effW * 0.62;
        const yMin = -effW * 0.44;
        const yMax = effW * 0.24;
        const cols = 21;
        const rows = 15;
        const grid = new Float32Array(cols * rows).fill(Number.NaN);

        const prevQuat = loadedModel.root.quaternion.clone();
        const prevMouthVis = mouth.root.visible;
        const prevEyeVis = eyelidRigRef.current?.root.visible ?? false;
        loadedModel.root.quaternion.identity();
        mouth.root.visible = false;
        if (eyelidRigRef.current) eyelidRigRef.current.root.visible = false;
        activeMandible?.setJawAngle(0);
        loadedModel.root.updateMatrixWorld(true);

        const rc = new THREE.Raycaster();
        const rayStartDist = Math.max(effW * 1.4, 0.22);
        const rayDir = front.clone().negate();
        const originPt = new THREE.Vector3();
        const deltaPt = new THREE.Vector3();

        for (let r = 0; r < rows; r++) {
          const ty = r / (rows - 1);
          const ly = THREE.MathUtils.lerp(yMin, yMax, ty);
          for (let c = 0; c < cols; c++) {
            const tx = c / (cols - 1);
            const lx = THREE.MathUtils.lerp(xMin, xMax, tx);
            originPt
              .copy(mouthOrigin)
              .addScaledVector(right, lx)
              .addScaledVector(up, ly)
              .addScaledVector(front, rayStartDist);
            rc.set(originPt, rayDir);
            const hits = rc.intersectObjects(loadedModel.meshes, false);
            if (hits.length > 0) {
              deltaPt.subVectors(hits[0].point, mouthOrigin);
              grid[r * cols + c] = deltaPt.dot(front);
            }
          }
        }

        mouth.root.visible = prevMouthVis;
        if (eyelidRigRef.current) eyelidRigRef.current.root.visible = prevEyeVis;
        loadedModel.root.quaternion.copy(prevQuat);
        loadedModel.root.updateMatrixWorld(true);

        return (lx: number, ly: number): number | null => {
          const fx = THREE.MathUtils.clamp(((lx - xMin) / Math.max(xMax - xMin, 1e-5)) * (cols - 1), 0, cols - 1);
          const fy = THREE.MathUtils.clamp(((ly - yMin) / Math.max(yMax - yMin, 1e-5)) * (rows - 1), 0, rows - 1);
          const c0 = Math.floor(fx);
          const r0 = Math.floor(fy);
          const c1 = Math.min(cols - 1, c0 + 1);
          const r1 = Math.min(rows - 1, r0 + 1);
          const tx = fx - c0;
          const ty = fy - r0;

          const samples: { v: number; w: number }[] = [
            { v: grid[r0 * cols + c0], w: (1 - tx) * (1 - ty) },
            { v: grid[r0 * cols + c1], w: tx * (1 - ty) },
            { v: grid[r1 * cols + c0], w: (1 - tx) * ty },
            { v: grid[r1 * cols + c1], w: tx * ty },
          ].filter((s) => Number.isFinite(s.v));

          if (samples.length === 0) return null;
          let sumV = 0;
          let sumW = 0;
          for (const s of samples) {
            sumV += s.v * s.w;
            sumW += s.w;
          }
          return sumW > 1e-5 ? sumV / sumW : null;
        };
      };

      const sampleSurfaceZ = buildSurfaceSampler();
      mouth.updateStyleAndGeometry(anchor, normal, width, rig.mouthStyle, rig.slitCurve3D, {
        mandiblePivotWorld: activeMandible?.pivotWorld,
        sampleSurfaceZ,
      });
      mouth.setSlitGuideVisible(showSlitGuide);
      mouth.setCutawayVisible(showCutaway);

      if (eyelidRigRef.current) {
        const leftParams =
          rig.leftEyeAnchor3D && rig.leftEyeCurve3D && rig.leftEyeCurve3D.length >= 2
            ? {
                anchor: rig.leftEyeAnchor3D,
                normal: rig.leftEyeNormal3D ?? { x: 0, y: 0, z: 1 },
                width: rig.leftEyeWidth3D ?? 0.045,
                curve3D: rig.leftEyeCurve3D,
              }
            : null;
        const rightParams =
          rig.rightEyeAnchor3D && rig.rightEyeCurve3D && rig.rightEyeCurve3D.length >= 2
            ? {
                anchor: rig.rightEyeAnchor3D,
                normal: rig.rightEyeNormal3D ?? { x: 0, y: 0, z: 1 },
                width: rig.rightEyeWidth3D ?? 0.045,
                curve3D: rig.rightEyeCurve3D,
              }
            : null;
        eyelidRigRef.current.updateEyes(
          leftParams,
          rightParams,
          rig.eyelidColor ?? rig.mouthStyle.collarColor ?? '#b98d74',
          {
            irisColor: rig.irisColor ?? '#4a3525',
            showPupilOverlay: rig.enablePupilOverlay !== false,
          },
        );
        eyelidRigRef.current.setGuidesVisible(showSlitGuide);
      }

      // Build tear-free upper-face muscle rig (eyebrows, glabella furrow, cheeks, nose scrunch)
      const useFaceMuscles = rig.enableFaceMuscles !== false;
      const nextMuscleKey = JSON.stringify({
        modelUuid: loadedModel.root.uuid,
        rotY: rig.frontRotationYDeg || 0,
        le: rig.leftEyeAnchor3D ? [rig.leftEyeAnchor3D.x.toFixed(3), rig.leftEyeAnchor3D.y.toFixed(3)] : null,
        re: rig.rightEyeAnchor3D ? [rig.rightEyeAnchor3D.x.toFixed(3), rig.rightEyeAnchor3D.y.toFixed(3)] : null,
        lb: rig.leftBrowAnchor3D ? [rig.leftBrowAnchor3D.x.toFixed(3), rig.leftBrowAnchor3D.y.toFixed(3)] : null,
        rb: rig.rightBrowAnchor3D ? [rig.rightBrowAnchor3D.x.toFixed(3), rig.rightBrowAnchor3D.y.toFixed(3)] : null,
        ma: [anchor.x.toFixed(3), anchor.y.toFixed(3)],
        useFaceMuscles,
      });

      if (nextMuscleKey !== muscleKeyRef.current) {
        muscleKeyRef.current = nextMuscleKey;
        if (faceMuscleRigRef.current) {
          faceMuscleRigRef.current.dispose();
          faceMuscleRigRef.current = null;
        }
        if (useFaceMuscles) {
          const prevQuat = loadedModel.root.quaternion.clone();
          loadedModel.root.quaternion.identity();
          loadedModel.root.updateMatrixWorld(true);
          // Temporarily zero mandible so rest face buffer is captured cleanly
          mandibleRigRef.current?.setJawAngle(0);
          faceMuscleRigRef.current = buildFaceMuscleRig(loadedModel.root, loadedModel.meshes, {
            leftEyeAnchor: rig.leftEyeAnchor3D,
            rightEyeAnchor: rig.rightEyeAnchor3D,
            leftEyeWidth: rig.leftEyeWidth3D,
            rightEyeWidth: rig.rightEyeWidth3D,
            leftBrowAnchor: rig.leftBrowAnchor3D,
            rightBrowAnchor: rig.rightBrowAnchor3D,
            leftBrowWidth: rig.leftBrowWidth3D,
            rightBrowWidth: rig.rightBrowWidth3D,
            mouthAnchor: anchor,
            mouthWidth: width * rig.mouthStyle.widthScale,
            normal,
            headBounds: loadedModel.headBounds,
          });
          loadedModel.root.quaternion.copy(prevQuat);
          loadedModel.root.updateMatrixWorld(true);
        }
      } else if (faceMuscleRigRef.current) {
        faceMuscleRigRef.current.setEnabled(useFaceMuscles);
      }

      // Build tear-free soft-mesh arm rig when no real weighted arm bones exist
      const enableArms = rig.enableArmRig !== false;
      const hasRealArmBones = Boolean(
        hasWeightedBone(loadedModel.meshes, rig.boneMap.leftArm ?? null) ||
        hasWeightedBone(loadedModel.meshes, rig.boneMap.rightArm ?? null),
      );
      const shouldBuildSoftArms = enableArms && !hasRealArmBones;
      const nextArmKey = `${loadedModel.root.uuid}|${rig.frontRotationYDeg || 0}|${shouldBuildSoftArms}`;
      if (nextArmKey !== armKeyRef.current) {
        armKeyRef.current = nextArmKey;
        if (armRigRef.current) {
          armRigRef.current.dispose();
          armRigRef.current = null;
        }
        if (shouldBuildSoftArms) {
          const prevQuat = loadedModel.root.quaternion.clone();
          loadedModel.root.quaternion.identity();
          loadedModel.root.updateMatrixWorld(true);
          mandibleRigRef.current?.setJawAngle(0);
          faceMuscleRigRef.current?.setEnabled(false);
          armRigRef.current = buildSoftArmRig(
            loadedModel.root,
            loadedModel.meshes,
            loadedModel.fullBounds,
            loadedModel.headBounds,
          );
          faceMuscleRigRef.current?.setEnabled(useFaceMuscles);
          loadedModel.root.quaternion.copy(prevQuat);
          loadedModel.root.updateMatrixWorld(true);
        }
      } else if (armRigRef.current) {
        armRigRef.current.setEnabled(shouldBuildSoftArms);
      }

      applyBoneAndMouthPose(poseRef.current);
    }

    requestRenderRef.current();
  }, [loadedModel, rig, showWireframe, showSkeleton, showCutaway, showSlitGuide]);

  // Keep OrbitControls disabled only during freehand left-drag (Ctrl+drag or right-drag still orbits!)
  useEffect(() => {
    const controls = controlsRef.current;
    const renderer = rendererRef.current;
    if (!controls || !renderer) return;
    const dom = renderer.domElement;

    if (!traceTarget) {
      controls.enabled = true;
      dom.style.cursor = 'grab';
      return;
    }

    dom.style.cursor = 'crosshair';
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();

    const castSurface = (clientX: number, clientY: number) => {
      const lm = loadedModelRef.current;
      const cam = cameraRef.current;
      if (!lm || !cam || lm.meshes.length === 0) return null;
      const rect = dom.getBoundingClientRect();
      pointerNdc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointerNdc, cam);
      const hits = raycaster.intersectObjects(lm.meshes, false);
      if (hits.length === 0) return null;
      const h = hits[0];
      const norm = h.face?.normal
        ? h.face.normal.clone().transformDirection(h.object.matrixWorld).normalize()
        : new THREE.Vector3(0, 0, 1);
      // Orient normal outward toward the active camera ray so steep cheeks wrap accurately
      if (norm.dot(raycaster.ray.direction) > 0) norm.negate();
      // Transform hit point & normal into character root local space so stroke stays glued through rotations
      lm.root.updateMatrixWorld(true);
      const invRoot = lm.root.matrixWorld.clone().invert();
      const ptLocal = h.point.clone().applyMatrix4(invRoot);
      const normMat = new THREE.Matrix3().getNormalMatrix(invRoot);
      const nLocal = norm.applyMatrix3(normMat).normalize();
      return { point: ptLocal, normal: nLocal };
    };

    const updatePreview = (pts: THREE.Vector3[], norms: THREE.Vector3[], target: 'lip' | 'leftEye' | 'rightEye') => {
      const line = liveMarkerLineRef.current;
      if (!line) return;
      const mat = line.material as THREE.LineBasicMaterial;
      mat.color.setHex(target === 'lip' ? 0xf59e0b : 0x34d399);
      const displayPts = pts.map((p, i) => p.clone().addScaledVector(norms[i], 0.0045));
      line.geometry.dispose();
      line.geometry = new THREE.BufferGeometry().setFromPoints(displayPts);
      line.visible = displayPts.length >= 2;
      requestRenderRef.current();
    };

    const updateCursor = (hit: { point: THREE.Vector3; normal: THREE.Vector3 } | null, target: 'lip' | 'leftEye' | 'rightEye') => {
      const nib = markerCursorRef.current;
      if (!nib) return;
      if (!hit) {
        nib.visible = false;
        requestRenderRef.current();
        return;
      }
      (nib.material as THREE.MeshBasicMaterial).color.setHex(target === 'lip' ? 0xf59e0b : 0x34d399);
      nib.position.copy(hit.point).addScaledVector(hit.normal, 0.005);
      nib.visible = true;
      requestRenderRef.current();
    };

    const onPointerDown = (e: PointerEvent) => {
      // Allow orbiting with Ctrl+drag or right/middle button while tracing!
      if (e.ctrlKey || e.button !== 0) {
        controls.enabled = true;
        return;
      }
      const target = traceTargetRef.current;
      if (!target) return;
      controls.enabled = false;
      e.stopPropagation();
      e.preventDefault();
      try {
        dom.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failures on synthetic events
      }
      mandibleRigRef.current?.setJawAngle(0);
      const hit = castSurface(e.clientX, e.clientY);
      updateCursor(hit, target);
      if (hit) {
        traceStrokeRef.current = { points: [hit.point], normals: [hit.normal] };
        updatePreview([hit.point], [hit.normal], target);
      } else {
        traceStrokeRef.current = { points: [], normals: [] };
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const stroke = traceStrokeRef.current;
      const target = traceTargetRef.current;
      if (!target) return;
      const hit = castSurface(e.clientX, e.clientY);
      updateCursor(hit, target);
      if (!stroke) return;
      e.preventDefault();
      if (!hit) return;
      const prev = stroke.points[stroke.points.length - 1];
      if (!prev || prev.distanceTo(hit.point) >= 0.0018) {
        stroke.points.push(hit.point);
        stroke.normals.push(hit.normal);
        updatePreview(stroke.points, stroke.normals, target);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      try {
        if (dom.hasPointerCapture(e.pointerId)) {
          dom.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }
      const stroke = traceStrokeRef.current;
      const target = traceTargetRef.current;
      traceStrokeRef.current = null;
      controls.enabled = true;
      if (liveMarkerLineRef.current) liveMarkerLineRef.current.visible = false;
      if (!stroke || !target || stroke.points.length < 3) {
        applyBoneAndMouthPose(poseRef.current);
        requestRenderRef.current();
        return;
      }

      // Order left -> right along local X
      const pts = stroke.points;
      const norms = stroke.normals;
      if (pts[0].x > pts[pts.length - 1].x) {
        pts.reverse();
        norms.reverse();
      }

      // Resample smoothly along 3D arc length to 19 wrapped surface samples
      const dists: number[] = [0];
      let total = 0;
      for (let i = 1; i < pts.length; i++) {
        total += pts[i].distanceTo(pts[i - 1]);
        dists.push(total);
      }
      if (total < 0.008) {
        applyBoneAndMouthPose(poseRef.current);
        requestRenderRef.current();
        return;
      }

      const sampleCount = 19;
      const curve3D: Point3D[] = [];
      const avgNorm = new THREE.Vector3();
      for (let k = 0; k < sampleCount; k++) {
        const dTarget = (k / (sampleCount - 1)) * total;
        let idx = 0;
        while (idx < dists.length - 2 && dists[idx + 1] < dTarget) idx++;
        const seg = Math.max(dists[idx + 1] - dists[idx], 1e-5);
        const f = THREE.MathUtils.clamp((dTarget - dists[idx]) / seg, 0, 1);
        const p = pts[idx].clone().lerp(pts[idx + 1], f);
        const n = norms[idx].clone().lerp(norms[idx + 1], f).normalize();
        curve3D.push({ x: p.x, y: p.y, z: p.z });
        avgNorm.add(n);
      }
      if (avgNorm.lengthSq() > 1e-5) avgNorm.normalize();
      else avgNorm.set(0, 0, 1);
      if (target === 'lip') {
        avgNorm.y = THREE.MathUtils.clamp(avgNorm.y * 0.22, -0.16, 0.16);
        avgNorm.normalize();
      }

      const mid = curve3D[Math.floor(curve3D.length / 2)];
      const width = Math.max(
        0.02,
        new THREE.Vector3(curve3D[0].x, curve3D[0].y, curve3D[0].z).distanceTo(
          new THREE.Vector3(
            curve3D[curve3D.length - 1].x,
            curve3D[curve3D.length - 1].y,
            curve3D[curve3D.length - 1].z,
          ),
        ),
      );

      onFreehandTrace3DRef.current?.(target, {
        anchor: mid,
        normal: { x: avgNorm.x, y: avgNorm.y, z: avgNorm.z },
        width,
        curve3D,
      });
      requestRenderRef.current();
    };

    dom.addEventListener('pointerdown', onPointerDown, true);
    dom.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    return () => {
      dom.removeEventListener('pointerdown', onPointerDown, true);
      dom.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      controls.enabled = true;
      dom.style.cursor = 'grab';
      if (liveMarkerLineRef.current) liveMarkerLineRef.current.visible = false;
      if (markerCursorRef.current) markerCursorRef.current.visible = false;
      requestRenderRef.current();
    };
  }, [traceTarget]);

  // Sync pose updates smoothly
  useEffect(() => {
    applyBoneAndMouthPose(activePose);
    requestRenderRef.current();
  }, [activePose]);

  const computePresetTarget = (preset: CameraPreset) => {
    const lm = loadedModelRef.current;
    const currentRig = rigRef.current;
    if (!lm) return null;

    const fullCenter = lm.fullBounds.getCenter(new THREE.Vector3());
    const fullSize = lm.fullBounds.getSize(new THREE.Vector3());
    const headCenter = lm.headBounds.getCenter(new THREE.Vector3());
    const headSize = lm.headBounds.getSize(new THREE.Vector3());

    const slitAnchor = currentRig?.slitAnchor3D
      ? new THREE.Vector3(currentRig.slitAnchor3D.x, currentRig.slitAnchor3D.y, currentRig.slitAnchor3D.z)
      : new THREE.Vector3(headCenter.x, headCenter.y - headSize.y * 0.16, lm.headBounds.max.z * 0.85);
    const slitW = currentRig?.slitWidth3D || Math.max(0.08, headSize.x * 0.34);

    switch (preset) {
      case 'full':
        return {
          target: fullCenter.clone(),
          pos: new THREE.Vector3(
            fullCenter.x,
            fullCenter.y + fullSize.y * 0.08,
            lm.fullBounds.max.z + Math.max(fullSize.y * 1.45, 1.3),
          ),
        };
      case 'face':
        return {
          target: headCenter.clone(),
          pos: new THREE.Vector3(
            headCenter.x,
            headCenter.y + headSize.y * 0.01,
            lm.headBounds.max.z + Math.max(headSize.y * 1.9, 0.44),
          ),
        };
      case 'mouth':
        return {
          target: slitAnchor.clone(),
          pos: new THREE.Vector3(
            slitAnchor.x,
            slitAnchor.y + slitW * 0.015,
            slitAnchor.z + Math.max(slitW * 3.05, 0.22),
          ),
        };
      case 'profile':
        return {
          target: slitAnchor.clone(),
          pos: new THREE.Vector3(
            slitAnchor.x + Math.max(headSize.x * 1.6, 0.44),
            slitAnchor.y + slitW * 0.02,
            slitAnchor.z + slitW * 0.28,
          ),
        };
      case 'cutaway':
        return {
          target: slitAnchor.clone(),
          pos: new THREE.Vector3(
            slitAnchor.x + slitW * 1.75,
            slitAnchor.y + slitW * 0.42,
            slitAnchor.z + slitW * 1.9,
          ),
        };
    }
  };

  useImperativeHandle(ref, () => ({
    setCameraPreset: (preset: CameraPreset) => {
      const goal = computePresetTarget(preset);
      if (!goal) return;
      if (isSoftwareGlRef.current && cameraRef.current && controlsRef.current) {
        cameraRef.current.position.copy(goal.pos);
        controlsRef.current.target.copy(goal.target);
        camGoalRef.current = null;
      } else {
        camGoalRef.current = goal;
      }
      requestRenderRef.current();
    },

    resetView: () => {
      const goal = computePresetTarget('full');
      if (!goal) return;
      camGoalRef.current = goal;
      requestRenderRef.current();
    },

    setPose: (pose: BonePoseState) => {
      poseRef.current = pose;
      applyBoneAndMouthPose(pose);
      requestRenderRef.current();
    },

    getExportRoot: () => {
      return loadedModelRef.current?.root ?? null;
    },

    captureThumbnail: () => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const lm = loadedModelRef.current;
      if (!renderer || !scene || !lm) return null;

      const headCenter = lm.headBounds.getCenter(new THREE.Vector3());
      const headSize = lm.headBounds.getSize(new THREE.Vector3());
      const snapCam = new THREE.PerspectiveCamera(32, 1, 0.01, 20);
      snapCam.position.set(
        headCenter.x + headSize.x * 0.22,
        headCenter.y + headSize.y * 0.05,
        lm.headBounds.max.z + Math.max(headSize.y * 2.0, 0.55),
      );
      snapCam.lookAt(headCenter);

      const prevSize = new THREE.Vector2();
      renderer.getSize(prevSize);
      const prevMouthVis = mouthRigRef.current?.root.visible ?? true;

      renderer.setSize(256, 256, false);
      renderer.render(scene, snapCam);
      const dataUrl = renderer.domElement.toDataURL('image/png');
      renderer.setSize(prevSize.x, prevSize.y, false);
      if (mouthRigRef.current) mouthRigRef.current.root.visible = prevMouthVis;
      requestRenderRef.current();
      return dataUrl;
    },

    captureFrontSnapshot: (resolution = 512) => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const lm = loadedModelRef.current;
      if (!renderer || !scene || !lm) return null;

      // Temporarily reset pose and hide puppet mouth overlay so MediaPipe sees the clean base face
      const prevQuat = lm.root.quaternion.clone();
      const prevMouthVis = mouthRigRef.current?.root.visible ?? true;
      const prevSkelVis = skeletonHelperRef.current?.visible ?? false;
      mandibleRigRef.current?.setJawAngle(0);
      lm.root.quaternion.identity();
      lm.root.updateMatrixWorld(true);
      if (mouthRigRef.current) mouthRigRef.current.root.visible = false;
      if (skeletonHelperRef.current) skeletonHelperRef.current.visible = false;

      // Compute tight top-25% head crop so face fills the snapshot for MediaPipe & manual slit tracing
      const hCenter = lm.headBounds.getCenter(new THREE.Vector3());
      const hSize = lm.headBounds.getSize(new THREE.Vector3());
      const viewSpan = Math.max(hSize.x, hSize.y, 0.14) * 1.12;
      const camZ = lm.headBounds.max.z + Math.max(viewSpan * 1.85, 0.55);

      const ortho = new THREE.OrthographicCamera(
        -viewSpan * 0.5,
        viewSpan * 0.5,
        viewSpan * 0.5,
        -viewSpan * 0.5,
        0.01,
        20,
      );
      ortho.position.set(hCenter.x, hCenter.y, camZ);
      ortho.lookAt(hCenter.x, hCenter.y, hCenter.z);
      ortho.updateProjectionMatrix();

      const prevSize = new THREE.Vector2();
      renderer.getSize(prevSize);
      const prevBg = scene.background;
      scene.background = new THREE.Color('#181c24');

      renderer.setSize(resolution, resolution, false);
      renderer.render(scene, ortho);
      const dataUrl = renderer.domElement.toDataURL('image/png');

      // Restore viewport state immediately
      scene.background = prevBg;
      renderer.setSize(prevSize.x, prevSize.y, false);
      lm.root.quaternion.copy(prevQuat);
      if (mouthRigRef.current) mouthRigRef.current.root.visible = prevMouthVis;
      if (skeletonHelperRef.current) skeletonHelperRef.current.visible = prevSkelVis;
      applyBoneAndMouthPose(poseRef.current);
      requestRenderRef.current();

      return {
        dataUrl,
        center: { x: hCenter.x, y: hCenter.y, z: hCenter.z },
        width: viewSpan,
        height: viewSpan,
        camZ,
      };
    },

    captureFrontAtYaw: (yawDeg: number, resolution = 320) => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const lm = loadedModelRef.current;
      if (!renderer || !scene || !lm) return null;

      const prevQuat = lm.root.quaternion.clone();
      const prevModelRotY = lm.modelGroup.rotation.y;
      const prevMouthVis = mouthRigRef.current?.root.visible ?? true;
      const prevEyeVis = eyelidRigRef.current?.root.visible ?? true;
      const prevSkelVis = skeletonHelperRef.current?.visible ?? false;

      mandibleRigRef.current?.setJawAngle(0);
      lm.root.quaternion.identity();
      lm.modelGroup.rotation.y = THREE.MathUtils.degToRad(yawDeg);
      lm.root.updateMatrixWorld(true);
      if (mouthRigRef.current) mouthRigRef.current.root.visible = false;
      if (eyelidRigRef.current) eyelidRigRef.current.root.visible = false;
      if (skeletonHelperRef.current) skeletonHelperRef.current.visible = false;

      const hCenter = lm.headBounds.getCenter(new THREE.Vector3());
      const hSize = lm.headBounds.getSize(new THREE.Vector3());
      const viewSpan = Math.max(hSize.x, hSize.y, 0.14) * 1.18;
      const camZ = Math.max(lm.headBounds.max.z, Math.abs(lm.headBounds.min.z)) + Math.max(viewSpan * 1.9, 0.58);

      const ortho = new THREE.OrthographicCamera(
        -viewSpan * 0.5,
        viewSpan * 0.5,
        viewSpan * 0.5,
        -viewSpan * 0.5,
        0.01,
        20,
      );
      ortho.position.set(hCenter.x, hCenter.y, camZ);
      ortho.lookAt(hCenter.x, hCenter.y, hCenter.z);
      ortho.updateProjectionMatrix();

      const prevSize = new THREE.Vector2();
      renderer.getSize(prevSize);
      const prevBg = scene.background;
      scene.background = new THREE.Color('#181c24');

      renderer.setSize(resolution, resolution, false);
      renderer.render(scene, ortho);
      const dataUrl = renderer.domElement.toDataURL('image/png');

      scene.background = prevBg;
      renderer.setSize(prevSize.x, prevSize.y, false);
      lm.modelGroup.rotation.y = prevModelRotY;
      lm.root.quaternion.copy(prevQuat);
      if (mouthRigRef.current) mouthRigRef.current.root.visible = prevMouthVis;
      if (eyelidRigRef.current) eyelidRigRef.current.root.visible = prevEyeVis;
      if (skeletonHelperRef.current) skeletonHelperRef.current.visible = prevSkelVis;
      lm.root.updateMatrixWorld(true);
      applyBoneAndMouthPose(poseRef.current);
      requestRenderRef.current();
      return dataUrl;
    },

    captureAngleViews: (resolution = 280) => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const mouth = mouthRigRef.current;
      const goal = computePresetTarget('mouth');
      if (!renderer || !scene || !mouth || !goal) return null;

      const prevSize = new THREE.Vector2();
      renderer.getSize(prevSize);
      const dist = Math.max(Math.abs(goal.pos.z - goal.target.z) * 1.35, 0.22);
      const shotCam = new THREE.PerspectiveCamera(32, 1, 0.01, 20);
      renderer.setSize(resolution, resolution, false);

      const renderAt = (dx: number, dy: number, dz: number) => {
        shotCam.position.set(goal.target.x + dx, goal.target.y + dy, goal.target.z + dz);
        shotCam.lookAt(goal.target);
        renderer.render(scene, shotCam);
        return renderer.domElement.toDataURL('image/png');
      };

      const views = {
        front: renderAt(0, dist * 0.01, dist),
        threeQuarter: renderAt(dist * 0.62, dist * 0.02, dist * 0.8),
        profile: renderAt(dist * 1.08, dist * 0.01, dist * 0.16),
      };

      renderer.setSize(prevSize.x, prevSize.y, false);
      requestRenderRef.current();
      return views;
    },

    projectLandmarksTo3D: (landmarks: FaceLandmarks2D, snapBounds?: RigConfig['snapshotBounds']) => {
      const lm = loadedModelRef.current;
      const bounds = snapBounds ?? rigRef.current?.snapshotBounds;
      if (!lm || lm.meshes.length === 0) return null;

      // Fallback bounds from live headBounds if no snapshot captured yet
      const hCenter = lm.headBounds.getCenter(new THREE.Vector3());
      const hSize = lm.headBounds.getSize(new THREE.Vector3());
      const viewW = bounds?.width ?? Math.max(hSize.x, hSize.y, 0.18) * 1.28;
      const viewH = bounds?.height ?? viewW;
      const cx = bounds?.center.x ?? hCenter.x;
      const cy = bounds?.center.y ?? hCenter.y;
      const camZ = bounds?.camZ ?? lm.headBounds.max.z + 1.2;

      const prevQuat = lm.root.quaternion.clone();
      mandibleRigRef.current?.setJawAngle(0);
      lm.root.quaternion.identity();
      lm.root.updateMatrixWorld(true);

      const raycaster = new THREE.Raycaster();
      const dir = new THREE.Vector3(0, 0, -1);

      const castAt = (p: { x: number; y: number }): { point: THREE.Vector3; normal: THREE.Vector3 } | null => {
        const wx = cx + (p.x - 0.5) * viewW;
        const wy = cy + (0.5 - p.y) * viewH;
        _v1.set(wx, wy, camZ);
        raycaster.set(_v1, dir);
        const hits = raycaster.intersectObjects(lm.meshes, false);
        if (hits.length === 0) return null;
        const hit = hits[0];
        const norm = hit.face?.normal
          ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
          : new THREE.Vector3(0, 0, 1);
        if (norm.z < 0) norm.negate();
        return { point: hit.point.clone(), normal: norm };
      };

      const pts = landmarks.slitCurve.length >= 2 ? landmarks.slitCurve : [landmarks.leftCorner, landmarks.rightCorner];
      const curve3D: Point3D[] = [];
      const normals: THREE.Vector3[] = [];

      pts.forEach((p) => {
        const hit = castAt(p);
        if (hit) {
          curve3D.push({ x: hit.point.x, y: hit.point.y, z: hit.point.z });
          normals.push(hit.normal);
        }
      });

      // Smooth Y/Z across interior points so coarse mesh triangle seams never create micro-zigzags
      if (curve3D.length >= 3) {
        for (let pass = 0; pass < 2; pass++) {
          const ys = curve3D.map((c) => c.y);
          const zs = curve3D.map((c) => c.z);
          for (let i = 1; i < curve3D.length - 1; i++) {
            curve3D[i].y = ys[i - 1] * 0.25 + ys[i] * 0.5 + ys[i + 1] * 0.25;
            curve3D[i].z = zs[i - 1] * 0.25 + zs[i] * 0.5 + zs[i + 1] * 0.25;
          }
        }
      }

      const leftHit = castAt(landmarks.leftCorner);
      const rightHit = castAt(landmarks.rightCorner);
      const centerPt = pts[Math.floor(pts.length / 2)];
      const centerHit = castAt(centerPt);

      lm.root.quaternion.copy(prevQuat);
      lm.root.updateMatrixWorld(true);
      applyBoneAndMouthPose(poseRef.current);

      let anchor: Point3D;
      let normal: Point3D;
      let width: number;

      if (centerHit) {
        anchor = { x: centerHit.point.x, y: centerHit.point.y, z: centerHit.point.z };
        const avgNorm = new THREE.Vector3();
        normals.forEach((n) => avgNorm.add(n));
        if (avgNorm.lengthSq() > 0.001) avgNorm.normalize();
        else avgNorm.copy(centerHit.normal);
        // Keep mouth normal level horizontally so sloped mustache/nose faces never tilt the rig
        avgNorm.y = THREE.MathUtils.clamp(avgNorm.y * 0.22, -0.16, 0.16);
        avgNorm.normalize();
        normal = { x: avgNorm.x, y: avgNorm.y, z: avgNorm.z };
      } else {
        const wx = cx + (centerPt.x - 0.5) * viewW;
        const wy = cy + (0.5 - centerPt.y) * viewH;
        anchor = { x: wx, y: wy, z: lm.headBounds.max.z * 0.9 };
        normal = { x: 0, y: 0, z: 1 };
      }

      if (leftHit && rightHit) {
        width = _v2
          .set(leftHit.point.x, leftHit.point.y, leftHit.point.z)
          .distanceTo(rightHit.point);
      } else {
        width = Math.abs(landmarks.rightCorner.x - landmarks.leftCorner.x) * viewW;
      }

      return {
        anchor,
        normal,
        width: Math.max(0.03, width),
        curve3D,
      };
    },

    projectEyeLandmarksTo3D: (landmarks: FaceLandmarks2D, snapBounds?: RigConfig['snapshotBounds']) => {
      const lm = loadedModelRef.current;
      const bounds = snapBounds ?? rigRef.current?.snapshotBounds;
      if (!lm || lm.meshes.length === 0) return { left: null, right: null };

      const hCenter = lm.headBounds.getCenter(new THREE.Vector3());
      const hSize = lm.headBounds.getSize(new THREE.Vector3());
      const viewW = bounds?.width ?? Math.max(hSize.x, hSize.y, 0.18) * 1.28;
      const viewH = bounds?.height ?? viewW;
      const cx = bounds?.center.x ?? hCenter.x;
      const cy = bounds?.center.y ?? hCenter.y;
      const camZ = bounds?.camZ ?? lm.headBounds.max.z + 1.2;

      const prevQuat = lm.root.quaternion.clone();
      lm.root.quaternion.identity();
      lm.root.updateMatrixWorld(true);

      const raycaster = new THREE.Raycaster();
      const dir = new THREE.Vector3(0, 0, -1);

      const projectEyePoly = (eyePts: { x: number; y: number }[]): ProjectionResult | null => {
        if (!eyePts || eyePts.length < 3) return null;
        // Build clean horizontal center curve across the eye from left corner to right corner
        const sorted = [...eyePts].sort((a, b) => a.x - b.x);
        const minX = sorted[0].x;
        const maxX = sorted[sorted.length - 1].x;
        const avgY = sorted.reduce((acc, p) => acc + p.y, 0) / sorted.length;
        const samples = 9;
        const curve3D: Point3D[] = [];
        const avgNorm = new THREE.Vector3();
        for (let i = 0; i < samples; i++) {
          const u = i / (samples - 1);
          const wx = cx + (minX + (maxX - minX) * u - 0.5) * viewW;
          const wy = cy + (0.5 - avgY) * viewH;
          _v1.set(wx, wy, camZ);
          raycaster.set(_v1, dir);
          const hits = raycaster.intersectObjects(lm.meshes, false);
          if (hits.length > 0) {
            const hit = hits[0];
            curve3D.push({ x: hit.point.x, y: hit.point.y, z: hit.point.z });
            const n = hit.face?.normal
              ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
              : new THREE.Vector3(0, 0, 1);
            if (n.z < 0) n.negate();
            avgNorm.add(n);
          }
        }
        if (curve3D.length < 2) return null;
        if (avgNorm.lengthSq() > 1e-4) avgNorm.normalize();
        else avgNorm.set(0, 0, 1);
        const mid = curve3D[Math.floor(curve3D.length / 2)];
        const width = new THREE.Vector3(curve3D[0].x, curve3D[0].y, curve3D[0].z).distanceTo(
          new THREE.Vector3(
            curve3D[curve3D.length - 1].x,
            curve3D[curve3D.length - 1].y,
            curve3D[curve3D.length - 1].z,
          ),
        );
        return {
          anchor: mid,
          normal: { x: avgNorm.x, y: avgNorm.y, z: avgNorm.z },
          width: Math.max(0.02, width),
          curve3D,
        };
      };

      const left = projectEyePoly(landmarks.leftEye);
      const right = projectEyePoly(landmarks.rightEye);
      lm.root.quaternion.copy(prevQuat);
      lm.root.updateMatrixWorld(true);
      return { left, right };
    },

    projectBrowLandmarksTo3D: (landmarks: FaceLandmarks2D, snapBounds?: RigConfig['snapshotBounds']) => {
      const lm = loadedModelRef.current;
      const bounds = snapBounds ?? rigRef.current?.snapshotBounds;
      if (!lm || lm.meshes.length === 0) return { left: null, right: null };

      const hCenter = lm.headBounds.getCenter(new THREE.Vector3());
      const hSize = lm.headBounds.getSize(new THREE.Vector3());
      const viewW = bounds?.width ?? Math.max(hSize.x, hSize.y, 0.18) * 1.28;
      const viewH = bounds?.height ?? viewW;
      const cx = bounds?.center.x ?? hCenter.x;
      const cy = bounds?.center.y ?? hCenter.y;
      const camZ = bounds?.camZ ?? lm.headBounds.max.z + 1.2;

      const prevQuat = lm.root.quaternion.clone();
      lm.root.quaternion.identity();
      lm.root.updateMatrixWorld(true);

      const raycaster = new THREE.Raycaster();
      const dir = new THREE.Vector3(0, 0, -1);

      const projectBrowPoly = (browPts: { x: number; y: number }[]): ProjectionResult | null => {
        if (!browPts || browPts.length < 2) return null;
        const sorted = [...browPts].sort((a, b) => a.x - b.x);
        const curve3D: Point3D[] = [];
        const avgNorm = new THREE.Vector3();
        for (const p of sorted) {
          const wx = cx + (p.x - 0.5) * viewW;
          const wy = cy + (0.5 - p.y) * viewH;
          _v1.set(wx, wy, camZ);
          raycaster.set(_v1, dir);
          const hits = raycaster.intersectObjects(lm.meshes, false);
          if (hits.length > 0) {
            const hit = hits[0];
            curve3D.push({ x: hit.point.x, y: hit.point.y, z: hit.point.z });
            const n = hit.face?.normal
              ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
              : new THREE.Vector3(0, 0, 1);
            if (n.z < 0) n.negate();
            avgNorm.add(n);
          }
        }
        if (curve3D.length < 2) return null;
        if (avgNorm.lengthSq() > 1e-4) avgNorm.normalize();
        else avgNorm.set(0, 0, 1);
        const mid = curve3D[Math.floor(curve3D.length / 2)];
        const width = new THREE.Vector3(curve3D[0].x, curve3D[0].y, curve3D[0].z).distanceTo(
          new THREE.Vector3(
            curve3D[curve3D.length - 1].x,
            curve3D[curve3D.length - 1].y,
            curve3D[curve3D.length - 1].z,
          ),
        );
        return {
          anchor: mid,
          normal: { x: avgNorm.x, y: avgNorm.y, z: avgNorm.z },
          width: Math.max(0.02, width),
          curve3D,
        };
      };

      const left = projectBrowPoly(landmarks.leftBrow);
      const right = projectBrowPoly(landmarks.rightBrow);
      lm.root.quaternion.copy(prevQuat);
      lm.root.updateMatrixWorld(true);
      return { left, right };
    },

    captureAllMouthCloseUps: () => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const mouth = mouthRigRef.current;
      const goal = computePresetTarget('mouth');
      if (!renderer || !scene || !mouth || !goal) return {};

      const shotCam = new THREE.PerspectiveCamera(32, 360 / 226, 0.01, 20);
      shotCam.position.copy(goal.pos);
      shotCam.lookAt(goal.target);

      const prevSize = new THREE.Vector2();
      renderer.getSize(prevSize);
      const prevPose = { ...poseRef.current };
      const prevCutaway = cutawayRef.current;
      const prevGuide = mouth.slitGuideLine.visible;
      mouth.setSlitGuideVisible(false);
      mouth.setCutawayVisible(false);
      eyelidRigRef.current?.setGuidesVisible(false);

      const frames: Partial<Record<PuppetMouthShape, string>> = {};
      renderer.setSize(360, 226, false);

      PUPPET_MOUTH_SHAPES.forEach((shape) => {
        applyBoneAndMouthPose({
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: SHAPE_METRICS[shape].jawContribution,
          activeShape: shape,
        });
        renderer.render(scene, shotCam);
        frames[shape] = renderer.domElement.toDataURL('image/png');
      });

      // Restore viewport state cleanly
      renderer.setSize(prevSize.x, prevSize.y, false);
      mouth.setCutawayVisible(prevCutaway);
      mouth.setSlitGuideVisible(prevGuide);
      eyelidRigRef.current?.setGuidesVisible(prevGuide);
      applyBoneAndMouthPose(prevPose);
      requestRenderRef.current();

      return frames;
    },

    captureFrontProfileVerification: () => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const mouth = mouthRigRef.current;
      const frontGoal = computePresetTarget('mouth');
      const profileGoal = computePresetTarget('profile');
      if (!renderer || !scene || !mouth || !frontGoal || !profileGoal) return [];

      const shotCam = new THREE.PerspectiveCamera(32, 360 / 240, 0.01, 20);
      const prevSize = new THREE.Vector2();
      renderer.getSize(prevSize);
      const prevPose = { ...poseRef.current };
      const prevCutaway = cutawayRef.current;
      const prevGuide = mouth.slitGuideLine.visible;
      mouth.setSlitGuideVisible(false);
      mouth.setCutawayVisible(false);
      eyelidRigRef.current?.setGuidesVisible(false);
      renderer.setSize(360, 240, false);

      const shapes: ('closed' | 'open' | 'wide')[] = ['closed', 'open', 'wide'];
      const results: FrontProfileShot[] = shapes.map((shape) => {
        applyBoneAndMouthPose({
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: SHAPE_METRICS[shape].jawContribution,
          activeShape: shape,
        });

        shotCam.position.copy(frontGoal.pos);
        shotCam.lookAt(frontGoal.target);
        renderer.render(scene, shotCam);
        const front = renderer.domElement.toDataURL('image/png');

        // Tight 3/4 profile close-up so cheek seam & jaw profile read crystal-clear
        shotCam.position.copy(frontGoal.target).lerp(profileGoal.pos, 0.72);
        shotCam.position.z = frontGoal.target.z + Math.abs(frontGoal.pos.z - frontGoal.target.z) * 0.55;
        shotCam.position.x = frontGoal.target.x + Math.abs(frontGoal.pos.z - frontGoal.target.z) * 1.15;
        shotCam.lookAt(frontGoal.target);
        renderer.render(scene, shotCam);
        const profile = renderer.domElement.toDataURL('image/png');

        return { shape, front, profile };
      });

      renderer.setSize(prevSize.x, prevSize.y, false);
      mouth.setCutawayVisible(prevCutaway);
      mouth.setSlitGuideVisible(prevGuide);
      eyelidRigRef.current?.setGuidesVisible(prevGuide);
      applyBoneAndMouthPose(prevPose);
      requestRenderRef.current();
      return results;
    },

    captureClosedOpenWideRow: () => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const mouth = mouthRigRef.current;
      const goal = computePresetTarget('mouth');
      if (!renderer || !scene || !mouth || !goal) return null;

      const shotCam = new THREE.PerspectiveCamera(32, 320 / 220, 0.01, 20);
      shotCam.position.copy(goal.pos);
      shotCam.lookAt(goal.target);

      const prevSize = new THREE.Vector2();
      renderer.getSize(prevSize);
      const prevPose = { ...poseRef.current };
      const prevCutaway = cutawayRef.current;
      const prevGuide = mouth.slitGuideLine.visible;
      mouth.setSlitGuideVisible(false);
      mouth.setCutawayVisible(false);
      eyelidRigRef.current?.setGuidesVisible(false);
      renderer.setSize(320, 220, false);

      const grab = (shape: 'closed' | 'open' | 'wide') => {
        applyBoneAndMouthPose({
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: SHAPE_METRICS[shape].jawContribution,
          activeShape: shape,
          leftBlink: 0,
          rightBlink: 0,
          squint: 0,
        });
        renderer.render(scene, shotCam);
        return renderer.domElement.toDataURL('image/png');
      };

      const row = {
        closed: grab('closed'),
        open: grab('open'),
        wide: grab('wide'),
      };

      renderer.setSize(prevSize.x, prevSize.y, false);
      mouth.setCutawayVisible(prevCutaway);
      mouth.setSlitGuideVisible(prevGuide);
      eyelidRigRef.current?.setGuidesVisible(prevGuide);
      applyBoneAndMouthPose(prevPose);
      requestRenderRef.current();
      return row;
    },

    captureClosedOpenWideFrontProfileRow: () => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const mouth = mouthRigRef.current;
      const frontGoal = computePresetTarget('mouth');
      const profileGoal = computePresetTarget('profile');
      if (!renderer || !scene || !mouth || !frontGoal || !profileGoal) return null;

      const shotCam = new THREE.PerspectiveCamera(32, 240 / 180, 0.01, 20);
      const prevSize = new THREE.Vector2();
      renderer.getSize(prevSize);
      const prevPose = { ...poseRef.current };
      const prevCutaway = cutawayRef.current;
      const prevGuide = mouth.slitGuideLine.visible;
      mouth.setSlitGuideVisible(false);
      mouth.setCutawayVisible(false);
      eyelidRigRef.current?.setGuidesVisible(false);
      renderer.setSize(240, 180, false);

      const dist = Math.max(Math.abs(frontGoal.pos.z - frontGoal.target.z), 0.18);

      const grabPair = (shape: 'closed' | 'open' | 'wide') => {
        applyBoneAndMouthPose({
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: SHAPE_METRICS[shape].jawContribution,
          activeShape: shape,
          leftBlink: 0,
          rightBlink: 0,
          squint: 0,
        });

        // Front close-up
        shotCam.position.copy(frontGoal.pos);
        shotCam.lookAt(frontGoal.target);
        renderer.render(scene, shotCam);
        const front = renderer.domElement.toDataURL('image/png');

        // Crisp level side profile close-up clearly showing chin/jaw drop, lip split, dark pocket & 3D teeth
        shotCam.position.set(
          frontGoal.target.x + dist * 1.24,
          frontGoal.target.y + dist * 0.01,
          frontGoal.target.z + dist * 0.22,
        );
        shotCam.lookAt(frontGoal.target);
        renderer.render(scene, shotCam);
        const profile = renderer.domElement.toDataURL('image/png');

        return { front, profile };
      };

      const closed = grabPair('closed');
      const open = grabPair('open');
      const wide = grabPair('wide');

      renderer.setSize(prevSize.x, prevSize.y, false);
      mouth.setCutawayVisible(prevCutaway);
      mouth.setSlitGuideVisible(prevGuide);
      eyelidRigRef.current?.setGuidesVisible(prevGuide);
      applyBoneAndMouthPose(prevPose);
      requestRenderRef.current();

      return {
        closedFront: closed.front,
        closedProfile: closed.profile,
        openFront: open.front,
        openProfile: open.profile,
        wideFront: wide.front,
        wideProfile: wide.profile,
      };
    },

    captureMultiAngleOpenRow: () => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const mouth = mouthRigRef.current;
      const frontGoal = computePresetTarget('mouth');
      if (!renderer || !scene || !mouth || !frontGoal) return null;

      const shotCam = new THREE.PerspectiveCamera(30, 320 / 240, 0.005, 20);
      const prevSize = new THREE.Vector2();
      renderer.getSize(prevSize);
      const prevPose = { ...poseRef.current };
      const prevCutaway = cutawayRef.current;
      const prevGuide = mouth.slitGuideLine.visible;
      mouth.setSlitGuideVisible(false);
      mouth.setCutawayVisible(false);
      eyelidRigRef.current?.setGuidesVisible(false);
      renderer.setSize(320, 240, false);

      applyBoneAndMouthPose({
        headYaw: 0,
        headPitch: 0,
        headRoll: 0,
        jawOpen: SHAPE_METRICS.open.jawContribution,
        activeShape: 'open',
        leftBlink: 0,
        rightBlink: 0,
        squint: 0,
      });

      const t = frontGoal.target;
      const d = Math.max(Math.abs(frontGoal.pos.z - t.z), 0.16);
      const snap = (ox: number, oy: number, oz: number) => {
        shotCam.position.set(t.x + ox, t.y + oy, t.z + oz);
        shotCam.lookAt(t);
        renderer.render(scene, shotCam);
        return renderer.domElement.toDataURL('image/png');
      };

      const shots: MultiAngleOpenRow = {
        front: snap(0, d * 0.01, d * 0.96),
        left34: snap(-d * 0.68, d * 0.04, d * 0.72),
        right34: snap(d * 0.68, d * 0.04, d * 0.72),
        leftProfile: snap(-d * 1.15, d * 0.01, d * 0.2),
        rightProfile: snap(d * 1.15, d * 0.01, d * 0.2),
        lowUp: snap(0, -d * 0.42, d * 0.86),
        highDown: snap(0, d * 0.42, d * 0.86),
        macroGroove: snap(0, d * 0.008, d * 0.62),
      };

      renderer.setSize(prevSize.x, prevSize.y, false);
      mouth.setCutawayVisible(prevCutaway);
      mouth.setSlitGuideVisible(prevGuide);
      eyelidRigRef.current?.setGuidesVisible(prevGuide);
      applyBoneAndMouthPose(prevPose);
      requestRenderRef.current();
      return shots;
    },
  }));

  return <div ref={mountRef} className="w-full h-full relative" />;
});
