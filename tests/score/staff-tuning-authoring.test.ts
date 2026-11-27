import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { importClipScore } from '../../src/score/clip-source.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { exportScoreOwnerXml, importPortableScore } from '../../src/score/project.js';
import { bookmarkTarget } from '../../src/score/overwrite-entry.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexScoreView } from '../../src/score/index.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { fragmentTuningProject } from './support/fragment-tuning.js';

const position = { partId: 'P', staff: 1, measureIndex: 0, offset: '0' };
const tune = (line: number, step: string, octave: number) => `<staff-tuning line="${line}"><tuning-step>${step}</tuning-step><tuning-octave>${octave}</tuning-octave></staff-tuning>`;
const setup = (body: string) => '<attributes><staff-details>' + body + '</staff-details></attributes>';
const tab = '<attributes><clef><sign>TAB</sign></clef></attributes>';
const strings = setup('<staff-lines>3</staff-lines>' + tune(3, 'C', 4) + tune(2, 'B', 3) + tune(1, 'E', 4));
const note = (id: string, step: string, string: number, fret: number, options: { chord?: boolean; grace?: boolean; duration?: number; marks?: string; tech?: string } = {}) =>
  `<note id="${id}">${options.grace ? '<grace/>' : ''}${options.chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch>${options.grace ? '' : '<duration>' + (options.duration ?? 1) + '</duration>'}<voice>1</voice>${options.marks ?? ''}<notations><technical><string>${string}</string><fret>${fret}</fret>${options.tech ?? ''}</technical></notations></note>`;
const score = (...bars: string[]) => importScoreDocument('<score-partwise xmlns:v="urn:extra"><part-list><score-part id="P"><part-name>Strings</part-name></score-part></part-list><part id="P">' + bars.map((bar, i) => `<measure number="${i + 1}">${bar}</measure>`).join('') + '</part></score-partwise>');
const raise = { type: 'set-staff-tuning' as const, position, strings: [{ string: 1, pitch: { step: 'F' as const, octave: 4 } }] };
const tabs = (xml: string) => indexScoreView({ xml }).view.notes.map(n => [n.id, n.tab?.string, n.tab?.fret]);

test('a tuning change unlocks the three-string chord exchange and retains every sounding pitch', async () => {
  const document = score(tab + strings + note('a', 'C', 1, 0) + note('b', 'E', 2, 5, { chord: true }) + note('c', 'F', 3, 1, { chord: true }));
  const editor = await createScoreOwnerEditor(document);
  await editor.apply([raise], 0);
  assert.deepEqual(tabs(editor.documentView().xml), [['a', 2, 1], ['b', 3, 0], ['c', 1, 0]]);
  assert.deepEqual(indexScoreView(editor.documentView()).view.notes.map(n => n.midiPitch), [60, 64, 65]);
  await editor.undo(1);
  assert.equal(editor.documentView().xml, document.xml);
  await editor.redo(2);
  assert.equal(editor.staffTuningAt(position).strings[0]!.effectiveOpen, 65);
});

test('a cropped entrance reads its exact source slot, where only the capo is local', async () => {
  const { owner, sourceId } = fragmentTuningProject(), editor = await createScoreOwnerEditor(owner);
  const partId = projectNotation(owner).displayId(owner.occurrences[0]!.id, 'P')!;
  const value = editor.staffTuningAt({ ...position, partId });
  assert.deepEqual(value.source, { sourceId, position: { ...position, offset: '1' } });
  assert.deepEqual(value.capo, { value: 5, declaredHere: true });
  assert.deepEqual(value.strings[1], { string: 2, pitch: { step: 'B', octave: 3 }, effectiveOpen: 64, declaredHere: false });
  await editor.apply([{ ...raise, position: value.position }], 0);
  assert.equal(editor.staffTuningAt(value.source.position, {sourceId}).strings[0]!.declaredHere, true);
  assert.equal(editor.staffTuningAt({ ...position, partId }).strings[0]!.declaredHere, true);
});

