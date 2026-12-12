import { authorCrossStaffCues } from './support/cross-staff-cues.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi, type MidiEvent } from 'midi-file';
import { importMidiScore } from '../../src/score/midi.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../src/score/project.js';
import { childElements, directText, parseMusicXml } from '../../src/score/xml.js';

function note(id: string, type = '16th', length = 3, options: { body?: string; head?: string; chord?: boolean; staff?: number } = {}) {
  return '<note id="' + id + '">' + (options.chord ? '<chord/>' : '') +
    (options.head ?? '<pitch><step>C</step><octave>4</octave></pitch>') + '<duration>' + length +
    '</duration><voice>1</voice><type>' + type + '</type><staff>' + (options.staff ?? 1) + '</staff>' + (options.body ?? '') + '</note>';
}
function score(...notes: string[]) {
  return importScoreDocument('<score-partwise xmlns:x="urn:vendor"><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>' + notes.join('') + '</measure></part></score-partwise>');
}
function beams(xml: string) {
  return Array.from(parseMusicXml(xml).getElementsByTagName('note')).map(n => childElements(n,'beam').map(b => [Number(b.getAttribute('number') ?? '1'),directText(b)]));
}
const ids=['a','b','c','d'];
test('edit, export, reopen and undo a written group with secondary breaks and an explicitly selected chord tone', async () => {
  const original=score(note('a','16th',3,{body:'<beam color="#123456">begin<x:style/></beam>'}),note('h','16th',3,{chord:true,head:'<pitch><step>E</step><octave>4</octave></pitch>'}),note('b','16th',3,{body:'<beam>continue</beam>'}),note('c','16th',3,{body:'<beam>continue</beam>'}),note('d','16th',3,{body:'<beam>end</beam>'}));
  const editor=await createScoreEditor(original);
  const selected=['d','h','b','c'];
  const changed=await editor.apply([{type:'set-beaming',noteIds:selected,change:{kind:'split-secondary',beforeNoteId:'c'}}],0);
  assert.deepEqual(new Set(changed.selection),new Set(selected));
  const xml=exportScoreOwnerXml(editor.snapshot()), reopened=importScoreDocument(xml);
  assert.deepEqual(beams(reopened.xml),[[[1,'begin'],[2,'begin']],[],[[1,'continue'],[2,'end']],[[1,'continue'],[2,'begin']],[[1,'end'],[2,'end']]]);
  assert.equal(parseMusicXml(xml).getElementsByTagNameNS('urn:vendor','style').length,1);
  assert.deepEqual(inspectScoreDocument(reopened).notes,inspectScoreDocument(original).notes);
  assert.deepEqual(await exportScoreMidi(reopened),await exportScoreMidi(original));
  await editor.undo(1); assert.equal(editor.documentView().xml,original.xml);
});
test('rejects partial explicit groups, rests, missing positions, duplicate onsets, unsupported note values and invalid splits atomically', async () => {
  const grouped=score(note('a'),note('b'),note('c'),note('d'));
  const editor=await createScoreEditor(grouped);
  await editor.apply([{type:'set-beaming',noteIds:ids,change:{kind:'group'}}],0);
  const prior=editor.snapshot();
  for (const request of [
    {noteIds:['b','c'],change:{kind:'auto'} as const},
    {noteIds:ids,change:{kind:'split-primary',beforeNoteId:'a'} as const},
    {noteIds:['a','c'],change:{kind:'group'} as const},
  ]) await assert.rejects(editor.apply([{type:'set-beaming',...request}],1));
  assert.deepEqual(editor.snapshot(),prior);
  for (const obstacle of [note('x','16th',3,{head:'<rest/>'}),note('x','quarter',12),'<backup><duration>1</duration></backup>'+note('x')]) {
    const leaf=score(note('a'),obstacle,note('b')), owner=await createScoreEditor(leaf);
    await assert.rejects(owner.apply([{type:'set-beaming',noteIds:['a','x','b'],change:{kind:'group'}}],0));
    assert.equal(owner.snapshot().revision,0);
  }
});
test('writes hooks from written durations across dotted and tuplet positions and repairs a later duration change',async()=>{
  const initial=score(note('a','eighth',9,{body:'<dot/>'}),note('b','16th',2,{body:'<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>'}),note('c','eighth',6),note('d','16th',3),'<forward><duration>28</duration></forward>');
  const editor=await createScoreEditor(initial);
  await editor.apply([{type:'set-beaming',noteIds:ids,change:{kind:'group'}}],0);
  assert.deepEqual(beams(editor.documentView().xml),[[[1,'begin']],[[1,'continue'],[2,'backward hook']],[[1,'continue']],[[1,'end'],[2,'backward hook']]]);
  const regular=await createScoreEditor(score(...ids.map(id=>note(id)),'<forward><duration>36</duration></forward>'));
  await regular.apply([{type:'set-beaming',noteIds:ids,change:{kind:'group'}}],0);
  await regular.apply([{type:'set-duration',noteIds:['d'],duration:{value:'quarter',dots:0}}],1);
  const after=beams(importScoreDocument(exportScoreOwnerXml(regular.snapshot())).xml);
  assert.deepEqual(after.at(-1),[]); assert.deepEqual(after[2],[[1,'end'],[2,'end']]);
});
test('edits one source through a repeated project occurrence and rejects a selection across visits',async()=>{
  const original=score(...ids.map((id,i)=>note(id,'16th',3,{staff:i%2+1})));
  const project=projectFromLeaf(original), owner=await createScoreOwnerEditor(project);
  await owner.apply([{type:'place-occurrence',sourceId:project.sources[0]!.id,laneId:project.occurrences[0]!.id,at:'4'}],0);
  const displayed=inspectScoreDocument(owner.documentView()).notes.filter(n=>n.kind==='pitched').map(n=>n.id);
  await assert.rejects(owner.apply([{type:'set-beaming',noteIds:[displayed[0]!,displayed[5]!],change:{kind:'group'}}],1));
  await owner.apply([{type:'set-beaming',noteIds:displayed.slice(4),change:{kind:'split-primary',beforeNoteId:displayed[6]!}}],1);
  const reopened=importPortableScore(importScoreDocument(exportScoreOwnerXml(owner.snapshot())));
  assert.equal(reopened.version,3); if(reopened.version!==3)assert.fail();
  const marks=beams(reopened.sources[0]!.document.xml);
  assert.deepEqual(marks.map(m=>m[0]?.[1]),['begin','end','begin','end']);
});

