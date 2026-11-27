import { nativePitchEdit, type RoutedPitchEdit } from './layout-pitch-edits.js';
import type { IndexedScoreNote } from './index.js';
import Fraction from 'fraction.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import { rational } from './rhythm-time.js';
import { matchesDeclarationPosition } from './declaration-index.js';
import { isDeclarationEdit } from './declaration-edit.js';
import type { ScoreDeclarationEdit, ScoreDeclarationPosition } from './declaration-types.js';
import { editSoundingPitch } from './operations.js';
import { fretForPitch, noteInputSoundingPitch } from './note-input-pitch.js';
import { fragmentAttackFret } from './project-tab.js';
import { uiMessage } from '../i18n/ui-message.js';
import { isDeepStrictEqual } from 'node:util';
import type { LeafEditFeedback } from './rhythm-edit.js';
import type { ProjectNode, ProjectNotation } from './project-notation.js';
import { ScoreError, type ScoreEdit, type ScoreEditFeedback } from './types.js';

interface RoutedEdit {
  edit: ScoreEdit & { requestedTabString?: number };
  views: { occurrence: string; order: number; member?: number; durationNote?: string; selectedId?: string; fragments?:string[]; traversal?: number }[];
  feedback?: LeafEditFeedback;
}

export function projectDeclarationPosition<T extends { partId: string; measureIndex?: number; offset?: string }>(display: T, measures: ProjectNotation['measures'], local: (id: string, occurrence?: string, traversal?: number) => string): T {
  const value=measures.originalPosition(display);
  if (value.measureIndex === undefined || value.offset === undefined) return { ...value, partId: local(value.partId) };
  const origin = measures.local(value.partId,value.measureIndex), offset = rational(value.offset);
  const right = offset.compare(origin.span);
  if (offset.compare(0) < 0 || right > 0 || right === 0 && !origin.includesMeasureEnd)
    throw new ScoreError('invalid-edit','Choose a declaration position within the measure.');
  return { ...value, partId: local(value.partId,origin.occurrence,origin.window?.traversal), measureIndex: origin.index,
    offset: offset.add(origin.window?.offset ?? 0).toFraction() };
}

