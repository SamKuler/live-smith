import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { encodeScoreClipboard } from '../../src/score/clipboard-codec.js';
import { parseScoreClipboard } from '../../src/score/clipboard-validation.js';
import { createScoreDocument, importScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { appendScoreSource } from '../../src/score/project.js';
import { markedTuplets } from '../../src/score/rhythm-tuplets.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';
import type { ScoreDocument } from '../../src/score/types.js';

const position = { partId: 'P', voice: '1', staff: 1, measureIndex: 0, offset: '0' };
const attributes = '<attributes><divisions>30</divisions><time><beats>1</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>';
const link = (href: string) => `<link xlink:href="#${href}"/>`;
const score = (...bars: string[]) => importScoreDocument('<score-partwise xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:v="urn:engraving"><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">' +
  bars.map((body, i) => `<measure number="${i+1}">${i ? '' : attributes}${body}</measure>`).join('') + '</part></score-partwise>');
function notes(prefix: string, actual: 3 | 5 | 6, rest = false) {
  const value = actual === 3 ? 'eighth' : '16th', normal = actual === 3 ? 2 : 4;
  return Array.from({ length: actual }, (_, i) => {
    const role = i === 0 ? 'start' : i === actual-1 ? 'stop' : '';
    const mark = role ? `<notations><tuplet type="${role}" id="${prefix}-${role}"/></notations>` : '';
    const sound = rest ? '<rest/>' : `<pitch><step>${'CDEFGA'[i]}</step><octave>4</octave></pitch>`;
    return `<note id="${prefix}${i}">${sound}<duration>${30/actual}</duration><voice>1</voice><type>${value}</type><time-modification><actual-notes>${actual}</actual-notes><normal-notes>${normal}</normal-notes><normal-type>${value}</normal-type></time-modification><staff>1</staff>${mark}</note>`;
  });
}
const groups = (document: Pick<ScoreDocument, 'xml'>) => markedTuplets(indexMusicXml(parseMusicXml(document.xml)).notes.values());
async function capture(document: ScoreDocument, ids?: string[], anchor?: string) {
  const editor = await createScoreEditor(document);
  ids ??= [...indexMusicXml(parseMusicXml(document.xml)).notes.keys()];
  return encodeScoreClipboard(parseScoreClipboard(editor.prepareClipboard(ids, anchor ?? ids[0]!, 0).text)).text;
}
const boundary = (role: string, prefix: string) => `<tuplet type="${role}" id="${prefix}-${role}"/>`;

test('native hidden brackets and performed triplet notes copy into an existing project source in one undo', async () => {
  const empty = createScoreDocument({ title: 'Triplets', parts: [{id:'P',name:'Piano',presetId: 'treble-staff'}], measures: 1, meter:{beats:1,beatType:4} });
  const source = await createScoreEditor(empty), target = await createScoreEditor(empty);
  const create = { type:'create-tuplet' as const, position, actual:3, normal:2, unit:{value:'eighth' as const,dots:0} };
  const sourceId = (await source.apply([create],0)).tupletSelection!;
  const dest = await target.apply([create],0), targetId = dest.tupletSelection!;
  await source.apply([{type:'edit-tuplet',tupletId:sourceId,change:{kind:'bracket',visible:false}}],1);
  const populated = await source.apply([{type:'insert-event',placement:'overwrite',position,duration:create.unit,
    content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'F',octave:4}}]}}],2);
  const ids = groups(populated.document).get(sourceId)!.view.noteIds;
  const project = appendScoreSource(dest.document, populated.document);
  project.occurrences.push({...project.occurrences[0]!, id:'repeat', at:'2'});
  const owner = await createScoreOwnerEditor(project), before = owner.snapshot();
  assert.ok(before.version === 3);
  const text = owner.prepareClipboard(ids,ids[0]!,before.revision,project.sources[1]!.id).text;
  const pasted = await owner.pasteClipboard(encodeScoreClipboard(parseScoreClipboard(text)).text,position,undefined,before.revision,{sourceId:project.sources[0]!.id});
  assert.ok(pasted.document.version === 3);
  assert.deepEqual(pasted.document.sources[1],before.sources[1]);
  assert.deepEqual(pasted.document.occurrences,before.occurrences);
  const group = groups(pasted.document.sources[0]!.document).get(targetId)!;
  assert.equal(group.view.bracket,false);
  assert.deepEqual(group.view.noteIds,pasted.selection);
  assert.deepEqual(group.notes.map(n=>n.view.kind),['pitched','rest','rest']);
  assert.deepEqual([...groups(owner.documentView()).values()].map(g=>g.view.bracket),[false,false,false]);
  const midi = parseMidiPerformance(await exportScoreMidi(pasted.document)), ppq=midi.ticksPerQuarterNote;
  assert.deepEqual(performanceNotes(midi).map(n=>[n.pitch,new Fraction(n.startTick,ppq).toFraction(),new Fraction(n.endTick,ppq).toFraction()]).sort(),
    [[65,'0','1/3'],[65,'0','1/3'],[65,'2','7/3']].sort());
  const revision=pasted.document.revision;
  assert.deepEqual(await owner.undo(revision),{...before,revision:revision+1});
  assert.deepEqual(await owner.redo(revision+1),{...pasted.document,revision:revision+2});
});

