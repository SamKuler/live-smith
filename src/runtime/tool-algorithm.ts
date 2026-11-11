import { Buffer } from "node:buffer";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import process from "node:process";
import { setTimeout, clearTimeout } from "node:timers";
import {
  TOOL_ALGORITHM_LIMITS as limits, ToolAlgorithmError,
  type ToolAlgorithmErrorCode, type ToolAlgorithmJson, type ToolAlgorithmRequest,
} from "./tool-algorithm-contract.js";

export { TOOL_ALGORITHM_LIMITS, ToolAlgorithmError } from "./tool-algorithm-contract.js";
export type { ToolAlgorithmJson, ToolAlgorithmRequest, ToolAlgorithmTiming, ToolAlgorithmErrorCode } from "./tool-algorithm-contract.js";

declare const __LIVE_SMITH_TOOL_RUNNER_SCRIPT__: string;

export interface ToolAlgorithmRuntime {
  run(request: ToolAlgorithmRequest): Promise<ToolAlgorithmJson>;
  /** Cancels active jobs and waits for process exit and private staging cleanup. */
  dispose(): Promise<void>;
}

/** Own one runtime per extension activation and dispose it during shutdown. */
export function createToolAlgorithmRuntime(options: {
  temporaryDirectory?: string | undefined;
} = {}): ToolAlgorithmRuntime {
  const jobs = new Set<{ cancel: () => void; done: Promise<unknown> }>();
  const children = new Map<ChildProcessWithoutNullStreams, string>();
  let disposed = false;
  const onExit = (): void => {
    for (const [child, directory] of children) {
      child.kill("SIGKILL");
      try { rmSync(directory, { recursive: true, force: true }); } catch { /* Process exit is best effort. */ }
    }
  };

  return {
    run(request) {
      if (disposed) return Promise.reject(failure("disposed", "The algorithm runtime is closed."));
      if (request.signal?.aborted) return Promise.reject(failure("cancelled", "Algorithm execution was cancelled."));
      if (jobs.size >= limits.concurrentRuns) return Promise.reject(failure("busy", "The algorithm runtime is already running two jobs."));
      let cancelled = false;
      let stop: (() => void) | undefined;
      const cancel = (): void => { cancelled = true; stop?.(); };
      const job = { cancel, done: Promise.resolve() as Promise<unknown> };
      // Defer execution until the job is registered, including validation failures.
      job.done = Promise.resolve().then(async () => {
        let directory: string | undefined;
        request.signal?.addEventListener("abort", cancel, { once: true });
        if (request.signal?.aborted) cancel();
        try {
          if (cancelled) throw failure("cancelled", "Algorithm execution was cancelled.");
          const payload = encodeRequest(request);
          directory = await mkdtemp(join(options.temporaryDirectory ?? tmpdir(), "live-smith-tool-"));
          const executable = join(directory, "runner.cjs");
          await writeFile(executable, __LIVE_SMITH_TOOL_RUNNER_SCRIPT__, { mode: 0o600 });
          // Preserve the host-authorized staging path; the child grants access to its resolved entry.
          const childExecutable = await realpath(executable);
          if (cancelled) throw failure("cancelled", "Algorithm execution was cancelled.");
          const child = spawn(process.execPath, [
            "--permission", `--allow-fs-read=${childExecutable}`, "--max-old-space-size=128", childExecutable,
          ], { cwd: directory, env: {}, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
          if (children.size === 0) process.on("exit", onExit);
          children.set(child, directory);
          try {
            return await new Promise<ToolAlgorithmJson>((resolve, reject) => {
              let terminalError: ToolAlgorithmError | undefined;
              let bytes = 0;
              const output: Buffer[] = [];
              const terminate = (error: ToolAlgorithmError): void => {
                terminalError ??= error;
                child.kill("SIGKILL");
              };
              stop = () => terminate(failure("cancelled", "Algorithm execution was cancelled."));
              const timeout = setTimeout(() => terminate(failure("timeout", "Algorithm execution exceeded the time limit.")), limits.processMs);
              child.stdout.on("data", (chunk: Buffer) => {
                bytes += chunk.length;
                if (bytes > limits.outputBytes * 6 + 1024) {
                  terminate(failure("invalid_output", "Algorithm result exceeds the output limit."));
                } else if (!terminalError) output.push(chunk);
              });
              // Child diagnostics never enter the host logs or error surface.
              child.stderr.resume();
              child.stdin.on("error", () => { /* close/error supplies the terminal result. */ });
              child.once("error", () => { terminalError ??= failure("process_error", "The isolated algorithm runner could not start."); });
              child.once("close", (code) => {
                clearTimeout(timeout);
                stop = undefined;
                if (terminalError) { reject(terminalError); return; }
                try {
                  const response = JSON.parse(Buffer.concat(output).toString("utf8"));
                  if (response?.ok === false && isRunnerErrorCode(response.code) && typeof response.message === "string") {
                    throw failure(response.code, response.message.slice(0, 3100));
                  }
                  if (code !== 0 || response?.ok !== true || typeof response.json !== "string") {
                    throw failure("process_error", "The isolated algorithm runner exited without a valid result.");
                  }
                  if (Buffer.byteLength(response.json) > limits.outputBytes) throw failure("invalid_output", "Algorithm result exceeds the output limit.");
                  resolve(JSON.parse(response.json) as ToolAlgorithmJson);
                } catch (error) {
                  reject(error instanceof ToolAlgorithmError ? error : failure("process_error", "The isolated algorithm runner exited without a valid result."));
                }
              });
              if (cancelled) stop();
              else child.stdin.end(payload);
            });
          } finally {
            children.delete(child);
            if (children.size === 0) process.removeListener("exit", onExit);
          }
        } catch (error) {
          throw error instanceof ToolAlgorithmError ? error : failure("process_error", "The isolated algorithm runner could not start.");
        } finally {
          request.signal?.removeEventListener("abort", cancel);
          try { if (directory) await rm(directory, { recursive: true, force: true }); }
          catch { throw failure("process_error", "The isolated algorithm runner could not clean up its temporary files."); }
          finally { jobs.delete(job); }
        }
      });
      jobs.add(job);
      return job.done as Promise<ToolAlgorithmJson>;
    },
    async dispose() {
      disposed = true;
      for (const job of jobs) job.cancel();
      await Promise.allSettled([...jobs].map(job => job.done));
    },
  };
}

function encodeRequest(request: ToolAlgorithmRequest): string {
  if (typeof request.source !== "string" || Buffer.byteLength(request.source) > limits.sourceBytes ||
      !Number.isInteger(request.seed) || request.seed < 0 || request.seed > 0xffffffff) {
    throw failure("invalid_input", "Algorithms require source up to 1 MiB and an unsigned 32-bit seed.");
  }
  try {
    assertJson(request.input, new Set(), 0);
    assertJson(request.parameters, new Set(), 0);
    const timing = request.timing === undefined ? { ticksPerQuarterNote: 960 } : request.timing;
    assertJson(timing, new Set(), 0);
    if (timing === null || typeof timing !== "object" || Array.isArray(timing) || Object.keys(timing).length !== 1 ||
        !Number.isInteger(timing.ticksPerQuarterNote) || timing.ticksPerQuarterNote < 1 || timing.ticksPerQuarterNote > 32767) {
      throw failure("invalid_input", "Algorithm timing requires an integer ticksPerQuarterNote from 1 to 32767.");
    }
    const payload = { input: request.input, parameters: request.parameters, seed: request.seed, timing };
    const data = JSON.stringify(payload);
    if (Buffer.byteLength(data) > limits.inputBytes) throw new Error("input limit");
    return JSON.stringify({ source: request.source, ...payload });
  } catch (error) {
    if (error instanceof ToolAlgorithmError) throw error;
    throw failure("invalid_input", "Algorithm input, parameters and timing must be finite, acyclic JSON within 8 MiB and 128 levels.");
  }
}

function assertJson(value: unknown, parents: Set<object>, depth: number): void {
  if (depth > limits.depth) throw new Error("depth");
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value !== "object" || parents.has(value)) throw new Error("JSON value");
  const array = Array.isArray(value);
  if (!array && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new Error("JSON object");
  parents.add(value);
  let count = 0;
  for (const key of Reflect.ownKeys(value)) {
    if (array && key === "length") continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (typeof key !== "string" || !descriptor.enumerable || !("value" in descriptor) || (array && key !== String(count))) throw new Error("JSON property");
    count++;
    assertJson(descriptor.value, parents, depth + 1);
  }
  if (array && count !== value.length) throw new Error("sparse array");
  parents.delete(value);
}

function isRunnerErrorCode(code: unknown): code is ToolAlgorithmErrorCode {
  return code === "timeout" || code === "memory_limit" || code === "invalid_output" || code === "algorithm_error" || code === "process_error";
}
function failure(code: ToolAlgorithmErrorCode, message: string): ToolAlgorithmError { return new ToolAlgorithmError(code, message); }
