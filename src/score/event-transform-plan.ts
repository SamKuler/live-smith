import { checkEditScope, type EditScope } from './layout-edit-scope.js';
import { layoutNoteSelected } from './layout-selection.js';
import Fraction from 'fraction.js';
import { measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import type { Element } from '@xmldom/xmldom';
import { contextAt, type indexMusicXml, type IndexedScoreNote } from './index.js';
import { tiedNotes, assertCompleteSourceTies } from './ties.js';
import { rational } from './rhythm-time.js';
import { memberTuplets, ratioFor, type RhythmTuplet } from './rhythm-tuplets.js';
import { rhythmPositionError } from './position-label.js';
import { uiMessage } from '../i18n/ui-message.js';
import { ScoreError, type ScoreEventLane, type ScoreEventTransform, type ScoreTransformTarget } from './types.js';
import type { Change } from './rhythm-edit.js';

export interface SharedNoteSpan { start: Fraction; end: Fraction }
export type RoutedTransform = ScoreEventTransform & {
  layoutScope?: EditScope;
  visibleSustainOffsets?: {noteId:string;offset:string}[];
  /** Native sustain destinations resolved on the shared score clock. */
  sharedSpans?: ReadonlyMap<string, SharedNoteSpan>;
};

const laneKey = (lane: ScoreEventLane) => JSON.stringify([lane.partId, lane.voice, lane.staff]);
const endOf = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration);
export function transformError(message: string): never {
  throw new ScoreError('invalid-edit', uiMessage(message));
}

/** Expand the selected logical events independently of their eventual destination. */
export function resolveTransformSelection(index: ReturnType<typeof indexMusicXml>, noteIds: readonly string[], anchorNoteId: string, sourcePeers?: (id: string) => readonly string[] | undefined, sourceTuplets?: ReadonlyMap<string, RhythmTuplet>, closeGroups = false) {
  const lookup = (id: string) => { const note = index.notes.get(id); if (!note) throw new ScoreError('missing-note', 'The selected note is no longer in this score.'); return note; };
  const lookupTuplet=memberTuplets([...index.notes.values()],sourceTuplets,'outer');
  const tupletCache=new Map<string,RhythmTuplet | undefined>();
  function tupletFor(note:IndexedScoreNote) {
    if (!tupletCache.has(note.view.id)) {
      if (closeGroups && Array.from(note.element.getElementsByTagNameNS(note.element.namespaceURI,'tremolo')).some(mark=>['start','stop'].includes(mark.getAttribute('type')??'')))
        rhythmPositionError(index, note, 'Resolve the paired tremolo in {part}, staff {staff}, voice {voice}, {position}.');
      tupletCache.set(note.view.id,lookupTuplet(note));
    }
    return tupletCache.get(note.view.id);
  }
  const selected = new Set<string>(), events: IndexedScoreNote[][] = [];
  const pending = new Set(noteIds);
  const chords = new Map<string, IndexedScoreNote[]>();
  if (closeGroups) for (const note of index.notes.values()) {
    const members = chords.get(note.chordLeaderId) ?? [];
    members.push(note); chords.set(note.chordLeaderId, members);
  }
  for (const id of pending) {
    if (selected.has(id)) continue;
    const note = lookup(id);
    if (note.view.grace) transformError('Grace notes are attached to this selection. Choose notes without attached grace notes.');
    const peers = (note.view.kind !== 'rest' ? sourcePeers?.(id)?.map(lookup) ?? tiedNotes(note, index.notes.values()) : [note]).sort((a, b) => new Fraction(a.view.at).compare(b.view.at));
    if (note.view.kind !== 'rest') assertCompleteSourceTies(peers);
    if (!closeGroups && [...index.notes.values()].some(n => n.view.grace && n.view.partId === note.view.partId && n.view.voice === note.view.voice && new Fraction(n.view.at).equals(peers[0]!.view.at))) transformError('Grace notes are attached to this selection. Choose notes without attached grace notes.');
    for (let i = 1; i < peers.length; i++) if (!endOf(peers[i - 1]!).equals(peers[i]!.view.at)) transformError('Select the complete continuous sustained note.');
    for (const n of peers) {
      selected.add(n.view.id);
      if (closeGroups) {
        for (const member of chords.get(n.chordLeaderId)!) pending.add(member.view.id);
        for (const member of tupletFor(n)?.members ?? []) pending.add(member.view.id);
      }
    }
    events.push(peers);
  }
  // A complete rhythmic group carries its plain rest members as part of its time structure.
  const tuplets = new Map<string,RhythmTuplet>();
  for (const member of [...events].flat()) {
    const tuplet = tupletFor(member);
    if (tuplet) tuplets.set(member.view.id, tuplet);
    if (!tuplet || tuplet.complete === false) continue;
    const members = tuplet.members ?? [...index.notes.values()].filter(n => n.view.partId === member.view.partId && n.view.voice === member.view.voice && n.view.staff===member.view.staff && new Fraction(n.view.at).compare(tuplet.start) >= 0 && endOf(n).compare(tuplet.end) <= 0);
    if (!members.filter(n => n.view.kind !== 'rest').every(n => selected.has(n.view.id))) continue;
    for (const rest of members.filter(n => n.view.kind === 'rest' && !selected.has(n.view.id))) {
      const plain = (e: Element): boolean => !e.namespaceURI && Array.from(e.attributes).every(a => !a.namespaceURI && (e !== rest.element || a.name === 'id')) && Array.from(e.childNodes).every(n => n.nodeType === 3 || n.nodeType === 1 && plain(n as Element)) && (e === rest.element || ['rest', 'duration', 'voice', 'type', 'dot', 'time-modification', 'actual-notes', 'normal-notes', 'normal-type', 'normal-dot', 'staff', 'notations', 'tuplet', 'tuplet-actual', 'tuplet-normal', 'tuplet-number', 'tuplet-type', 'tuplet-dot'].includes(e.localName!));
      if (plain(rest.element)) { selected.add(rest.view.id); events.push([rest]); tuplets.set(rest.view.id, tupletFor(rest)!); }
    }
  }
  const anchor = lookup(anchorNoteId);
  if (!selected.has(anchor.view.id)) transformError('Choose an anchor inside the selected events.');
  return { selected, events, anchor, tuplets };
}

