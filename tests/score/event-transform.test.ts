import { midiBacking, clipBacking } from './support/performance.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreEditor } from '../../src/score/editor.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { child, parseMusicXml } from '../../src/score/xml.js';
import type { ScoreDocument, ScoreEdit, ScoreEventTransform } from '../../src/score/types.js';
import { writeMidi } from 'midi-file';
import { importMidiScore } from '../../src/score/midi.js';
import { performanceNotes } from '../../src/score/midi-performance.js';
import { importClipScore } from '../../src/score/clip-source.js';

const attributes = '<attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
const note = (id: string, beats: number, extra = '', step = 'C', voice = '1') => `<note id="${id}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>${beats * 12}</duration><voice>${voice}</voice>${extra}</note>`;
const rest = (id: string, beats = 4) => `<note id="${id}"><rest/><duration>${beats * 12}</duration><voice>1</voice></note>`;
const score = (measures: string[]) => importScoreDocument(`<score-partwise version="4.0" xmlns:x="urn:opaque"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${measures.map((m, i) => `<measure number="${i + 1}">${m}</measure>`).join('')}</part></score-partwise>`);
const transform = (mode: 'move' | 'copy', noteIds: string[], anchorNoteId: string, measureIndex: number, offset = '0'): ScoreEventTransform => ({ type: 'transform-events', mode, noteIds, anchorNoteId, target: { partId: 'P1', measureIndex, offset } });
const pitched = (s: ScoreDocument) => inspectScoreDocument(s).notes.filter(n => n.kind === 'pitched');

for (const order of ['chronological', 'staff blocks', 'parallel beams'] as const)
  test(`copying a cross-staff beam preserves its three members in ${order} order`, async () => {
    const beamed = (pitch: string, staff: number, mark: string) =>
      note(
        pitch,
        0.5,
        `<type>eighth</type><staff>${staff}</staff><beam number="1" color="#445566">${mark}</beam>`,
        pitch
      );
    const c = beamed('C', 1, 'begin'),
      d = beamed('D', 2, 'continue'),
      e = beamed('E', 1, 'end');
    const back = '<backup><duration>6</duration></backup>';
    const bars = {
      chronological: c + d + e,
      'staff blocks':
        c + '<forward><duration>6</duration></forward>' + e + '<backup><duration>12</duration></backup>' + d,
      'parallel beams': c + back + beamed('F', 3, 'begin') + d + back + beamed('A', 3, 'end') + e,
    };
    const initial = score([attributes + '<attributes><staves>3</staves></attributes>' + bars[order], rest('target')]);
    const editor = await createScoreEditor(initial);
    const { document, selection } = await editor.apply([transform('copy', ['C', 'D', 'E'], 'C', 1)], 0);
    const xml = parseMusicXml(document.xml);
    assert.deepEqual(
      pitched(document)
        .filter((n) => selection.includes(n.id))
        .sort((a, b) => a.midiPitch! - b.midiPitch!)
        .map((n) => {
          const beam = child(xml.getElementById(n.id)!, 'beam');
          return [n.pitch!.step, n.at, n.staff, beam?.textContent, beam?.getAttribute('color')];
        }),
      [
        ['C', '3/2', 1, 'begin', '#445566'],
        ['D', '2', 2, 'continue', '#445566'],
        ['E', '5/2', 1, 'end', '#445566'],
      ]
    );
    if (order === 'parallel beams') {
      assert.deepEqual(
        ['F', 'A'].map((id) => child(xml.getElementById(id)!, 'beam')?.textContent),
        ['begin', 'end']
      );
    }
  });

test('moving a complete sustain from its clicked continuation retains original nodes and relative annotation anchors', async () => {
  const initial = score([
    attributes + rest('lead', 3) + note('root', 1, '<tie type="start"/><notations><tied type="start"/></notations><lyric id="ly"><text>La</text></lyric>'),
    note('tail', 2, '<tie type="stop"/><notations><tied type="stop"/></notations><x:payload id="opaque" ref="opaque"><!--keep--><?layout keep?></x:payload>') + rest('end', 2),
    rest('target'),
  ]);
  const editor = await createScoreEditor(initial), result = await editor.apply([transform('move', ['tail'], 'tail', 2)], 0);
  assert.equal(result.document.revision, 1);
  const notes = pitched(result.document);
  assert.equal(notes.find(n => n.id === 'root')!.at, '7');
  assert.equal(notes.find(n => n.id === 'tail')!.at, '8');
  const xml = parseMusicXml(result.document.xml), payload = xml.getElementById('tail')!.getElementsByTagNameNS('urn:opaque', 'payload')[0]!;
  assert.equal(payload.getAttribute('ref'), 'opaque'); assert.deepEqual(Array.from(payload.childNodes).map(n => n.nodeType), [8, 7]);
  assert.equal(xml.getElementById('ly')!.parentNode, xml.getElementById('root'));
  assert.deepEqual(snapshotScoreDocument(JSON.parse(JSON.stringify(result.document))), result.document);
  assert.equal((await editor.undo(1)).xml, initial.xml); assert.equal((await editor.redo(2)).xml, result.document.xml);
});

test('a multi-event move computes final occupancy before rewriting and copy retains its occupied sources', async () => {
  const initial = score([attributes + note('a', 1) + note('b', 1, '', 'D') + rest('r', 2)]), editor = await createScoreEditor(initial);
  const moved = (await editor.apply([transform('move', ['a', 'b'], 'a', 0, '1')], 0)).document;
  assert.deepEqual(pitched(moved).map(n => [n.id, n.at]), [['a', '1'], ['b', '2']]);
  const copying = await createScoreEditor(initial);
  await assert.rejects(async () => await copying.apply([transform('copy', ['a', 'b'], 'a', 0, '1')], 0));
  assert.deepEqual(copying.snapshot(), initial); assert.equal(copying.canUndo, false);
});

test('copying a single note keeps the source slur and omits its partial relationship from the independent clone', async () => {
  const initial = score([attributes + note('a', 1, '<notations><slur id="slur-start" type="start"/></notations><lyric id="ly" xml:id="xml-ly"><text>La</text></lyric><x:payload id="opaque" ref="opaque"/>') + note('b', 1, '<notations><slur id="slur-stop" type="stop"/></notations>') + rest('r', 2)]);
  const editor = await createScoreEditor(initial), result = await editor.apply([transform('copy', ['a'], 'a', 0, '2')], 0), id = result.selection[0]!;
  assert.notEqual(id, 'a'); assert.equal(pitched(result.document).length, 3);
  const xml = parseMusicXml(result.document.xml), original = xml.getElementById('a')!, clone = xml.getElementById(id)!;
  assert.equal(original.getElementsByTagName('slur').length, 1); assert.equal(clone.getElementsByTagName('slur').length, 0);
  assert.notEqual(child(clone, 'lyric')!.getAttribute('id'), child(original, 'lyric')!.getAttribute('id'));
  assert.notEqual(child(clone, 'lyric')!.getAttribute('xml:id'), 'xml-ly');
  assert.equal(clone.getElementsByTagNameNS('urn:opaque', 'payload')[0]!.getAttribute('id'), 'opaque');
  assert.equal(clone.getElementsByTagNameNS('urn:opaque', 'payload')[0]!.getAttribute('ref'), 'opaque');
  assert.equal(inspectScoreDocument(result.document).annotations.filter(a => a.kind === 'slur').length, 1);
  assert.equal((await editor.undo(1)).xml, initial.xml); assert.equal((await editor.redo(2)).xml, result.document.xml);
});

