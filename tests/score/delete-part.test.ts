import { indexMusicXml } from '../../src/score/index.js';
import { endpointResiduals } from '../../src/score/midi-endpoints.js';
import { midiGroup } from './support/performance.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Element } from '@xmldom/xmldom';
import { parseMidi, writeMidi } from 'midi-file';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';

const xml = `<score-partwise><part-list><part-group type="start" number="1"/><score-part id="P"><part-name>P</part-name></score-part><part-group type="stop" number="1"/><score-part id="Q"><part-name>Q</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type><sound tempo="90"/></direction><forward><duration>4</duration></forward></measure><measure number="2"><forward><duration>4</duration></forward></measure></part><part id="Q"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><forward><duration>1</duration></forward></measure><measure number="2"><note id="n"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>`;
function events(bytes: Uint8Array) {
  const midi = parseMidi(bytes), ppq = midi.header.ticksPerBeat!;
  return midi.tracks.flatMap(track => { let tick = 0; return track.flatMap(event => { tick += event.deltaTime; return event.type === 'setTempo' ? [{ kind: 'tempo', at: tick / ppq, value: event.microsecondsPerBeat }] : event.type === 'noteOn' && event.velocity ? [{ kind: 'note', at: tick / ppq, value: event.noteNumber }] : []; }); }).sort((a,b) => a.at-b.at || a.kind.localeCompare(b.kind));
}
test('deleting a tempo-owning longest part preserves the surviving MIDI clock and history', async () => {
  const original = importScoreDocument(xml), editor = await createScoreEditor(original), before = events(await exportScoreMidi(original));
  const after = (await editor.apply([{ type:'delete-part', partId:'P' }], 0)).document;
  assert.deepEqual(events(await exportScoreMidi(after)), before);
  assert.deepEqual(inspectScoreDocument(after).parts.map(value => value.id), ['Q']);
  assert.equal(childElements(child(parseMusicXml(after.xml).documentElement!, 'part-list')!, 'part-group').length, 0); assert.equal((await editor.undo(1)).xml, original.xml); assert.equal((await editor.redo(2)).xml, after.xml);
  const current = editor.snapshot(); await assert.rejects(async () => await editor.apply([{type:'delete-part',partId:'Q'}],3)); assert.deepEqual(editor.snapshot(),current);
});
test('deleting the sole MIDI mapped part retains its controller events and XML part can play', async () => {
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[{type:'controller',deltaTime:0,channel:0,controllerType:7,value:100},{type:'noteOn',deltaTime:483,channel:0,noteNumber:60,velocity:80},{type:'noteOff',deltaTime:480,channel:0,noteNumber:60,velocity:64},{type:'endOfTrack',deltaTime:0}]]}));
  const original = structuredClone((await importMidiScore(bytes,{title:'Test',grid:'1/16'})).document), id=inspectScoreDocument(original).parts[0]!.id, editor=await createScoreEditor(original);
  const result=(await editor.apply([{type:'add-part',partId:'Q',name:'Q',presetId: 'treble-staff',referenceStaff: 1, referencePartId:id},{type:'delete-part',partId:id},{type:'insert-event',position:{partId:'Q',measureIndex:0,offset:'0',voice:'1',staff:1},duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:4}}]}}],0)).document;
  const group=result.groups[0]!; assert.equal(group.kind,'midi'); if(group.kind!=='midi') return;
  assert.deepEqual(group.parts,[]); assert.deepEqual(performanceNotes(group.performance),[]);
  const midi=parseMidi(await exportScoreMidi(result)); assert.ok(midi.tracks.flat().some(event=>event.type==='controller'&&event.controllerType===7)); assert.ok(midi.tracks.flat().some(event=>event.type==='noteOn'&&event.noteNumber===62&&event.velocity));
});

test('shared grace make-time survives an equal provider and rejects a unique effective insertion', async () => {
  const grace = (id: string) => `<note id="${id}"><grace make-time="1"/><pitch><step>D</step><octave>4</octave></pitch><type>eighth</type></note>`;
  const withGrace = xml.replace('<forward><duration>4</duration></forward></measure><measure number="2">', grace('gp') + '<forward><duration>4</duration></forward></measure><measure number="2">');
  const unique = await createScoreEditor(importScoreDocument(withGrace));
  await assert.rejects(async () => await unique.apply([{type:'delete-part',partId:'P'}],0), /grace timing/); assert.equal(unique.canUndo,false);
  const equal = await createScoreEditor(importScoreDocument(withGrace.replace('<forward><duration>1</duration></forward></measure><measure number="2">', grace('gq') + '<forward><duration>1</duration></forward></measure><measure number="2">')));
  assert.doesNotThrow(async () => await equal.apply([{type:'delete-part',partId:'P'}],0));
});

test('surviving MIDI endpoints retain their current time across part-local clock relocation', async () => {
  const { child, childElements, parseMusicXml, serializeMusicXml } = await import('../../src/score/xml.js');
  const { snapshotScoreDocument } = await import('../../src/score/snapshot.js');
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'noteOn',deltaTime:0,channel:0,noteNumber:60,velocity:80},
    {type:'noteOff',deltaTime:1920,channel:0,noteNumber:60,velocity:64},
    {type:'noteOn',deltaTime:3,channel:1,noteNumber:64,velocity:90},
    {type:'noteOff',deltaTime:480,channel:1,noteNumber:64,velocity:64},
    {type:'endOfTrack',deltaTime:0},
  ]]}));
  const imported=(await importMidiScore(bytes,{title:'Offsets',grid:'1/16'})).document;
  const dom=parseMusicXml(imported.xml), part=childElements(dom.documentElement!,'part')[1]!, first=childElements(part,'measure')[0]!;
  const attributes=child(first,'attributes')!, divisions=Number(child(attributes,'divisions')!.textContent);
  for(const node of childElements(first)) if(node.localName==='note'||node.localName==='forward'||node.localName==='backup') first.removeChild(node);
  const forward=dom.createElement('forward'), duration=dom.createElement('duration');duration.textContent=String(divisions);forward.appendChild(duration);first.appendChild(forward);
  const groupBefore = midiGroup(imported);
  groupBefore.endpointResiduals = endpointResiduals(groupBefore.performance, imported.bindings.map(({noteId,source}) => ({noteId,sourceId:source.sourceId})), indexMusicXml(dom));
  const relocated = {...imported, xml:serializeMusicXml(dom)};
  const editor=await createScoreEditor(snapshotScoreDocument(relocated)), note=inspectScoreDocument(editor.snapshot()).notes.find(value=>value.partId==='P2'&&value.kind==='pitched')!;
  const changed=(await editor.apply([{type:'set-duration',noteIds:[note.id],duration:{value:'half',dots:0}},{type:'delete-part',partId:'P1'}],0)).document;
  const group=changed.groups[0]!; if(group.kind!=='midi') throw Error();
  assert.deepEqual(performanceNotes(group.performance).map(value=>[value.startTick,value.endTick]),[[1923,2883]]);
  assert.deepEqual(group.endpointResiduals.map(value=>[value.startTicks,value.endTicks]),[['3','3']]);
  const next=(await editor.apply([{type:'set-duration',noteIds:[note.id],duration:{value:'quarter',dots:0}}],1)).document;
  if(next.groups[0]!.kind!=='midi') throw Error();
  assert.deepEqual(performanceNotes(next.groups[0]!.performance).map(value=>[value.startTick,value.endTick]),[[1923,2403]]);
});

