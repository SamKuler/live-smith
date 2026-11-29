import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { writeMidi, parseMidi } from 'midi-file';
import { Buffer } from 'node:buffer';
import { importScoreFile } from '../../src/score/files.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { readClefNotation, scoreClefFor } from '../../src/score/clefs.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../src/score/project.js';
import type { ScoreClef, ScoreDocument } from '../../src/score/types.js';
import { child, childElements, childText, parseMusicXml } from '../../src/score/xml.js';

const editClef = (partId: string, staff: number, clef: ScoreClef) => ({ type: 'set-clef' as const, partId, staff, measureIndex: 0, offset: '0', clef });
const note = (id: string, staff: number, octave: number) =>
  `<note id="${id}"><pitch><step>C</step><octave>${octave}</octave></pitch><duration>1</duration><voice>${staff}</voice><type>quarter</type><staff>${staff}</staff></note>`;
const score = (body: string) => importScoreDocument(`<score-partwise xmlns:x="urn:test"><part-list>
  <score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">${body}</part></score-partwise>`);
const clefNodes = (document: Pick<ScoreDocument, 'xml'>) => Array.from(parseMusicXml(document.xml).getElementsByTagName('clef'));
const clefs = (document: Pick<ScoreDocument, 'xml'>) => clefNodes(document).map(node => [
  Number(node.getAttribute('number') ?? 1), childText(node, 'sign'), childText(node, 'line'), childText(node, 'clef-octave-change'),
]);

test('set-clef presets round-trip through their exact MusicXML sign and line', async () => {
  const initial = score(`<measure number="1"><attributes><divisions>1</divisions>
    <clef><sign>C</sign><line> +04 </line></clef></attributes>${note('upper', 1, 4)}</measure>`);
  const editor = await createScoreEditor(initial);
  assert.equal(scoreClefFor(readClefNotation(clefNodes(initial)[0])), 'tenor');

  for (const [preset, sign, line] of [
    ['treble', 'G', '2'], ['bass', 'F', '4'], ['alto', 'C', '3'], ['tenor', 'C', '4'],
  ] as const) {
    const edits = parseScoreEdits([editClef('P', 1, preset)]);
    const { document } = await editor.apply(edits, editor.snapshot().revision);
    assert.deepEqual(clefs(document), [[1, sign, line, undefined]]);
    assert.equal(scoreClefFor(readClefNotation(clefNodes(document)[0])), preset);
  }
});

test('set-clef changes the effective initial declaration across voices while preserving octave, notes and later clefs', async () => {
  const initial = score(`<measure number="1"><attributes><divisions>1</divisions><staves>2</staves>
    <clef><sign>G</sign><line>2</line></clef></attributes>${note('upper', 1, 4)}
    <attributes><clef number="2"><sign>G</sign><line>2</line></clef></attributes>${note('upper-b', 1, 4)}
    <backup><duration>2</duration></backup>
    <attributes><clef number="02" id="original" color="#223344"><sign>F</sign><line>4</line>
    <clef-octave-change>-1</clef-octave-change><x:payload/></clef>
    <clef number="2" additional="yes"><sign>G</sign></clef></attributes>${note('lower', 2, 3)}${note('lower-b', 2, 3)}</measure>
    <measure number="2"><attributes><clef number="2"><sign>F</sign><line>4</line></clef></attributes>${note('lower-c', 2, 3)}</measure>`);
  const editor = await createScoreEditor(initial);
  const result = await editor.apply([editClef('P', 2, 'tenor')], 0);
  assert.deepEqual(clefs(result.document), [
    [1, 'G', '2', undefined], [2, 'G', '2', undefined], [2, 'C', '4', '-1'],
    [2, 'G', undefined, undefined], [2, 'F', '4', undefined],
  ]);
  const edited = clefNodes(result.document)[2]!;
  assert.equal(edited.getAttribute('id'), 'original');
  assert.equal(edited.getAttribute('color'), '#223344');
  assert.equal(edited.getElementsByTagNameNS('urn:test', 'payload').length, 1);
  assert.deepEqual(inspectScoreDocument(result.document).notes, inspectScoreDocument(initial).notes);
  assert.deepEqual(await exportScoreMidi(result.document), await exportScoreMidi(initial));
  assert.equal((await editor.apply([editClef('P', 2, 'tenor')], 1)).document.revision, 1);
  assert.equal((await editor.undo(1)).xml, initial.xml);
  assert.equal((await editor.redo(2)).xml, result.document.xml);
  assert.deepEqual(clefs(importScoreDocument(result.document.xml)), clefs(result.document));
});

