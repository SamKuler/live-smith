import assert from 'node:assert/strict';
import { boundaryRange, rangeBoundaryScore } from './support/instrument-range.js';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { Validator } from '@cfworker/json-schema';
import { SCORE_PUBLIC_EDITS_SCHEMA } from '../../src/score/commands.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreFile } from '../../src/score/files.js';
import { validateInstrumentDefinition } from '../../src/score/instrument-definition.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, scoreOwnerView } from '../../src/score/project.js';
import { projectNotation } from '../../src/score/project-notation.js';
import type { WrittenPitch } from '../../src/score/types.js';
import { child, childElements, directText, parseMusicXml } from '../../src/score/xml.js';

const pitch = (step: WrittenPitch['step'], alter = 0): WrittenPitch => ({step, octave: 4, ...(alter ? {alter} : {})});
const range = {playable: {low: pitch('C', 0.5), high: pitch('G')}, comfortable: {low: pitch('D'), high: pitch('F')}};
const note = (id: string, step: string, alter = 0, cue = '') =>
  '<note id="' + id + '">' + cue + '<pitch><step>' + step + '</step><alter>' + alter + '</alter><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>';
const metadata = '<identification><creator>Author</creator><miscellaneous><miscellaneous-field name="live-smith-instrument-range-v2">future</miscellaneous-field>' +
  '<miscellaneous-field name="live-smith-instrument-range-v1">other format</miscellaneous-field></miscellaneous></identification>';
function part(content: string, identification = '') {
  return importScoreDocument('<score-partwise version="4.0"><part-list><score-part id="P">' + identification + '<part-name>Desk</part-name></score-part></part-list>' +
    '<part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>' + content + '</measure></part></score-partwise>');
}

test('sounding range includes both endpoints, retains fractional pitches, and leaves rests, cues and drums unclassified', async () => {
  const doc = part(note('below','C',0.49999999999999994) + note('low','C',0.5) + note('low-comfort','D') + note('high-comfort','F') +
    note('high','G') + note('above','A') + note('cue','B',0,'<cue/>') +
    '<note id="r"><rest/><duration>1</duration></note><note id="u"><unpitched><display-step>B</display-step><display-octave>8</display-octave></unpitched><duration>1</duration></note>', metadata);
  const editor = await createScoreEditor(doc);
  const view = () => inspectScoreDocument(editor.snapshot());
  assert.ok(view().notes.every(n => n.rangeStatus === undefined));
  const set = {type:'set-part-range', partId:'P', range} as const;
  assert.ok(new Validator(SCORE_PUBLIC_EDITS_SCHEMA).validate([set]).valid);
  await editor.apply([set],0);
  assert.deepEqual(view().notes.map(n => n.rangeStatus), ['outside-playable','outside-comfortable','within-range','within-range',
    'outside-comfortable','outside-playable',undefined,undefined,undefined]);
  const reordered = {comfortable:range.comfortable, playable:{high:range.playable.high,low:range.playable.low}};
  await editor.apply([{...set,range:reordered}],1);
  assert.equal(editor.snapshot().revision,1);
  for (const bad of [{playable:{low:pitch('G'),high:pitch('F')}}, {...range,comfortable:{low:pitch('F'),high:pitch('E')}},
    {...range,comfortable:{low:pitch('C'),high:pitch('E')}}, {...range,comfortable:{low:pitch('D'),high:pitch('A')}},
    {playable:{low:{step:'C' as const,octave:10},high:pitch('C')}}]) {
    assert.throws(() => validateInstrumentDefinition({kind:'pitched',name:'Desk',clefs:['treble'],range:bad}));
    await assert.rejects(editor.apply([{...set,range:bad}],1)); assert.equal(editor.snapshot().revision,1);
  }
  await editor.apply([{...set,range:null}],1);
  assert.equal(view().parts[0]!.range,undefined);
  assert.ok(view().notes.every(n => n.rangeStatus === undefined));
  const identification = parseMusicXml(editor.snapshot().xml).getElementsByTagName('identification')[0]!;
  assert.equal(child(identification,'creator')?.textContent,'Author');
  assert.deepEqual(childElements(child(identification,'miscellaneous')!,'miscellaneous-field').map(directText),['future','other format']);
  await editor.undo(2); assert.deepEqual(view().parts[0]!.range,range);
  await editor.redo(3); assert.equal(view().parts[0]!.range,undefined);
});