test('an explicit stop selects both source displays while the destination keeps its own pairing and addresses', async () => {
  const source = score(notes('s',3).join('').replace(boundary('start','s'),'<tuplet type="start" number="2" id="s-start" xml:id="sx"/>')
    .replace(boundary('stop','s'),'<tuplet type="stop" number="2" id="s-stop" relative-x="7" v:offset="6"><tuplet-actual><tuplet-number font-style="italic" color="#123456">3</tuplet-number></tuplet-actual><!--ink--><?engrave stop?></tuplet>') + link('s-stop'));
  const old = notes('d',3,true).join('').replace(boundary('start','d'),'<tuplet type="start" number="5" id="d-start" xml:id="dx" placement="above" show-type="both"><tuplet-normal><tuplet-number>2</tuplet-number></tuplet-normal></tuplet>')
    .replace(boundary('stop','d'),'<tuplet type="stop" number="5" id="d-stop" xml:id="de" default-y="3"/>');
  const target = score(old + link('d-%73top') + link('d%78') + link('de'));
  const text = await capture(source), fragment = parseScoreClipboard(text);
  const first = fragment.events[0]!.segments[0]!;
  fragment.anchor = 'd0';
  first.xml = first.xml.replace(`id="${first.id}"`,'id="d0"').replace(/(<tuplet type="start" number="2" id=")[^"]+/u,'$1d-start');
  first.id = 'd0';
  const result = await (await createScoreEditor(target)).pasteClipboard(encodeScoreClipboard(fragment).text,position,undefined,0);
  const xml = parseMusicXml(result.document.xml), [start,stop] = Array.from(xml.getElementsByTagName('tuplet'));
  assert.deepEqual([start?.getAttribute('id'),start?.getAttribute('xml:id'),start?.getAttribute('number'),start?.getAttribute('placement'),start?.getAttribute('show-type'),start?.firstChild],
    ['d-start','dx','5',null,null,null]);
  assert.deepEqual([stop?.getAttribute('id'),stop?.getAttribute('xml:id'),stop?.getAttribute('number'),stop?.getAttribute('relative-x'),stop?.getAttribute('default-y'),stop?.getAttributeNS('urn:engraving','offset')],
    ['d-stop','de','5','7',null,'6']);
  const display=stop!.getElementsByTagName('tuplet-number')[0]!;
  assert.deepEqual([display.textContent,display.getAttribute('font-style'),display.getAttribute('color')],['3','italic','#123456']);
  assert.deepEqual(Array.from(stop!.childNodes).slice(1).map(n=>[n.nodeType,n.nodeValue]),[[8,'ink'],[7,'stop']]);
  assert.deepEqual(Array.from(xml.getElementsByTagName('link'),l=>l.getAttribute('xlink:href')),['#d-%73top','#d%78','#de']);
  assert.deepEqual(groups(result.document).get('d-start')!.view.noteIds,result.selection);
});