test('set-clef materializes the initial clef with the staff attributes and rejects unknown or non-pitched staves atomically', async () => {
  const initial = score(`<measure number="1"><attributes><divisions>1</divisions><staves>2</staves>
    <clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines></staff-details></attributes>
    ${note('lower', 2, 3)}</measure>`);
  const editor = await createScoreEditor(initial);
  await assert.rejects(editor.apply([editClef('P', 2, 'alto'), editClef('P', 1, 'bass')], 0), /pitched staff/);
  await assert.rejects(editor.apply([editClef('P', 3, 'alto')], 0), /existing score staff/);
  await assert.rejects(editor.apply([editClef('missing', 1, 'alto')], 0), /existing score part/);
  assert.deepEqual(editor.snapshot(), initial);
  const result = await editor.apply([editClef('P', 2, 'alto')], 0);
  assert.deepEqual(clefs(result.document), [[1, 'TAB', '5', undefined], [2, 'C', '3', undefined]]);
  const attributes = clefNodes(result.document)[1]!.parentNode!;
  assert.deepEqual(childElements(attributes).map(node => node.localName), ['divisions', 'staves', 'clef', 'clef', 'staff-details']);

  const withoutAttributes = score(`<measure number="1"><print/>${note('upper', 1, 4)}</measure>
    <measure number="2"><attributes><clef><sign>G</sign><line>2</line></clef></attributes>${note('later', 1, 4)}</measure>`);
  const bare = await (await createScoreEditor(withoutAttributes)).apply([editClef('P', 1, 'bass')], 0);
  const measure = parseMusicXml(bare.document.xml).getElementsByTagName('measure')[0]!;
  assert.deepEqual(childElements(measure).map(node => node.localName), ['print', 'attributes', 'note']);
  assert.deepEqual(clefs(bare.document), [[1, 'F', '4', undefined], [1, 'G', '2', undefined]]);
  assert.equal(child(child(measure, 'attributes')!, 'divisions'), undefined);
});

test('set-clef preserves retained MIDI events and source bindings', async () => {
  const midi = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'programChange', deltaTime: 0, channel: 0, programNumber: 42 },
    { type: 'noteOn', deltaTime: 20, channel: 0, noteNumber: 60, velocity: 71 },
    { type: 'noteOff', deltaTime: 123, channel: 0, noteNumber: 60, velocity: 33 },
    { type: 'endOfTrack', deltaTime: 4 },
  ]] }));
  const { document: initial } = await importMidiScore(midi, { title: 'Source' });
  const partId = inspectScoreDocument(initial).parts[0]!.id;
  const editor = await createScoreEditor(initial);
  const { document } = await editor.apply([editClef(partId, 1, 'bass')], 0);
  assert.deepEqual(clefs(document), [[1, 'F', '4', undefined]]);
  assert.deepEqual(document, { ...initial, xml: document.xml, revision: document.revision });
  assert.deepEqual(await exportScoreMidi(document), await exportScoreMidi(initial));
});

test('full-score set-clef resolves repeated source aliases independently per staff and round-trips the project', async () => {
  const initial = createScoreDocument({ title: 'Piano', parts: [{ id: 'P', name: 'Piano', presetId: 'piano' }],
    measures: 1, meter: { beats: 4, beatType: 4 } });
  const project = appendScoreSource(initial, initial);
  project.occurrences.push({ ...project.occurrences[0]!, id: 'again' });
  const editor = await createScoreOwnerEditor(project);
  const [first, second, repeated] = inspectScoreDocument(editor.documentView()).parts.map(part => part.id);
  await assert.rejects(editor.apply([editClef(first!, 1, 'alto'), editClef(repeated!, 1, 'tenor')], 0), /same source item/);
  await assert.rejects(editor.apply([
    editClef(first!, 1, 'alto'), editClef(repeated!, 1, 'alto'), editClef(first!, 1, 'tenor'),
  ], 0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
  const result = await editor.apply([
    editClef(first!, 1, 'alto'), editClef(repeated!, 2, 'tenor'), editClef(repeated!, 1, 'alto'), editClef(second!, 1, 'bass'),
  ], 0);
  assert.ok(result.declarationSelection);
  if (result.document.version !== 3) assert.fail('Expected a project');
  assert.deepEqual(result.document.sources.map(source => clefs(source.document)), [
    [[1, 'C', '3', undefined], [2, 'C', '4', undefined]], [[1, 'F', '4', undefined], [2, 'F', '4', undefined]],
  ]);
  assert.deepEqual(clefs(editor.documentView()), [
    [1, 'C', '3', undefined], [2, 'C', '4', undefined], [1, 'F', '4', undefined], [2, 'F', '4', undefined],
    [1, 'C', '3', undefined], [2, 'C', '4', undefined],
  ]);
  const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(result.document)));
  assert.deepEqual(reopened, { ...result.document, revision: 0 });
  const local = await (await createScoreOwnerEditor(reopened)).apply([editClef('P', 2, 'treble')], 0,
    { sourceId: result.document.sources[1]!.id });
  if (local.document.version !== 3) assert.fail('Expected a project');
  assert.deepEqual(clefs(local.document.sources[1]!.document), [[1, 'F', '4', undefined], [2, 'G', '2', undefined]]);
});

