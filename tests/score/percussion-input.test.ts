import { captureScorePassage } from '../../src/score/clipboard-fragment.js';
import type { ScoreDocument } from '../../src/score/types.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { inspectScoreClipboard } from '../../src/score/clipboard-inspect.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { projectedPartLanes } from '../../src/app/score/live-target.js';
import { projectFromLeaf, importPortableScore, exportScoreOwnerXml } from '../../src/score/project.js';
import { createScoreOwnerEditor, createScoreEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { child, childText, parseMusicXml } from '../../src/score/xml.js';

const display = {kind:'unpitched' as const, instrumentId:'custom', displayStep:'G' as const, displayOctave:5, notehead:'x' as const};
const custom = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Kit</part-name><score-instrument id="custom"><instrument-name>Metal plate</instrument-name></score-instrument><midi-instrument id="custom"><midi-channel>10</midi-channel><midi-unpitched>82</midi-unpitched></midi-instrument></score-part></part-list><part id="P"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes><note id="r"><rest/><duration>4</duration><voice>1</voice><staff>1</staff></note><backup><duration>4</duration></backup><note id="lower"><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><staff>2</staff></note></measure></part></score-partwise>');

test('explicit percussion identities survive chord input, rhythm edits, export and undo', async () => {
  const editor = await createScoreEditor(custom);
  const position = {partId:'P', measureIndex:0, offset:'0', staff:1, voice:'1'};
  const attack = await editor.apply(parseScoreEdits([{type:'insert-event',position,duration:{value:'quarter',dots:0},placement:'overwrite',content:{kind:'chord',notes:[display]}}]),0);
  const id = attack.selection![0]!;
  const held = await editor.apply([{type:'set-duration',noteIds:[id],duration:{value:'half',dots:0}}],1);
  assert.deepEqual(inspectScoreDocument(held.document).notes.filter(n=>n.staff===2).map(n=>[n.id,n.duration]),[['lower','4']]);
  const projection = await projectScoreNotes(held.document);
  assert.deepEqual(projection.notes.filter(n=>n.pitch===81).map(n=>[n.start.toFraction(),n.end.toFraction()]),[['0','2']]);
  const lane = projectedPartLanes(projection.notes).flat().find(note => note.pitch === 81)!;
  assert.deepEqual([lane.startTime,lane.duration,lane.velocity],[0,2,80]);
  const midi = parseMidi(await exportScoreMidi(held.document));
  const hits = midi.tracks.flatMap(track=>{let tick=0;return track.flatMap(e=>{tick+=e.deltaTime;return (e.type==='noteOn'||e.type==='noteOff')&&e.noteNumber===81?[[e.type,e.channel,tick/midi.header.ticksPerBeat!]]:[];});});
  assert.deepEqual(hits,[['noteOn',9,0],['noteOff',9,2]]);
  const note = parseMusicXml(held.document.xml).getElementById(id)!;
  assert.deepEqual([childText(child(note,'unpitched')!,'display-step'),childText(note,'notehead'),child(note,'instrument')!.getAttribute('id')],['G','x','custom']);
  const invalid = parseScoreEdits([{type:'set-unpitched',noteId:id,input:{...display,instrumentId:'missing'}}]);
  await assert.rejects(editor.apply([{type:'set-lyric',noteId:id,verse:'1',text:'discard'},...invalid],2),/instrument/i);
  assert.deepEqual(editor.snapshot(),held.document);
  const deleted = await editor.apply([{type:'delete-note',noteId:id}],2);
  assert.equal(inspectScoreDocument(deleted.document).notes.find(n=>n.id===id)?.kind,'rest');
  assert.equal((await editor.undo(3)).xml,held.document.xml);
  assert.equal((await editor.undo(4)).xml,attack.document.xml);
  assert.equal((await editor.undo(5)).xml,custom.xml);
});

test('project visits route instrument and note addresses to one source and roll back conflicting input', async () => {
  const project = projectFromLeaf(custom);
  const original = project.occurrences[0]!;
  project.occurrences = [original,{...original,id:'repeated',at:'4'}];
  const editor = await createScoreOwnerEditor(project);
  const full = inspectScoreDocument(editor.documentView());
  const commands = full.parts.map(part => ({
    type:'set-unpitched' as const, noteId: full.notes.find(note => note.partId === part.id && note.kind === 'rest')!.id,
    input:{...display,instrumentId:part.percussion![0]!.id},
  }));
  await assert.rejects(editor.apply([commands[0]!,{...commands[1]!,input:{...commands[1]!.input,displayOctave:4}}],0),/same source/);
  assert.deepEqual(editor.snapshot(),project);
  const result = await editor.apply(commands,0);
  assert.deepEqual(inspectScoreDocument(editor.documentView(original.sourceId)).notes.filter(note=>note.kind==='unpitched').map(note=>note.percussion),[display]);
  const restored = importPortableScore(importScoreDocument(exportScoreOwnerXml(result.document)));
  assert.deepEqual(restored,{...result.document,revision:0});
  assert.deepEqual((await projectScoreNotes(restored)).notes.filter(note=>note.pitch===81).map(note=>[note.start.toFraction(),note.end.toFraction()]),[['0','4'],['4','8']]);
  await editor.undo(1);
  assert.equal(editor.documentView(original.sourceId).xml,custom.xml);
});

test('splitting independent drum sustains on two staves retains their source expression and distinct ties', async () => {
  const attack = '<note id="top" dynamics="83"><unpitched><display-step>G</display-step><display-octave>5</display-octave></unpitched><duration>4</duration><instrument id="custom"/><voice>1</voice><type>whole</type><notehead color="#885522">x</notehead><staff>1</staff><notations><articulations><accent/></articulations></notations></note>';
  const initial = importScoreDocument(custom.xml.replace(/<note id="r">.*?<\/note>/,attack)
    .replace(/<note id="lower">.*?<\/note>/,attack.replace('id="top"','id="bottom"').replace('<staff>1','<staff>2')));
  const editor = await createScoreEditor(initial);
  await editor.apply([{type:'split-event',noteId:'top',offset:'2'},{type:'split-event',noteId:'bottom',offset:'2'}],0);
  const pieces = inspectScoreDocument(editor.snapshot()).notes.filter(n=>n.kind==='unpitched');
  assert.deepEqual(pieces.map(note=>[note.at,note.duration,note.percussion?.notehead]).sort(),[['0','2','x'],['0','2','x'],['2','2','x'],['2','2','x']]);
  const other = pieces.find(n=>n.staff===2 && n.at==='2')!;
  const changed = (await editor.apply([{type:'set-unpitched',noteId:other.id,input:{...display,displayOctave:6}}],1)).document;
  assert.deepEqual(inspectScoreDocument(changed).notes.filter(n=>n.staff===1).map(n=>n.percussion?.displayOctave),[5,5]);
  const shortened = await editor.apply([{type:'set-duration',noteIds:['top'],duration:{value:'half',dots:0}}],2);
  const xml = parseMusicXml(shortened.document.xml);
  assert.equal(child(xml.getElementById('top')!,'notehead')!.getAttribute('color'),'#885522');
  assert.equal(xml.getElementById('top')!.getAttribute('dynamics'),'83');
  assert.equal(xml.getElementsByTagName('accent').length,2);
});

test('a shared project staff resolves the displayed drum declaration on a later visit', async () => {
  const project = projectFromLeaf(custom), first = project.occurrences[0]!;
  project.occurrences = [{...first,laneId:'kit-lane'},{...first,id:'again',at:'4',laneId:'kit-lane'}];
  const editor = await createScoreOwnerEditor(project), full = inspectScoreDocument(editor.documentView());
  const part = full.parts[0]!, position = {partId:part.id,staff:1,voice:'1',measureIndex:1,offset:'0'};
  const entered = await editor.apply([{type:'insert-event',placement:'overwrite',position,duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{...display,instrumentId:part.percussion![0]!.id}]}}],0);
  assert.equal(entered.cursor?.measureIndex,1);
  assert.deepEqual(inspectScoreDocument(editor.documentView(first.sourceId)).notes.filter(n=>n.kind==='unpitched').map(n=>n.percussion?.instrumentId),['custom']);
  assert.deepEqual((await projectScoreNotes(entered.document)).notes.filter(n=>n.pitch===81).map(n=>n.start.toFraction()),['0','4']);
});

