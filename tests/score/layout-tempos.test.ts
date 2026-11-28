import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { importScoreDocument, indexScoreView } from '../../src/score/document.js';
import { importScoreFile } from '../../src/score/files.js';
import { globalControlsAt } from '../../src/score/global-controls.js';
import { measureExcerptXml } from '../../src/score/measure-excerpt.js';
import { measureTimeline } from '../../src/score/measure-timeline.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { exportScoreOwnerXml, importPortableScore, scoreLayoutView } from '../../src/score/project.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';

const layout = { id: 'violin', name: 'Violin', partIds: ['A'] };
const parts = new Set(layout.partIds);
const metronome = (id: string, hidden = false, body = '<beat-unit>quarter</beat-unit><per-minute>137</per-minute>') =>
  '<metronome id="' + id + '"' + (hidden ? ' print-object="no"' : '') + '>' + body + '</metronome>';
const direction = (id: string, mark: string, tail = '', siblings = '') =>
  '<direction id="direction-' + id + '" placement="above"><direction-type>' + mark + '</direction-type>' + siblings + tail + '</direction>';

function score(barsA: string[], barsB: string[], freeTime = false) {
  const parts = [['A', barsA, 'C'], ['B', barsB, 'E']] as const;
  const meter = freeTime ? '<senza-misura/>' : '<beats>4</beats><beat-type>4</beat-type>';
  const xml = '<score-partwise version="4.0" xmlns:vendor="urn:example:musicxml"><part-list>'
    + parts.map(([id]) => '<score-part id="' + id + '"><part-name>' + id + '</part-name></score-part>').join('')
    + '</part-list>' + parts.map(([id, bars, pitch]) => '<part id="' + id + '">'
      + bars.map((directions, index) => '<measure implicit="yes" number="' + (index + 1) + '">'
        + (index === 0 ? '<attributes><divisions>4</divisions><time>' + meter + '</time></attributes>' : '')
        + (directions.includes('{note}') ? directions.replace('{note}', note(pitch)) : directions + (freeTime ? '' : note(pitch)))
        + '</measure>').join('') + '</part>').join('') + '</score-partwise>';

  function note(pitch: string) {
    return '<note><pitch><step>' + pitch + '</step><octave>4</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type></note>';
  }
  return { ...importScoreDocument(xml), layouts: [layout] };
}

function marks(xml: string) {
  return Array.from(parseMusicXml(xml).getElementsByTagName('metronome'), node =>
    [node.getAttribute('id'), node.getAttribute('print-object')]).sort();
}

function tempos(xml: string) {
  const index = indexScoreView({ xml }), clock = measureTimeline(index);
  return index.measures.flatMap(bar => bar.entries.flatMap(entry =>
    globalControlsAt(bar, entry, false).flatMap(control => {
      if (control.event.type !== 'setTempo') return [];
      const at = clock.at(bar, control.at), phase = clock.controlPhase(at, clock.intervalAt(bar, at) ?? 0);
      return [[control.element.getAttribute('id'), at.toFraction(), phase, control.event.microsecondsPerBeat, control.pass ?? null]];
    })));
}

async function assertMidiRoundTrip(owner: ReturnType<typeof score>, xml: string) {
  const restored = importScoreFile(compressMusicXml(Buffer.from(xml)), 'violin.mxl');
  assert.deepEqual(marks(restored.xml), marks(xml));
  const reopened = importPortableScore(restored);
  const midi = await exportScoreMidi(reopened);
  assert.deepEqual(midi, await exportScoreMidi(owner, { layoutId: layout.id }));
  return { reopened, midi };
}

async function assertPerformance(owner: ReturnType<typeof score>, xml: string) {
  const { reopened, midi } = await assertMidiRoundTrip(owner, xml);
  assert.deepEqual(await projectScoreNotes(reopened), await projectScoreNotes(owner, { parts }));
  return tempoEvents(midi);
}

function tempoEvents(midi: Uint8Array) {
  return parseMidi(midi).tracks.flatMap(track => {
    let tick = 0;
    return track.flatMap(event => {
      tick += event.deltaTime;
      return event.type === 'setTempo' ? [{ tick, period: event.microsecondsPerBeat }] : [];
    });
  });
}

