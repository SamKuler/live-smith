import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { clipEndpointResiduals } from '../../src/score/clip-validation.js';
import { encodeScoreClipboard } from '../../src/score/clipboard-codec.js';
import { parseScoreClipboard } from '../../src/score/clipboard-validation.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { measureKey, measureTimeline } from '../../src/score/measure-timeline.js';
import { markedTuplets } from '../../src/score/rhythm-tuplets.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { parseMusicXml } from '../../src/score/xml.js';

const lane = { partId: 'P', voice: '1', staff: 1 };
const position = { ...lane, measureIndex: 0, offset: '0' };

function score(parts: Record<string, string>) {
  return importScoreDocument('<score-partwise><part-list>' +
    Object.keys(parts).map(id => `<score-part id="${id}"><part-name>${id}</part-name></score-part>`).join('') +
    '</part-list>' + Object.entries(parts).map(([id, bars]) => `<part id="${id}">${bars}</part>`).join('') + '</score-partwise>');
}
function attributes(divisions: number, beats: number) {
  return `<attributes><divisions>${divisions}</divisions><time><beats>${beats}</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>`;
}
function note(id: string, step: string, ticks: number, staff = 1, markings = '') {
  const sound = step ? `<pitch><step>${step}</step><octave>4</octave></pitch>` : '<rest/>';
  return `<note id="${id}">${sound}<duration>${ticks}</duration><voice>1</voice><staff>${staff}</staff>${markings}</note>`;
}
function played(score: ScoreDocument, part: string) {
  const index = indexMusicXml(parseMusicXml(score.xml)), clock = measureTimeline(index);
  return [...index.notes.values()].filter(n => n.view.pitch && n.view.partId === part).map(({view}) => ({
    id: view.id, pitch: view.midiPitch, staff: view.staff, duration: view.duration,
    at: clock.at(clock.measureMap.get(measureKey(part, view.measureIndex))!, new Fraction(view.at)).toFraction(),
  }));
}

test('sparse mapped attacks on two staves keep their gap, including negative offsets on a shared measure boundary', async () => {
  const source = score({ P: '<measure>' + attributes(1, 4) + note('early', 'F', 1, 2) +
    note('rest', '', 1, 2) + note('anchor', 'G', 1) + '</measure>' });
  const from = await createScoreEditor(source);
  const dest = score({
    P: '<measure>' + attributes(1, 2) + note('before', 'C', 2, 2) + '</measure><measure>' +
      note('upper', 'D', 2) + '<backup><duration>2</duration></backup>' + note('lower', 'E', 2, 2) + '</measure>',
    Q: '<measure>' + attributes(1, 4) + note('q1', 'A', 4) + '</measure><measure>' + note('q2', 'B', 4) + '</measure>',
  });
  for (const includeRest of [false, true]) {
    const editor = await createScoreEditor(dest);
    const text = from.prepareClipboard(includeRest ? ['early', 'rest', 'anchor'] : ['early', 'anchor'], 'anchor', 0).text;
    const mappings = parseScoreClipboard(text).lanes.map(source => ({ lane: source.id, to: { ...lane, staff: source.staff } }));
    const result = await editor.pasteClipboard(text, { ...position, measureIndex: 1, offset: '1' }, mappings, 0);
    assert.deepEqual(played(result.document, 'P').map(n => [n.pitch,n.at,n.duration,n.staff]).sort(), [
      [60,'0','2',2], [65,'3','1',2], [62,'4','1',1], [67,'5','1',1],
      includeRest ? [64,'5','1',2] : [64,'4','2',2],
    ].sort());
    assert.deepEqual(played(result.document, 'Q'), played(dest, 'Q'));
    assert.equal(result.selection.length, includeRest ? 3 : 2);
    assert.deepEqual(result.cursor, { ...position, measureIndex: 1, offset: '1' });
    assert.deepEqual(await editor.undo(1), { ...dest, revision: 2 });
    assert.deepEqual(await editor.redo(2), { ...result.document, revision: 3 });
  }
});

