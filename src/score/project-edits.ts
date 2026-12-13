import { aliasLayoutScopes, type DurationMemberScopes } from './layout-edit-scope.js';
import type { LayoutRoutedEdit } from './layout-selection-edits.js';
import { visitLayoutScope } from './layout-selection-state.js';
import { mapNotationEdit } from './notation-edit-addresses.js';
import { romanInversion, romanRoot } from './harmony-numeral.js';
import { noteViewPosition, printedBeat } from './position-label.js';
import { claimField, conflictingProjectEdits as conflict, type FieldClaims } from './project-field-claims.js';
import type { ProjectEditSource } from './project-edit-source.js';
import { resolveHarmonyWrite } from './harmony-symbol.js';
import { croppedPitchContext } from './layout-pitch-interval.js';
import { nativePitchEdit, pitchPosition, type RoutedPitchEdit } from './layout-pitch-edits.js';
import { indexScoreView, type IndexedScoreNote } from './index.js';
import Fraction from 'fraction.js';
import { measureKey } from './measure-timeline.js';
import { rational } from './rhythm-time.js';
import { isRhythmEdit } from './rhythm-edit.js';
import { matchesDeclarationPosition } from './declaration-index.js';
import { isDeclarationEdit } from './declaration-edit.js';
import { staffMeterPosition } from './meter-scope.js';
import { HARMONY_SHARED_FIELDS } from './annotation-types.js';
import { isAnnotationEdit } from './annotations.js';
import type { ScoreDeclarationEdit, ScoreDeclarationPosition } from './declaration-types.js';
import { editSoundingPitch } from './operations.js';
import { entryNotePitch, fretForPitch, noteInputSoundingPitch } from './note-input-pitch.js';
import { fragmentAttackFret } from './project-tab.js';
import { uiMessage } from '../i18n/ui-message.js';
import { isDeepStrictEqual } from 'node:util';
import { acceptProjectFeedback, type RoutedEdit } from './project-edit-feedback.js';
import type { ProjectNode, ProjectNotation } from './project-notation.js';
import { NOTE_PLAYBACK_FIELDS } from './note-playback.js';
import { isDistributionEdit, isScoreNotePerformanceEdit, ScoreError, type ScoreEdit, type ScoreLayout } from './types.js';

export function projectDeclarationPosition<T extends { partId: string; measureIndex: number; offset: string }>(display: T, measures: ProjectNotation['measures'], local: (id: string, occurrence?: string, traversal?: number) => string): T {
  const value=measures.originalPosition(display);
  const origin = measures.local(value.partId,value.measureIndex), offset = rational(value.offset);
  const right = offset.compare(origin.span);
  if (offset.compare(0) < 0 || right > 0 || right === 0 && !origin.includesMeasureEnd)
    throw new ScoreError('invalid-edit','Choose a declaration position within the measure.');
  return { ...value, partId: local(value.partId,origin.occurrence,origin.window?.traversal), measureIndex: origin.index,
    offset: offset.add(origin.window?.offset ?? 0).toFraction() };
}

/** Translate a displayed position back to its source measure. A dragged crop anchor also has a source offset. */
type ProjectedEdit = Exclude<ScoreEdit, {type:'flow-lyrics'}>;
function localEdit(edit: ProjectedEdit, local: (id: string, occurrence?: string, traversal?: number) => string, measures: ProjectNotation['measures'], anchor: ProjectNode | undefined): ScoreEdit {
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
    case 'add-staff': case 'delete-staff': case 'set-staff-role': case 'set-instrument-change': case 'delete-events': case 'insert-time': case 'remove-time': case 'insert-measures': case 'delete-part': case 'add-part': case 'reorder-parts':
      throw new ScoreError('invalid-edit', 'Choose a score source to change its structure.');
    case 'set-time-signature':
      if (edit.scope==='score') throw new ScoreError('invalid-edit','Open the score source to change its complete time signature.');
  }
  return mapNotationEdit(edit,local,position,display=>projectDeclarationPosition(display,measures,local),display=>{
    let target = position(display);
    if (anchor?.cropOffset && 'measureIndex' in display) {
      const dest=measures.originalPosition(display);
      const origin = measures.local(dest.partId,dest.measureIndex);
      if (origin.window?.traversal !== anchor.traversal) throw new ScoreError('invalid-edit', 'Move notes within the same written visit or open the source.');
      if (origin.window) target = { partId:target.partId, sharedAt:origin.window.start.add(dest.offset).sub(anchor.cropOffset).toFraction() };
      else if ('measureIndex' in target) {
        const clock=measures.sourceClock(anchor.sourceId), m=clock.measureMap.get(measureKey(target.partId,target.measureIndex))!;
        target={partId:target.partId,sharedAt:clock.start(m).add(target.offset).sub(anchor.cropOffset).toFraction()};
      }
    }
    return target;
  },offset=>anchor?.sustainOffset ? anchor.sustainOffset.add(offset).toFraction() : offset);
}

/** Match corresponding printed marks across visits before comparing their offsets. */
function directionInsertKey(edit: ScoreEdit) {
  if (edit.type !== 'insert-annotation') return;
  const mark = edit.annotation;
  if (mark.kind !== 'words' && mark.kind !== 'rehearsal' && mark.kind !== 'tempo' && mark.kind !== 'dynamics') return;
  const { partId, measureIndex, offset, staff, voice } = mark.position;
  const content = mark.kind === 'tempo' ? [mark.beat.value, mark.beat.dots, mark.perMinute]
    : mark.kind === 'dynamics' ? mark.marks : mark.text;
  return JSON.stringify([mark.kind, partId, measureIndex, rational(offset).toFraction(), staff, voice, mark.placement, content]);
}

