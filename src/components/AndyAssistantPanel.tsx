import React, { useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  Copy,
  Cpu,
  ExternalLink,
  Eye,
  FileText,
  KeyRound,
  Layers,
  Loader2,
  LogIn,
  LogOut,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  Undo2,
  X,
  XCircle,
} from 'lucide-react';
import {
  ANDY_DEFAULT_ENGINE_URL,
  ANDY_DEFAULT_MODEL_ID,
  AndyCompiledProposal,
  AndyDiagnosticReport,
  AndyStatusResponse,
  AndyWorkflowPhase,
} from '../shared/andyEngineContract';
import {
  AIProviderId,
  AIProviderTiming,
  AIProvidersStatusResponse,
  CHATGPT_PLAN_USAGE_POLICY_SUMMARY,
  CHATGPT_USAGE_SETTINGS_URL,
} from '../shared/aiProviderContract';
import {
  CreativeExecutionPlan,
  CreativeExecutionReport,
  CreativeStepExecutionResult,
  CreativeStudioBlueprint,
  CreativeTransactionDiagnostics,
  TaskRouteKind,
} from '../shared/creativeAgentContract';
import { AiPlanUndoAvailability } from '../engine/snapshotClone';

export interface AndyCreativePreviewUiData {
  beforePreviewDataUrl: string | null;
  afterPreviewDataUrl: string | null;
  report: CreativeExecutionReport;
}

export interface AndyAssistantPanelProps {
  status: AndyStatusResponse | null;
  statusLoading: boolean;
  phase: AndyWorkflowPhase;
  commandText: string;
  activeJobId: string | null;
  cancelPending: boolean;
  queuePosition: number | null;
  proposal: AndyCompiledProposal | null;
  clarificationQuestion: string | null;
  diagnosticMessage: string | null;
  diagnosticsEnabled: boolean;
  diagnosticReport: AndyDiagnosticReport | null;
  activeProjectName: string;
  hasActivePhoto: boolean;
  canSubmitWithoutEngine?: boolean;
  routeNotice?: {
    route: TaskRouteKind;
    reason: string;
    qwenCallCount: number;
  } | null;
  creativePlan?: CreativeExecutionPlan | null;
  creativePlanWillSkipSegmentation?: boolean;
  creativeStepResults?: CreativeStepExecutionResult[];
  creativeProgress?: { pct: number; stage: string } | null;
  creativePreview?: AndyCreativePreviewUiData | null;
  creativeCommitting?: boolean;
  creativeTransactionDiagnostics?: CreativeTransactionDiagnostics | null;
  creativeBlueprint?: CreativeStudioBlueprint | null;
  lastAiPlanUndoInfo?: AiPlanUndoAvailability | null;
  // Multi-provider Centrum AI extensions (optional for backwards compatibility)
  providerStatus?: AIProvidersStatusResponse | null;
  selectedProviderId?: AIProviderId;
  providerBusy?: boolean;
  wantCloudImagePreview?: boolean;
  lastProviderTiming?: AIProviderTiming | null;
  lastProviderMeta?: {
    providerId: AIProviderId;
    modelId: string;
    imageAttached: boolean;
  } | null;
  onSelectProvider?: (providerId: AIProviderId, modelId?: string) => Promise<void>;
  onRefreshProvidersStatus?: () => Promise<void>;
  onStartChatGPTLogin?: () => Promise<void>;
  onPollChatGPTAuth?: () => Promise<void>;
  onRefreshChatGPTModels?: () => Promise<void>;
  onRunChatGPTDiagnosticTest?: () => Promise<void>;
  onLogoutChatGPT?: () => Promise<void>;
  onAcknowledgeChatGPTPolicy?: (acknowledged: boolean) => Promise<void>;
  onToggleWantCloudImagePreview?: (want: boolean) => void;
  onSetCloudImageConsent?: (
    providerId: 'chatgpt' | 'gemini',
    granted: boolean
  ) => Promise<void>;
  onChangeCommandText: (value: string) => void;
  onRefreshStatus: () => void;
  onSaveConfig: (input: {
    engineUrl?: string;
    token?: string;
    clearToken?: boolean;
    modelId?: string;
  }) => Promise<void>;
  onToggleDiagnostics: (enabled: boolean) => Promise<void>;
  onInterpret: (commandOverride?: string) => void;
  onCancel: () => void;
  onApproveProposal: () => void;
  onRejectProposal: () => void;
  onExecuteCreativePlan?: () => void;
  onExecuteCreativePreview?: () => void;
  onCommitCreativePreview?: () => void;
  onUndoEntireAiPlan?: () => void;
  onDiscardCreativePlan?: () => void;
  onToggleBeforeAfterCanvas?: () => void;
  onRunSyncDiagnostic: () => void;
}

const EXAMPLE_COMMANDS = [
  'Zrób z tego miniaturę na YouTube',
  'Zrób elegancki plakat z tym zdjęciem',
  'Zamień tło na niebieskie i dopasuj oświetlenie postaci',
  'Ociepl zdjęcie',
  'Usuń głębokie cienie',
  'Ustaw ekspozycję na -0,5 EV',
];

function getPhaseBadge(
  phase: AndyWorkflowPhase,
  status: AndyStatusResponse | null,
  selectedProviderId: AIProviderId,
  providerStatus?: AIProvidersStatusResponse | null
): { label: string; cls: string } {
  switch (phase) {
    case 'queued':
      return {
        label: 'Interpretacja w kolejce',
        cls: 'bg-[#172554]/70 border-[#1D4ED8] text-[#93C5FD]',
      };
    case 'processing':
      return {
        label:
          selectedProviderId === 'chatgpt'
            ? 'Planowanie przez ChatGPT'
            : selectedProviderId === 'gemini'
              ? 'Planowanie przez Gemini'
              : 'Interpretacja wykonywana',
        cls: 'bg-[#172554]/70 border-[#2563EB] text-[#60A5FA]',
      };
    case 'plan-ready':
      return {
        label: 'Plan AI gotowy',
        cls: 'bg-[#172554]/70 border-[#3B82F6] text-[#93C5FD]',
      };
    case 'executing-plan':
      return {
        label: 'Wykonywanie planu AI',
        cls: 'bg-[#172554]/70 border-[#2563EB] text-[#60A5FA]',
      };
    case 'blueprint-ready':
      return {
        label: 'Projekt Creative Studio',
        cls: 'bg-[#312E81]/60 border-[#6366F1] text-[#C7D2FE]',
      };
    case 'awaiting-approval':
      return {
        label: 'Oczekiwanie na akceptację',
        cls: 'bg-[#451A03]/70 border-[#B45309] text-[#FCD34D]',
      };
    case 'clarification':
      return {
        label: 'Wymagane doprecyzowanie',
        cls: 'bg-[#451A03]/60 border-[#92400E] text-[#FBBF24]',
      };
    case 'stale':
      return {
        label: 'Propozycja nieaktualna',
        cls: 'bg-[#450A0A]/60 border-[#991B1B] text-[#FCA5A5]',
      };
    case 'executed':
      return {
        label: 'Wykonano',
        cls: 'bg-[#052E16]/70 border-[#166534] text-[#4ADE80]',
      };
    case 'cancelled':
      return {
        label: 'Anulowano',
        cls: 'bg-[#27272A]/80 border-[#3F3F46] text-[#D4D4D8]',
      };
    case 'rate-limited':
      return {
        label: 'Limit zapytań (HTTP 429)',
        cls: 'bg-[#451A03]/75 border-[#D97706] text-[#FCD34D]',
      };
    case 'error':
      return {
        label: 'Błąd',
        cls: 'bg-[#450A0A]/80 border-[#7F1D1D] text-[#FCA5A5]',
      };
    default:
      break;
  }

  if (selectedProviderId === 'chatgpt') {
    const cg = providerStatus?.chatgpt;
    if (!cg || cg.authState === 'signed-out') {
      return {
        label: 'ChatGPT: niezalogowany',
        cls: 'bg-[#27272A]/80 border-[#3F3F46] text-[#D4D4D8]',
      };
    }
    if (cg.authState === 'pending') {
      return {
        label: 'Logowanie ChatGPT w toku',
        cls: 'bg-[#172554]/70 border-[#2563EB] text-[#93C5FD]',
      };
    }
    if (cg.authState === 'expired') {
      return {
        label: 'Sesja ChatGPT wygasła',
        cls: 'bg-[#451A03]/70 border-[#92400E] text-[#FBBF24]',
      };
    }
    if (!cg.oidcVerified) {
      return {
        label: 'Brak weryfikacji OIDC',
        cls: 'bg-[#450A0A]/70 border-[#991B1B] text-[#FCA5A5]',
      };
    }
    if (!cg.hasRequiredTokenScope) {
      return {
        label: 'Brak zakresu tokens.use.direct',
        cls: 'bg-[#450A0A]/70 border-[#991B1B] text-[#FCA5A5]',
      };
    }
    if (cg.quotaState.exhausted) {
      return {
        label: 'Wyczerpano limit planu ChatGPT',
        cls: 'bg-[#451A03]/75 border-[#D97706] text-[#FCD34D]',
      };
    }
    if (cg.modelsCatalogStatus !== 'ok' || cg.models.length === 0) {
      return {
        label:
          cg.modelsCatalogStatus === 'unfetched'
            ? 'Pobierz katalog modeli'
            : 'Katalog modeli niegotowy',
        cls: 'bg-[#451A03]/70 border-[#92400E] text-[#FDE68A]',
      };
    }
    if (!cg.selectedModelId || !cg.models.some((m) => m.id === cg.selectedModelId)) {
      return {
        label: 'Wybierz model ChatGPT',
        cls: 'bg-[#451A03]/70 border-[#B45309] text-[#FCD34D]',
      };
    }
    return {
      label: 'ChatGPT: Gotowy (SIWC)',
      cls: 'bg-[#052E16]/70 border-[#166534] text-[#4ADE80]',
    };
  }

  if (selectedProviderId === 'gemini') {
    const gm = providerStatus?.gemini;
    if (!gm || !gm.configured) {
      return {
        label: 'Gemini: brak klucza serwera',
        cls: 'bg-[#27272A]/80 border-[#3F3F46] text-[#A1A1AA]',
      };
    }
    if (gm.quotaState.exhausted) {
      return {
        label: 'Gemini: limit Free Tier',
        cls: 'bg-[#451A03]/75 border-[#D97706] text-[#FCD34D]',
      };
    }
    return {
      label: 'Gemini: Gotowy (Free Tier)',
      cls: 'bg-[#052E16]/70 border-[#166534] text-[#4ADE80]',
    };
  }

  if (!status || status.connectionState === 'engine-unavailable') {
    return {
      label: 'Engine niedostępny',
      cls: 'bg-[#27272A]/80 border-[#3F3F46] text-[#A1A1AA]',
    };
  }
  if (status.connectionState === 'unauthorized') {
    return {
      label: 'Brak autoryzacji',
      cls: 'bg-[#451A03]/70 border-[#92400E] text-[#FBBF24]',
    };
  }
  if (status.connectionState === 'rate-limited') {
    return {
      label: 'Limit zapytań (HTTP 429)',
      cls: 'bg-[#451A03]/75 border-[#D97706] text-[#FCD34D]',
    };
  }
  if (status.connectionState === 'engine-reachable') {
    return {
      label: 'Engine osiągalny (model niegotowy)',
      cls: 'bg-[#451A03]/60 border-[#92400E] text-[#FDE68A]',
    };
  }
  return {
    label: 'Gotowy',
    cls: 'bg-[#052E16]/70 border-[#166534] text-[#4ADE80]',
  };
}

