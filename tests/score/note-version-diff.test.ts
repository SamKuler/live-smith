import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createHostAbortController } from '../../src/runtime/host.js';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { projectPitchXml } from '../../src/score/layout-pitch.js';
import { compareScoreNoteVersions, readNativeScoreDiffNote, type ScoreNoteDiffRow } from '../../src/score/note-version-diff.js';
import { appendScoreSource, arrangeScore } from '../../src/score/project.js';
import { scoreVersionDiffLeafFixture, scoreVersionDiffProjectFixture } from './support/score-version-diff.js';

const head = '<score-partwise><part-list><score-part id="P1"><part-name>Flute</part-name></score-part></part-list>';
const bar = (content: string, number = 'A') => '<measure number="' + number + '">' + content + '</measure>';
const score = (content: string) => importScoreDocument(head + '<part id="P1">' + bar(content) + '</part></score-partwise>');
const pitch = (step: string, alter = '', octave = 4) => '<pitch><step>' + step + '</step>' + (alter ? '<alter>' + alter + '</alter>' : '') + '<octave>' + octave + '</octave></pitch>';
const note = (id: string, body: string, ticks = 1, tail = '') => '<note id="' + id + '">' + body + '<duration>' + ticks + '</duration>' + tail + '</note>';
const id = (row: ScoreNoteDiffRow) => ('after' in row ? row.after : row.before).noteId;

test('saved leaf edits retain the original V1 address in the grouped V2 leaf and preview', async () => {
  const { before, after } = scoreVersionDiffLeafFixture();
  assert.equal(before.version, 1);
  assert.equal(after.version, 2);
  const diff = await compareScoreNoteVersions(before, after);
  assert.deepEqual(diff.counts, { added: 0, removed: 0, modified: 1, unchanged: 0, incomparable: 0 });
  const row = diff.rows[0];
  assert.ok(row?.kind === 'modified');
  assert.deepEqual(row.changed, ['pitch']);
  assert.deepEqual(row.before, { sourceIndex: 0, sourceName: 'Trio', partId: 'P1', partIndex: 0, partName: 'Flute',
    noteId: 'melody', measureIndex: 0, measureNumber: 'A', offset: '0', at: '0', staff: 1, voice: '1',
    grace: false, duration: '1/3', pitchView: 'written', pitch: { kind: 'pitched', step: 'C', octave: 4 } });
  assert.deepEqual(row.after.pitch, { kind: 'pitched', step: 'D', octave: 4 });
  assert.deepEqual(readNativeScoreDiffNote(after, undefined, 'melody'), row.after);
  assert.equal(readNativeScoreDiffNote(after, 'another-source', 'melody'), undefined);
});

test('moving, respelling and shortening one note across parts, voices and staves produces one modified row', async () => {
  const setup = '<attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>';
  const before = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part>' +
    '<score-part id="P2"><part-name>Piano</part-name></score-part></part-list><part id="P1">' +
    bar(setup + note('tune', pitch('C', '1'), 12) + note('r1', '<rest/>', 36)) + bar(note('r2', '<rest/>', 48), 'B') +
    '</part><part id="P2">' + bar(setup + note('r3', '<rest/>', 48)) + bar(note('r4', '<rest/>', 48), 'B') + '</part></score-partwise>');
  const editor = await createScoreEditor(before);
  await editor.apply([{ type: 'set-pitch', noteId: 'tune', pitch: { step: 'D', alter: -1, octave: 4 } },
    { type: 'set-duration', noteIds: ['tune'], duration: { value: 'eighth', dots: 0 } }], 0);
  const { document } = await editor.apply([{ type: 'transform-events', mode: 'move', noteIds: ['tune'], anchorNoteId: 'tune',
    target: { partId: 'P2', measureIndex: 1, offset: '1/2' },
    lanes: [{ from: { partId: 'P1', staff: 1, voice: '1' }, to: { partId: 'P2', staff: 2, voice: '2' } }] }], 1);
  const diff = await compareScoreNoteVersions(before, document);
  assert.equal(diff.total, 1);
  const row = diff.rows[0];
  assert.ok(row?.kind === 'modified');
  assert.deepEqual(row.changed, ['pitch', 'duration', 'position']);
  assert.deepEqual([row.before.noteId, row.after.noteId], ['tune', 'tune']);
  assert.deepEqual([row.before.pitch, row.after.pitch], [{ kind: 'pitched', step: 'C', alter: 1, octave: 4 }, { kind: 'pitched', step: 'D', alter: -1, octave: 4 }]);
  assert.deepEqual([row.after.partId, row.after.partIndex, row.after.measureIndex, row.after.measureNumber, row.after.offset,
    row.after.at, row.after.staff, row.after.voice, row.before.duration, row.after.duration], ['P2', 1, 1, 'B', '1/2', '9/2', 2, '2', '1', '1/2']);
});

