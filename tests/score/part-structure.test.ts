import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';
import { XMLSerializer } from '@xmldom/xmldom';
import { parseScoreEdits } from '../../src/score/commands.js';

const declaration = (id: string, extra = '') => `<score-part id="${id}"><part-name>${id}</part-name>${extra}</score-part>`;
const body = (id: string) => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="n${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure></part>`;
const make = (list: string, ids = ['A', 'B', 'C']) => importScoreDocument(`<score-partwise xmlns:x="urn:test"><part-list>${list}</part-list>${ids.map(body).join('')}</score-partwise>`);
const start = (n: number) => `<part-group type="start" number="${n}"><group-name>G${n}</group-name></part-group>`;
const stop = (n: number) => `<part-group type="stop" number="${n}"/>`;

test('part text edits preserve payload, expose overrides and restore formatted content on undo', async () => {
  const source = make(declaration('A', '<part-name-display><display-text>Formatted</display-text></part-name-display><part-abbreviation-display><display-text>Short</display-text></part-abbreviation-display><score-instrument id="I"><instrument-name>Sound</instrument-name></score-instrument>') + declaration('B') + declaration('C'));
  const xml = parseMusicXml(source.xml), name = child(childElements(child(xml.documentElement!, 'part-list')!, 'score-part')[0]!, 'part-name')!;
  name.setAttribute('font-style', 'italic'); name.appendChild(xml.createComment('keep')); name.appendChild(xml.createProcessingInstruction('keep', 'value')); const foreign = xml.createElementNS('urn:test', 'x:payload'); foreign.textContent = 'foreign'; name.appendChild(foreign);
  const editor = await createScoreEditor(importScoreDocument(new XMLSerializer().serializeToString(xml)));
  const initial = editor.snapshot();
  await assert.rejects(async () => await editor.apply([{ type: 'set-part-name', partId: 'A', name: 'New' }], 0));
  const unchanged = await editor.apply([{ type: 'set-part-name', partId: 'A', name: 'A' }], 0); assert.equal(unchanged.document.revision, 0); assert.equal(unchanged.selection, undefined);
  const result = await editor.apply([{ type: 'set-part-name', partId: 'A', name: 'New', resetDisplay: true }, { type: 'set-part-abbreviation', partId: 'A', abbreviation: '', resetDisplay: true }], 0);
  const part = inspectScoreDocument(result.document).parts[0]!;
  assert.deepEqual([part.name, part.abbreviation, part.nameDisplay, part.abbreviationDisplay], ['New', '', false, false]);
  const out = parseMusicXml(result.document.xml), decl = childElements(child(out.documentElement!, 'part-list')!, 'score-part')[0]!, renamed = child(decl, 'part-name')!;
  assert.equal(renamed.getAttribute('font-style'), 'italic'); assert.deepEqual(Array.from(renamed.childNodes).map(n => n.nodeType), [3, 8, 7, 1]);
  assert.equal(renamed.getElementsByTagNameNS('urn:test', 'payload')[0]!.textContent, 'foreign');
  assert.deepEqual(childElements(decl).map(n => n.localName), ['part-name', 'part-abbreviation', 'score-instrument']);
  assert.equal((await editor.undo(1)).xml, initial.xml); assert.equal((await editor.redo(2)).xml, result.document.xml);
  const removed = await editor.apply([{ type: 'set-part-abbreviation', partId: 'A', abbreviation: null }], 3); assert.equal(inspectScoreDocument(removed.document).parts[0]!.abbreviation, null);
});

test('reorder preserves overlapping and reused group identities and rejects split members atomically', async () => {
  const source = make(start(1) + declaration('A') + start(2) + declaration('B') + stop(1) + declaration('C') + stop(2) + start(1) + declaration('D') + stop(1), ['A', 'B', 'C', 'D']);
  const editor = await createScoreEditor(source);
  await assert.rejects(async () => await editor.apply([{ type: 'reorder-parts', partIds: ['A', 'C', 'B', 'D'] }], 0));
  assert.deepEqual(editor.snapshot(), source);
  const result = await editor.apply([{ type: 'reorder-parts', partIds: ['C', 'B', 'A', 'D'] }], 0);
  assert.deepEqual(inspectScoreDocument(result.document).parts.map(p => p.id), ['C', 'B', 'A', 'D']);
  const xml = parseMusicXml(result.document.xml), list = child(xml.documentElement!, 'part-list')!;
  const nodes = childElements(list).map(n => n.localName === 'score-part' ? n.getAttribute('id') : `${n.getAttribute('type')}${n.getAttribute('number')}`);
  assert.deepEqual(nodes, ['start2', 'C', 'start1', 'B', 'stop2', 'A', 'stop1', 'start1', 'D', 'stop1']);
  assert.equal((await editor.undo(1)).xml, source.xml);
});

