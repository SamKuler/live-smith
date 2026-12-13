import Fraction from 'fraction.js';
import type { OpenSheetMusicDisplay, Fraction as OsmdFraction } from 'opensheetmusicdisplay';
import type { MultiExpression } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/VoiceData/Expressions/MultiExpression.js';
import type { InstantaneousTempoExpression } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/VoiceData/Expressions/InstantaneousTempoExpression.js';
import type { PositionableAnnotation } from '../../../score/annotation-types.js';
import { tempoAddress, type ScoreEngravingSource } from './binding.js';
import type { EngravedWordOwners } from './word-engraving.js';
import { engravedHarmonyOwner } from './harmony-engraving.js';

export interface DrawnTempo { element: Element; expression: InstantaneousTempoExpression; scaleY: number }
interface Run { text: string; owner: PositionableAnnotation; ids: string[] }
type Capture = (element: Element, ids: string[]) => void;
type Tempo = Extract<PositionableAnnotation, { kind: 'tempo' }>;

function beats(time: OsmdFraction) {
  return new Fraction(time.GetExpandedNumerator(), time.Denominator).mul(4).toFraction();
}

function shift(element: Element, mark: PositionableAnnotation, unit: number, scaleY = 1) {
  if (!mark.relativeX && !mark.relativeY) return;
  const dx = (mark.relativeX ?? 0) * unit / 10, dy = -(mark.relativeY ?? 0) * unit / 10 / scaleY;
  element.setAttribute('transform', `matrix(1 0 0 1 ${dx} ${dy})`);
}

/** Native layout may collapse equal metronomes from several parts into one
 * stave modifier. Match the original expressions before sharing its drawing. */
function placeTempos(engine: OpenSheetMusicDisplay, tempoMarks: Map<string, Tempo[]>, drawn: DrawnTempo[], unit: number, capture: Capture) {
  const owners = new Map<string, { glyph: DrawnTempo; marks: Tempo[] }[]>();
  const at = (expression: InstantaneousTempoExpression) => {
    const key = beats(expression.ParentMultiTempoExpression.AbsoluteTimestamp);
    const list = owners.get(key) ?? [];
    owners.set(key, list);
    return list;
  };
  const same = (a: InstantaneousTempoExpression, b: InstantaneousTempoExpression) =>
    engine.GraphicSheet.GetCalculator['isSameMetronomeMark'](a, b);
  for (const glyph of drawn) {
    const list = at(glyph.expression);
    // Compact layout can draw the same symbol more than once at one anchor.
    if (list.some(item => same(item.glyph.expression, glyph.expression))) glyph.element.remove();
    else list.push({ glyph, marks: [] });
  }
  const indices = new Map<string, number>();
  for (const measure of engine.Sheet.SourceMeasures) for (const multi of measure.TempoExpressions) for (const { Expression } of multi.EntriesList) {
    const expression = Expression as InstantaneousTempoExpression;
    if (!expression.isMetronomeMark || !expression.printObject) continue;
    const key = tempoAddress(measure.measureListIndex, beats(multi.Timestamp), beats(multi.PlaybackTimestamp ?? multi.Timestamp));
    const i = indices.get(key) ?? 0;
    const mark = tempoMarks.get(key)?.[i];
    if (!mark) continue;
    indices.set(key, i + 1);
    at(expression).find(({ glyph }) => same(glyph.expression, expression))?.marks.push(mark);
  }
  for (const groupAtBeat of owners.values()) for (const { glyph, marks } of groupAtBeat) {
    const groups = new Map<string, Tempo[]>();
    for (const mark of marks) {
      const key = JSON.stringify([mark.relativeX ?? 0, mark.relativeY ?? 0]);
      const group = groups.get(key) ?? [];
      group.push(mark); groups.set(key, group);
    }
    const elements = [...groups.values()].map(group => ({ element: groups.size === 1 ? glyph.element : glyph.element.cloneNode(true) as Element, group }));
    if (groups.size > 1) glyph.element.replaceWith(...elements.map(copy => copy.element));
    for (const { element, group } of elements) {
      shift(element, group[0]!, unit, glyph.scaleY);
      capture(element, group.map(mark => mark.id));
    }
  }
}

