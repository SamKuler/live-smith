import { unversionedProjectEnvelope } from './support/portable-project.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScoreEdits } from '../../src/score/commands.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore } from '../../src/score/project.js';
import { parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import type { ScoreDeclarationPosition } from '../../src/score/declaration-types.js';

const score = (measures: string) => importScoreDocument(`<score-partwise xmlns:x="urn:test"><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">${measures}</part></score-partwise>`);
const note = (id: string, step: string, voice: string, chord = false) => `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration><voice>${voice}</voice></note>`;
const initial = () => score(`<measure number="1"><attributes><divisions>2</divisions><key id="global"><fifths>-1</fifths></key><time><beats>2+2</beats><beat-type>4</beat-type></time><staves>2</staves><clef id="upper"><sign>G</sign><line>2</line></clef></attributes><x:note><x:duration>123</x:duration></x:note>
${note('A','F','1')}${note('B','A','1',true)}<backup><duration>4</duration></backup><attributes><key number="2" id="lower" x:color="blue"><fifths>2</fifths><mode>minor</mode><x:payload/></key></attributes>${note('C','G','2')}</measure>
<measure number="2">${note('D','C','1')}</measure>`);
const pos = (measureIndex: number, offset: string, staff: number | null = 1, partId = 'P'): ScoreDeclarationPosition => ({ partId, measureIndex, offset, staff });
const key = (position: ScoreDeclarationPosition, fifths: number) => ({ type:'set-key-signature' as const, ...position, fifths, mode:'minor' as const });

test('declaration index identifies musical-time and staff scopes, including additive meter and unspecified key mode', () => {
  const index = inspectScoreDocument(initial());
  assert.deepEqual(index.declarations.map(({ id, kind, value, staff, measureIndex, offset }) => [id,kind,value,staff,measureIndex,offset]), [
    ['global','key-signature',{fifths:-1,mode:null},null,0,'0'],
    ['ls-declaration-1','time-signature',{groups:[{beats:2,beatType:4},{beats:2,beatType:4}]},null,0,'0'],
    ['upper','clef',{clef:'treble',octaveChange:0},1,0,'0'],
    ['lower','key-signature',{fifths:2,mode:'minor'},2,0,'0'],
  ]);
});

test('moving and updating an authored key preserves its identity and foreign fields across voices, chords and inherited divisions', async () => {
  const source = initial(), editor = await createScoreEditor(source), index = inspectScoreDocument(source);
  const move = {type:'move-declaration' as const, declarationId:'lower',position:pos(0,'1/3',2)};
  const moved = await editor.apply([move],0);
  assert.equal(moved.declarationSelection,'lower');
  const update = await editor.apply([{...key(move.position,-3),declarationId:'lower'}],1);
  const updated = inspectScoreDocument(update.document);
  assert.deepEqual(updated.declarations.find(d => d.id === 'lower'), {id:'lower',kind:'key-signature', ...move.position,value:{fifths:-3,mode:'minor'}});
  const xml = parseMusicXml(update.document.xml), edited = xml.getElementById('lower')!;
  assert.equal(xml.getElementsByTagNameNS('urn:test','duration')[0]!.textContent,'123');
  assert.equal(edited.getAttributeNS('urn:test','color'),'blue'); assert.equal(edited.getElementsByTagNameNS('urn:test','payload').length,1);
  assert.deepEqual(updated.notes,index.notes);
  assert.deepEqual(await exportScoreMidi(update.document), await exportScoreMidi(source));
  const deleted = await editor.apply([{type:'delete-declaration',declarationId:'lower'}],2);
  assert.deepEqual(inspectScoreDocument(deleted.document).declarations.filter(d=>d.kind==='key-signature').map(d=>d.id),['global']);
  assert.equal((await editor.undo(3)).xml,update.document.xml);
  assert.deepEqual(inspectScoreDocument(importScoreDocument(update.document.xml)),updated);
});

test('positioned clefs preserve or explicitly remove octave changes and reject unsupported imported forms', async () => {
  const source = score(`<measure number="1"><attributes><clef><sign>TAB</sign><line>5</line></clef><key id="nontraditional"><key-step>F</key-step><key-alter>0.5</key-alter></key></attributes>${note('n','G','1')}</measure>`);
  const editor = await createScoreEditor(source);
  assert.ok(inspectScoreDocument(source).declarations.every(d=>d.value===null));
  await assert.rejects(editor.apply([key(pos(0,'0',null),1)],0));
  await assert.rejects(editor.apply([{type:'set-clef',partId:'P',staff:1,measureIndex:0,offset:'1',clef:'bass'}],0));
  assert.deepEqual(editor.snapshot(), source);
  const pitched = await createScoreEditor(initial());
  const clef = {type:'set-clef' as const,partId:'P',staff:1,measureIndex:0,offset:'1',clef:'tenor' as const};
  const inserted = await pitched.apply([{...clef,octaveChange:-1}],0);
  const id = inserted.declarationSelection!;
  assert.ok(id);
  const updated = await pitched.apply([{...clef,clef:'alto',declarationId:id}],1);
  assert.deepEqual(inspectScoreDocument(updated.document).declarations.find(d=>d.id===id)?.value,{clef:'alto',octaveChange:-1});
  const reset = await pitched.apply([{...clef,octaveChange:0,declarationId:id}],2);
  assert.equal(parseMusicXml(reset.document.xml).getElementById(id)!.getElementsByTagName('clef-octave-change').length,0);
  await assert.rejects(pitched.apply([{...clef,offset:'3/2',declarationId:id}],3));
});

test('canonical admission pairs exact clef coordinates and bounds octave changes, accidental counts, modes and scopes', () => {
  const clef = { type:'set-clef',partId:'P',clef:'alto',staff:1 }, k = key(pos(0,'1/3',null),-7);
  for (const command of [k,{...clef,measureIndex:0,offset:'1/3',octaveChange:-2}]) assert.deepEqual(parseScoreEdits([command]),[command]);
  for (const command of [{...clef,measureIndex:0},{...clef,offset:'1'},{...clef,octaveChange:3},{...k,staff:0},{...k,fifths:8},{...k,mode:'dorian'}]) assert.throws(()=>parseScoreEdits([command]));
});

test('project aliases deduplicate equal positions, reject conflicts atomically, and address the selected occurrence', async () => {
  const source = initial(), project = appendScoreSource(source,source);
  project.occurrences.push({...project.occurrences[0]!,id:'again'});
  const editor = await createScoreOwnerEditor(project);
  const index = inspectScoreDocument(editor.documentView()), first = index.parts[0]!.id, again = index.parts[2]!.id;
  const a = key(pos(0,'1/2',2,first),3), b = key(pos(0,'2/4',2,again),3);
  await assert.rejects(editor.apply([a,{...b,fifths:4}],0),/same source item/);
  assert.deepEqual(editor.snapshot(),project);
  const result = await editor.apply([a,b,key(pos(1,'1/2',2,again),-1)],0);
  const projected = inspectScoreDocument(editor.documentView()).declarations;
  assert.equal(projected.find(d=>d.id===result.declarationSelection)?.partId,again);
  const sourceIndex = inspectScoreDocument(result.document.version===3 ? result.document.sources[0]!.document : result.document);
  assert.equal(sourceIndex.declarations.filter(d=>d.kind==='key-signature' && d.offset==='1/2').length,2);
  const ids = [first,again].map(part=>projected.find(d=>d.partId===part && d.offset==='1/2' && d.measureIndex===0)!.id);
  const moved = await editor.apply(ids.map((id,i)=>({type:'move-declaration',declarationId:id,position:pos(1,'1',1,[first,again][i]!)})),1);
  assert.equal(inspectScoreDocument(editor.documentView()).declarations.find(d=>d.id===moved.declarationSelection)?.offset,'1');
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(moved.document))),{...moved.document,revision:0});
});

