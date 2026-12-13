import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import { bookmarkTarget } from '../../src/score/xml-bookmarks.js';
import { measureExcerptChoices, measureExcerptXml } from '../../src/score/measure-excerpt.js';
import { parseMusicXml, child, childElements, SCORE_PROJECT_FIELD } from '../../src/score/xml.js';
import { indexMusicXml } from '../../src/score/index.js';
import { measureTimeline } from '../../src/score/measure-timeline.js';
import { importScoreDocument } from '../../src/score/document.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidi } from 'midi-file';
import { scoreLayoutView, appendScoreSource, exportScoreExcerptView, importPortableScore } from '../../src/score/project.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';

const setup='<attributes><divisions>2</divisions><key><fifths>2</fifths></key><time><beats>1</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>';
const note=(id:string,marks='',edges='',voice=1)=>'<note id="'+id+'"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration>'+edges+'<voice>'+voice+'</voice><type>quarter</type>'+(marks?'<notations>'+marks+'</notations>':'')+'</note>';
const bar=(music:string,n='2',attrs='')=>'<measure number="'+n+'" '+attrs+'>'+music+'</measure>';
const score=(a:string,b?:string)=>'<score-partwise><work><work-title>Excerpt study</work-title></work><identification><creator type="composer">A. Player</creator><miscellaneous><miscellaneous-field name="'+SCORE_PROJECT_FIELD+'">private backing</miscellaneous-field></miscellaneous></identification><part-list><score-part id="A"><part-name>Lead</part-name></score-part>'+(b?'<score-part id="B"><part-name>Bass</part-name></score-part>':'')+'</part-list><part id="A">'+a+'</part>'+(b?'<part id="B">'+b+'</part>':'')+'</score-partwise>';
const tempo=(n:number)=>'<sound tempo="'+n+'"/>';
const crop=(s:string,first=1,last=2,partIds=['A'])=>measureExcerptXml(s,{first,last,partIds});
test('a written excerpt keeps selected voices, internal ties, entry declarations, an unknown owner and the real tempo map',async()=>{
  const source=await readFile(new URL('./support/measure-excerpt.musicxml',import.meta.url),'utf8');
  assert.deepEqual(measureExcerptChoices(source,['n0','n3']).range,{first:0,last:3,partIds:['A']});
  const result=crop(source), doc=parseMusicXml(result,true), index=indexMusicXml(doc);
  assert.deepEqual(index.view.parts.map(p=>p.id),['A']);
  assert.deepEqual(index.view.notes.map(n=>[n.id,n.at,n.duration]),[['n1','0','1'],['other','0','1'],['n2','1','1']]);
  for (const [id,edge] of [['n1','start'],['n2','stop']] as const) {
    const el=index.notes.get(id)!.element;
    assert.deepEqual(childElements(el,'tie').map(t=>t.getAttribute('type')),[edge]);
    assert.deepEqual(childElements(child(el,'notations')!,'tied').map(t=>t.getAttribute('type')),[edge]);
  }
  assert.equal(index.notes.get('n1')!.clef,'F');
  assert.deepEqual(Array.from(doc.getElementsByTagName('words'),w=>w.textContent),['poco sostenuto']);
  assert.equal(doc.getElementsByTagName('creator')[0]!.textContent,'A. Player');
  assert.equal(doc.getElementsByTagNameNS('urn:study','vendor')[0]!.textContent,'kept');
  assert.equal(doc.getElementsByTagName('miscellaneous-field').length,0);
  const smf=parseMidi(await exportScoreMidi(importScoreDocument(result)));
  const tempos=new Map<number,number>();
  for (const track of smf.tracks) {let tick=0;for(const e of track){tick+=e.deltaTime;if(e.type==='setTempo')tempos.set(tick,e.microsecondsPerBeat);}}
  assert.deepEqual([...tempos],[[0,Math.round(60000000/87)],[smf.header.ticksPerBeat,Math.round(60000000/109)]]);
});

test('a saved excerpt reanchors spacing to retained measures and leaves the cover with its parent', async () => {
  const music = (part: string) => [0, 1, 2, 3].map(i => bar((i ? '' : setup) + note(part + i), String(i + 1))).join('');
  const editor = await createScoreOwnerEditor(importScoreDocument(score(music('A'), music('B'))));
  await editor.apply([{ type: 'set-layout', layout: { id: 'full-score', name: 'Full score', frontMatter: { cover: true },
    measureSpacing: [
      {partId:'A',measureIndex:0,percent:125}, {partId:'A',measureIndex:2,percent:200},
      {partId:'B',measureIndex:2,percent:150}, {partId:'B',measureIndex:3,percent:175},
    ] } }], 0);
  const excerpt = exportScoreExcerptView(editor.snapshot(), {first:1,last:2,partIds:['B']}, {layoutId:'full-score'});
  assert.equal(excerpt.frontMatter, undefined);
  const expected = [{partId:'B',measureIndex:1,percent:150}];
  assert.deepEqual(excerpt.measureSpacing, expected);
  const reopened = scoreLayoutView(importPortableScore(importScoreDocument(excerpt.xml)));
  assert.deepEqual(reopened.measureSpacing, expected);
  assert.deepEqual(indexMusicXml(parseMusicXml(reopened.xml, true)).view.notes.map(n => n.id), ['B1','B2']);
});

