import { markPastedCue, prepareCuePaste, writeCuePrincipalRests, type ScorePasteCue } from './clipboard-cue.js';
import { parseScoreInsertion } from './commands.js';
import { transformTargetTime } from './event-transform-plan.js';
import Fraction from 'fraction.js';
import { createSourceScoreTransaction } from './source-sync.js';
import { createMidiScoreTransaction } from './midi-sync.js';
import { createClipScoreTransaction } from './clip-sync.js';
import { measureTimeline } from './measure-timeline.js';
import { randomUUID } from 'node:crypto';
import type { Document } from '@xmldom/xmldom';
import { prepareClipboardLanes } from './clipboard-declarations.js';
import { parseScoreClipboard } from './clipboard-validation.js';
import { clipboardSourceDocument } from './clipboard-source.js';
import { applyRhythmEdit, type ClipboardClearEnvelope } from './rhythm-edit.js';
import { indexMusicXml } from './index.js';
import { clipFractionNumber } from './clip-time.js';
import { roundTick } from './rhythm-time.js';
import { applyMidiPerformanceEditsWithResult, type MidiPerformanceEdit, type MidiPerformanceState } from './midi-performance.js';
import { ScoreError, type ScoreDocumentV2, type ScoreEventLane, type ScorePasteTarget } from './types.js';

export interface ClipboardLaneMapping { lane: string; to: ScoreEventLane & { instrumentId?: string } }
const fail = (message: string): never => { throw new ScoreError('invalid-edit', message); };
const fresh = (kind: string) => `ls-${kind}-${randomUUID()}`;

