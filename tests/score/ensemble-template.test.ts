import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { captureScoreEnsemble, createScoreFromEnsemble } from '../../src/score/ensemble-template.js';
import type { InstrumentDefinitions } from '../../src/score/instrument-definition.js';
import { projectPitchXml } from '../../src/score/layout-pitch.js';
import { FULL_SCORE_LAYOUT_ID } from '../../src/score/layouts.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { groups } from '../../src/score/part-groups.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, scoreLayoutView, scoreOwnerStructure, scoreOwnerView } from '../../src/score/project.js';
import { parseMusicXml, child, childElements, childText, isDeclarationElement, scoreProjectFields, SCORE_PROJECT_FIELD, SCORE_PERFORMANCE_FIELD } from '../../src/score/xml.js';
import { resolveScorePageGeometry } from '../../src/ui/client/notation/layout-rendering.js';

const meter = {beats:3,beatType:4};
const opening = {title:'Private work',measures:2,meter};
const position = (partId:string) => ({partId,measureIndex:0,offset:'0',staff:1,voice:'1'});
const duration = {value:'quarter' as const,dots:0};
const openRoot = (xml:string) => parseMusicXml(xml,true).documentElement!;

test('materializes independent readable engraving, initial setup and playback from a mixed ensemble', async () => {
  const tab = {instrumentId:'score-instrument_tab',instrumentRevision:1};
  const kit = {instrumentId:'score-instrument_kit',instrumentRevision:1};
  const definitions: InstrumentDefinitions = new Map([
    [tab.instrumentId,{revision:1,definition:{kind:'tab',name:'Drop D',capo:2,tuning:[
      {step:'E',octave:4},{step:'B',octave:3},{step:'G',octave:3},{step:'D',octave:3},{step:'A',octave:2},{step:'D',octave:2},
    ]}}],
    [kit.instrumentId,{revision:1,definition:{kind:'percussion',name:'Kit',drums:[{name:'Bell',key:23,displayStep:'F',displayOctave:5,notehead:'diamond'}]}}],
  ]);
  const initial = createScoreDocument({...opening,definitions,parts:[
    {id:'clarinet',presetId:'clarinet-bb',name:'Lead'},
    {id:'keys',presetId:'piano',name:'Lead'},
    {id:'tab',...tab},{id:'kit',...kit},
  ]});
  const imported = importScoreDocument(initial.xml
    .replace('<part-list>','<identification><creator type="composer">Private author</creator><rights>Private rights</rights></identification><defaults><scaling><millimeters>7</millimeters><tenths>40</tenths></scaling><page-layout><page-height>1700</page-height><page-width>1113</page-width></page-layout></defaults><credit><credit-words>Private credit</credit-words></credit><part-list><part-group type="start" number="old-group"><group-name>Ensemble</group-name><group-symbol>bracket</group-symbol></part-group>')
    .replace('</part-list>','<part-group type="stop" number="old-group"/></part-list>')
    .replace('<sign>G</sign><line>2</line>','<sign>G</sign><line>3</line>')
    .replace('<part-name>Lead</part-name>','<part-name>Lead</part-name><part-name-display><display-text font-style="italic">Solo lead</display-text></part-name-display>')
    .replace('<measure number="1">','<measure number="1"><print new-page="yes" page-number="xii"><system-layout><system-distance>57</system-distance></system-layout></print><direction><direction-type><words id="old-word">Private cue</words></direction-type><sound tempo="117"/></direction>'));
  const editor = await createScoreEditor(imported);
  await editor.apply([{type:'insert-event',placement:'overwrite',position:position('clarinet'),duration,
    content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],0);
  const original = editor.snapshot();
  original.layouts = [{id:'tab-layout',name:'TAB only',partIds:['tab'],
    page:{paper:'a3',orientation:'landscape',margins:{top:10,right:12,bottom:13,left:14},staffSize:7,systemDistance:14},
    breaks:[{target:{kind:'native',partId:'tab',at:'4'},kind:'page'}],multiMeasureRests:{splitBefore:[{target:{kind:'native',partId:'tab',at:'4'}}]}},
    {id:FULL_SCORE_LAYOUT_ID,name:'Full score',hiddenWords:[{annotationId:'old-word'}]}];

  const template = captureScoreEnsemble(original);
  assert.deepEqual(template.meter,meter);
  const draft = createScoreFromEnsemble(template,{title:'Variation',measures:3});
  const other = createScoreFromEnsemble(template,{title:'Study',measures:1,meter:{beats:6,beatType:8}});
  const summary = inspectScoreDocument(draft);
  assert.equal(summary.title,'Variation');
  assert.equal(draft.version, 2); assert.equal(draft.revision,0);
  assert.deepEqual(summary.parts.map(p=>[p.name,p.abbreviation,p.measures.length]),[
    ['Lead','Cl.',3],['Lead','Pno.',3],['Drop D',null,3],['Kit',null,3],
  ]);
  assert.equal(summary.notes.length,15);
  assert.ok(summary.notes.every(n=>n.kind==='rest' && n.duration==='3'));
  assert.ok(inspectScoreDocument(other).notes.every(n=>n.kind==='rest' && n.duration==='3'));
  const ids = summary.parts.map(p=>p.id);
  assert.ok(inspectScoreDocument(original).parts.every(p=>!ids.includes(p.id)));
  assert.ok(inspectScoreDocument(other).parts.every(p=>!ids.includes(p.id)));
  assert.deepEqual(summary.parts[3]!.percussion!.map(p=>[p.key,p.defaultAppearance]),[[23,{displayStep:'F',displayOctave:5,notehead:'diamond'}]]);
  assert.notEqual(summary.parts[3]!.percussion![0]!.id,inspectScoreDocument(original).parts[3]!.percussion![0]!.id);
  assert.notEqual(summary.parts[3]!.percussion![0]!.id,inspectScoreDocument(other).parts[3]!.percussion![0]!.id);
  const root = openRoot(draft.xml);
  assert.deepEqual(groups(child(root,'part-list')!).map(g=>g.members),[ids]);
  assert.equal(childText(childElements(child(root,'part-list')!,'score-part')[0]!,'part-name'),'Lead');
  assert.equal(root.getElementsByTagName('display-text')[0]?.textContent,'Solo lead');
  assert.equal(root.getElementsByTagName('clef')[0] && childText(root.getElementsByTagName('clef')[0]!, 'line'),'3');
  assert.equal(root.getElementsByTagName('capo')[0]?.textContent,'2');
  assert.equal(child(root,'identification'),undefined); assert.equal(child(root,'credit'),undefined);
  assert.equal(root.getElementsByTagName('direction').length,0);
  assert.ok([...childElements(root,'part')].every(part=>childElements(part,'measure').every(m=>childElements(m,'print').every(p=>!p.hasAttribute('new-page')&&!p.hasAttribute('page-number')))));
  const geometry = resolveScorePageGeometry(scoreLayoutView(draft).xml);
  assert.ok(Math.abs(geometry.width-194.775)<1e-9);
  assert.ok(Math.abs(geometry.systemDistance-9.975)<1e-9);
  const named = draft.layouts!.find(layout=>layout.name==='TAB only')!;
  assert.notEqual(named.id,'tab-layout');
  assert.deepEqual(named.partIds,[ids[2]]);
  assert.equal(named.page?.paper,'a3'); assert.equal(named.breaks,undefined);
  assert.deepEqual(named.multiMeasureRests,{splitBefore:[]});
  assert.equal(draft.layouts?.find(layout=>layout.id===FULL_SCORE_LAYOUT_ID)?.hiddenWords,undefined);
  assert.deepEqual(inspectScoreDocument(scoreLayoutView(draft,named.id)).parts.map(p=>p.id),[ids[2]]);
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(draft))).layouts,draft.layouts);

  const fresh = await createScoreEditor(draft);
  const drum = summary.parts[3]!.percussion![0]!;
  await fresh.apply([
    {type:'insert-event',placement:'overwrite',position:position(ids[0]!),duration,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}},
    {type:'insert-event',placement:'overwrite',position:position(ids[2]!),duration,content:{kind:'chord',notes:[{kind:'tab',string:6,fret:0}]}},
    {type:'insert-event',placement:'overwrite',position:position(ids[3]!),duration,content:{kind:'chord',notes:[{kind:'unpitched',instrumentId:drum.id,...drum.defaultAppearance!}]}},
  ],0);
  const events = parseMidi(await exportScoreMidi(fresh.snapshot())).tracks.flat();
  assert.deepEqual(events.flatMap(e=>e.type==='noteOn' ? [e.noteNumber] : []).sort((a,b)=>a-b),[23,40,58]);
});