test('flag intent follows copied and split events and clears when the isolated event becomes a quarter',async()=>{
  const flagged=await createScoreEditor(score(note('a','eighth',6),note('b','eighth',6),'<forward><duration>36</duration></forward>'));
  await flagged.apply([{type:'set-beaming',noteIds:['a','b'],change:{kind:'split-primary',beforeNoteId:'b'}}],0);
  const fragment=flagged.prepareClipboard(['a','b'],'a',1).text;
  const target=await createScoreEditor(score('<forward><duration>48</duration></forward>'));
  await target.pasteClipboard(fragment,{partId:'P',measureIndex:0,offset:'0',voice:'1',staff:1},undefined,0);
  const flags=(xml:string)=>Array.from(parseMusicXml(xml).getElementsByTagName('note')).filter(n=>Array.from(n.childNodes).some(c=>c.nodeType===7 && c.nodeName==='live-smith-beaming')).map(n=>n.getAttribute('id'));
  assert.equal(flags(target.documentView().xml).length,2);
  const beamed=await createScoreEditor(score(...ids.map(id=>note(id,'eighth',6))));
  await beamed.apply([{type:'set-beaming',noteIds:ids,change:{kind:'group'}}],0);
  await beamed.pasteClipboard(fragment,{partId:'P',measureIndex:0,offset:'1/2',voice:'1',staff:1},undefined,1);
  const pasted=parseMusicXml(beamed.documentView().xml);
  for (const id of flags(beamed.documentView().xml)) assert.equal(childElements(pasted.getElementById(id!)!,'beam').length,0);
  await flagged.apply([{type:'split-event',noteId:'b',offset:'1/4'}],1);
  assert.equal(flags(flagged.documentView().xml).length,3);
  await flagged.undo(2);
  await flagged.apply([{type:'set-duration',noteIds:['b'],duration:{value:'quarter',dots:0}}],3);
  assert.deepEqual(flags(flagged.documentView().xml),['a']);
});