const forward = (beats: number) => `<forward><duration>${beats}</duration></forward>`;
const backup = (beats: number) => `<backup><duration>${beats}</duration></backup>`;
const clearFirst = { string: 1, pitch: null };
const at = (offset: string, measureIndex = 0) => ({ ...position, measureIndex, offset });
const capo = (offset: string, value: number | null) => ({ type: 'set-staff-tuning' as const, position: at(offset), capo: value });

test('local string and capo declarations preserve spelling, inheritance and original field payload', async () => {
  const parent = '<attributes><staff-details number="+01" v:keep="yes"><staff-lines>2</staff-lines>' +
    '<staff-tuning line="02" id="spelled"><tuning-step><![CDATA[D]]></tuning-step><tuning-alter>-1<v:accidental/></tuning-alter><tuning-octave>+04</tuning-octave><v:inside/></staff-tuning>' +
    '<capo><![CDATA[+002]]></capo><v:outside/></staff-details></attributes>';
  const document = score(tab + parent + forward(4), forward(4));
  const editor = await createScoreOwnerEditor(document);
  const flat = { step: 'D' as const, alter: -1, octave: 4 };
  await editor.apply([{ type: 'set-staff-tuning', position, strings: [{ string: 1, pitch: flat }], capo: 2 }, capo('2', null)], 0);
  assert.deepEqual(editor.snapshot(), document); assert.equal(editor.canUndo, false);
  const bar = at('0', 1);
  await editor.apply([{ type: 'set-staff-tuning', position: bar, strings: [{ string: 1, pitch: flat }], capo: 0 }], 0);
  const read = editor.staffTuningAt(bar);
  assert.deepEqual(read.strings[0], { string: 1, pitch: flat, effectiveOpen: 61, declaredHere: true });
  assert.deepEqual(read.capo, { value: 0, declaredHere: true });
  assert.equal(editor.staffTuningAt(at('4')).strings[0]!.declaredHere, false);
  await editor.apply([{ type: 'set-staff-tuning', position: bar, strings: [clearFirst], capo: null }], 1);
  assert.deepEqual(editor.staffTuningAt(bar).strings[0], { string: 1, pitch: flat, effectiveOpen: 63, declaredHere: false });
  assert.deepEqual(editor.staffTuningAt(bar).capo, { value: 2, declaredHere: false });
  await editor.apply([{ type: 'set-staff-tuning', position, strings: [{ string: 1, pitch: { step: 'D', octave: 4 } }] }], 2);
  const doc = indexScoreView(editor.documentView()).measures[0]!.element.ownerDocument!;
  const spelled = doc.getElementById('spelled')!;
  assert.equal(spelled.getElementsByTagName('tuning-alter')[0]!.firstChild!.nodeValue, '0');
  assert.equal(spelled.getElementsByTagName('tuning-octave')[0]!.textContent, '+04');
  assert.ok(spelled.getElementsByTagName('v:accidental').length);
  assert.equal(doc.getElementsByTagName('capo')[0]!.firstChild!.nodeType, 4);
  await editor.apply([{ type: 'set-staff-tuning', position, strings: [clearFirst] }], 3);
  const cleared = indexScoreView(editor.documentView()).measures[0]!.element;
  assert.equal(cleared.getElementsByTagName('staff-tuning').length, 0);
  assert.equal(cleared.getElementsByTagName('v:outside').length, 1);
});