test('a part imports its missing visible tempo while preserving the original hidden tempo and direction siblings', async () => {
  const first = direction('a', metronome('tempo-a', true),
    '<offset sound="yes">4</offset><sound id="sound-a" tempo="137" dynamics="80"><offset>0</offset></sound>'
      + '<listening><offset>3</offset></listening>',
    '<direction-type><words id="bowing">Sul pont.</words><vendor:mark vendor:value="1"/></direction-type>');
  const second = direction('b', metronome('tempo-b'), '<offset sound="yes">4</offset><sound id="sound-b" tempo="137.0"><offset>0</offset></sound>');
  const owner = score([first], [second]);
  const exported = exportScoreOwnerXml(owner, layout.id);
  for (const xml of [scoreLayoutView(owner, layout.id).xml, exported]) {
    assert.deepEqual(marks(xml), [['tempo-a', 'no'], ['tempo-b', null]]);
    const doc = parseMusicXml(xml);
    const retained = doc.getElementById('direction-a')!;
    const transferred = doc.getElementById('direction-b')!;
    assert.equal(childElements(child(transferred, 'direction-type')!)[0]?.getAttribute('id'), 'tempo-b');
    assert.equal(doc.getElementById('sound-b'), null);
    assert.equal(indexScoreView({ xml }).view.annotations.find(mark => mark.id === 'tempo-b')?.at, '1');
    assert.equal(doc.getElementById('bowing')?.textContent, 'Sul pont.');
    assert.equal(retained.getElementsByTagNameNS('urn:example:musicxml', 'mark')[0]?.getAttributeNS('urn:example:musicxml', 'value'), '1');
    assert.equal(child(retained, 'offset')?.textContent, '4');
    assert.equal(child(child(retained, 'listening')!, 'offset')?.textContent, '3');
    const local = child(retained, 'sound')!;
    assert.equal(local.getAttribute('id'), 'sound-a');
    assert.equal(local.getAttribute('dynamics'), '80');
    assert.equal(local.getAttribute('tempo'), '137');
    assert.equal(child(local, 'offset')?.textContent, '0');
  }
  assert.deepEqual(marks(owner.xml), [['tempo-a', 'no'], ['tempo-b', null]]);
  const events = await assertPerformance(owner, exported);
  assert.deepEqual(events.filter(event => event.period === 437956), [{ tick: 0, period: 437956 }]);
});

test('engraving preference keeps the included tempo except when an excluded part supplies a visible equivalent', async () => {
  for (const [a, b, expected] of [
    [false, false, [['tempo-a', null]]],
    [true, false, [['tempo-a', 'no'], ['tempo-b', null]]],
    [false, true, [['tempo-a', null]]],
    [true, true, [['tempo-a', 'no']]],
  ] as const) {
    const owner = score([direction('a', metronome('tempo-a', a))], [direction('b', metronome('tempo-b', b))]);
    const xml = exportScoreOwnerXml(owner, layout.id);
    assert.deepEqual(marks(xml), expected);
    await assertPerformance(owner, xml);
  }
});

test('a tempo printed at the same beat retains a distinct playback offset', async () => {
  const a = direction('a', metronome('tempo-a', true), '<offset sound="no">4</offset>');
  const b = direction('b', metronome('tempo-b'), '<offset sound="no">4</offset><sound id="sound-b" tempo="137"><offset>8</offset></sound>');
  const owner = score([a], [b]);
  const xml = exportScoreOwnerXml(owner, layout.id);
  assert.deepEqual(marks(xml), [['tempo-a', 'no'], ['tempo-b', null]]);
  assert.deepEqual(tempos(xml).sort(), [['sound-b', '2', 0, 437956, null], ['tempo-a', '0', 0, 437956, null]]);
  assert.equal(indexScoreView({ xml }).view.annotations.find(mark => mark.id === 'tempo-b')?.at, '1');
  await assertPerformance(owner, xml);
});