for (const actual of [5,6] as const)
  test(`an unstyled ${actual}:4 copy updates the existing numeric and dotted display slots and remains rhythmically editable`, async () => {
    const target = score(notes('d',3).join('').replace(boundary('start','d'),
      '<tuplet type="start" id="d-start" bracket="no" placement="below"><tuplet-actual><tuplet-number color="#334455">3</tuplet-number><tuplet-type font-weight="bold">eighth</tuplet-type><tuplet-dot/></tuplet-actual><tuplet-normal><tuplet-number>2</tuplet-number></tuplet-normal></tuplet>'));
    const editor = await createScoreEditor(target);
    const incoming=score(notes('s',actual).join(''));
    const result = await editor.pasteClipboard(await capture(incoming),position,undefined,0);
    const group = groups(result.document).get('d-start')!, mark = group.start;
    assert.deepEqual([group.view.actual,group.view.normal,group.view.unit,group.view.canReshape,group.view.bracket,group.stop?.getAttribute('id')],
      [actual,4,{value:'16th',dots:0},true,false,'d-stop']);
    assert.deepEqual(group.notes.map(n=>n.view.duration),Array(actual).fill('1/'+actual));
    const a = child(mark,'tuplet-actual')!, n = child(mark,'tuplet-normal')!;
    assert.equal(mark.getAttribute('placement'),'below');
    assert.equal(child(a,'tuplet-number')!.getAttribute('color'),'#334455');
    assert.equal(child(a,'tuplet-type')!.getAttribute('font-weight'),'bold');
    assert.deepEqual(childElements(a).map(e=>e.localName),['tuplet-number','tuplet-type']);
    assert.deepEqual(childElements(n).map(e=>[e.localName,e.textContent]),[['tuplet-number','4']]);
    const reopened = await createScoreEditor(result.document);
    const edited = await reopened.apply([{type:'edit-tuplet',tupletId:'d-start',change:{kind:'ratio',actual:actual+1,normal:4}}],1);
    const reshaped = groups(edited.document).get('d-start')!;
    assert.deepEqual(reshaped.notes.map(n=>n.view.duration),Array(actual+1).fill('1/'+(actual+1)));
    assert.equal(reshaped.notes.at(-1)!.view.kind,'rest');
  });

test('cross-bar copies map two distinct brackets from an anchor inside the second group', async () => {
  const staggered = (a: string[], b: string[]) => score(
    '<note id="lead"><rest/><duration>20</duration><voice>1</voice></note>' + a[0],
    a.slice(1).join('') + b[0],
    b.slice(1).join('')+'<note id="tail"><rest/><duration>10</duration><voice>1</voice></note>');
  const a=notes('a',3), b=notes('b',3);
  a[0]=a[0]!.replace('id="a-start"', 'bracket="no" id="a-start"');
  b[2]=b[2]!.replace('id="b-stop"', 'relative-y="15" id="b-stop"');
  const incoming=staggered(a,b);
  const text=await capture(incoming,['a0','a1','a2','b0','b1','b2'],'b1');
  const target=staggered(notes('d',3,true),notes('e',3,true));
  const result=await (await createScoreEditor(target)).pasteClipboard(text,{...position,measureIndex:2},undefined,0);
  const after=groups(result.document);
  assert.deepEqual([...after.keys()],['d-start','e-start']);
  assert.deepEqual([...after.values()].map(g=>[g.view.bracket,g.stop!.getAttribute('relative-y'),g.stop!.getAttribute('id'),g.notes.map(n=>[n.view.at,n.view.measureIndex])]),
    [[false,null,'d-stop',[['2/3',0],['1',1],['4/3',1]]],[null,'15','e-stop',[['5/3',1],['2',2],['7/3',2]]]]);
  assert.equal(result.selection[0],after.get('e-start')!.view.noteIds[1]);
});