test('Clip endpoints survive deletion clock relocation and a later duration edit', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { child, childElements, parseMusicXml, serializeMusicXml } = await import('../../src/score/xml.js');
  const { indexMusicXml } = await import('../../src/score/index.js');
  const { clipEndpointResiduals } = await import('../../src/score/clip-validation.js');
  const imported=(await importClipScore([{pitch:64,startTime:4.05,duration:1}],{title:'Clip',sourceEndBeat:8,grid:'1/16'})).document;
  const initial=structuredClone(imported), partId=inspectScoreDocument(initial).parts[0]!.id;
  const extended=(await (await createScoreEditor(initial)).apply([{type:'add-part',partId:'Long',name:'Long',presetId: 'treble-staff',referenceStaff: 1, referencePartId:partId}],0)).document;
  const dom=parseMusicXml(extended.xml), part=childElements(dom.documentElement!,'part').find(value=>value.getAttribute('id')===partId)!, first=childElements(part,'measure')[0]!;
  const divisions=Number(child(child(first,'attributes')!,'divisions')!.textContent);
  for(const node of childElements(first)) if(['note','forward','backup'].includes(node.localName!)) first.removeChild(node);
  const f=dom.createElement('forward'),d=dom.createElement('duration');d.textContent=String(divisions);f.appendChild(d);first.appendChild(f);
  extended.xml=serializeMusicXml(dom); const group=extended.groups[0]!; if(group.kind!=='clip') throw Error();
  group.endpointResiduals=clipEndpointResiduals(group.sources, group.sourceOrigin, extended.bindings.map(({noteId,source}) => ({noteId,sourceId:source.sourceId})), indexMusicXml(dom));
  const editor=await createScoreEditor(extended), note=inspectScoreDocument(extended).notes.find(value=>value.partId===partId&&value.kind==='pitched')!;
  const result=(await editor.apply([{type:'delete-part',partId:'Long'}],extended.revision)).document;
  if(result.groups[0]!.kind!=='clip')throw Error();
  assert.equal(result.groups[0]!.sources[0]!.startTime,4.05);assert.equal(result.groups[0]!.sources[0]!.duration,1);
  const changed=(await editor.apply([{type:'set-duration',noteIds:[note.id],duration:{value:'half',dots:0}}],result.revision)).document;
  if(changed.groups[0]!.kind!=='clip')throw Error();
  assert.equal(changed.groups[0]!.sources[0]!.startTime,4.05);assert.equal(changed.groups[0]!.sources[0]!.duration,2);
});

test('migrates a meter already effective on the destination and reports staff conflicts', async () => {
  const changed=xml.replace('<measure number="2"><forward><duration>4</duration></forward>', '<measure number="2"><attributes><time><beats>4</beats><beat-type>4</beat-type></time></attributes><forward><duration>4</duration></forward>');
  const result=(await (await createScoreEditor(importScoreDocument(changed))).apply([{type:'delete-part',partId:'P'}],0)).document;
  const second=inspectScoreDocument(result).parts[0]!.measures[1]!;assert.deepEqual(second.meter,{beats:4,beatType:4});
  const conflict=changed.replace('<measure number="2"><attributes><time><beats>4</beats><beat-type>4</beat-type></time></attributes>', '<measure number="2"><attributes><time number="2"><beats>3</beats><beat-type>4</beat-type></time></attributes>');
  const editor=await createScoreEditor(importScoreDocument(conflict));await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/meter.*P.*measure 2/i);assert.equal(editor.canUndo,false);
});

test('repeat boundaries migrate while preserving a surviving barline style', async () => {
  const repeated=xml.replace('<part id="P"><measure number="1">','<part id="P"><measure number="1"><barline location="left"><repeat direction="forward"/></barline>')
    .replace('<measure number="2"><forward><duration>4</duration></forward></measure></part>', '<measure number="2"><forward><duration>4</duration></forward><barline><repeat direction="backward" times="2"/></barline></measure></part>')
    .replace('<duration>1</duration></note></measure></part>', '<duration>1</duration></note><barline><bar-style>light-heavy</bar-style></barline></measure></part>');
  const original=importScoreDocument(repeated), editor=await createScoreEditor(original), before=events(await exportScoreMidi(original));
  const after=(await editor.apply([{type:'delete-part',partId:'P'}],0)).document;
  assert.deepEqual(events(await exportScoreMidi(after)),before);
  const body=childElements(parseMusicXml(after.xml).documentElement!,'part')[0]!, barline=child(childElements(body,'measure')[1]!,'barline')!;
  assert.equal(child(barline,'bar-style')!.textContent,'light-heavy');assert.equal(child(barline,'repeat')!.getAttribute('times'),'2');
});

test('references are checked after tempo migration and reject deleted instrument identities', async () => {
  const withReference=xml.replace('<score-partwise>', '<score-partwise xmlns:xlink="http://www.w3.org/1999/xlink">')
    .replace('<direction><direction-type>', '<direction id="tempo-id"><direction-type>')
    .replace('<part id="Q"><measure number="1">', '<part id="Q"><measure number="1"><link xlink:href="#tempo-id"/>');
  const result=(await (await createScoreEditor(importScoreDocument(withReference))).apply([{type:'delete-part',partId:'P'}],0)).document;
  const doc=parseMusicXml(result.xml), direction=Array.from(doc.getElementsByTagName('direction')).find(value=>value.getAttribute('id')==='tempo-id');
  const link=doc.getElementsByTagName('link')[0]!;assert.ok(direction);assert.equal(link.getAttribute('xlink:href'),'#tempo-id');
  const dangling=xml.replace('<score-part id="P"><part-name>P</part-name></score-part>', '<score-part id="P"><part-name>P</part-name><score-instrument id="instrument-p"><instrument-name>P</instrument-name></score-instrument></score-part>')
    .replace('<note id="n"><pitch>', '<note id="n"><instrument id="instrument-p"/><pitch>');
  const editor=await createScoreEditor(importScoreDocument(dangling));await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/instrument-p/);assert.equal(editor.canUndo,false);
});

const referenceNamespaces = 'xmlns:x="urn:engraver" xmlns:l="http://www.w3.org/1999/xlink"';
const withAuthorReferences = (removed: string, retained: string) => xml.replace('<score-partwise>', `<score-partwise ${referenceNamespaces}>`)
  .replace('<part id="P"><measure number="1">', '<part id="P"><measure number="1">' + removed)
  .replace('<part id="Q"><measure number="1">', '<part id="Q"><measure number="1">' + retained);
const deleteP = { type: 'delete-part', partId: 'P' } as const;

