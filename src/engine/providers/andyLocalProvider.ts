import {
  AIProviderCapabilities,
  AIProvidersStatusResponse,
} from '../../shared/aiProviderContract';
import { ANDY_EXECUTION_SECONDS, ANDY_CLIENT_MS, ANDY_DEFAULT_MODEL_ID } from '../../shared/andyEngineContract';
import {
  AndyAssistantClient,
  AndyAssistantRequestError,
} from '../andyAssistantClient';
import {
  AIProvider,
  AIProviderPlanExecutionInput,
  AIProviderPlanExecutionOutput,
} from '../aiProviderRegistry';

export class AndyLocalProvider implements AIProvider {
  readonly id = 'andy-local' as const;

  constructor(private readonly andyClient: AndyAssistantClient) {}

  getCapabilities(
    statusSnapshot?: AIProvidersStatusResponse | null
  ): AIProviderCapabilities | null {
    return statusSnapshot?.providers?.['andy-local'] ?? null;
  }

  async planCommand(
    input: AIProviderPlanExecutionInput
  ): Promise<AIProviderPlanExecutionOutput> {
    const inferStart = performance.now();
    const started = await this.andyClient.submitInterpretJob(
      {
        command: input.command,
        appContext: input.appContext,
        timeoutSeconds: input.timeoutSeconds ?? ANDY_EXECUTION_SECONDS,
      },
      input.signal
    );

    input.onJobUpdate?.({
      jobId: started.jobId,
      phase: started.status === 'running' ? 'processing' : 'queued',
      queuePosition: started.queuePosition ?? null,
    });

    const startedAtMs = Date.now();
    const deadline = startedAtMs + ANDY_CLIENT_MS;
    let pollIndex = 0;
    let consecutive429s = 0;
    let pendingRateLimitWaitMs: number | null = null;

    while (!input.signal?.aborted && Date.now() < deadline) {
      const elapsedMs = Date.now() - startedAtMs;
      const waitMs =
        pendingRateLimitWaitMs !== null
          ? pendingRateLimitWaitMs
          : pollIndex === 0
            ? 1500
            : elapsedMs < 15_000
              ? 2000
              : elapsedMs < 30_000
                ? 3500
                : 5000;
      pendingRateLimitWaitMs = null;

      const boundedWaitMs = Math.min(waitMs, Math.max(0, deadline - Date.now()));
      if (boundedWaitMs <= 0) break;

      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          input.signal?.removeEventListener('abort', onAbort);
          resolve();
        }, boundedWaitMs);
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        input.signal?.addEventListener('abort', onAbort, { once: true });
      });

      if (input.signal?.aborted) {
        await this.andyClient.cancelInterpretJob(started.jobId).catch(() => {});
        throw new Error('Anulowano zadanie Andy AI Engine.');
      }

      pollIndex += 1;
      let poll;
      try {
        poll = await this.andyClient.pollInterpretJob(started.jobId, input.signal);
        consecutive429s = 0;
      } catch (err) {
        if (input.signal?.aborted) throw err;
        if (err instanceof AndyAssistantRequestError && err.httpStatus === 429) {
          consecutive429s += 1;
          const backoffMs =
            typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
              ? Math.max(1500, err.retryAfterSeconds * 1000)
              : Math.min(30_000, 5000 * Math.pow(2, consecutive429s - 1));
          if (Date.now() + backoffMs < deadline) {
            pendingRateLimitWaitMs = backoffMs;
            input.onRateLimitNotice?.(err.message, Math.ceil(backoffMs / 1000));
            continue;
          }
        }
        throw err;
      }

      if (poll.status === 'queued' || poll.status === 'running') {
        input.onJobUpdate?.({
          jobId: started.jobId,
          phase: poll.status === 'running' ? 'processing' : 'queued',
          queuePosition: poll.queuePosition ?? null,
        });
        continue;
      }

      if (poll.status === 'completed' && poll.output) {
        input.onJobUpdate?.({
          jobId: null,
          phase: 'ready',
          queuePosition: null,
        });
        return {
          requestId: poll.requestId,
          providerId: 'andy-local',
          modelId: poll.modelId || input.modelId || ANDY_DEFAULT_MODEL_ID,
          output: poll.output,
          imageAttached: false,
          inferenceMs: Math.round(performance.now() - inferStart),
          planValidationMs: 0,
          deviceUsed: poll.deviceUsed ?? 'Local GPU (Andy AI Engine)',
          metrics: poll.metrics ?? null,
          diagnosticReport: poll.diagnosticReport ?? null,
          fallbackUsed: false,
        };
      }

      throw new Error(
        poll.errorMessage ||
          `Zadanie Andy AI Engine zakończyło się statusem: ${poll.status}.`
      );
    }

    await this.andyClient.cancelInterpretJob(started.jobId).catch(() => {});
    throw new Error('Przekroczono czas oczekiwania na wynik zadania w Andy AI Engine.');
  }
}