test('copying a continuation selects its corresponding new segment first and keeps its full copied span', async () => {
  const initial = score([attributes + rest('lead', 3) + note('root', 1, '<tie type="start"/><notations><tied type="start"/></notations>'), note('tail', 2, '<tie type="stop"/><notations><tied type="stop"/></notations>') + rest('end', 2), rest('target')]);
  const result = await (await createScoreEditor(initial)).apply([transform('copy', ['tail'], 'tail', 2)], 0), notes = pitched(result.document);
  assert.equal(notes.find(n => n.id === result.selection[0])!.at, '8');
  assert.equal(notes.find(n => n.id === 'tail')!.at, '4');
  assert.equal(notes.filter(n => result.selection.includes(n.id)).reduce((sum, n) => sum + Number(n.duration), 0), 3);
});

test('MIDI move and copy inherit exact residuals and original off encoding, including cross-part routes', async () => {
  const initial = (await importMidiScore(Uint8Array.from(writeMidi({ header: { format: 1, numTracks: 2, ticksPerBeat: 960 }, tracks: [
    [{ type: 'noteOn', channel: 0, noteNumber: 60, velocity: 47, deltaTime: 11 }, { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 0, deltaTime: 936 }, { type: 'endOfTrack', meta: true, deltaTime: 6733 }],
    [{ type: 'noteOn', channel: 3, noteNumber: 67, velocity: 70, deltaTime: 5760 }, { type: 'noteOff', channel: 3, noteNumber: 67, velocity: 23, deltaTime: 960 }, { type: 'endOfTrack', meta: true, deltaTime: 960 }],
  ] })), { title: 'Routes', grid: '1/16' })).document;
  const before = performanceNotes(midiBacking(initial).performance), source = before.find(n => n.pitch === 60)!, id = midiBacking(initial).bindings.find(b => b.sourceIds[0] === source.id)!.noteId;
  const sourceNote = inspectScoreDocument(initial).notes.find(n => n.id === id)!, targetPart = midiBacking(initial).parts.find(p => p.partId !== sourceNote.partId)!;
  const command = { type: 'transform-events', mode: 'move', noteIds: [id], anchorNoteId: id, target: { partId: targetPart.partId, measureIndex: 1, offset: '0' }, lanes: [{ from: { partId: sourceNote.partId, voice: sourceNote.voice, staff: sourceNote.staff }, to: { partId: targetPart.partId, voice: 'new', staff: 1 } }] } as ScoreEdit;
  const editor = await createScoreEditor(initial), moved = (await editor.apply([command], 0)).document, movedSource = performanceNotes(midiBacking(moved).performance).find(n => n.id === source.id)!;
  assert.deepEqual([movedSource.startTick, movedSource.endTick, movedSource.trackId, movedSource.channel], [3851, 4787, targetPart.trackId, targetPart.channel]);
  assert.deepEqual([movedSource.velocity, movedSource.releaseVelocity, movedSource.onEventId, movedSource.offEventId], [47, 64, source.onEventId, source.offEventId]);
  const off = midiBacking(moved).performance.tracks.flatMap(t => t.events).find(e => e.id === source.offEventId)!;
  assert.equal(off.kind === 'channel' && off.status >> 4, 9);
  assert.deepEqual(snapshotScoreDocument(moved), moved);
  const copyCommand = { ...command, mode: 'copy' as const, target: { ...('target' in command ? command.target : {}), partId: targetPart.partId, measureIndex: 0, offset: '2' } } as ScoreEdit;
  const copied = (await (await createScoreEditor(initial)).apply([copyCommand], 0)).document, copiedNotes = performanceNotes(midiBacking(copied).performance), created = copiedNotes.find(n => !before.some(s => s.id === n.id))!;
  assert.deepEqual(copiedNotes.find(n => n.id === source.id), source);
  assert.deepEqual([created.startTick, created.endTick, created.velocity, created.releaseVelocity], [1931, 2867, 47, 64]);
  const copiedOff = midiBacking(copied).performance.tracks.flatMap(t => t.events).find(e => e.id === created.offEventId)!;
  assert.equal(copiedOff.kind === 'channel' && copiedOff.status >> 4, 9);
  assert.deepEqual(snapshotScoreDocument(copied), copied);
  assert.deepEqual(await editor.undo(1), { ...initial, revision: 2 }); assert.deepEqual(await editor.redo(2), { ...moved, revision: 3 });
  const exact = await createScoreEditor(initial);
  await exact.apply([{ type: 'transform-events', mode: 'move', noteIds: [id], anchorNoteId: id, target: { partId: sourceNote.partId, measureIndex: 0, offset: '1/2' } }], 0);
  const returned = (await exact.apply([{ type: 'transform-events', mode: 'move', noteIds: [id], anchorNoteId: id, target: { partId: sourceNote.partId, measureIndex: 0, offset: '0' } }], 1)).document;
  assert.deepEqual(performanceNotes(midiBacking(returned).performance), before);
});

test('Clip copies keep full expressive attributes and fixed-origin residuals with independent identities', async () => {
  const initial = (await importClipScore([{ pitch: 60, startTime: 0.013, duration: 0.974, velocity: 67.5, probability: 0.35, velocityDeviation: 9.25, releaseVelocity: 42.5, muted: true, selected: true }], { title: 'Clip', grid: '1/16', sourceEndBeat: 12 })).document;
  const source = clipBacking(initial).sources[0]!, id = clipBacking(initial).bindings.find(b => b.sourceIds[0] === source.id)!.noteId, partId = clipBacking(initial).partId;
  const editor = await createScoreEditor(initial), result = (await editor.apply([{ type: 'transform-events', mode: 'copy', noteIds: [id], anchorNoteId: id, target: { partId, measureIndex: 1, offset: '0' } }], 0)).document;
  const [original, copy] = clipBacking(result).sources;
  assert.deepEqual(original, source); assert.notEqual(copy!.id, source.id);
  const { selected: _selected, ...musical } = source;
  assert.deepEqual(copy, { ...musical, id: copy!.id, startTime: 4.013 });
  assert.equal(copy!.duration, source.duration); assert.equal(clipBacking(result).sourceOrigin, clipBacking(initial).sourceOrigin);
  assert.deepEqual(snapshotScoreDocument(result), result);
  assert.deepEqual(clipBacking(await editor.redo((await editor.undo(1)).revision)), clipBacking(result));
});

