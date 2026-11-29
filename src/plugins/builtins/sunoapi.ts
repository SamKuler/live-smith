import type { BuiltInAudioPluginDefinition, BuiltInAudioToolContract } from "./contracts.js";
import { createSunoApiAudioAdapter } from "../../audio-services/sunoapi/sunoapi.js";
import {
  DEFAULT_SUNOAPI_MUSIC_MODEL,
  SUNOAPI_MUSIC_MODELS,
  SUNOAPI_PROMPT_CHARACTERS,
  validateSunoApiGenerationRequest,
} from "../../audio-services/sunoapi/sunoapi-rules.js";
import { sunoApiTools } from "./sunoapi-tools.js";

export { DEFAULT_SUNOAPI_MUSIC_MODEL, SUNOAPI_MUSIC_MODELS };

const audio: BuiltInAudioToolContract = {
  operations: ["generate_music"],
  generationOutputCount: 2,
  musicPromptCharacters: SUNOAPI_PROMPT_CHARACTERS,
};

export const sunoApiPlugin: BuiltInAudioPluginDefinition = {
  id: "live-smith.sunoapi",
  version: "1",
  description: "Generate music through a configured SunoAPI service.",
  provider: "sunoapi",
  connection: {
    label: "SunoAPI",
    authentication: "api-key",
    callbackUrl: true,
    baseUrl: true,
    modelIds: SUNOAPI_MUSIC_MODELS,
    defaultModelId: DEFAULT_SUNOAPI_MUSIC_MODEL,
    modelConfigurable: true,
  },
  audio,
  tools: sunoApiTools,
  validateGenerationRequest(connection, request) {
    validateSunoApiGenerationRequest(request, connection.modelId);
  },
  createGenerationAdapter(connection, runtime) {
    if (!connection.baseUrl) throw new Error("The SunoAPI service base URL is unavailable.");
    if (!connection.callbackUrl) throw new Error("SunoAPI callback configuration is unavailable.");
    return createSunoApiAudioAdapter(connection.apiKey, {
      fetchImpl: runtime.fetchImpl,
      callbackUrl: connection.callbackUrl,
      baseUrl: connection.baseUrl,
      ...(connection.modelId ? { modelId: connection.modelId } : {}),
    });
  },
};