test('type-omitted eighth- and sixteenth-note events derive their beam levels from the exact clock',async()=>{
  const initial=score(note('a','eighth',6).replace('<type>eighth</type>',''),note('b').replace('<type>16th</type>',''));
  const owner=await createScoreEditor(initial);
  await owner.apply([{type:'set-beaming',noteIds:['a','b'],change:{kind:'group'}}],0);
  assert.deepEqual(beams(owner.documentView().xml),[[[1,'begin']],[[1,'end'],[2,'backward hook']]]);
});

test('a conflicting repeated-source request and an edit through an incomplete cross-staff beam leave the source intact',async()=>{
  const original=score(...ids.map((id,i)=>note(id,'16th',3,{staff:i%2+1}))), project=projectFromLeaf(original), owner=await createScoreOwnerEditor(project);
  await owner.apply([{type:'place-occurrence',sourceId:project.sources[0]!.id,laneId:project.occurrences[0]!.id,at:'4'}],0);
  const displayed=inspectScoreDocument(owner.documentView()).notes.filter(n=>n.kind==='pitched').map(n=>n.id);
  await assert.rejects(owner.apply([
    {type:'set-beaming',noteIds:displayed.slice(0,4),change:{kind:'group'}},
    {type:'set-beaming',noteIds:displayed.slice(5),change:{kind:'split-primary',beforeNoteId:displayed[6]!}},
  ],1),/different edits/);
  assert.equal(owner.snapshot().revision,1);
  const cross=score(note('a','16th',3,{body:'<beam>begin</beam>'}),note('b','16th',3,{body:'<beam>continue</beam>'}),note('c','16th',3,{staff:2,body:'<beam>end</beam>'})), leaf=await createScoreEditor(cross);
  await assert.rejects(leaf.apply([{type:'set-beaming',noteIds:['a','b'],change:{kind:'auto'}}],0), /complete existing/);
  assert.equal(leaf.documentView().xml,cross.xml);
});

test('MIDI-backed beaming preserves original endpoints, source identities and MIDI export',async()=>{
  const events:MidiEvent[]=[{type:'controller',deltaTime:0,channel:0,controllerType:1,value:44}];
  for (let i=0;i<4;i++) events.push({type:'noteOn',deltaTime:i===0?2:3,channel:0,noteNumber:60+i,velocity:71+i},
    {type:'noteOff',deltaTime:45,channel:0,noteNumber:60+i,velocity:27});
  events.push({type:'endOfTrack',deltaTime:0,meta:true});
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:96},tracks:[events]}));
  const initial=(await importMidiScore(bytes,{title:'Beams',grid:'1/16'})).document;
  const editor=await createScoreEditor(initial);
  const notes=inspectScoreDocument(initial).notes.filter(n=>n.kind==='pitched').map(n=>n.id);
  await editor.apply([{type:'set-beaming',noteIds:notes,change:{kind:'group'}}],0);
  const before=structuredClone(initial), after=structuredClone(editor.snapshot());
  assert.deepEqual(after.groups,before.groups); assert.deepEqual(after.bindings,before.bindings);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()),await exportScoreMidi(initial));
});

test('removing a beam preserves opaque payloads, referenced IDs and imported repeater semantics atomically',async()=>{
  for (const head of ['<beam>begin<x:content/></beam>','<beam id="address">begin</beam><x:mark href="#address"/>','<beam repeater="yes">begin</beam>']) {
    const original=score(note('a','eighth',6,{body:head}),note('b','eighth',6,{body:'<beam>end</beam>'}));
    const owner=await createScoreEditor(original);
    await assert.rejects(owner.apply([{type:'set-beaming',noteIds:['a','b'],change:{kind:'auto'}}],0));
    assert.deepEqual(owner.snapshot(),original);
  }
});

test('restoring automatic grouping keeps vendor token-list references and treats numeric beam spellings as one group',async()=>{
  const source=score(note('a','eighth',6,{body:'<beam number="01" id="xbeam">begin</beam>'}),
    note('b','eighth',6,{body:'<beam number="1">continue</beam>'}),note('c','eighth',6,{staff:2,body:'<beam>end</beam>'}),
    '<x:mark x:refs="a  #xbeam c"/>');
  const owner=await createScoreEditor(source);
  await assert.rejects(owner.apply([{type:'set-beaming',noteIds:['b','c'],change:{kind:'auto'}}],0),/complete existing/);
  await assert.rejects(owner.apply([{type:'set-beaming',noteIds:['a','b','c'],change:{kind:'auto'}}],0),/reference/);
  assert.deepEqual(owner.snapshot(),source);
});

