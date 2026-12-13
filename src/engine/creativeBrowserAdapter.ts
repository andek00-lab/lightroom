import {
  buildFullResBiRefNetMaskDataUrl,
  refineBiRefNetAlpha,
  releaseBiRefNetSession,
  runBiRefNetSegmentation,
} from './birefnetRemoval';
import {
  BackgroundReplaceStepArgs,
  BiRefNetStepArgs,
  CreativeApplyAdjustmentsArgs,
  CreativeExecutionPlan,
} from '../shared/creativeAgentContract';
import {
  CreativeToolAdapter,
  hasSubjectMaskOnLayers,
  mergeLightroomWithCreativeArgs,
} from './planExecutor';
import { CommandExecutionError, ExpectedProjectStateGuard } from './commandEngine';
import {
  BackgroundSettings,
  CanvasGuide,
  EditorLayer,
  EditorSnapshot,
  FaceRetouchSettings,
  LayerGroup,
  LightroomSettings,
  PhotoLayer,
  SamplePhoto,
} from '../types/editor';

export interface BrowserCreativeAdapterRuntime {
  activeProjectId: string;
  activePhoto: SamplePhoto | null;
  activeTemplateId: string;
  canvasWidth: number;
  canvasHeight: number;
  lightroom: LightroomSettings;
  retouch: FaceRetouchSettings;
  background: BackgroundSettings;
  layers: EditorLayer[];
  layerGroups: LayerGroup[];
  guides: CanvasGuide[];
  historyIndex: number;
  stateRevision: number;
}

export interface BrowserCreativeAdapterHost {
  getRuntime: () => BrowserCreativeAdapterRuntime;
  applyWorkingSnapshot: (snapshot: EditorSnapshot, clearGuardTracking?: boolean) => void;
  ensureImageLoaded: (src: string) => Promise<HTMLImageElement>;
  getRenderedCanvas: () => HTMLCanvasElement | null;
  commitSingleUndoSnapshot: (
    postPreviewSnapshot: EditorSnapshot,
    prePreviewSnapshot: EditorSnapshot,
    info: { sessionId: string; plan: CreativeExecutionPlan; reportSummary: string }
  ) => void;
  runSegmentationMaskOverride?: (
    targetLayer: PhotoLayer,
    args: BiRefNetStepArgs,
    signal?: AbortSignal
  ) => Promise<{ maskDataUrl: string; backend?: 'webgpu' | 'wasm'; summary?: string }>;
}

function cloneEditorSnapshot(snap: EditorSnapshot): EditorSnapshot {
  return JSON.parse(JSON.stringify(snap)) as EditorSnapshot;
}

function findTargetPhotoLayer(layers: EditorLayer[]): PhotoLayer | undefined {
  return (
    layers.find(
      (l): l is PhotoLayer =>
        l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
    ) ?? layers.find((l): l is PhotoLayer => l.type === 'photo')
  );
}

async function waitForNextCanvasPaint(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new CommandExecutionError('CANCELLED', 'Przerwano oczekiwanie na render podglądu.');
  }
  await new Promise<void>((resolve) => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setTimeout(resolve, 16);
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const timer = window.setTimeout(finish, 140);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.clearTimeout(timer);
        finish();
      });
    });
  });
}

function captureCanvasThumbnailDataUrl(
  source: HTMLCanvasElement | null,
  maxDim = 640
): string | null {
  if (!source || source.width <= 0 || source.height <= 0) return null;
  const scale = Math.min(1, maxDim / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, w, h);
  return out.toDataURL('image/jpeg', 0.88);
}