test('only the complete writing on each chord staff can take over its target bracket', async () => {
  const upper=notes('d',3), lower=notes('lower',3)[0]!.replace('<pitch>','<chord/><pitch>').replace('<staff>1','<staff>2').replace(/<notations>.*?<\/notations>/u,'');
  const before=score(upper[0]+lower+upper.slice(1).join('')+link('d-stop'));
  const incoming = notes('s',5).join('').replace('id="s-start"', 'bracket="no" id="s-start"');
  const extra = '<backup><duration>30</duration></backup><note id="extra"><pitch><step>B</step><octave>3</octave></pitch><duration>30</duration><voice>2</voice><staff>2</staff></note>';
  for (const other of ['',extra]) {
    const text=await capture(score(incoming+other)), fragment=parseScoreClipboard(text);
    const mappings=fragment.lanes.map(l=>({lane:l.id,to:{...position,staff:l.staff}}));
    const editor=await createScoreEditor(before);
    await assert.rejects(editor.pasteClipboard(text,position,mappings,0),other ? /reference/ : /compatible destination/);
    assert.deepEqual(editor.snapshot(),before);
    assert.equal(editor.canUndo,false);
  }
});

test('a reachable first tuplet number survives a display change while the vanished second position rejects atomically', async () => {
  const old = notes('d',3,true).join('').replace(boundary('start','d'),'<tuplet type="start" id="d-start"><tuplet-normal><tuplet-number>2</tuplet-number></tuplet-normal></tuplet>');
  const incoming = notes('s',5).join('').replace(boundary('start','s'),'<tuplet type="start" id="s-start"><tuplet-actual><tuplet-number>5</tuplet-number></tuplet-actual></tuplet>');
  const text=await capture(score(incoming));
  const bookmark='<bookmark id="mark" element="tuplet-number" position="1"/>';
  const target=score(bookmark+old+link('mark')), editor=await createScoreEditor(target);
  const result=await editor.pasteClipboard(text,position,undefined,0);
  const xml=parseMusicXml(result.document.xml), number=xml.getElementById(result.selection[0]!)!.getElementsByTagName('tuplet-number')[0]!;
  assert.equal(xml.getElementById('mark')!.nextSibling,xml.getElementById(result.selection[0]!));
  assert.deepEqual([number.parentNode!.localName,number.textContent],['tuplet-actual','5']);
  const both=old.replace('<tuplet-normal>','<tuplet-actual><tuplet-number>3</tuplet-number></tuplet-actual><tuplet-normal>');
  const second=score(bookmark.replace('position="1"','position="2"')+both+link('mark'));
  const blocked=await createScoreEditor(second);
  await assert.rejects(blocked.pasteClipboard(text,position,undefined,0),/MusicXML reference/);
  assert.deepEqual(blocked.snapshot(),second);
  assert.equal(blocked.canUndo,false);
});

test('direct copy protects the replaced rest address and the bookmark position on a single-rest tuplet', async () => {
  const src=notes('s',3).join('').replace('id="s-start"','bracket="no" id="s-start"')+link('s-stop');
  const same=notes('d',3,true).join('');
  const one=notes('d',3,true)[0]!.replace('<duration>10','<duration>30').replace('<type>eighth</type>','<type>quarter</type><dot/>')
    .replace('</notations>',boundary('stop','d')+'</notations>');
  for (const target of [same+link('d%32'),'<bookmark id="b" element="tuplet" position="2"/>'+one]) {
    const before=score(src,target), editor=await createScoreEditor(before);
    await assert.rejects(editor.apply([{type:'transform-events',mode:'copy',noteIds:['s0','s1','s2'],anchorNoteId:'s0',target:{partId:'P',measureIndex:1,offset:'0'}}],0),/MusicXML reference/);
    assert.deepEqual(editor.snapshot(),before);
    assert.equal(editor.canUndo,false);
  }
  const editor=await createScoreEditor(score(src,same.replace('id="d-stop"','')+link('d-start')));
  const {document}=await editor.apply([{type:'transform-events',mode:'copy',noteIds:['s0','s1','s2'],anchorNoteId:'s0',target:{partId:'P',measureIndex:1,offset:'0'}}],0);
  const after=groups(document);
  assert.equal(after.get('s-start')!.stop!.getAttribute('id'),'s-stop');
  const copied=after.get('d-start')!;
  assert.equal(copied.view.bracket,false);
  assert.ok(copied.stop?.getAttribute('id'));
  assert.notEqual(copied.stop!.getAttribute('id'),'s-stop');
});