test('a shortened upper beam keeps its surviving member and uses the connected lower level for its hook',async()=>{
  const source=score(...ids.map(id=>note(id)),'<forward><duration>36</duration></forward>');
  const owner=await createScoreEditor(source);
  await owner.apply([{type:'set-beaming',noteIds:ids,change:{kind:'split-secondary',beforeNoteId:'c'}}],0);
  await owner.apply([{type:'set-duration',noteIds:['d'],duration:{value:'eighth',dots:0}}],1);
  const result=beams(importScoreDocument(exportScoreOwnerXml(owner.snapshot())).xml);
  assert.deepEqual(result.slice(0,4),[[[1,'begin'],[2,'begin']],[[1,'continue'],[2,'end']],[[1,'continue'],[2,'forward hook']],[[1,'end']]]);
});

test('splitting a primary beam redirects partial beams toward the surviving group',async()=>{
  const source=score(note('a','eighth',6),note('b','32nd',1.5),note('c','eighth',6),note('d','eighth',6));
  const owner=await createScoreEditor(source);
  await owner.apply([{type:'set-beaming',noteIds:ids,change:{kind:'group'}}],0);
  assert.deepEqual(beams(owner.documentView().xml)[1],[[1,'continue'],[2,'backward hook'],[3,'backward hook']]);
  await owner.apply([{type:'set-beaming',noteIds:ids,change:{kind:'split-primary',beforeNoteId:'b'}}],1);
  assert.deepEqual(beams(owner.documentView().xml)[1],[[1,'begin'],[2,'forward hook'],[3,'forward hook']]);
});

test('a selected independent duration within a multiple stop requires its own written stem',async()=>{
  const source=score(note('lead','eighth',6),note('short','16th',3,{chord:true}),note('next','eighth',6));
  const owner=await createScoreEditor(source);
  await assert.rejects(owner.apply([{type:'set-beaming',noteIds:['short','next'],change:{kind:'group'}}],0));
  assert.deepEqual(owner.snapshot(),source);
});

test('rhythm repair retains a referenced upper beam or rejects the entire duration change',async()=>{
  const b=(x:string)=>'<beam>'+x+'</beam><beam number="02"'+(x==='end'?' id="upper"':'')+'>'+x+'</beam>';
  const initial=score(note('a','16th',3,{body:b('begin')}),note('b','16th',3,{body:b('end')}),
    '<forward><duration>42</duration></forward><x:mark x:ref="upper"/>');
  const owner=await createScoreEditor(initial);
  await assert.rejects(owner.apply([{type:'set-duration',noteIds:['b'],duration:{value:'eighth',dots:0}}],0),/reference/);
  assert.deepEqual(owner.snapshot(),initial);
});

test('fanned beams keep their XML identity and history when a duration or manual edit would orphan their fan', async () => {
  const pair = ['begin','end','begin','end'];
  const original = score(...ids.map((id,i)=>note(id,'16th',3,{body:
    '<beam>'+['begin','continue','continue','end'][i]+'</beam><beam number="2"'+
    (id==='c'?' fan="accel" id="fanbeam"':'')+'>'+pair[i]+'</beam>'})), '<forward><duration>36</duration></forward>');
  const owner = await createScoreEditor(original);
  await assert.rejects(owner.apply([{type:'set-duration',noteIds:['d'],duration:{value:'eighth',dots:0}}],0),/fanned beam/);
  await assert.rejects(owner.apply([{type:'set-beaming',noteIds:ids,change:{kind:'auto'}}],0),/fanned beam/);
  assert.deepEqual(owner.snapshot(),original); assert.equal(owner.canUndo,false);
  await owner.apply([{type:'set-beaming',noteIds:ids,change:{kind:'split-primary',beforeNoteId:'c'}}],0);
  const fan = parseMusicXml(owner.documentView().xml).getElementById('fanbeam')!;
  assert.deepEqual([directText(fan),fan.getAttribute('fan')],['begin','accel']);

  const primary = score(note('a','eighth',6,{body:'<beam fan="rit" id="rall">begin</beam>'}),
    note('b','eighth',6,{body:'<beam>end</beam>'}),'<forward><duration>36</duration></forward>');
  const second = await createScoreEditor(primary);
  await assert.rejects(second.apply([{type:'set-duration',noteIds:['b'],duration:{value:'quarter',dots:0}}],0),/fanned beam/);
  assert.deepEqual(second.snapshot(),primary); assert.equal(second.canUndo,false);
});