/** Group new harmonies by their admitted source position, musical structure and print settings. */
function harmonyInsertKey(edit: ScoreEdit): string | undefined {
  if (edit.type !== 'insert-annotation' || edit.annotation.kind !== 'harmony') return;
  const { position, placement, root, numeral, kindValue, kindText, inversion, inversionText, bass, degrees } = resolveHarmonyWrite(edit.annotation);
  const printedInversion = numeral && inversion != null && inversionText === undefined ? romanInversion(inversion, kindValue) || null : inversionText ?? null;
  return JSON.stringify([
    position.partId, position.measureIndex, rational(position.offset).toFraction(), position.staff, placement,
    root ? ['root',root.step,root.alter] : ['numeral',numeral.value,numeral.alter ?? null,numeral.text === undefined ? romanRoot(numeral.value, kindValue) : numeral.text,numeral.key && [numeral.key.fifths,numeral.key.mode]],
    kindValue, kindText ?? null, inversion ?? null, printedInversion, bass && [bass.step, bass.alter],
    degrees.map(degree => [degree.value, degree.alter, degree.type, degree.printObject ?? true]),
  ]);
}

type HarmonyChange = Extract<Extract<ScoreEdit, {type:'update-annotation'}>['change'], {kind:'harmony'}>;
type HarmonySpelling = Pick<HarmonyChange,'kindText'|'inversion'|'inversionText'> & { 'numeral:text'?: string | null };
const harmonySpellingFields = new Set(['kindText','inversion','inversionText','numeral:text','inversion:present']);

/** Printed values and the existence of their carrier are fixed at the admitted source group.
 * Absolute pitches are claimed after conversion at the current native position. */
function harmonyFields(change: HarmonyChange, spelling: boolean): [string,unknown][] {
  const fields: [string,unknown][] = [];
  function add(name: string, value: unknown) {
    if (spelling === harmonySpellingFields.has(name))
      fields.push([HARMONY_SHARED_FIELDS.has(name) ? name : change.chordIndex + ':' + name, value]);
  }
  for (const [field,value] of Object.entries(change)) {
    if (field === 'kind' || field === 'chordIndex') continue;
    if (field === 'numeral') for (const [key,v] of Object.entries(change.numeral!)) add('numeral:' + key,v);
    else add(field,value);
  }
  if (change.inversion !== undefined || change.inversionText != null)
    add('inversion:present', change.inversion !== null);
  return fields;
}

/** Values keyed by the source property they set. Destination IDs are values, not target identity. */
function assignedFields(command: ScoreEdit, note: IndexedScoreNote|undefined): [string, unknown][] | undefined {
  switch (command.type) {
    case 'set-pitch': case 'set-tab': {
      if (!note) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
      const sounding = editSoundingPitch(note, command);
      const pitchFields: [string, unknown][] = [['sounding-pitch', sounding], command.type === 'set-tab' ? ['string', command.string]
        : ['spelling:' + note.transpose, [command.pitch.step, command.pitch.alter ?? 0, command.pitch.octave]]];
      if (command.instrumentId !== undefined) pitchFields.push(['instrument', command.instrumentId]);
      return pitchFields;
    }
    case 'set-unpitched': return Object.entries(command.input).filter(([name]) => name !== 'kind').map(([name,value]) => ['percussion:'+name,value]);
    case 'set-note-release-velocity': return [['releaseVelocity', command.releaseVelocity]];
    case 'set-note-velocity': return [['velocity', command.velocity]];
    case 'set-note-playback': return NOTE_PLAYBACK_FIELDS.flatMap(field => command[field] === undefined ? [] : [[field, command[field]]]);
    case 'set-cue': return [['cue', command.enabled]];
    case 'update-direction': return Object.entries(command).filter(([key]) => key !== 'type' && key !== 'directionId');
    case 'move-harmony': return [['position', command.position]];
    case 'update-annotation': {
      const patch = command.change;
      if (patch.kind === 'harmony') return harmonyFields(patch,false);
      const fields: [string, unknown][] = [];
      for (const [field, value] of Object.entries(patch)) {
        if (field === 'kind' || field === 'chordIndex') continue;
        if (patch.kind === 'figured-bass' && field === 'duration' && patch.duration != null)
          fields.push([field,rational(patch.duration).toFraction()]);
        else if (patch.kind === 'lyric' && field === 'runs') {
          for (const run of patch.runs!) fields.push(['run:' + run.index, run.text]);
        } else if (patch.kind === 'lyric' && field === 'syllabics') {
          for (const syllable of patch.syllabics!) fields.push(['syllabic:' + syllable.syllableIndex, syllable.value]);
        } else fields.push([field, value]);
      }
      return fields;
    }
  }
}

const visitKey = (node: ProjectNode) => JSON.stringify([node.occurrenceId,node.traversal ?? null,node.fragmentId??null]);