test('drum kit preset supplies usable General MIDI declarations', async () => {
  const score=createScoreDocument({title:'Kit',measures:1,meter:{beats:4,beatType:4},parts:[{id:'D',presetId:'drum-kit'}]});
  const root=parseMusicXml(score.xml);
  assert.equal(childText(root.getElementsByTagName('clef')[0]!,'sign'),'percussion');
  const ids=new Map(Array.from(root.getElementsByTagName('midi-instrument'),d=>[Number(childText(d,'midi-unpitched'))-1,d.getAttribute('id')!]));
  const rest=inspectScoreDocument(score).notes[0]!, editor=await createScoreEditor(score);
  await editor.apply(parseScoreEdits([{type:'set-unpitched',noteId:rest.id,input:{...display,instrumentId:ids.get(36)}}]),0);
  const chord=await editor.apply(parseScoreEdits([{type:'add-chord-note',noteId:rest.id,input:{...display,instrumentId:ids.get(42)}}]),1);
  assert.deepEqual((await projectScoreNotes(chord.document)).notes.map(n=>n.pitch).sort(),[36,42]);
});

test('percussion patches preserve untargeted chord members and refuse duplicate identities atomically', async () => {
  const original = createScoreDocument({title:'Kit',measures:1,meter:{beats:4,beatType:4},parts:[{id:'P',presetId:'drum-kit'}]});
  const kit = inspectScoreDocument(original).parts[0]!.percussion!, editor = await createScoreEditor(original);
  const id = inspectScoreDocument(original).notes[0]!.id;
  const project = (await editor.apply([{type:'set-unpitched',noteId:id,input:{...display,instrumentId:kit[0]!.id}},
    {type:'add-chord-note',noteId:id,input:{...display,instrumentId:kit[1]!.id}}],0)).document;
  await assert.rejects(editor.apply(parseScoreEdits([{type:'set-unpitched',noteId:id,input:{kind:'unpitched',notehead:'triangle'}},
    {type:'set-unpitched',noteId:id,input:{kind:'unpitched',instrumentId:kit[1]!.id}}]),1),/once per chord/);
  assert.deepEqual(editor.snapshot(),project);
  assert.throws(() => parseScoreEdits([{type:'set-unpitched',noteId:id,input:{kind:'unpitched'}}]));
  await editor.undo(1);
  await assert.rejects(editor.apply([{type:'set-unpitched',noteId:id,input:{kind:'unpitched',notehead:'triangle'}}],2),/drum piece/);
});

