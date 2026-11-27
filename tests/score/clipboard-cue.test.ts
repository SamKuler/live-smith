import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi, writeMidi } from 'midi-file';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { prepareScoreClipboard } from '../../src/score/clipboard-fragment.js';
import { indexMusicXml } from '../../src/score/index.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore } from '../../src/score/project.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { importScoreFile } from '../../src/score/files.js';
import type { ScoreDocument } from '../../src/score/types.js';

function score(name: string, bars: string[], setup = '', instruments = '') {
  return importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>' + name + '</part-name>' + instruments +
    '</score-part></part-list><part id="P">' + bars.map((body, i) => '<measure number="' + (i+1) + '">' + (i ? '' :
    '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>' + setup + '</attributes>') + body + '</measure>').join('') + '</part></score-partwise>');
}
const rest = (id: string, voice = '1', staff = 1) => '<note id="' + id + '"><rest measure="yes"/><duration>4</duration><voice>' + voice + '</voice><staff>' + staff + '</staff></note>';
const note = (id: string, step: string, duration: number, tie = '', chord = '', extra = '') => '<note id="' + id + '">' + chord +
  '<pitch><step>' + step + '</step><octave>4</octave></pitch><duration>' + duration + '</duration>' + (tie ? '<tie type="' + tie + '"/>' : '') +
  extra + '<voice>1</voice><type size="full">' + (duration === 4 ? 'whole' : 'quarter') + '</type>' +
  (tie ? '<notations><tied type="' + tie + '"/></notations>' : '') + '</note>';
const flute = score('Flute &amp; Piccolo', [note('a','C',4,'start'),note('b','C',1,'stop')]);
const clarinet = '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>';
const base = {partId:'P',staff:1,voice:'1',measureIndex:0,offset:'0'};
const index = (doc: ScoreDocument) => indexMusicXml(parseMusicXml(doc.xml));
const music = async (doc: ScoreDocument) => {
  const file = parseMidi(await exportScoreMidi(doc));
  return file.tracks.flatMap(track => {
  let tick = 0;
  return track.flatMap(event => {
    tick += event.deltaTime;
    if (!('channel' in event)) return [];
    const { deltaTime: _delta, ...data } = event;
    return [{ beat: tick / file.header.ticksPerBeat!, ...data }];
  });
  });
};
const clipboard = (document: ScoreDocument, ids: string[], anchor = ids[0]!) => prepareScoreClipboard(document, ids, anchor).text;

