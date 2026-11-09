import * as esbuild from "esbuild";

/** Includes the QuickJS WASM bytes; the staged runner has no package dependencies. */
export async function buildToolRunnerScript(production: boolean): Promise<string> {
  const result = await esbuild.build({
    entryPoints: ["src/runtime/tool-algorithm-runner.ts"],
    bundle: true,
    format: "cjs",
    platform: "node",
    write: false,
    logLevel: "silent",
    minify: production,
    legalComments: "inline",
  });
  const script = result.outputFiles[0]?.text;
  if (!script) throw new Error("Tool algorithm runner build produced no JavaScript.");
  return script;
}