test('key context inherits the last applicable staff or part declaration and retains unsupported signatures', async () => {
  const {effectiveScoreDeclaration} = await import('../../src/score/declaration-index.js');
  const source = score(`<measure number="1"><attributes><staves>2</staves><key id="both"><fifths>0</fifths></key></attributes>
    <forward><duration>2</duration></forward><attributes><key number="2" id="lower"><fifths>3</fifths></key></attributes>
    <backup><duration>1</duration></backup><attributes><key id="wide"><fifths>1</fifths></key></attributes></measure>
    <measure number="2"><attributes><key id="unusual"><key-step>C</key-step><key-alter>0.5</key-alter></key></attributes>
    <forward><duration>1</duration></forward></measure>`);
  const view = inspectScoreDocument(source);
  const at = (measureIndex: number,offset:string,staff:number) => effectiveScoreDeclaration(view.declarations,'key-signature',{partId:'P',measureIndex,offset,staff});
  assert.equal(at(0,'0',2)?.id,'both');
  assert.equal(at(0,'3/2',2)?.id,'wide');
  assert.equal(at(0,'2',1)?.id,'wide');
  assert.equal(at(0,'2',2)?.id,'lower');
  assert.equal(at(1,'0',2)?.id,'unusual'); assert.equal(at(1,'0',2)?.value,null);
});

