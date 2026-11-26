import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import Fraction from 'fraction.js';
import { indexMusicXml } from '../../src/score/index.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { backedScore } from './support/async-measures/performance.js';
import { measureTimeline } from '../../src/score/measure-timeline.js';
import { alignScoreBoundaries, alignScoreBoundary } from '../../src/score/measure-structure.js';
import { childElements, parseMusicXml } from '../../src/score/xml.js';
import { prepareScoreEngraving } from '../../src/ui/client/score/binding.js';

for (const name of ['async12', 'rejoin', 'aligned', 'zero-repeat', 'midbar-meter', 'drag-target', 'tied-drag-target', 'annotations', 'many-cuts']) test(`batch alignment preserves the existing structural semantics for ${name}`, () => {
  const xml = readFileSync(`tests/score/support/async-measures/${name}.musicxml`, 'utf8'), engraving = prepareScoreEngraving(xml), seen = new Set<string>();
  // The single-boundary API consumes the controlling-group sequence; expanded zero columns remain a UI concern.
  const intervals = engraving.intervals.filter(value => { const key = JSON.stringify([value.groupIndex, value.start.toFraction(), value.end.toFraction()]); if (seen.has(key)) return false; seen.add(key); return true; });
  function align(batch: boolean) {
    const document = parseMusicXml(xml), initial = indexMusicXml(document), clock = measureTimeline(initial), owners = new Map([...initial.notes.keys()].map(id => [id, id]));
    let sequence = 0; const newId = () => `test-fragment-${++sequence}`;
    if (batch) for (const segment of alignScoreBoundaries(newId, document, initial, clock, intervals)) owners.set(segment.noteId, owners.get(segment.originalId) ?? segment.originalId);
    else for (const interval of intervals.slice(1)) {
      const group = clock.groups[interval.groupIndex]!, reference = interval.start.equals(group.start) ? initial.measures.find(measure => clock.groupIndex(measure) === interval.groupIndex && measure.element.getAttribute('non-controlling') !== 'yes') : undefined;
      const current = reference && indexMusicXml(document).measures.find(measure => measure.element === reference.element);
      for (const segment of alignScoreBoundary(newId, document, interval.start, false, current).segments) owners.set(segment.noteId, owners.get(segment.originalId) ?? segment.originalId);
    }
    const result = indexMusicXml(document), timeline = measureTimeline(result);
    const notes = [...result.notes.values()].map(note => {
      const value = note.view, measure = timeline.measureMap.get(JSON.stringify([value.partId, value.measureIndex]))!;
      return { owner: owners.get(value.id), part: value.partId, at: timeline.at(measure, new Fraction(value.at)).toFraction(), duration: value.duration, kind: value.kind, pitch: value.pitch,
        release: note.element.getAttribute('release'), lyric: childElements(note.element, 'lyric').map(node => node.textContent),
        ties: childElements(note.element, 'tie').map(node => [node.getAttribute('type'), node.getAttribute('time-only')]),
        marks: childElements(note.element, 'notations').flatMap(node => childElements(node).map(mark => [mark.localName, mark.getAttribute('type'), mark.getAttribute('number')])) };
    }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return { measures: result.view.parts.map(part => ({ id: part.id, values: part.measures.map((value, i) => ({ at: value.at, duration: value.duration, meter: value.meter, controlling: result.measures.find(measure => measure.partId === part.id && measure.measureIndex === i)!.element.getAttribute('non-controlling') !== 'yes' })) })), notes };
  }
  assert.deepEqual(align(true), align(false));
});

test('aligning a measure boundary preserves the sustained note appearance and moves its release', () => {
  const document = parseMusicXml(readFileSync('tests/score/support/async-measures/many-cuts.musicxml', 'utf8'));
  const source = document.getElementById('long')!;
  source.setAttribute('color', '#814422');
  source.setAttribute('print-object', 'no');
  source.setAttribute('print-spacing', 'no');
  source.setAttribute('dynamics', '85');
  alignScoreBoundary(() => 'split', document, new Fraction(3));
  const tail = document.getElementById('split')!;
  for (const element of [source, tail])
    assert.deepEqual(['color', 'print-object', 'print-spacing', 'dynamics'].map(a => element.getAttribute(a)), ['#814422', 'no', 'no', '85']);
  assert.deepEqual([source, tail].map(el => [el.getAttribute('release'), childElements(el, 'lyric').length]), [[null, 1], ['1', 0]]);
});

for (const kind of ['clip', 'midi'] as const) test(`batch engraving preparation preserves ${kind} source data and canonical XML`, async () => {
  const xml = readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8'), editor = await createScoreEditor(backedScore(xml, kind));
  const before = JSON.stringify(editor.snapshot()), view = editor.documentView(), prepared = prepareScoreEngraving(view.xml);
  assert.equal(prepared.index.notes.length, 7); assert.equal(prepared.fragments.size, 12);
  assert.equal(JSON.stringify(editor.snapshot()), before); assert.equal(editor.documentView().xml, view.xml);
});
