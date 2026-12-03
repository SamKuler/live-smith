import type { Element } from '@xmldom/xmldom';
import type Fraction from 'fraction.js';
import { uiMessage } from '../i18n/ui-message.js';
import { notationPosition } from './annotation-time.js';
import { contextAt, indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { transposeHarmony } from './layout-pitch.js';
import { contextViewInterval, mapViewFifths, nativePitchView } from './layout-pitch-interval.js';
import { InheritedPartDeclarations } from './inherited-part-declarations.js';
import type { ScoreStaffChange } from './staff-structure-types.js';
import { NUMERAL_MODES } from './annotation-types.js';
import { ScoreError } from './types.js';
import { appendElement, child, childElements, childText } from './xml.js';

type PitchContext = ReturnType<typeof contextAt>;
interface PitchDeclaration {
  field: Element;
  baseline: Element | undefined;
  next?: { field: Element; measure: number; at: Fraction };
}

interface PrimaryHarmony {
  element: Element; measure: number; at: Fraction; original: PitchContext; declarations: PitchDeclaration[];
}

/** An unscoped Roman numeral reads the first staff's traditional key unless it has its own. */
function localizeNumeralKey(harmony: Element, context: PitchContext) {
  const key = context.key;
  if (!key || child(key,'key-step')) return;
  const fifths = childText(key,'fifths'), mode = childText(key,'mode');
  if (!fifths || !NUMERAL_MODES.some(m=>m===mode)) return;
  for (const numeral of childElements(harmony,'numeral')) if (!child(numeral,'numeral-key')) {
    const local = appendElement(numeral,'numeral-key');
    appendElement(local,'numeral-fifths',fifths);
    appendElement(local,'numeral-mode',mode);
  }
}

/** Only primary declarations in force at an unscoped harmony can affect its pitch. */
export function primaryStaffHarmonies(measures: IndexedScoreMeasure[], change: ScoreStaffChange) {
  if (change.staff !== 1) return;
  const baseline = new Map<string,Element>(), active = new Map<string,PitchDeclaration>();
  const harmonies: PrimaryHarmony[] = [];
  for (const measure of measures) {
    const events = measure.entries.flatMap(e => {
      if (e.node.nodeType !== 1 || e.node.namespaceURI !== measure.element.namespaceURI) return [];
      const element = e.node as Element;
      if (element.localName === 'attributes') return [{element,at:e.before,harmony:false}];
      if (element.localName === 'harmony' && !child(element,'staff'))
        return [{element,at:notationPosition(element,e.before,e.divisions),harmony:true}];
      return [];
    }).sort((a,b)=>a.at.compare(b.at) || Number(a.harmony)-Number(b.harmony));
    for (const {element,at,harmony} of events) {
      if (harmony) {
        harmonies.push({element,at,measure:measure.measureIndex,original:contextAt(measure,at,1),declarations:[...active.values()]});
      } else if (change.type === 'add') for (const field of childElements(element)) {
        if (field.namespaceURI !== element.namespaceURI || !['key','transpose','for-part'].includes(field.localName!)) continue;
        const number=Number(field.getAttribute('number') ?? 0);
        if (number > 1) continue;
        const name = field.localName!;
        if (!number || measure.measureIndex===0 && at.equals(0)) {
          // A common declaration replaces every per-staff override, including generated ones.
          baseline.set(name,field);
          active.delete(name);
        } else {
          const prior = active.get(name);
          if (prior) prior.next = {field,measure:measure.measureIndex,at};
          active.set(name,{field,baseline:baseline.get(name)});
        }
      }
    }
  }
  if (!harmonies.length) return;
  const document = measures[0]!.element.ownerDocument!, native=nativePitchView(document.documentElement!);
  const opposite = native==='written'?'concert':'written';
  function same(h: PrimaryHarmony, current: PitchContext) {
    const a=contextViewInterval(h.original,native,opposite), b=contextViewInterval(current,native,opposite);
    const inherited=childElements(h.element,'numeral').some(n=>!child(n,'numeral-key'));
    if (inherited) {
      const oldFifths=h.original.key && childText(h.original.key,'fifths'), nextFifths=current.key && childText(current.key,'fifths');
      if (oldFifths !== nextFifths || (h.original.key && childText(h.original.key,'mode')) !== (current.key && childText(current.key,'mode'))) return false;
      if (oldFifths !== undefined && mapViewFifths(Number(oldFifths),a)!==mapViewFifths(Number(oldFifths),b)) return false;
    }
    if (a.chromatic===b.chromatic && a.diatonic===b.diatonic) return true;
    const left=h.element.cloneNode(true) as Element, right=h.element.cloneNode(true) as Element;
    transposeHarmony(left,a); transposeHarmony(right,b);
    return left.isEqualNode(right);
  }
  const fail=(h:PrimaryHarmony):never=>{throw new ScoreError('invalid-edit',uiMessage(
    'Part {part}, measure {measure}, beat {beat}: the unscoped harmony {id} needs the original first staff pitch context.',
    {part:change.partId,measure:h.measure+1,beat:h.at.toFraction(),id:h.element.getAttribute('id') ?? ''}));};
  if (change.type==='delete') {
    for (const h of harmonies) {
      const next=contextAt(measures[h.measure]!,h.at,2);
      if (same(h,next)) continue;
      localizeNumeralKey(h.element,h.original);
      if (!same(h,next)) fail(h);
    }
    return;
  }
  return () => {
    const edited = () => indexMusicXml(document).measures.filter(m=>m.partId===change.partId);
    const before = edited();
    const selected = new Set<PitchDeclaration>();
    const users = new Map<PitchDeclaration,PrimaryHarmony[]>();
    for (const h of harmonies) for (const value of h.declarations) {
      const others = users.get(value);
      if (others) others.push(h); else users.set(value,[h]);
    }
    const pending = new Set(harmonies);
    for (const h of pending) {
      pending.delete(h);
      const plain = contextAt(before[h.measure]!,h.at,1);
      const wanted = new Set(h.declarations.filter(value => selected.has(value)));
      const effective = () => {
        const uses = (name: string) => h.declarations.some(d=>d.field.localName===name && wanted.has(d));
        const transpose = uses('transpose') ? h.original : plain;
        return {...plain,key:uses('key') ? h.original.key : plain.key,
          partTranspose:uses('for-part') ? h.original.partTranspose : plain.partTranspose,
          transpose:transpose.transpose,transposeDiatonic:transpose.transposeDiatonic};
      };
      if (same(h,effective())) continue;
      const optional = h.declarations.filter(value => !wanted.has(value));
      for (const value of optional) wanted.add(value);
      if (!same(h,effective())) fail(h);
      for (const value of optional) {
        wanted.delete(value);
        if (!same(h,effective())) wanted.add(value);
      }
      for (const value of optional) if (wanted.has(value)) {
        selected.add(value);
        // This exact declaration may also be read by a harmony earlier in its interval.
        for (const affected of users.get(value)!) if (affected!==h) pending.add(affected);
      }
    }
    if (!selected.size) return;
    const copies = new InheritedPartDeclarations();
    const patches: {anchor:Element;copy:Element}[] = [];
    const authored = new Set([...selected].map(value=>value.field));
    for (const {field,baseline,next} of selected) {
      patches.push({anchor:field,copy:copies.copy(field)});
      if (!next || authored.has(next.field)) continue;
      // The source-only change at the end of this interval restores the empty staff's
      // own setting. Its opening and subsequent common declarations define that baseline.
      let reset: Element;
      if (baseline) reset = copies.copy(baseline);
      else {
        reset = document.createElement(field.localName!);
        if (field.localName==='key') appendElement(reset,'fifths','0');
        else {
          const target = field.localName==='for-part' ? appendElement(reset,'part-transpose') : reset;
          const c = contextAt(before[next.measure]!,next.at,1);
          if (c.transposeDiatonic!==undefined) appendElement(target,'diatonic',String(c.transposeDiatonic));
          appendElement(target,'chromatic',String(c.transpose));
        }
      }
      patches.push({anchor:next.field,copy:reset});
    }
    copies.finish(document.documentElement!);
    for (const {anchor,copy} of patches) {
      copy.setAttribute('number','1');
      anchor.parentNode!.insertBefore(copy,anchor.nextSibling);
    }
    const after=edited();
    for (const h of harmonies) if (!same(h,contextAt(after[h.measure]!,h.at,1))) fail(h);
  };
}
