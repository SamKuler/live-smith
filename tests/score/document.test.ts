import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { createScoreDocument, importScoreDocument, inspectScoreDocument, exportScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { child, childElements, childText } from '../../src/score/xml.js';
import { decodedProgramNotes, enterPresetNote } from './support/preset-notes.js';
import { annotatedScore } from './support/musicxml.js';

const xml = (text: string) => new DOMParser().parseFromString(text, 'application/xml');
const element = (text: string, id: string) => xml(text).getElementById(id)!;
const authorNamespace = 'urn:engraver';
const xlinkNamespace = 'http://www.w3.org/1999/xlink';

test('MusicXML import reserves normalized author XML addresses for every generated identity', () => {
  const generated = [
    ['note', 'ls-note-1'],
    ['words', 'ls-annotation-2'],
    ['fermata', 'ls-symbol-1'],
    ['clef', 'ls-declaration-1'],
    ['tuplet', 'ls-tuplet-1'],
  ] as const;
  const source = `<score-partwise xmlns:x="${authorNamespace}" xmlns:l="${xlinkNamespace}">
    <part-list><score-part id="P"><part-name>P</part-name></score-part></part-list>
    <part id="P"><measure number="1">
      <attributes><divisions>3</divisions><clef><sign>G</sign><line>2</line></clef></attributes>
      <direction><direction-type><words>Solo</words></direction-type></direction>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><type>quarter</type>
        <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>
        <notations><fermata>normal</fermata><tuplet type="start"/></notations></note>
      <note id="kept-note" xml:id="  kept-note  "><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><type>quarter</type>
        <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>
      <note id="  last-note  "><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><type>quarter</type>
        <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>
        <notations><tuplet type="stop"/></notations></note>
      ${generated.map(([, id]) => `<x:anchor xml:id="  ${id}\t "/><x:link l:href="#${id}"/>`).join('')}
    </measure></part></score-partwise>`;
  const initial = importScoreDocument(source);
  const reopened = importScoreDocument(exportScoreDocument(initial));
  assert.equal(reopened.xml, initial.xml);
  const dom = xml(reopened.xml);
  const nodes = Array.from(dom.getElementsByTagName('*'));
  for (const [tag, id] of generated) {
    const link = Array.from(dom.getElementsByTagNameNS(authorNamespace, 'link'))
      .find(node => node.getAttributeNS(xlinkNamespace, 'href') === '#' + id);
    assert.ok(link);
    const named = nodes.filter(node => node.getAttribute('id') === id || node.getAttribute('xml:id') === id);
    assert.deepEqual(named.map(node => node.tagName), ['x:anchor'], id);
    const assigned = dom.getElementsByTagName(tag)[0]!.getAttribute('id');
    assert.ok(assigned && assigned !== id, tag);
  }
  assert.deepEqual(inspectScoreDocument(reopened).notes.slice(1).map(note => note.id), ['kept-note', '  last-note  ']);
  assert.equal(dom.getElementById('kept-note')!.getAttribute('xml:id'), 'kept-note');
});

test('adding a part preserves external author declaration references through reopen and undo', async () => {
  const address = 'ls-declaration-1';
  const initial = importScoreDocument(`<score-partwise xmlns:x="${authorNamespace}" xmlns:l="${xlinkNamespace}">
    <part-list><score-part id="P"><part-name>P</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions>
      <key id="original-key"><fifths>0</fifths><x:link l:href="#%6Cs-declaration-1"/>
        <x:embedded xml:id="  embedded-site  "/><x:position endid="embedded-site"/></key>
    </attributes><x:anchor xml:id="${address}"/><forward><duration>4</duration></forward></measure></part>
    </score-partwise>`);
  const edit = { type: 'add-part', partId: 'Q', presetId: 'violin', referencePartId: 'P', referenceStaff: 1 } as const;
  const editor = await createScoreEditor(initial);
  const added = (await editor.apply([edit], 0)).document;
  const reopened = importScoreDocument(exportScoreDocument(added));
  const dom = xml(reopened.xml);
  const links = Array.from(dom.getElementsByTagNameNS(authorNamespace, 'link'));
  const originalPart = childElements(dom.documentElement!, 'part').find(part => part.getAttribute('id') === 'P');
  assert.ok(originalPart);
  assert.equal(links.length, 2);
  for (const link of links) {
    const id = decodeURIComponent(link.getAttributeNS(xlinkNamespace, 'href')!.slice(1));
    const targets = Array.from(dom.getElementsByTagName('*'))
      .filter(node => node.getAttribute('id') === id || node.getAttribute('xml:id') === id);
    assert.deepEqual(targets.map(node => node.tagName), ['x:anchor']);
    assert.ok(originalPart.contains(targets[0]!));
  }
  const embeddedAddresses = new Set<string>();
  for (const part of childElements(dom.documentElement!, 'part')) {
    const position = part.getElementsByTagNameNS(authorNamespace, 'position')[0];
    if (!position) continue;
    const id = position.getAttribute('endid')!;
    const targets = Array.from(dom.getElementsByTagNameNS(authorNamespace, 'embedded'))
      .filter(node => node.getAttribute('xml:id') === id);
    assert.equal(targets.length, 1);
    assert.ok(part.contains(targets[0]!));
    embeddedAddresses.add(id);
  }
  assert.equal(embeddedAddresses.size, 2);
  assert.equal((await editor.undo(1)).xml, initial.xml);
});

test('MusicXML import retains complete annotations, tuning, foreign metadata and decoded text', () => {
  const document = importScoreDocument(annotatedScore);
  const view = inspectScoreDocument(document);
  assert.equal(view.title, 'Theme & variation 🎵');
  assert.equal(view.parts[0]!.name, 'Guitar');
  assert.equal(view.notes.find(note => note.id === 'melody')!.pitch!.step, 'E');
  assert.deepEqual(view.notes.find(note => note.id === 'melody')!.tab, { string: 2, fret: 5 });
  const result = exportScoreDocument(document);
  assert.equal(xml(result).getElementsByTagName('words')[0]!.textContent, 'let ring');
  assert.equal(xml(result).getElementsByTagName('staff-tuning').length, 6);
  assert.equal(xml(result).getElementsByTagNameNS('urn:score-fixture', 'keep')[0]!.textContent, 'unchanged');
  assert.equal(xml(result).getElementsByTagName('miscellaneous-field')[0]!.textContent, 'original');
  assert.equal(xml(result).getElementsByTagName('lyric')[0]!.textContent, 'singleété');
  assert.deepEqual(inspectScoreDocument(importScoreDocument(result)).notes, view.notes);
});

test('score indexing follows chord, backup, forward and inherited meter using exact rational beats', () => {
  const view = inspectScoreDocument(importScoreDocument(annotatedScore));
  assert.deepEqual(view.notes.map(note => [note.id, note.at, note.duration, note.voice]), [
    ['melody', '0', '1/3', '1'], ['chord', '0', '1/3', '1'], ['next', '1/3', '1/3', '1'], ['bass', '0', '4', '2'], ['rest', '4', '4', '1'],
  ]);
  assert.deepEqual(view.parts[0]!.measures.map(measure => [measure.at, measure.duration]), [['0', '4'], ['4', '4']]);
});

test('new scores create editable measures and preserve stable note identities after reimport', () => {
  const score = createScoreDocument({ title: 'Untitled', parts: [{ id: 'piano', name: 'Piano', presetId: 'treble-staff' }, { id: 'bass', name: 'Bass', presetId: 'bass-staff' }], measures: 3, meter: { beats: 6, beatType: 8 } });
  const view = inspectScoreDocument(score);
  assert.equal(view.parts.length, 2);
  assert.equal(view.notes.length, 6);
  assert.ok(view.notes.every(note => note.kind === 'rest' && note.duration === '3'));
  assert.equal(new Set(view.notes.map(note => note.id)).size, 6);
  assert.deepEqual(inspectScoreDocument(importScoreDocument(exportScoreDocument(score))).notes.map(note => note.id), view.notes.map(note => note.id));
});

test('canonical serialization and unchanged edits keep the document and revision stable', async () => {
  const initial = importScoreDocument(annotatedScore.replace('<pitch><step>E</step><octave>4</octave></pitch>', '<pitch>\n  <step>E</step>\n  <octave>4</octave>\n</pitch>'));
  assert.equal(importScoreDocument(exportScoreDocument(initial)).xml, initial.xml);
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'E', octave: 4 } }, { type: 'set-articulation', noteId: 'melody', articulation: 'staccato', enabled: true }], 0);
  assert.deepEqual(editor.snapshot(), initial);
  assert.equal(editor.canUndo, false);
});