test('sparse paste preserves each surviving and cross-bar note’s print settings and its own attack', async () => {
  const source = score({ P: '<measure>' + attributes(1, 10) + note('g', 'G', 1) +
    '<forward><duration>2</duration></forward>' + note('f', 'F', 1) + '<forward><duration>2</duration></forward>' +
    note('d', 'D', 4, 1, '<notations><articulations><accent/></articulations></notations>')
      .replace('<note id="d"', '<note id="d" color="#aa2211" font-family="Bravura" font-size="14" font-weight="bold" font-style="italic" relative-x="3"') +
    '</measure>' });
  const before = score({ P: '<measure>' + attributes(1, 8) +
    note('c', 'C', 8, 1, '<lyric id="verse"><text>hold</text></lyric>')
      .replace('<note id="c"', '<note id="c" color="#224488" print-object="no" print-spacing="no" print-dot="yes" print-leger="no" print-lyric="yes" default-x="20"') +
    '</measure>' });
  const from = await createScoreEditor(source), editor = await createScoreEditor(before);
  const packet = from.prepareClipboard(['g', 'f', 'd'], 'g', 0);
  const result = await editor.pasteClipboard(packet.text, { ...position, offset: '1' }, undefined, 0);
  const notes = [...indexMusicXml(parseMusicXml(result.document.xml)).notes.values()];
  const remaining = notes.filter(n => n.view.pitch?.step === 'C'), copied = notes.filter(n => n.view.pitch?.step === 'D');
  assert.deepEqual(remaining.map(n => [n.view.at, n.view.duration]), [['0', '1'], ['2', '2'], ['5', '2']]);
  assert.deepEqual(copied.map(n => [n.view.at, n.view.duration]), [['7', '1'], ['8', '3']]);
  assert.equal(remaining[0]!.view.id, 'c');
  assert.equal(new Set(notes.map(n => n.view.id)).size, notes.length);
  assert.ok(copied.every(n => n.view.id !== 'd' && result.selection.includes(n.view.id)));
  for (const { element } of remaining)
    assert.deepEqual(['color', 'print-object', 'print-spacing', 'print-dot', 'print-leger', 'print-lyric'].map(a => element.getAttribute(a)),
      ['#224488', 'no', 'no', 'yes', 'no', 'yes']);
  for (const { element } of copied)
    assert.deepEqual(['color', 'font-family', 'font-size', 'font-weight', 'font-style'].map(a => element.getAttribute(a)),
      ['#aa2211', 'Bravura', '14', 'bold', 'italic']);
  assert.deepEqual(remaining.map(n => n.element.getAttribute('default-x')), ['20', null, null]);
  assert.deepEqual(remaining.map(n => Array.from(n.element.getElementsByTagName('lyric')).map(l => [l.getAttribute('id'), l.textContent])),
    [[['verse', 'hold']], [], []]);
  assert.deepEqual(copied.map(n => n.element.getAttribute('relative-x')), ['3', null]);
  assert.deepEqual(copied.map(n => n.element.getElementsByTagName('accent').length), [1, 0]);
  assert.deepEqual(copied.map(n => Array.from(n.element.getElementsByTagName('tie')).map(t => t.getAttribute('type'))), [['start'], ['stop']]);
  assert.deepEqual(await editor.undo(1), { ...before, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...result.document, revision: 3 });
});

test('an admitted foreign Clip ID matching a target tie still resolves each backing after materializing the bar gap', async () => {
  const head = note('shared-id', 'C', 1).replace('<voice>', '<tie type="start"/><voice>'),
    tail = note('old-tail', 'C', 1).replace('<voice>', '<tie type="stop"/><voice>');
  const original = score({
    P: '<measure>' + attributes(1, 1) + head + '</measure><measure>' + tail + '</measure>',
    Q: '<measure>' + attributes(1, 4) + note('q1', 'A', 4) + '</measure><measure>' + note('q2', 'B', 4) + '</measure>',
  });
  const expression = { velocity: 93.5, releaseVelocity: 41, probability: 0.8, muted: true };
  const sources = [{ id: 'old', pitch: 60, startTime: 0.0625, duration: 4.875, ...expression }];
  const bindings = ['shared-id', 'old-tail'].map(noteId => ({noteId, sourceIds: ['old']}));
  const residuals = clipEndpointResiduals({ partId: 'P', sourceOrigin: '0', sources, bindings }, indexMusicXml(parseMusicXml(original.xml)));
  const target = snapshotScoreDocument({ ...original, version: 2, defaults: [],
    groups: [{ id: 'target', kind: 'clip', sourceOrigin: '0', sources, endpointResiduals: residuals }],
    bindings: bindings.map(({noteId}) => ({ noteId, source: {groupId: 'target',sourceId: 'old'} })),
  });
  const from = (await importClipScore([{pitch: 67, startTime: 0, duration: 1, velocity: 57.5, probability: 0.375}], {title: 'G'})).document;
  const id = inspectScoreDocument(from).notes.find(n => n.pitch)!.id;
  const fragment = parseScoreClipboard((await createScoreEditor(from)).prepareClipboard([id], id, 0).text);
  const segment = fragment.events[0]!.segments[0]!;
  segment.xml = segment.xml.replace(`id="${segment.id}"`, 'id="shared-id"');
  segment.id = fragment.anchor = 'shared-id';
  const text = encodeScoreClipboard(fragment).text;
  const editor = await createScoreEditor(target), result = await editor.pasteClipboard(text, { ...lane, sharedAt: '2' }, undefined, 0);
  const doc = result.document;
  assert.equal(doc.version, 2);
  if (doc.version !== 2) throw new Error('Expected grouped score');
  assert.equal(doc.groups.length, 2);
  const [retained, copied] = doc.groups;
  assert.ok(retained?.kind === 'clip' && copied?.kind === 'clip');
  assert.deepEqual(retained.sources.map(({id: _, ...source}) => source), [
    { pitch: 60, startTime: 0.0625, duration: 1.9375, ...expression },
    { pitch: 60, startTime: 3, duration: 1.9375, ...expression },
  ]);
  assert.equal(retained.sources[0]!.id, 'old');
  assert.notEqual(retained.sources[1]!.id, 'old');
  assert.deepEqual(copied.sources.map(({id: _, ...n}) => n), [{pitch: 67, startTime: 2, duration: 1, velocity: 57.5, probability: 0.375}]);
  assert.deepEqual(doc.bindings.filter(b => result.selection.includes(b.noteId)).map(b => b.source), [{ groupId: copied.id, sourceId: copied.sources[0]!.id }]);
  assert.deepEqual(played(doc, 'Q'), played(original, 'Q'));
  assert.deepEqual(await editor.undo(1), { ...target, revision: 2 });
});