test('cross-part default sounding pitch uses practical spellings with optional diatonic transpose metadata', async () => {
  for (const [chromatic, diatonic, step, octave] of [[-2, undefined, 'D', 4], [-9, -5, 'A', 4], [-7, undefined, 'G', 4], [12, 7, 'C', 3]] as const) {
    const initial = importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>C</part-name></score-part><score-part id="P2"><part-name>Transposing</part-name></score-part></part-list><part id="P1"><measure number="1">${attributes}${note('a', 1)}${rest('r', 3)}</measure></part><part id="P2"><measure number="1">${attributes}<attributes><transpose>${diatonic === undefined ? '' : `<diatonic>${diatonic}</diatonic>`}<chromatic>${chromatic}</chromatic></transpose></attributes>${rest('t')}</measure></part></score-partwise>`);
    const result = (await (await createScoreEditor(initial)).apply([{ type: 'transform-events', mode: 'move', noteIds: ['a'], anchorNoteId: 'a', target: { partId: 'P2', measureIndex: 0, offset: '0' }, lanes: [{ from: { partId: 'P1', voice: '1', staff: 1 }, to: { partId: 'P2', voice: 'alpha', staff: 1 } }] }], 0)).document;
    const moved = pitched(result)[0]!;
    assert.deepEqual([moved.pitch!.step, moved.pitch!.alter ?? 0, moved.pitch!.octave, moved.midiPitch, moved.voice], [step, 0, octave, 60, 'alpha']);
  }
});

const tm = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>eighth</normal-type></time-modification>';
const tupleNote = (id: string, type = '') => note(id, 1 / 3, '<type>eighth</type>' + tm + (type ? `<notations><tuplet type="${type}" number="1"/></notations>` : ''));
test('complete tuplets move their brackets and exact source silence while partial copies use a compatible target group', async () => {
  const initial = score([attributes + tupleNote('a', 'start') + tupleNote('b') + tupleNote('c', 'stop') + rest('r', 3), rest('target')]);
  const moved = (await (await createScoreEditor(initial)).apply([transform('move', ['a', 'b', 'c'], 'a', 1)], 0)).document;
  assert.deepEqual(pitched(moved).map(n => [n.id, n.at, n.duration]), [['a', '4', '1/3'], ['b', '13/3', '1/3'], ['c', '14/3', '1/3']]);
  const xml = parseMusicXml(moved.xml); assert.equal(xml.getElementById('a')!.getElementsByTagName('tuplet')[0]!.getAttribute('type'), 'start'); assert.equal(xml.getElementById('c')!.getElementsByTagName('tuplet')[0]!.getAttribute('type'), 'stop');
  const compatible = score([attributes + tupleNote('a', 'start') + tupleNote('b') + tupleNote('c', 'stop') + rest('r', 3), `<note id="tr"><rest/><duration>12</duration><voice>1</voice><type>quarter</type>${tm}<notations><tuplet type="start"/><tuplet type="stop"/></notations></note>${rest('tail', 3)}`]);
  const copied = (await (await createScoreEditor(compatible)).apply([transform('copy', ['a'], 'a', 1)], 0)).document;
  assert.equal(pitched(copied).length, 4); assert.deepEqual(snapshotScoreDocument(copied), copied);
  const editor = await createScoreEditor(initial); await assert.rejects(async () => await editor.apply([transform('move', ['a'], 'a', 1)], 0), /compatible/u); assert.deepEqual(editor.snapshot(), initial);
});

test('measured percussion participates in time and lane transforms while pitch intervals fail atomically', async () => {
  const initial = score([attributes + '<note id="drum"><unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>12</duration><voice>kit</voice><type>quarter</type><notations><articulations><accent/></articulations></notations></note>' + '<forward><duration>36</duration></forward>', rest('t')]);
  const result = (await (await createScoreEditor(initial)).apply([transform('copy', ['drum'], 'drum', 1)], 0)).document;
  assert.equal(inspectScoreDocument(result).notes.filter(n => n.kind === 'unpitched').length, 2);
  const editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([{ ...transform('move', ['drum'], 'drum', 1), pitch: { basis: 'sounding', chromatic: 1, diatonic: 1 } } as ScoreEdit], 0), /pitched/u);
  assert.deepEqual(editor.snapshot(), initial);
});

test('a partial chord moves to a new voice and staff while retaining its siblings and final carrier durations', async () => {
  const initial = score([attributes + '<attributes><staves>2</staves></attributes>' + note('c', 2, '', 'C') + note('e', 1, '', 'E').replace('<pitch>', '<chord/><pitch>') + note('g', 2, '', 'G').replace('<pitch>', '<chord/><pitch>') + rest('r', 2), rest('t')]);
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'transform-events', mode: 'move', noteIds: ['e'], anchorNoteId: 'e', target: { partId: 'P1', measureIndex: 1, offset: '0' }, lanes: [{ from: { partId: 'P1', voice: '1', staff: 1 }, to: { partId: 'P1', voice: 'lower', staff: 2 } }] }], 0)).document;
  assert.deepEqual(pitched(result).map(n => [n.id, n.at, n.duration, n.voice, n.staff, n.chord]), [['c', '0', '2', '1', 1, false], ['g', '0', '2', '1', 1, true], ['e', '4', '1', 'lower', 2, false]]);
  assert.deepEqual(snapshotScoreDocument(result), result);
});

test('TAB target solving keeps one string across tuning changes and respects an occupying other voice', async () => {
  const tuning = (step: string) => `<staff-details><staff-lines>2</staff-lines><staff-tuning line="1"><tuning-step>G</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>${step}</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details>`;
  const initial = score([attributes + note('a', 4), `<attributes><clef><sign>TAB</sign></clef>${tuning('C')}</attributes>${rest('r1')}<backup><duration>48</duration></backup>${note('occupied', 4, '<notations><technical><string>1</string><fret>1</fret></technical></notations>', 'D', 'other')}`, `<attributes>${tuning('B')}</attributes>${rest('r2')}`]);
  const result = (await (await createScoreEditor(initial)).apply([transform('move', ['a'], 'a', 1, '2')], 0)).document;
  const moved = pitched(result).filter(n => n.voice === '1');
  assert.ok(moved.length > 1); assert.ok(moved.every(n => n.tab?.string === 2 && n.tab.fret === 5 && n.midiPitch === 60));
  const impossible = score([attributes + note('a', 4), `<attributes><clef><sign>TAB</sign></clef><staff-details><staff-lines>1</staff-lines><staff-tuning line="1"><tuning-step>C</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes>${rest('r')}<backup><duration>48</duration></backup>${note('o', 4, '<notations><technical><string>1</string><fret>0</fret></technical></notations>', 'C', 'other')}`]);
  const editor = await createScoreEditor(impossible); await assert.rejects(async () => await editor.apply([transform('move', ['a'], 'a', 1)], 0), /string/u); assert.deepEqual(editor.snapshot(), impossible);
});

test('complete note spans and lyric extensions copy independently, and a moved single endpoint retains its original relation', async () => {
  const marks = (type: string) => `<notations><slur id="slur-${type}" type="${type}"/><glissando id="gliss-${type}" type="${type}" number="1"/><technical><hammer-on type="${type}" number="1">H</hammer-on></technical></notations><lyric id="ly-${type}" number="1"><text>${type}</text><extend type="${type}"/></lyric>`;
  const initial = score([attributes + note('a', 1, marks('start')) + note('b', 1, marks('stop')) + rest('r', 2), rest('t')]);
  const result = await (await createScoreEditor(initial)).apply([transform('copy', ['a', 'b'], 'a', 1)], 0), xml = parseMusicXml(result.document.xml);
  for (const id of result.selection) {
    const n = xml.getElementById(id)!;
    assert.equal(n.getElementsByTagName('slur').length, 1); assert.equal(n.getElementsByTagName('glissando').length, 1); assert.equal(n.getElementsByTagName('hammer-on').length, 1); assert.equal(n.getElementsByTagName('extend').length, 1);
  }
  assert.equal(inspectScoreDocument(result.document).annotations.filter(a => a.kind === 'slur').length, 2);
  assert.deepEqual(snapshotScoreDocument(result.document), result.document);
  const editor = await createScoreEditor(initial), moved = (await editor.apply([transform('move', ['b'], 'b', 0, '2')], 0)).document;
  assert.equal(inspectScoreDocument(moved).annotations.filter(a => a.kind === 'slur').length, 1);
  const invalid = await createScoreEditor(initial); await assert.rejects(async () => await invalid.apply([transform('move', ['a'], 'a', 0, '3')], 0), /order/u); assert.deepEqual(invalid.snapshot(), initial);
});

test('copying lyric endpoints independently respects staff ownership and leaves a valid lyric branch',async()=>{
  const mark=(staff:number,type:'start'|'stop')=>`<staff>${staff}</staff><lyric number="1">${type==='start'?'<text>la</text>':''}<extend type="${type}"/></lyric>`;
  const initial=score([attributes+'<attributes><staves>2</staves></attributes>'+note('a',1,mark(1,'start'))+note('b',1,mark(1,'stop'))+'<backup><duration>24</duration></backup>'+note('low-a',1,mark(2,'start'),'F')+note('low-b',1,mark(2,'stop'),'F'),rest('target')]);
  for(const [ids,expected] of [[['a','b'],['start','stop']],[['b'],[]]] as const){
    const editor=await createScoreEditor(initial), result=await editor.apply([transform('copy',[...ids],ids[0],1)],0);
    const xml=parseMusicXml(result.document.xml), copies=result.selection.map(id=>xml.getElementById(id)!);
    const lyrics=copies.flatMap(n=>Array.from(n.getElementsByTagName('lyric')));
    assert.deepEqual(lyrics.map(l=>child(l,'extend')!.getAttribute('type')),expected);
    assert.equal(xml.getElementById('low-a')!.getElementsByTagName('extend')[0]!.getAttribute('type'),'start');
  }
  const editor=await createScoreEditor(initial);
  await assert.rejects(editor.apply([{type:'insert-event',placement:'overwrite',position:{partId:'P1',measureIndex:0,staff:1,voice:'1',offset:'0'},
    duration:{value:'quarter',dots:0},content:{kind:'rest'}}],0),/marking endpoints/);
  assert.deepEqual(editor.snapshot(),initial);
});

test('cross-part note instrument and play references resolve to the declared destination instrument', async () => {
  const initial = importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>One</part-name><score-instrument id="I1"><instrument-name>One</instrument-name></score-instrument></score-part><score-part id="P2"><part-name>Two</part-name><score-instrument id="I2"><instrument-name>Two</instrument-name></score-instrument></score-part></part-list><part id="P1"><measure number="1">${attributes}${note('a', 1, '<instrument id="I1"/><play id="I1"><mute>on</mute></play>')}${rest('r', 3)}</measure></part><part id="P2"><measure number="1">${attributes}${rest('t')}</measure></part></score-partwise>`);
  const result = await (await createScoreEditor(initial)).apply([{ type: 'transform-events', mode: 'copy', noteIds: ['a'], anchorNoteId: 'a', target: { partId: 'P2', measureIndex: 0, offset: '0' }, lanes: [{ from: { partId: 'P1', voice: '1', staff: 1 }, to: { partId: 'P2', voice: '1', staff: 1 } }] }], 0), xml = parseMusicXml(result.document.xml), copied = xml.getElementById(result.selection[0]!)!;
  assert.equal(child(copied, 'instrument')!.getAttribute('id'), 'I2'); assert.equal(child(copied, 'play')!.getAttribute('id'), 'I2');
  assert.equal(child(xml.getElementById('a')!, 'instrument')!.getAttribute('id'), 'I1');
});