test('source, repeated and cropped notes keep native range classification at a rounded spelling boundary', async () => {
  const leaf = await createScoreEditor(rangeBoundaryScore());
  await leaf.apply([{type:'set-part-range',partId:'P',range:boundaryRange}],0);
  const project = projectFromLeaf(leaf.snapshot()), whole = project.occurrences[0]!;
  const crop = {...whole,id:'crop',at:'2',sourceStart:'1',sourceEnd:'2'};
  project.occurrences.push(crop);
  const notation = projectNotation(project);
  project.layouts = [{id:'cropped',name:'Tail',partIds:[notation.displayId(crop.id,'P')!]}];
  const editor = await createScoreOwnerEditor(project);
  const native = inspectScoreDocument(leaf.snapshot()).notes;
  for (const mode of ['concert','written'] as const) {
    const views = [editor.documentView(whole.sourceId,mode),editor.documentView(undefined,mode),
      editor.documentView(undefined,mode,'cropped')];
    for (const [i,view] of views.entries()) {
      const notes = inspectScoreDocument(view).notes.filter(n => n.pitch);
      const copies = i === 1 ? [...native,...native] : native;
      assert.deepEqual(notes.map(n => [n.midiPitch,n.rangeStatus]),copies.map(n => [n.midiPitch,n.rangeStatus]));
      assert.equal(notes[0]!.rangeStatus,'outside-playable');
      assert.equal(notes[1]!.rangeStatus,'within-range');
    }
    const nativeView = inspectScoreDocument(views[0]!).notes[0]!;
    assert.deepEqual(nativeView.pitch,mode === 'concert' ? {step:'B',alter:-1,octave:3} : {step:'C',alter:-1e-17,octave:4});
  }
});

test('natural endpoint spellings share history and alias claims while preserving imported field bytes', async () => {
  const explicit = {step:'C',octave:4,alter:0} as const, natural = pitch('C');
  const single = (p:WrittenPitch) => ({playable:{high:p,low:p},comfortable:{high:p,low:p}});
  const field = '<identification><miscellaneous><miscellaneous-field name="live-smith-instrument-range-v1">' +
    JSON.stringify(single(explicit),null,2) + '</miscellaneous-field></miscellaneous></identification>';
  const existing = part(note('n','C'),field), imported = await createScoreEditor(existing);
  await imported.apply([{type:'set-part-range',partId:'P',range:single(natural)}],0);
  assert.equal(imported.snapshot().xml,existing.xml); assert.equal(imported.canUndo,false);

  const project = projectFromLeaf(part(note('q','C'))), first = project.occurrences[0]!;
  project.occurrences.push({...first,id:'repeat',at:'4'});
  const notation = projectNotation(project), editor = await createScoreOwnerEditor(project);
  const ids = project.occurrences.map(o => notation.displayId(o.id,'P')!);
  const command = (i:number, p:WrittenPitch) => ({type:'set-part-range' as const,partId:ids[i]!,range:single(p)});
  await editor.apply([command(0,natural), command(1,explicit)],0);
  assert.equal(editor.snapshot().revision,1);
  await editor.apply([command(0,explicit)],1); assert.equal(editor.snapshot().revision,1);
  await assert.rejects(editor.apply([command(0,natural),command(1,{step:'B',octave:3,alter:1})],1),/same source/);
  await editor.undo(1); assert.equal(inspectScoreDocument(editor.documentView()).parts[0]!.range,undefined);
  assert.equal(editor.canUndo,false);
});