function tuplet(actual: 3 | 9, staves: number[], slur = false) {
  const normal = actual === 3 ? 2 : 8, value = actual === 3 ? 'eighth' : '32nd';
  const members = staves.map((staff, i) => {
    const edge = i === 0 ? 'start' : i === actual - 1 ? 'stop' : '';
    const ratio = `<type>${value}</type><time-modification><actual-notes>${actual}</actual-notes><normal-notes>${normal}</normal-notes><normal-type>${value}</normal-type></time-modification>`;
    const marks = edge ? `<notations><tuplet type="${edge}" id="group-${actual}-${edge}"/>${slur ? `<slur type="${edge}" id="slur-${actual}-${edge}"/>` : ''}</notations>` : '';
    return note('n' + i, i === 4 ? '' : 'C', 1, staff).replace('<staff>', ratio + '<staff>').replace('</note>', marks + '</note>');
  });
  return score({ P: '<measure>' + attributes(actual, 1) + members.join('') + '</measure>' });
}

test('a cross-staff tuplet retires only when its members are fully replaced on their own staves', async () => {
  const old = tuplet(3, [1, 2, 1], true);
  const from = tuplet(9, [1,1,1,2,2,2,1,1,1], true);
  const ids = played(from, 'P').map(n => n.id);
  const text = (await createScoreEditor(from)).prepareClipboard(ids, ids[0]!, 0).text;
  const mappings = parseScoreClipboard(text).lanes.map(l => ({ lane: l.id, to: { ...lane, staff: l.staff } }));
  const editor = await createScoreEditor(old);
  await assert.rejects(editor.pasteClipboard(text, position, mappings.map(m => ({...m, to: {...m.to, staff: 2}})), 0), /compatible destination/);
  assert.deepEqual(editor.snapshot(), old);
  assert.equal(editor.canUndo, false);
  const result = await editor.pasteClipboard(text, position, mappings, 0);
  const index = indexMusicXml(parseMusicXml(result.document.xml));
  const groups = [...markedTuplets(index.notes.values()).values()];
  assert.deepEqual(groups.map(g => [g.view.actual, g.view.normal, g.notes.map(n => n.view.staff)]), [[9, 8, [1,1,1,2,2,2,1,1,1]]]);
  assert.equal(groups[0]!.notes[4]!.view.kind, 'rest');
  assert.equal(result.selection.includes(groups[0]!.notes[4]!.view.id), false);
  assert.equal(index.annotations.annotations.filter(a => a.view.kind === 'slur').length, 1);
  assert.equal(index.notes.has('n0'), false);
  assert.deepEqual(await editor.undo(1), { ...old, revision: 2 });
});

test('pasting into a project source updates each occurrence and preserves the other source and placements', async () => {
  const { appendScoreSource } = await import('../../src/score/project.js');
  const { createScoreOwnerEditor } = await import('../../src/score/editor.js');
  const source = score({ P: '<measure>' + attributes(1, 2) + note('c', 'C', 2) + '</measure>' });
  const other = score({ P: '<measure>' + attributes(1, 2) + note('g', 'G', 1) + note('b', 'B', 1) + '</measure>' });
  const project = appendScoreSource(source, other, { originals: {current: 'original-c', addition: 'original-g'} });
  const first = project.occurrences[0]!;
  project.occurrences.push({...first, id: 'repeat', at: '2'});
  const editor = await createScoreOwnerEditor(project), before = editor.snapshot();
  assert.ok(before.version === 3);
  const text = editor.prepareClipboard(['g'], 'g', 0, project.sources[1]!.id).text;
  const {document} = await editor.pasteClipboard(text, position, undefined, 0, {sourceId: first.sourceId});
  assert.ok(document.version === 3);
  assert.deepEqual(document.occurrences, before.occurrences);
  assert.deepEqual(document.sources[1], before.sources[1]);
  assert.equal(document.sources[0]!.originalId, 'original-c');
  assert.deepEqual(played(document.sources[0]!.document, 'P').map(n => [n.pitch,n.at,n.duration]), [[67,'0','1'],[60,'1','1']]);
  const pitches = inspectScoreDocument(editor.documentView()).notes.filter(n => n.pitch).map(n => [n.midiPitch,n.at]).sort();
  assert.deepEqual(pitches, [[67,'0'],[60,'1'],[67,'2'],[60,'3'],[67,'0'],[71,'1']].sort());
  assert.deepEqual(await editor.undo(1), { ...before, revision: 2 });
});