test('uses native openings for delayed or cropped lanes and remaps layouts across repeated placements', async () => {
  const keys = createScoreDocument({...opening,parts:[{id:'P1',presetId:'piano',name:'Keys'}]});
  const clarinet = createScoreDocument({...opening,parts:[{id:'P1',presetId:'clarinet-bb',name:'Solo'}]});
  const concert = importScoreDocument(projectPitchXml(clarinet.xml,'concert').replace('<rest measure="yes"/>','<pitch><step>B</step><octave>9</octave></pitch>'));
  assert.throws(()=>projectPitchXml(concert.xml,'written'),/outside MusicXML octaves/);
  const project = appendScoreSource(keys,concert,{placement:{at:8,shift:0},playback:{addition:{sourceStart:'1',sourceEnd:'3'}}});
  const firstSolo = project.occurrences[1]!;
  firstSolo.laneId = 'same_late_lane';
  project.occurrences.push({...firstSolo,id:'reprise',at:'16'});
  project.occurrences.push({...firstSolo,id:'another_lane',laneId:'separate_late_lane',at:'24'});
  const parts = scoreOwnerStructure(project).parts;
  assert.deepEqual(parts.map(p=>p.name),['Keys','Solo','Solo']);
  project.layouts = [{id:'solo',name:'Last solo',partIds:[parts[2]!.id]}];
  const made = createScoreFromEnsemble(captureScoreEnsemble(project),{title:'New piece',measures:2});
  const index = inspectScoreDocument(made);
  assert.deepEqual(index.parts.map(p=>p.name),['Keys','Solo','Solo']);
  assert.equal(made.version, 2);
  assert.notEqual(index.parts[1]!.id,index.parts[2]!.id);
  assert.ok(index.notes.every(n=>n.kind==='rest'));
  const root = openRoot(made.xml);
  assert.equal(root.getElementsByTagName('chromatic')[0]?.textContent,'-2');
  assert.deepEqual(Array.from(root.getElementsByTagName('fifths'),key=>key.textContent),['0','2','2']);
  assert.deepEqual(made.layouts![0]!.partIds,[index.parts[2]!.id]);
  const exported = openRoot(exportScoreOwnerXml(made));
  assert.equal(scoreProjectFields(exported,[SCORE_PROJECT_FIELD,SCORE_PERFORMANCE_FIELD]).length,0);
});

