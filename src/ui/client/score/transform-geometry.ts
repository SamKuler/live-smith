import Fraction from 'fraction.js';
import type { GraphicalMeasure, OpenSheetMusicDisplay, StaffLine } from 'opensheetmusicdisplay';
import { parseMusicXml, child, childElements, childText } from '../../../score/xml.js';
import type { WrittenPitch } from '../../../score/types.js';
import type { ScoreEngravingSource, ScoreHeadBinding } from './binding.js';
import type { ScoreTransformDrop, ScoreTransformPreview, ScoreTransformTicket } from './workspace.js';

type Library = typeof import('opensheetmusicdisplay');
type Row = { svg: SVGSVGElement; measure: GraphicalMeasure; line: StaffLine; partId: string; staff: number; measureIndex: number; left: number; right: number; top: number; bottom: number };
const fraction = (value: import('opensheetmusicdisplay').Fraction) => new Fraction(value.GetExpandedNumerator(), value.Denominator).mul(4);

/** OSMD supplies geometry and local source time; canonical measures supply the actual duration. */
export function createTransformGeometry(renderer: OpenSheetMusicDisplay, source: ScoreEngravingSource, bindings: readonly ScoreHeadBinding[], library: Library) {
  const rows: Row[] = [], layers: SVGElement[] = [];
  const unsafePitch = new Set<string>();
  for (const part of childElements(parseMusicXml(source.xml).documentElement!, 'part')) for (const measure of childElements(part, 'measure')) for (const direction of childElements(measure, 'direction')) {
    if (childElements(direction, 'direction-type').some(type => child(type, 'octave-shift'))) unsafePitch.add(JSON.stringify([part.getAttribute('id'), Number(childText(direction, 'staff') ?? 1)]));
  }
  for (const [pageIndex, page] of renderer.GraphicSheet.MusicPages.entries()) {
    const backend = renderer.Drawer.Backends[pageIndex];
    const svg = (backend as typeof backend & { getSvgElement(): SVGSVGElement }).getSvgElement();
    const lines = page.MusicSystems.flatMap(system => system.StaffLines).sort((a, b) => a.PositionAndShape.AbsolutePosition.y - b.PositionAndShape.AbsolutePosition.y);
    for (const [lineIndex, line] of lines.entries()) {
      const y = line.PositionAndShape.AbsolutePosition.y, coreBottom = y + line.StaffHeight;
      const heads = bindings.filter(binding => binding.graphical.parentVoiceEntry.parentStaffEntry.parentMeasure.ParentStaffLine === line).map(binding => {
        const rect = binding.element.getBoundingClientRect(), center = binding.graphical.PositionAndShape.AbsolutePosition.y;
        const top = rect.height ? point(svg, rect.x + rect.width / 2, rect.top)?.y : undefined;
        const bottom = rect.height ? point(svg, rect.x + rect.width / 2, rect.bottom)?.y : undefined;
        return { top: top ?? center, bottom: bottom ?? center };
      });
      const previous = lines[lineIndex - 1], next = lines[lineIndex + 1];
      const top = Math.max(Math.min(y, ...heads.map(head => head.top)) - .5, previous ? (previous.PositionAndShape.AbsolutePosition.y + previous.StaffHeight + y) / 2 : -Infinity);
      const bottom = Math.min(Math.max(coreBottom, ...heads.map(head => head.bottom)) + .5, next ? (coreBottom + next.PositionAndShape.AbsolutePosition.y) / 2 : Infinity);
      for (const measure of line.Measures) {
        if (measure.IsExtraGraphicalMeasure || !measure.parentSourceMeasure) continue;
        const box = measure.PositionAndShape, x = box.AbsolutePosition.x;
        rows.push({ svg, measure, line, partId: measure.ParentStaff.ParentInstrument.IdString, staff: measure.ParentStaff.Id, measureIndex: measure.parentSourceMeasure.measureListIndex, left: x + box.BorderLeft, right: x + box.BorderRight, top, bottom });
      }
    }
  }
  function span(row: Row) { const interval = source.intervals[row.measureIndex]!; return interval.end.sub(interval.start); }
  function anchors(row: Row) {
    const duration = span(row), measure = row.measure;
    const entries = measure.hasOnlyRests ? [] : measure.staffEntries.filter(entry => renderer.GraphicSheet.isReliableCursorXAnchor(entry));
    const points = entries.map(entry => ({ time: fraction(entry.relInMeasureTimestamp), x: entry.PositionAndShape.AbsolutePosition.x })).filter(point => point.time.compare(0) >= 0 && point.time.compare(duration) <= 0 && point.x >= row.left && point.x <= row.right);
    const byTime = new Map(points.map(point => [point.time.toFraction(), point]));
    const left = Math.min(row.right, measure.PositionAndShape.AbsolutePosition.x + measure.beginInstructionsWidth), right = row.right - measure.endInstructionsWidth;
    const boundaries = [{ time: new Fraction(0), x: left }, { time: duration, x: right }];
    if (right <= left) return [];
    for (const boundary of boundaries) if (!byTime.has(boundary.time.toFraction())) byTime.set(boundary.time.toFraction(), boundary);
    const result = [...byTime.values()].sort((a, b) => a.time.compare(b.time));
    return result.some((point, i) => i > 0 && point.x <= result[i - 1]!.x) ? boundaries : result;
  }
  function xAt(row: Row, time: Fraction): number | undefined {
    const points = anchors(row); if (points.length < 2) return;
    const next = Math.max(1, points.findIndex(point => point.time.compare(time) >= 0));
    const left = points[next - 1]!, right = points[next]!;
    return left.x + (right.x - left.x) * time.sub(left.time).div(right.time.sub(left.time)).valueOf();
  }
  function point(svg: SVGSVGElement, clientX: number, clientY: number) {
    const ctm = svg.getScreenCTM(); if (!ctm) return;
    const input = svg.createSVGPoint(); input.x = clientX; input.y = clientY;
    const value = input.matrixTransform(ctm.inverse()); return { x: value.x / library.unitInPixels, y: value.y / library.unitInPixels };
  }
  function activeClef(row: Row, offset: Fraction) {
    let clef = row.measure.InitiallyActiveClef;
    const staffEntries = row.measure.parentSourceMeasure.VerticalSourceStaffEntryContainers.flatMap(container => container.StaffEntries.filter(entry => entry?.ParentStaff === row.measure.ParentStaff).map(entry => ({ entry: entry!, time: fraction(container.Timestamp) })));
    for (const { entry, time } of staffEntries) if (time.compare(offset) <= 0) for (const instruction of entry.Instructions) if (instruction instanceof library.ClefInstruction) clef = instruction;
    return clef;
  }
  function written(row: Row, offset: Fraction, y: number, alter: number): WrittenPitch | undefined {
    if (row.measure.isTabMeasure || unsafePitch.has(JSON.stringify([row.partId, row.staff]))) return;
    const clef = activeClef(row, offset);
    if (!clef || ![library.ClefEnum.G, library.ClefEnum.F, library.ClefEnum.C].includes(clef.ClefType)) return;
    const k = Math.round(2 * (clef.ReferenceCyPosition - (y - row.line.PositionAndShape.AbsolutePosition.y)));
    const [letter, carry] = library.Pitch.lineShiftFromNoteEnum(library.NoteEnum.C, k % 7);
    const octave = clef.ClefPitch.Octave + library.Pitch.OctaveXmlDifference + Math.trunc(k / 7) + carry;
    if (octave < 0 || octave > 9) return;
    return { step: library.Pitch.getNoteEnumString(letter) as WrittenPitch['step'], octave, ...(alter ? { alter } : {}) };
  }
  function rowFor(partId: string, staff: number, at: Fraction, measureIndex?: number) {
    const bounds = measureIndex === undefined ? undefined : source.measureColumns.get(JSON.stringify([partId, measureIndex]));
    const eligible = (row: Row) => row.partId === partId && row.staff === staff && (!bounds || row.measureIndex >= bounds.left && row.measureIndex <= bounds.right);
    return rows.find(row => {
      const interval = source.intervals[row.measureIndex]!;
      return eligible(row) && at.compare(interval.start) >= 0 && at.compare(interval.end) < 0;
    }) ?? rows.find(row => eligible(row) && source.intervals[row.measureIndex]!.start.equals(at) && source.intervals[row.measureIndex]!.end.equals(at))
      ?? rows.findLast(row => eligible(row) && source.intervals[row.measureIndex]!.end.equals(at));
  }
  function yFor(row: Row, offset: Fraction, pitch?: WrittenPitch) {
    if (!pitch || row.measure.isTabMeasure || unsafePitch.has(JSON.stringify([row.partId, row.staff]))) return;
    const clef = activeClef(row, offset);
    if (!clef || ![library.ClefEnum.G, library.ClefEnum.F, library.ClefEnum.C].includes(clef.ClefType)) return;
    const step = ['C', 'D', 'E', 'F', 'G', 'A', 'B'].indexOf(pitch.step);
    return row.line.PositionAndShape.AbsolutePosition.y + clef.ReferenceCyPosition - ((pitch.octave - clef.ClefPitch.Octave - library.Pitch.OctaveXmlDifference) * 7 + step) / 2;
  }
  function clear() { for (const layer of layers) layer.remove(); layers.length = 0; }
  function paint(preview: ScoreTransformPreview) {
    clear();
    for (const projected of preview.notes) {
      const at = new Fraction(projected.sharedAt), row = rowFor(projected.position.partId, projected.position.staff, at, 'measureIndex' in projected.position ? projected.position.measureIndex : undefined); if (!row) continue;
      const offset = at.sub(source.intervals[row.measureIndex]!.start), x = xAt(row, offset); if (x === undefined) continue;
      const layer = document.createElementNS('http://www.w3.org/2000/svg', 'g'); layer.classList.add('score-transform-preview'); layer.setAttribute('aria-hidden', 'true');
      const y = yFor(row, offset, projected.pitch);
      const marker = document.createElementNS(layer.namespaceURI, y === undefined ? 'line' : 'ellipse');
      if (y === undefined) { marker.setAttribute('x1', String(x * library.unitInPixels)); marker.setAttribute('x2', String(x * library.unitInPixels)); marker.setAttribute('y1', String(row.line.PositionAndShape.AbsolutePosition.y * library.unitInPixels)); marker.setAttribute('y2', String((row.line.PositionAndShape.AbsolutePosition.y + row.line.StaffHeight) * library.unitInPixels)); }
      else { marker.setAttribute('cx', String(x * library.unitInPixels)); marker.setAttribute('cy', String(y * library.unitInPixels)); marker.setAttribute('rx', '6'); marker.setAttribute('ry', '4'); }
      layer.append(marker); row.svg.append(layer); layers.push(layer);
    }
    const target = preview.notes.find(note => note.position === preview.target) ?? preview.notes.find(note => note.sourceNoteId === activeAnchor);
    if (!target) return;
    const at = new Fraction(target.sharedAt), row = rowFor(preview.target.partId, preview.target.staff, at, 'measureIndex' in preview.target ? preview.target.measureIndex : undefined); if (!row) return;
    const interval = source.intervals[row.measureIndex]!, duration = span(row), snap = new Fraction(activeSnap);
    const place = source.timeline.locate(row.partId, interval.start), origin = place.kind === 'measure' ? source.timeline.start(place.measure) : place.before ? source.timeline.start(place.before) : place.start;
    let first = interval.start.sub(origin).div(snap).ceil().mul(snap).add(origin).sub(interval.start);
    const grid = document.createElementNS('http://www.w3.org/2000/svg', 'g'); grid.classList.add('score-transform-grid'); grid.setAttribute('aria-hidden', 'true');
    for (let offset = first; offset.compare(duration) <= 0; offset = offset.add(snap)) {
      const x = xAt(row, offset); if (x === undefined) continue;
      const line = document.createElementNS(grid.namespaceURI, 'line'); line.setAttribute('x1', String(x * library.unitInPixels)); line.setAttribute('x2', String(x * library.unitInPixels)); line.setAttribute('y1', String(row.line.PositionAndShape.AbsolutePosition.y * library.unitInPixels)); line.setAttribute('y2', String((row.line.PositionAndShape.AbsolutePosition.y + row.line.StaffHeight) * library.unitInPixels));
      if (interval.start.add(offset).equals(at)) line.classList.add('score-transform-target'); grid.append(line);
    }
    row.svg.append(grid); layers.push(grid);
  }
  let activeSnap = '1', activeAnchor = '';
  return {
    clear, paint,
    drop(ticket: ScoreTransformTicket, binding: ScoreHeadBinding, clientX: number, clientY: number, vertical: boolean): ScoreTransformDrop | undefined {
      activeSnap = ticket.snap; activeAnchor = ticket.anchorNoteId;
      for (const row of rows) {
        const p = point(row.svg, clientX, clientY); if (!p || p.x < row.left || p.x > row.right || p.y < row.top - 1e-6 || p.y > row.bottom + 1e-6) continue;
        if (!vertical && (row.partId !== binding.note.partId || row.staff !== binding.note.staff)) continue;
        const interval = source.intervals[row.measureIndex]!, duration = span(row), snap = new Fraction(ticket.snap);
        const place = source.timeline.locate(row.partId, interval.start), origin = place.kind === 'measure' ? source.timeline.start(place.measure) : place.before ? source.timeline.start(place.before) : place.start;
        const first = interval.start.sub(origin).div(snap).ceil().mul(snap).add(origin).sub(interval.start);
        let best: { offset: Fraction; distance: number } | undefined;
        for (let offset = first; offset.compare(duration) <= 0; offset = offset.add(snap)) {
          const x = xAt(row, offset); if (x === undefined) continue;
          const distance = Math.abs(p.x - x); if (!best || distance < best.distance) best = { offset, distance };
        }
        if (!best) return;
        const sameSystem = row.line.ParentMusicSystem === binding.graphical.parentVoiceEntry.parentStaffEntry.parentMeasure.ParentStaffLine.ParentMusicSystem;
        const pitch = vertical && sameSystem && binding.note.pitch ? written(row, best.offset, p.y, binding.note.pitch.alter ?? 0) : undefined;
        return { partId: row.partId, sharedAt: interval.start.add(best.offset).toFraction(), staff: row.staff, ...(pitch ? { writtenPitch: pitch } : {}), pitchIntent: pitch ? 'written' : 'preserve' };
      }
    },
  };
}
