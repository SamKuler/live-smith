import * as esbuild from "esbuild";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { argv, pid as processId } from "node:process";
import * as vm from "node:vm";
import ts from "typescript";

import { buildClientScript } from "./scripts/build-client-script.js";
import { buildToolRunnerScript } from "./scripts/build-tool-runner.js";
import { buildDocumentParserScript } from "./scripts/build-document-parser.js";
import { compileUiStyles } from "./scripts/build-ui-styles.js";
import { readNativeChatCapsule } from "./scripts/build-native-chat.js";
import { readNativeVerifierCapsule } from "./scripts/build-native-verifier.js";
import { assertPackagedBundleContainsThirdPartyNotices } from "./src/release/package-verification.js";

const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8")) as {
  entry: string;
};
const production = argv.includes("--production");
const thirdPartyNotices = fs.readFileSync("THIRD_PARTY_NOTICES.md", "utf8");
const packageLock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
const networkRuntimeInject = "src/runtime/network-node-globals.ts";

verifySourceRuntimeBoundaries("src");
const markdownRendererScript = await buildClientScript("src/ui/client/markdown-renderer.ts", production);
const pluginAppsScript = await buildClientScript("src/ui/client/plugin-apps.ts", production);
const audioParametersScript = await buildClientScript("src/ui/client/audio-parameters.ts", production);
const bridgeContractsScript = await buildClientScript("src/ui/client/bridge-contracts.ts", production);
const toolWindowScript = await buildClientScript("src/ui/client/interactive-tool-window.ts", production);
const scoreWindowScript = await buildClientScript("src/ui/client/score-window.ts", production);
const toolSdkScript = await buildClientScript("src/ui/client/interactive-tool-sdk.ts", production);
const scoreComponentScript = await buildClientScript("src/ui/client/score-component.ts", production);
const toolStyles = await compileUiStyles("src/ui/styles/tool.css", production);
const scoreStyles = await compileUiStyles("src/ui/styles/score-window.css", production);
const toolAuthorStyles = await compileUiStyles("src/ui/styles/tool-author.css", production);
const toolRunnerScript = await buildToolRunnerScript(production);
const documentParserScript = await buildDocumentParserScript(production);
const chatStyles = await compileUiStyles("src/ui/styles/chat.css", production);
const resultStyles = await compileUiStyles("src/ui/styles/result.css", production);
const verificationStyles = await compileUiStyles("src/ui/styles/suno-verification.css", production);
const nativeVerifierCapsule = await readNativeVerifierCapsule();
const nativeChatCapsule = await readNativeChatCapsule();

