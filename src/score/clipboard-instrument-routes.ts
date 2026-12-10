import { isDeepStrictEqual } from 'node:util';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import { uiMessage } from '../i18n/ui-message.js';
import { boundPartChannels, declaredDevicePorts, declaredInstrumentChannels, instrumentDevicePorts, logicalPartChannels, partInstruments, routedInstrument } from './playback-instruments.js';
import { playbackNoteOccurrences, playbackRuns } from './playback-clock.js';
import { playbackItinerary } from './playback-traversal.js';
import { instrumentPatchesByPart, notePlaybackControls, noteStatesInRun } from './note-playback-controls.js';
import type { SourceNoteState } from './midi-export-state.js';
import type { Instrument } from './midi-export.js';
import { ScoreError, type ScorePerformanceGroup } from './types.js';
import type { Element } from '@xmldom/xmldom';
import { child, childElements, childText } from './xml.js';

export type ClipboardInstrumentFields = Partial<Record<'midi-channel'|'midi-unpitched'|'midi-bank'|'midi-program'|'volume'|'pan',string>>;

// Preserve the original MusicXML mix values, including their decimal precision.
function instrumentSnapshots() {
  const mixes = new WeakMap<Instrument, Pick<ClipboardInstrumentFields,'volume'|'pan'>>();
  function resolve(patch: Element, prior: Instrument) {
    const next = routedInstrument(patch,prior);
    const mix = {...mixes.get(prior)};
    for (const key of ['volume','pan'] as const) {
      const value = childText(patch,key);
      if (value !== undefined) mix[key] = value;
    }
    mixes.set(next,mix);
    return next;
  }
  function fields({instrument,programBank}: Pick<SourceNoteState,'instrument'|'programBank'>): ClipboardInstrumentFields {
    return {
      ...(instrument.explicit && {'midi-channel':String(instrument.channel+1)}),
      'midi-bank':String(programBank+1),
      'midi-program':String(instrument.program+1),
      ...mixes.get(instrument),
    };
  }
  return {resolve,fields};
}

/** A fragment has static instrument declarations. Each written sustain needs one source route across its visits. */
export function clipboardInstrumentRoutes(index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline,
  events: IndexedScoreNote[][], groups: readonly ScorePerformanceGroup[]) {
  const routes = new Map<string,ClipboardInstrumentFields>();
  const snapshots = instrumentSnapshots();
  const implicit = new Map(index.view.parts.map(part => [part.id,part.requiresNoteInstrument ? undefined : part.pitchedInstruments?.[0]?.id]));
  function selectedInstrument(note: IndexedScoreNote) {
    if (note.view.kind === 'pitched' && !child(note.element,'instrument')) return implicit.get(note.view.partId);
    return note.view.percussion?.instrumentId ?? note.view.instrumentId;
  }
  const byPart = new Map<string,IndexedScoreNote[][]>();
  for (const event of events) {
    const first = event[0]!;
    if (!selectedInstrument(first) || first.view.kind === 'rest' || first.view.cue || first.alternate) continue;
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
    const states = new Map<string,SourceNoteState[]>();
    const selected = new Set(partEvents.flat().map(selectedInstrument));
    const selectedMidi = childElements(declaration,'midi-instrument').filter(value => selected.has(value.getAttribute('id') ?? ''));
    if (!selectedMidi.length) continue;
    const mapped = new Set(selectedMidi.map(value => value.getAttribute('id')!));
    const controls = sourceChanges().filter(event => event.part === partId && mapped.has(event.instrumentPatch!.getAttribute('id') ?? ''));
    const physical = partEvents.some(event => event[0]!.view.percussion);
    if (!controls.length && (!physical || selectedMidi.every(value => childText(value,'midi-channel') !== undefined))) continue;
    const assigned = physical
      ? (channels ??= declaredInstrumentChannels(declaration.parentNode as Element,boundPartChannels(groups),true,undefined,instrumentPatchesByPart(sourceChanges()))).channels
      : logicalPartChannels(declaration,undefined);
    const instruments = partInstruments(declaration,assigned,snapshots.resolve,mapped,0);
    if (controls.length) {
      path ??= playbackItinerary(clock);
      const visits = new Map<number,IndexedScoreNote[]>();
      const notes = partEvents.flat().filter(note => mapped.has(selectedInstrument(note)!));
      for (const occurrence of playbackNoteOccurrences(index,clock,path,notes)) {
        const visit = visits.get(occurrence.runIndex) ?? [];
        visit.push(occurrence.source);
        visits.set(occurrence.runIndex,visit);
      }
      const runs = playbackRuns(path);
      for (const [runIndex,visit] of visits) {
        const played = noteStatesInRun(clock,path,runs[runIndex]!,visit,controls,instruments,snapshots.resolve);
        for (const [id,state] of played) {
          const values = states.get(id) ?? [];
          values.push(state);
          states.set(id,values);
        }
      }
    }
    for (const event of partEvents) {
      const first = event[0]!;
      if (first.view.kind === 'pitched') {
        const attacks = states.get(first.view.id);
        if (!attacks?.length) continue;
        const route = snapshots.fields(attacks[0]!);
        for (const attack of attacks.slice(1)) {
          const other = snapshots.fields(attack);
          if (!isDeepStrictEqual(route,other))
            throw new ScoreError('invalid-edit',uiMessage('The selected note {note} needs one MIDI instrument sound across its playback visits.',{note:first.view.id}));
        }
        for (const note of event) routes.set(note.view.id,route);
        continue;
      }
      let route: {channel:number;key:number} | undefined;
      for (const note of event) {
        const declaration = instruments.find(value => value.id === note.view.percussion?.instrumentId);
        const values = controls.length ? states.get(note.view.id)?.map(state => state.instrument) ?? [] : declaration ? [declaration] : [];
        for (const value of values) {
          if (value.unpitched === undefined || route && (route.channel !== value.channel || route.key !== value.unpitched))
            throw new ScoreError('invalid-edit',uiMessage('The selected drum note {note} needs one MIDI channel and key across its playback visits.',{note:note.view.id}));
          route = {channel:value.channel,key:value.unpitched};
        }
      }
      if (route) for (const note of event) routes.set(note.view.id,{
        'midi-channel':String(route.channel+1), 'midi-unpitched':String(route.key+1),
      });
    }
  }
  return {routes,selectedInstrument};
}