test('deleting a part rolls back if a retained local reference would lose its target', async t => {
  const links = [
    ['ordinary href', 'id="site"', 'href="#site"'],
    ['encoded ordinary href', 'id="site"', 'href="#%73ite"'],
    ['ordinary endid on a dual-address target', 'id="site" xml:id="图形"', 'endid="site"'],
    ['encoded XLink on a dual-address target', 'id="site" xml:id="图形"', 'l:href="#%E5%9B%BE%E5%BD%A2"'],
    ['plain startid on an XML address', 'xml:id="site"', 'startid="site"'],
    ['encoded XLink on a whitespace-padded XML address', 'xml:id="  site  "', 'l:href="#%73ite"'],
    ['vendor IDREFS on an XML address', 'xml:id="site"', 'x:refs="elsewhere #site"'],
    ['same-value ordinary and XML addresses', 'id="site" xml:id="site"', 'l:href="#site"'],
  ] as const;
  for (const [name, identity, reference] of links) await t.test(name, async () => {
    const initial = importScoreDocument(withAuthorReferences(`<x:anchor ${identity}/>`, `<x:link ${reference}/>`));
    const editor = await createScoreEditor(initial);
    await assert.rejects(editor.apply([deleteP], 0), /still referenced by link/);
    assert.deepEqual(editor.snapshot(), initial);
    assert.equal(editor.canUndo, false);
  });
});

test('deleting a part allows outbound, external and already unresolved author links', async () => {
  const initial = importScoreDocument(withAuthorReferences(
    '<x:anchor xml:id="external-score"/><x:anchor id="bad%Q"/><x:anchor xml:id="historical"/>'
      + '<x:link l:href="#retained"/>',
    '<x:anchor xml:id="retained"/><x:anchor id="historical"/>'
      + '<x:link href="external-score"/><x:link l:href="#bad%Q"/><x:link href="#unresolved"/>'
      + '<x:link endid="historical"/>',
  ));
  const editor = await createScoreEditor(initial);
  const after = (await editor.apply([deleteP], 0)).document;
  const reopened = importScoreDocument(after.xml);
  assert.deepEqual(inspectScoreDocument(reopened).parts.map(part => part.id), ['Q']);
  const links = Array.from(parseMusicXml(reopened.xml).getElementsByTagNameNS('urn:engraver', 'link'));
  assert.deepEqual(links.map(link => link.attributes.item(0)!.value), ['external-score', '#bad%Q', '#unresolved', 'historical']);
  assert.equal((await editor.undo(1)).xml, initial.xml);
});

test('deleting a part preserves the addresses of migrated meter and tempo targets', async () => {
  const initial = importScoreDocument(withAuthorReferences('',
    '<x:link l:href="#%6Deter"/><x:link endid="plain-meter"/><x:link href="#beats"/><x:link href="#sound"/><x:link startid="plain-sound"/>')
    .replace('<time><beats>', '<time id="plain-meter" xml:id="meter"><beats xml:id="beats">')
    .replace('<sound tempo="90"/>', '<sound id="plain-sound" xml:id="sound" tempo="90"/>'));
  const editor = await createScoreEditor(initial);
  const after = (await editor.apply([deleteP], 0)).document;
  const reopened = importScoreDocument(after.xml);
  const root = parseMusicXml(reopened.xml).documentElement!;
  const parts = childElements(root, 'part');
  assert.deepEqual(parts.map(part => part.getAttribute('id')), ['Q']);
  const migrated = [['time', 'plain-meter', 'meter'], ['sound', 'plain-sound', 'sound']] as const;
  for (const [tag, ordinaryId, xmlId] of migrated) {
    const target = Array.from(parts[0]!.getElementsByTagName(tag)).find(node => node.getAttribute('id') === ordinaryId);
    assert.ok(target);
    const aliases = Array.from(root.getElementsByTagName('*')).filter(node => node.getAttribute('xml:id') === xmlId);
    assert.equal(aliases.length, 1);
    assert.ok(aliases[0] === target);
  }
  const referencedBeats = Array.from(parts[0]!.getElementsByTagName('beats'))
    .filter(beats => beats.getAttribute('xml:id') === 'beats');
  assert.deepEqual(referencedBeats.map(beats => beats.textContent), ['4']);
  assert.equal(parts[0]!.getElementsByTagName('sound')[0]!.getAttribute('tempo'), '90');
  assert.deepEqual(inspectScoreDocument(reopened).parts[0]!.measures[0]!.meter, { beats: 4, beatType: 4 });
  assert.equal((await editor.undo(1)).xml, initial.xml);
});

test('a tempo reduced to sound retains referenced direction and sound addresses', async t => {
  const cases = [
    { name: 'direction address alone', direction: 'xml:id="direction"', soundId: undefined },
    { name: 'direction and sound addresses', direction: 'xml:id="  direction  "', soundId: 'sound' },
    { name: 'same-value direction aliases and a sound address', direction: 'id="direction" xml:id="direction"', soundId: 'sound' },
  ];
  for (const { name, direction, soundId } of cases) await t.test(name, async () => {
    const source = withAuthorReferences('', '<x:link l:href="#%64irection"/>' + (soundId ? '<x:link startid="sound"/>' : ''))
      .replace('<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type><sound tempo="90"/></direction>',
        `<direction ${direction}><direction-type><words>Local tempo wording</words></direction-type><sound ${soundId ? 'id="sound"' : ''} tempo="90"/></direction>`);
    const initial = importScoreDocument(source);
    const beforeMidi = await exportScoreMidi(initial);
    const editor = await createScoreEditor(initial);
    const after = (await editor.apply([deleteP], 0)).document;
    const reopened = importScoreDocument(after.xml);
    const root = parseMusicXml(reopened.xml).documentElement!;
    const sound = root.getElementsByTagName('sound')[0]!;
    assert.equal(sound.getAttribute('tempo'), '90');
    const targets = Array.from(root.getElementsByTagName('*'));
    const links = Array.from(root.getElementsByTagNameNS('urn:engraver', 'link'));
    assert.equal(links.length, soundId ? 2 : 1);
    for (const link of links) {
      const href = link.getAttribute('l:href');
      const id = href ? decodeURIComponent(href.slice(1)) : link.getAttribute('startid');
      const matches = targets.filter(node => node.getAttribute('xml:id') === id || node.getAttribute('id') === id);
      assert.equal(matches.length, 1);
      assert.ok(matches[0] === sound);
    }
    assert.equal(root.getElementsByTagName('direction').length, 0);
    const afterMidi = await exportScoreMidi(reopened);
    const playback = events(afterMidi);
    assert.deepEqual(playback, events(beforeMidi));
    assert.ok(playback.some(event => event.kind === 'tempo' && event.value === 666667));
    const endpoints = (bytes: Uint8Array) => performanceNotes(parseMidiPerformance(bytes))
      .map(({ pitch, startTick, endTick, velocity }) => ({ pitch, startTick, endTick, velocity }));
    assert.equal(endpoints(afterMidi).length, 1);
    assert.deepEqual(endpoints(afterMidi), endpoints(beforeMidi));
    assert.equal((await editor.undo(1)).xml, initial.xml);
  });
});