test('authored endpoint payload stays with its display or blocks a replacement that would discard it', async () => {
  const plain=notes('s',3).join(''), styled=await capture(score(plain.replace('id="s-start"','bracket="no" id="s-start"')));
  const target=notes('d',3).join('');
  for (const mark of [
    '<tuplet type="start" id="d-start" v:color="ink"/>',
    '<tuplet type="start" id="d-start" custom="1"/>',
    '<tuplet type="start" id="d-start"><scratch/></tuplet>',
    '<tuplet type="start" id="d-start"><tuplet-actual><v:scratch/></tuplet-actual></tuplet>',
    '<tuplet type="start" id="d-start"><!--keep--><?pen keep?></tuplet>',
    '<tuplet type="start" id="d-start"><![CDATA[ink]]></tuplet>',
  ]) {
    const original=score(target.replace(boundary('start','d'),mark)), editor=await createScoreEditor(original);
    await assert.rejects(editor.pasteClipboard(styled,position,undefined,0),/imported annotations/);
    assert.deepEqual(editor.snapshot(),original);
    assert.equal(editor.canUndo,false);
    const result=await editor.pasteClipboard(await capture(score(plain)),position,undefined,0);
    assert.equal(groups(result.document).get('d-start')!.start.toString(),groups(original).get('d-start')!.start.toString());
  }
  const opaque=plain.replace(boundary('start','s'),'<tuplet type="start" id="s-start"><v:pen/></tuplet>');
  const before=score(target), blocked=await createScoreEditor(before);
  await assert.rejects(blocked.pasteClipboard(await capture(score(opaque)),position,undefined,0),/imported annotations/);
  assert.deepEqual(blocked.snapshot(),before);
  assert.equal(blocked.canUndo,false);
});

test('an inherited type slot follows the actual written copy when the source omits optional types', async () => {
  const source=score(notes('s',6).join('').replaceAll('<type>16th</type>','').replaceAll('<normal-type>16th</normal-type>',''));
  const before=score(notes('d',3).join('').replace(boundary('start','d'),
    '<tuplet type="start" id="d-start"><tuplet-actual><tuplet-type font-style="italic">eighth</tuplet-type></tuplet-actual></tuplet>'));
  const result=await (await createScoreEditor(before)).pasteClipboard(await capture(source),position,undefined,0);
  const group=groups(result.document).get('d-start')!, portion=child(group.start,'tuplet-actual')!;
  assert.deepEqual(childElements(portion).map(e=>[e.localName,e.textContent,e.getAttribute('font-style')]),[['tuplet-type','16th','italic']]);
  assert.ok(group.view.canReshape);
});

test('resolved source ID references follow the copied endpoint through capture, paste and direct copy', async () => {
  const incoming = notes('s',3).join('').replace(boundary('start','s'),
    '<tuplet type="start" id="s-start" bracket="no"><v:pen startid="s-start" endid="s-release"/></tuplet>')
    .replace('id="s-stop"', 'id="s-stop" xml:id="s-release"');
  const destination = notes('d',3,true).join('').replace('id="d-stop"', 'id="d-stop" xml:id="d-release"') + link('P');
  const text = await capture(score(incoming));
  const fragment = parseScoreClipboard(text);
  const piece = (index: number) => parseMusicXml('<score-partwise>'+fragment.events[index]!.segments[0]!.xml+'</score-partwise>');
  const start = piece(0).getElementsByTagName('tuplet')[0]!, stop = piece(2).getElementsByTagName('tuplet')[0]!;
  const captured = start.getElementsByTagNameNS('urn:engraving','pen')[0]!;
  assert.deepEqual([captured.getAttribute('startid'),captured.getAttribute('endid')],[start.getAttribute('id'),stop.getAttribute('xml:id')]);
  const legacy = parseScoreClipboard(text);
  const last = legacy.events[2]!.segments[0]!, first = legacy.events[0]!.segments[0]!;
  last.xml = last.xml.replace(`xml:id="${stop.getAttribute('xml:id')}"`, 'xml:id="legacy-release"');
  first.xml = first.xml.replace(`endid="${captured.getAttribute('endid')}"`, 'endid="legacy-release"');
  for (const incomingText of [text, encodeScoreClipboard(legacy).text, undefined]) {
    const direct = incomingText === undefined;
    const before = direct ? score(incoming,destination) : score(destination);
    const editor = await createScoreEditor(before);
    const result = direct ? await editor.apply([{type:'transform-events',mode:'copy',noteIds:['s0','s1','s2'],anchorNoteId:'s0',target:{partId:'P',measureIndex:1,offset:'0'}}],0)
      : await editor.pasteClipboard(incomingText,position,undefined,0);
    const xml = parseMusicXml(result.document.xml), target = xml.getElementById('d-start')!;
    const pen = target.getElementsByTagNameNS('urn:engraving','pen')[0]!;
    assert.equal(xml.getElementById(pen.getAttribute('startid')!),target);
    assert.deepEqual(Array.from(xml.getElementsByTagName('*')).filter(e=>e.getAttribute('xml:id')===pen.getAttribute('endid')),[xml.getElementById('d-stop')]);
    if (direct) assert.equal(xml.getElementById('s-start')!.getElementsByTagNameNS('urn:engraving','pen')[0]!.getAttribute('endid'),'s-release');
    assert.deepEqual(await editor.undo(1),{...before,revision:2});
  }
});