/** Translate a displayed position back to its source measure. A dragged crop anchor also has a source offset. */
function localEdit(edit: ScoreEdit, local: (id: string, occurrence?: string, traversal?: number) => string, measures: ProjectNotation['measures'], anchor: ProjectNode | undefined): ScoreEdit {
  const position = <T extends { partId: string }>(display: T): T => {
    const value=measures.originalPosition(display);
    const origin = 'measureIndex' in value ? measures.local(value.partId, value.measureIndex as number) : undefined;
    if (origin?.window && 'offset' in value) {
      const offset=rational(value.offset as string), end=offset.compare(origin.span);
      if(offset.compare(0)<0 || end>0 || end===0 && !origin.includesMeasureEnd) throw new ScoreError('invalid-edit','Choose a position within the visible source measure.');
    }
    if (origin && 'location' in value && ((value.location==='right' && !origin.includesMeasureEnd) || (value.location==='left' && origin.window && !origin.window.offset.equals(0))))
      throw new ScoreError('invalid-edit','Choose an original measure boundary or edit the source.');
    return { ...value, partId: local(value.partId, origin?.occurrence,origin?.window?.traversal), ...(origin ? { measureIndex: origin.index } : {}),
      ...(origin?.window && 'offset' in value ? { offset:origin.window.offset.add(value.offset as string).toFraction() } : {}) };
  };
  switch (edit.type) {
    case 'set-staff-tuning': case 'delete-events': case 'insert-time': case 'remove-time': case 'insert-measures': case 'delete-part': case 'add-part': case 'reorder-parts':
      throw new ScoreError('invalid-edit', 'Choose a score source to change its structure.');
    case 'set-part-name': case 'set-part-abbreviation': return position(edit);
    case 'set-time-signature':
      if(edit.scope==='score')throw new ScoreError('invalid-edit','Open the score source to change its complete time signature.');
      return { ...projectDeclarationPosition(edit,measures,local), ...(typeof edit.pickup==='string'?{pickup:rational(edit.pickup).toFraction()}:{}), ...(edit.declarationId ? { declarationId:local(edit.declarationId) } : {}) };
    case 'set-clef': case 'set-key-signature': return { ...projectDeclarationPosition(edit,measures,local), ...(edit.declarationId ? { declarationId:local(edit.declarationId) } : {}) };
    case 'delete-declaration': return { ...edit, declarationId:local(edit.declarationId) };
    case 'move-declaration': return { ...edit, declarationId:local(edit.declarationId), position:projectDeclarationPosition(edit.position,measures,local) };
    case 'set-duration': return { ...edit, noteIds: edit.noteIds.map(id => local(id)) };
    case 'edit-tuplet': return { ...edit, tupletId:local(edit.tupletId) };
    case 'create-tuplet': case 'insert-event': return { ...edit, position: position(edit.position) };
    case 'transform-events': {
      const noteIds = [...new Set(edit.noteIds.map(id => local(id)))], anchorNoteId = local(edit.anchorNoteId);
      let target = position(edit.target);
      if (anchor?.cropOffset && 'measureIndex' in edit.target) {
        const dest=measures.originalPosition(edit.target);
        const origin = measures.local(dest.partId,dest.measureIndex);
        if (origin.window?.traversal !== anchor.traversal) throw new ScoreError('invalid-edit', 'Move notes within the same written visit or open the source.');
        if (origin.window) target = { partId:target.partId, sharedAt:origin.window.start.add(dest.offset).sub(anchor.cropOffset).toFraction() };
        else if ('measureIndex' in target) {
          const clock=measures.sourceClock(anchor.sourceId), m=clock.measureMap.get(measureKey(target.partId,target.measureIndex))!;
          target={partId:target.partId,sharedAt:clock.start(m).add(target.offset).sub(anchor.cropOffset).toFraction()};
        }
      }
      return { ...edit, noteIds, anchorNoteId, target,
        ...(edit.lanes ? { lanes: edit.lanes.map(({ from, to }) => ({ from: position(from), to: { ...position(to), ...(to.instrumentId ? { instrumentId: local(to.instrumentId) } : {}) } })) } : {}) };
    }
    case 'split-event': return { ...edit, noteId:local(edit.noteId), ...(anchor?.sustainOffset ? { offset:anchor.sustainOffset.add(edit.offset).toFraction() } : {}) };
    case 'insert-annotation': {
      const a = edit.annotation;
      if ('noteId' in a) return {...edit,annotation:{...a,noteId:local(a.noteId)}};
      if ('startNoteId' in a) return { ...edit, annotation: { ...a, startNoteId: local(a.startNoteId), endNoteId: local(a.endNoteId) } };
      if (a.kind === 'ending') return {...edit,annotation:{...a,start:position(a.start),end:position(a.end)}};
      if ('start' in a) return { ...edit, annotation: { ...a, start: position(a.start), end: position(a.end) } };
      if (a.kind === 'barline' || a.kind === 'repeat') return {...edit,annotation:{...a,position:position(a.position)}};
      if (a.kind === 'harmony') return { ...edit, annotation: { ...a, position: position(a.position) } };
      return { ...edit, annotation: { ...a, position: position(a.position) } };
    }
    case 'update-annotation': {
      const annotationId = local(edit.annotationId), change = edit.change;
      if ((change.kind==='note-mark' || change.kind==='grace') && change.noteId) return {...edit,annotationId,change:{...change,noteId:local(change.noteId)}};
      if ((change.kind==='barline' || change.kind==='repeat') && change.position) return {...edit,annotationId,change:{...change,position:position(change.position)}};
      if (change.kind==='navigation' && change.position) return {...edit,annotationId,change:{...change,position:position(change.position)}};
      if (change.kind==='ending') return {...edit,annotationId,change:{...change,...(change.start?{start:position(change.start)}:{}),...(change.end?{end:position(change.end)}:{})}};
      if ('startNoteId' in change || 'endNoteId' in change) return { ...edit, annotationId, change: { ...change,
        ...(change.startNoteId ? { startNoteId: local(change.startNoteId) } : {}), ...(change.endNoteId ? { endNoteId: local(change.endNoteId) } : {}) } };
      if (change.kind === 'wedge' || change.kind==='octave-shift' || change.kind==='pedal') return { ...edit, annotationId, change: { ...change,
        ...(change.start ? { start: position(change.start) } : {}), ...(change.end ? { end: position(change.end) } : {}) } };
      return { ...edit, annotationId };
    }
    case 'delete-annotation': return { ...edit, annotationId: local(edit.annotationId) };
    case 'update-direction': return { ...edit, directionId: local(edit.directionId), ...(edit.position ? { position: position(edit.position) } : {}) };
    case 'delete-direction': return { ...edit, directionId: local(edit.directionId) };
    case 'move-harmony': return { ...edit, harmonyId: local(edit.harmonyId), position: position(edit.position) };
    case 'resolve-annotation-span': return { ...edit, startEndpointId: local(edit.startEndpointId), endEndpointId: local(edit.endEndpointId), continueEndpointIds: edit.continueEndpointIds.map(id => local(id)) };
    case 'delete-annotation-endpoint': return { ...edit, endpointId: local(edit.endpointId) };
    default: return { ...edit, noteId: local(edit.noteId) };
  }
}

