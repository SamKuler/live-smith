import { MAX_DEVICE_PARAMETERS } from "./device-parameter-contracts.js";

export const MAX_PARAMETER_PAGE = 100;
export const DEVICE_PARAMETER_PAGE = 80;
export const COMPACT_PARAMETER_PAGE = 18;

export interface ParameterFilter {
  parameterNames?: string[];
  parameterRanges?: { offset: number; limit: number }[];
}

export const parameterFilterProperties = {
  parameterNames: {
    type: "array", minItems: 1, maxItems: 32,
    items: { type: "string", minLength: 1, maxLength: 128 },
    description: "Match any case-insensitive name fragment, e.g. ['Decay','Filter Freq']. Results retain exact names and absolute indexes.",
  },
  parameterRanges: {
    type: "array", minItems: 1, maxItems: 16,
    items: {
      type: "object", additionalProperties: false, required: ["offset", "limit"],
      properties: {
        offset: { type: "integer", minimum: 0, maximum: MAX_DEVICE_PARAMETERS - 1 },
        limit: { type: "integer", minimum: 1, maximum: MAX_PARAMETER_PAGE },
      },
    },
    description: "Select absolute 0-based index ranges. Include name matches too, in device order without duplicates.",
  },
};

export function parseParameterFilter(args: Record<string, unknown>): ParameterFilter {
  const { parameterNames, parameterRanges } = args;
  const filter: ParameterFilter = {};
  const { parameterNames: names, parameterRanges: ranges } = parameterFilterProperties;
  if (parameterNames !== undefined) {
    if (!Array.isArray(parameterNames) || !parameterNames.length || parameterNames.length > names.maxItems ||
        parameterNames.some(name => typeof name !== "string" || !name.trim() || name.length > names.items.maxLength)) {
      throw new Error(`parameterNames needs 1–${names.maxItems} nonempty names of up to ${names.items.maxLength} characters.`);
    }
    filter.parameterNames = parameterNames.map(name => name.trim());
  }
  if (parameterRanges !== undefined) {
    if (!Array.isArray(parameterRanges) || !parameterRanges.length || parameterRanges.length > ranges.maxItems) {
      throw new Error(`Provide 1–${ranges.maxItems} parameterRanges.`);
    }
    filter.parameterRanges = parameterRanges.map((range, index) => {
      if (!range || typeof range !== "object" || Array.isArray(range) || Object.keys(range).length !== 2 ||
          !Number.isInteger(range.offset) || range.offset < 0 || range.offset >= MAX_DEVICE_PARAMETERS ||
          !Number.isInteger(range.limit) || range.limit < 1 || range.limit > MAX_PARAMETER_PAGE) {
        throw new Error(`parameterRanges[${index}] needs an integer offset (0–${MAX_DEVICE_PARAMETERS - 1}) and limit (1–${MAX_PARAMETER_PAGE}).`);
      }
      return { offset: range.offset, limit: range.limit };
    });
  }
  return filter;
}

export function matchingParameters<T extends { name: string }>(
  parameters: readonly T[], filter: ParameterFilter,
): { index: number; parameter: T }[] {
  const names = filter.parameterNames?.map(name => name.toLowerCase());
  const ranges = filter.parameterRanges;
  const result: { index: number; parameter: T }[] = [];
  parameters.forEach((parameter, index) => {
    if (names || ranges) {
      const name = names ? parameter.name.toLowerCase() : "";
      if (!names?.some(fragment => name.includes(fragment)) &&
          !ranges?.some(range => index >= range.offset && index - range.offset < range.limit)) return;
    }
    result.push({ index, parameter });
  });
  return result;
}
