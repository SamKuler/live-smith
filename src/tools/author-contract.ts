import type { MidiFileSettings } from "../attachments/midi-file-settings.js";
/** Shared model-author contract and trusted-window SDK types. */
import type { ArtifactVersion } from "../agent/artifact-contracts.js";
import type { JsonObject, ToolMidiSnapshot } from "./contracts.js";

export interface InteractiveToolResult {
  resultId: string; output: ToolMidiSnapshot; midiFile?: MidiFileSettings; parameters: JsonObject; seed: number;
  saved?: { artifactRef: string; runId: string };
}
export interface InteractiveToolState {
  locale: "en" | "zh-CN";
  tool: { id: string; name: string; version: ArtifactVersion };
  parameters: JsonObject; seed: number;
  input: { ref: { kind: "artifact"; id: string }; label: string; midi: ToolMidiSnapshot } | null;
  status: "idle" | "running" | "ready" | "saving" | "saved" | "error";
  result?: InteractiveToolResult; error?: string;
}
export interface InteractiveToolUiSdk {
  ready(): Promise<InteractiveToolState>;
  getState(): InteractiveToolState;
  setParameters(parameters: JsonObject, seed?: number): Promise<InteractiveToolState>;
  run(): Promise<InteractiveToolResult>;
  stop(): Promise<void>;
  save(resultId: string): Promise<{ artifactRef: string; runId: string }>;
  listPresets(): Promise<Array<{ id: string; name: string; toolArtifactId: string }>>;
  savePreset(name: string, id?: string): Promise<{ id: string; name: string; toolArtifactId: string }>;
  applyPreset(id: string): Promise<InteractiveToolState>;
  onStateChange(listener: (state: InteractiveToolState) => void): () => void;
}

export const INTERACTIVE_TOOL_AUTHOR_CONTRACT = `Create a reusable interactive MIDI tool as an immutable definition with name, description, html, source, inputKind (none or midi), parametersSchema and defaults. parametersSchema is an object JSON Schema with typed properties, numeric bounds, strings, enums, arrays and nested objects; references and external schemas are unavailable. defaults must satisfy it.
Algorithm source defines synchronous function generate({input, parameters, seed, timing}) without imports or exports. input is null or note-only MIDI. timing is {ticksPerQuarterNote}: the source PPQN for transformers and 960 for generators. Convert beats to whole ticks with this resolution when applying timing changes; tempo and meter remain host-owned. Return exactly {durationBeats,tracks:[{name,channel,notes:[{pitch,startTime,duration,velocity}]}]}. Timing is quarter-note beats; 1–32 tracks, channels 1–16, at most 4096 notes total, pitches 0–127, velocities 1–127, positive durationBeats at most 100000. Notes fit durationBeats and cannot overlap the same pitch in one track. Generators round to 960 ticks per beat; transformers retain the source PPQN and require timing on whole source ticks. The host returns the final saved tick positions in preview. Empty notes are valid for preview; saving requires at least one note. The host inherits source tempo/meter maps independently of algorithm output. Output must include every inherited map event. Source admission accepts note-on/off, one initial track name per track, and tempo/meter in Format 0 or the first Format 1 track. Controllers, pitch bend, pressure, program changes, SysEx, other metadata, expressive release velocities and ambiguous note overlaps are rejected before execution. Note-off releases 0/64 and note-on-zero normalize to 0. Note-bearing track/channel pairs become output tracks; empty source tracks are omitted, names decode to UTF-8 with leading BOM characters removed and empty names synthesized. Output track tails use durationBeats. Output including the optional conductor is limited to 32 tracks. Original MIDI bytes remain separate.
Each call runs in isolated QuickJS, with 64 MiB heap, 2 second guest deadline and 8 MiB JSON input/output limits. Only synchronous JSON computation is available. There is no Node, filesystem, network, environment, Date, timer or module loading. Math.random is seeded by the uint32 seed; equal input, timing, parameters, source and seed reproduce output. Use ordinary JavaScript arrays and objects; Promise, accessors, sparse arrays, non-finite numbers and custom object prototypes are rejected.
HTML is a self-contained authored interface in an isolated frame. All host interaction uses window.LiveSmithTool: await ready() for initial State; getState() synchronously after ready; await setParameters(parameters, seed?) to replace controls; await run() to preview; await stop(); await save(resultId) to explicitly persist an exact displayed result; onStateChange(listener) returns unsubscribe. listPresets() lists this revision’s presets. savePreset(name) creates a snapshot of the current parameters and seed. savePreset(name, id) updates the existing preset with that exact ID in this revision. applyPreset(id) restores its parameters and seed. State contains locale ('en'|'zh-CN'), tool:{id,name,version}, parameters, seed, input:null|{ref:{kind:'artifact',id},label,midi}, status ('idle'|'running'|'ready'|'saving'|'saved'|'error'), optional error and optional result. result/run() is {resultId,output,midiFile?:{version:1,ticksPerQuarterNote,globalEvents},parameters,seed,saved?:{artifactRef,runId}}. save returns {artifactRef,runId}. Parameter edits preserve the displayed result's admitted snapshot.
The window provides version and MIDI input selection, preset and seed options, preview, save and export controls. Focus the authored UI on instrument-specific controls and visuals. The frame loads Live Smith's font, color and spacing tokens and styles for native buttons, inputs, selects, sliders and checkboxes. Use a .tool-fields row with .tool-field on stacked labels, .primary or .secondary on action buttons, and aria-pressed on toggle buttons. Use tokens such as --color-canvas, --color-text, --color-muted, --color-accent and --font-ui in authored styles. Inline author CSS can override these defaults and lay out custom controls, notation, SVG, canvas or animations. Use textContent for user text. Supply inline HTML/CSS/JavaScript, no remote resources, requests or credentials. The window reports script errors and offers Reload interface. Algorithm code belongs in source, independent of UI code.
Use inspect_interactive_tool with artifactRef and section='metadata' to read schema/defaults and source lengths, then section='source' or 'html' with offset/limit for exact bounded chunks. Pass revisionOf to repair into a new version; a user-selected tool source binds that exact revision. run_interactive_tool explicitly saves MIDI and returns its runId; retry recovery with the same runId to reconcile an uncertain publication without generating duplicates.`;
