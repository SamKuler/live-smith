import Fraction from 'fraction.js';
import type { GraphicalMeasure, GraphicalStaffEntry, OpenSheetMusicDisplay, StaffLine, VexFlowMeasure, VexFlowVoiceEntry } from 'opensheetmusicdisplay';
import type { PointAnnotation } from '../../../score/annotation-types.js';
import { figuredBassLines, figuredBassRoom } from '../../../score/figured-bass.js';
import { indexScoreTies, type ScoreTieIndex } from '../../../score/ties.js';
import { bassFigureSign } from '../../../score/figured-bass-input.js';
import { measureKey } from '../../../score/measure-timeline.js';
import type { ScoreEngravingSource } from './binding.js';
import type { ScoreSpacingAnchor } from './spacing-anchors.js';

type Mark = Extract<PointAnnotation, {kind: 'figured-bass'}>;
interface Segment {
  mark: Mark;
  column: number;
  offset: string;
  ends: (string | undefined)[];
  continuation: boolean;
}

/** Retain the original attack across temporary bar cuts. An extension can cover
 * several columns, while its numbers print only at the written onset. */
export function prepareFiguredBass(canonical: ScoreEngravingSource['canonical'], columns: ScoreEngravingSource['measureColumns'],
  intervals: ScoreEngravingSource['intervals'], spacing: ScoreEngravingSource['canonical'], anchors: ScoreSpacingAnchor[]): Segment[] {
  const segments: Segment[] = [];
  let ties: ScoreTieIndex | undefined;
  const marks = canonical.annotations.annotations.filter(entry => entry.view.kind === 'figured-bass');
  if (!marks.length) return segments;
  const following = new Map<import('@xmldom/xmldom').Element, Map<number, Fraction>>();
  const starts = new Map(marks.map(({ element, view }) => {
    const { partId, measureIndex, offset } = view.position;
    const bounds = columns.get(measureKey(partId, measureIndex))!;
    return [element, intervals[bounds.left]!.start.add(offset)];
  }));
  for (const line of figuredBassLines(canonical.measures)) {
    for (let i = 1; i < line.length; i++) {
      const { column, row } = line[i - 1]!;
      const ends = following.get(column) ?? new Map<number, Fraction>();
      ends.set(row, starts.get(line[i]!.column)!);
      following.set(column, ends);
    }
  }
  for (const { element, view: mark } of marks) {
    if (mark.kind !== 'figured-bass' || mark.visible === false) continue;
    const { partId, measureIndex } = mark.position;
    const bounds = columns.get(measureKey(partId, measureIndex))!;
    const start = starts.get(element)!;
    let end: Fraction | undefined;
    const ends = mark.figures.map(({ extend }, row) => {
      if (!extend) return;
      const stop = following.get(element)?.get(row);
      if (!end) {
        const note = canonical.notes.get(mark.noteId)!;
        const elapsed = new Fraction(mark.at).sub(note.view.at);
        const duration = mark.duration ?? figuredBassRoom(canonical, note, ties ??= indexScoreTies(canonical.notes.values())).sub(elapsed);
        end = start.add(duration);
      }
      return stop && stop.compare(end) > 0 ? stop : end;
    });
    for (let column = bounds.left; column < intervals.length; column++) {
      const interval = intervals[column]!;
      if (interval.end.compare(start) <= 0 || interval.end.equals(interval.start)) continue;
      const continuation = interval.start.compare(start) > 0;
      const localEnds = ends.map(to => to && to.compare(interval.start) > 0
        ? (to.compare(interval.end) > 0 ? interval.end : to).sub(interval.start).toFraction() : undefined);
      const from = continuation ? '0' : start.sub(interval.start).toFraction();
      segments.push({ mark, column, offset: from, ends: localEnds, continuation });
      if (!ends.some(to => to && to.compare(interval.end) > 0)) break;
    }
  }
  if (!segments.length) return segments;
  const measures = new Map(spacing.measures.map(measure => [measureKey(measure.partId, measure.measureIndex), measure]));
  for (const { mark, column, offset, ends } of segments) {
    const measure = measures.get(measureKey(mark.position.partId, column))!;
    const carrier = measure.entries.find(entry => entry.node.localName === 'note' && entry.after.compare(entry.before) > 0);
    if (!carrier) continue;
    for (const at of new Set([offset, ...ends])) if (at) anchors.push({ measure, offset: new Fraction(at), staff: mark.position.staff ?? 1,
      carrier: carrier.node as ScoreSpacingAnchor['carrier'], after: carrier.after });
  }
  return segments;
}

