import type { LayoutScope } from './layout-edit-scope.js';
import { checkLayoutAnnotation, type LayoutRoutedEdit } from './layout-selection-edits.js';
import { migrateLayoutStaves } from './layout-selection-state.js';
import { retainStaffRecordings } from './staff-structure-recordings.js';
import { changeScoreStaff } from './staff-structure.js';
import { mapStaffNumber, type ScoreStaffChange } from './staff-structure-types.js';
import { reconcileControlTracks } from './notation-control-tracks.js';
import { leafLayoutTime, type LayoutTimeChange } from './layout-time.js';
import { harmonyGroups } from './annotation-index.js';
import { numeralMeaning, requireNumeralKey } from './harmony-numeral.js';
import type { AuthoredNumeral } from './harmony-write.js';
import { applyVoiceDistribution } from './voice-distribution.js';
import { exchangeVoices } from './voice-exchange.js';
import { nativeReviewChanges, type NativeReviewChange } from './review-comments.js';
import type { InstrumentDefinitions } from './instrument-definition.js';
import { editBeaming } from './manual-beaming.js';
import { writeInstrumentChange } from './instrument-change.js';
import { writeStaffRole } from './staff-role.js';
import { writeStaffTuning } from './staff-tuning-write.js';
import { refingerStaff } from './staff-tuning-fingering.js';
import { nativePitchEdit, pitchPosition, staffKeyEdits } from './layout-pitch-edits.js';
import { isDistributionEdit, type ScorePitchView } from './types.js';
import { layoutWordLookup } from './layout-words.js';
import { layoutPartMeasures, pruneLayouts } from './layouts.js';
import { applyTimeEdit, isTimeEdit } from './time-edit.js';
import { captureOverwriteMarks } from './event-transform-xml.js';
import { preserveOverwriteReferences, inspectEntryWindow, retireOverwriteTremolos, reconcileOverwriteSpans } from './overwrite-entry.js';
import { validateRestoredSoundTies, validateTiePlaybackRoute } from './tie-playback-routes.js';
import { measureMemberChanges, type RetainedNotesObserver } from './retained-note-segments.js';
import { applyStaffMeter } from './staff-meter.js';
import { applyMeterEdit } from './meter-edit.js';
import { applyDeclarationEdit, isDeclarationEdit } from './declaration-edit.js';
import { mixedXmlParts } from './mixed-parts.js';
import Fraction from 'fraction.js';
import { projectedMeterMaps } from './meter-projection.js';
import { deleteScorePart } from './delete-part.js';
import { applyStructureEdit, isStructureEdit } from './structure.js';
import { selectScoreClipboard } from './clipboard-fragment.js';
import type { ScorePasteCue } from './clipboard-cue.js';
import { pasteScoreFragment, type ClipboardLaneMapping } from './clipboard-paste.js';
import { applyAnnotationEdit, isAnnotationEdit, tieEditNotes } from './annotations.js';
import { captureNoteSpans, reconcileRemovedNoteSpans } from './annotation-spans.js';
import { createClipScoreTransaction } from './clip-sync.js';
import { cloneJsonValue } from '../model/json-clone.js';
import type { RhythmEffect, LeafEditFeedback } from './rhythm-edit.js';
import { markedTuplets } from './rhythm-tuplets.js';
import { addWrittenRoute, createSourceScoreTransaction, type RecordingRouteImpact } from './source-sync.js';
import { playbackBindingKey } from './playback-bindings.js';
import { finishPlayback } from './finish-playback.js';
import { recordingAdmissionSteps, recordingControlSends } from './midi-export-mixed.js';
import { localGroupBindings } from './performance-groups.js';
import { createMidiScoreTransaction } from './midi-sync.js';
import { snapshotScoreDocument } from './snapshot.js';
import { indexMusicXml } from './index.js';
import { parseMusicXml, serializeMusicXml } from './xml.js';
import { NOTE_PLAYBACK_FIELDS, writeNotePlayback, type NotePlaybackPatch } from './note-playback.js';
import { isScoreNotePerformanceEdit, ScoreError, type ScoreNotePerformanceEdit, type ScoreVelocityEdit } from './types.js';
import { scoreReleaseTargets } from './note-release-velocity.js';
import { noteVelocityValue, playbackDynamicValue, velocityToSoundDynamics } from './playback-note.js';
import type { ScoreDocument, ScoreEdit, ScoreEditResult, ScoreEditResultWithFeedback, ScorePasteTarget, ScoreStructureEdit } from './types.js';

