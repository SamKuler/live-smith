import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { parseMidi, writeMidi } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { clipboardSourceDocument } from '../../src/score/clipboard-source.js';
import { parseScoreClipboard } from '../../src/score/clipboard-validation.js';
import { exportScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { contextAt, indexScoreView } from '../../src/score/index.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { performanceNotes } from '../../src/score/midi-performance.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { projectFromLeaf, scoreOwnerView } from '../../src/score/project.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { appendElement, child, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { midiBacking } from './support/performance.js';

const attributes = (body: string) => '<attributes>' + body + '</attributes>';
const details = (body: string, staff = 1) => '<staff-details number="' + staff + '">' + body + '</staff-details>';
const capo = (value: string | number) => '<capo>' + value + '</capo>';
const tuning = (line: number, step: string, octave = 4, alter?: number | string) =>
  '<staff-tuning line="' + line + '"><tuning-step>' + step + '</tuning-step>' +
  (alter === undefined ? '' : '<tuning-alter>' + alter + '</tuning-alter>') +
  '<tuning-octave>' + octave + '</tuning-octave></staff-tuning>';
const highE = '<staff-lines>1</staff-lines>' + tuning(1, 'E');
const tabClef = '<clef><sign>TAB</sign></clef>';
const move = (name: 'backup' | 'forward', beats: number) => '<' + name + '><duration>' + beats + '</duration></' + name + '>';
const note = (id: string, pitch = '<step>F</step><alter>1</alter><octave>4</octave>', duration = 1, voice = 1, staff = 1) =>
  '<note id="' + id + '"><pitch>' + pitch + '</pitch><duration>' + duration + '</duration><voice>' + voice +
  '</voice><staff>' + staff + '</staff><notations><technical><string>1</string><fret>0</fret></technical></notations></note>';
const rest = (id: string, duration: number) => '<note id="' + id + '"><rest/><duration>' + duration + '</duration><voice>1</voice></note>';
const score = (...bars: string[]) => importScoreDocument(
  '<score-partwise version="4.0" xmlns:vendor="urn:fixture"><part-list><score-part id="P1"><part-name>Guitar</part-name></score-part></part-list><part id="P1">' +
  bars.map((bar, index) => '<measure number="' + (index + 1) + '">' + bar + '</measure>').join('') + '</part></score-partwise>',
);
const position = { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 };
const setTab = (noteId: string, fret: number, string = 1) => ({ type: 'set-tab' as const, noteId, string, fret });
const pitched = (document: ScoreDocument) => inspectScoreDocument(document).notes.filter(value => value.kind === 'pitched');

async function midiEndpoints(document: ScoreDocument) {
  const midi = parseMidi(await exportScoreMidi(document));
  return midi.tracks.flatMap(track => {
    let tick = 0;
    return track.flatMap(event => {
      tick += event.deltaTime;
      return event.type === 'noteOn' || event.type === 'noteOff'
        ? [[event.type, event.noteNumber, new Fraction(tick, midi.header.ticksPerBeat!).toFraction(), event.velocity]]
        : [];
    });
  });
}

test('capo 2 supplies open TAB input and a fret edit while authored pitch and transpose determine playback', async () => {
  const initial = score(attributes('<divisions>1</divisions>' + tabClef + details(highE + capo(2)) +
    '<transpose><chromatic>-12</chromatic></transpose>') + note('played', '<step>F</step><alter>1</alter><octave>5</octave>') + rest('rest', 3));
  const editor = await createScoreEditor(initial);
  assert.deepEqual(pitched(initial).map(value => [value.pitch, value.midiPitch, value.tab]), [
    [{ step: 'F', octave: 5, alter: 1 }, 66, { string: 1, fret: 0 }],
  ]);
  assert.deepEqual(await midiEndpoints(initial), [['noteOn', 66, '0', 80], ['noteOff', 66, '1', 64]]);
  const result = await editor.apply([
    { type: 'insert-event', position: { ...position, offset: '1' }, duration: { value: 'quarter', dots: 0 },
      content: { kind: 'chord', notes: [{ kind: 'tab', string: 1, fret: 0 }] } },
    setTab('played', 1),
  ], 0);
  assert.deepEqual(pitched(result.document).map(value => [value.at, value.pitch, value.midiPitch, value.tab]), [
    ['0', { step: 'G', octave: 5 }, 67, { string: 1, fret: 1 }],
    ['1', { step: 'F', octave: 5, alter: 1 }, 66, { string: 1, fret: 0 }],
  ]);
  const exportedSetup = parseMusicXml(exportScoreDocument(result.document)).getElementsByTagName('staff-details').item(0)!;
  assert.equal(exportedSetup.toString(), parseMusicXml(initial.xml).getElementsByTagName('staff-details').item(0)!.toString());
  assert.equal((await editor.undo(1)).xml, initial.xml);
  assert.equal((await editor.redo(2)).xml, result.document.xml);
});

test('musical-time capo and tuning patches retain independent staff snapshots through backup and forward', () => {
  const initial = score(
    attributes('<divisions>1</divisions><staves>2</staves>' + details(capo(2))) +
    attributes(details('<staff-lines>2</staff-lines>' + tuning(1, 'A') + tuning(2, 'C')) + details(highE + capo(4), 2)) +
    note('before', undefined, 2) + note('later', undefined, 2) + move('backup', 4) + note('other-before', undefined, 2, 2) +
    attributes(details(tuning(2, 'D')) + details(capo(3))) + note('other-later', undefined, 2, 2) +
    move('backup', 4) + note('staff-two', undefined, 4, 1, 2),
    move('forward', 1) + attributes(details('<staff-lines>3</staff-lines>' + tuning(3, 'E'))) + note('line-change'),
    attributes(details(capo('\u0009-0\u000A'))) + note('capo-off'),
  );
  const index = indexScoreView(initial);
  assert.deepEqual([...index.notes.values()].map(value => [value.view.id, value.tuning]), [
    ['before', [62, 71]], ['later', [65, 72]], ['other-before', [62, 71]], ['other-later', [65, 72]],
    ['staff-two', [68]], ['line-change', [67, undefined, undefined]], ['capo-off', [64, undefined, undefined]],
  ]);
  assert.deepEqual(contextAt(index.measures[1]!, new Fraction(0), 1).tuning, [65, 72]);
  assert.deepEqual(contextAt(index.measures[2]!, new Fraction(0), 2).tuning, [68]);
  assert.equal(index.notes.get('before')!.tuning, contextAt(index.measures[0]!, new Fraction(0), 1).tuning);
});

test('native capo accepts XML integer spelling and direct CDATA while vendor elements leave the state untouched', () => {
  const initial = score(
    attributes(details(highE + '<capo> \t+0<![CDATA[2]]><vendor:extension>999</vendor:extension>\n</capo>' + capo('002') + '<vendor:capo>17</vendor:capo>')) + note('native'),
    attributes(details('<vendor:capo>-1</vendor:capo>')) + note('vendor-only'),
  );
  assert.deepEqual([...indexScoreView(initial).notes.values()].map(value => value.tuning), [[66], [66]]);
});

test('unusable capo inherits an unknown effective tuning, while written pitch plays and a later valid capo recovers raw tuning', async () => {
  const badDeclarations = [
    '<capo/>', capo(' \t\n'), capo('2.0'), capo(-1), capo('2e0'), capo('0x2'), capo('9007199254740992'),
    capo('&#160;2'), capo('<vendor:extension>2</vendor:extension>'), capo(2) + capo(3), capo(2) + capo('x'),
  ];
  const initial = score(
    attributes(tabClef + details(highE + capo(2))) + note('valid'),
    ...badDeclarations.flatMap((declaration, i) => [
      attributes(details(declaration)) + note('bad-' + i),
      attributes(details(capo(2))) + note('recovered-' + i),
    ]),
    attributes(details(capo('bad'))) + note('bad-tail'),
    attributes(details(tuning(1, 'D'))) + note('inherited'),
    attributes(details(capo(4))) + note('recovery'),
  );
  const index = indexScoreView(initial);
  for (const i of badDeclarations.keys()) {
    assert.deepEqual(index.notes.get('bad-' + i)!.tuning, [undefined], badDeclarations[i]);
    assert.deepEqual(index.notes.get('recovered-' + i)!.tuning, [66]);
  }
  assert.deepEqual(index.notes.get('inherited')!.tuning, [undefined]);
  assert.deepEqual((await projectScoreNotes(initial)).notes.map(value => value.pitch), pitched(initial).map(() => 66));
  const editor = await createScoreEditor(initial);
  await assert.rejects(editor.apply([setTab('valid', 1), setTab('inherited', 1)], 0), /tuning/u);
  assert.deepEqual(editor.snapshot(), initial);
  assert.equal(editor.canUndo, false);
  const recovered = (await editor.apply([setTab('recovery', 1)], 0)).document;
  assert.equal(pitched(recovered).at(-1)!.midiPitch, 67);
});

test('only an empty direct tuning-reset instruction clears inherited strings before any same-node restatement', async () => {
  const marker = 'live-smith-staff-tuning-reset';
  const reset = '<?' + marker + '?>';
  const initial = score(
    attributes('<staves>2</staves>' + tabClef + details('<staff-lines>2</staff-lines>' + tuning(1, 'B', 3) + tuning(2, 'E') + capo(2)) +
      details(highE + capo(1), 2)) + note('initial'),
    attributes(details('<?' + marker + ' vendor-data?><vendor:payload>' + reset + '</vendor:payload>') +
      '<vendor:staff-details>' + reset + '</vendor:staff-details>') + note('unchanged'),
    attributes(details(reset + tuning(2, 'D'))) + note('reset') + move('backup', 1) + note('other-staff', undefined, 1, 1, 2),
    attributes(details(capo('bad'))) + note('bad'),
    attributes(details(reset + tuning(1, 'G', 3))) + note('unknown'),
    attributes(details(capo(0))) + note('off'),
  );
  assert.deepEqual([...indexScoreView(initial).notes.values()].map(value => value.tuning), [
    [66, 61], [66, 61], [64, undefined], [65], [undefined, undefined], [undefined, undefined], [undefined, 55],
  ]);
  const editor = await createScoreEditor(initial);
  await assert.rejects(editor.apply([setTab('reset', 1, 2)], 0), /tuning/u);
  assert.deepEqual(editor.snapshot(), initial);
  const edited = (await editor.apply([setTab('reset', 1), setTab('off', 1, 2)], 0)).document;
  assert.deepEqual(pitched(edited).filter(value => value.id === 'reset' || value.id === 'off').map(value => value.midiPitch), [65, 56]);
});

test('effective tuning retains microtones and out-of-range values until a real notation or MIDI write', async () => {
  const initial = score(
    attributes(tabClef + details(highE + capo(65))) + note('high'),
    attributes(details(tuning(1, 'E', 4, 0.5) + capo(2))) + note('microtone'),
  );
  assert.deepEqual([...indexScoreView(initial).notes.values()].map(value => value.tuning), [[129], [66.5]]);
  assert.deepEqual((await projectScoreNotes(initial)).notes.map(value => value.pitch), [66, 66]);
  const editor = await createScoreEditor(initial);
  for (const id of ['high', 'microtone']) await assert.rejects(editor.apply([setTab(id, 1)], 0), /pitch/u);
  assert.deepEqual(editor.snapshot(), initial);
  assert.equal(editor.canUndo, false);
});

function backedTab(document: ScoreDocument, value: string | number) {
  const dom = parseMusicXml(document.xml);
  const attributes = dom.getElementsByTagName('attributes').item(0)!;
  child(child(attributes, 'clef')!, 'sign')!.textContent = 'TAB';
  const staff = appendElement(attributes, 'staff-details');
  appendElement(staff, 'staff-lines', '1');
  const string = appendElement(staff, 'staff-tuning');
  string.setAttribute('line', '1');
  appendElement(string, 'tuning-step', 'E');
  appendElement(string, 'tuning-octave', '4');
  appendElement(staff, 'capo', String(value));
  const ids = pitched(document).map(entry => entry.id);
  for (const id of ids) {
    const technical = appendElement(appendElement(dom.getElementById(id)!, 'notations'), 'technical');
    appendElement(technical, 'string', '1');
    appendElement(technical, 'fret', '0');
  }
  return { document: { ...document, xml: serializeMusicXml(dom) }, noteId: ids[0]! };
}

test('capo TAB editing updates the original off-grid SMF note and preserves exact endpoints, event IDs and history', async () => {
  const midi = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'controller', deltaTime: 0, channel: 0, controllerType: 1, value: 17 },
    { type: 'noteOn', deltaTime: 17, channel: 0, noteNumber: 66, velocity: 83 },
    { type: 'noteOff', deltaTime: 486, channel: 0, noteNumber: 66, velocity: 27 },
    { type: 'endOfTrack', deltaTime: 1417, meta: true },
  ]] }));
  const imported = (await importMidiScore(midi, { title: 'SMF', grid: '1/16' })).document;
  const { document, noteId } = backedTab(imported, 2);
  const editor = await createScoreEditor(document), initial = editor.snapshot();
  assert.deepEqual(await midiEndpoints(initial), [['noteOn', 66, '17/480', 83], ['noteOff', 66, '503/480', 27]]);
  const unknown = await createScoreEditor(backedTab(imported, '-1').document);
  const before = unknown.snapshot();
  await assert.rejects(unknown.apply([setTab(noteId, 1)], 0), /tuning/u);
  assert.deepEqual(await exportScoreMidi(unknown.snapshot()), await exportScoreMidi(initial));
  assert.deepEqual(unknown.snapshot(), before);
  assert.equal(unknown.canUndo, false);

  const edited = (await editor.apply([setTab(noteId, 1)], 0)).document;
  const expected = structuredClone(midiBacking(initial));
  const source = performanceNotes(expected.performance)[0]!;
  for (const event of expected.performance.tracks[0]!.events) {
    if (event.kind === 'channel' && (event.id === source.onEventId || event.id === source.offEventId)) event.data[0] = 67;
  }
  assert.deepEqual(midiBacking(edited), expected);
  assert.deepEqual(await midiEndpoints(edited), [['noteOn', 67, '17/480', 83], ['noteOff', 67, '503/480', 27]]);
  assert.deepEqual(await editor.undo(1), { ...initial, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...edited, revision: 3 });
});

