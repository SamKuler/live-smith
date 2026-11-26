import { contextViewInterval, mapViewPitch, nativePitchView, viewTransposition, fragmentViewInterval } from './layout-pitch-interval.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { contextAt, pitchToMidi, readPitch, type indexMusicXml, type IndexedScoreNote } from './index.js';
import { appendOrderedNoteChild, setPitch, setTab } from './operations.js';
import { child, childElements } from './xml.js';
import { resolveTransformPitch } from './event-transform-pitch.js';
import { transformError } from './event-transform-plan.js';
import type { Change, PlannedNote } from './rhythm-edit.js';

const endOf = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration);
export { resolveEventTransform, transformError } from './event-transform-plan.js';

export function transformedSource(change: Change, at: Fraction): IndexedScoreNote | undefined {
  if (!change.transform) return;
  const sourceAt = at.sub(change.after.start).add(change.before!.start);
  return [...change.originals].reverse().find(n => new Fraction(n.view.at).compare(sourceAt) <= 0) ?? change.originals[0];
}
export function transformInstrument(instruments: readonly string[], refs: readonly string[], sourcePart: string, targetPart: string, preserve: boolean, requested?: string, rest = false): { instrument?: string; required: boolean } {
  if (requested && !instruments.includes(requested)) transformError('Choose an instrument declared by the destination part.');
  if (rest && refs.length === 0) return { required: false };
  const preserved = preserve && !requested && refs.length > 0 && refs.every(ref => instruments.includes(ref));
  if (sourcePart !== targetPart && !requested && !preserved) {
    if (instruments.length > 1 || refs.length > 0 && instruments.length !== 1) return { required: true };
    return instruments[0] ? { instrument: instruments[0], required: false } : { required: false };
  }
  return requested ? { instrument: requested, required: false } : { required: false };
}

export function writeTransformTarget(element: Element, change: Change, original: IndexedScoreNote, context: ReturnType<typeof contextAt>, index: ReturnType<typeof indexMusicXml>): number | undefined {
  const transform = change.transform!, root = transform.root, lane = transform.lanes.get(original.view.id)!;
  const part = childElements(child(index.measures[0]!.element.ownerDocument!.documentElement!, 'part-list')!, 'score-part').find(p => p.getAttribute('id') === lane.partId)!;
  const instruments = childElements(part, 'score-instrument').map(n => n.getAttribute('id')!);
  if (!transform.preserveInstruments && (lane.partId !== original.view.partId || lane.instrumentId) && new Set(childElements(element, 'instrument').map(e => e.getAttribute('id'))).size > 1) transformError('These notes use multiple instruments. Keep their part, or select notes assigned to one instrument.');
  const refs = childElements(element, 'instrument').concat(childElements(element, 'play').filter(n => n.hasAttribute('id')));
  const decision = transformInstrument(instruments, refs.map(ref => ref.getAttribute('id')!), original.view.partId, lane.partId, !!transform.preserveInstruments, lane.instrumentId, original.view.kind === 'rest');
  if (decision.required) transformError('Choose a destination instrument in the lane fields.');
  const instrument = decision.instrument;
  if (instrument) {
    if (!child(element, 'instrument')) appendOrderedNoteChild(element, 'instrument').setAttribute('id', instrument);
    for (const ref of refs) ref.setAttribute('id', instrument);
  }
  if (root.view.kind !== 'pitched') return;
  const rootDestination = transform.lanes.get(root.view.id)!;
  const rootMeasure = index.measures.find(m => m.partId === rootDestination.partId && change.after.start.compare(m.start) >= 0 && change.after.start.compare(m.start.add(m.span)) < 0)!;
  const rootContext = contextAt(rootMeasure, change.after.start.sub(rootMeasure.start), rootDestination.staff);
  const native=nativePitchView(root.element.ownerDocument!.documentElement!), view=transform.pitchView??native,anchor=transform.visibleAnchor;
  if (view!==native || anchor) {
    const shownContext=(ctx:ReturnType<typeof contextAt>)=>{
      const shift=contextViewInterval(ctx,native,view),shown=viewTransposition(ctx,native,view);
      return {shift,transpose:shown.chromatic,transposeDiatonic:shown.diatonic};
    };
    const noteContext=(note:IndexedScoreNote)=>{
      const bar=index.measures.find(m=>m.partId===note.view.partId && m.measureIndex===note.view.measureIndex)!;
      return contextAt(bar,new Fraction(note.view.at).sub(bar.start),note.view.staff);
    };
    const start=anchor?.note??root,attack=noteContext(start),from=shownContext(anchor?.from??attack),dest=shownContext(context);
    const shift=anchor?fragmentViewInterval({attack,fragment:anchor.from},native,view):from.shift;
    const result=resolveTransformPitch({root:{pitch:mapViewPitch(start.view.pitch!,shift),soundingPitch:root.view.midiPitch!,...from},
      originalPitch:anchor?original.view.pitch!:mapViewPitch(original.view.pitch!,shownContext(noteContext(original)).shift),
      rootTarget:shownContext(anchor?.to??rootContext),target:dest,interval:transform.pitch,...(anchor?{outputShift:dest.shift}:{})});
    setPitch(element,anchor?result.pitch:mapViewPitch(result.pitch,dest.shift,true)); return result.soundingPitch;
  }
  const result = resolveTransformPitch({ root: { pitch: root.view.pitch!, soundingPitch: root.view.midiPitch!, transpose: root.transpose, ...(root.transposeDiatonic !== undefined ? { transposeDiatonic: root.transposeDiatonic } : {}) }, originalPitch: original.view.pitch!, rootTarget: rootContext, target: context, interval: transform.pitch });
  setPitch(element, result.pitch); return result.soundingPitch;
}

