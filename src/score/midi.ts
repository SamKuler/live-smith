import { snapshotScoreDocument } from './snapshot.js';
import { importedPerformance } from './performance-groups.js';
import { endpointResiduals } from './midi-endpoints.js';
import { indexMusicXml } from './index.js';
import { Buffer } from 'node:buffer';
import { TextDecoder } from 'node:util';
import type { MidiNotationTiming } from '../attachments/midi-notation.js';
import { throwIfAborted } from '../runtime/host.js';
import { importScoreDocument } from './document.js';
import { parseMidiPerformance, performanceNotes, type MidiPerformanceState } from './midi-performance.js';
import { completeScore } from './projection/complete.js';
import { editableScoreMusicXml } from './projection/musicxml.js';
import type { StaffScoreGrid } from './projection/score.js';
import { child, childElements, parseMusicXml, serializeMusicXml } from './xml.js';
import type { MidiPerformanceGroup, ScoreDocument, ScoreSourceBinding } from './types.js';

export interface ImportedMidiScore { document: ScoreDocument; quantized: boolean }

export function trackName(state: MidiPerformanceState, trackId: string): string {
  const track = state.tracks.find(track => track.id === trackId)!;
  const event = track.events.find(event => event.kind === 'meta' && event.metaType === 3);
  if (event?.kind !== 'meta') return '';
  const bytes = Buffer.from(event.dataBase64, 'base64');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('latin1').decode(bytes); }
}

export function midiNotationInputs(performance: MidiPerformanceState) {
  const notes = performanceNotes(performance);
  const timing: MidiNotationTiming = { ticksPerQuarterNote: performance.ticksPerQuarterNote, timeSignatures: [] };
  let endTick = 0;
  for (const [sourceTrackIndex, track] of performance.tracks.entries()) for (const event of track.events) {
    endTick = Math.max(endTick, event.tick);
    if (event.kind === 'meta' && event.metaType === 0x58) {
      const data = Buffer.from(event.dataBase64, 'base64');
      timing.timeSignatures.push({ tick: event.tick, sourceTrackIndex, numerator: data[0]!, denominatorPower: data[1]! });
    }
  }
  timing.timeSignatures.sort((a, b) => a.tick - b.tick || a.sourceTrackIndex - b.sourceTrackIndex);
  const groups = performance.tracks.flatMap((track, sourceTrackIndex) => [...new Set(notes.filter(note => note.trackId === track.id).map(note => note.channel))]
    .map(channel => ({ trackId: track.id, sourceTrackIndex, channel, notes: notes.filter(note => note.trackId === track.id && note.channel === channel) })));
  if (!groups.length) groups.push({ trackId: performance.tracks[0]!.id, sourceTrackIndex: 0, channel: 1, notes: [] });
  return { groups, endTick, timing };
}

/** A score projection owns stable segment identities; its performance retains the original event timeline. */
export async function importMidiScore(bytes: Uint8Array, options: { title: string; grid?: StaffScoreGrid; signal?: AbortSignal }): Promise<ImportedMidiScore> {
  const performance = parseMidiPerformance(bytes, options);
  const { groups, endTick, timing } = midiNotationInputs(performance);
  const bindings: ScoreSourceBinding[] = [], parts: MidiPerformanceGroup['parts'] = [];
  let document: ReturnType<typeof parseMusicXml> | undefined, quantized = false;
  for (const [index, group] of groups.entries()) {
    throwIfAborted(options.signal);
    const page = await completeScore({
      notes: group.notes.map(note => ({ pitch: note.pitch, startTime: note.startTick / performance.ticksPerQuarterNote, duration: (note.endTick - note.startTick) / performance.ticksPerQuarterNote })),
      durationBeats: endTick / performance.ticksPerQuarterNote, notationTiming: timing, sourceTrackIndex: group.sourceTrackIndex,
    }, { grid: options.grid ?? 'auto', view: 'staff' }, options.signal);
    const partId = `P${index + 1}`, label = trackName(performance, group.trackId).trim() || `MIDI ${group.sourceTrackIndex + 1}`;
    const multipleChannels = groups.some(other => other.trackId === group.trackId && other.channel !== group.channel);
    const projection = editableScoreMusicXml(page, { title: options.title, partId,
      partName: multipleChannels ? `${label} · ${group.channel}` : label, sourceIds: group.notes.map(note => note.id) });
    const part = parseMusicXml(projection.xml,true);
    if (!document) document = part;
    else {
      const list = child(document.documentElement!, 'part-list')!;
      for (const declaration of childElements(child(part.documentElement!, 'part-list')!, 'score-part')) list.appendChild(document.importNode(declaration, true));
      for (const content of childElements(part.documentElement!, 'part')) document.documentElement!.appendChild(document.importNode(content, true));
    }
    quantized ||= page.quantized; bindings.push(...projection.bindings); parts.push({ partId, trackId: group.trackId, channel: group.channel });
  }
  throwIfAborted(options.signal);
  const leaf = importScoreDocument(serializeMusicXml(document!));
  const group: MidiPerformanceGroup = { id: 'midi', kind: 'midi', performance, parts,
    endpointResiduals: endpointResiduals(performance, bindings, indexMusicXml(document!)) };
  return { document: snapshotScoreDocument({ ...leaf, ...importedPerformance(leaf.xml, group, bindings, parts.map(part => part.partId)) }), quantized };
}
