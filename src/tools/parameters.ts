import { Buffer } from "node:buffer";
import { validate, type InstanceType } from "@cfworker/json-schema";
import type { ToolAlgorithmJson } from "../runtime/tool-algorithm-contract.js";
import type { JsonObject } from "./contracts.js";

export const TOOL_PARAMETER_LIMITS = {
  schemaBytes: 16 * 1024,
  valueBytes: 64 * 1024,
  schemaDepth: 12,
  schemaNodes: 512,
  jsonDepth: 128,
} as const;

const keywords = new Set([
  "type", "properties", "required", "additionalProperties", "items", "enum", "const",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minLength", "maxLength", "minItems", "maxItems", "title", "description", "default",
]);
const types = new Set<InstanceType>(["array", "boolean", "integer", "null", "number", "object", "string"]);
const numericKeywords = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"] as const;
const schemaError = "Interactive tool parameter schema is invalid or exceeds its limits.";
const parameterError = "Interactive tool parameters must be a JSON object within 64 KiB.";

export function isPlainJsonObject(value: unknown): value is JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Bounds traversal and serialized size before copying an untrusted JSON object. */
export function snapshotToolJsonObject(value: unknown, maximumBytes: number, error: string): JsonObject {
  const invalid = (): never => { throw new Error(error); };
  if (!isPlainJsonObject(value)) return invalid();
  let remaining = maximumBytes;
  function spend(bytes: number): void {
    remaining -= bytes;
    if (remaining < 0) invalid();
  }
  function visit(item: unknown, depth: number): void {
    if (depth > TOOL_PARAMETER_LIMITS.jsonDepth) invalid();
    if (typeof item === "string") {
      if (item.length > remaining) invalid();
      spend(Buffer.byteLength(JSON.stringify(item)));
    } else if (item === null || typeof item === "boolean" || typeof item === "number" && Number.isFinite(item)) {
      spend(JSON.stringify(item).length);
    } else {
      const array = Array.isArray(item);
      if (!array && !isPlainJsonObject(item)) return invalid();
      if (array && (Object.getPrototypeOf(item) !== Array.prototype || item.length > remaining)) invalid();
      spend(2);
      let index = 0;
      for (const key of Reflect.ownKeys(item)) {
        if (array && key === "length") continue;
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (typeof key !== "string" || !descriptor?.enumerable || !("value" in descriptor) ||
            (array && key !== String(index))) return invalid();
        if (index++) spend(1);
        if (!array) {
          visit(key, depth);
          spend(1);
        }
        visit(descriptor.value, depth + 1);
      }
      if (array && index !== item.length) invalid();
    }
  }
  visit(value, 0);
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

export function parseToolParameterSchema(value: unknown): JsonObject {
  const schema = snapshotToolJsonObject(value, TOOL_PARAMETER_LIMITS.schemaBytes, schemaError);
  if (schema.type !== "object") throw new Error(schemaError);
  let nodes = 0;
  function check(node: ToolAlgorithmJson, depth: number): void {
    if (++nodes > TOOL_PARAMETER_LIMITS.schemaNodes || depth > TOOL_PARAMETER_LIMITS.schemaDepth ||
        !isPlainJsonObject(node) || !types.has(node.type as InstanceType) ||
        Object.keys(node).some(key => !keywords.has(key))) throw new Error(schemaError);
    const { type, properties, required, additionalProperties, items } = node;
    if ((node.title !== undefined && typeof node.title !== "string") ||
        (node.description !== undefined && typeof node.description !== "string") ||
        (node.enum !== undefined && (!Array.isArray(node.enum) || !node.enum.length))) throw new Error(schemaError);
    if (properties !== undefined) {
      if (type !== "object" || !isPlainJsonObject(properties)) throw new Error(schemaError);
      for (const property of Object.values(properties)) check(property, depth + 1);
    }
    if (required !== undefined && (type !== "object" || !Array.isArray(required) ||
        !required.every(key => typeof key === "string") || new Set(required).size !== required.length)) throw new Error(schemaError);
    if (additionalProperties !== undefined) {
      if (type !== "object") throw new Error(schemaError);
      if (typeof additionalProperties !== "boolean") check(additionalProperties, depth + 1);
    }
    if (items !== undefined) {
      if (type !== "array") throw new Error(schemaError);
      check(items, depth + 1);
    }
    for (const key of numericKeywords) {
      const constraint = node[key];
      if (constraint !== undefined && (type !== "integer" && type !== "number" ||
          typeof constraint !== "number" || key === "multipleOf" && constraint <= 0)) throw new Error(schemaError);
    }
    checkLengthRange(node, "string", "minLength", "maxLength");
    checkLengthRange(node, "array", "minItems", "maxItems");
    if (node.default !== undefined && !matchesSchema(node.default, node)) throw new Error(schemaError);
  }
  check(schema, 1);
  return schema;
}

function checkLengthRange(node: JsonObject, type: string, minimum: string, maximum: string): void {
  const min = node[minimum], max = node[maximum];
  if ((min !== undefined && (node.type !== type || !isLength(min))) ||
      (max !== undefined && (node.type !== type || !isLength(max))) ||
      (typeof min === "number" && typeof max === "number" && min > max)) throw new Error(schemaError);
}

function isLength(value: ToolAlgorithmJson): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function snapshotToolParameters(value: unknown): JsonObject {
  return snapshotToolJsonObject(value, TOOL_PARAMETER_LIMITS.valueBytes, parameterError);
}

export function parseToolParameters(parametersSchema: JsonObject, value: unknown): JsonObject {
  const parameters = snapshotToolParameters(value);
  if (!matchesSchema(parameters, parametersSchema)) {
    throw new Error("Interactive tool parameters do not match this version's schema.");
  }
  return parameters;
}

function matchesSchema(value: ToolAlgorithmJson, schema: JsonObject): boolean {
  // Admitted schemas have no references. Pass an empty lookup to avoid the
  // library's reference-resolution pass and keep the stored schema untouched.
  try { return validate(value, schema, "2020-12", {}).valid; }
  catch { return false; }
}