test('a surviving link rejects an incoming opaque address that would shadow its target', async () => {
  const incoming = notes('s',3).join('').replace(boundary('start','s'),
    '<tuplet id="s-start" type="start" bracket="yes"><v:pen id="release"/></tuplet>');
  const text = await capture(score(incoming));
  for (const [old, attrs] of [['id="d-stop"','id="release"'],['id="d-stop"','id="d-stop" xml:id="release"'],['id="d0"','id="release"']] as const) {
    const before = score(notes('d',3,true).join('').replace(old,attrs)+link('%72elease'));
    const editor = await createScoreEditor(before);
    await assert.rejects(editor.pasteClipboard(text,position,undefined,0),/MusicXML reference/);
    assert.deepEqual(editor.snapshot(),before);
    assert.equal(editor.canUndo,false);
  }
});

test('a copied bracket stays in the visible editorial layer even with another layer earlier on its note', async () => {
  const incoming = notes('s',3).join('').replace('<notations><tuplet type="start"','<notations print-object="no"><technical><fingering>2</fingering></technical></notations><notations print-object="yes"><level>edited</level><tuplet bracket="yes" type="start"');
  const before = score(notes('d',3,true).join(''));
  const editor = await createScoreEditor(before);
  const result = await editor.pasteClipboard(await capture(score(incoming)),position,undefined,0);
  const xml=parseMusicXml(result.document.xml), note=xml.getElementById(result.selection[0]!)!, layers=childElements(note,'notations');
  const start=xml.getElementById('d-start')!;
  assert.ok(start.parentNode === layers[1]);
  assert.equal(layers[0]!.getElementsByTagName('fingering')[0]!.textContent,'2');
  assert.deepEqual([layers[1]!.getAttribute('print-object'),child(layers[1]!,'level')?.textContent],['yes','edited']);
});

test('an explicit print setting on either source boundary layer selects both source displays', async () => {
  for (const role of ['start', 'stop']) {
    const incoming = notes('s', 3).join('').replace('<notations>' + boundary(role, 's'),
      '<notations print-object="no"><level>edition A</level>' + boundary(role, 's'));
    const text = await capture(score(incoming));
    for (const oldLayer of ['<notations>', '<notations print-object="yes">']) {
      const before = score(notes('d', 3, true).join('').replaceAll('<notations>', oldLayer)
        .replace('id="d-start"', 'id="d-start" bracket="yes"') + link('d-start') + link('d-stop'));
      const editor = await createScoreEditor(before);
      const result = await editor.pasteClipboard(text, position, undefined, 0);
      const xml = parseMusicXml(result.document.xml);
      const [start, stop] = Array.from(xml.getElementsByTagName('tuplet'));
      assert.deepEqual([start?.getAttribute('id'), stop?.getAttribute('id')], ['d-start', 'd-stop']);
      assert.equal(start!.getAttribute('bracket'), null);
      for (const mark of [start!, stop!]) {
        const layer = mark.parentElement!;
        const hidden = mark.getAttribute('type') === role;
        assert.deepEqual([layer.getAttribute('print-object'), child(layer, 'level')?.textContent],
          hidden ? ['no', 'edition A'] : [null, undefined]);
      }
      assert.deepEqual(Array.from(xml.getElementsByTagName('link'), el => xml.getElementById(el.getAttribute('xlink:href')!.slice(1))), [start, stop]);
      assert.deepEqual(await editor.undo(1), { ...before, revision: 2 });
      assert.equal(editor.canUndo, false);
    }
  }
});

