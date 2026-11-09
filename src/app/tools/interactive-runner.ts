import { createToolAlgorithmRuntime, type ToolAlgorithmRuntime } from "../../runtime/tool-algorithm.js";

export type InteractiveAlgorithmRunner = Pick<ToolAlgorithmRuntime, "run">;
const activationRunners = new WeakMap<object, ToolAlgorithmRuntime>();

/** SDK activation has no shutdown callback; process exit remains the runtime's final cleanup owner. */
export function initializeInteractiveToolRunner(context: object, temporaryDirectory: string): ToolAlgorithmRuntime {
  const existing = activationRunners.get(context);
  if (existing) return existing;
  const runtime = createToolAlgorithmRuntime({ temporaryDirectory });
  activationRunners.set(context, runtime);
  return runtime;
}

export function acquireInteractiveToolRunner(context: object, temporaryDirectory?: string, injected?: InteractiveAlgorithmRunner) {
  const shared = injected ?? activationRunners.get(context);
  if (shared) return { runner: shared, close: async () => {} };
  // Direct request tests and embedded callers own a lazy fallback through their request close.
  let owned: ToolAlgorithmRuntime | undefined;
  let closed = false;
  return { runner: { run: (request: Parameters<InteractiveAlgorithmRunner["run"]>[0]) => {
    if (closed) throw new Error("The interactive tool request is closed.");
    if (!temporaryDirectory) throw new Error("Interactive tools require an authorized temporary directory.");
    owned ??= createToolAlgorithmRuntime({ temporaryDirectory });
    return owned.run(request);
  } }, close: async () => { closed = true; await owned?.dispose(); } };
}
