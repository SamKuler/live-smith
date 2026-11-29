import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScoreEdits } from '../../src/score/commands.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { projectFromLeaf, exportScoreOwnerXml, importPortableScore } from '../../src/score/project.js';
import { importScoreFile } from '../../src/score/files.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { child, parseMusicXml } from '../../src/score/xml.js';

const key = '<key><fifths>1</fifths><mode>major</mode></key>';
const source = (keys = key, markings = '', transpose = '') => importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Clarinet</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions>${keys}<staves>2</staves>${transpose}</attributes>${markings}<note id="n"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type><staff>1</staff></note></measure></part></score-partwise>`);
const position = { partId: 'P', measureIndex: 0, offset: '1', staff: 1 };
const insert = (numeral: object, extra: object = {}, where = position) => ({ type: 'insert-annotation', annotation: { kind: 'harmony', position: where, placement: 'above', kindValue: 'minor', bass: null, degrees: [], numeral, ...extra } });
const change = (id: string, fields: object, chordIndex = 0) => ({ type: 'update-annotation', annotationId: id, change: { kind: 'harmony', chordIndex, ...fields } });
const harmonies = (doc: {xml: string}) => inspectScoreDocument(doc).annotations.filter(a => a.kind === 'harmony');
const frame = '<frame><frame-strings>6</frame-strings><frame-frets>4</frame-frets><frame-note><string>1</string><fret>1</fret><fingering>1</fingering></frame-note></frame>';
const native = '<harmony id="h" arrangement="horizontal"><numeral><numeral-root text="V">5</numeral-root></numeral><kind text="">major</kind><inversion text="6">1</inversion><numeral><numeral-root text="2" color="#FF0000"><![CDATA[2]]><x:mark xmlns:x="urn:analysis"/><!--root--></numeral-root></numeral><kind text="custom" font-style="italic">minor</kind><inversion text="orig">2</inversion><function>F</function><kind>major</kind>'+frame+'<staff>1</staff></harmony>';

test('author roman ii and V6 through public score commands with undo, redo and lossless files', async () => {
  const initial = source(), editor = await createScoreEditor(initial), midi = await exportScoreMidi(initial);
  await editor.apply(parseScoreEdits([insert({value:2}),insert({value:5}, {kindValue:'major', inversion:1},{...position,offset:'2'})]),0);
  const written = editor.snapshot(), marks = harmonies(written);
  assert.deepEqual(marks.map(h=>[h.position.offset,h.chords[0]!.symbol]).sort(), [['1','ii'],['2','V6']]);
  assert.equal(marks.find(h=>h.position.offset==='2')!.chords[0]!.inversion,1);
  assert.deepEqual(harmonies(importScoreFile(compressMusicXml(new TextEncoder().encode(written.xml)), 'roman.mxl')), marks);
  assert.deepEqual(await exportScoreMidi(written),midi);
  await editor.undo(written.revision); assert.equal(editor.snapshot().xml,initial.xml);
  await editor.redo(editor.snapshot().revision); assert.equal(editor.snapshot().xml,written.xml);
});

test('native group changes retain custom labels, frame, adjacent groups, extension attributes and history on invalid targets', async () => {
  const editor=await createScoreEditor(source(key,native)), old=editor.snapshot();
  await editor.apply(parseScoreEdits([change('h',{kindValue:'diminished'},1)]),0);
  assert.equal(editor.snapshot().xml,old.xml.replace('>minor</kind>','>diminished</kind>'));
  const baseline=editor.snapshot();
  await editor.apply(parseScoreEdits([change('h',{kindValue:'diminished',numeral:{value:2},inversion:2},1)]),baseline.revision);
  assert.equal(editor.snapshot().revision,baseline.revision);
  for(const cmd of [change('h',{numeral:{value:2}},4),change('h',{kindValue:'minor'},2),change('h',{symbol:'C'},1),change('h',{root:{step:'F',alter:0}},1)]){
    await assert.rejects(()=>editor.apply(parseScoreEdits([cmd]),baseline.revision));assert.deepEqual(editor.snapshot(),baseline);
  }
  for(const cmd of [insert({value:0}),insert({value:8}),insert({value:2,key:{fifths:0,mode:'dorian'}}),insert({value:2},{symbol:'C'}),change('h',{numeral:{value:3},root:{step:'C',alter:0}})]) assert.throws(()=>parseScoreEdits([cmd]));
});

test('inherit the encoded key only on its staff at its exact musical position', async () => {
  const scoped = key.replace('<key>','<key number="1">');
  const setup = '<forward><duration>2</duration></forward><attributes><key number="2"><fifths>-2</fifths><mode>minor</mode></key></attributes><backup><duration>2</duration></backup>';
  const editor=await createScoreEditor(source(scoped,setup));
  await assert.rejects(()=>editor.apply(parseScoreEdits([insert({value:7},{},{...position,staff:2})]),0),/local key/i);
  await editor.apply(parseScoreEdits([insert({value:7},{},{...position,offset:'2',staff:2})]),0);
  for(const signature of ['', '<key><key-step>C</key-step><key-alter>1</key-alter></key>', '<key><fifths>0</fifths></key>', '<key><fifths>0</fifths><mode>none</mode></key>']){
    const e=await createScoreEditor(source(signature,native));
    await assert.rejects(()=>e.apply(parseScoreEdits([insert({value:2})]),0),/local key/i);
    await e.apply(parseScoreEdits([change('h',{inversionText:'six'})]),0);
    const added=await e.apply(parseScoreEdits([insert({value:2,key:{fifths:2,mode:'harmonic minor'}})]),e.snapshot().revision);
    await assert.rejects(()=>e.apply(parseScoreEdits([change(added.annotationSelection!,{numeral:{key:null}})]),e.snapshot().revision),/local key/i);
  }
});

test('concert local keys and bass share the native owner across repeated aliases and portable layout export', async () => {
  const leaf=source(key,native,'<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>'), p=projectFromLeaf(leaf), occ=p.occurrences[0]!, editor=await createScoreOwnerEditor(p);
  await editor.apply([{type:'place-occurrence',sourceId:occ.sourceId,laneId:occ.id,at:'4',sourceStart:'0',sourceEnd:'4'}],0);
  const marks=()=>harmonies(editor.documentView(undefined,'concert')), scope={pitchView:'concert'} as const;
  const fields={numeral:{key:{fifths:1,mode:'major'}},bass:{step:'C',alter:0},inversion:1};
  await editor.apply(parseScoreEdits(marks().map(h=>change(h.id,fields))),1,scope);
  assert.deepEqual(marks().map(h=>h.chords[0]!.numeralKey!.fifths),[1,1]);
  const written=harmonies(editor.documentView(occ.sourceId,'written'))[0]!.chords[0]!;
  assert.equal(written.numeralKey!.fifths,3);assert.equal(written.numeral,'5');assert.equal(written.bass?.step,'D');
  const saved=editor.snapshot(), ids=marks().map(h=>h.id);
  await assert.rejects(()=>editor.apply(parseScoreEdits(ids.map((id,i)=>change(id,{numeral:{value:i+1}}))),saved.revision,scope));
  assert.deepEqual(editor.snapshot(),saved);
  const portable=importPortableScore(importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(saved))),'project.mxl'));
  assert.ok(portable.version===3 && saved.version===3);assert.deepEqual(portable.sources,saved.sources);
  const part=exportScoreOwnerXml({...leaf,xml:saved.sources[0]!.document.xml,layouts:[{id:'solo',name:'Solo',partIds:['P']}]},'solo','concert');
  assert.equal(child(parseMusicXml(part).getElementsByTagName('numeral-key')[0]!,'numeral-fifths')!.textContent,'1');
});

test('a numeral and its inherited key are admitted together in the final native candidate', async () => {
  const editor=await createScoreEditor(source(''));
  const setKey={type:'set-key-signature',...position,offset:'0',fifths:-1,mode:'minor'};
  await editor.apply(parseScoreEdits([insert({value:2}),setKey]),0);
  const doc=editor.snapshot(), signature=inspectScoreDocument(doc).declarations.find(d=>d.kind==='key-signature')!;
  await assert.rejects(()=>editor.apply(parseScoreEdits([insert({value:4}),{type:'delete-declaration',declarationId:signature.id}]),doc.revision),/local key/i);
  assert.deepEqual(editor.snapshot(),doc);
});

test('conventional seventh figures carry the inversion while imported numeral typography stays attached', async () => {
  const editor = await createScoreEditor(source(key,native));
  await editor.apply(parseScoreEdits([insert({value:5},{kindValue:'dominant',inversion:1}), change('h',{numeral:{value:3},inversion:1},1)]),0);
  const marks=harmonies(editor.snapshot());
  assert.equal(marks.find(h=>h.id!=='h')!.chords[0]!.symbol,'V65');
  const imported=parseMusicXml(editor.snapshot().xml).getElementById('h')!;
  const edited=imported.getElementsByTagName('numeral-root')[1]!;
  assert.equal(edited.getAttribute('text'),'2');assert.equal(edited.getAttribute('color'),'#FF0000');
  assert.equal(edited.firstChild!.nodeType,4);assert.equal(edited.firstChild!.nodeValue,'3');
  assert.equal(edited.lastChild!.nodeValue,'root');assert.equal(imported.getElementsByTagName('inversion')[1]!.getAttribute('text'),'orig');
});

test('clearing a custom numeric spelling restores automatic Roman display; explicit Nashville minor retains its suffix', async () => {
  const editor=await createScoreEditor(source()), inserted=await editor.apply(parseScoreEdits([insert({value:2,text:'2'})]),0);
  const read=()=>harmonies(editor.snapshot())[0]!.chords[0]!;
  assert.equal(read().symbol,'2m');
  await editor.apply(parseScoreEdits([change(inserted.annotationSelection!,{numeral:{text:null}})]),1);
  assert.equal(read().numeralText,undefined);assert.equal(read().symbol,'ii');
});

test('absolute chord text and independently edited inversion retain their separate MusicXML fields', async () => {
  const editor=await createScoreEditor(source());
  const mark=await editor.apply(parseScoreEdits([{type:'insert-annotation',annotation:{kind:'harmony',position,placement:'above',symbol:'Cm7/Eb',inversion:1,inversionText:'⁶'}}]),0);
  const first=harmonies(editor.snapshot())[0]!.chords[0]!;
  assert.equal(first.symbol,'Cm7⁶/Eb');assert.equal(first.inversion,1);
  await editor.apply(parseScoreEdits([change(mark.annotationSelection!,{symbol:'Cm7/G',inversion:2,inversionText:null})]),1);
  const second=harmonies(editor.snapshot())[0]!.chords[0]!;
  assert.equal(second.symbol,'Cm7/G');assert.equal(second.inversion,2);
});

test('repeated concert-view inserts share one written local key and root-position edits acquire their first-inversion figure', async () => {
  const doc=projectFromLeaf(source(key,'','<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>'));
  const occurrence=doc.occurrences[0]!;doc.occurrences.push({...occurrence,id:'repeat'});
  const editor=await createScoreOwnerEditor(doc),parts=inspectScoreDocument(editor.documentView()).parts;
  const additions=parts.map(part=>insert({value:5,key:{fifths:-2,mode:'melodic minor'}},{kindValue:'major',inversion:0},{...position,partId:part.id}));
  await editor.apply(parseScoreEdits(additions),0,{pitchView:'concert'});
  const written=harmonies(editor.documentView(occurrence.sourceId,'written'));
  assert.equal(written.length,1);assert.equal(written[0]!.chords[0]!.numeralKey!.fifths,0);
  const aliases=harmonies(editor.documentView(undefined,'concert'));
  assert.equal(aliases.length,2);
  await editor.apply(parseScoreEdits([change(aliases[0]!.id,{numeral:{alter:-1}}),change(aliases[1]!.id,{inversion:1})]),1,{pitchView:'concert'});
  const printed=harmonies(editor.documentView(undefined,'concert')).map(mark=>mark.chords[0]!.symbol);
  assert.deepEqual(printed,['bV6','bV6']);
});

test('source aliases share explicit spelling and inversion presence in either order', async () => {
  const project = projectFromLeaf(source(key,native)), occurrence = project.occurrences[0]!;
  project.occurrences.push({...occurrence,id:'repeat'});
  const initial = await createScoreOwnerEditor(project), shared = harmonies(initial.documentView());
  const midi = await exportScoreMidi(initial.snapshot());
  async function compare(a:object, b:object, expected: [string,string | undefined,number | null,string | undefined] | null, group=0) {
    const orders = [change(shared[0]!.id,a,group),change(shared[1]!.id,b,group)];
    const results=[];
    for (const commands of [orders,[...orders].reverse()]) {
      const editor=await createScoreOwnerEditor(project), before=editor.snapshot();
      if (!expected) {
        await assert.rejects(()=>editor.apply(parseScoreEdits(commands),0));
        assert.deepEqual(editor.snapshot(),before);assert.equal(editor.canUndo,false);assert.equal(editor.canRedo,false);
        continue;
      }
      await editor.apply(parseScoreEdits(commands),0);
      const saved=editor.snapshot(), chord=harmonies(editor.documentView(occurrence.sourceId))[0]!.chords[group]!;
      assert.deepEqual([chord.numeral,chord.numeralText,chord.inversion,chord.inversionText],expected);
      assert.deepEqual(await exportScoreMidi(saved),midi);
      results.push(saved);
      await editor.undo(saved.revision);assert.equal(editor.documentView(occurrence.sourceId).xml,initial.documentView(occurrence.sourceId).xml);
      await editor.redo(editor.snapshot().revision);assert.deepEqual(editor.documentView(occurrence.sourceId).xml,saved.version===3?saved.sources[0]!.document.xml:'');
    }
    if(expected)assert.deepEqual(results[0],results[1]);
  }
  await compare({inversion:null},{inversionText:'custom'},null);
  await compare({numeral:{value:4}},{numeral:{text:'V'}},['4','V',1,'6']);
  await compare({inversion:2},{inversionText:'6'},['5','V',2,'6']);
  await compare({numeral:{value:4}},{numeral:{text:'Sol'}},['4','Sol',1,'6']);
  await compare({numeral:{value:4}},{numeral:{value:3}},null);
  await compare({inversion:null},{inversionText:null},['5','V',null,undefined]);
  await compare({kindValue:'minor'},{numeral:{text:'V'},inversionText:'6'},['5','V',1,'6']);
});

test('traditional keys inherit every local numeral mode while unknown modes require an explicit key', async () => {
  for(const mode of ['minor','natural minor','harmonic minor','melodic minor','dorian']){
    const editor=await createScoreEditor(source(key.replace('major',mode),native));
    await editor.apply(parseScoreEdits([change('h',{numeral:{value:7}})]),0);
    const chord=harmonies(editor.snapshot())[0]!.chords[0]!;
    assert.equal(chord.numeral,'7');assert.equal(chord.numeralKey,undefined);
  }
  const editor=await createScoreEditor(source(key.replace('major','unknown'),native));
  await assert.rejects(()=>editor.apply(parseScoreEdits([change('h',{numeral:{value:7}})]),0),/local key/i);
  assert.equal(editor.snapshot().revision,0);
});

test('legacy harmony accepts a final display-only change after its original degree is restored', async () => {
  const doc=source('',native),editor=await createScoreEditor(doc);
  await editor.apply(parseScoreEdits([change('h',{numeral:{value:4}}),change('h',{numeral:{value:5}}),change('h',{kindText:'wanted'})]),0);
  assert.equal(editor.snapshot().xml,doc.xml.replace('<kind text="">major</kind>','<kind text="wanted">major</kind>'));
  await assert.rejects(()=>editor.apply(parseScoreEdits([change('h',{numeral:{value:4}})]),1),/local key/i);
  assert.equal(editor.snapshot().revision,1);
});

test('no-chord numerals use an empty default root text and restore the functional spelling on a quality change', async () => {
  const editor=await createScoreEditor(source());
  const result=await editor.apply(parseScoreEdits([insert({value:5},{kindValue:'none'})]),0);
  const read=()=>harmonies(editor.snapshot())[0]!.chords[0]!;
  assert.deepEqual([read().numeral,read().numeralText,read().symbol],['5','','N.C.']);
  await editor.apply(parseScoreEdits([change(result.annotationSelection!,{kindValue:'major'})]),1);
  assert.deepEqual([read().numeral,read().numeralText,read().symbol],['5','V','V']);
});

test('a shared source can create an inversion and its explicit figure from different visits', async () => {
  const project=projectFromLeaf(source(key,native.replace('<inversion text="6">1</inversion>',''))), occurrence=project.occurrences[0]!;
  project.occurrences.push({...occurrence,id:'again'});
  const results=[];
  for(const reverse of [false,true]){
    const editor=await createScoreOwnerEditor(project), visits=harmonies(editor.documentView());
    const commands=[change(visits[0]!.id,{inversion:1}),change(visits[1]!.id,{inversionText:'⁶'})];
    if(reverse)commands.reverse();
    await editor.apply(parseScoreEdits(commands),0);
    const mark=harmonies(editor.documentView(occurrence.sourceId))[0]!;
    assert.deepEqual(mark.chords.map(c=>[c.inversion,c.inversionText]),[[1,'⁶'],[2,'orig'],[null,undefined]]);
    assert.equal(mark.frame?.notes[0]!.fingering,'1');results.push(editor.snapshot());
  }
  assert.deepEqual(results[0],results[1]);
});

test('editing quality shares the supplied inversion and figure before the native node exists', async () => {
  const project = projectFromLeaf(source(key,native.replace('<inversion text="6">1</inversion>','')));
  const occurrence = project.occurrences[0]!;
  project.occurrences.push({...occurrence,id:'again'});
  const before = await createScoreOwnerEditor(project);
  const [first,second] = harmonies(before.documentView());
  const quality = change(first!.id,{kindValue:'minor'}), inversion = change(second!.id,{inversion:1,inversionText:'six'});
  const results=[];
  for (const commands of [[quality,inversion],[inversion,quality]]) {
    const editor = await createScoreOwnerEditor(project);
    await editor.apply(parseScoreEdits(commands),0);
    const chord = harmonies(editor.documentView(occurrence.sourceId))[0]!.chords[0]!;
    assert.deepEqual([chord.kind,chord.numeralText,chord.inversion,chord.inversionText],['minor','v',1,'six']);
    results.push(editor.snapshot());
  }
  assert.deepEqual(results[0],results[1]);
  await assert.rejects(()=>before.apply(parseScoreEdits([change(first!.id,{inversionText:'six'})]),0),/inversion for its display text/);
  assert.equal(before.snapshot().revision,0);assert.equal(before.canUndo,false);
});

test('an inversion and figure supplied by different visits remain valid around a quality edit', async () => {
  const project = projectFromLeaf(source(key,native.replace('<inversion text="6">1</inversion>','')));
  const occurrence = project.occurrences[0]!;
  project.occurrences.push({...occurrence,id:'again'});
  const initial = await createScoreOwnerEditor(project), [first,second] = harmonies(initial.documentView());
  const quality = change(first!.id,{kindValue:'minor'});
  const inversion = change(first!.id,{inversion:1});
  const figure = change(second!.id,{inversionText:'six'});
  const results=[];
  for (const commands of [[quality,inversion,figure],[quality,figure,inversion],[figure,quality,inversion]]) {
    const editor = await createScoreOwnerEditor(project);
    await editor.apply(parseScoreEdits(commands),0);
    const chord = harmonies(editor.documentView(occurrence.sourceId))[0]!.chords[0]!;
    assert.equal(chord.symbol,'vsix');
    results.push(editor.snapshot());
  }
  assert.deepEqual(results[0],results[1]);assert.deepEqual(results[0],results[2]);
});