test('fractional pitch and cross-context sustain spelling remain exact without forcing client spelling', async () => {
  const initial = score([attributes + note('micro', 3).replace('<octave>', '<alter>0.5</alter><octave>') + rest('r', 1), '<attributes><transpose><chromatic>-2</chromatic></transpose></attributes>' + rest('t')]);
  const moved = (await (await createScoreEditor(initial)).apply([transform('move', ['micro'], 'micro', 0, '3')], 0)).document, notes = pitched(moved);
  assert.ok(notes.every(n => n.midiPitch === 60.5)); assert.equal(notes[0]!.pitch!.alter, 0.5); assert.ok(notes.some(n => n.measureIndex === 1 && Math.abs(n.pitch!.alter ?? 0) === 0.5));
});

test('cross-measure percussion ties remain one logical time event on the next transform', async () => {
  const initial = score([attributes + '<note id="drum"><unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>24</duration><voice>kit</voice><type>half</type></note><forward><duration>24</duration></forward>', rest('t')]);
  const editor = await createScoreEditor(initial), moved = await editor.apply([transform('move', ['drum'], 'drum', 0, '3')], 0);
  assert.equal(inspectScoreDocument(moved.document).notes.filter(n => n.kind === 'unpitched').length, 2);
  const continuation = moved.selection.find(id => id !== 'drum')!, again = (await editor.apply([transform('move', [continuation], continuation, 1, '2')], 1)).document;
  assert.deepEqual(inspectScoreDocument(again).notes.filter(n => n.kind === 'unpitched').map(n => [n.at, n.duration]).sort(), [['5', '1'], ['6', '1']]);
});

