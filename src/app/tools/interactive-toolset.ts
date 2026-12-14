import { interactiveStorage } from "./interactive-storage.js";
import type { ToolActor } from "../../agent/tool-actor.js";
import type { ModelTool } from "../../model/provider.js";
import type { Toolset } from "../../plugins/registry.js";
import { throwIfAborted } from "../../runtime/host.js";
import { isSafeStorageId } from "../../storage/id.js";
import { isStorageCommitOutcomeUnknownError } from "../../storage/persistence.js";
import { readToolArtifact, saveToolArtifact, type ToolArtifact } from "../../storage/tool-artifacts.js";
import { INTERACTIVE_TOOL_AUTHOR_CONTRACT } from "../../tools/author-contract.js";
import { parseToolDefinition } from "../../tools/contracts.js";
import { midiStartTimingProperties } from "../../tools/midi-timing.js";
import { snapshotToolParameters } from "../../tools/parameters.js";
import { midiArtifactView } from "../midi/midi-artifact-tools.js";
import { assertInteractiveToolAuthority, createInteractiveToolInstance, type InteractiveToolAuthority } from "./interactive-instance.js";
import type { InteractiveAlgorithmRunner } from "./interactive-runner.js";

const object = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", additionalProperties: false, properties, required });
export const interactiveTools = [
  { type: "function", function: { name: "save_interactive_tool", description: INTERACTIVE_TOOL_AUTHOR_CONTRACT,
    parameters: object({ definition: object({ name: { type: "string" }, description: { type: "string" }, html: { type: "string" }, source: { type: "string" },
      inputKind: { type: "string", enum: ["none", "midi"] }, ...midiStartTimingProperties, parametersSchema: { type: "object" }, defaults: { type: "object" } },
    ["name", "description", "html", "source", "inputKind", "parametersSchema", "defaults"]), revisionOf: { type: "string" } }, ["definition"]) } },
  { type: "function", function: { name: "inspect_interactive_tool", description: "Read one exact Session tool revision. metadata returns schema/defaults and source/HTML UTF-16 lengths. source and html return exact chunks with offset, nextOffset and totalLength; concatenate in order. Limit is 12000 characters. Reads preserve full source for repair.",
    parameters: object({ artifactRef: { type: "string" }, section: { type: "string", enum: ["metadata", "source", "html"] }, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 12000 } }, ["artifactRef", "section"]) } },
  { type: "function", function: { name: "run_interactive_tool", description: "Execute an exact Session tool revision and save MIDI with the generator's declared timing or the input's tempo and meter map. Supply parameters and uint32 seed, plus a Session MIDI inputArtifactRef when inputKind=midi. The result includes runId, MIDI artifactRef, timing and exact parts[].id for inspection or import. To reconcile an uncertain save, provide artifactRef and recoverRunId only to reuse its immutable receipt and MIDI ID. No Live changes.",
    parameters: object({ artifactRef: { type: "string" }, parameters: { type: "object" }, seed: { type: "integer", minimum: 0, maximum: 4294967295 }, inputArtifactRef: { type: "string" }, recoverRunId: { type: "string" } }, ["artifactRef"]) } },
] satisfies ModelTool[];

export function toolArtifactView(artifact: ToolArtifact) {
  return { kind: "tool" as const, artifactRef: artifact.id, label: artifact.label, description: artifact.description,
    inputKind: artifact.inputKind, version: artifact.version, createdAt: artifact.createdAt };
}

