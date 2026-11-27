import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreFile } from '../../src/score/files.js';
import { indexScoreView } from '../../src/score/index.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, scoreOwnerView } from '../../src/score/project.js';
import { resetsStaffTuning } from '../../src/score/staff-tuning.js';
import { child, childElements, parseMusicXml, scoreProjectFields, serializeMusicXml, xmlAddressOwners, xmlReferenceTokens } from '../../src/score/xml.js';

const open = (xml: string) => importPortableScore(importScoreDocument(xml));
const oldXml = readFileSync(new URL('./fixtures/portable-capo-unversioned.musicxml', import.meta.url), 'utf8');
const tuning = (line: string, step: string) => `<staff-tuning line="${line}"><tuning-step>${step}</tuning-step><tuning-octave>4</tuning-octave></staff-tuning>`;
const patch = (fields: string) => `<attributes><staff-details>${fields}</staff-details></attributes>`;
const note = (id: string) => `<note id="${id}"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><notations><technical><string>1</string><fret>0</fret></technical></notations></note>`;
function project(measures: string[]) {
  return projectFromLeaf(importScoreDocument('<score-partwise xmlns:v="urn:vendor"><part-list><score-part id="P"><part-name>TAB</part-name></score-part></part-list><part id="P">' +
    measures.map((body, n) => `<measure number="${n + 1}">${body}</measure>`).join('') + '</part></score-partwise>'), { currentSourceId: 'guitar' });
}
function repeat(owner: ReturnType<typeof project>) {
  const first = owner.occurrences[0]!;
  owner.occurrences.push({ ...first, id: 'again', laneId: first.id, at: '2' });
  return owner;
}
const details = (xml: string) => Array.from(parseMusicXml(xml, true).getElementsByTagName('staff-details'));
const tuningOf = (xml: string) => [...indexScoreView({ xml }, true).notes.values()].map(item => item.tuning && [...item.tuning]);
function envelope(xml: string) {
  const doc = parseMusicXml(xml, true), field = scoreProjectFields(doc.documentElement!)[0]!;
  return { doc, field, data: JSON.parse(gunzipSync(Buffer.from(field.textContent!.slice('gzip-base64:'.length), 'base64')).toString()) };
}

test('old full TAB project reopens, current joins restore sparse strings and capo, and edited MIDI uses the shared source', async () => {
  const owner = open(oldXml);
  assert.ok(owner.version === 3);
  const xml = exportScoreOwnerXml(owner), reset = details(xml).filter(resetsStaffTuning);
  assert.equal(reset.length, 1);
  assert.equal(child(reset[0]!, 'capo')?.textContent, '0');
  const states = tuningOf(xml);
  assert.deepEqual(states[0], states[2]);
  assert.deepEqual(states[1], states[3]);
  assert.deepEqual([states[2]?.[0], states[2]?.[5]], [64, undefined]);
  assert.deepEqual(envelope(xml).data.projectionVersion, 2);
  const reopened = importPortableScore(importScoreFile(compressMusicXml(Buffer.from(xml)), 'guitar.mxl'));
  assert.deepEqual(reopened, owner);
  const editor = await createScoreOwnerEditor(reopened), heads = [...indexScoreView(editor.documentView(), true).notes.values()];
  const edited = await editor.apply([{ type: 'set-tab', noteId: heads[2]!.view.id, string: 1, fret: 1 }], 0);
  assert.deepEqual(performanceNotes(parseMidiPerformance(await exportScoreMidi(edited.document))).map(n => n.pitch), [65, 66, 65, 66]);
  for (const edit of ['drop-zero', 'change-capo', 'drop-reset']) {
    const document = parseMusicXml(xml, true), node = Array.from(document.getElementsByTagName('staff-details')).find(resetsStaffTuning)!;
    if (edit === 'drop-reset') node.removeChild(Array.from(node.childNodes).find(n => n.nodeType === 7)!);
    else if (edit === 'drop-zero') node.removeChild(child(node, 'capo')!);
    else child(node, 'capo')!.textContent = '4';
    const leaf = open(serializeMusicXml(document));
    assert.equal(leaf.version, 1);
    assert.deepEqual(tuningOf(scoreOwnerView(leaf).xml), tuningOf(serializeMusicXml(document)));
  }
  for (const unknown of [0, 3, null, '1']) {
    const { doc, field, data } = envelope(xml);
    field.textContent = JSON.stringify({ ...data, projectionVersion: unknown });
    assert.equal(open(serializeMusicXml(doc)).version, 1);
  }
});