test('same-beat reset and resize bound string ownership while capos retain independent scopes', async () => {
  for (const barrier of ['<?live-smith-staff-tuning-reset?>', '<staff-lines>1</staff-lines>']) {
    const width = barrier.includes('reset') ? 3 : 1;
    const document = score(tab + strings + setup('<capo>1</capo>') + forward(2) + backup(2) +
      setup(barrier + tune(width, 'E', 4) + '<capo>2</capo><capo>3</capo>') + forward(1) + backup(1) + setup(tune(width, 'F', 4)));
    const editor = await createScoreOwnerEditor(document);
    assert.deepEqual(editor.staffTuningAt(position).capo, { value: null, declaredHere: true });
    await editor.apply([capo('0', 2)], 0);
    assert.deepEqual(editor.staffTuningAt(position).capo, { value: 2, declaredHere: true });
    const values = Array.from(indexScoreView(editor.documentView()).measures[0]!.element.getElementsByTagName('capo'), el => el.textContent);
    assert.deepEqual(values, ['1', '2', '2']);
    await editor.apply([{ type: 'set-staff-tuning', position, strings: [clearFirst], capo: null }], 1);
    assert.deepEqual(editor.staffTuningAt(position).strings[0], { string: 1, pitch: null, effectiveOpen: null, declaredHere: false });
    assert.deepEqual(editor.staffTuningAt(position).capo, { value: 0, declaredHere: false });
    const measure = indexScoreView(editor.documentView()).measures[0]!.element;
    assert.equal(measure.getElementsByTagName('staff-tuning').length, 3);
  }
});

test('empty TAB or an explicit string setup admits tuning and ordinary unconfigured staves stay outside the command', async () => {
  const eligible = [tab, setup('<capo>broken</capo>'), setup(tune(4, 'B', 3)), '<attributes><for-part><part-clef><sign>TAB</sign></part-clef><part-transpose><chromatic>0</chromatic></part-transpose></for-part></attributes>'];
  for (const context of eligible) {
    const editor = await createScoreOwnerEditor(score(context + forward(2)));
    assert.equal(editor.staffTuningAt(position).lines, 5);
    await editor.apply([capo('1', 0)], 0);
    assert.deepEqual(editor.staffTuningAt(at('1')).capo, { value: 0, declaredHere: true });
  }
  const editor = await createScoreOwnerEditor(score(setup('<staff-type>alternate</staff-type><staff-lines>6</staff-lines>') + forward(2)));
  assert.throws(() => editor.staffTuningAt(position), /TAB clef/);
  await assert.rejects(editor.apply([capo('0', 2)], 0), /TAB clef/);
});

test('external references protect only the fields they address, with atomic rollback', async () => {
  const xml = tab + setup('<staff-lines>2</staff-lines>' + tune(2, 'C', 4).replace('line="2"', 'line="2" id="keep"') + tune(1, 'B', 3)) + '<v:data v:refs="other keep"/>' + forward(1);
  const editor = await createScoreOwnerEditor(score(xml)), before = editor.snapshot();
  await assert.rejects(editor.apply([capo('0', 3), { type: 'set-staff-tuning', position, strings: [clearFirst] }], 0), /string 1 in part P, measure 1, staff 1/);
  assert.deepEqual(editor.snapshot(), before); assert.equal(editor.canUndo, false);
  await editor.apply([{ type: 'set-staff-tuning', position, strings: [{ string: 2, pitch: null }] }], 0);
  assert.equal(editor.staffTuningAt(position).strings[0]?.pitch?.step, 'C');
});

test('held and string-only notes block while exact end boundaries release their string', async () => {
  for (const duration of [1, 2]) for (const stringOnly of [false, true]) {
    let held = note('held', 'E', 2, 5, { duration });
    if (stringOnly) held = held.replace('<fret>5</fret>', '');
    const editor = await createScoreOwnerEditor(score(tab + strings + held + (duration === 2 ? backup(1) : '') + note('low', 'C', 1, 0)));
    const before = editor.snapshot();
    if (duration === 2) {
      await assert.rejects(editor.apply([{ ...raise, position: at('1') }], 0), /note low in part P, measure 1, staff 1/);
      assert.deepEqual(editor.snapshot(), before);
    } else {
      await editor.apply([{ ...raise, position: at('1') }], 0);
      assert.deepEqual(tabs(editor.documentView().xml).at(-1), ['low', 2, 1]);
    }
  }
});