test('capo TAB editing preserves Clip binding identity, fractional endpoints and expressive values through history', async () => {
  const note = { pitch: 66, startTime: 0.03, duration: 1.013, velocity: 91.5, releaseVelocity: 42.5, probability: 0.61, velocityDeviation: -3.25, muted: false, selected: true };
  const captured = await importClipScore([note], { title: 'Clip', grid: '1/16', sourceEndBeat: 4 });
  const { document, noteId } = backedTab(captured.document, 2);
  const editor = await createScoreEditor(document), initial = editor.snapshot();
  const originalPlayback = await projectScoreNotes(initial);
  assert.deepEqual(originalPlayback.notes.map(value => [value.pitch, value.start.toFraction(), value.end.toFraction()]), [[66, '3/100', '1043/1000']]);

  const edited = (await editor.apply([setTab(noteId, 1)], 0)).document;
  const expected = scorePerformanceView(initial), group = expected.groups[0]!;
  assert.equal(group.kind, 'clip');
  group.sources[0]!.pitch = 67;
  assert.deepEqual(scorePerformanceView(edited), { ...expected, xml: edited.xml, revision: 1 });
  assert.deepEqual(await projectScoreNotes(edited), { ...originalPlayback, notes: [{ ...originalPlayback.notes[0]!, pitch: 67 }] });
  assert.deepEqual(await midiEndpoints(edited), [['noteOn', 67, '3/100', 92], ['noteOff', 67, '1043/1000', 43]]);
  assert.deepEqual(await editor.undo(1), { ...initial, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...edited, revision: 3 });
});

