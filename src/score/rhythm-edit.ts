import { figuredBassGroups } from './figured-bass.js';
import { protectRetiredFigures, splitFiguredBass, tiedFigureOwners, validateWrittenFigures, type FigurePiece } from './figured-bass-rhythm.js';
import { captureReferenceTargets } from './xml-bookmarks.js';
import { captureNoteSpans } from './annotation-spans.js';
import { captureNotePlaybackReferences, hasUnsupportedNotePlay } from './note-playback.js';
import { removeOverwrittenGraces, discardOverwrittenAttack, overwriteIntervals, preserveOverwriteReferences, retireOverwriteTremolos, reconcileOverwriteSpans } from './overwrite-entry.js';
import { inspectOverwriteIntervals, type OverwriteInterval } from './overwrite-intervals.js';
import { beamGroups, fixedPassageBeams, projectBeams, repairBeams } from './rhythm-beams.js';
import { checkDiscardedTupletLayer, discardRetiredTuplet, writeCopiedTuplet } from './tuplet-boundary-copy.js';
import { planRhythmPassage, restNeedsSingleCarrier, checkRhythmContext, scaleTupletUnits } from './rhythm-scale.js';
import { captureRhythmPlayback } from './rhythm-scale-playback.js';
import { captureOverwriteMarks } from './event-transform-xml.js';
import { planTupletEdit } from './rhythm-tuplet-edit.js';
import Fraction from 'fraction.js';
import { appendSoundTie, appendVisualTie, isEmptyScoreMark, isPlainSoundTie, visualTies, type SoundTiePair, type TieEdge } from './note-ties.js';
import { materializePartTime, setSplitDuration, type MeasureSegment } from './measure-structure.js';
import { measureTimeline } from './measure-timeline.js';
import { insertScoreMeasures } from './insert-measures.js';
import { completeMeterDuration, measureDeclarations } from './measure-declarations.js';
import { randomUUID } from 'node:crypto';
import type { Document, Element, Node } from '@xmldom/xmldom';
import { contextAt, indexMusicXml, pitchToMidi, readPitch, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { appendElement, child, childElements, localReferenceId, replaceText, xmlAddressOwners } from './xml.js';
import { appendOrderedNoteChild, setPitch, setTab } from './operations.js';
import { resolveTransformPitch } from './event-transform-pitch.js';
import { instrumentPartAt, percussionAt } from './percussion-position.js';
import { writePercussionInput, requirePercussionInstrument, requireUniqueDrum } from './percussion.js';
import { measureMemberChanges, retainWrittenMember, type RetainedNotes, type RetainedNotesObserver } from './retained-note-segments.js';
import { instrumentAssignment, sameInstrumentDestination } from './native-instrument-route.js';
import { scoreInputSlot, requirePitchedInputInstrument, writePitchedInputInstrument } from './pitched-input-instrument.js';
import { entryNotePitch, fretForPitch } from './note-input-pitch.js';
import { setBeamFlag } from './beam-flags.js';
import { cloneStructure, transferRhythmMarks } from './note-structure.js';
import { captureStructuralDrumTies, finishGeneratedTies } from './tie-playback-routes.js';
import { assertCompleteSourceTies, tiedNotes } from './ties.js';
import { decimalText, durationBeats, onWrittenGrid, rational, spellDuration } from './rhythm-time.js';
import { movement, measureDivisions, normalizeMeasureDivisions, rescaleTimedElement, restoreInheritedDivisions } from './rhythm-xml.js';
import { resolveEventTransform, transformedSource, writeTransformTarget, transformError, assignTransformTabs } from './event-transform.js';
import type { EditScope, DurationMemberScopes } from './layout-edit-scope.js';
import { assertLayoutEventMembers, planEventTransform, transformTargetTime, type RoutedTransform } from './event-transform-plan.js';
import { prepareTransformXml, type OverwriteMarkPosition } from './event-transform-xml.js';
import { assignedTupletStartId, markedTuplets, reflectedTupletMarks, retainReflectedTupletValues, writeGroupCounts, timeModificationRatio, entryRhythm, tupletAt, memberTuplets, ratioFor, retiredOverwriteTupletMembers, tupletRatio, tupletTemplate, planTupletTransforms, type RhythmTuplet } from './rhythm-tuplets.js';
import { NOTE_VALUES, ScoreError, type ScoreEdit, type ScoreEditFeedback, type ScoreEventLane, type ScoreEventLaneMapping, type ScoreEventTransform, type ScorePosition, type WrittenDuration } from './types.js';

export type RhythmEdit = Extract<ScoreEdit, { type: 'edit-tuplet' | 'create-tuplet' | 'set-duration' | 'insert-event' | 'split-event' | 'transform-events' | 'scale-rhythm' | 'retrograde-events' }>;
/** Native insertion can supply an exact score duration for the rhythm speller. */
export type RoutedInsert = Extract<RhythmEdit,{type:'insert-event'}> & { exactBeats?: Fraction };

export function isRhythmEdit(edit: ScoreEdit): edit is RhythmEdit {
  return edit.type === 'create-tuplet' || edit.type === 'edit-tuplet' || edit.type === 'set-duration' ||
    edit.type === 'insert-event' || edit.type === 'split-event' || edit.type === 'transform-events' || edit.type === 'scale-rhythm' || edit.type === 'retrograde-events';
}
export type SustainEffect = { segmentIds: string[]; after: { start: string; end: string } } & (
  | { source: { kind: 'create'; instrumentOrigin?: string } }
  | { source: { kind: 'fragment'; segmentIds: string[]; retain: boolean; edge: 'attack' | 'release' | 'interior' } }
  | { source: { kind: 'retain' | 'copy' | 'paste'; segmentIds: string[] }; preserveRoute?: true; before: { start: string; end: string } }
);
export type LeafEditFeedback = ScoreEditFeedback & {
  byOriginalNote?: ReadonlyMap<string, ScoreEditFeedback>;
  overwriteMarkPositions?: OverwriteMarkPosition[];
  /** Consecutive property edits select their surviving input targets together. */
  retainsNoteTarget?: true;
};
export interface RhythmEffect extends Pick<LeafEditFeedback, 'byOriginalNote' | 'retainsNoteTarget'> {
  verifyPlayback?: () => void;
  restoredSoundTies?: SoundTiePair[];
  sourceSegments?: import('./measure-structure.js').MeasureSegment[];
  removedNoteIds: string[];
  sustains: SustainEffect[];
  selection: string[];
  cursor?: ScorePosition;
  tupletSelection?: string;
}
export interface PlannedNote {
  element: Element; measure: IndexedScoreMeasure; at: Fraction; duration: Fraction; written?: WrittenDuration;
  group: string; voice: string; staff: number; leader: boolean; writtenFrom?: Element; transform?: Change; anchor?: Node;
}
export interface Change {
  originals: IndexedScoreNote[];
  before?: { start: Fraction; end: Fraction }; after: { start: Fraction; end: Fraction }; source: 'retain' | 'copy' | 'create';
  split?: Fraction; written?: WrittenDuration | undefined; partId: string; voice: string; staff: number; kind: 'pitched' | 'rest' | 'unpitched';
  input?: Extract<RhythmEdit, { type: 'insert-event' }>['content']; ratio: Fraction; tuplet?: RhythmTuplet;
  retime?: (at:Fraction)=>Fraction;
  transform?: { shared: { start: Fraction; end: Fraction }; root: IndexedScoreNote; lanes: Map<string, ScoreEventLaneMapping['to']>; tuplets: ReadonlyMap<string,RhythmTuplet>; preserveInstruments?: boolean; visibleAnchor?:{note:IndexedScoreNote;from:ReturnType<typeof contextAt>;to:ReturnType<typeof contextAt>}; pitchView?:import('./types.js').ScorePitchView; pitch?: ScoreEventTransform['pitch'] } | undefined;
}
const max = (a: Fraction, b: Fraction) => a.compare(b) >= 0 ? a : b;
const min = (a: Fraction, b: Fraction) => a.compare(b) <= 0 ? a : b;
const overlaps = (a: Fraction, b: Fraction, c: Fraction, d: Fraction) => a.compare(d) < 0 && b.compare(c) > 0;
const endOf = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration);
const newId = () => `ls-note-${randomUUID()}`;
const remove = (note: Element, name: string) => { for (const node of childElements(note, name)) note.removeChild(node); };

function blankNote(document: Document, voice: string, staff: number): Element {
  const note = document.createElement('note'); note.setAttribute('id', newId()); appendElement(note, 'rest');
  appendElement(note, 'voice', voice); appendElement(note, 'staff', String(staff)); return note;
}
import { checkDiscardedContent, continuation as createContinuation, migrateEnd, migrateRelease, notePrintAttributes, placeCopiedTupletBoundary, placeTupletBoundary } from './score-xml-structure.js';
export const continuation = (source: Element): Element => createContinuation(source, newId);
function updateWritten(plan: PlannedNote, divisions: Fraction): void {
  const note = plan.element;
  replaceText(child(note, 'duration') ?? appendOrderedNoteChild(note, 'duration'),decimalText(plan.duration.mul(divisions)));
  if (plan.written) {
    replaceText(child(note, 'type') ?? appendOrderedNoteChild(note, 'type'),plan.written.value);
    if (durationBeats({ value: plan.written.value, dots: 0 }).compare(1) >= 0) setBeamFlag(note,false);
    const dots=childElements(note,'dot');
    for(const dot of dots.slice(plan.written.dots)){checkDiscardedContent(dot);if(dot.attributes.length)throw new ScoreError('unsupported-musicxml','The split cannot retain the imported note engraving.');note.removeChild(dot);}
    for(let i=dots.length;i<plan.written.dots;i++)appendOrderedNoteChild(note,'dot');
  }
  const rest = child(note, 'rest');
  if (rest) { rest.removeAttribute('measure'); if (plan.at.equals(plan.measure.start) && plan.duration.equals(plan.measure.span)) rest.setAttribute('measure', 'yes'); }
}
function checkRemovable(note: Element, survivingEnd?: Element): void {
  const play = child(note, 'play');
  const allowed = new Set(['cue', 'chord', 'pitch', 'unpitched', 'rest', 'duration', 'tie', 'voice', 'type', 'dot', 'time-modification', 'staff', 'instrument', 'notations']);
  for (const element of childElements(note)) {
    if (element === play && !hasUnsupportedNotePlay(note)) continue;
    if (element.localName === 'notehead' && child(note,'unpitched') && survivingEnd && child(survivingEnd,'notehead')?.isEqualNode(element)) continue;
    if (element.namespaceURI !== note.namespaceURI || !allowed.has(element.localName!)) throw new ScoreError('unsupported-musicxml', 'An ending segment carries annotations that need an explicit destination before shortening.');
    if (element.localName === 'cue' && (element.attributes.length || !isEmptyScoreMark(element))) throw new ScoreError('unsupported-musicxml', 'An ending segment carries annotations that need an explicit destination before shortening.');
    if (element.localName === 'notations') for (const mark of childElements(element)) {
      if (mark.namespaceURI !== note.namespaceURI || !['tied', 'technical'].includes(mark.localName!)) throw new ScoreError('unsupported-musicxml', 'An ending segment carries annotations that need an explicit destination before shortening.');
      if (mark.localName === 'tied' && !['start', 'stop'].includes(mark.getAttribute('type') ?? '')) throw new ScoreError('unsupported-musicxml', 'An ending segment carries a tie annotation that needs an explicit destination.');
      if (mark.localName === 'technical' && childElements(mark).some(value => !['string', 'fret'].includes(value.localName!) || value.namespaceURI !== note.namespaceURI)) throw new ScoreError('unsupported-musicxml', 'An ending segment carries technical annotations that need an explicit destination.');
    }
  }
  for (const { name, value } of Array.from(note.attributes)) {
    if (notePrintAttributes.has(name) && survivingEnd?.getAttribute(name) === value) continue;
    if (name === 'time-only' && survivingEnd?.getAttribute(name) === value) continue;
    if (!['id', 'release', 'attack', 'default-x', 'default-y', 'relative-x', 'relative-y'].includes(name))
      throw new ScoreError('unsupported-musicxml', 'An ending segment carries attributes that need an explicit destination before shortening.');
  }
  checkDiscardedContent(note);
}