const buildResult = await esbuild.build({
  entryPoints: ["src/extension.ts"],
  outfile: manifest.entry,
  bundle: true,
  format: "cjs",
  metafile: true,
  platform: "node",
  write: false,
  sourcesContent: false,
  logLevel: "info",
  minify: production,
  sourcemap: !production,
  inject: [networkRuntimeInject],
  loader: { ".html": "text" },
  define: {
    __LIVE_SMITH_MARKDOWN_RENDERER_SCRIPT__: JSON.stringify(markdownRendererScript),
    __LIVE_SMITH_PLUGIN_APPS_SCRIPT__: JSON.stringify(pluginAppsScript),
    __LIVE_SMITH_AUDIO_PARAMETERS_SCRIPT__: JSON.stringify(audioParametersScript),
    __LIVE_SMITH_BRIDGE_CONTRACTS_SCRIPT__: JSON.stringify(bridgeContractsScript),
    __LIVE_SMITH_TOOL_I18N_SCRIPT__: JSON.stringify(fs.readFileSync("src/ui/client/i18n.script.html", "utf8")),
    __LIVE_SMITH_TOOL_HOST_SCRIPT__: JSON.stringify(fs.readFileSync("src/ui/client/host-adapter.script.html", "utf8")),
    __LIVE_SMITH_TOOL_WINDOW_SCRIPT__: JSON.stringify(toolWindowScript),
    __LIVE_SMITH_SCORE_WINDOW_SCRIPT__: JSON.stringify(scoreWindowScript),
    __LIVE_SMITH_SCORE_STYLES__: JSON.stringify(scoreStyles),
    __LIVE_SMITH_TOOL_SDK_SCRIPT__: JSON.stringify(toolSdkScript),
    __LIVE_SMITH_SCORE_COMPONENT_SCRIPT__: JSON.stringify(scoreComponentScript),
    __LIVE_SMITH_TOOL_STYLES__: JSON.stringify(toolStyles),
    __LIVE_SMITH_TOOL_AUTHOR_STYLES__: JSON.stringify(toolAuthorStyles),
    __LIVE_SMITH_TOOL_RUNNER_SCRIPT__: JSON.stringify(toolRunnerScript),
    __LIVE_SMITH_DOCUMENT_PARSER_SCRIPT__: JSON.stringify(documentParserScript),
    __LIVE_SMITH_CHAT_STYLES__: JSON.stringify(chatStyles),
    __LIVE_SMITH_RESULT_STYLES__: JSON.stringify(resultStyles),
    __LIVE_SMITH_SUNO_VERIFICATION_STYLES__: JSON.stringify(verificationStyles),
    __LIVE_SMITH_NATIVE_CHAT_CAPSULE__: JSON.stringify(JSON.stringify(nativeChatCapsule)),
    __LIVE_SMITH_NATIVE_VERIFIER_CAPSULE__: JSON.stringify(JSON.stringify(nativeVerifierCapsule)),
  },
  banner: {
    js: `/*!\n${thirdPartyNotices.replaceAll("*/", "* /")}\n*/\n(function () {`,
  },
  footer: { js: "})();" },
});

const outputFiles = buildResult.outputFiles ?? [];
const entryOutput = outputFiles.find((output) =>
  path.normalize(output.path) === path.normalize(path.resolve(manifest.entry))
);
if (!entryOutput) throw new Error(`Build did not produce ${manifest.entry}.`);
const bundle = entryOutput.text;

assertPackagedBundleContainsThirdPartyNotices(entryOutput.contents, packageLock);
verifyNetworkRuntimeBundleInputs(buildResult.metafile);
verifyBundleDoesNotUseUnsupportedGlobals(bundle, manifest.entry);
verifyBundleEntrypointLoads(bundle, manifest.entry);
if (production) await verifyDocumentParserBundleIsHostSafe();
writeVerifiedBuildOutputs(outputFiles, production ? `${manifest.entry}.map` : undefined);