test('unsupported opening meters need an explicit choice and never flatten silently', () => {
  const existing = createScoreDocument({...opening,parts:[{id:'P1',presetId:'piano'}]});
  for (const xml of [
    existing.xml.replace('<beats>3</beats>','<beats>2+3</beats>'),
    existing.xml.replace('</time>','</time><time number="2"><beats>2</beats><beat-type>4</beat-type></time>'),
    existing.xml.replace('<beats>3</beats><beat-type>4</beat-type>','<senza-misura/>'),
  ]) {
    const template = captureScoreEnsemble(importScoreDocument(xml));
    assert.equal(template.meter,null);
    assert.throws(()=>createScoreFromEnsemble(template,{title:'Missing meter',measures:1}),/Choose a time signature/);
    const made = createScoreFromEnsemble(template,{title:'Explicit meter',measures:2,meter:{beats:5,beatType:8}});
    assert.ok(inspectScoreDocument(made).notes.every(n=>n.duration==='5/2'));
  }
});

const body = (id:string, setup = '') =>
  `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions>${setup}<time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><rest measure="yes"/><duration>4</duration></note></measure></part>`;
const entry = (id:string) => `<score-part id="${id}"><part-name>${id}</part-name></score-part>`;
const source = (list:string, parts:string, pitch:'concert'|'written' = 'written') =>
  importScoreDocument(`<score-partwise>${pitch === 'concert' ? '<defaults><concert-score/></defaults>' : ''}<part-list>${list}</part-list>${parts}</score-partwise>`);
const makeTemplateScore = (original: Parameters<typeof captureScoreEnsemble>[0]) =>
  createScoreFromEnsemble(captureScoreEnsemble(original),{title:'Blank',measures:1});
const combine = (a: Parameters<typeof appendScoreSource>[0], b: Parameters<typeof appendScoreSource>[1]) =>
  appendScoreSource(a,b,{placement:{at:0,shift:0}});

test('concert alternate clefs receive independent addresses in both leaf instances and written project lanes',() => {
  const clef = '<for-part><part-clef><sign>F</sign><line>4</line></part-clef><part-transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></part-transpose></for-part>';
  const original = source(entry('Solo'),body('Solo',clef),'concert');
  const first = makeTemplateScore(original), second = makeTemplateScore(original);
  const addresses = (xml:string) => Array.from(openRoot(xml).getElementsByTagName('*')).filter(isDeclarationElement).map(el=>el.getAttribute('id'));
  assert.equal(openRoot(first.xml).getElementsByTagName('part-clef').length,1);
  assert.ok(addresses(first.xml).every(id=>!addresses(second.xml).includes(id)&&!addresses(original.xml).includes(id)));
  const project = makeTemplateScore(combine(original,original));
  const root = openRoot(project.xml), ids = addresses(project.xml);
  assert.equal(scoreOwnerView(project).pitchView,'written');
  assert.deepEqual(Array.from(root.getElementsByTagName('clef'),el=>childText(el,'sign')),['F','F']);
  assert.equal(ids.length,4);
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size,ids.length);
});