function requireStaff(measure: IndexedScoreMeasure, offset: Fraction, staff: number): void {
  if (staff > contextAt(measure, offset, staff).staffCount) throw new ScoreError('invalid-edit', 'Choose a staff that exists throughout the edited event.');
}
function requireStaffAcrossSpan(measures: IndexedScoreMeasure[], change: Pick<Change, 'partId' | 'staff' | 'after'>): void {
  const parts = measures.filter(measure => measure.partId === change.partId);
  for (const measure of parts) {
    if (!overlaps(change.after.start, change.after.end, measure.start, measure.start.add(measure.span))) continue;
    const from = max(change.after.start, measure.start).sub(measure.start), to = min(change.after.end, measure.start.add(measure.span)).sub(measure.start);
    requireStaff(measure, from, change.staff);
    for (const context of measure.contexts) if (context.at.compare(from) > 0 && context.at.compare(to) < 0) requireStaff(measure, context.at, change.staff);
  }
  const last = parts.at(-1)!;
  if (change.after.end.compare(last.start.add(last.span)) > 0) requireStaff(last, last.span, change.staff);
}

/** A tuning patch changes the fingering of later attacks, without rearticulating a held note. */
function durationContextOffsets(measure: IndexedScoreMeasure, staff: number, originals: IndexedScoreNote[]): Fraction[] {
  return measure.entries.flatMap(({ node, before }) => {
    if (node.nodeType !== 1 || node.localName !== 'attributes' || node.namespaceURI) return [];
    const at = measure.start.add(before);
    const affectsNotation = childElements(node).some(field => {
      if (field.namespaceURI || field.localName === 'divisions') return false;
      const scope = Number(field.getAttribute('number') ?? (field.localName === 'clef' || field.localName === 'staff-details' ? 1 : 0));
      if (scope && scope !== staff && !originals.some(note => note.view.staff === scope && note.view.measureIndex === measure.measureIndex &&
        at.compare(note.view.at) >= 0 && at.compare(endOf(note)) < 0)) return false;
      if (field.localName !== 'staff-details') return true;
      return childElements(field).some(setting => {
        if (setting.namespaceURI || setting.localName === 'staff-tuning' || setting.localName === 'capo') return false;
        if (setting.localName !== 'staff-lines') return true;
        const prior = measure.contexts.findLast(context => context.at.compare(before) < 0);
        return Number(setting.textContent) !== (prior?.staffSetups.get(scope)?.raw.length ?? 5);
      });
    });
    return affectsNotation ? [before] : [];
  });
}

export interface ClipboardClearEnvelope {
  start: Fraction;
  end: Fraction;
  lanes: readonly ScoreEventLane[];
}
interface ExternalRhythmSource {
  document: Document;
  index: ReturnType<typeof indexMusicXml>;
  tuplets?: ReadonlyMap<string, RhythmTuplet>;
  peersFor?: (id: string) => readonly string[] | undefined;
  clearEnvelope?: ClipboardClearEnvelope;
  destinationScope?: EditScope;
}

