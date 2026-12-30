import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bone,
  Check,
  CheckCheck,
  Compass,
  Download,
  Eye,
  FolderArchive,
  Grid2x2,
  Layers,
  Maximize2,
  PanelRightClose,
  PanelRightOpen,
  PenTool,
  RotateCcw,
  ScanFace,
  Scissors,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  Viewport3D,
  type ProjectionResult,
  type TraceTarget3D,
  type Viewport3DHandle,
} from './components/Viewport3D';
import { LipTracerCanvas } from './components/LipTracerCanvas';
import { FullPageLipTracer } from './components/FullPageLipTracer';
import { MouthShapeIcon } from './components/MouthShapeIcon';
import { MocapPanel } from './components/MocapPanel';
import {
  autoMapHeadNeckJaw,
  detectModelFormat,
  loadModelFromBuffer,
  type LoadedModelResult,
} from './lib/modelLoader';
import {
  deleteStoredModel,
  formatBytes,
  getSavedActiveModelId,
  getStoredModel,
  listStoredModels,
  saveStoredModel,
  setSavedActiveModelId,
  updateStoredModelRig,
} from './lib/storage';
import {
  autoDetectFrontOrientation,
  detectLandmarksInDataUrl,
  sampleSkinToneAtPoint,
  snapSlitToLipCreaseSafe,
} from './lib/faceLandmarker';
import { SHAPE_METRICS } from './lib/puppetMouth';
import {
  downloadProjectZip,
  downloadRiggedGLB,
  renderBatchFrontProfileBlob,
  renderFrontProfileVerificationBlob,
  renderMultiAngleOpenSheetBlob,
  renderVerificationSheetBlob,
  type BatchFrontProfileRow,
} from './lib/exporter';
import {
  createDefaultManualLandmarks,
  createDefaultRigConfig,
  MOUTH_SHAPE_HINTS,
  MOUTH_SHAPE_LABELS,
  PUPPET_MOUTH_SHAPES,
  type BonePoseState,
  type CameraPreset,
  type FaceLandmarks2D,
  type PuppetMouthShape,
  type RigConfig,
  type RigTab,
  type StoredModelRecord,
} from './types/rig';

type ModelListItem = Omit<StoredModelRecord, 'buffer'>;