test('splitting a second-pass hit retains attack and release dynamics in SMF and Live payloads', async () => {
  const raw = custom.xml.replace('<note id="r"><rest/>','<barline location="left"><repeat direction="forward"/></barline><note id="r" time-only="2" dynamics="90" end-dynamics="40"><unpitched><display-step>B</display-step><display-octave>4</display-octave></unpitched>')
    .replace('</measure>','<barline location="right"><repeat direction="backward"/></barline></measure>');
  const editor = await createScoreEditor(importScoreDocument(raw)), original = editor.snapshot();
  const compared = async (doc: typeof original) => {
    const lanes = projectedPartLanes((await projectScoreNotes(doc)).notes).flat().filter(n => n.pitch === 81);
    const file = parseMidi(await exportScoreMidi(doc));
    const smf = file.tracks.flatMap(track => { let tick = 0; return track.flatMap(event => {
      tick += event.deltaTime;
      return (event.type === 'noteOn' || event.type === 'noteOff') && event.noteNumber === 81 ?
        [[event.type,tick / file.header.ticksPerBeat!,event.velocity]] : [];
    }); });
    return {live:lanes.map(n => [n.startTime,n.duration,n.velocity,n.releaseVelocity]),smf};
  };
  const reference = await compared(original);
  assert.deepEqual(reference,{live:[[4,4,81,36]],smf:[['noteOn',4,81],['noteOff',8,36]]});
  const split = await editor.apply([{type:'split-event',noteId:'r',offset:'2'}],0);
  assert.deepEqual(await compared(split.document),reference);
});

