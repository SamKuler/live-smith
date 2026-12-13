import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { encodeScoreClipboard } from '../../src/score/clipboard-codec.js';
import { captureScorePassage, prepareScoreClipboard } from '../../src/score/clipboard-fragment.js';
import { parseScoreClipboard } from '../../src/score/clipboard-validation.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';

const target = { partId: 'P', voice: '1', staff: 1, measureIndex: 0, offset: '1' };
const destination = () => createScoreDocument({ title: 'Target', parts: [{ id: 'P', name: 'Piano', presetId: 'treble-staff' }],
  measures: 2, meter: { beats: 4, beatType: 4 } });
const score = (body: string, setup = '') => importScoreDocument(`<score-partwise xmlns:ext="urn:private">
  <part-list><score-part id="S"><part-name>Violin</part-name></score-part></part-list>
  <part id="S"><measure number="1"><attributes><divisions>3</divisions><time><beats>4</beats><beat-type>4</beat-type></time>${setup}</attributes>
  ${body}</measure></part></score-partwise>`);
const note = (step: string, voice = 'solo') => `<note id="${step}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>3</duration><voice>${voice}</voice><type>quarter</type></note>`;
const words = (text: string, scope = '') => `<direction><direction-type><words>${text}</words></direction-type>${scope}</direction>`;
const metronome = '<metronome parentheses="yes"><beat-unit>quarter</beat-unit><beat-unit-dot/><per-minute>84</per-minute></metronome>';

test('one independently editable direction keeps styled runs, printed rate and displaced playback together', async () => {
  const source = score(`<direction placement="below" id="original">
    <direction-type><words id="expression" relative-x="-4" font-style="italic">molto <ext:note>private</ext:note></words><words font-weight="bold">espressivo</words></direction-type>
    <direction-type><rehearsal enclosure="square" relative-y="12">A</rehearsal></direction-type>
    <direction-type>${metronome}</direction-type>
    <direction-type><dynamics><fp/><other-dynamics>sub.</other-dynamics></dynamics></direction-type>
    <offset>1</offset><voice>solo</voice><staff>1</staff>
    <sound tempo="112" dynamics="110" damper-pedal="yes"><offset>2</offset></sound>
  </direction>${note('C')}${note('D')}`);
  const saved = captureScorePassage(source, ['C','D'], 'D');
  const fragment = parseScoreClipboard(saved.text);
  assert.equal(fragment.directions!.length, 1);
  assert.equal(fragment.directions![0]!.at, '-2/3');
  const before = destination(), editor = await createScoreEditor(before);
  const {document} = await editor.pasteClipboard(saved.text, {...target, offset:'2'}, undefined, 0);
  const { directions, annotations } = inspectScoreDocument(document);
  assert.equal(directions.length, 1);
  const direction = directions[0]!;
  assert.notEqual(direction.id, 'original');
  assert.deepEqual(direction.position, {...target, offset:'4/3'});
  assert.equal(direction.placement, 'below');
  assert.deepEqual(direction.sound, {at:'5/3', tempo:'112', dynamics:'110'});
  assert.deepEqual(annotations.map(a=>a.kind), ['words','words','rehearsal','tempo','dynamics']);
  assert.deepEqual(annotations.flatMap(a=>a.kind==='words' ? [a.text] : []), ['molto ','espressivo']);
  const tempo = annotations.find(a=>a.kind==='tempo')!;
  assert.deepEqual(tempo.value, {beat:{value:'quarter',dots:1},perMinute:'84'});
  assert.deepEqual(annotations.find(a=>a.kind==='dynamics')!.marks, [{symbol:'fp'},{text:'sub.'}]);
  const xml = parseMusicXml(document.xml), native = xml.getElementById(direction.id)!;
  assert.equal(childElements(native,'direction-type').length, 4);
  assert.equal(xml.getElementsByTagName('words')[0]!.getAttribute('font-style'), 'italic');
  assert.equal(xml.getElementsByTagName('words')[0]!.getAttribute('relative-x'), '-4');
  assert.equal(xml.getElementsByTagName('rehearsal')[0]!.getAttribute('relative-y'), '12');
  assert.equal(child(native, 'sound')!.hasAttribute('damper-pedal'), false);
  assert.equal(xml.getElementsByTagNameNS('urn:private','note').length, 0);
  const midi = parseMidi(await exportScoreMidi(document));
  const tempos = midi.tracks.flatMap(track=>{
    let tick=0;
    return track.flatMap(event=>{
      tick+=event.deltaTime;
      return event.type==='setTempo' ? [[tick,event.microsecondsPerBeat]] : [];
    });
  });
  assert.deepEqual(tempos.at(-1), [midi.header.ticksPerBeat!*5/3,Math.round(60000000/112)]);
  assert.deepEqual(midi.tracks.flatMap(track=>track.flatMap(e=>e.type==='noteOn' ? [e.velocity] : [])), [80,99]);
  assert.equal((await editor.undo(1)).xml, before.xml);
  assert.equal((await editor.redo(2)).xml, document.xml);
  const next = await editor.apply([{ type:'update-annotation', annotationId:annotations[0]!.id, change:{kind:'words', text:'poco '} }],3);
  assert.deepEqual(inspectScoreDocument(next.document).annotations.flatMap(a=>a.kind==='words' ? [a.text] : []), ['poco ','espressivo']);
  assert.deepEqual(inspectScoreDocument(source).annotations.flatMap(a=>a.kind==='words' ? [a.text] : []), ['molto ','espressivo']);
});