test('grace notes reserve strings within their own chord, independently of adjacent grace and ordinary tones', async () => {
  const editor = await createScoreOwnerEditor(score(tab + strings + note('a', 'C', 1, 0, { grace: true }) + note('b', 'E', 2, 5, { grace: true, chord: true }) +
    note('c', 'C', 1, 0, { grace: true }) + note('d', 'C', 1, 0)));
  await editor.apply([raise], 0);
  assert.deepEqual(tabs(editor.documentView().xml), [['a', 2, 1], ['b', 3, 0], ['c', 2, 1], ['d', 2, 1]]);
});

test('a real tie can move its earlier segment to a common string while each segment resolves its own fret', async () => {
  const editor = await createScoreOwnerEditor(score(tab + strings + note('attack', 'C', 1, 0, { marks: '<tie type="start"/>' }),
    note('release', 'C', 1, 0, { marks: '<tie type="stop"/>' })));
  await editor.apply([{ ...raise, position: at('0', 1), strings: [...raise.strings, { string: 2, pitch: { step: 'A', octave: 3 } }] }], 0);
  assert.deepEqual(tabs(editor.documentView().xml), [['attack', 2, 1], ['release', 2, 3]]);
  const uncertain = await createScoreOwnerEditor(score(tab + strings + note('orphan', 'E', 1, 4, { marks: '<tie type="stop"/>' })));
  await uncertain.apply([capo('0', 2)], 0);
  assert.deepEqual(tabs(uncertain.documentView().xml), [['orphan', 1, 2]]);
  await assert.rejects(uncertain.apply([raise], 1), /note orphan/);
});

test('valid hammer-on, pull-off and slide spans follow their actual endpoints, preserving playable direction', async () => {
  for (const kind of ['hammer-on', 'pull-off', 'slide']) {
    const marks = (edge: string) => `<${kind} type="${edge}" number="1"/>`;
    const n = (id: string, step: string, fret: number, edge: string) => kind === 'slide' ? note(id, step, 1, fret).replace('<technical>', '' + marks(edge) + '<technical>') : note(id, step, 1, fret, { tech: marks(edge) });
    const editor = await createScoreOwnerEditor(score(tab + strings +
      (kind === 'pull-off' ? n('a', 'E', 4, 'start') + n('b', 'C', 0, 'stop') : kind === 'slide' ? n('a', 'D', 2, 'start') + n('b', 'E', 4, 'stop') : n('a', 'C', 0, 'start') + n('b', 'E', 4, 'stop'))));
    await editor.apply([raise], 0);
    assert.deepEqual(tabs(editor.documentView().xml), kind === 'pull-off' ? [['a', 2, 5], ['b', 2, 1]] : kind === 'slide' ? [['a', 2, 3], ['b', 2, 5]] : [['a', 2, 1], ['b', 2, 5]]);
    if (kind === 'pull-off') {
      await editor.apply([{ ...raise, strings: [{ string: 2, pitch: { step: 'C', octave: 4 } }] }], 1);
      assert.deepEqual(tabs(editor.documentView().xml), [['a', 2, 4], ['b', 2, 0]]);
    }
  }
});

test('unresolved techniques, imported harmonic and bend variants preserve their physical position', async () => {
  for (const tech of ['<hammer-on type="start"/>', '<harmonic><touching-pitch/></harmonic>', '<bend><bend-alter>1</bend-alter><release/></bend>', '<bend><pre-bend/></bend>']) {
    const editor = await createScoreOwnerEditor(score(tab + strings + note('marked', 'C', 1, 0, { tech })));
    await editor.apply([{ ...raise, strings: [{ string: 2, pitch: { step: 'G', octave: 3 } }] }], 0);
    const before = editor.snapshot();
    await assert.rejects(editor.apply([raise], 1), /note marked/);
    assert.deepEqual(editor.snapshot(), before);
  }
});

