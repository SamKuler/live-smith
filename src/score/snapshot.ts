import { snapshotClipBacking } from './clip-validation.js';
import { endpointResiduals } from './midi-endpoints.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { indexMusicXml } from './index.js';
import { performanceNotes, validateMidiPerformanceState } from './midi-performance.js';
import { parseMusicXml, serializeMusicXml } from './xml.js';
import { ScoreError, type MidiScoreBacking, type ScoreDocument } from './types.js';

function invalid(message: string): never { throw new ScoreError('invalid-edit', `Invalid score document: ${message}`); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('expected an object.');
  return value as Record<string, unknown>;
}

/** Shared admission for JSON persistence and editors; the returned document owns every nested value. */
export function snapshotScoreDocument(value: unknown): ScoreDocument {
  const input = object(cloneJsonValue(value));
  if (input.format !== 'musicxml' || input.version !== 1 || !Number.isSafeInteger(input.revision) || (input.revision as number) < 0 || typeof input.xml !== 'string') {
    invalid('format, version, revision or XML is unsupported.');
  }
  const parsed = parseMusicXml(input.xml), index = indexMusicXml(parsed);
  const result: ScoreDocument = { format: 'musicxml', version: 1, revision: input.revision as number, xml: serializeMusicXml(parsed) };
  if (input.midi !== undefined && input.clipSource !== undefined) invalid('MIDI and Clip sources are mutually exclusive.');
  if (input.clipSource !== undefined) result.clipSource = snapshotClipBacking(input.clipSource, index);
  if (input.midi === undefined) return result;
  const midi = object(input.midi);
  validateMidiPerformanceState(midi.performance);
  if (!Array.isArray(midi.parts) || !Array.isArray(midi.bindings)) invalid('MIDI parts and bindings must be arrays.');
  const trackIds = new Set(midi.performance.tracks.map(track => track.id));
  const partIds = new Set(index.view.parts.map(part => part.id));
  const parts = new Map<string, MidiScoreBacking['parts'][number]>();
  for (const rawPart of midi.parts) {
    const part = object(rawPart);
    if (typeof part.partId !== 'string' || !partIds.has(part.partId) || parts.has(part.partId) ||
        typeof part.trackId !== 'string' || !trackIds.has(part.trackId) || !Number.isSafeInteger(part.channel) || (part.channel as number) < 1 || (part.channel as number) > 16) {
      invalid('MIDI part mapping has an invalid or repeated reference.');
    }
    parts.set(part.partId, { partId: part.partId, trackId: part.trackId, channel: part.channel as number });
  }
  if (parts.size !== partIds.size) invalid('every score part requires its MIDI destination.');
  const sourceNotes = new Map(performanceNotes(midi.performance).map(note => [note.id, note]));
  const boundNotes = new Set<string>(), referencedSources = new Set<string>();
  const bindings: MidiScoreBacking['bindings'] = [];
  for (const rawBinding of midi.bindings) {
    const binding = object(rawBinding);
    if (typeof binding.noteId !== 'string' || boundNotes.has(binding.noteId) || !index.notes.has(binding.noteId) || !Array.isArray(binding.sourceIds)) {
      invalid('MIDI note binding has an invalid or repeated score identity.');
    }
    const note = index.notes.get(binding.noteId)!.view, part = parts.get(note.partId)!;
    if (note.kind === 'pitched' ? binding.sourceIds.length !== 1 : binding.sourceIds.length !== 0) {
      invalid('pitched score segments require exactly one MIDI source identity; other segments require zero.');
    }
    const ids = new Set<string>();
    for (const id of binding.sourceIds) {
      if (typeof id !== 'string' || ids.has(id)) invalid('MIDI source identities must be unique strings within a binding.');
      const source = sourceNotes.get(id);
      if (!source || source.trackId !== part.trackId || source.channel !== part.channel || source.pitch !== note.midiPitch) {
        invalid('MIDI source pitch, track or channel disagrees with its score binding.');
      }
      ids.add(id); referencedSources.add(id);
    }
    boundNotes.add(binding.noteId); bindings.push({ noteId: binding.noteId, sourceIds: [...ids] });
  }
  if (boundNotes.size !== index.notes.size || referencedSources.size !== sourceNotes.size) invalid('MIDI bindings must cover every score and performance note.');
  result.midi = { performance: midi.performance, bindings, parts: [...parts.values()] };
  if (midi.endpointResiduals !== undefined) result.midi.endpointResiduals = midi.endpointResiduals as MidiScoreBacking['endpointResiduals'] & {};
  result.midi.endpointResiduals = endpointResiduals(result.midi, index);
  return result;
}