test('scope, hidden text, non-contiguous selections and release boundaries constrain passage markings', async () => {
  const source = score(
    words('counterpoint','<voice>lower</voice>') + words('second staff','<staff>2</staff>') +
    '<direction><direction-type><words id="local">layout</words><words>opening</words></direction-type></direction>' +
    note('C') + words('gap') + note('D') + words('closing','<voice>solo</voice>') + note('E') + words('after') +
    '<backup><duration>9</duration></backup>' + note('F','lower'), '<staves>2</staves>');
  const saved = captureScorePassage(source,['C','E'],'C', { hiddenWords:[{annotationId:'local'}],
    partSelections:[{partId:'S',staves:[{staff:1,voices:['solo']}]}] });
  assert.notDeepEqual(saved.identity, captureScorePassage(source,['C','E'],'C').identity);
  const editor = await createScoreEditor(destination());
  const {document} = await editor.pasteClipboard(saved.text,target,undefined,0);
  const texts = inspectScoreDocument(document).annotations.flatMap(a=>a.kind==='words' ? [[a.text,a.at]] : []);
  assert.deepEqual(texts,[['opening','1'],['closing','3']]);
  const regular = prepareScoreClipboard(source,['C','E'],'C');
  const pasted = await (await createScoreEditor(destination())).pasteClipboard(regular.text,target,undefined,0);
  assert.deepEqual(inspectScoreDocument(pasted.document).directions, []);
  const cue = await (await createScoreEditor(destination())).pasteClipboard(saved.text,{...target,offset:'0'},undefined,0,{},{});
  assert.deepEqual(inspectScoreDocument(cue.document).annotations.flatMap(a=>a.kind==='words' ? [a.text] : []), ['Violin']);
});

const wedge = (type:string, extra='') => `<direction placement="below"><direction-type><wedge type="${type}" number="1" ${extra}/></direction-type><voice>solo</voice></direction>`;
test('complete crescendo retains its continuation and closing beat without relinking a destination wedge', async () => {
  const source = score(wedge('crescendo','niente="yes"') + note('C') + wedge('continue') + note('D') + note('E') +
    note('F') + '</measure><measure number="2">' + wedge('stop','spread="14"') + note('G'));
  const complete = captureScorePassage(source,['C','D','E','F'],'C');
  const editor = await createScoreEditor(destination());
  const first = await editor.apply([{type:'insert-annotation',annotation:{kind:'wedge',placement:'above',shape:'diminuendo',
    start:{...target,offset:'0'},end:{...target,measureIndex:1,offset:'2'},niente:false}}],0);
  const original = inspectScoreDocument(first.document).annotations.find(a=>a.kind==='wedge');
  assert.ok(original?.kind === 'wedge');
  const {document} = await editor.pasteClipboard(complete.text,target,undefined,1);
  const spans = inspectScoreDocument(document).annotations.flatMap(a=>a.kind==='wedge' ? [a] : []);
  assert.equal(spans.length, 2);
  assert.equal(spans.find(s=>s.id===original.id)!.endEndpointId, original.endEndpointId);
  const hairpin = spans.find(s=>s.shape==='crescendo')!;
  assert.equal(hairpin.niente, true);
  assert.deepEqual(hairpin.endpoints.map(e=>[e.type,e.at]), [['crescendo','1'],['continue','2'],['stop','5']]);
  const end = parseMusicXml(document.xml).getElementById(hairpin.endEndpointId)!;
  assert.equal(end.getAttribute('spread'),'14');
  for (const ids of [['C','D'],['C','D','F']]) {
    const cut = captureScorePassage(source,ids,'C');
    const result = await (await createScoreEditor(destination())).pasteClipboard(cut.text,target,undefined,0);
    assert.deepEqual(inspectScoreDocument(result.document).annotations, []);
  }
});