export function applyRhythmEdit(document: Document, edit: RhythmEdit & {layoutScope?:EditScope;durationScopes?:DurationMemberScopes}, targetPeers?: (id: string) => readonly string[] | undefined,
  externalSource?: ExternalRhythmSource, pitchView?: import('./types.js').ScorePitchView, playbackGroups: readonly import('./types.js').ScorePerformanceGroup[] = [], onRetained?: RetainedNotesObserver, recordedPlayback?: (id:string)=>import('./source-sync.js').RecordedPlayback | undefined, defaults:ReadonlyMap<string,string>=new Map(), currentPerformance?:import('./rhythm-scale-routes.js').RoutingSnapshot): RhythmEffect {
  const sharedSpans = edit.type === 'transform-events' ? (edit as RoutedTransform).sharedSpans : undefined;
  const retrograde = edit.type === 'retrograde-events';
  const passage = edit.type === 'scale-rhythm' || retrograde;
  const placeTuplet = passage || edit.type === 'transform-events' && edit.mode === 'copy' ? placeCopiedTupletBoundary : placeTupletBoundary;
  let index = indexMusicXml(document);
  const structuralDrumTies = captureStructuralDrumTies(index);
  let notes = [...index.notes.values()];
  let retiredTuplets: ReadonlySet<string> | undefined;
  let rhythmIndex: {notes:IndexedScoreNote[]; resolve:ReturnType<typeof memberTuplets>} | undefined;
  function rhythmFor(note: IndexedScoreNote) {
    if (retiredTuplets?.has(note.view.id)) return;
    if (rhythmIndex?.notes !== notes) rhythmIndex = { notes, resolve: memberTuplets(notes) };
    return rhythmIndex.resolve(note);
  }
  function rhythmAt(partId:string,voice:string,at:Fraction,staff:number) {
    return tupletAt(notes,partId,voice,at,staff,rhythmFor);
  }
  let overwrittenInstrument: { noteId: string; instrumentId: string } | undefined;
  let creationParent: RhythmTuplet | undefined;
  let bracketNumber=1;
  const changes: Change[] = [], selected = new Set<string>(), sourceSegments:MeasureSegment[]=[];
  const chordScopes=edit.durationScopes && new Map<string,Set<EditScope>>();
  const originalPeers = targetPeers;
  const expandedPeers = (id: string) => {
    let originalId = id;
    for (let i = sourceSegments.length - 1; i >= 0; i--) {
      const segment = sourceSegments[i]!;
      if (segment.noteId === originalId) originalId = segment.originalId;
    }
    const peers = originalPeers?.(originalId);
    if (!peers) return;
    const ids = new Set(peers);
    for (const segment of sourceSegments) if (ids.has(segment.originalId)) ids.add(segment.noteId);
    return [...ids];
  };
  const tupletEdit=edit.type==='edit-tuplet' ? planTupletEdit(document,index,edit,targetPeers) : undefined;
  if (tupletEdit && 'visible' in tupletEdit) {
    const carrier=tupletEdit.group.start.parentElement!.parentElement!;
    assertLayoutEventMembers(edit.layoutScope,index,[carrier.getAttribute('id')!]);
    tupletEdit.group.start.setAttribute('bracket',tupletEdit.visible ? 'yes' : 'no');
    return {removedNoteIds:[],sustains:[],selection:[],tupletSelection:tupletEdit.group.view.id};
  }
  const reshape=tupletEdit;
  if(!passage && edit.type!=='transform-events' && edit.type!=='create-tuplet' && edit.type!=='edit-tuplet') {
    const clock=measureTimeline(index),through=new Map<string,Fraction>();
    const include=(partId:string,end:Fraction)=>{const old=through.get(partId);if(!old||end.compare(old)>0)through.set(partId,end);};
    if(edit.type==='insert-event') {
      const measures=index.measures.filter(value=>value.partId===edit.position.partId),measure=measures[edit.position.measureIndex],last=measures.at(-1);
      if(measure)include(measure.partId,clock.start(measure).add(rational(edit.position.offset)).add(durationBeats(edit.duration)));
      else if(last&&edit.position.measureIndex===measures.length)include(last.partId,clock.start(last).add(last.span).add(durationBeats(edit.duration)));
    }else for(const id of edit.type==='set-duration'?edit.noteIds:[edit.noteId]) {
      const note=index.notes.get(id);if(!note)continue;
      const peers=(targetPeers?.(id)?.map(value=>index.notes.get(value)!)??tiedNotes(note,notes)).sort((a,b)=>new Fraction(a.view.at).compare(b.view.at));
      const first=peers[0]!,last=peers.at(-1)!,measure=clock.measureMap.get(JSON.stringify([first.view.partId,first.view.measureIndex]))!;
      const end=edit.type==='set-duration'?clock.at(measure,new Fraction(first.view.at)).add(durationBeats(edit.duration).mul(ratioFor(rhythmAt(first.view.partId,first.view.voice,new Fraction(first.view.at),first.view.staff)))):clock.at(clock.measureMap.get(JSON.stringify([last.view.partId,last.view.measureIndex]))!,endOf(last));
      include(note.view.partId,end);
    }
    for(const [partId,end]of through)sourceSegments.push(...materializePartTime(newId,document,partId,end));
    if(through.size){index=indexMusicXml(document);notes=[...index.notes.values()];}
    if (sourceSegments.length) targetPeers = expandedPeers;
  }
  const lookup = (id: string) => { const note = index.notes.get(id); if (!note) throw new ScoreError('missing-note', 'The selected note is no longer in this score.'); return note; };
  if (externalSource && (edit.type !== 'transform-events' || edit.mode !== 'copy')) throw new ScoreError('invalid-edit', 'An external source requires a copy transform.');
  let reflectedSpan: ReturnType<typeof planRhythmPassage>['reflectedSpan'];
  let passageRange: {start:Fraction;end:Fraction} | undefined;
  if (passage) {
    const plan = planRhythmPassage(index,edit,targetPeers);
    reflectedSpan = plan.reflectedSpan;
    if (retrograde && plan.changes.every(c => c.after.start.equals(c.before!.start) && c.after.end.equals(c.before!.end)))
      return { removedNoteIds: [], sustains: [], selection: plan.changes.flatMap(c => c.originals.map(n => n.view.id)) };
    passageRange={start:plan.start,end:max(plan.end,plan.targetEnd)};
    changes.push(...plan.changes);
    for (const change of changes) for (const note of change.originals) selected.add(note.view.id);
  } else if (edit.type === 'transform-events') {
    const initial=externalSource ? planEventTransform(externalSource.index,index,edit,externalSource.peersFor,externalSource.tuplets,true) : resolveEventTransform(index,edit,targetPeers);
    const target=edit.target;
    const targetTime=transformTargetTime(index,target);
    const envelope = externalSource?.clearEnvelope;
    const through = new Map<string, { staff: number; end: Fraction }>();
    for (const change of initial) {
      const end = envelope?.end ?? change.transform!.shared.end;
      const current = through.get(change.partId);
      if (!current || current.end.compare(end) < 0)
        through.set(change.partId, { staff: change.staff, end });
    }
    for (const [partId, {end}] of through) sourceSegments.push(...materializePartTime(newId, document, partId, end));
    index = indexMusicXml(document);
    for (const [partId, {staff, end}] of through) if (end.compare(measureTimeline(index).scoreEnd) > 0) {
      sourceSegments.push(...extendScore(document, partId, staff, end));
      index = indexMusicXml(document);
    }
    notes = [...index.notes.values()];
    if (sourceSegments.length) targetPeers = expandedPeers;
    const positioned={...edit,target:{partId:target.partId,sharedAt:targetTime.toFraction()}};
    changes.push(...(externalSource ? planEventTransform(externalSource.index,index,positioned,externalSource.peersFor,externalSource.tuplets,true) : resolveEventTransform(index,positioned,targetPeers)));
    for (const change of changes) {
      if (pitchView && change.transform) change.transform.pitchView=pitchView;
      for (const note of change.originals) selected.add(note.view.id);
    }
  } else if (reshape) {
    changes.push(...reshape.changes);
    for (const id of reshape.selected) selected.add(id);
    for(const {view} of index.annotations.annotations)if(view.kind==='grace' && view.noteId && selected.has(view.noteId))selected.add(view.graceNoteId);
    assertLayoutEventMembers(edit.layoutScope,index,selected);
  } else if (edit.type === 'create-tuplet') {
    const { position, actual, normal, unit } = edit;
    const offset = rational(position.offset);
    const partMeasures = index.measures.filter(measure => measure.partId===position.partId);
    const requested = partMeasures[position.measureIndex];
    const measure = requested && offset.equals(requested.span) ? partMeasures[position.measureIndex+1] : requested;
    const from = measure===requested ? offset : new Fraction(0);
    if (!measure || from.compare(0)<0 || from.compare(measure.span)>=0) throw new ScoreError('invalid-edit','Choose a beat inside an existing measure for the tuplet.');
    const start=measure.start.add(from);
    creationParent=rhythmAt(position.partId,position.voice,start,position.staff);
    const ratio=tupletRatio(actual,normal).mul(ratioFor(creationParent)),step=durationBeats(unit).mul(ratio),end=start.add(step.mul(actual));
    if(creationParent) {
      if(!creationParent.group?.view.canReshape || end.compare(creationParent.end)>0 || (start.equals(creationParent.start) && end.equals(creationParent.end)))
        throw new ScoreError('invalid-edit','Keep the new tuplet within its parent bracket.');
      const groups=markedTuplets(notes), numbers=new Set<string>();
      for(let group:typeof creationParent.group|undefined=creationParent.group;group;group=group.view.parentId?groups.get(group.view.parentId):undefined) {
        numbers.add(group.start.getAttribute('number')??'1');
        writeGroupCounts(group.start,group.view.actual,group.view.normal,group.view.unit!);
      }
      while(numbers.has(String(bracketNumber)))bracketNumber++;
    }
    const tuplet = { start, end, template:tupletTemplate(document,creationParent?Number(ratio.d):actual,creationParent?Number(ratio.n):normal,unit) };
    for (let i=0;i<actual;i++) {
      const left=start.add(step.mul(i));
      changes.push({ originals:[], source:'create', after:{start:left,end:left.add(step)}, written:unit,
        partId:position.partId,voice:position.voice,staff:position.staff,kind:'rest',ratio,tuplet });
    }
  } else if (edit.type === 'insert-event') {
    const position = edit.position, exactBeats = (edit as RoutedInsert).exactBeats;
    const offsetInput = rational(position.offset);
    if (!position.voice.trim() || !Number.isSafeInteger(position.staff) || position.staff < 1) throw new ScoreError('invalid-edit', 'Choose an existing measure, voice and staff.');
    let measure = index.measures.find(value => value.partId === position.partId && value.measureIndex === position.measureIndex), offset = offsetInput;
    const partMeasures = index.measures.filter(value => value.partId === position.partId), last = partMeasures.at(-1);
    if (last && ((!measure && position.measureIndex === partMeasures.length && offset.equals(0)) || measure === last && offset.equals(last.span))) {
      requireStaff(last, last.span, position.staff);
      const clock=measureTimeline(index),start=clock.start(last).add(last.span);
      sourceSegments.push(...extendScore(document,position.partId,position.staff,start.add(exactBeats ?? durationBeats(edit.duration))));
      index = indexMusicXml(document); notes = [...index.notes.values()];
      const location=measureTimeline(index).locate(position.partId,start);
      measure=location.kind==='measure'?location.measure:undefined;offset=location.kind==='measure'?location.offset:new Fraction(0);
    } else if (measure && offset.equals(measure.span)) {
      measure = index.measures.find(value => value.partId === position.partId && value.measureIndex === position.measureIndex + 1); offset = new Fraction(0);
    }
    if (!measure || offset.compare(0) < 0 || offset.compare(measure.span) >= 0) throw new ScoreError('invalid-edit', 'Choose a beat inside the measure.');
    const start = measure.start.add(offset), { tuplet, ratio, end } = entryRhythm(notes, position.partId, position.voice, start, edit.duration,position.staff,exactBeats);
    if (edit.content.kind === 'chord' && (!edit.content.notes.length || edit.content.notes.length > 128)) throw new ScoreError('invalid-edit', 'Choose one or more chord pitches.');
    const part = instrumentPartAt(index, { partId: position.partId, measureIndex: measure.measureIndex, offset: offset.toFraction() });
    const slot = edit.placement === 'overwrite' && !edit.insertion && part.pitchedInstruments?.length
      ? scoreInputSlot(index.view.notes, position, start, false) : [];
    const first = slot[0], origin = first && instrumentAssignment(index.notes.get(first.id)!);
    if (first && origin && slot.every(note => {
      const assignment = instrumentAssignment(index.notes.get(note.id)!);
      return assignment && sameInstrumentDestination(assignment, origin) && assignment.native === origin.native;
    })) overwrittenInstrument = { noteId: first.id, instrumentId: origin.instrumentId };
    const content = edit.content.kind === 'rest' ? edit.content : {
      ...edit.content, notes: edit.content.notes.map(input => {
        if (input.kind === 'unpitched') return input;
        const instrumentId = requirePitchedInputInstrument(part, slot, input.instrumentId);
        return instrumentId === undefined ? input : { ...input, instrumentId };
      }),
    };
    changes.push({ originals: [], source: 'create', after: { start, end }, ...(!exactBeats ? {written:edit.duration} : {}), partId: position.partId, voice: position.voice, staff: position.staff, kind: content.kind === 'rest' ? 'rest' : content.notes[0]?.kind === 'unpitched' ? 'unpitched' : 'pitched', input: content, ratio, ...(tuplet ? { tuplet } : {}) });
  } else if (edit.type === 'set-duration' || edit.type === 'split-event') for (const id of edit.type === 'set-duration' ? edit.noteIds : [edit.noteId]) {
    const memberScope=edit.durationScopes?.get(id);
    if (selected.has(id) && !memberScope) continue;
    const source = lookup(id);
    if (source.view.grace) throw new ScoreError('unsupported-musicxml', 'Choose a note or rest with measured duration.');
    const peers = source.view.kind === 'rest' ? [source] : targetPeers?.(id)?.map(lookup) ?? tiedNotes(source, notes);
    const scope=memberScope ?? edit.layoutScope;
    if (scope) {
      assertLayoutEventMembers(scope,index,peers.map(note=>note.view.id));
      if (chordScopes) for (const peer of peers) {
        const scopes=chordScopes.get(peer.chordLeaderId) ?? new Set<EditScope>();
        scopes.add(scope); chordScopes.set(peer.chordLeaderId,scopes);
      }
    }
    if (selected.has(id)) continue;
    peers.sort((a, b) => new Fraction(a.view.at).compare(b.view.at)); peers.forEach(note => selected.add(note.view.id));
    if (source.view.kind === 'unpitched') assertCompleteSourceTies(peers);
    const root = peers[0]!, start = new Fraction(root.view.at), beforeEnd = endOf(peers.at(-1)!);
    const tuplet = rhythmAt( root.view.partId, root.view.voice, start,root.view.staff), ratio = ratioFor(tuplet);
    const end = edit.type === 'set-duration' ? start.add(durationBeats(edit.duration).mul(ratio)) : beforeEnd;
    const split = edit.type === 'split-event' ? start.add(rational(edit.offset)) : undefined;
    if (split && (split.compare(start) <= 0 || split.compare(end) >= 0)) throw new ScoreError('invalid-edit', 'Choose a split point strictly inside the sustained event.');
    changes.push({ originals: peers, source: 'retain', before: { start, end: beforeEnd }, after: { start, end }, ...(split ? { split } : {}), ...(edit.type === 'set-duration' ? { written: edit.duration } : {}), partId: root.view.partId, voice: root.view.voice, staff: root.view.staff, kind: root.view.kind, ratio, ...(tuplet ? { tuplet } : {}) });
  }
  const overwrite = edit.type === 'insert-event' && edit.placement === 'overwrite' ? changes[0] : undefined;
  const overwritten = new Set<string>();
  if (!changes.length) throw new ScoreError('invalid-edit', 'Choose notes before changing their duration.');
  if (edit.type === 'insert-event' || edit.type === 'create-tuplet') for (const change of changes) requireStaffAcrossSpan(index.measures, change);
  for (const change of changes) {
    if (!reshape && !change.transform && change.tuplet && change.after.end.compare(change.tuplet.end) > 0) throw new ScoreError('unsupported-musicxml', 'Keep this duration inside its existing tuplet group.');
    const last = index.measures.filter(measure => measure.partId === change.partId).at(-1)!;
    if (change.after.end.compare(last.start.add(last.span)) > 0) {
      const clock=measureTimeline(index),end=clock.start(last).add(last.span).add(change.after.end.sub(last.start.add(last.span)));
      sourceSegments.push(...extendScore(document,change.partId,change.staff,end));
      index = indexMusicXml(document); notes = [...index.notes.values()];
    }
    for (const other of notes) if (!change.transform && !(reshape && selected.has(other.view.id)) && other.view.partId === change.partId && other.view.voice === change.voice && other.view.staff === change.staff &&
      (child(other.element,'time-modification') || edit.type==='create-tuplet' && childElements(other.element,'notations').some(annotations=>child(annotations,'tuplet'))) && overlaps(change.after.start, change.after.end, new Fraction(other.view.at), endOf(other))) {
      const group = rhythmAt( other.view.partId, other.view.voice, new Fraction(other.view.at),other.view.staff);
      if (edit.type==='create-tuplet') {
        if(creationParent?.group && group?.group?.view.id===creationParent.group.view.id)continue;
        throw new ScoreError('invalid-edit','Keep the new tuplet within its parent bracket.');
      }
      if(group?.group && reshape?.ancestors.has(group.group.view.id))continue;
      if (!change.tuplet || !group || !group.start.equals(change.tuplet.start) || !group.end.equals(change.tuplet.end)) throw new ScoreError('unsupported-musicxml', 'Keep this input inside one existing tuplet group.');
    }
  }
  if (onRetained && sourceSegments.length) onRetained(measureMemberChanges(sourceSegments,index));
  const retained: RetainedNotes | undefined = onRetained && new Map();
  const unscaled = new Fraction(1);
  if (overwrite) {
    const attacks = new Set(notes.filter(({view}) => !view.grace && view.partId === overwrite.partId &&
      view.voice === overwrite.voice && view.staff === overwrite.staff &&
      overwrite.after.start.compare(view.at) <= 0 && overwrite.after.end.compare(view.at) > 0).map(note => note.view.id));
    if (removeOverwrittenGraces(index,attacks)) {
      index = indexMusicXml(document);
      notes = [...index.notes.values()];
    }
  }
  const originalIntervals = [...changes.filter(change => change.source === 'retain').flatMap(change => change.originals),
    ...(reshape?.retired ?? [])].map(note => ({
      partId: note.view.partId, voice: note.view.voice, staff: note.view.staff, start: new Fraction(note.view.at), end: endOf(note),
    }));
  const clearEnvelope: OverwriteInterval[] = [];
  if (externalSource?.clearEnvelope) {
    const clock = measureTimeline(index), { start, end, lanes } = externalSource.clearEnvelope;
    const uniqueLanes = new Map(lanes.map(lane => [JSON.stringify([lane.partId, lane.staff, lane.voice]), lane]));
    for (const lane of uniqueLanes.values()) {
      const left = clock.locate(lane.partId, start), right = clock.locate(lane.partId, end, 'end');
      if (left.kind !== 'measure' || right.kind !== 'measure') transformError('Choose a clipboard interval inside the score.');
      clearEnvelope.push({ ...lane, start: left.measure.start.add(left.offset), end: right.measure.start.add(right.offset) });
    }
  }
  let destinationTuplet = (edit.type === 'transform-events' || passage) && !externalSource ? memberTuplets(notes, undefined, 'outer') : undefined;
  const extents = [...clearEnvelope, ...originalIntervals, ...changes.map(change => ({ partId: change.partId, ...change.after }))];
  const affectedMeasures = index.measures.filter(measure => extents.some(span => span.partId === measure.partId && overlaps(span.start, span.end, measure.start, measure.start.add(measure.span))));
  const playbackReferences = captureNotePlaybackReferences(document.documentElement!, affectedMeasures.map(measure => measure.element));
  const required = changes.flatMap(change => [change.after.start, change.after.end, ...(change.before ? [change.before.start, change.before.end] : []), change.split ?? change.after.start, ...(change.retime ? change.originals.map(n=>change.retime!(new Fraction(n.view.at))) : [])]);
  for (const span of clearEnvelope) required.push(span.start, span.end);
  for (const change of changes) if (change.transform && !change.retime) for (const note of change.originals)
    required.push(new Fraction(note.view.at).sub(change.before!.start).add(change.after.start));
  const figureDurations = new Map<Element, Fraction>();
  if (passage || reshape || edit.type === 'transform-events' && edit.mode === 'copy') {
    const retiming = new Map(changes.flatMap(change => change.originals.map(note => [note.view.id, change.retime] as const)));
    for (const { view, element } of (externalSource?.index ?? index).annotations.annotations) {
      if (view.kind !== 'figured-bass' || !selected.has(view.noteId) || !view.duration) continue;
      const retime = retiming.get(view.noteId), at = new Fraction(view.at);
      const length = retime ? retime(at.add(view.duration)).sub(retime(at)) : new Fraction(view.duration);
      if (retime) figureDurations.set(child(element, 'duration')!, length);
      required.push(length);
    }
  }
  const common = affectedMeasures.reduce((divisions, measure) => {
    const value = divisions.lcm(measureDivisions(measure, required));
    if (value.n.toString().length > 128) throw new ScoreError('invalid-edit', 'The edit exceeds the exact rhythm arithmetic budget.');
    return value;
  }, new Fraction(1));
  for (const measure of affectedMeasures) normalizeMeasureDivisions(measure, common);
  for (const [field, length] of figureDurations) replaceText(field, decimalText(length.mul(common)));
  for (const measure of affectedMeasures) {
    const next = index.measures.find(value => value.partId === measure.partId && value.measureIndex === measure.measureIndex + 1);
    if (next && !affectedMeasures.includes(next)) restoreInheritedDivisions(next);
  }
  index = indexMusicXml(document);
  const reverseGroups = retrograde ? markedTuplets(notes) : undefined;
  const originalBeams = beamGroups(externalSource ? [...externalSource.index.notes.values()] : notes);
  const fixedBeams = retrograde ? fixedPassageBeams(originalBeams, selected) : undefined;
  const destinationBeams = externalSource ? beamGroups(notes) : originalBeams;
  const checkPassagePlayback = passage ? captureRhythmPlayback(index,changes,recordedPlayback,playbackGroups,defaults,currentPerformance) : undefined;
  const checkPassageMarks = passage ? captureOverwriteMarks(index) : undefined;
  const referencedRestData = retrograde ? new Set<Element>() : undefined;
  const checkPassageReferences = passage ? preserveOverwriteReferences(document, referencedRestData) : undefined;
  const figures = new Map(affectedMeasures.flatMap(measure => [...figuredBassGroups(measure.element)]));
  const tiedFigures = tiedFigureOwners(figures, notes);
  const transformXml = edit.type === 'transform-events' ? prepareTransformXml(externalSource?.document ?? document, externalSource?.index ?? index, selected, edit.mode, document) : undefined;
  if (edit.type === 'transform-events' && edit.mode === 'copy') {
    for (const [note, columns] of transformXml!.figuredBassCopies) {
      for (const { element, divisions } of columns) rescaleTimedElement(element, divisions, common);
      figures.set(note, columns.map(c => c.element));
    }
    const chordIds = new Map<string, string>();
    for (const change of changes) change.originals = change.originals.map(note => {
      const element = transformXml!.noteCopies.get(note.view.id)!;
      const chordLeaderId = chordIds.get(note.chordLeaderId) ?? element.getAttribute('id')!;
      chordIds.set(note.chordLeaderId, chordLeaderId);
      return { ...note, element, chordLeaderId };
    });
    if (transformXml!.figuredBassCopies.size) {
      const copied = tiedFigureOwners(figures, changes.flatMap(change => change.originals));
      for (const [segment, owner] of copied) tiedFigures.set(segment, owner);
    }
  }
  const discarded = new Map<Element, Element | undefined>(reshape?.retired.map(note => [note.element, undefined]));
  const tupletMarks = [...(externalSource ? [...externalSource.index.notes.values()].map(note => ({ note, source: true })) : []), ...notes.map(note => ({ note, source: !externalSource }))].flatMap(({ note, source }) => childElements(note.element, 'notations').flatMap(container => childElements(container, 'tuplet').map(mark => ({ note, source, mark, at: mark.getAttribute('type') === 'stop' ? endOf(note) : new Fraction(note.view.at) }))));
  const removed = new Set(reshape?.retired.map(note=>note.view.id)), plans: PlannedNote[] = [], effects: SustainEffect[] = [], selection: string[] = [];
  const durationSelections = new Map<Change, string[]>();
  const touched = new Set<IndexedScoreMeasure>(reshape?.retired.map(note=>index.measures.find(measure=>measure.partId===note.view.partId&&measure.measureIndex===note.view.measureIndex)!));
  const generatedTies: [Element, Element][] = [];
  let segmentWork = 0;
  const makePlans = (change: Change, start: Fraction, end: Fraction, originals: IndexedScoreNote[], template: Element, group: string, explicit = change.written): PlannedNote[] => {
    const output: PlannedNote[] = [], preserved = new Set<string>();
    const relocated = (note: IndexedScoreNote) => {
      const old = new Fraction(note.view.at);
      if (change.retime) return change.retime(old);
      return change.transform ? old.sub(change.before!.start).add(change.after.start) : old;
    };
    const initialMeasure = index.measures.find(measure => measure.partId === change.partId && change.after.start.compare(measure.start) >= 0 && change.after.start.compare(measure.start.add(measure.span)) < 0)!;
    const initialContext = contextAt(initialMeasure, change.after.start.sub(initialMeasure.start), change.staff);
    const pitchElement = child(template, 'pitch'), writtenPitch = pitchElement && readPitch(pitchElement);
    const sourceNote = change.originals[0], sourceContext = sourceNote ?? initialContext;
    const soundingPitch = writtenPitch && (sourceNote?.view.midiPitch ?? pitchToMidi(writtenPitch, initialContext.transpose));
    const technical = childElements(template, 'notations').flatMap(node => childElements(node, 'technical'));
    const stringText = technical.flatMap(node => childElements(node, 'string'))[0]?.textContent;
    const tabString = stringText ? Number(stringText) : undefined;
    for (const measure of index.measures.filter(value => value.partId === change.partId && overlaps(start, end, value.start, value.start.add(value.span)))) {
      touched.add(measure);
      const from = max(start, measure.start), to = min(end, measure.start.add(measure.span));
      const offsets = edit.type === 'set-duration' ? durationContextOffsets(measure, change.staff, originals) : measure.contexts.map(context => context.at);
      const boundaries = [from, to, ...originals.map(relocated).filter(at => at.compare(from) > 0 && at.compare(to) < 0),
        ...offsets.map(at => measure.start.add(at)).filter(at => at.compare(from) > 0 && at.compare(to) < 0),
        ...(change.split && change.split.compare(from) > 0 && change.split.compare(to) < 0 ? [change.split] : [])].sort((a, b) => a.compare(b)).filter((value, i, values) => i === 0 || !value.equals(values[i - 1]!));
      for (let i = 0; i + 1 < boundaries.length; i++) {
        const left = boundaries[i]!, right = boundaries[i + 1]!;
        const source = transformedSource(change, left), sourceTuplet = source && child(source.element, 'time-modification');
        const originalSegment=reshape && change.retime && originals.findLast(note=>relocated(note).compare(left)<=0);
        const contextRhythm=originalSegment ? reshape!.segmentRhythms.get(originalSegment.view.id)! : change;
        const ratio = change.transform ? timeModificationRatio(sourceTuplet) : contextRhythm.ratio;
        const writtenBeats = right.sub(left).div(ratio);
        // Recut silence can have an exact duration between standard values after a nested layer changes.
        const gapRest = passage && change.kind === 'rest' && change.source === 'create';
        const durationOnly = (reshape && change.kind === 'rest' || gapRest) && !onWrittenGrid(writtenBeats);
        const from = left.sub(measure.start), to = right.sub(measure.start);
        const meter = (reshape || gapRest) && !onWrittenGrid(from) ? null : measure.meterGroups;
        const originalType = retrograde && source ? child(source.element, 'type')?.textContent as WrittenDuration['value'] | undefined : undefined;
        const originalDuration = source && originalType && NOTE_VALUES.includes(originalType)
          ? {value: originalType, dots: childElements(source.element, 'dot').length} : undefined;
        const preferred = explicit && left.equals(start) && right.equals(end) ? explicit : originalDuration;
        const spelling = durationOnly ? [{ at: from, beats: right.sub(left) }]
          : preferred && preferred.dots <= 3 && durationBeats(preferred).equals(writtenBeats)
            ? [{ at: from, beats: right.sub(left), ...preferred }]
            : spellDuration(from, to, meter, ratio);
        for (const value of spelling) {
          if (++segmentWork > 4096) throw new ScoreError('invalid-edit', 'The edit creates too many written rhythm segments.');
          const at = measure.start.add(value.at), existing = originals.find(note => relocated(note).equals(at) && !preserved.has(note.view.id));
          const original = transformedSource(change, at);
          const authored = original ?? existing ?? originals.findLast(note => relocated(note).compare(at) <= 0) ?? change.originals[0];
          const element = existing?.element ?? createContinuation(original?.element ?? template, newId, authored?.element);
          const staff = original ? change.transform!.lanes.get(original.view.id)!.staff : existing?.view.staff ?? change.staff;
          requireStaffAcrossSpan([measure], { partId: measure.partId, staff, after: { start: at, end: at.add(value.beats) } });
          if (existing) preserved.add(existing.view.id);
          if (!output.length && originals.length && !existing) throw new ScoreError('invalid-edit', 'The root segment must retain its score identity.');
          remove(element, 'chord');
          if (reshape && change.retime) {
            const time=child(element,'time-modification');
            if(time && contextRhythm.tuplet && !timeModificationRatio(time).equals(ratio)) {
              replaceText(child(time,'actual-notes')!,String(ratio.d));
              replaceText(child(time,'normal-notes')!,String(ratio.n));
            } else if(time && !contextRhythm.tuplet) {checkDiscardedContent(time);element.removeChild(time);}
          }
          if (change.transform) {
            if (sourceTuplet && !child(element, 'time-modification')) element.replaceChild(cloneStructure(sourceTuplet), appendOrderedNoteChild(element, 'time-modification'));
          } else if (contextRhythm.tuplet && !child(element, 'time-modification')) element.replaceChild(cloneStructure(contextRhythm.tuplet.template), appendOrderedNoteChild(element, 'time-modification'));
          if(!('value' in value))setSplitDuration(element,value.beats,common);
          const context = contextAt(measure, at.sub(measure.start), staff);
          if (passage && original) checkRhythmContext(original,context);
          else if (change.transform) writeTransformTarget(element, change, original!, context, index);
          if (!change.transform && soundingPitch !== undefined && writtenPitch) {
            const currentPitch = readPitch(child(element,'pitch')!);
            const target = resolveTransformPitch({ root: { pitch: writtenPitch, transpose: sourceContext.transpose,
              transposeDiatonic: sourceContext.transposeDiatonic }, originalPitch: currentPitch,
              originalTransposeDiatonic: (existing ?? sourceContext).transposeDiatonic, rootTarget: initialContext, target: context });
            setPitch(element,target.pitch);
            const string = edit.type === 'set-duration' && authored ? authored.view.tab?.string : tabString;
            const keepsFingering = edit.type === 'set-duration' && existing?.view.midiPitch === soundingPitch;
            if (string !== undefined && !keepsFingering) {
              const fret = fretForPitch(context.tuning?.[string - 1], soundingPitch);
              if (fret === undefined) throw new ScoreError('invalid-edit', 'The sustained pitch needs a playable string in every measure.');
              setTab(element, string, fret);
            }
          }
          if (retained && change.source === 'retain' && authored) {
            const start = relocated(authored);
            const scale = change.retime ? change.retime(endOf(authored)).sub(start).div(authored.view.duration) : unscaled;
            retainWrittenMember(retained,authored.view.id,{id:element.getAttribute('id')!,offset:at.sub(start),duration:value.beats},scale);
          }
          output.push({ element, measure, ...(authored?{writtenFrom:authored.element}:{}), at, duration: value.beats, ...('value' in value ? {written: { value: value.value, dots: value.dots }} : {}), group: existing?.chordLeaderId ?? (passage ? original?.chordLeaderId : undefined) ?? group, voice: change.voice, staff, ...(change.transform ? { transform: change } : {}), leader: existing ? !existing.view.chord : true, ...(existing && (!retrograde || at.equals(existing.view.at)) ? { anchor: existing.element } : {}) });
        }
      }
    }
    if (!output.length) return output;
    const survivingEnd = output.at(-1)!.element;
    for (const original of originals) if (!preserved.has(original.view.id)) {
      migrateEnd(original.element, survivingEnd, placeTuplet); discarded.set(original.element, survivingEnd); removed.add(original.view.id);
    }
    if (passage && change.transform) {
      const endings = new Map(output.map(plan => [plan.writtenFrom!,plan.element]));
      for (const member of originals) migrateRelease(member.element,endings.get(member.element)!);
    } else migrateEnd(originals.at(-1)?.element ?? template, survivingEnd, placeTuplet);
    const tieNumber = originals.flatMap(note => childElements(note.element, 'notations').flatMap(container => childElements(container, 'tied'))).find(mark => ['start', 'stop'].includes(mark.getAttribute('type') ?? ''))?.getAttribute('number');
    for (const [i, plan] of output.entries()) {
      if (!child(plan.element, 'pitch') && !child(plan.element, 'unpitched')) continue;
      if (i > 0) generatedTies.push([output[i - 1]!.element, plan.element]);
      const sound = childElements(plan.element, 'tie'), visual = visualTies(plan.element);
      const types: TieEdge[] = [];
      if (i > 0) types.push('stop');
      if (i + 1 < output.length) types.push('start');
      if (child(plan.element, 'cue')) for (const tie of sound) {
        if (!isPlainSoundTie(tie)) throw new ScoreError('invalid-edit', 'This sounding tie has independent playback conditions.');
        plan.element.removeChild(tie);
      }
      for (const node of [...sound, ...visual]) if (node.parentNode && ['start', 'stop'].includes(node.getAttribute('type') ?? '') && !types.some(type => type === node.getAttribute('type'))) node.parentNode.removeChild(node);
      for (const type of types) {
        if (!sound.some(node => node.parentNode && node.getAttribute('type') === type)) appendSoundTie(plan.element, type);
        if (!visual.some(node => node.parentNode && node.getAttribute('type') === type)) {
          const mark = appendVisualTie(plan.element, type);
          const neighbour = output[i + (type === 'start' ? 1 : -1)];
          const number = neighbour && childElements(neighbour.element, 'notations').flatMap(container => childElements(container, 'tied')).find(mark => mark.getAttribute('type') === (type === 'start' ? 'stop' : 'start'))?.getAttribute('number');
          if (number ?? tieNumber) mark.setAttribute('number', (number ?? tieNumber)!);
        }
      }
    }
    return output;
  };
  const overwrittenAttacks: Element[] = [];
  function clearTarget(clipped: ReturnType<typeof inspectOverwriteIntervals>) {
    const fragments = overwriteIntervals(index, clipped, targetPeers, (note, start, end, keepAttack) => {
      const { partId, staff, voice } = note.view;
      const tuplet = rhythmFor(note);
      const change: Change = { partId, staff, voice, source: 'retain', kind: note.view.kind, originals: [note],
        ratio: ratioFor(tuplet), ...(tuplet ? {tuplet} : {}), after: { start, end } };
      const template = keepAttack ? note.element : continuation(note.element);
      const result = makePlans(change, start, end, keepAttack ? [note] : [], template, note.chordLeaderId);
      for (const attr of ['time-only','dynamics','end-dynamics','pizzicato']) {
        const value = note.element.getAttribute(attr);
        if (value !== null) for (const plan of result) plan.element.setAttribute(attr,value);
      }
      return result;
    }, placeTuplet);
    plans.push(...fragments.plans);
    effects.push(...fragments.effects);
    overwrittenAttacks.push(...fragments.retired);
    for (const note of fragments.rewritten) {
      removed.add(note.view.id);
      overwritten.add(note.view.id);
      touched.add(index.measures.find(m => m.partId === note.view.partId && m.measureIndex === note.view.measureIndex)!);
    }
  }
  if (overwrite) clearTarget(inspectOverwriteIntervals(index, [{ ...overwrite, ...overwrite.after }]));
  const replacementCarriers: PlannedNote[] = [], splitRests: Element[] = [];
  // A sustain may change staff at any written segment. Coalesce only consecutive plans on the same lane.
  const destinations: (ScoreEventLane & { start: Fraction; end: Fraction; group: string; change: Change; ratio:Fraction })[] = [];
  for (const change of changes) {
    const members = change.input?.kind === 'chord' ? change.input.notes : [undefined];
    const group = change.originals[0]?.chordLeaderId ?? newId();
    const occupied = new Set<number>(), pitches = new Set<number>(), drums = new Set<string>();
    for (const [memberIndex,input] of members.entries()) {
      const measure = index.measures.find(value => value.partId === change.partId && change.after.start.compare(value.start) >= 0 && change.after.start.compare(value.start.add(value.span)) < 0)!;
      const template = change.originals[0]?.element ?? blankNote(document, change.voice, change.staff);
      if (input?.kind === 'unpitched') {
        const drum = requirePercussionInstrument(percussionAt(index,{partId:change.partId,measureIndex:measure.measureIndex,offset:change.after.start.sub(measure.start).toFraction()}),input);
        requireUniqueDrum(drums,drum.id);
        drums.add(drum.id);
        writePercussionInput(template,input);
      } else if (input) {
        const context = contextAt(measure, change.after.start.sub(measure.start), change.staff);
        const {sounding, pitch} = entryNotePitch(context,input);
        if (pitches.has(sounding)) throw new ScoreError('invalid-edit', 'Choose distinct sounding pitches for this chord.'); pitches.add(sounding);
        setPitch(template,pitch);
        writePitchedInputInstrument(template, input.instrumentId);
        if (input.string !== undefined || context.clef === 'TAB') {
          const positions = (context.tuning ?? []).flatMap((open, i) => {
            const fret = fretForPitch(open, sounding);
            return fret !== undefined && !occupied.has(i + 1) && !notes.some(note => !overwritten.has(note.view.id) && note.view.partId === change.partId && note.view.staff === change.staff && note.view.kind === 'pitched' && note.view.tab?.string === i + 1 && overlaps(change.after.start, change.after.end, new Fraction(note.view.at), endOf(note))) ? [{ string: i + 1, fret }] : [];
          });
          const position = input.string === undefined
            ? positions.sort((a, b) => a.fret - b.fret || a.string - b.string)[0]
            : positions.find(position => position.string === input.string);
          if (!position) throw new ScoreError('invalid-edit', 'Choose playable, distinct strings for this chord.');
          occupied.add(position.string); setTab(template, position.string, position.fret);
        }
      }
      const generated = makePlans(change, change.after.start, change.after.end, change.originals, template, group);
      // A newly input event uses its allocated root identity, while continuations allocate their own.
      if (!change.originals.length && generated.length) generated[0]!.element.setAttribute('id', template.getAttribute('id')!);
      if (retrograde && change.kind === 'rest' && generated.length > 1) splitRests.push(template);
      const ids = generated.map(plan => plan.element.getAttribute('id')!);
      plans.push(...generated); selection.push(...ids);
      if ((change === overwrite || externalSource && generated[0]?.leader) && memberIndex === 0) replacementCarriers.push(...generated);
      if (memberIndex === 0) for (const plan of generated) {
        const last = destinations.at(-1), end = plan.at.add(plan.duration);
        const segmentRatio=change.transform?timeModificationRatio(child(plan.element,'time-modification')):change.ratio;
        if (last?.change === change && last.ratio.equals(segmentRatio) && last.staff === plan.staff && last.group === plan.group && last.end.equals(plan.at)) {
          last.end = end;
        } else {
          destinations.push({ partId: plan.measure.partId, staff: plan.staff, voice: plan.voice, start: plan.at, end, group: plan.group, change, ratio:segmentRatio });
        }
      }
      if (edit.type === 'set-duration' || sharedSpans) durationSelections.set(change, ids);
      if (child(template,'pitch')) {
        const instrumentOrigin = overwrittenInstrument && input?.instrumentId === overwrittenInstrument.instrumentId
          ? overwrittenInstrument.noteId : undefined;
        effects.push({ segmentIds: ids, ...(passage || sharedSpans ? {preserveRoute:true as const} : {}),
          after: { start: change.after.start.toFraction(), end: change.after.end.toFraction() },
          ...(change.source === 'create' ? { source: { kind: 'create' as const, ...(instrumentOrigin ? { instrumentOrigin } : {}) } }
            : { source: { kind: externalSource ? 'paste' as const : change.source, segmentIds: change.originals.map(note => note.view.id) },
                before: { start: change.before!.start.toFraction(), end: change.before!.end.toFraction() } }),
        });
      }
    }
    if (change.source !== 'copy') for (const note of change.originals) { removed.add(note.view.id); touched.add(index.measures.find(measure => measure.partId === note.view.partId && measure.measureIndex === note.view.measureIndex)!); }
  }
  const written = plans.filter(plan => !!plan.transform);
  const clipped = externalSource ? inspectOverwriteIntervals(index, clearEnvelope.length ? clearEnvelope : destinations) : undefined;
  const retiredAttacks = new Set(clipped && [...clipped].filter(([note, kept]) => !kept[0]?.start.equals(note.view.at)).map(([note]) => note.view.id));
  let noteSpans: ReturnType<typeof captureNoteSpans> = [];
  if (clipped) {
    const tremolos = index.annotations.annotations.flatMap(({view}) => view.kind === 'paired-tremolo' &&
      view.endpoints.some(endpoint => clipped.has(index.notes.get(endpoint.noteId!)!)) ? [view] : []);
    retireOverwriteTremolos(document, tremolos);
    noteSpans = captureNoteSpans(document);
    if (removeOverwrittenGraces(index, retiredAttacks)) {
      for (const note of notes) if (note.view.grace && !note.element.parentNode) removed.add(note.view.id);
    }
    for (const span of clearEnvelope) for (const measure of index.measures)
      if (measure.partId === span.partId && overlaps(span.start, span.end, measure.start, measure.start.add(measure.span))) touched.add(measure);
  }
  if (externalSource) destinationTuplet = memberTuplets(notes, undefined, 'outer');
  if (clipped && destinationTuplet) retiredTuplets = retiredOverwriteTupletMembers(written, clipped, destinationTuplet);
  const tupletTransforms = destinationTuplet ? planTupletTransforms(changes, notes, written, destinationTuplet, retiredTuplets, reflectedSpan) : [];
  if (clipped) {
    const copiedSlots = new Map<string,string>();
    const slotKey = (plan: PlannedNote) => JSON.stringify([plan.group, plan.at.toFraction()]);
    for (const {existing, written} of tupletTransforms) {
      const members = existing?.members;
      if (!members) continue;
      const survivingChords = new Set(members.filter(n => !retiredAttacks.has(n.view.id)).map(n => n.chordLeaderId));
      for (const plan of written) {
        const original = members.find(n => n.view.staff === plan.staff && plan.at.equals(n.view.at));
        if (!original || !survivingChords.has(original.chordLeaderId)) continue;
        const key = slotKey(plan), previous = copiedSlots.get(key);
        if (previous && previous !== original.chordLeaderId) transformError('Keep the transformed tuplet inside one compatible destination group.');
        copiedSlots.set(key, original.chordLeaderId);
      }
    }
    for (const plan of written) plan.group = copiedSlots.get(slotKey(plan)) ?? plan.group;
  }
  if (clipped) clearTarget(clipped);
  const attackMarks = new Set([...index.annotations.annotations, ...index.annotations.endpoints].filter(entry =>
    entry.note && overwritten.has(entry.note.view.id) && (entry.view.kind === 'lyric' || entry.view.kind === 'note-mark' && entry.view.mark || entry.view.kind === 'endpoint' && entry.view.spanId)
  ).map(entry => entry.element));
  const effectiveTuplets = (partId: string, voice: string, at: Fraction, staff:number) => {
    if (reshape && partId===reshape.group.view.partId && voice===reshape.group.view.voice && reshape.staves.has(staff) && at.compare(reshape.start)>=0 &&
        (at.compare(reshape.end)<0 || at.compare(reshape.oldStop)<0)) return at.compare(reshape.end)<0 ? reshape.tuplet : reshape.parentRhythm;
    const moved = tupletTransforms.find(g => g.complete && g.partId === partId && g.voice === voice && g.source.start.compare(at) <= 0 && g.source.end.compare(at) > 0 && (!g.source.members || g.source.members.some(n=>n.view.staff===staff && at.compare(n.view.at)>=0 && at.compare(endOf(n))<0)) && (passage || edit.type === 'transform-events' && edit.mode === 'move'));
    const added = tupletTransforms.find(g => g.complete && g.targetPartId === partId && g.targetVoice === voice && g.target.start.compare(at) <= 0 && g.target.end.compare(at) > 0 && g.written.some(plan=>plan.staff===staff && at.compare(plan.at)>=0 && at.compare(plan.at.add(plan.duration))<0));
    if (added) return added.target;
    if (moved) return;
    return rhythmAt(partId, voice, at, staff);
  };
  const sameLane = (a: ScoreEventLane, b: ScoreEventLane) =>
    a.partId === b.partId && a.voice === b.voice && a.staff === b.staff;
  for (const [i, span] of destinations.entries()) {
    const { change } = span;
    const retainsChord = !change.transform || change.source === 'retain' && change.after.start.equals(change.before!.start) &&
      change.partId === change.originals[0]!.view.partId && change.voice === change.originals[0]!.view.voice;
    if (!overwrite && !externalSource) for (const other of notes) {
      if (!sameLane(span, other.view) || !overlaps(span.start, span.end, new Fraction(other.view.at), endOf(other))) continue;
      if (other.view.kind === 'rest' && !(change.source === 'copy' && !externalSource && selected.has(other.view.id))) continue;
      if (change.source !== 'copy' && selected.has(other.view.id)) continue;
      if (retainsChord && span.group === other.chordLeaderId) continue;
      throw new ScoreError('invalid-edit', 'The new duration overlaps another event in this voice.');
    }
    for (let j = 0; j < i; j++) {
      const other = destinations[j]!;
      if (change === other.change || !sameLane(span, other) || !overlaps(span.start, span.end, other.start, other.end)) continue;
      if (change.kind !== 'rest' && other.change.kind !== 'rest' && span.group === other.group) continue;
      throw new ScoreError('invalid-edit', 'The selected durations overlap in this voice.');
    }
  }
  const intervals = [...originalIntervals, ...destinations, ...clearEnvelope];
  // Consume only intersecting rests. Their unconsumed intervals keep independent selectable identities.
  for (const rest of notes.filter(note => note.view.kind === 'rest' && !overwritten.has(note.view.id) && (edit.type === 'transform-events' && edit.mode === 'copy' || !selected.has(note.view.id)))) {
    const cuts = destinations.filter(span=>sameLane(span,rest.view) && overlaps(span.start,span.end,new Fraction(rest.view.at),endOf(rest)));
    if (!cuts.length) continue;
    let intervals = [[new Fraction(rest.view.at), endOf(rest)]];
    for (const cut of cuts) intervals = intervals.flatMap(([start, end]) => !overlaps(start!, end!, cut.start, cut.end) ? [[start!, end!]] : [[start!, min(end!, cut.start)], [max(start!, cut.end), end!]].filter(([a, b]) => a!.compare(b!) < 0));
    const change: Change = { ...cuts[0]!.change, originals: [rest], source: 'retain', before: { start: new Fraction(rest.view.at), end: endOf(rest) }, after: { start: new Fraction(rest.view.at), end: endOf(rest) }, kind: 'rest', staff: rest.view.staff, voice: rest.view.voice, transform: undefined, written: undefined };
    delete change.retime;
    const restTuplet = rhythmAt(rest.view.partId,rest.view.voice,new Fraction(rest.view.at),rest.view.staff);
    change.ratio = ratioFor(restTuplet);
    if (restTuplet) change.tuplet = restTuplet; else delete change.tuplet;
    let originalAvailable = true;
    for (const [start, end] of intervals) {
      const original = originalAvailable && start!.equals(rest.view.at) ? [rest] : [];
      const generated = makePlans(change, start!, end!, original, rest.element, newId(), undefined); plans.push(...generated); originalAvailable = false;
    }
    if (!intervals.some(([start]) => start!.equals(rest.view.at))) discarded.set(rest.element, undefined);
    removed.add(rest.view.id); touched.add(index.measures.find(measure => measure.partId === rest.view.partId && measure.measureIndex === rest.view.measureIndex)!);
  }
  // A changed member shares the original chord's carrier; retain the other members and promote the longest.
  const groups = new Set(notes.filter(note => removed.has(note.view.id)).map(note => note.chordLeaderId));
  for (const note of notes) if (!removed.has(note.view.id) && groups.has(note.chordLeaderId)) {
    const measure = index.measures.find(measure => measure.partId === note.view.partId && measure.measureIndex === note.view.measureIndex)!;
    plans.push({ element: note.element, measure, at: new Fraction(note.view.at), duration: new Fraction(note.view.duration), group: note.chordLeaderId, voice: note.view.voice, staff: note.view.staff, leader: !note.view.chord, anchor: note.element }); removed.add(note.view.id); touched.add(measure);
  }
  if (reshape) {
    for(const entry of [...index.annotations.annotations].reverse()){
      const grace=entry.view;
      if(grace.kind!=='grace' || !grace.noteId || !reshape.selected.has(grace.noteId))continue;
      const principal=plans.find(plan=>plan.element.getAttribute('id')===grace.noteId);
      if(!principal)throw new ScoreError('invalid-edit','Keep a complete sustain when reducing the tuplet count.');
      const note=index.notes.get(grace.graceNoteId)!;
      plans.unshift({element:note.element,measure:principal.measure,at:principal.at,duration:new Fraction(0),
        voice:note.view.voice,staff:note.view.staff,group:note.chordLeaderId,leader:!note.view.chord,...(principal.anchor?{anchor:principal.anchor}:{})});
      removed.add(note.view.id);
      touched.add(index.measures.find(m=>m.partId===note.view.partId && m.measureIndex===note.view.measureIndex)!);
    }
  }
  const writtenByMember=new Map<Element,PlannedNote[]>();
  for(const plan of plans){
    const owner=plan.writtenFrom??plan.element;
    const written=writtenByMember.get(owner)??[];written.push(plan);writtenByMember.set(owner,written);
  }
  const targetBeams = projectBeams(destinationBeams, writtenByMember, { removed, replacements: replacementCarriers });
  const copiedBeams = edit.type === 'transform-events' && edit.mode === 'copy'
    ? projectBeams(originalBeams, writtenByMember, { copies: transformXml!.noteCopies }) : [];
  const checkBeamReferences = targetBeams.length ? preserveOverwriteReferences(document) : undefined;
  const beamRepairs = repairBeams(targetBeams, copiedBeams);
  const sharedRhythms=new Map<string,{start:Fraction;end:Fraction}[]>();
  const reserveGroup=(events:(ScoreEventLane & {at:Fraction;end:Fraction})[])=>{
    const lanes=new Map<string,typeof events>();
    for(const event of events){
      const key=JSON.stringify([event.partId,event.voice]),lane=lanes.get(key)??[];
      lane.push(event);lanes.set(key,lane);
    }
    for(const lane of lanes.values()){
      const staves=new Set(lane.map(e=>e.staff));
      if(staves.size<2)continue;
      for(const staff of staves){
        const key=JSON.stringify([lane[0]!.partId,lane[0]!.voice,staff]);
        const spans=sharedRhythms.get(key)??[];
        for(const e of lane)spans.push({start:e.at,end:e.end});
        sharedRhythms.set(key,spans);
      }
    }
  };
  const writtenRhythm=(changes:Change[])=>changes.flatMap(change=>change.originals.flatMap(n=>
    (writtenByMember.get(n.element)??[]).map(p=>({partId:p.measure.partId,voice:p.voice,staff:p.staff,at:p.at,end:p.at.add(p.duration)}))));
  if(reshape)reserveGroup(destinations.map(span=>({...span,at:span.start})));
  for (const group of tupletTransforms) {
    reserveGroup(group.written.map(p => ({partId:p.measure.partId,voice:p.voice,staff:p.staff,at:p.at,end:p.at.add(p.duration)})));
    if (clipped && group.existing?.members) reserveGroup(group.existing.members.map(n => ({
      partId:n.view.partId, voice:n.view.voice, staff:n.view.staff, at:new Fraction(n.view.at), end:endOf(n),
    })));
  }
  for(const group of beamRepairs)reserveGroup(group.members);
  for(const change of changes)if(change.originals.length>1 && !externalSource)reserveGroup(writtenRhythm([change]));
  // Materialize the edited voice's remaining silence, including gaps represented only by cursor movements.
  const passageClock=passageRange && measureTimeline(index);
  for (const measure of [...touched]) {
    const voiceChanges = new Map(intervals.filter(span => span.partId === measure.partId && overlaps(span.start, span.end, measure.start, measure.start.add(measure.span))).map(span => [JSON.stringify([span.voice,span.staff]), span]));
    for (const change of voiceChanges.values()) {
      const origin=passageClock?.start(measure);
      let gaps = origin && passageRange ? [[measure.start.add(max(origin,passageRange.start).sub(origin)),measure.start.add(min(origin.add(measure.span),passageRange.end).sub(origin))]] : [[measure.start, measure.start.add(measure.span)]];
      const occupants = [...notes.filter(note => !removed.has(note.view.id) && note.view.partId === change.partId && note.view.voice === change.voice && note.view.staff===change.staff).map(note => [new Fraction(note.view.at), endOf(note)]), ...plans.filter(plan => plan.measure.partId === change.partId && plan.voice === change.voice && plan.staff===change.staff).map(plan => [plan.at, plan.at.add(plan.duration)])];
      for(const span of sharedRhythms.get(JSON.stringify([change.partId,change.voice,change.staff]))??[])occupants.push([span.start,span.end]);
      for (const [left, right] of occupants) gaps = gaps.flatMap(([start, end]) => !overlaps(start!, end!, left!, right!) ? [[start!, end!]] : [[start!, min(end!, left!)], [max(start!, right!), end!]].filter(([a, b]) => a!.compare(b!) < 0));
      const availableGaps = gaps.flatMap(([start, end]) => {
        const boundaries = [start!, ...tupletTransforms.flatMap(g => [g.partId === change.partId && g.voice === change.voice ? [g.source.start, g.source.end] : [], g.targetPartId === change.partId && g.targetVoice === change.voice ? [g.target.start, g.target.end] : []].flat()).filter(at => at.compare(start!) > 0 && at.compare(end!) < 0), ...measure.contexts.map(context => measure.start.add(context.at)).filter(at => at.compare(start!) > 0 && at.compare(end!) < 0), end!]
          .sort((a, b) => a.compare(b)).filter((at, i, values) => i === 0 || !at.equals(values[i - 1]!));
        return boundaries.slice(0, -1).flatMap((at, i) => change.staff <= contextAt(measure, at.sub(measure.start), change.staff).staffCount ? [[at, boundaries[i + 1]!]] : []);
      });
      for (const [start, end] of availableGaps) {
        const tuplet = effectiveTuplets(change.partId, change.voice, start!,change.staff);
        const context: Change = { originals: [], source: 'create', kind: 'rest', after: { start: start!, end: end! }, partId: change.partId, voice: change.voice, staff: change.staff, ratio: ratioFor(tuplet), ...(tuplet ? { tuplet } : {}) };
        plans.push(...makePlans(context, start!, end!, [], blankNote(document, change.voice, change.staff), newId(), undefined));
      }
    }
  }
  if (!passage) assignTransformTabs(plans, notes, removed);
  const stringIntervals = plans.flatMap(plan => {
    if (!child(plan.element, 'pitch')) return [];
    const string = childElements(plan.element, 'notations').flatMap(node => childElements(node, 'technical')).flatMap(node => childElements(node, 'string'))[0]?.textContent;
    return string ? [{ partId: plan.measure.partId, staff: plan.staff, string: Number(string), start: plan.at, end: plan.at.add(plan.duration) }] : [];
  });
  const unchangedStrings = notes.filter(note => !removed.has(note.view.id) && note.declaredString !== undefined && note.view.kind === 'pitched').map(note => ({ partId: note.view.partId, staff: note.view.staff, string: note.declaredString!, start: new Fraction(note.view.at), end: endOf(note) }));
  for (let i = 0; i < stringIntervals.length; i++) {
    const current = stringIntervals[i]!;
    for (const other of [...unchangedStrings, ...stringIntervals.slice(i + 1)]) if (current.partId === other.partId && current.staff === other.staff && current.string === other.string && overlaps(current.start, current.end, other.start, other.end)) throw new ScoreError('invalid-edit', 'This string is already occupied during the edited event.');
  }
  const reflectedMarks = reverseGroups && reflectedSpan ? reflectedTupletMarks(reverseGroups, writtenByMember, reflectedSpan) : undefined;
  if (splitRests.some(rest => restNeedsSingleCarrier(rest, referencedRestData!, reflectedMarks)))
    transformError('Keep the marked rest on one written event when reversing the passage.');
  const paired = new Set<Element>(), adopted: Element[] = [], targetLayers = new Set<Element>();
  for (const { correspondence } of tupletTransforms) if (correspondence) {
    for (const { source, target } of correspondence.endpoints) {
      paired.add(source); paired.add(target);
      adopted.push(target);
      targetLayers.add(target.parentElement!);
    }
    writeCopiedTuplet(correspondence, transformXml!.elementCopies);
  }
  const fixedAddresses = adopted.length ? xmlAddressOwners(adopted) : undefined;
  const referencedMarks = new Set<string>();
  if (tupletTransforms.some(group=>group.complete && group.reuseTarget && !group.correspondence)) {
    const root = externalSource?.document ?? document;
    for (const element of Array.from(root.documentElement!.getElementsByTagName('*'))) for (const attribute of Array.from(element.attributes)) {
      const id = localReferenceId(attribute);
      if (id) referencedMarks.add(id);
    }
  }
  for (const { note, source, mark, at } of tupletMarks) {
    const reflected = reflectedMarks?.get(mark);
    if (reflected) { placeTuplet(mark, reflected); continue; }
    if (paired.has(mark)) continue;
    if (!source && retiredTuplets?.has(note.view.id)) {
      discardRetiredTuplet(mark);
      continue;
    }
    if (reshape && (mark===reshape.group.start || mark===reshape.group.stop)) continue;
    const group = source ? tupletTransforms.find(g => g.members.has(note.view.id)) : undefined;
    const isSelected = source && selected.has(note.view.id);
    if (group && isSelected) {
      const change = group.members.get(note.view.id)!;
      if (group.complete && group.reuseTarget) {
        const sourceBoundary = change.source === 'copy' ? transformXml!.elementCopies.get(mark)! : mark;
        const assignedId = assignedTupletStartId(mark);
        const reusableId = assignedId && !referencedMarks.has(assignedId);
        const plain = Array.from(sourceBoundary.attributes).every(a => !a.namespaceURI && (['type', 'number'].includes(a.name) || a.name==='id' && reusableId)) &&
          Array.from(sourceBoundary.childNodes).every(n => n.nodeType === 3 && !n.nodeValue?.trim());
        if (!plain) transformError('Both tuplets have boundary markings. Choose an empty destination or edit the complete tuplet.');
        sourceBoundary.parentNode?.removeChild(sourceBoundary); continue;
      }
      const boundary=change.source==='copy'?transformXml!.elementCopies.get(mark)!:mark;
      if(group.complete) {
        const member=change.originals.find(n=>n.view.id===note.view.id)!;
        const beat=change.retime ? change.retime(at) : at.sub(group.source.start).add(group.target.start);
        const dest=writtenByMember.get(member.element)?.find(p=>mark.getAttribute('type')==='stop'?p.at.add(p.duration).equals(beat):p.at.equals(beat));
        if(!dest)transformError('Choose a position that preserves the tuplet start and end.');
        placeTuplet(boundary, dest.element);
        continue;
      }
      if(change.source==='copy'){boundary.parentNode?.removeChild(boundary);continue;}
    }
    if (externalSource && source || !removed.has(note.view.id)) continue;
    const boundaryBeat=reshape?.descendants.has(mark)?reshape.map(at):at;
    const boundaryAt = (p:{at:Fraction;duration:Fraction}) => (mark.getAttribute('type')==='stop' ? p.at.add(p.duration) : p.at).equals(boundaryBeat);
    const ownsLane = (lane:ScoreEventLane)=>lane.partId===note.view.partId && lane.voice===note.view.voice && lane.staff===note.view.staff;
    const survivingChord = externalSource && plans.find(p => !p.transform && p.group === note.chordLeaderId &&
      p.at.equals(note.view.at) && boundaryAt(p));
    const target = survivingChord ?? writtenByMember.get(note.element)?.find(boundaryAt) ??
      plans.find(p=>ownsLane({partId:p.measure.partId,voice:p.voice,staff:p.staff}) && boundaryAt(p)) ??
      notes.filter(n=>!removed.has(n.view.id) && ownsLane(n.view)).map(n=>({element:n.element,at:new Fraction(n.view.at),duration:new Fraction(n.view.duration)})).find(boundaryAt);
    if (!target) throw new ScoreError('unsupported-musicxml', 'This edit requires a tuplet boundary at its original beat.');
    placeTuplet(mark, target.element);
  }
  let tupletSelection: string | undefined;
  if (reshape) {
    const { start,stop }=reshape.group;
    if(reshape.dissolving){checkDiscardedContent(start);checkDiscardedContent(stop!);}
    start.parentNode!.removeChild(start); stop!.parentNode!.removeChild(stop!);
    if (!reshape.dissolving) {
      const written = plans.filter(plan=>selection.includes(plan.element.getAttribute('id')!) && plan.leader &&
        plan.at.compare(reshape.start)>=0 && plan.at.add(plan.duration).compare(reshape.end)<=0).sort((a,b)=>a.at.compare(b.at));
      for (const [mark,plan] of [[start,written[0]!],[stop!,written.at(-1)!]] as const) {
        (child(plan.element,'notations')??appendOrderedNoteChild(plan.element,'notations')).appendChild(mark);
      }
      writeGroupCounts(start,reshape.actual,reshape.normal,reshape.group.view.unit!);
      tupletSelection=reshape.group.view.id;
    }
  }
  if (edit.type === 'create-tuplet') {
    const ids = new Set(selection);
    const slots = plans.filter(plan=>ids.has(plan.element.getAttribute('id')!));
    for (const [type,plan] of [['start',slots[0]!],['stop',slots.at(-1)!]] as const) {
      const mark = appendElement(child(plan.element,'notations') ?? appendOrderedNoteChild(plan.element,'notations'),'tuplet');
      mark.setAttribute('type',type); mark.setAttribute('number',String(bracketNumber));
      if (type==='start') {
        mark.setAttribute('id',`ls-tuplet-${randomUUID()}`);
        tupletSelection=mark.getAttribute('id')!;
        mark.setAttribute('bracket','yes');
        if(creationParent)writeGroupCounts(mark,edit.actual,edit.normal,edit.unit);
      }
    }
  }
  for (const attack of overwrittenAttacks) {
    discardOverwrittenAttack(attack, attackMarks);
    discarded.set(attack, undefined);
  }
  for (const layer of targetLayers) if (discarded.has(layer.parentElement!)) checkDiscardedTupletLayer(layer);
  for (const [element, survivingEnd] of discarded) {
    if (figures.has(element) && !overwrite && !externalSource)
      throw new ScoreError('unsupported-musicxml', 'An ending segment carries annotations that need an explicit destination before shortening.');
    checkRemovable(element, survivingEnd);
  }
  playbackReferences.protectDeletion([...discarded.keys()].flatMap(note => childElements(note, 'play')));
  if(edit.type === 'scale-rhythm') for (const plan of written) scaleTupletUnits(plan.element, edit.factor);
  const destinationScope=externalSource ? externalSource.destinationScope : edit.layoutScope;
  const checkCarrier=(destinationScope || chordScopes) && ((group:string,id:string)=>{
    if (!index.notes.has(id)) return;
    assertLayoutEventMembers(destinationScope,index,[id]);
    for (const scope of chordScopes?.get(group) ?? []) assertLayoutEventMembers(scope,index,[id]);
  });
  rewriteMeasures(touched, plans, removed, common, notes, checkCarrier, { figures, tiedFigures });
  playbackReferences.restore();
  if (externalSource) reconcileOverwriteSpans(document, noteSpans);
  transformXml?.finish(fixedAddresses);
  checkBeamReferences?.();
  const after = indexMusicXml(document);
  if (figures.size) {
    const changed = new Set(plans.map(plan => plan.element));
    for (const [member, owner] of tiedFigures) if (removed.has(member.getAttribute('id')!)) changed.add(owner);
    validateWrittenFigures(after, changed);
  }
  fixedBeams?.(after.notes, written);
  if (reverseGroups && reflectedMarks) retainReflectedTupletValues(reverseGroups, reflectedMarks, after.notes);
  checkPassageMarks?.(after);
  checkPassageReferences?.();
  if (retrograde) {
    const inferred = tupletTransforms.filter(group => !group.source.group);
    if (inferred.length) {
      const lookup = memberTuplets([...after.notes.values()], undefined, 'outer');
      for (const group of inferred) {
        const ids = new Set(group.written.map(p => p.element.getAttribute('id')!));
        const result = lookup(after.notes.get(ids.values().next().value!)!);
        if (result?.members?.length !== ids.size || !result.members.every(n => ids.has(n.view.id)))
          transformError('The sustained note and its tuplet need compatible reversed boundaries.');
      }
    }
  }
  const planned = new Set(generatedTies.map(([start]) => start));
  const structural = structuralDrumTies(after,sourceSegments,false).filter(([start]) => !planned.has(start));
  finishGeneratedTies(after,[...generatedTies,...structural],playbackGroups);
  if (retained?.size) onRetained!(retained);
  const byOriginalNote = new Map<string, ScoreEditFeedback>();
  for (const [change, ids] of durationSelections) {
    const feedback = { selection: ids, cursor: cursorAfter(change) };
    for (const original of change.originals) byOriginalNote.set(original.view.id, feedback);
  }
  if (edit.type === 'transform-events') {
    const anchorChange = changes.find(change => change.originals.some(note => note.view.id === edit.anchorNoteId))!;
    const anchorOriginal = anchorChange.originals.find(note => note.view.id === edit.anchorNoteId)!;
    const anchorId = anchorOriginal.element.getAttribute('id')!, anchor = after.notes.get(anchorId)!.view;
    const measure = after.measures.find(m => m.partId === anchor.partId && m.measureIndex === anchor.measureIndex)!;
    return { sourceSegments, removedNoteIds: [...removed].filter(id => !after.notes.has(id)), sustains: effects, ...(byOriginalNote.size ? {byOriginalNote} : {}), selection: [...new Set([anchorId, ...selection])], cursor: { partId: anchor.partId, measureIndex: anchor.measureIndex, offset: new Fraction(anchor.at).sub(measure.start).toFraction(), voice: anchor.voice, staff: anchor.staff } };
  }
  function cursorAfter(change: Change): ScorePosition {
    const measure = after.measures.find(measure => measure.partId === change.partId && change.after.end.compare(measure.start) >= 0 && change.after.end.compare(measure.start.add(measure.span)) < 0);
    return { partId: change.partId, measureIndex: measure?.measureIndex ?? after.view.parts.find(part => part.id === change.partId)!.measures.length,
      offset: measure ? change.after.end.sub(measure.start).toFraction() : '0', voice: change.voice, staff: change.staff };
  }
  const cursor = edit.type === 'create-tuplet' ? (() => {
    const first=after.notes.get(selection[0]!)!.view, measure=after.measures.find(item=>item.partId===first.partId&&item.measureIndex===first.measureIndex)!;
    return {partId:first.partId,measureIndex:first.measureIndex,offset:new Fraction(first.at).sub(measure.start).toFraction(),staff:first.staff,voice:first.voice};
  })() : cursorAfter(changes.at(-1)!);
  return { sourceSegments, removedNoteIds: [...removed].filter(id => !after.notes.has(id)), sustains: effects, selection:tupletSelection ? [] : selection,
    cursor, ...(checkPassagePlayback ? {verifyPlayback:()=>checkPassagePlayback(after,written)} : {}), ...(tupletSelection ? {tupletSelection} : {}), ...(byOriginalNote.size ? { byOriginalNote } : {}) };
}