test('one overlay preserves explicit rests, synthesizes the empty staff, transposes a reverse-anchored tie and protects the redo chain', async () => {
  const doc = score('Clarinet', [rest('main'),'',note('own','E',4)], clarinet);
  const editor = await createScoreEditor(doc), text = clipboard(flute,['b']);
  const target = {...base,measureIndex:1};
  const pasted = await editor.pasteClipboard(text,target,undefined,0,{},{}), after = index(pasted.document);
  const cue = [...after.notes.values()].filter(n => n.view.kind === 'pitched' && n.view.cue);
  assert.deepEqual(cue.map(n=>[n.view.measureIndex,n.view.voice,n.view.pitch?.step,n.view.midiPitch,n.view.duration,child(n.element,'type')?.hasAttribute('size'),
    childElements(n.element,'tie').length,child(child(n.element,'notations')!,'tied')?.getAttribute('type')]), [[0,'2','D',60,'4',false,0,'start'],[1,'2','D',60,'1',false,0,'stop']]);
  assert.equal(pasted.selection[0],cue[1]!.view.id);
  assert.equal(after.notes.get('main')!.view.cue,false);
  assert.deepEqual(after.view.notes.filter(n=>n.kind==='rest' && n.voice==='1').map(n=>[n.measureIndex,n.duration]),[[0,'4'],[1,'4']]);
  assert.ok(after.view.notes.filter(n=>n.voice==='2' && n.kind==='rest').every(n=>n.cue));
  const label = after.view.annotations.find(a=>a.kind==='words')!;
  assert.ok(label.kind==='words');
  assert.equal(label.text,'Flute & Piccolo');
  assert.deepEqual([label.position.offset,label.position.measureIndex,label.position.voice,label.position.staff],['0',0,'2',1]);
  assert.equal(after.notes.get('own')!.element.toString(),index(doc).notes.get('own')!.element.toString());
  assert.deepEqual(await music(pasted.document),await music(doc));
  assert.deepEqual((await projectScoreNotes(pasted.document)).notes,(await projectScoreNotes(doc)).notes);
  assert.equal((await editor.undo(1)).xml,doc.xml);
  await assert.rejects(editor.pasteClipboard(text,base,undefined,2,{},{}),/existing destination measures/);
  const conditional = importScoreDocument(flute.xml.replace('<tie type="start"','<tie time-only="1" type="start"'));
  const unsafe = clipboard(conditional,['a']);
  assert.throws(()=>editor.inspectClipboard(unsafe,target,undefined,2,{},{}),/tie/);
  await assert.rejects(editor.pasteClipboard(unsafe,target,undefined,2,{},{}),/tie/);
  assert.equal(editor.snapshot().xml,doc.xml); assert.equal(editor.canRedo,true);
  const controller = new AbortController();
  const pending = editor.pasteClipboard(text,target,undefined,2,{signal:controller.signal},{});
  controller.abort();
  await assert.rejects(pending, { name:'AbortError' });
  assert.equal(editor.canRedo,true);
  const redone = await editor.redo(2);
  assert.equal(redone.xml,pasted.document.xml);
  const reopened = importPortableScore(importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(redone))), 'part.mxl'));
  assert.ok(reopened.version !== 3);
  const editing = await createScoreEditor(reopened);
  const sounded = await editing.apply([{type:'set-cue',noteId:cue[0]!.view.id,enabled:false},{type:'set-pitch',noteId:cue[0]!.view.id,pitch:{step:'F',octave:4}},
    {type:'set-duration',noteIds:[cue[0]!.view.id],duration:{value:'half',dots:0}}],reopened.revision);
  assert.ok((await projectScoreNotes(sounded.document)).notes.some(n=>n.pitch===63 && n.end.sub(n.start).equals(2)));
});

test('destination staff, arbitrary voice names, chords, rests and declared instruments stay independent', async () => {
  const definition = (id:string) => '<score-instrument id="' + id + '"><instrument-name>' + id + '</instrument-name></score-instrument>';
  const phrase = score(' ',['<note id="lead"><rest/><duration>1</duration><voice>1</voice></note>' + note('low','C',1,'','','<instrument id="fl"/>') + note('high','G',1,'','<chord/>','<instrument id="fl"/>')],'',definition('fl'));
  const text = clipboard(phrase,['lead','low','high']);
  const doc = score('Piano',[rest('top') + '<direction><direction-type><words>Entrance</words></direction-type><voice>1</voice><staff>2</staff></direction>' +
    '<direction><direction-type><words>Player</words></direction-type><voice>alto</voice><staff>2</staff></direction>'], '<staves>2</staves>', definition('keys') + definition('celesta'));
  const target = {...base,staff:2,voice:'2'};
  const editor = await createScoreEditor(doc);
  const inspect = editor.inspectClipboard(text,target,undefined,0,{},{});
  assert.equal(inspect.cue!.voice,'3'); assert.equal(inspect.cue!.label,''); assert.equal(inspect.lanes[0]!.instrumentRequired,true);
  for (const cue of [{},{label:'Winds'},{label:'Winds',instrumentId:'fl'}]) await assert.rejects(editor.pasteClipboard(text,target,undefined,0,{},cue));
  const pasted = await editor.pasteClipboard(text,target,undefined,0,{}, {label:'Winds',instrumentId:'celesta'});
  const after = index(pasted.document);
  const pitched = [...after.notes.values()].filter(n=>n.view.kind==='pitched');
  assert.deepEqual(pitched.map(n=>[n.view.staff,n.view.voice,n.view.at,n.view.cue,child(n.element,'instrument')?.getAttribute('id')]),[[2,'3','1',true,'celesta'],[2,'3','1',true,'celesta']]);
  assert.equal(pitched.filter(n=>n.view.chord).length,1);
  const main = [...after.notes.values()].find(n=>n.view.voice==='2' && n.view.staff===2)!;
  assert.ok(main.view.id); assert.equal(main.view.cue,false); assert.equal(child(main.element,'rest')!.getAttribute('measure'),'yes');
  assert.equal(after.notes.get('top')!.view.staff,1);
  const mark = after.view.annotations.find(a=>a.kind==='words' && a.text==='Winds')!;
  assert.equal(mark.position.offset,'1');
  const implicit = score('Piano',[note('musician','E',4)]);
  const native = await (await createScoreEditor(implicit)).pasteClipboard(text,base,undefined,0,{}, {label:'Flutes'});
  assert.equal(index(native.document).notes.get('musician')!.element.toString(),index(implicit).notes.get('musician')!.element.toString());
});