test('an excerpt retains only page declarations anchored in the selected measures',()=>{
  const defaults='<defaults><page-layout><page-height>1600</page-height><page-width>1200</page-width></page-layout></defaults>';
  const first='<print><page-layout><page-height>1700</page-height><page-width>1000</page-width></page-layout><system-layout><system-distance>42</system-distance></system-layout></print>';
  const later='<print new-page="yes"><page-layout><page-margins type="both"><left-margin>73</left-margin><right-margin>89</right-margin><top-margin>41</top-margin><bottom-margin>48</bottom-margin></page-margins></page-layout></print>';
  const upper=bar(first+setup+note('p1'),'1')+bar(note('p2'),'2')+bar(later+note('p3'),'3')+bar(note('p4'),'4');
  const lower=bar(setup+note('q1'),'1')+bar(note('q2'),'2')+bar(note('q3'),'3')+bar(note('q4'),'4');
  const source=score(upper,lower).replace('<part-list>',defaults+'<part-list>');
  for (const [start,end,expected] of [
    [0,0,[['no break','1000',undefined]]],
    [1,3,[[undefined,undefined,undefined],['yes',undefined,'73'],[undefined,undefined,undefined]]],
    [2,3,[['no break',undefined,'73'],[undefined,undefined,undefined]]],
    [3,3,[[undefined,undefined,undefined]]],
  ] as const) {
    const document=parseMusicXml(crop(source,start,end,['B']),true), root=document.documentElement!;
    assert.equal(child(child(child(root,'defaults')!,'page-layout')!,'page-width')?.textContent,'1200');
    const measures=childElements(child(root,'part')!,'measure');
    const declarations=measures.map(measure=>{
      const print=childElements(measure,'print').find(print=>child(print,'page-layout'));
      const page=print && child(print,'page-layout');
      const margins=page && child(page,'page-margins');
      return [print && (print.getAttribute('new-page')??'no break'),page && child(page,'page-width')?.textContent,margins && child(margins,'left-margin')?.textContent];
    });
    assert.deepEqual(declarations,expected);
    assert.equal(document.getElementsByTagName('system-distance')[0]?.textContent,'42');
    assert.deepEqual(indexMusicXml(document).view.notes.map(note=>note.id),['q1','q2','q3','q4'].slice(start,end+1));
  }
});

test('an unrepresentable page declaration in an excerpt reports its original score position',async()=>{
  const original=await readFile(new URL('./support/layout-print/excerpt-error-original.musicxml',import.meta.url),'utf8');
  assert.throws(()=>crop(original,2,2,['B']),/part A, measure 4.*beat 9\/2/i);
});

test('spans surrounding the excerpt, clipped references and partial repeats name their required bars',()=>{
  const slur=(edge:string)=>'<slur type="'+edge+'" number="1"/>';
  const s=score(bar(setup+note('a',slur('start')))+bar(note('b'))+bar(note('c',slur('stop')))+bar(note('d')));
  assert.throws(()=>crop(s,1,1),/bars 1–3/);
  assert.equal(indexMusicXml(parseMusicXml(crop(s,0,2),true)).view.notes.length,3);
  const ref=score(bar(setup+note('a'))+bar('<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#a"/>'+note('b'))+bar(note('c')));
  assert.throws(()=>crop(ref,1,2),/bar 1/);
  const repeat=score(bar(setup+'<barline location="left"><repeat direction="forward"/></barline>'+note('a'))+bar(note('b')+'<barline><repeat direction="backward"/></barline>')+bar(note('c')));
  assert.throws(()=>crop(repeat,1,1),/bars 1–2/);
  assert.equal(parseMusicXml(crop(repeat,0,1),true).getElementsByTagName('repeat').length,2);
  assert.doesNotThrow(()=>crop(repeat,2,2));
});

test('selected native barlines keep the full group duration left by a longer concurrent part',()=>{
  const a=bar(setup+note('a'))+bar(note('b'))+bar(note('c'));
  const b=bar(setup+note('u'))+bar(note('v'))+bar(note('w'),'2a','non-controlling="yes"')+bar(note('x'));
  const result=indexMusicXml(parseMusicXml(crop(score(a,b),1,2),true));
  assert.equal(result.notes.get('c')!.view.at,'2');
  assert.equal(measureTimeline(result).scoreEnd.toFraction(),'3');
});