test('clipboard carries effective tuning and derives the destination fret from its own capo and tuning', async () => {
  const initial = score(attributes(tabClef + details(highE + capo(2))) + note('played'));
  const target = score(attributes(tabClef + details('<staff-lines>1</staff-lines>' + tuning(1, 'D') + capo(3))) + rest('rest', 4));
  const original = await createScoreEditor(initial);
  const editor = await createScoreEditor(target);
  const text = original.prepareClipboard(['played'], 'played', 0).text;
  const pasted = await editor.pasteClipboard(text, position, undefined, 0);
  assert.deepEqual(pitched(pasted.document).map(value => [value.midiPitch, value.tab]), [[66, { string: 1, fret: 1 }]]);
  assert.deepEqual(parseScoreClipboard(text).events[0]!.segments[0]!.context.tuning, [66]);
  assert.deepEqual(await midiEndpoints(pasted.document), [['noteOn', 66, '0', 80], ['noteOff', 66, '1', 64]]);
  assert.equal(exportScoreDocument(original.snapshot()), exportScoreDocument(initial));
});

test('clipboard pastes a playable TAB note when another source string exceeds MIDI range', async () => {
  const played = note('played', '<step>F</step><octave>4</octave>').replace('<string>1</string>', '<string>2</string>');
  const initial = score(attributes(tabClef + details('<staff-lines>2</staff-lines>' + tuning(1, 'E') + tuning(2, 'G', 9) + capo(1))) + played);
  const target = score(attributes(tabClef + details('<staff-lines>1</staff-lines>' + tuning(1, 'D'))) + rest('rest', 4));
  const source = await createScoreEditor(initial);
  const editor = await createScoreEditor(target);
  const text = source.prepareClipboard(['played'], 'played', 0).text;
  assert.deepEqual(parseScoreClipboard(text).events[0]!.segments[0]!.context.tuning, [128, 65]);
  const pasted = await editor.pasteClipboard(text, position, undefined, 0);
  assert.deepEqual(pitched(pasted.document).map(value => [value.midiPitch, value.tab]), [[65, { string: 1, fret: 3 }]]);
  assert.deepEqual(await midiEndpoints(pasted.document), [['noteOn', 65, '0', 80], ['noteOff', 65, '1', 64]]);
  assert.deepEqual(source.snapshot(), initial);
});