test('additional lyric verses precede playback data and preserve existing verses', async () => {
  const editor = await createScoreEditor(importScoreDocument(annotatedScore.replace('</lyric><custom:keep', '</lyric><play><mute>off</mute></play><custom:keep')));
  await editor.apply([{ type: 'set-lyric', noteId: 'melody', verse: '2', text: 'second verse' }], 0);
  const note = element(editor.snapshot().xml, 'melody');
  const values = Array.from(note.childNodes).filter(node => node.nodeType === 1 && (node.nodeName === 'lyric' || node.nodeName === 'play'));
  assert.deepEqual(values.map(node => node.nodeName), ['lyric', 'lyric', 'play']);
  assert.equal(note.getElementsByTagName('lyric')[0]!.getAttribute('number'), '1');
  assert.equal(note.getElementsByTagName('mute')[0]!.textContent, 'off');
});

test('one edit batch updates written pitch and TAB without removing unrelated notation', async () => {
  const editor = await createScoreEditor(importScoreDocument(annotatedScore));
  await editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'F', alter: 1, octave: 4 } }], 0);
  const note = inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === 'melody')!;
  assert.equal(note.midiPitch, 66); assert.deepEqual(note.tab, { string: 2, fret: 7 });
  const changed = element(editor.snapshot().xml, 'melody');
  assert.equal(changed.getElementsByTagName('fingering')[0]!.textContent, '1');
  assert.equal(changed.getElementsByTagName('staccato').length, 1);
  assert.equal(changed.getElementsByTagName('slur')[0]!.getAttribute('type'), 'start');
  assert.equal(changed.getAttribute('dynamics'), '83');
  assert.equal(changed.getElementsByTagNameNS('urn:score-fixture', 'keep')[0]!.textContent, 'unchanged');
  assert.equal(xml(editor.snapshot().xml).getElementsByTagName('barline')[0]!.textContent, 'light-heavy');
  assert.equal(editor.snapshot().revision, 1);
});

