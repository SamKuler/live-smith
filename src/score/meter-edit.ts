import { randomUUID } from 'node:crypto';
import { uiMessage } from '../i18n/ui-message.js';
import type { Document, Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import type { ScoreDeclarationEdit, ScoreDeclarationPosition, ScoreTimeEdit } from './declaration-types.js';
import { attributesAt, placeDeclaration } from './declaration-edit.js';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { materializePartTime, splitMeasureAtCuts, type MeasureSegment } from './measure-structure.js';
import { carriesMeterClock, isClockMeter, isIndependentMeter, markLocalMeter, matchesMeterSymbol, measureTimes } from './meter-scope.js';
import { readMeterGroups } from './declaration-index.js';
import { midiMeter } from './meter-projection.js';
import { measureKey,measureTimeline } from './measure-timeline.js';
import { projectWrittenBeams } from './project-written-beams.js';
import { rational } from './rhythm-time.js';
import { ensureInitialAttributes,measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { ScoreError, type ScoreMeter, type ProjectMeterEvent } from './types.js';
import { appendElement, child, childElements, replaceText } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
type MeterEdit = Extract<
  ScoreDeclarationEdit,
  { type: 'set-time-signature' | 'move-declaration' | 'delete-declaration' }
>;
const zero = new Fraction(0);
const newId = (source?: Element) =>
  source && child(source, 'rest')
    ? source.getAttribute('id')!.replace(/-ls-rebar-[a-f0-9-]{36}$/u, '') + '-ls-rebar-' + randomUUID()
    : 'ls-note-' + randomUUID();
function fail(message: string): never {
  throw new ScoreError('invalid-edit', message);
}
const length = (groups: ScoreMeter[]) =>
  groups.reduce((sum, g) => sum.add(new Fraction(g.beats * 4, g.beatType)), zero);

export function writeMeter(node: Element, edit: ScoreTimeEdit) {
  const symbol = edit.symbol ?? node.getAttribute('symbol');
  if (!matchesMeterSymbol(edit.groups, symbol)) {
    if (edit.symbol) fail('Choose 4/4 for common time or 2/2 for cut time.');
    node.removeAttribute('symbol');
  } else if (edit.symbol) node.setAttribute('symbol', edit.symbol);
  const pairs: { beats: number[]; unit: number }[] = [];
  for (const group of edit.groups) {
    const last = pairs.at(-1);
    if (last?.unit === group.beatType) last.beats.push(group.beats);
    else pairs.push({ beats: [group.beats], unit: group.beatType });
  }
  const fields = childElements(node).filter(
    (el) => el.namespaceURI === node.namespaceURI && ['beats', 'beat-type'].includes(el.localName!)
  );
  const after = fields.at(-1)?.nextSibling ?? null;
  for (const [i, pair] of pairs.entries())
    for (const [j, name, value] of [
      [0, 'beats', pair.beats.join('+')],
      [1, 'beat-type', String(pair.unit)],
    ] as const) {
      const old = fields[2 * i + j],
        field = old ?? appendElement(node, name);
      if (!old) node.insertBefore(field, after);
      replaceText(field, value);
    }
  for (const extra of fields.slice(2 * pairs.length)) {
    if (extra.attributes.length || Array.from(extra.childNodes).some(n => n.nodeType !== 3 && n.nodeType !== 4))
      fail('This meter group carries additional notation.');
    node.removeChild(extra);
  }
}

/** A concatenated stream must end at its actual bar extent, including implicit empty bars and rewound voices. */
function closeStream(measure: IndexedScoreMeasure, next: IndexedScoreMeasure | undefined) {
  const last = measure.entries.at(-1),
    cursor = last?.after ?? zero;
  if (cursor.equals(measure.span)) return;
  const divisions = measureDivisions(measure, []);
  if (next) restoreInheritedDivisions(next);
  normalizeMeasureDivisions(measure, divisions);
  const right = childElements(measure.element, 'barline').find(
    (b) => (b.getAttribute('location') ?? 'right') === 'right'
  );
  movement(measure.element, right ?? null, cursor, measure.span, divisions);
}

function timed(index: Index, partId: string) {
  return index.measures.filter(m => m.partId === partId).flatMap(m =>
    measureTimes(m).map(({ element, offset, primary }) => ({ element, primary, at: m.start.add(offset), measure:m })));
}

function clockGroups(time: Element) {
  const groups = !child(time, 'interchangeable') && !child(time, 'senza-misura') && readMeterGroups(time);
  return groups || fail('This imported meter requires its original notation.');
}

export interface ProjectMeasurePiece { element:Element; start:Fraction; offset:Fraction; length:Fraction }
interface ProjectRebar {
  meters:ReadonlyMap<string,ScoreMeter[]>;
  origins:Map<Element,ProjectMeasurePiece[]>;
}

function rebar(
  document: Document,
  index: Index,
  partId: string,
  start: Fraction,
  end: Fraction,
  shortBars: ReadonlyMap<string,Fraction>,
  allocateId = newId,
  project?:ProjectRebar
): MeasureSegment[] {
  const bars = index.measures.filter((m) => m.partId === partId);
  const changes = new Map(project?.meters);
  if (!project) {
    const times = timed(index, partId).filter(d => d.primary);
    const initial = times.findLast(d => d.at.compare(start) <= 0);
    changes.set(start.toFraction(), initial ? clockGroups(initial.element) : [{ beats: 4, beatType: 4 }]);
    for (const d of times) if (d.at.compare(start) > 0 && d.at.compare(end) < 0)
      changes.set(d.at.toFraction(), clockGroups(d.element));
  }
  // Bar-attached navigation, layout and opaque measure attributes retain their original boundary.
  const fixed = new Set<string>([...changes.keys(), end.toFraction()]);
  for (const m of bars) {
    if (m.start.compare(end) >= 0 || m.start.add(m.span).compare(start) <= 0) continue;
    if (
      m.span.equals(0) ||
      Array.from(m.element.attributes).some((a) => !['number', 'non-controlling', 'implicit'].includes(a.name)) ||
      child(m.element, 'print')
    )
      fixed.add(m.start.toFraction());
    for (const b of childElements(m.element, 'barline')) {
      if (b.getAttribute('location') !== 'middle')
        fixed.add((b.getAttribute('location') === 'left' ? m.start : m.start.add(m.span)).toFraction());
    }
  }
  const anchors = [...fixed]
    .map((s) => new Fraction(s))
    .filter((at) => at.compare(start) >= 0 && at.compare(end) <= 0)
    .sort((a, b) => a.compare(b));
  const boundaries: Fraction[] = [];
  let span = length(changes.get(start.toFraction())!);
  for (let i = 0; i < anchors.length - 1; i++) {
    const from = anchors[i]!,
      to = anchors[i + 1]!,
      change = changes.get(from.toFraction());
    if (change) span = length(change);
    const short=shortBars.get(from.toFraction());
    if (short && to.sub(from).compare(short)<0) fail('Choose a pickup within the first fixed bar boundary.');
    for (let at = from; at.compare(to) < 0; at = at.add(at.equals(from) && short ? short : span)) {
      if (boundaries.length >= 4096) fail('The meter exceeds the rhythm editing budget.');
      boundaries.push(at);
    }
  }
  boundaries.push(end);
  const keep = new Set(boundaries.map((at) => at.toFraction())),
    segments: MeasureSegment[] = [];
  const notes = new Map([...index.notes.values()].map((n) => [n.element, n]));
  const used = new Set(bars.map((m) => m.element.getAttribute('number')));
  let target: Element | undefined,
    edge = 0;
  for (const [i, m] of bars.entries()) {
    const stop = m.start.add(m.span);
    if (stop.compare(start) <= 0 || m.start.compare(end) >= 0) continue;
    while (edge < boundaries.length && boundaries[edge]!.compare(m.start) <= 0) edge++;
    const cuts: Fraction[] = [];
    while (edge < boundaries.length && boundaries[edge]!.compare(stop) < 0) cuts.push(boundaries[edge++]!.sub(m.start));
    if (cuts.length) segments.push(...splitMeasureAtCuts(allocateId, document, m, cuts, notes, bars[i + 1], true, used));
    else closeStream(m, bars[i + 1]);
    let piece = m.element;
    const offsets = [zero, ...cuts];
    for (const [index, offset] of offsets.entries()) {
      const following = piece.nextSibling as Element | null;
      const at = m.start.add(offset);
      if (!target || keep.has(at.toFraction())) {
        target = piece;
      }
      else {
        // The second stream starts with the divisions its durations were written in.
        if (offset.equals(0) && !cuts.length) restoreInheritedDivisions(m);
        for (const rest of [...childElements(piece, 'note'), ...childElements(target, 'note')])
          child(rest, 'rest')?.removeAttribute('measure');
        while (piece.firstChild) target.appendChild(piece.firstChild);
        piece.parentNode!.removeChild(piece);
      }
      if (project) {
        const origin = {element:m.element, start:m.start, offset, length:(offsets[index+1] ?? m.span).sub(offset)};
        const pieces = project.origins.get(target);
        if (pieces) pieces.push(origin);
        else project.origins.set(target,[origin]);
      }
      if (shortBars.has(at.toFraction())) target.setAttribute('implicit', 'yes');
      piece = following!;
    }
  }
  return segments;
}

export function applyMeterEdit(document: Document, edit: MeterEdit) {
  if(edit.type==='set-time-signature' && !midiMeter(edit.groups))fail('MIDI export cannot represent this meter.');
  let index = indexMusicXml(document);
  const originalClock = measureTimeline(index);
  function point(p: Omit<ScoreDeclarationPosition, 'staff'>) {
    const m = index.measures.find((m) => m.partId === p.partId && m.measureIndex === p.measureIndex);
    const offset = rational(p.offset);
    if (!m || offset.compare(0) < 0 || offset.compare(m.span) > 0)
      return fail('Choose a declaration position within the measure.');
    return originalClock.start(m).add(offset);
  }
  const selected = edit.declarationId ? index.declarations.find((d) => d.view.id === edit.declarationId) : undefined;
  if (
    edit.declarationId &&
    (!selected ||
      selected.view.kind !== 'time-signature' ||
      !selected.view.value ||
      selected.view.staff !== null ||
      selected.view.generated)
  )
    fail('Choose an editable part-wide time signature.');
  const previous = selected ? point(selected.view) : undefined;
  const position =
    edit.type === 'set-time-signature' ? edit : edit.type === 'move-declaration' ? edit.position : selected!.view;
  const at = point(position);
  if (
    edit.type === 'set-time-signature' &&
    selected &&
    (selected.view.partId !== edit.partId || !previous!.equals(at))
  )
    fail('The declaration does not match its position.');
  if (edit.type === 'move-declaration' && edit.position.staff !== null) fail('Choose a part-wide meter position.');
  if (at.compare(originalClock.scoreEnd) >= 0 && edit.type !== 'delete-declaration')
    fail('Choose a meter position before the end of the score.');
  const pickup = edit.type === 'set-time-signature' && edit.pickup != null ? rational(edit.pickup) : undefined;
  if (
    pickup &&
    (edit.type !== 'set-time-signature' ||
      !at.equals(0) ||
      pickup.compare(0) <= 0 ||
      pickup.compare(length(edit.groups)) >= 0 ||
      pickup.compare(originalClock.scoreEnd) > 0)
  )
    fail('Choose a pickup shorter than the initial time signature.');
  const segments: MeasureSegment[] = [];
  for (const p of index.view.parts) {
    const own = index.measures.filter((m) => m.partId === p.id);
    if (
      own.some((m) => !originalClock.start(m).equals(m.start)) ||
      !own.at(-1)!.start.add(own.at(-1)!.span).equals(originalClock.scoreEnd)
    )
      segments.push(...materializePartTime(newId, document, p.id, originalClock.scoreEnd));
  }
  index = indexMusicXml(document);
  const parts =
    edit.type === 'set-time-signature' && edit.scope === 'score'
      ? index.view.parts.map((p) => p.id)
      : [...new Set([position.partId, ...(selected ? [selected.view.partId] : [])])];
  const ranges = new Map<string, { start: Fraction; end: Fraction; pickup: Fraction | undefined }>();
  let selection: string | undefined;
  for (const partId of parts) {
    const bars = index.measures.filter((m) => m.partId === partId),
      old = timed(index, partId).filter(d => d.primary);
    const remove = selected?.view.partId === partId && edit.type !== 'set-time-signature';
    const insert =
      edit.type !== 'delete-declaration' && (edit.type === 'set-time-signature' || position.partId === partId);
    const first = remove && previous && (!insert || previous.compare(at) < 0) ? previous : at;
    let start = first;
    if (remove && first.equals(previous!)) start = old.findLast((d) => d.at.compare(first) < 0)?.at ?? zero;
    const last = remove && previous && (!insert || previous.compare(at) > 0) ? previous : at;
    const end = old.find((d) => d.at.compare(last) > 0)?.at ?? originalClock.scoreEnd;
    const opening = bars[0]!;
    const wasPickup =
      start.equals(0) &&
      opening.element.getAttribute('implicit') === 'yes' &&
      opening.meterGroups &&
      opening.span.compare(length(opening.meterGroups)) < 0;
    const retainedPickup =
      wasPickup &&
      !(edit.type === 'set-time-signature' && (edit.pickup === null || opening.span.compare(length(edit.groups)) >= 0))
        ? opening.span
        : undefined;
    if (wasPickup && !pickup && !retainedPickup) opening.element.removeAttribute('implicit');
    ranges.set(partId, { start, end, pickup: pickup ?? retainedPickup });
    // Capture the old metered extent before changing how empty bars inherit their duration.
    for (const [i, m] of bars.entries())
      if (
        m.start.compare(end) < 0 &&
        m.start.add(m.span).compare(start) > 0 &&
        m.entries.every((e) => e.after.equals(0))
      )
        closeStream(m, bars[i + 1]);
  }
  index = indexMusicXml(document);
  if (selected && edit.type !== 'set-time-signature') selected.element.parentNode!.removeChild(selected.element);
  if (edit.type !== 'delete-declaration')
    for (const partId of parts) {
      if (edit.type === 'move-declaration' && partId !== position.partId) continue;
      const bars = index.measures.filter((m) => m.partId === partId),
        old = timed(index, partId);
      const m = bars.find((m) => at.compare(m.start) >= 0 && at.compare(m.start.add(m.span)) < 0)!;
      const sameBeat = old.filter(d => d.at.equals(at));
      const matches = sameBeat.filter(d => !d.element.hasAttribute('number') && !isClockMeter(d.element));
      const existing =
        edit.type === 'set-time-signature' && selected?.view.partId === partId
          ? matches.find((d) => d.element === selected.element)
          : matches.at(-1);
      if (existing) clockGroups(existing.element);
      if (edit.type === 'move-declaration' && existing && existing.element !== selected!.element)
        fail('A declaration already occupies this position and staff.');
      // A shared change supplies the clock. Staff overrides at this beat still print on their own rows.
      for (const { element } of sameBeat) {
        if (isClockMeter(element)) element.parentNode!.removeChild(element);
        else if (element.hasAttribute('number') && carriesMeterClock(element)) markLocalMeter(element);
      }
      let node = existing?.element;
      if (!node) {
        const local = sameBeat.find(d => d.element.hasAttribute('number'))?.element;
        const attrs = local ? local.parentNode as Element : attributesAt(m, at.sub(m.start), bars[m.measureIndex + 1]);
        node = edit.type === 'move-declaration' ? selected!.element : appendElement(attrs, 'time');
        if (local) attrs.insertBefore(node, local);
        else placeDeclaration(attrs, node);
      }
      if (!node.hasAttribute('id')) node.setAttribute('id', 'ls-declaration-' + randomUUID());
      if (edit.type === 'set-time-signature') writeMeter(node, edit);
      if (partId === position.partId) selection = node.getAttribute('id')!;
    }
  index = indexMusicXml(document);
  for (const [part, range] of ranges)
    segments.push(...rebar(document, index, part, range.start, range.end, new Map(range.pickup ? [[range.start.toFraction(),range.pickup]] : [])));
  const after = indexMusicXml(document),
    starts = new Map(after.view.parts.map((p) => [p.id, new Set<string>()]));
  for (const m of after.measures) starts.get(m.partId)!.add(m.start.toFraction());
  for (const m of after.measures) {
    if (![...ranges.values()].some((r) => m.start.compare(r.start) >= 0 && m.start.compare(r.end) <= 0)) continue;
    const common = [...starts.values()].every((values) => values.has(m.start.toFraction()));
    if (common) m.element.removeAttribute('non-controlling');
    else m.element.setAttribute('non-controlling', 'yes');
  }
  return { segments, feedback: { selection: [], ...(selection ? { declarationSelection: selection } : {}) } };
}

/** The project owns shared bars. Keep independent staves and show the project signature when they rejoin. */
function projectStaffTimes(index: Index, partId: string, events: ProjectMeterEvent[]) {
  const active = new Set<number>();
  const overlays = new Map<ProjectMeterEvent,Map<number,Element>>();
  let event = 0;
  for (const {element, at, measure} of timed(index, partId)) {
    while (events[event+1] && at.compare(events[event+1]!.at) >= 0) {
      event++;
      active.clear();
    }
    const staff = Number(element.getAttribute('number') ?? 0);
    const current = events[event]!, parent = element.parentNode as Element;
    if (isIndependentMeter(element)) {
      active.add(staff);
      // Reunite declarations on a common downbeat, even across attributes blocks or a bar-end alias.
      if (!measure.span.equals(0) && at.equals(current.at)) {
        const locals = overlays.get(current) ?? new Map<number,Element>();
        locals.set(staff,element);
        overlays.set(current,locals);
        parent.removeChild(element);
      }
      continue;
    }
    if (active.size && !isClockMeter(element)) {
      for (const row of active) {
        if (staff && staff !== row) continue;
        active.delete(row);
        if (at.equals(current.at)) { overlays.get(current)?.delete(row); continue; }
        const reset = appendElement(parent, 'time');
        reset.setAttribute('number',String(row));
        markLocalMeter(reset);
        writeMeter(reset, {type:'set-time-signature', scope:'staff', staff:row, partId, measureIndex:0, offset:'0',
          groups:current.groups, ...(current.symbol && {symbol:current.symbol})});
        parent.insertBefore(reset,element);
      }
    }
    parent.removeChild(element);
  }
  return overlays;
}

/** Replace the projected meter stream in one pass. Source measures and their native declarations stay in source documents. */
export function projectMeterBars(document: Document, events: ProjectMeterEvent[], glyphs: Record<string, string>) {
  const before = indexMusicXml(document),
    original = measureTimeline(before),
    segments: MeasureSegment[] = [];
  let serial = 0;
  const allocate = () => 'ls·project·fragment·' + ++serial;
  const end = original.scoreEnd;
  for (const p of before.view.parts) {
    const bars = before.measures.filter((m) => m.partId === p.id);
    if (bars.some((m) => !original.start(m).equals(m.start)) || !bars.at(-1)!.start.add(bars.at(-1)!.span).equals(end))
      segments.push(...materializePartTime(allocate, document, p.id, end));
  }
  const index = indexMusicXml(document);
  const geometry=measureTimeline(index);
  const zeroBars=index.measures.filter(m=>m.span.equals(0));
  const overlays = new Map<string,ReturnType<typeof projectStaffTimes>>();
  for (const p of index.view.parts) {
    const bars = index.measures.filter((m) => m.partId === p.id);
    for (const [i, m] of bars.entries()) if (m.entries.every((e) => e.after.equals(0))) closeStream(m, bars[i + 1]);
    overlays.set(p.id, projectStaffTimes(index,p.id,events));
    bars[0]!.element.removeAttribute('implicit');
  }
  const shortBars=new Map(events.flatMap(e=>{
    const length=e.pickup??e.firstBarLength;
    return length ? [[e.at,rational(length)] as const] : [];
  }));
  function projectTime(attrs:Element,bar:IndexedScoreMeasure,offset:Fraction,event:ProjectMeterEvent,id?:string) {
    const time=appendElement(attrs,'time');placeDeclaration(attrs,time);
    if (id) for (const local of overlays.get(bar.partId)!.get(event)?.values() ?? []) placeDeclaration(attrs,local);
    if (id) time.setAttribute('id',id);
    if (id && event.id) glyphs[id]=event.id;
    else time.setAttribute('print-object','no');
    writeMeter(time,{type:'set-time-signature',scope:'score',partId:bar.partId,measureIndex:bar.measureIndex,offset:offset.toFraction(),
      groups:event.groups,...(event.symbol && {symbol:event.symbol})});
  }
  const byPart=new Map(index.view.parts.map(p=>[p.id,index.measures.filter(m=>m.partId===p.id)]));
  for (const event of events) {
    const at=rational(event.at), current=new Map(indexMusicXml(document).measures.map(m=>[measureKey(m.partId,m.measureIndex),m]));
    for (const [i,p] of index.view.parts.entries()) {
      const point=geometry.locate(p.id,at);
      if (point.kind!=='measure') fail('Choose a meter position before the end of the score.');
      const bar=point.measure.span.equals(0) ? byPart.get(p.id)!.find(m=>geometry.start(m).equals(at) && !m.span.equals(0))??point.measure : point.measure;
      const m=current.get(measureKey(p.id,bar.measureIndex))!, next=current.get(measureKey(p.id,bar.measureIndex+1));
      const offset=at.sub(geometry.start(bar));
      projectTime(attributesAt(m,offset,next),m,offset,event,'ls·project·meter·'+event.id+'·'+i);
    }
  }
  // An empty metered measure inherits a full bar. End a zero-time stream in free time, then resume the project meter.
  for (const bar of zeroBars) {
    const attrs=appendElement(bar.element,'attributes'), time=appendElement(attrs,'time');
    const right=childElements(bar.element,'barline').find(b=>(b.getAttribute('location')??'right')==='right');
    if (right) bar.element.insertBefore(attrs,right);
    time.setAttribute('print-object','no');appendElement(time,'senza-misura');
    const next=byPart.get(bar.partId)![bar.measureIndex+1];
    if (!next || next.span.equals(0)) continue;
    const at=geometry.start(next), event=events.findLast(e=>rational(e.at).compare(at)<=0);
    if (event && !at.equals(event.at)) projectTime(ensureInitialAttributes(next.element),next,zero,event);
  }
  const current = indexMusicXml(document);
  const project:ProjectRebar={meters:new Map(events.map(e=>[e.at,e.groups])),origins:new Map()};
  for (const p of current.view.parts) {
    try {
      segments.push(...rebar(document, current, p.id, zero, end, shortBars, allocate,project));
    } catch (error) {
      if (!(error instanceof ScoreError)) throw error;
      throw new ScoreError(
        error.code,
        uiMessage('Project meter could not preserve this bar. {reason} Open the source to adjust its notation.', {
          reason: error.displayMessage,
        })
      );
    }
  }
  const after=indexMusicXml(document), counts=new Map<string,Map<string,number>>();
  for (const m of after.measures) {
    const key=m.start.toFraction(), local=counts.get(key)??new Map<string,number>();
    local.set(m.partId,(local.get(m.partId)??0)+1);counts.set(key,local);
  }
  const seen=new Map<string,number>();
  for (const m of after.measures) {
    const at=m.start.toFraction(), key=JSON.stringify([m.partId,at]), ordinal=seen.get(key)??0, local=counts.get(at)!;
    seen.set(key,ordinal+1);
    if (local.size===after.view.parts.length && [...local.values()].every(n=>n>ordinal)) m.element.removeAttribute('non-controlling');
    else m.element.setAttribute('non-controlling','yes');
  }
  const aliases = new Map<string, { display: string; root: string }>();
  for (const piece of segments) {
    const ancestor = aliases.get(piece.originalId),
      root = ancestor?.root ?? piece.originalId;
    const note = after.notes.get(piece.noteId)!,
      initial = after.notes.get(root)!;
    const offset = rational(note.view.at).sub(initial.view.at);
    const display = 'ls·project·fragment·' + root + '·' + offset.n + '-' + offset.d;
    aliases.set(piece.noteId, { display, root });
    note.element.setAttribute('id', display);
    after.notes.set(display, note);
    piece.originalId = ancestor?.display ?? root;
    piece.noteId = display;
  }
  const clock = measureTimeline(after);
  if (aliases.size) projectWrittenBeams(before, after, clock, id => aliases.get(id)?.root ?? id);
  return { before: original, origins:project.origins, after: clock, notes: after.notes, segments };
}
