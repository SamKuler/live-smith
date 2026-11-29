import type { Element } from '@xmldom/xmldom';
import { writeHarmonyFrame } from './harmony-frame.js';
import { harmonyGroups, readHarmony } from './annotation-index.js';
import type { AnnotationChange, HarmonyDegree, PitchClass } from './annotation-types.js';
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
export function writeHarmony(element: Element, input: Extract<AnnotationChange, {
  kind: 'harmony';
}>): void {
  const change = resolveHarmonyWrite(input);
  const groups = harmonyGroups(element), group = groups[change.chordIndex];
  if (!group) throw new ScoreError('invalid-edit', 'Choose an existing harmony group.');
  writeHarmonyFrame(element, change);
  if (Object.keys(change).every(field => ['kind', 'chordIndex', 'frame', 'printFrame'].includes(field))) return;
  if (group[0]!.localName !== 'root')
    throw new ScoreError('invalid-edit', 'Choose a root-based harmony group to edit.');
  const before = readHarmony(element)[change.chordIndex]!;
  const after = groups[change.chordIndex + 1]?.[0] ?? childElements(element).find(value => ['frame', 'offset', 'footnote', 'level', 'staff'].includes(value.localName!)) ?? null;
  const get = (name: string) => group.find(value => value.localName === name);
  const ensure = (name: string) => {
    const old = get(name);
    if (old)
      return old;
    const order = ['root', 'kind', 'inversion', 'bass', 'degree'];
    const before = group.find(value => order.indexOf(value.localName!) > order.indexOf(name)) ?? after;
    const added = appendElement(element, name);
    element.insertBefore(added, before);
    return added;
  };
  if (change.root)
    pitchClass(get('root')!, 'root', change.root);
  const changesSuffix = change.kindValue !== undefined || change.degrees !== undefined;
  if (changesSuffix && change.kindText === undefined || change.kindText === null) {
    const kind = ensure('kind');
    for (const name of ['text', 'use-symbols']) kind.removeAttribute(name);
    for (const entry of group.filter(value => value.localName === 'degree')) entry.removeAttribute('print-object');
  }
  if (change.kindValue !== undefined) {
    replaceText(ensure('kind'), change.kindValue);
    const step = child(get('root')!, 'root-step');
    if (change.kindValue === 'none') step?.setAttribute('text', '');
    else if (step?.getAttribute('text') === '') step.removeAttribute('text');
  }
  if (change.kindText !== undefined) {
    const kind = ensure('kind');
    if (change.kindText === null) kind.removeAttribute('text');
    else { kind.setAttribute('text', change.kindText); kind.setAttribute('use-symbols', 'no'); }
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
}
export function previewHarmonyChange(element: Element, change: Extract<AnnotationChange, { kind: 'harmony' }>): string {
  const draft = element.cloneNode(true) as Element;
  writeHarmony(draft, change);
  return readHarmony(draft)[change.chordIndex]!.symbol;
}
