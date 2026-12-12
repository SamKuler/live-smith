import { isInstrumentChangeElement } from './instrument-change-read.js';
import { nativePitchView, transferInterval } from './layout-pitch-interval.js';
import { transformKey } from './layout-pitch-key.js';
import { projectDeclarationDocument } from './layout-pitch.js';
import { pitchPosition } from './layout-pitch-edits.js';
import { declarationCopy, placeDeclaration } from './measure-declarations.js';
export { placeDeclaration } from './measure-declarations.js';
import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import type { ScoreDeclarationEdit, ScoreDeclarationPosition } from './declaration-types.js';
import { contextAt, indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { rational } from './rhythm-time.js';
import { ensureInitialAttributes, measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { matchesDeclarationPosition } from './declaration-index.js';
import { writeClef } from './set-clef.js';
import { ScoreError, type ScoreEdit, type ScoreEditFeedback, type ScorePitchView } from './types.js';
import { appendElement, child, childElements, childText, orderedChild, replaceText, serializeMusicXml } from './xml.js';

const keyOrder = ['cancel','fifths','mode','key-octave'];

export function isDeclarationEdit(edit: ScoreEdit): edit is ScoreDeclarationEdit {
  return edit.type === 'set-time-signature' || edit.type === 'set-clef' || edit.type === 'set-key-signature' || edit.type === 'move-declaration' || edit.type === 'delete-declaration';
}

function fail(message: string): never { throw new ScoreError('invalid-edit', message); }

export function attributesAt(measure: IndexedScoreMeasure, offset: Fraction, next: IndexedScoreMeasure | undefined): Element {
  const existing = measure.entries.findLast(entry => entry.before.equals(offset) && entry.node.nodeType === 1 &&
    entry.node.namespaceURI === measure.element.namespaceURI && entry.node.localName === 'attributes');
  if (existing) return existing.node as Element;
  if (offset.equals(0)) return ensureInitialAttributes(measure.element);

  // A note leader or cursor movement is a safe insertion boundary even when another voice rewinds this measure.
  const boundaries = measure.entries.filter(entry => {
    if (entry.node.nodeType !== 1 || entry.node.namespaceURI !== measure.element.namespaceURI) return false;
    return ['forward','backup'].includes(entry.node.localName!) || entry.node.localName === 'note' && !child(entry.node,'chord');
  });
  const anchor = boundaries.find(entry => entry.before.equals(offset)) ??
    boundaries.find(entry => entry.before.compare(offset) < 0 && entry.after.compare(offset) > 0);
  const right = measure.entries.find(entry => entry.node.nodeType === 1 && entry.node.namespaceURI === measure.element.namespaceURI &&
    entry.node.localName === 'barline' && ((entry.node as Element).getAttribute('location') ?? 'right') === 'right');
  const before = anchor?.node ?? right?.node ?? null;
  const last = measure.entries.at(-1);
  const cursor = anchor?.before ?? right?.before ?? last?.after ?? new Fraction(0);
  const tailUnits = last?.node.localName === 'attributes' && last.node.namespaceURI === measure.element.namespaceURI ? childText(last.node,'divisions') : undefined;
  let divisions = anchor?.divisions ?? right?.divisions ?? (tailUnits ? new Fraction(tailUnits) : last?.divisions ?? measure.divisions);
  const emptySpan = measure.entries.every(entry => entry.after.equals(0)) && !measure.span.equals(0);
  if (!offset.sub(cursor).mul(divisions).divisible(1) || emptySpan && !measure.span.mul(divisions).divisible(1)) {
    divisions = measureDivisions(measure,[offset]);
    normalizeMeasureDivisions(measure,divisions);
    if (next && !next.divisions.equals(divisions)) restoreInheritedDivisions(next);
  }
  movement(measure.element,before,cursor,offset,divisions);
  const attributes = appendElement(measure.element,'attributes');
  measure.element.insertBefore(attributes,before);
  // Empty measured bars infer their full span from the meter until a cursor advance supplies an explicit extent.
  if (emptySpan) movement(measure.element,before,offset,measure.span,divisions);
  movement(measure.element,before,emptySpan ? measure.span : offset,cursor,divisions);
  return attributes;
}

export function applyDeclarationEdit(document: Document, edit: Exclude<ScoreDeclarationEdit,{type:'set-time-signature'}>,pitchView?:ScorePitchView): ScoreEditFeedback | undefined {
  if (pitchView && nativePitchView(document.documentElement!)!==pitchView && edit.declarationId) {
    const visible=indexMusicXml(projectDeclarationDocument(serializeMusicXml(document),pitchView,edit.declarationId)).declarations;
    const selected=visible.find(d=>d.view.id===edit.declarationId)?.view;
    if (!selected || selected.generated) fail('Choose a declaration in the displayed score.');
    if (edit.type==='move-declaration' && selected!.value && edit.position.partId===selected!.partId && edit.position.staff===selected!.staff &&
        edit.position.measureIndex===selected!.measureIndex && new Fraction(edit.position.offset).equals(selected!.offset))
      return {selection:[],declarationSelection:selected!.id};
    if ((edit.type==='move-declaration' || edit.type==='delete-declaration') && selected!.kind==='key-signature' && selected!.staff!==null)
      materializeKeyStaff(document,selected!);
  }
  if (pitchView==='written' && nativePitchView(document.documentElement!)==='concert' && edit.type!=='set-key-signature') {
    const alternate=partClefEdit(document,edit);
    if (alternate!==false) return alternate;
  }
  const index = indexMusicXml(document);
  const selected = edit.declarationId ? index.declarations.find(d => d.view.id === edit.declarationId) : undefined;
  if (selected && isInstrumentChangeElement(selected.element)) fail('Use Instrument change to edit this marking.');
  if (edit.declarationId && (!selected || selected.view.generated)) fail('Choose a declaration in the current score.');
  if (selected && (selected.view.kind === 'time-signature' || !selected.view.value)) fail('This imported declaration requires its original notation.');
  if (edit.type === 'delete-declaration') {
    selected!.element.parentNode!.removeChild(selected!.element);
    return { selection: [] };
  }
  const position: ScoreDeclarationPosition = edit.type === 'move-declaration' ? edit.position : {
    partId: edit.partId, staff: edit.staff, measureIndex: edit.measureIndex, offset: edit.offset,
  };
  if (!index.view.parts.some(part => part.id === position.partId)) fail('Choose an existing score part.');
  const measure = index.measures.find(m => m.partId === position.partId && m.measureIndex === position.measureIndex);
  if (!measure) return fail('Choose an existing score measure.');
  const offset = rational(position.offset);
  if (offset.compare(0) < 0 || offset.compare(measure.span) > 0) fail('Choose a declaration position within the measure.');
  const context = contextAt(measure,offset,position.staff ?? 1);
  if (position.staff !== null && position.staff > context.staffCount) fail('Choose an existing score staff.');
  const kind = edit.type === 'move-declaration' ? selected!.view.kind : edit.type === 'set-clef' ? 'clef' : 'key-signature';
  const at = { ...position, offset: offset.toFraction() };
  const matches = index.declarations.filter(d => matchesDeclarationPosition(d.view,kind,at));
  const destination = matches.at(-1);
  if (edit.type === 'move-declaration') {
    if (matches.includes(selected!)) return { selection: [], declarationSelection: selected!.view.id };
    if (destination) fail('A declaration already occupies this position and staff.');
    if (selected!.view.kind==='key-signature') {
      const change=transferInterval(pitchPosition(index,selected!.view),context);
      if (change.chromatic || change.diatonic) {
        const original=selected!.element, moved=transformKey(original,change);
        original.parentNode!.replaceChild(moved,original);
        selected!.element=moved;
      }
    }
  } else if (selected && !matches.includes(selected)) fail('The declaration does not match its position and staff.');
  if (!selected && destination && isInstrumentChangeElement(destination.element)) fail('Use Instrument change to edit this marking.');
  const current = selected || destination;
  if (kind === 'clef' && (position.staff === null || context.clef && !['F','G','C'].includes(context.clef.trim()))) fail('Choose a pitched staff to change its clef.');
  if (current && !current.view.value) fail('This imported declaration requires its original notation.');
  const node = current?.element ?? document.createElement(kind === 'clef' ? 'clef' : 'key');
  if (!node.hasAttribute('id')) node.setAttribute('id',`ls-declaration-${randomUUID()}`);
  if (edit.type === 'move-declaration' || !current) {
    const next = index.measures.find(m => m.partId === measure.partId && m.measureIndex === measure.measureIndex + 1);
    const attributes = attributesAt(measure,offset,next);
    const existingScope = node.getAttribute('number');
    if (position.staff === null || kind === 'clef' && position.staff === 1 && existingScope === null) node.removeAttribute('number');
    else if (existingScope === null || Number(existingScope) !== position.staff) node.setAttribute('number',String(position.staff));
    placeDeclaration(attributes,node);
  }
  if (edit.type === 'set-clef') writeClef(node,edit.clef,edit.octaveChange);
  if (edit.type === 'set-key-signature') {
    replaceText(orderedChild(node,'fifths',keyOrder),String(edit.fifths));
    replaceText(orderedChild(node,'mode',keyOrder),edit.mode);
  }
  return { selection: [], declarationSelection: node.getAttribute('id')! };
}

/** Keep the other effective staves when one displayed staff is removed or relocated. */
function materializeKeyStaff(document:Document,selected:ScoreDeclarationPosition & {id:string}):void {
  const key=document.getElementById(selected.id);
  if (!key || key.hasAttribute('number')) return;
  const bars=indexMusicXml(document).measures.filter(m=>m.partId===selected.partId),at=new Fraction(selected.offset);
  key.setAttribute('number',String(selected.staff));
  const covered=new Set([selected.staff]);
  for (const bar of bars.slice(selected.measureIndex)) {
    for (const ctx of bar.contexts) {
      if (bar.measureIndex===selected.measureIndex && ctx.at.compare(at)<0 || ctx.keys.get(0)!==key) continue;
      const sourceAttributes=bar.entries.find(e=>e.before.equals(ctx.at) && e.node.localName==='attributes')?.node as Element|undefined;
      for (let staff=1;staff<=ctx.staffCount;staff++) {
        if (covered.has(staff) || ctx.keys.has(staff)) continue;
        const copy=declarationCopy(key);copy.setAttribute('number',String(staff));
        copy.setAttribute('id',`ls-declaration-${randomUUID()}`);
        const initial=bar.measureIndex===selected.measureIndex && ctx.at.equals(at);
        const parent=initial?key.parentNode as Element:sourceAttributes;
        if (!parent) continue;
        parent.insertBefore(copy,initial?key:childElements(parent).find(node=>!['footnote','level','divisions','key'].includes(node.localName!))??null);
        covered.add(staff);
      }
    }
  }
}

/** A transposed part's clef can be authored independently of its concert-score clef. */
function partClefEdit(document:Document, edit:Exclude<ScoreDeclarationEdit,{type:'set-time-signature'}>):ScoreEditFeedback|undefined|false {
  const index=indexMusicXml(document);
  let selected=edit.declarationId?index.declarations.find(entry=>entry.view.id===edit.declarationId)?.view:undefined;
  if (!selected && edit.declarationId) {
    for (const measure of index.measures) for (const entry of measure.entries) {
      if (entry.node.localName!=='attributes') continue;
      const part=childElements(entry.node,'for-part').find(p=>p.getAttribute('id')===edit.declarationId && child(p,'part-clef'));
      if (part) selected={kind:'clef',value:null,id:edit.declarationId,partId:measure.partId,measureIndex:measure.measureIndex,
        offset:entry.before.toFraction(),staff:Number(part.getAttribute('number')??1)};
    }
  }
  if (selected && selected.kind!=='clef' || !selected && edit.type!=='set-clef') return false;
  const position=edit.type==='set-clef'?{partId:edit.partId,measureIndex:edit.measureIndex,offset:edit.offset,staff:edit.staff}:selected!;
  function locate(pos:ScoreDeclarationPosition) {
    const bar=index.measures.find(m=>m.partId===pos.partId && m.measureIndex===pos.measureIndex);
    if (!bar) fail('Choose an existing score measure.');
    const at=new Fraction(pos.offset),ctx=contextAt(bar!,at,pos.staff??1);
    return {bar:bar!,at,ctx};
  }
  const {bar,at,ctx}=locate(position), alternative=ctx.partTranspose?.clef;
  if (!alternative) return false;
  const here=bar.entries.some(entry=>entry.before.equals(at) && entry.node===alternative.parentNode?.parentNode);
  if (edit.type!=='set-clef' && !here) return false;
  if (here && isInstrumentChangeElement(alternative)) fail('Use Instrument change to edit this marking.');
  // Use the displayed declaration rules for destination occupation, staff validation and editable clef presets.
  const projected=projectDeclarationDocument(serializeMusicXml(document),'written',edit.declarationId);
  const feedback=applyDeclarationEdit(projected,edit);
  function partAt(pos:ScoreDeclarationPosition) {
    const {bar,at,ctx}=locate(pos);
    const number=pos.staff??1;
    const local=bar.entries.filter(e=>e.before.equals(at) && e.node.localName==='attributes')
      .flatMap(e=>childElements(e.node,'for-part'))
      .findLast(p=>Number(p.getAttribute('number')??(ctx.staffCount===1?1:0))===number);
    if (local) return local;
    const next=index.measures.find(m=>m.partId===bar.partId && m.measureIndex===bar.measureIndex+1);
    let attrs=attributesAt(bar,at,next);
    if (child(attrs,'transpose')) {
      const sibling=document.createElement('attributes');
      attrs.parentNode!.insertBefore(sibling,attrs.nextSibling);
      attrs=sibling;
    }
    const part=document.createElement('for-part'); part.setAttribute('number',String(number));
    part.setAttribute('id',feedback?.declarationSelection??`ls-declaration-${randomUUID()}`);
    if (document.getElementById(part.getAttribute('id')!)) part.setAttribute('id',`ls-declaration-${randomUUID()}`);
    const transposition=ctx.partTranspose?.element;
    const baseline=transposition && child(transposition,'part-transpose');
    if (baseline) part.appendChild(baseline.cloneNode(true));
    else {
      const transpose=appendElement(part,'part-transpose');
      if (ctx.transposeDiatonic!==undefined) appendElement(transpose,'diatonic',String(ctx.transposeDiatonic));
      appendElement(transpose,'chromatic',String(ctx.transpose));
    }
    placeDeclaration(attrs,part);
    return part;
  }
  function removeAlternative() {
    if (ctx.staffCount===1 || (alternative!.parentNode as Element).hasAttribute('number')) {
      alternative!.parentNode!.removeChild(alternative!);
    } else {
      // Preserve the other staves of an all-staff alternative.
      const global=alternative!.parentNode as Element;
      global.removeChild(alternative!);
      for (let staff=1;staff<=ctx.staffCount;staff++) if (staff!==position.staff && contextAt(bar,at,staff).partTranspose?.clef===alternative) {
        const scoped=partAt({...position,staff});
        scoped.insertBefore(alternative!.cloneNode(true),child(scoped,'part-transpose')!);
      }
    }
  }
  if (edit.type==='delete-declaration') { removeAlternative(); return feedback; }
  const destination=edit.type==='move-declaration'?edit.position:position;
  if (edit.type==='move-declaration') {
    if (destination.partId===position.partId && destination.measureIndex===position.measureIndex && destination.staff===position.staff && new Fraction(destination.offset).equals(position.offset)) return feedback;
    removeAlternative();
  }
  const part=partAt(destination);
  if (!part.hasAttribute('id')) part.setAttribute('id',`ls-declaration-${randomUUID()}`);
  let target=child(part,'part-clef');
  if (!target) { target=alternative.cloneNode(true) as Element; part.insertBefore(target,child(part,'part-transpose')!); }
  if (edit.type==='set-clef') writeClef(target,edit.clef,edit.octaveChange);
  const nativeClef=index.declarations.findLast(d=>matchesDeclarationPosition(d.view,'clef',destination));
  return feedback?{selection:[],declarationSelection:nativeClef?.view.id??part.getAttribute('id')!}:undefined;
}