type RecordingObserver = (impact: RecordingRouteImpact) => void;

/** Project edits are checked by their owner after placement, filtering and time-window projection. */
function checkRecordingRoutes(document: ScoreDocument, candidate: ScoreDocument, impact: RecordingRouteImpact, onImpact?: RecordingObserver) {
  if (onImpact) onImpact(impact);
  else finishPlayback(recordingAdmissionSteps(document, candidate, [impact]));
}

/** Keep the notation and all performance backends in one unpublished transaction. */
export function beginLeafScoreEdits(document: ScoreDocument, pitchView?: ScorePitchView, changes?: { retained: RetainedNotesObserver; rebar(): void }, definitions?: InstrumentDefinitions, externalReview?:NativeReviewChange,layoutTime?:LayoutTimeChange) {
  const next = parseMusicXml(document.xml);
  const working = cloneJsonValue(document);
  const ownReview=nativeReviewChanges(working.reviewComments), review=externalReview??ownReview?.forSource();
  const retained=changes&&review?(notes:Parameters<RetainedNotesObserver>[0])=>{changes.retained(notes);review.retained(notes);}:changes?.retained??review?.retained;
  const backends = working.groups.map(group => {
    const bindings = localGroupBindings(working.bindings,group.id);
    return group.kind === 'midi'
      ? createMidiScoreTransaction(group,bindings,next)
      : createClipScoreTransaction(group,bindings);
  });
  const defaults = new Map(working.defaults.map(value => [value.partId, value.groupId]));
  const sourceTransaction = createSourceScoreTransaction(backends, defaults, working, pitchView, review, leafLayoutTime(working,layoutTime));
  const staffChanges: ScoreStaffChange[] = [];
  const instrumentParts = new Set<string>();
  let hasFeedback = false;
  let annotationSelection: string | undefined, declarationSelection: string | undefined;
  const removedNoteIds = new Set<string>();
  const retainedSelection = new Set<string>();
  const authoredNumerals = new Map<string, Map<number, string | null>>();
  const recordNumeral: AuthoredNumeral = (harmony, group, _numeral, original) => {
    const id = harmony.getAttribute('id')!, groups = authoredNumerals.get(id) ?? new Map<number, string | null>();
    if (!groups.has(group)) groups.set(group, original);
    authoredNumerals.set(id, groups);
  };
  let effect: RhythmEffect = { removedNoteIds: [], sustains: [], selection: [] };
  let indexed: ReturnType<typeof indexMusicXml> | undefined;
  function readNotation() {
    return { document: next, index: indexed ??= indexMusicXml(next) };
  }
  let velocityTargets: ReturnType<typeof sourceTransaction.velocityTargets> | undefined;
  const attacks = new Map<import('@xmldom/xmldom').Element, number | null>();
  let hasSilentDynamics: boolean | undefined;
  function canReviveAttack(note: import('./index.js').IndexedScoreNote, value: number | null) {
    const raw = note.element.getAttribute('dynamics');
    if (raw !== null) return playbackDynamicValue(raw) === 0;
    if (value === null) return false;
    return hasSilentDynamics ??= Array.from(next.getElementsByTagNameNS(next.documentElement!.namespaceURI, 'sound'))
      .some(sound => sound.hasAttribute('dynamics') && playbackDynamicValue(sound.getAttribute('dynamics')!) === 0);
  }
  let releaseTargets: ReturnType<typeof scoreReleaseTargets> | undefined;
  const releases = new Map<import('@xmldom/xmldom').Element, number | null>();
  const playbackClaims = new Map<import('@xmldom/xmldom').Element, NotePlaybackPatch>();
  function velocityMembers(id: string, type: ScoreNotePerformanceEdit['type']) {
    if (type === 'set-note-release-velocity') {
      releaseTargets ??= scoreReleaseTargets({
        ...working, ...sourceTransaction.finish(), xml: serializeMusicXml(next),
      }, readNotation().index);
      const ends = releaseTargets(id);
      if (!ends.length) throw new ScoreError('invalid-edit', 'Choose a playing note with an unambiguous sounding duration.');
      return ends;
    }
    velocityTargets ??= sourceTransaction.velocityTargets(readNotation().index);
    const members = velocityTargets.members(id);
    if (!members.length) throw new ScoreError('invalid-edit', 'Choose a playing note with an unambiguous sounding duration.');
    return members;
  }
  function applyNotation(visible: ScoreEdit, edit: Exclude<ScoreEdit, ScoreNotePerformanceEdit>, feedback?: (value: LeafEditFeedback) => void) {
    let beforeEdit = indexed;
    velocityTargets = undefined;
    releaseTargets = undefined;
    indexed = undefined;
    if (isStructureEdit(edit)) {
      retainedSelection.clear();
      if (edit.type === 'add-staff' || edit.type === 'delete-staff') {
        const currentDocument = () => ({...working,...sourceTransaction.finish(),xml:serializeMusicXml(next)});
        const recording = edit.type === 'delete-staff' && working.groups.length
          ? retainStaffRecordings(currentDocument(),beforeEdit ?? indexMusicXml(next),edit.partId,edit.staff) : undefined;
        sourceTransaction.structure(next,(groups,events) => {
          const parts = working.groups.length && edit.type === 'delete-staff' ? mixedXmlParts(beforeEdit ?? indexMusicXml(next),groups,working.groups,defaults).parts : undefined;
          const {change,removedNoteIds:removed} = changeScoreStaff(next,edit,events,parts,recording?.carryExpression);
          staffChanges.push(change);
          review?.staff(change);
          for (const id of removed) removedNoteIds.add(id);
          effect.selection = effect.selection.filter(id => !removed.has(id));
          if (effect.cursor?.partId === change.partId) {
            const staff = mapStaffNumber(change,effect.cursor.staff);
            if (staff === undefined) delete effect.cursor;
            else effect.cursor = {...effect.cursor,staff};
          }
          if (annotationSelection && !next.getElementById(annotationSelection)) annotationSelection = undefined;
          if (declarationSelection && !next.getElementById(declarationSelection)) declarationSelection = undefined;
        });
        recording?.verify(currentDocument(),indexMusicXml(next));
        return;
      }
      if (edit.type === 'set-instrument-change') {
        writeInstrumentChange(next, edit);
        instrumentParts.add(edit.position.partId);
        return;
      }
      if (edit.type === 'set-staff-role') {
        writeStaffRole(beforeEdit ?? indexMusicXml(next), edit);
        return;
      }
      if (edit.type === 'set-staff-tuning') {
        const before = beforeEdit ?? indexMusicXml(next);
        if (writeStaffTuning(before,edit)) refingerStaff(before,indexMusicXml(next),edit.position,sourceTransaction.sustainKeys);
        hasFeedback = true;
        annotationSelection = undefined; declarationSelection = undefined;
        effect = {removedNoteIds:[],sustains:[],selection:[]};
        feedback?.({ selection: [] });
        return;
      }
      if (isDeclarationEdit(edit)) {
        let result: import('./types.js').ScoreEditFeedback | undefined;
        const target = edit.type === 'move-declaration' || edit.type === 'delete-declaration'
          ? (beforeEdit ??= indexMusicXml(next)).declarations.find(d => d.view.id === edit.declarationId)?.view : undefined;
        if (edit.type === 'set-time-signature' || (edit.type === 'move-declaration' || edit.type === 'delete-declaration') && target?.kind === 'time-signature') {
          const local = edit.type === 'set-time-signature' ? edit.scope === 'staff' : target!.staff !== null;
          if (local) result = applyStaffMeter(beforeEdit ?? indexMusicXml(next), edit);
          else sourceTransaction.structure(next,()=>{
            const changed=applyMeterEdit(next,edit);
            working.meterPlayback='primary-part';
            result=changed.feedback;
            if (retained && changed.segments.length) retained(measureMemberChanges(changed.segments,readNotation().index));
            changes?.rebar();
            return changed.segments;
          });
        } else {
          const extra=edit.type==='set-key-signature' && visible.type==='set-key-signature'?staffKeyEdits(next,visible,edit,pitchView):[];
          result=applyDeclarationEdit(next,edit,pitchView);
          for (const staff of extra) applyDeclarationEdit(next,staff,pitchView);
        }
        if (result) {
          hasFeedback = true; annotationSelection = undefined; declarationSelection = result.declarationSelection;
          effect = { removedNoteIds: [], sustains: [], selection: [] }; feedback?.(result);
        }
        return;
      }
      if (edit.type === 'insert-measures') {
        const meters = working.meterProjections?.length ? projectedMeterMaps(serializeMusicXml(next)) : undefined;
        const inserted = sourceTransaction.insertMeasures(next,edit);
        if (working.meterProjections) working.meterProjections = working.meterProjections.map(value => {
          const present = new Set(meters?.get(value.partId)?.map(change=>JSON.stringify(change)));
          const changes = value.changes.filter(change=>present.has(JSON.stringify(change))).map(change=>({
            ...change, at: new Fraction(change.at).compare(inserted.boundaryBeat)>=0 ? new Fraction(change.at).add(inserted.durationBeats).toFraction() : change.at,
          }));
          return {...value,changes};
        });
        hasFeedback = true; annotationSelection = undefined; declarationSelection = undefined;
        effect = {removedNoteIds:[],sustains:[],selection:[],cursor:inserted.cursor}; return;
      }
      if (edit.type === 'delete-part') {
        const baseline = working.meterProjections?.find(value => value.partId === edit.partId);
        const currentMeters = baseline ? projectedMeterMaps(serializeMusicXml(next)) : undefined;
        const projectedMeter = !!baseline && !!currentMeters && JSON.stringify(currentMeters.get(edit.partId)) === JSON.stringify(baseline.changes);
        sourceTransaction.structure(next, bindings => {
          const bound = working.groups.length ? new Set(bindings.keys()) : new Set<string>();
          const parts = working.groups.length ? mixedXmlParts(indexMusicXml(next), bindings, working.groups, defaults).parts : undefined;
          return deleteScorePart(next, edit.partId, bound, parts, projectedMeter);
        });
        defaults.delete(edit.partId);
        working.defaults = working.defaults.filter(value => value.partId !== edit.partId);
        if (working.controlTracks) {
          working.controlTracks = working.controlTracks.filter(track => track.partId !== edit.partId);
          if (!working.controlTracks.length) delete working.controlTracks;
        }
        if (working.meterProjections) working.meterProjections = working.meterProjections.filter(value => value.partId !== edit.partId);
        for (const group of working.groups) if (group.kind === 'midi') {
          const position = group.parts.findIndex(value => value.partId === edit.partId);
          if (position >= 0) group.parts.splice(position, 1);
        }
        if (effect.cursor?.partId === edit.partId) { const { cursor: _cursor, ...rest } = effect; effect = rest; }
        const remaining = indexMusicXml(next);
        effect = { ...effect, selection: effect.selection.filter(id => remaining.notes.has(id)) };
        if (declarationSelection && !remaining.declarations.some(d => d.view.id === declarationSelection)) declarationSelection = undefined;
        if (annotationSelection && !remaining.annotations.annotations.some(value => value.view.id === annotationSelection) && !remaining.annotations.directions.some(value => value.view.id === annotationSelection)) annotationSelection = undefined;
        return;
      }
      const cursor = applyStructureEdit(next, edit, definitions);
      if (cursor) { hasFeedback = true; annotationSelection = undefined; declarationSelection = undefined; effect = { removedNoteIds: [], sustains: [], selection: [], cursor }; }
      return;
    }
    hasFeedback = true;
    annotationSelection = undefined; declarationSelection = undefined;
    if (edit.type === 'swap-voices' || isDistributionEdit(edit)) {
      retainedSelection.clear();
      const result = edit.type === 'swap-voices'
        ? exchangeVoices(next, edit, sourceTransaction.soundTieSource)
        : applyVoiceDistribution(next, edit, sourceTransaction.soundTieSource,
          partId => recordingControlSends({ format: working.format, version: working.version, revision: working.revision,
            defaults: working.defaults, ...sourceTransaction.finish(), xml: serializeMusicXml(next) }, partId));
      effect = { removedNoteIds: [], sustains: [], ...result };
      feedback?.(result); return;
    }
    if (edit.type === 'set-beaming') {
      retainedSelection.clear();
      const verify = preserveOverwriteReferences(next);
      editBeaming(indexMusicXml(next), edit);
      verify();
      effect = { removedNoteIds: [], sustains: [], selection: edit.noteIds };
      feedback?.({ selection: effect.selection }); return;
    }
    if (isAnnotationEdit(edit)) {
      retainedSelection.clear();
      const touched = tieEditNotes(next,edit);
      const marking = touched.length ? sourceTransaction.ties(next,touched,()=>applyAnnotationEdit(next,edit,recordNumeral)) : applyAnnotationEdit(next,edit,recordNumeral); annotationSelection = marking.annotationSelection;
      const layout=(edit as LayoutRoutedEdit).layoutScope;
      if (layout && marking.annotationSelection) checkLayoutAnnotation(layout,indexMusicXml(next),marking.annotationSelection);
      if(touched.length && marking.annotationSelection) validateTiePlaybackRoute(next,marking.annotationSelection,working.groups);
      feedback?.(marking);
      effect = { removedNoteIds: [], sustains: [], selection: marking.selection }; return;
    }
    const overwrite = edit.type === 'insert-event' && (edit.placement === 'overwrite' || !!edit.insertion);
    const verifyReferences = overwrite || edit.type === 'transform-events' && edit.mode === 'copy' ? preserveOverwriteReferences(next) : undefined;
    const beforeOverwrite = overwrite ? indexMusicXml(next) : undefined;
    const inspectMarks = beforeOverwrite && captureOverwriteMarks(beforeOverwrite);
    if (overwrite && beforeOverwrite && !(edit.type==='insert-event' && edit.insertion)) {
      const notation = beforeOverwrite;
      const measure = notation.measures.find(m => m.partId === edit.position.partId && m.measureIndex === edit.position.measureIndex);
      if (measure && notation.annotations.annotations.some(a => a.view.kind === 'paired-tremolo')) {
        const { tremolos } = inspectEntryWindow(notation, edit.position, edit.duration, true);
        retireOverwriteTremolos(next, tremolos);
      }
    }
    const noteSpans = edit.type === 'delete-note' || isTimeEdit(edit) || overwrite ? captureNoteSpans(next) : [];
    if (edit.type === 'delete-note' && removedNoteIds.has(edit.noteId) && !next.getElementById(edit.noteId)) return;
    effect = isTimeEdit(edit) ? applyTimeEdit(next,edit,sourceTransaction) : sourceTransaction.apply(next, edit, retained);
    if (effect.restoredSoundTies) validateRestoredSoundTies(next, effect.restoredSoundTies, working.groups);
    if (overwrite) reconcileOverwriteSpans(next, noteSpans);
    else if (noteSpans.length) reconcileRemovedNoteSpans(next, noteSpans);
    verifyReferences?.();
    const overwriteMarkPositions = inspectMarks?.(indexMusicXml(next));
    feedback?.({ selection: effect.selection, ...(effect.cursor ? { cursor: effect.cursor } : {}), ...(effect.tupletSelection ? { tupletSelection:effect.tupletSelection } : {}),
      ...(effect.retainsNoteTarget ? { retainsNoteTarget: true } : {}),
      ...(effect.byOriginalNote ? { byOriginalNote: effect.byOriginalNote } : {}), ...(overwriteMarkPositions?.length ? {overwriteMarkPositions} : {}) });
    if (effect.retainsNoteTarget) {
      for (const id of effect.selection) retainedSelection.add(id);
      effect.selection = [...retainedSelection];
    } else retainedSelection.clear();
    for (const id of effect.removedNoteIds) removedNoteIds.add(id);
  }
  function finish(onImpact?: RecordingObserver) {
    const finalIndex = indexMusicXml(next);
    if (authoredNumerals.size) for (const {view,element} of finalIndex.annotations.annotations) {
      const indices = authoredNumerals.get(view.id);
      if (!indices || view.kind !== 'harmony') continue;
      const groups = harmonyGroups(element), inherited = pitchPosition(finalIndex, view.position).key;
      for (const [i, original] of indices) if (original !== numeralMeaning(view.chords[i]!)) requireNumeralKey(groups[i]![0]!, inherited);
    }
    if (ownReview) working.reviewComments=ownReview.comments;
    const {groups,bindings} = sourceTransaction.finish();
    if (working.layouts) {
      const measures=layoutPartMeasures(next.documentElement!);
      if (staffChanges.length) working.layouts=migrateLayoutStaves(working.layouts,staffChanges,[...measures.keys()],id=>id,target=>target.partId);
      working.layouts=pruneLayouts(working.layouts,measures,layoutWordLookup(()=>finalIndex));
    }
    const assembled = { ...working, xml: serializeMusicXml(next), groups, bindings };
    if (instrumentParts.size) reconcileControlTracks(document, assembled, finalIndex);
    const candidate = snapshotScoreDocument(assembled);
    let impact = sourceTransaction.recordingRouteImpact(finalIndex, bindings, () => indexMusicXml(parseMusicXml(document.xml)));
    if (instrumentParts.size && document.xml !== candidate.xml) {
      impact ??= { beforeParts: new Set(), afterParts: new Set(), sources: new Set() };
      for (const id of instrumentParts) {
        impact.beforeParts.add(id);
        impact.afterParts.add(id);
      }
      const recorded = new Map(bindings.map(binding => [binding.noteId, binding.source]));
      for (const { view } of finalIndex.notes.values()) {
        if (!instrumentParts.has(view.partId) || view.kind !== 'pitched') continue;
        const source = recorded.get(view.id);
        if (source) impact.sources.add(playbackBindingKey(source.groupId, source.sourceId));
        else (impact.writtenNoteIds ??= new Set()).add(view.id);
      }
    }
    if (impact) checkRecordingRoutes(document, candidate, impact, onImpact);
    const tupletSelection = effect.tupletSelection && markedTuplets(finalIndex.notes.values()).get(effect.tupletSelection)?.view.id;
    return {
      document: candidate,
      ...(staffChanges.length ? {staffChanges} : {}),
      ...(hasFeedback ? {
        selection: effect.selection,
        ...(declarationSelection ? {declarationSelection} : {}),
        ...(annotationSelection ? {annotationSelection} : {}),
        ...(tupletSelection ? {tupletSelection} : {}),
        ...(effect.cursor ? {cursor:effect.cursor} : {}),
      } : {}),
    };
  }
  function apply(visible: ScoreEdit, feedback?: (value: LeafEditFeedback) => void) {
    const edit = isScoreNotePerformanceEdit(visible) ? visible : nativePitchEdit(next, visible, pitchView, indexed);
    if (isScoreNotePerformanceEdit(edit)) {
      const members = velocityMembers(edit.noteId, edit.type);
      if (edit.type === 'set-note-playback') {
        const fields = NOTE_PLAYBACK_FIELDS.filter(field => edit[field] !== undefined);
        if (!fields.length) throw new ScoreError('invalid-edit', 'Choose at least one note playback field.');
        const {type: _type, noteId: _id, ...patch} = edit;
        if (patch.muted === false || patch.muted === null)
          for (const member of members) sourceTransaction.trackActivation(member.view.id);
        for (const {element} of members) {
          const previous = playbackClaims.get(element);
          if (previous && fields.some(field => previous[field] !== undefined && previous[field] !== edit[field]))
            throw new ScoreError('invalid-edit', 'Choose one value per playback field for each sounding note.');
          writeNotePlayback(element, patch);
          playbackClaims.set(element, { ...previous, ...patch });
        }
      } else {
        applyVelocity(edit, members);
      }
      retainedSelection.add(edit.noteId);
      hasFeedback = true; annotationSelection = undefined; declarationSelection = undefined;
      effect = { removedNoteIds: [], sustains: [], selection: [...retainedSelection], retainsNoteTarget: true };
      feedback?.({ selection: [edit.noteId], retainsNoteTarget: true });
      return;
    }
    applyNotation(visible, edit, feedback);
    if (review) {
      // A later notation command can reuse a vacated note ID. Reconcile at each notation boundary.
      indexed = indexMusicXml(next);
      review.reconcile(indexed);
    }
  }
  function applyVelocity(edit: ScoreVelocityEdit, members: ReturnType<typeof velocityMembers>) {
    const claims = edit.type === 'set-note-velocity' ? attacks : releases;
    const value = edit.type === 'set-note-velocity' ? edit.velocity : edit.releaseVelocity;
    for (const {element} of members) {
      if (claims.has(element) && claims.get(element) !== value)
        throw new ScoreError('invalid-edit', 'Choose one velocity for each sounding note.');
      claims.set(element, value);
    }
    if (edit.type === 'set-note-velocity') {
      if (working.groups.length) for (const member of members) {
        if (canReviveAttack(member, value)) sourceTransaction.trackActivation(member.view.id);
      }
      velocityTargets!.write(members, value);
      releaseTargets = undefined;
    } else if (noteVelocityValue(members, 'end-dynamics') !== value) {
      for (const {element} of members) {
        if (value === null) element.removeAttribute('end-dynamics');
        else element.setAttribute('end-dynamics', velocityToSoundDynamics(value));
      }
    }
  }
  return { readNotation, velocityMembers, applyOne:apply, finish };
}

