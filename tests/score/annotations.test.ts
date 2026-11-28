import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';

const note = (id: string, marks = '') => `<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type>${marks}</note>`;
const score = (body: string) => importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name><score-instrument id="I1"><instrument-name>Piano</instrument-name></score-instrument><midi-instrument id="I1"><midi-channel>1</midi-channel></midi-instrument></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${body}</measure></part></score-partwise>`);

test('annotation identity is admitted, serialized and stable across reopening with standard ID references', () => {
  const source = score(`<direction><direction-type><words>dolce</words></direction-type></direction>${note('n','<lyric number="1"><text>La</text></lyric>').replace('<voice>', '<instrument id="I1"/><voice>')}`);
  const view = inspectScoreDocument(source);
  assert.equal(view.annotations.length, 2);
  assert.equal(view.directions.length, 1);
  assert.deepEqual(inspectScoreDocument(importScoreDocument(source.xml)).annotations, view.annotations);
  assert.ok(view.annotations.every(value => value.id && source.xml.includes(`id="${value.id}"`)));
});

const position = (offset = '0', staff: number|null = null) => ({partId:'P1',measureIndex:0,offset,staff,voice:null});
const apply = async (editor: Awaited<ReturnType<typeof createScoreEditor>>, edits: unknown) => await editor.apply(parseScoreEdits(edits),editor.snapshot().revision);

test('rehearsal edits preserve formatted runs, neighbouring directions and exact musical position', async () => {
  const original = score('<direction placement="above"><direction-type><rehearsal id="letter" enclosure="circle">A</rehearsal><rehearsal font-style="italic">1</rehearsal></direction-type><direction-type><words>dolce</words></direction-type><offset>2</offset></direction>' + note('n'));
  const editor = await createScoreEditor(original);
  const marks = () => inspectScoreDocument(editor.snapshot()).annotations.filter(a => a.kind === 'rehearsal');
  assert.deepEqual(marks().map(mark => [mark.text, mark.at]), [['A','2'], ['1','2']]);
  const run = marks()[1]!.id;
  await apply(editor, [
    { type:'update-annotation', annotationId:'letter', change:{ kind:'rehearsal', text:'副歌' } },
    { type:'delete-annotation', annotationId:run },
    { type:'insert-annotation', annotation:{ kind:'rehearsal', position:position('1'), placement:'above', text:'Intro' } }
  ]);
  const xml = parseMusicXml(editor.snapshot().xml);
  assert.equal(Array.from(xml.getElementsByTagName('rehearsal')).find(mark => mark.getAttribute('id') === 'letter')?.getAttribute('enclosure'),'circle');
  assert.equal(xml.getElementsByTagName('words')[0]!.textContent,'dolce');
  assert.deepEqual(inspectScoreDocument(importScoreDocument(editor.snapshot().xml)).annotations, inspectScoreDocument(editor.snapshot()).annotations);
  assert.deepEqual(marks().map(mark=>mark.text).sort(), ['Intro','副歌']);
  await editor.undo(editor.snapshot().revision);
  assert.equal(editor.snapshot().xml, original.xml);
});

test('complex lyric edits preserve syllables, format, extension payload and atomic history', async () => {
  const initial=score(note('n','<lyric id="ly" number="2"><syllabic>begin</syllabic><text font-style="italic">bon<!--keep--><?layout keep?></text><text>jour</text><elision> </elision><syllabic>end</syllabic><text xml:lang="fr">ami</text><extend type="start"/></lyric>'));
  const editor=await createScoreEditor(initial);
  await assert.rejects(async ()=>await apply(editor,[{type:'set-lyric',noteId:'n',verse:'2',text:'flatten'}]),/individual text runs/);
  const result=await apply(editor,[{type:'update-annotation',annotationId:'ly',change:{kind:'lyric',runs:[{index:1,text:'soir'}],syllabics:[{syllableIndex:1,value:'single'}],extend:'stop'}}]);
  assert.deepEqual(result.selection,[]);assert.equal(result.annotationSelection,'ly');
  const lyric=child(parseMusicXml(result.document.xml).getElementById('n')!,'lyric')!;
  assert.deepEqual(childElements(lyric,'text').map(value=>value.textContent),['bon','soir','ami']);
  assert.equal(childElements(lyric,'text')[0]!.getAttribute('font-style'),'italic');
  assert.equal(child(lyric,'elision')!.textContent,' ');assert.equal(child(lyric,'extend')!.getAttribute('type'),'stop');
  assert.ok(result.document.xml.includes('<!--keep--><?layout keep?>'));
  const snapshot=editor.snapshot();
  await assert.rejects(async ()=>await apply(editor,[{type:'update-annotation',annotationId:'ly',change:{kind:'lyric',runs:[{index:0,text:'changed'}]}},{type:'update-annotation',annotationId:'ly',change:{kind:'lyric',runs:[{index:9,text:'bad'}]}}]));
  assert.deepEqual(editor.snapshot(),snapshot);
  assert.equal((await editor.undo(snapshot.revision)).xml,initial.xml);
  assert.equal((await editor.redo(editor.snapshot().revision)).xml,snapshot.xml);
});

test('point edits preserve compound direction ownership and playback/listening times through rational movement', async () => {
  const initial=score(`<direction id="dir" placement="above"><direction-type><words id="word" font-style="italic">dolce</words><words id="other">cantabile</words></direction-type><direction-type><dynamics id="dyn"><p/></dynamics></direction-type><offset sound="yes">1</offset><sound tempo="84" dynamics="50"><offset>0.5</offset></sound><listening><sync type="tempo"/><offset>0.25</offset></listening></direction>${note('n')}${note('n2')}`);
  const editor=await createScoreEditor(initial),before=inspectScoreDocument(initial).directions[0]!;
  await apply(editor,[{type:'update-annotation',annotationId:'word',change:{kind:'words',text:'轻柔'}},{type:'update-direction',directionId:'dir',position:position('1/3')}]);
  const after=inspectScoreDocument(editor.snapshot()).directions[0]!;
  assert.equal(after.at,'1/3');assert.deepEqual(after.sound,before.sound);assert.deepEqual(after.listening,before.listening);
  const xml=parseMusicXml(editor.snapshot().xml);assert.equal(xml.getElementById('word')!.getAttribute('font-style'),'italic');assert.equal(xml.getElementById('other')!.textContent,'cantabile');
  await apply(editor,[{type:'delete-annotation',annotationId:'word'},{type:'delete-annotation',annotationId:'other'},{type:'delete-annotation',annotationId:'dyn'}]);
  const retained=inspectScoreDocument(editor.snapshot());assert.equal(retained.directions.length,1);assert.equal(retained.annotations[0]!.kind,'words');assert.equal((retained.annotations[0] as {text:string}).text,'');assert.deepEqual(retained.directions[0]!.sound,before.sound);
  await apply(editor,[{type:'delete-direction',directionId:'dir'}]);assert.equal(inspectScoreDocument(editor.snapshot()).directions.length,0);
});

test('creates and updates point annotations through strict schema without changing note identity', async () => {
  const initial=score(note('n')+note('n2')),editor=await createScoreEditor(initial);
  const word=(await apply(editor,[{type:'insert-annotation',annotation:{kind:'words',position:position('1/3'),placement:'above',text:'你好'}}])).annotationSelection!;
  const tempo=(await apply(editor,[{type:'insert-annotation',annotation:{kind:'tempo',position:position('1'),placement:'above',beat:{value:'quarter',dots:0},perMinute:'96'}}])).annotationSelection!;
  const harmony=(await apply(editor,[{type:'insert-annotation',annotation:{kind:'harmony',position:{partId:'P1',measureIndex:0,offset:'0',staff:null},placement:'above',root:{step:'C',alter:0},kindValue:'major',bass:{step:'E',alter:0},degrees:[{value:9,alter:0,type:'add'}]}}])).annotationSelection!;
  await apply(editor,[{type:'update-annotation',annotationId:tempo,change:{kind:'tempo',beat:{value:'eighth',dots:1},perMinute:'120'}},{type:'update-annotation',annotationId:harmony,change:{kind:'harmony',chordIndex:0,root:{step:'D',alter:-1},bass:null}}]);
  const view=inspectScoreDocument(editor.snapshot());assert.deepEqual(view.notes.map(value=>value.id),['n','n2']);assert.equal(view.annotations.find(value=>value.id===word)!.at,'1/3');
  const bpm=view.annotations.find(value=>value.id===tempo)!;assert.equal(bpm.kind,'tempo');if(bpm.kind==='tempo')assert.deepEqual(bpm.value,{beat:{value:'eighth',dots:1},perMinute:'120'});
  const snapshot=editor.snapshot();
  for(const edits of [[{type:'update-annotation',annotationId:word,change:{kind:'words',text:'x',unknown:1}}],[{type:'update-annotation',annotationId:tempo,change:{kind:'tempo'}}],[{type:'update-direction',directionId:'x'}]])await assert.rejects(async ()=>await apply(editor,edits));
  assert.deepEqual(editor.snapshot(),snapshot);
});

test('MusicXML XML-order number reuse resolves three musically overlapping cross-staff slurs', async () => {
  const n=(id:string,staff:number,mark='')=>note(id,`<staff>${staff}</staff>${mark?`<notations><slur id="${id}-s" type="${mark}" number="1"/></notations>`:''}`);
  const initial=score('<attributes><staves>2</staves></attributes>'+n('top1',1)+n('top2',1,'start')+n('top3',1,'stop')+n('top4',1,'stop')+'<backup><duration>4</duration></backup>'+n('bottom1',2,'start')+n('bottom2',2,'start')+n('bottom3',2,'stop')+n('bottom4',2));
  const spans=inspectScoreDocument(initial).annotations.filter(value=>value.kind==='slur');
  assert.equal(spans.length,3);assert.deepEqual(spans.map(value=>value.id),['top2-s','bottom1-s','bottom2-s']);
  const editor=await createScoreEditor(initial);
  await apply(editor,[{type:'update-annotation',annotationId:'bottom1-s',change:{kind:'slur',placement:'above'}}]);
  assert.equal(inspectScoreDocument(editor.snapshot()).annotations.filter(value=>value.kind==='slur').length,3);
  await apply(editor,[{type:'delete-annotation',annotationId:'bottom1-s'}]);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).annotations.filter(value=>value.kind==='slur').map(value=>value.id),['top2-s','bottom2-s']);
});

test('spans retain endpoint identity, relocate slurs and put diminuendo niente on the stop', async () => {
  const editor=await createScoreEditor(score(note('n1')+note('n2')+note('n3')));
  const slur=(await apply(editor,[{type:'insert-annotation',annotation:{kind:'slur',startNoteId:'n1',endNoteId:'n3',placement:'above'}}])).annotationSelection!;
  const wedge=(await apply(editor,[{type:'insert-annotation',annotation:{kind:'wedge',start:position('0'),end:position('2'),placement:'below',shape:'diminuendo',niente:true}}])).annotationSelection!;
  await apply(editor,[{type:'update-annotation',annotationId:slur,change:{kind:'slur',startNoteId:'n2'}}]);
  const spans=inspectScoreDocument(editor.snapshot()).annotations,sv=spans.find(value=>value.id===slur)!,wv=spans.find(value=>value.id===wedge)!;
  assert.equal(sv.kind,'slur');if(sv.kind==='slur')assert.deepEqual(sv.start,{noteId:'n2'});
  assert.equal(wv.kind,'wedge');if(wv.kind==='wedge'){
    const xml=parseMusicXml(editor.snapshot().xml);assert.equal(xml.getElementById(wv.endEndpointId)!.getAttribute('niente'),'yes');assert.equal(xml.getElementById(wedge)!.getAttribute('niente'),null);
  }
  await apply(editor,[{type:'delete-annotation',annotationId:slur},{type:'delete-annotation',annotationId:wedge}]);assert.equal(inspectScoreDocument(editor.snapshot()).annotations.filter(value=>value.kind==='slur'||value.kind==='wedge').length,0);
});

test('duplicate annotation IDs remain inspectable while unique targets and ID references stay editable', async () => {
  const initial=score(`<direction id="d"><direction-type><words id="duplicate">one</words><words id="duplicate">two</words><words id="unique">three</words></direction-type></direction>${note('n')}`),editor=await createScoreEditor(initial);
  const duplicate=inspectScoreDocument(initial).annotations.filter(value=>value.id==='duplicate');assert.equal(duplicate.length,2);assert.ok(duplicate.every(value=>value.diagnostics.some(item=>item.code==='duplicate-id')));
  await assert.rejects(async ()=>await apply(editor,[{type:'update-annotation',annotationId:'duplicate',change:{kind:'words',text:'bad'}}]),/more than one/);
  await apply(editor,[{type:'update-annotation',annotationId:'unique',change:{kind:'words',text:'four'}}]);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).annotations.filter(value=>value.id==='duplicate').map(value=>value.kind==='words'?value.text:''),['one','two']);
});

test('legacy lyric and articulation replies keep note selection and preserve nonempty notation containers', async () => {
  const initial=score(note('n','<notations><articulations custom="retained"><!--editor--><?keep p?><staccato/></articulations></notations>'));
  const editor=await createScoreEditor(initial),first=await apply(editor,[{type:'set-lyric',noteId:'n',verse:'1',text:'La'}]);
  assert.deepEqual(first.selection,['n']);assert.equal(first.annotationSelection,undefined);
  const id=inspectScoreDocument(first.document).annotations.find(value=>value.kind==='lyric')!.id;
  const removed=await apply(editor,[{type:'set-articulation',noteId:'n',articulation:'staccato',enabled:false}]);
  assert.deepEqual(removed.selection,['n']);const xml=parseMusicXml(removed.document.xml),container=child(child(xml.getElementById('n')!,'notations')!,'articulations')!;
  assert.equal(container.getAttribute('custom'),'retained');assert.equal(container.firstChild!.nodeType,8);assert.deepEqual(inspectScoreDocument(removed.document).notes[0]!.articulations,[]);
  await editor.undo(editor.snapshot().revision);await editor.undo(editor.snapshot().revision);
  const branch=await apply(editor,[{type:'set-lyric',noteId:'n',verse:'1',text:'new'}]);
  assert.notEqual(inspectScoreDocument(branch.document).annotations.find(value=>value.kind==='lyric')!.id,id);
});

test('lyric ambiguity, extend-only and note dynamics expose exact ownership and safe edits', async () => {
  const initial=score(note('n','<notations><dynamics id="dyn" placement="below"><mf/><other-dynamics font-style="italic">subito</other-dynamics></dynamics></notations><lyric id="l1" number="1"><text>A</text></lyric><lyric id="l2" number="1"><text>B</text></lyric><lyric id="ext" number="2"><extend type="continue"/></lyric>')),editor=await createScoreEditor(initial);
  await assert.rejects(async ()=>await apply(editor,[{type:'set-lyric',noteId:'n',verse:'1',text:''}]),/unique lyric ID/);
  await assert.rejects(async ()=>await apply(editor,[{type:'update-annotation',annotationId:'ext',change:{kind:'lyric',extend:null}}]),/explicit text or deletion/);
  await apply(editor,[{type:'update-annotation',annotationId:'ext',change:{kind:'lyric',extend:'stop'}},{type:'update-annotation',annotationId:'dyn',change:{kind:'dynamics',marks:[{symbol:'f'},{text:'sempre'}]}},{type:'delete-annotation',annotationId:'l1'}]);
  const view=inspectScoreDocument(editor.snapshot()),dynamics=view.annotations.find(value=>value.id==='dyn')!;
  assert.equal(dynamics.kind,'dynamics');if(dynamics.kind==='dynamics'){assert.deepEqual(dynamics.owner,{kind:'note',noteId:'n'});assert.deepEqual(dynamics.marks,[{symbol:'f'},{text:'sempre'}]);}
  assert.equal(child(parseMusicXml(editor.snapshot().xml).getElementById('dyn')!,'other-dynamics')!.getAttribute('font-style'),'italic');
  assert.equal(view.annotations.find(value=>value.id==='ext')!.kind,'lyric');
});

test('harmony group patches preserve adjacent root and numeral groups, formatting, frame and comments', async () => {
  const initial=score('<harmony id="h"><root><root-step text="Do">C</root-step></root><kind text="M">major</kind><inversion>1</inversion><degree><degree-value>9</degree-value><degree-alter>0</degree-alter><degree-type>add</degree-type></degree><!--group--><numeral><numeral-root>5</numeral-root></numeral><kind>dominant</kind><root><root-step>G</root-step></root><kind>minor</kind><frame><frame-strings>6</frame-strings><frame-frets>4</frame-frets></frame></harmony>'+note('n')),editor=await createScoreEditor(initial);
  await apply(editor,[{type:'update-annotation',annotationId:'h',change:{kind:'harmony',chordIndex:0,root:{step:'D',alter:1},kindValue:'minor',bass:{step:'A',alter:0},degrees:[{value:7,alter:-1,type:'add'}]}}]);
  const harmony=inspectScoreDocument(editor.snapshot()).annotations.find(value=>value.id==='h')!;assert.equal(harmony.kind,'harmony');if(harmony.kind==='harmony'){assert.equal(harmony.chords.length,3);assert.equal(harmony.chords[1]!.numeral,'5');assert.deepEqual(harmony.chords[2]!.root,{step:'G',alter:0});assert.equal(harmony.chords[0]!.text,null);}
  const xml=parseMusicXml(editor.snapshot().xml),h=xml.getElementById('h')!;assert.equal(child(child(h,'root')!,'root-step')!.getAttribute('text'),'D');assert.ok(child(h,'frame'));assert.ok(editor.snapshot().xml.includes('<!--group-->'));
  const before=editor.snapshot();await assert.rejects(async ()=>await apply(editor,[{type:'update-annotation',annotationId:'h',change:{kind:'harmony',chordIndex:1,kindValue:'minor'}}]),/root-based/);assert.deepEqual(editor.snapshot(),before);
});

test('complex tempo relationships preserve original data and reject simple numeric patches atomically', async () => {
  const editor=await createScoreEditor(score('<direction><direction-type><metronome id="metric" parentheses="yes"><beat-unit>quarter</beat-unit><beat-unit>eighth</beat-unit></metronome></direction-type></direction>'+note('n')));
  const value=inspectScoreDocument(editor.snapshot()).annotations[0]!;assert.equal(value.kind,'tempo');if(value.kind==='tempo')assert.equal(value.value,null);
  const before=editor.snapshot();await assert.rejects(async ()=>await apply(editor,[{type:'set-pitch',noteId:'n',pitch:{step:'D',octave:4}},{type:'update-annotation',annotationId:'metric',change:{kind:'tempo',perMinute:'120'}}]),/metric-modulation/);assert.deepEqual(editor.snapshot(),before);
});

test('unresolved spans can be explicitly paired or deleted while resolved spans require complete deletion', async () => {
  const n=(id:string,type:string)=>note(id,`<notations><slur id="${id}s" type="${type}" number="1"/></notations>`);
  const editor=await createScoreEditor(score(n('a','start')+n('b','start')+n('c','stop')+n('d','stop')));
  assert.equal(inspectScoreDocument(editor.snapshot()).annotations.filter(value=>value.kind==='endpoint').length,4);
  await apply(editor,[{type:'resolve-annotation-span',kind:'slur',startEndpointId:'as',endEndpointId:'ds',continueEndpointIds:[]}]);
  const resolved=inspectScoreDocument(editor.snapshot()).annotations.find(value=>value.id==='as')!;assert.equal(resolved.kind,'slur');
  await assert.rejects(async ()=>await apply(editor,[{type:'delete-annotation-endpoint',endpointId:'as'}]),/resolved span/);
  // The remaining pair becomes unambiguous after the explicit outer pair gets its own number.
  await apply(editor,[{type:'delete-annotation',annotationId:'as'}]);
  const orphan=await createScoreEditor(score(n('o','continue')));await apply(orphan,[{type:'delete-annotation-endpoint',endpointId:'os'}]);assert.equal(inspectScoreDocument(orphan.snapshot()).annotations.length,0);
});

test('continue endpoints survive span edits and out-of-interval movement rolls back', async () => {
  const n=(id:string,type:string)=>note(id,`<notations><slur id="${id}s" type="${type}" number="1" line-type="dashed"/></notations>`);
  const editor=await createScoreEditor(score(n('a','start')+n('b','continue')+n('c','stop')+note('d')));
  const before=editor.snapshot();await assert.rejects(async ()=>await apply(editor,[{type:'update-annotation',annotationId:'as',change:{kind:'slur',startNoteId:'d'}}]),/interval/);assert.deepEqual(editor.snapshot(),before);
  await apply(editor,[{type:'update-annotation',annotationId:'as',change:{kind:'slur',endNoteId:'d'}}]);
  const span=inspectScoreDocument(editor.snapshot()).annotations.find(value=>value.id==='as')!;assert.equal(span.kind,'slur');if(span.kind==='slur'){assert.deepEqual(span.continueEndpointIds,['bs']);assert.deepEqual(span.end,{noteId:'d'});}
  assert.equal(parseMusicXml(editor.snapshot().xml).getElementById('cs')!.getAttribute('line-type'),'dashed');
});

test('sixteen overlapping XML spans exhaust numbering and rollback an entire new batch', async () => {
  const starts=Array.from({length:16},(_,i)=>`<slur id="s${i}" number="${i+1}" type="start"/>`).join(''),stops=Array.from({length:16},(_,i)=>`<slur id="e${i}" number="${i+1}" type="stop"/>`).join('');
  const editor=await createScoreEditor(score(note('a',`<notations>${starts}</notations>`)+note('b',`<notations>${stops}</notations>`))),before=editor.snapshot();
  await assert.rejects(async ()=>await apply(editor,[{type:'set-pitch',noteId:'a',pitch:{step:'D',octave:4}},{type:'insert-annotation',annotation:{kind:'slur',startNoteId:'a',endNoteId:'b',placement:null}}]),/All span numbers/);assert.deepEqual(editor.snapshot(),before);
});

test('moving an imported wedge endpoint preserves its compound direction sound and words', async () => {
  const initial=score('<direction id="shared"><direction-type><words id="keep">cresc.</words></direction-type><direction-type><wedge id="ws" type="crescendo" number="1" spread="2"/></direction-type><sound tempo="90"/></direction>'+note('a')+note('b')+'<direction><direction-type><wedge id="we" type="stop" number="1"/></direction-type></direction>'+note('c')),editor=await createScoreEditor(initial);
  await apply(editor,[{type:'update-annotation',annotationId:'ws',change:{kind:'wedge',start:position('1')}}]);
  const view=inspectScoreDocument(editor.snapshot());assert.equal(view.directions.find(value=>value.id==='shared')!.sound!.at,'0');assert.equal(view.annotations.find(value=>value.id==='keep')!.at,'0');
  const span=view.annotations.find(value=>value.id==='ws')!;assert.equal(span.kind,'wedge');assert.equal(span.at,'1');assert.equal(parseMusicXml(editor.snapshot().xml).getElementById('ws')!.getAttribute('spread'),'2');
});

test('deleting actual chord-member slur endpoints removes their span and preserves other notation', async () => {
  const chord='<note id="ch"><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><notations><slur id="start" type="start"/></notations></note>';
  const initial=score(note('lead')+chord+note('end','<notations><slur id="stop" type="stop"/><articulations><tenuto/></articulations></notations>')),editor=await createScoreEditor(initial);
  await apply(editor,[{type:'delete-note',noteId:'ch'}]);const view=inspectScoreDocument(editor.snapshot());assert.equal(view.annotations.filter(value=>value.kind==='slur'||value.kind==='endpoint').length,0);assert.deepEqual(view.notes.find(value=>value.id==='end')!.articulations,['tenuto']);
  const orphan=await createScoreEditor(score(note('lead')+chord+note('end'))),before=orphan.snapshot();await assert.rejects(async ()=>await apply(orphan,[{type:'delete-note',noteId:'ch'}]),/Resolve the slur/);assert.deepEqual(orphan.snapshot(),before);
});

test('canonical admission upgrades MusicXML declaration and retains processing instructions and internal subset', () => {
  const initial=score(note('n'));
  const source='<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd" [<!ENTITY unused "keep">]><?layout keep?>'+initial.xml.replace(/^<\?xml[^>]+>/u,'').replace('version="4.0"','version="3.0"');
  const imported=importScoreDocument(source),xml=parseMusicXml(imported.xml);
  assert.equal(xml.documentElement!.getAttribute('version'),'4.0');assert.equal(xml.doctype!.publicId,'"-//Recordare//DTD MusicXML 4.0 Partwise//EN"');assert.equal(xml.doctype!.internalSubset,'<!ENTITY unused "keep">');
  assert.ok(imported.xml.includes('<?layout keep?>'));assert.equal(importScoreDocument(imported.xml).xml,imported.xml);
});

test('rational direction movement preserves inherited following divisions and rejects sounding staff changes', async () => {
  const initial=score('<attributes><staves>2</staves></attributes><direction id="d"><direction-type><words id="w">move</words></direction-type><staff>1<v:label xmlns:v="urn:engraving">upper</v:label></staff><sound dynamics="70"/><listening><sync type="tempo"/><offset>0.5</offset></listening></direction>'+note('a'));
  const xml=initial.xml.replace('</measure></part>','</measure><measure number="2">'+note('b')+'</measure></part>');const editor=await createScoreEditor(importScoreDocument(xml));
  const before=inspectScoreDocument(editor.snapshot()),direction=before.directions[0]!;
  await apply(editor,[{type:'update-direction',directionId:'d',position:{...position('1/3'),staff:1}}]);
  const after=inspectScoreDocument(editor.snapshot());assert.deepEqual(after.notes,before.notes);assert.deepEqual(after.directions[0]!.sound,direction.sound);assert.deepEqual(after.directions[0]!.listening,direction.listening);
  const snapshot=editor.snapshot();for(const pos of [{...position('0'),staff:2},{...position('0'),staff:1,measureIndex:1}])await assert.rejects(async ()=>await apply(editor,[{type:'update-direction',directionId:'d',position:pos}]));assert.deepEqual(editor.snapshot(),snapshot);
});

test('split migrates the same slur stop to the final segment and shortening an annotated ending rolls back', async () => {
  const initial=score(note('a','<notations><slur id="s" type="start"/></notations>')+note('b','<notations><slur id="e" type="stop"/></notations>').replace('<duration>1</duration>','<duration>2</duration>').replace('<type>quarter</type>','<type>half</type>'));
  const editor=await createScoreEditor(initial),result=await apply(editor,[{type:'split-event',noteId:'b',offset:'1'}]);
  const span=inspectScoreDocument(result.document).annotations.find(value=>value.id==='s')!;assert.equal(span.kind,'slur');if(span.kind==='slur'){assert.equal(span.endEndpointId,'e');assert.notDeepEqual(span.end,{noteId:'b'});}
  if(span.kind==='slur' && 'noteId' in span.end)await apply(editor,[{type:'set-lyric',noteId:span.end.noteId,verse:'1',text:'retain'}]);
  const snapshot=editor.snapshot();await assert.rejects(async ()=>await apply(editor,[{type:'set-duration',noteIds:['b'],duration:{value:'quarter',dots:0}}]),/annotations/);assert.deepEqual(editor.snapshot(),snapshot);
});

test('text leaf edits retain foreign payload, comments and processing instructions without exposing them as editable text',async ()=>{
  const initial=score('<direction id="d"><direction-type><words id="w" xmlns:x="urn:annotation" font-family="serif">dolce<x:payload>metadata</x:payload><!--keep--><?layout keep?></words></direction-type></direction>'+note('n')),editor=await createScoreEditor(initial);
  const before=inspectScoreDocument(initial).annotations.find(value=>value.id==='w')!;assert.equal(before.kind,'words');if(before.kind==='words')assert.equal(before.text,'dolce');
  await apply(editor,[{type:'update-annotation',annotationId:'w',change:{kind:'words',text:'cantabile'}}]);
  const xml=parseMusicXml(editor.snapshot().xml),word=xml.getElementById('w')!;assert.equal(word.getElementsByTagNameNS('urn:annotation','payload')[0]!.textContent,'metadata');assert.equal(word.getAttribute('font-family'),'serif');
  const after=inspectScoreDocument(editor.snapshot()).annotations.find(value=>value.id==='w')!;if(after.kind==='words')assert.equal(after.text,'cantabile');assert.ok(editor.snapshot().xml.includes('<!--keep--><?layout keep?>'));
});

test('explicit endpoint resolution preserves endpoints already owned by another complete span',async ()=>{
  const n=(id:string,type:string)=>note(id,`<notations><slur id="${id}s" type="${type}"/></notations>`),initial=score(n('a','start')+n('b','stop')+n('c','start')+n('d','stop')),editor=await createScoreEditor(initial);
  await assert.rejects(async ()=>await apply(editor,[{type:'resolve-annotation-span',kind:'slur',startEndpointId:'as',endEndpointId:'ds',continueEndpointIds:[]}]),/matching start/);
  assert.deepEqual(editor.snapshot(),initial);
});

test('custom external doctypes keep their identity while canonical content uses MusicXML 4.0',()=>{
  const initial=score(note('n')),source='<!DOCTYPE score-partwise SYSTEM "custom-MusicXML.dtd">'+initial.xml.replace(/^<\?xml[^>]+>/u,'');
  const xml=parseMusicXml(importScoreDocument(source).xml);assert.equal(xml.doctype!.systemId,'"custom-MusicXML.dtd"');assert.equal(xml.documentElement!.getAttribute('version'),'4.0');
});

for (const compound of [false,true]) test(`combined wedge position and placement patches retain final endpoints in ${compound?'compound':'independent'} directions`,async ()=>{
  const initial=compound?score('<direction id="start-dir" placement="above"><direction-type><words id="start-words">begin</words></direction-type><direction-type><wedge id="start-wedge" type="crescendo"/></direction-type><sound tempo="90"/><listening><sync type="tempo"/></listening></direction>'+note('a')+note('b')+note('c')+'<direction id="end-dir" placement="above"><direction-type><words id="end-words">end</words></direction-type><direction-type><wedge id="end-wedge" type="stop"/></direction-type><sound dynamics="70"/><listening><sync type="event"/></listening></direction>'+note('d')):score(note('a')+note('b')+note('c')+note('d'));
  const editor=await createScoreEditor(initial);
  const id=compound?'start-wedge':(await apply(editor,[{type:'insert-annotation',annotation:{kind:'wedge',start:position('0'),end:position('3'),shape:'crescendo',placement:'above',niente:false}}])).annotationSelection!;
  const before=inspectScoreDocument(editor.snapshot()),spanBefore=before.annotations.find(value=>value.id===id)!;
  assert.equal(spanBefore.kind,'wedge');if(spanBefore.kind!=='wedge')return;
  const result=await apply(editor,[{type:'update-annotation',annotationId:id,change:{kind:'wedge',start:position('1'),end:position('2'),placement:'below'}}]);
  const after=inspectScoreDocument(result.document),span=after.annotations.find(value=>value.id===id)!;
  assert.equal(span.kind,'wedge');if(span.kind!=='wedge')return;
  assert.deepEqual(span.start,position('1'));assert.deepEqual(span.end,position('2'));assert.equal(span.placement,'below');
  assert.equal(span.startEndpointId,spanBefore.startEndpointId);assert.equal(span.endEndpointId,spanBefore.endEndpointId);
  assert.ok(span.endpoints.every(endpoint=>after.directions.find(direction=>direction.id===endpoint.directionId)!.placement==='below'));
  if(compound)for(const directionId of ['start-dir','end-dir']){
    const previous=before.directions.find(value=>value.id===directionId)!,retained=after.directions.find(value=>value.id===directionId)!;
    assert.deepEqual(retained.position,previous.position);assert.deepEqual(retained.sound,previous.sound);assert.deepEqual(retained.listening,previous.listening);assert.equal(retained.placement,'above');
    assert.deepEqual(after.annotations.find(value=>value.id===directionId.replace('dir','words')),before.annotations.find(value=>value.id===directionId.replace('dir','words')));
  }
});

test('harmony numeric fields serialize decimal text and retain accepted small and large values',async ()=>{
  const editor=await createScoreEditor(score(note('n')));
  const id=(await apply(editor,[{type:'insert-annotation',annotation:{kind:'harmony',position:{partId:'P1',measureIndex:0,offset:'0',staff:null},placement:'above',root:{step:'C',alter:1e-7},bass:{step:'G',alter:-1e-7},kindValue:'major',degrees:[{value:1e21,alter:1e-22,type:'add'}]}}])).annotationSelection!;
  const xml=parseMusicXml(editor.snapshot().xml),harmony=xml.getElementById(id)!;
  assert.equal(child(child(harmony,'root')!,'root-alter')!.textContent,'0.0000001');
  assert.equal(child(child(harmony,'bass')!,'bass-alter')!.textContent,'-0.0000001');
  assert.equal(child(child(harmony,'degree')!,'degree-alter')!.textContent,'0.0000000000000000000001');
  assert.equal(child(child(harmony,'degree')!,'degree-value')!.textContent,'1000000000000000000000');
  await apply(editor,[{type:'update-annotation',annotationId:id,change:{kind:'harmony',chordIndex:0,root:{step:'D',alter:1e-22},bass:{step:'A',alter:-1e21},degrees:[{value:9,alter:-1e-7,type:'alter'}]}}]);
  const view=inspectScoreDocument(editor.snapshot()).annotations.find(value=>value.id===id)!;assert.equal(view.kind,'harmony');if(view.kind==='harmony'){
    assert.deepEqual(view.chords[0]!.root,{step:'D',alter:1e-22});assert.deepEqual(view.chords[0]!.bass,{step:'A',alter:-1e21});assert.deepEqual(view.chords[0]!.degrees,[{value:9,alter:-1e-7,type:'alter'}]);
  }
});

test('editing a CDATA text leaf accepts legal closing-delimiter text while retaining its other payload',async ()=>{
  const initial=score('<direction><direction-type><words id="w" font-style="italic" xmlns:x="urn:annotation"><![CDATA[old]]><!--keep--><?layout keep?><x:payload>metadata</x:payload></words></direction-type></direction>'+note('n')),editor=await createScoreEditor(initial);
  const result=await apply(editor,[{type:'update-annotation',annotationId:'w',change:{kind:'words',text:'a]]>b'}}]);
  const word=parseMusicXml(result.document.xml).getElementById('w')!,value=inspectScoreDocument(result.document).annotations.find(item=>item.id==='w')!;
  assert.equal(value.kind,'words');if(value.kind==='words')assert.equal(value.text,'a]]>b');
  assert.equal(word.getAttribute('font-style'),'italic');assert.equal(word.getElementsByTagNameNS('urn:annotation','payload')[0]!.textContent,'metadata');
  assert.deepEqual(Array.from({length:word.childNodes.length},(_,index)=>word.childNodes.item(index)!).filter(node=>[7,8].includes(node.nodeType)).map(node=>[node.nodeType,node.nodeName,node.nodeValue]),[[8,'#comment','keep'],[7,'layout','keep']]);
  const before=editor.snapshot();await assert.rejects(async ()=>await apply(editor,[{type:'update-annotation',annotationId:'w',change:{kind:'words',text:'bad\u0001'}}]));assert.deepEqual(editor.snapshot(),before);
});
