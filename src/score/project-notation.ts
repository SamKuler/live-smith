import { occurrenceVisits, visitSourceWindow } from './occurrence-playback.js';
import Fraction from 'fraction.js';
import { writtenWindow, windowCanonicalId } from './project-written-window.js';
import { uiMessage, type UiMessage } from '../i18n/ui-message.js';
import { placedSourceNotation } from './project-source-tail.js';
import { placeProjectMeasures, type PlacedPart } from './project-measures.js';
import { measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import { rational } from './rhythm-time.js';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { indexScoreTies } from './ties.js';
import type { ScoreProjectV3 } from './project.js';
import { ScoreError, type ScoreDocumentView, type ScoreTransformTarget } from './types.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from './xml.js';

export interface ProjectNode {
  occurrenceId: string;
  sourceId: string;
  localId: string;
  sustainId: string | undefined;
  pitchContext?: Pick<IndexedScoreNote, 'transpose' | 'tuning'>;
  markingSustains: ReadonlySet<string> | undefined;
  traversal?: number;
  phase?: number;
  cropOffset?: Fraction;
  sustainOffset?: Fraction;
}

/** The rendered IDs and their owners are assigned together while copying written notation. */
export function projectNotation(owner: ScoreProjectV3, idStyle: 'stable' | 'legacy' = 'stable', legacyBody = false) {
  const nodes = new Map<string, ProjectNode>();
  const displays = new Map<string, Map<string, string>>();
  const diagnostics: UiMessage[] = [];
  const inputs = new Map(owner.sources.map(source => {
    const notation = legacyBody ? source.document.xml : placedSourceNotation(source.document).xml;
    const root = parseMusicXml(notation).documentElement!;
    const index = indexMusicXml(root.ownerDocument!), { notes, view, annotations } = index;
    const clock = measureTimeline(index);
    const boundIds = new Set(source.document.bindings.map(binding => binding.noteId));
    const ties = indexScoreTies([...notes.values()].filter(note => !boundIds.has(note.view.id)));
    const sustains = new Map([...ties.groups].map(([id, group]) => [id, JSON.stringify(['note', group[0]!.view.id])]));
    for (const { noteId, source: binding } of source.document.bindings) {
      sustains.set(noteId, JSON.stringify(['binding', binding.groupId, binding.sourceId]));
    }
    const markingSustains = new Map<string, Set<string>>();
    for (const { view: marking, note } of [...annotations.endpoints, ...annotations.annotations]) {
      const hosts = marking.kind === 'slur' ? marking.endpoints.flatMap(endpoint => endpoint.noteId ? [endpoint.noteId] : [])
        : note ? [note.view.id] : [];
      if (!hosts.length) continue;
      const required = markingSustains.get(marking.id) ?? new Set();
      for (const id of hosts) required.add(sustains.get(id)!);
      markingSustains.set(marking.id, required);
    }
    const starts = new Map<string, Fraction>(), sustainStarts = new Map<string, Fraction>();
    for (const note of notes.values()) {
      const start = clock.at(clock.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!,new Fraction(note.view.at));
      const sustain = sustains.get(note.view.id)!;
      starts.set(note.view.id,start);
      if (!sustainStarts.has(sustain) || start.compare(sustainStarts.get(sustain)!)<0) sustainStarts.set(sustain,start);
    }
    return [source.id, { root, index, clock, notes, notation, starts, sustainStarts, document:source.document, sustains, markingSustains, title: view.title || view.parts[0]?.name || '' }] as const;
  }));
  const xml = parseMusicXml('<score-partwise><work/><part-list/></score-partwise>');
  const root = xml.documentElement!, list = child(root, 'part-list')!;
  appendElement(child(root, 'work')!, 'work-title', owner.title);
  const parts: PlacedPart[] = [], writtenLanes = new Set<string>();
  const laneIds = new Map<string, Set<string>>();
  const windows = new Map<string, ReturnType<typeof writtenWindow>>();
  for (const occurrence of occurrenceVisits(owner.occurrences)) {
    const source = inputs.get(occurrence.sourceId)!;
    const { notes, sustains, markingSustains } = source;
    let window: ReturnType<typeof writtenWindow> | undefined;
    let playbackSpan: Fraction | undefined;
    if (occurrence.sourceStart !== undefined) {
      const { start, end } = visitSourceWindow(occurrence)!;
      playbackSpan = occurrence.playLength ? rational(occurrence.playLength) : end.sub(start);
      const key = JSON.stringify([occurrence.sourceId, start.toFraction(), end.toFraction(), occurrence.playLength]);
      window = windows.get(key);
      if (!window) {
        const length = occurrence.playLength ? rational(occurrence.playLength) : undefined;
        try { window = writtenWindow(source.notation,source.document,start,end,false,length); }
        catch (error) {
          if (!(error instanceof ScoreError) || error.code !== 'unsupported-musicxml') throw error;
          diagnostics.push(uiMessage('Source {source}, window {start}–{end}: {reason}',
            { source:source.title, start:occurrence.sourceStart, end:occurrence.sourceEnd!, reason:error.displayMessage }));
          window = writtenWindow(source.notation,source.document,start,end,true,length);
        }
        windows.set(key,window);
      }
    }
    const { root: input, index, clock } = window ?? source;
    // Storage IDs permit hyphens and exclude periods. The separator stays outside the encoded occurrence.
    const prefix = (idStyle === 'stable' ? occurrence.id.replaceAll('-', '.').replace(':', '·') : occurrence.id) + '-';
    const lane = occurrence.laneId ?? occurrence.id;
    const lanePrefix = (idStyle === 'stable' ? lane.replaceAll('-', '.') : lane) + '-';
    const listElements = childElements(child(input, 'part-list')!);
    const declarations = new Set(listElements.flatMap(declaration => [declaration, ...Array.from(declaration.getElementsByTagName('*'))])
      .flatMap(element => element.hasAttribute('id') ? [element.getAttribute('id')!] : []));
    const prefixFor = (id: string) => (declarations.has(id) ? lanePrefix : prefix) + id;
    const ids = new Map<string, string>();
    displays.set(occurrence.id, ids);

    for (const element of [...listElements, ...childElements(input, 'part')]) {
      const copy = xml.importNode(element, true);
      for (const node of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
        for (const attribute of Array.from(node.attributes)) {
          if (attribute.localName === 'href' && attribute.value.startsWith('#')) attribute.value = '#' + prefixFor(attribute.value.slice(1));
          if (attribute.name === 'startid' || attribute.name === 'endid') attribute.value = prefixFor(attribute.value);
        }
        const id = node.getAttribute('id');
        if (id) {
          const display = prefixFor(id);
          if (declarations.has(id)) { const owners = laneIds.get(display) ?? new Set(); owners.add(occurrence.id); laneIds.set(display, owners); }
          const fragment = window?.notes.get(id);
          const provenance = fragment ?? (window && !declarations.has(id) ? windowCanonicalId(id) : undefined);
          const localId = provenance?.localId ?? id, sustainId = sustains.get(localId);
          if (!ids.has(localId)) ids.set(localId, display);
          if (provenance) {
            const alias = JSON.stringify([provenance.traversal,localId]); if (!ids.has(alias)) ids.set(alias,display);
          }
          const note = notes.get(localId);
          if (!nodes.has(display)) nodes.set(display, { occurrenceId: occurrence.id, sourceId: occurrence.sourceId, localId, sustainId, markingSustains: markingSustains.get(localId),
            ...(note ? { pitchContext: { transpose: note.transpose, tuning: note.tuning } } : {}),
            ...(provenance ? { traversal: provenance.traversal } : {}),
            ...(fragment ? { phase:fragment.phase, cropOffset:fragment.cropOffset,
              sustainOffset:source.starts.get(localId)!.add(fragment.cropOffset).sub(source.sustainStarts.get(sustainId!)!) } : {}) });
          node.setAttribute('id', display);
        }
      }
      if (!writtenLanes.has(lane)) (element.localName === 'part' ? root : list).appendChild(copy);
      if (element.localName === 'part') parts.push({ occurrence: occurrence.id, element: copy, measures: index.measures.filter(m => m.partId === element.getAttribute('id')), clock, at: rational(occurrence.at ?? '0'), ...(window ? { positions:window.positions } : {}), ...(playbackSpan ? { playbackSpan } : {}) });
    }
    writtenLanes.add(lane);
  }
  const reference = inputs.get(owner.sources[0]!.id)!;
  const measures = placeProjectMeasures(parts, legacyBody, { measures: reference.index.measures, clock: reference.clock });
  const view: ScoreDocumentView = { format: 'musicxml', version: 1, revision: owner.revision, xml: serializeMusicXml(xml), ...(diagnostics.length ? { diagnostics } : {}) };
  let clock: MeasureTimeline | undefined;
  function writtenTarget(target: ScoreTransformTarget): ScoreTransformTarget {
    if (!('sharedAt' in target)) return target;
    clock ??= measureTimeline(indexMusicXml(xml));
    const where = clock.locate(target.partId, rational(target.sharedAt));
    if (where.kind === 'measure') return { partId: target.partId, measureIndex: where.measure.measureIndex, offset: where.offset.toFraction() };
    if (where.before && where.start.equals(target.sharedAt)) return { partId: target.partId, measureIndex: where.before.measureIndex, offset: where.before.span.toFraction() };
    throw new ScoreError('invalid-edit', 'Choose a written beat in the full score or open the source to edit a gap.');
  }
  const sources = Array.from(inputs, ([id, source]) => ({ id, title: source.title }));
  return { view, sources, writtenTarget, measures, displayId(occurrence: string, id: string, traversal?: number) {
      const ids = displays.get(occurrence);
      return (traversal === undefined ? undefined : ids?.get(JSON.stringify([traversal,id]))) ?? ids?.get(id);
    },
    resolve(id: string, occurrence?: string): ProjectNode {
      const node = nodes.get(id);
      if (!node) throw new ScoreError('invalid-edit', 'Choose an item in the current full score.');
      return occurrence && laneIds.get(id)?.has(occurrence) ? { ...node, occurrenceId: occurrence } : node;
    } };
}

export type ProjectNotation = ReturnType<typeof projectNotation>;
