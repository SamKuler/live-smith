import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { parseMidi } from 'midi-file';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { exportScoreOwnerXml, importPortableScore, type ScoreOwnerDocument } from '../../src/score/project.js';
const leaf=(body:string)=>importScoreDocument('<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Lead</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'+body+'</measure></part></score-partwise>');
const note='<note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>';
async function midi(doc:ScoreOwnerDocument) {
  const m=parseMidi(await exportScoreMidi(doc)),ppq=m.header.ticksPerBeat!;
  const events=m.tracks.flatMap(track=>{let tick=0;return track.map(e=>({...e,at:new Fraction(tick+=e.deltaTime,ppq).toFraction()}));});
  return { notes:events.flatMap(e=>e.type==='noteOn'||e.type==='noteOff'?[[e.type,e.noteNumber,e.at]]:[]),
    markers:events.flatMap(e=>e.type==='marker'?[[Buffer.from(e.text,'latin1').toString('utf8'),e.at]]:[]), end:events.filter(e=>e.type==='endOfTrack').map(e=>e.at).sort() };
}
test('one section on the second played pass unfolds its written rehearsal and retains the original note playback',async()=>{
  const source=leaf('<barline location="left"><repeat direction="forward"/></barline><direction><direction-type><rehearsal>A</rehearsal></direction-type></direction>'+note+'<barline location="right"><repeat direction="backward" times="2"/></barline>');
  const editor=await createScoreOwnerEditor(source), original=await midi(source);
  const result=await editor.apply([{type:'add-section',at:'6',text:'副歌'}],0);
  const actual=await midi(result.document);
  assert.deepEqual(actual.notes,original.notes); assert.deepEqual(actual.markers,[['副歌','6']]);
  const marks=inspectScoreDocument(editor.documentView()).annotations.filter(a=>a.kind==='rehearsal').map(a=>[a.text,a.at]);
  assert.deepEqual(marks.sort((a,b)=>new Fraction(a[1]!).compare(b[1]!)),[['A','0'],['A','4'],['副歌','6']]);
  const copy=importPortableScore(importScoreDocument(exportScoreOwnerXml(result.document)));
  assert.equal(copy.version,3); assert.deepEqual(await midi(copy),actual);
  assert.deepEqual(await midi(await editor.undo(1)),original);
  assert.deepEqual(await midi(await editor.redo(2)),actual);
});
test('make-time sections use the performed clock and leave a notation-only microtone recoverable',async()=>{
  const source=leaf('<note><grace make-time="2"/><pitch><step>D</step><octave>4</octave></pitch><type>eighth</type></note>'+note);
  const editor=await createScoreOwnerEditor(source), before=await midi(source);
  const result=await editor.apply([{type:'add-section',at:'5/2',text:'Entry'}],0);
  const after=await midi(result.document);assert.deepEqual(after.notes,before.notes);assert.deepEqual(after.markers,[['Entry','5/2']]);
  assert.equal(inspectScoreDocument(editor.documentView()).annotations.find(a=>a.kind==='rehearsal')!.at,'2');
  await assert.rejects(editor.apply([{type:'add-section',at:'1/4',text:'Inside grace'}],1),/without a written position/);
  assert.equal(editor.snapshot().revision,1);
  const micro=await createScoreOwnerEditor(leaf(note.replace('<octave>','<alter>0.5</alter><octave>')));
  const marked=await micro.apply([{type:'add-section',at:'1/3',text:'Cue'}],0);
  assert.equal(inspectScoreDocument(micro.documentView()).notes.find(n=>n.kind==='pitched')?.pitch?.alter,.5);
  const restored=importPortableScore(importScoreDocument(exportScoreOwnerXml(marked.document)));assert.equal(restored.version,3);
  assert.deepEqual(restored.sections,marked.document.version===3?marked.document.sections:undefined);
  await assert.rejects(exportScoreMidi(restored),/pitch/i);
});

test('numeric Fine preserves the selected point and actual sounding tail in native and plain MusicXML, with and without following music',async()=>{
  const half=(id:string,s:string)=>'<note id="'+id+'"><pitch><step>'+s+'</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>half</type></note>';
  const source=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Solo</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>2</divisions></attributes>'+half('C','C')+'<sound fine="6"/></measure><measure number="2">'+half('D','D')+'<sound dacapo="yes"/></measure></part></score-partwise>');
  for (const after of [false,true]) {
    const {appendScoreSource}=await import('../../src/score/project.js');
    const input=after ? appendScoreSource(source,leaf(note.replace('<step>C</step>','<step>G</step>'))) : source;
    const editor=await createScoreOwnerEditor(input);
    if (input.version===3) await editor.apply([{type:'move-occurrence',occurrenceId:input.occurrences[1]!.id,at:'8'}],0);
    const before=await midi(editor.snapshot());
    const result=await editor.apply([{type:'add-section',at:'5',text:'First'},{type:'add-section',at:'13/2',text:'Second'}],editor.snapshot().revision);
    const plain=importScoreDocument(editor.documentView().xml);
    assert.deepEqual(inspectScoreDocument(plain).annotations.filter(a=>a.kind==='rehearsal').map(a=>a.position.offset).sort(),['2/3','5/3']);
    assert.deepEqual((await midi(result.document)).notes,before.notes);
    const read=await midi(plain); assert.deepEqual([...read.notes].sort(),[...before.notes].sort());
    assert.equal(Math.max(...read.end.map(s=>new Fraction(s).valueOf())),Math.max(...before.end.map(s=>new Fraction(s).valueOf())));
    const portable=importPortableScore(importScoreDocument(exportScoreOwnerXml(result.document)));
    assert.equal(portable.version,3);assert.deepEqual((await midi(portable)).notes,before.notes);
  }
});