export function createInteractiveToolset(input: InteractiveToolAuthority & { actor: ToolActor; runner: InteractiveAlgorithmRunner; revisionOf?: string }): Toolset {
  return { id: "live-smith.interactive-tools", tools: () => interactiveTools,
    async callTool(call) {
      let runId: string | undefined;
      try {
        const args: unknown = JSON.parse(call.arguments);
        if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Provide interactive tool arguments.");
        const value = args as Record<string, unknown>;
        await assertInteractiveToolAuthority(input);
        if (call.name === "save_interactive_tool") {
          keys(value, ["definition", "revisionOf"]);
          if (value.revisionOf !== undefined && !isSafeStorageId(value.revisionOf)) throw new Error("Choose an exact tool revision.");
          if (input.revisionOf && value.revisionOf !== undefined && input.revisionOf !== value.revisionOf) throw new Error("This request is bound to the user's selected tool revision.");
          const definition = parseToolDefinition(value.definition);
          const artifact = await interactiveStorage(() => saveToolArtifact(input.storageDirectory, input.sessionId, { definition, actor: input.actor,
            projectKey: input.projectKey, assertCurrent: input.assertLiveSetCurrent,
            ...(input.revisionOf || value.revisionOf ? { revisionOf: input.revisionOf ?? String(value.revisionOf) } : {}), ...(input.signal ? { signal: input.signal } : {}) }), input.signal);
          return { content: JSON.stringify({ artifacts: [toolArtifactView(artifact)] }), artifacts: [{ kind: "tool", id: artifact.id }] };
        }
        if (!isSafeStorageId(value.artifactRef)) throw new Error("Choose an exact tool artifactRef in this Session.");
        if (call.name === "inspect_interactive_tool") {
          keys(value, ["artifactRef", "section", "offset", "limit"]);
          const { artifact, definition } = await interactiveStorage(() => readToolArtifact(input.storageDirectory, input.sessionId, String(value.artifactRef)), input.signal);
          if (value.section === "metadata") {
            if (value.offset !== undefined || value.limit !== undefined) throw new Error("Metadata has no chunk offsets.");
            const { html, source, ...metadata } = definition;
            return { content: JSON.stringify({ artifact: toolArtifactView(artifact), definition: metadata, sourceLength: source.length, htmlLength: html.length }), progressKey: `${artifact.id}:metadata` };
          }
          if (value.section !== "html" && value.section !== "source") throw new Error("Choose metadata, source or html.");
          const text = definition[value.section], offset = value.offset ?? 0, limit = value.limit ?? 12000;
          if (!Number.isSafeInteger(offset) || Number(offset) < 0 || Number(offset) > text.length || !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 12000) throw new Error("Choose a valid chunk offset and limit.");
          const end = Math.min(text.length, Number(offset) + Number(limit));
          return { content: JSON.stringify({ artifactRef: artifact.id, section: value.section, offset, totalLength: text.length, text: text.slice(Number(offset), end), ...(end < text.length ? { nextOffset: end } : {}) }), progressKey: `${artifact.id}:${value.section}:${offset}` };
        }
        if (call.name !== "run_interactive_tool") throw new Error("Unknown interactive tool.");
        keys(value, ["artifactRef", "parameters", "seed", "inputArtifactRef", "recoverRunId"]);
        const instance = await createInteractiveToolInstance({ ...input, toolArtifactId: value.artifactRef, sessionFenceOwned: true });
        try {
          if (value.recoverRunId !== undefined) {
            if (!isSafeStorageId(value.recoverRunId) || value.parameters !== undefined || value.seed !== undefined || value.inputArtifactRef !== undefined) throw new Error("Recovery accepts only artifactRef and recoverRunId.");
            runId = value.recoverRunId;
            const { artifact, summary, receiptStatus } = await instance.recover(runId);
            return { content: JSON.stringify({ runId, receiptStatus, artifacts: [midiArtifactView(artifact, summary)] }), artifacts: [{ kind: "midi", id: artifact.id }] };
          }
          if (value.inputArtifactRef !== undefined && !isSafeStorageId(value.inputArtifactRef)) throw new Error("Choose a Session MIDI inputArtifactRef.");
          const result = await instance.preview({ parameters: snapshotToolParameters(value.parameters), seed: value.seed as number,
            ...(value.inputArtifactRef ? { inputArtifactId: String(value.inputArtifactRef) } : {}) });
          runId = result.resultId;
          const { artifact, summary, receiptStatus } = await instance.save(runId);
          return { content: JSON.stringify({ runId, receiptStatus, artifacts: [midiArtifactView(artifact, summary)] }), artifacts: [{ kind: "midi", id: artifact.id }] };
        } finally { await instance.close(); }
      } catch (error) {
        const outcomeUnknown = isStorageCommitOutcomeUnknownError(error);
        if (!outcomeUnknown) throwIfAborted(input.signal);
        return { content: JSON.stringify({ error: outcomeUnknown ? "Storage confirmation was lost. Recover this run before generating another output." : error instanceof Error ? error.message : "Interactive tool failed.", ...(runId ? { runId } : {}) }), failed: true,
          ...(outcomeUnknown ? { outcomeUnknown: true, stop: true } : {}) };
      }
    } };
}
function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error("Unexpected interactive tool argument.");
}
