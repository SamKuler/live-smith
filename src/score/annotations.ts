import { isInstrumentChangeElement } from './instrument-change-read.js';
import { requireNumeralKey } from './harmony-numeral.js';
import { uiMessage } from '../i18n/ui-message.js';
import { protectRetiredFigures } from './figured-bass-rhythm.js';
import { insertFiguredBass, updateFiguredBass } from './figured-bass-edit.js';
import { initializeHarmony, writeHarmony, type AuthoredNumeral } from './harmony-write.js';
import { planLyricFlow, lyricLocation } from './lyric-flow.js';
import { annotationIds } from './annotation-xml.js';
import { transferInterval } from './layout-pitch-interval.js';
import { transposeHarmony } from './layout-pitch.js';
import { pitchPosition } from './layout-pitch-edits.js';
import { insertMark, insertGrace, updateGrace, updateMark, removeMark, removeGrace } from './note-symbols.js';
import { insertBar, updateBar, insertNavigation, updateNavigation, removeNavigation, removeBarChild } from './navigation-symbols.js';
import { insertPaired, updatePaired, removePairedEndpoint } from './paired-symbols.js';
import type { Document, Element } from '@xmldom/xmldom';
import { appendElement, child, childElements } from './xml.js';
import { indexMusicXml } from './index.js';
import { appendOrderedNoteChild } from './operations.js';
import { readLyric, readTempo } from './annotation-index.js';
import { createDirection, failAnnotation, identify, moveTimedElement, numberText, orderedChild, removeAnnotationElement, replaceText, setPlacement } from './annotation-xml.js';
import { assignSpanNumber, deleteSpan, insertSpan, uniqueAnnotation, updateSpan } from './annotation-spans.js';
import { ANNOTATION_OFFSETS, DYNAMIC_SYMBOLS, isPositionableAnnotation, type AnnotationChange, type AnnotationEndpoint, type AnnotationInsert, type AnnotationOffsetPatch, type HarmonyPosition, type DynamicMark, type SpanAnnotation } from './annotation-types.js';
import { ScoreError, type ScoreAnnotationEdit, type ScoreEdit, type ScoreEditFeedback } from './types.js';
import { notationChildren } from './notations.js';
export function isAnnotationEdit(edit: ScoreEdit): edit is ScoreAnnotationEdit { return ['flow-lyrics', 'set-lyric', 'set-articulation', 'insert-annotation', 'update-annotation', 'delete-annotation', 'update-direction', 'move-harmony', 'delete-direction', 'resolve-annotation-span', 'delete-annotation-endpoint'].includes(edit.type); }
function writeOffsets(element: Element, value: AnnotationOffsetPatch, editable?: string[]): void {
  for (const [field, attribute] of ANNOTATION_OFFSETS) {
    const offset = value[field];
    if (offset === undefined) continue;
    if (editable && !editable.includes(field)) failAnnotation(element.localName === 'dynamics'
      ? 'Choose the first dynamics marking in this group to adjust its position.'
      : 'Choose the first text run to position this marking.');
    if (offset === null) element.removeAttribute(attribute);
    else element.setAttribute(attribute, numberText(offset));
  }
}
function marks(element: Element, values: DynamicMark[]): void {
  const existing = childElements(element).filter(value => value.namespaceURI === element.namespaceURI && (value.localName === 'other-dynamics' || DYNAMIC_SYMBOLS.includes(value.localName as typeof DYNAMIC_SYMBOLS[number])));
  for (let i = 0; i < values.length; i++) {
    const value = values[i]!, name = 'symbol' in value ? value.symbol : 'other-dynamics', previous = existing[i];
    if (previous?.localName === name) {
      if ('text' in value)
        replaceText(previous, value.text);
    }
    else {
      const added = appendElement(element, name, 'text' in value ? value.text : undefined);
      if (previous) {
        element.insertBefore(added, previous);
        element.removeChild(previous);
      }
    }
  }
  for (const previous of existing.slice(values.length))
    element.removeChild(previous);
}
function tempo(element: Element, change: Extract<AnnotationChange, {
  kind: 'tempo';
}>, initial = false): void {
  if (!initial && !readTempo(element))
    failAnnotation('This metronome relationship requires a dedicated metric-modulation edit.');
  if (change.beat) {
    replaceText(orderedChild(element, 'beat-unit', ['beat-unit', 'beat-unit-dot', 'per-minute']), change.beat.value);
    const dots = childElements(element, 'beat-unit-dot');
    for (const dot of dots.slice(change.beat.dots))
      element.removeChild(dot);
    for (let i = dots.length; i < change.beat.dots; i++) {
      const dot = appendElement(element, 'beat-unit-dot');
      element.insertBefore(dot, child(element, 'per-minute') ?? null);
    }
  }
  if (change.perMinute !== undefined) {
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(change.perMinute.trim()) || !Number.isFinite(Number(change.perMinute)) || Number(change.perMinute) <= 0)
      failAnnotation('Choose a positive numeric metronome rate.');
    replaceText(orderedChild(element, 'per-minute', ['beat-unit', 'beat-unit-dot', 'per-minute']), change.perMinute);
  }
}
function lyric(element: Element, change: Extract<AnnotationChange, {
  kind: 'lyric';
}>): void {
  const view = readLyric(element);
  if (change.verse !== undefined) {
    if (!change.verse.trim() || /\s/u.test(change.verse))
      failAnnotation('Choose a lyric verse without whitespace.');
    element.setAttribute('number', change.verse);
  }
  if (change.runs) {
    const text = childElements(element, 'text'), seen = new Set<number>();
    for (const run of change.runs) {
      if (!text[run.index] || seen.has(run.index))
        failAnnotation('Choose each lyric text run once from the current revision.');
      seen.add(run.index);
      replaceText(text[run.index]!, run.text);
    }
  }
  if (change.syllabics) {
    const seen = new Set<number>();
    for (const patch of change.syllabics) {
      if (seen.has(patch.syllableIndex) || !view.syllabics.some(value => value.syllableIndex === patch.syllableIndex))
        failAnnotation('Choose each lyric syllable once from the current revision.');
      seen.add(patch.syllableIndex);
      let syllable = 0;
      let existing: Element | undefined, first: Element | undefined;
      for (const entry of childElements(element)) {
        if (entry.namespaceURI !== element.namespaceURI)
          continue;
        if (entry.localName === 'elision')
          syllable++;
        if (syllable === patch.syllableIndex) {
          if (entry.localName === 'syllabic')
            existing = entry;
          if (entry.localName === 'text' && !first)
            first = entry;
        }
      }
      if (patch.value === null) {
        if (existing)
          element.removeChild(existing);
      }
      else if (existing)
        replaceText(existing, patch.value);
      else {
        const added = appendElement(element, 'syllabic', patch.value);
        element.insertBefore(added, first!);
      }
    }
  }
  if (change.extend !== undefined) {
    if (!view.runs.length && (!view.extend || change.extend === null))
      failAnnotation('This lyric content needs an explicit text or deletion edit.');
    const existing = child(element, 'extend');
    if (change.extend === null) {
      if (existing)
        element.removeChild(existing);
    }
    else {
      const target = existing ?? appendElement(element, 'extend');
      if (!existing) {
        const before = childElements(element).find(value => ['end-line', 'end-paragraph', 'footnote', 'level'].includes(value.localName!));
        if (before)
          element.insertBefore(target, before);
      }
      if (change.extend === 'untyped')
        target.removeAttribute('type');
      else
        target.setAttribute('type', change.extend);
    }
  }
}
function atHarmonyPosition(document: Document, position: HarmonyPosition): AuthoredNumeral {
  return (_harmony, _index, numeral) => requireNumeralKey(numeral, pitchPosition(indexMusicXml(document), position).key);
}
function insert(document: Document, value: AnnotationInsert, authored?: AuthoredNumeral): string {
  if (value.kind === 'slur' || value.kind === 'wedge')
    return insertSpan(document, value);
  if ('startNoteId' in value || 'start' in value) return insertPaired(document,value);
  if (value.kind==='note-mark') return insertMark(document,value);
  if (value.kind==='grace') return insertGrace(document,value);
  if (value.kind==='barline' || value.kind==='repeat') return insertBar(document,value);
  if (value.kind==='navigation') return insertNavigation(document,value);
  let element: Element;
  if (value.kind === 'figured-bass') element = insertFiguredBass(document, value);
  else if (value.kind === 'harmony') {
    element = identify(document.createElement('harmony'));
    initializeHarmony(element, value, authored ?? atHarmonyPosition(document, value.position));
    setPlacement(element, value.placement);
    moveTimedElement(document, element, { ...value.position, voice: null });
  }
  else {
    const direction = createDirection(document, value.position, value.placement);
    element = identify(appendElement(child(direction, 'direction-type')!, value.kind === 'tempo' ? 'metronome' : value.kind));
    if (value.kind === 'words' || value.kind === 'rehearsal')
      replaceText(element, value.text);
    else if (value.kind === 'dynamics')
      marks(element, value.marks);
    else {
      tempo(element, { kind: 'tempo', beat: value.beat, perMinute: value.perMinute }, true);
      child(direction, 'offset')!.setAttribute('sound', 'yes');
    }
  }
  writeOffsets(element, value);
  return element.getAttribute('id')!;
}
function uniqueDirection(document: Document, id: string) {
  const index = indexMusicXml(document).annotations;
  if (index.ambiguousIds.has(id))
    failAnnotation('This annotation ID belongs to more than one XML element.');
  const entries = index.directions.filter(value => value.view.id === id);
  if (entries.length !== 1)
    failAnnotation('The selected annotation is no longer in this score.');
  return entries[0]!;
}
export function tieEditNotes(document:Document,edit:ScoreAnnotationEdit):string[] {
  if (edit.type==='insert-annotation') return edit.annotation.kind==='tie' ? [edit.annotation.startNoteId,edit.annotation.endNoteId] : [];
  if (edit.type==='update-annotation' && edit.change.kind!=='tie') return [];
  if (edit.type==='resolve-annotation-span' && edit.kind==='tie') return [edit.startEndpointId,...edit.continueEndpointIds,edit.endEndpointId].map(id=>uniqueAnnotation(document,id,true).note?.view.id ?? failAnnotation('Choose matching note endpoints for the tie.'));
  if (edit.type==='delete-annotation-endpoint') {
    const endpoint=uniqueAnnotation(document,edit.endpointId,true);
    return (endpoint.view as AnnotationEndpoint).spanKind==='tie' ? [endpoint.note!.view.id] : [];
  }
  if (edit.type==='update-annotation' || edit.type==='delete-annotation') {
    const view=uniqueAnnotation(document,edit.annotationId).view;
    if (view.kind==='tie') return [...view.endpoints.flatMap(e=>e.noteId?[e.noteId]:[]),...(edit.type==='update-annotation' && edit.change.kind==='tie' ? [edit.change.startNoteId,edit.change.endNoteId].filter((id):id is string=>!!id):[])];
  }
  return [];
}
const lyricOrder = ['syllabic','text','extend','end-line','end-paragraph','footnote','level'];
function createLyric(note: Element, verse: string, ids?: Set<string>) {
  const lyric = identify(appendOrderedNoteChild(note, 'lyric'), ids);
  lyric.setAttribute('number', verse);
  return lyric;
}
export function applyAnnotationEdit(document: Document, edit: ScoreAnnotationEdit, authored?: AuthoredNumeral): ScoreEditFeedback {
  const selected = (id?: string): ScoreEditFeedback => ({ selection: [], ...(id ? { annotationSelection: id } : {}) });
  if (edit.type === 'flow-lyrics') {
    const index = indexMusicXml(document), plan = planLyricFlow(index, edit);
    const conflict = plan.writes.find(write => write.existing);
    if (conflict && edit.conflicts !== 'replace') throw new ScoreError('invalid-edit',uiMessage('Verse {verse}, {position}: confirm replacing “{text}”.',{verse:conflict.verse,position:lyricLocation(conflict.note,index),text:conflict.previous!}));
    let ids: Set<string> | undefined;
    for (const { note, verse, value, existing } of plan.writes) {
      if (!value) { removeAnnotationElement(existing!); continue; }
      const lyric = existing ?? createLyric(note.element, verse, ids ??= annotationIds(document));
      if (lyric.parentNode !== note.element) note.element.replaceChild(lyric,appendOrderedNoteChild(note.element,'lyric'));
      for (const name of ['syllabic','text','extend'] as const) {
        const field = value[name];
        if (field === undefined) { const old = child(lyric,name); if (old) lyric.removeChild(old); }
        else {
          const node = orderedChild(lyric,name,lyricOrder);
          if (name === 'extend') node.setAttribute('type',field); else replaceText(node,field);
        }
      }
    }
    return { selection: edit.target.kind === 'selection' ? edit.target.noteIds : [] };
  }
  if (edit.type === 'set-lyric' || edit.type === 'set-articulation') {
    const note = indexMusicXml(document).notes.get(edit.noteId);
    if (!note)
      failAnnotation('The selected note is no longer in this score.');
    if (edit.type === 'set-lyric') {
      if (!edit.verse.trim() || /\s/u.test(edit.verse))
        failAnnotation('Choose a lyric verse without whitespace.');
      const existing = childElements(note.element, 'lyric').filter(value => (value.getAttribute('number') ?? '1') === edit.verse);
      if (existing.length > 1)
        failAnnotation('Choose a unique lyric ID from the annotation inspection.');
      const target = existing[0];
      if (target && indexMusicXml(document).annotations.ambiguousIds.has(target.getAttribute('id')!))
        failAnnotation('This annotation ID belongs to more than one XML element.');
      if (!edit.text) {
        if (target)
          removeAnnotationElement(target);
      }
      else if (target) {
        const view = readLyric(target);
        if (view.runs.length !== 1 || view.elisions.length || view.contentKind !== 'text')
          failAnnotation('Edit complex lyrics through their individual text runs.');
        replaceText(child(target, 'text')!, edit.text);
      }
      else {
        const created = createLyric(note.element, edit.verse);
        appendElement(created, 'text', edit.text);
      }
    }
    else {
      const containers = notationChildren(note.element, 'articulations');
      if (edit.enabled) {
        if (!containers.some(value => child(value, edit.articulation)))
          appendElement(containers[0] ?? appendElement(child(note.element, 'notations') ?? appendOrderedNoteChild(note.element, 'notations'), 'articulations'), edit.articulation);
      }
      else
        for (const container of containers)
          for (const value of childElements(container, edit.articulation))
            removeAnnotationElement(value);
    }
    return { selection: [edit.noteId] };
  }
  if (edit.type === 'insert-annotation')
    return selected(insert(document, edit.annotation, authored));
  if (edit.type === 'resolve-annotation-span') {
    const ids = new Set([edit.startEndpointId, ...edit.continueEndpointIds, edit.endEndpointId]);
    for (const id of ids) {
      const endpoint = uniqueAnnotation(document, id, true).view as AnnotationEndpoint;
      if (endpoint.spanId) {
        const span = uniqueAnnotation(document, endpoint.spanId).view as SpanAnnotation;
        if ([span.startEndpointId, ...span.continueEndpointIds, span.endEndpointId].some(value => !ids.has(value)))
          failAnnotation('Choose matching start, continue and stop endpoints.');
      }
    }
    return selected(assignSpanNumber(document, edit.kind, edit.startEndpointId, edit.endEndpointId, edit.continueEndpointIds));
  }
  if (edit.type === 'delete-annotation-endpoint') {
    const entry = uniqueAnnotation(document, edit.endpointId, true);
    if ((entry.view as AnnotationEndpoint).spanId)
      failAnnotation('Delete a resolved span through its start annotation ID.');
    removePairedEndpoint(entry);
    return selected();
  }
  if (edit.type === 'update-direction' || edit.type === 'delete-direction') {
    const entry = uniqueDirection(document, edit.directionId), index = indexMusicXml(document).annotations;
    if (isInstrumentChangeElement(entry.element)) failAnnotation('Use Instrument change to edit this marking.');
    const ends = index.endpoints.filter(value => value.direction === entry.element), spans = new Set<string>();
    for (const endpoint of ends) {
      const view = endpoint.view as AnnotationEndpoint;
      if (!view.spanId)
        failAnnotation('Resolve the span endpoints before changing their direction.');
      spans.add(view.spanId);
    }
    const snapshots = [...spans].map(id => uniqueAnnotation(document, id).view as SpanAnnotation);
    if (edit.type === 'delete-direction') {
      for (const span of snapshots)
        deleteSpan(document, span);
      entry.element.parentNode?.removeChild(entry.element);
      return selected();
    }
    if (edit.position)
      moveTimedElement(document, entry.element, edit.position);
    if (edit.placement !== undefined)
      setPlacement(entry.element, edit.placement);
    for (const span of snapshots)
      assignSpanNumber(document, span.kind, span.startEndpointId, span.endEndpointId, span.continueEndpointIds, span.number);
    return selected(edit.directionId);
  }
  const id = edit.type === 'move-harmony' ? edit.harmonyId : edit.annotationId, entry = uniqueAnnotation(document, id), view = entry.view;
  if (view.kind === 'words' && isInstrumentChangeElement(entry.element)) failAnnotation('Use Instrument change to edit this marking.');
  if (edit.type === 'move-harmony') {
    if (view.kind !== 'harmony')
      failAnnotation();
    const index=indexMusicXml(document);
    const shift=transferInterval(pitchPosition(index,view.position),pitchPosition(index,edit.position));
    transposeHarmony(entry.element,shift);
    moveTimedElement(document, entry.element, { ...edit.position, voice: null });
    return selected(id);
  }
  if (edit.type === 'delete-annotation') {
    if (view.kind === 'endpoint')
      failAnnotation('Resolve the span or explicitly delete its unresolved endpoint.');
    if (view.kind === 'figured-bass') protectRetiredFigures([entry.element]);
    if ('endEndpointId' in view) deleteSpan(document,view);
    else if(view.kind==='grace') removeGrace(document,entry);
    else if(view.kind==='note-mark') removeMark(entry.element);
    else if(view.kind==='navigation') removeNavigation(entry);
    else if(view.kind==='barline' || view.kind==='repeat') removeBarChild(entry.element);
    else
      removeAnnotationElement(entry.element);
    return selected();
  }
  const change = edit.change;
  if (change.kind !== view.kind)
    failAnnotation('The annotation kind does not match its target.');
  if (isPositionableAnnotation(change)) writeOffsets(entry.element, change, view.editableFields);
  switch (change.kind) {
    case 'words':
    case 'rehearsal':
      if (change.text !== undefined) replaceText(entry.element, change.text);
      break;
    case 'dynamics':
      if (change.marks) marks(entry.element, change.marks);
      break;
    case 'tempo':
      if (change.beat || change.perMinute !== undefined) tempo(entry.element, change);
      break;
    case 'harmony':
      writeHarmony(entry.element, change, authored ?? atHarmonyPosition(document, view.position));
      break;
    case 'figured-bass':
      updateFiguredBass(document, entry.element, entry.note!, change);
      break;
    case 'lyric':
      lyric(entry.element, change);
      break;
    case 'note-mark': updateMark(document,entry,change); break;
    case 'grace': updateGrace(document,entry,change); break;
    case 'barline': case 'repeat': updateBar(document,entry,change); break;
    case 'navigation': updateNavigation(document,entry,change); break;
    case 'tie': case 'hammer-on': case 'pull-off': case 'paired-tremolo': case 'slide': case 'ending': case 'octave-shift': case 'pedal':
      return selected(updatePaired(document,entry,change));
    case 'slur':
    case 'wedge': return selected(updateSpan(document, entry, change));
  }
  return selected(id);
}