test('a reference to an overwritten attack on the second staff rejects the entire paste', async () => {
  const pair = (a: string, b: string) => note('a', a, 1) + '<backup><duration>1</duration></backup>' + note('b', b, 1, 2);
  const src = score({P: '<measure>' + attributes(1,1) + pair('G','A') + '</measure>'});
  const dst = score({P: '<measure>' + attributes(1,1) + pair('C','D') + '<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#b"/></measure>'});
  const editor = await createScoreEditor(dst), before = editor.snapshot();
  const text = (await createScoreEditor(src)).prepareClipboard(['a','b'], 'a', 0).text;
  const lanes = parseScoreClipboard(text).lanes.map(l => ({lane:l.id, to:{...lane,staff:l.staff}}));
  await assert.rejects(editor.pasteClipboard(text,position,lanes,0), /reference/);
  assert.deepEqual(editor.snapshot(),before);
  assert.equal(editor.canUndo,false);
});

test('colliding source and target chord-carrier IDs keep simultaneous independent events separate', async () => {
  const src = score({P: '<measure>' + attributes(1,2) + note('g','G',2) + '</measure>'});
  const chord = note('old','C',1) + note('other','E',1,2).replace('<pitch>', '<chord/><pitch>');
  const dst = score({P: '<measure>' + attributes(1,2) + chord + note('tail','F',1,2) + '</measure>'});
  const fragment = parseScoreClipboard((await createScoreEditor(src)).prepareClipboard(['g'], 'g', 0).text);
  const segment = fragment.events[0]!.segments[0]!;
  segment.xml = segment.xml.replace(`id="${segment.id}"`, 'id="old"');
  fragment.anchor = segment.id = 'old';
  const result = await (await createScoreEditor(dst)).pasteClipboard(encodeScoreClipboard(fragment).text, position, undefined, 0);
  const index = indexMusicXml(parseMusicXml(result.document.xml));
  const lower = index.notes.get('other')!, pasted = index.notes.get(result.selection[0]!)!;
  assert.equal(lower.view.duration, '1');
  assert.equal(lower.view.chord, false);
  assert.equal(pasted.view.chord, false);
  assert.notEqual(pasted.chordLeaderId, lower.chordLeaderId);
});

test('a destination reference to its assigned bracket survives a compatible paste using the same local bracket ID', async () => {
  const plain = tuplet(3, [1,1,1]);
  const xml = plain.xml.replace(/ id="group-3-[^"]+"/gu, '');
  const from = await createScoreEditor(importScoreDocument(xml));
  const assigned = parseMusicXml(from.snapshot().xml).getElementsByTagName('tuplet')[0]!.getAttribute('id')!;
  const before = importScoreDocument(from.snapshot().xml.replace('</measure>', `<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#${assigned}"/></measure>`));
  const text = from.prepareClipboard(['n0','n1','n2'], 'n0', 0).text;
  const editor = await createScoreEditor(before);
  const result = await editor.pasteClipboard(text, position, undefined, 0);
  const written = parseMusicXml(result.document.xml);
  assert.equal(written.getElementsByTagName('link')[0]!.getAttribute('xlink:href'), '#' + assigned);
  const bracket = markedTuplets(indexMusicXml(written).notes.values()).get(assigned)!;
  assert.deepEqual(bracket.view.noteIds, result.selection);
});

test('overwriting only a lower-staff chord member preserves its surviving tuplet constraint', async () => {
  const plainGroup = tuplet(3, [1,1,1]);
  const lower = note('lower', 'E', 1, 2).replace('<pitch>', '<chord/><pitch>');
  const target = importScoreDocument(plainGroup.xml.replace('</note>', '</note>' + lower));
  const source = score({P: '<measure>' + attributes(1,1) + note('q','D',1) + '</measure>'});
  const text = (await createScoreEditor(source)).prepareClipboard(['q'], 'q', 0).text;
  const editor = await createScoreEditor(target);
  await assert.rejects(editor.pasteClipboard(text, {...position, staff: 2}, undefined, 0), /compatible destination/);
  assert.deepEqual(editor.snapshot(), target);
  assert.equal(editor.canUndo, false);
});