interface ProjectEditAddress {
  routed: ScoreEdit;
  refs: ProjectNode[];
  bindMembers?: (members: ReadonlyMap<ProjectNode,{id:string;offset:Fraction}>) => ScoreEdit;
  entrySpan?: ReturnType<ProjectNotation['entrySpan']>;
}
function addressEdit(projection: ProjectNotation, edit: ProjectedEdit, readOnlySymbols?: ReadonlySet<string>): ProjectEditAddress {
  if (edit.type === 'set-duration') return {routed:edit, refs:edit.noteIds.map(id => projection.resolve(id))};
  if (projection.timing?.meter && edit.type==='set-time-signature' && edit.scope!=='staff' ||
      projection.timing?.tempo && edit.type==='insert-annotation' && edit.annotation.kind==='tempo')
    throw new ScoreError('invalid-edit','Open the source to edit its local timing or choose a project timing event.');
  const refs: ProjectNode[] = [];
  const anchor = edit.type === 'transform-events' ? projection.resolve(edit.anchorNoteId) : edit.type === 'split-event' ? projection.resolve(edit.noteId) : undefined;
  const written = edit.type === 'transform-events' ? { ...edit, target: projection.writtenTarget(edit.target) } : edit;
  const translate = (local: Parameters<typeof localEdit>[1], currentAnchor = anchor) => localEdit(written,local,projection.measures,currentAnchor);
  // Reuse the typed edit translation when meter cuts give admitted display IDs new native members.
  const bindings = new Map<string,ProjectNode>();
  const routed = translate((id, occurrence, traversal) => {
    if (readOnlySymbols?.has(id)) throw new ScoreError('invalid-edit','Open the score source to edit this projected symbol.');
    const resolved = projection.resolve(id, occurrence ?? refs[0]?.occurrenceId);
    const node = traversal === undefined ? resolved : { ...resolved, traversal };
    if (refs.length && (refs[0]!.occurrenceId !== node.occurrenceId || refs[0]!.traversal!==undefined && node.traversal!==undefined && refs[0]!.traversal!==node.traversal)) throw new ScoreError('invalid-edit', 'Choose notes and a destination in the same score occurrence.');
    bindings.set(id,node);
    refs.push(node); return node.localId;
  });
  if (edit.type === 'swap-voices') {
    const sourceId=refs[0]!.sourceId;
    if (!projection.wholeSourceVisit(sourceId) || refs.some(ref=>ref.sourceId!==sourceId || ref.traversal!==undefined))
      throw new ScoreError('invalid-edit','Open the score source to edit a cropped or repeated passage.');
  }
  if (edit.type === 'scale-rhythm' || edit.type === 'retrograde-events' || isDistributionEdit(edit)) {
    const sourceId=refs[0]!.sourceId;
    const visible=indexScoreView(projection.view,true), native=projection.sourceNativeIndex(sourceId).index;
    if (!projection.wholeSourceVisit(sourceId) || refs.some((ref,i)=>ref.cropOffset && !ref.cropOffset.equals(0) ||
        ref.traversal!==undefined || visible.notes.get(edit.noteIds[i]!)?.view.duration!==native.notes.get(ref.localId)?.view.duration))
      throw new ScoreError('invalid-edit','Open the score source to edit a cropped or repeated passage.');
  }
  if (routed.type === 'insert-event') {
    const pos = routed.position, offset = rational(pos.offset);
    const sourceId = refs[0]!.sourceId, clock = projection.sourceClock(sourceId);
    const measure = clock.measureMap.get(measureKey(pos.partId, pos.measureIndex))!;
    const following = clock.measureMap.get(measureKey(pos.partId, pos.measureIndex + 1));
    const next = offset.equals(measure.span) && following && clock.start(following).equals(clock.start(measure).add(offset)) ? following : undefined;
    const command: typeof routed = { ...routed, placement: routed.placement ?? 'empty', position: { partId: pos.partId, staff: pos.staff, voice: pos.voice,
      measureIndex: next ? next.measureIndex : pos.measureIndex, offset: next ? '0' : offset.toFraction() } };
    return {routed:command, refs, entrySpan:projection.entrySpan(sourceId,command.position,command.duration,command.placement === 'overwrite')};
  }
  return {routed,refs,bindMembers(members) {
    const bound = written.type === 'transform-events' ? bindings.get(written.anchorNoteId) : undefined;
    const member = bound && members.get(bound);
    return translate(display => {
      const node = bindings.get(display)!;
      return members.get(node)?.id ?? node.localId;
    },member && anchor ? {...anchor,cropOffset:member.offset} : anchor);
  }};
}

/** Input positions and the strings requested by other visits are fixed at admission.
 * Only the pitch, fret and occupied strings are interpreted at execution. */
function pairedTabStrings(projection: ProjectNotation, edits: readonly ScoreEdit[], addresses: ProjectEditAddress[]) {
  interface Pair { pitches: {order:number;visit:string}[]; tabVisits:Set<string>; string?:number }
  const phases: Pair[] = [];
  const sources = new Map<string,Map<string,Pair>>();
  const hints = new Map<number,number>();
  if (!edits.some(edit => edit.type === 'set-tab')) return hints;
  for (const [order,edit] of edits.entries()) {
    const {routed,refs,entrySpan} = addresses[order]!, first = refs[0]!;
    if (edit.type !== 'set-pitch' && edit.type !== 'set-tab') {
      const rebar = routed.type === 'set-time-signature' ? routed.scope !== 'staff' :
        (routed.type === 'move-declaration' || routed.type === 'delete-declaration') &&
        projection.sourceDeclarations(first.sourceId).some(d => d.view.id === routed.declarationId && d.view.kind === 'time-signature' && d.view.staff === null);
      if (edit.type === 'set-staff-tuning' || rebar) sources.delete(first.sourceId);
      else if (edit.type === 'retrograde-events' || edit.type === 'scale-rhythm' || edit.type === 'set-duration' || edit.type === 'transform-events' || edit.type === 'split-event' || edit.type === 'delete-note') {
        for (const ref of refs) if (ref.sustainId) sources.get(ref.sourceId)?.delete(ref.sustainId);
      } else if (routed.type === 'insert-event' && routed.placement === 'overwrite') {
        // Overwrite owns the actual source sustains in its window.
        for (const sustain of entrySpan!.sustains) sources.get(first.sourceId)?.delete(sustain);
      }
      continue;
    }
    const source = sources.get(first.sourceId) ?? new Map<string,Pair>();
    sources.set(first.sourceId,source);
    const sustain = first.sustainId!, visit = edit.noteId;
    let pair = source.get(sustain);
    if (!pair) {
      pair = {pitches:[],tabVisits:new Set()};
      source.set(sustain,pair);
      phases.push(pair);
    }
    if (edit.type === 'set-pitch') pair.pitches.push({order,visit});
    else {
      pair.tabVisits.add(visit);
      pair.string = edit.string;
    }
  }
  for (const {string,tabVisits,pitches} of phases) {
    if (string === undefined) continue;
    for (const {order,visit} of pitches)
      if (tabVisits.size > 1 || !tabVisits.has(visit)) hints.set(order,string);
  }
  return hints;
}