test('same order tolerates untouched boundaries; changed order validates boundaries and exact identity', async () => {
  const source = make(start(1) + declaration('A') + '<x:boundary/>' + declaration('B') + declaration('C'));
  const editor = await createScoreEditor(source);
  assert.equal((await editor.apply([{ type: 'reorder-parts', partIds: ['A', 'B', 'C'] }], 0)).document.xml, source.xml);
  await assert.rejects(async () => await editor.apply([{ type: 'reorder-parts', partIds: ['B', 'A', 'C'] }], 0));
  await assert.rejects(async () => await editor.apply([{ type: 'reorder-parts', partIds: ['A', 'A', 'C'] }], 0));
  assert.throws(() => make(declaration('A') + declaration('B'), ['A', 'A']));
  assert.throws(() => parseScoreEdits([{ type: 'set-part-name', partId: 'A', name: 'x', resetDisplay: false }]));
  assert.throws(() => parseScoreEdits([{ type: 'set-part-name', partId: 'A', name: 'x', extra: true }]));
});

test('mixed commands preserve music feedback, rollback, and revision checks', async () => {
  const initial = make(declaration('A') + declaration('B') + declaration('C')), editor = await createScoreEditor(initial);
  const edits = [{ type: 'set-pitch' as const, noteId: 'nA', pitch: { step: 'D' as const, octave: 4 } }, { type: 'set-part-name' as const, partId: 'A', name: 'Lead' }];
  await assert.rejects(async () => await editor.apply([...edits, { type: 'reorder-parts', partIds: ['A'] }], 0)); assert.deepEqual(editor.snapshot(), initial);
  const changed = await editor.apply(edits, 0); assert.deepEqual(changed.selection, ['nA']); assert.equal(changed.document.revision, 1);
  await assert.rejects(async () => await editor.apply(edits, 0)); assert.equal((await editor.undo(1)).xml, initial.xml);
});

test('display reset with equal text is an edit and local print display remains intact', async () => {
  const list = declaration('A', '<part-name-display><display-text>Fancy</display-text></part-name-display>') + declaration('B') + declaration('C');
  const raw = make(list), document = parseMusicXml(raw.xml), measure = child(childElements(document.documentElement!, 'part')[0]!, 'measure')!;
  const print = document.createElement('print'), local = document.createElement('part-name-display');
  local.appendChild(document.createElement('display-text')).textContent = 'Local'; print.appendChild(local); measure.insertBefore(print, measure.firstChild);
  const editor = await createScoreEditor(importScoreDocument(new XMLSerializer().serializeToString(document))), initial = editor.snapshot();
  const result = await editor.apply([{ type: 'set-part-name', partId: 'A', name: 'A', resetDisplay: true }], 0);
  assert.equal(result.document.revision, 1); assert.equal(inspectScoreDocument(result.document).parts[0]!.nameDisplay, false);
  const output = parseMusicXml(result.document.xml); assert.equal(output.getElementsByTagName('print')[0]!.textContent, 'Local');
  assert.equal((await editor.undo(1)).xml, initial.xml);
});

test('reorder fixes mismatched declaration order and validates groups even when body order already matches', async () => {
  const source = make(declaration('B') + declaration('A') + declaration('C'));
  const editor = await createScoreEditor(source), result = await editor.apply([{ type: 'reorder-parts', partIds: ['A', 'B', 'C'] }], 0);
  assert.equal(result.document.revision, 1);
  const list = child(parseMusicXml(result.document.xml).documentElement!, 'part-list')!;
  assert.deepEqual(childElements(list, 'score-part').map(part => part.getAttribute('id')), ['A', 'B', 'C']);
  const invalid = make(start(1) + declaration('B') + declaration('A') + declaration('C'));
  await assert.rejects(async () => await (await createScoreEditor(invalid)).apply([{ type: 'reorder-parts', partIds: ['A', 'B', 'C'] }], 0));
});


