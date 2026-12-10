import { clipboardChannelPlan } from './clipboard-instrument-routes.js';
import { layoutNoteSelected } from './layout-selection.js';
import type { LayoutScope } from './layout-edit-scope.js';
import { compatibleInstrumentIds } from './instrument-choices.js';
import { instrumentPartAt } from './percussion-position.js';
import { measureTimeline } from './measure-timeline.js';
import { transformTargetTime } from './event-transform-plan.js';
import { randomUUID } from 'node:crypto';
import { DOMParser, type Document, type Element } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { appendOrderedNoteChild } from './operations.js';
import { appendElement, child, childElements } from './xml.js';
import { appendDrumAppearance } from './drum-appearance.js';
import { transformInstrument } from './event-transform.js';
import { ScoreError, type ScorePasteTarget, type ScoreEventLaneMapping } from './types.js';
import type { ScoreClipboardFragment } from './clipboard-fragment.js';
import type { clipboardSourceDocument } from './clipboard-source.js';
import type { ClipboardLaneMapping } from './clipboard-paste.js';

const fail = (message: string): never => { throw new ScoreError('invalid-edit', message); };
const fresh = () => `ls-instrument-${randomUUID()}`;
const references = (note: Element) => childElements(note).filter(element => ['instrument', 'play'].includes(element.localName!) && element.hasAttribute('id'));

/** Compare the two standard instrument containers without changing their payload or the owner document. */
function comparableDeclaration(element: Element): Element {
  const copy = element.cloneNode(true) as Element;
  copy.removeAttribute('id');
  for (let parent: Element | null = element; parent; parent = parent.parentElement) {
    const space = parent.getAttribute('xml:space');
    if (space === 'preserve') return copy;
    if (space === 'default') break;
  }
  for (const node of Array.from(copy.childNodes)) {
    if (node.nodeType === node.TEXT_NODE && !/[^ \t\r\n]/u.test(node.nodeValue!)) copy.removeChild(node);
  }
  return copy;
}

