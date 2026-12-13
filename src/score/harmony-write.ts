import { numeralMeaning, requireNumeralKey, romanInversion, setDisplayText, writeNumeral } from './harmony-numeral.js';
import type { Element } from '@xmldom/xmldom';
import { writeHarmonyFrame } from './harmony-frame.js';
import { harmonyGroups, readHarmony } from './annotation-index.js';
import { HARMONY_SHARED_FIELDS, type AnnotationInsert, type AnnotationChange, type HarmonyDegree, type PitchClass } from './annotation-types.js';
import { harmonyDegreeAlteration } from './harmony-kinds.js';
import { resolveHarmonyWrite } from './harmony-symbol.js';
import { numberText } from './rhythm-time.js';
import { ScoreError } from './types.js';
import { appendElement, child, childElements, directText, orderedChild, replaceText } from './xml.js';

function pitchClass(element: Element, prefix: string, value: PitchClass): void {
  const step = orderedChild(element, `${prefix}-step`, [`${prefix}-step`, `${prefix}-alter`]);
  const alter = child(element, `${prefix}-alter`);
  if (directText(step) !== value.step || Number(alter ? directText(alter) : 0) !== value.alter) {
    if (step.hasAttribute('text')) step.setAttribute('text', value.step);
    alter?.removeAttribute('print-object');
  }
  replaceText(step, value.step);
  if (value.alter || alter)
    replaceText(orderedChild(element, `${prefix}-alter`, [`${prefix}-step`, `${prefix}-alter`]), numberText(value.alter));
}
function degree(element: Element, value: HarmonyDegree): void {
  for (const [name, text] of [['degree-value', numberText(value.value)], ['degree-alter', numberText(value.alter)], ['degree-type', value.type]] as const) {
    const leaf = orderedChild(element, name, ['degree-value', 'degree-alter', 'degree-type']);
    if (directText(leaf) !== text && name !== 'degree-alter') leaf.removeAttribute('text');
    replaceText(leaf, text);
  }
  if (value.printObject !== undefined) element.setAttribute('print-object', value.printObject ? 'yes' : 'no');
}
export type AuthoredNumeral = (harmony: Element, chordIndex: number, numeral: Element, previousMeaning: string | null) => void;
export function writeHarmony(element: Element, input: Extract<AnnotationChange, {
  kind: 'harmony';
}>, authored: AuthoredNumeral): void {
  const change = resolveHarmonyWrite(input);
  const groups = harmonyGroups(element), group = groups[change.chordIndex];
  if (!group) throw new ScoreError('invalid-edit', 'Choose an existing harmony group.');
  writeHarmonyFrame(element, change);
  if (Object.keys(change).every(field => field === 'kind' || field === 'chordIndex' || HARMONY_SHARED_FIELDS.has(field))) return;
  const numeral = group[0]!.localName === 'numeral' ? group[0] : undefined;
  if (group[0]!.localName === 'function' || change.numeral && !numeral || change.root && numeral)
    throw new ScoreError('invalid-edit', 'Choose a harmony group with the matching root type.');
  const before = readHarmony(element)[change.chordIndex]!;
  const after = groups[change.chordIndex + 1]?.[0] ?? childElements(element).find(value => value.namespaceURI === element.namespaceURI && ['frame', 'offset', 'footnote', 'level', 'staff'].includes(value.localName!)) ?? null;
  const get = (name: string) => group.find(value => value.localName === name);
  const ensure = (name: string) => {
    const old = get(name);
    if (old)
      return old;
    const order = ['root', 'kind', 'inversion', 'bass', 'degree'];
    const before = group.find(value => order.indexOf(value.localName!) > order.indexOf(name)) ?? after;
    const added = appendElement(element, name);
    element.insertBefore(added, before);
    const index = before ? group.indexOf(before) : -1;
    group.splice(index < 0 ? group.length : index, 0, added);
    return added;
  };
  if (change.root)
    pitchClass(get('root')!, 'root', change.root);
  const kindValue = change.kindValue ?? before.kind;
  if (numeral) {
    writeNumeral(numeral, change.numeral ?? {}, kindValue, before.kind);
  }
  const inversion = get('inversion');
  if (change.inversion === null) {
    if (inversion) element.removeChild(inversion);
  } else if (change.inversion !== undefined && before.inversion !== change.inversion) {
    replaceText(ensure('inversion'), String(change.inversion));
  }
  if (change.inversionText !== undefined && change.inversionText !== null && (change.inversion === null || (change.inversion === undefined && !inversion)))
    throw new ScoreError('invalid-edit', 'Choose an inversion for its display text.');
  const inversionValue = change.inversion === undefined ? before.inversion : change.inversion;
  if (inversionValue !== null) {
    const node = ensure('inversion');
    if (change.inversionText !== undefined) setDisplayText(node, change.inversionText);
    else if (numeral && (before.inversion !== inversionValue || kindValue !== before.kind) &&
      (before.inversionText === undefined || before.inversion !== null && before.inversionText === romanInversion(before.inversion, before.kind)))
      setDisplayText(node, romanInversion(inversionValue, kindValue) || null);
  }
  const changesSuffix = change.kindValue !== undefined || change.degrees !== undefined;
  if (!numeral && (changesSuffix && change.kindText === undefined || change.kindText === null)) {
    const kind = ensure('kind');
    for (const name of ['text', 'use-symbols']) kind.removeAttribute(name);
    for (const entry of group.filter(value => value.localName === 'degree')) entry.removeAttribute('print-object');
  }
  if (change.kindValue !== undefined) {
    replaceText(ensure('kind'), change.kindValue);
    const root = get('root'), step = root && child(root, 'root-step');
    if (change.kindValue === 'none') step?.setAttribute('text', '');
    else if (step?.getAttribute('text') === '') step.removeAttribute('text');
  }
  if (change.kindText !== undefined) {
    const kind = ensure('kind');
    if (change.kindText === null) kind.removeAttribute('text');
    else { kind.setAttribute('text', change.kindText); if (!numeral) kind.setAttribute('use-symbols', 'no'); }
  }
  if (change.replaceSpelling) {
    if (change.root) {
      if (change.kindValue !== 'none') child(get('root')!, 'root-step')?.removeAttribute('text');
      child(get('root')!, 'root-alter')?.removeAttribute('print-object');
      child(get('root')!, 'root-alter')?.removeAttribute('location');
    }
    const bass = get('bass');
    if (change.bass && bass) {
      child(bass, 'bass-step')?.removeAttribute('text');
      child(bass, 'bass-alter')?.removeAttribute('print-object');
      child(bass, 'bass-alter')?.removeAttribute('location');
      const separator = child(bass, 'bass-separator'); if (separator) bass.removeChild(separator);
    }
  }
  if (change.bass === null) {
    const bass = get('bass');
    if (bass)
      element.removeChild(bass);
  }
  else if (change.bass)
    pitchClass(ensure('bass'), 'bass', change.bass);
  if (change.degrees) {
    const previous = group.filter(value => value.localName === 'degree');
    const used = new Set<number>(), nextKind = change.kindValue ?? before.kind;
    const key = (kind: string, value: HarmonyDegree) => [value.value, harmonyDegreeAlteration(kind, value), value.type === 'subtract'].join(':');
    const matches = change.degrees.map(value => {
      const index = before.degrees.findIndex((old, i) => !used.has(i) && key(before.kind, old) === key(nextKind, value));
      if (index >= 0) used.add(index);
      return index;
    });
    // A retained degree keeps its own node even when another degree was removed or the order changed.
    for (const [i, value] of change.degrees.entries()) {
      let index = matches[i]!;
      if (index < 0) {
        index = before.degrees.findIndex((old, n) => !used.has(n) && old.value === value.value && (old.type === 'subtract') === (value.type === 'subtract'));
        if (index >= 0) used.add(index);
      }
      const target = index >= 0 ? previous[index]! : appendElement(element, 'degree');
      degree(target, value); element.insertBefore(target, after);
    }
    for (const [i, target] of previous.entries()) if (!used.has(i)) element.removeChild(target);
  }
  if (numeral) {
    const previous = before.numeral === null ? null : numeralMeaning(before);
    if (previous !== numeralMeaning(readHarmony(element)[change.chordIndex]!))
      authored(element, change.chordIndex, numeral, previous);
  }
}
export function initializeHarmony(element: Element, input: Extract<AnnotationInsert, {kind:'harmony'}>, authored: AuthoredNumeral): Element {
  const structure = resolveHarmonyWrite(input);
  appendElement(element, structure.numeral ? 'numeral' : 'root');
  appendElement(element, 'kind');
  writeHarmony(element, { ...structure, chordIndex: 0 }, authored);
  return element;
}
export function previewHarmonyChange(element: Element, change: Extract<AnnotationChange, { kind: 'harmony' }>, inheritedKey?: Element) {
  const draft = element.cloneNode(true) as Element;
  writeHarmony(draft, change, (_harmony, _index, numeral) => requireNumeralKey(numeral, inheritedKey));
  return readHarmony(draft)[change.chordIndex]!;
}