/** Snapshot the sibling marks before any attack can leave its source measure. */
export function rewriteMeasures(touched: Iterable<IndexedScoreMeasure>, plans: PlannedNote[], removed: Set<string>, divisions: Fraction,
  originals: IndexedScoreNote[], checkCarrier?: (group: string, id: string) => void,
  captured?: { figures: Map<Element, Element[]>; tiedFigures: Map<Element, Element> }): void {
  const measures = [...touched];
  const figures = captured?.figures ?? new Map(measures.flatMap(measure => [...figuredBassGroups(measure.element)]));
  const columns = new Set<Node>([...figures.values()].flat());
  const references = columns.size && measures.length ? captureReferenceTargets(measures[0]!.element.ownerDocument!.documentElement!,
    {subtrees: measures.map(m => m.element)}) : undefined;
  if (figures.size) {
    const tied = captured?.tiedFigures ?? tiedFigureOwners(figures, originals);
    const pieces = new Map<Element, FigurePiece[]>();
    for (const plan of plans) {
      const source = plan.writtenFrom ?? plan.element, owner = tied.get(source) ?? source;
      if (!figures.has(owner)) continue;
      const group = pieces.get(owner) ?? [];
      group.push({ element: plan.element, at: plan.at, barEnd: plan.measure.start.add(plan.measure.span) });
      pieces.set(owner, group);
    }
    // A time edit can start midway through a sustain and leave the original figured head untouched.
    if (tied.size) for (const note of originals) {
      const written = pieces.get(note.element);
      if (!written || removed.has(note.view.id)) continue;
      const bar = measures.find(m => m.element === note.element.parentElement)!;
      written.push({element: note.element, at: new Fraction(note.view.at), barEnd: bar.start.add(bar.span)});
    }
    const retired: Element[] = [];
    for (const [note, group] of [...figures]) {
      const written = pieces.get(note);
      if (written?.some(p => p.element === note)) splitFiguredBass(figures, note, divisions, written);
      else if (removed.has(note.getAttribute('id')!)) retired.push(...group);
    }
    protectRetiredFigures(retired, references?.targets);
  }
  for (const measure of measures)
    rewriteMeasure(measure, plans.filter(plan => plan.measure === measure), removed, divisions, originals, figures, columns, checkCarrier);
  references?.restore();
}