test('a forged passage cannot add hidden playback, a foreign XML payload or unmatched hairpins', async () => {
  const source = score(words('doux') + note('G'));
  const fragment = parseScoreClipboard(captureScorePassage(source,['G'],'G').text);
  const first = fragment.directions![0]!, editor = await createScoreEditor(destination()), before=editor.snapshot();
  for (const change of [
    { at:'1' }, { lane:'missing' }, { sound:{at:'0',dynamics:'0'} }, { sound:{at:'-1',tempo:'130'} },
    { xml:first.xml.replace('doux', ' '), sound:{at:'0', tempo:'120'} },
    { xml:first.xml.replace('</direction>', '<sound dacapo="yes"/></direction>') },
    { xml:first.xml.replace('<words>', '<words xmlns:x="urn:bad" x:href="external">') },
    { xml:first.xml.replace('<words>doux</words>', '<wedge type="diminuendo"/>') },
  ]) {
    const text = encodeScoreClipboard({...fragment,directions:[{...first,...change}]}).text;
    assert.throws(()=>editor.inspectClipboard(text,target,undefined,0), {code:'invalid-edit'});
    await assert.rejects(editor.pasteClipboard(text,target,undefined,0), {code:'invalid-edit'});
    assert.deepEqual(editor.snapshot(), before);
  }
});

test('shared dynamics cover selected voices mapped to two staves without affecting a third staff', async () => {
  const source = score('<direction><direction-type><dynamics><p/></dynamics></direction-type><sound dynamics="40"/></direction>' +
    note('C') + '<backup><duration>3</duration></backup>' + note('E','lower').replace('</note>','<staff>2</staff></note>'),
    '<staves>2</staves>');
  const saved = captureScorePassage(source,['C','E'],'C');
  const lanes = parseScoreClipboard(saved.text).lanes;
  const map = lanes.map(lane => ({lane:lane.id,to:{partId:'S',staff:lane.staff,voice:lane.voice}}));
  for (const count of [2,3]) {
    const body = count === 3 ? note('G','other').replace('</note>','<staff>3</staff></note>') : '<forward><duration>12</duration></forward>';
    const empty = score(body, `<staves>${count}</staves>`);
    const {document} = await (await createScoreEditor(empty)).pasteClipboard(saved.text,{...target,partId:'S',voice:'solo',offset:'0'},map,0);
    const xml = inspectScoreDocument(document);
    assert.deepEqual(xml.directions.map(d=>d.position.staff), count===2 ? [null] : [1,2]);
    const midi = parseMidi(await exportScoreMidi(document));
    const velocities = midi.tracks.flatMap(track=>track.flatMap(e=>e.type==='noteOn' ? [[e.noteNumber,e.velocity]] : [])).sort();
    assert.deepEqual(velocities, count===2 ? [[60,36],[64,36]] : [[60,36],[64,36],[67,80]]);
  }
});

test('an external playback origin cannot remove an in-selection printed metronome or reach before paste', async () => {
  const source = score(`<direction><direction-type>${metronome}</direction-type><offset>3</offset></direction>${note('C')}${note('D')}`);
  const saved = captureScorePassage(source,['D'],'D');
  const [printed] = inspectScoreDocument(importScoreDocument(saved.notation()!)).annotations;
  assert.equal(printed?.kind,'tempo');
  const {document} = await (await createScoreEditor(destination())).pasteClipboard(saved.text,target,undefined,0);
  const midi = parseMidi(await exportScoreMidi(document));
  const first = midi.tracks.flatMap(track=>{
    let tick=0;
    return track.flatMap(e=>{
      tick+=e.deltaTime;
      return e.type==='setTempo' && e.microsecondsPerBeat===Math.round(60000000/126) ? [tick] : [];
    });
  });
  assert.deepEqual(first,[midi.header.ticksPerBeat]);
});