test('portable projects admit old missing declaration identities while observing source-authored identities and externally edited values', () => {
  const project = appendScoreSource(initial(), initial());
  const raw = parseMusicXml(project.sources[0]!.document.xml,true);
  raw.getElementsByTagName('time')[0]!.removeAttribute('id');
  project.sources[0]!.document.xml = serializeMusicXml(raw);
  const portable = parseMusicXml(unversionedProjectEnvelope(exportScoreOwnerXml(project)),true);
  portable.getElementsByTagName('time')[0]!.removeAttribute('id');
  const reopen = () => importPortableScore(importScoreDocument(serializeMusicXml(portable)));
  assert.equal(reopen().version,3);
  portable.getElementsByTagName('fifths')[0]!.textContent = '4';
  const externallyEdited = reopen(); assert.equal(externallyEdited.version,1);
  assert.deepEqual(inspectScoreDocument(externallyEdited).declarations[0]?.value,{fifths:4,mode:null});
});

test('positioning a declaration in an empty measured bar preserves its inferred duration and inherited units', async () => {
  const original = score('<measure number="1"><attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes></measure><measure number="2">' + note('n','C','1') + '</measure>');
  const editor = await createScoreEditor(original);
  const {document,declarationSelection:id} = await editor.apply([key(pos(0,'3/2',null),-2)],0);
  const after = inspectScoreDocument(document);
  assert.equal(after.declarations.find(d=>d.id===id)?.offset,'3/2');
  assert.deepEqual(after.parts, inspectScoreDocument(original).parts);
  assert.deepEqual(after.notes, inspectScoreDocument(original).notes);
});

test('crop context is inspectable, while positioned creation routes to the real source offset and preserves Clip data', async () => {
  const {importClipScore} = await import('../../src/score/clip-source.js');
  const {scorePerformanceView} = await import('../../src/score/performance-groups.js');
  const {indexScoreView} = await import('../../src/score/document.js');
  const imported = await importClipScore([{pitch:60,startTime:0,duration:4,velocity:83}],{title:'Take',sourceEndBeat:4});
  const owned = scorePerformanceView(imported.document);
  const editor = await createScoreOwnerEditor({format:'score-project',version:3,revision:0,title:'Crop',sources:[{id:'take',document:owned}],
    occurrences:[{id:'crop',sourceId:'take',sourceStart:'1',sourceEnd:'3'}]});
  const {view} = indexScoreView(editor.documentView(),true);
  const inherited = view.declarations.find(d=>d.kind==='clef' && d.generated);
  assert.ok(inherited);
  await assert.rejects(editor.apply([{type:'delete-declaration',declarationId:inherited.id}],0));
  const partId = view.parts[0]!.id;
  const result = await editor.apply([key(pos(0,'1/2',null,partId),-4)],0);
  assert.ok(result.declarationSelection);
  const local = editor.leaf('take');
  assert.deepEqual(inspectScoreDocument(local).declarations.find(d=>d.kind==='key-signature' && d.offset==='3/2')?.value,{fifths:-4,mode:'minor'});
  assert.deepEqual(scorePerformanceView(local),{...owned,xml:local.xml,revision:local.revision});
  assert.deepEqual(await exportScoreMidi(local),await exportScoreMidi(imported.document));
  const selectedId = result.declarationSelection!;
  const moved = await editor.apply([{type:'move-declaration',declarationId:selectedId,position:pos(0,'1',null,partId)}],1);
  assert.equal(moved.declarationSelection,selectedId);
  await assert.rejects(editor.apply([key(pos(0,'5/2',null,partId),2)],2));
});

