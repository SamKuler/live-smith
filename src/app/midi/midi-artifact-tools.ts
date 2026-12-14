import type { ToolActor } from "../../agent/tool-actor.js";
import { writeStandardMidi } from "../../attachments/midi-writer.js";
import type { ModelTool } from "../../model/provider.js";
import type { Toolset } from "../../plugins/registry.js";
import { throwIfAborted } from "../../runtime/host.js";
import { isSafeStorageId } from "../../storage/id.js";
import { midiArtifactVersion, saveMidiArtifactWithSummary, type MidiArtifact, type MidiPublication } from "../../storage/midi-artifacts.js";
import { isStorageCommitOutcomeUnknownError } from "../../storage/persistence.js";
import { generatedMidiFile, midiStartTimingProperties, parseMidiStartTiming } from "../../tools/midi-timing.js";
import { midiArtifactAuthoringSchema, parseMidiArtifactAuthoringArguments } from "./midi-artifact-authoring.js";

export const midiArtifactAuthoringTool = { type: "function", function: {
  name: "save_midi_artifact",
  description: "Save a multitrack MIDI artifact in this Session without changing Live. Supply named tracks, MIDI channels and note timing in quarter-note beats relative to the file start. durationBeats includes trailing silence. Include any requested tempoBpm and timeSignature in each version. Either adds a conductor track at index 0, leaving room for 31 note tracks. To revise a saved artifact, pass its artifactRef as revisionOf. The next-chat source selected by the user is applied automatically. Every revision creates a new immutable version. Use the returned artifactRef and parts[].id to inspect notes or import a part. Timing reflects the saved file.",
  parameters: { ...midiArtifactAuthoringSchema,
    required: [...midiArtifactAuthoringSchema.required, "durationBeats"],
    properties: { ...midiArtifactAuthoringSchema.properties,
      ...midiStartTimingProperties,
      durationBeats: { type: "number", exclusiveMinimum: 0, maximum: 100_000 },
      revisionOf: { type: "string", description: "Existing MIDI artifactRef from this Session. Omit to start a new group unless a source was selected for this request." },
    },
  },
} } satisfies ModelTool;

/** Saves authored artifacts independently of Live mutation. */
export function createMidiArtifactAuthoringToolset(input: {
  storageDirectory: string;
  sessionId: string;
  actor: ToolActor;
  signal: AbortSignal;
  revisionOf?: string;
}): Toolset {
  return {
    id: "live-smith.midi-authoring",
    tools: () => [midiArtifactAuthoringTool],
    async callTool(call) {
      let bytes: Uint8Array, label: string, revisionOf: string | undefined;
      try {
        const value: unknown = JSON.parse(call.arguments);
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Provide a MIDI artifact object.");
        const args = value as Record<string, unknown>;
        if (Object.keys(args).some((key) => !Object.hasOwn(midiArtifactAuthoringTool.function.parameters.properties, key)) ||
            typeof args.durationBeats !== "number" ||
            args.revisionOf !== undefined && !isSafeStorageId(args.revisionOf)) throw new Error("Provide valid durationBeats and an optional Session MIDI revisionOf reference.");
        if (input.revisionOf && args.revisionOf !== undefined && args.revisionOf !== input.revisionOf) {
          throw new Error("This request is revising the source selected by the user. Use that source or omit revisionOf.");
        }
        revisionOf = input.revisionOf ?? args.revisionOf as string | undefined;
        const parsed = parseMidiArtifactAuthoringArguments({ label: args.label, tracks: args.tracks });
        if (!parsed.tracks.some((track) => track.notes.length)) throw new Error("A saved MIDI artifact must contain at least one note.");
        label = parsed.label;
        bytes = writeStandardMidi({ tracks: parsed.tracks, durationBeats: args.durationBeats, signal: input.signal,
          midiFile: generatedMidiFile(parseMidiStartTiming(args)) });
      } catch (error) {
        throwIfAborted(input.signal);
        return { content: error instanceof Error ? error.message : "Invalid MIDI artifact.", failed: true, invalidArguments: true };
      }
      try {
        const { artifact, summary } = await saveMidiArtifactWithSummary(input.storageDirectory, input.sessionId, {
          source: input.actor,
          serverId: "host", toolName: "save_midi_artifact", label, bytes, signal: input.signal,
          ...(revisionOf ? { revisionOf } : {}),
        });
        return { content: JSON.stringify({ artifacts: [midiArtifactView(artifact, summary)] }), artifacts: [{ kind: "midi", id: artifact.id }] };
      } catch (error) {
        const outcomeUnknown = isStorageCommitOutcomeUnknownError(error);
        if (!outcomeUnknown) throwIfAborted(input.signal);
        return { content: "MIDI artifact storage could not be confirmed. Check this Session's saved artifacts before retrying.", failed: true, stop: true,
          ...(outcomeUnknown ? { outcomeUnknown: true } : {}) };
      }
    },
  };
}

export function midiArtifactView(artifact: MidiArtifact, summary: MidiPublication["summary"]) {
  return {
    kind: "midi" as const,
    version: midiArtifactVersion(artifact),
    artifactRef: artifact.id,
    label: artifact.label,
    format: artifact.format,
    trackCount: artifact.trackCount,
    noteCount: artifact.noteCount,
    durationBeats: artifact.durationBeats,
    createdAt: artifact.createdAt,
    ...summary,
  };
}