export function assertLayoutEventMembers(layout:RoutedTransform['layoutScope'],index:ReturnType<typeof indexMusicXml>,members:Iterable<string>) {
  if (!layout) return;
  const lanes=new Map<string,ScoreEventLane>();
  for (const id of members) {
    const {partId,staff,voice}=index.notes.get(id)!.view, lane={partId,staff,voice};
    lanes.set(laneKey(lane),lane);
  }
  checkEditScope(layout,scope=>{
    for (const {partId,staff,voice} of lanes.values()) if (!layoutNoteSelected(scope,partId,staff,voice))
      throw new ScoreError('invalid-edit',uiMessage('Open the full score to use the complete event in {part}, staff {staff}, voice {voice}.',
        {part:partId,staff,voice}));
  });
}

/** Resolve a command position without conflating a part endpoint and the following shared anchor. */
export function transformTargetTime(index:ReturnType<typeof indexMusicXml>,target:ScoreTransformTarget):Fraction {
  const clock=measureTimeline(index),measures=index.measures.filter(measure=>measure.partId===target.partId),last=measures.at(-1);
  if(!last)transformError('Choose a part that exists in this score.');
  if('sharedAt' in target){const at=rational(target.sharedAt);if(at.compare(0)<0||at.compare(clock.scoreEnd)>0)transformError('Choose a beat inside the score.');return at;}
  const measure=measures[target.measureIndex],offset=rational(target.offset);
  if(offset.compare(0)<0||(!measure&&(target.measureIndex!==measures.length||!offset.equals(0)))||measure&&offset.compare(measure.span)>0)transformError('Choose a beat inside the measure.');
  return measure?clock.start(measure).add(offset):clock.start(last!).add(last!.span);
}
function localTime(clock:MeasureTimeline,partId:string,at:Fraction,side:'start'|'end'):Fraction {
  const place=clock.locate(partId,at,side);
  if(place.kind==='measure')return place.measure.start.add(place.offset);
  return place.before?place.before.start.add(place.before.span).add(at.sub(place.start)):at;
}

/** Resolve one revision's complete occurrences before planning destination intervals. */
export function resolveEventTransform(index: ReturnType<typeof indexMusicXml>, edit: RoutedTransform, sourcePeers?: (id: string) => readonly string[] | undefined): Change[] {
  return planEventTransform(index, index, edit, sourcePeers);
}

