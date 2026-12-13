import {
  CANVAS_TEMPLATES,
  LIGHTROOM_PRESETS,
  TEXT_FONTS,
} from '../data/presets';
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
  CropAndFramingArgs,
  TemplatesAndPresetsArgs,
  TextOverlayArgs,
} from '../shared/creativeAgentContract';
import {
  CreativeToolAdapter,
  hasSubjectMaskOnLayers,
  mergeLightroomWithCreativeArgs,
} from './planExecutor';
import { CommandExecutionError, ExpectedProjectStateGuard } from './commandEngine';
import {
  AiHistoryStepMetadata,
  BackgroundSettings,
  CanvasGuide,
  EditorLayer,
  EditorSnapshot,
  FaceLandmarks,
  FaceRetouchSettings,
  LayerGroup,
  LightroomSettings,
  PhotoLayer,
  SamplePhoto,
  TextLayer,
} from '../types/editor';
import { cloneEditorSnapshotStructural } from './snapshotClone';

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
  landmarks?: FaceLandmarks;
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
  commitStepUndoSnapshot?: (
    postStepSnapshot: EditorSnapshot,
    preStepSnapshot: EditorSnapshot,
    info: {
      sessionId: string;
      plan: CreativeExecutionPlan;
      step: CreativeExecutionPlan['steps'][number];
      stepIndex: number;
      aiStepMeta: AiHistoryStepMetadata;
      summary: string;
    }
  ) => void;
  runSegmentationMaskOverride?: (
    targetLayer: PhotoLayer,
    args: BiRefNetStepArgs,
    signal?: AbortSignal
  ) => Promise<{ maskDataUrl: string; backend?: 'webgpu' | 'wasm'; summary?: string }>;
}

function cloneEditorSnapshot(snap: EditorSnapshot): EditorSnapshot {
  return cloneEditorSnapshotStructural(snap);
}