test('a rebuilt clipboard source retains exact effective tuning slots after a reset', async () => {
  const initial = score(
    attributes(tabClef + details('<staff-lines>3</staff-lines>' + tuning(1, 'C', 0, -13) + tuning(2, 'C', 4, 0.125) + tuning(3, 'E') + capo(1))) +
      note('first', '<step>F</step><octave>4</octave>'),
    attributes(details('<?live-smith-staff-tuning-reset?>' + tuning(3, 'D'))) +
      note('after-reset', '<step>E</step><alter>-1</alter><octave>4</octave>'),
  );
  const editor = await createScoreEditor(initial);
  const text = editor.prepareClipboard(['first', 'after-reset'], 'first', 0).text;
  const fragment = parseScoreClipboard(text);
  const source = clipboardSourceDocument(fragment);
  const notes = [...source.index.notes.values()];
  assert.deepEqual(notes.map(value => value.tuning), [[65, 61.125, 0], [63, undefined, undefined]]);
  assert.deepEqual(contextAt(source.index.measures[0]!, new Fraction(1), 1).tuning, [63, undefined, undefined]);
});

for (const sign of [1, -1]) test(`opposing decimal alteration and transpose yield a playable cropped note (sign ${sign})`, async () => {
  const change = sign * 0.053435114503817;
  const setup = attributes(tabClef + details('<staff-lines>1</staff-lines>' + tuning(1, 'B', 3) + capo(1)) +
    '<transpose><diatonic>0</diatonic><chromatic>' + (-change) + '</chromatic></transpose>');
  const attack = note('held', '<step>D</step><alter>' + change + '</alter><octave>4</octave>', 2).replace('<fret>0', '<fret>2');
  const initial = score(setup + attack);
  assert.equal(pitched(initial)[0]!.midiPitch, 62);
  assert.deepEqual(await midiEndpoints(initial), [['noteOn', 62, '0', 80], ['noteOff', 62, '2', 64]]);
  const project = projectFromLeaf(initial, {currentSourceId:'guitar'});
  Object.assign(project.occurrences[0]!, {sourceStart:'1',sourceEnd:'2'});
  const cropped = scoreOwnerView(project);
  assert.equal(cropped.sourceFingerings, undefined);
  assert.deepEqual(indexScoreView(cropped, true).view.notes.map(n => [n.midiPitch, n.tab]), [[62, {string:1, fret:2}]]);
  const microtonal = score(setup + attack.replace('<alter>' + change, '<alter>0.125'));
  await assert.rejects(exportScoreMidi(microtonal), /cannot represent/u);
});