test('reorder matches MusicXML group token identities with XML whitespace collapse', async () => {
  const marker = (type: 'start' | 'stop', number: string | null, label: string) =>
    `<part-group type="${type}"${number === null ? '' : ` number="${number}"`}><group-name>${label}</group-name></part-group>`;
  const list = marker('start', '1', 'one-start') + marker('start', '01', 'leading-start') + declaration('A') + declaration('B') +
    marker('stop', '1', 'one-stop') + marker('stop', '01', 'leading-stop') +
    marker('start', null, 'default-start') + declaration('C') + marker('stop', ' 1 ', 'default-stop') +
    marker('start', '0', 'zero-start') + declaration('D') + marker('stop', '0', 'zero-stop') +
    marker('start', ' woodwinds&#x9;winds ', 'text-start') + declaration('E') + marker('stop', 'woodwinds winds', 'text-stop') +
    marker('start', '', 'empty-start') + marker('start', '&#xA0;', 'nbsp-start') + declaration('F') +
    marker('stop', '', 'empty-stop') + marker('stop', '&#xA0;', 'nbsp-stop');
  const source = make(list, ['A', 'B', 'C', 'D', 'E', 'F']);
  const readMarkers = (xml: string) => {
    const list = child(parseMusicXml(xml).documentElement!, 'part-list')!;
    return childElements(list, 'part-group').map(node => [child(node, 'group-name')!.textContent, node.getAttribute('number')] as const);
  };
  const before = new Map(readMarkers(source.xml));
  const result = await (await createScoreEditor(source)).apply([{ type: 'reorder-parts', partIds: ['F', 'E', 'D', 'C', 'B', 'A'] }], 0);
  assert.deepEqual(inspectScoreDocument(result.document).parts.map(part => part.id), ['F', 'E', 'D', 'C', 'B', 'A']);
  assert.deepEqual(new Map(readMarkers(result.document.xml)), before);
});

const newPart = (partId: string) => ({type: 'add-part', partId, name: 'New part', presetId: 'treble-staff', referenceStaff: 1, referencePartId: 'B'} as const);
const deleteA = {type: 'delete-part', partId: 'A'} as const;

test('explicit part creation preserves batch-start, undo and redo identities until those branches are discarded', async () => {
  const original = make(declaration('A') + declaration('B'), ['A', 'B']);
  const editor = await createScoreOwnerEditor(original);
  await assert.rejects(editor.apply([deleteA, newPart('A')], 0), /part ID/i);
  assert.deepEqual(editor.snapshot(), original);
  assert.deepEqual([editor.canUndo, editor.canRedo], [false, false]);
  await editor.apply([deleteA], 0);
  const deleted = editor.snapshot();
  await assert.rejects(editor.apply([newPart('A')], 1), /part ID/i);
  assert.deepEqual(editor.snapshot(), deleted);
  await editor.apply([newPart('fresh')], 1);
  await editor.undo(2);
  await assert.rejects(editor.apply([newPart('fresh')], 3), /part ID/i);
  assert.deepEqual(editor.snapshot(), {...deleted, revision: 3});
  assert.deepEqual([editor.canUndo, editor.canRedo], [true, true]);
  await editor.redo(3);
  await editor.undo(4);
  assert.deepEqual(await editor.undo(5), {...original, revision: 6});
  await editor.apply([newPart('other')], 6);
  assert.equal(editor.canRedo, false);
  await editor.apply([newPart('fresh')], 7);
});

test('leaf history follows the first project source while identically named parts in another source remain independent', async () => {
  const original = make(declaration('A') + declaration('B'), ['A', 'B']);
  const editor = await createScoreOwnerEditor(original);
  await editor.apply([deleteA], 0);
  await editor.append(make(declaration('B'), ['B']), 1, async () => {});
  const [first, second] = editor.projectSources!;
  await assert.rejects(editor.apply([newPart('A')], 2, {sourceId: first!.id}), /part ID/i);
  await editor.apply([newPart('A')], 2, {sourceId: second!.id});
  assert.deepEqual(inspectScoreDocument(editor.documentView(first!.id)).parts.map(p => p.id), ['B']);
  assert.deepEqual(inspectScoreDocument(editor.documentView(second!.id)).parts.map(p => p.id), ['B', 'A']);
});