test('cue staff eligibility follows the half-open written bar, including its generated rests', async () => {
  const tab = '<attributes><clef><sign>TAB</sign><line>5</line></clef></attributes>';
  const doc = score('Principal',[note('main','E',4) + tab, note('next','F',4)]);
  const editor = await createScoreEditor(doc), text = clipboard(score('Flute',[note('cue','C',1)]),['cue']);
  assert.equal(editor.inspectClipboard(text,base,undefined,0,{},{}).cue?.voice,'2');
  const added = await editor.pasteClipboard(text,base,undefined,0,{},{});
  const view = inspectScoreDocument(added.document);
  assert.deepEqual(view.notes.filter(n=>n.kind==='pitched' && n.cue).map(n=>[n.measureIndex,n.at,n.duration]),[[0,'0','1']]);
  assert.ok(view.notes.some(n=>n.kind==='rest' && n.cue && n.measureIndex===0));
  assert.equal(view.notes.find(n=>n.id==='next')!.cue,false);
  assert.equal((await editor.undo(1)).xml,doc.xml);
  const crossBar = clipboard(score('Flute',[note('long','C',4)]),['long']);
  for (const [data, destination] of [[text,{...base,measureIndex:1}],[crossBar,{...base,offset:'1'}]] as const) {
    assert.throws(()=>editor.inspectClipboard(data,destination,undefined,2,{},{}),/native pitched/);
    await assert.rejects(editor.pasteClipboard(data,destination,undefined,2,{},{}),/native pitched/);
  }
  const midBar = await createScoreEditor(score('Principal',[note('first','E',1) + tab + note('last','F',1)]));
  assert.throws(()=>midBar.inspectClipboard(text,base,undefined,0,{},{}),/native pitched/);
  assert.equal(editor.snapshot().revision,2);
  assert.equal((await editor.redo(2)).xml,added.document.xml);
});