/** Apply the entire fragment to a private document and working source snapshot. */
export function pasteScoreFragment(document: Document, working: ScoreDocumentV2, text: string, target: ScorePasteTarget, lanes?: readonly ClipboardLaneMapping[], cue?: ScorePasteCue, review?:import('./review-comments.js').NativeReviewChange) {
  const fragment = parseScoreClipboard(text), source = clipboardSourceDocument(fragment);
  const sourceLanes = new Map(fragment.lanes.map(lane => [lane.id, lane]));
  let mappings: ClipboardLaneMapping[];
  const cuePlan = cue !== undefined ? prepareCuePaste(document, fragment, source, target, cue, lanes !== undefined) : undefined;
  if (cuePlan) {
    if (!cuePlan.label) return fail('Enter the source part name for the cue.');
    if (cuePlan.instrumentRequired) return fail('Choose an instrument declared by the destination part.');
    writeCuePrincipalRests(cuePlan, target);
    mappings = [cuePlan.mapping];
  } else if (!lanes) {
    if (fragment.lanes.length !== 1) return fail('Map each source lane to a destination.');
    mappings = [{ lane: fragment.lanes[0]!.id, to: { partId: target.partId, voice: target.voice, staff: target.staff } }];
  } else mappings = lanes.map(value => ({ lane: value.lane, to: { ...value.to } }));
  if (mappings.length !== fragment.lanes.length || new Set(mappings.map(value => value.lane)).size !== mappings.length || mappings.some(value => !sourceLanes.has(value.lane))) return fail('Map each source lane to a destination.');
  const transformLanes = cuePlan ? [{ from: { partId: cuePlan.lane.part, voice: cuePlan.lane.voice, staff: cuePlan.lane.staff }, to: cuePlan.mapping.to }]
    : prepareClipboardLanes(document, fragment, source, mappings, target).lanes;
  const eventPeers = new Map(fragment.events.flatMap(event => event.segments.map(segment => [segment.id, event.segments.map(value => value.id)] as const)));
  const backends=working.groups.map(group=>{
    const bindings=working.bindings.filter(binding=>binding.source.groupId===group.id).map(binding=>({noteId:binding.noteId,sourceIds:[binding.source.sourceId]}));
    return group.kind==='midi'?createMidiScoreTransaction(group,bindings,document):createClipScoreTransaction(group.id,{...group,partId:'',bindings},document);
  });
  const transaction=createSourceScoreTransaction<import('./types.js').MidiScoreBacking|import('./types.js').ClipScoreBacking>(backends,new Map(),working.meterProjections,undefined,working.groups,review);
  let clearEnvelope: ClipboardClearEnvelope | undefined;
  const insertion=target.insertion;
  if(insertion!==undefined) {
    const {scope}=parseScoreInsertion(insertion),index=indexMusicXml(document),clock=measureTimeline(index);
    const anchor=transformTargetTime(index,target), segments=fragment.events.flatMap(e=>e.segments);
    const starts=segments.map(s=>new Fraction(s.at)), ends=segments.map(s=>new Fraction(s.at).add(s.duration));
    const left=starts.reduce((a,b)=>a.compare(b)<0?a:b), right=ends.reduce((a,b)=>a.compare(b)>0?a:b);
    const at=anchor.add(left), delta=right.sub(left), mapped=new Set<string>();
    for(const {to} of mappings){
      const key=JSON.stringify(scope==='score'?[]:scope==='part'?[to.partId]:[to.partId,to.staff,to.voice]);
      if(mapped.has(key))continue;
      mapped.add(key);
      const where=clock.locate(to.partId,at);
      const measure = where.kind === 'measure' ? where.measure : where.before;
      if (!measure) return fail('Choose a clipboard interval inside the score.');
      const offset = where.kind === 'measure' ? where.offset : measure.span;
      const position = { ...to, measureIndex: measure.measureIndex, offset: offset.toFraction() };
      transaction.mapTime(document,{position,scope,at,delta});
    }
    clearEnvelope = { start: at, end: at.add(delta), lanes: mappings.map(mapping => mapping.to) };
    target={partId:target.partId,staff:target.staff,voice:target.voice,sharedAt:anchor.toFraction()};
  }
  let effect!:ReturnType<typeof applyRhythmEdit>;
  transaction.rhythm(document, targetPeers => {
    effect = applyRhythmEdit(document, {
      type: 'transform-events', mode: 'copy', noteIds: fragment.events.map(event => event.segments[0]!.id),
      anchorNoteId: fragment.anchor, target, lanes: transformLanes,
    }, targetPeers, { ...source, peersFor: id => eventPeers.get(id), ...(clearEnvelope ? { clearEnvelope } : {}) }, undefined,working.groups,review?.retained);
    return { ...effect, sustains: effect.sustains.filter(sustain => sustain.source.kind !== 'copy') };
  });
  const reconciled=transaction.finish();
  for(const [i,group]of working.groups.entries()) {
    const backing=reconciled[i]!;group.endpointResiduals=backing.endpointResiduals as typeof group.endpointResiduals;
    if(group.kind==='midi' && 'performance' in backing)group.performance=backing.performance;
    if(group.kind==='clip' && 'sources' in backing)group.sources=backing.sources;
    working.bindings=working.bindings.filter(binding=>binding.source.groupId!==group.id);
    for(const binding of backing.bindings)working.bindings.push({noteId:binding.noteId,source:{groupId:group.id,sourceId:binding.sourceIds[0]!}});
  }
  const after = indexMusicXml(document),clock=measureTimeline(after);
  const eventBySegment = new Map(fragment.events.flatMap(event => event.segments.map(segment => [segment.id, event] as const)));
  const sourceEffects = new Map(effect.sustains.flatMap(sustain => sustain.source.kind === 'copy' ? [[eventBySegment.get(sustain.source.segmentIds[0]!)!, sustain] as const] : []));
  for (const group of fragment.groups) {
    const entries = fragment.events.filter(event => event.source?.group === group.id).map(event => {
      const sustain = sourceEffects.get(event); if (!sustain) return fail('A pasted source has no resulting score event.');
      const first = after.notes.get(sustain.segmentIds[0]!)!.view;
      const last=after.notes.get(sustain.segmentIds.at(-1)!)!.view;
      const shared={start:clock.at(clock.measureMap.get(JSON.stringify([first.partId,first.measureIndex]))!,new Fraction(first.at)),end:clock.at(clock.measureMap.get(JSON.stringify([last.partId,last.measureIndex]))!,new Fraction(last.at)).add(last.duration)};
      return { event, sustain, first, shared, note: group.notes.find(note => note.id === event.source!.note)! };
    });
    const groupId = fresh('group');
    if (group.kind === 'clip') {
      const sources: Extract<ScoreDocumentV2['groups'][number], { kind: 'clip' }>['sources'] = [], residuals: Extract<ScoreDocumentV2['groups'][number], { kind: 'clip' }>['endpointResiduals'] = [];
      for (const entry of entries) {
        const note = group.notes.find(value => value.id === entry.event.source!.note)!;
        const start = entry.shared.start.add(note.startResidualBeats), end = entry.shared.end.add(note.endResidualBeats);
        if (end.compare(start) <= 0) return fail('The pasted Clip note cannot be represented at this position.');
        const id = fresh('source'), { velocity, releaseVelocity, muted, probability, velocityDeviation } = note;
        sources.push({ id, pitch: entry.first.midiPitch!, startTime: clipFractionNumber(start), duration: clipFractionNumber(end.sub(start)), ...(velocity !== undefined ? { velocity } : {}), ...(releaseVelocity !== undefined ? { releaseVelocity } : {}), ...(muted !== undefined ? { muted } : {}), ...(probability !== undefined ? { probability } : {}), ...(velocityDeviation !== undefined ? { velocityDeviation } : {}) });
        residuals.push({ sourceId: id, startBeats: start.sub(entry.sustain.after.start).toFraction(), endBeats: end.sub(entry.sustain.after.end).toFraction() });
        for (const noteId of entry.sustain.segmentIds) working.bindings.push({ noteId, source: { groupId, sourceId: id } });
      }
      working.groups.push({ id: groupId, kind: 'clip', routing: 'part', sources, sourceOrigin: '0', endpointResiduals: residuals });
    } else {
      const parts = [...new Set(entries.map(entry => entry.first.partId))].map(partId => ({ partId, trackId: fresh('track'), channel: 1 }));
      const state: MidiPerformanceState = { version: 1, format: parts.length === 1 ? 0 : 1, ticksPerQuarterNote: group.ppq, nextNoteId: 1, tracks: parts.map(part => ({ id: part.trackId, events: [{ id: fresh('end'), tick: 0, kind: 'meta', metaType: 0x2f, dataBase64: '' }] })) };
      const edits: MidiPerformanceEdit[] = entries.map(entry => {
        const note = group.notes.find(value => value.id === entry.event.source!.note)!, part = parts.find(value => value.partId === entry.first.partId)!;
        return { type: 'insert-note', trackId: part.trackId, channel: part.channel, pitch: entry.first.midiPitch!, startTick: roundTick(entry.shared.start.mul(group.ppq).add(note.startResidualTicks)), endTick: roundTick(entry.shared.end.mul(group.ppq).add(note.endResidualTicks)), velocity: note.velocity, releaseVelocity: note.releaseVelocity, noteOffEncoding: note.off };
      });
      const inserted = applyMidiPerformanceEditsWithResult(state, edits);
      const endpointResiduals = entries.map((entry, i) => { const note = group.notes.find(value => value.id === entry.event.source!.note)!; return { sourceId: inserted.insertedNoteIds[i]!, startTicks: entry.shared.start.sub(entry.sustain.after.start).mul(group.ppq).add(note.startResidualTicks).toFraction(), endTicks: entry.shared.end.sub(entry.sustain.after.end).mul(group.ppq).add(note.endResidualTicks).toFraction() }; });
      entries.forEach((entry, i) => entry.sustain.segmentIds.forEach(noteId => working.bindings.push({ noteId, source: { groupId, sourceId: inserted.insertedNoteIds[i]! } })));
      working.groups.push({ id: groupId, kind: 'midi', routing: 'part', performance: inserted.state, parts, endpointResiduals });
    }
  }
  if (cuePlan) markPastedCue(document, after, effect, cuePlan);
  const anchor = after.notes.get(effect.selection[0]!)!.view;
  const sharedAt = (note: typeof anchor) => clock.at(clock.measureMap.get(JSON.stringify([note.partId, note.measureIndex]))!, new Fraction(note.at));
  const anchorAt = sharedAt(anchor);
  const structural = fragment.events.filter(event => event.structural).flatMap(event => event.segments.map(segment => {
    const lane = mappings.find(value => value.lane === segment.lane)!;
    return { ...lane.to, start: anchorAt.add(segment.at), end: anchorAt.add(segment.at).add(segment.duration) };
  }));
  const selection = effect.selection.filter(id => { const note = after.notes.get(id)!.view; return !structural.some(span => note.kind === 'rest' && note.partId === span.partId && note.voice === span.voice && note.staff === span.staff && sharedAt(note).compare(span.start) >= 0 && sharedAt(note).compare(span.end) < 0); });
  return { selection, ...(effect.cursor ? { cursor: effect.cursor } : {}) };
}