test('a repeated source and a single window crossing a backward repeat restore its implicit five lines', () => {
  for (const inside of [false, true]) {
    const owner = project([
      (inside ? '<barline location="left"><repeat direction="forward"/></barline>' : '') + patch(tuning('5', 'E')) + note('entry'),
      patch('<staff-lines>6</staff-lines>' + tuning('6', 'B') + '<capo>3</capo>') + note('end') +
      (inside ? '<barline location="right"><repeat direction="backward"/></barline>' : ''),
    ]);
    if (inside) Object.assign(owner.occurrences[0]!, { sourceStart: '0', sourceEnd: '4' });
    else repeat(owner);
    const xml = exportScoreOwnerXml(owner), states = tuningOf(xml);
    assert.deepEqual(states.map(strings => [strings?.length, strings?.[0]]), [[5,64], [6,74], [5,64], [6,74]]);
    assert.equal(details(xml).filter(resetsStaffTuning).length, 0);
    assert.equal(open(xml).version, 3);
  }
});

test('a cropped declaration merges native numeric lines while preserving same-named extension data, references and conflicting capo', () => {
  const owner = project([
    patch('<staff-lines>6</staff-lines>' + tuning('6', 'E') + '<capo>2</capo><v:capo xml:id="anchor"/><v:link v:refs="#anchor  urn:external"/>') + note('a'),
    patch(tuning('06', 'G') + '<capo>1</capo><capo>3</capo><?vendor keep?><!--author--><v:staff-tuning line="6"/>') + note('b'),
    note('c'),
  ]);
  Object.assign(owner.occurrences[0]!, { sourceStart: '2', sourceEnd: '3', at: '1' });
  const xml = exportScoreOwnerXml(owner), active = details(xml);
  assert.equal(active.length, 2);
  const addresses = new Set<string>();
  for (const declaration of active) {
    assert.deepEqual(childElements(declaration, 'staff-tuning').map(n => [n.getAttribute('line'), child(n,'tuning-step')?.textContent]), [['06','G']]);
    assert.deepEqual(childElements(declaration, 'capo').map(n => n.textContent), ['1','3']);
    assert.deepEqual(Array.from(declaration.childNodes).filter(n => n.nodeType === 7 || n.nodeType === 8).map(n => n.nodeValue?.trim()), ['keep','author']);
    const vendor = declaration.getElementsByTagNameNS('urn:vendor', 'capo')[0]!, address = vendor.getAttribute('xml:id');
    assert.ok(address && !addresses.has(address)); addresses.add(address);
    assert.equal(declaration.getElementsByTagNameNS('urn:vendor', 'link')[0]!.getAttribute('v:refs'), '#' + address + '  urn:external');
    assert.equal(declaration.getElementsByTagNameNS('urn:vendor', 'staff-tuning').length, 1);
  }
  assert.equal(tuningOf(xml)[0]?.[0], undefined);
  assert.deepEqual(open(xml), owner);
});

test('an external TAB pitch edit uses its declared generation and reopens for current edits', async () => {
  const prior = readFileSync(new URL('./fixtures/portable-capo-pitch-unversioned.musicxml', import.meta.url), 'utf8');
  const body = parseMusicXml(prior, true);
  body.getElementsByTagName('step')[0]!.textContent = 'F';
  const owner = open(serializeMusicXml(body));
  assert.ok(owner.version === 3);
  assert.equal(child(details(owner.sources[0]!.document.xml)[0]!, 'capo')?.textContent, '+002');
  const current = parseMusicXml(exportScoreOwnerXml(open(prior)), true);
  current.getElementsByTagName('step')[0]!.textContent = 'F';
  assert.equal(open(serializeMusicXml(current)).version, 1);
  current.getElementsByTagName('fret')[0]!.textContent = '0';
  const currentEdit = open(serializeMusicXml(current));
  assert.ok(currentEdit.version === 3);
  assert.deepEqual(indexScoreView(currentEdit.sources[0]!.document).view.notes.map(n => [n.midiPitch, n.tab?.fret]), [[66,0]]);
  const editor = await createScoreOwnerEditor(owner);
  const original = indexScoreView(editor.documentView(), true).view.notes[0]!;
  assert.deepEqual([original.midiPitch, original.tab], [66, { string: 1, fret: 2 }]);
  const result = await editor.apply([{ type: 'set-pitch', noteId: original.id, pitch: { step: 'G', octave: 4 } }], 0);
  assert.equal(indexScoreView(scoreOwnerView(result.document), true).view.notes[0]?.tab?.fret, 1);
});

