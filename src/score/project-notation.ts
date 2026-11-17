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
}

/** The rendered IDs and their owners are assigned together while copying written notation. */
export function projectNotation(owner: ScoreProjectV3, idStyle: 'stable' | 'legacy' = 'stable') {
  const nodes = new Map<string, ProjectNode>();
  const displays = new Map<string, Map<string, string>>();
  const inputs = new Map(owner.sources.map(source => {
    const root = parseMusicXml(source.document.xml).documentElement!;
    const { notes, view, annotations } = indexMusicXml(root.ownerDocument!);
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
    return [source.id, { root, notes, sustains, markingSustains, title: view.title || view.parts[0]?.name || '' }] as const;
  }));
  const xml = parseMusicXml('<score-partwise><work/><part-list/></score-partwise>');
  const root = xml.documentElement!, list = child(root, 'part-list')!;
  appendElement(child(root, 'work')!, 'work-title', owner.title);
  for (const occurrence of owner.occurrences) {
    const { root: input, notes, sustains, markingSustains } = inputs.get(occurrence.sourceId)!;
    // Storage IDs permit hyphens and exclude periods. The separator stays outside the encoded occurrence.
    const prefix = (idStyle === 'stable' ? occurrence.id.replaceAll('-', '.') : occurrence.id) + '-';
    const ids = new Map<string, string>();
    displays.set(occurrence.id, ids);

    for (const element of [...childElements(child(input, 'part-list')!), ...childElements(input, 'part')]) {
      const copy = xml.importNode(element, true);
      for (const node of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
        for (const attribute of Array.from(node.attributes)) {
          if (attribute.localName === 'href' && attribute.value.startsWith('#')) attribute.value = '#' + prefix + attribute.value.slice(1);
          if (attribute.name === 'startid' || attribute.name === 'endid') attribute.value = prefix + attribute.value;
        }
        const id = node.getAttribute('id');
        if (id) {
          const display = prefix + id;
          ids.set(id, display);
          const note = notes.get(id);
          nodes.set(display, { occurrenceId: occurrence.id, sourceId: occurrence.sourceId, localId: id, sustainId: sustains.get(id), markingSustains: markingSustains.get(id), ...(note ? { pitchContext: { transpose: note.transpose, tuning: note.tuning } } : {}) });
          node.setAttribute('id', display);
        }
      }
      (element.localName === 'part' ? root : list).appendChild(copy);
    }
  }
  const view: ScoreDocumentView = { format: 'musicxml', version: 1, revision: owner.revision, xml: serializeMusicXml(xml) };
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
  return { view, sources, writtenTarget, displayId: (occurrence: string, id: string) => displays.get(occurrence)?.get(id),
    resolve(id: string): ProjectNode {
      const node = nodes.get(id);
      if (!node) throw new ScoreError('invalid-edit', 'Choose an item in the current full score.');
      return node;
    } };
}

export type ProjectNotation = ReturnType<typeof projectNotation>;