for (const across of [false, true]) test(`cross-staff chords group, split and reset ${across ? 'across a barline' : 'within a measure'} in their original written voice`, async () => {
  const original = score(...ids.map((id, i) => {
    const staff = i % 2 + 1, duration = across && i >= 2 ? 4 : 3;
    const boundary = across && i === 2 ? '</measure><measure number="2"><attributes><divisions>16</divisions></attributes>' : '';
    return boundary + (note(id, '16th', duration, {staff}) + note(id+'h', '16th', duration, {staff, chord:true, head:'<pitch><step>E</step><octave>4</octave></pitch>'}))
      .replaceAll('<voice>1</voice>', '<voice>keys-A</voice>');
  }));
  const originalNotes = inspectScoreDocument(original).notes, midi = await exportScoreMidi(original);
  const owner = await createScoreEditor(original);
  const selected = ['dh','a','ch','bh'];
  const full = ['begin','continue','continue','end'], pairs = ['begin','end','begin','end'];
  for (const [change, primary, secondary] of [
    [{kind:'group'}, full, full],
    [{kind:'split-secondary', beforeNoteId:'ch'}, full, pairs],
    [{kind:'split-primary', beforeNoteId:'c'}, pairs, pairs],
    [{kind:'auto'}, [], []],
  ] as const) {
    const prior = owner.documentView().xml;
    const outcome = await owner.apply([{type:'set-beaming',noteIds:selected,change}], owner.snapshot().revision);
    assert.deepEqual(new Set(outcome.selection), new Set(selected));
    const edited = owner.documentView().xml, reopened = importScoreDocument(exportScoreOwnerXml(owner.snapshot()));
    const all = beams(reopened.xml);
    assert.deepEqual(all.filter((_, i) => i % 2 === 0).map(mark => mark[0]?.[1]).filter(Boolean), primary);
    assert.deepEqual(all.filter((_, i) => i % 2 === 0).map(mark => mark[1]?.[1]).filter(Boolean), secondary);
    assert.ok(all.filter((_, i) => i % 2 === 1).every(mark => mark.length === 0));
    assert.deepEqual(inspectScoreDocument(reopened).notes, originalNotes);
    assert.deepEqual(await exportScoreMidi(reopened), midi);
    await owner.undo(owner.snapshot().revision); assert.equal(owner.documentView().xml, prior);
    await owner.redo(owner.snapshot().revision); assert.equal(owner.documentView().xml, edited);
  }
});

test('cross-staff admission checks omitted parallel onsets in the written voice, while a single-staff group can coexist with them', async () => {
  const overlap = '<backup><duration>6</duration></backup>' + note('overlap', 'eighth', 6, {staff:2});
  const initial = importScoreDocument(score(note('a'), note('b','16th',3,{staff:2}), overlap.replace('<staff>2', '<staff>3')).xml.replace('<staves>2', '<staves>3'));
  const owner = await createScoreEditor(initial);
  await assert.rejects(owner.apply([{type:'set-beaming',noteIds:['a','b'],change:{kind:'group'}}],0), /overlap/);
  assert.deepEqual(owner.snapshot(), initial);
  for (const [staff, parallel] of [[1, overlap], [2, overlap.replace('<voice>1', '<voice>other')]] as const) {
    const independent = await createScoreEditor(score(note('a'), note('b','16th',3,{staff}), parallel));
    await independent.apply([{type:'set-beaming',noteIds:['a','b'],change:{kind:'group'}}],0);
    assert.deepEqual(beams(independent.documentView().xml), [[[1,'begin'],[2,'begin']], [[1,'end'],[2,'end']], []]);
  }
});

