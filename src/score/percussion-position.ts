import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { declaredInstrumentChannels, instrument, partInstruments } from './playback-instruments.js';
import { playbackItinerary, playbackContains } from './playback-traversal.js';
import { playbackContext, playbackRuns, playbackHasTail } from './playback-clock.js';
import { finishPlayback } from './finish-playback.js';
import { playbackPasses } from './global-controls.js';
import { notePlaybackControls } from './note-playback-controls.js';
import { sourceStateCursor } from './midi-export-state.js';
import type { ScorePart, ScorePosition } from './types.js';
import { child, childElements } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
type Position = Pick<ScorePosition,'partId'|'measureIndex'|'offset'>;
type Catalog = NonNullable<ScorePart['percussion']>;

function createPositionResolver(index: Index, part: ScorePart, catalog: Catalog) {
  const clock = measureTimeline(index);
  const changes = notePlaybackControls(index.measures,clock,{part:part.id});
  const measure = clock.measureMap.get(measureKey(part.id,0))!;
  const list = child(measure.element.ownerDocument!.documentElement!,'part-list')!;
  const declaration = childElements(list,'score-part').find(element => element.getAttribute('id') === part.id)!;
  const channels = declaredInstrumentChannels(list,new Map(),false,new Set([part.id])).channels;
  const initial = partInstruments(declaration,channels);
  const path = changes.some(event => event.pass) ? playbackItinerary(clock) : undefined;
  const runs = path && playbackRuns(path);
  const points = path && new Map(changes.map(event => [event,path.point(clock.measureMap.get(measureKey(part.id,event.measure))!,event.at,event.element)]));
  let last: {location:string; result:Catalog} | undefined;
  return (position: Position, note?:Element): Catalog => {
    const location = JSON.stringify([position.measureIndex,position.offset,note?.getAttribute('id')]);
    if (last?.location === location) return last.result;
    const bar = clock.measureMap.get(measureKey(part.id,Math.min(position.measureIndex,part.measures.length-1)))!;
    const at = clock.start(bar).add(position.measureIndex === part.measures.length ? bar.span : new Fraction(position.offset));
    const query = path?.point(bar,at,note), interval = clock.intervalAt(bar,at) ?? clock.intervals.length;
    const before = changes.filter(event => event.at.compare(at) < 0 || event.at.equals(at) && event.intervalIndex! <= interval);
    const conditional = before.filter(event => event.pass);
    const masks = new Map<string, Set<typeof before[number]>>();
    if (!path || !query || !runs || !conditional.length) masks.set('',new Set());
    else {
      const only = playbackPasses(note?.getAttribute('time-only') ?? null);
      for (const run of runs) {
        if (!playbackContains(run,query) && !(at.equals(run.end) && playbackHasTail(path,run))) continue;
        if (!path.applies(only,query,playbackContext(run,query))) continue;
        const active = new Set(conditional.filter(event => {
          const point = points!.get(event)!;
          return path.applies(event.pass,point,playbackContext(run,point));
        }));
        const mask = conditional.map(event => active.has(event) ? '1' : '0').join('');
        if (!masks.has(mask)) masks.set(mask,active);
      }
    }
    const states = [...masks.values()].map(active => {
      const cursor = sourceStateCursor(changes,initial,event => !event.pass || active.has(event),instrument);
      finishPlayback(cursor.advance({at,intervalIndex:interval}));
      return cursor.instruments;
    });
    const result = catalog.flatMap(({id,name,defaultAppearance}) => {
      const values = states.map(state => state.get(id));
      if (!values.length || values.some(value => value?.unpitched === undefined)) return [];
      const keys = [...new Set(values.map(value => value!.unpitched!))];
      return [{id,name,...(defaultAppearance ? {defaultAppearance} : {}),gmChannel:values.every(value => value!.channel === 9),...(keys.length === 1 ? {key:keys[0]!} : {keys})}];
    });
    last = {location,result};
    return result;
  };
}

const resolvers = new WeakMap<ScorePart, ReturnType<typeof createPositionResolver>>();
export function percussionAt(index:Index,position:Position,note?:Element): Catalog | undefined {
  const part = index.view.parts.find(part => part.id === position.partId), catalog = part?.percussion;
  if (!part || !catalog?.some(item => item.keys)) return catalog;
  let resolve = resolvers.get(part);
  if (!resolve) { resolve = createPositionResolver(index,part,catalog); resolvers.set(part,resolve); }
  return resolve(position,note);
}

export function percussionAtNote(index:Index,note:IndexedScoreNote) {
  const {partId,measureIndex,at} = note.view;
  const bar = index.view.parts.find(part => part.id === partId)!.measures[measureIndex]!;
  return percussionAt(index,{partId,measureIndex,offset:new Fraction(at).sub(bar.at).toFraction()},note.element);
}