async function verifyDocumentParserBundleIsHostSafe(): Promise<void> {
  const probeResult = await esbuild.build({
    entryPoints: ["src/attachments/ooxml.ts"],
    bundle: true,
    format: "cjs",
    platform: "node",
    write: false,
    sourcesContent: false,
    logLevel: "silent",
    minify: true,
    metafile: true,
    legalComments: "none",
    treeShaking: true,
  });
  const fflateInputs = Object.keys(probeResult.metafile.inputs)
    .filter((input) => input.includes("node_modules/fflate/"));
  if (
    fflateInputs.length !== 1 ||
    !fflateInputs[0]?.endsWith("node_modules/fflate/esm/browser.js")
  ) {
    throw new Error(
      `Document parser must bundle only fflate/browser; resolved ${fflateInputs.join(", ") || "no fflate entry"}.`,
    );
  }

  const probeSource = probeResult.outputFiles[0]?.text;
  if (probeSource === undefined) {
    throw new Error("Document parser security probe did not produce a bundle.");
  }
  if (probeSource.includes("worker_threads")) {
    throw new Error("Document parser bundle contains forbidden worker_threads runtime code.");
  }
  const probeAst = ts.createSourceFile(
    "document-parser-security-probe.js",
    probeSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let forbidden: string | undefined;
  const forbiddenIdentifiers = new Map([
    ["createRequire", "createRequire"],
    ["Worker", "Worker"],
    ["Blob", "Blob"],
    ["URL", "ambient URL"],
  ]);
  const visit = (node: ts.Node): void => {
    if (forbidden !== undefined) return;
    if (ts.isIdentifier(node)) {
      forbidden = forbiddenIdentifiers.get(node.text);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "eval"
    ) {
      forbidden = "eval";
    }
    ts.forEachChild(node, visit);
  };
  visit(probeAst);
  if (forbidden !== undefined) {
    throw new Error(
      `Document parser bundle contains forbidden ${forbidden} runtime code.`,
    );
  }
}

function verifyNetworkRuntimeBundleInputs(metafile: esbuild.Metafile): void {
  const inputs = Object.keys(metafile.inputs).map(path.normalize);
  if (!inputs.includes(path.normalize(networkRuntimeInject))) {
    throw new Error("Provider network bundle is missing its Extension Host bindings.");
  }
  const bundledWebFetch = inputs.find((input) =>
    input.endsWith(path.normalize("node_modules/undici/lib/web/fetch/index.js"))
  );
  if (bundledWebFetch !== undefined) {
    throw new Error("Provider network bundle must use the host Fetch implementation.");
  }
}

function verifySourceRuntimeBoundaries(sourceDirectory: string): void {
  const violations: string[] = [];
  const childProcessBoundaries = new Set([
    "src/runtime/system-open.ts",
    "src/runtime/system-proxy.ts",
    "src/runtime/suno-human-verification.ts",
    "src/runtime/native-chat-window.ts",
    "src/runtime/mcp-desktop.ts",
    "src/runtime/tool-algorithm.ts",
  ].map(path.normalize));
  for (const file of sourceFiles(sourceDirectory)) {
    if (file.endsWith(".test.ts")) continue;
    const source = ts.createSourceFile(
      file,
      fs.readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const hasNodeUrl = hasNamedImport(source, "node:url", "URL", "URL");
    const hasNodeBuffer = hasNamedImport(source, "node:buffer", "Buffer", "Buffer");
    const hasNodeTextDecoder = hasNamedImport(
      source,
      "node:util",
      "TextDecoder",
      "TextDecoder",
    );
    const hasNodeProcess = hasDefaultImport(source, "node:process", "process");
    const isHostBoundary = path.normalize(file) === path.normalize("src/runtime/host.ts");

    const visit = (node: ts.Node): void => {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        ["child_process", "node:child_process"].includes(node.moduleSpecifier.text) &&
        !childProcessBoundaries.has(path.normalize(file))
      ) {
        violations.push(
          `${file}: child processes are not supported in the extension bundle`,
        );
      }
      if (ts.isIdentifier(node) && node.text === "structuredClone") {
        const message = `${file}: structuredClone is a reserved unsupported identifier`;
        if (!violations.includes(message)) violations.push(message);
      }
      if (isStructuredCloneElementAccess(node)) {
        const message = `${file}: computed structuredClone access is unsupported`;
        if (!violations.includes(message)) violations.push(message);
      }
      if (ts.isCallExpression(node)) {
        if (ts.isIdentifier(node.expression)) {
          if (node.expression.text === "fetch" && !isHostBoundary) {
            violations.push(`${file}: resolve fetch through src/runtime/host.ts`);
          }
        }
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "throwIfAborted"
        ) {
          violations.push(`${file}: use the shared throwIfAborted runtime helper`);
        }
      }

      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
        if (node.expression.text === "URL" && !hasNodeUrl) {
          violations.push(`${file}: import URL explicitly from node:url`);
        }
        if (node.expression.text === "AbortController" && !isHostBoundary) {
          violations.push(`${file}: create abort controllers through src/runtime/host.ts`);
        }
        if (node.expression.text === "TextDecoder" && !hasNodeTextDecoder) {
          violations.push(`${file}: import TextDecoder explicitly from node:util`);
        }
      }

      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
        if (node.expression.text === "Buffer" && !hasNodeBuffer) {
          violations.push(`${file}: import Buffer explicitly from node:buffer`);
        }
        if (node.expression.text === "process" && !hasNodeProcess) {
          violations.push(`${file}: import process explicitly from node:process`);
        }
        if (
          (node.expression.text === "globalThis" || node.expression.text === "global") &&
          ["URL", "Buffer", "process"].includes(node.name.text)
        ) {
          violations.push(`${file}: do not depend on ambient ${node.name.text}`);
        }
        if (
          (node.expression.text === "globalThis" || node.expression.text === "global") &&
          ["fetch", "AbortController"].includes(node.name.text) &&
          !isHostBoundary
        ) {
          violations.push(`${file}: access ${node.name.text} through src/runtime/host.ts`);
        }
      }

      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  if (violations.length) {
    throw new Error(`Extension host compatibility checks failed:\n${violations.join("\n")}`);
  }
}

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const resolved = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(resolved);
    return entry.isFile() && resolved.endsWith(".ts") ? [resolved] : [];
  });
}