function editBatch(projection: ProjectNotation, sourceId: string, source?: ProjectEditSource) {
  const operations: RoutedEdit[] = [];
  const touched = new Set<string>(), written = new Set<string>();
  let firstPending = 0, pendingRhythm = false;
  function flush() {
    for (; firstPending < operations.length; firstPending++) {
      const operation = operations[firstPending]!;
      if (source) {
        source.applyOne(operation.edit, feedback => acceptProjectFeedback(projection, sourceId, operation, feedback));
        operation.executed = true;
      }
    }
    written.clear();
    touched.clear();
    pendingRhythm = false;
  }
  return {
    operations, source, flush,
    before(edit: ScoreEdit, refs: ProjectNode[], visit: string) {
      if (edit.type === 'set-staff-tuning' || isScoreNotePerformanceEdit(edit) || pendingRhythm || refs.some(ref => touched.has(ref.sustainId ?? ref.localId)) ||
          edit.type === 'set-tab' && written.has(visit)) flush();
      if (edit.type === 'set-tab' || edit.type === 'set-pitch') written.add(visit);
    },
    after(edit: ScoreEdit, ids: Iterable<string> = []) {
      // Rhythm writes can recut an adjoining rest as well as their explicit operands.
      if (isDeclarationEdit(edit)) flush();
      else if (isRhythmEdit(edit)) pendingRhythm = true;
      else if (edit.type === 'delete-note' || edit.type === 'move-harmony' ||
          edit.type === 'update-annotation' || edit.type === 'delete-annotation')
        for (const id of ids) touched.add(id);
    },
  };
}