test('independent repeated project placements retain their visible notes and spaces without storing source music',async()=>{
  const leaf=importScoreDocument(score(bar(setup+note('partNote'),'1')));
  const project=appendScoreSource(leaf,leaf,{currentSourceId:'one',placement:{at:3,shift:0}});
  project.timing={meter:[{id:'quarter-bars',at:'0',groups:[{beats:1,beatType:4}]}]};
  const lane=project.occurrences[0]!;
  project.occurrences.push({id:'return',sourceId:lane.sourceId,laneId:lane.id,at:'6'});
  const editor=await createScoreOwnerEditor(project), before=editor.snapshot();
  const view=scoreLayoutView(project), indexed=indexMusicXml(parseMusicXml(view.xml,true));
  const ids=indexed.view.notes.filter(n=>n.kind==='pitched').map(n=>n.id);
  const choice=measureExcerptChoices(view.xml,ids);
  const result=indexMusicXml(parseMusicXml(measureExcerptXml(view.xml,choice.range),true));
  assert.deepEqual(result.view.notes.filter(n=>n.kind==='pitched').map(n=>n.at).sort(),['0','3','6']);
  const part=indexed.view.parts[0]!.id;
  const named=scoreLayoutView({...project,layouts:[{id:'desk',name:'Desk',partIds:[part]}]},'desk');
  const desk=measureExcerptXml(named.xml,{first:1,last:choice.range.last,partIds:[part]});
  assert.deepEqual(indexMusicXml(parseMusicXml(desk,true)).view.notes.filter(n=>n.kind==='pitched').map(n=>n.at),['5']);
  assert.deepEqual(editor.snapshot(),before);
});

test('a 3:2 group and lyric extender require the real endpoints, and retained rests are recounted at the cut',()=>{
  const tm='<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  const n=(id:string,edge:string)=>note(id,edge?'<tuplet type="'+edge+'"/>':'').replace('<type>quarter</type>','<type>quarter</type>'+tm);
  const tuple=score(bar(setup+n('a','start'))+bar(n('b',''))+bar(n('c','stop'))+bar(note('d')));
  assert.throws(()=>crop(tuple,1,1),/bars 1–3/);
  const full=parseMusicXml(crop(tuple,0,2),true);assert.equal(full.getElementsByTagName('tuplet').length,2);
  assert.equal(full.getElementsByTagName('time-modification').length,3);
  const ext=(id:string,edge:string)=>note(id).replace('</note>','<lyric number="1">'+(edge==='start'?'<text>Stay</text>':'')+'<extend type="'+edge+'"/></lyric></note>');
  assert.throws(()=>crop(score(bar(setup+ext('a','start'))+bar(note('b'))+bar(ext('c','stop'))),1,1),/bars 1–3/);
  const rest=(id:string)=>'<note id="'+id+'"><rest measure="yes"/><duration>2</duration><voice>1</voice></note>';
  const source=score(bar(setup.replace('</attributes>','<measure-style><multiple-rest>4</multiple-rest></measure-style></attributes>')+rest('r0'))+bar(rest('r1'))+bar(rest('r2'))+bar(rest('r3')));
  const shortened=parseMusicXml(crop(source),true);
  assert.equal(shortened.getElementsByTagName('multiple-rest')[0]?.textContent,'2');
  assert.deepEqual(indexMusicXml(shortened).view.notes.map(n=>n.id),['r1','r2']);
});

test('the first written bar restores inherited tuning, capo, transposition, and gives its own tempo priority',()=>{
  const attrs=setup.replace('</attributes>', '<staff-details><staff-lines>1</staff-lines><staff-tuning line="1"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning><capo>2</capo></staff-details><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>');
  const metronome='<direction><direction-type><metronome><beat-unit>eighth</beat-unit><per-minute>180</per-minute></metronome></direction-type></direction>';
  const original=score(bar(attrs+metronome+note('a'))+bar(note('b'))+bar(tempo(111)+note('c')));
  const inherited=parseMusicXml(crop(original,1,1),true), n=indexMusicXml(inherited).notes.get('b')!;
  assert.deepEqual(n.tuning,[66]);assert.equal(n.transpose,-2);
  assert.equal(inherited.getElementsByTagName('sound')[0]?.getAttribute('tempo'),'90');
  const slow=score(bar(attrs+tempo(1.1234567)+note('a'))+bar(note('b')));
  assert.equal(parseMusicXml(crop(slow,1,1),true).getElementsByTagName('sound')[0]?.getAttribute('tempo'),'1.1234567');
  const explicit=parseMusicXml(crop(original,2,2),true);
  assert.deepEqual(Array.from(explicit.getElementsByTagName('sound'),x=>x.getAttribute('tempo')),['111']);
});

test('a bookmark on the first retained note still points to its pitch after setup and tempo are inserted',()=>{
  const original=score(bar(setup+tempo(84)+note('a'))+bar('<bookmark id="entry" element="pitch"/>'+note('b')));
  const root=parseMusicXml(crop(original,1,1),true), bookmark=root.getElementsByTagName('bookmark')[0]!;
  assert.equal(bookmarkTarget(bookmark)?.parentElement?.getAttribute('id'),'b');
});