test('same words on distinct beats produce stable, layout-specific material identities', () => {
  const source = score(words('solo').replace('<words>','<words id="a">') + note('C') +
    words('solo').replace('<words>','<words id="b">') + note('D'));
  const capture = (annotationId: string, ids=['C','D']) => captureScorePassage(source,ids,'C',{hiddenWords:[{annotationId}]});
  const a = capture('a'), b = capture('b');
  assert.notDeepEqual(a.identity,b.identity);
  assert.deepEqual(a.identity,capture('a',['D','C']).identity);
});

test('a named part carries its visible system marks and leaves private markings of the hidden player behind', async () => {
  const source = importScoreDocument(`<score-partwise><part-list><score-part id="A"><part-name>Leader</part-name></score-part>
    <score-part id="B"><part-name>Bass</part-name></score-part></part-list>
    <part id="A"><measure><attributes><divisions>3</divisions></attributes><direction>
    <direction-type><rehearsal>Bridge</rehearsal></direction-type><direction-type>${metronome}</direction-type>
    <direction-type><dynamics><f/></dynamics></direction-type><direction-type><words>pizz.</words></direction-type>
    <offset sound="yes">1</offset><sound tempo="108" dynamics="97"/></direction>${note('C')}</measure></part>
    <part id="B"><measure><attributes><divisions>3</divisions></attributes>${note('D')}</measure></part></score-partwise>`);
  const capture = captureScorePassage(source,['D'],'D',{partIds:['B']});
  const visible = inspectScoreDocument(importScoreDocument(capture.notation()!));
  assert.deepEqual(visible.annotations.map(m=>[m.kind,m.at]),[['rehearsal','1/3'],['tempo','1/3']]);
  const {document} = await (await createScoreEditor(destination())).pasteClipboard(capture.text,target,undefined,0);
  const pasted = inspectScoreDocument(document);
  assert.deepEqual(pasted.annotations.map(m=>[m.kind,m.at]),[['rehearsal','4/3'],['tempo','4/3']]);
  assert.deepEqual(pasted.directions[0]!.sound,{at:'4/3',tempo:'108',dynamics:null});
});

test('shared system words replace equivalent hidden words before layout deduplication', async () => {
  const part = (id: string, step: string) => `<part id="${id}"><measure><attributes><divisions>3</divisions></attributes>
    <direction system="also-top"><direction-type><words id="mark-${id}">Solo</words></direction-type></direction>
    ${note(step)}</measure></part>`;
  const source = importScoreDocument(`<score-partwise><part-list><score-part id="A"><part-name>A</part-name></score-part>
    <score-part id="B"><part-name>B</part-name></score-part></part-list>${part('A','C')}${part('B','D')}</score-partwise>`);
  const capture = captureScorePassage(source,['D'],'D',{partIds:['B'],hiddenWords:[{annotationId:'mark-B'}]});
  const {document} = await (await createScoreEditor(destination())).pasteClipboard(capture.text,target,undefined,0);
  assert.deepEqual(inspectScoreDocument(document).annotations.flatMap(a=>a.kind==='words' ? [a.text] : []), ['Solo']);
});

test('a reduced staff layout keeps native lane addresses and the shared printed rehearsal mark', async () => {
  const source = score(
    '<direction><direction-type><rehearsal>B</rehearsal></direction-type><direction-type><words>private</words></direction-type><staff>1</staff></direction>' +
    words('lower','<staff>2</staff>') + note('E').replace('</note>','<staff>2</staff></note>'), '<staves>2</staves>');
  const capture = captureScorePassage(source,['E'],'E',{partSelections:[{partId:'S',staves:[{staff:2}]}]});
  const {document} = await (await createScoreEditor(destination())).pasteClipboard(capture.text,target,undefined,0);
  assert.deepEqual(inspectScoreDocument(document).annotations.flatMap(a=>a.kind==='words' || a.kind==='rehearsal' ?
    [[a.kind,a.text,a.position.staff]] : []), [['rehearsal','B',1],['words','lower',1]]);
});