/** Values keyed by the source property they set. Destination IDs are values, not target identity. */
function assignedFields(command: ScoreEdit, note: IndexedScoreNote|undefined): [string, unknown][] | undefined {
  switch (command.type) {
    case 'set-pitch': case 'set-tab': {
      if (!note) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
      const sounding = editSoundingPitch(note, command);
      return [['sounding-pitch', sounding], command.type === 'set-tab' ? ['string', command.string]
        : ['spelling:' + note.transpose, [command.pitch.step, command.pitch.alter ?? 0, command.pitch.octave]]];
    }
    case 'set-cue': return [['cue', command.enabled]];
    case 'update-direction': return Object.entries(command).filter(([key]) => key !== 'type' && key !== 'directionId');
    case 'move-harmony': return [['position', command.position]];
    case 'update-annotation': {
      const patch = command.change;
      const fields: [string, unknown][] = [];
      for (const [field, value] of Object.entries(patch)) {
        if (field === 'kind' || field === 'chordIndex') continue;
        if (patch.kind === 'lyric' && field === 'runs') {
          for (const run of patch.runs!) fields.push(['run:' + run.index, run.text]);
        } else if (patch.kind === 'lyric' && field === 'syllabics') {
          for (const syllable of patch.syllabics!) fields.push(['syllabic:' + syllable.syllableIndex, syllable.value]);
        } else fields.push([patch.kind === 'harmony' ? patch.chordIndex + ':' + field : field, value]);
      }
      return fields;
    }
  }
}

const visitKey = (node: ProjectNode) => JSON.stringify([node.occurrenceId,node.traversal ?? null,node.fragmentId??null]);

