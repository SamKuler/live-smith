import { randomUUID } from 'node:crypto';
import { DOMParser, type Document, type Element } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { appendOrderedNoteChild } from './operations.js';
import { appendElement, child, childElements } from './xml.js';
import { appendDrumAppearance } from './drum-appearance.js';
import { transformInstrument } from './event-transform.js';
import { ScoreError, type ScoreEventLane, type ScoreEventLaneMapping } from './types.js';
import type { ScoreClipboardFragment } from './clipboard-fragment.js';
import type { clipboardSourceDocument } from './clipboard-source.js';
import type { ClipboardLaneMapping } from './clipboard-paste.js';

const fail = (message: string): never => { throw new ScoreError('invalid-edit', message); };
const fresh = () => `ls-instrument-${randomUUID()}`;
const references = (note: Element) => childElements(note).filter(element => ['instrument', 'play'].includes(element.localName!) && element.hasAttribute('id'));

/** Resolve partial inspection or complete paste mappings against the same cursor and private document. */
export function prepareClipboardLanes(document: Document, fragment: ScoreClipboardFragment,
  source: ReturnType<typeof clipboardSourceDocument>, mappings: readonly ClipboardLaneMapping[], target: ScoreEventLane) {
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
  const defaults = new Map<string, string>();
  for (const partId of new Set(mappings.map(mapping => mapping.to.partId))) {
    const relevant = mappings.filter(mapping => mapping.to.partId === partId), declaration = destination(partId);
    const existing = childElements(declaration, 'score-instrument');
    const imports = relevant.some(mapping => !mapping.to.instrumentId && segments(mapping.lane).some(segment => references(source.index.notes.get(segment.id)!.element).length > 0));
    const implicitTarget = [...targetIndex.notes.values()].some(note => note.view.partId === partId && note.view.kind !== 'rest' && !child(note.element, 'instrument'));
    const implicitSource = relevant.some(mapping => !mapping.to.instrumentId && segments(mapping.lane).some(segment => {
      const note = source.index.notes.get(segment.id)!; return note.view.kind !== 'rest' && references(note.element).length === 0;
    }));
    if (!imports || existing.length > 1 || !implicitTarget && !implicitSource) continue;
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
    for (const note of targetIndex.notes.values()) if (note.view.partId === partId && note.view.kind !== 'rest' && !child(note.element, 'instrument')) appendOrderedNoteChild(note.element, 'instrument').setAttribute('id', id);
  }
  const instrumentIds = new Map<string, string>(), playerIds = new Map<string, string>();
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
  return { anchorLane, lanes: result };
}

export function clipboardInstrumentRequired(document: Document, fragment: ScoreClipboardFragment,
  source: ReturnType<typeof clipboardSourceDocument>, mapping: ClipboardLaneMapping): boolean {
  const lane = fragment.lanes.find(value => value.id === mapping.lane)!;
  const destination = childElements(child(document.documentElement!, 'part-list')!, 'score-part').find(part => part.getAttribute('id') === mapping.to.partId)!;
  const instruments = childElements(destination, 'score-instrument').map(item => item.getAttribute('id')!);
  return fragment.events.flatMap(event => event.segments).filter(segment => segment.lane === lane.id).some(segment => {
    const note = source.index.notes.get(segment.id)!;
    return transformInstrument(instruments, references(note.element).map(ref => ref.getAttribute('id')!), lane.part, mapping.to.partId, true, mapping.to.instrumentId, note.view.kind === 'rest').required;
  });
}