test('retargeted and added drum ties retain independent numbering across parallel staves', async () => {
  const make = (id:string, staff:number, instrument:string, edge:string) =>
    '<note id="'+id+'"><unpitched><display-step>G</display-step><display-octave>5</display-octave></unpitched><duration>2</duration><tie type="'+edge+'"/><instrument id="'+instrument+'"/><voice>1</voice><type>half</type><staff>'+staff+'</staff></note>';
  const raw = custom.xml.replace('<midi-instrument id="custom">','<score-instrument id="metal"><instrument-name>Plate</instrument-name></score-instrument><midi-instrument id="metal"><midi-channel>10</midi-channel><midi-unpitched>29</midi-unpitched></midi-instrument><midi-instrument id="custom">')
    .replace(/<note id="r">.*?<\/measure>/,make('a',1,'custom','start')+make('b',1,'custom','stop')+'<backup><duration>4</duration></backup>'+make('c',2,'metal','start')+make('d',2,'metal','stop')+'</measure>');
  for (const type of ['set-unpitched','add-chord-note'] as const) {
    const editor = await createScoreEditor(importScoreDocument(raw));
    const after = await editor.apply([{type,noteId:'a',input:{...display,instrumentId:'metal'}}],0);
    const lanes = projectedPartLanes((await projectScoreNotes(after.document)).notes).map(lane => lane.filter(n=>n.pitch===28).map(n=>n.duration));
    assert.deepEqual(lanes,[[4],[4]]);
    await editor.apply([{type:'set-duration',noteIds:['d'],duration:{value:'half',dots:0}}],1);
    const lengths = (await projectScoreNotes(editor.snapshot())).notes.filter(n=>n.pitch===28).map(n=>n.end.toFraction()).sort();
    assert.deepEqual(lengths,['2','4']);
  }
});

function drumRoutingScore(body: string, rimChannel = 10, rimKey = 23) {
  const drums = [['plate',81,10],['wood',23,10],['rim',rimKey,rimChannel]] as const;
  const names = drums.map(([id]) => '<score-instrument id="'+id+'"><instrument-name>'+id+'</instrument-name></score-instrument>').join('');
  const channels = drums.map(([id,key,channel]) => '<midi-instrument id="'+id+'"><midi-channel>'+channel+'</midi-channel><midi-unpitched>'+(key+1)+'</midi-unpitched></midi-instrument>').join('');
  return importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Kit</part-name>'+names+channels+'</score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>'+body+'</measure></part></score-partwise>');
}
function routingNote(id:string, drum:string, staff:number, edge?:'start'|'stop', pass?:number) {
  return '<note id="'+id+'"'+(pass ? ' time-only="'+pass+'"' : '')+'><unpitched><display-step>G</display-step><display-octave>5</display-octave></unpitched><duration>'+(edge ? 2 : 4)+'</duration>'+(edge ? '<tie type="'+edge+'"/>' : '')+'<instrument id="'+drum+'"/><voice>1</voice><staff>'+staff+'</staff></note>';
}
const routeChange = (drum:string, at:number, pass?:number) => '<sound'+(pass?' time-only="'+pass+'"':'')+'><midi-instrument id="'+drum+'"><midi-unpitched>69</midi-unpitched></midi-instrument><offset>'+at+'</offset></sound>';
const routeChain = (id:string, drum:string, staff:number, pass?:number) => routingNote(id+'1',drum,staff,'start',pass)+routingNote(id+'2',drum,staff,'stop',pass);
const repeatStart = '<barline location="left"><repeat direction="forward"/></barline>', repeatStop = '<barline location="right"><repeat direction="backward"/></barline>';