test('chord unisons, cues, grace notes, percussion and tied fragments have independent native addresses', async () => {
  function contents(edited: boolean) {
    const drum = '<unpitched>' + (edited ? '<display-step>D</display-step><display-octave>5</display-octave>' : '') + '</unpitched>';
    return '<attributes><divisions>3</divisions></attributes>' +
      note('root', pitch('F', edited ? '0' : '')) + note('member', '<chord/>' + pitch(edited ? 'G' : 'F')) +
      '<note id="grace"><grace/>' + pitch('C', edited ? '0.25' : '') + '<type>eighth</type></note>' +
      note('cue', '<cue/>' + pitch(edited ? 'E' : 'D')) + note('drum', drum) +
      note('attack', pitch(edited ? 'D' : 'C'), 2, '<tie type="start"/>') + note('sustain', pitch(edited ? 'D' : 'C'), 1, '<tie type="stop"/>') +
      note('to-rest', edited ? '<rest/>' : pitch('G')) + note('from-rest', edited ? pitch('G') : '<rest/>') +
      note('category', edited ? '<unpitched/>' : pitch('C'));
  }
  const before = score(contents(false)), after = score(contents(true));
  const diff = await compareScoreNoteVersions(before, after);
  assert.deepEqual(diff.counts, { added: 1, removed: 1, modified: 7, incomparable: 0, unchanged: 1 });
  assert.deepEqual(diff.rows.map(row => [id(row), row.kind]), [
    ['member','modified'], ['cue','modified'], ['grace','modified'], ['drum','modified'], ['attack','modified'],
    ['sustain','modified'], ['to-rest','removed'], ['from-rest','added'], ['category','modified'],
  ]);
  const grace = diff.rows.find(row => id(row) === 'grace');
  assert.ok(grace?.kind === 'modified');
  assert.deepEqual([grace.after.grace, grace.after.duration, grace.after.offset, grace.after.pitch], [true, '0', '1/3', { kind: 'pitched', step: 'C', octave: 4, alter: 0.25 }]);
  const drum = diff.rows.find(row => id(row) === 'drum');
  assert.ok(drum?.kind === 'modified');
  assert.deepEqual([drum.before.pitch, drum.after.pitch], [{ kind: 'unpitched' }, { kind: 'unpitched', displayStep: 'D', displayOctave: '5' }]);
  assert.equal(readNativeScoreDiffNote(after, undefined, 'to-rest'), undefined);
});

test('part titles, measure labels, lyrics, articulation and equivalent written durations leave the scoped comparison unchanged', async () => {
  const base = score(note('theme', pitch('C'), 1, '<type>quarter</type>'));
  const after = importScoreDocument(base.xml.replace('Flute', 'Alto').replace('number="A"', 'number="I"').replace('<type>quarter</type>',
    '<type>half</type><time-modification><actual-notes>2</actual-notes><normal-notes>1</normal-notes></time-modification>' +
    '<notations><articulations><accent/></articulations></notations><lyric><text>La</text></lyric>'));
  const diff = await compareScoreNoteVersions(base, after);
  assert.equal(diff.scope, 'notated-notes');
  assert.deepEqual([diff.rows, diff.counts.unchanged], [[], 1]);
  assert.deepEqual([readNativeScoreDiffNote(after, undefined, 'theme')?.partName, readNativeScoreDiffNote(after, undefined, 'theme')?.measureNumber], ['Alto', 'I']);
});