for (const [alter, step, fret, sounding] of [['0.1','F',5,65.1], ['0.0000001','D',2,62.0000001]] as const) {
  test(`clipboard paste and time insertion preserve transposition ${alter} and fret ${fret}`, async () => {
    const setup = attributes(tabClef + details('<staff-lines>1</staff-lines>' + tuning(1, 'B', 3, alter) + capo(1)) +
      '<transpose><diatonic>0</diatonic><chromatic>' + alter + '</chromatic></transpose>');
    const initial = score(setup + note('played', '<step>' + step + '</step><octave>4</octave>').replace('<fret>0', '<fret>' + fret) + rest('room',3));
    const editor = await createScoreEditor(initial), clipboard = editor.prepareClipboard(['played'],'played',0);
    const {document} = await editor.pasteClipboard(clipboard.text, {...position,offset:'1'}, undefined, 0);
    const expected = [sounding, {string:1, fret}];
    assert.deepEqual(pitched(document).map(n => [n.at, n.midiPitch, n.tab]), [['0', ...expected], ['1', ...expected]]);
    await editor.undo(1);
    const moved = await editor.apply([{type:'insert-time',position,durationBeats:'1',scope:'voice'}], 2);
    assert.deepEqual(pitched(moved.document).map(n => [n.at,n.midiPitch,n.tab]), [['1', ...expected]]);
  });
}