function rewriteMeasure(measure: IndexedScoreMeasure, plans: PlannedNote[], removed: Set<string>, divisions: Fraction, originals: IndexedScoreNote[],
  figures: Map<Element, Element[]>, columns: ReadonlySet<Node>, checkCarrier?: (group: string, id: string) => void): void {
  const buckets = new Map<string, PlannedNote[]>();
  for (const plan of plans) { const key = `${plan.voice}:${plan.group}:${plan.at.toFraction()}`; const values = buckets.get(key) ?? []; values.push(plan); buckets.set(key, values); }
  const anchored = new Map<Node, PlannedNote[][]>(), trailing: PlannedNote[][] = [];
  for (const group of buckets.values()) {
    const ordered = [...group].sort((a, b) => b.duration.compare(a.duration) || Number(b.leader) - Number(a.leader));
    if (checkCarrier) for (const [i,plan] of ordered.entries()) {
      if (plan.leader !== (i===0)) checkCarrier(plan.group,plan.element.getAttribute('id')!);
    }
    const carrier = group.find(plan => plan.anchor && measure.entries.some(entry => entry.node === plan.anchor));
    const following = originals.filter(note => note.view.partId === measure.partId && note.view.measureIndex === measure.measureIndex && note.view.voice === group[0]!.voice && !note.view.chord && new Fraction(note.view.at).compare(group[0]!.at) >= 0).sort((a, b) => new Fraction(a.view.at).compare(b.view.at))[0]?.element;
    const anchor = carrier?.anchor ?? following;
    if (anchor) { const list = anchored.get(anchor) ?? []; list.push(ordered); anchored.set(anchor, list); } else trailing.push(ordered);
    const figured = group.filter(plan => figures.has(plan.element));
    if (figured.length > 1) throw new ScoreError('invalid-edit', 'Keep independent figured bass lines in separate voices.');
    if (figured.length) figures.set(ordered[0]!.element, figures.get(figured[0]!.element)!);
    const priorLeader = group.find(plan => plan.leader);
    if (priorLeader && priorLeader !== ordered[0]) transferRhythmMarks(priorLeader.element, ordered[0]!.element, 'retained');
  }
  const retained = [...measure.entries];
  // The leading divisions declaration may have been added during normalization.
  const addedAttributes = childElements(measure.element).filter(node => !retained.some(entry => entry.node === node));
  while (measure.element.firstChild) measure.element.removeChild(measure.element.firstChild);
  for (const node of addedAttributes) measure.element.appendChild(node);
  let cursor = new Fraction(0);
  const emit = (group: PlannedNote[]) => {
    const at = group[0]!.at.sub(measure.start); movement(measure.element, null, cursor, at, divisions);
    for (const column of figures.get(group[0]!.element) ?? []) measure.element.appendChild(column);
    for (const [i, plan] of group.entries()) {
      replaceText(child(plan.element, 'voice') ?? appendOrderedNoteChild(plan.element, 'voice'),plan.voice);
      replaceText(child(plan.element, 'staff') ?? appendOrderedNoteChild(plan.element, 'staff'),String(plan.staff));
      remove(plan.element, 'chord'); if (i) appendOrderedNoteChild(plan.element, 'chord'); if (!child(plan.element, 'grace')) updateWritten(plan, divisions); measure.element.appendChild(plan.element);
    }
    cursor = at.add(group[0]!.duration);
  };
  let appended = false;
  for (const entry of retained) {
    // An unassigned trailing column must stay beyond the last written attack.
    if (!appended && entry.node.nodeType === 1 && entry.node.namespaceURI === measure.element.namespaceURI &&
      (entry.node.localName === 'barline' && (entry.node as Element).getAttribute('location') !== 'left' ||
       entry.node.localName === 'figured-bass' && !columns.has(entry.node))) {
      trailing.sort((a, b) => a[0]!.at.compare(b[0]!.at)).forEach(emit); appended = true;
    }
    for (const group of (anchored.get(entry.node) ?? []).sort((a, b) => a[0]!.at.compare(b[0]!.at))) emit(group);
    if (columns.has(entry.node) || entry.node.nodeType === 1 && (entry.node as Element).localName === 'note' && removed.has((entry.node as Element).getAttribute('id')!)) continue;
    movement(measure.element, null, cursor, entry.before, divisions);
    for (const column of figures.get(entry.node as Element) ?? []) measure.element.appendChild(column);
    measure.element.appendChild(entry.node); cursor = entry.after;
  }
  if (!appended) trailing.sort((a, b) => a[0]!.at.compare(b[0]!.at)).forEach(emit);
  const right = childElements(measure.element, 'barline').find(node => (node.getAttribute('location') ?? 'right') === 'right');
  movement(measure.element, right ?? null, cursor, measure.span, divisions);
}

export function extendScore(document:Document,partId:string,staff:number,end:Fraction,freeMeterSpan?:Fraction):MeasureSegment[] {
  let index=indexMusicXml(document),clock=measureTimeline(index);
  const segments=materializePartTime(newId,document,partId,end,true);
  if(end.compare(clock.scoreEnd)<=0)return segments;
  index=indexMusicXml(document);clock=measureTimeline(index);
  const measures=index.measures.filter(value=>value.partId===partId), setup=measureDeclarations(measures,measures.length);
  const span=completeMeterDuration(setup.clockTime)??freeMeterSpan;
  if(!span||span.compare(0)<=0)throw new ScoreError('unsupported-musicxml','Extending free meter requires an explicit measure duration.');
  const count=end.sub(clock.scoreEnd).div(span).ceil().valueOf();
  if(!Number.isSafeInteger(count)||count>4096)throw new ScoreError('invalid-edit','The edit creates too many measures.');
  segments.push(...insertScoreMeasures(document,{type:'insert-measures',partId,staff,count},new Map(),span).sourceSegments);
  return segments;
}