test('leaf/project comparisons use the original source in either direction and retain same-named sibling addresses', async () => {
  const leaf = scoreVersionDiffLeafFixture();
  const project = appendScoreSource(leaf.after, leaf.before);
  for (const reverse of [false, true]) {
    const diff = await compareScoreNoteVersions(reverse ? project : leaf.before, reverse ? leaf.before : project);
    const [both, sibling] = diff.rows;
    assert.equal(diff.total, 2);
    assert.ok(both?.kind === 'modified' && sibling?.kind === (reverse ? 'removed' : 'added'));
    assert.deepEqual([both.before.sourceId, both.after.sourceId], reverse ? [project.sources[0]!.id, undefined] : [undefined, project.sources[0]!.id]);
    const added = 'after' in sibling ? sibling.after : sibling.before;
    assert.deepEqual([added.sourceId, added.sourceIndex, added.noteId], [project.sources[1]!.id, 1, 'melody']);
    assert.deepEqual(readNativeScoreDiffNote(project, added.sourceId, added.noteId), added);
    assert.equal(readNativeScoreDiffNote(project, undefined, 'melody'), undefined);
  }
});

test('matched source IDs keep their notes across additions, repeats, crops and removal of every placement', async () => {
  const { before, after } = scoreVersionDiffProjectFixture();
  const extra = after.sources[2]!;
  const arranged = await arrangeScore(after, [
    { type: 'remove-occurrence', occurrenceId: after.occurrences[2]!.id },
    { type: 'place-occurrence', sourceId: after.sources[0]!.id, at: '4', sourceStart: '0', sourceEnd: '1/3', playLength: '1', repeatFrom: '0' },
    { type: 'set-occurrence-window', occurrenceId: after.occurrences[0]!.id, sourceStart: '0', sourceEnd: '1/6' },
    { type: 'move-occurrence', occurrenceId: after.occurrences[1]!.id, at: '5' }]);
  const onlyArrangement = await compareScoreNoteVersions(after, arranged);
  assert.deepEqual([onlyArrangement.total, onlyArrangement.counts.unchanged], [0, 3]);
  const added = (await compareScoreNoteVersions(before, arranged)).rows[0];
  assert.ok(added?.kind === 'added');
  assert.deepEqual([added.after.sourceId, added.after.noteId], [extra.id, 'melody']);
  assert.deepEqual(readNativeScoreDiffNote(arranged, extra.id, 'melody'), added.after);
});

test('an undo followed by a new promotion pairs only the two original leaf slots', async () => {
  const leaf = scoreVersionDiffLeafFixture();
  const editor = await createScoreOwnerEditor(leaf.before);
  await editor.append(leaf.before, 0, async () => {});
  const first = editor.snapshot();
  const undone = await editor.undo(1);
  await editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'D', octave: 4 } }], undone.revision);
  await editor.append(leaf.before, editor.snapshot().revision, async () => {});
  const second = editor.snapshot();
  assert.ok(first.version === 3 && second.version === 3);
  assert.notEqual(first.sources[0]!.id, second.sources[0]!.id);
  const diff = await compareScoreNoteVersions(first, second);
  assert.deepEqual(diff.counts, { added: 1, removed: 1, modified: 1, incomparable: 0, unchanged: 0 });
  const common = diff.rows[0];
  assert.ok(common?.kind === 'modified');
  assert.deepEqual([common.before.sourceId, common.after.sourceId], [first.sources[0]!.id, second.sources[0]!.id]);
});