test('insertion on a shared beat inside a short part’s gap moves only its selected voice', async () => {
  const dst = score({
    P: '<measure>' + attributes(1,2) + note('first','C',2) + '</measure><measure>' + note('later','D',2) + '</measure>',
    Q: '<measure>' + attributes(1,4) + note('q','E',4) + '</measure><measure>' + note('q2','F',4) + '</measure>',
  });
  const src = score({P:'<measure>' + attributes(1,1) + note('g','G',1) + '</measure>'});
  const text = (await createScoreEditor(src)).prepareClipboard(['g'], 'g', 0).text;
  const editor = await createScoreEditor(dst);
  const result = await editor.pasteClipboard(text, {...lane, sharedAt:'3', insertion:{scope:'voice'}}, undefined, 0);
  const notes = played(result.document,'P');
  assert.deepEqual(notes.filter(n => ['first','later',result.selection[0]].includes(n.id)).map(n => [n.pitch,n.at]), [[60,'0'],[67,'3'],[62,'5']]);
  assert.deepEqual(played(result.document,'Q'), played(dst,'Q'));
  assert.deepEqual(await editor.undo(1), {...dst, revision:2});
});

test('sparse MIDI overwrite keeps the interior performance while voice insertion clears the full window', async () => {
  const {writeMidi} = await import('midi-file');
  const {importMidiScore} = await import('../../src/score/midi.js');
  const {exportScoreMidi} = await import('../../src/score/midi-export.js');
  const {performanceNotes, parseMidiPerformance} = await import('../../src/score/midi-performance.js');
  const src = score({P: '<measure>' + attributes(1,4) + note('g','G',1) + note('gap','',1) + note('a','A',1) + '</measure>'});
  const text = (await createScoreEditor(src)).prepareClipboard(['g','a'], 'a', 0).text;
  const bytes = Uint8Array.from(writeMidi({header:{format:0,ticksPerBeat:96,numTracks:1},tracks:[[
    {type:'noteOn', channel:3, deltaTime:6, noteNumber:60, velocity:93},
    {type:'controller', channel:3, deltaTime:90, controllerType:64, value:80},
    {type:'noteOff', channel:3, deltaTime:474, noteNumber:60, velocity:37},
    {type:'endOfTrack', deltaTime:6},
  ]]}));
  const {document} = await importMidiScore(bytes, {title:'MIDI', grid:'1/16'});
  const original = inspectScoreDocument(document).notes.find(n => n.kind === 'pitched')!;
  for (const insert of [false,true]) {
    const editor = await createScoreEditor(document);
    const target = {...position, partId:original.partId, offset:'3', ...(insert ? {insertion:{scope:'voice' as const}} : {})};
    const result = await editor.pasteClipboard(text,target,undefined,0);
    const midi = parseMidiPerformance(await exportScoreMidi(result.document));
    const tick = (value:number) => value * 96 / midi.ticksPerQuarterNote;
    const performances = performanceNotes(midi).filter(n => n.pitch === 60);
    assert.deepEqual(performances.map(n => [tick(n.startTick), tick(n.endTick), n.velocity, n.releaseVelocity, n.channel]),
      (insert ? [[6,96],[384,858]] : [[6,96],[192,288],[384,570]]).map(pair => [...pair,93,37,4]));
    const controls = midi.tracks.flatMap(track => track.events.flatMap(e => e.kind === 'channel' &&
      (e.status >> 4) === 11 ? [[tick(e.tick), e.status, ...e.data]] : []));
    assert.deepEqual(controls, [[96,0xb3,64,80]]);
    assert.deepEqual(await editor.undo(1), {...document, revision:2});
    assert.deepEqual(await editor.redo(2), {...result.document, revision:3});
  }
});

function beamed(steps: string, levels: string[][]) {
  const notes = [...steps].map((step,i) => note('n'+i,step,1).replace('<staff>','<type>16th</type><staff>')
    .replace('</note>',levels.map((level,ix) => level[i] ? `<beam number="${ix+1}">${level[i]}</beam>` : '').join('') + '</note>'));
  return score({P:'<measure>' + attributes(4,2) + notes.join('') + '</measure>'});
}
test('pasted beam runs own each written level and leave complete outer runs on the remaining notes', async () => {
  const six = ['begin','continue','continue','continue','continue','end'];
  const old = beamed('CDEFGC',[six,six]);
  const {childElements} = await import('../../src/score/xml.js');
  for (const sourceSecond of [[], ['begin','end']]) {
    const incoming = beamed('AB', [['begin','end'],sourceSecond]);
    const text = (await createScoreEditor(incoming)).prepareClipboard(['n0','n1'],'n0',0).text;
    const editor = await createScoreEditor(old);
    const result = await editor.pasteClipboard(text,{...position,offset:'1/2'},undefined,0);
    const written = [...indexMusicXml(parseMusicXml(result.document.xml)).notes.values()].filter(n=>n.view.pitch);
    assert.deepEqual(written.map(n=>n.view.pitch!.step), ['C','D','A','B','G','C']);
    for (const level of ['1','2']) assert.deepEqual(written.map(n => childElements(n.element,'beam').find(b=>b.getAttribute('number')===level)?.textContent),
      ['begin','end','begin','end','begin','end']);
    assert.deepEqual(await editor.undo(1),{...old,revision:2});
  }
});
test('one copied middle beam member can join the destination run after its source partners were omitted', async () => {
  const edges = ['begin','continue','end'], old=beamed('CDE',[edges,edges]), incoming=beamed('FGA',[edges,edges]);
  const text = (await createScoreEditor(incoming)).prepareClipboard(['n1'],'n1',0).text;
  const editor = await createScoreEditor(old);
  const {document} = await editor.pasteClipboard(text,{...position,offset:'1/4'},undefined,0);
  const notes = [...indexMusicXml(parseMusicXml(document.xml)).notes.values()].filter(n=>n.view.pitch);
  assert.deepEqual(notes.map(n=>n.view.pitch!.step), ['C','G','E']);
  for (const level of ['1','2']) assert.deepEqual(notes.map(n=>Array.from(n.element.getElementsByTagName('beam')).find(b=>b.getAttribute('number')===level)?.textContent), edges);
});