test('projects the blank ensemble in concert when a written key signature would lose its mode',() => {
  const quarterKey = '<key><fifths>0</fifths><mode>major</mode></key><for-part><part-transpose><diatonic>0</diatonic><chromatic>-0.5</chromatic></part-transpose></for-part>';
  const ordinary = source(entry('Violin'),body('Violin'));
  const concert = source(entry('Quartertone'),body('Quartertone',quarterKey),'concert');
  const made = makeTemplateScore(combine(ordinary,concert));
  const root = openRoot(made.xml);
  assert.equal(scoreOwnerView(made).pitchView,'concert');
  assert.deepEqual(inspectScoreDocument(made).parts.map(p=>p.name),['Violin','Quartertone']);
  assert.equal(root.getElementsByTagName('mode')[0]?.textContent,'major');
  assert.equal(root.getElementsByTagName('chromatic')[0]?.textContent,'-0.5');
  assert.equal(root.getElementsByTagName('transpose').length,0);
});

test('template part and declaration order follow the canonical bodies and retain group membership',() => {
  const list = '<part-group type="start" number="2"><group-symbol>bracket</group-symbol></part-group>'+entry('Harp')+entry('Bass')+'<part-group type="stop" number="2"/>';
  const original = source(list,body('Bass')+body('Harp'));
  for (const owner of [original,combine(original,original)]) {
    const expected = scoreOwnerStructure(owner).parts.map(p=>p.name);
    const made = makeTemplateScore(owner), whose = inspectScoreDocument(made).parts;
    assert.deepEqual(whose.map(p=>p.name),expected);
    const partList = child(openRoot(made.xml),'part-list')!;
    assert.deepEqual(childElements(partList,'score-part').map(p=>p.getAttribute('id')),whose.map(p=>p.id));
    assert.deepEqual(groups(partList).map(g=>g.members),owner.version === 3
      ? [whose.slice(0,2).map(p=>p.id),whose.slice(2).map(p=>p.id)] : [whose.map(p=>p.id)]);
  }
});

test('a native nontraditional key keeps its SMuFL glyph and authored octave through portable export',() => {
  const key = '<key><key-step>C</key-step><key-alter>0.5</key-alter><key-accidental smufl="accidentalSori">other</key-accidental><key-octave number="1">5</key-octave></key>';
  const made = makeTemplateScore(source(entry('Solo'),body('Solo',key)));
  const copy = importPortableScore(importScoreDocument(exportScoreOwnerXml(made)));
  assert.ok(copy.version!==3);
  const root = openRoot(copy.xml), signature = root.getElementsByTagName('key')[0]!;
  assert.equal(child(signature,'key-accidental')?.getAttribute('smufl'),'accidentalSori');
  assert.equal(childText(signature,'key-alter'),'0.5');
  assert.equal(childText(signature,'key-octave'),'5');
  assert.equal(child(signature,'key-octave')?.getAttribute('number'),'1');
});

const localOpening = {
  type: 'set-time-signature' as const, scope: 'staff' as const, staff: 1, partId: 'P1',
  measureIndex: 0, offset: '0', groups: [{ beats: 5, beatType: 8 }],
};

test('blank ensemble scores inherit the opening clock through local meter edits', async () => {
  const piano = createScoreDocument({ ...opening, parts: [{ id: 'P1', presetId: 'piano' }] });
  const solo = createScoreDocument({ ...opening, parts: [{ id: 'P1', presetId: 'treble-staff' }] });
  const pianoEditor = await createScoreEditor(piano);
  const { document: pianoScore } = await pianoEditor.apply([{ ...localOpening, staff: 2 }], 0);
  const editor = await createScoreEditor(importScoreDocument(solo.xml.replace('<time', '<time number="1"')));
  const changed = await editor.apply([localOpening], 0);
  const deleted = await editor.apply([{ type: 'delete-declaration', declarationId: changed.declarationSelection! }], 1);
  for (const source of [pianoScore, changed.document, deleted.document, appendScoreSource(pianoScore, changed.document)]) {
    const fresh = createScoreFromEnsemble(captureScoreEnsemble(source), { title: 'Trio', measures: 1 });
    for (const part of inspectScoreDocument(fresh).parts) assert.deepEqual(part.measures[0]!.meter, meter);
  }
});

test('a local signature leaves free time without a template default', async () => {
  const initial = createScoreDocument({ ...opening, parts: [{ id: 'P1', presetId: 'treble-staff' }] });
  const free = importScoreDocument(initial.xml.replace('<beats>3</beats><beat-type>4</beat-type>', '<senza-misura/>'));
  const editor = await createScoreEditor(free);
  const { document } = await editor.apply([localOpening], 0);
  assert.equal(captureScoreEnsemble(document).meter, null);
});