test('octave-transposing notation uses the same lower sounding pitch in both views', async () => {
  const doc = part('<attributes><transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>-1</octave-change></transpose></attributes>' +
    note('octave','C'));
  const editor = await createScoreEditor(doc);
  await editor.apply([{type:'set-part-range',partId:'P',range:{playable:{low:{step:'C',octave:3},high:{step:'C',octave:3}}}}],0);
  for (const mode of ['written','concert'] as const) {
    const n = inspectScoreDocument(editor.documentView(undefined,mode)).notes[0]!;
    assert.deepEqual([n.midiPitch,n.rangeStatus],[48,'within-range']);
  }
});

test('a cropped transposing staff and its repeated part keep native range ownership across layouts and portable files', async () => {
  const doc = part('<attributes><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>' +
    '<transpose number="2"><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>' +
    '<direction><direction-type><octave-shift type="down" size="8"/></direction-type><staff>2</staff></direction>' +
    '<note id="held"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type><staff>2</staff></note>' +
    '<backup><duration>1</duration></backup><attributes><transpose number="2"><diatonic>-4</diatonic><chromatic>-7</chromatic></transpose></attributes>' +
    '<direction><direction-type><octave-shift type="stop" size="8"/></direction-type><staff>2</staff></direction>' +
    '<note id="top"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>2</voice><type>quarter</type><staff>1</staff></note>');
  const project = projectFromLeaf(doc), whole = project.occurrences[0]!, crop = {...whole,id:'excerpt',sourceStart:'1',sourceEnd:'2',at:'2'};
  project.occurrences.push(crop);
  const excerpt = projectNotation(project).displayId(crop.id,'P')!;
  project.layouts = [{id:'solo',name:'Excerpt',partIds:[excerpt]}];
  const editor = await createScoreOwnerEditor(project), exactC = {playable:{low:pitch('C'),high:pitch('C')}};
  const midi = await exportScoreMidi(doc);
  await editor.apply([{type:'set-part-range',partId:excerpt,range:exactC}],0,{pitchView:'concert'});
  const source = editor.snapshot(); assert.equal(source.version,3);
  assert.deepEqual(await exportScoreMidi(source.sources[0]!.document),midi);
  for (const mode of ['written','concert'] as const) {
    for (const [sourceId, layout, count] of [[whole.sourceId,undefined,1],[undefined,'solo',1],[undefined,undefined,2]] as const) {
      const visible = inspectScoreDocument(editor.documentView(sourceId,mode,layout));
      assert.equal(visible.parts.length,count);
      for (const part of visible.parts) assert.deepEqual(part.range,exactC);
      const sounding = visible.notes.filter(n => n.pitch);
      assert.deepEqual(sounding.map(n => [n.midiPitch,n.rangeStatus]).sort(),Array.from({length:count},() =>
        [[60,'within-range'],[62,'outside-playable']]).flat().sort());
    }
  }
  for (const layout of ['full-score','solo']) {
    const xml = exportScoreOwnerXml(source,layout,'concert');
    for (const [bytes, file] of [[Buffer.from(xml),'desk.musicxml'],[compressMusicXml(Buffer.from(xml)),'desk.mxl']] as const) {
      const leaf = importScoreFile(bytes,file);
      const expected = layout === 'solo' ? [exactC] : [exactC,exactC];
      assert.deepEqual(inspectScoreDocument(leaf).parts.map(p => p.range),expected);
      const restored = importPortableScore(leaf);
      if (layout === 'solo') {
        assert.equal(restored.version, 2);
        assert.deepEqual(inspectScoreDocument(restored).parts.map(p => p.range),expected);
      } else {
        assert.equal(restored.version,3);
        assert.deepEqual(inspectScoreDocument(scoreOwnerView(restored,whole.sourceId)).parts[0]!.range,exactC);
      }
    }
  }
  await editor.apply([{type:'set-part-range',partId:'P',range:null}],1,{sourceId:whole.sourceId});
  assert.ok(inspectScoreDocument(editor.documentView()).parts.every(p => p.range === undefined));
  await editor.undo(2); assert.deepEqual(inspectScoreDocument(editor.documentView(undefined,'written','solo')).parts[0]!.range,exactC);
});