/** A native label can contain several directions, each with its own formatted
 * runs and line breaks. Keep the native text origins of all unaffected runs. */
function placeWords(engine: OpenSheetMusicDisplay, element: Element, runs: Run[], unit: number, capture: Capture) {
  const first = runs[0]!.owner;
  if (runs.every(({ owner }) => (owner.relativeX ?? 0) === (first.relativeX ?? 0) && (owner.relativeY ?? 0) === (first.relativeY ?? 0))) {
    shift(element, first, unit);
    capture(element, runs.flatMap(run => run.ids));
    return;
  }
  const lines = element.querySelectorAll('text');
  const parts: Element[] = [];
  let row = 0, cursor = 0;
  for (const run of runs) {
    const part = element.cloneNode(false) as Element;
    for (const [line, content] of run.text.split(/[\r\n]+/u).entries()) {
      if (line) { row++; cursor = 0; }
      const word = content.trim();
      if (!word) continue;
      const text = lines[row]!, value = text.textContent!;
      const start = value.indexOf(word, cursor);
      const font = ['font-style','font-weight','font-size','font-family'].map(key => text.getAttribute(key)).join(' ');
      const x = text.getNumberOfChars?.() === value.length ? text.getStartPositionOfChar(start).x
        : Number(text.getAttribute('x')) + engine.EngravingRules.TextMeasurer.computeTextWidthInCssFont!(value.slice(0, start), font);
      const label = text.cloneNode(false) as SVGTextElement;
      label.setAttribute('x', String(x)); label.textContent = word; part.append(label);
      cursor = start + word.length;
    }
    shift(part, run.owner, unit);
    parts.push(part);
  }
  element.replaceWith(...parts);
  parts.forEach((part, i) => capture(part, runs[i]!.ids));
}

/** Resolve owners once for the page and for selection. All coordinates are
 * relative to OSMD's completed layout, before viewport zoom or PDF scaling. */
export function placePointLabels(engine: OpenSheetMusicDisplay, source: ScoreEngravingSource, library: typeof import('opensheetmusicdisplay'),
  wordOwners: EngravedWordOwners, tempos: DrawnTempo[], capture: Capture) {
  const unit = library.unitInPixels;
  const { byId, dynamics } = source.pointLabels;
  function place(node: Node, mark: PositionableAnnotation | undefined, ids?: string[]) {
    if (!mark || !(node instanceof Element)) return;
    shift(node, mark, unit);
    capture(node, ids ?? [mark.id]);
  }
  if (tempos.length) placeTempos(engine, source.pointLabels.tempos, tempos, unit, capture);
  for (const page of engine.GraphicSheet.MusicPages) for (const system of page.MusicSystems) for (const line of system.StaffLines) {
    for (const measure of line.Measures) for (const entry of measure.staffEntries) for (const chord of entry.graphicalChordContainers) {
      const owner = engravedHarmonyOwner(chord.GetChordSymbolContainer);
      if (owner) place(chord.GraphicalLabel.SVGNode, byId.get(owner));
    }
    for (const graphical of line.AbstractExpressions) {
      const element = graphical.Label?.SVGNode, expression = graphical.SourceExpression;
      if (!(element instanceof Element)) continue;
      if (graphical instanceof library.GraphicalInstantaneousDynamicExpression) {
        const group = dynamics.get(graphical.InstantaneousDynamic.ParentMultiExpression.numberXml);
        if (group) place(element, group.owner, group.ids);
        continue;
      }
      const multi = 'sourceMultiExpression' in graphical ? graphical.sourceMultiExpression as MultiExpression : undefined;
      const words = multi && new Set<object>([...multi.UnknownList, ...multi.MoodList]);
      const entries = multi && words ? multi.EntriesList.filter(entry => words.has(entry.expression))
        : expression ? [{ expression, prefix: '', label: graphical.Label.Label.text }] : [];
      const runs: Run[] = [];
      for (const entry of entries) {
        const run = wordOwners.get(entry.expression);
        if (!run) continue;
        const owner = byId.get(run.anchor);
        if (owner?.kind === 'words') runs.push({ text: [entry.prefix, entry.label].filter(Boolean).join(' '), owner, ids: run.ids });
      }
      if (runs.length) placeWords(engine, element, runs, unit, capture);
    }
  }
}