test('crossing a changed route rejects new percussion endpoints before commit and identifies the authored control beat', async () => {
  for (const type of ['split-event','set-unpitched','add-chord-note'] as const) {
    const split = type === 'split-event';
    const original = drumRoutingScore(repeatStart+routeChange(split?'plate':'rim',1,2)+(split?routingNote('a1','plate',1):routeChain('a','plate',1))+repeatStop);
    const editor = await createScoreEditor(original);
    await editor.apply([{type:'set-lyric',noteId:'a1',verse:'1',text:'saved redo'}],0);
    const before = await editor.undo(1), bytes = await exportScoreMidi(before);
    const live = async () => projectedPartLanes((await projectScoreNotes(editor.snapshot())).notes);
    const payload = await live();
    assert.deepEqual(payload.flat().map(note=>[note.pitch,note.startTime,note.duration]),[[81,0,4],[81,4,4]]);
    const edit = type === 'split-event' ? {type,noteId:'a1',offset:'2'} : {type,noteId:'a1',input:{...display,instrumentId:'rim'}};
    await assert.rejects(editor.apply([{type:'set-lyric',noteId:'a1',verse:'2',text:'discard'},edit],2),/Kit \(P\), measure 1, offset 1.*1\/10\/68/);
    assert.deepEqual(editor.snapshot(),before);
    assert.equal(editor.canUndo,false); assert.equal(editor.canRedo,true);
    assert.deepEqual(await exportScoreMidi(editor.snapshot()),bytes);
    assert.deepEqual(await live(),payload);
  }
});

test('percussion numbering reserves audible alias routes per visit while distinct channels reuse the written number', async () => {
  for (const kind of ['alias','channel','pass','key','later-alias'] as const) for (const type of ['set-unpitched','add-chord-note'] as const) {
    const conditional = kind === 'pass', later = kind === 'later-alias', separate = kind !== 'alias' && !later;
    const document = drumRoutingScore((conditional || later ? repeatStart:'') +
      (later ? routeChange('rim',0,2).replace('>69<','>24<') : '') + routeChain('a','plate',1,conditional?1:undefined)
      + '<backup><duration>4</duration></backup>'+routeChain('b','wood',2,conditional?2:undefined)
      + (conditional || later ? repeatStop:''),kind==='channel'?11:10,kind==='key' || later ? 28:23);
    const editor = await createScoreEditor(document);
    const after = await editor.apply([{type,noteId:'a1',input:{...display,instrumentId:'rim'}}],0);
    const notes = (await projectScoreNotes(after.document)).notes;
    const expected = later ? [23,23,23,28] : [23,kind==='key'?28:23];
    assert.deepEqual(notes.filter(n=>n.pitch!==81).map(n=>[n.pitch,n.end.sub(n.start).toFraction()]).sort(),expected.map(key=>[key,'4']).sort());
    const index = inspectScoreDocument(after.document);
    const rim = index.notes.find(n=>n.percussion?.instrumentId==='rim' && n.at==='0')!;
    const xml = parseMusicXml(after.document.xml);
    const number = (id:string) => xml.getElementById(id)!.getElementsByTagName('tied')[0]?.getAttribute('number') ?? '1';
    assert.equal(number(rim.id)===number('b1'),separate);
    const shorter = await editor.apply([{type:'set-duration',noteIds:['b1'],duration:{value:'half',dots:0}}],1);
    const durations = (await projectScoreNotes(shorter.document)).notes.filter(n=>n.pitch!==81).map(n=>n.end.sub(n.start).toFraction()).sort();
    assert.deepEqual(durations,later ? ['2','2','4','4'] : ['2','4']);
  }
});

test('rebar and manual tie creation validate newly connected drum endpoints at their performed route', async () => {
  const withPatch = routeChange('plate',1);
  const initial = drumRoutingScore(withPatch + routingNote('attack','plate',1));
  const editor = await createScoreEditor(initial);
  await assert.rejects(editor.apply([{type:'set-time-signature',partId:'P',scope:'part',measureIndex:0,offset:'0',groups:[{beats:2,beatType:4}]}],0),/offset 1.*81.*68/);
  assert.deepEqual(editor.snapshot(),initial);
  const separate = drumRoutingScore(withPatch+(routingNote('start','plate',1,'start')+routingNote('stop','plate',1,'stop')).replace(/<tie type="(?:start|stop)"\/>/g,''));
  const manual = await createScoreEditor(separate);
  await assert.rejects(manual.apply([{type:'insert-annotation',annotation:{kind:'tie',startNoteId:'start',endNoteId:'stop'}}],0),/offset 1.*81.*68/);
  assert.deepEqual(manual.snapshot(),separate);
});

