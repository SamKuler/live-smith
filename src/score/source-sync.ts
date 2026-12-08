import type { EditScope } from './layout-edit-scope.js';
import type { LayoutTimeChange } from './layout-time.js';
import { soundTieSourceReader } from './playback-bindings.js';
import { noteVelocityTargets } from './note-velocity.js';
import type { PlaybackRoute } from './mixed-part-route.js';
import { serializeMusicXml } from './xml.js';
import { projectedMeterMaps } from './meter-projection.js';
import { mapScoreTime, mappedBeat, type TimeChange } from './time-map.js';
import Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { captureStructuralDrumTies, finishGeneratedTies } from './tie-playback-routes.js';
import { applyScoreEdit } from './operations.js';
import type { RetainedNotesObserver } from './retained-note-segments.js';
import { applyRhythmEdit, isRhythmEdit, type RhythmEffect } from './rhythm-edit.js';
import { assertUnambiguousTie, indexScoreTies, scoreSustainKeys } from './ties.js';
import { sourceSpans, type SourceSpan } from './source-spans.js';
import { ScoreError, type ScoreSourceEdit, type ScoreIntervalEdit, type ScoreNote, type ScoreDocument, type ScorePitchView, type ScorePerformanceGroup } from './types.js';
import { insertScoreMeasures, type InsertMeasures, type InsertMeasuresEffect } from './insert-measures.js';
import { measureTimeline } from './measure-timeline.js';

/** A captured event retains its exact endpoints before written playback overrides are applied. */
export interface RecordedPlayback {
  groupId:string;
  sourceId?: string;
  note: { start: Fraction; end: Fraction; velocity(): number; muted?: boolean; route?: PlaybackRoute };
}

export interface ArticulationEndpoints {
  startResidual: Fraction;
  endResidual: Fraction;
  releaseVelocity: number | undefined;
  encoding?: 'note-on-zero' | 'note-off';
  port?: number;
}
interface ArticulationOperations<T> {
  playback(source:T): RecordedPlayback;
  endpoints(source: T): ArticulationEndpoints;
  rearticulate(source: T, span: SourceSpan, endpoints: ArticulationEndpoints): void;
}
export interface SourceOperations<Source> extends ArticulationOperations<Source> {
  create(note: ScoreNote, inherit?: Source): Source;
  setTarget(source: Source, target: { partId: string; pitch: number }): void;
  reshape(source: Source, before: SourceSpan | undefined, after: SourceSpan): void;
  remove(source: Source): void;
  rebase(source: Source, before: SourceSpan, after: SourceSpan): void;
  shiftEndpoints(source: Source, delta: SourceSpan, before: SourceSpan, after: SourceSpan, controlsMove?:boolean): void;
}
type PerformanceTimeChange = {boundaryBeat:string;durationBeats:string;endBeat?:string};
export interface RecordingRouteImpact {
  beforeParts: Set<string>;
  afterParts: Set<string>;
  sources: Set<string>;
  writtenNoteIds?: Set<string>;
}

