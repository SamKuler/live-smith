import Fraction from 'fraction.js';
import type { OpenSheetMusicDisplay, StaffLine, VexFlowMeasure } from 'opensheetmusicdisplay';
import { contextAt } from '../../../score/index.js';
import { entryNotePitch, fretForPitch } from '../../../score/note-input-pitch.js';
import type { WrittenPitch, ScoreNoteInput, ScorePosition } from '../../../score/types.js';
import type { ScoreEngravingSource, ScoreHeadBinding } from './binding.js';
import type { ScoreEntryControls, ScoreEntryTarget, ScoreTransformDrop, ScoreTransformPreview, ScoreTransformTicket } from './workspace.js';
import { scaleStaffLayer, staffFrame, staffY } from './staff-engraving.js';
import { octaveLineOffset } from './octave-context.js';

type Library = typeof import('opensheetmusicdisplay');
type Row = { frame: ReturnType<typeof staffFrame>; svg: SVGSVGElement; measure: VexFlowMeasure; line: StaffLine; partId: string; staff: number; measureIndex: number; left: number; right: number; top: number; bottom: number; entryTop: number; entryBottom: number };
type TimeAnchor = { time: Fraction; x: number };
type EntryAnchor = TimeAnchor & { voices: Set<string> };
type EntryPreview = { row: Row; target: ScoreEntryTarget; x: number; y: number; fret?: number };
const svgNamespace = 'http://www.w3.org/2000/svg';
const fraction = (value: import('opensheetmusicdisplay').Fraction) => new Fraction(value.GetExpandedNumerator(), value.Denominator).mul(4);