test('a leading spacer yields to the source default width before its sequence of opening patches', () => {
  const owner = project([patch(tuning('5','D')) + patch('<staff-lines>4</staff-lines>' + tuning('4','E')) + note('entry')]);
  owner.occurrences[0]!.at = '2';
  const xml = exportScoreOwnerXml(owner);
  assert.deepEqual(tuningOf(xml), [[64, undefined, undefined, undefined]]);
  assert.equal(details(xml).filter(resetsStaffTuning).length, 0);
  assert.deepEqual(open(xml), owner);
});

test('same-beat declarations after backup clear inherited strings with their own size changes and retain explicit invalid capo', () => {
  const owner = repeat(project([
    patch('<staff-lines>5</staff-lines>') + note('entry') + '<backup><duration>1</duration></backup>' +
    patch('<staff-lines>6</staff-lines>' + tuning('6','E') + '<capo>+02</capo><capo>3</capo>'),
    patch(tuning('1','B') + '<capo>4</capo>') + note('end'),
  ]));
  const xml = exportScoreOwnerXml(owner);
  assert.deepEqual(tuningOf(xml).map(row => [row?.[0], row?.[5]]), [[undefined,undefined],[68,75],[undefined,undefined],[68,75]]);
  assert.equal(details(xml).filter(resetsStaffTuning).length, 0);
  assert.equal(details(xml).flatMap(value => childElements(value, 'capo')).filter(capo => capo.textContent === '0').length, 0);
});

test('the single written window restores a partially known six-line tuning at each repeat entry', () => {
  const owner = project([
    '<barline location="left"><repeat direction="forward"/></barline>' + patch('<staff-lines>6</staff-lines>' + tuning('6','E')) + note('a'),
    patch(tuning('1','A') + '<capo>+2</capo>') + note('b') + '<barline location="right"><repeat direction="backward"/></barline>',
  ]);
  Object.assign(owner.occurrences[0]!, { sourceStart: '0', sourceEnd: '4' });
  const xml = exportScoreOwnerXml(owner);
  assert.deepEqual(tuningOf(xml).map(row => [row?.[0], row?.[5]]), [[64,undefined],[66,71],[64,undefined],[66,71]]);
  assert.equal(details(xml).filter(resetsStaffTuning).length, 1);
  assert.deepEqual(open(xml), owner);
});

test('a staff-specific reset preserves the other staff and named part export uses the same setup', () => {
  const owner = repeat(project([
    '<attributes><staves>2</staves><staff-details number="02"><staff-lines>6</staff-lines>' + tuning('6','G') + '<capo>1</capo></staff-details></attributes>' +
      patch('<staff-lines>6</staff-lines>' + tuning('6','E')) + note('a'),
    patch(tuning('1','D') + '<capo>3</capo>') + note('b'),
  ]));
  const partId = indexScoreView(scoreOwnerView(owner), true).view.parts[0]!.id;
  owner.layouts = [{ id: 'guitar-part', name: 'Guitar', partIds: [partId] }];
  const full = exportScoreOwnerXml(owner), part = exportScoreOwnerXml(owner, 'guitar-part');
  assert.deepEqual(details(full).filter(resetsStaffTuning).map(node => Number(node.getAttribute('number') ?? 1)), [1]);
  const index = indexScoreView({xml:part}, true), entered = index.measures[2]!.contexts.at(-1)!;
  assert.deepEqual([entered.staffSetups.get(1)?.effective[0], entered.staffSetups.get(2)?.effective[0]], [64,68]);
  assert.deepEqual(tuningOf(full), tuningOf(part));
  const restored = open(full); assert.ok(restored.version === 3);
  assert.deepEqual(restored.layouts, owner.layouts);
  assert.equal(open(part).version, 1);
});