const family = 'Times New Roman, serif';
const ns = 'http://www.w3.org/2000/svg';
function measureStack(engine: OpenSheetMusicDisplay, segment: Segment, scale: number, unit: number) {
  const { mark, continuation } = segment;
  const font = 1.58 * scale, leading = 1.53 * scale;
  const width = (text: string) => text ? engine.EngravingRules.TextMeasurer.computeTextWidthInCssFont!(text, `${font * unit}px ${family}`) / unit : 0;
  const rows = mark.figures.map((figure, i) => {
    const before = bassFigureSign(figure.prefix ?? ''), after = bassFigureSign(figure.suffix ?? '');
    const strike = !continuation && figure.number && ['slash', 'back-slash', 'vertical'].includes(figure.suffix ?? '') ? figure.suffix : undefined;
    const text = continuation ? '' : before + (figure.number ?? '') + (strike ? '' : after);
    const number = width(figure.number ?? '');
    const left = text && figure.number ? width(before) + number / 2 : width(text) / 2;
    const dx = !strike || strike === 'vertical' ? 0 : number * .57;
    return { text, left, right: width(text) - left, strike, dx, extend: segment.ends[i] };
  });
  const parentheses = mark.parentheses && !continuation, inset = parentheses ? .55 * scale : 0;
  const left = Math.max(0, ...rows.map(row => Math.max(row.left, row.dx))) + inset;
  const right = Math.max(0, ...rows.map(row => Math.max(row.right, row.dx))) + inset;
  const extend = rows.some(row => row.extend);
  return { segment, scale, font, leading, rows, parentheses, left, right, extend, height: leading * rows.length };
}
type Stack = ReturnType<typeof measureStack> & {
  measure: GraphicalMeasure;
  entry: GraphicalStaffEntry | undefined;
  ends: (GraphicalStaffEntry | undefined)[];
};
type Placed = Stack & { x: number; y: number; to: number; stops: number[] };

function center(entry: GraphicalStaffEntry, unit: number) {
  const measure = entry.parentMeasure as VexFlowMeasure;
  const voice = entry.graphicalVoiceEntries.find(voice => !voice.parentVoiceEntry?.IsGrace) as VexFlowVoiceEntry;
  // A centered measure rest still owns its first beat. Its visual displacement
  // must not move that change past a later column on the same rest.
  const note = voice.vfStaveNote;
  return measure.PositionAndShape.RelativePosition.x + (note.getCenterGlyphX() - note.getCenterXShift() - measure.getVFStave().getX()) / unit;
}

/** Place each side on a common baseline once lyrics and dynamics have reserved
 * their ink. Simultaneous stacks from different voices occupy separate rows. */
function placeStacks(line: StaffLine, stacks: Map<GraphicalMeasure, Stack[]>, unit: number) {
  const profile = line.SkyBottomLineCalculator, placed: Placed[] = [];
  const items = line.Measures.flatMap(measure => stacks.get(measure) ?? []);
  for (const above of [false, true]) {
    const side = items.filter(stack => (stack.segment.mark.placement === 'above') === above);
    if (!side.length) continue;
    const ranges = side.map(stack => {
      const { measure, entry } = stack, box = measure.PositionAndShape;
      // A line can enter a measure before any voice plays. Across a system
      // break it resumes immediately after the clef and opening instructions.
      const carried = stack.segment.continuation || !stack.left && stack.segment.offset === '0';
      const inset = measure === line.Measures[0] ? measure.beginInstructionsWidth : 0;
      const x = carried || !entry ? box.RelativePosition.x + inset : center(entry, unit);
      const stops = stack.rows.map((row, i) => {
        if (!row.extend) return x + stack.right;
        const end = stack.ends[i];
        const next = end && stacks.get(measure)?.find(other => other.entry === end &&
          other.segment.mark.position.voice === stack.segment.mark.position.voice && (other.segment.mark.placement === 'above') === above);
        const boundary = end ? center(end, unit) : box.RelativePosition.x + box.Size.width;
        const gap = !end || next && !next.left ? 0 : .3 * stack.scale;
        return Math.max(x + stack.right + .85 * stack.scale, boundary - (next?.left ?? 0) - gap);
      });
      return { ...stack, x, stops, to: Math.max(x + stack.right, ...stops) };
    });
    const edge = (value: typeof ranges[number]) => above ? -profile.getSkyLineMinInRange(value.x - value.left, value.to)
      : profile.getBottomLineMaxInRange(value.x - value.left, value.to);
    const shared = Math.max(...ranges.map(edge));
    // Keep a voice on the same baseline when an overlapping voice ends.
    const voices = new Map<string | null, typeof ranges>();
    for (const range of ranges) {
      const key = range.segment.mark.position.voice;
      const row = voices.get(key) ?? [];
      row.push(range); voices.set(key, row);
    }
    const occupied: { left: number; right: number; far: number }[] = [];
    for (const row of voices.values()) {
      const left = Math.min(...row.map(range => range.x - range.left)), right = Math.max(...row.map(range => range.to));
      const overlap = occupied.filter(other => other.left < right && other.right > left);
      const top = Math.max(shared, ...overlap.map(other => other.far)) + .55 * Math.max(...row.map(range => range.scale));
      const far = top + Math.max(...row.map(range => range.height));
      occupied.push({ left, right, far });
      for (const range of row) {
        if (above) profile.updateSkyLineInRange(range.x - range.left, range.to, -far);
        else profile.updateBottomLineInRange(range.x - range.left, range.to, top + range.height);
        placed.push({ ...range, y: above ? -far : top });
      }
    }
  }
  return placed;
}

