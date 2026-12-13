import {
  AIProviderCapabilities,
  AIProvidersStatusResponse,
} from '../../shared/aiProviderContract';
import {
  AIProvider,
  AIProviderPlanExecutionInput,
  AIProviderPlanExecutionOutput,
} from '../aiProviderRegistry';
import { AIProviderClient } from './aiProviderClient';

export class ChatGPTSubscriptionProvider implements AIProvider {
  readonly id = 'chatgpt' as const;

  constructor(private readonly client: AIProviderClient) {}

  getCapabilities(
    statusSnapshot?: AIProvidersStatusResponse | null
  ): AIProviderCapabilities | null {
    return statusSnapshot?.providers?.chatgpt ?? null;
  }

  async planCommand(
    input: AIProviderPlanExecutionInput
  ): Promise<AIProviderPlanExecutionOutput> {
    const safeIncludeImage = Boolean(
      input.includeImagePreview && input.cloudImageConsentGranted && input.previewDataUrl
    );
    const res = await this.client.generatePlan(
      {
        requestId: input.requestId,
        providerId: 'chatgpt',
        modelId: input.modelId,
        command: input.command,
        appContext: input.appContext as unknown as Record<string, unknown>,
        includeImagePreview: safeIncludeImage,
        cloudImageConsentGranted: input.cloudImageConsentGranted,
        previewDataUrl: safeIncludeImage ? input.previewDataUrl : undefined,
        timeoutSeconds: input.timeoutSeconds ?? 90,
      },
      input.signal
    );

    return {
      requestId: res.requestId,
      providerId: 'chatgpt',
      modelId: res.modelId,
      output: res.output,
      creativePlan: res.creativePlan ?? null,
      imageAttached: res.imageAttached,
      inferenceMs: res.inferenceMs,
      planValidationMs: res.planValidationMs,
      deviceUsed: 'OpenAI ChatGPT (SIWC)',
      fallbackUsed: false,
    };
  }

  async cancelActiveRequest(requestId: string): Promise<void> {
    await this.client.cancelPlanRequest(requestId);
  }
}
