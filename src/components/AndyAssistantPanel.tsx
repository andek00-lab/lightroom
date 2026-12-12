import React, { useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  FileText,
  KeyRound,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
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
  CreativeExecutionPlan,
  CreativeExecutionReport,
  CreativeStepExecutionResult,
  CreativeStudioBlueprint,
  TaskRouteKind,
} from '../shared/creativeAgentContract';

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
  creativeBlueprint?: CreativeStudioBlueprint | null;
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
  onExecuteCreativePreview?: () => void;
  onCommitCreativePreview?: () => void;
  onDiscardCreativePlan?: () => void;
  onToggleBeforeAfterCanvas?: () => void;
  onRunSyncDiagnostic: () => void;
}

const EXAMPLE_COMMANDS = [
  'Zamień tło na niebieskie i dopasuj oświetlenie postaci',
  'Zrób miniaturkę YouTube z mojego zdjęcia',
  'Ociepl zdjęcie',
  'Usuń głębokie cienie',
  'Popraw zdjęcie',
  'Ustaw ekspozycję na -0,5 EV',
];

function getPhaseBadge(
  phase: AndyWorkflowPhase,
  status: AndyStatusResponse | null
): { label: string; cls: string } {
  switch (phase) {
    case 'queued':
      return {
        label: 'Interpretacja w kolejce',
        cls: 'bg-[#172554]/70 border-[#1D4ED8] text-[#93C5FD]',
      };
    case 'processing':
      return {
        label: 'Interpretacja wykonywana',
        cls: 'bg-[#172554]/70 border-[#2563EB] text-[#60A5FA]',
      };
    case 'plan-ready':
      return {
        label: 'Plan gotowy (podgląd)',
        cls: 'bg-[#172554]/70 border-[#3B82F6] text-[#93C5FD]',
      };
    case 'executing-plan':
      return {
        label: 'Wykonywanie na stanie roboczym',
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
        label: 'Wykonano (+1 Undo)',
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
  creativeBlueprint = null,
  onChangeCommandText,
  onRefreshStatus,
  onSaveConfig,
  onToggleDiagnostics,
  onInterpret,
  onCancel,
  onApproveProposal,
  onRejectProposal,
  onExecuteCreativePreview,
  onCommitCreativePreview,
  onDiscardCreativePlan,
  onToggleBeforeAfterCanvas,
  onRunSyncDiagnostic,
}) => {
  const [configOpen, setConfigOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagBusy, setDiagBusy] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [urlInput, setUrlInput] = useState(status?.engineUrl || ANDY_DEFAULT_ENGINE_URL);
  const [tokenInput, setTokenInput] = useState('');
  const [modelInput, setModelInput] = useState(status?.modelId || ANDY_DEFAULT_MODEL_ID);
  const [savingConfig, setSavingConfig] = useState(false);

  const isInferring =
    phase === 'queued' || phase === 'processing' || phase === 'executing-plan';
  const isWaitingApproval =
    phase === 'awaiting-approval' || phase === 'plan-ready';
  const badge = getPhaseBadge(phase, status);
  const canSubmit =
    !isInferring &&
    !isWaitingApproval &&
    !cancelPending &&
    !activeJobId &&
    Boolean(commandText.trim()) &&
    hasActivePhoto &&
    (status?.connectionState === 'ready' || canSubmitWithoutEngine);

  const handleSaveConfigSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      await onSaveConfig({
        engineUrl: urlInput.trim() || ANDY_DEFAULT_ENGINE_URL,
        modelId: modelInput.trim() || ANDY_DEFAULT_MODEL_ID,
        ...(tokenInput.trim() ? { token: tokenInput.trim() } : {}),
      });
      // Immediately clear plaintext token from React state after transferring to backend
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

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <Bot className="w-4 h-4 text-[#38BDF8]" />
            <h3 className="text-[13px] font-semibold text-[#F4F4F5]">
              Andy AI – Asystent fotograficzny
            </h3>
          </div>
          <p className="text-[10.5px] text-[#8E8E98] mt-0.5">
            Lokalna interpretacja polskich poleceń przez Qwen i Andy AI Engine (klient RBAC: lumina).
          </p>
        </div>
        <button
          type="button"
          onClick={onRefreshStatus}
          disabled={statusLoading || isInferring}
          title="Odśwież status połączenia z Andy AI Engine"
          className="p-1.5 rounded bg-[#18181F] hover:bg-[#22222C] border border-[#2C2C38] text-[#A1A1AA] hover:text-white disabled:opacity-40 cursor-pointer shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${statusLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Live Engine & Model Status Card */}
      <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] text-[#8E8E98]">Status:</span>
          <span
            className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${badge.cls}`}
          >
            {badge.label}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-y-1 text-[10.5px] pt-1 border-t border-[#202029]">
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

          <span className="text-[#8E8E98]">Aktywny projekt:</span>
          <span className="text-right text-[#E4E4E7] truncate" title={activeProjectName}>
            {activeProjectName}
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

        {(diagnosticMessage || status?.diagnosticMessage) && (
          <div className="p-2 rounded bg-[#0E1016] border border-[#222533] text-[10px] text-[#CBD5E1] leading-relaxed whitespace-pre-wrap break-words">
            {diagnosticMessage || status?.diagnosticMessage}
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
          placeholder="Opisz efekt po polsku, np. Ociepl zdjęcie, Usuń głębokie cienie, Popraw zdjęcie albo Ustaw ekspozycję na -0,5 EV"
          className="w-full px-2.5 py-2 rounded-md bg-[#0E0E12] border border-[#2C2C36] text-[11.5px] text-white placeholder-[#52525B] focus:outline-none focus:border-[#3B82F6] resize-none disabled:opacity-60"
        />
        <p className="text-[9.5px] text-[#71717A] leading-snug">
          Andy dobiera parametry na podstawie histogramu, ekspozycji i ustawień edytora (bez wysyłania zdjęcia).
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

        {/* Queue / Processing real state (no fake progress bars) */}
        {isInferring && (
          <div className="p-2.5 rounded bg-[#0F172A]/70 border border-[#1E3A8A] text-[10.5px] text-[#BFDBFE] space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold">
                {phase === 'queued'
                  ? 'Zadanie w kolejce Engine'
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

      {/* Task Router Classification Notice */}
      {routeNotice && (
        <div className="p-2.5 rounded-lg bg-[#10141E] border border-[#222B3F] space-y-1">
          <div className="flex items-center justify-between gap-2 text-[10px]">
            <span className="font-semibold text-[#7DD3FC]">
              Ścieżka Task Router:{' '}
              {routeNotice.route === 'deterministic'
                ? 'Deterministyczna (lokalna)'
                : routeNotice.route === 'creative-plan'
                  ? 'Plan wieloetapowy (Creative Agent)'
                  : routeNotice.route === 'creative-studio-blueprint'
                    ? 'Blueprint Creative Studio'
                    : 'Autonomiczna fotografia (Qwen)'}
            </span>
            <span className="font-mono-num text-[9.5px] px-1.5 py-0.5 rounded bg-[#182235] text-[#93C5FD]">
              Qwen: {routeNotice.qwenCallCount}×
            </span>
          </div>
          <p className="text-[10px] text-[#A1A1AA] leading-snug">{routeNotice.reason}</p>
        </div>
      )}

      {/* Creative Plan Ready (Step 1 of Preview Workflow: Show Plan -> Approve Preview Execution) */}
      {phase === 'plan-ready' && creativePlan && (
        <div className="p-3 rounded-lg bg-[#131824] border border-[#2D4A78] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-white flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Plan wykonania (stan roboczy)</span>
            </span>
            <span className="text-[9.5px] font-mono-num text-[#93C5FD]">
              {creativePlan.planner_source === 'qwen-assisted'
                ? 'Qwen (1×) + PlanExecutor'
                : 'Plan lokalny (0× Qwen)'}
            </span>
          </div>

          <div className="text-[10.5px] text-[#CBD5E1] bg-[#0D1017] px-2 py-1.5 rounded border border-[#222838]">
            Cel: <span className="text-white">{creativePlan.goal}</span>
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
            Podgląd zostanie wykonany na roboczym stanie projektu. Oryginalne zdjęcie i historia Undo pozostaną nienaruszone do momentu kliknięcia „Zastosuj”.
          </p>

          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={onExecuteCreativePreview}
              className="flex-1 py-2 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-[11.5px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Wykonaj podgląd</span>
            </button>
            <button
              type="button"
              onClick={onDiscardCreativePlan}
              className="py-2 px-3 rounded-md bg-[#2B1418] hover:bg-[#3F1D22] border border-[#7F1D1D] text-[11.5px] font-semibold text-[#FCA5A5] flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Odrzuć</span>
            </button>
          </div>
        </div>
      )}

      {/* Executing Multi-step Plan on Working State */}
      {phase === 'executing-plan' && (
        <div className="p-3 rounded-lg bg-[#0F172A]/80 border border-[#1E3A8A] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[#BFDBFE] flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#60A5FA]" />
              <span>Wykonywanie planu na stanie roboczym</span>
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
                    {s.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Creative Preview Before/After + Step Report + Telemetry + Apply/Discard */}
      {creativePreview &&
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
                {phase === 'executed'
                  ? 'Zastosowano plan (+1 wspólny krok Undo)'
                  : 'Podgląd rezultatu (Przed / Po)'}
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
                    Po (stan roboczy)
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
                      className={`font-mono-num text-[9px] px-1.5 py-0.5 rounded ${
                        s.status === 'skipped'
                          ? 'bg-[#1E293B] text-[#93C5FD]'
                          : s.status === 'completed'
                            ? 'bg-[#052E16] text-[#4ADE80]'
                            : 'bg-[#27272A] text-[#D4D4D8]'
                      }`}
                    >
                      {s.status === 'skipped'
                        ? 'pominięto'
                        : `${s.durationMs} ms`}
                    </span>
                  </div>
                  <div className="text-[9.5px] text-[#94A3B8]">{s.summary}</div>
                </div>
              ))}
            </div>

            {/* Performance Telemetry */}
            <div className="p-2 rounded bg-[#0B0E14] border border-[#1E2534] space-y-1 text-[9.5px]">
              <div className="flex items-center gap-1 font-semibold text-[#7DD3FC]">
                <Clock className="w-3 h-3" />
                <span>Telemetria wydajności</span>
              </div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono-num text-[#CBD5E1]">
                <span>Kontekst:</span>
                <span className="text-right">{creativePreview.report.metrics.contextBuildMs} ms</span>
                <span>Qwen ({creativePreview.report.metrics.qwenCallCount}×):</span>
                <span className="text-right">{creativePreview.report.metrics.qwenInferenceMs} ms</span>
                <span>Walidacja planu:</span>
                <span className="text-right">{creativePreview.report.metrics.planValidationMs} ms</span>
                <span>BiRefNet ONNX:</span>
                <span className="text-right">{creativePreview.report.metrics.birefnetMs} ms</span>
                <span>Render podglądu:</span>
                <span className="text-right">{creativePreview.report.metrics.previewRenderMs} ms</span>
                <span className="font-semibold text-white">Łącznie:</span>
                <span className="text-right font-semibold text-white">
                  {creativePreview.report.metrics.totalMs} ms
                </span>
              </div>
              <div className="text-[9px] text-[#94A3B8] pt-0.5">
                Urządzenia: {creativePreview.report.metrics.vramInfo}
              </div>
            </div>

            {phase === 'awaiting-approval' && (
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={onCommitCreativePreview}
                  className="flex-1 py-2 px-3 rounded-md bg-[#16A34A] hover:bg-[#15803D] text-[11.5px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Zastosuj</span>
                </button>
                <button
                  type="button"
                  onClick={onDiscardCreativePlan}
                  className="flex-1 py-2 px-3 rounded-md bg-[#2B1418] hover:bg-[#3F1D22] border border-[#7F1D1D] text-[11.5px] font-semibold text-[#FCA5A5] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Odrzuć</span>
                </button>
              </div>
            )}
          </div>
        )}

      {/* Zadanie 5: Creative Studio Blueprint (YouTube Thumbnail 1280x720) */}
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
            disabled={!canSubmitWithoutEngine && status?.connectionState !== 'ready' || !commandText.trim()}
            onClick={() => onInterpret()}
            className="w-full py-1.5 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-[11px] font-semibold text-white cursor-pointer"
          >
            Ponów interpretację dla bieżącego stanu
          </button>
        </div>
      )}

      {/* Before / After Proposal + Explicit Approval (Single-step LUMINA-ANDY-02 / Deterministic) */}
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

      {/* Optional Pre-Zod Diagnostics Section (Default OFF, Memory-only, Never Persisted) */}
      <div className="rounded-lg bg-[#131317] border border-[#282832] overflow-hidden">
        <button
          type="button"
          onClick={() => setDiagOpen((v) => !v)}
          className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-medium text-[#D4D4D8] hover:text-white hover:bg-[#191920] cursor-pointer"
        >
          <span className="flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Diagnostyka Andy AI</span>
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
                Zbieraj diagnostykę żądania i surowej odpowiedzi Engine przed walidacją Zod (tylko w pamięci sesji, bez zapisu na dysk, bez tokenów i danych osobowych).
              </span>
            </label>

            {!diagnosticsEnabled ? (
              <p className="text-[10px] text-[#71717A]">
                Diagnostyka jest domyślnie wyłączona. Włącz opcję powyżej, a następnie uruchom polecenie lub test synchroniczny, aby obejrzeć i skopiować raport.
              </p>
            ) : !diagnosticReport ? (
              <p className="text-[10px] text-[#93C5FD]">
                Diagnostyka włączona (tylko pamięć RAM). Wyślij polecenie albo uruchom test diagnostyczny, aby przechwycić następny raport Engine.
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

                  <span className="text-[#8E8E98]">capability_id:</span>
                  <span className="text-right font-mono-num text-[#7DD3FC]">
                    {diagnosticReport.capability_id}
                  </span>

                  <span className="text-[#8E8E98]">model_id:</span>
                  <span className="text-right font-mono-num text-[#E4E4E7] break-all">
                    {diagnosticReport.model_id ?? '—'}
                  </span>

                  <span className="text-[#8E8E98]">device_used:</span>
                  <span className="text-right font-mono-num text-[#E4E4E7]">
                    {diagnosticReport.device_used ?? '—'}
                  </span>

                  <span className="text-[#8E8E98]">duration_ms:</span>
                  <span className="text-right font-mono-num text-[#E4E4E7]">
                    {diagnosticReport.duration_ms !== null ? `${diagnosticReport.duration_ms} ms` : '—'}
                  </span>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-[#CBD5E1]">
                    payload.command:
                  </div>
                  <pre className="p-2 rounded bg-[#0E0E12] border border-[#24242E] text-[9.5px] font-mono-num text-[#E4E4E7] whitespace-pre-wrap break-words max-h-24 overflow-y-auto">
                    {diagnosticReport.payload.command}
                  </pre>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-[#CBD5E1]">
                    Wszystkie błędy walidacji Zod ({diagnosticReport.zodErrors.length}):
                  </div>
                  {diagnosticReport.zodErrors.length === 0 ? (
                    <div className="p-2 rounded bg-[#052E16]/40 border border-[#166534] text-[10px] text-[#4ADE80]">
                      Walidacja Zod zakończona sukcesem (0 błędów).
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

                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-[#CBD5E1]">
                    Surowe output (przed Zod):
                  </div>
                  <pre className="p-2 rounded bg-[#0E0E12] border border-[#24242E] text-[9.5px] font-mono-num text-[#FDE68A] whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
                    {JSON.stringify(diagnosticReport.output, null, 2)}
                  </pre>
                </div>

                {diagnosticReport.metrics && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-semibold text-[#CBD5E1]">
                      Metadane techniczne Engine (metrics):
                    </div>
                    <pre className="p-2 rounded bg-[#0E0E12] border border-[#24242E] text-[9.5px] font-mono-num text-[#93C5FD] whitespace-pre-wrap break-words max-h-28 overflow-y-auto">
                      {JSON.stringify(diagnosticReport.metrics, null, 2)}
                    </pre>
                  </div>
                )}

                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-[#CBD5E1]">
                    payload.available_actions:
                  </div>
                  <pre className="p-2 rounded bg-[#0E0E12] border border-[#24242E] text-[9.5px] font-mono-num text-[#A1A1AA] whitespace-pre-wrap break-words max-h-28 overflow-y-auto">
                    {JSON.stringify(diagnosticReport.payload.available_actions, null, 2)}
                  </pre>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-[#CBD5E1]">
                    payload.app_context:
                  </div>
                  <pre className="p-2 rounded bg-[#0E0E12] border border-[#24242E] text-[9.5px] font-mono-num text-[#A1A1AA] whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
                    {diagnosticReport.payload.app_context}
                  </pre>
                </div>

                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(
                        JSON.stringify(diagnosticReport, null, 2)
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
                      <span>Kopiuj raport diagnostyczny Andy AI</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Offline / Isolation reassurance */}
      <p className="text-[10px] leading-relaxed text-[#71717A]">
        Andy AI działa niezależnie od zewnętrznego serwera MCP oraz od płatnego API Gemini. W razie niedostępności Andy Engine ręczna edycja w Luminie pozostaje w pełni aktywna.
      </p>
    </div>
  );
};