test('a cut at a new signature inherits only the missing setup and has one opening MIDI meter',async()=>{
  const change='<attributes><key><fifths>-1</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time></attributes>';
  const original=score(bar(setup+note('a'))+bar(change+note('b')+note('c')+note('d')));
  const cut=importScoreDocument(crop(original,1,1)), index=indexMusicXml(parseMusicXml(cut.xml));
  const meters=parseMidi(await exportScoreMidi(cut)).tracks.flat().filter(e=>e.type==='timeSignature');
  assert.deepEqual(meters.map(e=>[e.numerator,e.denominator,e.deltaTime]),[[3,4,0]]);
  assert.equal(index.notes.get('b')!.clef,'F');
  assert.equal(index.view.declarations.filter(d=>d.kind==='key-signature').length,1);
});

test('an upper staff change at the cut preserves the lower meter and respects the playback clock', async () => {
  const piano = '<attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>';
  for (const local of [false, true]) {
    const change = '<attributes><time number="1">' + (local ? '<?live-smith-meter local?>' : '') +
      '<beats>3</beats><beat-type>4</beat-type></time></attributes>';
    const excerpt = importScoreDocument(crop(score(bar(piano) + bar(change + note('b'))), 1, 1));
    const { view } = indexMusicXml(parseMusicXml(excerpt.xml));
    const signatures = view.declarations.filter(d => d.kind === 'time-signature');
    assert.deepEqual(signatures.map(d => [d.staff, d.value?.groups[0]?.beats]), [[local ? null : 2, 4], [1, 3]]);
    const events = parseMidi(await exportScoreMidi(excerpt)).tracks.flat().filter(e => e.type === 'timeSignature');
    assert.deepEqual(events.map(e => e.numerator), [local ? 4 : 3]);
  }
});

test('an inherited fractional tempo fills only uncovered repeat passes and enforces simultaneous entry values',async()=>{
  const forward='<barline location="left"><repeat direction="forward"/></barline>', backward='<barline location="right"><repeat direction="backward"/></barline>';
  const repeat=score(bar(setup+tempo(90.1234567)+note('pre'))+bar(forward+'<sound tempo="130" time-only="2"/>'+note('head'))+bar(note('tail')+backward)+bar(note('past')));
  const output=crop(repeat,1,2);
  const marks=Array.from(parseMusicXml(output,true).getElementsByTagName('sound'),m=>[m.getAttribute('tempo'),m.getAttribute('time-only')]);
  assert.deepEqual(marks.sort((a,b)=>Number(a[1])-Number(b[1])),[['90.1234567','1'],['130','2']]);
  const midi=parseMidi(await exportScoreMidi(importScoreDocument(output))), events=new Map<number,number>();
  for(const track of midi.tracks){let tick=0;for(const e of track){tick+=e.deltaTime;if(e.type==='setTempo')events.set(tick,e.microsecondsPerBeat);}}
  assert.deepEqual([...events],[[0,Math.round(60000000/90.1234567)],[2*midi.header.ticksPerBeat!,Math.round(60000000/130)]]);
  const parts=(first:number,second:number)=>score(bar(setup+note('a'))+bar(tempo(first)+note('b')),bar(setup+note('c'))+bar(tempo(second)+note('d')));
  assert.throws(()=>crop(parts(90,140),1,1),/simultaneous tempos in bar 2/);
  assert.doesNotThrow(()=>crop(parts(90,90),1,1));
  assert.doesNotThrow(()=>crop(parts(90,140),0,0));
});

test('a repeat and its successive endings share one complete written extent',()=>{
  const ending=(n:number,t:string)=>'<barline location="'+(t==='start'?'left':'right')+'"><ending number="'+n+'" type="'+t+'"/></barline>';
  const body=bar(setup+'<barline location="left"><repeat direction="forward"/></barline>'+note('a'))+
    bar(ending(1,'start')+note('b')+'<barline><ending number="1" type="stop"/><repeat direction="backward"/></barline>')+
    bar(ending(2,'start')+note('c')+ending(2,'stop'))+bar(note('out'));
  for(const [a,b] of [[0,1],[2,2]] as const) assert.throws(()=>crop(score(body),a,b),/bars 1–3/);
  const complete=parseMusicXml(crop(score(body),0,2),true);
  assert.deepEqual(Array.from(complete.getElementsByTagName('ending'),e=>e.getAttribute('number')),['1','1','2','2']);
  assert.doesNotThrow(()=>crop(score(body),3,3));
});

test('a written line spanning both cuts and a bracketless tuplet report their source measures',()=>{
  for(const kind of ['bracket','dashes']) {
    const mark=(type:string)=>'<direction><direction-type><'+kind+' type="'+type+'" number="1"/></direction-type></direction>';
    const body=score(bar(setup+mark('start')+note('a'))+bar(note('b'))+bar(mark('stop')+note('c'))+bar(note('d')));
    for(const [first,last] of [[1,1],[1,2]] as const)assert.throws(()=>crop(body,first,last),/bars 1–3/);
    assert.equal(parseMusicXml(crop(body,0,2),true).getElementsByTagName(kind).length,2);
  }
  const triplet=(id:string)=>note(id).replace('</type>','</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>quarter</normal-type></time-modification>');
  const source=score(bar('<attributes><divisions>3</divisions></attributes>'+triplet('q1'),'1','implicit="yes"')+
    bar(triplet('q2')+triplet('q3'),'2','implicit="yes"')+bar(note('out')));
  assert.throws(()=>crop(source,1,1),/bars 1–2/);
  assert.deepEqual(indexMusicXml(parseMusicXml(crop(source,0,1),true)).view.notes.map(n=>n.id),['q1','q2','q3']);
});

