import { acquireInteractiveToolRunner, type InteractiveAlgorithmRunner } from "./interactive-runner.js";
import { createInteractiveToolset, interactiveTools } from "./interactive-toolset.js";
import type { ToolActor } from "../../agent/tool-actor.js";
import { liveSmithTools } from "../../agent/tool-definitions.js";
import { midiArtifactImportActionSchema } from "../../plugins/artifacts.js";
import { createModelToolDetails } from "./model-tool-details.js";
import { ToolRegistry } from "../../plugins/registry.js";
import { createRequestAudioTools } from "../audio/request-audio-tools.js";
import { creativeBriefProposalTool, proposeCreativeBrief } from "../context/creative-brief.js";
import { createMidiArtifactAuthoringToolset, midiArtifactAuthoringTool } from "../midi/midi-artifact-tools.js";
import { createParameterArtifactToolset, parameterArtifactTools } from "../parameters/parameter-artifact-tools.js";
import { createRequestPluginTools } from "../plugins/request-plugin-tools.js";
import { createSessionArtifactToolset, sessionArtifactTools } from "../session/session-artifact-tools.js";
import { createScoreArtifactToolset, externalScoreArtifactTools, scoreArtifactTools } from "../score/artifact-tools.js";

export function sessionNativeTools(storageAvailable: boolean, readArrangementAudio: boolean, actor: ToolActor['kind']) {
  return [...liveSmithTools({ readArrangementAudio,
    ...(storageAvailable ? { additionalActionSchemas: [midiArtifactImportActionSchema] } : {}) }),
    creativeBriefProposalTool,
    ...(storageAvailable ? [...sessionArtifactTools, midiArtifactAuthoringTool, ...(actor === 'model' ? scoreArtifactTools : externalScoreArtifactTools), ...parameterArtifactTools, ...interactiveTools] : [])];
}

/** Owns the same host-executable toolsets for internal and external callers. */
export async function createSessionToolRuntime(input: {
  actor: ToolActor;
  algorithmRunner?: InteractiveAlgorithmRunner;
  projectKey: string;
  creativeBrief: string;
  plugins: Omit<Parameters<typeof createRequestPluginTools>[0], "onAudioArtifacts">;
  audio: Omit<Parameters<typeof createRequestAudioTools>[0], "hasPluginAudioOutputs">;
}) {
  const algorithm = acquireInteractiveToolRunner(input.audio.context, input.plugins.temporaryDirectory, input.algorithmRunner);
  let audio: Awaited<ReturnType<typeof createRequestAudioTools>>;
  const plugins = await createRequestPluginTools({ ...input.plugins, onAudioArtifacts: (artifacts) => audio.registerArtifacts(artifacts) });
  try {
    audio = await createRequestAudioTools({ ...input.audio, hasPluginAudioOutputs: plugins.hasAudioOutputs });
    const { context, storageDirectory, sessionId, signal, target, assertLiveSetCurrent, artifactSource } = input.audio;
    const available = sessionNativeTools(Boolean(storageDirectory), true, input.actor.kind);
    const details = input.actor.kind === "model" ? createModelToolDetails(available) : undefined;
    const native = new ToolRegistry([
      ...(details ? [details.toolset] : []),
      { id: "live-smith.creative-brief", tools: () => [creativeBriefProposalTool],
        callTool: async (call) => proposeCreativeBrief(call.arguments, input.creativeBrief) },
      ...(storageDirectory ? [createInteractiveToolset({ storageDirectory, sessionId, signal, actor: input.actor, projectKey: input.projectKey, assertLiveSetCurrent, runner: algorithm.runner,
        ...(artifactSource?.kind === "tool" ? { revisionOf: artifactSource.id } : {}) }), createSessionArtifactToolset({ storageDirectory, sessionId, signal }),
        createMidiArtifactAuthoringToolset({ storageDirectory, sessionId, signal, actor: input.actor,
          ...(artifactSource?.kind === "midi" ? { revisionOf: artifactSource.id } : {}) }),
        createScoreArtifactToolset({ storageDirectory, sessionId, signal, actor: input.actor, projectKey: input.projectKey, assertLiveSetCurrent,
          ...(artifactSource?.kind === "score" ? { revisionOf: artifactSource.id } : {}) }),
        createParameterArtifactToolset({ context, storageDirectory, sessionId, signal, target, assertLiveSetCurrent,
          actor: input.actor, projectKey: input.projectKey,
          ...(artifactSource?.kind === "device-parameters" ? { revisionOf: artifactSource.id } : {}) })] : []),
    ]);
    const externalTools = new ToolRegistry([native, ...audio.toolsets, ...plugins.toolsets]);
    return {
      plugins, externalTools,
      tools(readArrangementAudio: boolean) {
        const nativeTools = readArrangementAudio ? available : available.filter(tool => tool.function.name !== "read_arrangement_audio");
        return [...(details?.project(nativeTools) ?? nativeTools),
          ...audio.toolsets.flatMap((toolset) => toolset.tools()), ...plugins.tools()];
      },
      close: async () => { try { await externalTools.close(); } finally { await algorithm.close(); } },
    };
  } catch (error) { await plugins.close(); await algorithm.close(); throw error; }
}