export function routeProjectEdits(projection: ProjectNotation, edits: readonly ProjectedEdit[], pitchView=projection.view.pitchView, candidate?: (id: string) => ProjectEditSource, layout?:Pick<ScoreLayout,'partIds'|'partSelections'>) {
  let visibleIndex: ReturnType<typeof indexScoreView> | undefined;
  let readOnlySymbols: ReadonlySet<string> | undefined;
  const addresses = edits.map(edit => {
    if ('insertion' in edit && edit.insertion) throw new ScoreError('invalid-edit','Open the score source to edit its timeline.');
    if (!readOnlySymbols && projection.view.generatedSymbolIds?.length && isAnnotationEdit(edit)) {
      visibleIndex ??= indexScoreView(projection.view,true);
      readOnlySymbols = new Set(visibleIndex.annotations.annotations.flatMap(({view}) => view.generated
        ? 'endpoints' in view ? view.endpoints.map(endpoint => endpoint.id) : [view.id] : []));
    }
    return addressEdit(projection,edit,readOnlySymbols);
  });
  const hints = pairedTabStrings(projection,edits,addresses);
  const visitScopes=new Map<string,ReturnType<typeof visitLayoutScope>>();
  function nativeScope(node:ProjectNode) {
    if (!layout) return;
    let scope=visitScopes.get(node.occurrenceId);
    if (!scope) {
      scope=visitLayoutScope(layout,projection,node.occurrenceId,node.sourceId);
      visitScopes.set(node.occurrenceId,scope);
    }
    return scope;
  }
  const batches = new Map<string, ReturnType<typeof editBatch>>();
  const durationClaims = new Map<string, { occurrence: string; operation: RoutedEdit; durationNote:string; scopes?:ReturnType<typeof aliasLayoutScopes> }>();
  function batchFor(sourceId: string) {
    let batch = batches.get(sourceId);
    if (!batch) {
      batch = editBatch(projection, sourceId, candidate?.(sourceId));
      batches.set(sourceId, batch);
    }
    return batch;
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
    const groups = new Map<string, RoutedEdit & { edit: typeof edit & {durationScopes?:DurationMemberScopes} }>();
    const selected = new Map<string, Set<string>>();
    for (const [member, id] of edit.noteIds.entries()) {
      const node = projection.resolve(id);
      if (!node.sustainId) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
      const visit=visitKey(node), seen = selected.get(visit) ?? new Set<string>();
      if (seen.has(node.sustainId)) continue;
      seen.add(node.sustainId); selected.set(visit, seen);
      claimSustain(node, node.sustainId, 'used');
      const key = JSON.stringify([node.sourceId, node.sustainId]), previous = durationClaims.get(key);
      const scope=layout?.partSelections && nativeScope(node);
      let operation: RoutedEdit, durationNote: string;
      if (previous && previous.occurrence !== visit) {
        if (previous.operation.edit.type !== 'set-duration' || !isDeepStrictEqual(previous.operation.edit.duration, edit.duration)) conflict();
        operation = previous.operation;
        durationNote = previous.durationNote;
        if (scope) previous.scopes!.add(scope);
      } else {
        const batch = batchFor(node.sourceId);
        let group = groups.get(node.sourceId);
        if (!group) {
          const refs = addresses[order]!.refs.filter(ref => ref.sourceId === node.sourceId);
          batch.before(edit,refs,visit);
          group = { edit: { type:'set-duration', duration:edit.duration, noteIds:[], ...(scope && {durationScopes:new Map()}) }, views: [] };
          groups.set(node.sourceId, group); batch.operations.push(group);
        }
        const member = batch.source?.noteMember(node);
        if (batch.source && !member) throw new ScoreError('missing-note','The selected note is no longer in this score.');
        durationNote = member?.id ?? node.localId;
        if (previous?.operation !== group) group.edit.noteIds.push(durationNote);
        operation = group;
        const scopes=scope && aliasLayoutScopes(scope);
        if (scopes) group.edit.durationScopes!.set(durationNote,scopes);
        durationClaims.set(key, { occurrence: visit, operation, durationNote, ...(scopes && {scopes}) });
      }
      operation.views.push({ occurrence: node.occurrenceId, order, member, durationNote, ...(node.fragmentId ? {fragments:[node.fragmentId]} : {}), ...(node.traversal === undefined ? {} : { traversal:node.traversal }) });
    }
    for (const sourceId of groups.keys()) batchFor(sourceId).after(edit);
  }
  const properties: FieldClaims = new Map();
  function assign(node: ProjectNode, target: string, fields: [string, unknown][], visit = visitKey(node)) {
    for (const [field,value] of fields) claimField(properties,JSON.stringify([node.sourceId,target,field]),value,visit);
  }
  for (const {routed,refs} of addresses) {
    if (routed.type === 'update-annotation' && routed.change.kind === 'harmony')
      assign(refs[0]!,routed.annotationId,harmonyFields(resolveHarmonyWrite(routed.change),true));
  }
  function withHarmonySpelling(command: ScoreEdit, node: ProjectNode, visit: string): ScoreEdit {
    if (command.type !== 'update-annotation' || command.change.kind !== 'harmony') return command;
    const {annotationId} = command, initial = resolveHarmonyWrite(command.change);
    let coordinated = initial;
    function claim(name: keyof HarmonySpelling) {
      return properties.get(JSON.stringify([node.sourceId,annotationId,initial.chordIndex + ':' + name]));
    }
    function otherVisit(field: ReturnType<typeof claim>): boolean {
      return !!field && (field.visits.size > 1 || !field.visits.has(visit));
    }
    function shared<K extends keyof HarmonySpelling>(name: K, related?: keyof HarmonySpelling): HarmonySpelling[K] | undefined {
      const field = claim(name);
      return field && (otherVisit(field) || related && otherVisit(claim(related))) ? field.value as HarmonySpelling[K] : undefined;
    }
    if (coordinated.numeral?.text === undefined && (coordinated.numeral?.value !== undefined || coordinated.kindValue !== undefined)) {
      const text = shared('numeral:text');
      if (text !== undefined) coordinated = {...coordinated,numeral:{...coordinated.numeral,text}};
    }
    if (coordinated.inversionText === undefined && (coordinated.inversion !== undefined || coordinated.kindValue !== undefined)) {
      const text = shared('inversionText');
      if (text !== undefined) coordinated = {...coordinated,inversionText:text};
    }
    // An explicit figure requires its numeric carrier, whichever visit supplied the pair.
    if (coordinated.inversion === undefined && coordinated.inversionText != null) {
      const value = shared('inversion','inversionText');
      if (value !== undefined) coordinated = {...coordinated,inversion:value};
    }
    if (coordinated.kindText === undefined && (coordinated.kindValue !== undefined || coordinated.degrees !== undefined)) {
      const text = shared('kindText');
      if (text !== undefined) coordinated = {...coordinated,kindText:text};
    }
    return coordinated === initial ? command : {...command,change:coordinated};
  }
  function meterPosition<T extends {partId:string;measureIndex:number;offset:string;staff?:number|null}>(node:ProjectNode,position:T):T {
    const clock=projection.sourceClock(node.sourceId);
    if (position.staff != null) {
      const target = staffMeterPosition(clock,position);
      const part = projection.displayId(node.occurrenceId,target.partId,node.traversal)!;
      const bar = clock.measureMap.get(measureKey(target.partId,target.measureIndex))!;
      // The normalized downbeat must still belong to this visit, including an unpadded Clip tail.
      if (!projection.measures.display(node.occurrenceId,part,target.measureIndex,target.offset,node.traversal,bar.span.equals(0)))
        throw new ScoreError('invalid-edit','Choose a declaration position within the measure.');
      return target;
    }
    const bar=clock.measureMap.get(measureKey(position.partId,position.measureIndex))!;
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
        const {position} = command;
        assign(primary,declarationKey,[['present',true],['position',position]]);
        assign(primary,declarationSlot(byId.view.kind,position),[['occupant',declarationKey]]);
      }
    } else {
      const position = { partId:command.partId, staff:command.staff ?? null, measureIndex:command.measureIndex, offset:command.offset };
      const kind = command.type === 'set-time-signature' ? 'time-signature' : command.type === 'set-clef' ? 'clef' : 'key-signature', slot = declarationSlot(kind,position);
      let existing=byId;
      if(!existing && command.declarationId)throw new ScoreError('invalid-edit','Choose a declaration in the current score.');
      if(!existing && kind==='time-signature') {
        const clock=projection.sourceClock(primary.sourceId);
        const beat=(p:ScoreDeclarationPosition)=>clock.start(clock.measureMap.get(measureKey(p.partId,p.measureIndex))!).add(p.offset);
        const at=position.staff===null ? beat(position) : undefined;
        existing=declarations.findLast(({view})=>view.kind===kind && view.staff===position.staff && view.partId===position.partId &&
          (at ? beat(view).equals(at) : matchesDeclarationPosition(staffMeterPosition(clock,view),kind,position)));
      } else existing??=declarations.findLast(d=>matchesDeclarationPosition(d.view,kind,position));
      if (projection.timing?.meter && command.type==='set-time-signature') {
        const local = existing ? existing.view.kind==='time-signature' && existing.view.value?.independentBarlines &&
          projection.displayId(primary.occurrenceId,existing.view.id,primary.traversal,true) : command.independentBarlines;
        if (!local) throw new ScoreError('invalid-edit','Open the source to edit its local timing or choose a project timing event.');
      }
      declarationKey = existing?.view.id ?? slot;
      if (!existing) assign(primary,slot,[['occupant',declarationKey]]);
      assign(primary,declarationKey,[['present',true],['position',position]]);
      if (command.type === 'set-clef') {
        assign(primary,declarationKey,[['clef',command.clef]]);
        if (command.octaveChange !== undefined) assign(primary,declarationKey,[['octaveChange',command.octaveChange]]);
      } else if (command.type === 'set-time-signature') {
        assign(primary,declarationKey,[['groups',command.groups]]);
        if(command.independentBarlines!==undefined)assign(primary,declarationKey,[['independentBarlines',command.independentBarlines]]);
        if(command.pickup!==undefined)assign(primary,declarationKey,[['pickup',command.pickup]]);
        if(command.symbol!==undefined)assign(primary,declarationKey,[['symbol',command.symbol]]);
      } else assign(primary,declarationKey,[['fifths',command.fifths],['mode',command.mode]]);
    }
    return declarationKey;
  }
  const entries = new Map<string, { visit: string; start: Fraction; end: Fraction; sustains: ReadonlySet<string>; placement: 'empty' | 'overwrite'; staff: number; value: unknown }[]>();
  const insertCounts = new Map<string, number>();
  const aliases = new Map<string, { visits: Set<string>; value: unknown; operation: RoutedEdit; scopes?:ReturnType<typeof aliasLayoutScopes>; chordSpelling?: readonly (string | number)[] }>();
  function route(edit: ScoreEdit, order: number, {routed,refs,bindMembers,entrySpan}: ProjectEditAddress) {
    for (const node of refs) {
      if (node.sustainId) claimSustain(node, node.sustainId, edit.type === 'delete-note' ? 'deleted' : 'used');
      if (node.markingSustains) for (const sustain of node.markingSustains) claimSustain(node, sustain, 'used');
    }
    const fragments=refs.flatMap(ref=>ref.fragmentId?[ref.fragmentId]:[]);
    const primary = refs[0]!;
    const insertFigure = routed.type === 'insert-annotation' && routed.annotation.kind === 'figured-bass';
    if (insertFigure) {
      const target = projection.sourceNativeIndex(primary.sourceId).index.notes.get(primary.localId);
      if (target?.view.chord) {
        const head = projection.displayId(primary.occurrenceId,target.chordLeaderId,primary.traversal,true);
        const source = head ? projection.sourceNode(head) : undefined;
        if (!source?.sustainId) throw new ScoreError('invalid-edit','Open the score source to edit this projected symbol.');
        claimSustain(primary,source.sustainId,'used');
      }
    }
    const view = { occurrence: primary.occurrenceId, order, ...('noteId' in routed || insertFigure ? {noteTarget:primary} : {}),
      ...(fragments.length ? {fragments}:{}), ...(primary.traversal === undefined ? {} : { traversal:primary.traversal }) };
    const visit = edit.type === 'set-pitch' || edit.type === 'set-tab' || edit.type === 'set-unpitched' || edit.type === 'add-chord-note' ? edit.noteId : visitKey(primary);
    const batch = batchFor(primary.sourceId);
    const {source,operations} = batch;
    batch.before(routed, refs, visit);
    const members = new Map<ProjectNode,{id:string;offset:Fraction}>();
    let relocated = false;
    if (source) for (const ref of refs) if (ref.sustainId) {
      const member = source.noteMember(ref);
      if (!member) throw new ScoreError('missing-note','The selected note is no longer in this score.');
      members.set(ref,member);
      if (member.id !== ref.localId || !member.offset.equals(ref.cropOffset ?? 0)) relocated = true;
    }
    const memberId = (ref: ProjectNode) => members.get(ref)?.id ?? ref.localId;
    let command = relocated && bindMembers ? bindMembers(members) : routed;
    if(routed.type==='set-time-signature')command=meterPosition(primary,routed);
    else if(routed.type==='move-declaration' && projection.sourceDeclarations(primary.sourceId).some(d=>d.view.id===routed.declarationId && d.view.kind==='time-signature'))
      command={...routed,position:meterPosition(primary,routed.position)};
    if (command.type === 'insert-event' && edit.type === 'insert-event') {
      const { start, end, sustains } = entrySpan!;
      if (command.placement === 'overwrite') {
        for (const sustain of sustains) claimSustain(primary,sustain,'overwritten');
      }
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
    }
    const { document: sourceDocument, index: nativeIndex } = source?.readNotation() ?? projection.sourceNativeIndex(primary.sourceId);
    // Only native notation participates in field claims and equality across visits.
    const {layoutScope:requestedScope,...notation}=command as LayoutRoutedEdit;
    const scope=requestedScope && nativeScope(primary);
    command=notation;
    const originalCommand = command;
    const positioned = source?.position(command);
    if (positioned) command = positioned.edit;
    if (command.type === 'set-staff-tuning') {
      source?.claimTuning(command,visit);
      operations.push({ edit: command, views: [view] });
      batch.flush();
      return;
    }
    if (command.type === 'set-beaming' && edit.type === 'set-beaming') {
      visibleIndex ??= indexScoreView(projection.view,true);
      const admitted = projection.sourceNativeIndex(primary.sourceId).index;
      // Project barlines can differ from the source. Only complete heads map back to its written stems.
      if (edit.noteIds.some((id, i) => {
        const ref = refs[i]!, note = visibleIndex!.notes.get(id), native = admitted.notes.get(ref.localId);
        return !note || !native || ref.cropOffset && !ref.cropOffset.equals(0) || note.view.duration !== native.view.duration;
      })) throw new ScoreError('invalid-edit','Open the score source to edit beams across a projected boundary.');
      const carrier = (id:string) => nativeIndex.notes.get(id)?.chordLeaderId ?? id;
      const targets = [...new Set(command.noteIds.map(carrier))].sort();
      const boundary = 'beforeNoteId' in command.change ? carrier(command.change.beforeNoteId) : undefined;
      for (const target of targets) assign(primary,target,[['beaming',[targets,command.change.kind,boundary]]],JSON.stringify([primary.occurrenceId,primary.traversal]));
    }
    if (command.type==='transform-events') {
      const offsets=refs.flatMap(n=>{
        const at=n.sustainId && projection.visibleSustainStart(n);
        return at && !at.equals(0)?[{noteId:memberId(n),offset:at.toFraction()}]:[];
      });
      if (offsets.length) {
        const transform:import('./event-transform-plan.js').RoutedTransform={...command,visibleSustainOffsets:offsets};
        command=transform;
      }
    }
    const nativeNote = nativeIndex.notes.get(memberId(primary));
    const offset = members.get(primary)?.offset ?? primary.cropOffset;
    const segment = offset && !offset.equals(0) && nativeNote && source
      ? croppedPitchContext(source.currentClock(), nativeNote, offset)
      : !source && 'noteId' in edit ? projection.pitchContext.segments.get(edit.noteId) : undefined;
    function invalidFingering(): never {
      const ordinal = projection.sources.findIndex(source => source.id === primary.sourceId);
      throw new ScoreError('invalid-edit', uiMessage('Choose another string and fret, or edit source {number}, {position}, staff {staff} ({source}).', {
        number: ordinal + 1, source: projection.sources[ordinal]!.title || uiMessage('Untitled score'),
        position: printedBeat(nativeIndex, noteViewPosition(nativeIndex.view, nativeNote!.view)), staff: nativeNote!.view.staff,
      }));
    }
    const tab = command.type === 'set-tab' ? command : command.type === 'add-chord-note' && command.input.kind === 'tab' ? command.input : undefined;
    if (segment && tab) {
      const fret = fragmentAttackFret(segment, tab.string, tab.fret) ?? invalidFingering();
      if (command.type === 'set-tab') command = {...command, fret};
      else if (command.type === 'add-chord-note' && command.input.kind === 'tab') command = {...command, input: {...command.input, fret}};
    }
    if (offset && !offset.equals(0) && (command.type==='set-pitch' || command.type==='add-chord-note' && command.input.kind==='pitched')) {
      const sourceEdit:RoutedPitchEdit={...command,sourcePitchOffset:offset.toFraction()};
      command=sourceEdit;
    }
    // Read sounding values at candidate coordinates; compare the normalized edit at its requested address.
    const native = nativePitchEdit(sourceDocument,command,pitchView,nativeIndex);
    const nativeCommand = positioned?.forClaims(native) ?? native;
    if (segment && nativeCommand.type === 'add-chord-note' && nativeCommand.input.kind === 'pitched' && nativeCommand.input.string !== undefined) {
      const {string} = nativeCommand.input, sounding = noteInputSoundingPitch(nativeNote!, nativeCommand.input);
      if (fretForPitch(segment.fragment.tuning?.[string - 1], sounding) === undefined || fretForPitch(segment.attack.tuning?.[string - 1], sounding) === undefined)
        invalidFingering();
    }
    // Written markings belong to a segment. Note properties and chord edits can own the complete sustain.
    const sustained = ['set-cue', 'set-unpitched', 'set-pitch', 'set-tab', 'add-chord-note', 'delete-note', 'split-event', 'set-duration'].includes(command.type);
    const declarationKey = isDeclarationEdit(nativeCommand) ? claimDeclaration(nativeCommand,primary) : undefined;
    const operands = command.type === 'set-unpitched' || command.type === 'set-pitch' || command.type === 'set-tab' || command.type === 'add-chord-note' || command.type === 'insert-event' ? [primary] : refs;
    const targets = isScoreNotePerformanceEdit(command) && source ? [source.velocityMembers(command.noteId, command.type)[0]!.view.id] : command.type==='set-time-signature' ? [declarationKey!] : operands.map(ref => sustained ? ref.sustainId ?? ref.localId : memberId(ref));
    if (command.type==='update-annotation' || command.type==='delete-annotation') assign(primary,targets[0]!,[['present',command.type==='update-annotation']]);
    const fields = assignedFields(nativeCommand, nativeNote);
    if (fields) assign(primary, targets[0]!, fields, visit);
    // Each visit appends a sequence to the same native chord, whichever tone was selected.
    const figure = nativeCommand.type === 'insert-annotation' && nativeCommand.annotation.kind === 'figured-bass' ? nativeCommand.annotation : undefined;
    const insertKey = figure?.kind ?? harmonyInsertKey(nativeCommand) ?? directionInsertKey(nativeCommand);
    let value: unknown = nativeCommand.type==='set-time-signature' ? {...nativeCommand,declarationId:declarationKey} : nativeCommand;
    if (figure && nativeNote) {
      targets[0] = nativeNote.chordLeaderId;
      value = [figure.figures, figure.duration == null ? null : rational(figure.duration).toFraction(),
        figure.placement, figure.parentheses ?? false, figure.visible ?? true, figure.relativeX ?? null, figure.relativeY ?? null];
    } else if (nativeCommand.type === 'insert-annotation' && nativeCommand.annotation.kind === 'harmony')
      value = [insertKey, nativeCommand.annotation.frame ?? null, nativeCommand.annotation.printFrame ?? true,
        nativeCommand.annotation.relativeX ?? null, nativeCommand.annotation.relativeY ?? null];
    if (native.type === 'insert-event' && nativeCommand.type === 'insert-event') {
      if (native.content.kind === 'chord') {
        let context: ReturnType<typeof pitchPosition> | undefined;
        const notes = native.content.notes.map(input => {
          if (input.kind === 'unpitched') return input;
          context ??= pitchPosition(nativeIndex,native.position,true);
          const {sounding,pitch} = entryNotePitch(context,input);
          return {sounding,string:input.string,instrumentId:input.instrumentId,spelling:[pitch.step,pitch.alter ?? 0,pitch.octave]};
        });
        value = {...nativeCommand,content:{...native.content,notes}};
      }
      const {start,end,sustains} = entrySpan!, {position:pos,placement = 'empty'} = nativeCommand;
      const lane = JSON.stringify([primary.sourceId,pos.partId,pos.voice]);
      const claims = entries.get(lane) ?? [];
      for (const prior of claims) if (prior.visit !== visit && (prior.placement === 'overwrite' || placement === 'overwrite') &&
          start.compare(prior.end) < 0 && end.compare(prior.start) > 0 &&
          (pos.staff === prior.staff || [...sustains].some(id => prior.sustains.has(id))) &&
          !isDeepStrictEqual(prior.value,value)) conflict();
      claims.push({visit,start,end,sustains,placement,staff:pos.staff,value});
      entries.set(lane,claims);
    }
    if ((sustained || isScoreNotePerformanceEdit(nativeCommand)) && 'noteId' in nativeCommand) value = { ...nativeCommand, noteId: targets[0]! };
    if (nativeCommand.type === 'set-tab') value = fields;
    let chordSpelling: readonly (string | number)[] | undefined;
    if (nativeCommand.type === 'add-chord-note' && nativeNote) {
      const input = nativeCommand.input;
      value = input.kind === 'unpitched' ? input : { string: input.string, instrumentId: input.instrumentId, sounding: noteInputSoundingPitch(nativeNote, input) };
      if (input.kind === 'pitched') chordSpelling = [input.pitch.step, input.pitch.alter ?? 0, input.pitch.octave];
    }
    let insertOrdinal: number | undefined;
    if (command.type === 'add-chord-note' || insertKey !== undefined) {
      const sequence = JSON.stringify([primary.sourceId, targets, visit, insertKey]);
      insertOrdinal = insertCounts.get(sequence) ?? 0;
      insertCounts.set(sequence, insertOrdinal + 1);
    }
    const key = JSON.stringify([primary.sourceId, command.type, targets, insertOrdinal,
      originalCommand.type === 'set-lyric' ? originalCommand.verse : originalCommand.type === 'set-articulation' ? originalCommand.articulation : declarationKey ?? (
      originalCommand.type === 'insert-event' || originalCommand.type === 'create-tuplet' ? originalCommand.position :
      originalCommand.type === 'insert-annotation' ? insertKey ?? originalCommand.annotation : null)]);
    const prior = aliases.get(key);
    if (prior && (prior.visits.size > 1 || !prior.visits.has(visit)) && (!fields && declarationKey === undefined || isDeepStrictEqual(value, prior.value))) {
      if (!isDeepStrictEqual(value, prior.value)) conflict();
      if (scope) prior.scopes?.add(scope);
      if (chordSpelling) {
        if (prior.chordSpelling && !isDeepStrictEqual(chordSpelling, prior.chordSpelling)) conflict();
        if (!prior.chordSpelling) {
          prior.chordSpelling = chordSpelling;
          if (!prior.operation.executed) prior.operation.edit = {...command,...(prior.scopes && {layoutScope:prior.scopes})};
        }
      }
      const previous = prior.operation.edit;
      if (prior.operation.executed && native.type === 'insert-event' && native.content.kind === 'chord' &&
          native.content.notes.some(input => input.kind !== 'unpitched' && input.string !== undefined) && source) {
        batch.flush();
        if (!source.entryUsesStrings(prior.operation.feedback!.selection,entrySpan!.start,native.content.notes)) conflict();
      }
      if (prior.operation.executed && command.type === 'add-chord-note' && source) {
        batch.flush();
        source.applyChordAlias(prior.operation.feedback!.selection, command, primary);
      }
      if (!prior.operation.executed && previous.type === 'set-tab' && command.type === 'set-tab' && nativeNote?.tuning?.[command.string - 1] !== undefined &&
          nativeIndex.notes.get(previous.noteId)?.tuning?.[previous.string - 1] === undefined) prior.operation.edit = {...command,...(prior.scopes && {layoutScope:prior.scopes})};
      prior.visits.add(visit);
      if (prior.operation.executed && command.type === 'set-tab') {
        operations.push({edit: {...command,...(scope && {layoutScope:scope})}, views: [view]});
      } else {
        prior.operation.views.push(view);
        if (prior.operation.feedback) acceptProjectFeedback(projection, primary.sourceId, prior.operation, prior.operation.feedback);
      }
      return;
    }
    const string = hints.get(order);
    const scopes=scope && aliasLayoutScopes(scope);
    const nativeEdit=string!==undefined ? {...command,requestedTabString:string} : withHarmonySpelling(command,primary,visit);
    const operation={edit:scopes ? {...nativeEdit,layoutScope:scopes} : nativeEdit,views:[view]};
    aliases.set(key, { visits: new Set([visit]), value, operation, ...(scopes && {scopes}), ...(chordSpelling ? { chordSpelling } : {}) });
    operations.push(operation);
    batch.after(command,refs.map(ref => ref.sustainId ?? ref.localId));
  }
  for (const [order, edit] of edits.entries()) {
    if (edit.type === 'set-duration') duration(edit, order);
    else route(edit,order,addresses[order]!);
  }
  for (const batch of batches.values()) batch.flush();
  return new Map([...batches].map(([id,batch]) => [id,batch.operations]));

}
