import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { applyLeafScoreEdits } from '../../../src/score/leaf-transaction.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { DEFAULT_SCORE_PAGE } from '../../../src/score/layouts.js';
import { scorePerformanceView } from '../../../src/score/performance-groups.js';
import { appendScoreSource, projectFromLeaf, scoreOwnerView } from '../../../src/score/project.js';

export function scoreVersionDiffLeafFixture() {
  const before = importScoreDocument(`<score-partwise version="4.0"><work><work-title>Trio</work-title></work>
    <part-list><score-part id="P1"><part-name>Flute</part-name></score-part></part-list>
    <part id="P1"><measure number="A"><attributes><divisions>3</divisions></attributes>
    <note id="melody"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>
    </measure></part></score-partwise>`);
  const after = applyLeafScoreEdits(before, [{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'D', octave: 4 } }]).document;
  return { before, after };
}

export function scoreVersionDiffProjectFixture() {
  const leaf = scoreVersionDiffLeafFixture();
  const before = appendScoreSource(leaf.before, leaf.before, { originals: { addition: 'duet' } });
  const after = appendScoreSource(before, leaf.after, { originals: { addition: 'trio' } });
  return { before, after };
}

export function scoreNotationDiffLeafFixture() {
  const { before: leaf } = scoreVersionDiffLeafFixture();
  const before = importScoreDocument(leaf.xml.replace('<note id="melody">', [
    '<direction id="phrase-group" placement="above"><direction-type><words id="phrase">  A &amp; &lt;B&gt;  </words></direction-type></direction>',
    '<direction><direction-type><rehearsal id="rehearsal">Intro</rehearsal></direction-type></direction>',
    '<direction><direction-type><metronome id="speed"><beat-unit>quarter</beat-unit><per-minute>120.0</per-minute></metronome></direction-type></direction>',
    '<note id="melody">',
  ].join('')).replace('</note>', [
    '<notations><dynamics id="nuance"><mf/></dynamics></notations>',
    '<lyric id="verse" number="2"><syllabic>single</syllabic><text>la</text><extend type="start"/></lyric>',
    '</note><forward><duration>11</duration></forward>',
  ].join('')).replace('</measure>', '</measure><measure number="A"><note id="cadence"><pitch><step>E</step><octave>4</octave></pitch>' +
    '<duration>12</duration><voice>1</voice></note></measure>'));
  const after = applyLeafScoreEdits(before, [
    { type: 'update-annotation', annotationId: 'phrase', change: { kind: 'words', text: '  C & <D>  ' } },
    { type: 'update-direction', directionId: 'phrase-group', position: { partId: 'P1', measureIndex: 1, offset: '1/3', staff: null, voice: null }, placement: 'below' },
    { type: 'delete-annotation', annotationId: 'rehearsal' },
    { type: 'update-annotation', annotationId: 'verse', change: { kind: 'lyric', verse: '3', extend: 'stop' } },
    { type: 'update-annotation', annotationId: 'speed', change: { kind: 'tempo', beat: { value: 'quarter', dots: 1 }, perMinute: '96' } },
  ]).document;
  return { before, after };
}

export async function scoreNotationDiffProjectFixture() {
  const leaf = scoreNotationDiffLeafFixture();
  const original = projectFromLeaf(leaf.before, { currentSourceId: 'native-source' });
  const editor = await createScoreOwnerEditor(original);
  const partId = inspectScoreDocument(scoreOwnerView(original)).parts[0]!.id;
  const name = 'Reading & <part>';
  const boundary = { partId, measureIndex: 1 };
  await editor.apply([
    { type: 'set-layout', layout: { id: 'reading', name, partIds: [partId], breaks: [{ ...boundary, kind: 'page' }],
      multiMeasureRests: { splitBefore: [boundary] }, hiddenWords: [{ sourceId: original.sources[0]!.id, annotationId: 'phrase' }] } },
    { type: 'set-layout', layout: { id: 'discarded', name } },
  ], editor.snapshot().revision);
  await editor.apply([{ type: 'set-project-tempo', at: '0', bpm: 108, ramp: { endAt: '2', endBpm: 144 } }], editor.snapshot().revision);
  const before = editor.snapshot();
  if (before.version !== 3 || !before.timing?.tempo?.length) throw new Error('Expected a saved project tempo');
  const updated = await createScoreOwnerEditor({ ...before, title: 'Final Trio',
    sources: [{ ...before.sources[0]!, document: scorePerformanceView(importScoreDocument(leaf.after.xml.replace('Trio', 'Source &lt;final&gt;'))) }] });
  await updated.apply([
    { type: 'set-layout', layout: { id: 'reading', name: 'Final & <part>', partIds: [partId], breaks: [],
      page: { ...DEFAULT_SCORE_PAGE, orientation: 'landscape' }, multiMeasureRests: { splitBefore: [] } } },
    { type: 'remove-layout', layoutId: 'discarded' },
    { type: 'set-layout', layout: { id: 'rehearsal', name } },
  ], updated.snapshot().revision);
  await updated.apply([{ type: 'set-project-tempo', eventId: before.timing.tempo[0]!.id, at: '1/3', bpm: 112,
    ramp: { endAt: '7/3', endBpm: 148 } }], updated.snapshot().revision);
  const after = updated.snapshot();
  if (after.version !== 3) throw new Error('Expected a score project');
  return { before, after, partId, sourceId: original.sources[0]!.id };
}

export async function scoreRepeatedTextVersions() {
  const { before: seed } = scoreVersionDiffLeafFixture();
  const text = '<direction><direction-type><words>Legato</words></direction-type></direction>';
  const leaf = importScoreDocument(seed.xml.replace('<note id="melody">', text + text + '<note id="melody">'));
  const [first, second] = inspectScoreDocument(leaf).annotations.filter(mark => mark.kind === 'words');
  const editor = await createScoreOwnerEditor(leaf);
  const layout = { id: 'text-part', name: 'Text part' };
  await editor.apply([{ type: 'set-layout', layout: { ...layout, hiddenWords: [{ annotationId: first!.id }] } }], leaf.revision);
  const before = editor.snapshot();
  await editor.apply([{ type: 'update-annotation', annotationId: first!.id, change: { kind: 'words', text: 'Dolente' } }], before.revision);
  const edited = editor.snapshot();
  await editor.apply([{ type: 'delete-annotation', annotationId: first!.id }], edited.revision);
  const deleted = editor.snapshot();
  const layoutEditor = await createScoreOwnerEditor(edited);
  await layoutEditor.apply([{ type: 'set-layout', layout }], edited.revision);
  return { before, edited, deleted, revealed: layoutEditor.snapshot(), layoutId: layout.id, untouchedId: second!.id };
}
