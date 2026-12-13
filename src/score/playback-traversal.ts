import { bindRepeatEndings, repeatStructure, type RepeatMark } from './repeat-structure.js';
import { finishPlayback } from './finish-playback.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi-limits.js';
import { throwIfAborted } from '../runtime/cancellation.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import type { IndexedScoreMeasure } from './index.js';
import type { MeasureTimeline } from './measure-timeline.js';
import { playbackSound } from './playback-control-specs.js';
import { performancePosition } from './annotation-time.js';
import { playbackPasses } from './global-controls.js';
import { playbackLocation } from './playback-diagnostic.js';
import { child, childText } from './xml.js';
import { ScoreError } from './types.js';

export interface PlaybackPoint { at: Fraction; intervalIndex: number; phase: number; order: number }
export interface PlaybackContext { passes: ReadonlyMap<string, number>; movementPass: number }
export interface PlaybackVisit { from: PlaybackPoint; to: PlaybackPoint; cursor: Fraction; context: PlaybackContext; exit: 'next' | 'repeat' | 'dc' | 'ds' | 'coda' | 'fine' | 'end' }
interface Origin { measure: IndexedScoreMeasure; order: number; start: Fraction }
export interface PlaybackFine { sound:Element; measure: IndexedScoreMeasure; divisions: Fraction; value: string; voice?: string; staff?: number }
interface Instruction { fine?: PlaybackFine; kind: 'forward' | 'backward' | 'ending' | 'ending-end' | 'segno' | 'coda' | 'dc' | 'ds' | 'tocoda' | 'fine'; value: string; passes?: number[]; afterJump?: boolean; origin: Origin }
interface Node { point: PlaybackPoint; instructions: Instruction[] }
interface Scope { id: string; start: number; end: number; extent: number; times: number; afterJump: boolean; origin: Origin }
interface Ending { start: number; end: number; passes: number[]; owner: string; origin: Origin }
interface Region { id: string; start: number; end: number; maximumPass: number; origin: Origin; instruction: Instruction; target: Instruction | undefined }
type HistoricalTarget = (measure: IndexedScoreMeasure) => 'on-visit' | 'disconnected' | undefined;
/** The destination of a historical jump is needed by a performed action or its pass condition. */
export class UnresolvedPlaybackTarget extends ScoreError {}
type PlaybackCondition = boolean | UnresolvedPlaybackTarget;
function requireCondition(condition: PlaybackCondition): boolean {
  if (condition instanceof UnresolvedPlaybackTarget) throw condition;
  return condition;
}
export interface WrittenPassOwner { element: Element; kind: 'repeat' | 'dc' | 'ds' }
export interface PlaybackItinerary {
  writtenOwner(point: PlaybackPoint): WrittenPassOwner | undefined;
  counterFor(owner: WrittenPassOwner): string | undefined;
  visits: PlaybackVisit[];
  terminal: { reason: 'fine' | 'end'; point: PlaybackPoint; cursor: Fraction; fine?: PlaybackFine[] };
  point(measure: IndexedScoreMeasure, at: Fraction, element?: Element | 'control-track'): PlaybackPoint;
  pass(point: PlaybackPoint, context: PlaybackContext): number;
  condition(passes: readonly number[] | undefined, point: PlaybackPoint, context: PlaybackContext): PlaybackCondition;
  applies(passes: readonly number[] | undefined, point: PlaybackPoint, context: PlaybackContext): boolean;
}
export function comparePlaybackPoints(a: PlaybackPoint, b: PlaybackPoint): number {
  return a.intervalIndex - b.intervalIndex || a.at.compare(b.at) || (a.order === b.order ? 0 : a.order - b.order);
}
export function playbackContains(visit: Pick<PlaybackVisit, 'from' | 'to'>, point: PlaybackPoint): boolean {
  return comparePlaybackPoints(point, visit.from) >= 0 && comparePlaybackPoints(point, visit.to) < 0;
}
const token = (value: string) => value.replace(/[\t\n\r ]+/gu, ' ').replace(/^ | $/gu, '');
export function soundNavigation(sound:Element) {
  const entries: {kind:Instruction['kind'];value:string}[]=[];
  for(const [attribute,kind] of [['forward-repeat','forward'],['segno','segno'],['coda','coda'],['dacapo','dc'],['dalsegno','ds'],['tocoda','tocoda'],['fine','fine']] as const) {
    const raw=sound.getAttribute(attribute);
    if(raw!==null && (!['forward-repeat','dacapo'].includes(attribute) || raw==='yes')) entries.push({kind,value:token(raw)});
  }
  return entries;
}
function navigationName(kind: Instruction['kind']): UiMessageDescriptor {
  const names = { forward: 'Forward repeat', backward: 'Backward repeat', ending: 'Alternate ending', 'ending-end': 'End of alternate ending', segno: 'Segno', coda: 'Coda', dc: 'Da capo (D.C.)', ds: 'Dal segno (D.S.)', tocoda: 'To Coda', fine: 'Fine' };
  return uiMessage(names[kind]);
}
function declarationName(instruction: Instruction): UiMessageDescriptor {
  return uiMessage('{instruction} ({value})', { instruction: navigationName(instruction.kind), value: instruction.value });
}
function diagnostic(origin: Origin, point: PlaybackPoint, reason: string | UiMessageDescriptor, other?: { origin: Origin; point: PlaybackPoint }): never {
  throw new ScoreError('unsupported-musicxml', uiMessage('Part {part}, measure {measure}, beat offset {beat}: {reason}{other}', {
    ...playbackLocation(origin.measure), beat: point.at.sub(origin.start).toFraction(),
    reason: typeof reason === 'string' ? uiMessage(reason) : reason,
    other: other ? uiMessage(' Other declaration: part {part}, measure {measure}, beat offset {beat}.', { ...playbackLocation(other.origin.measure), beat: other.point.at.sub(other.origin.start).toFraction() }) : '',
  }));
}
/** Resolve authored navigation order and ownership before unfolding a performance. */
function* navigationGraph(timeline: MeasureTimeline, signal?: AbortSignal, historicalTarget?: HistoricalTarget) {
  const nodesByKey = new Map<string, Node>();
  type NavigationPosition = { point: PlaybackPoint; before: boolean; origins: Origin[]; instruction: Instruction; firstInterval: number; lastInterval: number };
  type SourceOrderGraph = { edges: ReadonlyMap<NavigationPosition, ReadonlySet<NavigationPosition>>; previous: ReadonlyMap<NavigationPosition, ReadonlySet<NavigationPosition>>; members: ReadonlyMap<NavigationPosition, NavigationPosition[]>; levels: ReadonlyMap<NavigationPosition, number> };
  type AuthoredPoint = { measure: IndexedScoreMeasure; order: number; point: PlaybackPoint };
  const authoredPoints = new WeakMap<PlaybackPoint, AuthoredPoint>();
  const sourceOrders = new Map<Instruction, { position: NavigationPosition; group: NavigationPosition; graph: SourceOrderGraph }>();
  const navigationPositions = new Map<string, NavigationPosition[]>();
  const structuralPositions = new Map<string, Node[]>();
  const coordinate = (point: Pick<PlaybackPoint, 'at' | 'phase'>) => JSON.stringify([point.at.toFraction(), point.phase]);
  let resolvedPositions = false;
  const key = (point: PlaybackPoint) => JSON.stringify([point.intervalIndex, point.at.toFraction(), point.order]);
  const node = (point: PlaybackPoint) => { const id = key(point); let value = nodesByKey.get(id); if (!value) { value = { point, instructions: [] }; nodesByKey.set(id, value); } return value; };
  const point: PlaybackItinerary['point'] = (measure, at, element) => {
    const intervalIndex = timeline.intervalAt(measure, at) ?? (at.compare(0) < 0 ? -1 : timeline.intervals.length);
    // Independent track writes follow the XML controls at a beat, after navigation entries and before exits.
    const track = element === 'control-track';
    let owner = track ? undefined : element;
    while (owner && owner.parentNode !== measure.element && owner.parentNode?.nodeType === 1) owner = owner.parentNode as Element;
    const order = track ? measure.entries.length * 4 : owner ? measure.entries.findIndex(entry => entry.node === owner) * 4 : 0;
    const original: PlaybackPoint = { at, intervalIndex, phase: timeline.controlPhase(at, intervalIndex), order };
    if (!resolvedPositions) return original;
    let lower: PlaybackPoint | undefined, upper: PlaybackPoint | undefined;
    const before = (boundary: PlaybackPoint) => { if (!upper || comparePlaybackPoints(boundary, upper) < 0) upper = boundary; };
    const after = (boundary: PlaybackPoint) => { if (!lower || comparePlaybackPoints(boundary, lower) > 0) lower = boundary; };
    for (const boundary of structuralPositions.get(coordinate(original)) ?? []) {
      if (comparePlaybackPoints(original, boundary.point) < 0) before(boundary.point); else after(boundary.point);
    }
    const markers = navigationPositions.get(coordinate(original)) ?? [], inherited: NavigationPosition[] = [];
    for (const marker of markers) {
      const local = track ? undefined : marker.origins.find(origin => origin.measure === measure) ?? marker.origins.find(origin => origin.measure.partId === measure.partId);
      if (!local) { inherited.push(marker); continue; }
      const preceding = local.measure.measureIndex < measure.measureIndex || local.measure === measure && local.order * 4 + (marker.before ? -1 : 1) < order;
      if (preceding) after(marker.point); else before(marker.point);
    }
    inherited.sort((a, b) => comparePlaybackPoints(a.point, b.point));
    const remaining: NavigationPosition[] = [];
    for (const marker of inherited) {
      const interval = Math.min(upper?.intervalIndex ?? Infinity, Math.max(lower?.intervalIndex ?? -Infinity, intervalIndex));
      if (interval < marker.firstInterval) { if (!lower || comparePlaybackPoints(marker.point, lower) > 0) before(marker.point); }
      else if (interval > marker.lastInterval) { if (!upper || comparePlaybackPoints(marker.point, upper) < 0) after(marker.point); }
      else remaining.push(marker);
    }
    for (const marker of remaining) if (marker.before && (!upper || comparePlaybackPoints(marker.point, upper) < 0)) after(marker.point);
    for (const marker of remaining) if (!marker.before && (!lower || comparePlaybackPoints(marker.point, lower) > 0)) before(marker.point);
    const slot = Math.min(upper?.intervalIndex ?? Infinity, Math.max(lower?.intervalIndex ?? -Infinity, intervalIndex));
    const low = lower?.intervalIndex === slot ? lower.order : -Infinity, high = upper?.intervalIndex === slot ? upper.order : Infinity;
    const resolved = { ...original, intervalIndex: slot, order: Number.isFinite(low) ? Number.isFinite(high) ? (low + high) / 2 : low + 0.5 : Number.isFinite(high) ? high - 0.5 : order };
    authoredPoints.set(resolved, { measure, order, point: original });
    return resolved;
  };
  let work = 0;
  for (const [intervalIndex, interval] of timeline.intervals.entries()) {
    if (++work % 256 === 0) { throwIfAborted(signal); yield; }
    node({ at: interval.start, intervalIndex, phase: timeline.controlPhase(interval.start, intervalIndex), order: -Number.MAX_SAFE_INTEGER }); node({ at: interval.end, intervalIndex, phase: timeline.controlPhase(interval.end, intervalIndex), order: Number.MAX_SAFE_INTEGER });
  }
  const declarations = new Map<string, { instruction: Instruction; point: PlaybackPoint; position?: NavigationPosition }>();
  const add = (at: PlaybackPoint, instruction: Instruction) => {
    const shared = JSON.stringify([at.at.toFraction(), at.phase, instruction.kind, ['segno', 'coda'].includes(instruction.kind) ? instruction.value : '']);
    const prior = declarations.get(shared);
    if (prior && prior.instruction.origin.measure.partId !== instruction.origin.measure.partId) {
      const identity = (value: Instruction) => JSON.stringify([value.value, value.passes, value.afterJump]);
      if (identity(prior.instruction) !== identity(instruction)) diagnostic(instruction.origin, at, uiMessage('Conflicting playback navigation declarations: {first} and {second}.', { first: declarationName(prior.instruction), second: declarationName(instruction) }), { origin: prior.instruction.origin, point: prior.point });
      if (prior.position) { prior.position.origins.push(instruction.origin); prior.position.firstInterval = Math.min(prior.position.firstInterval, at.intervalIndex); prior.position.lastInterval = Math.max(prior.position.lastInterval, at.intervalIndex); }
      return;
    }
    const position = Math.abs(at.order) < Number.MAX_SAFE_INTEGER ? { point: at, before: ['segno', 'coda', 'forward'].includes(instruction.kind), origins: [instruction.origin], instruction, firstInterval: at.intervalIndex, lastInterval: at.intervalIndex } : undefined;
    if (position) { const id = coordinate(at), values = navigationPositions.get(id) ?? []; values.push(position); navigationPositions.set(id, values); }
    declarations.set(shared, { instruction, point: at, ...(position ? { position } : {}) });
    if (!position) node(at).instructions.push(instruction);
  };
  for (const measure of timeline.measureMap.values()) {
    for (const [order, entry] of measure.entries.entries()) {
      if (++work % 256 === 0) { throwIfAborted(signal); yield; }
      if (entry.node.nodeType !== 1) continue;
      const element = entry.node as Element; if (element.namespaceURI !== measure.element.namespaceURI) continue;
      const origin = { measure, order, start: timeline.start(measure) };
      if (element.localName === 'barline') {
        const side = element.getAttribute('location') ?? 'right';
        const intervalIndex = timeline.boundaryInterval(measure, side === 'right' ? 'right' : 'left');
        const boundary = side === 'right' ? timeline.rightBoundary(measure) : timeline.start(measure);
        const at = { at: boundary, intervalIndex, phase: timeline.controlPhase(boundary, intervalIndex), order: side === 'right' ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER };
        const repeat = child(element, 'repeat'), ending = child(element, 'ending');
        if (ending) {
          const kind = ending.getAttribute('type') === 'start' ? 'ending' : 'ending-end';
          if (kind === 'ending' && side !== 'left') diagnostic(origin, at, 'MIDI export requires an ending to start at a measure boundary.');
          add(at, { kind, value: ending.getAttribute('number') ?? '', origin });
        }
        if (repeat) {
          const kind = repeat.getAttribute('direction') === 'forward' ? 'forward' : 'backward';
          if (kind === 'forward' && side !== 'left') diagnostic(origin, at, 'MIDI export requires forward repeats at the start of a measure.');
          if (kind === 'backward' && side !== 'right') diagnostic(origin, at, 'MIDI export requires backward repeats at the end of a measure.');
          add(at, { kind, value: repeat.getAttribute('times') ?? '2', afterJump: repeat.getAttribute('after-jump') === 'yes', origin });
        }
      }
      if (element.localName !== 'sound' && element.localName !== 'direction') continue;
      const direction = element.localName === 'direction' ? element : undefined, sound = playbackSound(element);
      if (!sound) continue;
      const at = point(measure, timeline.at(measure, performancePosition(sound, measure.start.add(entry.before), entry.divisions, direction)), element);
      for (const {kind,value} of soundNavigation(sound)) {
        const passes = playbackPasses(sound.getAttribute('time-only'), historicalTarget?.(measure) !== 'disconnected');
        // Labels and forward-repeat include controls on the same sound at their entry.
        const position = { ...at, order: at.order + (['segno', 'coda', 'forward'].includes(kind) ? -1 : 1) };
        const voice = direction && childText(direction,'voice'), staff = direction && childText(direction,'staff');
        const fine = kind === 'fine' && value !== 'yes' ? {
          sound, measure, divisions: entry.divisions, value, ...(voice ? { voice } : {}), ...(staff ? { staff:Number(staff) } : {}),
        } : undefined;
        add(position, { kind, value, ...(fine ? { fine } : {}), ...(passes ? { passes } : {}), origin });
      }
    }
  }
  for (const boundary of nodesByKey.values()) if (boundary.instructions.length) {
    const id = coordinate(boundary.point), values = structuralPositions.get(id) ?? []; values.push(boundary); structuralPositions.set(id, values);
  }
  // Same authored points coalesce; strict order edges determine the shared execution levels.
  for (const positions of navigationPositions.values()) {
    const byPart = new Map<string, { position: NavigationPosition; origin: Origin }[]>();
    const representatives = new Map(positions.map(position => [position, position]));
    const representative = (position: NavigationPosition): NavigationPosition => {
      let root = position;
      while (representatives.get(root) !== root) root = representatives.get(root)!;
      while (position !== root) { const next = representatives.get(position)!; representatives.set(position, root); position = next; }
      return root;
    };
    for (const position of positions) for (const origin of position.origins) {
      const values = byPart.get(origin.measure.partId) ?? []; values.push({ position, origin }); byPart.set(origin.measure.partId, values);
      if (++work % 256 === 0) { throwIfAborted(signal); yield; }
    }
    const authoredOrder = (value: { position: NavigationPosition; origin: Origin }) => value.origin.order * 4 + (value.position.before ? -1 : 1);
    for (const values of byPart.values()) {
      values.sort((a, b) => a.origin.measure.measureIndex - b.origin.measure.measureIndex || authoredOrder(a) - authoredOrder(b));
      for (let i = 1; i < values.length; i++) {
        const previous = values[i - 1]!, current = values[i]!;
        if (previous.origin.measure === current.origin.measure && authoredOrder(previous) === authoredOrder(current)) representatives.set(representative(current.position), representative(previous.position));
      }
    }
    const groups = [...new Set(positions.map(representative))];
    const edges = new Map(groups.map(position => [position, new Set<NavigationPosition>()])), predecessors = new Map(groups.map(position => [position, new Set<NavigationPosition>()])), incoming = new Map(groups.map(position => [position, 0])), levels = new Map(groups.map(position => [position, 0]));
    const members = new Map(groups.map(position => [position, [] as NavigationPosition[]]));
    for (const position of positions) {
      members.get(representative(position))!.push(position);
      if (++work % 256 === 0) { throwIfAborted(signal); yield; }
    }
    const slots = new Map(groups.map(position => [position, position.point.intervalIndex]));
    for (const position of positions) { const group = representative(position); slots.set(group, Math.max(slots.get(group)!, position.lastInterval)); }
    for (const values of byPart.values()) for (let i = 1; i < values.length; i++) {
      const previous = values[i - 1]!, current = values[i]!;
      if (previous.origin.measure === current.origin.measure && authoredOrder(previous) === authoredOrder(current)) continue;
      const from = representative(previous.position), to = representative(current.position);
      if (!edges.get(from)!.has(to)) { edges.get(from)!.add(to); predecessors.get(to)!.add(from); incoming.set(to, incoming.get(to)! + 1); }
      if (++work % 256 === 0) { throwIfAborted(signal); yield; }
    }
    const ready = groups.filter(position => !incoming.get(position));
    for (let i = 0; i < ready.length; i++) for (const next of edges.get(ready[i]!)!) {
      levels.set(next, Math.max(levels.get(next)!, levels.get(ready[i]!)! + 1));
      slots.set(next, Math.max(slots.get(next)!, slots.get(ready[i]!)!));
      incoming.set(next, incoming.get(next)! - 1); if (!incoming.get(next)) ready.push(next);
      if (++work % 256 === 0) { throwIfAborted(signal); yield; }
    }
    if (ready.length !== groups.length) {
      const unresolved = positions.filter(position => incoming.get(representative(position)));
      const first = unresolved[0]!, firstOrigin = first.origins[0]!;
      const other = unresolved.flatMap(position => position.origins.map(origin => ({ origin, point: position.point }))).find(value => value.origin.measure.partId !== firstOrigin.measure.partId)!;
      diagnostic(firstOrigin, first.point, 'Parts declare conflicting same-beat navigation order.', other);
    }
    const graph: SourceOrderGraph = { edges, previous: predecessors, members, levels };
    for (const position of positions) {
      const shared = { ...position.point, intervalIndex: slots.get(representative(position))!, order: levels.get(representative(position))! * 4 };
      for (const origin of position.origins) for (const boundary of structuralPositions.get(coordinate(shared)) ?? []) {
        const authored = { ...shared, intervalIndex: timeline.intervalAt(origin.measure, shared.at) ?? position.point.intervalIndex, order: origin.order * 4 + (position.before ? -1 : 1) };
        if ((comparePlaybackPoints(authored, boundary.point) < 0) !== (comparePlaybackPoints(shared, boundary.point) < 0)) {
          const opposite = position.origins.find(other => {
            const otherPoint = { ...shared, intervalIndex: timeline.intervalAt(other.measure, shared.at) ?? position.point.intervalIndex, order: other.order * 4 + (position.before ? -1 : 1) };
            return (comparePlaybackPoints(otherPoint, boundary.point) < 0) !== (comparePlaybackPoints(authored, boundary.point) < 0);
          });
          diagnostic(origin, authored, 'Shared navigation declarations cross a repeat or ending boundary.', opposite ? { origin: opposite, point: shared } : { origin: boundary.instructions[0]!.origin, point: boundary.point });
        }
      }
      Object.assign(position.point, shared);
      sourceOrders.set(position.instruction, { position, group: representative(position), graph });
      node(position.point).instructions.push(position.instruction);
    }
  }
  resolvedPositions = true;
  const nodes = [...nodesByKey.values()].sort((a, b) => comparePlaybackPoints(a.point, b.point));
  const instructionIndices = new Map<Instruction, number>();
  /** Queue levels prune impossible graph searches; only source edges establish reachability. */
  function* reachable(graph: SourceOrderGraph, from: NavigationPosition, to: NavigationPosition): Generator<void, boolean> {
    if (graph.levels.get(from)! >= graph.levels.get(to)!) return false;
    const pending = [from], seen = new Set(pending), lastLevel = graph.levels.get(to)!;
    while (pending.length) for (const next of graph.edges.get(pending.pop()!)!) {
      if (++work % 256 === 0) { throwIfAborted(signal); yield; }
      if (next === to) return true;
      if (!seen.has(next) && graph.levels.get(next)! < lastLevel) { seen.add(next); pending.push(next); }
    }
    return false;
  }
  function* sourceOrder(left: Instruction, right: Instruction): Generator<void, number | undefined> {
    const leftPoint = nodes[instructionIndices.get(left)!]!.point, rightPoint = nodes[instructionIndices.get(right)!]!.point;
    const physical = leftPoint.at.compare(rightPoint.at) || leftPoint.phase - rightPoint.phase;
    if (physical) return Math.sign(physical);
    const a = sourceOrders.get(left), b = sourceOrders.get(right);
    if (a && b) {
      if (a.group === b.group) return 0;
      for (const first of a.position.origins) {
        const second = b.position.origins.find(origin => origin.measure.partId === first.measure.partId);
        if (second) return Math.sign(first.measure.measureIndex - second.measure.measureIndex || first.order * 4 + (a.position.before ? -1 : 1) - second.order * 4 - (b.position.before ? -1 : 1));
      }
      if (yield* reachable(a.graph, a.group, b.group)) return -1;
      if (yield* reachable(a.graph, b.group, a.group)) return 1;
      for (const boundary of structuralPositions.get(coordinate(leftPoint)) ?? []) {
        const first = comparePlaybackPoints(leftPoint, boundary.point), second = comparePlaybackPoints(rightPoint, boundary.point);
        if (first < 0 && second > 0) return -1;
        if (first > 0 && second < 0) return 1;
      }
      return undefined;
    }
    // Barline operations already have an explicit structural side and common boundary.
    return Math.sign(comparePlaybackPoints(leftPoint, rightPoint));
  }
  const repeatMarks:RepeatMark<Instruction>[]=[];
  const labels = new Map<string, { index: number; origin: Origin; instruction: Instruction }>();
  for (const [index, current] of nodes.entries()) for (const instruction of current.instructions) {
    instructionIndices.set(instruction, index);
    if (++work % 256 === 0) { throwIfAborted(signal); yield; }
    const {kind}=instruction;
    if (kind==='forward'||kind==='backward'||kind==='ending'||kind==='ending-end') repeatMarks.push({kind,at:index,origin:instruction});
    if (instruction.kind === 'segno' || instruction.kind === 'coda') {
      const name = `${instruction.kind}:${instruction.value}`, prior = labels.get(name);
      if (prior && prior.index !== index) diagnostic(instruction.origin, current.point, uiMessage('Playback target {target} occurs at different positions.', { target: instruction.value }), { origin: prior.origin, point: nodes[prior.index]!.point });
      labels.set(name, { index, origin: instruction.origin, instruction });
    }
  }
  const written=repeatStructure(repeatMarks,nodes.length-1);
  const unclosed=written.forward[0];
  if (unclosed) diagnostic(unclosed.origin.origin,nodes[unclosed.at]!.point,'A forward repeat has no closing backward repeat.');
  const scopes:Scope[]=written.scopes.map(({id,start,end,extent,closing})=>{
    const instruction=closing.origin,times=Number(instruction.value);
    if (!Number.isSafeInteger(times)||times<1||times>100000) diagnostic(instruction.origin,nodes[end]!.point,'Repeat count exceeds the MIDI playback duration budget.');
    return {id,start,end,extent,times,afterJump:instruction.afterJump??false,origin:instruction.origin};
  });
  const endings:Ending[]=written.endings.map(({start,end,opening,owner})=>({start,end,passes:playbackPasses(opening.origin.value)!,owner,origin:opening.origin.origin}));
  const regions: Region[] = [], targets = new Map<Instruction, number | UnresolvedPlaybackTarget | null>(), targetAnchors = new Map<Instruction, Instruction>();
  const unboundReturns: { instruction: Instruction; point: PlaybackPoint; error: UnresolvedPlaybackTarget }[] = [];
  function* resolveTarget(instruction: Instruction, point: PlaybackPoint) {
    if (instruction.kind === 'dc') return 0;
    const label = labels.get(`${instruction.kind === 'ds' ? 'segno' : 'coda'}:${instruction.value}`);
    if (!label) diagnostic(instruction.origin, point, uiMessage('Playback jump {instruction} has no matching named target {target}.', { instruction: navigationName(instruction.kind), target: instruction.value }));
    const relation = yield* sourceOrder(instruction, label.instruction);
    if (relation === undefined) diagnostic(instruction.origin, point, uiMessage('The order of {instruction} and target {target} is ambiguous.', { instruction: navigationName(instruction.kind), target: instruction.value }), { origin: label.origin, point: nodes[label.index]!.point });
    if (instruction.kind === 'ds' ? relation !== 1 : relation !== -1) diagnostic(instruction.origin, point, uiMessage('Playback jump {instruction} target {target} has the wrong direction.', { instruction: navigationName(instruction.kind), target: instruction.value }));
    targetAnchors.set(instruction, label.instruction);
    return label.index;
  }
  for (const [index, current] of nodes.entries()) for (const instruction of current.instructions) {
    if (++work % 256 === 0) { throwIfAborted(signal); yield; }
    if (!['dc', 'ds', 'tocoda'].includes(instruction.kind)) continue;
    let target: number;
    try { target = yield* resolveTarget(instruction, current.point); }
    catch (error) {
      const history = historicalTarget?.(instruction.origin.measure);
      if (!(error instanceof ScoreError) || !history) throw error;
      const missing = new UnresolvedPlaybackTarget(error.code, error.displayMessage);
      // A disconnected transfer can be omitted from the historical route. Its
      // written boundary still participates in the ownership of earlier events.
      targets.set(instruction, history === 'disconnected' ? null : missing);
      if (instruction.kind !== 'tocoda') unboundReturns.push({ instruction, point: current.point, error: missing });
      continue;
    }
    targets.set(instruction, target);
    if (instruction.kind !== 'tocoda') regions.push({ id: `return:${regions.length}`, start: target, end: index, maximumPass: instruction.passes?.reduce((maximum, pass) => Math.max(maximum, pass), 2) ?? 2, origin: instruction.origin, instruction, target: targetAnchors.get(instruction) });
  }
  type BoundaryCut = { before: Map<string, { measure: IndexedScoreMeasure; order: number }>; after: Map<string, { measure: IndexedScoreMeasure; order: number }> };
  const boundaryCuts = new Map<Instruction, BoundaryCut>();
  const authoredOrder = (a: { measure: IndexedScoreMeasure; order: number }, b: { measure: IndexedScoreMeasure; order: number }) => a.measure.measureIndex - b.measure.measureIndex || a.order - b.order;
  // Retain proven source cuts once; synchronous event consumers use the same return boundaries.
  for (const boundary of [...regions.flatMap(region => [region.target, region.instruction]), ...unboundReturns.map(jump => jump.instruction)]) {
    if (!boundary || boundaryCuts.has(boundary)) continue;
    const source = sourceOrders.get(boundary)!, cut: BoundaryCut = { before: new Map(), after: new Map() };
    for (const [side, edges] of [[cut.before, source.graph.previous], [cut.after, source.graph.edges]] as const) {
      const pending = [source.group], seen = new Set(pending);
      while (pending.length) {
        const group = pending.pop()!;
        for (const member of source.graph.members.get(group)!) for (const origin of member.origins) {
          const position = { measure: origin.measure, order: origin.order * 4 + (member.before ? -1 : 1) }, previous = side.get(origin.measure.partId);
          if (!previous || (side === cut.before ? authoredOrder(position, previous) > 0 : authoredOrder(position, previous) < 0)) side.set(origin.measure.partId, position);
          if (++work % 256 === 0) { throwIfAborted(signal); yield; }
        }
        for (const next of edges.get(group)!) {
          if (!seen.has(next)) { seen.add(next); pending.push(next); }
          if (++work % 256 === 0) { throwIfAborted(signal); yield; }
        }
      }
    }
    boundaryCuts.set(boundary, cut);
  }
  const boundaryOrder = (position: PlaybackPoint, boundary: PlaybackPoint, anchor?: Instruction, instruction?: Instruction): number | undefined => {
    const physical = position.at.compare(boundary.at) || position.phase - boundary.phase;
    if (physical) return Math.sign(physical);
    const source = instruction ? sourceOrders.get(instruction) : undefined, original = authoredPoints.get(position);
    if (!anchor) return Math.sign(comparePlaybackPoints(original?.point ?? position, boundary));
    if (source?.group === sourceOrders.get(anchor)?.group) return 0;
    const cut = boundaryCuts.get(anchor)!;
    const origins = source ? source.position.origins.map(origin => ({ measure: origin.measure, order: origin.order * 4 + (source.position.before ? -1 : 1) })) : original ? [original] : [];
    for (const origin of origins) {
      const before = cut.before.get(origin.measure.partId), after = cut.after.get(origin.measure.partId);
      if (before && authoredOrder(origin, before) <= 0) return -1;
      if (after && authoredOrder(origin, after) >= 0) return 1;
    }
    for (const structural of structuralPositions.get(coordinate(position)) ?? []) {
      const first = comparePlaybackPoints(original?.point ?? position, structural.point), second = comparePlaybackPoints(boundary, structural.point);
      if (first <= 0 && second > 0) return -1;
      if (first >= 0 && second < 0) return 1;
    }
    return undefined;
  };
  // An unbound return could enclose an earlier event. Its own pass stays at one
  // until it takes a jump; only a different condition result depends on its target.
  function returnCondition(position: PlaybackPoint, active: boolean, onFirstPass: boolean, instruction?: Instruction): PlaybackCondition {
    if (active !== onFirstPass) for (const jump of unboundReturns) {
      if ((boundaryOrder(position, jump.point, jump.instruction, instruction) ?? 0) <= 0) return jump.error;
    }
    return active;
  }
  const containsRegion = (outer: Region, inner: Region) => {
    const start = boundaryOrder(nodes[inner.start]!.point, nodes[outer.start]!.point, outer.target, inner.target);
    const end = boundaryOrder(nodes[inner.end]!.point, nodes[outer.end]!.point, outer.instruction, inner.instruction);
    return start !== undefined && start >= 0 && end !== undefined && end <= 0;
  };
  const regionAt = (position: PlaybackPoint, instruction?: Instruction) => {
    // An unknown same-beat relation belongs to a unique compatible region; action order is checked when active.
    const candidates = regions.filter(region => (boundaryOrder(position, nodes[region.start]!.point, region.target, instruction) ?? 0) >= 0 && (boundaryOrder(position, nodes[region.end]!.point, region.instruction, instruction) ?? 0) <= 0);
    let first = candidates[0];
    for (const candidate of candidates) if (first && candidate !== first && containsRegion(first, candidate)) first = candidate;
    const incompatible = first && candidates.find(other => other !== first && !containsRegion(other, first!));
    if (first && incompatible) diagnostic(first.origin, nodes[first.end]!.point, 'Playback navigation has incompatible conditional owners.', { origin: incompatible.origin, point: nodes[incompatible.end]!.point });
    return first;
  };
  bindRepeatEndings(scopes,endings,index=>nodes[index]!.point.intervalIndex,ending=>regionAt(nodes[ending.start]!.point)?.id);
  for (const ending of endings) if (!ending.owner) diagnostic(ending.origin,nodes[ending.start]!.point,'An alternate ending has no unique playback owner.');
  const indexAt = (position: PlaybackPoint) => {
    let low = 0, high = nodes.length;
    while (low < high) { const middle = (low + high) >>> 1; if (comparePlaybackPoints(nodes[middle]!.point, position) <= 0) low = middle + 1; else high = middle; }
    return Math.max(0, low - 1);
  };
  const ownerAt = (position: PlaybackPoint, instruction?:Instruction) => {
    const index=indexAt(position);
    return scopes.filter(scope=>scope.start<=index&&index<=scope.extent).sort((a,b)=>b.start-a.start||a.extent-b.extent)[0] ?? regionAt(position,instruction);
  };
  const ownerPass = (owner: Scope | Region | undefined, context: PlaybackContext) =>
    owner ? context.passes.get(owner.id) ?? 1 : context.movementPass;
  const pass = (position: PlaybackPoint, context: PlaybackContext, instruction?: Instruction) => ownerPass(ownerAt(position, instruction), context);
  const condition: PlaybackItinerary['condition'] = (only, position, context) => {
    if (!only) return true;
    const owner = ownerAt(position), active = only.includes(ownerPass(owner, context));
    return !unboundReturns.length || owner && !('instruction' in owner) ? active : returnCondition(position, active, only.includes(1));
  };
  const applies: PlaybackItinerary['applies'] = (only, position, context) => requireCondition(condition(only, position, context));
  const elementOf=(owner:Scope|Region)=>owner.origin.measure.entries[owner.origin.order]!.node as Element;
  const writtenOwner=(position:PlaybackPoint):WrittenPassOwner|undefined=>{
    const owner=ownerAt(position);
    if(owner)return {element:elementOf(owner),kind:'instruction' in owner ? owner.instruction.kind==='dc'?'dc':'ds' : 'repeat'};
  };
  const counterFor=(owner:WrittenPassOwner)=>owner.kind==='repeat' ? scopes.find(s=>elementOf(s)===owner.element)?.id
    : regions.find(r=>r.instruction.kind===owner.kind&&elementOf(r)===owner.element)?.id;
  const phaseActions = new Map<string, Instruction[]>();
  for (const [instruction, index] of instructionIndices) if (['fine', 'dc', 'ds', 'tocoda'].includes(instruction.kind)) {
    const key = coordinate(nodes[index]!.point), actions = phaseActions.get(key) ?? [];
    actions.push(instruction); phaseActions.set(key, actions);
  }
  const navigationState = (instruction: Instruction, index: number, context: PlaybackContext) => {
    if (targets.get(instruction) === null) return { region: undefined, active: false };
    const isReturn = instruction.kind === 'dc' || instruction.kind === 'ds';
    const region = isReturn ? regions.find(region => region.instruction === instruction) : regionAt(nodes[index]!.point, instruction);
    // A return increments its own counter only after it transfers to its target.
    const currentPass = region ? context.passes.get(region.id) ?? 1 : isReturn ? 1 : pass(nodes[index]!.point, context, instruction);
    const activeOn = (visit: number, inReturn: boolean) => instruction.passes ? instruction.passes.includes(visit)
      : instruction.kind === 'fine' ? !inReturn || visit > 1 : visit === (instruction.kind === 'tocoda' ? 2 : 1);
    const active = activeOn(currentPass, !!region);
    if (unboundReturns.length && !isReturn) requireCondition(returnCondition(nodes[index]!.point, active, activeOn(1, true), instruction));
    return { region, active };
  };
  const endingApplies = (ending: Ending, context: PlaybackContext) => {
    const active = ending.passes.includes(context.passes.get(ending.owner) ?? 1);
    return unboundReturns.length && regions.some(region => region.id === ending.owner)
      ? requireCondition(returnCondition(nodes[ending.start]!.point, active, ending.passes.includes(1))) : active;
  };
  function* assertSourceOrder(anchor: Instruction, context: PlaybackContext): Generator<void, void> {
    const anchorPoint = nodes[instructionIndices.get(anchor)!]!.point;
    for (const other of phaseActions.get(coordinate(anchorPoint)) ?? []) {
      if (++work % 256 === 0) { throwIfAborted(signal); yield; }
      if (other === anchor || !navigationState(other, instructionIndices.get(other)!, context).active) continue;
      if ((yield* sourceOrder(anchor, other)) === undefined) {
        const reference = (value: Instruction) => ['segno', 'coda', 'ds', 'tocoda'].includes(value.kind) ? declarationName(value) : navigationName(value.kind);
        diagnostic(anchor.origin, anchorPoint, uiMessage('The order of {first} and {second} is ambiguous.', { first: reference(anchor), second: reference(other) }), { origin: other.origin, point: nodes[instructionIndices.get(other)!]!.point });
      }
    }
  }
  return {nodes,point,pass,condition,applies,writtenOwner,counterFor,scopes,endings,endingApplies,regions,targets,targetAnchors,navigationState,assertSourceOrder};
}