test('a pasted decimal pitch requires an exact fret on the destination tuning', async () => {
  const setup = (alter: string) => attributes(tabClef + details('<staff-lines>1</staff-lines>' + tuning(1, 'B', 3, alter) + capo(1)));
  const source = await createScoreEditor(score(setup('0.10000000001') + note('played','<step>D</step><alter>0.10000000001</alter><octave>4</octave>').replace('<fret>0','<fret>2')));
  const clipboard = source.prepareClipboard(['played'],'played',0);
  const target = await createScoreEditor(score(setup('0.10000000001') + rest('room',4)));
  const {document} = await target.pasteClipboard(clipboard.text, position, undefined, 0);
  assert.deepEqual(pitched(document).map(n => [n.pitch,n.midiPitch,n.tab]), [[{step:'D',octave:4,alter:0.10000000001},62.10000000001,{string:1,fret:2}]]);
  const incompatible = await createScoreEditor(score(setup('0.1') + rest('room',4)));
  await assert.rejects(incompatible.pasteClipboard(clipboard.text, position, undefined, 0), /playable string/u);
  assert.equal(incompatible.snapshot().revision, 0);
  assert.equal(incompatible.canUndo, false);
});

test('retuning preserves complete Clip and SMF backing, exported bytes and note endpoints', async () => {
  const clip = await importClipScore([{ pitch:66,startTime:0.03,duration:1.013,velocity:91.5,releaseVelocity:42.5,
    probability:0.61,velocityDeviation:-3.25,muted:false,selected:true }], {title:'Clip',grid:'1/16',sourceEndBeat:4});
  const smf = await importMidiScore(Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'controller',deltaTime:0,channel:0,controllerType:1,value:17},
    {type:'noteOn',deltaTime:17,channel:0,noteNumber:66,velocity:83},
    {type:'noteOff',deltaTime:486,channel:0,noteNumber:66,velocity:27},
    {type:'endOfTrack',deltaTime:1417,meta:true},
  ]]})),{title:'SMF',grid:'1/16'});
  for (const input of [clip,smf]) {
    const {document,noteId}=backedTab(input.document,2);
    const editor=await createScoreEditor(document), before=scorePerformanceView(editor.snapshot());
    const recorded=await exportScoreMidi(before), playback=await projectScoreNotes(before);
    const partId=pitched(document)[0]!.partId;
    const edited=scorePerformanceView((await editor.apply([{type:'set-staff-tuning',position:{partId,staff:1,measureIndex:0,offset:'0'},capo:0}],0)).document);
    assert.equal(pitched(edited).find(n=>n.id===noteId)?.tab?.fret,2);
    assert.deepEqual(edited,{...before,xml:edited.xml,revision:1});
    assert.deepEqual(await exportScoreMidi(edited),recorded);
    assert.deepEqual(await projectScoreNotes(edited),playback);
    if (input===clip) {
      const groupId=before.groups[0]!.id;
      assert.deepEqual(await projectLinkedClip(edited,groupId,partId),await projectLinkedClip(before,groupId,partId));
    }
    assert.deepEqual(await midiEndpoints(edited),input===clip
      ? [['noteOn',66,'3/100',92],['noteOff',66,'1043/1000',43]]
      : [['noteOn',66,'17/480',83],['noteOff',66,'503/480',27]]);
  }
});