test('selecting resting staves clips their written multi-measure rest independently of a sounding part',()=>{
  const silent=(id:string)=>'<note id="'+id+'"><rest measure="yes"/><duration>2</duration><voice>1</voice></note>';
  const p=Array.from({length:4},(_,i)=>bar((i===0?setup.replace('</attributes>','<measure-style><multiple-rest>4</multiple-rest></measure-style></attributes>'):'')+silent('r'+i),String(i+1))).join('');
  const q=Array.from({length:4},(_,i)=>bar((i===0?setup:'')+note('q'+i))).join('');
  for(const first of [0,1]) {
    const doc=parseMusicXml(crop(score(p,q),first,first+1),true);
    assert.deepEqual(Array.from(doc.getElementsByTagName('multiple-rest'),m=>m.textContent),['2']);
    assert.deepEqual(indexMusicXml(doc).view.notes.map(n=>n.id),['r'+first,'r'+(first+1)]);
  }
});

test('concurrent unison tie cuts reopen and release all kept heads while unique cross-staff edges survive internally',()=>{
  const event=(id:string,edge:string,staff:number)=>note(id,'<tied type="'+edge+'"/>','<tie type="'+edge+'"/>').replace('<notations>','<staff>'+staff+'</staff><notations>');
  const both=(e:string)=>event(e+'1',e,1)+'<backup><duration>2</duration></backup>'+event(e+'2',e,2);
  const grand=setup.replace('</attributes>','<staves>2</staves></attributes>');
  const unisons=score(bar(grand+both('start'))+bar(both('stop')));
  for(const first of [0,1]) {const doc=parseMusicXml(crop(unisons,first,first),true);assert.equal(doc.getElementsByTagName('tie').length,0);assert.equal(doc.getElementsByTagName('tied').length,0);}
  const grace=event('inside','start',2).replace('<pitch>','<grace/><pitch>').replace('<duration>2</duration>','');
  const mixed=score(bar(grand+event('outside','start',1))+bar(grace+event('tail','stop',2)));
  assert.throws(()=>crop(mixed,1,1),/bars 1–2/);
  const cross=score(bar(grand+note('before'))+bar(event('left','start',1))+bar(event('right','stop',2))+bar(note('after')));
  const doc=parseMusicXml(crop(cross,1,2),true);
  assert.deepEqual(Array.from(doc.getElementsByTagName('tie'),m=>m.getAttribute('type')),['start','stop']);
});

test('a printed metronome keeps its tempo on both visits when its sibling sound has conditional dynamics',async()=>{
  const head='<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>130.125</per-minute></metronome></direction-type><sound dynamics="70" time-only="2"/></direction>';
  const forward='<barline location="left"><repeat direction="forward"/></barline>', back='<barline><repeat direction="backward"/></barline>';
  const original=score(bar(setup+tempo(90)+note('pre'))+bar(forward+head+note('first'))+bar(note('last')+back)+bar(note('after')));
  const output=crop(original,1,2),document=parseMusicXml(output,true);
  assert.equal(document.getElementsByTagName('per-minute')[0]!.textContent,'130.125');
  assert.deepEqual(Array.from(document.getElementsByTagName('sound'),e=>[e.getAttribute('tempo'),e.getAttribute('time-only')]),[[null,'2']]);
  const midi=parseMidi(await exportScoreMidi(importScoreDocument(output)));
  const times=midi.tracks.flatMap(track=>{let tick=0;return track.flatMap(e=>{tick+=e.deltaTime;return e.type==='setTempo' && e.microsecondsPerBeat===Math.round(60000000/130.125)?[tick]:[];});});
  assert.deepEqual(times,[0,2*midi.header.ticksPerBeat!]);
});

test('entry tempo resolves only the history still capable of supplying the current visit',()=>{
  const extract=(latest:string,preceding='tempo="72"')=>crop(score(bar(setup+'<sound tempo="50" time-only="unreadable"/>'+note('a'))+
    bar('<sound '+preceding+'/>'+note('b'))+bar('<sound '+latest+'/>'+note('c'))+bar(note('d'))),3,3);
  const bpm=(source:string)=>Array.from(parseMusicXml(source,true).getElementsByTagName('sound'),m=>m.getAttribute('tempo'));
  assert.deepEqual(bpm(extract('tempo="93" time-only="1"')),['93']);
  assert.deepEqual(bpm(extract('tempo="93" time-only="2"')),['72']);
  assert.deepEqual(bpm(extract('tempo="93" time-only="1"','tempo="72" time-only="bad"')),['93']);
  assert.throws(()=>extract('tempo="93" time-only="bad"'),/repeat pass/);
});

