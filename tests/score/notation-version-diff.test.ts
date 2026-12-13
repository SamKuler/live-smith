import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createScoreDocument, importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { DEFAULT_SCORE_PAGE, FULL_SCORE_LAYOUT_ID } from '../../src/score/layouts.js';
import { compareScoreVersions } from '../../src/score/note-version-diff.js';
import { compareScoreNotationVersions, readNativeScoreDiffAnnotation } from '../../src/score/notation-version-diff.js';
import { appendScoreSource, arrangeScore, projectFromLeaf } from '../../src/score/project.js';
import { isScoreNotationDiffRow } from '../../src/ui/client/wire-contracts/score-notation-diff.js';
import { scoreNotationDiffLeafFixture, scoreNotationDiffProjectFixture, scoreVersionDiffLeafFixture } from './support/score-version-diff.js';

test('native marks compare authored text, placement, precise moves, lyric settings and tempo without affecting notes', async () => {
  const fixture = scoreNotationDiffLeafFixture();
  const { before, after } = fixture;
  const diff = await compareScoreNotationVersions(before, after);
  assert.deepEqual(diff.counts, { added: 0, removed: 1, modified: 3 });
  const [, lyric, words, tempo] = diff.rows;
  assert.ok(lyric?.category === 'annotation' && lyric.kind === 'modified' && lyric.before.content.kind === 'lyric' && lyric.after.content.kind === 'lyric');
  assert.deepEqual([lyric.before.content.verse, lyric.after.content.verse, lyric.before.content.extend, lyric.after.content.extend], ['2', '3', 'start', 'stop']);
  assert.ok(words?.category === 'annotation' && words.kind === 'modified' && words.before.content.kind === 'words' && words.after.content.kind === 'words');
  assert.deepEqual(words.changed, ['content', 'position', 'placement']);
  assert.deepEqual([words.before.content.text, words.after.content.text], ['  A & <B>  ', '  C & <D>  ']);
  assert.deepEqual([words.before.measureIndex, words.after.measureIndex, words.after.offset, words.after.at, words.after.staff, words.after.repeatedMeasureNumber],
    [0, 1, '1/3', '13/3', null, true]);
  assert.equal(readNativeScoreDiffAnnotation(after, words.after.target)?.measureIndex, 1);
  assert.ok(tempo?.category === 'annotation' && tempo.kind === 'modified' && tempo.after.content.kind === 'tempo');
  assert.deepEqual([tempo.after.content.beat, tempo.after.content.perMinute], [{ value: 'quarter', dots: 1 }, '96']);
  assert.equal((await compareScoreVersions(before, after)).total, 0);
  assert.equal((await compareScoreNotationVersions(before, importScoreDocument(before.xml.replace('120.0', '120')))).total, 0);
});

