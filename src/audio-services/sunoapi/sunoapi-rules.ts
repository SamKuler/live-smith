import type { AudioGenerationRequest } from "../contracts.js";
import { exceedsAudioPromptLimit } from "../prompt.js";

export const SUNOAPI_MUSIC_MODELS = [
  "V6", "V6_WILD", "V6_MINI", "V5_5", "V5", "V4_5PLUS", "V4_5ALL", "V4_5", "V4",
] as const;
export const DEFAULT_SUNOAPI_MUSIC_MODEL = "V6";
export const SUNOAPI_PROMPT_CHARACTERS = 3000;
export const SUNOAPI_TEXT_PATTERN = /\S/u;

/** Published style limits also apply when style accompanies a description. */
export function sunoApiStyleCharacters(model = DEFAULT_SUNOAPI_MUSIC_MODEL): number {
  return model === "V4" ? 200 : 1000;
}

export function validateSunoApiGenerationRequest(
  request: unknown,
  model = DEFAULT_SUNOAPI_MUSIC_MODEL,
  fail: (detail: string) => Error = detail => new Error(detail),
): asserts request is Extract<AudioGenerationRequest, { operation: "generate_music" }> & { style: string } {
  if (!request || typeof request !== "object" || Array.isArray(request)) throw fail("only music generation is supported.");
  const value = request as Record<string, unknown>;
  if (value.operation !== "generate_music") throw fail("only music generation is supported.");
  if (!SUNOAPI_MUSIC_MODELS.includes(model as typeof SUNOAPI_MUSIC_MODELS[number])) throw fail("unsupported music model identifier.");
  if (value.durationSeconds !== undefined) throw fail("duration is not supported in non-custom music mode.");
  if (value.options !== undefined) throw fail("custom music options are not supported by this adapter.");
  if (Object.keys(value).some(key => !["operation", "prompt", "style", "instrumental"].includes(key))) {
    throw fail("unsupported music generation parameter.");
  }
  if (typeof value.instrumental !== "boolean") throw fail("instrumental must be a boolean.");
  if (!validText(value.prompt, SUNOAPI_PROMPT_CHARACTERS)) throw fail(`music prompt must contain 1–${SUNOAPI_PROMPT_CHARACTERS} characters.`);
  const styleLimit = sunoApiStyleCharacters(model);
  if (!validText(value.style, styleLimit)) throw fail(`music style must contain 1–${styleLimit} characters.`);
}

function validText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && SUNOAPI_TEXT_PATTERN.test(value) && !value.includes("\0") && !exceedsAudioPromptLimit(value, maximum);
}