test('a carried mark retains an explicit tempo override on its authored repeat passes', async () => {
  const repeat = '{note}<barline location="right"><repeat direction="backward"/></barline>';
  const first = direction('a', metronome('tempo-a', true), '<sound id="sound-a" tempo="96" time-only="1"/>');
  for (const pass of [1, 2]) {
    const second = direction('b', metronome('tempo-b'), '<sound id="sound-b" tempo="96" time-only="' + pass + '"/>');
    const owner = score([first + repeat], [second + repeat]);
    const xml = exportScoreOwnerXml(owner, layout.id);
    assert.deepEqual(marks(xml), [['tempo-a', 'no'], ['tempo-b', null]]);
    assert.deepEqual(tempos(xml).sort(), [['sound-a', '0', 0, 625000, [1]], ['sound-b', '0', 0, 625000, [pass]]]);
    const events = await assertPerformance(owner, xml);
    assert.equal(events.some(event => event.period === 437956), false);
  }
});

test('compatible explicit sounds carry a printed metric modulation without inventing an implicit tempo', async () => {
  const relation = '<beat-unit>quarter</beat-unit><beat-unit>eighth</beat-unit>';
  const a = metronome('tempo-a', true, relation), b = metronome('tempo-b', false, relation);
  const explicit = score([direction('a', a, '<sound id="sound-a" tempo="96"/>')], [direction('b', b, '<sound id="sound-b" tempo="96.0"/>')]);
  const xml = exportScoreOwnerXml(explicit, layout.id);
  assert.deepEqual(marks(xml), [['tempo-a', 'no'], ['tempo-b', null]]);
  const events = await assertPerformance(explicit, xml);
  assert.deepEqual(events.filter(event => event.period === 625000), [{ tick: 0, period: 625000 }]);

  const incompatible = score(
    [direction('a', a, '<sound id="sound-a" tempo="96"/>')],
    [direction('b', metronome('tempo-b', true, relation.replace('eighth', 'half')))],
  );
  const exported = exportScoreOwnerXml(incompatible, layout.id);
  assert.deepEqual(marks(exported), [['tempo-a', 'no'], ['tempo-b', 'no']]);
  await assert.rejects(exportScoreMidi(incompatible, { layoutId: layout.id }), /numeric metronome beat and rate/);
  await assert.rejects(exportScoreMidi(importScoreDocument(exported)), /numeric metronome beat and rate/);
});

test('a hidden tempo at a later zero-time stage restores the rate for the following notes', async () => {
  const hidden = direction('a', metronome('tempo-a', true));
  const override = '<sound id="temporary" tempo="96"/>';
  const final = direction('b', metronome('tempo-b', true), '<sound id="sound-b" tempo="137"/>');
  const owner = score(['{note}', hidden, override, '{note}'], ['{note}', '', '', final + '{note}'], true);
  const xml = exportScoreOwnerXml(owner, layout.id);
  assert.deepEqual(tempos(xml), [
    ['tempo-a', '4', 1, 437956, null],
    ['temporary', '4', 2, 625000, null],
    ['sound-b', '4', 3, 437956, null],
  ]);
  const midi = await exportScoreMidi(importScoreDocument(xml));
  assert.deepEqual(midi, await exportScoreMidi(owner, { layoutId: layout.id }));
  const events = tempoEvents(midi);
  assert.deepEqual(events.map(event => event.period), [500000, 437956, 625000, 437956]);
  assert.equal(new Set(events.slice(1).map(event => event.tick)).size, 1);
});

test('a padded per-minute value remains playable after a redundant explicit tempo is removed', async () => {
  const body = '<beat-unit>quarter</beat-unit><per-minute> 109 </per-minute>';
  const a = direction('a', metronome('tempo-a', true, body.replace(' 109 ', '109')), '<sound tempo="109"/>');
  const b = direction('b', metronome('tempo-b', false, body), '<sound id="sound-b" tempo="109"/>');
  const owner = score([a, ''], [b, '']);
  const xml = exportScoreOwnerXml(owner, layout.id);
  const doc = parseMusicXml(xml);
  const visible = doc.getElementById('tempo-b')!;
  assert.deepEqual(marks(xml), [['tempo-a', 'no'], ['tempo-b', null]]);
  assert.equal(child(visible, 'per-minute')?.textContent, ' 109 ');
  assert.equal(doc.getElementById('sound-b'), null);
  const tempo = (await assertPerformance(owner, xml)).filter(event => event.period === 550459);
  assert.deepEqual(tempo, [{ tick: 0, period: 550459 }]);
  const excerpt = measureExcerptXml(xml, { first: 1, last: 1, partIds: layout.partIds });
  const inherited = tempoEvents(await exportScoreMidi(importScoreDocument(excerpt)));
  assert.deepEqual(inherited.filter(event => event.period === 550459), [{ tick: 0, period: 550459 }]);
});