test('deleting a singleton group excludes its disappearing links from repeat migration', async () => {
  const link = '<x:link l:href="#%70-mark"/>';
  const groupStart = `<part-group type="start" number="1">${link}</part-group>`;
  const groupEnd = `<part-group type="stop" number="1">${link}</part-group>`;
  const qDeclaration = '<score-part id="Q"><part-name>Q</part-name></score-part>';
  const repeat = (id: string) => `<barline location="left"><repeat id="${id}" direction="forward"/></barline>`;
  const source = withAuthorReferences(repeat('p-mark'), repeat('q-mark'))
    .replace('<part-group type="start" number="1"/>', groupStart)
    .replace('<part-group type="stop" number="1"/>', groupEnd);
  const initial = importScoreDocument(source);
  const editor = await createScoreEditor(initial);
  const after = (await editor.apply([deleteP], 0)).document;
  const root = parseMusicXml(after.xml).documentElement!;
  assert.deepEqual(inspectScoreDocument(after).parts.map(part => part.id), ['Q']);
  assert.equal(root.getElementsByTagName('part-group').length, 0);
  assert.equal(root.getElementsByTagNameNS('urn:engraver', 'link').length, 0);
  assert.equal(root.getElementsByTagName('repeat')[0]!.getAttribute('id'), 'q-mark');
  assert.equal((await editor.undo(1)).xml, initial.xml);

  const shared = importScoreDocument(source.replace(groupEnd + qDeclaration, qDeclaration + groupEnd));
  const conflictingEditor = await createScoreEditor(shared);
  await assert.rejects(conflictingEditor.apply([deleteP], 0), /repeat.*conflicts/);
  assert.deepEqual(conflictingEditor.snapshot(), shared);
  assert.equal(conflictingEditor.canUndo, false);
});

test('deleting a part keeps a referenced repeat bar when it can migrate intact', async () => {
  const source = withAuthorReferences(
    '<barline location="left" xml:id="repeat-bar"><repeat direction="forward"/></barline>',
    '<x:link l:href="#%72epeat-bar"/>',
  ).replace('<measure number="2"><forward><duration>4</duration></forward></measure></part>',
    '<measure number="2"><forward><duration>4</duration></forward><barline><repeat direction="backward"/></barline></measure></part>');
  const initial = importScoreDocument(source);
  const editor = await createScoreEditor(initial);
  const after = (await editor.apply([deleteP], 0)).document;
  const root = parseMusicXml(importScoreDocument(after.xml).xml).documentElement!;
  const targets = Array.from(root.getElementsByTagName('barline')).filter(bar => bar.getAttribute('xml:id') === 'repeat-bar');
  assert.equal(targets.length, 1);
  assert.equal(child(targets[0]!, 'repeat')!.getAttribute('direction'), 'forward');
  assert.equal((await editor.undo(1)).xml, initial.xml);

  const collision = importScoreDocument(source.replace('<part id="Q"><measure number="1">',
    '<part id="Q"><measure number="1"><barline location="left"><bar-style>regular</bar-style></barline>'));
  const conflictingEditor = await createScoreEditor(collision);
  await assert.rejects(conflictingEditor.apply([deleteP], 0), /still referenced by link \(repeat-bar\)/);
  assert.deepEqual(conflictingEditor.snapshot(), collision);
  assert.equal(conflictingEditor.canUndo, false);
});

test('tempo migration keeps sound offset and repeat pass while dropping local controls', async () => {
  const mixed=xml.replace('<part id="P"><measure number="1">','<part id="P"><measure number="1"><barline location="left"><repeat direction="forward"/></barline>')
    .replace('<sound tempo="90"/>','<offset sound="yes">1</offset><sound tempo="90" dynamics="55" damper-pedal="yes" time-only="2"><offset>2</offset></sound>')
    .replace('<measure number="2"><forward><duration>4</duration></forward></measure></part>', '<measure number="2"><forward><duration>4</duration></forward><barline><repeat direction="backward"/></barline></measure></part>');
  const original=importScoreDocument(mixed), before=events(await exportScoreMidi(original));
  const after=(await (await createScoreEditor(original)).apply([{type:'delete-part',partId:'P'}],0)).document;
  assert.deepEqual(events(await exportScoreMidi(after)),before);
  const sound=Array.from(parseMusicXml(after.xml).getElementsByTagName('sound')).find(value=>value.hasAttribute('tempo'))!;
  assert.equal(sound.hasAttribute('dynamics'),false);assert.equal(sound.hasAttribute('damper-pedal'),false);assert.equal(sound.getAttribute('time-only'),'2');
});

test('same-track MIDI channels remove only the deleted part notes and preserve other event IDs', async () => {
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'sysEx',deltaTime:0,data:[0x7d,4,0xf7]}, {type:'controller',channel:0,deltaTime:0,controllerType:7,value:90},
    {type:'noteOn',channel:0,deltaTime:0,noteNumber:60,velocity:80}, {type:'noteOn',channel:1,deltaTime:0,noteNumber:64,velocity:90},
    {type:'noteOff',channel:0,deltaTime:480,noteNumber:60,velocity:64}, {type:'noteOff',channel:1,deltaTime:0,noteNumber:64,velocity:60}, {type:'endOfTrack',deltaTime:0},
  ]]}));
  const original=structuredClone((await importMidiScore(bytes,{title:'Channels'})).document), group=original.groups[0]!;if(group.kind!=='midi')throw Error();
  const before=performanceNotes(group.performance), removed=before.find(value=>value.channel===1)!, retained=before.find(value=>value.channel===2)!;
  const context=group.performance.tracks.flatMap(track=>track.events).filter(event=>![removed.onEventId,removed.offEventId,retained.onEventId,retained.offEventId].includes(event.id));
  const result=(await (await createScoreEditor(original)).apply([{type:'delete-part',partId:'P1'}],0)).document;
  if(result.groups[0]!.kind!=='midi')throw Error();
  const after=result.groups[0]!;assert.deepEqual(performanceNotes(after.performance).map(note=>note.id),[retained.id]);
  assert.deepEqual(after.performance.tracks.flatMap(track=>track.events).filter(event=>![retained.onEventId,retained.offEventId].includes(event.id)),context);
});

test('extending a measure preserves the next measure inherited divisions', async () => {
  const source=`<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part><score-part id="Q"><part-name>Q</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>2</divisions></attributes><forward><duration>3</duration></forward></measure><measure number="2"><forward><duration>2</duration></forward></measure></part><part id="Q"><measure number="1"><attributes><divisions>1</divisions></attributes><forward><duration>1</duration></forward></measure><measure number="2"><note id="n"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>`;
  const original=importScoreDocument(source), before=events(await exportScoreMidi(original));
  const result=(await (await createScoreEditor(original)).apply([{type:'delete-part',partId:'P'}],0)).document;
  assert.deepEqual(events(await exportScoreMidi(result)),before);assert.equal(inspectScoreDocument(result).notes.find(note=>note.id==='n')!.duration,'1');
});