test('both heads of a cross-staff tuplet chord keep their bracket while a compatible paste subdivides one head', async () => {
  const target = tuplet(3, [1,1,1]), eighth = '<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>eighth</normal-type></time-modification>';
  const lower = note('lower', 'E',1,2).replace('<pitch>', '<chord/><pitch>').replace('<staff>',eighth + '<staff>');
  const upper = target.xml.replace(/(<note id="n1"><pitch><step>)C/u, '$1D');
  const from = importScoreDocument(upper.replace('<divisions>3','<divisions>6').replaceAll('eighth','16th'));
  const text = (await createScoreEditor(from)).prepareClipboard(['n1'], 'n1', 0).text;
  for (const slot of [0,2]) for (const staff of [1,2]) for (const secondHalf of [false,true]) {
    const anchor = 'n'+slot, xml = parseMusicXml(upper), chord = parseMusicXml('<score-partwise>'+lower+'</score-partwise>').getElementsByTagName('note')[0]!;
    const root = xml.getElementById(anchor)!;
    root.parentNode!.insertBefore(xml.importNode(chord,true),root.nextSibling);
    const before=importScoreDocument(xml.toString()), editor=await createScoreEditor(before);
    const at=slot===0?'0':'2/3', half=new Fraction(at).add('1/6').toFraction();
    const offset=secondHalf?half:at, otherAt=secondHalf?at:half;
    const result = await editor.pasteClipboard(text, {...position,offset,staff}, undefined, 0);
    const index=indexMusicXml(parseMusicXml(result.document.xml)), notes=[...index.notes.values()].filter(n=>n.view.pitch);
    const pasted=index.notes.get(result.selection[0]!)!, tail=notes.find(n=>n.view.at===otherAt && n.view.staff===staff)!;
    const untouched=index.notes.get(staff===1?'lower':anchor)!;
    assert.deepEqual([pasted.view.at,pasted.view.staff,pasted.view.duration,pasted.view.pitch!.step],[offset,staff,'1/6','D']);
    assert.deepEqual([tail.view.duration,tail.view.pitch!.step],['1/6',staff===1?'C':'E']);
    assert.deepEqual([untouched.view.at,untouched.view.duration,untouched.view.staff],[at,'1/3',staff===1?2:1]);
    const group=markedTuplets(index.notes.values()).get('group-3-start')!;
    assert.equal(group.stop?.getAttribute('id'),'group-3-stop');
    assert.deepEqual(new Set(group.view.noteIds),new Set(notes.map(n=>n.view.id)));
    if (slot === 0 && staff === 2 && !secondHalf) {
      const reopened = await createScoreEditor(result.document);
      const changed = await reopened.apply([{type:'edit-tuplet',tupletId:group.view.id,change:{kind:'ratio',actual:3,normal:1}}],1);
      const reshaped = indexMusicXml(parseMusicXml(changed.document.xml));
      for (const {view} of notes) {
        const mapped = reshaped.notes.get(view.id)!.view;
        assert.deepEqual([mapped.at,mapped.duration,mapped.staff],
          [new Fraction(view.at).div(2).toFraction(),new Fraction(view.duration).div(2).toFraction(),view.staff]);
      }
    }
    assert.deepEqual(await editor.undo(1),{...before,revision:2});
  }
});

