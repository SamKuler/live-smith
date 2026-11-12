import type { InteractiveToolState } from '../../tools/author-contract.js';
import type { MidiPianoRollData } from './midi-piano-roll.js';
import { createScoreFile, type ScoreExportOptions } from './notation/export.js';
import { saveScoreFile } from './notation/save-file.js';
import { throwIfAborted } from '../../runtime/cancellation.js';

export interface ToolScoreExportRequest extends ScoreExportOptions {
  toolId: string; inputId: string | null; resultId: string | null; side: 'original' | 'result'; partIndex: number;
}
export function resolveToolScore(state: InteractiveToolState, request: ToolScoreExportRequest): { data: MidiPianoRollData; title: string } {
  if (state.tool.id !== request.toolId || (state.input?.ref.id ?? null) !== request.inputId || (state.result?.resultId ?? null) !== request.resultId)
    throw new Error('The MIDI preview changed. Export the score again.');
  const midi = request.side === 'result' ? state.result?.output : state.result ? state.result.input : state.input?.midi;
  const track = midi?.tracks[request.partIndex];
  if (!midi || !track) throw new Error('Choose a MIDI part to export.');
  const midiFile = state.result ? state.result.midiFile : state.input?.midiFile;
  return {
    title: `${request.side === 'original' ? state.input?.label ?? state.tool.name : state.tool.name}${track.name ? ` · ${track.name}` : ''}`,
    data: { notes: track.notes, durationBeats: midi.durationBeats, sourceTrackIndex: request.partIndex,
      ...(midiFile ? { notationTiming: { ticksPerQuarterNote: midiFile.ticksPerQuarterNote,
        timeSignatures: midiFile.globalEvents.flatMap(event => event.type === 'time_signature'
          ? [{ tick: event.tick, sourceTrackIndex: 0, numerator: event.numerator, denominatorPower: event.denominatorPower }] : []) } } : {}) },
  };
}
export async function exportToolScore(readState: () => InteractiveToolState, request: ToolScoreExportRequest, signal?: AbortSignal): Promise<void> {
  // Let the initiating frame paint its busy state and deliver a pending disposal
  // before beginning the document generation and save operation.
  await new Promise<void>(resolve => setTimeout(resolve, 0)); throwIfAborted(signal);
  const { data, title } = resolveToolScore(readState(), request);
  const file = await createScoreFile(data, request, title, signal);
  throwIfAborted(signal); resolveToolScore(readState(), request);
  await saveScoreFile(file);
}