export function createBrowserCreativeToolAdapter(
  host: BrowserCreativeAdapterHost
): CreativeToolAdapter<EditorSnapshot> {
  const snapshotFromRuntime = (): EditorSnapshot => {
    const cur = host.getRuntime();
    return cloneEditorSnapshot({
      templateId: cur.activeTemplateId,
      canvasWidth: cur.canvasWidth,
      canvasHeight: cur.canvasHeight,
      lightroom: cur.lightroom,
      retouch: cur.retouch,
      background: cur.background,
      layers: cur.layers,
      layerGroups: cur.layerGroups,
      guides: cur.guides,
    });
  };

  return {
    getProjectName: () => host.getRuntime().activePhoto?.name ?? 'Projekt Lumina',

    hasActivePhoto: () => Boolean(host.getRuntime().activePhoto),

    getLayers: () => host.getRuntime().layers,

    hasExistingSubjectMask: () => hasSubjectMaskOnLayers(host.getRuntime().layers),

    getStateGuard: (): ExpectedProjectStateGuard => {
      const cur = host.getRuntime();
      return {
        projectId: cur.activeProjectId,
        stateRevision: cur.stateRevision,
        historyIndex: cur.historyIndex,
      };
    },

    captureWorkingSnapshot: () => snapshotFromRuntime(),

    cloneSnapshot: (snapshot) => cloneEditorSnapshot(snapshot),

    restoreWorkingSnapshot: (snapshot) => {
      host.applyWorkingSnapshot(cloneEditorSnapshot(snapshot), true);
    },

    runBiRefNetSegmentation: async (
      args: BiRefNetStepArgs,
      signal?: AbortSignal,
      onProgress?: (pct: number, stage: string) => void
    ) => {
      const cur = host.getRuntime();
      const target =
        args.targetRole === 'active'
          ? findTargetPhotoLayer(cur.layers)
          : cur.layers.find(
              (l): l is PhotoLayer => l.type === 'photo' && l.role === args.targetRole
            ) ?? findTargetPhotoLayer(cur.layers);

      if (!target) {
        throw new CommandExecutionError(
          'VALIDATION_ERROR',
          'Brak warstwy fotograficznej do uruchomienia segmentacji BiRefNet.'
        );
      }

      if (signal?.aborted) {
        throw new CommandExecutionError(
          'CANCELLED',
          'Segmentacja BiRefNet została anulowana przed startem.'
        );
      }

      let backendUsed: 'webgpu' | 'wasm' = 'wasm';
      try {
        let maskDataUrl: string;
        let summaryText: string;

        if (host.runSegmentationMaskOverride) {
          onProgress?.(40, 'Segmentacja BiRefNet (test harness)...');
          const res = await host.runSegmentationMaskOverride(target, args, signal);
          if (signal?.aborted) {
            throw new CommandExecutionError(
              'CANCELLED',
              'Segmentacja BiRefNet została anulowana przez użytkownika.'
            );
          }
          backendUsed = res.backend ?? 'webgpu';
          maskDataUrl = res.maskDataUrl;
          summaryText =
            res.summary ??
            `Wygenerowano niedestrukcyjną maskę postaci (BiRefNet ${backendUsed.toUpperCase()}).`;
          onProgress?.(100, 'Zakończono segmentację.');
        } else {
          const session = await runBiRefNetSegmentation(
            target.imageSrc,
            (p) => onProgress?.(p.percent, p.stage),
            signal,
            'auto'
          );
          backendUsed = session.telemetry.backend;

          if (signal?.aborted) {
            throw new CommandExecutionError(
              'CANCELLED',
              'Segmentacja BiRefNet została anulowana przez użytkownika.'
            );
          }

          const refined = refineBiRefNetAlpha(session, {
            guidedMatting: args.guidedMatting,
            smooth: args.smooth,
            feather: args.feather,
            defringe: args.defringe,
            expand: args.expand,
          });
          maskDataUrl = buildFullResBiRefNetMaskDataUrl(session, refined);
          summaryText = `Wygenerowano niedestrukcyjną maskę postaci (BiRefNet ${backendUsed.toUpperCase()}, ${Math.round(session.telemetry.totalMs)} ms).`;
        }
        await host.ensureImageLoaded(maskDataUrl).catch(() => {});

        if (signal?.aborted) {
          throw new CommandExecutionError(
            'CANCELLED',
            'Segmentacja BiRefNet została anulowana przed zapisem maski roboczej.'
          );
        }

        const nextSnap = snapshotFromRuntime();
        nextSnap.layers = nextSnap.layers.map((l) =>
          l.id === target.id && l.type === 'photo'
            ? { ...l, maskSrc: maskDataUrl, maskEnabled: true, useCutout: false }
            : l
        );
        if (nextSnap.background.mode === 'photo') {
          nextSnap.background = {
            ...nextSnap.background,
            mode: 'transparent',
          };
        }
        host.applyWorkingSnapshot(nextSnap, false);

        return {
          backend: backendUsed,
          summary: summaryText,
        };
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw new CommandExecutionError(
            'CANCELLED',
            'Segmentacja BiRefNet została przerwana przez użytkownika.'
          );
        }
        if (err instanceof CommandExecutionError) throw err;
        throw new CommandExecutionError(
          'EXECUTION_ERROR',
          err instanceof Error
            ? `Błąd segmentacji BiRefNet: ${err.message}`
            : 'Nie udało się wykonać segmentacji BiRefNet.'
        );
      } finally {
        // Release heavy ONNX worker session to free WebGPU VRAM for Qwen / Canvas 2D
        if (!host.runSegmentationMaskOverride) {
          releaseBiRefNetSession();
        }
      }
    },

    applyWorkingBackground: async (args: BackgroundReplaceStepArgs, signal?: AbortSignal) => {
      if (signal?.aborted) {
        throw new CommandExecutionError('CANCELLED', 'Podmiana tła została anulowana.');
      }
      const nextSnap = snapshotFromRuntime();
      nextSnap.background = {
        ...nextSnap.background,
        mode: args.mode,
        visible: true,
        solidColor: args.solidColor,
        gradientType: args.gradientType ?? nextSnap.background.gradientType,
        gradientAngle:
          typeof args.gradientAngle === 'number'
            ? args.gradientAngle
            : nextSnap.background.gradientAngle,
        gradientStops: args.gradientStops ?? nextSnap.background.gradientStops,
        subjectOutlineWidth: args.subjectOutlineWidth,
        subjectOutlineColor: args.subjectOutlineColor,
        subjectShadowBlur: args.subjectShadowBlur,
        subjectShadowOpacity: args.subjectShadowOpacity,
        subjectShadowOffsetY: args.subjectShadowOffsetY,
      };
      host.applyWorkingSnapshot(nextSnap, false);

      return {
        summary:
          args.mode === 'gradient'
            ? `Ustawiono tło gradientowe (${(args.gradientStops ?? []).join(' → ')})`
            : args.mode === 'transparent'
              ? 'Ustawiono przezroczyste tło za postacią'
              : `Ustawiono jednolite tło ${args.solidColor} z cieniem kontaktowym.`,
      };
    },

    applyWorkingAdjustments: async (
      args: CreativeApplyAdjustmentsArgs,
      signal?: AbortSignal
    ) => {
      if (signal?.aborted) {
        throw new CommandExecutionError(
          'CANCELLED',
          'Dopasowanie oświetlenia postaci zostało anulowane.'
        );
      }
      const nextSnap = snapshotFromRuntime();
      nextSnap.lightroom = mergeLightroomWithCreativeArgs(nextSnap.lightroom, args);
      host.applyWorkingSnapshot(nextSnap, false);
      return {
        summary:
          args.reason || 'Dopasowano parametry tonalne i balans bieli postaci do nowego tła.',
      };
    },

    renderWorkingPreview: async (signal?: AbortSignal) => {
      await waitForNextCanvasPaint(signal);
      return captureCanvasThumbnailDataUrl(host.getRenderedCanvas(), 640);
    },

    commitWorkingPreviewAsSingleUndo: async (info) => {
      const frozenPost = cloneEditorSnapshot(info.postPreviewSnapshot);
      const frozenPre = cloneEditorSnapshot(info.prePreviewSnapshot);
      host.commitSingleUndoSnapshot(frozenPost, frozenPre, {
        sessionId: info.sessionId,
        plan: info.plan,
        reportSummary: info.reportSummary,
      });
    },
  };
}