test('overlapping groups retain their members and empty boundaries disappear in one batch', async () => {
  const { child, childElements, parseMusicXml } = await import('../../src/score/xml.js');
  const names=['P1','P2','P3','P4'];
  const declarations=names.map(id=>`<score-part id="${id}"><part-name>${id}</part-name></score-part>`);
  const source=`<score-partwise xmlns:x="urn:test"><part-list><part-group type="start" number="1"/>${declarations[0]}<part-group type="start" number="2"/>${declarations[1]}<x:keep value="yes"/><part-group type="stop" number="1"/>${declarations[2]}<part-group type="stop" number="2"/>${declarations[3]}</part-list>${names.map(id=>`<part id="${id}"><measure number="1"><attributes><divisions>1</divisions></attributes><forward><duration>1</duration></forward></measure></part>`).join('')}</score-partwise>`;
  const original=importScoreDocument(source),editor=await createScoreEditor(original);
  const result=(await editor.apply([{type:'delete-part',partId:'P2'},{type:'delete-part',partId:'P1'},{type:'delete-part',partId:'P3'}],0)).document;
  const list=child(parseMusicXml(result.xml).documentElement!,'part-list')!;
  assert.deepEqual(childElements(list).map(node=>node.localName),['keep','score-part']);
  assert.equal(childElements(list)[0]!.getAttribute('value'),'yes');assert.equal((await editor.undo(1)).xml,original.xml);assert.equal((await editor.redo(2)).xml,result.xml);
});

test('unrelated local playback notation remains editable when deleting another part', async () => {
  const rich=xml.replace('<note id="n"><pitch>', '<note id="n" pizzicato="yes"><pitch>').replace('<duration>1</duration></note></measure></part>', '<duration>1</duration><play><other-play type="custom">value</other-play></play></note></measure></part>');
  const editor=await createScoreEditor(importScoreDocument(rich));
  const result=(await editor.apply([{type:'delete-part',partId:'P'},{type:'set-pitch',noteId:'n',pitch:{step:'D',octave:4}}],0)).document;
  const note=inspectScoreDocument(result).notes.find(value=>value.id==='n')!;assert.equal(note.midiPitch,62);
  const node=Array.from(parseMusicXml(result.xml).getElementsByTagName('note')).find(value=>value.getAttribute('id')==='n')!;
  assert.equal(node.getAttribute('pizzicato'),'yes');assert.equal(child(node,'play')?.textContent,'value');
});

test('later tempo editing in the same batch acts on the migrated marking', async () => {
  const source=xml.replace('<metronome>', '<metronome id="tempo">').replace('<sound tempo="90"/>', '');
  const result=(await (await createScoreEditor(importScoreDocument(source))).apply([
    {type:'delete-part',partId:'P'},
    {type:'update-annotation',annotationId:'tempo',change:{kind:'tempo',perMinute:'120'}},
  ],0)).document;
  const tempos=events(await exportScoreMidi(result)).filter(value=>value.kind==='tempo');assert.ok(tempos.some(value=>value.value===500000));assert.ok(!tempos.some(value=>value.value===666667));
});

test('empty Clip groups retain their identity after removing the linked part', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const imported=structuredClone((await importClipScore([{pitch:60,startTime:0,duration:1}],{title:'Clip'})).document);
  const partId=inspectScoreDocument(imported).parts[0]!.id, groupId=imported.groups[0]!.id;
  for (const routing of [undefined, 'part'] as const) {
    const input=structuredClone(imported);if(routing) input.groups[0]!.routing=routing;
    const result=(await (await createScoreEditor(input)).apply([{type:'add-part',partId:'Q',name:'Q',presetId: 'treble-staff',referenceStaff: 1, referencePartId:partId},{type:'delete-part',partId}],0)).document;
    if(result.groups[0]!.kind!=='clip')throw Error();
    assert.equal(result.groups[0]!.id,groupId);assert.equal(result.groups[0]!.routing,routing);
    assert.deepEqual(result.groups[0]!.sources,[]);assert.deepEqual(result.groups[0]!.endpointResiduals,[]);
  }
});

test('alternate endings preserve the surviving occurrence sequence', async () => {
  const p=(n:number,open:string,close:string)=>`<measure number="${n}">${open}<forward><duration>1</duration></forward>${close}</measure>`;
  const q=(n:number,step:string)=>`<measure number="${n}"><note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration></note></measure>`;
  const source=`<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part><score-part id="Q"><part-name>Q</part-name></score-part></part-list><part id="P">${p(1,'<barline location="left"><repeat direction="forward"/></barline>','')}${p(2,'<barline location="left"><ending type="start" number="1"/></barline>','<barline><ending type="stop" number="1"/><repeat direction="backward"/></barline>')}${p(3,'<barline location="left"><ending type="start" number="2"/></barline>','<barline><ending type="stop" number="2"/></barline>')}</part><part id="Q">${q(1,'C')}${q(2,'D')}${q(3,'E')}</part></score-partwise>`;
  const original=importScoreDocument(source),before=events(await exportScoreMidi(original));
  const result=(await (await createScoreEditor(original)).apply([{type:'delete-part',partId:'P'}],0)).document;
  assert.deepEqual(events(await exportScoreMidi(result)),before);
});

test('middle barline symbols retain their measure position', async () => {
  const { indexMusicXml }=await import('../../src/score/index.js');
  const source=`<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part><score-part id="Q"><part-name>Q</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><forward><duration>1</duration></forward><barline location="middle" segno="S"><segno/></barline><forward><duration>3</duration></forward></measure></part><part id="Q"><measure number="1"><attributes><divisions>1</divisions></attributes><forward><duration>2</duration></forward><barline location="middle"><bar-style>dotted</bar-style></barline><forward><duration>2</duration></forward></measure></part></score-partwise>`;
  const result=(await (await createScoreEditor(importScoreDocument(source))).apply([{type:'delete-part',partId:'P'}],0)).document;
  const entries=indexMusicXml(parseMusicXml(result.xml)).measures[0]!.entries.filter(value=>value.node.nodeType===1&&(value.node as Element).localName==='barline');
  assert.deepEqual(entries.map(value=>[value.before.toFraction(),(value.node as Element).getAttribute('segno')]).sort(),[['1','S'],['2',null]]);
});

