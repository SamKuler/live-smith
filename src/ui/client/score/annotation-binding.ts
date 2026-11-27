import type { MultiExpression } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/VoiceData/Expressions/MultiExpression.js';
import type { MultiTempoExpression } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/VoiceData/Expressions/MultiTempoExpression.js';
import type { AbstractExpression } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/VoiceData/Expressions/AbstractExpression.js';
import type { InstantaneousTempoExpression } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/VoiceData/Expressions/InstantaneousTempoExpression.js';
import Fraction from 'fraction.js';
import type { Fraction as OsmdFraction, OpenSheetMusicDisplay, Note } from 'opensheetmusicdisplay';
import type { ScoreAnnotation } from '../../../score/annotation-types.js';
import { NOTE_SPANS, type NoteMark } from '../../../score/symbol-types.js';
import type { ScoreEngravingSource, ScoreHeadBinding } from './binding.js';
import type { DrawnExpression, EngravingGlyph } from './engraving-ownership.js';

export interface AnnotationGlyph { element: SVGElement; ids: string[] }
export interface AnnotationBindings { glyphs: AnnotationGlyph[]; unrendered: string[]; unresolved: string[] }
const beats = (value: OsmdFraction) => new Fraction(value.GetExpandedNumerator(), value.Denominator).mul(4).toFraction();

// Native variants from OSMD's VexFlowConverter. Several MusicXML shapes share one native glyph.
const articulationMarks: ReadonlyMap<string, readonly NoteMark['type'][]> = new Map([
  ['a@a', ['fermata']], ['a@u', ['fermata']], ['abr', ['breath-mark']], ['a|', ['up-bow']],
  ['am', ['down-bow']], ['ah', ['harmonic', 'open-string']], ['ao', ['snap-pizzicato']],
]);
const ornamentSymbols: ReadonlyMap<string, Extract<NoteMark, { type: 'ornament' }>['symbol']> = new Map([
  ['tr', 'trill-mark'], ['turn', 'turn'], ['turn_inverted', 'inverted-turn'],
  ['turn:delayed', 'delayed-turn'], ['turn_inverted:delayed', 'delayed-inverted-turn'],
  ['mordent', 'inverted-mordent'], ['mordent_inverted', 'mordent'],
]);
function matchesNoteMark(mark: NoteMark, glyph: EngravingGlyph, category: string) {
  const modifier = glyph.modifier;
  if (category === 'articulations' && modifier?.type !== undefined) return articulationMarks.get(modifier.type)?.includes(mark.type) ?? false;
  if (category === 'ornaments' && modifier?.type !== undefined) {
    return mark.type === 'ornament' && ornamentSymbols.get(modifier.type + (modifier.delayed ? ':delayed' : '')) === mark.symbol;
  }
  if (['fermata', 'breath-mark', 'caesura', 'up-bow', 'down-bow', 'open-string', 'snap-pizzicato', 'harmonic'].includes(mark.type)) return category.includes('articulation');
  if (mark.type === 'ornament') return category.includes('ornament');
  if (mark.type === 'fingering' || mark.type === 'pluck') return category.includes('fret') || category.includes('finger');
  return category.includes(mark.type);
}