test('return-owned endings retain their complete D.C. or named D.S. region independently of distant jumps',async()=>{
  const volta=(number:number,id:string)=>'<barline location="left"><ending type="start" number="'+number+'"/></barline>'+note(id)+'<barline><ending type="stop" number="'+number+'"/></barline>';
  const source=score(bar(setup+note('one'))+bar(volta(1,'two'))+bar(volta(2,'three'))+bar(note('four')+'<sound dacapo="yes"/>')+
    bar(note('unrelated')+'<sound dalsegno="absent"/>')+bar('<sound segno="Second"/>'+note('six'))+bar(volta(1,'seven'))+
    bar(volta(2,'eight'))+bar(note('nine')+'<sound dalsegno="Second"/>')+bar(note('last')));
  assert.throws(()=>crop(source,2,2),/bars 1–4/);
  assert.throws(()=>crop(source,7,7),/bars 6–9/);
  const out=crop(source,5,8);
  const midi=parseMidi(await exportScoreMidi(importScoreDocument(out)));
  assert.equal(midi.tracks.flatMap(track=>track.filter(e=>e.type==='noteOn')).length,6);
  assert.deepEqual(indexMusicXml(parseMusicXml(crop(source,9,9),true)).view.notes.map(n=>n.id),['last']);
});

test('foreign barline elements remain in their own visible material and do not supply notation to another part',()=>{
  const ext='<barline><v:ending type="stop" number="1"/><v:repeat direction="backward">owned</v:repeat></barline>';
  const declared=(xml:string)=>xml.replace('<score-partwise>','<score-partwise xmlns:v="urn:study">');
  const p=bar(setup+note('a'))+bar(note('b'))+bar(note('c')+ext);
  assert.deepEqual(indexMusicXml(parseMusicXml(crop(declared(score(p)),1,1),true)).view.notes.map(n=>n.id),['b']);
  const visible=parseMusicXml(crop(declared(score(p)),2,2),true);
  assert.equal(visible.getElementsByTagNameNS('urn:study','repeat')[0]!.textContent,'owned');
  assert.equal(visible.getElementsByTagNameNS('urn:study','ending').length,1);
  const hidden=declared(score(bar(setup+note('a')),bar(setup+note('q')+ext)));
  assert.equal(parseMusicXml(crop(hidden,0,0),true).getElementsByTagNameNS('urn:study','repeat').length,0);
});

async function temposAtPitch(xml:string,pitch:number) {
  const midi=parseMidi(await exportScoreMidi(importScoreDocument(xml)));
  const timeline=midi.tracks.flatMap(track=>{
    let tick=0;
    return track.flatMap<{tick:number;order:number;bpm:number|undefined}>((event,order)=>{
      tick+=event.deltaTime;
      if(event.type==='setTempo') return [{tick,order,bpm:60000000/event.microsecondsPerBeat}];
      if(event.type==='noteOn'&&event.velocity>0&&event.noteNumber===pitch) return [{tick,order,bpm:undefined}];
      return [];
    });
  });
  timeline.sort((a,b)=>a.tick-b.tick||Number(a.bpm===undefined)-Number(b.bpm===undefined)||a.order-b.order);
  let active=120;
  return timeline.flatMap(event=>{if(event.bpm!==undefined){active=event.bpm;return [];}return [Math.round(active)];});
}

test('right-side returns determine every source visit before earlier tempo conditions are discarded',async()=>{
  const hit=note('selected').replace('<step>D</step>','<step>F</step>'), cond=(bpm:number,pass:string)=>'<sound tempo="'+bpm+'" time-only="'+pass+'"/>';
  for(const jump of ['<sound dalsegno="entry"/>','<sound dacapo="yes"/>']) {
    const make=(older='',head='',before=tempo(72),outside='')=>score(
      bar(setup+before+note('a'),'1')+bar('<sound segno="entry"/>'+older+note('b'),'2')+
      bar(cond(93,'1')+note('c'),'3')+bar(head+hit,'4')+bar(note('e')+jump,'5')+bar(note('f')+outside,'6'));
    const expected=jump.includes('dalsegno')?/bars 2–5/:/bars 1–5/;
    const original=make();
    assert.deepEqual(await temposAtPitch(original,65),[93,72]);
    assert.throws(()=>crop(original,3,3),expected);
    const prior=make(cond(82,'2'));
    assert.deepEqual(await temposAtPitch(prior,65),[93,82]);
    assert.throws(()=>crop(prior,3,3),expected);
    assert.throws(()=>crop(make(cond(82,'unreadable')),3,3),/measure 2.*repeat pass/);
    assert.deepEqual(await temposAtPitch(crop(make(cond(93,'2')),3,3),65),[93]);
    assert.deepEqual(await temposAtPitch(crop(make(cond(93,'2'),' ',tempo(72),'<sound dalsegno="absent"/>'),3,3),65),[93]);
    if(jump.includes('dalsegno')) assert.deepEqual(await temposAtPitch(crop(make(cond(93,'2'),'',tempo(72)+'<sound dalsegno="unrelated"/>'),3,3),65),[93]);
    assert.deepEqual(await temposAtPitch(crop(prior,jump.includes('dalsegno')?1:0,4),65),[93,82]);
    assert.deepEqual(await temposAtPitch(crop(make(cond(82,'2'),tempo(101)),3,3),65),[101]);
  }
});