test('author data on a discarded target boundary layer blocks replacement and survives display inheritance', async () => {
  const from = notes('s', 3).join('');
  const styled = await capture(score(from.replace('id="s-start"', 'id="s-start" bracket="yes"')));
  const inherited = await capture(score(from.replace('<notations>',
    '<notations print-object="yes"><technical><fingering>2</fingering></technical></notations><notations>')));
  for (const layer of ['<notations publisher-track="abc">', '<notations>edition data']) {
    const old = notes('d', 3, true).join('').replace('<notations>' + boundary('stop', 'd'), layer + boundary('stop', 'd'));
    const before = score(old + link('d-stop')), editor = await createScoreEditor(before);
    await assert.rejects(editor.pasteClipboard(styled, position, undefined, 0), /annotations/);
    assert.deepEqual(editor.snapshot(), before);
    assert.equal(editor.canUndo, false);

    const result = await editor.pasteClipboard(inherited, position, undefined, 0);
    const xml = parseMusicXml(result.document.xml);
    assert.equal(xml.getElementById('d-stop')!.parentNode!.toString(),
      parseMusicXml(before.xml).getElementById('d-stop')!.parentNode!.toString());
    assert.equal(xml.getElementsByTagName('fingering')[0]?.textContent, '2');
    assert.deepEqual(await editor.undo(1), { ...before, revision: 2 });
  }
});

test('an inherited target layer moves with its identity, print setting and editorial metadata', async () => {
  const before=score(notes('d',3,true).join('').replace('<notations><tuplet type="start"',
    '<notations print-object="yes"/><notations id="layer" print-object="no"><footnote>edition B</footnote><level>corrected</level><tuplet type="start"')+link('layer'));
  const from=score(notes('s',3).join(''));
  const result=await (await createScoreEditor(before)).pasteClipboard(await capture(from),position,undefined,0);
  const xml=parseMusicXml(result.document.xml), layer=xml.getElementById('layer')!;
  assert.ok(xml.getElementById('d-start')!.parentNode === layer);
  assert.ok(layer.parentNode === xml.getElementById(result.selection[0]!));
  assert.deepEqual([layer.getAttribute('print-object'),child(layer,'footnote')?.textContent,child(layer,'level')?.textContent],
    ['no','edition B','corrected']);
});

test('a split release takes its copied editorial layer to the final written segment', async () => {
  const src=notes('s',3);
  const long=src[2]!.replace('<duration>10','<duration>20').replace('<type>eighth','<type>quarter')
    .replace('<notations><tuplet type="stop"', '<notations print-object="no"><technical><fingering>3</fingering></technical></notations><notations print-object="yes"><level>edition</level><tuplet relative-y="4" type="stop"');
  const from=score(src[0]+long), dest=notes('d',3,true);
  const rest=(id:string,ticks:number)=>`<note id="${id}"><rest/><duration>${ticks}</duration><voice>1</voice></note>`;
  const before=score(rest('lead',10)+dest[0]+dest[1],dest[2]+rest('tail',20));
  const editor=await createScoreEditor(before);
  const result=await editor.pasteClipboard(await capture(from),{...position,offset:'1/3'},undefined,0);
  const xml=parseMusicXml(result.document.xml), index=indexMusicXml(xml), group=markedTuplets(index.notes.values()).get('d-start')!;
  const carrier=group.notes.find(n=>n.element.contains(group.stop!))!;
  const layer=childElements(carrier.element,'notations').find(e=>e.contains(group.stop!))!;
  assert.deepEqual([carrier.view.at,carrier.view.duration,child(layer,'level')?.textContent,layer.getAttribute('print-object')],['1','1/3','edition','yes']);
  assert.equal(index.notes.get(result.selection[1]!)!.element.getElementsByTagName('fingering')[0]?.textContent,'3');
  assert.deepEqual(await editor.undo(1),{...before,revision:2});
});

