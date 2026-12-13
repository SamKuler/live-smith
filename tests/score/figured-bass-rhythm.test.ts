import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { importScoreDocument, type ScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { decodeScoreClipboard, encodeScoreClipboard } from '../../src/score/clipboard-codec.js';
import { captureScorePassage, type ScoreClipboardFragment } from '../../src/score/clipboard-fragment.js';
import { validatePassageNotation } from '../../src/score/passage-notation.js';
import { bookmarkTarget } from '../../src/score/xml-bookmarks.js';
import { alignScoreBoundary } from '../../src/score/measure-structure.js';
import { child, childElements, childText, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';

const attributes = (units: number) => `<attributes><divisions>${units}</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>`;
const note = (id: string, units: number, chord = false) => `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${chord ? 'E' : 'C'}</step><octave>3</octave></pitch><duration>${units}</duration><voice>1</voice></note>`;
const rest = (id: string, units: number) => `<note id="${id}"><rest/><duration>${units}</duration><voice>1</voice></note>`;
const figure = (id: string, digit: number, units: number) => `<figured-bass id="${id}"><figure><figure-number>${digit}</figure-number></figure><duration>${units}</duration></figured-bass>`;
const score = (...measures: string[]) => importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Bass</part-name></score-part></part-list><part id="P">${measures.map((m,i) => `<measure number="${i+1}">${m}</measure>`).join('')}</part></score-partwise>`);
const position = { partId: 'P', measureIndex: 0, offset: '0', staff: 1, voice: '1' };
const insert = { type: 'insert-event', duration: {value: 'quarter', dots: 0}, position, content: {kind: 'rest'} } as const;

// Read the serialized siblings independently of the annotation index.
function readFigures(document: Pick<ScoreDocument, 'xml'>) {
  const xml = parseMusicXml(document.xml);
  let units = 1;
  return Array.from(xml.getElementsByTagName('measure')).flatMap(measure => {
    const siblings = childElements(measure);
    return siblings.flatMap((node, i) => {
      if (node.localName === 'attributes') units = Number(childText(node, 'divisions') ?? units);
      if (node.localName !== 'figured-bass') return [];
      const head = siblings.slice(i + 1).find(n => n.localName === 'note' && !child(n, 'chord') && !child(n, 'grace'));
      return [{ id: node.getAttribute('id'), note: head?.getAttribute('id'), digit: childText(child(node,'figure')!, 'figure-number'), beats: Number(childText(node,'duration')) / units }];
    });
  });
}

test('inserting into a gap leaves a following figure on the original attack', async () => {
  const initial = score(attributes(1) + '<forward><duration>1</duration></forward>' + figure('six', 6, 1) + note('bass', 3));
  const editor = await createScoreEditor(initial);
  const inserted = await editor.apply([insert], 0);
  assert.deepEqual(readFigures(inserted.document), readFigures(initial));
});

test('moving an attack across measures carries its ordered figures and restores them on undo', async () => {
  const initial = score(attributes(2) + figure('six', 6, 1) + figure('five', 5, 1) + note('bass', 2) + rest('r', 6), attributes(3) + rest('next', 12));
  const editor = await createScoreEditor(initial);
  const moved = await editor.apply([{type:'transform-events', mode:'move', noteIds:['bass'], anchorNoteId:'bass', target:{partId:'P', measureIndex:1, offset:'1'}}], 0);
  assert.deepEqual(readFigures(moved.document), readFigures(initial));
  assert.equal((await editor.undo(1)).xml, initial.xml);
  assert.deepEqual(readFigures(await editor.redo(2)), readFigures(initial));
});

test('deleting a chord leader keeps the figure on its successor, then retires it with the last pitch', async () => {
  const initial = score(attributes(1) + figure('six', 6, 1) + note('low', 2) + note('high', 2, true) + figure('five', 5, 1) + note('next', 2));
  const editor = await createScoreEditor(initial);
  const promoted = await editor.apply([{type:'delete-note', noteId:'low'}], 0);
  const [six, five] = readFigures(initial);
  assert.deepEqual(readFigures(promoted.document), [{...six, note:'high'}, five]);
  const deleted = await editor.apply([{type:'delete-note', noteId:'high'}], 1);
  assert.deepEqual(readFigures(deleted.document), [five]);
});

test('overwriting and removing time retire only the displaced attack’s figures', async () => {
  const initial = score(attributes(1) + figure('six', 6, 1) + note('low', 1) + figure('five', 5, 1) + note('next', 3));
  for (const operation of [{...insert, placement:'overwrite'}, {type:'remove-time', position, scope:'voice', durationBeats:'1'}] as const) {
    const editor = await createScoreEditor(initial);
    const result = await editor.apply([operation], 0);
    assert.deepEqual(readFigures(result.document), readFigures(initial).slice(1));
  }
});

test('local and clipboard copies preserve exact figure durations and assign independent identities', async () => {
  const initial = score(attributes(3) + figure('six', 6, 1) + figure('five', 5, 2) + note('bass', 3) + rest('r', 9), attributes(2) + rest('next', 8));
  const editor = await createScoreEditor(initial);
  const target = {...position, measureIndex:1};
  const clipboard = editor.prepareClipboard(['bass'], 'bass', 0);
  const local = await editor.apply([{type:'transform-events', mode:'copy', noteIds:['bass'], anchorNoteId:'bass', target:{partId:'P', measureIndex:1, offset:'0'}}], 0);
  const pasted = await editor.pasteClipboard(clipboard.text, {...target, offset:'1'}, undefined, 1);
  const figures = readFigures(pasted.document);
  const owners = ['bass',local.selection[0],pasted.selection[0]];
  assert.deepEqual(figures.map(f => [f.note, f.digit, f.beats]), owners.flatMap(id => [[id, '6', 1/3], [id, '5', 2/3]]));
  assert.equal(new Set(figures.map(f => f.id)).size, 6);
});

test('splits place a later figure on the continuation at its original onset', async () => {
  const initial = score(attributes(1) + figure('six', 6, 2) + figure('five', 5, 2) + note('bass', 4));
  const editor = await createScoreEditor(initial);
  const split = await editor.apply([{type:'split-event', noteId:'bass', offset:'2'}], 0);
  const [six, five] = readFigures(initial);
  assert.deepEqual(readFigures(split.document), [six,{...five, note:split.selection[1]}]);
  const xml = parseMusicXml(initial.xml);
  alignScoreBoundary(() => 'continuation', xml, new Fraction(2));
  assert.deepEqual(readFigures({xml: serializeMusicXml(xml)}), [six,{...five, note:'continuation'}]);
});

test('rhythmic scaling retimes explicit columns and protects them against truncation', async () => {
  const initial = score(attributes(3) + figure('six', 6, 1) + figure('five', 5, 2) + note('bass', 3) + rest('r', 9));
  const editor = await createScoreEditor(initial);
  const changed = await editor.apply([{type:'scale-rhythm', factor:'half', noteIds:['bass']}], 0);
  assert.deepEqual(readFigures(changed.document), readFigures(initial).map(f => ({ ...f, beats: f.beats / 2 })));
  const restored = await editor.apply([{type:'scale-rhythm', factor:'double', noteIds:['bass']}], 1);
  assert.deepEqual(readFigures(restored.document), readFigures(initial));
  await assert.rejects(editor.apply([{type:'set-duration', noteIds:['bass'], duration:{value:'eighth',dots:0}}],2));
  assert.deepEqual(editor.snapshot(), restored.document);
});

test('passage preview carries only figures on selected notes in their original beat units', () => {
  const initial = score(attributes(3) + figure('six', 6, 1) + '<attributes><divisions>2</divisions></attributes>' + note('bass', 2) + figure('five', 5, 2) + note('next', 6));
  const xml = captureScorePassage(initial, ['bass'], 'bass').notation()!;
  assert.ok(validatePassageNotation(xml));
  const shown = readFigures({xml});
  assert.deepEqual(shown.map(f => [f.digit, f.beats]), [['6', 1/3]]);
});

test('bookmarks follow a moved column and prevent removal of their target', async () => {
  const initial = score(attributes(1) + '<bookmark id="address" element="figure-number"/>' + figure('six', 6, 1) + note('bass', 1) + rest('r', 3), rest('next', 4));
  const editor = await createScoreEditor(initial);
  const moved = await editor.apply([{type:'transform-events', mode:'move', noteIds:['bass'], anchorNoteId:'bass', target:{partId:'P', measureIndex:1, offset:'1'}}], 0);
  const xml = parseMusicXml(moved.document.xml);
  assert.equal(bookmarkTarget(xml.getElementById('address')!)?.textContent, '6');
  await assert.rejects(editor.apply([{type:'delete-note', noteId:'bass'}], 1));
  assert.deepEqual(editor.snapshot(), moved.document);
});

test('inserting and removing time maps the boundaries of every column on a surviving attack', async () => {
  const initial = score(attributes(1) + figure('six', 6, 2) + figure('five', 5, 2) + note('bass', 4));
  const where = {...position, offset:'1'};
  const editor = await createScoreEditor(initial);
  const shorter = await editor.apply([{type:'remove-time', position:where, scope:'voice', durationBeats:'2'}], 0);
  assert.deepEqual(readFigures(shorter.document).map(f => [f.id, f.beats]), [['six', 1], ['five', 1]]);
  await editor.undo(1);
  const longer = await editor.apply([{type:'insert-time', position:where, scope:'voice', durationBeats:'1'}], 2);
  assert.deepEqual(readFigures(longer.document).map(f => [f.digit, f.beats]), [['6', 3], ['5', 1], [undefined, 1]]);
  const xml = parseMusicXml(longer.document.xml);
  assert.equal(Array.from(xml.getElementsByTagName('figured-bass')).at(-1)!.getAttribute('print-object'), 'no');
});

test('promotion keeps a later attack’s interleaved figures out of the chord', async () => {
  const initial = score(attributes(1) + figure('six', 6, 1) + note('low', 2) + figure('five', 5, 1) + note('high', 2, true) + note('next', 2));
  const editor = await createScoreEditor(initial);
  const result = await editor.apply([{type:'delete-note', noteId:'low'}], 0);
  assert.deepEqual(readFigures(result.document).map(f => [f.id,f.note]), [['six','high'],['five','next']]);
});

test('malformed or out-of-range column durations cannot enter through the clipboard', async () => {
  const initial = score(attributes(1) + figure('six', 6, 1) + note('bass', 1) + rest('r', 3));
  const editor = await createScoreEditor(initial);
  const fragment = decodeScoreClipboard(editor.prepareClipboard(['bass'], 'bass', 0).text).value as ScoreClipboardFragment;
  const column = fragment.events[0]!.segments[0]!.figuredBass![0]!;
  for (const value of ['bad', '-1', '2']) {
    column.xml = figure('forged', 6, 1).replace('<duration>1', '<duration>' + value);
    await assert.rejects(editor.pasteClipboard(encodeScoreClipboard(fragment).text, {...position, offset:'1'}, undefined, 0));
    assert.deepEqual(editor.snapshot(), initial);
  }
});

test('changing chord leadership preserves the figured span or rejects an undersized successor', async () => {
  const initial = score(attributes(1) + figure('six', 6, 2) + note('low', 2) + note('high', 1, true) + rest('r', 2));
  const editor = await createScoreEditor(initial);
  await assert.rejects(editor.apply([{type:'delete-note', noteId:'low'}], 0));
  assert.deepEqual(editor.snapshot(), initial);
  const longer = await editor.apply([{type:'set-duration', noteIds:['high'], duration:{value:'half', dots:1}}], 0);
  assert.deepEqual(readFigures(longer.document), [{id:'six', note:'high', digit:'6', beats:2}]);
});

test('a column may span a written tie while later columns attach to their matching continuations', async () => {
  const initial = score(attributes(1) + figure('six', 6, 2) + figure('five', 5, 2) + note('bass', 4));
  const editor = await createScoreEditor(initial);
  const result = await editor.apply([{type:'split-event', noteId:'bass', offset:'1'}], 0);
  const [six, five] = readFigures(initial);
  assert.deepEqual(readFigures(result.document), [six, {...five, note:result.selection[2]}]);
});

test('a measure cut can place a delayed column on a new piece of a native tied continuation', () => {
  const sounding = note('head', 2).replace('<voice>', '<tie type="start"/><voice>') + note('tail', 2).replace('<voice>', '<tie type="stop"/><voice>');
  for (const onset of [2, 3]) {
    const source = score(attributes(1) + figure('six', 6, onset) + figure('five', 5, 4 - onset) + sounding);
    const xml = parseMusicXml(source.xml);
    alignScoreBoundary(() => 'new-tail', xml, new Fraction(onset));
    assert.deepEqual(readFigures({xml: serializeMusicXml(xml)}).map(f => [f.note, f.beats]),
      [['head',onset], [onset === 2 ? 'tail' : 'new-tail',4 - onset]]);
  }
});

test('removing time only from a tied continuation retimes a column anchored to its predecessor', async () => {
  const sounding = note('head', 2).replace('<voice>', '<tie type="start"/><voice>') + note('tail', 2).replace('<voice>', '<tie type="stop"/><voice>');
  const editor = await createScoreEditor(score(attributes(1) + figure('six', 6, 4) + sounding));
  const result = await editor.apply([{type:'remove-time', position:{...position,offset:'3'}, scope:'voice',durationBeats:'1'}], 0);
  assert.deepEqual(readFigures(result.document).map(f => [f.note, f.beats]), [['head',3]]);
});

test('copying a tied group onto a barline keeps each column on its matching destination attack', async () => {
  const sounding = note('head', 2).replace('<voice>', '<tie type="start"/><voice>') + note('tail', 2).replace('<voice>', '<tie type="stop"/><voice>');
  const initial = score(attributes(1) + figure('six', 6, 2) + figure('five', 5, 2) + sounding, rest('r2',4), rest('r3',4));
  const editor = await createScoreEditor(initial);
  const result = await editor.apply([{type:'transform-events', mode:'copy', noteIds:['head'], anchorNoteId:'head', target:{partId:'P',measureIndex:1,offset:'2'}}],0);
  assert.deepEqual(readFigures(result.document).slice(2).map(f => [f.note, f.beats]),result.selection.map(id => [id,2]));
});

test('an imported trailing column stays unassigned when later edits append notes', async () => {
  const initial = score(attributes(1) + note('bass', 4) + figure('orphan', 6, 1));
  const editor = await createScoreEditor(initial);
  const result = await editor.apply([{...insert,position:{...position,voice:'2'}}],0);
  assert.deepEqual(readFigures(result.document), readFigures(initial));
});

const tiedIntoChord = note('head', 2).replace('<voice>', '<tie type="start"/><voice>') +
  note('upper', 2).replace('<step>C', '<step>G') +
  note('tail', 2, true).replace('<step>E', '<step>C').replace('<voice>', '<tie type="stop"/><voice>');

test('cutting a note tied into a chord places the next column before the chord leader', () => {
  for (const onset of [2, 3]) {
    const source = score(attributes(1) + figure('six', 6, onset) + figure('four', 4, 4 - onset) + tiedIntoChord);
    const xml = parseMusicXml(source.xml);
    let sequence = 0;
    alignScoreBoundary(() => 'continued-' + ++sequence, xml, new Fraction(onset));
    const bar = childElements(child(xml.documentElement!, 'part')!, 'measure')[1]!;
    const [leader, member] = childElements(bar, 'note');
    const change = readFigures({xml: serializeMusicXml(xml)}).find(f => f.digit === '4')!;
    assert.equal(change.note, leader!.getAttribute('id'));
    assert.equal(childText(child(leader!, 'pitch')!, 'step'), 'G');
    assert.ok(child(member!, 'chord'));
  }
});

test('copying a tie into a chord follows the selected destination heads', async () => {
  const initial = score(attributes(1) + figure('six', 6, 2) + figure('four', 4, 2) + tiedIntoChord, rest('r2', 4), rest('r3', 4));
  for (const noteIds of [['head', 'upper'], ['head']]) {
    const editor = await createScoreEditor(initial);
    const result = await editor.apply([{type:'transform-events', mode:'copy', noteIds, anchorNoteId:'head', target:{partId:'P',measureIndex:1,offset:'2'}}], 0);
    const xml = parseMusicXml(result.document.xml);
    const bar = childElements(child(xml.documentElement!, 'part')!, 'measure')[2]!;
    const [leader] = childElements(bar, 'note');
    const change = readFigures(result.document).filter(f => f.digit === '4').at(-1)!;
    assert.equal(change.note, leader!.getAttribute('id'));
    assert.equal(childText(child(leader!, 'pitch')!, 'step'), noteIds.includes('upper') ? 'G' : 'C');
  }
});

test('a copied four-beat extension continues for three beats after a barline without reprinting numbers', async () => {
  const mark = figure('six', 6, 4).replace('</figure>', '<extend/></figure>');
  const initial = score(attributes(1) + mark + note('bass',4),rest('empty',4),rest('target',4));
  const editor = await createScoreEditor(initial);
  const copy = await editor.apply([{type:'transform-events', mode:'copy', noteIds:['bass'],anchorNoteId:'bass',
    target:{partId:'P',measureIndex:1,offset:'3'}}],0);
  const columns = readFigures(copy.document);
  assert.deepEqual(columns.map(c=>[c.digit,c.beats]), [['6',4],['6',1],[undefined,3]]);
  const last = parseMusicXml(copy.document.xml).getElementById(columns[2]!.id!)!;
  assert.ok(child(child(last, 'figure')!, 'extend'));
  assert.notEqual(last.getAttribute('print-object'), 'no');
  assert.equal((await editor.undo(1)).xml, initial.xml);
});

test('a partial copy keeps its local stroke without stealing the original endpoint', async () => {
  const first = '<figured-bass id="from"><figure><figure-number>6</figure-number><extend type="start"/></figure></figured-bass>';
  const last = '<figured-bass id="to"><figure><extend type="stop"/></figure></figured-bass>';
  const initial = score(attributes(2) + first + note('bass', 2) + rest('gap', 2) + last + note('end', 2) + rest('after', 2));
  const editor = await createScoreEditor(initial);
  const copy = (offset: string) => editor.apply([{ type: 'transform-events', mode: 'copy', noteIds: ['bass'], anchorNoteId: 'bass',
    target: { partId: 'P', measureIndex: 0, offset } }], 0);
  await assert.rejects(copy('1'), {code:'invalid-edit'});
  assert.deepEqual(editor.snapshot(), initial);
  const result = await copy('3');
  const lines = Array.from(parseMusicXml(result.document.xml).getElementsByTagName('extend'));
  assert.deepEqual(lines.map(line => line.getAttribute('type')), ['start','stop',null]);
});

test('copying a complete extension across a new barline preserves the two endpoints and the interior stroke', async () => {
  const edge = (id: string, type: string) => figure(id, 6, 2).replace('</figure>', '<extend type="' + type + '"/></figure>');
  const initial = score(attributes(1) + edge('from','start') + note('bass',2) + edge('to','stop') + note('end',2),
    rest('empty',4),rest('target',4));
  const editor = await createScoreEditor(initial);
  const copy = await editor.apply([{type:'transform-events',mode:'copy',noteIds:['bass','end'],anchorNoteId:'bass',
    target:{partId:'P',measureIndex:1,offset:'3'}}],0);
  const grid = Array.from(parseMusicXml(copy.document.xml).getElementsByTagName('figured-bass'));
  assert.deepEqual(grid.map(c => [child(child(c,'figure')!,'extend')?.getAttribute('type'), childText(c,'duration')]),
    [['start','2'],['stop','2'],['start','1'],['continue','1'],['stop','2']]);
});