test('local URI references preserve the bracket endpoint under its decoded ID', async () => {
  const original = tuplet(3,[1,1,1]), foreign = tuplet(9,Array<number>(9).fill(1));
  const replacement = (await createScoreEditor(foreign)).prepareClipboard(played(foreign,'P').map(n=>n.id),'n0',0).text;
  const plain = importScoreDocument(original.xml.replace(/ id="group-3-[^"]+"/gu,''));
  const compatible = (await createScoreEditor(plain)).prepareClipboard(['n0','n1','n2'],'n0',0).text;
  for (const href of ['#group-3-stop','#group-3-%73top']) {
    const before = importScoreDocument(original.xml.replace('</measure>',`<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="${href}"/></measure>`));
    const editor=await createScoreEditor(before);
    await assert.rejects(editor.pasteClipboard(replacement,position,undefined,0), /MusicXML reference/);
    assert.deepEqual(editor.snapshot(), before);
    assert.equal(editor.canUndo,false);
    const result=await editor.pasteClipboard(compatible,position,undefined,0), xml=parseMusicXml(result.document.xml);
    assert.equal(xml.getElementsByTagName('link')[0]!.getAttribute('xlink:href'),href);
    assert.equal(xml.getElementById(decodeURIComponent(href.slice(1)))?.getAttribute('type'),'stop');
    assert.deepEqual(await editor.undo(1),{...before,revision:2});
  }
});

test('positional bookmarks retain a reachable descendant and can follow a replacement at the same location', async () => {
  const original = tuplet(3,[1,1,1]), foreign=tuplet(9,Array<number>(9).fill(1));
  const group=(await createScoreEditor(foreign)).prepareClipboard(played(foreign,'P').map(n=>n.id),'n0',0).text;
  const source=score({P:'<measure>'+attributes(1,1)+note('q','F',1)+'</measure>'});
  const quarter=(await createScoreEditor(source)).prepareClipboard(['q'],'q',0).text;
  const bookmarks='<bookmark id="old" element="tuplet" position="1"/><link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#old"/>';
  const before=importScoreDocument(original.xml.replace('<note id="n0">',bookmarks+'<note id="n0">'));
  const editor=await createScoreEditor(before);
  await assert.rejects(editor.pasteClipboard(quarter,position,undefined,0),/MusicXML reference/);
  assert.deepEqual(editor.snapshot(),before);
  assert.equal(editor.canUndo,false);
  const result=await editor.pasteClipboard(group,position,undefined,0),xml=parseMusicXml(result.document.xml);
  const mark=xml.getElementById('old')!, next=mark.nextSibling!.nextSibling!;
  assert.equal(next.nodeType,1);
  assert.equal(xml.getElementById(result.selection[0]!),next);
  const first=xml.getElementById(result.selection[0]!)!.getElementsByTagName(mark.getAttribute('element')!)[0]!;
  assert.equal(first.getAttribute('type'),'start');
  assert.notEqual(first.getAttribute('id'),'group-3-start');
  assert.deepEqual(await editor.undo(1),{...before,revision:2});
});

test('a short lower tuplet head and its tail stay outside a separately bracketed line starting at their release', async () => {
  const triplet = tuplet(3,[1,1,1]).xml;
  const ratio = '<type>16th</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>16th</normal-type></time-modification>';
  const lower = note('lower','E',1,2).replace('<pitch>','<chord/><pitch>').replace('<staff>',ratio+'<staff>');
  const parallel = ['start','','stop'].map((edge,i) => note('parallel'+i,'A',1,2,
    edge ? `<notations><tuplet type="${edge}" number="2" id="other-${edge}"/></notations>` : '').replace('<staff>',ratio+'<staff>')).join('');
  const before = importScoreDocument(triplet.replace('<divisions>3','<divisions>6').replaceAll('<duration>1','<duration>2')
    .replace('</note>','</note>'+lower).replace('</measure>','<backup><duration>5</duration></backup>'+parallel+'</measure>'));
  const from = await createScoreEditor(importScoreDocument(triplet.replace('<divisions>3','<divisions>12').replaceAll('eighth','32nd')));
  const text = from.prepareClipboard(['n1'],'n1',0).text;
  const editor=await createScoreEditor(before), {document,selection}=await editor.pasteClipboard(text,{...position,staff:2},undefined,0);
  const index=indexMusicXml(parseMusicXml(document.xml)), groups=markedTuplets(index.notes.values());
  const tail=[...index.notes.values()].find(n=>n.view.at==='1/12' && n.view.staff===2)!;
  assert.deepEqual([tail.view.duration,tail.view.pitch!.step],['1/12','E']);
  assert.deepEqual(new Set(groups.get('group-3-start')!.view.noteIds),new Set(['n0','n1','n2',selection[0]!,tail.view.id]));
  assert.deepEqual(groups.get('other-start')!.view.noteIds,['parallel0','parallel1','parallel2']);
  assert.deepEqual(await editor.undo(1),{...before,revision:2});
});

test('a bookmark selecting the second tuplet descendant rejects a replacement whose first note has only one', async () => {
  const tm='<type>quarter</type><dot/><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  const target=note('old','C',3,1,'<notations><tuplet type="start"/><tuplet type="stop"/></notations>').replace('<staff>',tm+'<staff>');
  const before=score({P:'<measure>'+attributes(3,1)+'<bookmark id="second" element="tuplet" position="2"/>'+target+'</measure>'});
  const foreign=tuplet(9,Array<number>(9).fill(1)), source=await createScoreEditor(foreign);
  const text=source.prepareClipboard(played(foreign,'P').map(n=>n.id),'n0',0).text;
  const editor=await createScoreEditor(before);
  await assert.rejects(editor.pasteClipboard(text,position,undefined,0),/MusicXML reference/);
  assert.deepEqual(editor.snapshot(),before);
  assert.equal(editor.canUndo,false);
});

test('outer hooks follow the surviving supporting beam at each level', async () => {
  for (const count of [4,6]) for (const levels of [2,3]) {
    const adapt = (document: ReturnType<typeof beamed>) => levels === 2 ? document :
      importScoreDocument(document.xml.replaceAll('16th','32nd').replace('<divisions>4','<divisions>8'));
    const incoming = adapt(beamed('AB', [['begin','end']]));
    const text = (await createScoreEditor(incoming)).prepareClipboard(['n0','n1'],'n0',0).text;
    const chain = Array.from({length:count}, (_,i) => i === 0 ? 'begin' : i === count - 1 ? 'end' : 'continue');
    const hooks = chain.map(mark => mark === 'begin' ? 'forward hook' : mark === 'end' ? 'backward hook' : '');
    const before = adapt(beamed('CDEFGC'.slice(0,count), levels===2 ? [chain,hooks] : [chain,hooks,hooks]));
    const editor=await createScoreEditor(before);
    const offset = new Fraction(count===4?1:2, levels===2?4:8).toFraction();
    const result=await editor.pasteClipboard(text,{...position,offset},undefined,0);
    const notes=[...indexMusicXml(parseMusicXml(result.document.xml)).notes.values()].filter(n=>n.view.pitch);
    const marks=notes.map(n=>Array.from(n.element.getElementsByTagName('beam')).map(b=>[b.getAttribute('number'),b.textContent]));
    const pair=[[['1','begin']],[['1','end']]];
    assert.deepEqual(marks, count === 4 ? [[],...pair,[]] : [
      [['1','begin'],['2','forward hook'],...(levels===3?[['3','forward hook']]:[])], [['1','end']], ...pair, [['1','begin']],
      [['1','end'],['2','backward hook'],...(levels===3?[['3','backward hook']]:[])],
    ]);
    assert.deepEqual(await editor.undo(1),{...before,revision:2});
  }
});

test('a complete unmarked triplet beginning at a short chord release keeps the same owner for every member', async () => {
  const {memberTuplets}=await import('../../src/score/rhythm-tuplets.js');
  const ratio = '<type>16th</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>16th</normal-type></time-modification>';
  const lower=(id:string,pitch:string) => note(id,pitch,1,2).replace('<staff>',ratio+'<staff>');
  const short=lower('short','D').replace('<pitch>','<chord/><pitch>');
  const lowerIds=['ind0','ind1','ind2'];
  const row=lowerIds.map((id,i)=>lower(id,['A','B','G'][i]!)).join('');
  const xml=tuplet(3,[1,1,1]).xml.replace('<divisions>3','<divisions>6').replaceAll('<duration>1','<duration>2')
    .replace('</measure>',short+'<backup><duration>1</duration></backup>'+row+'</measure>');
  const original=importScoreDocument(xml), index=indexMusicXml(parseMusicXml(original.xml)), notes=[...index.notes.values()];
  const resolve=memberTuplets(notes);
  assert.deepEqual(markedTuplets(notes).get('group-3-start')!.view.noteIds,['n0','n1','n2','short']);
  for (const id of lowerIds) assert.deepEqual(resolve(index.notes.get(id)!)?.members?.map(n=>n.view.id),lowerIds);
  const shorter = importScoreDocument(tuplet(3,[1,1,1]).xml.replace('<divisions>3','<divisions>12').replaceAll('eighth','32nd'));
  const snippet = (await createScoreEditor(shorter)).prepareClipboard(['n1'],'n1',0).text;
  const crossStaff = await createScoreEditor(original);
  const split = await crossStaff.pasteClipboard(snippet,{...position,staff:2,offset:'2/3'},undefined,0);
  const revised = indexMusicXml(parseMusicXml(split.document.xml)), written = [...revised.notes.values()];
  const revisedResolve = memberTuplets(written);
  const tail = written.find(n=>n.view.at==='3/4' && n.view.staff===2)!;
  assert.deepEqual(new Set(markedTuplets(written).get('group-3-start')!.view.noteIds),
    new Set(['n0','n1','n2',split.selection[0]!,tail.view.id]));
  for (const id of lowerIds) assert.deepEqual(revisedResolve(revised.notes.get(id)!)?.members?.map(n=>n.view.id),lowerIds);
  assert.deepEqual(await crossStaff.undo(1),{...original,revision:2});

  const src=await createScoreEditor(original), text=src.prepareClipboard(lowerIds,lowerIds[0]!,0).text;
  const dest=score({P:'<measure>'+attributes(1,2)+note('rest','',2)+'</measure>'}), editor=await createScoreEditor(dest);
  const pasted=await editor.pasteClipboard(text,position,undefined,0);
  assert.deepEqual(played(pasted.document,'P').map(n=>[n.pitch,n.at,n.duration]),[[69,'0','1/6'],[71,'1/6','1/6'],[67,'1/3','1/6']]);
  assert.deepEqual(await editor.undo(1),{...dest,revision:2});
});
