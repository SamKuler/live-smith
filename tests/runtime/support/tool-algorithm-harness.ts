import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { buildToolRunnerScript } from "../../../scripts/build-tool-runner.js";
import type { createToolAlgorithmRuntime as createRuntime } from "../../../src/runtime/tool-algorithm.js";
let runner: Promise<string> | undefined;
export async function toolAlgorithmFixture(t: { after(fn: () => Promise<void>): void }, script?: string) {
  const directory = await mkdtemp(join(tmpdir(), "tool-algorithm-test-"));
  const stage = join(directory, "staging");
  await mkdir(stage);
  const bundle = await build({ entryPoints: ["src/runtime/tool-algorithm.ts"], bundle: true, platform: "node", format: "cjs", write: false,
    define: { __LIVE_SMITH_TOOL_RUNNER_SCRIPT__: JSON.stringify(script ?? await (runner ??= buildToolRunnerScript(true))) }, logLevel: "silent" });
  const file = join(directory, "runtime.cjs");
  await writeFile(file, bundle.outputFiles[0]!.contents);
  const { createToolAlgorithmRuntime } = createRequire(import.meta.url)(file) as { createToolAlgorithmRuntime: typeof createRuntime };
  const runtime = createToolAlgorithmRuntime({ temporaryDirectory: stage });
  t.after(async () => { await runtime.dispose(); await rm(directory, { force: true, recursive: true }); });
  return { runtime, stage, file, createRuntime: createToolAlgorithmRuntime };
}
