import type { InstrumentDefinitions } from './instrument-definition.js';
import { materializePartTime } from './measure-structure.js';
import { measureTimeline } from './measure-timeline.js';
import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import { qname } from 'xml-name-validator';
import type { Document, Element } from '@xmldom/xmldom';
import { appendScorePartDeclaration, appendScorePartSetup, appendScoreMeasureRests, resolveScorePartTemplate } from './part-template.js';
import { InheritedPartDeclarations } from './inherited-part-declarations.js';
import { nativePitchView } from './layout-pitch-interval.js';
import { contextAt, indexMusicXml } from './index.js';
import { decimalText } from './rhythm-time.js';
import { measureDivisions, movement } from './rhythm-xml.js';
import { appendElement, child, childElements, XML_NAMESPACE } from './xml.js';
import { ScoreError, type AddScorePartEdit, type ScorePosition } from './types.js';

type Meter = { signature: string; element: Element };
const newId = () => `ls-note-${randomUUID()}`;

const fail = (message: string): never => { throw new ScoreError('invalid-edit', message); };
function meter(time: Element): Meter {
  const fields = childElements(time).filter(element => ['beats', 'beat-type', 'senza-misura'].includes(element.localName!));
  const signature = fields.map(element => `${element.localName}:${(element.textContent ?? '').trim().split('+').map(value => { const trimmed = value.trim(); return /^\d+$/u.test(trimmed) ? BigInt(trimmed).toString() : trimmed; }).join('+')}`).join('|');
  return { signature, element: time };
}
function appendTime(attributes: Element, time: Element, declarations: InheritedPartDeclarations): void {
  const copy = declarations.copy(time);
  copy.removeAttribute('number');
  attributes.appendChild(copy);
}

export function addScorePart(document: Document, edit: AddScorePartEdit, definitions?: InstrumentDefinitions): ScorePosition {
  if (!qname(edit.partId) || edit.partId.includes(':')) fail('Choose a valid MusicXML part ID.');
  const root = document.documentElement!, list = child(root, 'part-list')!;
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.getAttribute('id') === edit.partId || node.getAttributeNS(XML_NAMESPACE, 'id') === edit.partId)
      fail('Choose a part ID that is not already used in the score.');
    pending.push(...childElements(node));
  }
  const index = indexMusicXml(document), reference = index.measures.filter(value => value.partId === edit.referencePartId);
  if (!reference.length || reference.some(value => value.span.compare(0) <= 0)) fail('Choose a reference part with writable measures.');
  const part = resolveScorePartTemplate({ ...edit, id: edit.partId },definitions), native = nativePitchView(root);
  let referenceContext: ReturnType<typeof contextAt> | undefined;
  if (edit.referenceStaff !== undefined) {
    referenceContext = contextAt(reference[0]!, new Fraction(0), edit.referenceStaff);
    if (edit.referenceStaff > referenceContext.staffCount) fail('Choose a reference staff that exists at the start of the part.');
  }
  const declarations = new InheritedPartDeclarations();
  appendScorePartDeclaration(list, part);
  const body = appendElement(root, 'part'); body.setAttribute('id', edit.partId);
  let staffCount = 1, active = new Map<number, Meter>(), common: Meter | undefined, shared: Meter | undefined;
  for (const [measureIndex, source] of reference.entries()) {
    const target = appendElement(body, 'measure');
    for (const name of ['number', 'implicit', 'non-controlling']) if (source.element.hasAttribute(name)) target.setAttribute(name, source.element.getAttribute(name)!);
    const events = source.entries.flatMap(entry => {
      if (entry.node.nodeType !== 1) return [];
      const element = entry.node as Element;
      if (element.namespaceURI !== source.element.namespaceURI || element.localName !== 'attributes') return [];
      return [{ at: entry.before, element }];
    }).sort((a, b) => a.at.compare(b.at));
    const changes: { at: Fraction; time: Element }[] = [];
    for (let i = 0; i < events.length;) {
      const at = events[i]!.at; let j = i;
      while (j < events.length && events[j]!.at.equals(at)) {
        const element = events[j++]!.element, staves = child(element, 'staves');
        if (staves) staffCount = Number(staves.textContent);
        for (const time of childElements(element, 'time')) {
          const number = time.getAttribute('number'), parsed = number === null ? 0 : Number(number);
          if (number !== null && (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > staffCount)) fail('The reference part has an unsupported staff-specific meter.');
          const value = meter(time);
          if (!parsed) { common = value; active.clear(); }
          else active.set(parsed, value);
        }
      }
      const values = Array.from({ length: staffCount }, (_, n) => active.get(n + 1) ?? common);
      if (values.some(value => value?.signature !== values[0]?.signature)) fail('The reference part has different effective meters across its staves.');
      const effective = values[0];
      if (effective && (!shared || shared.signature !== effective.signature)) { changes.push({ at, time: effective.element }); shared = effective; }
      i = j;
    }
    const divisions = measureDivisions(source, [source.span, ...changes.map(change => change.at)]);
    const initial = appendElement(target, 'attributes'); appendElement(initial, 'divisions', decimalText(divisions));
    let cursor = new Fraction(0);
    for (const change of changes) {
      if (change.at.compare(0) < 0 || change.at.compare(source.span) > 0) fail('The reference part has a meter outside its measure.');
      if (change.at.equals(0)) appendTime(initial, change.time, declarations);
    }
    if (measureIndex === 0) appendScorePartSetup(initial, part, native, referenceContext && { context: referenceContext, declarations });
    for (const change of changes.filter(change => !change.at.equals(0))) {
      movement(target, null, cursor, change.at, divisions); cursor = change.at;
      appendTime(appendElement(target, 'attributes'), change.time, declarations);
    }
    movement(target, null, cursor, new Fraction(0), divisions);
    appendScoreMeasureRests(target, part.clefs.length, decimalText(source.span.mul(divisions)), newId);
  }
  declarations.finish(root);
  materializePartTime(newId,document,edit.partId,measureTimeline(indexMusicXml(document)).scoreEnd,true);
  return { partId: edit.partId, measureIndex: 0, offset: '0', voice: '1', staff: 1 };
}
