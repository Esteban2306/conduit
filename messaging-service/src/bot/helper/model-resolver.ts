import { DEFAULT_MODELS } from 'src/bot/constants/default-models';
import { AiProviderType } from 'src/bot/ai/interface/AiProviderType';

export function resolveModel(
  provider: AiProviderType,
  model?: string | null,
): string {
  if (!model || model.trim().length === 0) {
    return DEFAULT_MODELS[provider];
  }

  return model;
}
