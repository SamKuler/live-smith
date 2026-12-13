import type { Element } from '@xmldom/xmldom';
import { DEFAULT_PLAYBACK_TEMPO, globalControlsAt, performanceTempoBpm, playbackPasses, writtenTemposAt } from './global-controls.js';
import Fraction from 'fraction.js';
import type { indexMusicXml, IndexedScoreMeasure } from './index.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import { playbackRuns } from './playback-clock.js';
import { playbackContains, playbackItinerary, soundNavigation, type PlaybackItinerary } from './playback-traversal.js';
import { ScoreError } from './types.js';
import type { writtenControls } from './written-window-state.js';
import { appendElement, child, childElements } from './xml.js';

interface Movement {
  clock: MeasureTimeline;
  controls: ReturnType<typeof writtenControls>;
  notes: ReturnType<typeof indexMusicXml>['notes'];
}

function routeConflict(): never {
  throw new ScoreError('invalid-edit', 'The playback route crosses the movement boundary. Resolve repeats and jumps before joining.');
}

function prependMusic(measure: Element, field: Element) {
  const before = childElements(measure).find(node => node.localName !== 'print' &&
    !(node.localName === 'barline' && node.getAttribute('location') === 'left'));
  measure.insertBefore(field,before ?? null);
}

function* tempos(clock: MeasureTimeline) {
  for (const measure of clock.measureMap.values()) for (const entry of measure.entries) {
    if (entry.node.nodeType !== 1 || entry.node.namespaceURI !== measure.element.namespaceURI) continue;
    for (const mark of writtenTemposAt(entry.node as Element,clock.start(measure).add(entry.before),entry.divisions))
      yield { ...mark, period: () => {
        const event = globalControlsAt(measure,entry,false).find(c=>c.element===mark.element)?.event;
        return event?.type === 'setTempo' ? event.microsecondsPerBeat : undefined;
      }};
  }
}

/** An explicit tempo may cover just one visit to a repeated opening. */
function openingTempo(left: MeasureTimeline, right: MeasureTimeline, route: PlaybackItinerary, first: Element) {
  const prior = Array.from(tempos(left));
  if (!prior.length) return;
  const entry = Array.from(tempos(right)).filter(mark=>mark.at.equals(0));
  const passes = new Set(route.visits.filter(v=>v.from.intervalIndex === 0 && v.from.at.equals(0))
    .map(v=>route.pass(v.from,v.context)));
  const absent = [...passes].filter(pass=>!entry.some(mark=>!mark.condition || playbackPasses(mark.condition)!.includes(pass)));
  if (absent.length) {
    const sound = first.ownerDocument!.createElement('sound');
    sound.setAttribute('tempo',String(performanceTempoBpm(DEFAULT_PLAYBACK_TEMPO)));
    if (entry.length) sound.setAttribute('time-only',absent.join(','));
    prependMusic(first,sound);
  }
  for (const mark of prior) if (mark.at.equals(left.scoreEnd)) {
    const period = mark.period();
    if ((absent.length && period !== DEFAULT_PLAYBACK_TEMPO) || entry.some(value=>value.period() !== period))
      throw new ScoreError('invalid-edit','Resolve conflicting tempos at the movement boundary before joining.');
  }
}

function navigation({controls}: Movement) {
  return controls.flatMap(({sound,at})=>sound ? soundNavigation(sound).map(mark=>({...mark,sound,at})) : []);
}

/** Keep named jumps in their own score. A new D.C. needs an explicit local target after the join. */
function localJumps(left: Movement, right: Movement, first: Element, before: PlaybackItinerary) {
  const prior = navigation(left), incoming = navigation(right);
  if (before.terminal.reason === 'fine') {
    if (before.terminal.fine || !before.terminal.point.at.equals(left.clock.scoreEnd)) routeConflict();
    for (const mark of prior) if (mark.kind === 'fine' && mark.at.equals(left.clock.scoreEnd))
      mark.sound.removeAttribute('fine');
  }
  const occupied = new Set(prior.map(mark=>mark.value)), reserved = new Set(incoming.map(mark=>mark.value));
  let serial = 0;
  function unique() {
    let id: string;
    do { id = 'ls-return-' + ++serial; } while (occupied.has(id) || reserved.has(id));
    return id;
  }
  let start: string | undefined;
  const aliases = new Map<string,string>();
  for (const {kind,value,sound} of incoming) {
    if (kind === 'dc') {
      start ??= unique();
      sound.removeAttribute('dacapo');
      sound.setAttribute('dalsegno',start);
    } else if (['segno','ds','coda','tocoda'].includes(kind) && occupied.has(value)) {
      if (!aliases.has(value)) aliases.set(value,unique());
      sound.setAttribute(kind === 'ds' ? 'dalsegno' : kind,aliases.get(value)!);
    }
  }
  if (start) {
    const target = first.ownerDocument!.createElement('sound');
    target.setAttribute('segno',start);
    prependMusic(first,target);
  }
}

/** An implied backward repeat returns to bar one of its own movement. */
export function independentNavigation(left: Movement, right: Movement) {
  const before = playbackItinerary(left.clock), after = playbackItinerary(right.clock);
  const openings = [...right.clock.measureMap.values()].filter(m=>m.measureIndex === 0);
  const start = after.visits[0]?.from;
  const implicit = start && after.writtenOwner(start)?.kind === 'repeat' && !openings.some(m =>
    childElements(m.element,'barline').some(b=>child(b,'repeat')?.getAttribute('direction') === 'forward'));
  const first = openings[0]!.element;
  openingTempo(left.clock,right.clock,after,first);
  localJumps(left,right,first,before);
  if (implicit) for (const {element} of openings) {
    let bar = childElements(element,'barline').find(b=>b.getAttribute('location') === 'left');
    if (!bar) {
      bar = element.ownerDocument!.createElement('barline');
      bar.setAttribute('location','left');
      prependMusic(element,bar);
    }
    appendElement(bar,'repeat').setAttribute('direction','forward');
  }
  return (clock: MeasureTimeline) => {
    const joined = playbackItinerary(clock);
    if (!clock.scoreEnd.equals(left.clock.scoreEnd.add(right.clock.scoreEnd)) ||
        !joined.terminal.cursor.equals(before.terminal.cursor.add(after.terminal.cursor))) routeConflict();

    // Unscoped time-only events follow the last repeat count until another jump resets it.
    const pass = joined.visits.find(v => v.from.intervalIndex >= left.clock.intervals.length)?.context.movementPass;
    if (!pass || pass === 1) return;
    const run = playbackRuns(after)[0]!;
    function check(measure: IndexedScoreMeasure, at: Fraction, element: Element) {
      const only = playbackPasses(element.getAttribute('time-only'))!;
      const point = after.point(measure,at,element);
      if (only.includes(1) !== only.includes(pass!) && playbackContains(run,point) && !after.writtenOwner(point))
        routeConflict();
    }
    for (const {measure,sound,at,pass} of right.controls) if (sound && pass) check(measure,at,sound);
    for (const {view,element} of right.notes.values()) if (element.hasAttribute('time-only')) {
      const measure = right.clock.measureMap.get(measureKey(view.partId,view.measureIndex))!;
      check(measure,right.clock.at(measure,new Fraction(view.at)),element);
    }
  };
}
