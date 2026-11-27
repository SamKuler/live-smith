import type { indexMusicXml, IndexedScoreNote } from './index.js';
import type { MeasureTimeline } from './measure-timeline.js';
import { uiMessage } from '../i18n/ui-message.js';
import { boundPartChannels, declaredInstrumentChannels, partInstruments } from './playback-instruments.js';
import { playbackNoteOccurrences, playbackRuns } from './playback-clock.js';
import { playbackItinerary } from './playback-traversal.js';
import { instrumentPatchesByPart, notePlaybackControls, noteStatesInRun } from './note-playback-controls.js';
import type { Instrument } from './midi-export.js';
import { ScoreError, type ScorePerformanceGroup } from './types.js';
import type { Element } from '@xmldom/xmldom';
import { childElements, childText } from './xml.js';

interface DrumRoute { key: number; channel: number }

/** A fragment has static instrument declarations. Each written sustain needs one source route across its visits. */
export function clipboardDrumRoutes(index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline,
  events: IndexedScoreNote[][], groups: readonly ScorePerformanceGroup[]) {
  const routes = new Map<string,DrumRoute>();
  const byPart = new Map<string,IndexedScoreNote[][]>();
  for (const event of events) {
    const first = event[0]!;
    if (!first.view.percussion || first.view.cue || first.alternate) continue;
    const part = byPart.get(first.view.partId) ?? [];
    part.push(event);
    byPart.set(first.view.partId,part);
  }
  let changes: ReturnType<typeof notePlaybackControls> | undefined;
  const sourceChanges = () => changes ??= notePlaybackControls(index.measures,clock);
  let channels: ReturnType<typeof declaredInstrumentChannels> | undefined;
  let path: ReturnType<typeof playbackItinerary> | undefined;
  for (const [partId,partEvents] of byPart) {
    const declaration = partEvents[0]![0]!.partDeclaration;
    const notes = partEvents.flat(), states = new Map<string,Instrument[]>();
    const mapped = new Set(notes.map(note => note.view.percussion?.instrumentId));
    const hasWrittenChanges = index.view.parts.find(part => part.id === partId)?.percussion?.some(drum => drum.keys && mapped.has(drum.id));
    const controls = hasWrittenChanges ? sourceChanges().filter(event => event.part === partId && mapped.has(event.instrumentPatch!.getAttribute('id') ?? '')) : [];
    const selectedMidi = childElements(declaration,'midi-instrument').filter(value => mapped.has(value.getAttribute('id') ?? ''));
    if (!controls.length && selectedMidi.every(value => childText(value,'midi-channel') !== undefined)) continue;
    channels ??= declaredInstrumentChannels(declaration.parentNode as Element,boundPartChannels(groups),true,undefined,instrumentPatchesByPart(sourceChanges()));
    const instruments = partInstruments(declaration,channels.channels);
    if (controls.length) {
      path ??= playbackItinerary(clock);
      const visits = new Map<number,IndexedScoreNote[]>();
      for (const occurrence of playbackNoteOccurrences(index,clock,path,notes)) {
        const visit = visits.get(occurrence.runIndex) ?? [];
        visit.push(occurrence.source);
        visits.set(occurrence.runIndex,visit);
      }
      const runs = playbackRuns(path);
      for (const [runIndex,visit] of visits) {
        const played = noteStatesInRun(clock,path,runs[runIndex]!,visit,controls,instruments);
        for (const [id,{instrument}] of played) {
          const values = states.get(id) ?? [];
          values.push(instrument);
          states.set(id,values);
        }
      }
    }
    for (const event of partEvents) {
      let route: DrumRoute | undefined;
      for (const note of event) {
        const declaration = instruments.find(value => value.id === note.view.percussion?.instrumentId);
        const values = controls.length ? states.get(note.view.id) ?? [] : declaration ? [declaration] : [];
        for (const value of values) {
          if (value.unpitched === undefined || route && (route.channel !== value.channel || route.key !== value.unpitched))
            throw new ScoreError('invalid-edit',uiMessage('The selected drum note {note} needs one MIDI channel and key across its playback visits.',{note:note.view.id}));
          route = {channel:value.channel,key:value.unpitched};
        }
      }
      if (route) for (const note of event) routes.set(note.view.id,route);
    }
  }
  return routes;
}