test('selected events with grace dependencies fail before committing a partial structure change', async () => {
  const initial = score([attributes + '<note id="grace"><grace/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>' + note('a', 1) + rest('r', 3), rest('t')]), editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([transform('copy', ['a'], 'a', 1)], 0), /Grace|grace/u); assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('Clip time moves use the fixed negative origin through serialization and return without residual drift', async () => {
  const initial = (await importClipScore([{ pitch: 67, startTime: -0.25, duration: 0.125 }, { pitch: 60, startTime: 0.013, duration: 0.974, probability: 0.35 }], { title: 'Origin', sourceEndBeat: 12, grid: '1/16' })).document;
  const source = clipBacking(initial).sources.find(n => n.pitch === 60)!, id = clipBacking(initial).bindings.find(b => b.sourceIds[0] === source.id)!.noteId, partId = clipBacking(initial).partId;
  const editor = await createScoreEditor(initial), moved = (await editor.apply([{ type: 'transform-events', mode: 'move', noteIds: [id], anchorNoteId: id, target: { partId, measureIndex: 2, offset: '0' } }], 0)).document;
  assert.equal(clipBacking(moved).sourceOrigin, '-4'); assert.equal(clipBacking(moved).sources.find(n => n.id === source.id)!.startTime, 4.013);
  const reopened = await createScoreEditor(snapshotScoreDocument(moved)), returned = (await reopened.apply([{ type: 'transform-events', mode: 'move', noteIds: [id], anchorNoteId: id, target: { partId, measureIndex: 1, offset: '0' } }], 1)).document;
  assert.deepEqual(clipBacking(returned).sources, clipBacking(initial).sources); assert.deepEqual(clipBacking(returned).endpointResiduals, clipBacking(initial).endpointResiduals);
});

test('MIDI final FIFO pairing conflicts roll back the entire source and notation gesture', async () => {
  const initial = (await importMidiScore(Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 960 }, tracks: [[
    { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 47, deltaTime: 11 },
    { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 70, deltaTime: 469 },
    { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 23, deltaTime: 467 },
    { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 30, deltaTime: 973 },
    { type: 'endOfTrack', meta: true, deltaTime: 1920 },
  ]] })), { title: 'Pairing', grid: '1/16' })).document;
  const source = performanceNotes(midiBacking(initial).performance)[0]!, id = midiBacking(initial).bindings.find(b => b.sourceIds[0] === source.id)!.noteId, selected = inspectScoreDocument(initial).notes.find(n => n.id === id)!;
  const editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([{ type: 'transform-events', mode: 'move', noteIds: [id], anchorNoteId: id, target: { partId: selected.partId, measureIndex: 0, offset: '1' } }], 0), /FIFO/u);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('TAB string assignment resolves a whole polyphonic selection when an earlier greedy choice needs revision', async () => {
  const voice = (id: string, start: number) => `${start ? `<forward><duration>${start * 12}</duration></forward>` : ''}${note(id, 2, '', 'C', id)}${start + 2 < 5 ? `<forward><duration>${(3 - start) * 12}</duration></forward>` : ''}`;
  const initial = importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Source</part-name></score-part><score-part id="P2"><part-name>TAB</part-name></score-part></part-list><part id="P1"><measure number="1">${attributes}${voice('a', 0)}<backup><duration>60</duration></backup>${voice('d', 3)}<backup><duration>60</duration></backup>${voice('b', 1)}<backup><duration>60</duration></backup>${voice('c', 2)}</measure></part><part id="P2"><measure number="1">${attributes}<attributes><clef><sign>TAB</sign></clef><staff-details><staff-lines>2</staff-lines><staff-tuning line="1"><tuning-step>C</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>C</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes>${rest('t1')}</measure><measure number="2">${rest('t2')}</measure></part></score-partwise>`);
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'transform-events', mode: 'move', noteIds: ['a', 'd', 'b', 'c'], anchorNoteId: 'a', target: { partId: 'P2', measureIndex: 0, offset: '0' }, lanes: ['a', 'b', 'c', 'd'].map(voice => ({ from: { partId: 'P1', voice, staff: 1 }, to: { partId: 'P2', voice, staff: 1 } })) }], 0)).document;
  const strings = new Map(pitched(result).map(n => [n.voice, n.tab!.string]));
  assert.notEqual(strings.get('a'), strings.get('b')); assert.notEqual(strings.get('b'), strings.get('c')); assert.notEqual(strings.get('c'), strings.get('d'));
});

test('complete tuplet copies carry plain rhythmic rests and preserve a sustain leaving the tuplet ratio', async () => {
  const restTuplet = `<note id="tr"><rest/><duration>4</duration><voice>1</voice><type>eighth</type>${tm}</note>`;
  const initial = score([attributes + tupleNote('a', 'start') + restTuplet + note('c', 1 / 3, '<type>eighth</type>' + tm + '<tie type="start"/><notations><tuplet type="stop"/><tied type="start"/></notations>') + note('tail', 2, '<type>half</type><tie type="stop"/><notations><tied type="stop"/></notations>') + rest('r', 1), rest('t')]);
  const result = await (await createScoreEditor(initial)).apply([transform('copy', ['a', 'c'], 'a', 1)], 0), xml = parseMusicXml(result.document.xml), selected = inspectScoreDocument(result.document).notes.filter(n => result.selection.includes(n.id));
  assert.ok(selected.some(n => n.kind === 'rest' && n.at === '13/3' && n.duration === '1/3'));
  const tail = selected.find(n => n.kind === 'pitched' && n.at === '5')!;
  assert.equal(tail.duration, '1'); assert.equal(child(xml.getElementById(tail.id)!, 'time-modification'), undefined);
  assert.equal(pitched(result.document).filter(n => !result.selection.includes(n.id)).length, 3);
});

test('a partial tuplet move retains the source bracket on its replacement rest and the existing destination bracket', async () => {
  const target = `<note id="target"><rest/><duration>12</duration><voice>1</voice><type>quarter</type><dot/>${tm}<notations><tuplet type="start"/><tuplet type="stop"/></notations></note>`;
  const initial = score([attributes + tupleNote('a', 'start') + tupleNote('b') + tupleNote('c', 'stop') + rest('r', 3), target + rest('tail', 3)]);
  const moved = (await (await createScoreEditor(initial)).apply([transform('move', ['a'], 'a', 1)], 0)).document, xml = parseMusicXml(moved.xml), view = inspectScoreDocument(moved);
  const sourceRest = view.notes.find(n => n.at === '0' && n.kind === 'rest')!;
  assert.equal(xml.getElementById(sourceRest.id)!.getElementsByTagName('tuplet')[0]!.getAttribute('type'), 'start');
  assert.equal(xml.getElementById('a')!.getElementsByTagName('tuplet')[0]!.getAttribute('type'), 'start');
  assert.deepEqual(snapshotScoreDocument(moved), moved);
});

test('rest copying preserves the source identity and rejects overlap with that selected source', async () => {
  const initial = score([attributes + rest('source'), rest('target')]), editor = await createScoreEditor(initial), copied = await editor.apply([transform('copy', ['source'], 'source', 1)], 0);
  assert.equal(inspectScoreDocument(copied.document).notes.find(n => n.id === 'source')!.at, '0');
  assert.equal(inspectScoreDocument(copied.document).notes.find(n => n.id === copied.selection[0])!.at, '4');
  const overlap = await createScoreEditor(initial); await assert.rejects(async () => await overlap.apply([transform('copy', ['source'], 'source', 0)], 0), /overlap/u); assert.deepEqual(overlap.snapshot(), initial);
});

test('percussion ties compare complete instrument sets and the declared single-instrument default', async () => {
  const percussion = (id: string, type: string, instruments: string[]) => `<note id="${id}"><unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>12</duration><tie type="${type}"/>${instruments.map(id => `<instrument id="${id}"/>`).join('')}<voice>1</voice><type>quarter</type><notations><tied type="${type}"/></notations></note>`;
  const document = (declared: string[], first: string[], last: string[]) => importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Kit</part-name>${declared.map(id => `<score-instrument id="${id}"><instrument-name>${id}</instrument-name></score-instrument>`).join('')}</score-part></part-list><part id="P1"><measure number="1">${attributes}${percussion('first', 'start', first)}${percussion('last', 'stop', last)}${rest('r', 2)}</measure><measure number="2">${rest('t')}</measure></part></score-partwise>`);
  for (const [declared, first, last] of [[['I1'], [], ['I1']], [['I1', 'I2'], ['I1', 'I2'], ['I2', 'I1']]]) {
    const initial = document(declared!, first!, last!), result = (await (await createScoreEditor(initial)).apply([transform('move', ['last'], 'last', 1, '1')], 0)).document;
    assert.deepEqual(inspectScoreDocument(result).notes.filter(n => n.kind === 'unpitched').map(n => n.at).sort(), ['4', '5']);
  }
  const initial = document(['I1', 'I2', 'I3'], ['I1', 'I2'], ['I1', 'I3']), editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([transform('move', ['first'], 'first', 1)], 0), /continuous/u); assert.deepEqual(editor.snapshot(), initial);
  const multi = document(['I1', 'I2'], ['I1', 'I2'], ['I1', 'I2']);
  const cross = importScoreDocument(multi.xml.replace('</part-list>', '<score-part id="P2"><part-name>Target</part-name><score-instrument id="I4"><instrument-name>Target</instrument-name></score-instrument></score-part></part-list>').replace('</score-partwise>', `<part id="P2"><measure number="1">${attributes}${rest('target-1')}</measure><measure number="2">${rest('target-2')}</measure></part></score-partwise>`)), targetEditor = await createScoreEditor(cross);
  await assert.rejects(async () => await targetEditor.apply([{ type: 'transform-events', mode: 'copy', noteIds: ['first'], anchorNoteId: 'first', target: { partId: 'P2', measureIndex: 0, offset: '0' }, lanes: [{ from: { partId: 'P1', voice: '1', staff: 1 }, to: { partId: 'P2', voice: '1', staff: 1 } }] }], 0), /multiple instruments/u); assert.deepEqual(targetEditor.snapshot(), cross);
});