test('a printed tempo stays in its written measure across displaced playback offsets', async () => {
  const body = '<beat-unit>quarter</beat-unit><per-minute>109</per-minute>';
  const sound = '<sound tempo="109"><offset>20</offset></sound>';
  const a = direction('a', metronome('tempo-a', true, body), sound);
  const b = direction('b', metronome('tempo-b', false, body), sound);
  for (const extra of [[], ['']]) {
    const owner = score([a, ...extra], [b, ...extra]);
    const exported = exportScoreOwnerXml(owner, layout.id);
    for (const xml of [scoreLayoutView(owner, layout.id).xml, exported]) {
      assert.deepEqual(marks(xml), [['tempo-a', 'no'], ['tempo-b', null]]);
      const index = indexScoreView({ xml });
      const visible = index.view.annotations.find(mark => mark.id === 'tempo-b')!;
      assert.equal(visible.at, '0');
      assert.equal(visible.position.measureIndex, 0);
      assert.deepEqual(index.measures.map(bar => bar.span.toFraction()), extra.length ? ['4', '4'] : ['4']);
      const carried = parseMusicXml(xml).getElementById('direction-b')!;
      const anchor = child(carried, 'sound')!;
      assert.equal(anchor.hasAttribute('tempo'), false);
      assert.equal(child(anchor, 'offset')?.textContent, '20');
    }
    assert.deepEqual(marks(owner.xml), [['tempo-a', 'no'], ['tempo-b', null]]);
    const events = await assertPerformance(owner, exported);
    assert.deepEqual(events, [{ tick: 0, period: 500000 }, { tick: 2400, period: 550459 }]);
    assert.equal((await projectScoreNotes(owner, { parts })).end.toFraction(), extra.length ? '8' : '5');
  }
});

test('a displaced tempo stays on its authored side of the repeat boundary', async () => {
  const left = '<barline location="left"><repeat direction="forward"/></barline>';
  const right = '<barline location="right"><repeat direction="backward"/></barline>';
  const body = '<beat-unit>quarter</beat-unit><per-minute>109</per-minute>';
  const opening = { tick: 0, period: 722892 };
  for (const atRepeatEnd of [false, true]) for (const kind of ['duplicate', 'explicit', 'implicit']) {
    const offset = '<offset sound="no">' + (atRepeatEnd ? '4' : '-4') + '</offset>';
    const sound = kind === 'implicit' ? '' : '<sound tempo="109"><offset>0</offset></sound>';
    const carried = direction('b', metronome('tempo-b', false, body), offset + sound);
    const kept = kind === 'duplicate' ? direction('a', metronome('tempo-a', true, body), offset + sound) : '';
    const bars = (first: string, tempo: string) => [
      left + first + '{note}' + (atRepeatEnd ? tempo : '') + right,
      (atRepeatEnd ? '' : tempo) + '{note}',
    ];
    const owner = score(bars('<sound tempo="83"/>', kept), bars('', carried), true);
    const xml = exportScoreOwnerXml(owner, layout.id);
    const { midi } = await assertMidiRoundTrip(owner, xml);
    const events = tempoEvents(midi);
    const repeatBoundary = [{ tick: 1920, period: 722892 }];
    if (atRepeatEnd) repeatBoundary.unshift({ tick: 1920, period: 550459 });
    assert.deepEqual(events, [{ tick: 0, period: 500000 }, opening, ...repeatBoundary, { tick: 3840, period: 550459 }]);
    const visible = indexScoreView({ xml }).view.annotations.find(mark => mark.id === 'tempo-b')!;
    assert.equal(visible.at, atRepeatEnd ? '5' : '3');
    assert.equal(visible.position.measureIndex, atRepeatEnd ? 0 : 1);
  }
});