test('cross-staff grouping respects the crop of a projected note and the written measure boundary', async () => {
  const initial = score(note('a'),note('b','16th',3,{staff:2}));
  const project = projectFromLeaf(initial);
  Object.assign(project.occurrences[0]!, {sourceStart:'1/8', sourceEnd:'1/2'});
  const owner = await createScoreOwnerEditor(project), viewIds = inspectScoreDocument(owner.documentView()).notes.filter(n=>n.kind==='pitched').map(n=>n.id);
  assert.equal(viewIds.length, 2);
  await assert.rejects(owner.apply([{type:'set-beaming',noteIds:viewIds,change:{kind:'group'}}],0), /projected boundary/);
  assert.deepEqual(owner.snapshot(),project);
  const bars = importScoreDocument(initial.xml.replace('<beats>4', '<beats>1').replace('<beat-type>4', '<beat-type>16')
    .replace('<note id="b"', '</measure><measure number="2"><note id="b"'));
  const leaf = await createScoreEditor(bars);
  await leaf.apply([{type:'set-beaming',noteIds:['a','b'],change:{kind:'group'}}],0);
  assert.deepEqual(beams(leaf.documentView().xml), [[[1,'begin'],[2,'begin']], [[1,'end'],[2,'end']]]);
});

test('a longer parallel part inserts a gap only at the next shared measure boundary', async () => {
  const command = { type:'set-beaming' as const, noteIds:['b','a'], change:{kind:'group' as const} };
  for (const nonControlling of [false, true]) {
    const part = score(note('a'), `</measure><measure number="2"${nonControlling ? ' non-controlling="yes"' : ''}>`, note('b'));
    const source = importScoreDocument(part.xml
      .replace('</part-list>', '<score-part id="Q"><part-name>Q</part-name></score-part></part-list>')
      .replace('</score-partwise>', '<part id="Q"><measure number="1"><attributes><divisions>12</divisions></attributes>' +
        note('other','eighth',6) + '</measure></part></score-partwise>'));
    const owner = await createScoreEditor(source);
    if (nonControlling) {
      await owner.apply([command], 0);
      assert.deepEqual(beams(owner.documentView().xml), [[[1,'begin'],[2,'begin']], [[1,'end'],[2,'end']], []]);
    } else {
      await assert.rejects(owner.apply([command], 0), /gaps/);
      assert.deepEqual(owner.snapshot(), source);
      assert.equal(owner.canUndo, false);
    }
  }
});

test('cross-bar edits reject a missed rest, a voice change or part of a written group atomically', async () => {
  const bar = '</measure><measure number="2">';
  const marked = (id:string, value:string) => note(id, '16th', 3, { body:`<beam>${value}</beam>` });
  for (const [source, problem] of [
    [score(note('a'), bar, note('silence','16th',3,{head:'<rest/>'}), note('b')), /gaps/],
    [score(note('a'), bar, note('b').replace('<voice>1', '<voice>2')), /one part and written voice/],
    [score(marked('a','begin'), bar, marked('b','continue'), marked('c','end')), /complete existing/],
  ] as const) {
    const owner = await createScoreEditor(source);
    await assert.rejects(owner.apply([{type:'set-beaming', noteIds:['a','b'], change:{kind:'group'}}],0),problem);
    assert.deepEqual(owner.snapshot(),source);
    assert.equal(owner.canUndo,false);
  }
});

test('interleaved cue and ordinary beams preserve written identities, SMF bytes and independent history', async () => {
  for (const small of [false,true]) {
    const {source,ordinary,editor} = await authorCrossStaffCues(small);
    const xml = editor.documentView().xml, reopened = importScoreDocument(exportScoreOwnerXml(editor.snapshot()));
    const originalNotes = inspectScoreDocument(source).notes;
    assert.deepEqual(inspectScoreDocument(reopened).notes, originalNotes);
    assert.deepEqual(await exportScoreMidi(reopened), await exportScoreMidi(source));
    const notes = parseMusicXml(reopened.xml);
    for (const id of ['n0','q0','n1','q1']) {
      const note = notes.getElementById(id)!;
      assert.deepEqual(childElements(note,'beam').map(directText), [id.endsWith('0') ? 'begin' : 'end']);
      assert.equal(childElements(note,'cue').length, Number(id.startsWith('q')));
      assert.equal(childElements(note,'type')[0]!.getAttribute('size') === 'cue', small && id.startsWith('n'));
    }
    for (const noteIds of [['g','n1'],['n0','q1']])
      await assert.rejects(editor.apply([{type:'set-beaming',noteIds,change:{kind:'group'}}], 2));
    assert.equal(editor.documentView().xml, xml);
    await editor.undo(2); assert.equal(editor.documentView().xml, ordinary);
    await editor.undo(3); assert.equal(editor.documentView().xml, source.xml);
    await editor.redo(4); await editor.redo(5); assert.equal(editor.documentView().xml, xml);
  }
});
