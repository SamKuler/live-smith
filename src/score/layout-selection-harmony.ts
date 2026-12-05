import type { Element } from '@xmldom/xmldom';
import type Fraction from 'fraction.js';
import { uiMessage } from '../i18n/ui-message.js';
import { notationPosition } from './annotation-time.js';
import { contextAt, type IndexedScoreMeasure } from './index.js';
import { transposeHarmony } from './layout-pitch.js';
import { contextViewInterval, mapViewFifths, nativePitchView } from './layout-pitch-interval.js';
import { NUMERAL_MODES } from './annotation-types.js';
import { ScoreError } from './types.js';
import { appendElement, child, childElements, childText } from './xml.js';

type PitchContext = ReturnType<typeof contextAt>;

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

export function sameHarmonyContext(element:Element, original:PitchContext, current:PitchContext, native:ReturnType<typeof nativePitchView>) {
  const opposite=native==='written'?'concert':'written';
  const a=contextViewInterval(original,native,opposite), b=contextViewInterval(current,native,opposite);
  const inherited=childElements(element,'numeral').some(n=>!child(n,'numeral-key'));
  if (inherited) {
    const oldFifths=original.key && childText(original.key,'fifths'), nextFifths=current.key && childText(current.key,'fifths');
    if (oldFifths !== nextFifths || (original.key && childText(original.key,'mode')) !== (current.key && childText(current.key,'mode'))) return false;
    if (oldFifths !== undefined && mapViewFifths(Number(oldFifths),a)!==mapViewFifths(Number(oldFifths),b)) return false;
  }
  if (a.chromatic===b.chromatic && a.diatonic===b.diatonic) return true;
  const left=element.cloneNode(true) as Element, right=element.cloneNode(true) as Element;
  transposeHarmony(left,a); transposeHarmony(right,b);
  return left.isEqualNode(right);
}

export function failHarmonyContext(partId:string,h:{element:Element;measure:number;at:Fraction}):never {throw new ScoreError('invalid-edit',uiMessage(
    'Part {part}, measure {measure}, beat {beat}: the unscoped harmony {id} needs the original first staff pitch context.',
    {part:partId,measure:h.measure+1,beat:h.at.toFraction(),id:h.element.getAttribute('id') ?? ''}));}

/** Preserve part-wide harmonies when another native staff becomes the first displayed staff. */
export function projectPrimaryHarmonies(measures:IndexedScoreMeasure[], primary:number) {
  if (primary===1) return;
  const native=nativePitchView(measures[0]!.element.ownerDocument!.documentElement!);
  for (const measure of measures) for (const entry of measure.entries) {
    const element=entry.node as Element;
    if (element.localName!=='harmony' || element.namespaceURI!==measure.element.namespaceURI || child(element,'staff')) continue;
    const at=notationPosition(element,entry.before,entry.divisions);
    const original=contextAt(measure,at,1), next=contextAt(measure,at,primary);
    if (sameHarmonyContext(element,original,next,native)) continue;
    localizeNumeralKey(element,original);
    if (!sameHarmonyContext(element,original,next,native)) failHarmonyContext(measure.partId,{element,measure:measure.measureIndex,at});
  }
}
