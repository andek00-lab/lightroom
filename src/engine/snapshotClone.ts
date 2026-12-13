import {
  AiHistoryStepMetadata,
  BackgroundSettings,
  CanvasGuide,
  EditorLayer,
  EditorSnapshot,
  FaceRetouchSettings,
  LayerGroup,
  LightroomSettings,
} from '../types/editor';

export const MAX_EDITOR_HISTORY_STEPS = 50;

export function cloneLightroomSettings(lr: LightroomSettings): LightroomSettings {
  return {
    ...lr,
    curveRgb: lr.curveRgb.map((p) => ({ ...p })),
    curveR: lr.curveR.map((p) => ({ ...p })),
    curveG: lr.curveG.map((p) => ({ ...p })),
    curveB: lr.curveB.map((p) => ({ ...p })),
    hsl: {
      red: { ...lr.hsl.red },
      orange: { ...lr.hsl.orange },
      yellow: { ...lr.hsl.yellow },
      green: { ...lr.hsl.green },
      blue: { ...lr.hsl.blue },
      purple: { ...lr.hsl.purple },
    },
    ...(lr.studioLights
      ? { studioLights: lr.studioLights.map((light) => ({ ...light })) }
      : {}),
    ...(lr.adjustmentMasks
      ? {
          adjustmentMasks: lr.adjustmentMasks.map((mask) => ({
            ...mask,
            ...(mask.linear ? { linear: { ...mask.linear } } : {}),
            ...(mask.radial ? { radial: { ...mask.radial } } : {}),
            adjustments: { ...mask.adjustments },
          })),
        }
      : {}),
  };
}

export function cloneRetouchSettings(retouch: FaceRetouchSettings): FaceRetouchSettings {
  return { ...retouch };
}

export function cloneBackgroundSettings(bg: BackgroundSettings): BackgroundSettings {
  return {
    ...bg,
    gradientStops: [...bg.gradientStops],
  };
}

export function cloneEditorLayer(layer: EditorLayer): EditorLayer {
  if (layer.type === 'photo') {
    return {
      ...layer,
      ...(layer.cropBox ? { cropBox: { ...layer.cropBox } } : {}),
    };
  }
  return { ...layer };
}

export function cloneLayerGroups(groups?: LayerGroup[]): LayerGroup[] {
  return groups ? groups.map((g) => ({ ...g })) : [];
}

export function cloneCanvasGuides(guides?: CanvasGuide[]): CanvasGuide[] {
  return guides ? guides.map((g) => ({ ...g })) : [];
}

export function cloneAiStepMeta(
  meta?: AiHistoryStepMetadata
): AiHistoryStepMetadata | undefined {
  return meta ? { ...meta } : undefined;
}

/**
 * Structural deep-clone for EditorSnapshot that shares immutable string references
 * (imageSrc, maskSrc, cutoutSrc, adjustment mask PNGs) instead of re-allocating
 * multi-megabyte base64 strings via JSON.parse(JSON.stringify(...)).
 */
export function cloneEditorSnapshotStructural(s: EditorSnapshot): EditorSnapshot {
  const aiStepMeta = cloneAiStepMeta(s.aiStepMeta);
  return {
    templateId: s.templateId,
    canvasWidth: s.canvasWidth,
    canvasHeight: s.canvasHeight,
    lightroom: cloneLightroomSettings(s.lightroom),
    retouch: cloneRetouchSettings(s.retouch),
    background: cloneBackgroundSettings(s.background),
    layers: s.layers.map(cloneEditorLayer),
    layerGroups: cloneLayerGroups(s.layerGroups),
    guides: cloneCanvasGuides(s.guides),
    ...(aiStepMeta ? { aiStepMeta } : {}),
  };
}

export interface AiPlanUndoAvailability {
  canUndoPlan: boolean;
  targetHistoryIndex: number;
  contiguousStepsCount: number;
  blockedReason: string | null;
}

/**
 * Verifies whether all contiguous AI steps belonging to `planId` sit directly
 * at the active head of history (`historyIndex`) with a valid pre-plan snapshot
 * underneath, so undoing the whole plan cannot overwrite subsequent manual edits.
 */
export function inspectAiPlanUndoAvailability(
  history: EditorSnapshot[],
  historyIndex: number,
  planId: string | null | undefined
): AiPlanUndoAvailability {
  if (!planId || historyIndex <= 0 || historyIndex >= history.length) {
    return {
      canUndoPlan: false,
      targetHistoryIndex: -1,
      contiguousStepsCount: 0,
      blockedReason: null,
    };
  }

  const headMeta = history[historyIndex]?.aiStepMeta;
  if (!headMeta || headMeta.planId !== planId) {
    const planExistsEarlier = history
      .slice(0, historyIndex)
      .some((entry) => entry.aiStepMeta?.planId === planId);
    return {
      canUndoPlan: false,
      targetHistoryIndex: -1,
      contiguousStepsCount: 0,
      blockedReason: planExistsEarlier
        ? 'Po wykonaniu planu wprowadzono późniejsze zmiany — użyj Ctrl+Z, aby cofać pojedyncze kroki bez ich utraty.'
        : null,
    };
  }

  let cursor = historyIndex;
  while (cursor >= 0 && history[cursor]?.aiStepMeta?.planId === planId) {
    cursor -= 1;
  }

  const contiguousStepsCount = historyIndex - cursor;
  if (cursor < 0) {
    return {
      canUndoPlan: false,
      targetHistoryIndex: -1,
      contiguousStepsCount,
      blockedReason:
        'Stan sprzed rozpoczęcia planu wykracza poza limit bufora historii — użyj Ctrl+Z dla pojedynczych kroków.',
    };
  }

  return {
    canUndoPlan: true,
    targetHistoryIndex: cursor,
    contiguousStepsCount,
    blockedReason: null,
  };
}