test('set-clef admission accepts only a part, positive staff and supported clef', () => {
  const command = editClef('P', 1, 'alto');
  const {measureIndex: _measureIndex, ...withoutMeasure} = command;
  const {offset: _offset, ...withoutOffset} = command;
  assert.deepEqual(parseScoreEdits([command]), [command]);
  for (const input of [
    { ...command, staff: 0 }, { ...command, staff: 1.5 }, { ...command, staff: '1' },
    { ...command, clef: 'tab' }, { ...command, partId: '' }, withoutMeasure, withoutOffset,
  ]) assert.throws(() => parseScoreEdits([input]), /valid score edit/);
});


test('all G, F and C staff lines author five display octaves without changing identity, payload or performance', async () => {
  const initial = score(`<measure number="1"><attributes><divisions>2</divisions><staves>2</staves>
    <clef id="upper" number="1"><sign>G</sign><line>2</line></clef>
    <clef id="lower" number="2" x:color="blue"><sign>G</sign><line> +03 </line>
      <clef-octave-change x:keep="yes">-1<!--origin--><x:value/></clef-octave-change><x:payload/></clef>
    </attributes>${note('upper-note',1,4)}<backup><duration>1</duration></backup>${note('lower-note',2,3)}</measure>`);
  const editor = await createScoreEditor(initial), notes = inspectScoreDocument(initial).notes;
  const upper = clefNodes(initial)[0]!.toString();
  assert.deepEqual(inspectScoreDocument(initial).declarations.find(d => d.id === 'lower')?.value,{clef:'G3',octaveChange:-1});
  const aliases: Record<string,string> = {G2:'treble',F4:'bass',C3:'alto',C4:'tenor'};
  for (const sign of ['G','F','C']) for (let line = 1; line <= 5; line++) for (const octaveChange of [-2,-1,0,1,2]) {
    const clef = aliases[sign+line] ?? sign+line;
    const edits = parseScoreEdits([{type:'set-clef',partId:'P',staff:2,measureIndex:0,offset:'0',declarationId:'lower',clef,octaveChange}]);
    const {document} = await editor.apply(edits,editor.snapshot().revision);
    const [untouched,changed] = clefNodes(document);
    assert.equal(untouched!.toString(),upper);
    assert.equal(changed!.getAttribute('id'),'lower');
    assert.equal(changed!.getAttributeNS('urn:test','color'),'blue');
    assert.equal(changed!.getElementsByTagNameNS('urn:test','payload').length,1);
    const shift = child(changed!,'clef-octave-change')!;
    assert.equal(shift.getAttributeNS('urn:test','keep'),'yes');
    assert.equal(shift.getElementsByTagNameNS('urn:test','value').length,1);
    assert.equal(shift.childNodes[1]!.nodeType,8);
    assert.deepEqual([childText(changed!,'sign'),childText(changed!,'line'),Number(childText(changed!,'clef-octave-change'))],[sign,String(line),octaveChange]);
    assert.deepEqual(inspectScoreDocument(document).declarations.find(d=>d.id==='lower')?.value,{clef,octaveChange});
    assert.deepEqual(inspectScoreDocument(document).notes,notes);
  }
  const final = editor.snapshot();
  assert.deepEqual(parseMidi(await exportScoreMidi(final)),parseMidi(await exportScoreMidi(initial)));
  for (const reopened of [importScoreDocument(final.xml),importScoreFile(compressMusicXml(Buffer.from(final.xml)),'Staff.mxl')]) {
    assert.deepEqual(inspectScoreDocument(reopened).declarations,inspectScoreDocument(final).declarations);
    assert.deepEqual(inspectScoreDocument(reopened).notes,notes);
  }
  const revision = final.revision;
  await editor.undo(revision);
  assert.equal((await editor.redo(revision+1)).xml,final.xml);
  for (const clef of ['G0','G6','G2','F4','C3','C4','g3','TAB']) assert.throws(()=>parseScoreEdits([{type:'set-clef',partId:'P',staff:2,measureIndex:0,offset:'0',clef}]));
});