test('TAB edits set the sounding pitch from retained tuning and keep lyric and articulation edits independent', async () => {
  const editor = await createScoreEditor(importScoreDocument(annotatedScore));
  await editor.apply([{ type: 'set-tab', noteId: 'melody', string: 1, fret: 3 }, { type: 'set-lyric', noteId: 'melody', verse: '1', text: 'new & safe' }, { type: 'set-articulation', noteId: 'melody', articulation: 'tenuto', enabled: true }], 0);
  const note = inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === 'melody')!;
  assert.equal(note.midiPitch, 67); assert.deepEqual(note.tab, { string: 1, fret: 3 });
  const changed = element(editor.snapshot().xml, 'melody');
  assert.equal(changed.getElementsByTagName('text')[0]!.textContent, 'new & safe');
  assert.equal(changed.getElementsByTagName('tenuto').length, 1);
  assert.equal(changed.getElementsByTagName('staccato').length, 1);
});

test('edits are atomic, reject stale revisions and keep monotonic undo/redo revisions', async () => {
  const editor = await createScoreEditor(importScoreDocument(annotatedScore));
  const before = editor.snapshot();
  await assert.rejects(async () => (await editor.apply([{ type: 'set-lyric', noteId: 'melody', verse: '1', text: 'discarded' }, { type: 'set-tab', noteId: 'missing', string: 1, fret: 3 }], 0)).document, /note/i);
  assert.deepEqual(editor.snapshot(), before); assert.equal(editor.canUndo, false);
  await editor.apply([{ type: 'set-tab', noteId: 'melody', string: 1, fret: 3 }], 0);
  await assert.rejects(async () => (await editor.apply([{ type: 'set-lyric', noteId: 'melody', verse: '1', text: 'stale' }], 0)).document, /revision/i);
  const edited = editor.snapshot().xml;
  await editor.undo(1); assert.equal(editor.snapshot().xml, before.xml); assert.equal(editor.snapshot().revision, 2);
  await editor.redo(2); assert.equal(editor.snapshot().xml, edited); assert.equal(editor.snapshot().revision, 3);
  await editor.undo(3);
  await editor.apply([{ type: 'set-lyric', noteId: 'melody', verse: '1', text: 'branch' }], 4);
  assert.equal(editor.canRedo, false);
});