test('open-string and decimal tunings require exact frets and keep enharmonic source spelling', async () => {
  const editor = await createScoreOwnerEditor(score(tab + strings + note('open', 'C', 1, 0, { tech: '<open-string/>' })));
  await assert.rejects(editor.apply([raise], 0), /note open/);
  await editor.apply([{ ...raise, strings: [...raise.strings, { string: 2, pitch: { step: 'B', octave: 3, alter: 1 } }] }], 0);
  assert.deepEqual(tabs(editor.documentView().xml), [['open', 2, 0]]);
  await editor.apply([{ ...raise, strings: [{ string: 2, pitch: { step: 'C', octave: 4 } }] }], 1);
  assert.deepEqual(editor.staffTuningAt(position).strings[1]!.pitch, { step: 'C', octave: 4, alter: 0 });
  const micro = await createScoreOwnerEditor(score(tab + setup('<staff-lines>1</staff-lines>' + tune(1, 'C', 4).replace('<tuning-octave>', '<tuning-alter>0.1</tuning-alter><tuning-octave>')) +
    note('micro', 'D', 1, 2).replace('<octave>', '<alter>0.1</alter><octave>')));
  await micro.apply([{ ...raise, strings: [{ string: 1, pitch: { step: 'C', alter: -0.9, octave: 4 } }] }], 0);
  assert.deepEqual(tabs(micro.documentView().xml), [['micro', 1, 3]]);
  await assert.rejects(micro.apply([{ ...raise, strings: [{ string: 1, pitch: { step: 'C', octave: 4 } }] }], 1), /note micro/);
});

test('recorded unison ties follow independent Clip identities when a continuation must switch strings', async () => {
  const captured = { pitch: 60, startTime: 0, duration: 2, velocity: 91, releaseVelocity: 42, probability: 1, velocityDeviation: 0, selected: false, muted: false };
  const document = scorePerformanceView((await importClipScore([captured, { ...captured, velocity: 75 }], { title: 'Take', grid: '1/16', sourceEndBeat: 2 })).document);
  const part = document.defaults[0]!.partId, ties = (id: string, string: number, fret: number, edge: string) => note(id, 'C', string, fret, { marks: `<tie type="${edge}"/>` });
  document.xml = score(tab + setup('<staff-lines>3</staff-lines>' + tune(3, 'C', 4) + tune(2, 'B', 3) + tune(1, 'A', 3)) +
    ties('a1', 1, 0, 'start') + ties('a2', 1, 0, 'stop') + backup(2) + ties('b1', 2, 1, 'start') + ties('b2', 2, 1, 'stop')).xml.replaceAll('id="P"', 'id="' + part + '"');
  document.bindings = document.bindings.flatMap((b, i) => [1, 2].map(n => ({ ...b, noteId: (i ? 'b' : 'a') + n })));
  const editor = await createScoreOwnerEditor(document), before = editor.snapshot();
  const result = await editor.apply([{ ...raise, position: { ...at('1'), partId: part } }], 0);
  assert.ok(result.document.version === 2 && before.version === 2);
  assert.deepEqual(result.document.bindings, before.bindings);
  assert.deepEqual(result.document.groups, before.groups);
  assert.deepEqual(tabs(editor.documentView().xml), [['a1', 3, 3], ['a2', 3, 3], ['b1', 2, 1], ['b2', 2, 1]]);
});