export function routeProjectEdits(projection: ProjectNotation, edits: readonly ScoreEdit[], pitchView=projection.view.pitchView) {
  const sources = new Map<string, RoutedEdit[]>();
  const durationClaims = new Map<string, { occurrence: string; operation: RoutedEdit }>();
  function operationsFor(sourceId: string) {
    let operations = sources.get(sourceId);
    if (!operations) { operations = []; sources.set(sourceId, operations); }
    return operations;
  }
  function conflict(): never {
    throw new ScoreError('invalid-edit', 'These occurrences request different edits to the same source item. Choose one value or edit the source.');
  }
  const lifetimes = new Map<string, Record<'used' | 'deleted' | 'overwritten', Set<string>>>();
  function claimSustain(node: ProjectNode, id: string, use: 'used' | 'deleted' | 'overwritten') {
    const key = JSON.stringify([node.sourceId, id]);
    const claims = lifetimes.get(key) ?? { used: new Set<string>(), deleted: new Set<string>(), overwritten: new Set<string>() };
    const visit = visitKey(node);
    for (const kind of ['used','deleted','overwritten'] as const) if (kind !== use &&
        (claims[kind].size > 1 || claims[kind].size === 1 && !claims[kind].has(visit))) conflict();
    claims[use].add(visit);
    lifetimes.set(key, claims);
  }
  function duration(edit: Extract<ScoreEdit, { type: 'set-duration' }>, order: number) {
    const batch = new Map<string, RoutedEdit & { edit: typeof edit }>();
    const selected = new Map<string, Set<string>>();
    for (const [member, id] of edit.noteIds.entries()) {
      const node = projection.resolve(id);
      if (!node.sustainId) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
      const visit=visitKey(node), seen = selected.get(visit) ?? new Set<string>();
      if (seen.has(node.sustainId)) continue;
      seen.add(node.sustainId); selected.set(visit, seen);
      claimSustain(node, node.sustainId, 'used');
      const key = JSON.stringify([node.sourceId, node.sustainId]), previous = durationClaims.get(key);
      let operation: RoutedEdit;
      if (previous && previous.occurrence !== visit) {
        if (previous.operation.edit.type !== 'set-duration' || !isDeepStrictEqual(previous.operation.edit.duration, edit.duration)) conflict();
        operation = previous.operation;
      } else {
        let group = batch.get(node.sourceId);
        if (!group) {
          group = { edit: { ...edit, noteIds: [] }, views: [] };
          batch.set(node.sourceId, group); operationsFor(node.sourceId).push(group);
        }
        if (previous?.operation !== group) group.edit.noteIds.push(node.localId);
        operation = group;
        durationClaims.set(key, { occurrence: visit, operation });
      }
      operation.views.push({ occurrence: node.occurrenceId, order, member, durationNote: node.localId, ...(node.fragmentId ? {fragments:[node.fragmentId]} : {}), ...(node.traversal === undefined ? {} : { traversal:node.traversal }) });
    }
  }
  const properties = new Map<string, { occurrences: Set<string>; value: unknown }>();
  function assign(node: ProjectNode, target: string, fields: [string, unknown][], visit = visitKey(node)) {
    for (const [field, value] of fields) {
      const key = JSON.stringify([node.sourceId, target, field]);
      const previous = properties.get(key);
      if (previous && !isDeepStrictEqual(previous.value, value) &&
          (previous.occurrences.size > 1 || !previous.occurrences.has(visit))) conflict();
      const occurrences = previous?.occurrences ?? new Set<string>();
      occurrences.add(visit); properties.set(key, { occurrences, value });
    }
  }
  function meterPosition<T extends {partId:string;measureIndex:number;offset:string}>(sourceId:string,position:T):T {
    const clock=projection.sourceClock(sourceId), bar=clock.measureMap.get(measureKey(position.partId,position.measureIndex))!;
    if(!bar.span.equals(position.offset) && position.offset!=='0')return position;
    const at=clock.start(bar).add(position.offset), location=clock.locate(position.partId,at);
    return location.kind==='measure' ? {...position,measureIndex:location.measure.measureIndex,offset:location.offset.toFraction()} : position;
  }
  function declarationSlot(kind: string, p: ScoreDeclarationPosition): string {
    return JSON.stringify([kind,p.partId,p.measureIndex,p.offset,p.staff]);
  }
  function claimDeclaration(command: ScoreDeclarationEdit, primary: ProjectNode): string {
    const declarations = projection.sourceDeclarations(primary.sourceId,pitchView,command.declarationId);
    let declarationKey: string;
    const byId = command.declarationId ? declarations.find(d => d.view.id === command.declarationId) : undefined;
    if (command.type === 'delete-declaration' || command.type === 'move-declaration') {
      if (!byId) throw new ScoreError('invalid-edit','Choose a declaration in the current score.');
      declarationKey = byId.view.id;
      if (command.type === 'delete-declaration') assign(primary,declarationKey,[['present',false]]);
      else {
        assign(primary,declarationKey,[['present',true],['position',command.position]]);
        assign(primary,declarationSlot(byId.view.kind,command.position),[['occupant',declarationKey]]);
      }
    } else {
      const position = { partId:command.partId, staff:command.type === 'set-time-signature' ? null : command.staff, measureIndex:command.measureIndex ?? 0, offset:command.offset ?? '0' };
      const kind = command.type === 'set-time-signature' ? 'time-signature' : command.type === 'set-clef' ? 'clef' : 'key-signature', slot = declarationSlot(kind,position);
      let existing=byId;
      if(!existing && command.declarationId)throw new ScoreError('invalid-edit','Choose a declaration in the current score.');
      if(!existing && kind==='time-signature') {
        const clock=projection.sourceClock(primary.sourceId);
        const beat=(p:ScoreDeclarationPosition)=>clock.start(clock.measureMap.get(measureKey(p.partId,p.measureIndex))!).add(p.offset);
        const at=beat(position);
        existing=declarations.findLast(d=>d.view.kind===kind && d.view.staff===null && d.view.partId===position.partId && beat(d.view).equals(at));
      } else existing??=declarations.findLast(d=>matchesDeclarationPosition(d.view,kind,position));
      declarationKey = existing?.view.id ?? slot;
      if (!existing) assign(primary,slot,[['occupant',declarationKey]]);
      assign(primary,declarationKey,[['present',true],['position',position]]);
      if (command.type === 'set-clef') {
        assign(primary,declarationKey,[['clef',command.clef]]);
        if (command.octaveChange !== undefined) assign(primary,declarationKey,[['octaveChange',command.octaveChange]]);
      } else if (command.type === 'set-time-signature') {
        assign(primary,declarationKey,[['groups',command.groups]]);
        if(command.pickup!==undefined)assign(primary,declarationKey,[['pickup',command.pickup]]);
        if(command.symbol!==undefined)assign(primary,declarationKey,[['symbol',command.symbol]]);
      } else assign(primary,declarationKey,[['fifths',command.fifths],['mode',command.mode]]);
    }
    return declarationKey;
  }
  const pitchRequests: { operation: RoutedEdit; node: ProjectNode; visit: string }[] = [];
  const entries = new Map<string, { visit: string; start: Fraction; end: Fraction; sustains: ReadonlySet<string>; command: Extract<ScoreEdit,{type:'insert-event'}> }[]>();
  const aliases = new Map<string, { visits: Set<string>; value: unknown; operation: RoutedEdit; chordSpelling?: readonly (string | number)[] }>();
  function route(edit: ScoreEdit, order: number) {
    if (projection.timing?.meter && edit.type==='set-time-signature' || projection.timing?.tempo && edit.type==='insert-annotation' && edit.annotation.kind==='tempo')
      throw new ScoreError('invalid-edit','Open the source to edit its local timing or choose a project timing event.');
    const refs: ProjectNode[] = [];
    const anchor = edit.type === 'transform-events' ? projection.resolve(edit.anchorNoteId) : edit.type === 'split-event' ? projection.resolve(edit.noteId) : undefined;
    const written = edit.type === 'transform-events' ? { ...edit, target: projection.writtenTarget(edit.target) } : edit;
    const routed = localEdit(written, (id, occurrence, traversal) => {
      const resolved = projection.resolve(id, occurrence ?? refs[0]?.occurrenceId);
      const node = traversal === undefined ? resolved : { ...resolved, traversal };
      if (refs.length && (refs[0]!.occurrenceId !== node.occurrenceId || refs[0]!.traversal!==undefined && node.traversal!==undefined && refs[0]!.traversal!==node.traversal)) throw new ScoreError('invalid-edit', 'Choose notes and a destination in the same score occurrence.');
      if (node.sustainId) claimSustain(node, node.sustainId, edit.type === 'delete-note' ? 'deleted' : 'used');
      if (node.markingSustains) for (const sustain of node.markingSustains) claimSustain(node, sustain, 'used');
      refs.push(node); return node.localId;
    }, projection.measures, anchor);
    const fragments=refs.flatMap(ref=>ref.fragmentId?[ref.fragmentId]:[]);
    const primary = refs[0]!, view = { occurrence: primary.occurrenceId, order, ...('noteId' in routed ? {selectedId:routed.noteId} : {}),
      ...(fragments.length ? {fragments}:{}), ...(primary.traversal === undefined ? {} : { traversal:primary.traversal }) };
    const visit = edit.type === 'set-pitch' || edit.type === 'set-tab' || edit.type === 'add-chord-note' ? edit.noteId : visitKey(primary);
    let command=routed;
    if(routed.type==='set-time-signature')command=meterPosition(primary.sourceId,routed);
    else if(routed.type==='move-declaration' && projection.sourceDeclarations(primary.sourceId).some(d=>d.view.id===routed.declarationId && d.view.kind==='time-signature'))
      command={...routed,position:meterPosition(primary.sourceId,routed.position)};
    if (command.type === 'insert-event' && edit.type === 'insert-event') {
      const pos = command.position, offset = rational(pos.offset);
      const clock = projection.sourceClock(primary.sourceId);
      const measure = clock.measureMap.get(measureKey(pos.partId, pos.measureIndex))!;
      const following = clock.measureMap.get(measureKey(pos.partId, pos.measureIndex + 1));
      const next = offset.equals(measure.span) && following && clock.start(following).equals(clock.start(measure).add(offset)) ? following : undefined;
      command = { ...command, placement: command.placement ?? 'empty', position: { partId: pos.partId, staff: pos.staff, voice: pos.voice,
        measureIndex: next ? next.measureIndex : pos.measureIndex, offset: next ? '0' : offset.toFraction() } };
      const { start, end, sustains } = projection.entrySpan(primary.sourceId, command.position, command.duration,command.placement === 'overwrite');
      if (command.placement === 'overwrite') for (const sustain of sustains) claimSustain(primary,sustain,'overwritten');
      const displayPosition=projection.measures.originalPosition(edit.position);
      let column = displayPosition.measureIndex;
      let origin = projection.measures.local(edit.position.partId, column);
      if (origin.window && command.placement === 'overwrite') {
        let available = origin.span.sub(rational(displayPosition.offset));
        while (available.compare(end.sub(start)) < 0) {
          const following = projection.measures.local(edit.position.partId, ++column);
          if (!following.window || following.occurrence !== origin.occurrence || following.window.traversal !== origin.window!.traversal ||
              !following.window.start.equals(origin.window!.start.add(origin.span))) throw new ScoreError('invalid-edit','Keep the overwrite inside one continuous visible source interval.');
          available = available.add(following.span);
          origin = following;
        }
      }
      const lane = JSON.stringify([primary.sourceId, pos.partId, pos.voice]);
      const claims = entries.get(lane) ?? [];
      for (const prior of claims) if (prior.visit !== visit && (prior.command.placement === 'overwrite' || command.placement === 'overwrite') &&
          start.compare(prior.end) < 0 && end.compare(prior.start) > 0 &&
          (pos.staff === prior.command.position.staff || [...sustains].some(id => prior.sustains.has(id))) &&
          !isDeepStrictEqual(prior.command, command)) conflict();
      claims.push({ visit,start,end,sustains,command });
      entries.set(lane, claims);
    }
    const {document:sourceDocument,index:nativeIndex}=projection.sourceNativeIndex(primary.sourceId);
    if (command.type==='transform-events') {
      const offsets=refs.flatMap(n=>{
        const at=n.sustainId && projection.visibleSustainStart(n);
        return at && !at.equals(0)?[{noteId:n.localId,offset:at.toFraction()}]:[];
      });
      if (offsets.length) {
        const transform:import('./event-transform-plan.js').RoutedTransform={...command,visibleSustainOffsets:offsets};
        command=transform;
      }
    }
    const nativeNote = nativeIndex.notes.get(primary.localId);
    const segment = 'noteId' in edit ? projection.pitchContext.segments.get(edit.noteId) : undefined;
    function invalidFingering(): never {
      const ordinal = projection.sources.findIndex(source => source.id === primary.sourceId);
      throw new ScoreError('invalid-edit', uiMessage('Choose another string and fret, or edit source {number}, measure {measure}, staff {staff} ({source}).', {
        number: ordinal + 1, source: projection.sources[ordinal]!.title || uiMessage('Untitled score'),
        measure: nativeNote!.view.measureIndex + 1, staff: nativeNote!.view.staff,
      }));
    }
    const tab = command.type === 'set-tab' ? command : command.type === 'add-chord-note' && command.input.kind === 'tab' ? command.input : undefined;
    if (segment && tab) {
      const fret = fragmentAttackFret(segment, tab.string, tab.fret) ?? invalidFingering();
      if (command.type === 'set-tab') command = {...command, fret};
      else if (command.type === 'add-chord-note') command = {...command, input: {kind:'tab', string:tab.string, fret}};
    }
    if (primary.cropOffset && !primary.cropOffset.equals(0) && (command.type==='set-pitch' || command.type==='add-chord-note' && command.input.kind==='pitched')) {
      const sourceEdit:RoutedPitchEdit={...command,sourcePitchOffset:primary.cropOffset.toFraction()};
      command=sourceEdit;
    }
    const nativeCommand=nativePitchEdit(sourceDocument,command,pitchView,nativeIndex);
    if (segment && nativeCommand.type === 'add-chord-note' && nativeCommand.input.kind === 'pitched' && nativeCommand.input.string !== undefined) {
      const {string} = nativeCommand.input, sounding = noteInputSoundingPitch(nativeNote!, nativeCommand.input);
      if (fretForPitch(segment.fragment.tuning?.[string - 1], sounding) === undefined || fretForPitch(segment.attack.tuning?.[string - 1], sounding) === undefined)
        invalidFingering();
    }
    const operations = operationsFor(primary.sourceId);
    // Written markings belong to a segment. Note properties and chord edits can own the complete sustain.
    const sustained = ['set-cue', 'set-pitch', 'set-tab', 'add-chord-note', 'delete-note', 'split-event', 'set-duration'].includes(command.type);
    const declarationKey = isDeclarationEdit(nativeCommand) ? claimDeclaration(nativeCommand, primary) : undefined;
    const targets = command.type==='set-time-signature' ? [declarationKey!] : refs.map(ref => sustained ? ref.sustainId ?? ref.localId : ref.localId);
    if (command.type==='update-annotation' || command.type==='delete-annotation') assign(primary,targets[0]!,[['present',command.type==='update-annotation']]);
    const fields = assignedFields(nativeCommand, nativeNote);
    if (fields) assign(primary, targets[0]!, fields, visit);
    let value: unknown = nativeCommand.type==='set-time-signature' ? {...nativeCommand,declarationId:declarationKey} : nativeCommand;
    if (sustained && 'noteId' in nativeCommand) value = { ...nativeCommand, noteId: targets[0]! };
    if (nativeCommand.type === 'set-tab') value = fields;
    let chordSpelling: readonly (string | number)[] | undefined;
    if (nativeCommand.type === 'add-chord-note' && nativeNote) {
      const input = nativeCommand.input;
      value = { string: input.string, sounding: noteInputSoundingPitch(nativeNote, input) };
      if (input.kind === 'pitched') chordSpelling = [input.pitch.step, input.pitch.alter ?? 0, input.pitch.octave];
    }
    const key = JSON.stringify([primary.sourceId, command.type, targets,
      command.type === 'set-lyric' ? command.verse : command.type === 'set-articulation' ? command.articulation : declarationKey ?? (
      command.type === 'insert-event' || command.type === 'create-tuplet' ? command.position : command.type === 'insert-annotation' ? command.annotation : null)]);
    const prior = aliases.get(key);
    if (prior && (prior.visits.size > 1 || !prior.visits.has(visit)) && (!fields && declarationKey === undefined || isDeepStrictEqual(value, prior.value))) {
      if (!isDeepStrictEqual(value, prior.value)) conflict();
      if (chordSpelling) {
        if (prior.chordSpelling && !isDeepStrictEqual(chordSpelling, prior.chordSpelling)) conflict();
        if (!prior.chordSpelling) {
          prior.chordSpelling = chordSpelling;
          prior.operation.edit = command;
        }
      }
      const previous = prior.operation.edit;
      if (previous.type === 'set-tab' && command.type === 'set-tab' && nativeNote?.tuning?.[command.string - 1] !== undefined &&
          nativeIndex.notes.get(previous.noteId)?.tuning?.[previous.string - 1] === undefined) prior.operation.edit = command;
      prior.visits.add(visit);
      prior.operation.views.push(view); return;
    }
    const operation = { edit: command, views: [view] };
    aliases.set(key, { visits: new Set([visit]), value, operation, ...(chordSpelling ? { chordSpelling } : {}) });
    operations.push(operation);
    if (command.type === 'set-pitch') pitchRequests.push({ operation, node: primary, visit });
  }
  for (const [order, edit] of edits.entries()) {
    if ('insertion' in edit && edit.insertion) throw new ScoreError('invalid-edit','Open the score source to edit its timeline.');
    if (edit.type === 'set-duration') duration(edit, order);
    else route(edit, order);
  }
  // A simultaneous fingering supplies the string even when the old string cannot play the new pitch.
  for (const { operation, node, visit } of pitchRequests) {
    const fingering = properties.get(JSON.stringify([node.sourceId, node.sustainId, 'string']));
    if (fingering && typeof fingering.value === 'number' &&
        (fingering.occurrences.size > 1 || !fingering.occurrences.has(visit))) {
      operation.edit = { ...operation.edit, requestedTabString: fingering.value };
    }
  }
  return sources;
}