test('entry changes conditioned inside a removed return must still agree on the independent visit',async()=>{
  const source=score(bar(setup+tempo(72)+note('a'),'1')+bar('<sound segno="entry"/>'+note('b'),'2')+
    bar('<sound tempo="93" time-only="1"/>'+note('selected').replace('<step>D</step>','<step>F</step>'),'3')+
    bar(note('d')+'<sound dalsegno="entry"/>','4'));
  assert.deepEqual(await temposAtPitch(source,65),[93,72]);
  assert.throws(()=>crop(source,2,2),/bars 2–4/);
});

test('a complete written repeat independently addresses distinct inherited tempos for its own visits',async()=>{
  const original=score(bar(setup+'<sound tempo="70" time-only="1"/>'+note('a'),'1')+
    bar('<barline location="left"><repeat direction="forward"/></barline>'+note('selected').replace('<step>D</step>','<step>F</step>'),'2')+
    bar(note('c')+'<barline><repeat direction="backward"/></barline>','3')+bar(note('d'),'4'));
  const expected=await temposAtPitch(original,65);
  assert.deepEqual(expected,[70,120]);
  assert.deepEqual(await temposAtPitch(crop(original,1,2),65),expected);
});

test('a return outside the excerpt can revisit the final pass of a complete retained repeat',async()=>{
  const source=score(bar(setup+tempo(72)+note('base'),'1')+
    bar('<sound segno="return"/>'+note('target'),'2')+
    bar('<barline location="left"><repeat direction="forward"/></barline><sound tempo="93" time-only="1"/>'+note('selected').replace('<step>D</step>','<step>F</step>'),'3')+
    bar(note('end')+'<barline><repeat direction="backward"/></barline>','4')+
    bar(note('jump')+'<sound dalsegno="return"/>','5')+bar(note('tail'),'6'));
  assert.deepEqual(await temposAtPitch(source,65),[93,72,72]);
  assert.deepEqual(await temposAtPitch(crop(source,2,3),65),[93,72]);
});

test('an unreachable historical return leaves both visits to a later excerpt at their shared tempo', async () => {
  const open = '<barline location="left"><repeat direction="forward"/></barline>';
  const close = '<barline><repeat direction="backward"/></barline>';
  const hit = note('selected').replace('<step>D</step>', '<step>F</step>');
  const passage = (target: string, passes: string) => score(
    bar(setup + note('intro'), '1') +
    bar(open + '<sound segno="past"/>' + note('early') + '<sound dalsegno="' + target + '" time-only="' + passes + '"/>', '2') +
    bar(note('end-repeat') + close, '3') +
    bar(tempo(72) + note('reset'), '4') +
    bar('<sound segno="later"/><sound tempo="93" time-only="2"/>' + note('return-target'), '5') +
    bar('<sound tempo="93" time-only="1"/>' + note('first-visit'), '6') +
    bar(hit, '7') + bar(note('return') + '<sound dalsegno="later"/>', '8'));

  const good = passage('past', '4,7');
  assert.deepEqual(await temposAtPitch(good, 65), [93, 93]);
  assert.deepEqual(await temposAtPitch(crop(good, 6, 6), 65), [93]);
  const missing = passage('old-sign', '4,7');
  await assert.rejects(exportScoreMidi(importScoreDocument(missing)), /measure 2.*old-sign/);
  assert.deepEqual(await temposAtPitch(crop(missing, 6, 6), 65), [93]);
  assert.throws(() => crop(passage('old-sign', '1,4'), 6, 6), /measure 2.*old-sign/);
});

test('a completed repeat retains its final movement pass and validates To Coda on the visits that take it', async () => {
  const open = '<barline location="left"><repeat direction="forward"/></barline>';
  const close = '<barline><repeat direction="backward" times="3"/></barline>';
  const hit = note('selected').replace('<step>D</step>', '<step>F</step>');
  const passage = (target: string, passes: string) => score(
    bar(setup + tempo(74) + '<sound coda="before"/>' + note('intro'), '1') +
    bar(open + note('early') + '<sound tocoda="' + target + '" time-only="' + passes + '"/>', '2') +
    bar(note('end-repeat') + close, '3') +
    bar('<sound coda="after"/><sound tempo="105" time-only="3"/>' + note('last-pass'), '4') +
    bar(hit, '5'));

  assert.deepEqual(await temposAtPitch(passage('after', '4,6'), 65), [105]);
  for (const target of ['missing-coda', 'before']) {
    assert.deepEqual(await temposAtPitch(crop(passage(target, '4,6'), 4, 4), 65), [105]);
    assert.throws(() => crop(passage(target, '2,6'), 4, 4), /measure 2.*(?:missing-coda|wrong direction)/);
  }
});