test('source, project and standalone part agree on a string cleared by a same-beat expansion from five to six lines', async () => {
  for (const mode of ['lane', 'window', 'spacer']) {
    const owner = project([
      (mode === 'window' ? '<barline location="left"><repeat direction="forward"/></barline>' : '') +
        patch(tuning('5', 'D')) + patch('<staff-lines>6</staff-lines>' + tuning('6','E')) + note('head'),
      patch(tuning('1','G') + '<capo>2</capo>') + note('tail') +
        (mode === 'window' ? '<barline location="right"><repeat direction="backward"/></barline>' : ''),
    ]);
    if (mode === 'lane') repeat(owner);
    else Object.assign(owner.occurrences[0]!, mode === 'window' ? {sourceStart:'0',sourceEnd:'4'} : {at:'2'});
    const source = owner.sources[0]!.document;
    const full = scoreOwnerView(owner), native = tuningOf(source.xml), expected = mode === 'spacer' ? native : [...native,...native];
    assert.deepEqual(tuningOf(full.xml), expected, mode);
    assert.equal(details(full.xml).filter(resetsStaffTuning).length, 0, mode);
    owner.layouts = [{ id:'part', name:'Part', partIds:[indexScoreView(full,true).view.parts[0]!.id] }];
    const portable = open(exportScoreOwnerXml(owner, 'part'));
    for (const [document, position] of [[source, 0], [owner, mode === 'spacer' ? 0 : 2], [portable, mode === 'spacer' ? 0 : 2]] as const) {
      const editor = await createScoreOwnerEditor(document), head = indexScoreView(editor.documentView(), true).view.notes[position]!;
      await assert.rejects(editor.apply([{type:'set-tab',noteId:head.id,string:2,fret:0}],0), /tuning/);
    }
  }
});

test('copied staff declarations, a retained direction and score defaults resolve to their own XML targets', () => {
  const target = '<v:target xml:id="anchor"/><v:sign xml:id="body-only"/>';
  const references = '<v:link v:refs="#anchor  #legend  urn:external"/>';
  const owner = project([
    '<attributes><staves>2</staves><staff-details>' + target + '</staff-details><staff-details number="2">' + references + '</staff-details></attributes>' + note('a'),
    note('b') + '<direction><direction-type><words>Legend</words></direction-type>' + references + '<v:reader href="#body-only"/></direction>',
  ]);
  owner.sources[0]!.document.xml = owner.sources[0]!.document.xml.replace('<part-list>', '<defaults><v:legend xml:id="legend"/></defaults><part-list>');
  owner.layoutDefaultsSourceId = owner.sources[0]!.id;
  for (const cropped of [false, true]) {
    if (cropped) Object.assign(owner.occurrences[0]!, {sourceStart:'1',sourceEnd:'2',at:'1'});
    const xml = exportScoreOwnerXml(owner);
    assert.equal(exportScoreOwnerXml(owner), xml);
    assert.equal(open(xml).version, 3);
    const doc = parseMusicXml(xml,true), owners = xmlAddressOwners(Array.from(doc.getElementsByTagName('*')));
    const legend = doc.getElementsByTagNameNS('urn:vendor','legend')[0]!;
    assert.equal(legend.getAttribute('xml:id'),'legend');
    const targetIds: string[] = [];
    for (const measure of Array.from(doc.getElementsByTagName('measure'))) {
      const target = measure.getElementsByTagNameNS('urn:vendor','target')[0];
      if (target) targetIds.push(target.getAttribute('xml:id')!);
      for (const reader of Array.from(measure.getElementsByTagNameNS('urn:vendor','reader'))) {
        const sign = measure.getElementsByTagNameNS('urn:vendor','sign')[0] ?? doc.getElementsByTagNameNS('urn:vendor','sign')[0];
        assert.ok(owners.get(reader.getAttribute('href')!.slice(1)) === sign, 'retained music resolves its tuning sign');
      }
      for (const link of Array.from(measure.getElementsByTagNameNS('urn:vendor','link'))) {
        const tokens = xmlReferenceTokens(link, link.getAttributeNodeNS('urn:vendor','refs')!);
        assert.ok(owners.get(tokens[0]!.id) === (target ?? doc.getElementsByTagNameNS('urn:vendor','target')[0]), 'the link resolves to its local staff target');
        assert.ok(owners.get(tokens[1]!.id) === legend, 'the link resolves to the shared score legend');
        assert.equal(tokens[2]!.id,'urn:external');
        assert.equal(link.getAttribute('v:refs'), '#' + tokens[0]!.id + '  #legend  urn:external');
      }
    }
    assert.equal(targetIds.length, cropped ? 2 : 1);
    assert.equal(new Set(targetIds).size,targetIds.length);
  }
});