test('divisions normalization for a positioned key preserves the exported MIDI endpoint of a numeric Fine', async () => {
  const {parseMidiPerformance, performanceNotes} = await import('../../src/score/midi-performance.js');
  const endpoint = async (document: Parameters<typeof exportScoreMidi>[0]) => {
    const midi = parseMidiPerformance(await exportScoreMidi(document));
    return performanceNotes(midi).map(note => [note.pitch,note.startTick / midi.ticksPerQuarterNote,note.endTick / midi.ticksPerQuarterNote]);
  };
  for (const [units,fine,expectedEnd] of [[1,'3.5',3.5],[4,'14',3.5],[1,'yes',1]] as const) {
    const source = score(`<measure number="1"><attributes><divisions>${units}</divisions></attributes>
      <note id="n"><pitch><step>C</step><octave>4</octave></pitch><duration>${units}</duration><voice>1</voice></note>
      <direction><direction-type><words>Fine</words></direction-type><voice>1</voice><sound fine="${fine}"/></direction></measure>`);
    assert.deepEqual(await endpoint(source),[[60,0,expectedEnd]]);
    const {document} = await (await createScoreEditor(source)).apply([key(pos(0,'1/3',null),2)],0);
    assert.deepEqual(await endpoint(document),[[60,0,expectedEnd]]);
    if (fine === 'yes') assert.equal(parseMusicXml(document.xml).getElementsByTagName('sound')[0]!.getAttribute('fine'),'yes');
  }
});

test('a key at a truncated right edge rejects the whole project batch on ordinary and repeated crops', async () => {
  const {indexScoreView} = await import('../../src/score/document.js');
  const {scorePerformanceView} = await import('../../src/score/performance-groups.js');
  for (const repeat of [false,true]) {
    const source = score(`<measure number="1">${repeat ? '<barline location="left"><repeat direction="forward"/></barline>' : ''}
      ${note('n','C','1')}${repeat ? '<barline location="right"><repeat direction="backward"/></barline>' : ''}</measure>`);
    const editor = await createScoreOwnerEditor({format:'score-project',version:3,revision:0,title:'Visits',sources:[{id:'take',document:scorePerformanceView(source)}],
      occurrences:[{id:'crop',sourceId:'take',sourceStart:repeat ? '0' : '1',sourceEnd:repeat ? '6' : '3'}]});
    const before = editor.snapshot(), view = indexScoreView(editor.documentView(),true).view, part = view.parts[0]!;
    const last = part.measures.length - 1;
    assert.equal(part.measures[last]!.duration,'2');
    const target = (offset:string) => key(pos(last,offset,null,part.id),2);
    await assert.rejects(editor.apply([target('1'),target('2')],0),/within the measure/);
    assert.deepEqual(editor.snapshot(),before);
    const valid = await editor.apply([target('1')],0);
    const updated = indexScoreView(editor.documentView(),true).view;
    assert.equal(updated.declarations.find(d => d.id === valid.declarationSelection)?.measureIndex,last);
    if (repeat) {
      const boundary = await editor.apply([key(pos(0,'4',null,part.id),4)],1);
      assert.equal(indexScoreView(editor.documentView(),true).view.declarations.find(d=>d.id===boundary.declarationSelection)?.offset,'4');
      assert.equal(boundary.document.version,3);
      const {projectNotation} = await import('../../src/score/project-notation.js');
      const projection = projectNotation(boundary.document);
      const sourceId = inspectScoreDocument(editor.leaf('take')).declarations.find(d=>d.kind==='key-signature' && d.offset==='4')!.id;
      assert.equal(projection.displayId('crop',sourceId,0,true),boundary.declarationSelection);
      assert.equal(projection.displayId('crop',sourceId,1,true),undefined);
    }
  }
});

test('an uncropped project keeps the declaration at the authored end of its source measure', async () => {
  const source = score(`<measure number="1">${note('n','C','1')}</measure>`);
  const project = appendScoreSource(source,source), editor = await createScoreOwnerEditor(project);
  const part = inspectScoreDocument(editor.documentView()).parts[0]!;
  const result = await editor.apply([key(pos(0,'4',null,part.id),-1)],0);
  const declaration = inspectScoreDocument(editor.documentView()).declarations.find(d=>d.id===result.declarationSelection);
  assert.deepEqual([declaration?.partId,declaration?.measureIndex,declaration?.offset],[part.id,0,'4']);
});