test('named layout visibility, artificial gaps and cropped right edges resolve before reading a source', async () => {
  const { owner, sourceId } = fragmentTuningProject(), first = owner.occurrences[0]!;
  Object.assign(first, { sourceStart: '0', sourceEnd: '1', at: '1' });
  owner.occurrences.push({ id: 'second', sourceId });
  const projection = projectNotation(owner), partId = projection.displayId(first.id, 'P')!, second = projection.displayId('second', 'P')!;
  owner.layouts = [{ id: 'extract', name: 'Extract', partIds: [partId] }];
  const editor = await createScoreOwnerEditor(owner);
  assert.throws(() => editor.staffTuningAt({ ...position, partId: second }, { layoutId: 'extract' }), /visible score part/);
  assert.throws(() => editor.staffTuningAt({ ...position, partId }, { layoutId: 'extract' }), /measure within the score occurrence/);
  assert.throws(() => editor.staffTuningAt({ ...at('1', 1), partId }, { layoutId: 'extract' }), /position within the measure/);
  for (const target of [{...position,partId},{...at('1',1),partId}])
    await assert.rejects(editor.apply([{...raise,position:target}],0));
  assert.deepEqual(editor.snapshot(),owner);
  const visible = editor.staffTuningAt({ ...at('0', 1), partId }, { layoutId: 'extract', pitchView: 'concert' });
  assert.equal(visible.pitchView, 'concert');
  assert.deepEqual(visible.source, { sourceId, position });
  assert.throws(() => editor.staffTuningAt(position, { sourceId, layoutId: 'extract' }), /source or a score layout/);
});

test('archived projection generations 0 and 1 reopen, accept project tuning and round-trip through generation 2', async () => {
  for (const generation of [0, 1]) {
    const xml = readFileSync(new URL('./fixtures/alternate-generation-' + generation + '.musicxml', import.meta.url), 'utf8');
    const owner = importPortableScore(importScoreDocument(xml)); assert.ok(owner.version === 3);
    const editor = await createScoreOwnerEditor(owner), sourceId = owner.sources[0]!.id, target = { ...position, staff: 2 };
    assert.equal(editor.staffTuningAt(target, { sourceId }).strings[0]!.pitch?.step, 'E');
    const partId = projectNotation(owner).displayId(owner.occurrences[0]!.id,target.partId)!;
    const shown = editor.staffTuningAt({...target,partId});
    assert.equal(shown.source.sourceId,sourceId);
    await editor.apply([{ ...raise, position: shown.position, strings: [{ string: 1, pitch: { step: 'D', octave: 4 } }] }], 0);
    const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(editor.snapshot())));
    assert.deepEqual(reopened, { ...editor.snapshot(), revision: 0 });
    assert.equal((await createScoreOwnerEditor(reopened)).staffTuningAt(shown.source.position, { sourceId }).strings[0]!.pitch?.step, 'D');
  }
});

test('the edit schema and command parser require exact fields, a safe capo and distinct strings', () => {
  for (const edit of [
    { type: 'set-staff-tuning', position }, { ...raise, strings: [] }, { ...raise, strings: [clearFirst, clearFirst] },
    { ...raise, capo: -1 }, { ...raise, capo: Number.MAX_SAFE_INTEGER + 1 }, { ...raise, capo: 0.2 },
    { ...raise, position: { ...position, voice: '1' } }, { ...raise, strings: [{ string: 0, pitch: null }] },
  ]) assert.throws(() => parseScoreEdits([edit]));
  assert.deepEqual(parseScoreEdits([capo('0', 0), capo('1/2', null)]), [capo('0', 0), capo('1/2', null)]);
});

test('a local batch interprets explicit TAB input after the preceding tuning and retains unrelated source spelling', async () => {
  const editor = await createScoreOwnerEditor(score(tab + strings + note('tone', 'C', 1, 0), forward(1)));
  const loc = at('0', 1);
  await editor.apply([raise, { type: 'set-tab', noteId: 'tone', string: 1, fret: 1 },
    { type: 'set-staff-tuning', position, strings: [{ string: 1, pitch: { step: 'G', alter: -2, octave: 4 } }] }], 0);
  assert.equal(editor.snapshot().revision, 1);
  assert.deepEqual(tabs(editor.documentView().xml), [['tone', 1, 1]]);
  assert.equal(indexScoreView(editor.documentView()).notes.get('tone')!.view.midiPitch, 66);
  assert.deepEqual(editor.staffTuningAt(loc).strings[0], { string: 1, pitch: { step: 'G', alter: -2, octave: 4 }, effectiveOpen: 65, declaredHere: false });
  assert.deepEqual(editor.staffTuningAt(loc).strings[1]!.pitch, { step: 'B', octave: 3 });
});