export default function App() {
  const viewportRef = useRef<Viewport3DHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const loadedModelRef = useRef<LoadedModelResult | null>(null);
  const modelCacheRef = useRef<Map<string, StoredModelRecord>>(new Map());

  const [tab, setTab] = useState<RigTab>('models');
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [models, setModels] = useState<ModelListItem[]>([]);
  const [activeRecord, setActiveRecord] = useState<StoredModelRecord | null>(null);
  const [loadedModel, setLoadedModel] = useState<LoadedModelResult | null>(null);
  const [rig, setRig] = useState<RigConfig | null>(null);

  const [loadingText, setLoadingText] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // Viewport toggles
  const [showWireframe, setShowWireframe] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [showCutaway, setShowCutaway] = useState(false);
  const [showSlitGuide, setShowSlitGuide] = useState(true);
  const [activePreset, setActivePreset] = useState<CameraPreset>('face');
  const [traceTarget, setTraceTarget] = useState<TraceTarget3D>(null);

  // Manual preview pose (only head/neck/jaw bones + discrete shape swap + eyelid shells)
  const [activePose, setActivePose] = useState<BonePoseState>({
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    jawOpen: 0,
    activeShape: 'closed',
    leftBlink: 0,
    rightBlink: 0,
    squint: 0,
  });

  // Landmark tracing status
  const [detectingLandmarks, setDetectingLandmarks] = useState(false);
  const [orientingModel, setOrientingModel] = useState(false);
  const [autoSnapCrease, setAutoSnapCrease] = useState(false);
  const [traceMessage, setTraceMessage] = useState<string | null>(null);
  const [angleViews, setAngleViews] = useState<{ front: string; threeQuarter: string; profile: string } | null>(null);
  const [detectedViewLabel, setDetectedViewLabel] = useState<string | null>(null);
  const [fullPageTracerOpen, setFullPageTracerOpen] = useState(false);
  const [fullPageSnap, setFullPageSnap] = useState<{
    dataUrl: string;
    bounds: NonNullable<RigConfig['snapshotBounds']>;
  } | null>(null);

  // Verification close-up sheet state
  const [verifySheetUrl, setVerifySheetUrl] = useState<string | null>(null);
  const [fpSheetUrl, setFpSheetUrl] = useState<string | null>(null);
  const [batchSheetUrl, setBatchSheetUrl] = useState<string | null>(null);
  const [multiOpenSheetUrl, setMultiOpenSheetUrl] = useState<string | null>(null);
  const [verifyFrames, setVerifyFrames] = useState<Partial<Record<PuppetMouthShape, string>>>({});
  const [busyExport, setBusyExport] = useState(false);
  const [busyBatch, setBusyBatch] = useState(false);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [contextLost, setContextLost] = useState(false);

  loadedModelRef.current = loadedModel;

  // Persist rig config changes debounced to IndexedDB + keep in-memory cache fresh
  const persistRigDebounced = useCallback((modelId: string, nextRig: RigConfig) => {
    const cached = modelCacheRef.current.get(modelId);
    if (cached) {
      modelCacheRef.current.set(modelId, { ...cached, rig: nextRig, updatedAt: Date.now() });
    }
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      updateStoredModelRig(modelId, nextRig).catch(() => {});
      setModels((prev) =>
        prev.map((m) => (m.id === modelId ? { ...m, rig: nextRig, updatedAt: Date.now() } : m)),
      );
    }, 320);
  }, []);

  const updateRig = useCallback(
    (updater: (prev: RigConfig) => RigConfig) => {
      setRig((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        if (activeRecord) {
          persistRigDebounced(activeRecord.id, next);
        }
        return next;
      });
    },
    [activeRecord, persistRigDebounced],
  );

  // Activate a stored model record into Three.js viewport
  const mountStoredRecord = useCallback(async (record: StoredModelRecord) => {
    setLoadingText(`Loading ${record.name}...`);
    setErrorMsg(null);
    setTraceMessage(null);
    setAngleViews(null);
    setDetectedViewLabel(null);
    setVerifyFrames({});
    setVerifySheetUrl(null);

    try {
      const nextLoaded = await loadModelFromBuffer(record.buffer, record.format, record.fileName);

      // Dispose previous model after new one parses cleanly
      if (loadedModelRef.current) {
        loadedModelRef.current.dispose();
      }

      const baseRig: RigConfig = {
        ...createDefaultRigConfig(),
        ...record.rig,
        boneMap: record.rig.boneMap ?? autoMapHeadNeckJaw(nextLoaded.bones),
        detectedMorphCount: nextLoaded.detectedMorphCount,
        morphsLocked: true,
      };

      // If imported zip had a sidecar rig config and record had no landmarks yet, merge cleanly
      if (nextLoaded.importedRigConfig && !baseRig.landmarks) {
        if (nextLoaded.importedRigConfig.landmarks) baseRig.landmarks = nextLoaded.importedRigConfig.landmarks;
        if (nextLoaded.importedRigConfig.mouthStyle) {
          baseRig.mouthStyle = { ...baseRig.mouthStyle, ...nextLoaded.importedRigConfig.mouthStyle };
        }
        if (nextLoaded.importedRigConfig.mocap) {
          baseRig.mocap = { ...baseRig.mocap, ...nextLoaded.importedRigConfig.mocap };
        }
        if (nextLoaded.importedRigConfig.boneMap) {
          baseRig.boneMap = { ...baseRig.boneMap, ...nextLoaded.importedRigConfig.boneMap };
        }
      }

      // If no bones mapped yet, run auto-map
      if (!baseRig.boneMap.head && !baseRig.boneMap.neck && !baseRig.boneMap.jaw) {
        baseRig.boneMap = autoMapHeadNeckJaw(nextLoaded.bones);
      }

      modelCacheRef.current.set(record.id, { ...record, rig: baseRig });
      setLoadedModel(nextLoaded);
      setActiveRecord({ ...record, rig: baseRig });
      setRig(baseRig);
      setSavedActiveModelId(record.id);
      setActivePose({
        headYaw: 0,
        headPitch: 0,
        headRoll: 0,
        jawOpen: SHAPE_METRICS[baseRig.lastShape || 'closed'].jawContribution,
        activeShape: baseRig.lastShape || 'closed',
        leftBlink: 0,
        rightBlink: 0,
        squint: 0,
      });

      // After viewport mounts model, capture thumbnail if missing & project slit/eyes
      requestAnimationFrame(() => {
        setTimeout(() => {
          const vp = viewportRef.current;
          if (!vp) return;
          if (!record.thumbnailDataUrl) {
            const thumb = vp.captureThumbnail();
            if (thumb) {
              updateStoredModelRig(record.id, baseRig, thumb).catch(() => {});
              const prevCached = modelCacheRef.current.get(record.id);
              if (prevCached) {
                modelCacheRef.current.set(record.id, { ...prevCached, thumbnailDataUrl: thumb });
              }
              setModels((prev) =>
                prev.map((m) => (m.id === record.id ? { ...m, thumbnailDataUrl: thumb } : m)),
              );
            }
          }
          const fullH = nextLoaded.fullBounds.max.y - nextLoaded.fullBounds.min.y;
          const staleFullBodySnap =
            Boolean(baseRig.snapshotBounds && baseRig.snapshotBounds.height > Math.max(fullH * 0.45, 0.72));
          if (!baseRig.snapshotDataUrl || !baseRig.landmarks || staleFullBodySnap) {
            const snap = vp.captureFrontSnapshot();
            if (snap) {
              const bounds = {
                center: snap.center,
                width: snap.width,
                height: snap.height,
                camZ: snap.camZ,
              };
              const initialLandmarks =
                baseRig.landmarks && !staleFullBodySnap
                  ? baseRig.landmarks
                  : createDefaultManualLandmarks();
              const proj = vp.projectLandmarksTo3D(initialLandmarks, bounds);
              const eyes = vp.projectEyeLandmarksTo3D(initialLandmarks, bounds);
              const brows = vp.projectBrowLandmarksTo3D(initialLandmarks, bounds);
              const updated: RigConfig = {
                ...baseRig,
                snapshotDataUrl: snap.dataUrl,
                snapshotBounds: bounds,
                landmarks: initialLandmarks,
                slitAnchor3D: proj?.anchor ?? baseRig.slitAnchor3D,
                slitNormal3D: proj?.normal ?? baseRig.slitNormal3D,
                slitWidth3D: proj?.width ?? baseRig.slitWidth3D,
                slitCurve3D: proj?.curve3D ?? baseRig.slitCurve3D,
                leftEyeAnchor3D: eyes.left?.anchor ?? baseRig.leftEyeAnchor3D,
                leftEyeNormal3D: eyes.left?.normal ?? baseRig.leftEyeNormal3D,
                leftEyeWidth3D: eyes.left?.width ?? baseRig.leftEyeWidth3D,
                leftEyeCurve3D: eyes.left?.curve3D ?? baseRig.leftEyeCurve3D,
                rightEyeAnchor3D: eyes.right?.anchor ?? baseRig.rightEyeAnchor3D,
                rightEyeNormal3D: eyes.right?.normal ?? baseRig.rightEyeNormal3D,
                rightEyeWidth3D: eyes.right?.width ?? baseRig.rightEyeWidth3D,
                rightEyeCurve3D: eyes.right?.curve3D ?? baseRig.rightEyeCurve3D,
                leftBrowAnchor3D: brows.left?.anchor ?? baseRig.leftBrowAnchor3D,
                leftBrowWidth3D: brows.left?.width ?? baseRig.leftBrowWidth3D,
                leftBrowCurve3D: brows.left?.curve3D ?? baseRig.leftBrowCurve3D,
                rightBrowAnchor3D: brows.right?.anchor ?? baseRig.rightBrowAnchor3D,
                rightBrowWidth3D: brows.right?.width ?? baseRig.rightBrowWidth3D,
                rightBrowCurve3D: brows.right?.curve3D ?? baseRig.rightBrowCurve3D,
              };
              setRig(updated);
              modelCacheRef.current.set(record.id, { ...record, rig: updated });
              updateStoredModelRig(record.id, updated).catch(() => {});
            }
          } else if (baseRig.landmarks && (!baseRig.slitAnchor3D || !baseRig.leftEyeAnchor3D)) {
            const proj = baseRig.slitAnchor3D
              ? null
              : vp.projectLandmarksTo3D(baseRig.landmarks, baseRig.snapshotBounds);
            const eyes = baseRig.leftEyeAnchor3D
              ? { left: null, right: null }
              : vp.projectEyeLandmarksTo3D(baseRig.landmarks, baseRig.snapshotBounds);
            if (proj || eyes.left || eyes.right) {
              const updated: RigConfig = {
                ...baseRig,
                slitAnchor3D: proj?.anchor ?? baseRig.slitAnchor3D,
                slitNormal3D: proj?.normal ?? baseRig.slitNormal3D,
                slitWidth3D: proj?.width ?? baseRig.slitWidth3D,
                slitCurve3D: proj?.curve3D ?? baseRig.slitCurve3D,
                leftEyeAnchor3D: eyes.left?.anchor ?? baseRig.leftEyeAnchor3D,
                leftEyeNormal3D: eyes.left?.normal ?? baseRig.leftEyeNormal3D,
                leftEyeWidth3D: eyes.left?.width ?? baseRig.leftEyeWidth3D,
                leftEyeCurve3D: eyes.left?.curve3D ?? baseRig.leftEyeCurve3D,
                rightEyeAnchor3D: eyes.right?.anchor ?? baseRig.rightEyeAnchor3D,
                rightEyeNormal3D: eyes.right?.normal ?? baseRig.rightEyeNormal3D,
                rightEyeWidth3D: eyes.right?.width ?? baseRig.rightEyeWidth3D,
                rightEyeCurve3D: eyes.right?.curve3D ?? baseRig.rightEyeCurve3D,
              };
              setRig(updated);
              modelCacheRef.current.set(record.id, { ...record, rig: updated });
              updateStoredModelRig(record.id, updated).catch(() => {});
            }
          }
          vp.setCameraPreset('face');
          setActivePreset('face');
        }, 120);
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(`Failed to load "${record.fileName}": ${msg}`);
    } finally {
      setLoadingText(null);
    }
  }, []);

  // Load persisted models on boot (NO stock models!)
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await listStoredModels();
        if (!alive) return;
        setModels(list);
        const lastId = getSavedActiveModelId();
        const targetId = list.some((m) => m.id === lastId) ? lastId : list[0]?.id ?? null;
        if (targetId) {
          const rec = await getStoredModel(targetId);
          if (alive && rec) {
            await mountStoredRecord(rec);
          }
        }
      } catch (err) {
        if (alive) {
          setErrorMsg(
            err instanceof Error ? err.message : 'Unable to open browser model storage.',
          );
        }
      }
    })();
    return () => {
      alive = false;
      loadedModelRef.current?.dispose();
    };
  }, [mountStoredRecord]);

  // Handle uploading any GLB / GLTF / FBX / ZIP file
  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const file = fileList[0];
    const format = detectModelFormat(file.name);
    if (!format) {
      setErrorMsg(
        `Unsupported file "${file.name}". Upload a .glb, .gltf, .fbx, or .zip archive containing your model.`,
      );
      return;
    }

    setLoadingText(`Importing ${file.name}...`);
    setErrorMsg(null);
    try {
      const buffer = await file.arrayBuffer();
      const baseName = file.name.replace(/\.(glb|gltf|fbx|zip)$/i, '');
      const id = `mdl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      const record: StoredModelRecord = {
        id,
        name: baseName,
        fileName: file.name,
        format,
        sizeBytes: file.size,
        uploadedAt: Date.now(),
        updatedAt: Date.now(),
        thumbnailDataUrl: null,
        buffer,
        rig: createDefaultRigConfig(),
      };

      await saveStoredModel(record);
      modelCacheRef.current.set(record.id, record);
      const nextList = await listStoredModels();
      setModels(nextList);
      await mountStoredRecord(record);
      setTab('trace');
      setDrawerOpen(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(`Upload error: ${msg}`);
      setLoadingText(null);
    }
  };

  const handleSelectModel = async (id: string) => {
    if (activeRecord?.id === id) return;
    setTraceTarget(null);
    setBatchNotice(null);
    const cached = modelCacheRef.current.get(id);
    if (cached) {
      await mountStoredRecord(cached);
      return;
    }
    const rec = await getStoredModel(id);
    if (rec) {
      modelCacheRef.current.set(id, rec);
      await mountStoredRecord(rec);
    }
  };

  const handleDeleteModel = async (id: string) => {
    modelCacheRef.current.delete(id);
    await deleteStoredModel(id);
    const nextList = await listStoredModels();
    setModels(nextList);
    if (activeRecord?.id === id) {
      if (loadedModelRef.current) {
        loadedModelRef.current.dispose();
        loadedModelRef.current = null;
      }
      setLoadedModel(null);
      setActiveRecord(null);
      setRig(null);
      setSavedActiveModelId(null);
      if (nextList.length > 0) {
        const nextRec =
          modelCacheRef.current.get(nextList[0].id) ?? (await getStoredModel(nextList[0].id));
        if (nextRec) await mountStoredRecord(nextRec);
      }
    }
  };

  const handleApplySettingsToAll = async () => {
    if (!rig || models.length === 0) return;
    setBusyBatch(true);
    setBatchNotice(null);
    try {
      let count = 0;
      const updatedMap = new Map<string, RigConfig>();
      for (const item of models) {
        const rec = modelCacheRef.current.get(item.id) ?? (await getStoredModel(item.id));
        if (!rec) continue;
        const mergedRig: RigConfig = {
          ...rec.rig,
          mouthStyle: { ...rig.mouthStyle },
          mocap: { ...rig.mocap },
          ...(rig.eyelidColor ? { eyelidColor: rig.eyelidColor } : {}),
          ...(rig.irisColor ? { irisColor: rig.irisColor } : {}),
          enableFaceMuscles: rig.enableFaceMuscles,
          enablePupilOverlay: rig.enablePupilOverlay,
          enableArmRig: rig.enableArmRig,
          ...(rig.emotionDirector ? { emotionDirector: structuredClone(rig.emotionDirector) } : {}),
        };
        await updateStoredModelRig(item.id, mergedRig);
        modelCacheRef.current.set(item.id, { ...rec, rig: mergedRig, updatedAt: Date.now() });
        updatedMap.set(item.id, mergedRig);
        count++;
      }
      setModels((prev) =>
        prev.map((m) => {
          const nextR = updatedMap.get(m.id);
          return nextR ? { ...m, rig: nextR, updatedAt: Date.now() } : m;
        }),
      );
      setBatchNotice(`Applied mouth style, jaw angle, and mocap settings to all ${count} saved model${count === 1 ? '' : 's'}.`);
    } catch (err) {
      setBatchNotice(`Batch apply failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyBatch(false);
    }
  };

  const runAutoOrientOnCurrent = async (vp: Viewport3DHandle, rec: StoredModelRecord) => {
    const orient = await autoDetectFrontOrientation(
      (yawDeg) => vp.captureFrontAtYaw(yawDeg, 320),
      rec.rig.frontRotationYDeg || 0,
    );
    if (orient.error || !orient.landmarks) {
      return { ok: false as const, message: orient.error ?? 'Orientation undetected.' };
    }

    // Apply best upright front yaw immediately so follow-up raycasts hit the TRUE front face
    loadedModelRef.current && (loadedModelRef.current.modelGroup.rotation.y = (orient.bestYawDeg * Math.PI) / 180);
    loadedModelRef.current?.root.updateMatrixWorld(true);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

    const snap = vp.captureFrontSnapshot();
    if (!snap) return { ok: false as const, message: 'Could not capture oriented front snapshot.' };
    const snapBounds = { center: snap.center, width: snap.width, height: snap.height, camZ: snap.camZ };

    const finalLandmarks = autoSnapCrease
      ? (await snapSlitToLipCreaseSafe(snap.dataUrl, orient.landmarks, 0.036)).landmarks
      : orient.landmarks;
    const proj = vp.projectLandmarksTo3D(finalLandmarks, snapBounds);
    const eyes = vp.projectEyeLandmarksTo3D(finalLandmarks, snapBounds);
    const brows = vp.projectBrowLandmarksTo3D(finalLandmarks, snapBounds);

    let eyelidColor = rec.rig.eyelidColor;
    if (!eyelidColor && finalLandmarks.leftEye.length > 0) {
      const eyeMid = finalLandmarks.leftEye[Math.floor(finalLandmarks.leftEye.length / 2)];
      eyelidColor =
        (await sampleSkinToneAtPoint(snap.dataUrl, {
          x: (finalLandmarks.leftEye[0].x + eyeMid.x) * 0.5,
          y: Math.max(0.02, finalLandmarks.leftEye[0].y - 0.024),
        })) ?? undefined;
    }

    const updatedRig: RigConfig = {
      ...rec.rig,
      frontRotationYDeg: orient.bestYawDeg,
      snapshotDataUrl: snap.dataUrl,
      snapshotBounds: snapBounds,
      landmarks: finalLandmarks,
      slitAnchor3D: proj?.anchor ?? rec.rig.slitAnchor3D,
      slitNormal3D: proj?.normal ?? rec.rig.slitNormal3D,
      slitWidth3D: proj?.width ?? rec.rig.slitWidth3D,
      slitCurve3D: proj?.curve3D ?? rec.rig.slitCurve3D,
      leftEyeAnchor3D: eyes.left?.anchor ?? rec.rig.leftEyeAnchor3D,
      leftEyeNormal3D: eyes.left?.normal ?? rec.rig.leftEyeNormal3D,
      leftEyeWidth3D: eyes.left?.width ?? rec.rig.leftEyeWidth3D,
      leftEyeCurve3D: eyes.left?.curve3D ?? rec.rig.leftEyeCurve3D,
      rightEyeAnchor3D: eyes.right?.anchor ?? rec.rig.rightEyeAnchor3D,
      rightEyeNormal3D: eyes.right?.normal ?? rec.rig.rightEyeNormal3D,
      rightEyeWidth3D: eyes.right?.width ?? rec.rig.rightEyeWidth3D,
      rightEyeCurve3D: eyes.right?.curve3D ?? rec.rig.rightEyeCurve3D,
      leftBrowAnchor3D: brows.left?.anchor ?? rec.rig.leftBrowAnchor3D,
      leftBrowWidth3D: brows.left?.width ?? rec.rig.leftBrowWidth3D,
      leftBrowCurve3D: brows.left?.curve3D ?? rec.rig.leftBrowCurve3D,
      rightBrowAnchor3D: brows.right?.anchor ?? rec.rig.rightBrowAnchor3D,
      rightBrowWidth3D: brows.right?.width ?? rec.rig.rightBrowWidth3D,
      rightBrowCurve3D: brows.right?.curve3D ?? rec.rig.rightBrowCurve3D,
      eyelidColor: eyelidColor ?? rec.rig.eyelidColor,
    };

    modelCacheRef.current.set(rec.id, { ...rec, rig: updatedRig, updatedAt: Date.now() });
    await updateStoredModelRig(rec.id, updatedRig);
    setModels((prev) =>
      prev.map((m) => (m.id === rec.id ? { ...m, rig: updatedRig, updatedAt: Date.now() } : m)),
    );
    setRig(updatedRig);
    setActiveRecord({ ...rec, rig: updatedRig });

    await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 60)));
    const views = vp.captureAngleViews(260);
    if (views) setAngleViews(views);
    setDetectedViewLabel(`${orient.viewClass.toUpperCase()} · ${orient.bestYawDeg}° (${Math.round(orient.symmetry * 100)}% sym)`);

    return {
      ok: true as const,
      message: `Oriented upright facing camera (${orient.bestYawDeg}°, ${orient.viewClass}, ${Math.round(orient.symmetry * 100)}% symmetry) and traced smooth lip crease + eyelids.`,
    };
  };

  const handleAutoOrientAndTrace = async () => {
    const vp = viewportRef.current;
    if (!vp || !activeRecord || !rig) return;
    setOrientingModel(true);
    setTraceMessage(null);
    try {
      const res = await runAutoOrientOnCurrent(vp, { ...activeRecord, rig });
      setShowSlitGuide(true);
      vp.setCameraPreset('face');
      setActivePreset('face');
      setTraceMessage(res.message);
    } finally {
      setOrientingModel(false);
    }
  };

  const handleBatchAutoOrientAll = async () => {
    if (!viewportRef.current || models.length === 0) return;
    setBusyBatch(true);
    setBatchNotice(null);
    const originalId = activeRecord?.id ?? null;
    let lastId = originalId;
    try {
      let okCount = 0;
      for (const item of models) {
        const rec = modelCacheRef.current.get(item.id) ?? (await getStoredModel(item.id));
        if (!rec) continue;
        await mountStoredRecord(rec);
        lastId = rec.id;
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 220))),
        );
        const vp = viewportRef.current;
        if (!vp) continue;
        const res = await runAutoOrientOnCurrent(vp, rec);
        if (res.ok) okCount++;
      }
      setBatchNotice(`Auto-oriented & traced ${okCount} of ${models.length} saved model${models.length === 1 ? '' : 's'} upright facing camera.`);
    } catch (err) {
      setBatchNotice(`Batch auto-orient failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (originalId && originalId !== lastId) {
        const orig = modelCacheRef.current.get(originalId) ?? (await getStoredModel(originalId));
        if (orig) await mountStoredRecord(orig);
      }
      setBusyBatch(false);
    }
  };

  // Capture clean front snapshot and run MediaPipe FaceLandmarker to auto-detect eyes/nose/brows/lips
  const handleRunMediaPipeTrace = async () => {
    const vp = viewportRef.current;
    if (!vp || !loadedModel || !rig) return;
    setDetectingLandmarks(true);
    setTraceMessage(null);

    try {
      const snap = vp.captureFrontSnapshot();
      if (!snap) {
        setTraceMessage('Unable to capture front snapshot from viewport.');
        return;
      }

      const snapBounds = {
        center: snap.center,
        width: snap.width,
        height: snap.height,
        camZ: snap.camZ,
      };

      const { landmarks, error } = await detectLandmarksInDataUrl(snap.dataUrl);
      const baseLandmarks = landmarks ?? createDefaultManualLandmarks();
      // Keep MediaPipe's smooth anatomical curve (under mustaches!) unless user explicitly enables auto-snap
      let finalLandmarks = baseLandmarks;
      let snapNote = 'Using smooth anatomical landmark curve (crease auto-snap disabled).';
      if (autoSnapCrease) {
        const snapRes = await snapSlitToLipCreaseSafe(snap.dataUrl, baseLandmarks, 0.036);
        finalLandmarks = snapRes.landmarks;
        snapNote = snapRes.reason;
      }

      const proj = vp.projectLandmarksTo3D(finalLandmarks, snapBounds);
      const eyes = vp.projectEyeLandmarksTo3D(finalLandmarks, snapBounds);
      const brows = vp.projectBrowLandmarksTo3D(finalLandmarks, snapBounds);

      let sampledLidColor = rig.eyelidColor;
      if (!sampledLidColor && finalLandmarks.leftEye.length > 0) {
        const eyeMid = finalLandmarks.leftEye[Math.floor(finalLandmarks.leftEye.length / 2)];
        const samplePt = {
          x: (finalLandmarks.leftEye[0].x + eyeMid.x) * 0.5,
          y: Math.max(0.02, finalLandmarks.leftEye[0].y - 0.024),
        };
        sampledLidColor = (await sampleSkinToneAtPoint(snap.dataUrl, samplePt)) ?? undefined;
      }

      updateRig((prev) => ({
        ...prev,
        snapshotDataUrl: snap.dataUrl,
        snapshotBounds: snapBounds,
        landmarks: finalLandmarks,
        slitAnchor3D: proj?.anchor ?? prev.slitAnchor3D,
        slitNormal3D: proj?.normal ?? prev.slitNormal3D,
        slitWidth3D: proj?.width ?? prev.slitWidth3D,
        slitCurve3D: proj?.curve3D ?? prev.slitCurve3D,
        leftEyeAnchor3D: eyes.left?.anchor ?? prev.leftEyeAnchor3D,
        leftEyeNormal3D: eyes.left?.normal ?? prev.leftEyeNormal3D,
        leftEyeWidth3D: eyes.left?.width ?? prev.leftEyeWidth3D,
        leftEyeCurve3D: eyes.left?.curve3D ?? prev.leftEyeCurve3D,
        rightEyeAnchor3D: eyes.right?.anchor ?? prev.rightEyeAnchor3D,
        rightEyeNormal3D: eyes.right?.normal ?? prev.rightEyeNormal3D,
        rightEyeWidth3D: eyes.right?.width ?? prev.rightEyeWidth3D,
        rightEyeCurve3D: eyes.right?.curve3D ?? prev.rightEyeCurve3D,
        leftBrowAnchor3D: brows.left?.anchor ?? prev.leftBrowAnchor3D,
        leftBrowWidth3D: brows.left?.width ?? prev.leftBrowWidth3D,
        leftBrowCurve3D: brows.left?.curve3D ?? prev.leftBrowCurve3D,
        rightBrowAnchor3D: brows.right?.anchor ?? prev.rightBrowAnchor3D,
        rightBrowWidth3D: brows.right?.width ?? prev.rightBrowWidth3D,
        rightBrowCurve3D: brows.right?.curve3D ?? prev.rightBrowCurve3D,
        eyelidColor: sampledLidColor ?? prev.eyelidColor,
      }));

      setShowSlitGuide(true);
      vp.setCameraPreset('face');
      setActivePreset('face');
      setTimeout(() => {
        const views = vp.captureAngleViews(260);
        if (views) setAngleViews(views);
      }, 90);
      if (error) {
        setTraceMessage(
          `${error} ${snapNote}`,
        );
      } else {
        setTraceMessage(
          `Detected smooth lip curve and eyelids. ${snapNote}`,
        );
      }
    } finally {
      setDetectingLandmarks(false);
    }
  };

  const handleFreehandTrace3D = useCallback(
    (target: 'lip' | 'leftEye' | 'rightEye', result: ProjectionResult) => {
      updateRig((prev) => {
        if (target === 'lip') {
          return {
            ...prev,
            slitAnchor3D: result.anchor,
            slitNormal3D: result.normal,
            slitWidth3D: result.width,
            slitCurve3D: result.curve3D,
          };
        }
        if (target === 'leftEye') {
          return {
            ...prev,
            leftEyeAnchor3D: result.anchor,
            leftEyeNormal3D: result.normal,
            leftEyeWidth3D: result.width,
            leftEyeCurve3D: result.curve3D,
          };
        }
        return {
          ...prev,
          rightEyeAnchor3D: result.anchor,
          rightEyeNormal3D: result.normal,
          rightEyeWidth3D: result.width,
          rightEyeCurve3D: result.curve3D,
        };
      });
      setShowSlitGuide(true);
      const label =
        target === 'lip' ? 'Lip crease slit' : target === 'leftEye' ? 'Left eyelid' : 'Right eyelid';
      setTraceMessage(`${label} traced and wrapped directly onto the 3D surface.`);
    },
    [updateRig],
  );

  const handleSnapToCrease = async () => {
    const vp = viewportRef.current;
    if (!vp || !rig?.snapshotDataUrl || !rig?.landmarks) return;
    const snapRes = await snapSlitToLipCreaseSafe(rig.snapshotDataUrl, rig.landmarks, 0.036);
    if (!snapRes.applied) {
      setTraceMessage(snapRes.reason);
      return;
    }
    const proj = vp.projectLandmarksTo3D(snapRes.landmarks, rig.snapshotBounds);
    updateRig((prev) => ({
      ...prev,
      landmarks: snapRes.landmarks,
      slitAnchor3D: proj?.anchor ?? prev.slitAnchor3D,
      slitNormal3D: proj?.normal ?? prev.slitNormal3D,
      slitWidth3D: proj?.width ?? prev.slitWidth3D,
      slitCurve3D: proj?.curve3D ?? prev.slitCurve3D,
    }));
    setShowSlitGuide(true);
    setTraceMessage(snapRes.reason);
  };

  // Update landmarks live from dragging handles on LipTracerCanvas
  const handleLandmarksDragChange = (next: FaceLandmarks2D) => {
    const vp = viewportRef.current;
    const proj = vp ? vp.projectLandmarksTo3D(next, rig?.snapshotBounds) : null;
    updateRig((prev) => ({
      ...prev,
      landmarks: next,
      slitAnchor3D: proj?.anchor ?? prev.slitAnchor3D,
      slitNormal3D: proj?.normal ?? prev.slitNormal3D,
      slitWidth3D: proj?.width ?? prev.slitWidth3D,
      slitCurve3D: proj?.curve3D ?? prev.slitCurve3D,
    }));
  };

  const handlePlaceManualGuides = async () => {
    const vp = viewportRef.current;
    if (!vp) return;
    // Always capture a fresh top-25% face close-up snapshot matching current model orientation
    const snap = vp.captureFrontSnapshot();
    if (!snap) return;

    const bounds = {
      center: snap.center,
      width: snap.width,
      height: snap.height,
      camZ: snap.camZ,
    };
    const manual = createDefaultManualLandmarks();
    const finalManual = autoSnapCrease
      ? (await snapSlitToLipCreaseSafe(snap.dataUrl, manual, 0.036)).landmarks
      : manual;
    const proj = vp.projectLandmarksTo3D(finalManual, bounds);
    updateRig((prev) => ({
      ...prev,
      snapshotDataUrl: snap.dataUrl,
      snapshotBounds: bounds,
      landmarks: finalManual,
      slitAnchor3D: proj?.anchor ?? prev.slitAnchor3D,
      slitNormal3D: proj?.normal ?? prev.slitNormal3D,
      slitWidth3D: proj?.width ?? prev.slitWidth3D,
      slitCurve3D: proj?.curve3D ?? prev.slitCurve3D,
    }));
    setShowSlitGuide(true);
    vp.setCameraPreset('face');
    setActivePreset('face');
    setTraceMessage('Manual guides loaded. Drag the smooth curve or use the 3D freehand marker to trace directly.');
  };

  const handleOpenFullPageTracer = async () => {
    const vp = viewportRef.current;
    if (!vp || !rig) return;
    const snap = vp.captureFrontSnapshot(1024);
    if (!snap) {
      setTraceMessage('Unable to capture high-resolution face snapshot.');
      return;
    }
    const bounds = {
      center: snap.center,
      width: snap.width,
      height: snap.height,
      camZ: snap.camZ,
    };
    let initial = rig.landmarks;
    if (!initial) {
      const manual = createDefaultManualLandmarks();
      initial = autoSnapCrease
        ? (await snapSlitToLipCreaseSafe(snap.dataUrl, manual, 0.036)).landmarks
        : manual;
      const proj = vp.projectLandmarksTo3D(initial, bounds);
      updateRig((prev) => ({
        ...prev,
        snapshotDataUrl: snap.dataUrl,
        snapshotBounds: bounds,
        landmarks: initial!,
        slitAnchor3D: proj?.anchor ?? prev.slitAnchor3D,
        slitNormal3D: proj?.normal ?? prev.slitNormal3D,
        slitWidth3D: proj?.width ?? prev.slitWidth3D,
        slitCurve3D: proj?.curve3D ?? prev.slitCurve3D,
      }));
    }
    setFullPageSnap({ dataUrl: snap.dataUrl, bounds });
    setFullPageTracerOpen(true);
  };

  const handleApplyFullPageTrace = (next: FaceLandmarks2D) => {
    const vp = viewportRef.current;
    const bounds = fullPageSnap?.bounds ?? rig?.snapshotBounds;
    const proj = vp ? vp.projectLandmarksTo3D(next, bounds) : null;
    updateRig((prev) => ({
      ...prev,
      landmarks: next,
      snapshotDataUrl: fullPageSnap?.dataUrl ?? prev.snapshotDataUrl,
      snapshotBounds: bounds ?? prev.snapshotBounds,
      slitAnchor3D: proj?.anchor ?? prev.slitAnchor3D,
      slitNormal3D: proj?.normal ?? prev.slitNormal3D,
      slitWidth3D: proj?.width ?? prev.slitWidth3D,
      slitCurve3D: proj?.curve3D ?? prev.slitCurve3D,
    }));
    setFullPageTracerOpen(false);
    setShowSlitGuide(true);
    vp?.setCameraPreset('mouth');
    setActivePreset('mouth');
    setTraceMessage('Applied Upper Lip, Lower Lip, and Opening crease from full-page tracer.');
  };

  const handleSelectMouthShape = (shape: PuppetMouthShape) => {
    const nextJaw = SHAPE_METRICS[shape].jawContribution;
    const nextPose: BonePoseState = {
      ...activePose,
      activeShape: shape,
      jawOpen: nextJaw,
    };
    setActivePose(nextPose);
    updateRig((prev) => ({ ...prev, lastShape: shape }));
  };

  const handleCameraPreset = (preset: CameraPreset) => {
    setActivePreset(preset);
    if (preset === 'cutaway') {
      setShowCutaway(true);
      setShowSlitGuide(true);
    } else if (preset !== 'profile') {
      setShowCutaway(false);
    }
    viewportRef.current?.setCameraPreset(preset);
  };

  const handleVerifyCloseUps = async () => {
    const vp = viewportRef.current;
    if (!vp || !activeRecord) return;
    setExportNotice(null);
    const frames = vp.captureAllMouthCloseUps();
    setVerifyFrames(frames);
    const blob = await renderVerificationSheetBlob(frames, activeRecord.name);
    if (verifySheetUrl) URL.revokeObjectURL(verifySheetUrl);
    setVerifySheetUrl(URL.createObjectURL(blob));
    vp.setCameraPreset('mouth');
    setActivePreset('mouth');
  };

  const handleVerifyFrontProfile = async () => {
    const vp = viewportRef.current;
    if (!vp || !activeRecord) return;
    setExportNotice(null);
    const shots = vp.captureFrontProfileVerification();
    if (shots.length === 0) return;
    const blob = await renderFrontProfileVerificationBlob(shots, activeRecord.name);
    if (fpSheetUrl) URL.revokeObjectURL(fpSheetUrl);
    setFpSheetUrl(URL.createObjectURL(blob));
  };

  const handleVerifyMultiAngleOpen = async () => {
    const vp = viewportRef.current;
    if (!vp || !activeRecord) return;
    setExportNotice(null);
    const shots = vp.captureMultiAngleOpenRow();
    if (!shots) return;
    const blob = await renderMultiAngleOpenSheetBlob(shots, activeRecord.name);
    if (multiOpenSheetUrl) URL.revokeObjectURL(multiOpenSheetUrl);
    setMultiOpenSheetUrl(URL.createObjectURL(blob));
  };

  const handleVerifyAllModels = async () => {
    const vp = viewportRef.current;
    if (!vp || models.length === 0) return;
    setBusyBatch(true);
    setExportNotice(null);
    const originalId = activeRecord?.id ?? null;
    let lastMountedId = originalId;
    try {
      const rows: BatchFrontProfileRow[] = [];
      for (const item of models) {
        const rec = modelCacheRef.current.get(item.id) ?? (await getStoredModel(item.id));
        if (!rec) continue;
        await mountStoredRecord(rec);
        lastMountedId = rec.id;
        // Allow Three.js scene, mandible hinge, eyelid shells, and mouth pocket to settle
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 260))),
        );
        const shot = viewportRef.current?.captureClosedOpenWideFrontProfileRow();
        if (shot) {
          rows.push({ name: rec.name, ...shot });
        }
      }
      if (rows.length > 0) {
        const blob = await renderBatchFrontProfileBlob(rows);
        if (batchSheetUrl) URL.revokeObjectURL(batchSheetUrl);
        setBatchSheetUrl(URL.createObjectURL(blob));
        setExportNotice(`Verified Closed / Open / Wide (Front + Profile) across ${rows.length} model${rows.length === 1 ? '' : 's'}.`);
      }
    } catch (err) {
      setExportNotice(`Batch verification failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (originalId && originalId !== lastMountedId) {
        const orig = modelCacheRef.current.get(originalId) ?? (await getStoredModel(originalId));
        if (orig) await mountStoredRecord(orig);
      }
      setBusyBatch(false);
    }
  };

  const handleExportGLB = async () => {
    const root = viewportRef.current?.getExportRoot();
    if (!root || !activeRecord) return;
    setBusyExport(true);
    setExportNotice(null);
    try {
      await downloadRiggedGLB(root, activeRecord.name);
      setExportNotice(`Exported ${activeRecord.name}_rigged.glb (zero morph targets, head/neck/jaw bones + 6 puppet mouth shapes).`);
    } catch (err) {
      setExportNotice(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyExport(false);
    }
  };

  const handleExportZip = async () => {
    const root = viewportRef.current?.getExportRoot();
    const vp = viewportRef.current;
    if (!root || !vp || !activeRecord || !rig) return;
    setBusyExport(true);
    setExportNotice(null);
    try {
      const frames =
        Object.keys(verifyFrames).length > 0 ? verifyFrames : vp.captureAllMouthCloseUps();
      if (Object.keys(verifyFrames).length === 0) setVerifyFrames(frames);
      await downloadProjectZip(activeRecord, rig, root, frames);
      setExportNotice(`Exported ${activeRecord.name}_slitrig_project.zip with rigged GLB, rig config, original model, and close-up sheet.`);
    } catch (err) {
      setExportNotice(`ZIP export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyExport(false);
    }
  };

  const navTabs: { id: RigTab; label: string }[] = [
    { id: 'models', label: 'Models' },
    { id: 'trace', label: 'Trace' },
    { id: 'mouth', label: 'Mouth' },
    { id: 'mocap', label: 'Mocap' },
    { id: 'export', label: 'Export' },
  ];

  const presets: { id: CameraPreset; label: string }[] = [
    { id: 'full', label: 'Full' },
    { id: 'face', label: 'Face' },
    { id: 'mouth', label: 'Close-Up' },
    { id: 'profile', label: 'Profile' },
    { id: 'cutaway', label: 'Cutaway' },
  ];

  return (
    <div
      className="flex flex-col w-screen h-screen bg-[#0d0f12] text-[#f1f5f9] overflow-hidden select-none"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        handleFiles(e.dataTransfer.files);
      }}
    >
      {/* Hidden universal model upload input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".glb,.gltf,.fbx,.zip"
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Top Bar — clean single-row 3-zone contract */}
      <header className="h-13 shrink-0 flex items-center justify-between gap-8 px-5 bg-[#12151b] border-b border-white/8 z-20">
        <span className="text-[16px] font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          SlitRig
        </span>

        <nav className="flex items-center gap-6 text-[13px] font-medium">
          {navTabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                setDrawerOpen(true);
                if (item.id !== 'trace') setTraceTarget(null);
              }}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                tab === item.id
                  ? 'text-amber-400 border-amber-400'
                  : 'text-slate-400 border-transparent hover:text-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0d0f12] text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
        >
          <Upload className="w-3.5 h-3.5" />
          Upload Model
        </button>
      </header>

      {/* Main Workbench Area */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Central Unobstructed 3D Viewport */}
        <main className="flex-1 min-w-0 relative bg-[#0f1217]">
          <Viewport3D
            ref={viewportRef}
            loadedModel={loadedModel}
            rig={rig}
            showWireframe={showWireframe}
            showSkeleton={showSkeleton}
            showCutaway={showCutaway}
            showSlitGuide={showSlitGuide}
            activePose={activePose}
            traceTarget={traceTarget}
            onFreehandTrace3D={handleFreehandTrace3D}
            onWebGLContextLost={() => setContextLost(true)}
          />

          {/* Active 3D surface marker tracing banner (only visible while drawing) */}
          {traceTarget && loadedModel && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-3 px-3.5 py-1.5 rounded-lg bg-[#15181e] border border-amber-500/45 text-xs text-slate-200 shadow-lg">
              <PenTool className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="whitespace-nowrap">
                Drawing{' '}
                <strong className="text-amber-300">
                  {traceTarget === 'lip'
                    ? 'Lip Crease'
                    : traceTarget === 'leftEye'
                      ? 'Left Eyelid'
                      : 'Right Eyelid'}
                </strong>{' '}
                · Drag on face surface · Ctrl or right-drag to orbit
              </span>
              <button
                type="button"
                onClick={() => setTraceTarget(null)}
                className="px-2 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-[#0d0f12] text-[11px] font-semibold"
              >
                Done
              </button>
            </div>
          )}

          {/* WebGL lost notice */}
          {contextLost && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#0d0f12]/90 z-30 p-6 text-center">
              <div className="max-w-sm">
                <h2 className="text-base font-semibold text-white mb-1">WebGL Context Lost</h2>
                <p className="text-xs text-slate-400 mb-3">
                  The browser reclaimed the 3D graphics context. Reload the page to restore your saved models.
                </p>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="px-4 py-2 rounded-lg bg-amber-500 text-[#0d0f12] text-xs font-semibold"
                >
                  Reload Studio
                </button>
              </div>
            </div>
          )}

          {/* Clean Empty State (ZERO stock models) */}
          {!loadedModel && !loadingText && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none p-6">
              <div className="pointer-events-auto max-w-md w-full rounded-xl bg-[#141820]/95 border border-white/10 p-7 text-center shadow-2xl">
                <div className="w-11 h-11 rounded-lg bg-amber-500/12 border border-amber-500/25 flex items-center justify-center mx-auto mb-4">
                  <Upload className="w-5 h-5 text-amber-400" />
                </div>
                <h1 className="text-lg font-semibold text-white tracking-tight mb-1.5">
                  Upload a 3D Model to Begin
                </h1>
                <p className="text-xs text-slate-400 leading-relaxed mb-5">
                  Drop any <span className="font-mono text-slate-200">.glb</span>,{' '}
                  <span className="font-mono text-slate-200">.fbx</span>, or{' '}
                  <span className="font-mono text-slate-200">.zip</span> archive here. No stock models are bundled.
                  Uploaded rigs stay saved locally in your browser.
                </p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full py-2.5 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0d0f12] text-xs font-semibold transition-colors"
                >
                  Choose GLB, FBX, or ZIP File
                </button>
              </div>
            </div>
          )}

          {/* Drag-and-drop overlay */}
          {dragOver && (
            <div className="absolute inset-0 bg-amber-500/12 border-2 border-dashed border-amber-400 z-40 flex items-center justify-center pointer-events-none">
              <div className="px-5 py-3 rounded-lg bg-[#0d0f12] border border-amber-400 text-sm font-medium text-amber-300">
                Drop GLB, FBX, or ZIP to import & persist
              </div>
            </div>
          )}

          {/* Loading overlay */}
          {loadingText && (
            <div className="absolute inset-0 bg-[#0d0f12]/75 z-30 flex items-center justify-center">
              <div className="px-4 py-2.5 rounded-lg bg-[#15181e] border border-white/10 text-xs font-medium text-slate-200">
                {loadingText}
              </div>
            </div>
          )}

          {/* Top-left quiet active model metadata (unboxed, zero pills) */}
          {activeRecord && (
            <div className="absolute top-3 left-4 pointer-events-none flex items-center gap-2 text-xs text-slate-300">
              <span className="font-medium text-white truncate max-w-[200px]">{activeRecord.name}</span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="font-mono text-slate-400">{activeRecord.format.toUpperCase()}</span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="font-mono text-amber-400">{MOUTH_SHAPE_LABELS[activePose.activeShape]}</span>
              {rig && rig.detectedMorphCount > 0 && (
                <>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span className="text-slate-400">{rig.detectedMorphCount} morphs stripped</span>
                </>
              )}
            </div>
          )}

          {/* Top-right viewport utility toggles */}
          <div className="absolute top-3 right-3 flex items-center gap-1.5 z-10">
            {loadedModel && (
              <>
                <button
                  type="button"
                  onClick={() => setShowSlitGuide((v) => !v)}
                  className={`p-1.5 rounded-md border text-xs transition-colors ${
                    showSlitGuide
                      ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                      : 'bg-[#15181e] border-white/10 text-slate-400 hover:text-white'
                  }`}
                  title="Toggle lip slit guide"
                >
                  <Scissors className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowCutaway((v) => !v)}
                  className={`p-1.5 rounded-md border text-xs transition-colors ${
                    showCutaway
                      ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                      : 'bg-[#15181e] border-white/10 text-slate-400 hover:text-white'
                  }`}
                  title="Toggle pocket cutaway"
                >
                  <Layers className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowSkeleton((v) => !v)}
                  className={`p-1.5 rounded-md border text-xs transition-colors ${
                    showSkeleton
                      ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                      : 'bg-[#15181e] border-white/10 text-slate-400 hover:text-white'
                  }`}
                  title="Toggle bone skeleton helper"
                >
                  <Bone className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowWireframe((v) => !v)}
                  className={`p-1.5 rounded-md border text-xs transition-colors ${
                    showWireframe
                      ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                      : 'bg-[#15181e] border-white/10 text-slate-400 hover:text-white'
                  }`}
                  title="Toggle wireframe"
                >
                  <Grid2x2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => viewportRef.current?.resetView()}
                  className="p-1.5 rounded-md bg-[#15181e] border border-white/10 text-slate-400 hover:text-white transition-colors"
                  title="Reset orbit view"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              className="p-1.5 rounded-md bg-[#15181e] border border-white/10 text-slate-300 hover:text-white transition-colors"
              title={drawerOpen ? 'Collapse inspector' : 'Expand inspector'}
            >
              {drawerOpen ? <PanelRightClose className="w-3.5 h-3.5" /> : <PanelRightOpen className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* Bottom-center quick camera preset & mouth swap strip */}
          {loadedModel && (
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 z-10 max-w-[96%]">
              <div className="flex items-center gap-0.5 p-1 rounded-lg bg-[#15181e] border border-white/10">
                {presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleCameraPreset(p.id)}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
                      activePreset === p.id
                        ? 'bg-[#28303e] text-amber-400'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="hidden xl:flex items-center gap-0.5 p-1 rounded-lg bg-[#15181e] border border-white/10">
                {PUPPET_MOUTH_SHAPES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => handleSelectMouthShape(s)}
                    className={`px-2 py-1 rounded text-[11px] font-mono whitespace-nowrap transition-colors ${
                      activePose.activeShape === s
                        ? 'bg-amber-500 text-[#0d0f12] font-semibold'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {MOUTH_SHAPE_LABELS[s]}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Error toast */}
          {errorMsg && (
            <div className="absolute top-12 left-4 right-16 max-w-lg p-3 rounded-lg bg-red-950/92 border border-red-500/40 text-xs text-red-100 z-30 flex items-start justify-between gap-3">
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-red-300 hover:text-white shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
        </main>

        {/* Collapsible Right Inspector Panel (solid dark slate, zero viewport overlap) */}
        {drawerOpen && (
          <aside className="w-[348px] shrink-0 bg-[#14171d] border-l border-white/8 flex flex-col min-h-0 overflow-hidden">
            <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4 select-text">
              {/* TAB: MODELS */}
              {tab === 'models' && (
                <div className="flex flex-col gap-4">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Uploaded Models</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Saved persistently in browser storage. Zero stock models bundled.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border border-dashed border-white/20 hover:border-amber-400/60 bg-[#0d0f12] text-xs font-medium text-slate-200 transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5 text-amber-400" />
                    Add GLB, FBX, or ZIP
                  </button>

                  {models.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500 border-t border-white/8">
                      No models uploaded yet.
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {models.map((item) => {
                        const isActive = activeRecord?.id === item.id;
                        return (
                          <div
                            key={item.id}
                            className={`flex items-center gap-3 p-2 rounded-lg border transition-colors cursor-pointer ${
                              isActive
                                ? 'bg-[#1f242f] border-amber-500/45'
                                : 'bg-[#0f1217] border-white/8 hover:border-white/20'
                            }`}
                            onClick={() => handleSelectModel(item.id)}
                          >
                            <div className="w-11 h-11 rounded bg-[#181c24] border border-white/8 overflow-hidden shrink-0 flex items-center justify-center">
                              {item.thumbnailDataUrl ? (
                                <img
                                  src={item.thumbnailDataUrl}
                                  alt={item.name}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <span className="font-mono text-[10px] text-slate-500 uppercase">
                                  {item.format}
                                </span>
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-medium text-white truncate">
                                {item.name}
                              </div>
                              <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                                {item.format.toUpperCase()} · {formatBytes(item.sizeBytes)}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteModel(item.id);
                              }}
                              className="p-1.5 rounded text-slate-500 hover:text-red-400 hover:bg-white/5 transition-colors"
                              title="Delete model"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {models.length > 0 && rig && (
                    <div className="flex flex-col gap-1.5">
                      <button
                        type="button"
                        onClick={handleBatchAutoOrientAll}
                        disabled={busyBatch}
                        className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] disabled:opacity-50 border border-white/15 text-xs font-medium text-white transition-colors"
                      >
                        <Compass className="w-3.5 h-3.5 text-amber-400" />
                        {busyBatch ? 'Processing all models...' : 'Batch Auto-Orient & Trace All Models'}
                      </button>
                      {models.length > 1 && (
                        <button
                          type="button"
                          onClick={handleApplySettingsToAll}
                          disabled={busyBatch}
                          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 border border-amber-500/35 text-xs font-medium text-amber-300 transition-colors"
                        >
                          <CheckCheck className="w-3.5 h-3.5" />
                          {busyBatch ? 'Applying...' : 'Apply Rig Settings to All Models'}
                        </button>
                      )}
                      {batchNotice && (
                        <div className="text-[11px] text-emerald-300 leading-snug">{batchNotice}</div>
                      )}
                    </div>
                  )}

                  {/* Active Model Alignment & Bone Mapping */}
                  {loadedModel && rig && (
                    <div className="pt-3 border-t border-white/10 flex flex-col gap-3">
                      <div className="text-xs font-semibold text-white">Model Facing & Bone Rig</div>

                      <label className="flex flex-col gap-1 text-xs">
                        <div className="flex justify-between text-slate-400">
                          <span>Front rotation (Y)</span>
                          <span className="font-mono tabular-nums text-slate-200">
                            {rig.frontRotationYDeg}°
                          </span>
                        </div>
                        <input
                          type="range"
                          min="-180"
                          max="180"
                          step="15"
                          value={rig.frontRotationYDeg}
                          onChange={(e) =>
                            updateRig((prev) => ({
                              ...prev,
                              frontRotationYDeg: Number(e.target.value),
                            }))
                          }
                          className="studio-slider"
                        />
                      </label>

                      <div className="text-[11px] text-slate-400 leading-relaxed">
                        Only <span className="text-slate-200 font-medium">Head</span>,{' '}
                        <span className="text-slate-200 font-medium">Neck</span>, and{' '}
                        <span className="text-slate-200 font-medium">Jaw</span> bones are driven.
                        All face morphs ({rig.detectedMorphCount} detected) are locked and stripped.
                      </div>

                      <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                        <span>Use synthetic 3-bone rig</span>
                        <input
                          type="checkbox"
                          checked={rig.boneMap.useSyntheticBones}
                          onChange={(e) =>
                            updateRig((prev) => ({
                              ...prev,
                              boneMap: { ...prev.boneMap, useSyntheticBones: e.target.checked },
                            }))
                          }
                          className="accent-amber-500"
                        />
                      </label>

                      {!rig.boneMap.useSyntheticBones && (
                        <div className="flex flex-col gap-2 text-xs">
                          {(['head', 'neck', 'jaw'] as const).map((slot) => (
                            <label key={slot} className="flex flex-col gap-1">
                              <span className="text-slate-400 capitalize">{slot} bone</span>
                              <select
                                value={rig.boneMap[slot] ?? ''}
                                onChange={(e) =>
                                  updateRig((prev) => ({
                                    ...prev,
                                    boneMap: {
                                      ...prev.boneMap,
                                      [slot]: e.target.value || null,
                                    },
                                  }))
                                }
                                className="rounded-lg bg-[#0d0f12] border border-white/10 px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-amber-500/60"
                              >
                                <option value="">None (synthetic fallback)</option>
                                {loadedModel.boneNames.map((name) => (
                                  <option key={name} value={name}>
                                    {name}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* TAB: TRACE (3D Freehand Surface Marker + MediaPipe Detector + Slit Tracer) */}
              {tab === 'trace' && (
                <div className="flex flex-col gap-4">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Lip & Eye Tracer</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Draw freehand directly on the 3D close-up face (no control points). Strokes wrap tightly onto the curved surface.
                    </p>
                  </div>

                  {!loadedModel || !rig ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      Upload a model first to run landmark detection and trace lips and eyelids.
                    </div>
                  ) : (
                    <>
                      {/* 3D Freehand Surface Marker Controls */}
                      <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-[#0d0f12] border border-white/10">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                            <PenTool className="w-3.5 h-3.5 text-amber-400" />
                            3D Freehand Surface Marker
                          </span>
                          {traceTarget && (
                            <button
                              type="button"
                              onClick={() => setTraceTarget(null)}
                              className="text-[11px] font-medium text-amber-400 hover:text-amber-300"
                            >
                              Done
                            </button>
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(
                            [
                              ['lip', 'Lip Crease'],
                              ['leftEye', 'Left Eye'],
                              ['rightEye', 'Right Eye'],
                            ] as const
                          ).map(([target, label]) => {
                            const active = traceTarget === target;
                            return (
                              <button
                                key={target}
                                type="button"
                                onClick={() => {
                                  const next = active ? null : target;
                                  setTraceTarget(next);
                                  if (next) {
                                    setShowSlitGuide(true);
                                    const preset: CameraPreset = next === 'lip' ? 'mouth' : 'face';
                                    viewportRef.current?.setCameraPreset(preset);
                                    setActivePreset(preset);
                                  }
                                }}
                                className={`py-1.5 px-2 rounded text-[11px] font-medium transition-colors border ${
                                  active
                                    ? target === 'lip'
                                      ? 'bg-amber-500 text-[#0d0f12] border-amber-400 font-semibold'
                                      : 'bg-emerald-500 text-[#0d0f12] border-emerald-400 font-semibold'
                                    : 'bg-[#1a1f28] border-white/10 text-slate-200 hover:border-white/25'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                        <p className="text-[10px] text-slate-400 leading-snug">
                          Drag across the lip opening or eyelid line. Hold <span className="font-mono text-slate-200">Ctrl</span> or right-drag to orbit while tracing.
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={handleAutoOrientAndTrace}
                        disabled={orientingModel || detectingLandmarks}
                        className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] disabled:opacity-50 border border-amber-500/35 text-amber-300 text-xs font-semibold transition-colors"
                      >
                        <Compass className="w-3.5 h-3.5 text-amber-400" />
                        {orientingModel ? 'Detecting Front / 3/4 / Profile...' : 'Auto-Orient Upright & Trace Front'}
                      </button>

                      {angleViews && (
                        <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-[#0d0f12] border border-white/10">
                          <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                            <span>ORIENTATION VERIFY</span>
                            {detectedViewLabel && (
                              <span className="text-emerald-300">{detectedViewLabel}</span>
                            )}
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            {(
                              [
                                ['front', 'FRONT'],
                                ['threeQuarter', '3/4'],
                                ['profile', 'PROFILE'],
                              ] as const
                            ).map(([k, lbl]) => (
                              <div key={k} className="rounded overflow-hidden border border-white/10 bg-[#15181e]">
                                <img src={angleViews[k]} alt={`${lbl} orientation check`} className="w-full aspect-square object-cover block" />
                                <div className="text-[9px] font-mono text-center text-slate-300 py-0.5">{lbl}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={handleRunMediaPipeTrace}
                          disabled={detectingLandmarks}
                          className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-[#0d0f12] text-xs font-semibold transition-colors"
                        >
                          <ScanFace className="w-3.5 h-3.5" />
                          {detectingLandmarks ? 'Detecting...' : 'Detect Landmarks'}
                        </button>
                        <button
                          type="button"
                          onClick={handlePlaceManualGuides}
                          className="py-2 px-2.5 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] border border-white/10 text-slate-200 text-xs font-medium transition-colors"
                        >
                          Manual Guides
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={handleSnapToCrease}
                        disabled={!rig.snapshotDataUrl || !rig.landmarks}
                        className="flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] disabled:opacity-40 border border-white/10 text-amber-300 text-xs font-medium transition-colors"
                      >
                        <Scissors className="w-3.5 h-3.5" />
                        Snap Slit to Lip Crease (Safe)
                      </button>

                      <label className="flex items-center justify-between text-[11px] text-slate-400 cursor-pointer px-0.5">
                        <span>Auto-snap on detect (skips mustaches)</span>
                        <input
                          type="checkbox"
                          checked={autoSnapCrease}
                          onChange={(e) => setAutoSnapCrease(e.target.checked)}
                          className="accent-amber-500"
                        />
                      </label>

                      <button
                        type="button"
                        onClick={handleOpenFullPageTracer}
                        className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 text-xs font-semibold transition-colors"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                        Open Full-Page Lip Tracer
                      </button>

                      {traceMessage && (
                        <div className="p-2.5 rounded-lg bg-[#1b2029] border border-white/10 text-[11px] text-slate-300 leading-relaxed">
                          {traceMessage}
                        </div>
                      )}

                      {rig.snapshotDataUrl && rig.landmarks ? (
                        <LipTracerCanvas
                          snapshotDataUrl={rig.snapshotDataUrl}
                          landmarks={rig.landmarks}
                          onChange={handleLandmarksDragChange}
                          onExpandFullPage={handleOpenFullPageTracer}
                        />
                      ) : (
                        <div className="p-5 rounded-lg bg-[#0d0f12] border border-dashed border-white/15 text-center text-xs text-slate-400 leading-relaxed">
                          Click <strong className="text-slate-200">Detect Landmarks</strong> to capture a front face snapshot and trace eyes, brows, nose, and lips automatically.
                        </div>
                      )}

                      {/* Direct 3D fine-tune sliders */}
                      <div className="pt-3 border-t border-white/10 flex flex-col gap-2.5 text-xs">
                        <div className="font-semibold text-slate-200">3D Slit Surface Tuning</div>
                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between text-slate-400">
                            <span>Surface offset</span>
                            <span className="font-mono tabular-nums text-slate-200">
                              {(rig.mouthStyle.depthOffset * 1000).toFixed(1)} mm
                            </span>
                          </div>
                          <input
                            type="range"
                            min="-0.02"
                            max="0.025"
                            step="0.001"
                            value={rig.mouthStyle.depthOffset}
                            onChange={(e) =>
                              updateRig((prev) => ({
                                ...prev,
                                mouthStyle: { ...prev.mouthStyle, depthOffset: Number(e.target.value) },
                              }))
                            }
                            className="studio-slider"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between text-slate-400">
                            <span>Slit width scale</span>
                            <span className="font-mono tabular-nums text-slate-200">
                              {rig.mouthStyle.widthScale.toFixed(2)}×
                            </span>
                          </div>
                          <input
                            type="range"
                            min="0.5"
                            max="1.8"
                            step="0.02"
                            value={rig.mouthStyle.widthScale}
                            onChange={(e) =>
                              updateRig((prev) => ({
                                ...prev,
                                mouthStyle: { ...prev.mouthStyle, widthScale: Number(e.target.value) },
                              }))
                            }
                            className="studio-slider"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between text-slate-400">
                            <span>Lip arc curvature</span>
                            <span className="font-mono tabular-nums text-slate-200">
                              {rig.mouthStyle.curveBend.toFixed(2)}
                            </span>
                          </div>
                          <input
                            type="range"
                            min="-0.6"
                            max="0.6"
                            step="0.02"
                            value={rig.mouthStyle.curveBend}
                            onChange={(e) =>
                              updateRig((prev) => ({
                                ...prev,
                                mouthStyle: { ...prev.mouthStyle, curveBend: Number(e.target.value) },
                              }))
                            }
                            className="studio-slider"
                          />
                        </label>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* TAB: MOUTH (Discrete Puppet Shape Library + Slit-and-Pocket Config) */}
              {tab === 'mouth' && (
                <div className="flex flex-col gap-4">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Puppet Mouth Library</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Discrete shape swaps with zero face morphs. Click any shape to preview close-up.
                    </p>
                  </div>

                  {!loadedModel || !rig ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      Upload a model to configure puppet mouth shapes.
                    </div>
                  ) : (
                    <>
                      {/* 6 Discrete Mouth Shape Swap Buttons */}
                      <div className="grid grid-cols-3 gap-2">
                        {PUPPET_MOUTH_SHAPES.map((shape) => {
                          const isActive = activePose.activeShape === shape;
                          return (
                            <button
                              key={shape}
                              type="button"
                              onClick={() => handleSelectMouthShape(shape)}
                              className={`flex flex-col items-center gap-1 p-2 rounded-lg border transition-colors ${
                                isActive
                                  ? 'bg-[#232936] border-amber-500 text-amber-300'
                                  : 'bg-[#0d0f12] border-white/10 text-slate-300 hover:border-white/25'
                              }`}
                            >
                              <MouthShapeIcon shape={shape} active={isActive} />
                              <span className="text-[11px] font-medium">{MOUTH_SHAPE_LABELS[shape]}</span>
                              <span className="text-[9px] font-mono text-slate-500 truncate max-w-full">
                                {MOUTH_SHAPE_HINTS[shape]}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      {/* Mode Switch */}
                      <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0d0f12] border border-white/10">
                        <button
                          type="button"
                          onClick={() =>
                            updateRig((prev) => ({
                              ...prev,
                              mouthStyle: { ...prev.mouthStyle, mode: 'slit-and-pocket' },
                            }))
                          }
                          className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                            rig.mouthStyle.mode === 'slit-and-pocket'
                              ? 'bg-[#232934] text-amber-400'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Slit & Pocket
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateRig((prev) => ({
                              ...prev,
                              mouthStyle: { ...prev.mouthStyle, mode: 'swap-only' },
                            }))
                          }
                          className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                            rig.mouthStyle.mode === 'swap-only'
                              ? 'bg-[#232934] text-amber-400'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Swap Only
                        </button>
                      </div>

                      {/* Pocket & Proportions */}
                      <div className="flex flex-col gap-2.5 text-xs pt-1 border-t border-white/10">
                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between text-slate-300">
                            <span>Opening height</span>
                            <span className="font-mono tabular-nums text-slate-400">
                              {rig.mouthStyle.heightScale.toFixed(2)}×
                            </span>
                          </div>
                          <input
                            type="range"
                            min="0.5"
                            max="1.7"
                            step="0.05"
                            value={rig.mouthStyle.heightScale}
                            onChange={(e) =>
                              updateRig((prev) => ({
                                ...prev,
                                mouthStyle: { ...prev.mouthStyle, heightScale: Number(e.target.value) },
                              }))
                            }
                            className="studio-slider"
                          />
                        </label>

                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between text-slate-300">
                            <span>Pocket cavity depth</span>
                            <span className="font-mono tabular-nums text-slate-400">
                              {(Math.min(rig.mouthStyle.pocketDepth, 0.065) * 1000).toFixed(0)} mm
                            </span>
                          </div>
                          <input
                            type="range"
                            min="0.015"
                            max="0.065"
                            step="0.002"
                            value={Math.min(rig.mouthStyle.pocketDepth, 0.065)}
                            onChange={(e) =>
                              updateRig((prev) => ({
                                ...prev,
                                mouthStyle: { ...prev.mouthStyle, pocketDepth: Number(e.target.value) },
                              }))
                            }
                            className="studio-slider"
                          />
                        </label>

                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between text-slate-300">
                            <span>Max jaw angle (chin-only)</span>
                            <span className="font-mono tabular-nums text-slate-400">
                              {Math.min(rig.mouthStyle.jawOpenAngleDeg, 20)}°
                            </span>
                          </div>
                          <input
                            type="range"
                            min="2"
                            max="20"
                            step="1"
                            value={Math.min(rig.mouthStyle.jawOpenAngleDeg, 20)}
                            onChange={(e) =>
                              updateRig((prev) => ({
                                ...prev,
                                mouthStyle: { ...prev.mouthStyle, jawOpenAngleDeg: Number(e.target.value) },
                              }))
                            }
                            className="studio-slider"
                          />
                        </label>

                        <label className="flex items-center justify-between text-slate-300 cursor-pointer pt-1">
                          <span>Smooth chin drop (no cut)</span>
                          <input
                            type="checkbox"
                            checked={rig.mouthStyle.mandibleHingeEnabled !== false}
                            onChange={(e) =>
                              updateRig((prev) => ({
                                ...prev,
                                mouthStyle: {
                                  ...prev.mouthStyle,
                                  mandibleHingeEnabled: e.target.checked,
                                },
                              }))
                            }
                            className="accent-amber-500"
                          />
                        </label>

                        <label className="flex items-center justify-between text-slate-300 cursor-pointer pt-1">
                          <span>Carved mouth-hole stencil</span>
                          <input
                            type="checkbox"
                            checked={rig.mouthStyle.useStencilCutout}
                            onChange={(e) =>
                              updateRig((prev) => ({
                                ...prev,
                                mouthStyle: { ...prev.mouthStyle, useStencilCutout: e.target.checked },
                              }))
                            }
                            className="accent-amber-500"
                          />
                        </label>
                      </div>

                      {/* Interior pocket colors (no false lips, no rim geometry, no tongue) */}
                      <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/10 text-[11px]">
                        {(
                          [
                            ['cavityColor', 'Pocket dark'],
                            ['teethColor', 'Teeth enamel'],
                          ] as const
                        ).map(([key, label]) => (
                          <label
                            key={key}
                            className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#0d0f12] border border-white/10 text-slate-300 cursor-pointer"
                          >
                            <span>{label}</span>
                            <input
                              type="color"
                              value={rig.mouthStyle[key]}
                              onChange={(e) =>
                                updateRig((prev) => ({
                                  ...prev,
                                  mouthStyle: { ...prev.mouthStyle, [key]: e.target.value },
                                }))
                              }
                              className="w-5 h-4 rounded border-0 bg-transparent cursor-pointer"
                            />
                          </label>
                        ))}
                      </div>

                      {/* Manual jaw & head bone test sliders */}
                      <div className="flex flex-col gap-2 pt-2 border-t border-white/10 text-xs">
                        <div className="font-semibold text-slate-200">Test Head / Neck / Jaw Bones</div>
                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between text-slate-400">
                            <span>Jaw open test</span>
                            <span className="font-mono tabular-nums text-slate-200">
                              {Math.round(activePose.jawOpen * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min="0"
                            max="1"
                            step="0.02"
                            value={activePose.jawOpen}
                            onChange={(e) => {
                              const j = Number(e.target.value);
                              const shape: PuppetMouthShape =
                                j < 0.08 ? 'closed' : j < 0.34 ? 'small' : j < 0.52 ? 'wide' : 'open';
                              setActivePose((prev) => ({ ...prev, jawOpen: j, activeShape: shape }));
                            }}
                            className="studio-slider"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between text-slate-400">
                            <span>Head yaw</span>
                            <span className="font-mono tabular-nums text-slate-200">
                              {Math.round((activePose.headYaw * 180) / Math.PI)}°
                            </span>
                          </div>
                          <input
                            type="range"
                            min="-0.7"
                            max="0.7"
                            step="0.02"
                            value={activePose.headYaw}
                            onChange={(e) =>
                              setActivePose((prev) => ({ ...prev, headYaw: Number(e.target.value) }))
                            }
                            className="studio-slider"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between text-slate-400">
                            <span>Head pitch</span>
                            <span className="font-mono tabular-nums text-slate-200">
                              {Math.round((activePose.headPitch * 180) / Math.PI)}°
                            </span>
                          </div>
                          <input
                            type="range"
                            min="-0.45"
                            max="0.45"
                            step="0.02"
                            value={activePose.headPitch}
                            onChange={(e) =>
                              setActivePose((prev) => ({ ...prev, headPitch: Number(e.target.value) }))
                            }
                            className="studio-slider"
                          />
                        </label>
                      </div>

                      {/* Eyelid blink & squint rig controls */}
                      <div className="flex flex-col gap-2 pt-2 border-t border-white/10 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-200">Eyelid Blink & Squint</span>
                          <label className="flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
                            <span>Skin</span>
                            <input
                              type="color"
                              value={rig.eyelidColor ?? rig.mouthStyle.collarColor}
                              onChange={(e) =>
                                updateRig((prev) => ({ ...prev, eyelidColor: e.target.value }))
                              }
                              className="w-5 h-4 rounded border-0 bg-transparent cursor-pointer"
                            />
                          </label>
                        </div>
                        {(
                          [
                            ['leftBlink', 'Left blink'],
                            ['rightBlink', 'Right blink'],
                            ['squint', 'Squint'],
                          ] as const
                        ).map(([key, label]) => (
                          <label key={key} className="flex flex-col gap-1">
                            <div className="flex justify-between text-slate-400">
                              <span>{label}</span>
                              <span className="font-mono tabular-nums text-slate-200">
                                {Math.round((activePose[key] ?? 0) * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min="0"
                              max="1"
                              step="0.02"
                              value={activePose[key] ?? 0}
                              onChange={(e) =>
                                setActivePose((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                              }
                              className="studio-slider"
                            />
                          </label>
                        ))}
                      </div>

                      {/* Tear-free Brow, Cheek, Nose Muscles & Pupil Gaze */}
                      <div className="flex flex-col gap-2 pt-2 border-t border-white/10 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-200">Face Muscles, Brows & Pupils</span>
                          <label className="flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
                            <span>Iris</span>
                            <input
                              type="color"
                              value={rig.irisColor ?? '#4a3525'}
                              onChange={(e) =>
                                updateRig((prev) => ({ ...prev, irisColor: e.target.value }))
                              }
                              className="w-5 h-4 rounded border-0 bg-transparent cursor-pointer"
                            />
                          </label>
                        </div>

                        <label className="flex items-center justify-between text-slate-300 cursor-pointer">
                          <span>3D brow & face muscles</span>
                          <input
                            type="checkbox"
                            checked={rig.enableFaceMuscles !== false}
                            onChange={(e) =>
                              updateRig((prev) => ({ ...prev, enableFaceMuscles: e.target.checked }))
                            }
                            className="accent-amber-500"
                          />
                        </label>
                        <label className="flex items-center justify-between text-slate-300 cursor-pointer">
                          <span>Pupil & iris gaze overlay</span>
                          <input
                            type="checkbox"
                            checked={rig.enablePupilOverlay !== false}
                            onChange={(e) =>
                              updateRig((prev) => ({ ...prev, enablePupilOverlay: e.target.checked }))
                            }
                            className="accent-amber-500"
                          />
                        </label>

                        {/* One-click microexpression previews */}
                        <div className="grid grid-cols-3 gap-1 pt-0.5">
                          {(
                            [
                              [
                                'Neutral',
                                {
                                  leftBlink: 0, rightBlink: 0, squint: 0, eyeWide: 0,
                                  gazeX: 0, gazeY: 0, pupilDilation: 0.5,
                                  leftBrowRaise: 0, rightBrowRaise: 0, browFurrow: 0,
                                  browArch: 0, cheekRaise: 0, noseScrunch: 0,
                                },
                              ],
                              [
                                'Alert',
                                {
                                  leftBlink: 0, rightBlink: 0, squint: 0, eyeWide: 0.85,
                                  gazeX: 0, gazeY: 0.12, pupilDilation: 0.85,
                                  leftBrowRaise: 0.85, rightBrowRaise: 0.85, browFurrow: 0,
                                  browArch: 0.55, cheekRaise: 0, noseScrunch: 0,
                                },
                              ],
                              [
                                'Focused',
                                {
                                  leftBlink: 0, rightBlink: 0, squint: 0.35, eyeWide: 0,
                                  gazeX: 0, gazeY: 0, pupilDilation: 0.32,
                                  leftBrowRaise: -0.25, rightBrowRaise: -0.25, browFurrow: 0.9,
                                  browArch: -0.35, cheekRaise: 0, noseScrunch: 0.35,
                                },
                              ],
                              [
                                'Skeptical',
                                {
                                  leftBlink: 0, rightBlink: 0, squint: 0.25, eyeWide: 0.25,
                                  gazeX: 0.45, gazeY: 0.1, pupilDilation: 0.48,
                                  leftBrowRaise: 0.9, rightBrowRaise: -0.35, browFurrow: 0.25,
                                  browArch: 0.3, cheekRaise: 0, noseScrunch: 0.15,
                                },
                              ],
                              [
                                'Smile',
                                {
                                  leftBlink: 0, rightBlink: 0, squint: 0.42, eyeWide: 0,
                                  gazeX: 0, gazeY: 0, pupilDilation: 0.65,
                                  leftBrowRaise: 0.25, rightBrowRaise: 0.25, browFurrow: 0,
                                  browArch: 0.15, cheekRaise: 0.9, noseScrunch: 0.18,
                                },
                              ],
                              [
                                'Wink',
                                {
                                  leftBlink: 0.98, rightBlink: 0, squint: 0.35, eyeWide: 0.15,
                                  gazeX: -0.2, gazeY: 0, pupilDilation: 0.58,
                                  leftBrowRaise: -0.2, rightBrowRaise: 0.45, browFurrow: 0,
                                  browArch: 0.2, cheekRaise: 0.55, noseScrunch: 0,
                                },
                              ],
                            ] as const
                          ).map(([label, presetPose]) => (
                            <button
                              key={label}
                              type="button"
                              onClick={() => setActivePose((prev) => ({ ...prev, ...presetPose }))}
                              className="py-1 px-1.5 rounded bg-[#1d222b] hover:bg-[#2a3240] border border-white/10 text-[11px] text-slate-200 transition-colors"
                            >
                              {label}
                            </button>
                          ))}
                        </div>

                        {(
                          [
                            ['leftBrowRaise', 'Left brow', -1, 1, 0],
                            ['rightBrowRaise', 'Right brow', -1, 1, 0],
                            ['browFurrow', 'Brow furrow', 0, 1, 0],
                            ['browArch', 'Brow arch', -1, 1, 0],
                            ['eyeWide', 'Eye wide', 0, 1, 0],
                            ['gazeX', 'Gaze X', -1, 1, 0],
                            ['gazeY', 'Gaze Y', -1, 1, 0],
                            ['pupilDilation', 'Pupil dilation', 0, 1, 0.5],
                            ['cheekRaise', 'Cheek raise', 0, 1, 0],
                            ['noseScrunch', 'Nose scrunch', 0, 1, 0],
                          ] as const
                        ).map(([key, label, minV, maxV, fallback]) => (
                          <label key={key} className="flex flex-col gap-0.5">
                            <div className="flex justify-between text-slate-400">
                              <span>{label}</span>
                              <span className="font-mono tabular-nums text-slate-200">
                                {Math.round((activePose[key] ?? fallback) * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={minV}
                              max={maxV}
                              step="0.02"
                              value={activePose[key] ?? fallback}
                              onChange={(e) =>
                                setActivePose((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                              }
                              className="studio-slider"
                            />
                          </label>
                        ))}
                      </div>

                      {/* Upper-body arm rig controls */}
                      <div className="flex flex-col gap-2 pt-2 border-t border-white/10 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-200">Arm Tracking Rig</span>
                          <input
                            type="checkbox"
                            checked={rig.enableArmRig !== false}
                            onChange={(e) =>
                              updateRig((prev) => ({ ...prev, enableArmRig: e.target.checked }))
                            }
                            className="accent-amber-500 cursor-pointer"
                          />
                        </div>
                        {(
                          [
                            ['leftArmRaise', 'Left arm raise', -0.35, 1, 0],
                            ['leftArmForward', 'Left arm forward', -0.7, 1, 0],
                            ['leftElbowBend', 'Left elbow bend', 0, 1, 0],
                            ['rightArmRaise', 'Right arm raise', -0.35, 1, 0],
                            ['rightArmForward', 'Right arm forward', -0.7, 1, 0],
                            ['rightElbowBend', 'Right elbow bend', 0, 1, 0],
                          ] as const
                        ).map(([key, label, minV, maxV, fallback]) => (
                          <label key={key} className="flex flex-col gap-0.5">
                            <div className="flex justify-between text-slate-400">
                              <span>{label}</span>
                              <span className="font-mono tabular-nums text-slate-200">
                                {Math.round((activePose[key] ?? fallback) * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={minV}
                              max={maxV}
                              step="0.02"
                              value={activePose[key] ?? fallback}
                              onChange={(e) =>
                                setActivePose((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                              }
                              className="studio-slider"
                            />
                          </label>
                        ))}
                      </div>

                      {models.length > 1 && (
                        <div className="flex flex-col gap-1.5 pt-2 border-t border-white/10">
                          <button
                            type="button"
                            onClick={handleApplySettingsToAll}
                            disabled={busyBatch}
                            className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 border border-amber-500/35 text-xs font-medium text-amber-300 transition-colors"
                          >
                            <CheckCheck className="w-3.5 h-3.5" />
                            {busyBatch ? 'Applying...' : 'Apply Settings to All Models'}
                          </button>
                          {batchNotice && (
                            <div className="text-[11px] text-emerald-300 leading-snug">{batchNotice}</div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* TAB: MOCAP (Webcam + Exact Error + Video Fallback + Phoneme/Audio Lip-Sync) */}
              {tab === 'mocap' && (
                <div className="flex flex-col gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Actor Mocap & Lip-Sync</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Actor jaw drives puppet mouth openness directly with discrete shape swaps. Head/neck/jaw bones only.
                    </p>
                  </div>

                  {!loadedModel || !rig ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      Upload a model first to drive it with webcam mocap or audio lip-sync.
                    </div>
                  ) : (
                    <MocapPanel
                      calibration={rig.mocap}
                      onCalibrationChange={(next) =>
                        updateRig((prev) => ({ ...prev, mocap: next }))
                      }
                      emotionDirector={rig.emotionDirector}
                      onEmotionDirectorChange={(next) =>
                        updateRig((prev) => ({ ...prev, emotionDirector: next }))
                      }
                      lipSyncText={rig.lipSyncText}
                      lipSyncWpm={rig.lipSyncWpm}
                      onLipSyncSettingsChange={(text, wpm) =>
                        updateRig((prev) => ({ ...prev, lipSyncText: text, lipSyncWpm: wpm }))
                      }
                      onPoseFrame={(pose, syncUi = true) => {
                        viewportRef.current?.setPose(pose);
                        if (syncUi) setActivePose(pose);
                      }}
                      onSourceStop={() => {
                        const neutral: BonePoseState = {
                          headYaw: 0,
                          headPitch: 0,
                          headRoll: 0,
                          jawOpen: 0,
                          activeShape: 'closed',
                          leftBlink: 0,
                          rightBlink: 0,
                          squint: 0,
                          eyeWide: 0,
                          gazeX: 0,
                          gazeY: 0,
                          pupilDilation: 0.5,
                          leftBrowRaise: 0,
                          rightBrowRaise: 0,
                          browFurrow: 0,
                          browArch: 0,
                          cheekRaise: 0,
                          noseScrunch: 0,
                          leftArmRaise: 0,
                          leftArmForward: 0,
                          leftElbowBend: 0,
                          rightArmRaise: 0,
                          rightArmForward: 0,
                          rightElbowBend: 0,
                        };
                        viewportRef.current?.setPose(neutral);
                        setActivePose(neutral);
                      }}
                    />
                  )}
                </div>
              )}

              {/* TAB: EXPORT & CLOSE-UP VERIFY */}
              {tab === 'export' && (
                <div className="flex flex-col gap-4">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Verify Close-Up & Export</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Inspect every discrete mouth shape up close, then export binary GLB or a complete project ZIP.
                    </p>
                  </div>

                  {!loadedModel || !activeRecord || !rig ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      Upload and rig a model before exporting.
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={handleVerifyAllModels}
                        disabled={busyBatch || models.length === 0}
                        className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-50 border border-amber-500/45 text-xs font-semibold text-amber-300 transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5 text-amber-400" />
                        {busyBatch
                          ? 'Verifying all models...'
                          : `Batch Verify All (${models.length}) — Closed / Open / Wide Front + Profile`}
                      </button>

                      {batchSheetUrl && (
                        <div className="rounded-lg overflow-hidden border border-white/10 bg-[#0d0f12]">
                          <img
                            src={batchSheetUrl}
                            alt="Batch verification contact sheet showing Closed, Open, and Wide across all saved models"
                            className="w-full h-auto block"
                          />
                          <div className="px-2.5 py-1.5 flex items-center justify-between text-[11px] text-slate-400">
                            <span>All models verified</span>
                            <a
                              href={batchSheetUrl}
                              download="slitrig_batch_verify.png"
                              className="text-amber-400 hover:text-amber-300"
                            >
                              Save PNG
                            </a>
                          </div>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={handleVerifyFrontProfile}
                        className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] border border-white/15 text-xs font-medium text-white transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5 text-amber-400" />
                        Verify Closed / Open / Wide (Front + Profile)
                      </button>

                      {fpSheetUrl && (
                        <div className="rounded-lg overflow-hidden border border-white/10 bg-[#0d0f12]">
                          <img
                            src={fpSheetUrl}
                            alt="Front and profile close-up verification of Closed, Open, and Wide mouth shapes"
                            className="w-full h-auto block"
                          />
                          <div className="px-2.5 py-1.5 flex items-center justify-between text-[11px] text-slate-400">
                            <span>Front + Profile verified</span>
                            <a
                              href={fpSheetUrl}
                              download={`${activeRecord.name}_front_profile_verify.png`}
                              className="text-amber-400 hover:text-amber-300"
                            >
                              Save PNG
                            </a>
                          </div>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={handleVerifyMultiAngleOpen}
                        className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] border border-white/15 text-xs font-medium text-white transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5 text-emerald-400" />
                        Verify Open Mouth — All Angles Macro Sheet
                      </button>

                      {multiOpenSheetUrl && (
                        <div className="rounded-lg overflow-hidden border border-white/10 bg-[#0d0f12]">
                          <img
                            src={multiOpenSheetUrl}
                            alt="8-angle macro close-up verification sheet of the open mouth showing lip grooves and teeth"
                            className="w-full h-auto block"
                          />
                          <div className="px-2.5 py-1.5 flex items-center justify-between text-[11px] text-slate-400">
                            <span>8-angle macro open verified</span>
                            <a
                              href={multiOpenSheetUrl}
                              download={`${activeRecord.name}_open_macro_angles.png`}
                              className="text-amber-400 hover:text-amber-300"
                            >
                              Save PNG
                            </a>
                          </div>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={handleVerifyCloseUps}
                        className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] border border-white/15 text-xs font-medium text-white transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5 text-amber-400" />
                        Capture 6-Shape Close-Up Sheet
                      </button>

                      {verifySheetUrl && (
                        <div className="rounded-lg overflow-hidden border border-white/10 bg-[#0d0f12]">
                          <img
                            src={verifySheetUrl}
                            alt="Close-up verification contact sheet of all 6 puppet mouth shapes"
                            className="w-full h-auto block"
                          />
                          <div className="px-2.5 py-1.5 flex items-center justify-between text-[11px] text-slate-400">
                            <span>All 6 discrete shapes verified</span>
                            <a
                              href={verifySheetUrl}
                              download={`${activeRecord.name}_closeup_verify.png`}
                              className="text-amber-400 hover:text-amber-300"
                            >
                              Save PNG
                            </a>
                          </div>
                        </div>
                      )}

                      <div className="pt-2 border-t border-white/10 flex flex-col gap-2">
                        <button
                          type="button"
                          onClick={handleExportGLB}
                          disabled={busyExport}
                          className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-[#0d0f12] text-xs font-semibold transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {busyExport ? 'Exporting...' : 'Export Rigged GLB'}
                        </button>

                        <button
                          type="button"
                          onClick={handleExportZip}
                          disabled={busyExport}
                          className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-[#1d222b] hover:bg-[#272e3a] disabled:opacity-50 border border-white/10 text-slate-100 text-xs font-medium transition-colors"
                        >
                          <FolderArchive className="w-3.5 h-3.5 text-amber-400" />
                          Export Full Project ZIP
                        </button>
                      </div>

                      {exportNotice && (
                        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-[#19221c] border border-emerald-500/30 text-[11px] text-emerald-200 leading-relaxed">
                          <Check className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-400" />
                          <span>{exportNotice}</span>
                        </div>
                      )}

                      <div className="pt-2 border-t border-white/10 flex flex-col gap-1 text-[11px] text-slate-400 leading-relaxed">
                        <div className="font-medium text-slate-200">Included in Project ZIP</div>
                        <div>· Original uploaded model file</div>
                        <div>· Rigged binary GLB (zero morph targets)</div>
                        <div>· 6 discrete shapes (closed, small, open, wide, O, teeth)</div>
                        <div>· Saved MediaPipe landmarks & slit curve JSON</div>
                        <div>· 6-shape close-up verification sheet PNG</div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {fullPageTracerOpen && activeRecord && rig && fullPageSnap && (
        <FullPageLipTracer
          modelName={activeRecord.name}
          snapshotDataUrl={fullPageSnap.dataUrl}
          initialLandmarks={rig.landmarks ?? createDefaultManualLandmarks()}
          onApply={handleApplyFullPageTrace}
          onClose={() => setFullPageTracerOpen(false)}
        />
      )}
    </div>
  );
}