test('tied percussion paste reads declarations and timed changes from the destination score', async () => {
  const source = await createScoreEditor(drumRoutingScore(routeChain('s','plate',1)));
  const text = source.prepareClipboard(['s1','s2'],'s1',0).text;
  const position = {partId:'P', staff:1, voice:'1', measureIndex:0, offset:'0'};
  const rest = '<note id="r"><rest/><duration>4</duration><voice>1</voice></note>';
  for (const changed of [false,true]) for (const explicit of [false,true]) {
    const original = drumRoutingScore((changed ? routeChange('plate',1) : '')+rest);
    const editor = await createScoreEditor(original);
    const lane = inspectScoreClipboard(original,text,position).lanes[0]!.id;
    const mapping = explicit ? [{lane,to:{partId:'P',staff:1,voice:'1',instrumentId:'plate'}}] : undefined;
    if (changed && explicit) {
      const bytes = await exportScoreMidi(original);
      await assert.rejects(editor.pasteClipboard(text,position,mapping,0),/Kit .*measure 1, offset 1.*81.*68/);
      assert.deepEqual(editor.snapshot(),original);
      assert.equal(editor.canUndo,false);
      assert.deepEqual(await exportScoreMidi(editor.snapshot()),bytes);
      assert.deepEqual((await projectScoreNotes(editor.snapshot())).notes,[]);
      continue;
    }
    const pasted = await editor.pasteClipboard(text,position,mapping,0);
    const lanes = projectedPartLanes((await projectScoreNotes(pasted.document)).notes);
    assert.deepEqual(lanes.map(notes=>notes.map(n=>[n.pitch,n.startTime,n.duration])),[[[81,0,4]]]);
    const midi = parseMidi(await exportScoreMidi(pasted.document));
    const events = midi.tracks.flatMap(track => {
      let tick = 0;
      return track.flatMap(event => {
        tick += event.deltaTime;
        return event.type === 'noteOn' || event.type === 'noteOff' ? [[event.type,event.channel,event.noteNumber,tick/midi.header.ticksPerBeat!]] : [];
      });
    });
    assert.deepEqual(events,[['noteOn',9,81,0],['noteOff',9,81,4]]);
    assert.equal((await editor.undo(1)).xml,original.xml);
  }
});