test('a figured bass duration edit moves the following stack on the same note in the saved comparison', async () => {
  const before = importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Continuo</part-name></score-part></part-list>
    <part id="P1"><measure number="1"><attributes><divisions>3</divisions></attributes>
    <figured-bass id="first"><figure><figure-number>6</figure-number></figure><duration>1</duration></figured-bass>
    <figured-bass id="second"><figure><figure-number>5</figure-number></figure></figured-bass>
    <note id="bass"><pitch><step>C</step><octave>3</octave></pitch><duration>3</duration><voice>2</voice></note>
    </measure></part></score-partwise>`);
  const editor = await createScoreOwnerEditor(before);
  const { document: after } = await editor.apply([{ type: 'update-annotation', annotationId: 'first', change: {
    kind: 'figured-bass', duration: '2/3', figures: [{ prefix: 'sharp', number: '6', extend: 'start' }, { number: '4', suffix: 'plus' }],
    parentheses: true, visible: false,
  } }], before.revision);
  const diff = await compareScoreNotationVersions(before, after);
  assert.deepEqual(diff.counts, { added: 0, removed: 0, modified: 2 });
  assert.ok(diff.rows.every(isScoreNotationDiffRow));
  const [first, second] = diff.rows;
  assert.ok(first?.category === 'annotation' && first.kind === 'modified');
  assert.deepEqual(first.changed, ['content']);
  assert.deepEqual(first.before.content, { kind: 'figured-bass', figures: [{ number: '6' }], duration: '1/3' });
  assert.deepEqual(first.after.content, { kind: 'figured-bass', figures: [
    { prefix: 'sharp', number: '6', extend: 'start' }, { number: '4', suffix: 'plus' },
  ], duration: '2/3', parentheses: true, visible: false });
  assert.ok(second?.category === 'annotation' && second.kind === 'modified');
  assert.deepEqual(second.changed, ['position']);
  assert.deepEqual(second.after.attachment, { kind: 'note', noteId: 'bass' });
  for (const [owner, mark, offset] of [[before, second.before, '1/3'], [after, second.after, '2/3']] as const) {
    assert.deepEqual(readNativeScoreDiffAnnotation(owner, mark.target), { partId: 'P1', measureIndex: 0, offset, staff: 1, voice: '2' });
  }
  assert.equal((await compareScoreVersions(before, after)).total, 0);
  for (const invalid of [{ attachment: { kind: 'direction' } }, { content: { ...first.after.content, figures: [{ extend: 'invalid' }] } },
    { content: { ...first.after.content, duration: '1/0' } }]) {
    assert.equal(isScoreNotationDiffRow({ ...first, after: { ...first.after, ...invalid } }), false);
  }
});

test('even simultaneous marks distinguish note attachments and keep duplicate native addresses independently locatable', async () => {
  const { before: leaf } = scoreVersionDiffLeafFixture();
  const original = leaf.xml.replace('</note>', '<notations><dynamics id="attached"><mf/></dynamics></notations></note>' +
    '<backup><duration>1</duration></backup><note id="harmony"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>');
  const group = (id: string, text: string) => '<direction><direction-type><words id="' + id + '">' + text + '</words></direction-type><offset>-1</offset><staff>z</staff></direction>';
  const before = importScoreDocument(original.replace('<note id="melody">', [group('dup', 'A'), group('dup', 'B'),
    group('ls-annotation-200', 'Two'), group('ls-annotation-201', 'Two')].join('') + '<note id="melody">'));
  const after = importScoreDocument(before.xml.replace('>B</words>', '>C</words>').replace('ls-annotation-200', 'ls-annotation-400')
    .replace('ls-annotation-201', 'ls-annotation-401').replace('<notations><dynamics id="attached"><mf/></dynamics></notations>', '')
    .replace('<note id="harmony"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice>',
      '<note id="harmony"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><notations><dynamics id="attached"><mf/></dynamics></notations>'));
  const diff = await compareScoreNotationVersions(before, after);
  assert.deepEqual(diff.counts, { added: 1, removed: 1, modified: 1 });
  const attachment = diff.rows.find(row => row.kind === 'modified');
  assert.ok(attachment?.category === 'annotation' && attachment.kind === 'modified');
  assert.deepEqual(attachment.changed, ['attachment']);
  assert.deepEqual([attachment.before.attachment, attachment.after.attachment],
    [{ kind: 'note', noteId: 'melody' }, { kind: 'note', noteId: 'harmony' }]);
  for (const row of diff.rows) {
    if (row.category !== 'annotation' || row.kind === 'modified') continue;
    const [owner, mark] = row.kind === 'removed' ? [before, row.before] : [after, row.after];
    assert.deepEqual([mark.offset, mark.at, mark.staff, mark.content], ['-1/3', '-1/3', null, { kind: 'words', text: row.kind === 'removed' ? 'B' : 'C' }]);
    assert.deepEqual(readNativeScoreDiffAnnotation(owner, mark.target), { partId: 'P1', measureIndex: 0, offset: '0', staff: 1, voice: '1' });
  }
  const moving = importScoreDocument(before.xml.replace('ls-annotation-200">Two</words></direction-type><offset>-1', 'ls-annotation-200">Three</words></direction-type><offset>0'));
  const moved = await compareScoreNotationVersions(before, moving);
  assert.deepEqual(moved.counts, { added: 1, removed: 1, modified: 0 });
});

test('same-named source and part slots keep their own marks despite repeated or removed placements', async () => {
  const { before, after } = scoreNotationDiffLeafFixture();
  const duplicate = importScoreDocument(before.xml.replace('</part-list>', '<score-part id="P2"><part-name>Flute</part-name></score-part></part-list>')
    .replace('</score-partwise>', before.xml.slice(before.xml.indexOf('<part id="P1">'), before.xml.indexOf('</score-partwise>'))
      .replace('id="P1"', 'id="P2"').replace(/ id="[^"]*"/gu, id => id === ' id="P2"' ? id : '').replace('  A &amp; &lt;B&gt;  ', 'Same name') + '</score-partwise>'));
  const initial = projectFromLeaf(before);
  const twoSources = appendScoreSource(initial, duplicate);
  const added = await compareScoreNotationVersions(initial, twoSources);
  const marks = added.rows.flatMap(row => row.category === 'annotation' && row.kind === 'added' ? [row.after] : []);
  assert.deepEqual(new Set(marks.map(mark => mark.sourceId)), new Set([twoSources.sources[1]!.id]));
  assert.deepEqual(new Set(marks.map(mark => mark.partId)), new Set(['P1', 'P2']));
  assert.ok(marks.every(mark => mark.partName === 'Flute'));
  const placed = await arrangeScore(twoSources, [{ type: 'place-occurrence', sourceId: twoSources.sources[0]!.id, at: '8' }]);
  assert.equal((await compareScoreNotationVersions(twoSources, placed)).total, 0);
  const withoutInitial = await arrangeScore(placed, [{ type: 'remove-occurrence', occurrenceId: placed.occurrences[0]!.id }]);
  assert.equal((await compareScoreNotationVersions(placed, withoutInitial)).total, 0);
  assert.equal((await compareScoreNotationVersions(projectFromLeaf(after), after)).total, 0);
});

test('project speeds and each changed layout property occupy real, countable pages in either direction', async () => {
  const { before, after, partId } = await scoreNotationDiffProjectFixture();
  const all = await compareScoreNotationVersions(before, after);
  const tempo = all.rows.filter(row => row.category === 'project-tempo');
  assert.equal(tempo.length, 1);
  assert.ok(tempo[0]?.kind === 'modified');
  assert.deepEqual([tempo[0].before.bpm, tempo[0].before.ramp, tempo[0].after.at, tempo[0].after.ramp],
    [108, { endAt: '2', endBpm: 144 }, '1/3', { endAt: '7/3', endBpm: 148 }]);
  const layouts = all.rows.filter(row => row.category === 'layout');
  assert.deepEqual(layouts.map(row => row.field), ['name', 'page', 'paper', 'orientation', 'top', 'right', 'bottom', 'left', 'staffSize', 'systemDistance',
    'break', 'rest-split', 'hidden-word', 'layout', 'layout']);
  const boundary = layouts.find(row => row.field === 'break');
  assert.ok(boundary?.kind === 'modified');
  assert.deepEqual(boundary.before.target.boundary, { kind: 'break', partId, measureIndex: 1 });
  assert.equal(boundary.after.target.boundary, undefined);
  const hidden = layouts.find(row => row.field === 'hidden-word');
  assert.ok(hidden?.kind === 'modified' && hidden.before.value && hidden.after.value);
  assert.deepEqual([hidden.before.value.text, hidden.before.value.hidden, hidden.after.value.text, hidden.after.value.hidden],
    ['  A & <B>  ', true, '  C & <D>  ', false]);
  for (let offset = 0; offset < all.total; offset += 2) {
    const page = await compareScoreNotationVersions(before, after, { offset, limit: 2 });
    assert.deepEqual([page.rows, page.counts, page.total], [all.rows.slice(offset, offset + 2), all.counts, all.total]);
    assert.equal(Object.hasOwn(page, 'documentInfoChanges'), offset === 0);
    assert.equal(page.nextOffset, offset + 2 < all.total ? offset + 2 : undefined);
  }
  const reversed = (await compareScoreNotationVersions(after, before)).rows.find(row => row.category === 'project-tempo');
  assert.deepEqual(reversed, { ...tempo[0], before: tempo[0].after, after: tempo[0].before });
  const editor = await createScoreOwnerEditor(after);
  await editor.apply([{ type: 'set-project-tempo', eventId: tempo[0].after.id, at: tempo[0].after.at, bpm: tempo[0].after.bpm }], after.revision);
  const constant = await compareScoreNotationVersions(after, editor.snapshot());
  assert.equal(constant.total, 1);
  const row = constant.rows[0];
  assert.ok(row?.category === 'project-tempo' && row.kind === 'modified' && row.before.ramp && !row.after.ramp);
});

test('the built-in full score compares page and measure settings against its implicit layout in either direction', async () => {
  const { before } = scoreNotationDiffLeafFixture();
  const editor = await createScoreOwnerEditor(before);
  const base = { id: FULL_SCORE_LAYOUT_ID, name: 'Conductor' };
  await editor.apply([{type:'set-layout',layout:base}],before.revision);
  assert.equal((await compareScoreNotationVersions(before,editor.snapshot())).total,0);
  const boundary = {partId:'P1',measureIndex:1};
  await editor.apply([{type:'set-layout',layout:{...base,page:DEFAULT_SCORE_PAGE,
    frontMatter:{cover:true,blankPages:2},breaks:[{...boundary,kind:'page'}],multiMeasureRests:{splitBefore:[boundary]}}}],editor.revision);
  const after = editor.snapshot();
  const diff = await compareScoreNotationVersions(before,after);
  const fields = ['page','paper','orientation','top','right','bottom','left','staffSize','systemDistance',
    'cover','blankPages','break-mode','break','multi-measure-rests','rest-split'];
  assert.deepEqual(diff.counts,{added:0,removed:0,modified:fields.length});
  assert.deepEqual(diff.rows.map(row=>row.category==='layout' && row.field),fields);
  const reverse = await compareScoreNotationVersions(after,before);
  assert.deepEqual(reverse.rows,diff.rows.map(row=>row.kind==='modified' && {...row,before:row.after,after:row.before}));
  const saved = after.layouts![0]!;
  await editor.apply([{type:'set-layout',layout:{...saved,name:'Full score',page:{...DEFAULT_SCORE_PAGE,staffSize:8}}}],editor.revision);
  const revised = await compareScoreNotationVersions(after,editor.snapshot());
  assert.deepEqual(revised.rows.map(row=>row.category==='layout' && row.kind==='modified' &&
    [row.field,row.before.value,row.after.value]),[['staffSize',7,8]]);
});

test('full-score measure spacing compares explicit percentages at saved beats in either direction', async () => {
  const { before } = scoreNotationDiffLeafFixture();
  const editor = await createScoreOwnerEditor(before);
  const layout = {id:FULL_SCORE_LAYOUT_ID,name:'Full score',measureSpacing:[
    {partId:'P1',measureIndex:1,percent:300}, {partId:'P1',measureIndex:0,percent:100},
  ]};
  await editor.apply([{type:'set-layout',layout}],before.revision);
  const after = editor.snapshot();
  const diff = await compareScoreNotationVersions(before,after);
  assert.deepEqual(diff.rows.map(row=>row.category==='layout' && row.field==='measure-spacing' && [
    row.before.value.percent, row.before.target.boundary, row.after.value.percent, row.after.target.boundary,
  ]), [100,300].map((percent,measureIndex)=>[null,undefined,percent,{kind:'measure-spacing',partId:'P1',measureIndex}]));
  const reverse = await compareScoreNotationVersions(after,before);
  assert.deepEqual(reverse.rows,diff.rows.map(row=>row.kind==='modified' && {...row,before:row.after,after:row.before}));
  await editor.apply([{type:'set-layout',layout:{...layout,measureSpacing:[...layout.measureSpacing].reverse()}}],editor.revision);
  assert.equal((await compareScoreNotationVersions(after,editor.snapshot())).total,0);
  assert.ok(after.version===2);
  assert.equal((await compareScoreNotationVersions(after,projectFromLeaf(after))).total,0);
});

test('a spacing change follows a named layout and part identity through an insertion, renaming and reordering', async () => {
  const source = createScoreDocument({title:'Duet',measures:4,meter:{beats:4,beatType:4},
    parts:[{id:'A',presetId:'flute'},{id:'B',presetId:'flute'}]});
  const editor = await createScoreOwnerEditor(source);
  const desk = (id:string,partId:string,measureIndex:number,percent:number) => ({
    type:'set-layout' as const,layout:{id,name:'Desk',partIds:[partId],measureSpacing:[{partId,measureIndex,percent}]},
  });
  await editor.apply([desk('first','A',1,150),desk('second','B',1,100)],0);
  await editor.apply([{type:'insert-measures',partId:'B',staff:1,beforeMeasureIndex:0,count:1}],1);
  const before = editor.snapshot();
  await editor.apply([{type:'set-part-name',partId:'B',name:'Solo'},
    {type:'add-part',partId:'C',presetId:'oboe',referencePartId:'A',referenceStaff:1},
    {type:'reorder-parts',partIds:['C','A','B']}],2);
  await editor.apply([desk('second','B',2,75)],3);
  const diff = await compareScoreNotationVersions(before,editor.snapshot());
  assert.equal(diff.total,1);
  const row = diff.rows[0];
  assert.ok(row?.category==='layout' && row.field==='measure-spacing');
  for (const {target,layoutIndex,repeatedName} of [row.before,row.after]) {
    assert.deepEqual([target.layoutId,layoutIndex,repeatedName],['second',1,true]);
    assert.deepEqual(target.boundary,{kind:'measure-spacing',partId:'B',measureIndex:2});
  }
  assert.deepEqual([row.before,row.after].map(({value})=>'measure' in value &&
    [value.measure.partName,value.measure.partIndex,value.percent]),[['Flute',1,100],['Solo',2,75]]);
});

test('the built-in layout leaves named part numbering and duplicate names independent', async () => {
  const { before } = scoreVersionDiffLeafFixture();
  const parts = [{id:'keys',name:'Full score'}, {id:'lead',name:'Desk'}, {id:'bass',name:'Desk'}];
  const prior = {...before,layouts:parts};
  const editor = await createScoreOwnerEditor(prior);
  await editor.apply([
    {type:'set-layout',layout:{id:FULL_SCORE_LAYOUT_ID,name:'Desk',frontMatter:{blankPages:1}}},
    ...parts.map(layout=>({type:'set-layout' as const,layout:{...layout,frontMatter:{cover:true as const}}})),
  ],editor.revision);
  const diff = await compareScoreNotationVersions(prior,editor.snapshot(),{offset:1,limit:3});
  assert.deepEqual(diff.rows.map(row=>row.category==='layout' && row.field==='cover' &&
    [row.after.target.layoutId,row.after.layoutIndex,row.after.repeatedName]),
    [['keys',0,false],['lead',1,true],['bass',2,true]]);
});

test('layout sets align across promotions and explicit empty breaks differ from inherited breaks', async () => {
  const { before } = scoreNotationDiffLeafFixture();
  const editor = await createScoreOwnerEditor(before);
  const breakRef = { partId: 'P1', measureIndex: 1, kind: 'system' as const };
  await editor.apply([
    { type: 'set-layout', layout: { id: 'first', name: 'Players', partIds: ['P1'], breaks: [breakRef, { ...breakRef, measureIndex: 0 }],
      multiMeasureRests: { splitBefore: [{ partId: 'P1', measureIndex: 1 }] }, hiddenWords: [{ annotationId: 'phrase' }] } },
    { type: 'set-layout', layout: { id: 'second', name: 'Players' } },
  ], before.revision);
  const leaf = editor.snapshot();
  assert.ok(leaf.version !== 3);
  const a = projectFromLeaf(leaf, { currentSourceId: 'first-promotion' }), b = projectFromLeaf(leaf, { currentSourceId: 'next-promotion' });
  assert.equal((await compareScoreNotationVersions(leaf, a)).total, 0);
  assert.equal((await compareScoreNotationVersions(a, b)).total, 0);
  assert.equal((await compareScoreNotationVersions(b, leaf)).total, 0);
  const projectEditor = await createScoreOwnerEditor(b);
  const [first, second] = b.layouts!;
  await projectEditor.apply([
    { type: 'set-layout', layout: { ...first!, breaks: [...first!.breaks!].reverse() } },
    { type: 'set-layout', layout: { ...second!, breaks: [] } },
  ], b.revision);
  const changed = await compareScoreNotationVersions(a, projectEditor.snapshot());
  assert.equal(changed.total, 1);
  const [row] = changed.rows;
  assert.ok(row?.category === 'layout' && row.field === 'break-mode');
  assert.deepEqual([row.before.value, row.after.value, row.after.target.layoutId, row.after.layoutIndex, row.after.repeatedName],
    ['inherited', 'custom', 'second', 1, true]);
});

test('notation scans can be cancelled while reading snapshot sources', async () => {
  const { before, after } = scoreNotationDiffLeafFixture();
  const controller = new AbortController(), reason = new Error('stop notation comparison');
  const compare = compareScoreNotationVersions(before, after, { signal: controller.signal });
  await setImmediate();
  controller.abort(reason);
  await assert.rejects(compare, error => error === reason);
});

test('member and rest split arrays use score order and track selections independently of the all-parts mode', async () => {
  const { before: source } = scoreNotationDiffLeafFixture();
  const leaf = importScoreDocument(source.xml.replace('</part-list>', '<score-part id="P2"><part-name>Flute</part-name></score-part></part-list>')
    .replace('</score-partwise>', '<part id="P2"><measure number="A"><attributes><divisions>3</divisions></attributes><note><rest/><duration>12</duration></note></measure></part></score-partwise>'));
  const editor = await createScoreOwnerEditor(leaf);
  const layout = { id: 'players', name: 'Players', partIds: ['P2', 'P1'],
    multiMeasureRests: { splitBefore: [{ partId: 'P2', measureIndex: 0 }, { partId: 'P1', measureIndex: 1 }] } };
  await editor.apply([{ type: 'set-layout', layout }], leaf.revision);
  const before = editor.snapshot();
  await editor.apply([{ type: 'set-layout', layout: { ...layout, partIds: ['P1', 'P2'],
    multiMeasureRests: { splitBefore: [...layout.multiMeasureRests.splitBefore].reverse() } } }], before.revision);
  assert.equal((await compareScoreNotationVersions(before, editor.snapshot())).total, 0);
  await editor.apply([{ type: 'set-layout', layout: { id: 'players', name: 'Players', multiMeasureRests: layout.multiMeasureRests } }],
    editor.snapshot().revision);
  const changes = (await compareScoreNotationVersions(before, editor.snapshot())).rows;
  assert.deepEqual(changes.map(row => row.category === 'layout' ? row.field : row.category), ['member-mode', 'member', 'member']);
  const members = changes.filter(row => row.category === 'layout' && row.field === 'member');
  assert.deepEqual(members.map(row => [row.before.value.part.partId, row.before.value.included, row.after.value.included]),
    [['P1', true, null], ['P2', true, null]]);
});

test('moving a printed rehearsal mark preserves the musical anchor in both versions', async () => {
  const before = importScoreDocument(`<score-partwise><part-list><score-part id="K"><part-name>Piano</part-name></score-part></part-list>
    <part id="K"><measure number="1"><attributes><divisions>1</divisions></attributes>
    <direction><direction-type><rehearsal id="mark" relative-x="5">A</rehearsal></direction-type></direction>
    <note id="key"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>`);
  const editor = await createScoreOwnerEditor(before);
  const {document: after} = await editor.apply([{type: 'update-annotation', annotationId: 'mark',
    change: {kind: 'rehearsal', relativeX: null, relativeY: -12.5}}], 0);
  const change = await compareScoreNotationVersions(before, after);
  assert.equal(change.total, 1);
  const [row] = change.rows;
  assert.ok(row?.category === 'annotation' && row.kind === 'modified');
  assert.deepEqual(row.before.content, { kind: 'rehearsal', text: 'A', relativeX: 5 });
  assert.deepEqual(row.after.content, { kind: 'rehearsal', text: 'A', relativeY: -12.5 });
  assert.deepEqual(readNativeScoreDiffAnnotation(before, row.before.target), readNativeScoreDiffAnnotation(after, row.after.target));
  assert.equal((await compareScoreVersions(before, after)).total, 0);
});