function midiTimeline(bytes: Uint8Array) {
  const midi=parseMidi(bytes), ppq=midi.header.ticksPerBeat!;
  return midi.tracks.map(track=>{let tick=0;return track.flatMap(event=>{tick+=event.deltaTime;return event.type==='setTempo'? [{kind:'tempo',at:tick/ppq,value:event.microsecondsPerBeat}]:event.type==='controller'? [{kind:`cc${event.controllerType}`,at:tick/ppq,value:event.value}]:event.type==='endOfTrack'? [{kind:'end',at:tick/ppq,value:0}]:[];});});
}
const reviewAttrs='<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
const reviewForward=(duration:number)=>`<forward><duration>${duration}</duration></forward>`;
const reviewNote='<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>';
const reviewMeasure=(content:string,number=1)=>`<measure number="${number}">${content}</measure>`;
const reviewScore=(p:string,q:string)=>`<score-partwise version="4.0"><part-list><score-part id="P"><part-name>P</part-name></score-part><score-part id="Q"><part-name>Q</part-name></score-part></part-list><part id="P">${p}</part><part id="Q">${q}</part></score-partwise>`;
const madeGrace='<note><grace make-time="1"/><pitch><step>D</step><octave>4</octave></pitch><type>eighth</type></note>';
test('metronome retains its sound-owned offset when the sound contained local controls',async()=>{
  const source=reviewScore(reviewMeasure(reviewAttrs+'<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type><offset sound="yes">1</offset><sound dynamics="55" time-only="1"><offset>2</offset></sound></direction>'+reviewForward(4)),reviewMeasure(reviewAttrs+reviewNote+reviewForward(3)));
  const original=importScoreDocument(source), before=midiTimeline(await exportScoreMidi(original));
  const after=(await (await createScoreEditor(original)).apply([{type:'delete-part',partId:'P'}],0)).document, rendered=midiTimeline(await exportScoreMidi(after));
  assert.deepEqual(before.flat().filter(e=>e.kind==='tempo'),rendered.flat().filter(e=>e.kind==='tempo'));
  assert.deepEqual(rendered.flat().filter(e=>e.kind==='tempo'&&e.value===666667).map(e=>e.at),[2]);
  const doc=parseMusicXml(after.xml),sound=doc.getElementsByTagName('sound')[0]!;assert.equal(sound.hasAttribute('dynamics'),false);assert.equal(sound.getAttribute('time-only'),'1');assert.equal(child(sound,'offset')!.textContent,'2');
});
test('missing incomplete tail measures retain exact spans and repeated occurrence length',async()=>{
  const source=reviewScore(reviewMeasure(reviewAttrs+'<barline location="left"><repeat direction="forward"/></barline>'+reviewForward(4))+reviewMeasure(reviewForward(1)+'<barline><repeat direction="backward"/></barline>',2),reviewMeasure(reviewAttrs+reviewNote+reviewForward(3)));
  const original=importScoreDocument(source),before=midiTimeline(await exportScoreMidi(original));
  const after=(await (await createScoreEditor(original)).apply([{type:'delete-part',partId:'P'}],0)).document, rendered=midiTimeline(await exportScoreMidi(after));
  assert.deepEqual(inspectScoreDocument(after).parts[0]!.measures.map(m=>m.duration),['4','1']);
  assert.deepEqual(before[0]!.filter(e=>e.kind==='end'),rendered[0]!.filter(e=>e.kind==='end'));assert.equal(rendered[0]!.find(e=>e.kind==='end')!.at,10);
});
test('unique grace insertion affecting surviving pedal and final clock rejects atomically, equal provider survives',async()=>{
  const p=reviewMeasure(reviewAttrs+reviewForward(2)+madeGrace+reviewForward(2));
  const q=reviewMeasure(reviewAttrs+'<sound damper-pedal="yes"/>'+reviewNote+reviewForward(2)+'<sound damper-pedal="no"/>'+reviewForward(1));
  const initial=importScoreDocument(reviewScore(p,q)),editor=await createScoreEditor(initial),before=midiTimeline(await exportScoreMidi(initial));
  assert.deepEqual(before.flat().filter(e=>e.kind==='cc64').map(e=>[e.at,e.value]),[[0,127],[4,0]]);assert.equal(before[0]!.find(e=>e.kind==='end')!.at,5);
  await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/grace timing/);assert.deepEqual(editor.snapshot(),initial);assert.equal(editor.canUndo,false);assert.equal(editor.canRedo,false);
  const equalQ=reviewMeasure(reviewAttrs+'<sound damper-pedal="yes"/>'+reviewNote+reviewForward(1)+madeGrace+reviewForward(1)+'<sound damper-pedal="no"/>'+reviewForward(1));
  const equivalent=importScoreDocument(reviewScore(p,equalQ)), beforeEqual=midiTimeline(await exportScoreMidi(equivalent));
  const result=(await (await createScoreEditor(equivalent)).apply([{type:'delete-part',partId:'P'}],0)).document, afterEqual=midiTimeline(await exportScoreMidi(result));
  assert.deepEqual(afterEqual.flat().filter(e=>e.kind==='cc64').map(e=>[e.at,e.value]),beforeEqual.flat().filter(e=>e.kind==='cc64').map(e=>[e.at,e.value]));
  assert.equal(afterEqual[0]!.find(e=>e.kind==='end')!.at,beforeEqual[0]!.find(e=>e.kind==='end')!.at);
});
test('grace insertion at the final boundary still protects later offset pedal events',async()=>{
  const p=reviewMeasure(reviewAttrs+reviewForward(4)+madeGrace);
  const q=reviewMeasure(reviewAttrs+reviewNote+reviewForward(3)+'<direction><direction-type><pedal type="stop"/></direction-type><offset sound="yes">1</offset></direction>');
  const original=importScoreDocument(reviewScore(p,q)), editor=await createScoreEditor(original), before=midiTimeline(await exportScoreMidi(original));
  assert.deepEqual(before.flat().filter(e=>e.kind==='cc64').map(e=>e.at),[6]);assert.equal(before[0]!.find(e=>e.kind==='end')!.at,4);
  await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/grace timing/);assert.deepEqual(editor.snapshot(),original);assert.equal(editor.canUndo,false);
});

test('zero-span tail uses a compatible surviving part or reports an atomic conflict',async ()=>{
  const part=(id:string,body:string)=>`<part id="${id}">${body}</part>`;
  const declaration=(id:string)=>`<score-part id="${id}"><part-name>${id}</part-name></score-part>`;
  const p=part('P',reviewMeasure('<attributes><divisions>1</divisions></attributes>'+reviewForward(4))+reviewMeasure('',2));
  const q=part('Q',reviewMeasure(reviewAttrs+reviewForward(4)));
  const r=part('R',reviewMeasure('<attributes><divisions>1</divisions></attributes>'+reviewForward(4))+reviewMeasure('',2));
  const score=(extra:string)=>`<score-partwise><part-list>${declaration('P')}${declaration('Q')}${extra?declaration('R'):''}</part-list>${p}${q}${extra}</score-partwise>`;
  const conflict=importScoreDocument(score('')), editor=await createScoreEditor(conflict);
  await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/zero-length measure 2/);assert.deepEqual(editor.snapshot(),conflict);assert.equal(editor.canUndo,false);
  const compatible=(await (await createScoreEditor(importScoreDocument(score(r)))).apply([{type:'delete-part',partId:'P'}],0)).document;
  assert.deepEqual(inspectScoreDocument(compatible).parts.find(value=>value.id==='R')!.measures.map(value=>value.duration),['4','0']);
});