/** Solve a common string against the complete final destination, including other voices. */
export function assignTransformTabs(plans: PlannedNote[], notes: IndexedScoreNote[], removed: ReadonlySet<string>): void {
  const intervals = notes.filter(n => !removed.has(n.view.id) && n.view.kind === 'pitched' && n.view.tab).map(n => ({ partId: n.view.partId, staff: n.view.staff, string: n.view.tab!.string, start: new Fraction(n.view.at), end: endOf(n) }));
  const groups = new Map<Change, { plans: PlannedNote[] }>();
  for (const plan of plans) {
    if (!plan.transform || plan.transform.kind !== 'pitched') continue;
    const group = groups.get(plan.transform) ?? { plans: [] }; group.plans.push(plan); groups.set(plan.transform, group);
  }
  const assignments = [...groups].flatMap(([change, group]) => {
    const relevant = group.plans.filter(plan => contextAt(plan.measure, plan.at.sub(plan.measure.start), plan.staff).clef === 'TAB' || change.originals.some(n => n.view.tab));
    if (!relevant.length) return [];
    const root = change.transform!.root;
    const contexts = relevant.map(p => contextAt(p.measure, p.at.sub(p.measure.start), p.staff));
    if (contexts.some(c => !c.tuning?.some(n => n !== undefined))) transformError('The destination staff needs tuning. Choose a staff with matching string tuning.');
    const candidates = contexts[0]!.tuning!.flatMap((_, i) => contexts.every((c, j) => {
      const open = c.tuning?.[i], pitch = pitchToMidi(readPitch(child(relevant[j]!.element, 'pitch')!)) + c.transpose;
      return open !== undefined && Number.isSafeInteger(pitch - open) && pitch >= open;
    }) ? [i + 1] : []);
    candidates.sort((a, b) => Number(b === root.view.tab?.string) - Number(a === root.view.tab?.string) || a - b);
    return [{ change, relevant, contexts, candidates }];
  });
  const intersects = (left: PlannedNote, right: PlannedNote) => left.measure.partId === right.measure.partId && left.staff === right.staff && left.at.compare(right.at.add(right.duration)) < 0 && left.at.add(left.duration).compare(right.at) > 0;
  for (const assignment of assignments) assignment.candidates = assignment.candidates.filter(string => assignment.relevant.every(plan => !intervals.some(other => other.partId === plan.measure.partId && other.staff === plan.staff && other.string === string && plan.at.compare(other.end) < 0 && plan.at.add(plan.duration).compare(other.start) > 0)));
  const neighbors = assignments.map(a => assignments.flatMap((b, i) => a !== b && a.candidates.some(s => b.candidates.includes(s)) && a.relevant.some(left => b.relevant.some(right => intersects(left, right))) ? [i] : []));
  const chosen = new Map<number, number>(), visited = new Set<number>();
  for (let root = 0; root < assignments.length; root++) {
    if (visited.has(root)) continue;
    const component = [root]; visited.add(root);
    for (let i = 0; i < component.length; i++) for (const next of neighbors[component[i]!]!) if (!visited.has(next)) { visited.add(next); component.push(next); }
    component.sort((a, b) => assignments[a]!.candidates.length - assignments[b]!.candidates.length || neighbors[b]!.length - neighbors[a]!.length);
    const cursor = component.map(() => 0);
    const available = (id: number, string: number) => neighbors[id]!.every(peer => chosen.get(peer) !== string);
    let depth = 0;
    while (depth < component.length) {
      const id = component[depth]!, assignment = assignments[id]!;
      let found = false;
      while (cursor[depth]! < assignment.candidates.length) {
        const string = assignment.candidates[cursor[depth]!]!; cursor[depth]!++;
        if (!available(id, string)) continue;
        chosen.set(id, string);
        if (component.slice(depth + 1).every(next => assignments[next]!.candidates.some(option => available(next, option)))) { found = true; break; }
        chosen.delete(id);
      }
      if (found) { depth++; if (depth < component.length) cursor[depth] = 0; }
      else {
        chosen.delete(id); cursor[depth] = 0; depth--;
        if (depth < 0) transformError('These notes need a free playable string. Choose another staff, position or pitch interval.');
        chosen.delete(component[depth]!);
      }
    }
  }
  assignments.forEach((assignment, id) => assignment.relevant.forEach((plan, i) => {
    const context = assignment.contexts[i]!, pitch = pitchToMidi(readPitch(child(plan.element, 'pitch')!)) + context.transpose, string = chosen.get(id)!;
    setTab(plan.element, string, pitch - context.tuning![string - 1]!);
  }));
}
