import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import type { Document } from '@xmldom/xmldom';
import { prepareClipboardDeclarations } from './clipboard-declarations.js';
import { parseScoreClipboard } from './clipboard-validation.js';
import { clipboardSourceDocument } from './clipboard-source.js';
import { applyRhythmEdit } from './rhythm-edit.js';
import { indexMusicXml } from './index.js';
import { clipFractionNumber } from './clip-time.js';
import { rational, roundTick } from './rhythm-time.js';
import { applyMidiPerformanceEditsWithResult, type MidiPerformanceEdit, type MidiPerformanceState } from './midi-performance.js';
import { ScoreError, type ScoreDocumentV2, type ScoreEventLane, type ScorePosition } from './types.js';

export interface ClipboardLaneMapping { lane: string; to: ScoreEventLane & { instrumentId?: string } }
const fail = (message: string): never => { throw new ScoreError('invalid-edit', message); };
const fresh = (kind: string) => `ls-${kind}-${randomUUID()}`;

/** Apply the entire fragment to a private document and working source snapshot. */
export function pasteScoreFragment(document: Document, working: ScoreDocumentV2, text: string, target: ScorePosition, lanes?: readonly ClipboardLaneMapping[]) {
  const fragment = parseScoreClipboard(text), source = clipboardSourceDocument(fragment);
  const sourceLanes = new Map(fragment.lanes.map(lane => [lane.id, lane]));
  let mappings: ClipboardLaneMapping[];
  if (!lanes) {
    if (fragment.lanes.length !== 1) return fail('Map each source lane to a destination.');
    mappings = [{ lane: fragment.lanes[0]!.id, to: { partId: target.partId, voice: target.voice, staff: target.staff } }];
  } else mappings = lanes.map(value => ({ lane: value.lane, to: { ...value.to } }));
  if (mappings.length !== fragment.lanes.length || new Set(mappings.map(value => value.lane)).size !== mappings.length || mappings.some(value => !sourceLanes.has(value.lane))) return fail('Map each source lane to a destination.');
  const transformLanes = prepareClipboardDeclarations(document, fragment, source, mappings);
  const eventPeers = new Map(fragment.events.flatMap(event => event.segments.map(segment => [segment.id, event.segments.map(value => value.id)] as const)));
  const effect = applyRhythmEdit(document, { type: 'transform-events', mode: 'copy', noteIds: fragment.events.map(event => event.segments[0]!.id), anchorNoteId: fragment.anchor, target, lanes: transformLanes }, id => eventPeers.get(id), source);
  const after = indexMusicXml(document);
  const eventBySegment = new Map(fragment.events.flatMap(event => event.segments.map(segment => [segment.id, event] as const)));
  const sourceEffects = new Map(effect.sustains.flatMap(sustain => sustain.source.kind === 'copy' ? [[eventBySegment.get(sustain.source.segmentIds[0]!)!, sustain] as const] : []));
  for (const group of fragment.groups) {
    const entries = fragment.events.filter(event => event.source?.group === group.id).map(event => {
      const sustain = sourceEffects.get(event); if (!sustain) return fail('A pasted source has no resulting score event.');
      const first = after.notes.get(sustain.segmentIds[0]!)!.view;
      return { event, sustain, first, note: group.notes.find(note => note.id === event.source!.note)! };
    });
    const groupId = fresh('group');
    if (group.kind === 'clip') {
      const sources: Extract<ScoreDocumentV2['groups'][number], { kind: 'clip' }>['sources'] = [], residuals: Extract<ScoreDocumentV2['groups'][number], { kind: 'clip' }>['endpointResiduals'] = [];
      for (const entry of entries) {
        const note = group.notes.find(value => value.id === entry.event.source!.note)!;
        const start = rational(entry.sustain.after.start).add(note.startResidualBeats), end = rational(entry.sustain.after.end).add(note.endResidualBeats);
        if (end.compare(start) <= 0) return fail('The pasted Clip note cannot be represented at this position.');
        const id = fresh('source'), { velocity, releaseVelocity, muted, probability, velocityDeviation } = note;
        sources.push({ id, pitch: entry.first.midiPitch!, startTime: clipFractionNumber(start), duration: clipFractionNumber(end.sub(start)), ...(velocity !== undefined ? { velocity } : {}), ...(releaseVelocity !== undefined ? { releaseVelocity } : {}), ...(muted !== undefined ? { muted } : {}), ...(probability !== undefined ? { probability } : {}), ...(velocityDeviation !== undefined ? { velocityDeviation } : {}) });
        residuals.push({ sourceId: id, startBeats: note.startResidualBeats, endBeats: note.endResidualBeats });
        for (const noteId of entry.sustain.segmentIds) working.bindings.push({ noteId, source: { groupId, sourceId: id } });
      }
      working.groups.push({ id: groupId, kind: 'clip', routing: 'part', sources, sourceOrigin: '0', endpointResiduals: residuals });
    } else {
      const parts = [...new Set(entries.map(entry => entry.first.partId))].map(partId => ({ partId, trackId: fresh('track'), channel: 1 }));
      const state: MidiPerformanceState = { version: 1, format: parts.length === 1 ? 0 : 1, ticksPerQuarterNote: group.ppq, nextNoteId: 1, tracks: parts.map(part => ({ id: part.trackId, events: [{ id: fresh('end'), tick: 0, kind: 'meta', metaType: 0x2f, dataBase64: '' }] })) };
      const edits: MidiPerformanceEdit[] = entries.map(entry => {
        const note = group.notes.find(value => value.id === entry.event.source!.note)!, part = parts.find(value => value.partId === entry.first.partId)!;
        return { type: 'insert-note', trackId: part.trackId, channel: part.channel, pitch: entry.first.midiPitch!, startTick: roundTick(rational(entry.sustain.after.start).mul(group.ppq).add(note.startResidualTicks)), endTick: roundTick(rational(entry.sustain.after.end).mul(group.ppq).add(note.endResidualTicks)), velocity: note.velocity, releaseVelocity: note.releaseVelocity, noteOffEncoding: note.off };
      });
      const inserted = applyMidiPerformanceEditsWithResult(state, edits);
      const endpointResiduals = entries.map((entry, i) => { const note = group.notes.find(value => value.id === entry.event.source!.note)!; return { sourceId: inserted.insertedNoteIds[i]!, startTicks: note.startResidualTicks, endTicks: note.endResidualTicks }; });
      entries.forEach((entry, i) => entry.sustain.segmentIds.forEach(noteId => working.bindings.push({ noteId, source: { groupId, sourceId: inserted.insertedNoteIds[i]! } })));
      working.groups.push({ id: groupId, kind: 'midi', routing: 'part', performance: inserted.state, parts, endpointResiduals });
    }
  }
  const anchor = after.notes.get(effect.selection[0]!)!.view;
  const anchorAt = new Fraction(anchor.at);
  const structural = fragment.events.filter(event => event.structural).flatMap(event => event.segments.map(segment => {
    const lane = mappings.find(value => value.lane === segment.lane)!;
    return { ...lane.to, start: anchorAt.add(segment.at), end: anchorAt.add(segment.at).add(segment.duration) };
  }));
  const selection = effect.selection.filter(id => { const note = after.notes.get(id)!.view; return !structural.some(span => note.kind === 'rest' && note.partId === span.partId && note.voice === span.voice && new Fraction(note.at).compare(span.start) >= 0 && new Fraction(note.at).compare(span.end) < 0); });
  return { selection, ...(effect.cursor ? { cursor: effect.cursor } : {}) };
}