test('an unmatched make-time before the final score clock is rejected even after all notes end',async()=>{
  const source=reviewScore(reviewMeasure(reviewAttrs+reviewForward(2)+madeGrace+reviewForward(2)),reviewMeasure(reviewAttrs+reviewNote+reviewForward(3)));
  const original=importScoreDocument(source), before=midiTimeline(await exportScoreMidi(original)), editor=await createScoreEditor(original);
  assert.equal(before[0]!.find(event=>event.kind==='end')!.at,5);await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/grace timing/);
  assert.deepEqual(editor.snapshot(),original);assert.equal(editor.canUndo,false);
});
test('make-time dependency respects repeated playback pass for offset controls',async()=>{
  const repeated='<barline location="left"><repeat direction="forward"/></barline>', end='<barline><repeat direction="backward"/></barline>';
  const conditional=madeGrace.replace('<note>', '<note time-only="2">');
  const p=reviewMeasure(reviewAttrs+repeated+reviewForward(4)+conditional+end);
  const q=(pass:number)=>reviewMeasure(reviewAttrs+reviewNote+reviewForward(3)+`<sound damper-pedal="no" time-only="${pass}"><offset>1</offset></sound>`);
  const safe=importScoreDocument(reviewScore(p,q(1))),before=midiTimeline(await exportScoreMidi(safe));
  const result=(await (await createScoreEditor(safe)).apply([{type:'delete-part',partId:'P'}],0)).document,after=midiTimeline(await exportScoreMidi(result));
  assert.deepEqual(after.flat().filter(event=>event.kind==='cc64').map(event=>event.at),before.flat().filter(event=>event.kind==='cc64').map(event=>event.at));
  assert.equal(after[0]!.find(event=>event.kind==='end')!.at,before[0]!.find(event=>event.kind==='end')!.at);
  const affected=importScoreDocument(reviewScore(p,q(2))),editor=await createScoreEditor(affected);
  await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/grace timing/);assert.deepEqual(editor.snapshot(),affected);
});
test('make-time detects a later offset instrument change',async()=>{
  const p=reviewMeasure(reviewAttrs+reviewForward(4)+madeGrace);
  const q=reviewMeasure(reviewAttrs+reviewNote+reviewForward(3)+'<sound><midi-instrument id="IQ"><midi-program>2</midi-program></midi-instrument><offset>1</offset></sound>');
  const source=reviewScore(p,q).replace('<score-part id="Q"><part-name>Q</part-name></score-part>','<score-part id="Q"><part-name>Q</part-name><score-instrument id="IQ"><instrument-name>Q</instrument-name></score-instrument><midi-instrument id="IQ"><midi-channel>2</midi-channel><midi-program>1</midi-program></midi-instrument></score-part>');
  const original=importScoreDocument(source),midi=parseMidi(await exportScoreMidi(original));
  const changes=midi.tracks.flatMap(track=>{let tick=0;return track.flatMap(event=>{tick+=event.deltaTime;return event.type==='programChange'&&event.programNumber===1?[tick/midi.header.ticksPerBeat!]:[];});});
  assert.deepEqual(changes,[6]);const editor=await createScoreEditor(original);await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/grace timing/);assert.deepEqual(editor.snapshot(),original);
});
test('make-time exactly at the final boundary with no later event can be removed',async()=>{
  const original=importScoreDocument(reviewScore(reviewMeasure(reviewAttrs+reviewForward(4)+madeGrace),reviewMeasure(reviewAttrs+reviewNote+reviewForward(3))));
  const before=midiTimeline(await exportScoreMidi(original)), result=(await (await createScoreEditor(original)).apply([{type:'delete-part',partId:'P'}],0)).document;
  assert.equal(midiTimeline(await exportScoreMidi(result))[0]!.find(event=>event.kind==='end')!.at,before[0]!.find(event=>event.kind==='end')!.at);
});

test('make-time protects a global tempo that would migrate beyond the final boundary',async()=>{
  const p=reviewMeasure(reviewAttrs+reviewForward(4)+madeGrace+'<sound tempo="90"><offset>1</offset></sound>');
  const q=reviewMeasure(reviewAttrs+reviewNote+reviewForward(3));
  const original=importScoreDocument(reviewScore(p,q)), before=midiTimeline(await exportScoreMidi(original));
  assert.deepEqual(before.flat().filter(event=>event.kind==='tempo'&&event.value===666667).map(event=>event.at),[6]);
  const editor=await createScoreEditor(original);await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/grace timing/);assert.deepEqual(editor.snapshot(),original);
});

test('a later unsupported local-only expression does not gate unrelated deletion',async ()=>{
  const p=reviewMeasure(reviewAttrs+reviewForward(4)+madeGrace);
  const q=reviewMeasure(reviewAttrs+reviewNote+reviewForward(3)+'<sound dynamics="uninterpreted"><offset>1</offset></sound>');
  const original=importScoreDocument(reviewScore(p,q)),result=(await (await createScoreEditor(original)).apply([{type:'delete-part',partId:'P'}],0)).document;
  const sound=parseMusicXml(result.xml).getElementsByTagName('sound')[0]!;assert.equal(sound.getAttribute('dynamics'),'uninterpreted');assert.deepEqual(inspectScoreDocument(result).parts.map(value=>value.id),['Q']);
});
test('a relevant malformed global tempo is not silently discarded during make-time analysis',async ()=>{
  const p=reviewMeasure(reviewAttrs+reviewForward(4)+madeGrace);
  const q=reviewMeasure(reviewAttrs+reviewNote+reviewForward(3)+'<sound tempo="uninterpreted"><offset>1</offset></sound>');
  const original=importScoreDocument(reviewScore(p,q)),editor=await createScoreEditor(original);
  await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/tempo/);assert.deepEqual(editor.snapshot(),original);assert.equal(editor.canUndo,false);
});