/** Resolve partial inspection or complete paste mappings against the same cursor and private document. */
export function prepareClipboardLanes(document: Document, fragment: ScoreClipboardFragment,
  source: ReturnType<typeof clipboardSourceDocument>, mappings: readonly ClipboardLaneMapping[], target: ScorePasteTarget, layout?: LayoutScope) {
  const anchorLane = fragment.events.flatMap(event => event.segments).find(segment => segment.id === fragment.anchor)!.lane;
  const anchor = mappings.find(mapping => mapping.lane === anchorLane)?.to;
  if (anchor && (anchor.partId !== target.partId || anchor.staff !== target.staff || anchor.voice !== target.voice))
    fail('Map the anchor to the part, staff and voice at the cursor.');
  const partList = child(document.documentElement!, 'part-list')!, targetIndex = indexMusicXml(document);
  const lanes = new Map(fragment.lanes.map(lane => [lane.id, lane]));
  const byLane = new Map(fragment.lanes.map(lane => [lane.id, [] as ScoreClipboardFragment['events'][number]['segments']]));
  for (const event of fragment.events) for (const segment of event.segments) byLane.get(segment.lane)!.push(segment);
  const segments = (lane: string) => byLane.get(lane)!;
  const destination = (id: string) => childElements(partList, 'score-part').find(value => value.getAttribute('id') === id) ?? fail('Choose a part that exists in this score.');
  const defaults = new Map<string, string>(), needsMapping = new Set<string>();
  const declaredIds = new Map<string, string[]>();
  const timed = new Set(Array.from(document.getElementsByTagName('midi-instrument'))
    .filter(item => item.parentNode?.localName === 'sound').map(item => item.getAttribute('id')));
  // A copied declaration has a fragment-local ID. An equivalent static destination can keep its existing route.
  mappings = mappings.map(mapping => {
    const target = destination(mapping.to.partId);
    const existing = childElements(target, 'score-instrument');
    declaredIds.set(mapping.to.partId, existing.map(item => item.getAttribute('id')!));
    if (mapping.to.instrumentId || existing.length !== 1) return mapping;
    const id = existing[0]!.getAttribute('id')!;
    if (timed.has(id)) return mapping;
    const notes = segments(mapping.lane).map(segment => source.index.notes.get(segment.id)!);
    const ids = new Set(notes.flatMap(note => references(note.element).map(ref => ref.getAttribute('id'))));
    if (ids.size !== 1 || !notes.some(note => note.view.kind === 'pitched') || notes.some(note => note.view.kind === 'unpitched')) return mapping;
    const from = notes[0]!.partDeclaration;
    for (const tag of ['score-instrument', 'midi-instrument']) {
      const definition = childElements(from, tag).find(item => ids.has(item.getAttribute('id')));
      const receiver = childElements(target, tag).find(item => item.getAttribute('id') === id);
      if (!definition || !receiver) return mapping;
      if (!comparableDeclaration(definition).isEqualNode(comparableDeclaration(receiver))) return mapping;
    }
    return { lane: mapping.lane, to:{...mapping.to, instrumentId:id} };
  });
  for (const partId of new Set(mappings.map(mapping => mapping.to.partId))) {
    const relevant = mappings.filter(mapping => mapping.to.partId === partId), declaration = destination(partId);
    const existing = childElements(declaration, 'score-instrument');
    const imports = relevant.filter(mapping => !mapping.to.instrumentId && segments(mapping.lane).some(segment => references(source.index.notes.get(segment.id)!.element).length > 0));
    if (!imports.length || existing.length > 1) continue;
    const implicitTarget = [...targetIndex.notes.values()].filter(note => note.view.partId === partId && note.view.kind !== 'rest' && !child(note.element, 'instrument'));
    const implicitSource = relevant.some(mapping => !mapping.to.instrumentId && segments(mapping.lane).some(segment => {
      const note = source.index.notes.get(segment.id)!; return note.view.kind !== 'rest' && references(note.element).length === 0;
    }));
    if (!implicitTarget.length && !implicitSource) continue;
    if (layout && implicitTarget.some(({view}) => !layoutNoteSelected(layout, partId, view.staff, view.voice))) {
      // Importing another route would require assigning the existing implicit notes, including hidden staves.
      for (const mapping of imports) needsMapping.add(mapping.lane);
      continue;
    }
    let id: string;
    if (existing.length === 1) id = existing[0]!.getAttribute('id')!;
    else {
      id = fresh(); const item = document.createElement('score-instrument'); item.setAttribute('id', id); appendElement(item, 'instrument-name', 'Instrument');
      const before = childElements(declaration).find(value => ['player', 'midi-device', 'midi-instrument'].includes(value.localName!));
      declaration.insertBefore(item, before ?? null);
    }
    if (!childElements(declaration, 'midi-instrument').some(item => item.getAttribute('id') === id)) {
      const midi = document.createElement('midi-instrument'); midi.setAttribute('id', id); appendElement(midi, 'midi-program', '1'); declaration.appendChild(midi);
    }
    defaults.set(partId, id);
    for (const note of implicitTarget) appendOrderedNoteChild(note.element, 'instrument').setAttribute('id', id);
  }
  const instrumentIds = new Map<string, string>(), playerIds = new Map<string, string>();
  const receive = clipboardChannelPlan(targetIndex,partList);
  const mapInstrument = (sourcePartId: string, targetPartId: string, sourceId: string) => {
    const key = JSON.stringify([sourcePartId, targetPartId, sourceId]), known = instrumentIds.get(key);
    if (known) return known;
    const part = fragment.parts.find(value => value.id === sourcePartId)!;
    const definitions = part.instruments.map(value => new DOMParser().parseFromString(value, 'application/xml').documentElement!).filter(value => value.getAttribute('id') === sourceId);
    if (!definitions.length) return fail('The source instrument declaration is unavailable.');
    const target = destination(targetPartId), id = fresh(); instrumentIds.set(key, id);
    const appearance = part.appearances?.find(item => item.id === sourceId);
    if (appearance) appendDrumAppearance(target,id,appearance);
    for (const definition of definitions) {
      const clone = document.importNode(definition, true) as Element; clone.setAttribute('id', id);
      if (clone.localName === 'midi-instrument') receive(target,clone);
      const before = clone.localName === 'score-instrument' ? childElements(target).find(value => ['player', 'midi-device', 'midi-instrument'].includes(value.localName!)) : undefined;
      target.insertBefore(clone, before ?? null);
    }
    if (definitions.some(value => value.localName === 'score-instrument') && !definitions.some(value => value.localName === 'midi-instrument')) {
      const midi = document.createElement('midi-instrument'); midi.setAttribute('id', id); appendElement(midi, 'midi-program', '1'); target.appendChild(midi);
    }
    return id;
  };
  const walk = (element: Element): Element[] => [element, ...childElements(element).flatMap(walk)];
  const result: ScoreEventLaneMapping[] = [];
  for (const mapping of mappings) {
    if (needsMapping.has(mapping.lane)) continue;
    const lane = lanes.get(mapping.lane); if (!lane) return fail('Map each source lane to a destination.');
    const target = destination(mapping.to.partId), part = fragment.parts.find(value => value.id === lane.part)!;
    for (const segment of segments(lane.id)) {
      const note = source.index.notes.get(segment.id)!;
      for (const element of walk(note.element)) {
        if (element.namespaceURI || !['assess', 'wait', 'other-listen'].includes(element.localName!) || !element.hasAttribute('player')) continue;
        const original = element.getAttribute('player')!, key = JSON.stringify([lane.part, mapping.to.partId, original]);
        let id = playerIds.get(key);
        if (!id) {
          const definition = part.players.map(value => new DOMParser().parseFromString(value, 'application/xml').documentElement!).find(value => value.getAttribute('id') === original);
          if (!definition) return fail('The source player declaration is unavailable.');
          id = `ls-player-${randomUUID()}`; playerIds.set(key, id);
          const clone = document.importNode(definition, true) as Element; clone.setAttribute('id', id);
          const before = childElements(target).find(value => ['midi-device', 'midi-instrument'].includes(value.localName!)); target.insertBefore(clone, before ?? null);
        }
        element.setAttribute('player', id);
      }
      if (!mapping.to.instrumentId) {
        const refs = references(note.element);
        for (const ref of refs) ref.setAttribute('id', mapInstrument(lane.part, mapping.to.partId, ref.getAttribute('id')!));
        const implicit = defaults.get(mapping.to.partId);
        if (!refs.length && implicit && note.view.kind !== 'rest') appendOrderedNoteChild(note.element, 'instrument').setAttribute('id', implicit);
      }
    }
    result.push({ from: { partId: lane.part, voice: lane.voice, staff: lane.staff }, to: { ...mapping.to } });
  }
  const prepared = instrumentIds.size ? indexMusicXml(document) : targetIndex;
  const required = new Map<string, string[]>();
  let clock: ReturnType<typeof measureTimeline> | undefined, anchorBeat: ReturnType<typeof transformTargetTime> | undefined;
  for (const {lane, to} of mappings) {
    const declared = childElements(destination(to.partId), 'score-instrument').map(item => item.getAttribute('id')!);
    const base = prepared.view.parts.find(part => part.id === to.partId)!;
    const remap = needsMapping.has(lane);
    let choices = declaredIds.get(to.partId)!, needsChoice = remap;
    for (const segment of segments(lane)) {
      const note = source.index.notes.get(segment.id)!;
      let part = base;
      if (base.percussion?.some(item => item.keys)) {
        clock ??= measureTimeline(prepared);
        anchorBeat ??= transformTargetTime(prepared, target);
        const where = clock.locate(to.partId, anchorBeat.add(segment.at));
        const measure = where.kind === 'measure' ? where.measure : where.before ?? where.after!;
        const offset = where.kind === 'measure' ? where.offset.toFraction() : where.before ? measure.span.toFraction() : '0';
        part = instrumentPartAt(prepared, {partId: to.partId, measureIndex: measure.measureIndex, offset}, note.element);
      }
      const available = compatibleInstrumentIds(part, declared, [note.view.kind]);
      choices = choices.filter(id => available.includes(id));
      const refs = references(note.element).map(ref => ref.getAttribute('id')!);
      if (!remap && transformInstrument(part, declared, refs, note.view, true, to.instrumentId).required) needsChoice = true;
    }
    if (needsChoice) {
      if (!choices.length) return fail(remap ? 'Open the full score or its source to change the score structure.' : 'Choose an instrument declared by the destination part.');
      required.set(lane, choices);
    }
  }
  return { anchorLane, lanes: result, required };
}