test('written alignment uses each staff and onset and preserves octave-instrument engraving', async () => {
  const trans = (staff: number, d: number, c: number) => '<transpose number="' + staff + '"><diatonic>' + d + '</diatonic><chromatic>' + c + '</chromatic></transpose>';
  const written = score('<attributes><staves>2</staves>' + trans(1, -1, -2) + trans(2, 7, 12) + '</attributes>' +
    note('upper', pitch('D'), 1, '<staff>1</staff>') + '<backup><duration>1</duration></backup>' +
    note('octave', pitch('C'), 1, '<staff>2</staff>') + '<attributes>' + trans(1, -4, -7) + '</attributes>' + note('later', pitch('G')));
  const concert = importScoreDocument(projectPitchXml(written.xml, 'concert'));
  assert.deepEqual(readNativeScoreDiffNote(concert, undefined, 'upper')?.pitch, { kind: 'pitched', step: 'C', octave: 4 });
  assert.deepEqual(readNativeScoreDiffNote(concert, undefined, 'octave')?.pitch, { kind: 'pitched', step: 'C', octave: 4 });
  const plain = await compareScoreNoteVersions(written, concert);
  assert.deepEqual([plain.total, plain.counts.unchanged], [0, 3]);
  const oldConcert = importScoreDocument(concert.xml.replace('<step>C</step>', '<step>D</step>'));
  for (const base of [oldConcert, written]) {
    const changed = await compareScoreNoteVersions(base, base === written ? oldConcert : concert);
    const row = changed.rows[0];
    assert.ok(row?.kind === 'modified');
    assert.deepEqual([row.before.pitchView, row.after.pitchView, row.changed], ['written', 'written', ['pitch']]);
    assert.deepEqual([row.before.pitch, row.after.pitch].map(p => p.kind === 'pitched' && p.step), base === written ? ['D', 'E'] : ['E', 'D']);
  }
});

test('an ornament that blocks engraving conversion still allows comparison of the underlying note', async () => {
  const source = score('<attributes><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>' + note('clar', pitch('D')));
  const concert = importScoreDocument(projectPitchXml(source.xml, 'concert').replace('</note>', '<notations><ornaments><turn/><accidental-mark>flat</accidental-mark></ornaments></notations></note>'));
  assert.throws(() => projectPitchXml(concert.xml, 'written'), /ornament/i);
  assert.equal((await compareScoreNoteVersions(source, concert)).counts.unchanged, 1);
});

test('unrepresentable written octaves keep native values, mark uncertainty and still report real changes', async () => {
  const source = score(note('edge', pitch('B', '', 9)) + note('edge2', pitch('B', '', 9)));
  const setup = '<attributes><for-part><part-transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></part-transpose></for-part></attributes>';
  const concert = importScoreDocument(head.replace('<part-list>', '<defaults><concert-score/></defaults><part-list>') + '<part id="P1">' +
    bar(setup + note('edge', pitch('B', '', 9)) + '<forward><duration>1</duration></forward>' + note('edge2', pitch('B', '', 9), 2)) + '</part></score-partwise>');
  const diff = await compareScoreNoteVersions(source, concert);
  assert.deepEqual(diff.counts, { added: 0, removed: 0, modified: 1, incomparable: 1, unchanged: 0 });
  assert.deepEqual(diff.rows.map(row => 'changed' in row && [row.kind, row.changed, row.pitchComparable, row.before.pitchView, row.after.pitchView, row.after.pitch]),
    [['incomparable', [], false, 'written', 'concert', { kind: 'pitched', step: 'B', octave: 9 }], ['modified', ['duration','position'], false, 'written', 'concert', { kind: 'pitched', step: 'B', octave: 9 }]]);
});


function concertNotes(body: string) {
  return importScoreDocument(head.replace('<part-list>', '<defaults><concert-score/></defaults><part-list>') +
    '<part id="P1">' + bar(body) + '</part></score-partwise>');
}
const partTranspose = (diatonic: number, chromatic: number) =>
  '<attributes><for-part><part-transpose><diatonic>' + diatonic + '</diatonic><chromatic>' + chromatic + '</chromatic></part-transpose></for-part></attributes>';

test('renaming a concert part keeps its note unchanged when the written pitch is outside MusicXML octaves', async () => {
  const before = concertNotes(partTranspose(-1, -2) + note('edge', pitch('B', '', 9)));
  const editor = await createScoreEditor(before);
  const { document } = await editor.apply([{ type: 'set-part-name', partId: 'P1', name: 'Solo Clarinet' }], 0);
  const result = await compareScoreNoteVersions(before, document);
  assert.deepEqual([result.total, result.counts.unchanged, result.counts.incomparable], [0, 1, 0]);
});