interface SourceHandle { groupId: string; value: unknown }
interface FinishedSource { group: ScorePerformanceGroup; bindings: ScoreDocument['bindings'] }
interface SourceBackend extends ArticulationOperations<SourceHandle> {
  groupId: string;
  bindings: Map<string, SourceHandle>;
  create(note: ScoreNote, inherit?: SourceHandle): SourceHandle;
  setTarget(source: SourceHandle, target: { partId: string; pitch: number }): void;
  reshape(source: SourceHandle, before: SourceSpan | undefined, after: SourceSpan): void;
  remove(source: SourceHandle): void;
  rebase(source: SourceHandle, before: SourceSpan, after: SourceSpan): void;
  shiftEndpoints(source: SourceHandle, delta: SourceSpan, before: SourceSpan, after: SourceSpan, controlsMove?:boolean): void;
  insertTime(effect: PerformanceTimeChange): void;
  finish(bindings: Map<string, SourceHandle>): FinishedSource;
}
export function sourceBackend<Source>(groupId: string, initial: Map<string, Source>, operations: SourceOperations<Source>,
  finish: (bindings: Map<string, Source>) => FinishedSource, insertTime: (effect: PerformanceTimeChange) => void = () => {}): SourceBackend {
  const handles = new Map<Source, SourceHandle>();
  const handle = (source: Source): SourceHandle => {
    let value = handles.get(source); if (!value) { value = { groupId, value: source }; handles.set(source, value); } return value;
  };
  return {
    groupId, bindings: new Map([...initial].map(([id, source]) => [id, handle(source)])),
    playback: source => operations.playback(source.value as Source),
    endpoints: source => operations.endpoints(source.value as Source),
    rearticulate: (source,span,endpoints) => operations.rearticulate(source.value as Source,span,endpoints),
    create: (note, inherit) => handle(operations.create(note, inherit?.value as Source | undefined)),
    setTarget: (source, target) => operations.setTarget(source.value as Source, target),
    reshape: (source, before, after) => operations.reshape(source.value as Source, before, after),
    remove: source => operations.remove(source.value as Source),
    rebase: (source, before, after) => operations.rebase(source.value as Source, before, after),
    shiftEndpoints: (source, delta, before, after, controlsMove) => operations.shiftEndpoints(source.value as Source, delta, before, after, controlsMove),
    insertTime,
    finish: bindings => finish(new Map([...bindings].filter(([, source]) => source.groupId === groupId).map(([id, source]) => [id, source.value as Source]))),
  };
}