/** Validate dependent annotation writes against every initiating visit's original half-open source window. */
export function acceptProjectFeedback(projection: ProjectNotation, sourceId: string, operation: RoutedEdit, feedback: LeafEditFeedback) {
  for (const view of operation.views) {
    if (view.traversal === undefined) continue;
    for (const position of feedback.overwriteMarkPositions ?? []) {
      const part = projection.displayId(view.occurrence,position.partId,view.traversal);
      const source = projection.sourceClock(sourceId).locate(position.partId,new Fraction(position.at));
      if (!part || source.kind !== 'measure' || !projection.measures.display(view.occurrence,part,source.measure.measureIndex,source.offset.toFraction(),view.traversal,false))
        throw new ScoreError('invalid-edit','Open the original score source to overwrite a marking outside this visible interval.');
    }
  }
  operation.feedback = feedback;
}

export function projectedFeedback(projection: ProjectNotation, edits: Map<string, RoutedEdit[]>): Partial<ScoreEditFeedback> {
  const feedback = [...edits.values()].flatMap(operations => operations.flatMap(operation => operation.views.flatMap(view => {
    const result: LeafEditFeedback | undefined = view.durationNote ? operation.feedback?.byOriginalNote?.get(view.durationNote) : operation.feedback;
    return result ? [{ ...view, feedback: result, command: operation.edit }] : [];
  }))).sort((a, b) => a.order - b.order || (a.member ?? 0) - (b.member ?? 0));
  if (!feedback.length) return {};
  const selection = new Set<string>();
  let cursor: ScoreEditFeedback['cursor'], annotationSelection: string | undefined, declarationSelection: string | undefined, tupletSelection: string | undefined;
  let previousRetainedTarget: boolean | undefined;
  for (const entry of feedback) {
    const retained = entry.feedback.retainsNoteTarget === true;
    if (previousRetainedTarget !== undefined && previousRetainedTarget !== retained) {
      selection.clear();
      cursor = undefined;
    }
    previousRetainedTarget = retained;
    const display = (id: string) => projection.displayId(entry.occurrence, id, entry.traversal);
    for (const id of entry.feedback.selection) {
      const localId = entry.selectedId && 'noteId' in entry.command && id === entry.command.noteId ? entry.selectedId : id;
      const surviving=entry.fragments?.filter(fragment=>projection.sourceNode(fragment)?.localId===localId);
      if (surviving?.length) {
        for (const fragment of surviving) selection.add(fragment);
        continue;
      }
      const visible = display(localId);
      if (visible) selection.add(visible);
    }
    const pos = entry.feedback.cursor, partId = pos && display(pos.partId);
    const location = pos && partId ? projection.measures.display(entry.occurrence, partId, pos.measureIndex, pos.offset, entry.traversal) : undefined;
    if (pos && partId && location) cursor = { ...pos, partId, ...location };
    const selected=entry.feedback.annotationSelection;
    const symbol=entry.command.type==='insert-annotation'?entry.command.annotation.kind:entry.command.type==='update-annotation'?entry.command.change.kind:undefined;
    if(selected && entry.traversal!==undefined && (symbol==='navigation' || symbol==='repeat' || symbol==='ending')
      && !projection.displayId(entry.occurrence,selected,entry.traversal,true))
      throw new ScoreError('invalid-edit','Open the original score source to edit navigation that changes this written visit.');
    annotationSelection = selected && display(selected);
    tupletSelection = entry.feedback.tupletSelection && display(entry.feedback.tupletSelection);
    declarationSelection = entry.feedback.declarationSelection && projection.displayId(entry.occurrence,entry.feedback.declarationSelection,entry.traversal,true);
    if (annotationSelection || declarationSelection) { selection.clear(); cursor = undefined; }
    if (tupletSelection) selection.clear();
  }
  return { selection: [...selection], ...(declarationSelection ? { declarationSelection } : {}), ...(cursor ? { cursor } : {}), ...(annotationSelection ? { annotationSelection } : {}), ...(tupletSelection ? { tupletSelection } : {}) };
}