const tiedScore = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">
<measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
<note id="start"><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><tie type="start"/><voice>1</voice><type>whole</type><notations><tied type="start"/></notations></note>
<backup><duration>4</duration></backup><note id="other"><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>2</voice><type>whole</type></note></measure>
<measure number="2"><note id="end"><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><tie type="stop"/><voice>1</voice><type>whole</type><notations><tied type="stop"/></notations><lyric number="1"><text>held</text></lyric></note></measure>
</part></score-partwise>`;

test('changing a tied pitch updates the complete tie chain while preserving another voice', async () => {
  const editor = await createScoreEditor(importScoreDocument(tiedScore));
  await editor.apply([{ type: 'set-pitch', noteId: 'end', pitch: { step: 'F', octave: 4 } }], 0);
  const notes = inspectScoreDocument(editor.snapshot()).notes;
  assert.deepEqual(notes.map(note => [note.id, note.midiPitch]), [['start', 65], ['other', 64], ['end', 65]]);
  assert.equal(element(editor.snapshot().xml, 'end').getElementsByTagName('text')[0]!.textContent, 'held');
  await editor.undo(1);
  assert.ok(inspectScoreDocument(editor.snapshot()).notes.every(note => note.midiPitch === 64));
});

test('ambiguous unison tie chains reject the complete edit instead of choosing a note', async () => {
  const duplicate = '<note id="duplicate"><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><tie type="stop"/><voice>1</voice><type>whole</type><notations><tied type="stop"/></notations></note>';
  const document = importScoreDocument(tiedScore.replace('<lyric number="1"><text>held</text></lyric></note></measure>', '<lyric number="1"><text>held</text></lyric></note>' + duplicate + '</measure>'));
  const editor = await createScoreEditor(document);
  await assert.rejects(async () => (await editor.apply([{ type: 'set-pitch', noteId: 'start', pitch: { step: 'F', octave: 4 } }], 0)).document, /tie/i);
  assert.deepEqual(editor.snapshot(), document);
});

test('TAB and written pitch share the effective staff transposition', async () => {
  const source = annotatedScore.replace('</attributes>', '<transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>-1</octave-change></transpose></attributes>')
    .replace('<pitch><step>E</step><octave>4</octave></pitch>', '<pitch><step>E</step><octave>5</octave></pitch>');
  const initial = importScoreDocument(source), editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'E', octave: 5 } }], 0);
  assert.deepEqual(editor.snapshot(), initial);
  await editor.apply([{ type: 'set-tab', noteId: 'melody', string: 1, fret: 3 }], 0);
  const note = inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === 'melody')!;
  assert.deepEqual(note.pitch, { step: 'G', octave: 5 }); assert.equal(note.midiPitch, 67);
  await editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'A', octave: 5 } }], 1);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === 'melody')!.tab, { string: 1, fret: 5 });
});

test('edits find semantic marks across all notation containers', async () => {
  const source = annotatedScore.replace('<notations><articulations>', '<notations><slur type="start" number="2"/></notations><notations><articulations>');
  const editor = await createScoreEditor(importScoreDocument(source));
  await editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'F', alter: 1, octave: 4 } }, { type: 'set-articulation', noteId: 'melody', articulation: 'staccato', enabled: false }], 0);
  const note = element(editor.snapshot().xml, 'melody');
  assert.equal(note.getElementsByTagName('fret').length, 1);
  assert.equal(note.getElementsByTagName('fret')[0]!.textContent, '7');
  assert.equal(note.getElementsByTagName('staccato').length, 0);
  assert.equal(note.getElementsByTagName('slur').length, 2);
});

test('complex lyric branches require explicit IDs and retain their structure on rejected simple edits', async () => {
  for (const previous of ['<humming/>', '<laughing/>', '<syllabic>single</syllabic><text font-style="italic" xml:lang="fr">a</text><elision> </elision><syllabic>single</syllabic><text>b</text>']) {
    const initial = importScoreDocument(annotatedScore.replace('<syllabic>single</syllabic><text>été</text>', previous));
    const editor = await createScoreEditor(initial);
    await assert.rejects(async () => await editor.apply([{ type: 'set-lyric', noteId: 'melody', verse: '1', text: 'new' }], 0), /individual text runs/);
    assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
    await editor.apply([{ type: 'set-lyric', noteId: 'melody', verse: '1', text: '' }], 0);
    assert.equal(element(editor.snapshot().xml, 'melody').getElementsByTagName('lyric').length, 0);
  }
});

test('unchanged lyric text keeps formatting and foreign extensions without an undo entry', async () => {
  const source = annotatedScore.replace('<text>été</text>', '<text font-style="italic" xml:lang="fr">été</text><custom:text>metadata</custom:text><custom:elision/>');
  const initial = importScoreDocument(source), editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'set-lyric', noteId: 'melody', verse: '1', text: 'été' }], 0);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
  await editor.apply([{ type: 'set-lyric', noteId: 'melody', verse: '1', text: 'hiver' }], 0);
  const lyric = element(editor.snapshot().xml, 'melody').getElementsByTagName('lyric')[0]!;
  assert.equal(lyric.getElementsByTagName('text')[0]!.getAttribute('font-style'), 'italic');
  assert.equal(lyric.getElementsByTagNameNS('urn:score-fixture', 'text')[0]!.textContent, 'metadata');
});

test('unmetered measures use their actual extent and keep sustained ties connected', async () => {
  const source = tiedScore.replace('<beats>4</beats><beat-type>4</beat-type>', '<senza-misura/>').replaceAll('<duration>4</duration>', '<duration>1</duration>');
  const editor = await createScoreEditor(importScoreDocument(source));
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).parts[0]!.measures.map(value => [value.at, value.duration, value.meter]), [['0', '1', null], ['1', '1', null]]);
  await editor.apply([{ type: 'set-pitch', noteId: 'end', pitch: { step: 'F', octave: 4 } }], 0);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.map(note => note.midiPitch), [65, 64, 65]);
});

test('imported TAB requires known tuning for pitch conversion while new guitar scores own their tuning', async () => {
  const source = annotatedScore.replace(/<staff-details>[\s\S]*?<\/staff-details>/u, '<staff-details><staff-lines>4</staff-lines></staff-details>');
  const initial = importScoreDocument(source), editor = await createScoreEditor(initial);
  await assert.rejects(async () => (await editor.apply([{ type: 'set-tab', noteId: 'melody', string: 2, fret: 6 }], 0)).document, /tuning/i);
  assert.deepEqual(editor.snapshot(), initial);
  await editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'E', octave: 4 } }, { type: 'set-tab', noteId: 'melody', string: 2, fret: 5 }], 0);
  assert.deepEqual(editor.snapshot(), initial);
  await editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'F', alter: -1, octave: 4 } }, { type: 'set-lyric', noteId: 'melody', verse: '1', text: 'valid edit' }], 0);
  assert.equal(inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === 'melody')!.pitch!.step, 'F');
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === 'melody')!.tab, { string: 2, fret: 5 });
  const guitar = createScoreDocument({ title: 'Guitar', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  assert.equal(xml(guitar.xml).getElementsByTagName('staff-tuning').length, 6);
});

test('unsupported inputs and ambiguous IDs fail before creating an editable document', () => {
  assert.throws(() => importScoreDocument('<score-partwise><part></score-partwise>'), /XML/i);
  assert.throws(() => importScoreDocument('<html/>'), /MusicXML/i);
  assert.throws(() => importScoreDocument(annotatedScore.replace('id="chord"', 'id="melody"')), /unique|duplicate/i);
  assert.throws(() => importScoreDocument(annotatedScore.replace('</part-list>', '<score-part id="P1"><part-name>Duplicate</part-name></score-part></part-list>')), /unique|duplicate/i);
  assert.throws(() => importScoreDocument('<!DOCTYPE score-partwise [<!ENTITY ext SYSTEM "file:///etc/passwd">]><score-partwise>&ext;</score-partwise>'), /XML|entity/i);
  assert.throws(() => importScoreDocument(annotatedScore.replace('<divisions>3</divisions>', '<divisions>0</divisions>')), /divisions/i);
  assert.throws(() => importScoreDocument(annotatedScore.replace('<note id="chord"><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration>', '<note id="chord"><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration>')), /chord/i);
});

test('invalid XML characters cannot enter an imported score or a committed lyric edit', async () => {
  for (const invalid of ['\u0000', '\u000b', '\ud800']) {
    assert.throws(() => importScoreDocument(annotatedScore.replace('<text>été</text>', `<text>${invalid}</text>`)), /XML|characters/i);
    const initial = importScoreDocument(annotatedScore), editor = await createScoreEditor(initial);
    await assert.rejects(async () => (await editor.apply([{ type: 'set-pitch', noteId: 'next', pitch: { step: 'G', octave: 4 } }, { type: 'set-lyric', noteId: 'melody', verse: '1', text: invalid }], 0)).document, /XML|characters/i);
    assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
  }
});

test('creates an ordered pitched ensemble with independent standard instrument declarations', async () => {
  const roster = ['piano', 'clarinet-bb', 'clarinet-bb', 'horn-f', 'viola', 'guitar-tab'] as const;
  const parts = roster.map((presetId, i) => ({ id: `P${i + 1}`, presetId, ...(i === 2 ? { name: 'Second clarinet' } : {}) }));
  const score = createScoreDocument({ title: 'Ensemble', parts, meter: { beats: 4, beatType: 4 }, measures: 2 });
  const root = xml(exportScoreDocument(score)).documentElement!;
  const declarations = childElements(child(root, 'part-list')!, 'score-part');
  assert.deepEqual(declarations.map(part => childText(part, 'part-name')), ['Piano', 'B♭ Clarinet', 'Second clarinet', 'Horn in F', 'Viola', 'Guitar tablature']);
  assert.deepEqual(declarations.map(part => childText(part, 'part-abbreviation')), ['Pno.', 'Cl.', 'Cl.', 'Hn.', 'Vla.', 'Gtr.']);
  assert.deepEqual(declarations.map(part => childText(child(part, 'score-instrument')!, 'instrument-name')), ['Piano', 'B♭ Clarinet', 'B♭ Clarinet', 'Horn in F', 'Viola', 'Guitar tablature']);
  const ids = declarations.map(part => child(part, 'score-instrument')!.getAttribute('id'));
  assert.equal(new Set([...ids, ...parts.map(part => part.id)]).size, parts.length * 2);
  assert.ok(ids.every(Boolean));
  assert.deepEqual(declarations.map(part => child(part, 'midi-instrument')!.getAttribute('id')), ids);
  assert.deepEqual(declarations.map(part => childText(child(part, 'midi-instrument')!, 'midi-program')), ['1', '72', '72', '61', '42', '25']);
  assert.deepEqual(declarations.map(part => childText(child(part, 'score-instrument')!, 'instrument-sound')), [
    'keyboard.piano.grand', 'wind.reed.clarinet.bflat', 'wind.reed.clarinet.bflat', 'brass.french-horn', 'strings.viola', 'pluck.guitar.nylon-string',
  ]);
  const bodies = childElements(root, 'part');
  assert.deepEqual(bodies.map(body => body.getAttribute('id')), parts.map(part => part.id));
  const attributes = bodies.map(part => child(child(part, 'measure')!, 'attributes')!);
  assert.deepEqual(attributes.map(a => childElements(a, 'clef').map(clef => childText(clef, 'sign')! + childText(clef, 'line'))), [['G2', 'F4'], ['G2'], ['G2'], ['G2'], ['C3'], ['TAB5']]);
  assert.deepEqual(attributes.map(a => childText(child(a, 'key')!, 'fifths')), ['0', '2', '2', '1', '0', '0']);
  assert.deepEqual(attributes.map(a => childElements(a, 'transpose').map(t => [childText(t, 'diatonic'), childText(t, 'chromatic')])), [[], [['-1', '-2']], [['-1', '-2']], [['-4', '-7']], [], []]);

  const editor = await createScoreEditor(score);
  const steps = ['C', 'D', 'D', 'G', 'C'] as const;
  await editor.apply([...steps.map((step, i) => enterPresetNote(parts[i]!.id, { kind: 'pitched', pitch: { step, octave: 4 } }, i === 0 ? 2 : 1)),
    enterPresetNote('P6', { kind: 'tab', string: 1, fret: 3 })], 0);
  for (const pitchView of ['written', 'concert'] as const) {
    const exported = importScoreDocument(editor.documentView(undefined, pitchView).xml);
    assert.deepEqual(await decodedProgramNotes(exported), [[0, 60], [71, 60], [71, 60], [60, 60], [41, 60], [24, 67]]);
  }
});

test('rejects a compact ensemble request that must exceed the XML element budget', () => {
  const createPianos = (count: number, measures: number) => createScoreDocument({
    title: 'Grand pianos', meter: { beats: 4, beatType: 4 }, measures,
    parts: Array.from({ length: count }, (_, i) => ({ id: `P${i + 1}`, presetId: 'piano' })),
  });
  assert.throws(() => createPianos(76, 1024), /document structure limit/);
  assert.equal(inspectScoreDocument(createPianos(16, 1)).parts.length, 16);
});

test('orchestral parts sound the correct register and GM program for a written middle C in both pitch views', async () => {
  const roster = [
    // Preset, clef, written key signature for concert C, GM program, sounding MIDI key.
    ['piccolo', 'treble', 0, 72, 72],
    ['oboe', 'treble', 0, 68, 60],
    ['english-horn-f', 'treble', 1, 69, 53],
    ['clarinet-eb', 'treble', 3, 71, 63],
    ['clarinet-a', 'treble', -3, 71, 57],
    ['bass-clarinet-bb', 'treble', 2, 71, 46],
    ['bassoon', 'bass', 0, 70, 60],
    ['soprano-saxophone', 'treble', 2, 64, 58],
    ['alto-saxophone', 'treble', 3, 65, 51],
    ['tenor-saxophone', 'treble', 2, 66, 46],
    ['baritone-saxophone', 'treble', 3, 67, 39],
    ['trumpet-bb', 'treble', 2, 56, 58],
    ['trombone', 'bass', 0, 57, 60],
    ['tuba', 'bass', 0, 58, 60],
    ['double-bass', 'bass', 0, 43, 48],
  ] as const;
  const score = createScoreDocument({ title: 'Orchestra', meter: { beats: 4, beatType: 4 }, measures: 1,
    parts: roster.map(([presetId]) => ({ id: presetId, presetId })) });
  const { declarations } = inspectScoreDocument(score);
  assert.deepEqual(declarations.filter(d => d.kind === 'clef').map(d => d.value?.clef), roster.map(row => row[1]));
  assert.deepEqual(declarations.filter(d => d.kind === 'key-signature').map(d => d.value?.fifths), roster.map(row => row[2]));
  const editor = await createScoreEditor(score);
  await editor.apply(roster.map(([id]) => enterPresetNote(id, { kind: 'pitched', pitch: { step: 'C', octave: 4 } })), 0);
  for (const view of ['written', 'concert'] as const) {
    const reopened = importScoreDocument(editor.documentView(undefined, view).xml);
    assert.deepEqual(await decodedProgramNotes(reopened), roster.map(([, , , program, pitch]) => [program, pitch]));
  }
});

test('pitched and generic staves use their selected clefs and playback programs', async () => {
  const roster = ['flute', 'violin', 'cello', 'treble-staff', 'bass-staff'] as const;
  const score = createScoreDocument({ title: 'Staves', meter: { beats: 4, beatType: 4 }, measures: 1,
    parts: roster.map(presetId => ({ id: presetId, presetId })) });
  const root = xml(score.xml).documentElement!, declarations = childElements(child(root, 'part-list')!, 'score-part');
  assert.deepEqual(declarations.map(part => !!child(part, 'score-instrument')), [true, true, true, false, false]);
  assert.deepEqual(declarations.map(part => !!child(part, 'midi-instrument')), [true, true, true, false, false]);
  const staves = childElements(root, 'part').map(part => child(child(child(part, 'measure')!, 'attributes')!, 'clef')!);
  assert.deepEqual(staves.map(clef => [childText(clef, 'sign'), childText(clef, 'line')]), [['G', '2'], ['G', '2'], ['F', '4'], ['G', '2'], ['F', '4']]);
  const editor = await createScoreEditor(score);
  const result = await editor.apply(roster.map(id => enterPresetNote(id, { kind: 'pitched', pitch: { step: 'C', octave: 4 } })), 0);
  assert.deepEqual(await decodedProgramNotes(result.document), [[73, 60], [40, 60], [42, 60], [0, 60], [0, 60]]);
});