/** Apply each notation edit once and distribute its effects to the owning sources. */
export function createSourceScoreTransaction(backends: SourceBackend[], defaults: ReadonlyMap<string, string>, meterProjections?:ScoreDocument['meterProjections'],pitchView?:ScorePitchView, groups:readonly ScorePerformanceGroup[] = [], review?:import('./review-comments.js').NativeReviewChange,layoutTime?:LayoutTimeChange) {
  const byGroup = new Map(backends.map(backend => [backend.groupId, backend]));
  const bindings = new Map(backends.flatMap(backend => [...backend.bindings]));
  const active = new Set(bindings.values());
  const tieSource = soundTieSourceReader(bindings, groups);
  // Keep logical peers stable across a batch of property edits, even at a temporary unison.
  let sustainIdentity: { groups: Map<string, readonly string[]>; ambiguous: ReadonlySet<string> } | undefined;
  const peersFor = (id: string): string[] | undefined => {
    const selected = bindings.get(id);
    return selected ? [...bindings].filter(([, source]) => source === selected).map(([noteId]) => noteId) : undefined;
  };
  const create = (note: ScoreNote, inherited?: SourceHandle): SourceHandle | undefined => {
    const groupId = inherited?.groupId ?? defaults.get(note.partId), backend = groupId ? byGroup.get(groupId) : undefined;
    if (!backend) return undefined;
    const source = backend.create(note, inherited); active.add(source); return source;
  };
  function reconcile(document: Document) {
    const after = indexMusicXml(document);
    for (const [id] of bindings) if (after.notes.get(id)?.view.kind !== 'pitched') bindings.delete(id);
    return after;
  }
  function sharedSpan(index:ReturnType<typeof indexMusicXml>,ids:readonly string[],clock:ReturnType<typeof measureTimeline>):SourceSpan {
    const notes=ids.map(id=>index.notes.get(id)!).sort((a,b)=>new Fraction(a.view.at).compare(b.view.at));
    const first=notes[0]!,last=notes.at(-1)!;
    const start=clock.at(clock.measureMap.get(JSON.stringify([first.view.partId,first.view.measureIndex]))!,new Fraction(first.view.at));
    const end=clock.at(clock.measureMap.get(JSON.stringify([last.view.partId,last.view.measureIndex]))!,new Fraction(last.view.at)).add(last.view.duration);
    return {start:start.toFraction(),end:end.toFraction()};
  }
  function createFromNotation(index:ReturnType<typeof indexMusicXml>,ids:readonly string[],inherited?:SourceHandle) {
    const first=index.notes.get(ids[0]!)!.view;
    if (first.kind !== 'pitched') return;
    const local=sourceSpans(ids.map(noteId=>({noteId,sourceId:'new'})),index).get('new')!;
    if(inherited)return create({...first,at:local.start,duration:new Fraction(local.end).sub(local.start).toFraction()},inherited);
    if(!defaults.has(first.partId))return undefined;
    const shared=sharedSpan(index,ids,measureTimeline(index));
    const created=create({...first,at:shared.start,duration:new Fraction(shared.end).sub(shared.start).toFraction()});
    if(created)byGroup.get(created.groupId)!.rebase(created,shared,local);
    return created;
  }
  function prune() {
    const surviving = new Set(bindings.values());
    for (const source of active) if (!surviving.has(source)) { byGroup.get(source.groupId)!.remove(source); active.delete(source); }
  }
  function rhythm(document: Document, mutate: (targetPeers: (id: string) => readonly string[] | undefined) => RhythmEffect): RhythmEffect {
    sustainIdentity = undefined;
    const index = indexMusicXml(document);
    const ties = indexScoreTies([...index.notes.values()].filter(note => !bindings.has(note.view.id)));
    const allPeers = (id: string) => {
      const sourcePeers = peersFor(id); if (sourcePeers) return sourcePeers;
      assertUnambiguousTie(ties, id); return ties.groups.get(id)?.map(note => note.view.id);
    };
    const beforeClock=measureTimeline(index);
    const beforeBindings=new Map([...active].map(source=>[source,[...bindings].filter(([,value])=>value===source).map(([id])=>id)]));
    const beforeSpans=new Map([...beforeBindings].map(([source,ids])=>[source,{local:sourceSpans(ids.map(noteId=>({noteId,sourceId:'source'})),index).get('source')!,shared:sharedSpan(index,ids,beforeClock)}]));
    const effect = mutate(allPeers), after = indexMusicXml(document),afterClock=measureTimeline(after);
    for(const segment of effect.sourceSegments??[]){const source=bindings.get(segment.originalId);if(source)bindings.set(segment.noteId,source);}
    const reshaped=new Set<SourceHandle>();
    const resolved = effect.sustains.map(sustain => {
      if (sustain.source.kind === 'create') return { sustain, inherited: undefined };
      const identities = new Set(sustain.source.segmentIds.flatMap(id => bindings.has(id) ? [bindings.get(id)!] : []));
      if (identities.size > 1 || identities.size === 1 && sustain.source.segmentIds.some(id => !bindings.has(id))) throw new ScoreError('invalid-edit', 'The sustained event needs one exact source identity.');
      return { sustain, inherited: [...identities][0] };
    });
    const endpoints = new Map<SourceHandle, ArticulationEndpoints>();
    for (const { sustain, inherited } of resolved) if (inherited && sustain.source.kind === 'fragment' && !endpoints.has(inherited)) {
      endpoints.set(inherited, byGroup.get(inherited.groupId)!.endpoints(inherited));
      for (const id of sustain.source.segmentIds) bindings.delete(id);
    }
    for (const { sustain, inherited } of resolved) {
      const first = after.notes.get(sustain.segmentIds[0]!)!.view;
      const shared=sharedSpan(after,sustain.segmentIds,afterClock);
      const note = { ...first, at: shared.start, duration: new Fraction(shared.end).sub(shared.start).toFraction() };
      if (sustain.source.kind === 'fragment') {
        if (!inherited) continue;
        const source = sustain.source.retain ? inherited : create(note, inherited)!;
        const backend = byGroup.get(source.groupId)!, original = endpoints.get(inherited)!, before = beforeSpans.get(inherited)!.local;
        const attack = sustain.source.edge === 'attack' ? new Fraction(before.start).add(original.startResidual) : new Fraction(shared.start);
        const release = sustain.source.edge === 'release' ? new Fraction(before.end).add(original.endResidual) : new Fraction(shared.end);
        backend.rearticulate(source, sustain.after, {
          ...original, startResidual: attack.sub(sustain.after.start), endResidual: release.sub(sustain.after.end),
        });
        for (const id of sustain.segmentIds) bindings.set(id,source);
        reshaped.add(source);
        continue;
      }
      const source = sustain.source.kind === 'retain' ? inherited : sustain.source.kind === 'copy' && !inherited ? undefined : create(note, inherited);
      if (source) {
        const backend = byGroup.get(source.groupId)!;
        const preserveRoute = 'preserveRoute' in sustain && sustain.preserveRoute;
        if (!preserveRoute) backend.setTarget(source, { partId: first.partId, pitch: first.midiPitch! });
        const before=inherited?beforeSpans.get(inherited):undefined;
        if(before) {
          backend.rebase(source,{start:new Fraction(before.local.start).add(new Fraction(shared.start).sub(before.shared.start)).toFraction(),end:new Fraction(before.local.end).add(new Fraction(shared.end).sub(before.shared.end)).toFraction()},sustain.after);
          if (preserveRoute) backend.rearticulate(source,sustain.after,backend.endpoints(source));
          else backend.reshape(source,undefined,sustain.after);
        }
        else backend.rebase(source,shared,sustain.after);
        reshaped.add(source);
      }
      if (sustain.source.kind === 'retain') for (const id of sustain.source.segmentIds) bindings.delete(id);
      if (source) for (const id of sustain.segmentIds) bindings.set(id, source);
    }
    reconcile(document); prune();
    for(const source of active)if(!reshaped.has(source)) {
      const old=beforeSpans.get(source);if(!old)continue;
      const ids=[...bindings].filter(([,value])=>value===source).map(([noteId])=>({noteId,sourceId:'source'}));
      const current=sourceSpans(ids,after).get('source');if(current)byGroup.get(source.groupId)!.rebase(source,old.local,current);
    }
    const {verifyPlayback, ...completed} = effect;
    verifyPlayback?.();
    return completed;
  }
  function currentPerformance() {
    const results = backends.map(backend => backend.finish(bindings));
    return { groups: results.map(result => result.group), bindings: results.flatMap(result => result.bindings) };
  }
  function recordedPlayback(id:string) {
    const source=bindings.get(id);
    return source && byGroup.get(source.groupId)!.playback(source);
  }
  return {
    rhythm,
    soundTieSource: (note: IndexedScoreNote) => tieSource(note.view.id, note.view.partId),
    velocityTargets(index: ReturnType<typeof indexMusicXml>) { return noteVelocityTargets(index, bindings, groups); },
    sustainKeys(notes:ReturnType<typeof indexMusicXml>['notes']) {
      const ids = new Map([...active].map((source,i)=>[source,String(i)]));
      return scoreSustainKeys(notes,new Map([...bindings].map(([noteId,source])=>[noteId,ids.get(source)!])));
    },
    ties<T>(document:Document, touched:readonly string[], mutate:()=>T):T {
      sustainIdentity=undefined;
      if (!bindings.size) return mutate();
      const before=indexMusicXml(document);
      const bySource=new Map<SourceHandle,string[]>();
      for (const [id,source] of bindings) {
        const ids=bySource.get(source) ?? [];
        ids.push(id); bySource.set(source,ids);
      }
      const originals=new Map([...bySource].map(([source,ids])=>{
        ids.sort((a,b)=>new Fraction(before.notes.get(a)!.view.at).compare(before.notes.get(b)!.view.at));
        return [source,{ids,endpoints:byGroup.get(source.groupId)!.endpoints(source)}] as const;
      }));
      const result=mutate(), after=indexMusicXml(document), groups=indexScoreTies(after.notes.values()), clock=measureTimeline(after);
      const touchedSources=new Set(touched.flatMap(id=>bindings.has(id)?[bindings.get(id)!]:[]));
      const affected=new Set([...touched,...[...touchedSources].flatMap(source=>originals.get(source)!.ids)]);
      const changed=new Set([...affected].map(id=>groups.groups.get(id)!).filter(group=>group?.some(n=>bindings.has(n.view.id))));
      const next=new Map(bindings);
      for (const members of changed) {
        const ordered=[...members].sort((a,b)=>new Fraction(a.view.at).compare(b.view.at));
        const ids=ordered.map(n=>n.view.id), first=ids[0]!, last=ids.at(-1)!;
        const attack=bindings.get(first), release=bindings.get(last);
        const owners=new Set(ids.map(id=>bindings.get(id)?.groupId));
        if (owners.size!==1 || !attack || !release) throw new ScoreError('invalid-edit','A sounding tie requires notes owned by the same performance group.');
        const head=originals.get(attack)!, tail=originals.get(release)!;
        if (head.ids.length===ids.length && head.ids.every((id,i)=>id===ids[i])) continue;
        for (const id of ids) assertUnambiguousTie(groups,id);
        if (ids.some(id=>originals.get(bindings.get(id)!)!.endpoints.port!==head.endpoints.port)) throw new ScoreError('invalid-edit','A sounding tie requires one MIDI port.');
        const span=sourceSpans(ids.map(noteId=>({noteId,sourceId:'tie'})),after).get('tie')!;
        const shared=sharedSpan(after,ids,clock);
        const backend=byGroup.get(attack.groupId)!;
        const retainAttack=head.ids[0]===first, retainRelease=tail.ids.at(-1)===last;
        const source=retainAttack ? attack : create(ordered[0]!.view,attack)!;
        backend.rearticulate(source,span,{
          ...tail.endpoints,
          startResidual:retainAttack?head.endpoints.startResidual:new Fraction(shared.start).sub(span.start),
          endResidual:retainRelease?tail.endpoints.endResidual:new Fraction(shared.end).sub(span.end),
        });
        for (const id of ids) next.set(id,source);
      }
      for (const [id,source] of next) bindings.set(id,source);
      prune();
      return result;
    },
    insertMeasures(document: Document, edit: InsertMeasures): InsertMeasuresEffect {
      const beforeIndex=indexMusicXml(document), timeline=measureTimeline(beforeIndex), drumTies=captureStructuralDrumTies(beforeIndex);
      const layoutChanged=layoutTime?.(beforeIndex,timeline);
      const ids=new Map([...active].map((source,i)=>[source,String(i)]));
      const sourceBindings=()=>[...bindings].map(([noteId,source])=>({noteId,sourceId:ids.get(source)!}));
      const before=sourceSpans(sourceBindings(),beforeIndex);
      const shared=new Map<string,SourceSpan>();
      for(const [noteId,source] of bindings) {
        const note=beforeIndex.notes.get(noteId)!,measure=timeline.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!;
        const start=timeline.at(measure,new Fraction(note.view.at)),end=start.add(note.view.duration),id=ids.get(source)!;
        const old=shared.get(id);shared.set(id,{start:old&&new Fraction(old.start).compare(start)<0?old.start:start.toFraction(),end:old&&new Fraction(old.end).compare(end)>0?old.end:end.toFraction()});
      }
      const effect=insertScoreMeasures(document,edit,new Map([...bindings].map(([noteId,source])=>[noteId,ids.get(source)!]))), boundary=new Fraction(effect.boundaryBeat);
      for(const segment of effect.sourceSegments) { const source=bindings.get(segment.originalId);if(source)bindings.set(segment.noteId,source); }
      const afterIndex=indexMusicXml(document);
      const change:TimeChange={scope:'score',at:boundary,delta:new Fraction(effect.durationBeats),position:effect.cursor};
      review?.time(change,beforeIndex,afterIndex,effect.sourceSegments);
      layoutChanged?.(change,afterIndex,true);
      finishGeneratedTies(afterIndex,drumTies(afterIndex,effect.sourceSegments),groups);
      const after=sourceSpans(sourceBindings(),afterIndex);
      for(const source of active) {
        const id=ids.get(source)!, span=shared.get(id)!;
        byGroup.get(source.groupId)!.shiftEndpoints(source,{start:new Fraction(span.start).compare(boundary)>=0?effect.durationBeats:'0',end:new Fraction(span.end).compare(boundary)>0||new Fraction(span.start).compare(boundary)>=0?effect.durationBeats:'0'},before.get(id)!,after.get(id)!);
      }
      for(const backend of backends)backend.insertTime(effect);
      sustainIdentity=undefined;return effect;
    },
    peers: peersFor,
    mapTime(document:Document, change:TimeChange, layoutScope?:EditScope) {
      const before=indexMusicXml(document),clock=measureTimeline(before);
      const sourceIds=new Map([...active].map((source,i)=>[source,String(i)]));
      const capture=(index:ReturnType<typeof indexMusicXml>,timeline:ReturnType<typeof measureTimeline>)=>{
        const groups=new Map<SourceHandle,string[]>();
        for(const [noteId,source] of bindings){
          const ids=groups.get(source)??[];
          ids.push(noteId);groups.set(source,ids);
        }
        const local=sourceSpans([...bindings].map(([noteId,source])=>({noteId,sourceId:sourceIds.get(source)!})),index);
        return new Map([...groups].map(([source,ids])=>[source,{local:local.get(sourceIds.get(source)!)!,shared:sharedSpan(index,ids,timeline)}]));
      };
      const previous=capture(before,clock), drumTies=captureStructuralDrumTies(before);
      const meters=change.scope==='score'&&meterProjections?.length?projectedMeterMaps(serializeMusicXml(document)):undefined;
      const layoutChanged=change.scope==='voice'?undefined:layoutTime?.(before,clock);
      const segments=mapScoreTime(document,change,layoutScope);
      if(meters)for(const projection of meterProjections!){
        const authored=new Set(meters.get(projection.partId)?.map(value=>JSON.stringify(value)));
        projection.changes=projection.changes.filter(value=>authored.has(JSON.stringify(value))).map(value=>({...value,at:value.at==='0'?'0':mappedBeat(change,new Fraction(value.at)).toFraction()}));
      }
      for(const segment of segments){const source=bindings.get(segment.originalId);if(source)bindings.set(segment.noteId,source);}
      const after=reconcile(document);prune();sustainIdentity=undefined;
      review?.time(change,before,after,segments);
      layoutChanged?.(change,after,false);
      finishGeneratedTies(after,drumTies(after,segments),groups);
      for(const [source,current] of capture(after,measureTimeline(after))){
        const old=previous.get(source)!;
        const delta={start:new Fraction(current.shared.start).sub(old.shared.start).toFraction(),end:new Fraction(current.shared.end).sub(old.shared.end).toFraction()};
        if(delta.start==='0' && delta.end==='0')byGroup.get(source.groupId)!.rebase(source,old.local,current.local);
        else byGroup.get(source.groupId)!.shiftEndpoints(source,delta,old.local,current.local,change.scope==='score');
      }
      if(change.scope==='score')for(const backend of backends)backend.insertTime({boundaryBeat:change.at.toFraction(),durationBeats:change.delta.toFraction(),});
    },
    apply(document: Document, edit: Exclude<ScoreSourceEdit,ScoreIntervalEdit|{type:'delete-events'}>, onRetained?: RetainedNotesObserver): RhythmEffect {
      if (isRhythmEdit(edit)) {
        return rhythm(document, targetPeers => applyRhythmEdit(document, edit, targetPeers, undefined, pitchView, groups, onRetained ?? review?.retained, recordedPlayback,defaults,currentPerformance));
      }
      const before = indexMusicXml(document), selected = before.notes.get(edit.noteId);
      if (!selected) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
      const source = bindings.get(edit.noteId);
      let peers = peersFor(edit.noteId);
      if (!source && (edit.type === 'set-pitch' || edit.type === 'set-tab' || edit.type === 'set-unpitched' || edit.type === 'set-cue')) {
        if (!sustainIdentity) {
          const ties = indexScoreTies([...before.notes.values()].filter(note => !bindings.has(note.view.id)));
          const identities = new Map([...new Set(ties.groups.values())].map(group => [group, group.map(note => note.view.id)]));
          sustainIdentity = { groups: new Map([...ties.groups].map(([id, group]) => [id, identities.get(group)!])), ambiguous: ties.ambiguous };
        }
        assertUnambiguousTie(sustainIdentity, edit.noteId); const group = sustainIdentity.groups.get(edit.noteId); peers = group ? [...group] : undefined;
      } else if (edit.type === 'add-chord-note' || edit.type === 'delete-note') {
        sustainIdentity = undefined;
        if (!source && selected.view.kind !== 'rest') {
          const ties = indexScoreTies([...before.notes.values()].filter(note => !bindings.has(note.view.id)));
          assertUnambiguousTie(ties, edit.noteId); peers = ties.groups.get(edit.noteId)?.map(note => note.view.id);
        }
      }
      const result = applyScoreEdit(document, edit, peers,pitchView,groups), after = reconcile(document);
      const effect: RhythmEffect = { removedNoteIds: result.removedNoteIds, sustains: [], selection: result.insertedNoteIds.length ? result.insertedNoteIds : after.notes.has(edit.noteId) ? [edit.noteId] : [],
        ...(result.retainsNoteTarget ? { retainsNoteTarget: true } : {}) };
      if (result.restoredSoundTies?.length) effect.restoredSoundTies = result.restoredSoundTies;
      if (edit.type === 'add-chord-note') {
        const inserted = result.insertedNoteIds;
        const created = createFromNotation(after,inserted,source);
        if (created) for (const id of inserted) bindings.set(id, created);
      } else if (edit.type === 'set-pitch' || edit.type === 'set-tab') {
        const changed = after.notes.get(edit.noteId)!.view;
        if (source) byGroup.get(source.groupId)!.setTarget(source, { partId: changed.partId, pitch: changed.midiPitch! });
        else if (selected.view.kind !== 'pitched' && changed.kind === 'pitched') {
          const created = createFromNotation(after,[changed.id]); if (created) bindings.set(changed.id, created);
        }
      }
      prune(); return effect;
    },
    structure(document: Document, mutate: (bound: ReadonlyMap<string, string>, events: ReadonlyMap<string, object>) => void | import('./measure-structure.js').MeasureSegment[]) {
      const beforeIndex = indexMusicXml(document);
      const ids = new Map([...active].map((source, i) => [source, String(i)]));
      const sourceBindings = () => [...bindings].map(([noteId, source]) => ({ noteId, sourceId: ids.get(source)! }));
      const before = sourceSpans(sourceBindings(), beforeIndex);
      const drumTies = captureStructuralDrumTies(beforeIndex);
      const segments=mutate(new Map([...bindings].map(([noteId, source]) => [noteId, source.groupId])),bindings);
      for(const segment of segments??[]){const source=bindings.get(segment.originalId);if(source)bindings.set(segment.noteId,source);}
      const afterIndex = reconcile(document); prune(); sustainIdentity = undefined;
      finishGeneratedTies(afterIndex,drumTies(afterIndex,segments ?? []),groups);
      const after = sourceSpans(sourceBindings(), afterIndex);
      for (const source of active) {
        const id = ids.get(source)!;
        const old = before.get(id), next = after.get(id);
        if (old && next) byGroup.get(source.groupId)!.rebase(source, old, next);
      }
    },
    finish: currentPerformance,
  };
}