test('direct copy can keep a reference to its own score-part outside the selection', async () => {
  const incoming = notes('s',3).join('').replace(boundary('start','s'),
    '<tuplet id="s-start" type="start" bracket="no"><v:pen startid="P" endid="s-stop"/></tuplet>');
  const before = score(incoming,notes('d',3,true).join('')), editor=await createScoreEditor(before);
  assert.throws(()=>editor.prepareClipboard(['s0','s1','s2'],'s0',0),/reference/);
  const result=await editor.apply([{type:'transform-events',mode:'copy',noteIds:['s0','s1','s2'],anchorNoteId:'s0',target:{partId:'P',measureIndex:1,offset:'0'}}],0);
  const xml=parseMusicXml(result.document.xml), pen=xml.getElementById('d-start')!.getElementsByTagNameNS('urn:engraving','pen')[0]!;
  assert.deepEqual([pen.getAttribute('startid'),pen.getAttribute('endid')],['P','d-stop']);
  assert.equal(xml.getElementById('P')!.localName,'score-part');
});

test('the adopted tuplet address stays unique even without a local link', async () => {
  const incoming = notes('s',3).join('').replace(boundary('start','s'),
    '<tuplet id="s-start" type="start" bracket="yes"><v:pen id="release"/></tuplet>');
  const text = await capture(score(incoming));
  for (const attrs of ['id="release"', 'id="d-stop" xml:id="release"']) {
    const before = score(notes('d',3,true).join('').replace('id="d-stop"',attrs));
    const editor = await createScoreEditor(before);
    await assert.rejects(editor.pasteClipboard(text,position,undefined,0), /unique|MusicXML reference/);
    assert.deepEqual(editor.snapshot(),before);
    assert.equal(editor.canUndo,false);
  }
  const unrelated=score(notes('d',3,true).join(''), '<v:label id="release"/><note id="other"><rest/><duration>30</duration><voice>1</voice></note>');
  const pasted=await (await createScoreEditor(unrelated)).pasteClipboard(text,position,undefined,0);
  const xml=parseMusicXml(pasted.document.xml);
  assert.equal(xml.getElementById('d-stop')!.getAttribute('type'),'stop');
  assert.deepEqual(Array.from(xml.getElementsByTagNameNS('urn:engraving','*'),el=>[el.localName,el.getAttribute('id')]),
    [['pen','release'],['label','release']]);
});

test('moving a tuplet across a bar keeps the addressed mixed layer on the attack and its stop on the release', async () => {
  const src = notes('s',3);
  const long = src[2]!.replace('<duration>10','<duration>20').replace('<type>eighth','<type>quarter')
    .replace('<notations>', '<notations id="edition"><technical><fingering>3</fingering></technical>');
  const rests = (bar: number) => [1,2].map(i =>
    `<note id="r${bar}-${i}"><rest/><duration>15</duration><voice>1</voice><type>eighth</type></note>`).join('');
  const before = score(src[0]+long+link('edition')+link('s-stop'),rests(2),rests(3));
  const editor = await createScoreEditor(before);
  const result=await editor.apply([{type:'transform-events',mode:'move',noteIds:['s0','s2'],anchorNoteId:'s0',target:{partId:'P',measureIndex:1,offset:'1/2'}}],0);
  const xml=parseMusicXml(result.document.xml), index=indexMusicXml(xml), edition=xml.getElementById('edition')!;
  const target=xml.getElementById('s-stop')!, release=[...index.notes.values()].find(n=>n.element.contains(target))!;
  assert.ok(edition.parentNode === xml.getElementById('s2'));
  assert.deepEqual([edition.getElementsByTagName('fingering')[0]!.textContent,index.notes.get('s2')!.view.at,release.view.at,release.view.duration],['3','11/6','2','1/2']);
  assert.deepEqual(Array.from(xml.getElementsByTagName('link'), el=>xml.getElementById(el.getAttribute('xlink:href')!.slice(1))?.localName),['notations','tuplet']);
  assert.deepEqual(await editor.undo(1),{...before,revision:2});
  assert.deepEqual(await editor.redo(2),{...result.document,revision:3});
});