test('cross-voice blockers with string-only or inconsistent imported positions remain fixed through exchange search', async () => {
  for (const blocker of [
    note('legacy', 'E', 3, 0).replace('<fret>0</fret>', ''),
    note('legacy', 'E', 3, 5),
    note('legacy', 'E', 3, 0, { tech: '<harmonic><artificial/></harmonic>' }),
  ]) {
    const editor = await createScoreOwnerEditor(score(tab + strings + note('attack', 'C', 1, 0) + note('peer', 'E', 2, 5, { chord: true }) +
      backup(1) + blocker.replace('<voice>1', '<voice>2')));
    const before = editor.snapshot();
    await assert.rejects(editor.apply([raise], 0), /note attack in part P/);
    assert.deepEqual(editor.snapshot(), before);
  }
});

test('an independent sounding tie remains a fixed blocker at its continuation onset', async () => {
  const held = note('held', 'E', 2, 5, {marks:'<tie type="start"/>'}) +
    note('tail', 'E', 2, 5, {marks:'<tie type="stop"/>'}) + backup(1);
  const editor = await createScoreOwnerEditor(score(tab + strings + held + note('seed', 'C', 1, 0).replace('<voice>1','<voice>2')));
  const before = editor.snapshot();
  await assert.rejects(editor.apply([{...raise,position:at('1')}], 0), /note seed/);
  assert.deepEqual(editor.snapshot(), before);
});

test('an imported open-string mark at a stopped fret stays fixed when another chord tone needs its string', async () => {
  const chord = note('a', 'C', 1, 0) + note('b', 'E', 2, 5, {chord:true}) +
    note('legacy', 'G', 3, 3, {chord:true,tech:'<open-string/>'});
  const editor = await createScoreOwnerEditor(score(tab + strings + chord));
  await assert.rejects(editor.apply([{...raise, strings:[{string:1,pitch:{step:'G',octave:4}}]}], 0), /note a/);
  assert.equal(editor.canUndo, false);
});

test('clearing the first tuning retains each surviving ordinal bookmark target and its undo history', async () => {
  const mark = (id:string, ordinal:number) => `<bookmark id="${id}" element="staff-tuning" position="${ordinal}"/>`;
  const setup = strings.replace(/<staff-tuning line="(\d)"/gu, '<staff-tuning id="t$1" line="$1"');
  const editor = await createScoreOwnerEditor(score(tab + mark('middle',2) + mark('last',3) + setup + forward(1)));
  const state = () => {
    const doc=indexScoreView(editor.documentView()).measures[0]!.element.ownerDocument!;
    return ['middle','last'].map(id=>{
      const bookmark=doc.getElementById(id)!;
      return [bookmarkTarget(bookmark)?.getAttribute('id'),Number(bookmark.getAttribute('position'))];
    });
  };
  assert.deepEqual(state(),[['t2',2],['t1',3]]);
  await editor.apply([{type:'set-staff-tuning',position,strings:[clearFirst]}],0);
  assert.deepEqual(state(),[['t2',1],['t1',2]]);
  await editor.undo(1);
  assert.deepEqual(state(),[['t2',2],['t1',3]]);
  await editor.redo(2);
  assert.deepEqual(state(),[['t2',1],['t1',2]]);
});

test('clearing a bookmarked tuning field rejects the batch and retains the original bookmark and history', async () => {
  const doc=score(tab+'<bookmark id="anchor" element="tuning-step"/>'+strings+forward(1));
  const editor=await createScoreOwnerEditor(doc);
  await assert.rejects(editor.apply([capo('1',0),{type:'set-staff-tuning',position,strings:[clearFirst]}],0),/string 1 in part P, measure 1, staff 1/);
  assert.deepEqual(editor.snapshot(),doc);
  assert.equal(editor.canUndo,false);
});