function findTargetPhotoLayer(layers: EditorLayer[], targetRole: 'main' | 'subject-cutout' | 'active' = 'main'): PhotoLayer | undefined {
  if (targetRole !== 'active') {
    const exact = layers.find((l): l is PhotoLayer => l.type === 'photo' && l.role === targetRole);
    if (exact) return exact;
  }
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

function clampVal(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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

    applyWorkingTemplateOrPreset: async (
      args: TemplatesAndPresetsArgs,
      signal?: AbortSignal
    ) => {
      if (signal?.aborted) {
        throw new CommandExecutionError('CANCELLED', 'Zmiana formatu płótna została anulowana.');
      }

      const nextSnap = snapshotFromRuntime();
      const tpl = CANVAS_TEMPLATES.find((t) => t.id === args.templateId);
      const oldW = Math.max(1, nextSnap.canvasWidth);
      const oldH = Math.max(1, nextSnap.canvasHeight);

      let nextW = tpl ? tpl.width : args.width;
      let nextH = tpl ? tpl.height : args.height;

      const mainPhoto = findTargetPhotoLayer(nextSnap.layers, 'main');
      const mainImgEl = mainPhoto
        ? await host.ensureImageLoaded(mainPhoto.imageSrc).catch(() => null)
        : null;
      const naturalW =
        mainImgEl && mainImgEl.naturalWidth > 0
          ? mainImgEl.naturalWidth
          : mainPhoto?.width ?? nextW;
      const naturalH =
        mainImgEl && mainImgEl.naturalHeight > 0
          ? mainImgEl.naturalHeight
          : mainPhoto?.height ?? nextH;

      if (args.templateId === 'original' && naturalW > 0 && naturalH > 0) {
        const sc = Math.min(1, 1200 / Math.max(naturalW, naturalH));
        nextW = Math.round(naturalW * sc);
        nextH = Math.round(naturalH * sc);
      }

      nextSnap.templateId = args.templateId;
      nextSnap.canvasWidth = nextW;
      nextSnap.canvasHeight = nextH;

      nextSnap.layers = await Promise.all(
        nextSnap.layers.map(async (layer) => {
          if (layer.type === 'photo' && (layer.role === 'main' || layer.role === 'extracted-bg')) {
            const imgEl = await host.ensureImageLoaded(layer.imageSrc).catch(() => null);
            const imgW = imgEl && imgEl.naturalWidth > 0 ? imgEl.naturalWidth : layer.width;
            const imgH = imgEl && imgEl.naturalHeight > 0 ? imgEl.naturalHeight : layer.height;
            const hasCutout =
              Boolean(layer.maskEnabled && layer.maskSrc) ||
              Boolean(layer.useCutout && layer.cutoutSrc) ||
              nextSnap.background.mode !== 'photo';
            const scale =
              args.templateId === 'original' || hasCutout
                ? Math.min(nextW / Math.max(1, imgW), nextH / Math.max(1, imgH))
                : Math.max(nextW / Math.max(1, imgW), nextH / Math.max(1, imgH));
            return {
              ...layer,
              x: nextW / 2,
              y: nextH / 2,
              width: Math.max(64, Math.round(imgW * scale)),
              height: Math.max(64, Math.round(imgH * scale)),
            };
          }
          const rx = layer.x / oldW;
          const ry = layer.y / oldH;
          const scaleFactor = Math.min(nextW / oldW, nextH / oldH);
          if (layer.type === 'text') {
            return {
              ...layer,
              x: rx * nextW,
              y: ry * nextH,
              width: Math.max(80, Math.round(layer.width * scaleFactor)),
              height: Math.max(40, Math.round(layer.height * scaleFactor)),
              fontSize: Math.max(16, Math.round(layer.fontSize * scaleFactor)),
            };
          }
          return {
            ...layer,
            x: rx * nextW,
            y: ry * nextH,
            width: Math.max(32, Math.round(layer.width * scaleFactor)),
            height: Math.max(32, Math.round(layer.height * scaleFactor)),
          };
        })
      );

      let appliedPresetName: string | null = null;
      if (args.presetId) {
        const cleanPreset = args.presetId.trim().toLowerCase();
        const preset = LIGHTROOM_PRESETS.find(
          (p) => p.id.toLowerCase() === cleanPreset || p.name.toLowerCase() === cleanPreset
        );
        if (preset) {
          nextSnap.lightroom = {
            ...nextSnap.lightroom,
            ...preset.values,
            hsl: preset.values.hsl
              ? {
                  ...nextSnap.lightroom.hsl,
                  ...preset.values.hsl,
                }
              : nextSnap.lightroom.hsl,
            studioLights: nextSnap.lightroom.studioLights,
            adjustmentMasks: nextSnap.lightroom.adjustmentMasks,
          };
          appliedPresetName = preset.name;
        }
      }

      host.applyWorkingSnapshot(nextSnap, false);
      return {
        summary: `Ustawiono format ${tpl?.name ?? args.templateId} (${nextW}×${nextH})${
          appliedPresetName ? ` + preset „${appliedPresetName}”` : ''
        }.`,
      };
    },

    runBiRefNetSegmentation: async (
      args: BiRefNetStepArgs,
      signal?: AbortSignal,
      onProgress?: (pct: number, stage: string) => void
    ) => {
      const cur = host.getRuntime();
      const target = findTargetPhotoLayer(cur.layers, args.targetRole);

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

    applyWorkingCropAndFraming: async (args: CropAndFramingArgs, signal?: AbortSignal) => {
      if (signal?.aborted) {
        throw new CommandExecutionError('CANCELLED', 'Kadrowanie zostało anulowane.');
      }
      const cur = host.getRuntime();
      const nextSnap = snapshotFromRuntime();
      const target = findTargetPhotoLayer(nextSnap.layers, args.targetRole);
      if (!target) {
        throw new CommandExecutionError(
          'VALIDATION_ERROR',
          'Brak warstwy fotograficznej do kadrowania i kompozycji.'
        );
      }

      const cw = Math.max(1, nextSnap.canvasWidth);
      const ch = Math.max(1, nextSnap.canvasHeight);
      const cropW = clampVal(args.cropBox.w, 0.06, 1);
      const cropH = clampVal(args.cropBox.h, 0.06, 1);
      const cropX = clampVal(args.cropBox.x, 0, 1 - cropW);
      const cropY = clampVal(args.cropBox.y, 0, 1 - cropH);

      const hasCutout =
        Boolean(target.maskEnabled && target.maskSrc) ||
        Boolean(target.useCutout && target.cutoutSrc) ||
        nextSnap.background.mode !== 'photo';

      const baseScale = args.layerScale ?? 1;
      const newW = Math.max(64, Math.round(target.width * baseScale));
      const newH = Math.max(64, Math.round(target.height * baseScale));

      let nextX = target.x;
      let nextY = target.y;

      if (hasCutout) {
        if (args.subjectAnchor === 'left') {
          nextX = Math.round(cw * 0.28);
        } else if (args.subjectAnchor === 'right') {
          nextX = Math.round(cw * 0.72);
        } else {
          nextX = Math.round(cw * 0.5);
        }
        nextY = Math.round(ch * 0.52);

        if (args.preserveFaceHeadroom && cur.landmarks?.detected) {
          const faceTopNorm = clampVal(
            cur.landmarks.faceCenterY - cur.landmarks.faceRadiusY * 1.45,
            0.02,
            0.55
          );
          const desiredFaceTopY = ch * 0.08;
          const layerTop = nextY - newH / 2;
          const currentFaceTopY = layerTop + faceTopNorm * newH;
          if (currentFaceTopY < ch * 0.04) {
            nextY += Math.round(desiredFaceTopY - currentFaceTopY);
          } else if (currentFaceTopY > ch * 0.34) {
            nextY -= Math.round((currentFaceTopY - ch * 0.14) * 0.65);
          }
          // Keep feet/bottom anchored reasonably without floating off-canvas
          const maxCenterY = ch - newH * 0.35;
          const minCenterY = newH * 0.35;
          if (maxCenterY >= minCenterY) {
            nextY = clampVal(nextY, Math.round(minCenterY), Math.round(maxCenterY));
          }
        }
      } else {
        // Without cutout background, keep canvas filled cleanly around target anchor
        nextX = Math.round(cw * 0.5);
        nextY = Math.round(ch * 0.5);
      }

      nextSnap.layers = nextSnap.layers.map((l) =>
        l.id === target.id && l.type === 'photo'
          ? {
              ...l,
              x: nextX,
              y: nextY,
              width: newW,
              height: newH,
              rotation: args.rotationDegrees,
              cropBox: { x: cropX, y: cropY, w: cropW, h: cropH },
            }
          : l
      );

      host.applyWorkingSnapshot(nextSnap, false);
      return {
        summary: `Wykadrowano warstwę (${args.targetAspect}, zakotwiczenie: ${args.subjectAnchor}${
          args.rotationDegrees !== 0 ? `, obrót ${args.rotationDegrees}°` : ''
        }).`,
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

    applyWorkingTextOverlay: async (args: TextOverlayArgs, signal?: AbortSignal) => {
      if (signal?.aborted) {
        throw new CommandExecutionError('CANCELLED', 'Dodanie napisu zostało anulowane.');
      }

      const nextSnap = snapshotFromRuntime();
      const cw = Math.max(320, nextSnap.canvasWidth);
      const ch = Math.max(180, nextSnap.canvasHeight);
      const safeMarginX = cw * (args.safeMarginPct / 100);
      const safeMarginY = ch * (args.safeMarginPct / 100);

      const fontMatch = TEXT_FONTS.find(
        (f) => f.name.toLowerCase() === args.fontFamily.trim().toLowerCase()
      );
      const fontFamily = fontMatch?.name ?? args.fontFamily;

      const boxWidth = Math.round(
        clampVal(cw * (args.maxWidthNormalized ?? 0.44), 180, cw - safeMarginX * 2)
      );

      const displayText = args.uppercase ? args.text.toUpperCase() : args.text;
      const explicitLines = displayText.split('\n');
      const avgCharWidth = Math.max(8, args.fontSize * 0.56);
      const maxCharsPerLine = Math.max(4, Math.floor((boxWidth - 24) / avgCharWidth));
      let lineCount = 0;
      for (const line of explicitLines) {
        lineCount += Math.max(1, Math.ceil(line.length / maxCharsPerLine));
      }
      const linePx = args.fontSize * (args.lineHeight ?? 1.08);
      const boxHeight = Math.round(
        clampVal(
          lineCount * linePx + (args.bgEnabled ? 28 : 16),
          args.fontSize + 16,
          ch - safeMarginY * 2
        )
      );

      let cx = clampVal(
        args.xNormalized * cw,
        safeMarginX + boxWidth / 2,
        cw - safeMarginX - boxWidth / 2
      );
      let cy = clampVal(
        args.yNormalized * ch,
        safeMarginY + boxHeight / 2,
        ch - safeMarginY - boxHeight / 2
      );

      // YouTube bottom-right corner duration badge protection (18% width x 14% height)
      const isYoutubeFormat =
        nextSnap.templateId === 'yt-thumb' ||
        nextSnap.templateId === 'youtube-16-9' ||
        Math.abs(cw / ch - 16 / 9) < 0.08;
      if (isYoutubeFormat) {
        const badgeLeft = cw * 0.80;
        const badgeTop = ch * 0.82;
        const boxRight = cx + boxWidth / 2;
        const boxBottom = cy + boxHeight / 2;
        if (boxRight > badgeLeft && boxBottom > badgeTop) {
          const shiftedY = badgeTop - boxHeight / 2 - 12;
          if (shiftedY >= safeMarginY + boxHeight / 2) {
            cy = shiftedY;
          } else {
            cx = Math.max(safeMarginX + boxWidth / 2, badgeLeft - boxWidth / 2 - 12);
          }
        }
      }

      const existingTextCount = nextSnap.layers.filter((l) => l.type === 'text').length;
      const textLayer: TextLayer = {
        id: `txt-creative-${Date.now().toString(36)}-${existingTextCount + 1}`,
        name: args.name || `Napis: ${args.text.slice(0, 24)}`,
        type: 'text',
        visible: true,
        locked: false,
        opacity: 100,
        blendMode: 'source-over',
        x: Math.round(cx),
        y: Math.round(cy),
        width: boxWidth,
        height: boxHeight,
        rotation: args.rotation ?? 0,
        text: args.text,
        fontFamily,
        fontSize: Math.round(args.fontSize),
        fontWeight: args.fontWeight,
        italic: args.italic ?? false,
        underline: false,
        uppercase: args.uppercase,
        align: args.align,
        letterSpacing: args.letterSpacing ?? 1,
        lineHeight: args.lineHeight ?? 1.08,
        color: args.color,
        useGradient: false,
        gradientFrom: args.color,
        gradientTo: '#E2E8F0',
        strokeWidth: args.strokeWidth,
        strokeColor: args.strokeColor,
        shadowBlur: args.shadowBlur,
        shadowColor: args.shadowColor,
        shadowOffsetX: 0,
        shadowOffsetY: 6,
        bgEnabled: args.bgEnabled,
        bgColor: args.bgColor,
        bgPaddingX: 24,
        bgPaddingY: 12,
        bgRadius: args.bgRadius ?? 12,
      };

      nextSnap.layers = [...nextSnap.layers, textLayer];
      host.applyWorkingSnapshot(nextSnap, false);

      return {
        summary: `Dodano edytowalną warstwę tekstową „${args.text}” (${fontFamily}, ${Math.round(args.fontSize)} px).`,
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

    ...(host.commitStepUndoSnapshot
      ? {
          commitStepAsUndo: async (info) => {
            const frozenPost: EditorSnapshot = {
              ...cloneEditorSnapshot(info.postStepSnapshot),
              aiStepMeta: { ...info.aiStepMeta },
            };
            const frozenPre = cloneEditorSnapshot(info.preStepSnapshot);
            host.commitStepUndoSnapshot!(frozenPost, frozenPre, {
              sessionId: info.sessionId,
              plan: info.plan,
              step: info.step,
              stepIndex: info.stepIndex,
              aiStepMeta: { ...info.aiStepMeta },
              summary: info.summary,
            });
          },
        }
      : {}),
  };
}