export function applyLeafScoreEdits(document: ScoreDocument, edits: readonly Exclude<ScoreEdit, ScoreStructureEdit>[]): ScoreEditResultWithFeedback;
export function applyLeafScoreEdits(document: ScoreDocument, edits: readonly ScoreEdit[], pitchView?: ScorePitchView, definitions?: InstrumentDefinitions, review?:NativeReviewChange,layoutTime?:LayoutTimeChange,onImpact?:RecordingObserver): ScoreEditResult;
export function applyLeafScoreEdits(document: ScoreDocument, edits: readonly ScoreEdit[], pitchView?: ScorePitchView, definitions?: InstrumentDefinitions, review?:NativeReviewChange,layoutTime?:LayoutTimeChange,onImpact?:RecordingObserver): ScoreEditResult {
  if (!edits.length) return { document: cloneJsonValue(document), selection: [] };
  const transaction = beginLeafScoreEdits(document, pitchView, undefined, definitions,review,layoutTime);
  for (const edit of edits) transaction.applyOne(edit);
  return transaction.finish(onImpact);
}

export function pasteLeafScoreClipboard(document: ScoreDocument, text: string, target: ScorePasteTarget, lanes: readonly ClipboardLaneMapping[] | undefined, cue?: ScorePasteCue,externalReview?:NativeReviewChange,layoutTime?:LayoutTimeChange,layout?:LayoutScope,onImpact?:RecordingObserver): ScoreEditResultWithFeedback {
  const next = parseMusicXml(document.xml), working = cloneJsonValue(document);
  const verifyReferences = preserveOverwriteReferences(next), inspectMarks = captureOverwriteMarks(indexMusicXml(next));
  const ownReview=nativeReviewChanges(working.reviewComments),review=externalReview??ownReview?.forSource();
  const feedback = pasteScoreFragment(next, working, text, target, lanes, cue,review,leafLayoutTime(working,layoutTime),layout);
  verifyReferences();
  const added = new Set(working.groups.slice(document.groups.length).map(group => group.id));
  const checkPaste = !cue && (added.size || working.defaults.length);
  let impact: RecordingRouteImpact | undefined;
  if (inspectMarks || working.layouts || review || checkPaste) {
    const finalIndex=indexMusicXml(next);
    if (checkPaste) {
      const affected: RecordingRouteImpact = {beforeParts:new Set(), afterParts:new Set(), sources:new Set()};
      const captured = new Set<string>();
      for (const {noteId, source} of working.bindings) if (added.has(source.groupId)) {
        captured.add(noteId);
        const note = finalIndex.notes.get(noteId)!;
        if (note.alternate || note.view.cue) continue;
        affected.afterParts.add(note.view.partId);
        affected.sources.add(playbackBindingKey(source.groupId, source.sourceId));
      }
      for (const id of feedback.selection) if (!captured.has(id)) addWrittenRoute(affected, finalIndex.notes.get(id)!);
      if (affected.afterParts.size) impact = affected;
    }
    review?.reconcile(finalIndex);
    if (ownReview) working.reviewComments=ownReview.comments;
    inspectMarks?.(finalIndex);
    if (working.layouts) working.layouts=pruneLayouts(working.layouts,layoutPartMeasures(next.documentElement!),layoutWordLookup(()=>finalIndex));
  }
  working.xml = serializeMusicXml(next);
  reconcileControlTracks(document, working);
  const candidate = snapshotScoreDocument(working);
  if (impact) checkRecordingRoutes(document, candidate, impact, onImpact);
  return { document: candidate, ...feedback };
}

export function cutLeafScoreClipboard(document: ScoreDocument, noteIds: readonly string[], anchorNoteId: string, insertion?:import('./types.js').ScoreInsertion,review?:NativeReviewChange,layoutTime?:LayoutTimeChange,layout?:Pick<import('./types.js').ScoreLayout,'partSelections'|'partIds'>): ScoreEditResultWithFeedback {
  const { selection } = selectScoreClipboard(document, noteIds, anchorNoteId,layout);
  const selected=selection.events.filter(event=>event[0]!.view.kind!=='rest'||noteIds.includes(event[0]!.view.id)).map(event=>event[0]!.view.id);
  const scope=layout?.partSelections ? {layoutScope:layout} : {};
  const edits:LayoutRoutedEdit[]=insertion?[{type:'delete-events',noteIds:selected,insertion,...scope}]:selected.map(noteId=>({type:'delete-note',noteId,...scope}));
  return { ...applyLeafScoreEdits(document, edits,undefined,undefined,review,layoutTime), selection: [] };
}