/** An imported pitched declaration may keep its channel unless that receiver already carries another instrument. */
export function clipboardChannelPlan(index:ReturnType<typeof indexMusicXml>, partList:Element) {
  const receivers = new Map<number,string|null>();
  const setup = (midi: Element) => JSON.stringify(['midi-bank','midi-program','volume','pan'].map(key => childText(midi,key)));
  function reserveRoute(address: number, patch: string | null) {
    const prior = receivers.get(address);
    receivers.set(address, prior === undefined || prior === patch ? patch : null);
  }
  const assignments = new Map<Element, ReturnType<typeof declaredDevicePorts>>();
  function addresses(part:Element, definition:Element) {
    const channel = childText(definition,'midi-channel');
    if (!channel) return [];
    let devices = assignments.get(part);
    if (!devices) {
      devices = declaredDevicePorts(part);
      assignments.set(part,devices);
    }
    return instrumentDevicePorts(devices,definition.getAttribute('id')).map(port => port*16 + Number(channel)-1);
  }
  function reserve() {
    const patches = instrumentPatchesByPart(notePlaybackControls(index.measures,measureTimeline(index)));
    for (const part of childElements(partList,'score-part')) {
      const changes = patches.get(part.getAttribute('id')!) ?? [];
      const edited = new Set(changes.map(element => element.getAttribute('id')));
      for (const definition of [...childElements(part,'midi-instrument'),...changes]) {
        const patch = edited.has(definition.getAttribute('id')) ? null : setup(definition);
        for (const address of addresses(part,definition)) reserveRoute(address,patch);
      }
    }
  }
  let scanned = false;
  return (part:Element, definition:Element) => {
    const channel = child(definition,'midi-channel');
    if (!channel || child(definition,'midi-unpitched')) return;
    if (!scanned) { reserve(); scanned = true; }
    const routes = addresses(part,definition), patch = setup(definition);
    if (routes.some(address => receivers.has(address) && receivers.get(address) !== patch))
      definition.removeChild(channel);
    else for (const address of routes) reserveRoute(address,patch);
  };
}