function formatStorageMode(mode: AndyStatusResponse['storageMode'] | undefined): string {
  switch (mode) {
    case 'safeStorage':
      return 'Windows DPAPI (Electron safeStorage)';
    case 'env':
      return 'Zmienna środowiskowa serwera';
    case 'memory-only':
      return 'Pamięć procesu serwera (bez zapisu na dysk)';
    default:
      return 'Brak zapisanego tokenu';
  }
}

function formatSiwcStorageMode(
  mode: NonNullable<AIProvidersStatusResponse['chatgpt']>['storageMode'] | undefined
): string {
  switch (mode) {
    case 'safeStorage':
      return 'Windows DPAPI (Electron safeStorage)';
    case 'aes-256-gcm':
      return 'Szyfrowanie AES-256-GCM (0600 / ACL)';
    case 'memory-only':
      return 'Wyłącznie pamięć procesu serwera';
    default:
      return 'Brak zapisanej sesji';
  }
}

export const AndyAssistantPanel: React.FC<AndyAssistantPanelProps> = ({
  status,
  statusLoading,
  phase,
  commandText,
  activeJobId,
  cancelPending,
  queuePosition,
  proposal,
  clarificationQuestion,
  diagnosticMessage,
  diagnosticsEnabled,
  diagnosticReport,
  activeProjectName,
  hasActivePhoto,
  canSubmitWithoutEngine = false,
  routeNotice = null,
  creativePlan = null,
  creativePlanWillSkipSegmentation = false,
  creativeStepResults = [],
  creativeProgress = null,
  creativePreview = null,
  creativeCommitting = false,
  creativeTransactionDiagnostics = null,
  creativeBlueprint = null,
  lastAiPlanUndoInfo = null,
  providerStatus = null,
  selectedProviderId = 'andy-local',
  providerBusy = false,
  wantCloudImagePreview = false,
  lastProviderTiming = null,
  lastProviderMeta = null,
  onSelectProvider,
  onRefreshProvidersStatus,
  onStartChatGPTLogin,
  onPollChatGPTAuth,
  onRefreshChatGPTModels,
  onRunChatGPTDiagnosticTest,
  onLogoutChatGPT,
  onAcknowledgeChatGPTPolicy,
  onToggleWantCloudImagePreview,
  onSetCloudImageConsent,
  onChangeCommandText,
  onRefreshStatus,
  onSaveConfig,
  onToggleDiagnostics,
  onInterpret,
  onCancel,
  onApproveProposal,
  onRejectProposal,
  onExecuteCreativePlan,
  onExecuteCreativePreview,
  onUndoEntireAiPlan,
  onDiscardCreativePlan,
  onToggleBeforeAfterCanvas,
  onRunSyncDiagnostic,
}) => {
  const [configOpen, setConfigOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagBusy, setDiagBusy] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [copiedChatGptDiag, setCopiedChatGptDiag] = useState(false);
  const [urlInput, setUrlInput] = useState(status?.engineUrl || ANDY_DEFAULT_ENGINE_URL);
  const [tokenInput, setTokenInput] = useState('');
  const [modelInput, setModelInput] = useState(status?.modelId || ANDY_DEFAULT_MODEL_ID);
  const [savingConfig, setSavingConfig] = useState(false);

  const isInferring =
    phase === 'queued' || phase === 'processing' || phase === 'executing-plan';
  const isWaitingApproval =
    phase === 'awaiting-approval' || phase === 'plan-ready';
  const badge = getPhaseBadge(phase, status, selectedProviderId, providerStatus);

  const activeProviderReady =
    selectedProviderId === 'chatgpt'
      ? Boolean(providerStatus?.providers?.chatgpt?.available)
      : selectedProviderId === 'gemini'
        ? Boolean(providerStatus?.providers?.gemini?.available)
        : status?.connectionState === 'ready';

  const activeProviderCaps = providerStatus?.providers?.[selectedProviderId] ?? null;
  const cgStatus = providerStatus?.chatgpt ?? null;
  const gmStatus = providerStatus?.gemini ?? null;

  const currentCloudConsent =
    selectedProviderId === 'chatgpt'
      ? Boolean(providerStatus?.cloudImageConsentByProvider?.chatgpt)
      : selectedProviderId === 'gemini'
        ? Boolean(providerStatus?.cloudImageConsentByProvider?.gemini)
        : false;

  const canSubmit =
    !isInferring &&
    !isWaitingApproval &&
    !creativeCommitting &&
    !cancelPending &&
    !activeJobId &&
    Boolean(commandText.trim()) &&
    hasActivePhoto &&
    (activeProviderReady || canSubmitWithoutEngine);

  const handleSaveConfigSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      await onSaveConfig({
        engineUrl: urlInput.trim() || ANDY_DEFAULT_ENGINE_URL,
        modelId: modelInput.trim() || ANDY_DEFAULT_MODEL_ID,
        ...(tokenInput.trim() ? { token: tokenInput.trim() } : {}),
      });
      setTokenInput('');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleClearToken = async () => {
    setSavingConfig(true);
    try {
      await onSaveConfig({ clearToken: true });
      setTokenInput('');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRefreshAll = () => {
    onRefreshStatus();
    if (onRefreshProvidersStatus) {
      void onRefreshProvidersStatus();
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <Bot className="w-4 h-4 text-[#38BDF8]" />
            <h3 className="text-[13px] font-semibold text-[#F4F4F5]">
              Centrum AI – Asystent fotograficzny
            </h3>
          </div>
          <p className="text-[10.5px] text-[#8E8E98] mt-0.5">
            Architektura wielomodelowa: ChatGPT (abonament) · Gemini (Free Tier) · Andy AI Engine (lokalny Qwen).
          </p>
        </div>
        <button
          type="button"
          onClick={handleRefreshAll}
          disabled={statusLoading || isInferring || providerBusy}
          title="Odśwież status dostawców AI"
          className="p-1.5 rounded bg-[#18181F] hover:bg-[#22222C] border border-[#2C2C38] text-[#A1A1AA] hover:text-white disabled:opacity-40 cursor-pointer shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${statusLoading || providerBusy ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Multi-Provider Selector (ChatGPT / Gemini / Andy Local) */}
      <div className="p-2.5 rounded-lg bg-[#131317] border border-[#282832] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] font-semibold text-[#E4E4E7]">
            Aktywny dostawca AI
          </span>
          <span className={`px-2 py-0.5 rounded text-[9.5px] font-semibold border ${badge.cls}`}>
            {badge.label}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              {
                id: 'chatgpt' as const,
                title: 'ChatGPT',
                sub: 'Abonament',
                icon: Cloud,
                ready: Boolean(providerStatus?.providers?.chatgpt?.available),
              },
              {
                id: 'gemini' as const,
                title: 'Gemini',
                sub: 'Free Tier',
                icon: Sparkles,
                ready: Boolean(providerStatus?.providers?.gemini?.available),
              },
              {
                id: 'andy-local' as const,
                title: 'Andy AI',
                sub: 'Lokalny',
                icon: Cpu,
                ready: status?.connectionState === 'ready',
              },
            ] as const
          ).map((item) => {
            const active = selectedProviderId === item.id;
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                disabled={isInferring || providerBusy || !onSelectProvider}
                onClick={() => void onSelectProvider?.(item.id)}
                className={`p-2 rounded-md border text-left transition-colors cursor-pointer disabled:opacity-50 ${
                  active
                    ? 'bg-[#172554]/60 border-[#3B82F6] text-white'
                    : 'bg-[#0E0E12] hover:bg-[#181820] border-[#262632] text-[#A1A1AA]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#60A5FA]' : 'text-[#71717A]'}`} />
                  <span
                    className={`w-2 h-2 rounded-full ${
                      item.ready ? 'bg-[#4ADE80]' : 'bg-[#52525B]'
                    }`}
                    title={item.ready ? 'Gotowy' : 'Wymaga konfiguracji lub niedostępny'}
                  />
                </div>
                <div className="text-[10.5px] font-semibold mt-1 truncate">{item.title}</div>
                <div className="text-[9px] text-[#8E8E98] truncate">{item.sub}</div>
              </button>
            );
          })}
        </div>

        {activeProviderCaps && (
          <div className="pt-1.5 border-t border-[#202029] text-[10px] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#8E8E98]">Rozliczanie:</span>
              <span className="text-[#E4E4E7] font-medium">{activeProviderCaps.billingLabel}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#8E8E98]">Model aktywny:</span>
              <span className="font-mono-num text-[#7DD3FC] truncate">
                {activeProviderCaps.activeModelId ?? '—'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#8E8E98]">Aktywny projekt:</span>
              <span className="text-[#E4E4E7] truncate" title={activeProjectName}>
                {activeProjectName}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Consent-guarded suggestion to switch to ChatGPT after SIWC login */}
      {providerStatus?.switchSuggestionPending && selectedProviderId !== 'chatgpt' && (
        <div className="p-2.5 rounded-lg bg-[#0E1E2E] border border-[#1D4ED8] text-[10px] text-[#BFDBFE] space-y-2">
          <div className="font-semibold text-white">
            Zalogowano przez ChatGPT (zakres chatgpt.tokens.use.direct potwierdzony)
          </div>
          <p className="leading-snug text-[#93C5FD]">
            Lumina nie przełącza dostawcy automatycznie bez Twojej zgody. Możesz teraz przełączyć Centrum AI na ChatGPT lub pozostać przy bieżącym dostawcy.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isInferring || providerBusy}
              onClick={() => void onSelectProvider?.('chatgpt')}
              className="flex-1 py-1.5 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-[10.5px] font-semibold text-white cursor-pointer"
            >
              Przełącz na ChatGPT
            </button>
          </div>
        </div>
      )}

      {/* Provider-specific Status & Controls */}
      {selectedProviderId === 'chatgpt' && (
        <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[#F4F4F5] flex items-center gap-1.5">
              <Cloud className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Sign in with ChatGPT (SIWC)</span>
            </span>
            <span className="text-[9.5px] font-mono-num text-[#93C5FD]">
              {cgStatus?.oidcVerified && cgStatus?.hasRequiredTokenScope
                ? 'OIDC + tokens.use.direct OK'
                : cgStatus?.authState === 'authenticated'
                  ? !cgStatus?.oidcVerified
                    ? 'Brak OIDC'
                    : 'Brak zakresu'
                  : 'OAuth PKCE + OIDC'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-y-1 text-[10px] pt-1 border-t border-[#202029]">
            <span className="text-[#8E8E98]">Magazyn sesji:</span>
            <span className="text-right text-[#E4E4E7]">
              {formatSiwcStorageMode(cgStatus?.storageMode)}
            </span>
            <span className="text-[#8E8E98]">Host ID (agent):</span>
            <span className="text-right font-mono-num text-[#A1A1AA] truncate" title={cgStatus?.extAgentHostId}>
              {cgStatus?.extAgentHostId ? `${cgStatus.extAgentHostId.slice(0, 22)}…` : '—'}
            </span>
            <span className="text-[#8E8E98]">Klient OAuth:</span>
            <span className="text-right font-mono-num text-[#A1A1AA] truncate">
              {cgStatus?.clientId ?? 'rejestracja dynamiczna'}
            </span>
          </div>

          {/* Auth actions */}
          {cgStatus?.authState !== 'authenticated' ? (
            <div className="space-y-2">
              <button
                type="button"
                disabled={providerBusy || isInferring || !onStartChatGPTLogin}
                onClick={() => void onStartChatGPTLogin?.()}
                className="w-full py-2 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>
                  {cgStatus?.authState === 'pending'
                    ? 'Rozpocznij logowanie ChatGPT ponownie'
                    : 'Zaloguj przez ChatGPT'}
                </span>
              </button>

              {cgStatus?.authState === 'pending' && cgStatus.pendingAuthUrl && (
                <div className="p-2 rounded bg-[#0F172A] border border-[#1E3A8A] space-y-1.5 text-[10px]">
                  <div className="text-[#BFDBFE]">
                    Dokończ logowanie w przeglądarce systemowej (callback 127.0.0.1).
                  </div>
                  <div className="flex items-center gap-1.5">
                    <a
                      href={cgStatus.pendingAuthUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex-1 py-1 px-2 rounded bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-center font-medium flex items-center justify-center gap-1"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Otwórz logowanie OpenAI</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => void onPollChatGPTAuth?.()}
                      className="py-1 px-2 rounded bg-[#182235] hover:bg-[#22304A] border border-[#2D3F5E] text-[#93C5FD] cursor-pointer"
                    >
                      Sprawdź
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {cgStatus.migratedInvalidModelId && (
                <div className="p-2 rounded bg-[#2A1809] border border-[#B45309] text-[10px] text-[#FDE68A] space-y-1.5">
                  <div className="font-semibold flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#FBBF24]" />
                    <span>
                      Zapisany model „{cgStatus.migratedInvalidModelId}” nie występuje w katalogu Twojego konta i został unieważniony.
                    </span>
                  </div>
                  {cgStatus.models.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {cgStatus.models.slice(0, 6).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          disabled={providerBusy || isInferring}
                          onClick={() => void onSelectProvider?.('chatgpt', m.id)}
                          className="px-2 py-0.5 rounded bg-[#182235] hover:bg-[#22304A] border border-[#2D3F5E] text-[9.5px] font-mono-num text-[#93C5FD] cursor-pointer"
                        >
                          Wybierz: {m.displayName || m.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {(cgStatus.modelsCatalogStatus === 'empty' ||
                cgStatus.modelsCatalogStatus === 'invalid' ||
                cgStatus.modelsCatalogStatus === 'error') && (
                <div className="p-2 rounded bg-[#2B1418] border border-[#7F1D1D] text-[10px] text-[#FECACA] leading-snug">
                  {cgStatus.modelsCatalogError ||
                    'Katalog modeli ChatGPT (/v1/models) jest pusty lub niezgodny z kontraktem SIWC — inferencja zablokowana.'}
                </div>
              )}

              <div>
                <label className="block text-[10px] text-[#9A9AA6] mb-1">
                  Model ChatGPT (katalog konta /v1/models · visibility=&quot;list&quot;)
                </label>
                <div className="flex items-center gap-1.5">
                  <select
                    value={cgStatus.selectedModelId ?? ''}
                    disabled={providerBusy || isInferring || cgStatus.models.length === 0}
                    onChange={(e) => {
                      if (e.target.value) {
                        void onSelectProvider?.('chatgpt', e.target.value);
                      }
                    }}
                    className="flex-1 px-2 py-1.5 rounded bg-[#0E0E12] border border-[#2C2C36] text-[11px] font-mono-num text-white focus:outline-none focus:border-[#3B82F6] disabled:opacity-50"
                  >
                    <option value="" disabled>
                      {cgStatus.models.length === 0
                        ? '— Brak dostępnych modeli w /v1/models —'
                        : '— Wybierz model z katalogu konta —'}
                    </option>
                    {cgStatus.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName && m.displayName !== m.id
                          ? `${m.displayName} (${m.id})`
                          : m.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={providerBusy || isInferring}
                    onClick={() => void onRefreshChatGPTModels?.()}
                    title="Odśwież katalog modeli z OpenAI /v1/models"
                    className="p-1.5 rounded bg-[#18181F] hover:bg-[#22222C] border border-[#2C2C38] text-[#A1A1AA] hover:text-white cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {onRunChatGPTDiagnosticTest && (
                <button
                  type="button"
                  disabled={
                    providerBusy ||
                    isInferring ||
                    !cgStatus.oidcVerified ||
                    !cgStatus.hasRequiredTokenScope
                  }
                  onClick={() => void onRunChatGPTDiagnosticTest()}
                  className="w-full py-1.5 px-2.5 rounded bg-[#182235] hover:bg-[#21304A] disabled:opacity-45 border border-[#2D456E] text-[10.5px] font-medium text-[#93C5FD] flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                >
                  {providerBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>Test połączenia i inferencji ChatGPT</span>
                </button>
              )}

              <button
                type="button"
                disabled={providerBusy || isInferring}
                onClick={() => void onLogoutChatGPT?.()}
                className="w-full py-1.5 px-2.5 rounded bg-[#2B1418] hover:bg-[#3F1D22] border border-[#7F1D1D] text-[10.5px] font-medium text-[#FCA5A5] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Wyloguj z ChatGPT</span>
              </button>
            </div>
          )}

          {/* Safe ChatGPT SIWC Model Discovery & Inference Diagnostic Report */}
          {(cgStatus?.lastInferenceDiagnostic || cgStatus?.catalogStructure) && (
            <div className="p-2.5 rounded bg-[#0D1017] border border-[#242B3A] space-y-1.5 text-[9.5px] text-[#CBD5E1]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#7DD3FC]">
                  Bezpieczny raport diagnostyczny ChatGPT (SIWC)
                </span>
                {cgStatus.lastInferenceDiagnostic && (
                  <span
                    className={`font-mono-num px-1.5 py-0.5 rounded border ${
                      cgStatus.lastInferenceDiagnostic.ok
                        ? 'bg-[#052E16]/60 border-[#166534] text-[#4ADE80]'
                        : 'bg-[#450A0A]/60 border-[#7F1D1D] text-[#FCA5A5]'
                    }`}
                  >
                    {cgStatus.lastInferenceDiagnostic.ok
                      ? `OK (${cgStatus.lastInferenceDiagnostic.inferenceMs} ms)`
                      : `${cgStatus.lastInferenceDiagnostic.errorCategory}: ${cgStatus.lastInferenceDiagnostic.errorCode ?? 'FAIL'}`}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono-num text-[9px] text-[#94A3B8]">
                <span>Katalog /v1/models:</span>
                <span className="text-right text-[#E2E8F0]">
                  {cgStatus.modelsCatalogStatus} ({cgStatus.models.length} list /{' '}
                  {cgStatus.catalogStructure?.totalEntries ?? 0} total)
                </span>
                <span>Wybrany model:</span>
                <span className="text-right text-[#E2E8F0] truncate">
                  {cgStatus.lastInferenceDiagnostic?.selectedModel ??
                    cgStatus.selectedModelId ??
                    'brak'}
                </span>
                {cgStatus.lastInferenceDiagnostic && (
                  <>
                    <span>HTTP / request_id:</span>
                    <span className="text-right text-[#E2E8F0] truncate">
                      {cgStatus.lastInferenceDiagnostic.httpStatus ?? '—'} /{' '}
                      {cgStatus.lastInferenceDiagnostic.requestId ?? '—'}
                    </span>
                    <span>Pola żądania:</span>
                    <span className="text-right text-[#E2E8F0] truncate">
                      {cgStatus.lastInferenceDiagnostic.requestFieldNames.join(', ') || '—'}
                    </span>
                  </>
                )}
              </div>

              {cgStatus.lastInferenceDiagnostic?.minimalInferenceStage && (
                <div className="text-[9px] text-[#94A3B8] space-y-0.5 border-t border-[#1E2432] pt-1">
                  <div>
                    1) Test minimalny (LUMINA_OK):{' '}
                    <span
                      className={
                        cgStatus.lastInferenceDiagnostic.minimalInferenceStage.ok
                          ? 'text-[#4ADE80]'
                          : 'text-[#FCA5A5]'
                      }
                    >
                      {cgStatus.lastInferenceDiagnostic.minimalInferenceStage.ok
                        ? `PASS (completed, ${cgStatus.lastInferenceDiagnostic.minimalInferenceStage.inferenceMs} ms)`
                        : `FAIL (${cgStatus.lastInferenceDiagnostic.minimalInferenceStage.errorCategory}/${cgStatus.lastInferenceDiagnostic.minimalInferenceStage.errorCode ?? 'err'})`}
                    </span>
                  </div>
                  {cgStatus.lastInferenceDiagnostic.structuredPlanStage && (
                    <div>
                      2) Plan fotograficzny JSON:{' '}
                      <span
                        className={
                          cgStatus.lastInferenceDiagnostic.structuredPlanStage.ok
                            ? 'text-[#4ADE80]'
                            : cgStatus.lastInferenceDiagnostic.structuredPlanStage.executed
                              ? 'text-[#FCA5A5]'
                              : 'text-[#A1A1AA]'
                        }
                      >
                        {cgStatus.lastInferenceDiagnostic.structuredPlanStage.ok
                          ? `PASS (${cgStatus.lastInferenceDiagnostic.structuredPlanStage.inferenceMs} ms)`
                          : cgStatus.lastInferenceDiagnostic.structuredPlanStage.executed
                            ? `FAIL (${cgStatus.lastInferenceDiagnostic.structuredPlanStage.errorCategory}/${cgStatus.lastInferenceDiagnostic.structuredPlanStage.errorCode ?? 'err'})`
                            : 'POMINIĘTY'}
                      </span>
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={async () => {
                  const safeReport = {
                    generatedAt: new Date().toISOString(),
                    catalogStatus: cgStatus?.modelsCatalogStatus ?? 'unfetched',
                    catalogError: cgStatus?.modelsCatalogError ?? null,
                    catalogStructure: cgStatus?.catalogStructure ?? null,
                    availableModels: (cgStatus?.models ?? []).map((m) => ({
                      slug: m.id,
                      display_name: m.displayName || m.label,
                      visibility: m.visibility || 'list',
                    })),
                    selectedModel:
                      cgStatus?.lastInferenceDiagnostic?.selectedModel ??
                      cgStatus?.selectedModelId ??
                      null,
                    migratedInvalidModelId: cgStatus?.migratedInvalidModelId ?? null,
                    inferenceDiagnostic: cgStatus?.lastInferenceDiagnostic ?? null,
                  };
                  try {
                    await navigator.clipboard.writeText(JSON.stringify(safeReport, null, 2));
                    setCopiedChatGptDiag(true);
                    window.setTimeout(() => setCopiedChatGptDiag(false), 2500);
                  } catch {
                    setCopiedChatGptDiag(false);
                  }
                }}
                className="w-full py-1 px-2 rounded bg-[#151C2B] hover:bg-[#1D273B] border border-[#2A3954] text-[9.5px] font-medium text-[#93C5FD] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copiedChatGptDiag ? (
                  <>
                    <Check className="w-3 h-3 text-[#4ADE80]" />
                    <span className="text-[#4ADE80]">Skopiowano bezpieczny raport ChatGPT</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Kopiuj bezpieczny raport diagnostyczny ChatGPT</span>
                  </>
                )}
              </button>
            </div>
          )}

          {/* ChatGPT Plan Usage + Additional Credits Honest Notice & Official Usage Link */}
          <div className="p-2.5 rounded bg-[#0D111A] border border-[#232B3D] space-y-2 text-[9.5px] text-[#CBD5E1]">
            <div className="font-semibold text-[#7DD3FC] flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>ChatGPT Plan Usage i dodatkowe kredyty (bez klucza API)</span>
            </div>
            <p className="leading-relaxed text-[#94A3B8]">{CHATGPT_PLAN_USAGE_POLICY_SUMMARY}</p>
            <a
              href={cgStatus?.usageSettingsUrl || CHATGPT_USAGE_SETTINGS_URL}
              target="_blank"
              rel="noreferrer"
              className="w-full py-1.5 px-2.5 rounded bg-[#162033] hover:bg-[#1E2C45] border border-[#2D3E5E] text-[10px] font-medium text-[#93C5FD] flex items-center justify-center gap-1.5"
            >
              <ExternalLink className="w-3 h-3 shrink-0" />
              <span>Zarządzaj limitami i kredytami w ChatGPT Usage</span>
            </a>
            <label className="flex items-start gap-2 pt-0.5 text-[10px] text-[#E4E4E7] cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(cgStatus?.policyAcknowledged)}
                onChange={(e) => void onAcknowledgeChatGPTPolicy?.(e.target.checked)}
                className="mt-0.5 accent-[#38BDF8]"
              />
              <span>
                Rozumiem zasady rozliczania ChatGPT Plan Usage (w tym ewentualnych dodatkowych kredytów na koncie ChatGPT) oraz brak automatycznych fallbacków w Luminie.
              </span>
            </label>
          </div>

          {/* Quota exhausted manual switch prompt (NO auto fallback!) */}
          {(cgStatus?.quotaState?.exhausted || cgStatus?.lastError) && (
            <div className="p-2.5 rounded bg-[#2A1809] border border-[#B45309] text-[10px] text-[#FDE68A] space-y-2">
              <div className="font-semibold flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-[#FBBF24]" />
                <span>{cgStatus?.lastError || cgStatus?.quotaState?.note}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void onSelectProvider?.('gemini')}
                  className="flex-1 py-1 px-2 rounded bg-[#1B2234] hover:bg-[#242F47] border border-[#334155] text-[#93C5FD] cursor-pointer"
                >
                  Przełącz na Gemini
                </button>
                <button
                  type="button"
                  onClick={() => void onSelectProvider?.('andy-local')}
                  className="flex-1 py-1 px-2 rounded bg-[#1B2234] hover:bg-[#242F47] border border-[#334155] text-[#93C5FD] cursor-pointer"
                >
                  Przełącz na Andy (Qwen)
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {selectedProviderId === 'gemini' && (
        <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[#F4F4F5] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Gemini — planowanie fotograficzne (Free Tier)</span>
            </span>
            <span
              className={`text-[9.5px] font-mono-num ${
                gmStatus?.configured ? 'text-[#4ADE80]' : 'text-[#FBBF24]'
              }`}
            >
              {gmStatus?.configured ? 'Klucz serwera OK' : 'Brak klucza serwera'}
            </span>
          </div>

          {gmStatus && (
            <div>
              <label className="block text-[10px] text-[#9A9AA6] mb-1">
                Model planowania Gemini (oddzielny od „Stwórz z AI”)
              </label>
              <select
                value={gmStatus.selectedModelId}
                disabled={providerBusy || isInferring}
                onChange={(e) => void onSelectProvider?.('gemini', e.target.value)}
                className="w-full px-2 py-1.5 rounded bg-[#0E0E12] border border-[#2C2C36] text-[11px] font-mono-num text-white focus:outline-none focus:border-[#3B82F6]"
              >
                {gmStatus.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <p className="text-[9.5px] text-[#94A3B8] leading-relaxed">
            {gmStatus?.note ||
              'Adapter planowania Gemini korzysta wyłącznie z bezpiecznego proxy po stronie serwera. Zakładka „Stwórz z AI” (gemini-nano-banana-2.1) działa niezależnie.'}
          </p>

          {(!gmStatus?.configured || gmStatus?.quotaState?.exhausted) && (
            <div className="flex items-center gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => void onSelectProvider?.('chatgpt')}
                className="flex-1 py-1 px-2 rounded bg-[#1B2234] hover:bg-[#242F47] border border-[#334155] text-[10px] text-[#93C5FD] cursor-pointer"
              >
                Przełącz na ChatGPT
              </button>
              <button
                type="button"
                onClick={() => void onSelectProvider?.('andy-local')}
                className="flex-1 py-1 px-2 rounded bg-[#1B2234] hover:bg-[#242F47] border border-[#334155] text-[10px] text-[#93C5FD] cursor-pointer"
              >
                Przełącz na Andy (Qwen)
              </button>
            </div>
          )}
        </div>
      )}

      {/* Photography Privacy Control for Cloud Providers (default histogram+metadata ONLY) */}
      {(selectedProviderId === 'chatgpt' || selectedProviderId === 'gemini') && (
        <div className="p-2.5 rounded-lg bg-[#10141E] border border-[#222B3F] space-y-2 text-[10px]">
          <div className="flex items-center gap-1.5 font-semibold text-[#7DD3FC]">
            <Eye className="w-3.5 h-3.5 shrink-0" />
            <span>Prywatność zdjęcia w chmurze</span>
          </div>
          <p className="text-[#94A3B8] leading-snug">
            Domyślnie do {selectedProviderId === 'chatgpt' ? 'ChatGPT' : 'Gemini'} wysyłany jest wyłącznie histogram (64 biny), parametry suwaków i metadane kadru (bez oryginału, EXIF, GPS ani ścieżek plików).
          </p>
          <label className="flex items-start gap-2 text-[#E4E4E7] cursor-pointer">
            <input
              type="checkbox"
              checked={currentCloudConsent}
              disabled={providerBusy || isInferring}
              onChange={(e) => {
                const granted = e.target.checked;
                void onSetCloudImageConsent?.(selectedProviderId, granted);
                if (!granted) onToggleWantCloudImagePreview?.(false);
              }}
              className="mt-0.5 accent-[#38BDF8]"
            />
            <span>
              Wyrażam świadomą zgodę na przesyłanie pomniejszonego podglądu zdjęcia do{' '}
              <strong>{selectedProviderId === 'chatgpt' ? 'ChatGPT (OpenAI)' : 'Gemini (Google)'}</strong>.
            </span>
          </label>
          <label
            className={`flex items-start gap-2 ${
              currentCloudConsent ? 'text-[#CBD5E1] cursor-pointer' : 'text-[#64748B] cursor-not-allowed'
            }`}
          >
            <input
              type="checkbox"
              checked={Boolean(currentCloudConsent && wantCloudImagePreview)}
              disabled={!currentCloudConsent || providerBusy || isInferring}
              onChange={(e) => onToggleWantCloudImagePreview?.(e.target.checked)}
              className="mt-0.5 accent-[#38BDF8]"
            />
            <span>Dołącz pomniejszony podgląd obrazu (maks. 768 px) do następnego polecenia</span>
          </label>
        </div>
      )}

      {/* Live Engine & Model Status Card (for local Andy AI Engine) */}
      {selectedProviderId === 'andy-local' && (
        <>
          <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2">
            <div className="grid grid-cols-2 gap-y-1 text-[10.5px]">
              <span className="text-[#8E8E98]">Wersja Engine:</span>
              <span className="text-right font-mono-num text-[#E4E4E7]">
                {status?.engineVersion ?? '—'}
              </span>

              <span className="text-[#8E8E98]">Model:</span>
              <span
                className="text-right font-mono-num text-[#7DD3FC] truncate"
                title={status?.resolvedModelId || status?.modelId || ANDY_DEFAULT_MODEL_ID}
              >
                {status?.resolvedModelId || status?.modelId || ANDY_DEFAULT_MODEL_ID}
              </span>

              <span className="text-[#8E8E98]">Routing modelu:</span>
              <span
                className={`text-right font-mono-num ${
                  status?.routingReady ? 'text-[#4ADE80]' : 'text-[#A1A1AA]'
                }`}
                title={
                  status?.routingDecisionStatus
                    ? `${status.routingDecisionStatus}${status.modelLoadState ? ` (${status.modelLoadState})` : ''}`
                    : undefined
                }
              >
                {status?.routingReady
                  ? status.routingDecisionStatus || 'RESOLVED_EXECUTABLE'
                  : status?.connectionState === 'engine-unavailable'
                    ? 'Brak połączenia'
                    : status?.routingDecisionStatus || 'Niegotowy'}
              </span>

              <span className="text-[#8E8E98]">Inferencja:</span>
              <span
                className={`text-right font-mono-num ${
                  status?.inferenceConfirmed
                    ? 'text-[#4ADE80]'
                    : status?.routingReady
                      ? 'text-[#93C5FD]'
                      : 'text-[#A1A1AA]'
                }`}
              >
                {status?.inferenceConfirmed
                  ? 'Potwierdzona'
                  : status?.routingReady
                    ? status.modelLoadState
                      ? `Gotowy (${status.modelLoadState})`
                      : 'Gotowy (na żądanie)'
                    : 'Niepotwierdzona'}
              </span>
            </div>

            {status?.statusStale && (
              <div className="p-2 rounded bg-[#1E170A] border border-[#78350F] text-[10px] text-[#FDE68A] leading-relaxed">
                Zachowano ostatni potwierdzony status modelu
                {status.lastConfirmedAt
                  ? ` (${new Date(status.lastConfirmedAt).toLocaleTimeString('pl-PL')})`
                  : ''}
                {' — dane mogą być nieaktualne do czasu odnowienia limitu.'}
                {typeof status.retryAfterSeconds === 'number' && status.retryAfterSeconds > 0
                  ? ` Odnowienie limitu za ok. ${status.retryAfterSeconds} s.`
                  : ''}
              </div>
            )}
          </div>

          {/* Secure Token & Connection Configuration (Server-side / safeStorage only) */}
          <div className="rounded-lg bg-[#131317] border border-[#282832] overflow-hidden">
            <button
              type="button"
              onClick={() => {
                if (!configOpen && status) {
                  setUrlInput(status.engineUrl);
                  setModelInput(status.modelId);
                }
                setConfigOpen((v) => !v);
              }}
              className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-medium text-[#D4D4D8] hover:text-white hover:bg-[#191920] cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Autoryzacja i adres Engine</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className={`text-[9.5px] font-mono-num ${
                    status?.tokenConfigured ? 'text-[#4ADE80]' : 'text-[#FBBF24]'
                  }`}
                >
                  {status?.tokenConfigured ? 'Token zapisany' : 'Brak tokenu'}
                </span>
                {configOpen ? (
                  <ChevronUp className="w-3.5 h-3.5 text-[#71717A]" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" />
                )}
              </span>
            </button>

            {configOpen && (
              <form
                onSubmit={handleSaveConfigSubmit}
                className="p-3 pt-2 border-t border-[#22222B] space-y-2.5"
              >
                <div>
                  <label className="block text-[10px] text-[#9A9AA6] mb-1">
                    Adres lokalny Andy AI Engine
                  </label>
                  <input
                    type="url"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder={ANDY_DEFAULT_ENGINE_URL}
                    className="w-full px-2.5 py-1.5 rounded bg-[#0E0E12] border border-[#2C2C36] text-[11px] font-mono-num text-white focus:outline-none focus:border-[#3B82F6]"
                  />
                </div>

                <div>
                  <label className="block text-[10px] text-[#9A9AA6] mb-1">
                    Identyfikator modelu Engine
                  </label>
                  <input
                    type="text"
                    value={modelInput}
                    onChange={(e) => setModelInput(e.target.value)}
                    placeholder={ANDY_DEFAULT_MODEL_ID}
                    className="w-full px-2.5 py-1.5 rounded bg-[#0E0E12] border border-[#2C2C36] text-[11px] font-mono-num text-white focus:outline-none focus:border-[#3B82F6]"
                  />
                </div>

                <div>
                  <label className="block text-[10px] text-[#9A9AA6] mb-1">
                    Token Bearer klienta <code className="text-[#7DD3FC]">lumina</code>
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder={
                      status?.tokenConfigured
                        ? 'Wpisz nowy token, aby zastąpić obecny'
                        : 'Wklej token Bearer z D:\\AndyAI\\Config'
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-[#0E0E12] border border-[#2C2C36] text-[11px] font-mono-num text-white focus:outline-none focus:border-[#3B82F6]"
                  />
                  <div className="mt-1 text-[9.5px] text-[#71717A] flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3 text-[#38BDF8] shrink-0" />
                    <span>Magazyn: {formatStorageMode(status?.storageMode)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="submit"
                    disabled={savingConfig}
                    className="flex-1 py-1.5 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    {savingConfig ? 'Zapisywanie...' : 'Zapisz i sprawdź'}
                  </button>
                  {status?.tokenConfigured && (
                    <button
                      type="button"
                      disabled={savingConfig}
                      onClick={handleClearToken}
                      title="Usuń zapisany token klienta lumina"
                      className="py-1.5 px-2.5 rounded bg-[#2B1418] hover:bg-[#3F1D22] border border-[#7F1D1D] text-[11px] text-[#FCA5A5] cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={status?.connectionState !== 'ready' || isInferring}
                  onClick={onRunSyncDiagnostic}
                  className="w-full py-1.5 px-2 rounded bg-[#181C26] hover:bg-[#202736] border border-[#2D384F] text-[10.5px] text-[#93C5FD] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Test diagnostyczny /api/v1/inference (bez zmian zdjęcia)
                </button>
              </form>
            )}
          </div>
        </>
      )}

      {/* Diagnostic banner across any provider */}
      {(diagnosticMessage || (selectedProviderId === 'andy-local' && status?.diagnosticMessage)) && (
        <div className="p-2.5 rounded-lg bg-[#0E1016] border border-[#222533] text-[10px] text-[#CBD5E1] leading-relaxed whitespace-pre-wrap break-words">
          {diagnosticMessage || status?.diagnosticMessage}
        </div>
      )}

      {/* Command Input */}
      <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2.5">
        <label className="block text-[11px] font-semibold text-[#E4E4E7]">
          Polecenie fotograficzne (PL)
        </label>
        <textarea
          rows={3}
          value={commandText}
          onChange={(e) => onChangeCommandText(e.target.value)}
          disabled={isInferring || isWaitingApproval}
          placeholder="Wpisz dowolne polecenie po polsku (nie tylko z podpowiedzi), np. Zrób z tego miniaturę na YouTube, Zrób elegancki plakat albo Nadaj zdjęciu dramatyczny charakter"
          className="w-full px-2.5 py-2 rounded-md bg-[#0E0E12] border border-[#2C2C36] text-[11.5px] text-white placeholder-[#52525B] focus:outline-none focus:border-[#3B82F6] resize-none disabled:opacity-60"
        />
        <p className="text-[9.5px] text-[#71717A] leading-snug">
          {selectedProviderId === 'andy-local'
            ? 'Andy dobiera parametry na podstawie histogramu, ekspozycji i ustawień edytora (bez wysyłania zdjęcia).'
            : currentCloudConsent && wantCloudImagePreview
              ? `Tryb wizualny (za Twoją zgodą): do ${selectedProviderId === 'chatgpt' ? 'ChatGPT' : 'Gemini'} trafi histogram, metadane oraz pomniejszony podgląd obrazu.`
              : `Tryb prywatny: do ${selectedProviderId === 'chatgpt' ? 'ChatGPT' : 'Gemini'} trafi wyłącznie histogram, warstwy, detekcja twarzy i metadane (bez obrazu).`}
        </p>

        <div className="flex flex-wrap gap-1">
          {EXAMPLE_COMMANDS.map((example) => (
            <button
              key={example}
              type="button"
              disabled={isInferring || isWaitingApproval}
              onClick={() => onChangeCommandText(example)}
              className="px-2 py-0.5 rounded bg-[#1B1B22] hover:bg-[#252530] border border-[#2C2C38] text-[9.5px] text-[#A1A1AA] hover:text-white cursor-pointer disabled:opacity-40"
            >
              {example}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => onInterpret()}
            className="flex-1 py-2 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#1E293B] disabled:text-[#64748B] text-[11.5px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed transition-colors"
          >
            {isInferring ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            <span>{isInferring ? 'Przetwarzanie...' : 'Interpretuj'}</span>
          </button>

          {(isInferring || isWaitingApproval || Boolean(activeJobId)) && (
            <button
              type="button"
              onClick={onCancel}
              className="py-2 px-3 rounded-md bg-[#2B1418] hover:bg-[#3F1D22] border border-[#7F1D1D] text-[11.5px] font-semibold text-[#FCA5A5] flex items-center gap-1 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>{cancelPending ? 'Ponów anulowanie' : 'Anuluj'}</span>
            </button>
          )}
        </div>

        {/* Pending / unconfirmed cancellation warning (preserves job_id until Engine confirms) */}
        {cancelPending && activeJobId && (
          <div className="p-2.5 rounded bg-[#2B1418]/75 border border-[#991B1B] text-[10.5px] text-[#FECACA] space-y-1.5">
            <div className="font-semibold text-[#FCA5A5]">
              Oczekiwanie na potwierdzenie anulowania zadania
            </div>
            <div className="font-mono-num text-[9.5px] text-[#FCA5A5]/90 break-all">
              ID zadania: {activeJobId}
            </div>
            <button
              type="button"
              onClick={onCancel}
              className="w-full py-1.5 px-2 rounded bg-[#7F1D1D]/70 hover:bg-[#991B1B] text-[10.5px] font-semibold text-white cursor-pointer"
            >
              Ponów anulowanie zadania
            </button>
          </div>
        )}

        {/* Queue / Processing real state */}
        {isInferring && (
          <div className="p-2.5 rounded bg-[#0F172A]/70 border border-[#1E3A8A] text-[10.5px] text-[#BFDBFE] space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold">
                {phase === 'queued'
                  ? 'Zadanie w kolejce'
                  : selectedProviderId === 'chatgpt'
                    ? 'Planowanie odpowiedzi przez ChatGPT (SIWC)...'
                    : selectedProviderId === 'gemini'
                      ? 'Planowanie odpowiedzi przez Gemini...'
                      : 'Trwa interpretacja przez Qwen'}
              </span>
              {typeof queuePosition === 'number' && (
                <span className="font-mono-num text-[10px] text-[#93C5FD]">
                  Kolejka: #{queuePosition}
                </span>
              )}
            </div>
            {activeJobId && (
              <div className="font-mono-num text-[9.5px] text-[#93C5FD]/80 break-all">
                ID zadania: {activeJobId}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Separated Timings Card */}
      {lastProviderTiming && (
        <div className="p-2.5 rounded-lg bg-[#0E121A] border border-[#1E293B] space-y-1 text-[9.5px]">
          <div className="flex items-center justify-between gap-2 text-[#7DD3FC] font-semibold">
            <span className="flex items-center gap-1">
              <Clock className="w-3 h-3" />
              <span>Czasy etapów (pomiar rzeczywisty)</span>
            </span>
            {lastProviderMeta && (
              <span className="font-mono-num text-[#93C5FD]">
                {lastProviderMeta.providerId} · {lastProviderMeta.modelId} ·{' '}
                {lastProviderMeta.imageAttached ? 'z podglądem' : 'tylko metadane'}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono-num text-[#CBD5E1]">
            <span>Kontekst:</span>
            <span className="text-right">{lastProviderTiming.contextBuildMs} ms</span>
            <span>Inferencja modelu:</span>
            <span className="text-right">{lastProviderTiming.inferenceMs} ms</span>
            <span>Walidacja Zod:</span>
            <span className="text-right">{lastProviderTiming.planValidationMs} ms</span>
            <span>Wykonanie planu:</span>
            <span className="text-right">{lastProviderTiming.planExecutionMs} ms</span>
            <span className="font-semibold text-white">Łącznie:</span>
            <span className="text-right font-semibold text-white">
              {lastProviderTiming.totalMs} ms
            </span>
          </div>
        </div>
      )}

      {/* Task Router Classification Notice */}
      {routeNotice && (
        <div className="p-2.5 rounded-lg bg-[#10141E] border border-[#222B3F] space-y-1">
          <div className="flex items-center justify-between gap-2 text-[10px]">
            <span className="font-semibold text-[#7DD3FC]">
              Ścieżka Task Router:{' '}
              {routeNotice.route === 'deterministic'
                ? 'Deterministyczna (lokalna)'
                : routeNotice.route === 'creative-plan'
                  ? 'Plan wieloetapowy (Creative Studio)'
                  : 'Otwarty planer kreatywny'}
            </span>
            <span className="font-mono-num text-[9.5px] px-1.5 py-0.5 rounded bg-[#182235] text-[#93C5FD]">
              AI: {routeNotice.qwenCallCount}×
            </span>
          </div>
          <p className="text-[10px] text-[#A1A1AA] leading-snug">{routeNotice.reason}</p>
        </div>
      )}

      {/* Creative Plan Ready */}
      {phase === 'plan-ready' && creativePlan && (
        <div className="p-3 rounded-lg bg-[#131824] border border-[#2D4A78] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-white flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Plan AI (kolejne etapy edycji)</span>
            </span>
            <span className="text-[9.5px] font-mono-num text-[#93C5FD]">
              {creativePlan.planner_source !== 'deterministic-router'
                ? `${lastProviderMeta?.providerId ?? 'AI'} (1×) + PlanExecutor`
                : 'Plan lokalny (0× AI)'}
            </span>
          </div>

          <div className="text-[10.5px] text-[#CBD5E1] bg-[#0D1017] px-2 py-1.5 rounded border border-[#222838] space-y-1">
            <div>
              Cel: <span className="text-white">{creativePlan.goal}</span>
            </div>
            {creativePlan.target_format_summary && (
              <div className="text-[9.5px] text-[#7DD3FC] font-mono-num">
                Format: {creativePlan.target_format_summary}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            {creativePlan.steps.map((step, idx) => {
              const willSkip =
                step.tool === 'birefnet_segmentation' && creativePlanWillSkipSegmentation;
              return (
                <div
                  key={step.step_id}
                  className="p-2 rounded bg-[#0D1017] border border-[#222838] space-y-1"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[10.5px] font-medium text-[#E4E4E7]">
                      {idx + 1}. {step.title}
                    </span>
                    <span className="text-[9px] font-mono-num text-[#7DD3FC] shrink-0">
                      {step.tool}
                    </span>
                  </div>
                  <div className="text-[9.5px] text-[#8E8E98]">
                    {willSkip
                      ? 'Optymalizacja: zostanie pominięty — istnieje aktywna maska obiektu.'
                      : step.expected_result}
                  </div>
                  {step.dependencies.length > 0 && (
                    <div className="text-[9px] font-mono-num text-[#64748B]">
                      Zależności: {step.dependencies.join(', ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <p className="text-[9.5px] text-[#94A3B8] leading-snug">
            Każdy wykonany etap zostanie zapisany bezpośrednio w projekcie jako osobny krok w historii Undo (Ctrl+Z), bez konieczności dodatkowego zatwierdzania.
          </p>

          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={onExecuteCreativePlan ?? onExecuteCreativePreview}
              className="flex-1 py-2 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-[11.5px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Wykonaj plan AI</span>
            </button>
            <button
              type="button"
              onClick={onDiscardCreativePlan}
              className="py-2 px-3 rounded-md bg-[#2B1418] hover:bg-[#3F1D22] border border-[#7F1D1D] text-[11.5px] font-semibold text-[#FCA5A5] flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Anuluj</span>
            </button>
          </div>
        </div>
      )}

      {/* Executing Multi-step Plan Directly */}
      {phase === 'executing-plan' && (
        <div className="p-3 rounded-lg bg-[#0F172A]/80 border border-[#1E3A8A] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[#BFDBFE] flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#60A5FA]" />
              <span>Wykonywanie planu AI</span>
            </span>
            {creativeProgress && (
              <span className="text-[10px] font-mono-num text-[#93C5FD]">
                {creativeProgress.pct}%
              </span>
            )}
          </div>

          {creativeProgress?.stage && (
            <div className="text-[10px] text-[#93C5FD]">{creativeProgress.stage}</div>
          )}

          {creativeStepResults.length > 0 && (
            <div className="space-y-1">
              {creativeStepResults.map((s) => (
                <div
                  key={s.stepId}
                  className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#0B1120] border border-[#1E293B] text-[10px]"
                >
                  <span className="text-[#E2E8F0] truncate">{s.title}</span>
                  <span className="font-mono-num text-[9.5px] text-[#93C5FD] shrink-0">
                    {s.status === 'completed'
                      ? s.historyStepCreated
                        ? 'zapisano (+1 Undo)'
                        : 'wykonano'
                      : s.status === 'skipped'
                        ? 'pominięto'
                        : s.status === 'running'
                          ? 'w trakcie...'
                          : s.status === 'failed'
                            ? 'błąd (cofnięto)'
                            : s.status === 'cancelled'
                              ? 'anulowano'
                              : 'oczekuje'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Creative Execution Report + Independent Before/After + Step-level Undo & Optional Whole-Plan Undo */}
      {creativePreview &&
        phase !== 'executing-plan' &&
        phase !== 'plan-ready' &&
        phase !== 'stale' && (() => {
          const stepsCreated =
            creativePreview.report.undoStepsCreated ??
            creativePreview.report.steps.filter((s) => s.historyStepCreated).length;
          const reportStatus = creativePreview.report.status;
          const isFailed = reportStatus === 'failed';
          const isCancelled = reportStatus === 'cancelled';

          return (
            <div
              className={`p-3 rounded-lg border space-y-2.5 ${
                isFailed
                  ? 'bg-[#2B1418]/40 border-[#991B1B]'
                  : isCancelled
                    ? 'bg-[#18181B]/80 border-[#3F3F46]'
                    : 'bg-[#052E16]/30 border-[#166534]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-white">
                  {isFailed
                    ? `Plan zatrzymany na błędzie (${stepsCreated} kroków Undo zachowano)`
                    : isCancelled
                      ? `Plan przerwany (${stepsCreated} kroków Undo zachowano)`
                      : stepsCreated > 0
                        ? `Wykonano plan AI (+${stepsCreated} ${
                            stepsCreated === 1 ? 'krok' : stepsCreated < 5 ? 'kroki' : 'kroków'
                          } Undo)`
                        : 'Plan AI zakończony'}
                </span>
                {onToggleBeforeAfterCanvas && (
                  <button
                    type="button"
                    onClick={onToggleBeforeAfterCanvas}
                    className="px-2 py-0.5 rounded bg-[#1B2234] hover:bg-[#242F47] border border-[#334155] text-[9.5px] text-[#93C5FD] flex items-center gap-1 cursor-pointer"
                  >
                    <SplitSquareHorizontal className="w-3 h-3" />
                    <span>Porównaj na płótnie</span>
                  </button>
                )}
              </div>

              {(creativePreview.beforePreviewDataUrl ||
                creativePreview.afterPreviewDataUrl) && (
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <div className="text-[9.5px] font-semibold text-[#94A3B8]">
                      Przed (stan bazowy)
                    </div>
                    <div className="aspect-video rounded overflow-hidden bg-[#0B0D12] border border-[#262B3A] flex items-center justify-center">
                      {creativePreview.beforePreviewDataUrl ? (
                        <img
                          src={creativePreview.beforePreviewDataUrl}
                          alt="Podgląd przed wykonaniem planu"
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <span className="text-[9px] text-[#64748B]">Brak miniatury</span>
                      )}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="text-[9.5px] font-semibold text-[#60A5FA]">
                      Po (stan bieżący)
                    </div>
                    <div className="aspect-video rounded overflow-hidden bg-[#0B0D12] border border-[#2D4A78] flex items-center justify-center">
                      {creativePreview.afterPreviewDataUrl ? (
                        <img
                          src={creativePreview.afterPreviewDataUrl}
                          alt="Podgląd po wykonaniu planu"
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <span className="text-[9px] text-[#64748B]">Brak miniatury</span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-1">
                {creativePreview.report.steps.map((s) => (
                  <div
                    key={s.stepId}
                    className="p-2 rounded bg-[#0D1017] border border-[#222838] text-[10px] space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#E4E4E7]">{s.title}</span>
                      <span
                        className={`font-mono-num text-[9px] px-1.5 py-0.5 rounded shrink-0 ${
                          s.status === 'skipped'
                            ? 'bg-[#1E293B] text-[#93C5FD]'
                            : s.status === 'completed'
                              ? 'bg-[#052E16] text-[#4ADE80]'
                              : s.status === 'failed'
                                ? 'bg-[#450A0A] text-[#FCA5A5]'
                                : 'bg-[#27272A] text-[#D4D4D8]'
                        }`}
                      >
                        {s.status === 'skipped'
                          ? 'pominięto'
                          : s.status === 'failed'
                            ? 'błąd (wycofano)'
                            : s.status === 'cancelled'
                              ? 'anulowano'
                              : s.historyStepCreated
                                ? `+1 Undo · ${s.durationMs} ms`
                                : `${s.durationMs} ms`}
                      </span>
                    </div>
                    <div className="text-[9.5px] text-[#94A3B8]">
                      {s.status === 'failed' && s.errorMessage ? s.errorMessage : s.summary}
                    </div>
                  </div>
                ))}
              </div>

              <div className="p-2 rounded bg-[#0B0E14] border border-[#1E2534] space-y-1 text-[9.5px]">
                <div className="flex items-center gap-1 font-semibold text-[#7DD3FC]">
                  <Clock className="w-3 h-3" />
                  <span>Telemetria wykonania planu</span>
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono-num text-[#CBD5E1]">
                  <span>Kontekst:</span>
                  <span className="text-right">{creativePreview.report.metrics.contextBuildMs} ms</span>
                  <span>Planowanie AI ({creativePreview.report.metrics.qwenCallCount}×):</span>
                  <span className="text-right">{creativePreview.report.metrics.qwenInferenceMs} ms</span>
                  <span>Walidacja planu:</span>
                  <span className="text-right">{creativePreview.report.metrics.planValidationMs} ms</span>
                  <span>BiRefNet ONNX:</span>
                  <span className="text-right">{creativePreview.report.metrics.birefnetMs} ms</span>
                  <span>Kompozycja (format/crop/tło/tekst):</span>
                  <span className="text-right">{creativePreview.report.metrics.compositionMs ?? 0} ms</span>
                  <span>Render podglądu:</span>
                  <span className="text-right">{creativePreview.report.metrics.previewRenderMs} ms</span>
                  <span className="font-semibold text-white">Łącznie:</span>
                  <span className="text-right font-semibold text-white">
                    {creativePreview.report.metrics.totalMs} ms
                  </span>
                </div>
                <div className="text-[9px] text-[#94A3B8] pt-0.5">
                  Środowisko: {creativePreview.report.metrics.vramInfo}
                </div>
              </div>

              {stepsCreated > 0 && (
                <div className="space-y-1.5 pt-0.5">
                  <p className="text-[9.5px] text-[#A1A1AA] leading-snug">
                    Każdy ukończony etap jest już częścią projektu i można go cofnąć pojedynczo przez Ctrl+Z.
                  </p>
                  {lastAiPlanUndoInfo?.canUndoPlan && onUndoEntireAiPlan ? (
                    <button
                      type="button"
                      onClick={onUndoEntireAiPlan}
                      className="w-full py-1.5 px-2.5 rounded-md bg-[#27272A] hover:bg-[#3F3F46] border border-[#52525B] text-[10.5px] font-medium text-[#E4E4E7] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      <span>
                        Cofnij cały plan AI ({lastAiPlanUndoInfo.contiguousStepsCount}{' '}
                        {lastAiPlanUndoInfo.contiguousStepsCount === 1 ? 'krok' : 'kroków'})
                      </span>
                    </button>
                  ) : lastAiPlanUndoInfo?.blockedReason ? (
                    <p className="text-[9.5px] text-[#FBBF24] leading-snug">
                      {lastAiPlanUndoInfo.blockedReason}
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          );
        })()}

      {/* Creative Studio Blueprint */}
      {phase === 'blueprint-ready' && creativeBlueprint && (
        <div className="p-3 rounded-lg bg-[#16172A] border border-[#4338CA] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[#E0E7FF]">
              Creative Studio — Blueprint YouTube ({creativeBlueprint.targetFormat.width}×
              {creativeBlueprint.targetFormat.height})
            </span>
            <span className="text-[9px] font-mono-num px-1.5 py-0.5 rounded bg-[#312E81] text-[#C7D2FE]">
              Tylko projekt
            </span>
          </div>

          <p className="text-[10px] text-[#C7D2FE] leading-relaxed">
            Kompletna architektura i schematy Zod są gotowe, ale następujące narzędzia wymagają wdrożenia w silniku wykonawczym przed automatycznym uruchomieniem:{' '}
            <code className="text-[#FDE68A]">
              {creativeBlueprint.missingExecutableTools.join(', ')}
            </code>
            .
          </p>

          <div className="space-y-1">
            {creativeBlueprint.steps.map((s, idx) => (
              <div
                key={s.step_id}
                className="p-2 rounded bg-[#0E101D] border border-[#2E2F54] text-[10px] space-y-0.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#E2E8F0]">
                    {idx + 1}. {s.title}
                  </span>
                  <span
                    className={`font-mono-num text-[9px] px-1.5 py-0.5 rounded ${
                      s.implementedInExecutor
                        ? 'bg-[#052E16] text-[#4ADE80]'
                        : 'bg-[#312E81] text-[#C7D2FE]'
                    }`}
                  >
                    {s.tool}
                  </span>
                </div>
                <div className="text-[9.5px] text-[#94A3B8]">{s.expected_result}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Clarification Question */}
      {phase === 'clarification' && clarificationQuestion && (
        <div className="p-3 rounded-lg bg-[#271708]/70 border border-[#92400E] space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#FBBF24]">
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>Doprecyzuj polecenie</span>
          </div>
          <p className="text-[11px] text-[#FDE68A] leading-relaxed">
            {clarificationQuestion}
          </p>
          <p className="text-[9.5px] text-[#D97706]">
            Nie wykonano żadnych zmian na zdjęciu ani w historii Undo.
          </p>
        </div>
      )}

      {/* Stale State Warning */}
      {phase === 'stale' && (
        <div className="p-3 rounded-lg bg-[#2B1418]/80 border border-[#991B1B] space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#FCA5A5]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Propozycja nieaktualna</span>
          </div>
          <p className="text-[10.5px] text-[#FECACA] leading-relaxed">
            Projekt, zdjęcie lub parametry suwaków zmieniły się w trakcie analizy albo przed zatwierdzeniem. Aby chronić Twoje ręczne zmiany, nie zastosowano starej propozycji.
          </p>
          <button
            type="button"
            disabled={(!canSubmitWithoutEngine && !activeProviderReady) || !commandText.trim()}
            onClick={() => onInterpret()}
            className="w-full py-1.5 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-[11px] font-semibold text-white cursor-pointer"
          >
            Ponów interpretację dla bieżącego stanu
          </button>
        </div>
      )}

      {/* Single-step Proposal */}
      {proposal &&
        !creativePreview &&
        proposal.kind !== 'clarification' &&
        (phase === 'awaiting-approval' || phase === 'executed') && (
          <div
            className={`p-3 rounded-lg border space-y-2.5 ${
              phase === 'executed'
                ? 'bg-[#052E16]/30 border-[#166534]'
                : 'bg-[#141722] border-[#2D4A78]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-white">
                {phase === 'executed' ? 'Zastosowana korekcja' : 'Propozycja zmian (Przed / Po)'}
              </span>
              <span className="text-[9.5px] font-mono-num text-[#93C5FD]">
                {proposal.tool}
              </span>
            </div>

            <div className="text-[10.5px] text-[#CBD5E1] bg-[#0D1017] px-2 py-1.5 rounded border border-[#222838]">
              Intencja: <span className="text-white">{proposal.intent}</span>
            </div>

            {proposal.kind === 'adjustments' ? (
              <div className="overflow-hidden rounded border border-[#262B3A] bg-[#0D0F14]">
                <table className="w-full text-[10.5px]">
                  <thead>
                    <tr className="bg-[#151823] text-[#8E95A8] border-b border-[#262B3A]">
                      <th className="text-left py-1.5 px-2 font-medium">Parametr</th>
                      <th className="text-right py-1.5 px-2 font-medium">Przed</th>
                      <th className="text-right py-1.5 px-2 font-medium">Po</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E222E]">
                    {proposal.changes.map((ch) => (
                      <tr key={ch.key}>
                        <td className="py-1.5 px-2 text-[#E4E4E7]">
                          <div>{ch.label}</div>
                          <div className="text-[9px] text-[#71717A] font-mono-num">
                            {ch.mode === 'delta'
                              ? `Δ ${ch.requestedValue > 0 ? '+' : ''}${ch.requestedValue}`
                              : 'set'}
                            {ch.clamped ? ' · przycięto' : ''}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono-num text-[#A1A1AA]">
                          {ch.kind === 'boolean'
                            ? ch.before
                              ? 'Wł.'
                              : 'Wył.'
                            : ch.before}
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono-num font-semibold text-[#60A5FA]">
                          {ch.kind === 'boolean'
                            ? ch.after
                              ? 'Wł.'
                              : 'Wył.'
                            : ch.after}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-2 rounded bg-[#0D0F14] border border-[#262B3A] text-[11px] text-[#E4E4E7]">
                {proposal.summaryLines[0]}
              </div>
            )}

            {phase === 'awaiting-approval' && (
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={onApproveProposal}
                  className="flex-1 py-2 px-3 rounded-md bg-[#16A34A] hover:bg-[#15803D] text-[11.5px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Zastosuj</span>
                </button>
                <button
                  type="button"
                  onClick={onRejectProposal}
                  className="flex-1 py-2 px-3 rounded-md bg-[#2B1418] hover:bg-[#3F1D22] border border-[#7F1D1D] text-[11.5px] font-semibold text-[#FCA5A5] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Odrzuć</span>
                </button>
              </div>
            )}
          </div>
        )}

      {/* Optional Pre-Zod Diagnostics Section */}
      <div className="rounded-lg bg-[#131317] border border-[#282832] overflow-hidden">
        <button
          type="button"
          onClick={() => setDiagOpen((v) => !v)}
          className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-medium text-[#D4D4D8] hover:text-white hover:bg-[#191920] cursor-pointer"
        >
          <span className="flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Diagnostyka Centrum AI / Engine</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span
              className={`text-[9.5px] font-mono-num ${
                diagnosticsEnabled ? 'text-[#4ADE80]' : 'text-[#71717A]'
              }`}
            >
              {diagnosticsEnabled ? 'Aktywna (RAM)' : 'Wyłączona'}
            </span>
            {diagOpen ? (
              <ChevronUp className="w-3.5 h-3.5 text-[#71717A]" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" />
            )}
          </span>
        </button>

        {diagOpen && (
          <div className="p-3 pt-2 border-t border-[#22222B] space-y-2.5">
            <label className="flex items-start gap-2 text-[10.5px] text-[#D4D4D8] cursor-pointer">
              <input
                type="checkbox"
                checked={diagnosticsEnabled}
                disabled={diagBusy}
                onChange={async (e) => {
                  const next = e.target.checked;
                  setDiagBusy(true);
                  try {
                    await onToggleDiagnostics(next);
                  } finally {
                    setDiagBusy(false);
                  }
                }}
                className="mt-0.5 accent-[#38BDF8]"
              />
              <span>
                Zbieraj diagnostykę żądania i surowej odpowiedzi Engine przed walidacją Zod (tylko w pamięci sesji, bez tokenów i danych osobowych).
              </span>
            </label>

            {!diagnosticsEnabled ? (
              <p className="text-[10px] text-[#71717A]">
                Diagnostyka jest domyślnie wyłączona. Włącz opcję powyżej, aby przechwycić następny raport Engine.
              </p>
            ) : !diagnosticReport ? (
              <p className="text-[10px] text-[#93C5FD]">
                Diagnostyka włączona (pamięć RAM). Wyślij polecenie w trybie lokalnym Andy AI Engine, aby przechwycić raport.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-x-2 gap-y-1 p-2 rounded bg-[#0E0E12] border border-[#24242E] text-[10px]">
                  <span className="text-[#8E8E98]">request_id:</span>
                  <span className="text-right font-mono-num text-[#E4E4E7] break-all">
                    {diagnosticReport.request_id}
                  </span>
                  <span className="text-[#8E8E98]">job_id:</span>
                  <span className="text-right font-mono-num text-[#E4E4E7] break-all">
                    {diagnosticReport.job_id ?? '—'}
                  </span>
                  <span className="text-[#8E8E98]">model_id:</span>
                  <span className="text-right font-mono-num text-[#E4E4E7] break-all">
                    {diagnosticReport.model_id ?? '—'}
                  </span>
                  <span className="text-[#8E8E98]">duration_ms:</span>
                  <span className="text-right font-mono-num text-[#E4E4E7]">
                    {diagnosticReport.duration_ms !== null ? `${diagnosticReport.duration_ms} ms` : '—'}
                  </span>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-[#CBD5E1]">
                    Walidacja Zod ({diagnosticReport.zodErrors.length} błędów):
                  </div>
                  {diagnosticReport.zodErrors.length === 0 ? (
                    <div className="p-2 rounded bg-[#052E16]/40 border border-[#166534] text-[10px] text-[#4ADE80]">
                      Walidacja Zod zakończona sukcesem.
                    </div>
                  ) : (
                    <ul className="p-2 rounded bg-[#2B1418]/70 border border-[#7F1D1D] text-[9.5px] font-mono-num text-[#FECACA] space-y-1 max-h-32 overflow-y-auto">
                      {diagnosticReport.zodErrors.map((zErr, i) => (
                        <li key={`${i}-${zErr}`} className="break-words">
                          {i + 1}. {zErr}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <pre className="p-2 rounded bg-[#0E0E12] border border-[#24242E] text-[9.5px] font-mono-num text-[#FDE68A] whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
                  {JSON.stringify(diagnosticReport.output, null, 2)}
                </pre>

                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(
                        JSON.stringify(
                          {
                            engineReport: diagnosticReport,
                            creativeTransaction: creativeTransactionDiagnostics,
                          },
                          null,
                          2
                        )
                      );
                      setCopiedDiag(true);
                      window.setTimeout(() => setCopiedDiag(false), 2500);
                    } catch {
                      setCopiedDiag(false);
                    }
                  }}
                  className="w-full py-1.5 px-2.5 rounded bg-[#181C26] hover:bg-[#202736] border border-[#2D384F] text-[10.5px] font-medium text-[#93C5FD] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {copiedDiag ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#4ADE80]" />
                      <span className="text-[#4ADE80]">Skopiowano raport diagnostyczny</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Kopiuj raport diagnostyczny</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {diagnosticsEnabled && creativeTransactionDiagnostics && (
              <div className="space-y-1.5 pt-2 border-t border-[#22222B]">
                <div className="text-[10px] font-semibold text-[#7DD3FC]">
                  Diagnostyka transakcji Creative Agent (RAM)
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 p-2 rounded bg-[#0E0E12] border border-[#24242E] text-[9.5px] font-mono-num">
                  <span className="text-[#8E8E98]">sessionId:</span>
                  <span className="text-right text-[#E4E4E7] break-all">
                    {creativeTransactionDiagnostics.sessionId}
                  </span>
                  <span className="text-[#8E8E98]">status:</span>
                  <span className="text-right text-[#4ADE80]">
                    {creativeTransactionDiagnostics.status}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Offline / Isolation reassurance */}
      <p className="text-[10px] leading-relaxed text-[#71717A]">
        Lokalny Andy AI Engine (Qwen) działa całkowicie offline niezależnie od chmury. Po uruchomieniu planu AI kolejne etapy zapisują się bezpośrednio w projekcie z indywidualnym cofaniem Ctrl+Z.
      </p>
    </div>
  );
};