test('altering a concert note with an unchanged interval reports its native pitches outside written range', async () => {
  const before = concertNotes(partTranspose(-1, -2) + note('edge', pitch('B', '', 9)));
  const editor = await createScoreEditor(before);
  const { document } = await editor.apply([{ type: 'set-pitch', noteId: 'edge', pitch: { step: 'B', octave: 9, alter: -1 } }], 0);
  const result = await compareScoreNoteVersions(before, document);
  assert.deepEqual(result.counts, { added: 0, removed: 0, modified: 1, unchanged: 0, incomparable: 0 });
  const row = result.rows[0];
  assert.ok(row?.kind === 'modified');
  assert.deepEqual([row.changed, row.pitchComparable, row.before.pitchView, row.after.pitchView], [['pitch'], true, 'concert', 'concert']);
  assert.deepEqual([row.before.pitch, row.after.pitch], [{ kind: 'pitched', step: 'B', octave: 9 }, { kind: 'pitched', step: 'B', octave: 9, alter: -1 }]);
});

test('pages distinguish shared and different effective intervals for concert notes spanning the written range', async () => {
  const high = pitch('B', '', 9), interval = partTranspose(-1, -2);
  const before = concertNotes(interval + ['steady', 'edited', 'chromatic', 'diatonic', 'percussion'].map(name => note(name, high)).join(''));
  const after = concertNotes(interval + note('steady', high) + note('edited', pitch('A', '', 9)) +
    partTranspose(-1, -3) + note('chromatic', high) + partTranspose(-2, -2) + note('diatonic', high) + note('percussion', '<unpitched/>'));
  const first = await compareScoreNoteVersions(before, after, { limit: 1 });
  assert.deepEqual(first.counts, { added: 0, removed: 0, modified: 2, unchanged: 1, incomparable: 2 });
  assert.deepEqual([first.total, first.nextOffset], [4, 1]);
  const edited = first.rows[0];
  assert.ok(edited?.kind === 'modified');
  assert.deepEqual([id(edited), edited.before.pitchView, edited.after.pitchView, edited.pitchComparable], ['edited', 'concert', 'concert', true]);
  const rest = await compareScoreNoteVersions(before, after, { offset: first.nextOffset!, limit: 3 });
  assert.deepEqual(rest.counts, first.counts);
  assert.equal(rest.nextOffset, undefined);
  assert.deepEqual(rest.rows.map(row => 'changed' in row && [id(row), row.kind, row.pitchComparable, row.changed]), [
    ['chromatic', 'incomparable', false, []], ['diatonic', 'incomparable', false, []], ['percussion', 'modified', true, ['pitch']],
  ]);
});

test('pages use exact rational offsets then stable IDs and share full-range counts across boundaries', async () => {
  const xml = '<attributes><divisions>12</divisions></attributes>' + Array.from({ length: 130 }, (_, i) =>
    note('n' + String(i).padStart(3, '0') + 'b', pitch('F')) + note('n' + String(i).padStart(3, '0') + 'a', '<chord/>' + pitch('F'))).join('');
  const before = score(xml), after = score(xml.replaceAll('<step>F</step>', '<step>G</step>'));
  const first = await compareScoreNoteVersions(before, after);
  const last = await compareScoreNoteVersions(before, after, { offset: 256, limit: 256 });
  assert.deepEqual([first.limit, first.rows.length, first.total, first.nextOffset, first.counts.modified], [64, 64, 260, 64, 260]);
  assert.deepEqual([id(first.rows[0]!), id(first.rows[1]!), id(first.rows[2]!)], ['n000a','n000b','n001a']);
  assert.deepEqual(last.rows.map(id), ['n128a','n128b','n129a','n129b']);
  assert.deepEqual(last.counts, first.counts);
  assert.equal(last.nextOffset, undefined);
  const middle = await compareScoreNoteVersions(before, after, { offset: 61, limit: 5 });
  assert.deepEqual(middle.rows.map(id), ['n030b','n031a','n031b','n032a','n032b']);
  assert.deepEqual((await compareScoreNoteVersions(before, after, { offset: 500 })).rows, []);
  for (const options of [{ offset: -1 }, { limit: 0 }, { limit: 257 }, { limit: 1.5 }]) await assert.rejects(compareScoreNoteVersions(before, after, options));
});

test('an active page scan rejects with the cancellation reason', async () => {
  const many = score(Array.from({ length: 1500 }, (_, i) => note('note-' + i, pitch('C'))).join(''));
  const controller = createHostAbortController();
  const pending = compareScoreNoteVersions(many, many, { signal: controller.signal });
  await setImmediate();
  await setImmediate();
  const reason = new Error('page replaced');
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});