/** OSMD supplies geometry and local source time; canonical measures supply the actual duration. */
export function createScoreInteractionGeometry(renderer: OpenSheetMusicDisplay, source: ScoreEngravingSource, bindings: readonly ScoreHeadBinding[], library: Library) {
  const rows: Row[] = [], layers: SVGElement[] = [];
  let caret: SVGElement | undefined;
  const timeAnchors = new Map<Row, TimeAnchor[]>();
  const entryAnchors = new Map<Row, EntryAnchor[]>();
  const onsetKey = (partId: string, staff: number, voice: string, at: string) => JSON.stringify([partId, staff, voice, at]);
  const authoredOnsets = new Set(source.index.notes.flatMap(note => {
    if (note.grace) return [];
    const measure = source.timeline.measureMap.get(JSON.stringify([note.partId, note.measureIndex]))!;
    return [onsetKey(note.partId, note.staff, note.voice, source.timeline.at(measure, new Fraction(note.at)).toFraction())];
  }));
  for (const [pageIndex, page] of renderer.GraphicSheet.MusicPages.entries()) {
    const backend = renderer.Drawer.Backends[pageIndex];
    const svg = (backend as typeof backend & { getSvgElement(): SVGSVGElement }).getSvgElement();
    const lines = page.MusicSystems.flatMap(system => system.StaffLines).sort((a, b) => a.PositionAndShape.AbsolutePosition.y - b.PositionAndShape.AbsolutePosition.y);
    const bands = lines.map(line => {
      const y = line.PositionAndShape.AbsolutePosition.y;
      const measures = (line.Measures as VexFlowMeasure[]).map(measure => {
        const frame = staffFrame(measure, source.staffScales);
        const top = staffY(frame, y * library.unitInPixels) / library.unitInPixels;
        const bottom = staffY(frame, (y + line.StaffHeight) * library.unitInPixels) / library.unitInPixels;
        return { measure, frame, top, bottom };
      });
      return { line, measures, top: Math.min(...measures.map(m => m.top)), bottom: Math.max(...measures.map(m => m.bottom)) };
    });
    for (const [lineIndex, { line, measures }] of bands.entries()) {
      const heads = bindings.filter(binding => binding.graphical.parentVoiceEntry.parentStaffEntry.parentMeasure.ParentStaffLine === line).map(binding => {
        const rect = binding.element.getBoundingClientRect();
        const top = rect.height ? point(svg, rect.x + rect.width / 2, rect.top)?.y : undefined;
        const bottom = rect.height ? point(svg, rect.x + rect.width / 2, rect.bottom)?.y : undefined;
        if (top !== undefined && bottom !== undefined) return { top, bottom };
        const measure = binding.graphical.parentVoiceEntry.parentStaffEntry.parentMeasure as VexFlowMeasure;
        const center = staffY(staffFrame(measure, source.staffScales), binding.graphical.PositionAndShape.AbsolutePosition.y * library.unitInPixels) / library.unitInPixels;
        return { top: center, bottom: center };
      });
      const previous = bands[lineIndex - 1], next = bands[lineIndex + 1];
      const top = Math.min(...heads.map(head => head.top)) - .5;
      const bottom = Math.max(...heads.map(head => head.bottom)) + .5;
      for (const [column, { measure, frame, top: y1, bottom: y2 }] of measures.entries()) {
        if (measure.IsExtraGraphicalMeasure || measure.isMultiRestMeasure() || !measure.parentSourceMeasure) continue;
        const measureIndex = measure.parentSourceMeasure.measureListIndex;
        if (!source.intervals[measureIndex]) continue;
        const box = measure.PositionAndShape, x = box.AbsolutePosition.x;
        // Columns share beats within a system. Across systems use the outer printed edges.
        const above = previous?.line.ParentMusicSystem === line.ParentMusicSystem ? previous.measures[column] : previous;
        const below = next?.line.ParentMusicSystem === line.ParentMusicSystem ? next.measures[column] : next;
        const upperLimit = above ? (above.bottom + y1) / 2 : -Infinity;
        const lowerLimit = below ? (y2 + below.top) / 2 : Infinity;
        rows.push({ frame, svg, measure, line, partId: measure.ParentStaff.ParentInstrument.IdString, staff: measure.ParentStaff.Id, measureIndex, left: x + box.BorderLeft, right: x + box.BorderRight,
          top: Math.max(upperLimit, Math.min(top, y1 - .5)), bottom: Math.min(lowerLimit, Math.max(bottom, y2 + .5)),
          entryTop: Math.max(upperLimit, Math.min(top, y1 - 2.25)), entryBottom: Math.min(lowerLimit, Math.max(bottom, y2 + 2.25)),
        });
      }
    }
  }
  function span(row: Row) { const interval = source.intervals[row.measureIndex]!; return interval.end.sub(interval.start); }
  const contentLeft = (row: Row) => row.measure.getVFStave().getNoteStartX() / library.unitInPixels;
  const contentRight = (row: Row) => row.measure.getVFStave().getNoteEndX() / library.unitInPixels;
  function anchors(row: Row): TimeAnchor[] {
    const cached = timeAnchors.get(row);
    if (cached) return cached;
    const duration = span(row), measure = row.measure;
    const left = contentLeft(row), right = contentRight(row);
    if (right <= left || duration.compare(0) <= 0) return [];
    const entries = measure.hasOnlyRests ? [] : measure.staffEntries.filter(entry => renderer.GraphicSheet.isReliableCursorXAnchor(entry));
    const points = entries.map(entry => ({ time: fraction(entry.relInMeasureTimestamp), x: entry.PositionAndShape.AbsolutePosition.x })).filter(point => point.time.compare(0) >= 0 && point.time.compare(duration) <= 0 && point.x >= row.left && point.x <= row.right);
    const byTime = new Map(points.map(point => [point.time.toFraction(), point]));
    const boundaries = [{ time: new Fraction(0), x: left }, { time: duration, x: right }];
    for (const boundary of boundaries) if (!byTime.has(boundary.time.toFraction())) byTime.set(boundary.time.toFraction(), boundary);
    const result = [...byTime.values()].sort((a, b) => a.time.compare(b.time));
    const stable = result.some((point, i) => i > 0 && point.x <= result[i - 1]!.x) ? boundaries : result;
    timeAnchors.set(row, stable);
    return stable;
  }
  function xAt(row: Row, time: Fraction): number | undefined {
    const points = anchors(row); if (points.length < 2) return;
    const after = points.findIndex(point => point.time.compare(time) >= 0);
    const next = after < 0 ? points.length - 1 : Math.max(1, after);
    const left = points[next - 1]!, right = points[next]!;
    return left.x + (right.x - left.x) * time.sub(left.time).div(right.time.sub(left.time)).valueOf();
  }
  function firstGridOffset(row: Row, snap: Fraction) {
    const interval = source.intervals[row.measureIndex]!;
    const place = source.timeline.locate(row.partId, interval.start);
    const origin = place.kind === 'measure' ? source.timeline.start(place.measure) : place.before ? source.timeline.start(place.before) : place.start;
    return interval.start.sub(origin).div(snap).ceil().mul(snap).add(origin).sub(interval.start);
  }
  function timeAtX(row: Row,x:number) {
    const points=anchors(row);if(points.length<2)return;
    const after = points.findIndex(point => point.x >= x);
    const next = after < 0 ? points.length - 1 : Math.max(1, after);
    const left = points[next - 1]!, right = points[next]!;
    return left.time.add(right.time.sub(left.time).mul((x - left.x) / (right.x - left.x)));
  }
  function nearestGridOffset(row: Row, x: number, snap: Fraction, includeEnd: boolean, first = firstGridOffset(row, snap), entry?: { voice: string; origin: Fraction }) {
    const time=timeAtX(row,x);if(!time)return;
    const duration=span(row);
    if(entry){
      const grid=source.entryGrid(row.partId,row.staff,entry.voice,time.add(entry.origin),snap,'nearest');
      if(grid){
        const choices=[grid.earlier,grid.later].map(at=>at.sub(entry.origin)).filter(offset=>offset.compare(0)>=0 && offset.compare(duration)<0)
          .map(offset=>({offset,x:xAt(row,offset)!})).sort((a,b)=>Math.abs(a.x-x)-Math.abs(b.x-x));
        if(choices.length)return choices[0];
      }
    }
    const count=duration.sub(first).div(snap),last=includeEnd?count.floor():count.ceil().sub(1);
    if(last.compare(0)<0)return;
    const before = time.sub(first).div(snap).floor();
    const constrain = (index: Fraction) => index.compare(0) < 0 ? new Fraction(0) : index.compare(last) > 0 ? last : index;
    const earlier = first.add(constrain(before).mul(snap)), later = first.add(constrain(before.add(1)).mul(snap));
    const earlierX = xAt(row, earlier)!, laterX = xAt(row, later)!;
    return Math.abs(x - earlierX) <= Math.abs(x - laterX) ? { offset: earlier, x: earlierX } : { offset: later, x: laterX };
  }
  function point(svg: SVGSVGElement, clientX: number, clientY: number) {
    const ctm = svg.getScreenCTM?.(); if (!ctm) return;
    const input = svg.createSVGPoint(); input.x = clientX; input.y = clientY;
    const value = input.matrixTransform(ctm.inverse()); return { x: value.x / library.unitInPixels, y: value.y / library.unitInPixels };
  }
  function closestEntryAnchor(row: Row, x: number, voice: string) {
    let points = entryAnchors.get(row);
    if (!points) {
      const interval = source.intervals[row.measureIndex]!, duration = span(row);
      const originalVoices = source.voices.get(row.partId);
      points = row.measure.staffEntries.flatMap(entry => {
        const time = fraction(entry.relInMeasureTimestamp);
        if (time.compare(0) < 0 || time.compare(duration) >= 0 || !renderer.GraphicSheet.isReliableCursorXAnchor(entry)) return [];
        const at = interval.start.add(time).toFraction();
        const voices = new Set<string>();
        for (const group of entry.graphicalVoiceEntries) for (const note of group.notes) {
          const sourceNote = note.sourceNote;
          // Whole-measure rests are centered and do not establish an onset's horizontal position.
          if (!note.isVisible() || sourceNote.IsGraceNote || sourceNote.IsWholeMeasureRest || sourceNote.isWholeRest()) continue;
          const lane = originalVoices?.get(sourceNote.ParentVoiceEntry.ParentVoice.VoiceId);
          if (lane !== undefined && authoredOnsets.has(onsetKey(row.partId, row.staff, lane, at))) voices.add(lane);
        }
        return voices.size ? [{ time, x: entry.PositionAndShape.AbsolutePosition.x, voices }] : [];
      });
      entryAnchors.set(row, points);
    }
    // Keep the engraved onset within a notehead's width, including off-grid notes and rests.
    let best: TimeAnchor | undefined, distance = .75;
    for (const candidate of points) {
      const current = Math.abs(x - candidate.x);
      if (current > distance || !candidate.voices.has(voice)) continue;
      best = candidate; distance = current;
    }
    return best && { offset: best.time, x: best.x };
  }
  function activeClef(row: Row, offset: Fraction) {
    let clef = row.measure.InitiallyActiveClef;
    const staffEntries = row.measure.parentSourceMeasure.VerticalSourceStaffEntryContainers.flatMap(container => container.StaffEntries.filter(entry => entry?.ParentStaff === row.measure.ParentStaff).map(entry => ({ entry: entry!, time: fraction(container.Timestamp) })));
    for (const { entry, time } of staffEntries) if (time.compare(offset) <= 0) for (const instruction of entry.Instructions) if (instruction instanceof library.ClefInstruction) clef = instruction;
    return clef;
  }
  const isPitchedClef = (clef: ReturnType<typeof activeClef>) => !!clef && [library.ClefEnum.G, library.ClefEnum.F, library.ClefEnum.C].includes(clef.ClefType);
  function octaveOffset(row: Row, offset: Fraction): number | undefined {
    const time = source.intervals[row.measureIndex]!.start.add(offset);
    const place = source.timeline.locate(row.partId, time), owner = place.kind === 'measure' ? place.measure : place.before;
    return owner && octaveLineOffset(source.index, { partId: row.partId, staff: row.staff, measureIndex: owner.measureIndex, offset: time.sub(source.timeline.start(owner)).toFraction() });
  }
  function staffSpaceY(row: Row, y: number) {
    const { origin, scale } = row.frame, pivot = origin / library.unitInPixels;
    return pivot + (y - pivot) / scale;
  }
  function written(row: Row, offset: Fraction, y: number, alter: number): WrittenPitch | undefined {
    const shift = octaveOffset(row, offset);
    if (row.measure.isTabMeasure || shift === undefined) return;
    const clef = activeClef(row, offset);
    if (!isPitchedClef(clef)) return;
    const k = Math.round(2 * (clef.ReferenceCyPosition - (staffSpaceY(row, y) - row.line.PositionAndShape.AbsolutePosition.y)));
    const [letter, carry] = library.Pitch.lineShiftFromNoteEnum(library.NoteEnum.C, k % 7);
    const octave = clef.ClefPitch.Octave + library.Pitch.OctaveXmlDifference + Math.trunc(k / 7) + carry + shift;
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
    const shift = octaveOffset(row, offset);
    if (!pitch || row.measure.isTabMeasure || shift === undefined) return;
    const clef = activeClef(row, offset);
    if (!isPitchedClef(clef)) return;
    const step = ['C', 'D', 'E', 'F', 'G', 'A', 'B'].indexOf(pitch.step);
    return row.line.PositionAndShape.AbsolutePosition.y + clef.ReferenceCyPosition - ((pitch.octave - shift - clef.ClefPitch.Octave - library.Pitch.OctaveXmlDifference) * 7 + step) / 2;
  }
  function clear() { for (const layer of layers) layer.remove(); layers.length = 0; }
  function clearCursor() { caret?.remove(); caret = undefined; }
  function paintEntryCursor(position: ScorePosition | undefined) {
    clearCursor(); if (!position) return;
    const measures = [...source.timeline.measureMap.values()].filter(measure => measure.partId === position.partId);
    const owner = measures.find(measure => measure.measureIndex === position.measureIndex) ?? (position.measureIndex === measures.length ? measures.at(-1) : undefined);
    if (!owner) return;
    const at = position.measureIndex === owner.measureIndex ? source.timeline.start(owner).add(position.offset) : source.timeline.rightBoundary(owner);
    const row = rowFor(position.partId, position.staff, at, owner.measureIndex); if (!row) return;
    const x = xAt(row, at.sub(source.intervals[row.measureIndex]!.start)); if (x === undefined) return;
    caret = document.createElementNS(svgNamespace, 'g'); caret.classList.add('score-entry-cursor'); caret.setAttribute('aria-hidden', 'true'); caret.setAttribute('pointer-events', 'none');
    scaleStaffLayer(caret, row.frame);
    caret.dataset.partId = position.partId; caret.dataset.staff = String(position.staff); caret.dataset.measure = String(position.measureIndex); caret.dataset.offset = position.offset; caret.dataset.voice = position.voice;
    const line = document.createElementNS(svgNamespace, 'line');
    line.setAttribute('x1', String(x * library.unitInPixels - 7)); line.setAttribute('x2', String(x * library.unitInPixels - 7));
    line.setAttribute('y1', String(row.measure.getVFStave().getYForLine(0) - 8)); line.setAttribute('y2', String(row.measure.getVFStave().getYForLine(row.measure.getVFStave().getNumLines() - 1) + 8));
    line.setAttribute('stroke', 'var(--color-accent)'); line.setAttribute('stroke-width', '2'); line.setAttribute('stroke-linecap', 'round'); caret.append(line); row.svg.append(caret);
  }
  function paintTransformPreview(preview: ScoreTransformPreview) {
    clear();
    for (const projected of preview.notes) {
      const at = new Fraction(projected.sharedAt), row = rowFor(projected.position.partId, projected.position.staff, at, 'measureIndex' in projected.position ? projected.position.measureIndex : undefined); if (!row) continue;
      const offset = at.sub(source.intervals[row.measureIndex]!.start), x = xAt(row, offset); if (x === undefined) continue;
      const layer = document.createElementNS('http://www.w3.org/2000/svg', 'g'); layer.classList.add('score-transform-preview'); layer.setAttribute('aria-hidden', 'true');
      const y = yFor(row, offset, projected.pitch);
      const marker = document.createElementNS(layer.namespaceURI, y === undefined ? 'line' : 'ellipse');
      if (y === undefined) { marker.setAttribute('x1', String(x * library.unitInPixels)); marker.setAttribute('x2', String(x * library.unitInPixels)); marker.setAttribute('y1', String(row.line.PositionAndShape.AbsolutePosition.y * library.unitInPixels)); marker.setAttribute('y2', String((row.line.PositionAndShape.AbsolutePosition.y + row.line.StaffHeight) * library.unitInPixels)); }
      else { marker.setAttribute('cx', String(x * library.unitInPixels)); marker.setAttribute('cy', String(y * library.unitInPixels)); marker.setAttribute('rx', '6'); marker.setAttribute('ry', '4'); }
      scaleStaffLayer(layer, row.frame, x * library.unitInPixels);
      layer.append(marker); row.svg.append(layer); layers.push(layer);
    }
    const target = preview.notes.find(note => note.position === preview.target) ?? preview.notes.find(note => note.sourceNoteId === activeAnchor);
    if (!target) return;
    const at = new Fraction(target.sharedAt), row = rowFor(preview.target.partId, preview.target.staff, at, 'measureIndex' in preview.target ? preview.target.measureIndex : undefined); if (!row) return;
    const interval = source.intervals[row.measureIndex]!, duration = span(row), snap = new Fraction(activeSnap);
    const first = firstGridOffset(row, snap);
    const grid = document.createElementNS('http://www.w3.org/2000/svg', 'g'); grid.classList.add('score-transform-grid'); grid.setAttribute('aria-hidden', 'true');
    for (let offset = first; offset.compare(duration) <= 0; offset = offset.add(snap)) {
      const x = xAt(row, offset); if (x === undefined) continue;
      const line = document.createElementNS(grid.namespaceURI, 'line'); line.setAttribute('x1', String(x * library.unitInPixels)); line.setAttribute('x2', String(x * library.unitInPixels)); line.setAttribute('y1', String(row.line.PositionAndShape.AbsolutePosition.y * library.unitInPixels)); line.setAttribute('y2', String((row.line.PositionAndShape.AbsolutePosition.y + row.line.StaffHeight) * library.unitInPixels));
      if (interval.start.add(offset).equals(at)) line.classList.add('score-transform-target'); grid.append(line);
    }
    scaleStaffLayer(grid, row.frame);
    row.svg.append(grid); layers.push(grid);
  }

  function entryTargetAt(clientX: number, clientY: number, controls: ScoreEntryControls): EntryPreview | undefined {
    const snap = new Fraction(controls.snap);
    if (snap.compare(0) <= 0) return;
    const points = new Map<SVGSVGElement, ReturnType<typeof point>>();
    for (const row of rows) {
      if (!points.has(row.svg)) points.set(row.svg, point(row.svg, clientX, clientY));
      const p = points.get(row.svg);
      if (!p || p.x < contentLeft(row) || p.x > contentRight(row) || p.y < row.entryTop || p.y > row.entryBottom) continue;
      const interval = source.intervals[row.measureIndex]!;
      // A drawing column can be a slice of a canonical measure or empty alignment space.
      const owner = source.timeline.locate(row.partId, interval.start.add(interval.end).div(2));
      if (owner.kind !== 'measure' || interval.start.equals(interval.end)) continue;
      const fromStart = interval.start.sub(source.timeline.start(owner.measure));
      const first = fromStart.div(snap).ceil().mul(snap).sub(fromStart);
      const voice = controls.voiceAt({ partId: row.partId, staff: row.staff, measureIndex: owner.measure.measureIndex });
      const best = closestEntryAnchor(row, p.x, voice) ?? nearestGridOffset(row, p.x, snap, false, first,{voice,origin:owner.measure.start.add(fromStart)});
      if (!best) continue;
      const offset = fromStart.add(best.offset), context = contextAt(owner.measure, offset, row.staff);
      if (row.staff > context.staffCount) continue;
      const position = { partId: row.partId, staff: row.staff, measureIndex: owner.measure.measureIndex, offset: offset.toFraction() };
      const stave = row.measure.getVFStave(), lines = stave.getNumLines();
      const top = stave.getYForLine(0) / library.unitInPixels, bottom = stave.getYForLine(lines - 1) / library.unitInPixels;
      const middle = (top + bottom) / 2;
      if (controls.input.kind === 'unpitched') {
        if (row.partId !== controls.cursor?.partId || row.measure.isTabMeasure) continue;
        const {displayStep,displayOctave} = controls.input;
        const pitch = {step:displayStep,octave:displayOctave};
        const degree = (displayOctave - 4) * 7 + ['C','D','E','F','G','A','B'].indexOf(displayStep) - 2;
        const y = yFor(row,best.offset,pitch) ?? (lines === 5 ? bottom - (bottom - top) * degree / 8 : middle);
        return {row, target:{...position,...controls.input}, x:best.x, y};
      }
      if (row.measure.isTabMeasure) {
        const spacing = (stave.getYForLine(1) - stave.getYForLine(0)) / library.unitInPixels;
        const string = Math.round((staffSpaceY(row, p.y) - top) / spacing) + 1;
        if (string < 1 || string > lines) continue;
        if (controls.input.kind === 'rest') return { row, target: { ...position, kind: 'rest' }, x: best.x, y: middle };
        const open = context.tuning?.[string - 1];
        if (context.clef !== 'TAB' || open === undefined) continue;
        let input: ScoreNoteInput;
        if (controls.input.kind === 'tab') {
          if (controls.input.fret === undefined) continue;
          input = {kind:'tab', string, fret:controls.input.fret};
        } else {
          const shift = octaveOffset(row, best.offset);
          if (shift === undefined) continue;
          input = {...controls.input, pitch:{...controls.input.pitch, octave:controls.input.pitch.octave + shift}};
        }
        let fret: number | undefined;
        try {
          const { sounding } = entryNotePitch(context, input);
          fret = fretForPitch(open, sounding);
          if (fret === undefined) continue;
        } catch { continue; }
        const target: ScoreEntryTarget = input.kind === 'pitched' ? { ...position, ...input, string } : { ...position, ...input, fret };
        return { row, target, fret, x: best.x, y: stave.getYForLine(string - 1) / library.unitInPixels };
      }
      if (controls.input.kind === 'rest') return { row, target: { ...position, kind: 'rest' }, x: best.x, y: middle };
      const pitch = lines === 5 ? written(row, best.offset, p.y, controls.input.kind === 'pitched' ? controls.input.pitch.alter ?? 0 : 0) : undefined;
      if (pitch && (context.clef === undefined || ['G', 'F', 'C'].includes(context.clef))) {
        return { row, target: { ...position, kind: 'pitched', pitch }, x: best.x, y: yFor(row, best.offset, pitch)! };
      }
    }
  }
  function paintEntryPreview(preview: EntryPreview | undefined, symbol?: ScoreEntryControls['symbol']) {
    clear();
    if (!preview) return;
    const { row, target } = preview;
    const x = preview.x * library.unitInPixels, y = preview.y * library.unitInPixels;
    const layer = document.createElementNS(svgNamespace, 'g');
    layer.classList.add('score-entry-preview');
    scaleStaffLayer(layer, row.frame, x);
    layer.setAttribute('aria-hidden', 'true');
    layer.setAttribute('pointer-events', 'none');
    layer.setAttribute('fill', 'var(--color-accent)');
    layer.setAttribute('opacity', '.68');
    const add = (tag: string, attributes: Record<string, string | number>, text?: string) => {
      const element = document.createElementNS(svgNamespace, tag);
      for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
      if (text !== undefined) element.textContent = text;
      layer.append(element);
    };
    const line = (x1: number, x2: number, y1: number, y2: number) => add('line', { x1, x2, y1, y2, stroke: 'var(--color-accent)', 'stroke-width': 1.4 });
    if (symbol) {
      const top = row.measure.getVFStave().getYForLine(0), bottom = row.measure.getVFStave().getYForLine(row.measure.getVFStave().getNumLines() - 1);
      line(x, x, top - 4, bottom + 4);
      if (symbol.artwork) {
        const art = symbol.artwork.cloneNode(true) as SVGSVGElement;
        art.setAttribute('x', String(x - 18)); art.setAttribute('y', String(top - 44)); art.setAttribute('width', '36'); art.setAttribute('height', '36'); art.style.color = 'var(--color-accent)'; layer.append(art);
      } else add('text', { x: x + 6, y: top - 10, 'font-size': 12 }, symbol.label);
    } else if (preview.fret !== undefined) {
      add('text', { x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-weight': 600, 'font-size': 13 }, String(preview.fret));
    } else if (target.kind === 'rest') {
      line(x, x, y - 11, y + 11);
      add('rect', { x: x - 4, y: y - 2, width: 8, height: 4, rx: 1 });
    } else {
      const stave = row.measure.getVFStave(), top = stave.getYForLine(0), bottom = stave.getYForLine(4);
      const spacing = (bottom - top) / 4;
      for (let ledger = top - spacing; ledger >= y - .01; ledger -= spacing) line(x - 9, x + 9, ledger, ledger);
      for (let ledger = bottom + spacing; ledger <= y + .01; ledger += spacing) line(x - 9, x + 9, ledger, ledger);
      if (target.kind === 'unpitched' && target.notehead === 'x') { line(x - 4, y - 4, x + 4, y + 4); line(x - 4, y + 4, x + 4, y - 4); }
      else add('ellipse', { cx: x, cy: y, rx: 6, ry: 4, transform: `rotate(-16 ${x} ${y})` });
    }
    row.svg.append(layer);
    layers.push(layer);
  }

  function initialClefBindings() {
    const seen = new Set<string>();
    return rows.flatMap(row => {
      const { partId, staff, measure } = row;
      const key = JSON.stringify([partId, staff]), clef = measure.InitiallyActiveClef;
      if (seen.has(key)) return [];
      seen.add(key);
      if (!isPitchedClef(clef)) return [];
      if (!measure.getVFStave().getModifiers(library.StavePositionEnum.BEGIN, 'clefs').length) return [];
      const element = measure.getSVGGElement()?.querySelector<SVGElement>(':scope > .vf-clef, :scope > .vf-score-declaration > .vf-clef');
      return element?.querySelector('path') ? [{ element, partId, staff, measureIndex: row.measureIndex }] : [];
    });
  }
  function reviewPoint(clientX:number,clientY:number,grid:string) {
    const snap=new Fraction(grid);
    for(const row of rows) {
      const p=point(row.svg,clientX,clientY);
      if(!p||p.x<contentLeft(row)||p.x>contentRight(row)||p.y<row.entryTop||p.y>row.entryBottom)continue;
      const interval=source.intervals[row.measureIndex]!, owner=source.timeline.locate(row.partId,interval.start.add(interval.end).div(2));
      if(owner.kind!=='measure')continue;
      const from=interval.start.sub(source.timeline.start(owner.measure)),first=from.div(snap).ceil().mul(snap).sub(from);
      const best=nearestGridOffset(row,p.x,snap,false,first);
      if(best)return {partId:row.partId,staff:row.staff,measureIndex:owner.measure.measureIndex,offset:from.add(best.offset).toFraction()};
    }
  }
  function reviewSpans(marker:import('../../../score/types.js').ReviewMarker) {
    const {position:p,end}=marker;
    if(!end)return [];
    const bar=source.timeline.measureMap.get(JSON.stringify([p.partId,p.measureIndex])),last=source.timeline.measureMap.get(JSON.stringify([end.partId,end.measureIndex]));
    if(!bar||!last)return [];
    const from=source.timeline.start(bar).add(p.offset),to=source.timeline.start(last).add(end.offset);
    return rows.flatMap(row=>{
      if(row.partId!==p.partId||row.staff!==p.staff)return [];
      const {start, end:stop}=source.intervals[row.measureIndex]!;
      const left=from.compare(start)>0?from:start,right=to.compare(stop)<0?to:stop;
      if(left.compare(right)>=0)return [];
      const x1=xAt(row,left.sub(start)),x2=xAt(row,right.sub(start));
      return x1===undefined||x2===undefined?[]:[{svg:row.svg,x1:x1*library.unitInPixels,x2:x2*library.unitInPixels,y:staffY(row.frame,row.measure.getVFStave().getYForLine(0))-12}];
    });
  }
  function reviewLocation(marker:import('../../../score/types.js').ReviewMarker) {
    const p=marker.position, bar=source.timeline.measureMap.get(JSON.stringify([p.partId,p.measureIndex]));
    if(!bar)return;
    const at=source.timeline.start(bar).add(p.offset),row=rowFor(p.partId,p.staff,at,p.measureIndex);
    if(!row)return;
    if(marker.noteId) {
      const head=bindings.find(b=>b.note.id===marker.noteId);
      if(!head)return;
      const rect=head.element.getBoundingClientRect(),pos=point(row.svg,rect.left+rect.width/2,rect.top);
      if(pos)return {svg:row.svg,x:pos.x*library.unitInPixels,y:pos.y*library.unitInPixels-13};
    }
    const x=xAt(row,at.sub(source.intervals[row.measureIndex]!.start));
    if(x!==undefined)return {svg:row.svg,x:x*library.unitInPixels,y:staffY(row.frame,row.measure.getVFStave().getYForLine(0))-12};
  }
  let activeSnap = '1', activeAnchor = '';
  return {
    get entryCursor() { return caret; },
    reviewPoint,reviewLocation, reviewSpans, clear, clearCursor, paintEntryCursor, paintTransformPreview, entryTargetAt, paintEntryPreview, initialClefBindings,
    transformTargetAt(ticket: ScoreTransformTicket, binding: ScoreHeadBinding, clientX: number, clientY: number, vertical: boolean): ScoreTransformDrop | undefined {
      activeSnap = ticket.snap; activeAnchor = ticket.anchorNoteId;
      for (const row of rows) {
        const p = point(row.svg, clientX, clientY); if (!p || p.x < row.left || p.x > row.right || p.y < row.top - 1e-6 || p.y > row.bottom + 1e-6) continue;
        if (!vertical && (row.partId !== binding.note.partId || row.staff !== binding.note.staff)) continue;
        const interval = source.intervals[row.measureIndex]!;
        const best = nearestGridOffset(row, p.x, new Fraction(ticket.snap), true);
        if (!best) return;
        const sameSystem = row.line.ParentMusicSystem === binding.graphical.parentVoiceEntry.parentStaffEntry.parentMeasure.ParentStaffLine.ParentMusicSystem;
        const pitch = vertical && sameSystem && binding.note.pitch ? written(row, best.offset, p.y, binding.note.pitch.alter ?? 0) : undefined;
        return { partId: row.partId, sharedAt: interval.start.add(best.offset).toFraction(), staff: row.staff, ...(pitch ? { writtenPitch: pitch } : {}), pitchIntent: pitch ? 'written' : 'preserve' };
      }
    },
  };
}