/** OSMD source objects establish location; ambiguous source merges retain every canonical candidate. */
export function bindScoreAnnotations(engine: OpenSheetMusicDisplay, source: ScoreEngravingSource, heads: readonly ScoreHeadBinding[], expressions: readonly DrawnExpression[], container: HTMLElement, library: typeof import('opensheetmusicdisplay'), drawn: readonly EngravingGlyph[] = []): AnnotationBindings {
  const annotations = source.index.annotations, glyphs = new Map<Element, Set<string>>();
  const noteIds = new Map<Note, string>(heads.map(head => [head.sourceNote, head.note.id]));
  function add(element: Node | undefined, candidates: readonly ScoreAnnotation[]) {
    if (!(element instanceof Element) || !container.contains(element) || !candidates.length) return;
    const ids = glyphs.get(element) ?? new Set<string>(); for (const candidate of candidates) ids.add(candidate.id); glyphs.set(element, ids);
  }
  function at(part: string | undefined, measure: number, offset: string, staff: number | undefined) {
    const interval = source.intervals[measure]; if (!interval) return [];
    const shared = interval.start.add(offset);
    return annotations.filter(value => {
      if (part && value.position.partId !== part || value.position.staff !== null && staff !== undefined && value.position.staff !== staff) return false;
      const owner = source.timeline.measureMap.get(JSON.stringify([value.position.partId, value.position.measureIndex]));
      const bounds = source.measureColumns.get(JSON.stringify([value.position.partId, value.position.measureIndex]));
      return !!owner && !!bounds && measure >= bounds.left && measure <= bounds.right && source.timeline.start(owner).add(value.position.offset).equals(shared);
    });
  }
  function expressionAt(multi: MultiExpression | MultiTempoExpression, part?: string, staff?: number) {
    return at(part, multi.SourceMeasureParent.measureListIndex, beats(multi.Timestamp), staff);
  }
  function tempoCandidates(expression: InstantaneousTempoExpression, part?: string) {
    const candidates = expressionAt(expression.ParentMultiTempoExpression, part, expression.StaffNumber);
    return candidates.filter(value => value.kind === 'tempo' && (!value.value || value.value.beat.value === expression.beatUnit && value.value.beat.dots === expression.dotCount && Number(value.value.perMinute) === expression.TempoInBpm) );
  }
  const byId = new Map(annotations.map(value => [value.id, value]));
  for (const glyph of expressions) {
    if ('tremolo' in glyph) {
      const start = noteIds.get(glyph.tremolo.startNote), end = noteIds.get(glyph.tremolo.stopNote);
      add(glyph.element, annotations.filter(value => value.kind === 'paired-tremolo'
        && 'noteId' in value.start && 'noteId' in value.end && value.start.noteId === start && value.end.noteId === end));
      continue;
    }
    const candidates = 'expression' in glyph ? tempoCandidates(glyph.expression) : glyph.ids.flatMap(id => byId.get(id) ?? []);
    add(glyph.element, candidates);
  }
  for (const glyph of drawn) {
    if (glyph.kind === 'tuplet') continue;
    const ids = new Set(glyph.heads.flatMap(owner => heads.filter(head => head.graphical.vfnote[0] === owner.note && head.graphical.vfnoteIndex === owner.index).map(head => head.note.id)));
    if (glyph.kind === 'tie') {
      const kinds: readonly string[] = glyph.noteSpan ? [glyph.noteSpan] : NOTE_SPANS;
      add(glyph.element, annotations.filter(value => kinds.includes(value.kind) && 'endpoints' in value
        && 'noteId' in value.start && 'noteId' in value.end && ids.has(value.start.noteId) && ids.has(value.end.noteId)));
      continue;
    }
    const category = glyph.category?.toLowerCase() ?? '';
    add(glyph.element, annotations.filter(value => {
      if (value.kind === 'dynamics') return value.owner.kind === 'note' && ids.has(value.owner.noteId) && category.includes('dynamic');
      if (value.kind !== 'note-mark' || !ids.has(value.noteId) || !value.mark) return false;
      return matchesNoteMark(value.mark, glyph, category);
    }));
  }
  for (const page of engine.GraphicSheet.MusicPages) for (const system of page.MusicSystems) for (const line of system.StaffLines) {
    const staff = line.ParentStaff.Id, part = line.ParentStaff.ParentInstrument.IdString;
    for (const measure of line.Measures) for (const entry of measure.staffEntries) {
      for (const lyric of entry.LyricsEntries) {
        const ids = new Set(lyric.LyricsEntry.Parent.Notes.flatMap(note => noteIds.has(note) ? [noteIds.get(note)!] : []));
        add(lyric.GraphicalLabel.SVGNode, annotations.filter(value => value.kind === 'lyric' && ids.has(value.noteId) && value.verse === lyric.LyricsEntry.VerseNumber));
      }
      for (const harmony of entry.graphicalChordContainers) {
        const chord = harmony.GetChordSymbolContainer;
        const candidates = at(part, measure.parentSourceMeasure.measureListIndex, beats(entry.relInMeasureTimestamp), staff).filter(value => value.kind === 'harmony');
        const matched = candidates.filter(value => value.kind === 'harmony' && value.chords.some(value => value.root && chord.RootPitch
          && value.root.step === library.Pitch.getNoteEnumString(chord.RootPitch.FundamentalNote) && value.root.alter === chord.RootPitch.AccidentalHalfTones
          && value.kind.replaceAll('-', '') === library.ChordSymbolEnum[chord.ChordKind]
          && (value.bass ? chord.BassPitch && value.bass.step === library.Pitch.getNoteEnumString(chord.BassPitch.FundamentalNote) && value.bass.alter === chord.BassPitch.AccidentalHalfTones : !chord.BassPitch)
          && JSON.stringify(value.degrees) === JSON.stringify(chord.ChordDegrees.map(degree => ({ value: degree.value, alter: library.Pitch.HalfTonesFromAccidental(degree.alteration), type: library.ChordDegreeText[degree.text] })))));
        add(harmony.GraphicalLabel.SVGNode, matched.length ? matched : candidates);
      }
    }
    for (const slur of line.GraphicalSlurs) {
      const start = noteIds.get(slur.slur.StartNote), end = noteIds.get(slur.slur.EndNote);
      if (!start || !end) continue;
      add(slur.SVGElement, annotations.filter(value => value.kind === 'slur' && 'noteId' in value.start && value.start.noteId === start && 'noteId' in value.end && value.end.noteId === end));
    }
    for (const graphical of line.AbstractExpressions) {
      if (graphical instanceof library.GraphicalContinuousDynamicExpression && !graphical.IsVerbal) {
        const dynamic = graphical.ContinuousDynamic;
        if (!dynamic.StartMultiExpression || !dynamic.EndMultiExpression) continue;
        const start = beats(dynamic.StartMultiExpression.AbsoluteTimestamp);
        const candidates = annotations.filter(value => value.kind === 'wedge' && value.position.partId === part && value.number === dynamic.NumberXml && (() => { const owner = source.timeline.measureMap.get(JSON.stringify([value.position.partId, value.position.measureIndex])); return owner && source.timeline.start(owner).add(value.position.offset).equals(start); })() && (value.position.staff === null || value.position.staff === dynamic.StaffNumber));
        // OSMD may anchor a stop after a long note to that note's onset. The source start still owns all its system segments.
        for (const line of graphical.Lines) add(line.SVGElement, candidates);
        continue;
      }
      const expression = graphical.SourceExpression as AbstractExpression & { ParentMultiExpression?: MultiExpression; ParentMultiTempoExpression?: MultiTempoExpression };
      const unknown = 'sourceMultiExpression' in graphical ? graphical.sourceMultiExpression as MultiExpression : undefined;
      const multi = unknown ?? expression?.ParentMultiExpression ?? expression?.ParentMultiTempoExpression;
      if (!multi) continue;
      let candidates = expressionAt(multi, part, staff).filter(value => ['words', 'dynamics', 'tempo'].includes(value.kind));
      if (expression && 'isMetronomeMark' in expression && expression.isMetronomeMark) candidates = tempoCandidates(expression as InstantaneousTempoExpression, part);
      // Words may be reclassified as dynamics or tempo, and adjacent words may share one label.
      if (graphical instanceof library.GraphicalInstantaneousDynamicExpression) {
        const text = graphical.Label?.Label.text;
        const matched = candidates.filter(value => value.kind === 'words' || value.kind === 'dynamics' && value.marks.map(mark => 'symbol' in mark ? mark.symbol : mark.text).join('') === text);
        if (matched.length) candidates = matched;
      }
      if (!(graphical instanceof library.GraphicalInstantaneousDynamicExpression) && !(expression && 'isMetronomeMark' in expression && expression.isMetronomeMark)) candidates = candidates.filter(value => value.kind === 'words');
      add(graphical.Label?.SVGNode, candidates);
    }
  }
  const present = new Set([...glyphs.values()].flatMap(ids => [...ids]));
  return { glyphs: [...glyphs].map(([element, ids]) => ({ element: element as SVGElement, ids: [...ids] })), unrendered: annotations.filter(value => !present.has(value.id)).map(value => value.id), unresolved: annotations.filter(value => value.kind === 'endpoint' || value.diagnostics.some(value => value.code === 'duplicate-id')).map(value => value.id) };
}