function hasNamedImport(
  source: ts.SourceFile,
  moduleName: string,
  importedName: string,
  localName: string,
): boolean {
  return source.statements.some((statement) => {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== moduleName
    ) {
      return false;
    }
    const bindings = statement.importClause?.namedBindings;
    return bindings !== undefined &&
      ts.isNamedImports(bindings) && bindings.elements.some((element) =>
      (element.propertyName?.text ?? element.name.text) === importedName &&
      element.name.text === localName
    );
  });
}

function hasDefaultImport(
  source: ts.SourceFile,
  moduleName: string,
  localName: string,
): boolean {
  return source.statements.some((statement) =>
    ts.isImportDeclaration(statement) &&
    ts.isStringLiteral(statement.moduleSpecifier) &&
    statement.moduleSpecifier.text === moduleName &&
    statement.importClause?.name?.text === localName
  );
}

function verifyBundleDoesNotUseUnsupportedGlobals(
  bundleSource: string,
  filename: string,
): void {
  const source = ts.createSourceFile(
    filename,
    bundleSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let detected = false;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isIdentifier(node) && node.text === "structuredClone") ||
      isStructuredCloneElementAccess(node)
    ) {
      detected = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (detected) {
    throw new Error("Bundle contains reserved unsupported identifier structuredClone.");
  }
}

function isStructuredCloneElementAccess(node: ts.Node): boolean {
  if (
    !ts.isElementAccessExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    (node.expression.text !== "globalThis" && node.expression.text !== "global")
  ) {
    return false;
  }
  const argument = node.argumentExpression;
  return (
    ts.isStringLiteral(argument) ||
    ts.isNoSubstitutionTemplateLiteral(argument)
  ) && argument.text === "structuredClone";
}

function verifyBundleEntrypointLoads(
  bundleSource: string,
  filename: string,
): void {
  const bundledModule: { exports: Record<string, unknown> } = { exports: {} };
  vm.runInNewContext(
    bundleSource,
    {
      exports: bundledModule.exports,
      module: bundledModule,
      require: createRequire(import.meta.url),
    },
    { filename, timeout: 5_000 },
  );
  if (typeof bundledModule.exports.activate !== "function") {
    throw new Error("Bundle host smoke test did not find the activate export.");
  }
}

function writeVerifiedBuildOutputs(
  outputs: esbuild.OutputFile[],
  staleOutput?: string,
): void {
  const pending = outputs.map((output) => ({
    output,
    temporary: `${output.path}.${processId}.tmp`,
  }));
  try {
    for (const { output, temporary } of pending) {
      fs.mkdirSync(path.dirname(output.path), { recursive: true });
      fs.writeFileSync(temporary, output.contents);
    }
    for (const { output, temporary } of pending.sort((left, right) =>
      Number(left.output.path === path.resolve(manifest.entry)) -
      Number(right.output.path === path.resolve(manifest.entry))
    )) {
      fs.renameSync(temporary, output.path);
    }
    if (staleOutput) fs.rmSync(staleOutput, { force: true });
  } finally {
    for (const { temporary } of pending) fs.rmSync(temporary, { force: true });
  }
}