test('cue inspection and paste require a complete tuplet in the independent voice', async () => {
  const ratio = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  const members = ['C','D','E'].map((step,i) => {
    const bracket = i===1 ? '' : '<notations><tuplet type="' + (i===0 ? 'start' : 'stop') + '"/></notations>';
    return '<note id="trip' + i + '"><pitch><step>' + step + '</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type>' + ratio + bracket + '</note>';
  });
  const source = score('Flutes',['<attributes><divisions>3</divisions></attributes>' + members.join('')]);
  const editor = await createScoreEditor(score('Main',[note('own','F',4)]));
  const complete = clipboard(source,['trip0','trip1','trip2']);
  assert.equal(editor.inspectClipboard(complete,base,undefined,0,{},{}).cue?.voice,'2');
  const added = await editor.pasteClipboard(complete,base,undefined,0,{},{});
  const pitches = [...index(added.document).notes.values()].filter(n=>n.view.kind==='pitched' && n.view.cue);
  assert.deepEqual(pitches.map(n=>[n.view.pitch!.step,n.view.at,n.view.duration]),[['C','0','1/3'],['D','1/3','1/3'],['E','2/3','1/3']]);
  assert.deepEqual(pitches.flatMap(n=>childElements(n.element,'notations').flatMap(layer=>childElements(layer,'tuplet').map(mark=>mark.getAttribute('type')))),['start','stop']);
  const baseline = await editor.undo(1);
  const partial = clipboard(source,['trip0']);
  assert.throws(()=>editor.inspectClipboard(partial,base,undefined,2,{},{}),/complete tuplet/);
  await assert.rejects(editor.pasteClipboard(partial,base,undefined,2,{},{}),/complete tuplet/);
  assert.deepEqual(editor.snapshot(),baseline);
  assert.equal((await editor.redo(2)).xml,added.document.xml);
});

test('inspection and paste reject incompatible destinations, source lanes and timing intents without publishing', async () => {
  const text = clipboard(flute,['a']);
  for (const setup of ['<clef><sign>TAB</sign><line>5</line></clef>', '<staff-details><staff-type>alternate</staff-type></staff-details>']) {
    const editor = await createScoreEditor(score('Other',['',''],setup));
    assert.throws(()=>editor.inspectClipboard(text,base,undefined,0,{},{}),/native pitched/);
    await assert.rejects(editor.pasteClipboard(text,base,undefined,0,{},{}),/native pitched/);
    assert.equal(editor.canUndo,false);
  }
  const editor = await createScoreEditor(score('Main',['','']));
  const two = score('Duet',[note('x','C',1) + '<backup><duration>1</duration></backup>' + note('y','D',1).replace('<voice>1','<voice>solo')]);
  for (const bad of [clipboard(two,['x','y']),clipboard(score('Rest',[rest('r')]),['r'])]) {
    assert.throws(()=>editor.inspectClipboard(bad,base,undefined,0,{},{}),/pitched notes from one/);
    await assert.rejects(editor.pasteClipboard(bad,base,undefined,0,{},{}),/pitched notes from one/);
  }
  await assert.rejects(editor.pasteClipboard(text,{...base,insertion:{scope:'score'}},undefined,0,{},{}),/independent voice/);
  assert.throws(()=>editor.inspectClipboard(text,base,[{lane:'lane-1',to:base}],0,{},{}),/independent voice/);
  assert.equal(editor.snapshot().revision,0);
});