test('an unbound historical return reports a pass owner only when it changes a required tempo condition', async () => {
  const open = '<barline location="left"><repeat direction="forward"/></barline>';
  const close = '<barline><repeat direction="backward"/></barline>';
  const hit = note('selected').replace('<step>D</step>', '<step>F</step>');
  const passage = (target: string, passes: string) => score(
    bar(setup + open + tempo(70) + note('start'), '1') + bar(note('end') + close, '2') +
    bar('<sound segno="past"/><sound tempo="81" time-only="' + passes + '"/>' + note('between'), '3') +
    bar(open + note('later') + (target ? '<sound dalsegno="' + target + '" time-only="5"/>' : ''), '4') +
    bar(note('last') + close, '5') + bar(hit, '6'));

  assert.deepEqual(await temposAtPitch(passage('past', '2'), 65), [70]);
  assert.deepEqual(await temposAtPitch(passage('', '2'), 65), [81]);
  assert.throws(() => crop(passage('lost', '2'), 5, 5), /measure 4.*lost/);
  assert.deepEqual(await temposAtPitch(crop(passage('lost', '1,2'), 5, 5), 65), [81]);
});

test('a historical return that owns Fine controls whether the selected note is ever reached', async () => {
  const open = '<barline location="left"><repeat direction="forward"/></barline>';
  const close = '<barline><repeat direction="backward"/></barline>';
  const jump = (target: string, pass: number) => target ? `<sound dalsegno="${target}" time-only="${pass}"/>` : '';
  const hit = note('focus').replace('<step>D</step>', '<step>F</step>');
  const passage = (introTarget: string, fineTarget: string, leadIn = '') => score(leadIn +
    bar(setup + open + '<sound segno="intro"/>' + tempo(71) + note('intro') + jump(introTarget, 99), '1') +
    bar(note('second') + close, '2') +
    bar('<sound segno="stop"/><sound fine="yes" time-only="1"/>' + note('stop'), '3') +
    bar(note('return') + jump(fineTarget, 7), '4') +
    bar('<sound tempo="77" time-only="2"/>' + hit, '5'));

  assert.deepEqual(await temposAtPitch(passage('intro', 'stop'), 65), []);
  assert.deepEqual(await temposAtPitch(passage('intro', ''), 65), [77]);
  assert.deepEqual(await temposAtPitch(crop(passage('missing-intro', ''), 4, 4), 65), [77]);
  for (const intro of ['intro', 'missing-intro']) {
    assert.throws(() => crop(passage(intro, 'missing-stop'), 4, 4), /measure 4.*missing-stop/);
  }
  for (const condition of ['', ' time-only="unreadable"']) {
    const leadIn = bar(setup + '<sound dalsegno="unrelated"' + condition + '/>' + note('lead-in'), '0');
    assert.deepEqual(await temposAtPitch(crop(passage('intro', '', leadIn), 5, 5), 65), [77]);
    assert.throws(() => crop(passage('missing-intro', 'missing-stop', leadIn), 5, 5), /measure 4.*missing-stop/);
  }
});

test('a historical tempo with an unresolved pass is compared with its exact fallback at the selected note', async () => {
  const open = '<barline location="left"><repeat direction="forward"/></barline>';
  const close = '<barline><repeat direction="backward"/></barline>';
  const hit = note('focus').replace('<step>D</step>', '<step>F</step>');
  const passage = (target: string, fallback: string, candidate: string) => score(
    bar(setup + open + fallback + note('intro'), '1') + bar(note('second') + close, '2') +
    bar('<sound segno="known"/><sound tempo="' + candidate + '" time-only="2"/>' + note('condition'), '3') +
    bar(note('return') + (target ? '<sound dalsegno="' + target + '" time-only="7"/>' : ''), '4') +
    bar(hit, '5'));

  for (const [fallback, candidate, bpm] of [[tempo(81), '81.0', 81], ['', '120.0', 120]] as const) {
    assert.deepEqual(await temposAtPitch(passage('known', fallback, candidate), 65), [bpm]);
    assert.deepEqual(await temposAtPitch(passage('', fallback, candidate), 65), [bpm]);
    assert.deepEqual(await temposAtPitch(crop(passage('missing', fallback, candidate), 4, 4), 65), [bpm]);
  }
  assert.deepEqual(await temposAtPitch(passage('known', tempo(81), '91'), 65), [81]);
  assert.deepEqual(await temposAtPitch(passage('', tempo(81), '91'), 65), [91]);
  for (const different of ['91', '81.000001']) {
    assert.throws(() => crop(passage('missing', tempo(81), different), 4, 4), /measure 4.*missing/);
  }
});