/** Restore each source-space position of an admitted command after a preceding edit moved its barlines. */
export function reanchorProjectEdit(edit:ScoreEdit, original:MeasureTimeline, current:MeasureTimeline):ScoreEdit {
  const command=cloneJsonValue(edit);
  function visit(value:unknown) {
    if(!value || typeof value!=='object')return;
    if ('partId' in value && typeof value.partId==='string' && 'measureIndex' in value && typeof value.measureIndex==='number' && 'location' in value && (value.location==='left' || value.location==='right')) {
      const bar=original.measureMap.get(measureKey(value.partId,value.measureIndex));
      if(!bar) throw new ScoreError('invalid-edit','Choose an existing measure boundary.');
      const right=value.location==='right', at=original.start(bar).add(right?bar.span:0);
      const where=current.locate(value.partId,at,right?'end':'start');
      if(where.kind!=='measure' || !where.offset.equals(right?where.measure.span:0)) throw new ScoreError('invalid-edit','The meter change moved this barline into a measure.');
      value.measureIndex=where.measure.measureIndex;
    }
    if('partId' in value && typeof value.partId==='string' && 'measureIndex' in value && typeof value.measureIndex==='number' &&
       'offset' in value && typeof value.offset==='string') {
      const bar=original.measureMap.get(measureKey(value.partId,value.measureIndex));
      if(!bar)throw new ScoreError('invalid-edit','Choose an existing score measure.');
      const offset=rational(value.offset), at=original.start(bar).add(offset);
      const where=current.locate(value.partId,at,offset.equals(bar.span)?'end':'start');
      if(where.kind!=='measure')throw new ScoreError('invalid-edit','Choose a declaration position within the measure.');
      value.measureIndex=where.measure.measureIndex;value.offset=where.offset.toFraction();
    }
    for(const nested of Object.values(value))visit(nested);
  }
  visit(command);
  return command;
}