test('same-rate tempos on opposite sides of a repeat remain separate playback controls', async () => {
  const left = '<barline location="left"><repeat direction="forward"/></barline>';
  const right = '<barline location="right"><repeat direction="backward"/></barline>';
  const body = '<beat-unit>quarter</beat-unit><per-minute>109</per-minute>';
  const later = direction('a', metronome('tempo-a', false, body), '<offset sound="no">-4</offset><sound tempo="109"/>');
  const sound = '<sound id="sound-b" tempo="109"/>';
  const hidden = direction('b', metronome('tempo-b', true, body), '<offset sound="no">4</offset>' + sound);
  for (const earlier of [hidden, sound]) {
    const owner = score([left + '<sound tempo="83"/>{note}' + right, later + '{note}'],
      [left + '{note}' + earlier + right, '{note}'], true);
    const xml = exportScoreOwnerXml(owner, layout.id);
    const { midi } = await assertMidiRoundTrip(owner, xml);
    assert.deepEqual(tempoEvents(midi).filter(event => event.tick === 1920),
      [{ tick: 1920, period: 550459 }, { tick: 1920, period: 722892 }]);
    assert.deepEqual(tempos(xml).filter(([, at]) => at === '4'),
      [['sound-b', '4', 0, 550459, null], [null, '4', 0, 550459, null]]);
  }
});

test('a direction carrying both tempo and Fine keeps its order around the shared Coda', async () => {
  const coda = '<sound coda="Z"/>';
  const jump = '<sound tocoda="Z" time-only="1"/>';
  const sound = '<sound id="fine-rate" tempo="87" fine="yes" time-only="1"/>';
  const mark = metronome('carried', false, '<beat-unit>quarter</beat-unit><per-minute>109</per-minute>');
  for (const fine of [sound, direction('b', mark, sound)]) for (const fineBeforeCoda of [true, false]) {
    const pair = fineBeforeCoda ? fine + coda : coda + fine;
    const owner = score(
      ['{note}', '{note}' + (fineBeforeCoda ? coda : ''), (fineBeforeCoda ? '' : coda) + '{note}'],
      ['{note}' + jump, '{note}' + (fineBeforeCoda ? '' : pair), (fineBeforeCoda ? pair : '') + '{note}'], true);
    const xml = exportScoreOwnerXml(owner, layout.id);
    const events = await assertPerformance(owner, xml);
    assert.deepEqual(events, [{ tick: 0, period: 500000 }, { tick: 1920, period: 689655 }]);
    const carried = parseMusicXml(xml).getElementById('fine-rate')!;
    assert.equal(carried.getAttribute('tempo'), '87');
    assert.equal(carried.getAttribute('fine'), 'yes');
    assert.equal(carried.getAttribute('time-only'), '1');
    assert.equal((await projectScoreNotes(owner, { parts })).end.toFraction(), fineBeforeCoda ? '8' : '4');
  }
});

test('a first-measure playback offset at the score end keeps audible and printed tempo', async () => {
  const body = '<beat-unit>quarter</beat-unit><per-minute>109</per-minute>';
  const mark = metronome('tempo-b', false, body);
  const sound = '<sound id="end-rate" tempo="109"><offset>32</offset></sound>';
  const printedOffset = '<offset sound="no">32</offset>';
  const explicit = direction('b', mark, printedOffset + sound);
  const implicit = direction('b', mark, '<offset sound="yes">32</offset>');
  const home = direction('a', metronome('tempo-a', true, body), printedOffset + sound.replace('end-rate', 'retained-rate'));
  for (const [b, a] of [[sound, ''], [explicit, ''], [implicit, ''], [explicit, home]] as const) {
    const owner = score([a, ''], [b, '']);
    const xml = exportScoreOwnerXml(owner, layout.id);
    const events = await assertPerformance(owner, xml);
    assert.deepEqual(events, [{ tick: 0, period: 500000 }, { tick: 3840, period: 550459 }]);
    const index = indexScoreView({ xml });
    const visible = index.view.annotations.find(mark => mark.id === 'tempo-b');
    if (b !== sound) {
      assert.ok(visible);
      assert.equal(visible.at, '8');
      assert.equal(visible.position.measureIndex, 0);
    }
    assert.deepEqual(index.measures.map(bar => bar.span.toFraction()), ['4', '4']);
  }
});