test('repeated project entries and chord additions compare native drums across pending notation edits', async () => {
  const original = createScoreDocument({ title:'Kit', measures:1, meter:{beats:4,beatType:4}, parts:[{id:'K',presetId:'drum-kit'}] });
  const project = projectFromLeaf(original), first = project.occurrences[0]!;
  project.occurrences = [{...first,laneId:'kit'},{...first,id:'repeat-kit',laneId:'kit',at:'4'}];
  const editor = await createScoreOwnerEditor(project);
  const full = () => inspectScoreDocument(editor.documentView());
  const part = full().parts[0]!;
  const entries = part.measures.map((_,measureIndex) => ({
    type:'insert-event' as const, placement:'overwrite' as const,
    position:{partId:part.id,measureIndex,offset:'0',staff:1,voice:'1'},
    duration:{value:'quarter' as const,dots:0},
    content:{kind:'chord' as const,notes:[{...display,instrumentId:part.percussion!.find(drum=>drum.key===36)!.id}]},
  }));
  await assert.rejects(editor.apply([entries[0]!,{...entries[1]!,content:{kind:'chord',notes:[{...entries[1]!.content.notes[0]!,notehead:'triangle'}]}}],0),/same source/);
  assert.deepEqual(editor.snapshot(),project);
  await editor.apply(entries,0);
  const view = full();
  const additions = view.notes.filter(note=>note.kind==='unpitched').map(note => ({
    type:'add-chord-note' as const, noteId:note.id,
    input:{...display,instrumentId:part.percussion!.find(drum=>drum.key===42)!.id},
  }));
  const before = editor.snapshot();
  const lyric = {type:'set-lyric' as const,noteId:additions[0]!.noteId,verse:'1',text:'Beat'};
  const duration = {type:'set-duration' as const,noteIds:[additions[0]!.noteId],duration:{value:'eighth' as const,dots:0}};
  await assert.rejects(editor.apply([additions[0]!,duration,{...additions[1]!,input:{...additions[1]!.input,displayOctave:4}}],1),/same source/);
  assert.deepEqual(editor.snapshot(),before);
  const combined = await editor.apply([additions[0]!,duration,lyric,additions[1]!],1);
  assert.equal(inspectScoreDocument(editor.documentView(first.sourceId)).notes.filter(note=>note.kind==='unpitched').length,2);
  const clip = projectedPartLanes((await projectScoreNotes(combined.document)).notes).flat();
  const sounding = clip.map(n=>[n.pitch,n.startTime,n.duration]).sort();
  assert.deepEqual(sounding,[[36,0,.5],[36,4,.5],[42,0,1],[42,4,1]].sort());
  const midi = parseMidi(await exportScoreMidi(combined.document));
  const attacks = midi.tracks.flatMap(track=>{let tick=0;return track.flatMap(e=>{tick+=e.deltaTime;return e.type==='noteOn' ? [[e.channel,e.noteNumber,tick/midi.header.ticksPerBeat!]] : [];});});
  assert.deepEqual(attacks.sort(),[[9,36,0],[9,36,4],[9,42,0],[9,42,4]].sort());
  await editor.undo(2);
  assert.equal(editor.documentView(first.sourceId).xml,before.version===3 && before.sources[0]!.document.xml);
});

test('two attacks using one drum declaration retain their individual source routes or adopt the explicit destination', async () => {
  const hit = (id:string) => routingNote(id,'plate',1).replace('<duration>4','<duration>1');
  const patch = '<sound><midi-instrument id="plate"><midi-channel>6</midi-channel><midi-unpitched>69</midi-unpitched></midi-instrument></sound>';
  const source = await createScoreEditor(drumRoutingScore(hit('first')+patch+hit('second')));
  const text = source.prepareClipboard(['first','second'],'first',0).text;
  const target = {partId:'P',measureIndex:0,offset:'0',staff:1,voice:'1'};
  async function performance(document:ReturnType<typeof source.snapshot>) {
    const midi = parseMidi(await exportScoreMidi(document));
    const hits = midi.tracks.flatMap(track => {
      let tick = 0;
      return track.flatMap(event => {
        tick += event.deltaTime;
        return event.type === 'noteOn' ? [[tick/midi.header.ticksPerBeat!,event.channel,event.noteNumber]] : [];
      });
    }).sort((a,b)=>a[0]!-b[0]!);
    const clip = projectedPartLanes((await projectScoreNotes(document)).notes).flat().sort((a,b)=>a.startTime-b.startTime);
    return {hits,clip:clip.map(note=>[note.startTime,note.duration,note.pitch])};
  }
  const original = await performance(source.snapshot());
  assert.deepEqual(original,{hits:[[0,9,81],[1,5,68]],clip:[[0,1,81],[1,1,68]]});
  const empty = drumRoutingScore('<note id="r"><rest/><duration>4</duration><voice>1</voice></note>');
  for (const explicit of [false,true]) {
    const editor = await createScoreEditor(empty);
    const lane = inspectScoreClipboard(empty,text,target).anchorLane;
    const pasted = await editor.pasteClipboard(text,target,explicit ? [{lane,to:{...target,instrumentId:'rim'}}] : undefined,0);
    const expected = explicit ? {hits:[[0,9,23],[1,9,23]],clip:[[0,1,23],[1,1,23]]} : original;
    assert.deepEqual(await performance(pasted.document),expected);
    const ids = inspectScoreDocument(pasted.document).notes.flatMap(note=>note.percussion ? [note.percussion.instrumentId] : []);
    assert.equal(new Set(ids).size,explicit ? 1 : 2);
    assert.equal((await editor.undo(1)).xml,empty.xml);
  }
});

