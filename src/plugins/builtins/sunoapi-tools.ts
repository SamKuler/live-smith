import type { BuiltInAudioToolExtension } from "./contracts.js";
import {
  SUNOAPI_PROMPT_CHARACTERS, SUNOAPI_TEXT_PATTERN, sunoApiStyleCharacters, validateSunoApiGenerationRequest,
} from "../../audio-services/sunoapi/sunoapi-rules.js";

const required = ["connectionId", "prompt", "style", "instrumental"];
const textField = { type: "string", minLength: 1, pattern: SUNOAPI_TEXT_PATTERN.source };
const fields = (maximumStyleCharacters: number) => ({
  prompt: { ...textField, title: "Description", maxLength: SUNOAPI_PROMPT_CHARACTERS },
  style: { ...textField, title: "Styles", maxLength: maximumStyleCharacters },
  instrumental: { type: "boolean" },
});

/** SunoAPI owns the required style input and its model-specific limits. */
export const sunoApiTools: BuiltInAudioToolExtension = {
  localToolNames: ["generate_music"],
  tools(services) {
    const styleLimits = services.map(service => sunoApiStyleCharacters(service.modelId));
    return [{ type: "function", function: {
      name: "generate_music",
      description: "Generate rendered music through the selected SunoAPI service. Use prompt for the description and style for the genre, mood, or arrangement. For instrumentals, also describe the desired instrumental arrangement in prompt. This may use the selected connection's paid allowance. Generate only requested results, preserve unknown outcomes without retrying, and save audio without changing Live. Available connections: " + JSON.stringify(services),
      parameters: {
        type: "object", additionalProperties: false, required,
        properties: {
          connectionId: { type: "string", enum: services.map(service => service.id) },
          ...fields(Math.max(...styleLimits)),
        },
        ...(new Set(styleLimits).size > 1 ? { oneOf: services.map((service, index) => ({
          type: "object", additionalProperties: false, required,
          properties: { connectionId: { const: service.id }, ...fields(styleLimits[index]!) },
        })) } : {}),
      },
    } }];
  },
  parse(name, argumentsJson, services) {
    if (name !== "generate_music") throw new Error("Unknown SunoAPI tool.");
    const value: unknown = JSON.parse(argumentsJson || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid SunoAPI parameters.");
    const { connectionId, ...fields } = value as Record<string, unknown>;
    const service = services.find(service => service.id === connectionId);
    if (!service) throw new Error("Unavailable SunoAPI connection.");
    const request = { ...fields, operation: name };
    if (Object.hasOwn(fields, "operation")) throw new Error("Unsupported SunoAPI parameter.");
    validateSunoApiGenerationRequest(request, service.modelId);
    return { kind: "generate_music", connectionId: service.id, prompt: request.prompt,
      style: request.style, instrumental: request.instrumental };
  },
};