/** Plan source events against the destination score without mixing their identities. */
export function planEventTransform(sourceIndex: ReturnType<typeof indexMusicXml>, index: ReturnType<typeof indexMusicXml>, edit: RoutedTransform, sourcePeers?: (id: string) => readonly string[] | undefined, sourceTuplets?: ReadonlyMap<string, RhythmTuplet>, preserveInstruments = false): Change[] {
  const { selected, events, anchor, tuplets } = resolveTransformSelection(sourceIndex, edit.noteIds, edit.anchorNoteId, sourcePeers, sourceTuplets);
  assertLayoutEventMembers(edit.layoutScope,sourceIndex,selected);
  const lookup = (id: string) => sourceIndex.notes.get(id)!;
  const clock=measureTimeline(index),sourceClock=sourceIndex===index?clock:measureTimeline(sourceIndex);
  const sharedAt=(note:IndexedScoreNote)=>sourceClock.at(sourceClock.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!,new Fraction(note.view.at));
  const delta=transformTargetTime(index,edit.target).sub(sharedAt(anchor));
  const sourceLanes = new Map([...selected].map(id => { const v = lookup(id).view; return [laneKey(v), v] as const; }));
  const mappings = new Map<string, ScoreEventLane & { instrumentId?: string }>();
  for (const mapping of edit.lanes ?? []) {
    const key = laneKey(mapping.from);
    if (!sourceLanes.has(key) || mappings.has(key) || !mapping.to.voice.trim()) transformError('Map every selected source lane to one explicit destination.');
    mappings.set(key, mapping.to);
  }
  if (edit.lanes && mappings.size !== sourceLanes.size) transformError('Map every selected source lane to one explicit destination.');
  if (!edit.lanes) for (const [key, lane] of sourceLanes) mappings.set(key, { partId: lane.partId, voice: lane.voice, staff: lane.staff });
  if (mappings.get(laneKey(anchor.view))!.partId !== edit.target.partId) transformError('The anchor destination must match the target part.');
  return events.map(originals => {
    const root = originals[0]!, before = { start: new Fraction(root.view.at), end: endOf(originals.at(-1)!) };
    const shared=edit.sharedSpans?.get(root.view.id) ?? {start:sharedAt(root).add(delta),end:sharedAt(originals.at(-1)!).add(originals.at(-1)!.view.duration).add(delta)};
    if (shared.start.compare(0) < 0) transformError('The selected events would move before the score begins.');
    const lanes = new Map(originals.map(note => [note.view.id, mappings.get(laneKey(note.view))!]));
    const destination = lanes.get(root.view.id)!;
    const after={start:localTime(clock,destination.partId,shared.start,'start'),end:localTime(clock,destination.partId,shared.end,'end')};
    if (originals.some(note => { const lane = lanes.get(note.view.id)!; return lane.partId !== destination.partId || lane.voice !== destination.voice; })) transformError('Keep every segment of a sustained note in one destination part and voice.');
    if (!index.view.parts.some(p => p.id === destination.partId)) transformError('Choose a part that exists in this score.');
    if (root.view.kind !== 'pitched' && edit.pitch && (edit.pitch.chromatic !== 0 || edit.pitch.diatonic !== 0)) transformError('Select pitched notes before applying a pitch interval.');
    const tuplet = tuplets.get(root.view.id), ratio = ratioFor(tuplet);
    const offset=edit.visibleSustainOffsets?.find(entry=>lanes.has(entry.noteId))?.offset;
    let visibleAnchor:NonNullable<Change['transform']>['visibleAnchor'];
    if (offset) {
      const sourceAt=sharedAt(root).add(offset);
      const note=originals.findLast(n=>sharedAt(n).compare(sourceAt)<=0)!;
      const lane=lanes.get(note.view.id)!,from=sourceClock.locate(note.view.partId,sourceAt),to=clock.locate(lane.partId,shared.start.add(offset));
      if (from.kind==='measure' && to.kind==='measure') visibleAnchor={note,from:contextAt(from.measure,from.offset,note.view.staff),to:contextAt(to.measure,to.offset,lane.staff)};
    }
    return { originals, source: edit.mode === 'move' ? 'retain' : 'copy', before, after, partId: destination.partId, voice: destination.voice, staff: destination.staff, kind: root.view.kind, ratio, ...(tuplet ? { tuplet } : {}), transform: { shared, root, lanes, tuplets, ...(visibleAnchor?{visibleAnchor}:{}), ...(preserveInstruments ? { preserveInstruments: true } : {}), ...(edit.pitch ? { pitch: edit.pitch } : {}) } };
  });
}