function drawStack(stack: Placed, color: string, unit: number, interactive: boolean) {
  const { measure, segment, scale, left, right, leading, rows, height, parentheses } = stack;
  const origin = measure.ParentStaffLine.PositionAndShape.AbsolutePosition;
  // A carried extension stays anchored to its barline. Only its opening
  // segment starts at the shifted figure, and all segments share the baseline.
  const dx = segment.continuation ? 0 : (segment.mark.relativeX ?? 0) / 10;
  const x = (origin.x + stack.x + dx) * unit, y = (origin.y + stack.y - (segment.mark.relativeY ?? 0) / 10) * unit;
  const to = (origin.x + Math.max(stack.x + dx + right, ...stack.stops.filter((_, i) => rows[i]!.extend))) * unit;
  const group = document.createElementNS(ns, 'g');
  group.classList.add('score-figured-bass');
  function add(name: 'text' | 'path' | 'line' | 'rect', attrs: Record<string, string | number>) {
    const node = document.createElementNS(ns, name);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    group.append(node);
    return node;
  }
  if (interactive) add('rect', { x: x - left * unit, y, width: to - x + left * unit, height: height * unit,
    fill: 'none', stroke: 'none', 'pointer-events': 'all' });
  const stroke = { stroke: color, 'stroke-width': .085 * scale * unit, fill: 'none' };
  if (parentheses) {
    const h = height * unit, inset = .48 * scale * unit;
    for (const [edge, delta] of [[x - left * unit + inset, -inset], [x + right * unit - inset, inset]] as const)
      add('path', { ...stroke, d: `M${edge} ${y} c${delta} ${h / 4} ${delta} ${h * .75} 0 ${h}` });
  }
  for (const [index, row] of rows.entries()) {
    const mid = y + (index + .5) * leading * unit;
    if (row.text) add('text', { x: x - row.left * unit, y: mid + .34 * stack.font * unit, 'font-size': stack.font * unit + 'px',
      'font-family': family, fill: color }).textContent = row.text;
    if (row.strike) {
      const dy = (row.strike === 'back-slash' ? -1 : 1) * .445 * stack.font * unit;
      add('line', { ...stroke, x1: x - row.dx * unit, x2: x + row.dx * unit, y1: mid + dy, y2: mid - dy });
    }
    if (row.extend) {
      const start = parentheses ? right : Math.max(row.right, row.dx);
      const x1 = x + (start ? start + .16 * scale : 0) * unit, x2 = (origin.x + stack.stops[index]!) * unit;
      if (x2 > x1) add('line', { ...stroke, x1, x2, y1: mid, y2: mid });
    }
  }
  measure.getSVGGElement().parentNode!.appendChild(group);
  return { element: group, ids: [segment.mark.id] };
}

export function installFiguredBass(engine: OpenSheetMusicDisplay, source: ScoreEngravingSource, unit: number) {
  const calculator = engine.GraphicSheet.GetCalculator, borders = calculator['updateStaffLineBorders'];
  const stacks = new Map<GraphicalMeasure, Stack[]>(), widths = new Map<GraphicalStaffEntry, { left: number; right: number }>();
  for (const segment of source.figuredBass) {
    const { partId, staff } = segment.mark.position;
    const measure = engine.GraphicSheet.MeasureList[segment.column]?.find(m => m?.ParentStaff.ParentInstrument.IdString === partId && m.ParentStaff.Id === (staff ?? 1));
    if (!measure?.isVisible()) continue;
    const at = (beat: string) => measure.staffEntries.find(entry => {
      const time = entry.relInMeasureTimestamp;
      return new Fraction(time.GetExpandedNumerator(), time.Denominator).mul(4).equals(beat);
    });
    const entry = at(segment.offset);
    if (!entry && !segment.continuation) continue;
    const scale = source.staffScales.get(JSON.stringify([partId, staff ?? 1, segment.column])) ?? 1;
    const stack = measureStack(engine, segment, scale, unit);
    const values = stacks.get(measure) ?? [];
    values.push({ ...stack, measure, entry, ends: segment.ends.map(end => end ? at(end) : undefined) });
    stacks.set(measure, values);
    if (!entry || segment.continuation) continue;
    const width = widths.get(entry);
    widths.set(entry, { left: Math.max(width?.left ?? 0, stack.left), right: Math.max(width?.right ?? 0, stack.right + (stack.extend ? scale : 0)) });
  }
  const placed = new Map<StaffLine, Placed[]>();
  calculator['updateStaffLineBorders'] = function(line) {
    const values = placeStacks(line, stacks, unit);
    if (values.length) placed.set(line, values);
    borders.call(this, line);
  };
  return {
    widths,
    restore() { calculator['updateStaffLineBorders'] = borders; },
    draw(interactive: boolean) {
      const lines = engine.GraphicSheet.MusicPages.flatMap(page => page.MusicSystems.flatMap(system => system.StaffLines));
      return lines.flatMap(line => placed.get(line) ?? []).map(stack => drawStack(stack, engine.EngravingRules.DefaultColorMusic, unit, interactive));
    },
  };
}