test('explicit sounding and written intervals resolve against the actual transposing destination', async () => {
  const initial = importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Source</part-name></score-part><score-part id="P2"><part-name>B flat</part-name></score-part></part-list><part id="P1"><measure number="1">${attributes}${note('a', 1)}${rest('r', 3)}</measure></part><part id="P2"><measure number="1">${attributes}<attributes><transpose><chromatic>-2</chromatic></transpose></attributes>${rest('t')}</measure></part></score-partwise>`);
  for (const [basis, step, sounding] of [['sounding', 'E', 62], ['written', 'D', 60]] as const) {
    const result = await (await createScoreEditor(initial)).apply([{ type: 'transform-events', mode: 'copy', noteIds: ['a'], anchorNoteId: 'a', target: { partId: 'P2', measureIndex: 0, offset: '0' }, lanes: [{ from: { partId: 'P1', voice: '1', staff: 1 }, to: { partId: 'P2', voice: '1', staff: 1 } }], pitch: { basis, chromatic: 2, diatonic: 1 } }], 0);
    const copied = pitched(result.document).find(n => n.id === result.selection[0])!;
    assert.deepEqual(copied.pitch, { step, octave: 4 }); assert.equal(copied.midiPitch, sounding);
  }
});

test('measured unpitched and mixed chords preserve whole-group and partial-member timing through move and copy', async () => {
  const percussion = (id: string, beats: number, step: string, chord = false) => `<note id="${id}">${chord ? '<chord/>' : ''}<unpitched><display-step>${step}</display-step><display-octave>5</display-octave></unpitched><duration>${beats * 12}</duration><voice>1</voice><type>${beats === 2 ? 'half' : 'quarter'}</type></note>`;
  for (const mixed of [false, true]) for (const mode of ['move', 'copy'] as const) for (const whole of [false, true]) {
    const initial = score([attributes + (mixed ? note('a', 2) : percussion('a', 2, 'C')) + percussion('b', 1, 'D', true) + rest('r', 2), rest('t')]), editor = await createScoreEditor(initial);
    const result = await editor.apply([transform(mode, whole ? ['a', 'b'] : ['b'], 'b', 1)], 0), view = inspectScoreDocument(result.document), selected = view.notes.filter(n => result.selection.includes(n.id)).sort((a, b) => Number(b.duration) - Number(a.duration));
    assert.deepEqual(selected.map(n => [n.kind, n.at, n.duration, n.chord]), whole ? [[mixed ? 'pitched' : 'unpitched', '4', '2', false], ['unpitched', '4', '1', true]] : [['unpitched', '4', '1', false]]);
    assert.equal(view.notes.find(n => n.id === 'a')!.at, mode === 'move' && whole ? '4' : '0');
    if (mode === 'copy') assert.equal(view.notes.find(n => n.id === 'b')!.at, '0');
    assert.deepEqual(snapshotScoreDocument(result.document), result.document);
    assert.equal((await editor.undo(1)).xml, initial.xml); assert.equal((await editor.redo(2)).xml, result.document.xml);
  }
});

test('complete tuplet move and copy reuse existing compatible destination boundaries and remain editable', async () => {
  const target = `<note id="target"><rest/><duration>12</duration><voice>1</voice><type>quarter</type><dot/>${tm}<notations><tuplet id="target-start" type="start" bracket="no"/><tuplet id="target-stop" type="stop"/></notations></note>`;
  for (const mode of ['move', 'copy'] as const) {
    const initial = score([attributes + tupleNote('a', 'start') + tupleNote('b') + tupleNote('c', 'stop') + rest('r', 3), target + rest('tail', 3), rest('last')]), editor = await createScoreEditor(initial);
    const result = await editor.apply([transform(mode, ['a', 'b', 'c'], 'a', 1)], 0), xml = parseMusicXml(result.document.xml), destination = inspectScoreDocument(result.document).notes.filter(n => result.selection.includes(n.id)).sort((a, b) => Number(a.at) - Number(b.at));
    const starts = destination.flatMap(n => Array.from(xml.getElementById(n.id)!.getElementsByTagName('tuplet'))).filter(e => e.getAttribute('type') === 'start');
    const stops = destination.flatMap(n => Array.from(xml.getElementById(n.id)!.getElementsByTagName('tuplet'))).filter(e => e.getAttribute('type') === 'stop');
    assert.equal(starts.length, 1); assert.equal(stops.length, 1);
    assert.equal(starts[0]!.getAttribute('id'), 'target-start'); assert.equal(starts[0]!.getAttribute('bracket'), 'no'); assert.equal(stops[0]!.getAttribute('id'), 'target-stop');
    assert.deepEqual(snapshotScoreDocument(result.document), result.document);
    assert.equal((await editor.undo(1)).xml, initial.xml); assert.equal((await editor.redo(2)).xml, result.document.xml);
    const reopened = await createScoreEditor(snapshotScoreDocument(result.document)), again = (await reopened.apply([transform('move', result.selection, result.selection[0]!, 2)], 1)).document;
    assert.equal(pitched(again).filter(n => new Set(result.selection).has(n.id)).length, 3);
  }
});

test('direct transforms reject incompatible rhythms, and a move protects its authored boundary', async () => {
  const source = attributes + tupleNote('a', 'start') + tupleNote('b') + tupleNote('c', 'stop') + rest('r', 3);
  const destination = (modification: string) => `<note id="target"><rest/><duration>12</duration><voice>1</voice><type>half</type>${modification}<notations><tuplet id="target-start" type="start"/><tuplet id="target-stop" type="stop"/></notations></note>${rest('tail', 3)}`;
  const incompatible = '<time-modification><actual-notes>2</actual-notes><normal-notes>1</normal-notes><normal-type>quarter</normal-type></time-modification>';
  for (const mode of ['move', 'copy'] as const) for (const ownershipConflict of [false, true]) {
    const initial = score([ownershipConflict ? source.replace('<tuplet type="start"', '<tuplet id="source-start" type="start"') : source, destination(ownershipConflict ? tm : incompatible)]), editor = await createScoreEditor(initial);
    const apply = () => editor.apply([transform(mode, ['a','b','c'], 'a', 1)], 0);
    if (mode === 'copy' && ownershipConflict) {
      const { document } = await apply(), xml = parseMusicXml(document.xml);
      assert.equal(xml.getElementById('a')!.contains(xml.getElementById('source-start')), true);
      assert.equal(xml.getElementById('target-start')!.getAttribute('type'), 'start');
      assert.equal(xml.getElementById('target-stop')!.getAttribute('type'), 'stop');
    } else {
      await assert.rejects(apply(), ownershipConflict ? /boundary markings/u : /compatible destination/u);
      assert.deepEqual(editor.snapshot(), initial);
      assert.equal(editor.canUndo, false);
    }
  }
});

test('copying a complete wavy line maps its barline continuation or fails atomically', async () => {
  const start = '<notations><ornaments><wavy-line type="start" number="1"/></ornaments></notations>';
  const stop = '<notations><ornaments><wavy-line type="stop" number="1"/></ornaments></notations>';
  const bar = '<barline location="right"><wavy-line type="continue" number="1"/></barline>';
  const initial = score([attributes + rest('lead', 3) + note('a', 1, start) + bar,
    note('b', 1, stop) + rest('r1', 3), rest('r2') + '<barline location="right"/>', rest('r3')]);
  const editor = await createScoreEditor(initial);
  const result = await editor.apply([transform('copy', ['a', 'b'], 'a', 2, '3')], 0);
  const xml = parseMusicXml(result.document.xml);
  const bars = Array.from(xml.getElementsByTagName('barline'));
  assert.equal(bars[0]!.getElementsByTagName('wavy-line').length, 1);
  assert.equal(bars[1]!.getElementsByTagName('wavy-line').length, 1);
  assert.equal(pitched(result.document).filter(n => result.selection.includes(n.id)).length, 2);
  const failed = await createScoreEditor(initial);
  await assert.rejects(async () => await failed.apply([transform('copy', ['a', 'b'], 'a', 2, '2')], 0), /matching destination barline/u);
  assert.deepEqual(failed.snapshot(), initial);
  assert.equal(failed.canUndo, false);
});

test('transform planning resolves source identities and destination positions in separate indexes', async () => {
  const { indexMusicXml } = await import('../../src/score/index.js');
  const { planEventTransform } = await import('../../src/score/event-transform-plan.js');
  const source = score([attributes + note('a', 1) + rest('source-rest', 3)]);
  const target = score([attributes + rest('a'), rest('target-rest')]);
  const from = indexMusicXml(parseMusicXml(source.xml)), to = indexMusicXml(parseMusicXml(target.xml));
  const edit = transform('copy', ['a'], 'a', 1, '1');
  if (edit.type !== 'transform-events') throw new Error('Expected transform.');
  const [plan] = planEventTransform(from, to, edit);
  assert.equal(plan!.originals[0]!.view.kind, 'pitched');
  assert.equal(plan!.after.start.toFraction(), '5');
  assert.equal(plan!.after.end.toFraction(), '6');
});

test('copy relation preparation reserves markings in the destination document', async () => {
  const { indexMusicXml } = await import('../../src/score/index.js');
  const { prepareTransformXml } = await import('../../src/score/event-transform-xml.js');
  const source = parseMusicXml(score([attributes + note('a', 1, '<notations><slur id="source-start" type="start" number="1"/></notations>') + note('b', 1, '<notations><slur id="source-stop" type="stop" number="1"/></notations>') + rest('source-rest', 2)]).xml);
  const target = parseMusicXml(score([attributes + note('x', 1, '<notations><slur id="target-start" type="start" number="1"/></notations>') + note('y', 1, '<notations><slur id="target-stop" type="stop" number="1"/></notations>') + rest('r', 2)]).xml);
  const prepared = prepareTransformXml(source, indexMusicXml(source), new Set(['a', 'b']), 'copy', target);
  const r = target.getElementById('r')!, parent = r.parentNode!;
  parent.insertBefore(prepared.noteCopies.get('a')!, r);
  parent.insertBefore(prepared.noteCopies.get('b')!, r);
  parent.removeChild(r);
  prepared.finish();
  const annotations = indexMusicXml(target).view.annotations.filter(value => value.kind === 'slur');
  assert.equal(annotations.length, 2);
  assert.equal(indexMusicXml(source).view.annotations.filter(value => value.kind === 'slur').length, 1);
});

test('rhythm copy keeps separate source and destination scores with colliding IDs', async () => {
  const { indexMusicXml } = await import('../../src/score/index.js');
  const { applyRhythmEdit } = await import('../../src/score/rhythm-edit.js');
  const source = parseMusicXml(score([attributes + note('a', 1) + rest('source-rest', 3)]).xml);
  const target = parseMusicXml(score([attributes + rest('a')]).xml);
  const edit = transform('copy', ['a'], 'a', 0, '1');
  if (edit.type !== 'transform-events') throw new Error('Expected transform.');
  const result = applyRhythmEdit(target, edit, undefined, { document: source, index: indexMusicXml(source) });
  const pasted = indexMusicXml(target).notes.get(result.selection[0]!)!;
  assert.equal(pasted.view.kind, 'pitched');
  assert.equal(pasted.view.at, '1');
  assert.equal(indexMusicXml(source).notes.get('a')!.view.kind, 'pitched');
});

test('cross-document rhythm copy retains a complete tuplet and its structural rest', async () => {
  const { indexMusicXml } = await import('../../src/score/index.js');
  const { applyRhythmEdit } = await import('../../src/score/rhythm-edit.js');
  const restTuplet = `<note id="tr"><rest/><duration>4</duration><voice>1</voice><type>eighth</type>${tm}</note>`;
  const source = parseMusicXml(score([attributes + tupleNote('a', 'start') + restTuplet + tupleNote('c', 'stop') + rest('r', 3)]).xml);
  const target = parseMusicXml(score([attributes + rest('target')]).xml);
  const edit = transform('copy', ['a', 'c'], 'a', 0, '0');
  if (edit.type !== 'transform-events') throw new Error('Expected transform.');
  const result = applyRhythmEdit(target, edit, undefined, { document: source, index: indexMusicXml(source) });
  const notes = [...indexMusicXml(target).notes.values()].filter(n => result.selection.includes(n.view.id));
  assert.equal(notes.length, 3);
  assert.equal(notes.filter(n => n.view.kind === 'rest').length, 1);
  assert.equal(notes.flatMap(n => Array.from(n.element.getElementsByTagName('tuplet'))).length, 2);
});

test('copying a complete triplet reuses target brackets while its tied release occupies ordinary time', async () => {
  const attack = tupleNote('c', 'stop').replace('<voice>', '<tie type="start"/><voice>').replace('</notations>', '<tied type="start"/></notations>');
  const release = note('tail', 1, '<type>quarter</type><notations><tied type="stop"/></notations>').replace('<voice>', '<tie type="stop"/><voice>');
  const source = attributes + tupleNote('a', 'start') + tupleNote('b') + attack + release + rest('source-end', 2);
  const targetTriplet = ['ta','tb','tc'].map((id, i) =>
    rest(id, 1/3).replace('</note>', '<type>eighth</type>' + tm +
      (i === 0 ? '<notations><tuplet type="start" id="target-bracket"/></notations>' :
       i === 2 ? '<notations><tuplet type="stop" id="target-end"/></notations>' : '') + '</note>')
  ).join('');
  const command = transform('copy', ['a','b','c'], 'a', 1);
  const initial = score([source, targetTriplet + rest('open-tail', 1) + rest('after', 2)]);
  const editor = await createScoreEditor(initial);
  const result = await editor.apply([command], 0);
  const xml = parseMusicXml(result.document.xml);
  const originals = pitched(initial), beforeXml = parseMusicXml(initial.xml);
  for (const id of ['a','c']) {
    const before = beforeXml.getElementById(id)!.getElementsByTagName('tuplet')[0]!;
    const after = xml.getElementById(id)!.getElementsByTagName('tuplet')[0]!;
    assert.equal(after.toString(), before.toString());
  }
  assert.deepEqual(pitched(result.document).filter(n => n.measureIndex === 0), originals);
  const copied = pitched(result.document).filter(n => n.measureIndex === 1);
  assert.deepEqual(copied.map(n => [n.at,n.duration]), [['4','1/3'],['13/3','1/3'],['14/3','1/3'],['5','1']]);
  assert.ok(copied.every(n => !originals.some(original => original.id === n.id)));
  assert.deepEqual(copied.map(n => {
    const element = xml.getElementById(n.id)!;
    return [element.getElementsByTagName('tuplet')[0]?.getAttribute('id'), child(element,'tie')?.getAttribute('type'),
      element.getElementsByTagName('tied')[0]?.getAttribute('type'), !!child(element,'time-modification')];
  }), [['target-bracket',undefined,undefined,true],[undefined,undefined,undefined,true],['target-end','start','start',true],[undefined,'stop','stop',false]]);
  assert.equal((await editor.undo(1)).xml, initial.xml);

  const occupied = score([source, targetTriplet + note('already-sounding',1,'<type>quarter</type>','E') + rest('after',2)]);
  const blocked = await createScoreEditor(occupied);
  await assert.rejects(blocked.apply([command],0), /overlaps another event/);
  assert.deepEqual(blocked.snapshot(),occupied);
  assert.equal(blocked.canUndo,false);

  const extraBracket = rest('extra',1).replace('</note>', '<type>quarter</type>' + tm + '<notations><tuplet type="start"/><tuplet type="stop"/></notations></note>');
  const wrongRhythm = score([source, targetTriplet + extraBracket + rest('after',2)]);
  const incompatible = await createScoreEditor(wrongRhythm);
  await assert.rejects(incompatible.apply([command],0), /compatible destination group/);
  assert.deepEqual(incompatible.snapshot(),wrongRhythm);
});

for (const operation of ['transform', 'clipboard'] as const) {
  test(`${operation} preserves each bracket of a sustain crossing adjacent tuplets`, async () => {
    const { indexMusicXml } = await import('../../src/score/index.js');
    const { markedTuplets } = await import('../../src/score/rhythm-tuplets.js');
    const duplet = '<time-modification><actual-notes>2</actual-notes><normal-notes>3</normal-notes><normal-type>quarter</normal-type></time-modification>';
    const bracket = (type: string, id = '') => `<tuplet type="${type}"${id ? ` id="${id}"` : ''}/>`;
    const sourceAttack = tupleNote('c', 'stop').replace('<voice>', '<tie type="start"/><voice>').replace('</notations>', '<tied type="start"/></notations>');
    const sourceRelease = note('release', 1.5, '<type>quarter</type>' + duplet + '<notations>' + bracket('start') + '<tied type="stop"/></notations>')
      .replace('<voice>', '<tie type="stop"/><voice>');
    const source = attributes + tupleNote('a','start') + tupleNote('b') + sourceAttack + sourceRelease +
      note('other', 1.5, '<type>quarter</type>' + duplet + '<notations>' + bracket('stop') + '</notations>', 'E');
    const targetSlot = (id: string, beats: number, value: string, ratio: string, mark = '') =>
      rest(id, beats).replace('</note>', `<type>${value}</type>${ratio}${mark && `<notations>${mark}</notations>`}</note>`);
    const firstGroup = targetSlot('ta', 1/3, 'eighth', tm, bracket('start','triplet-start')) +
      targetSlot('tb', 1/3, 'eighth', tm) + targetSlot('tc', 1/3, 'eighth', tm, bracket('stop','triplet-stop'));
    const secondGroup = targetSlot('td', 1.5, 'quarter', duplet, bracket('start','duplet-start')) +
      targetSlot('te', 1.5, 'quarter', duplet, bracket('stop','duplet-stop'));
    const apply = (editor: Awaited<ReturnType<typeof createScoreEditor>>) => operation === 'transform'
      ? editor.apply([transform('copy', ['a','b','c'], 'a', 1)], 0)
      : editor.pasteClipboard(editor.prepareClipboard(['a','b','c'], 'a', 0).text,
          { partId: 'P1', measureIndex: 1, offset: '0', staff: 1, voice: '1' }, undefined, 0);
    const missing = score([source, firstGroup + rest('ordinary',3)]), blocked = await createScoreEditor(missing);
    await assert.rejects(apply(blocked), /compatible destination/);
    assert.deepEqual(blocked.snapshot(), missing);
    assert.equal(blocked.canUndo, false);

    const initial = score([source, firstGroup + secondGroup]), editor = await createScoreEditor(initial);
    const { document, selection } = await apply(editor);
    const index = indexMusicXml(parseMusicXml(document.xml));
    const groups = markedTuplets(index.notes.values());
    const sourceGroups = markedTuplets(indexMusicXml(parseMusicXml(initial.xml)).notes.values());
    assert.deepEqual([...groups.keys()].sort(), [...sourceGroups.keys()].sort());
    const written = [...index.notes.values()].filter(n => selection.includes(n.view.id));
    const attack = written.find(n => n.view.at === '14/3')!, release = written.find(n => n.view.at === '5')!;
    assert.deepEqual(written.map(n => [n.view.at,n.view.duration]), [['4','1/3'],['13/3','1/3'],['14/3','1/3'],['5','3/2']]);
    for (const [n, id, stop, tie] of [[attack,'triplet-start','triplet-stop','start'],[release,'duplet-start','duplet-stop','stop']] as const) {
      const group = groups.get(id)!;
      assert.ok(group.view.noteIds.includes(n.view.id));
      assert.equal(group.stop?.getAttribute('id'), stop);
      assert.ok(group.view.canReshape);
      assert.equal(child(n.element,'tie')?.getAttribute('type'),tie);
      assert.equal(n.element.getElementsByTagName('tied')[0]?.getAttribute('type'),tie);
    }
    assert.deepEqual(pitched(document).filter(n => n.measureIndex === 0), pitched(initial));
    assert.equal((await editor.undo(1)).xml, initial.xml);

    const empty = score([source, rest('empty')]), blank = await createScoreEditor(empty);
    const all = ['a','b','c','other'];
    const complete = operation === 'transform'
      ? await blank.apply([transform('copy', all, 'a', 1)], 0)
      : await blank.pasteClipboard(blank.prepareClipboard(all, 'a', 0).text,
          { partId: 'P1', measureIndex: 1, offset: '0', staff: 1, voice: '1' }, undefined, 0);
    const completeIndex = indexMusicXml(parseMusicXml(complete.document.xml));
    const placed = [...markedTuplets(completeIndex.notes.values()).values()].filter(g => g.notes[0]!.view.measureIndex === 1);
    assert.deepEqual(placed.map(g => [g.view.actual,g.view.normal,g.view.canReshape,g.notes.map(n => n.view.at)]),
      [[3,2,true,['4','13/3','14/3']],[2,3,true,['5','13/2']]]);
    assert.equal((await blank.undo(1)).xml, empty.xml);
  });
}

for (const identity of ['assigned start','my-authored-stop','ls-tuplet-77','legacy copied start'] as const) {
  test(`clipboard tuplet boundary identity for ${identity}`, async () => {
    const authoredStop = identity === 'my-authored-stop' || identity === 'ls-tuplet-77';
    const ending = authoredStop ? tupleNote('c','stop').replace('<tuplet ', `<tuplet id="${identity}" `) : tupleNote('c','stop');
    const source = attributes + tupleNote('a','start') + tupleNote('b') + ending + rest('source-rest',3);
    const group = rest('target',1).replace('</note>', `<type>quarter</type><dot/>${tm}<notations><tuplet id="target-start" type="start"/><tuplet id="target-stop" type="stop"/></notations></note>`);
    const initial = score([source, group + rest('after',3)]), editor = await createScoreEditor(initial);
    const ids = ['a','b','c'], target = { partId:'P1', measureIndex:1, offset:'0', staff:1, voice:'1' };
    let text = editor.prepareClipboard(ids,'a',0).text;
    if (identity === 'legacy copied start') {
      const { decodeScoreClipboard, encodeScoreClipboard } = await import('../../src/score/clipboard-codec.js');
      const { DOMParser } = await import('@xmldom/xmldom');
      const old = decodeScoreClipboard(text).value as import('../../src/score/clipboard-fragment.js').ScoreClipboardFragment;
      const first = old.events[0]!.segments[0]!, xml = new DOMParser().parseFromString(first.xml,'application/xml');
      xml.getElementsByTagName('tuplet')[0]!.setAttribute('id','ls-copy-1b8d3a78-8c2b-4297-80d9-8fd8233e33a3');
      first.xml = xml.documentElement!.toString();
      text = encodeScoreClipboard(old).text;
      const blank = score([attributes + rest('blank')]), empty = await createScoreEditor(blank);
      const pasting = await empty.pasteClipboard(text,{...target,measureIndex:0},undefined,0);
      assert.deepEqual(pitched(pasting.document).map(n => [n.at,n.duration]), [['0','1/3'],['1/3','1/3'],['2/3','1/3']]);
      const placed = parseMusicXml(pasting.document.xml);
      assert.deepEqual(Array.from(placed.getElementsByTagName('tuplet'),mark => mark.getAttribute('type')),['start','stop']);
      assert.equal((await empty.undo(1)).xml,blank.xml);
    }
    const result = await editor.pasteClipboard(text,target,undefined,0);
    const copied = pitched(result.document).filter(n => result.selection.includes(n.id));
    const xml = parseMusicXml(result.document.xml);
    assert.deepEqual(copied.map(n => [n.at,n.duration,xml.getElementById(n.id)!.getElementsByTagName('tuplet')[0]?.getAttribute('id')]),
      [['4','1/3','target-start'],['13/3','1/3',undefined],['14/3','1/3','target-stop']]);
    if (authoredStop) assert.equal(xml.getElementById('c')!.contains(xml.getElementById(identity)),true);
    assert.equal((await editor.undo(1)).xml,initial.xml);
  });
}

test('sustain extension and voice insertion respell the same concert note across an enharmonic transposition change', async () => {
  const transpose = (steps:number) => `<attributes><transpose><diatonic>${steps}</diatonic><chromatic>-6</chromatic></transpose></attributes>`;
  const initial = score([attributes + transpose(-3) + rest('silence',3) +
    note('tone',1,'<type>quarter</type>','F').replace('<octave>','<alter>1</alter><octave>'),transpose(-4) + rest('second')]);
  const editor = await createScoreEditor(initial);
  const extended = await editor.apply([{type:'set-duration',noteIds:['tone'],duration:{value:'half',dots:0}}],0);
  const expected = {step:'G',octave:4,alter:-1};
  assert.deepEqual(pitched(extended.document).map(n=>[n.measureIndex,n.pitch,n.midiPitch]),
    [[0,{step:'F',octave:4,alter:1},60],[1,expected,60]]);
  assert.equal((await editor.undo(1)).xml,initial.xml);
  const moved = await editor.apply([{type:'insert-time',scope:'voice',position:{partId:'P1',staff:1,voice:'1',measureIndex:0,offset:'3'},durationBeats:'1'}],2);
  assert.deepEqual(pitched(moved.document).map(n=>[n.id,n.measureIndex,n.pitch,n.midiPitch]),[['tone',1,expected,60]]);
});