/** Written ending dependencies use the same return regions and authored boundary order as playback. */
export function writtenReturnEndings(timeline:MeasureTimeline) {
  const {regions,endings,nodes}=finishPlayback(navigationGraph(timeline));
  const owners=new Map(regions.map(region=>[region.id,{
    id:region.id,first:region.target?timeline.groupIndex(region.target.origin.measure):0,last:timeline.groupIndex(region.origin.measure)
  }]));
  const result=new Map<Element,{id:string;first:number;last:number}>();
  for(const ending of endings) {
    const owner=owners.get(ending.owner); if (!owner) continue;
    const {measure,order}=ending.origin;
    const end=nodes[ending.end]!.point.intervalIndex;
    owner.first=Math.min(owner.first,timeline.groupIndex(measure));
    owner.last=Math.max(owner.last,timeline.intervals[end]!.groupIndex);
    result.set(measure.entries[order]!.node as Element,owner);
  }
  return result;
}

/** One state machine drives synchronous score edits and yielding MIDI derivation. */
export function* playbackItinerarySteps(timeline: MeasureTimeline, signal?: AbortSignal, historicalTarget?: HistoricalTarget): Generator<void, PlaybackItinerary> {
  const {nodes,point,pass,condition,applies,writtenOwner,counterFor,scopes,endings,endingApplies,targets,targetAnchors,navigationState,assertSourceOrder}=yield* navigationGraph(timeline,signal,historicalTarget);
  if (!nodes.length) {
    const firstPass = (only: readonly number[] | undefined) => !only || only.includes(1);
    return { visits: [], terminal: { reason: 'end', point: { at: timeline.scoreEnd, intervalIndex: 0, phase: 0, order: 0 }, cursor: new Fraction(0) }, point, writtenOwner,counterFor, pass: () => 1, condition: firstPass, applies: firstPass };
  }
  let work=0;
  const visits: PlaybackVisit[] = [], counters = new Map<string, number>(), seen = new Set<string>(), transitions: string[] = [];
  let cursor = new Fraction(0), index = 0, steps = 0, movementPass = 1, skipped: number | undefined;
  const terminal = (reason: 'fine' | 'end', fine?: PlaybackFine[]): PlaybackItinerary => {
    if (visits.length) visits.at(-1)!.exit = reason;
    return { visits, terminal: { reason, point: nodes[index]!.point, cursor, ...(fine?.length ? { fine } : {}) }, point,pass,condition,applies,writtenOwner,counterFor };
  };
  while (index < nodes.length) {
    throwIfAborted(signal);
    if (++work % 256 === 0) yield;
    const current = nodes[index]!, context = { passes: new Map(counters), movementPass };
    const state = JSON.stringify([index, [...counters].sort(([a], [b]) => a.localeCompare(b)), movementPass, skipped]);
    if (seen.has(state)) diagnostic(current.instructions[0]?.origin ?? { measure: timeline.measureMap.values().next().value!, order: 0, start: timeline.start(timeline.measureMap.values().next().value!) }, current.point, uiMessage('Playback navigation repeats an execution state: {trace}.', { trace: transitions.join(' → ') }));
    seen.add(state);
    for (const scope of scopes.filter(scope => scope.start === index)) if (!counters.has(scope.id)) counters.set(scope.id, 1);
    const ending = endings.find(ending => ending.start === index);
    if (ending && !endingApplies(ending, context)) {
      if (visits.length) visits.at(-1)!.exit = 'repeat';
      index = ending.end; skipped = index; continue;
    }
    const transfers: { target: number; kind: PlaybackVisit['exit']; instruction?: Instruction; scope?: Scope; region?: Region }[] = [];
    for (const instruction of current.instructions) {
      if (!['fine', 'dc', 'ds', 'tocoda'].includes(instruction.kind)) continue;
      const { region, active } = navigationState(instruction, index, context);
      if (!active) continue;
      const target = targets.get(instruction);
      if (target instanceof ScoreError) throw target;
      yield* assertSourceOrder(instruction, context);
      if (instruction.kind === 'fine') {
        transfers.push({ target: index, kind: 'fine', instruction });
      } else transfers.push({ target: target!, kind: instruction.kind === 'tocoda' ? 'coda' : instruction.kind as 'dc' | 'ds', instruction, ...(region ? { region } : {}) });
    }
    for (const scope of scopes.filter(scope => scope.end === index)) {
      movementPass = counters.get(scope.id) ?? 1;
      if (skipped !== index && movementPass < scope.times) transfers.push({ target: scope.start, kind: 'repeat', scope });
    }
    skipped = undefined;
    if (transfers.length > 1 && transfers.some(value => value.target !== transfers[0]!.target || value.kind !== transfers[0]!.kind)) {
      const origins = transfers.map(value => value.instruction?.origin ?? value.scope!.origin);
      diagnostic(origins[0]!, current.point, uiMessage('Conflicting playback navigation transfers: {transfers}.', { transfers: transfers.map(value => uiMessage('{instruction} → {target}', { instruction: navigationName(value.instruction?.kind ?? 'backward'), target: nodes[value.target]!.point.at.toFraction() })).reduce((first, second) => uiMessage('{first}; {second}', { first, second })) }), { origin: origins[1]!, point: current.point });
    }
    const transfer = transfers[0];
    if (transfer?.kind === 'fine') return terminal('fine', transfers.flatMap(item => item.instruction?.fine ? [item.instruction.fine] : []));
    if (transfer) {
      const from = transfer.instruction?.origin ?? transfer.scope!.origin;
      const target = nodes[transfer.target]!, to = target.instructions[0]?.origin ?? { measure: timeline.measureMap.values().next().value!, start: timeline.start(timeline.measureMap.values().next().value!) };
      const label = (origin: Pick<Origin, 'measure' | 'start'>, at: Fraction) => `${playbackLocation(origin.measure).part} / ${playbackLocation(origin.measure).measure} / ${at.sub(origin.start).toFraction()}`;
      transitions.push(`${label(from, current.point.at)} → ${label(to, target.point.at)}`);
      if (transitions.length > 16) transitions.shift();
      if (++steps > MAX_STANDARD_MIDI_EVENTS) diagnostic(transfer.instruction?.origin ?? transfer.scope!.origin, current.point, 'Expanded repeats exceed the MIDI event budget.');
      if (visits.length) visits.at(-1)!.exit = transfer.kind;
      if (transfer.scope) {
        movementPass = (counters.get(transfer.scope.id) ?? 1) + 1;
        counters.set(transfer.scope.id, movementPass);
        for (const nested of scopes) if (nested !== transfer.scope && nested.start >= transfer.scope.start && nested.end < transfer.scope.end) counters.delete(nested.id);
      } else if (transfer.region && transfer.kind !== 'coda') {
        const maximum = transfer.region.maximumPass;
        movementPass = Math.min(maximum + 1, (counters.get(transfer.region.id) ?? 1) + 1);
        counters.set(transfer.region.id, movementPass);
        for (const scope of scopes) if (scope.extent >= transfer.target && scope.start <= index) counters.set(scope.id, scope.afterJump ? 1 : scope.times);
      }
      const anchor = transfer.instruction ? targetAnchors.get(transfer.instruction) : nodes[transfer.target]!.instructions.find(value => value.kind === 'forward');
      if (anchor) yield* assertSourceOrder(anchor, { passes: counters, movementPass });
      index = transfer.target; continue;
    }
    if (index === nodes.length - 1) return terminal('end');
    const next = nodes[index + 1]!;
    if (current.point.intervalIndex !== next.point.intervalIndex) {
      if (++steps > MAX_STANDARD_MIDI_EVENTS) throw new ScoreError('unsupported-musicxml', 'Expanded repeats exceed the MIDI event budget.');
    }
    visits.push({ from: current.point, to: next.point, cursor, context: { passes: new Map(counters), movementPass }, exit: 'next' });
    cursor = cursor.add(next.point.at.sub(current.point.at));
    if (cursor.compare(100000) > 0) throw new ScoreError('unsupported-musicxml', 'Expanded MIDI playback exceeds 100000 quarter notes.');
    index++;
  }
  return terminal('end');
}
export function playbackItinerary(timeline: MeasureTimeline, signal?: AbortSignal, historicalTarget?: HistoricalTarget): PlaybackItinerary {
  return finishPlayback(playbackItinerarySteps(timeline, signal, historicalTarget));
}