test('copying a second-pass drum uses only visits that play that note', async () => {
  const source = await createScoreEditor(drumRoutingScore(repeatStart+routeChange('plate',0,2)+routingNote('again','plate',1,undefined,2)+repeatStop));
  const text = source.prepareClipboard(['again'],'again',0).text;
  const rest = '<note id="r"><rest/><duration>4</duration><voice>1</voice></note>';
  const editor = await createScoreEditor(drumRoutingScore(repeatStart+rest+repeatStop));
  const target = {partId:'P',staff:1,voice:'1',measureIndex:0,offset:'0'};
  const pasted = await editor.pasteClipboard(text,target,undefined,0);
  const notes = projectedPartLanes((await projectScoreNotes(pasted.document)).notes).flat();
  assert.deepEqual(notes.map(note=>[note.startTime,note.duration,note.pitch]),[[4,4,68]]);
});

test('passage capture reserves automatic drum channels from playing staves across the source score', async () => {
  const hit = routingNote('hit','plate',1);
  const base = drumRoutingScore(hit).xml.replace('<midi-instrument id="plate"><midi-channel>10</midi-channel>','<midi-instrument id="plate">');
  const destination = drumRoutingScore('<note id="rest"><rest/><duration>4</duration><voice>1</voice></note>');
  const at = {partId:'P',measureIndex:0,offset:'0',staff:1,voice:'1'};
  async function performance(document:ScoreDocument) {
    const midi = parseMidi(await exportScoreMidi(document));
    const endpoints = midi.tracks.flatMap(track => {
      let tick = 0;
      return track.flatMap(event => {
        tick += event.deltaTime;
        return event.type === 'noteOn' || event.type === 'noteOff' ?
          [[event.type,event.channel,event.noteNumber,tick/midi.header.ticksPerBeat!]] : [];
      });
    });
    const clip = projectedPartLanes((await projectScoreNotes(document)).notes).flat();
    return {endpoints,clip:clip.map(note=>[note.pitch,note.startTime,note.duration])};
  }
  for (const [location,staffType,channel] of [
    ['none','regular',0],['same','alternate',0],['same','regular',0],['other','alternate',0],['other','regular',1],
  ] as const) {
    const instrument = location === 'other' ? 'aux' : 'plate';
    const change = '<direction><direction-type><words>Cue</words></direction-type><staff>2</staff><sound><midi-instrument id="'+instrument+'"><midi-channel>1</midi-channel></midi-instrument></sound></direction>';
    const role = '<staff-details number="2"><staff-type>'+staffType+'</staff-type></staff-details>';
    let xml = base;
    if (location === 'same') xml = xml.replace('</attributes>',role+'</attributes>'+change);
    if (location === 'other') xml = xml.replace('</part-list>','<score-part id="Q"><part-name>Aux</part-name><score-instrument id="aux"><instrument-name>Aux</instrument-name></score-instrument><midi-instrument id="aux"><midi-channel>5</midi-channel></midi-instrument></score-part></part-list>')
      .replace('</score-partwise>','<part id="Q"><measure number="1"><attributes><divisions>1</divisions><staves>2</staves>'+role+'</attributes>'+change+'<forward><duration>4</duration></forward></measure></part></score-partwise>');
    const source = importScoreDocument(xml);
    const {text} = captureScorePassage(source,['hit'],'hit');
    const owner = await createScoreEditor(destination);
    const pasted = await owner.pasteClipboard(text,at,undefined,0);
    const expected = {endpoints:[['noteOn',channel,81,0],['noteOff',channel,81,4]],clip:[[81,0,4]]};
    assert.deepEqual(await performance(source),expected,location+' '+staffType+' source');
    assert.deepEqual(await performance(pasted.document),expected,location+' '+staffType+' paste');
    assert.equal((await owner.undo(1)).xml,destination.xml);
  }
});