test('inserting tuning between notes retains a group of bookmarks on the following pitch and note', async () => {
  const doc=score(tab+strings+note('first','E',2,5)+'<bookmark id="note"/><!--text--><link/><bookmark id="pitch" element="pitch"/>'+note('second','E',2,5));
  const editor=await createScoreOwnerEditor(doc);
  const targets=()=>{
    const xml=indexScoreView(editor.documentView()).measures[0]!.element.ownerDocument!;
    const marked=bookmarkTarget(xml.getElementById('note')!),pitch=bookmarkTarget(xml.getElementById('pitch')!);
    return [marked?.getAttribute('id'), pitch?.parentNode===marked && pitch?.localName,bookmarkTarget(xml.getElementsByTagName('link')[0]!)?.getAttribute('id')];
  };
  assert.deepEqual(targets(),['second','pitch','second']);
  await editor.apply([capo('1',0)],0);
  assert.equal(editor.staffTuningAt(at('1')).capo.declaredHere,true);
  assert.deepEqual(targets(),['second','pitch','second']);
});

test('a tie attack without TAB still owns the already sounding continuation during a string exchange', async () => {
  for(const explicit of [false,true]) {
    const head=note('attack','E',2,5,{marks:'<tie type="start"/>'});
    const held=(explicit?head:head.replace(/<notations>.*<\/notations>/u,''))+note('tail','E',2,5,{marks:'<tie type="stop"/>'})+backup(1);
    const doc=score(tab+strings+held+note('seed','C',1,0).replace('<voice>1','<voice>2'));
    const editor=await createScoreOwnerEditor(doc);
    await assert.rejects(editor.apply([{...raise,position:at('1')}],0),/note seed in part P, measure 1, staff 1/);
    assert.deepEqual(editor.snapshot(),doc);
    assert.equal(editor.canUndo,false);
  }
});

test('mixed tuning SET and CLEAR use the bookmark target recorded before either field changes',async()=>{
  const fields=setup('<staff-lines>2</staff-lines>'+tune(2,'C',4)+
    tune(1,'B',3).replace('<tuning-octave>','<tuning-alter id="original">-1</tuning-alter><tuning-octave>'));
  const doc=score(tab+'<bookmark id="alter" element="tuning-alter"/>'+fields+forward(1));
  const editor=await createScoreOwnerEditor(doc);
  const update={string:1,pitch:{step:'C' as const,alter:1,octave:4}};
  await assert.rejects(editor.apply([{...raise,strings:[update,{string:2,pitch:null}]}],0),/string 2 in part P, measure 1, staff 1/);
  assert.deepEqual(editor.snapshot(),doc);
  await editor.apply([{...raise,strings:[update]}],0);
  const xml=indexScoreView(editor.documentView()).measures[0]!.element.ownerDocument!;
  const bookmark=xml.getElementById('alter')!;
  assert.equal(bookmarkTarget(bookmark),xml.getElementById('original'));
  assert.equal(bookmark.getAttribute('position'),'2');
});

test('a recorded tie whose attack omits TAB also keeps the occupied continuation string',async()=>{
  const document=scorePerformanceView((await importClipScore([{pitch:64,startTime:0,duration:2,velocity:91}],{title:'Take',grid:'1/16',sourceEndBeat:2})).document);
  const partId=document.defaults[0]!.partId, source=document.bindings[0]!.source;
  const attack=note('attack','E',2,5,{marks:'<tie type="start"/>'}).replace(/<notations>.*<\/notations>/u,'');
  document.xml=score(tab+strings+attack+note('tail','E',2,5,{marks:'<tie type="stop"/>'})+backup(1)+
    note('seed','C',1,0).replace('<voice>1','<voice>2')).xml.replaceAll('id="P"','id="'+partId+'"');
  document.bindings=['attack','tail'].map(noteId=>({noteId,source}));
  const editor=await createScoreOwnerEditor(document), original=editor.snapshot();
  await assert.rejects(editor.apply([{...raise,position:{...at('1'),partId}}],0),/note seed/);
  assert.deepEqual(editor.snapshot(),original);
  assert.equal(editor.canUndo,false);
});
