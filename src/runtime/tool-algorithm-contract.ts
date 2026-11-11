/** JSON is the only data exchanged with generated algorithms. */
export type ToolAlgorithmJson = null | boolean | number | string | ToolAlgorithmJson[] | { [key: string]: ToolAlgorithmJson };

export const TOOL_ALGORITHM_LIMITS = {
  sourceBytes: 1024 * 1024,
  inputBytes: 8 * 1024 * 1024,
  outputBytes: 8 * 1024 * 1024,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 512 * 1024,
  executionMs: 2_000,
  processMs: 5_000,
  concurrentRuns: 2,
  depth: 128,
} as const;

export type ToolAlgorithmErrorCode =
  | "cancelled" | "timeout" | "memory_limit" | "invalid_input" | "invalid_output"
  | "algorithm_error" | "process_error" | "disposed" | "busy";

export class ToolAlgorithmError extends Error {
  constructor(readonly code: ToolAlgorithmErrorCode, message: string) {
    super(message);
    this.name = "ToolAlgorithmError";
  }
}

export interface ToolAlgorithmTiming {
  /** Integer PPQN resolution, 1–32767. */
  ticksPerQuarterNote: number;
}

export interface ToolAlgorithmRequest {
  /** Defines synchronous generate({ input, parameters, seed, timing }). */
  source: string;
  input: ToolAlgorithmJson;
  parameters: ToolAlgorithmJson;
  /** Unsigned 32-bit integer; also initializes Math.random. */
  seed: number;
  /** Omitted timing uses 960 PPQN. The host retains ownership of tempo and meter maps. */
  timing?: ToolAlgorithmTiming;
  signal?: AbortSignal;
}