test('cropped repeated parts and a named layout author one exact source clef and reject octave conflicts atomically',async()=>{
  const initial=createScoreDocument({title:'Visits',parts:[{id:'P',name:'Piano',presetId: 'piano'}],measures:3,meter:{beats:4,beatType:4}});
  const leaf=await createScoreEditor(initial);
  await leaf.apply([{type:'insert-event',placement:'overwrite',position:{partId:'P',staff:2,voice:'2',measureIndex:1,offset:'0'},duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:3}}]}}],0);
  const project=projectFromLeaf(leaf.snapshot());project.occurrences[0]!.sourceStart='1';project.occurrences[0]!.sourceEnd='7';
  project.occurrences.push({...project.occurrences[0]!,id:'again',at:'8'});
  const editor=await createScoreOwnerEditor(project);
  const parts=inspectScoreDocument(editor.documentView()).parts;
  assert.equal(parts.length,2);
  project.layouts=[{id:'desk',name:'Reprise desk',partIds:[parts[1]!.id]}];
  const owner=await createScoreOwnerEditor(project), original=owner.snapshot(), midi=await exportScoreMidi(original);
  const layout=owner.documentView(undefined,undefined,'desk');
  const target=inspectScoreDocument(layout).parts[0]!;
  const displayed=inspectScoreDocument(owner.documentView());
  const edit=(partId:string,octaveChange:number)=>{
    const note=displayed.notes.find(n=>n.partId===partId && n.kind==='pitched')!;
    const part=displayed.parts.find(p=>p.id===partId)!;
    return {type:'set-clef' as const,partId,staff:2,measureIndex:note.measureIndex,offset:new Fraction(note.at).sub(part.measures[note.measureIndex]!.at).add('3/2').toFraction(),clef:'G3' as const,octaveChange};
  };
  assert.ok(layout.pitchView);
  await assert.rejects(owner.apply([edit(parts[0]!.id,2),edit(target.id,-2)],original.revision,{pitchView:layout.pitchView}),/same source item/);
  assert.deepEqual(owner.snapshot(),original);
  const changed=await owner.apply([edit(parts[0]!.id,-2),edit(target.id,-2)],original.revision,{pitchView:layout.pitchView});
  const source=owner.leaf(project.sources[0]!.id), native=inspectScoreDocument(source).declarations.find(d=>d.kind==='clef' && d.measureIndex===1)!;
  assert.deepEqual([native.staff,native.offset,native.value],[2,'3/2',{clef:'G3',octaveChange:-2}]);
  const projected=inspectScoreDocument(owner.documentView()).declarations.filter(d=>d.kind==='clef' && d.value?.clef==='G3');
  assert.equal(projected.length,2);assert.ok(projected.every(d=>d.kind==='clef' && d.value?.octaveChange===-2));
  assert.deepEqual(inspectScoreDocument(owner.documentView(undefined,undefined,'desk')).declarations.find(d=>d.id===changed.declarationSelection)?.value,native.value);
  assert.deepEqual(await exportScoreMidi(changed.document),midi);
  const reopened=importPortableScore(importScoreFile(compressMusicXml(Buffer.from(exportScoreOwnerXml(changed.document))),'Visits.mxl'));
  assert.deepEqual({...reopened,revision:changed.document.revision},changed.document);
  assert.deepEqual(await exportScoreMidi(reopened),midi);
  await owner.undo(changed.document.revision);assert.deepEqual({...owner.snapshot(),revision:original.revision},original);
  await owner.redo(owner.snapshot().revision);assert.deepEqual({...owner.snapshot(),revision:changed.document.revision},changed.document);
});
