import { appendScoreMeasureRest } from './part-template.js';
import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import type { Document, Element } from '@xmldom/xmldom';
import { contextAt, indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { staffContexts } from './staff-structure-context.js';
import { primaryStaffHarmonies } from './staff-structure-harmony.js';
import { changeStaffDeclarations } from './staff-structure-declarations.js';
import { changeStaffNotes } from './staff-structure-notes.js';
import { mapStaffNumber, type ScoreStaffChange, type ScoreStaffStructureEdit } from './staff-structure-types.js';
import { assertRetainedGraceTime } from './delete-part-grace.js';
import { measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { decimalText } from './rhythm-time.js';
import { appendElement, child, childElements, childText, directText, replaceText } from './xml.js';
import { bookmarkTarget, captureReferenceTargets, checkRemovedXmlReferences, referenceMarkerPrefix } from './xml-bookmarks.js';
import { spansIn, spanKey } from './note-span-relations.js';
import { removePairedEndpoint } from './paired-symbols.js';
import { removeAnnotationElement } from './annotation-xml.js';
import { measureTimeline } from './measure-timeline.js';
import { alternateControlStaff, localPlaybackPoints } from './playback-control-specs.js';
import { performancePosition } from './annotation-time.js';
import { navigationSoundAttributes } from './part-navigation.js';
import { ScoreError } from './types.js';
import { uiMessage } from '../i18n/ui-message.js';

function validate(measures: IndexedScoreMeasure[], change: ScoreStaffChange, edit: ScoreStaffStructureEdit) {
  if (!measures.length) throw new ScoreError('invalid-edit','Choose a score part with a measure.');
  for (const bar of measures) for (const context of staffContexts(bar)) {
    const fail = (reason: string): never => { throw new ScoreError('invalid-edit',uiMessage('Part {part}, measure {measure}, beat {beat}: {reason}',{
      part:change.partId,measure:bar.measureIndex+1,beat:context.at.toFraction(),reason:uiMessage(reason)})); };
    if (edit.type === 'add-staff' && bar === measures[0] && context.at.equals(0) && edit.referenceStaff > context.staffCount)
      fail('Choose a reference staff that exists at the start of the part.');
    if (edit.type === 'delete-staff' && context.staffCount <= 1) fail('Keep at least one staff. To remove the entire part, use Delete part.');
    if (change.staff > context.staffCount + Number(change.type === 'add')) fail('Choose a staff position available throughout the part.');
    const alternate = change.staff + Number(change.type === 'delete');
    if (alternate <= context.staffCount && context.staffSetups.get(alternate)?.role === 'alternate')
      fail('Change the alternate staff role before separating it from its preceding staff.');
  }
}

function restSlot(bar: IndexedScoreMeasure) {
  let divisions = bar.divisions;
  for (const entry of bar.entries) {
    const el = entry.node as Element;
    if (el.nodeType !== 1 || el.namespaceURI !== bar.element.namespaceURI) continue;
    if (el.localName === 'attributes' && child(el,'divisions')) divisions = new Fraction(childText(el,'divisions')!);
    if (['note','backup','forward','figured-bass'].includes(el.localName!) || el.localName === 'barline' && (el.getAttribute('location') ?? 'right') === 'right')
      return { divisions, before: referenceMarkerPrefix(el,el.namespaceURI)[0] ?? el };
  }
  return { divisions, before: null };
}

/** Use a common grid only for measures where the new lane would cross a divisions boundary. */
function prepareGrid(measures: IndexedScoreMeasure[], edit: ScoreStaffStructureEdit, index: ReturnType<typeof indexMusicXml>) {
  const chordDivisions = new Set<number>();
  if (edit.type === 'delete-staff') for (const note of index.notes.values()) {
    if (note.view.partId !== edit.partId || !note.view.chord || note.view.staff === edit.staff) continue;
    const head = index.notes.get(note.chordLeaderId)!;
    if (head.view.staff === edit.staff && head.divisions !== note.divisions) chordDivisions.add(note.view.measureIndex);
  }
  let changed = false;
  for (let i = measures.length-1; i >= 0; i--) {
    const bar = measures[i]!;
    let needed = chordDivisions.has(i);
    if (edit.type === 'add-staff' && !bar.span.equals(0)) {
      const slot = restSlot(bar);
      needed = bar.entries.some(e => e.before.compare(0)>0 && e.node.nodeType===1 && e.node.namespaceURI===bar.element.namespaceURI &&
        e.node.localName==='attributes' && child(e.node,'divisions') && !slot.divisions.equals(childText(e.node,'divisions')!));
      try { decimalText(bar.span.mul(slot.divisions)); } catch { needed = true; }
    }
    if (needed) {
      const divisions = measureDivisions(bar,[]);
      if (measures[i+1]) restoreInheritedDivisions(measures[i+1]!);
      normalizeMeasureDivisions(bar,divisions);
      changed = true;
    }
  }
  return changed;
}

function addRests(measures: IndexedScoreMeasure[], staff: number) {
  const voices = new Set(measures.flatMap(bar => childElements(bar.element).flatMap(el =>
    el.namespaceURI !== bar.element.namespaceURI ? [] : el.localName === 'note' ? [childText(el,'voice') ?? '1'] : childElements(el,'voice').map(directText))));
  let voice = 1;
  while (voices.has(String(voice))) voice++;
  for (const bar of measures) {
    if (bar.span.equals(0)) continue;
    const {divisions,before} = restSlot(bar);
    const rest = appendScoreMeasureRest(bar.element,decimalText(bar.span.mul(divisions)),String(voice),staff,'ls-note-' + randomUUID());
    bar.element.insertBefore(rest,before);
    movement(bar.element,before,bar.span,new Fraction(0),divisions);
  }
}

const globalSoundAttributes = new Set(['id','tempo','time-only','divisions',...navigationSoundAttributes]);

/** Global tempo and navigation remain active when the offset sound falls on alternate notation. */
function localSoundFields(sound: Element) {
  const attributes=Array.from(sound.attributes).filter(a=>!a.namespaceURI && !globalSoundAttributes.has(a.name) && a.name!=='dynamics');
  const children=childElements(sound).filter(e=>e.namespaceURI===sound.namespaceURI && e.localName!=='offset');
  return {attributes,children};
}

function retainDirection(direction: Element, soundAlternate: boolean, keepPedal: boolean) {
  const sound = child(direction,'sound');
  const system = ['only-top','also-top'].includes(direction.getAttribute('system') ?? '');
  let keep = system;
  if (sound) {
    // Dynamics is scoped by staff. Tempo and navigation apply even on alternate notation.
    sound.removeAttribute('dynamics');
    if (soundAlternate) {
      const {attributes,children}=localSoundFields(sound);
      for (const a of attributes) sound.removeAttribute(a.name);
      for (const e of children) sound.removeChild(e);
    }
    keep ||= Array.from(sound.attributes).some(a => !a.namespaceURI && !['id','time-only','divisions'].includes(a.name)) ||
      childElements(sound).some(e => e.namespaceURI === sound.namespaceURI && e.localName !== 'offset');
  }
  for (const type of childElements(direction,'direction-type')) {
    for (const mark of childElements(type)) {
      if (mark.namespaceURI !== type.namespaceURI) continue;
      if (system || ['metronome','segno','coda'].includes(mark.localName!) || keepPedal && mark.localName === 'pedal') keep = true;
      else type.removeChild(mark);
    }
    if (!childElements(type).length) direction.removeChild(type);
  }
  if (!keep) { direction.parentNode!.removeChild(direction); return; }
  for (const name of ['staff','voice']) for (const field of childElements(direction,name)) direction.removeChild(field);
  if (!child(direction,'direction-type')) {
    const type = appendElement(direction,'direction-type');
    direction.insertBefore(type,direction.firstChild);
    appendElement(type,'other-direction').setAttribute('print-object','no');
  }
}

function changeCarriers(index: ReturnType<typeof indexMusicXml>, measures: IndexedScoreMeasure[], change: ScoreStaffChange) {
  let clock: ReturnType<typeof measureTimeline> | undefined;
  for (const bar of measures) {
    for (const el of childElements(bar.element)) {
      if (el.namespaceURI !== bar.element.namespaceURI || !['direction','harmony','forward'].includes(el.localName!)) continue;
      const staff = child(el,'staff');
      if (!staff) continue;
      const n = Number(directText(staff)), mapped = mapStaffNumber(change,n);
      if (mapped !== undefined) {
        if (n !== mapped) replaceText(staff,String(mapped));
      } else if (el.localName === 'forward') {
        el.removeChild(staff);
        for (const voice of childElements(el,'voice')) el.removeChild(voice);
      } else if (el.localName === 'direction') {
        const entry = bar.entries.find(e => e.node === el)!;
        clock ??= measureTimeline(index);
        const base = clock.start(bar).add(entry.before);
        const points = () => localPlaybackPoints(el,base,entry.divisions);
        const soundAt = performancePosition(child(el,'sound') ?? el,base,entry.divisions,el);
        const soundAlternate = !!alternateControlStaff(clock,bar,soundAt,el);
        const original = points();
        const audible = original.filter(p => !alternateControlStaff(clock!,bar,p.at,el));
        const activeDamper = audible.some(p => p.specs.invalidPedal || p.specs.pedals.some(control => control.controller === 64));
        const systemPedal = ['only-top','also-top'].includes(el.getAttribute('system') ?? '') && childElements(el,'direction-type').some(type=>child(type,'pedal'));
        if (systemPedal) {
          // A system mark keeps its printed type. Locate a staff that reads the same
          // pedal and instrument events, including an explicit sound's own offset.
          const meaningful = (p: typeof original[number]) => p.specs.invalidPedal || p.specs.pedals.length || p.specs.instruments.length;
          const required = audible.filter(meaningful);
          const count = contextAt(bar,entry.before,n).staffCount;
          const destinations = [undefined,...Array.from({length:count},(_,i)=>i+1).filter(s=>s!==n)];
          function select(controls: typeof original) {
            const sound = child(el,'sound'), fields = sound && localSoundFields(sound);
            return destinations.findIndex(candidate => {
              const probe = candidate ? el.cloneNode(false) as Element : undefined;
              if (probe) appendElement(probe,'staff',String(candidate));
              if (fields && (fields.attributes.length || fields.children.length) && !!alternateControlStaff(clock!,bar,soundAt,probe) !== soundAlternate) return false;
              const actual = controls.filter(p=>meaningful(p) && !alternateControlStaff(clock!,bar,p.at,probe));
              return actual.length === required.length && actual.every((p,i) => {
                const wanted = required[i]!;
                return p.at.equals(wanted.at) && p.pass === wanted.pass && p.specs.invalidPedal === wanted.specs.invalidPedal &&
                  JSON.stringify(p.specs.pedals) === JSON.stringify(wanted.specs.pedals) &&
                  p.specs.instruments.length === wanted.specs.instruments.length && p.specs.instruments.every((e,j)=>e===wanted.specs.instruments[j]);
              });
            });
          }
          let destination = select(original);
          retainDirection(el,destination < 0 && soundAlternate,activeDamper);
          if (destination < 0) destination = select(points());
          if (destination < 0) throw new ScoreError('invalid-edit',uiMessage(
            'Part {part}, measure {measure}, beat {beat}: the system pedal needs a surviving staff with the same playback scope.',
            {part:change.partId,measure:bar.measureIndex+1,beat:entry.before.toFraction()}));
          const selected = destinations[destination];
          if (selected) {
            replaceText(staff,String(mapStaffNumber(change,selected)!));
            el.insertBefore(staff,child(el,'sound') ?? child(el,'listening') ?? null);
          }
        } else retainDirection(el,soundAlternate,activeDamper);
      } else bar.element.removeChild(el);
    }
  }
}

export function changeScoreStaff(document: Document, edit: ScoreStaffStructureEdit, bindings: ReadonlyMap<string,object>, playedParts?: ReadonlySet<string>, carryRecording?: () => void) {
  let index = indexMusicXml(document);
  let measures = index.measures.filter(m => m.partId === edit.partId);
  const change: ScoreStaffChange = edit.type === 'add-staff' ? {type:'add',partId:edit.partId,staff:edit.referenceStaff+Number(edit.side==='below')}
    : {type:'delete',partId:edit.partId,staff:edit.staff};
  validate(measures,change,edit);
  const root = document.documentElement!, part = measures[0]!.element.parentElement!;
  const anchors = captureReferenceTargets(root,{subtrees:[part]});
  const original = new Map(measures.flatMap(bar => Array.from(bar.element.getElementsByTagName('*')).map(el => [el,bar] as const)));
  carryRecording?.();
  if (prepareGrid(measures,edit,index)) {
    index = indexMusicXml(document);
    measures = index.measures.filter(m => m.partId === edit.partId);
  }
  const spans = edit.type === 'delete-staff' ? spansIn(index) : undefined;
  if (edit.type === 'delete-staff') assertRetainedGraceTime(index,edit.partId,new Set(bindings.keys()),playedParts,edit.staff);
  const restoreHarmony = primaryStaffHarmonies(measures,change);
  changeCarriers(index,measures,change);
  changeStaffDeclarations(measures,edit,change);
  const removedNoteIds = changeStaffNotes(index,measures,change,bindings);
  if (change.type === 'add') addRests(measures,change.staff);
  restoreHarmony?.();
  if (spans) {
    const endpoints = new Map(index.annotations.endpoints.map(e => [e.element,e]));
    for (const span of spans.spans) {
      if (!span.endpoints.some(e=>!root.contains(e.element))) continue;
      if (span.endpoints.filter(e => e.type !== 'continue').every(e => root.contains(e.element))) continue;
      for (const e of span.endpoints) if (root.contains(e.element)) {
        const indexed = endpoints.get(e.element);
        if (indexed) removePairedEndpoint(indexed);
        else removeAnnotationElement(e.element);
      }
      for (const fixed of span.fixed ?? []) removeAnnotationElement(fixed.element);
    }
    for (const e of spans.unresolved) if (!root.contains(e.element) &&
        spans.unresolved.some(peer => root.contains(peer.element) && spanKey(peer) === spanKey(e)))
      throw new ScoreError('invalid-edit',uiMessage('Part {part}, measure {measure}: resolve the ambiguous {mark} endpoints before deleting the staff.',{
        part:change.partId,measure:e.note.view.measureIndex+1,mark:e.element.localName!}));
    const directions = new Map(index.annotations.endpoints.filter(e => e.direction).map(e => [e.view.id,e]));
    for (const {view} of index.annotations.annotations) if ('startEndpointId' in view && directions.has(view.startEndpointId)) {
      const ends = [view.startEndpointId,view.endEndpointId].map(id => directions.get(id)!);
      if (ends.every(e=>root.contains(e.element))) continue;
      for (const e of [...ends,...view.continueEndpointIds.map(id=>directions.get(id)!)]) if (root.contains(e.element)) removePairedEndpoint(e);
    }
  }
  const removed = [...original.keys()].filter(el => !root.contains(el));
  const failReference = (field: Element): never => { throw new ScoreError('invalid-edit',uiMessage(
    'Part {part}, measure {measure}: a MusicXML reference still targets {element}.',
    {part:change.partId,measure:(original.get(field)?.measureIndex ?? 0)+1,element:field.getAttribute('id') ?? field.localName!})); };
  checkRemovedXmlReferences(root,removed.filter(el => !el.parentElement || root.contains(el.parentElement)),anchors.targets,failReference);
  anchors.restore(new Set(anchors.targets.keys()));
  for (const [mark,target] of anchors.targets) if (root.contains(mark) && bookmarkTarget(mark) !== target) failReference(target);
  return {change,removedNoteIds};
}