test('copied Clip expression returns after unmuting; MIDI endpoints, controls and destination routing survive the overlay', async () => {
  const captured = (await importClipScore([{pitch:65,startTime:6,duration:1,velocity:87}],{title:'Principal',grid:'1/16'})).document;
  const phrase = (await importClipScore([{pitch:60,startTime:3.01,duration:1.98,velocity:71,probability:0.8,velocityDeviation:2}],{title:'Flute',grid:'1/16'})).document;
  const attack = inspectScoreDocument(phrase).notes.find(n=>n.kind==='pitched')!;
  const editor = await createScoreEditor(captured), partId = inspectScoreDocument(captured).parts[0]!.id;
  const linked = (doc: ScoreDocument) => projectLinkedClip(doc,scorePerformanceView(captured).groups[0]!.id,partId);
  const result = await editor.pasteClipboard(clipboard(phrase,[attack.id]),{...base,partId,offset:'3'},undefined,0,{}, {});
  const added = (await linked(result.document)).filter(n=>n.muted);
  assert.deepEqual(added.map(n=>[n.pitch,n.velocity,n.probability,n.velocityDeviation]),[[60,71,0.8,2]]);
  assert.ok(Math.abs(added[0]!.startTime-3.01)<1e-9 && Math.abs(added[0]!.duration-1.98)<1e-9);
  assert.deepEqual((await linked(result.document)).filter(n=>!n.muted),await linked(captured));
  assert.deepEqual(await music(result.document),await music(captured));
  const normal = await editor.apply([{type:'set-cue',noteId:result.selection[0]!,enabled:false}],1);
  assert.ok((await linked(normal.document)).some(n=>!n.muted && n.pitch===60 && n.probability===0.8));
  const smf = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:100},tracks:[[
    {type:'programChange',deltaTime:0,channel:3,programNumber:55},{type:'controller',deltaTime:0,channel:3,controllerType:1,value:67},
    {type:'noteOn',deltaTime:0,channel:3,noteNumber:65,velocity:78},{type:'noteOff',deltaTime:400,channel:3,noteNumber:65,velocity:33},{type:'endOfTrack',deltaTime:0}]]}));
  const decoded = (await importMidiScore(smf,{title:'Principal'})).document;
  const midi = await createScoreEditor(decoded), part = inspectScoreDocument(decoded).parts[0]!.id;
  const placed = await midi.pasteClipboard(clipboard(phrase,[attack.id]),{...base,partId:part},undefined,0,{}, {});
  assert.deepEqual(await music(placed.document),await music(decoded));
});

test('project inspection resolves repeated cropped occurrences and enforces named-part membership before native confirmation', async () => {
  const doc = score('Clarinet',[rest('main'),rest('next')],clarinet);
  const project = appendScoreSource(doc,doc);
  const occurrence = project.occurrences[1]!;
  Object.assign(occurrence,{sourceStart:'1',sourceEnd:'3',repeatFrom:'1',playLength:'4'});
  const display = projectNotation(project);
  const visible = display.displayId(occurrence.id,'P')!, hidden = display.displayId(project.occurrences[0]!.id,'P')!;
  project.layouts = [{id:'clarinet',name:'Clarinet',partIds:[visible]}];
  const editor = await createScoreOwnerEditor(project);
  const text = clipboard(score('Flute',[note('c','C',1)]),['c']);
  const pos = display.measures.display(occurrence.id + ':1',visible,0,'2');
  assert.ok(pos);
  const target = {...base,...pos,partId:visible};
  const result = editor.inspectClipboard(text,target,undefined,0,{layoutId:'clarinet'},{}).cue!.source!;
  assert.equal(result.sourceId,occurrence.sourceId); assert.deepEqual(result.position,{...base,offset:'2'});
  assert.throws(()=>editor.inspectClipboard(text,{...target,partId:hidden},undefined,0,{layoutId:'clarinet'},{}),/visible/);
  await assert.rejects(editor.pasteClipboard(text,target,undefined,0,{layoutId:'clarinet'},{}),/source/);
  await assert.rejects(editor.pasteClipboard(text,result.position,undefined,0,{layoutId:'clarinet',sourceId:result.sourceId},{}),/source or a score layout/);
  const pasted = await editor.pasteClipboard(text,result.position,undefined,0,{sourceId:result.sourceId},{});
  assert.ok(pasted.document.version===3);
  assert.deepEqual(pasted.document.sources[0],project.sources[0]);
  const cues = inspectScoreDocument(editor.documentView(undefined,undefined,'clarinet')).notes.filter(n=>n.cue && n.kind==='pitched');
  assert.equal(cues.length,2);
  const named = importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(pasted.document,'clarinet'))),'part.mxl');
  assert.deepEqual(inspectScoreDocument(named).parts.map(p=>p.id),[visible]);
  const full = importPortableScore(importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(pasted.document))),'full.mxl'));
  assert.ok(full.version===3); assert.deepEqual(full.sources.map(s=>s.document.xml),pasted.document.sources.map(s=>s.document.xml));
});