function decodedPartNotes(bytes: Uint8Array, channel: number) {
  const midi=parseMidi(bytes), ppq=midi.header.ticksPerBeat!, notes: {pitch:number;start:number;end:number}[]=[];
  for (const track of midi.tracks) {
    let tick=0; const active=new Map<number,number[]>();
    for (const event of track) {
      tick+=event.deltaTime;
      if (event.type==='noteOn' && event.channel===channel && event.velocity) { const entries=active.get(event.noteNumber)??[];entries.push(tick/ppq);active.set(event.noteNumber,entries); }
      else if ((event.type==='noteOff' || event.type==='noteOn' && !event.velocity) && event.channel===channel) {
        const start=active.get(event.noteNumber)?.shift();assert.notEqual(start,undefined);notes.push({pitch:event.noteNumber,start:start!,end:tick/ppq});
      }
    }
    assert.ok([...active.values()].every(entries=>!entries.length));
  }
  return notes;
}
test('final-boundary make-time can be deleted when a surviving grace borrows from the previous note',async()=>{
  const whole=(octave:number,id:string)=>`<note id="${id}n"><pitch><step>C</step><octave>${octave}</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>`;
  const grace=(octave:number,id:string,timing:string)=>`<note id="${id}g"><grace ${timing}/><pitch><step>D</step><octave>${octave}</octave></pitch><voice>1</voice><type>eighth</type></note>`;
  const declarations=['P','Q'].map((id,i)=>`<score-part id="${id}"><part-name>${id}</part-name><score-instrument id="${id}I"><instrument-name>${id}</instrument-name></score-instrument><midi-instrument id="${id}I"><midi-channel>${i+1}</midi-channel><midi-program>1</midi-program></midi-instrument></score-part>`).join('');
  const source=`<score-partwise><part-list>${declarations}</part-list><part id="P">${reviewMeasure(reviewAttrs+whole(3,'P')+grace(3,'P','make-time="1"'))}</part><part id="Q">${reviewMeasure(reviewAttrs+whole(4,'Q')+grace(4,'Q','steal-time-previous="25"'))}</part></score-partwise>`;
  const original=importScoreDocument(source),before=await exportScoreMidi(original),editor=await createScoreEditor(original);
  const expected=[{pitch:60,start:0,end:3},{pitch:62,start:3,end:4}];assert.deepEqual(decodedPartNotes(before,1),expected);
  const result=(await editor.apply([{type:'delete-part',partId:'P'}],0)).document,after=await exportScoreMidi(result);
  assert.deepEqual(decodedPartNotes(after,1),expected);assert.equal(midiTimeline(before)[0]!.find(value=>value.kind==='end')!.at,4);assert.equal(midiTimeline(after)[0]!.find(value=>value.kind==='end')!.at,4);
  assert.equal((await editor.undo(1)).xml,original.xml);assert.equal((await editor.redo(2)).xml,result.xml);
});
test('mid-measure make-time still rejects when surviving sounding notes shift',async()=>{
  const p=reviewMeasure(reviewAttrs+reviewForward(2)+madeGrace+reviewForward(2));
  const q=reviewMeasure(reviewAttrs+reviewForward(2)+reviewNote+reviewForward(1));
  const original=importScoreDocument(reviewScore(p,q)),before=await exportScoreMidi(original),editor=await createScoreEditor(original);
  assert.deepEqual(decodedPartNotes(before,1),[{pitch:60,start:3,end:4}]);
  await assert.rejects(async ()=>await editor.apply([{type:'delete-part',partId:'P'}],0),/grace timing/);assert.deepEqual(editor.snapshot(),original);assert.equal(editor.canUndo,false);
});

test('an unrelated unplayable grace lane does not gate boundary deletion',async ()=>{
  const p=reviewMeasure(reviewAttrs+'<note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><voice>1</voice></note>'+madeGrace);
  const q=reviewMeasure(reviewAttrs+'<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice></note><note><grace steal-time-previous="25"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note><backup><duration>3</duration></backup><note id="unrelated"><grace/><pitch><step>G</step><octave>4</octave></pitch><voice>2</voice><type>eighth</type></note>'+reviewForward(3));
  const result=(await (await createScoreEditor(importScoreDocument(reviewScore(p,q)))).apply([{type:'delete-part',partId:'P'}],0)).document;
  assert.equal(inspectScoreDocument(result).notes.find(note=>note.id==='unrelated')!.voice,'2');
});

test('deleting a final played make-time ignores controls beyond an unreachable ending tail', async () => {
  const forward = '<barline location="left"><repeat direction="forward"/></barline>';
  const skipped = '<barline location="left"><ending type="start" number="2"/></barline><forward><duration>1</duration></forward><barline><ending type="stop" number="2"/><repeat direction="backward" times="1"/></barline>';
  const p = reviewMeasure(reviewAttrs + forward + reviewForward(1)) + reviewMeasure(reviewForward(1), 2) + reviewMeasure('<attributes><time><senza-misura/></time></attributes>' + madeGrace, 3) + reviewMeasure(skipped, 4);
  const q = reviewMeasure(reviewAttrs + reviewNote) + reviewMeasure(reviewForward(1), 2) + reviewMeasure('<attributes><time><senza-misura/></time></attributes>', 3) + reviewMeasure('<sound tempo="90"><offset>10</offset></sound>' + reviewForward(1), 4);
  const original = importScoreDocument(reviewScore(p, q)), editor = await createScoreEditor(original);
  const before = await exportScoreMidi(original), result = (await editor.apply([{ type: 'delete-part', partId: 'P' }], 0)).document;
  assert.deepEqual(events(await exportScoreMidi(result)), events(before).filter(value => value.kind === 'tempo' || value.value === 60));
  assert.equal((await editor.undo(1)).xml, original.xml);
});

const staffMeter = (partId: string, measureIndex = 0, beats = 5) => ({
  type: 'set-time-signature' as const, scope: 'staff' as const, staff: 1, partId, measureIndex,
  offset: '0', groups: [{ beats, beatType: 8 }],
});

test('deleting a part removes its staff meters even when the next part uses the same signature', async () => {
  const editor = await createScoreEditor(importScoreDocument(xml));
  const written = await editor.apply([staffMeter('P', 0, 7), staffMeter('P', 1), staffMeter('Q')], 0);
  const { document } = await editor.apply([deleteP], 1);
  const retained = inspectScoreDocument(written.document).declarations.filter(d => d.partId === 'Q');
  assert.deepEqual(inspectScoreDocument(document).declarations, retained);
});

test('migrated meter events preserve the surviving staff signature and the original clock', async () => {
  const numbered = reviewAttrs.replace('<time>', '<time number="1">');
  const original = importScoreDocument(reviewScore(
    reviewMeasure(reviewAttrs + reviewForward(4)) + reviewMeasure(reviewForward(1) + reviewAttrs + reviewForward(3), 2) +
      reviewMeasure(numbered + reviewForward(4), 3),
    reviewMeasure(numbered) + reviewMeasure('', 2) + reviewMeasure('', 3),
  ));
  const editor = await createScoreEditor(original);
  const written = await editor.apply([staffMeter('P', 2), staffMeter('Q', 0, 7)], 0);
  const { document } = await editor.apply([deleteP], 1);
  const remaining = inspectScoreDocument(importScoreDocument(document.xml));
  assert.deepEqual(remaining.declarations, inspectScoreDocument(written.document).declarations.filter(d => d.partId === 'Q'));
  const midi = parseMidi(await exportScoreMidi(document));
  let tick = 0;
  assert.deepEqual(midi.tracks[0]!.flatMap(event => {
    tick += event.deltaTime;
    return event.type === 'timeSignature' ? [[tick / midi.header.ticksPerBeat!, event.numerator, event.denominator]] : [];
  }), [[0, 4, 4], [5, 4, 4], [8, 4, 4]]);
});

test('a link from another part to a deleted staff meter blocks the edit instead of moving its target', async () => {
  const source = withAuthorReferences('', '<x:link l:href="#linked-meter"/>')
    .replace('<time>', '<time number="1" id="linked-meter">');
  const editor = await createScoreEditor(importScoreDocument(source));
  const { document } = await editor.apply([staffMeter('P'), staffMeter('Q')], 0);
  await assert.rejects(editor.apply([deleteP], 1), /still referenced by link/);
  assert.deepEqual(editor.snapshot(), document);
});
