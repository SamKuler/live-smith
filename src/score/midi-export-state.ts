import { authoredStateField, controllerCommand, initialControllerValue, isAuthoredChannelControl, midiPatchNumber, MidiChannelState, notationMidiEvent, type AuthoredChannelControl } from './midi-channel-state.js';
import { MidiOutputLimitation } from './midi-output-limitation.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { MidiEvent } from 'midi-file';
import type { IndexedScoreNote } from './index.js';
import type { Instrument, SourceEvent, TimedEvent } from './midi-export.js';
import { DEFAULT_SCORE_VELOCITY } from './playback-note.js';
import { child } from './xml.js';
import { ScoreError } from './types.js';
import { uiMessage } from '../i18n/ui-message.js';
import { comparePlaybackPoints, type PlaybackPoint } from './playback-traversal.js';

const fail = (message: string): never => { throw new ScoreError('unsupported-musicxml', message); };
export interface SourceNoteState { instrument: Instrument; programBank: number; velocity: number; explicitVelocity: boolean; routeOrigin?:SourceEvent }
export interface RecordingInstrumentState { instrument: Instrument; staff?: number | undefined }
interface SourceInstrumentChange { sourceControl: SourceEvent; instrument: Instrument }
type InstrumentControls = (value: Instrument, patch?: Element, programBank?: number) => MidiEvent[];
interface RestoredControl { event: AuthoredChannelControl; instrumentId: string; sourceControl?: SourceEvent; firstWrite?: PlaybackPoint }
export interface SourceTimeline {
  notes: Map<string, SourceNoteState>;
  controls: SourceEvent[];
  recordingChanges: SourceInstrumentChange[];
  limits: (SourceInstrumentChange & {issue:ScoreError})[];
  instrumentBefore(instrument: Instrument, point: PlaybackPoint): RecordingInstrumentState;
  restore(entryControls: readonly SourceEvent[], exit: PlaybackPoint): RestoredControl[];
}
function midiStateField(event: AuthoredChannelControl) {
  if (event.type === 'controller') return `cc:${event.channel}:${event.controllerType}`;
  return `${event.type}:${event.channel}`;
}
function initialEvent(event: AuthoredChannelControl): AuthoredChannelControl {
  if (event.type === 'programChange') return {...event,programNumber:0};
  if (event.type === 'pitchBend') return {...event,value:0};
  return {...event,value:initialControllerValue(event.controllerType)};
}
/** Advance the same ordered source controls for an authored position or a played note. */
export function sourceStateCursor(events: SourceEvent[], declarations: Instrument[], applies: (event: SourceEvent) => boolean,
  applyInstrument: (element:Element, prior:Instrument) => Instrument, instrumentEvents: InstrumentControls = () => []) {
  const current = new Map(declarations.map(value => [value.id, value]));
  const programBanks = new Map(declarations.map(value => [value.id, value.bank ?? 0]));
  const controls: SourceEvent[] = [], routeOrigins = new Map<string,SourceEvent>();
  let sequence = 0, globalDynamic: { value: number; sequence: number } = { value: DEFAULT_SCORE_VELOCITY, sequence: -1 };
  const staffDynamics = new Map<number, { value: number; sequence: number }>();
  const recordingChanges: SourceInstrumentChange[] = [];
  const limits: SourceTimeline['limits'] = [];
  const applicable = events.filter(applies);
  let next = 0, work = 0;
  function addControl(source: SourceEvent, instrument: Instrument, midi: MidiEvent) {
    const issue = instrument.recordingIssues?.values().next().value;
    controls.push({...source, event:midi, instrumentId:instrument.id, ...(issue ? {recordingIssue:issue} : {})});
  }
  const consume = (event: SourceEvent): void => {
    if (event.instrumentPatch) {
      const id = event.instrumentPatch.getAttribute('id')!, prior = current.get(id);
      if (!prior) return fail('A playback instrument change references an unknown instrument.');
      const value = applyInstrument(event.instrumentPatch,prior);
      current.set(id,value);
      const routeChanged = value.port !== prior.port || value.channel !== prior.channel;
      if (routeChanged || value.unpitched !== prior.unpitched) routeOrigins.set(id,event);
      if (value.recordingIssues || prior.recordingIssues) {
        // The field decoder preserves each inherited error, and creates one for each failed write.
        const written = value.recordingIssues && [...value.recordingIssues].find(([field,error]) => prior.recordingIssues?.get(field) !== error);
        if (written) limits.push({sourceControl:event,instrument:value,issue:written[1]});
        if (written || value.recordingIssues?.size !== prior.recordingIssues?.size || routeChanged || value.explicit !== prior.explicit)
          recordingChanges.push({sourceControl:event,instrument:value});
      }
      if (child(event.instrumentPatch, 'midi-program')) programBanks.set(id, value.bank ?? 0);
      for (const midi of instrumentEvents(value, event.instrumentPatch, programBanks.get(id))) addControl(event,value,midi);
    } else if (event.notationControl) {
      const instrument = current.get(event.instrumentId!)!;
      addControl(event,instrument,notationMidiEvent(event.notationControl,instrument.channel));
    } else if (event.recordingIssue) {
      for (const instrument of current.values()) limits.push({sourceControl:event,instrument,issue:event.recordingIssue});
    } else if (event.pedal) {
      for (const value of current.values()) {
        addControl(event,value,{ type: 'controller', deltaTime: 0, channel: value.channel, controllerType: event.pedal.controller, value: event.pedal.value });
      }
    } else if (event.dynamics !== undefined) {
      const state = { value: event.dynamics, sequence: sequence++ };
      if (event.staff === undefined) globalDynamic = state; else staffDynamics.set(event.staff, state);
    } else if (event.event) controls.push(event);
  };
  function* advance(position?:{at:Fraction;intervalIndex:number}): Generator<void> {
    while (next < applicable.length) {
      const event = applicable[next]!;
      if (position && (event.at.compare(position.at) > 0 || event.at.equals(position.at) && (event.intervalIndex ?? 0) > position.intervalIndex)) break;
      consume(event); next++;
      if (++work % 256 === 0) yield;
    }
  }
  function dynamicForStaff(staff: number) {
    const local = staffDynamics.get(staff);
    return local && local.sequence > globalDynamic.sequence ? local : globalDynamic;
  }
  function forNote(note:IndexedScoreNote): SourceNoteState {
    const id = !note.view.cue && child(note.element, 'instrument')?.getAttribute('id');
    if (!id && !note.view.cue && note.view.kind !== 'rest' && current.size > 1) fail('A part with multiple playback instruments requires explicit note instrument IDs.');
    const value = id ? current.get(id) : current.values().next().value;
    if (!value) return fail('A note references an unknown playback instrument.');
    const dynamic = dynamicForStaff(note.view.staff);
    const routeOrigin = routeOrigins.get(value.id);
    return { instrument: value, programBank: programBanks.get(value.id)!, velocity: dynamic.value,
      explicitVelocity: dynamic.sequence >= 0, ...(routeOrigin ? {routeOrigin} : {}) };
  }
  return {advance, forNote, dynamicForStaff, instruments:current, controls, recordingChanges, limits};
}

/** Each effective condition set walks the sorted source once. Notes, emitted controls and
 * jump snapshots share this resolved state rather than rescanning controls. */
export function* sourceTimelineSteps(events: SourceEvent[], notes: IndexedScoreNote[], declarations: Instrument[], applies: (event: SourceEvent) => boolean,
  applyInstrument: (element: Element, prior: Instrument) => Instrument, instrumentEvents: InstrumentControls, notePosition: (note: IndexedScoreNote) => {at:Fraction;intervalIndex:number}, eventPosition: (event: SourceEvent) => PlaybackPoint,
  {includeControl,hidden,entry}: {entry?:PlaybackPoint | undefined; includeControl?:((event:SourceEvent)=>boolean)|undefined; hidden?:boolean} = {}): Generator<void, SourceTimeline> {
  const cursor = sourceStateCursor(events,declarations,applies,applyInstrument,instrumentEvents);
  const controls = cursor.controls, resolved = new Map<string,SourceNoteState>();
  const ordered = notes.map(note => ({note,...notePosition(note)})).sort((a,b) => a.at.compare(b.at) || a.intervalIndex-b.intervalIndex);
  let work = 0;
  for (const {note,at,intervalIndex} of ordered) {
    yield* cursor.advance({at,intervalIndex});
    try { resolved.set(note.view.id,cursor.forNote(note)); }
    catch (error) {
      if (!hidden || !(error instanceof ScoreError)) throw error;
      // Other written heads can still own a known MIDI destination.
    }
    if (++work % 256 === 0) yield;
  }
  yield* cursor.advance();
  const entryStates = new Map<string,MidiChannelState<RestoredControl>>();
  const commands: {point:PlaybackPoint; part:string; controller:number}[] = [];
  if (entry) {
    const defaults = new Map<string,RestoredControl>();
    const writes: {point:PlaybackPoint; control:RestoredControl}[] = [];
    const add = (event: MidiEvent, instrumentId?: string, sourceControl?: SourceEvent) => {
      if (!instrumentId || !isAuthoredChannelControl(event)) return;
      const key = JSON.stringify([instrumentId,midiStateField(event)]);
      if (!sourceControl) defaults.set(key,{event,instrumentId});
      else {
        const point = eventPosition(sourceControl);
        if (sourceControl.notationControl && event.type === 'controller' && controllerCommand(event.controllerType,true)) {
          commands.push({point,part:sourceControl.part,controller:event.controllerType});
          return;
        }
        if (!defaults.has(key)) defaults.set(key,{event:initialEvent(event),instrumentId,
          ...(sourceControl.notationControl && {sourceControl,firstWrite:point})});
        if (comparePlaybackPoints(point,entry) < 0) writes.push({point,control:{event,instrumentId,sourceControl}});
      }
    };
    for (const declaration of declarations) for (const event of instrumentEvents(declaration)) add(event,declaration.id);
    for (const value of controls) { if (value.event && (!includeControl || includeControl(value))) add(value.event,value.instrumentId,value); if (++work % 256 === 0) yield; }
    function write(control: RestoredControl) {
      const key = JSON.stringify([control.instrumentId,control.event.channel]);
      let state = entryStates.get(key);
      if (!state) { state = new MidiChannelState(); entryStates.set(key,state); }
      state.writeAuthored(control.event,control);
    }
    // A returning receiver selects its initial program after restoring its initial bank.
    for (const control of defaults.values()) if (control.event.type !== 'programChange') write(control);
    for (const control of defaults.values()) if (control.event.type === 'programChange') write(control);
    writes.sort((a,b) => comparePlaybackPoints(a.point,b.point));
    for (const {control} of writes) { write(control); if (++work % 256 === 0) yield; }
  }
  // Include MusicXML field corrections when restoring the instrument state at a navigation entry.
  const instrumentChanges = new Map<string,(RecordingInstrumentState & {point:PlaybackPoint})[]>();
  for (const change of cursor.recordingChanges) {
    const changes = instrumentChanges.get(change.instrument.id) ?? [];
    changes.push({point:eventPosition(change.sourceControl),instrument:change.instrument,staff:change.sourceControl.staff});
    instrumentChanges.set(change.instrument.id,changes);
  }
  for (const changes of instrumentChanges.values()) changes.sort((a,b) => comparePlaybackPoints(a.point,b.point));
  function before<T extends {point:PlaybackPoint}>(values: readonly T[], point: PlaybackPoint) {
    let low = 0, high = values.length;
    while (low < high) { const middle = (low + high) >> 1; if (comparePlaybackPoints(values[middle]!.point,point) < 0) low=middle+1; else high=middle; }
    return values[low-1];
  }
  return { notes: resolved, controls, recordingChanges:cursor.recordingChanges, limits:cursor.limits,
    instrumentBefore(instrument,point) {
      return before(instrumentChanges.get(instrument.id) ?? [],point) ?? {instrument};
    },
    restore(entryControls,exit) {
      for (const {point,part,controller} of commands) {
        if ((comparePlaybackPoints(point,exit) < 0) !== (comparePlaybackPoints(point,entry!) < 0))
          throw new ScoreError('unsupported-musicxml',uiMessage('Source {source}, beat {beat}: a playback jump cannot restore MIDI state {field}.',
            {source:part,beat:entry!.at.toFraction(),field:'CC' + controller}));
      }
      const replaced = new Set<string>();
      for (const {event, instrumentId} of entryControls) {
        if (!event || !instrumentId || !isAuthoredChannelControl(event)) continue;
        // A Program Change at the jump reads the prior bank before a later selection at the same beat.
        if (event.type === 'controller' && (event.controllerType === 0 || event.controllerType === 32) &&
            replaced.has(JSON.stringify([instrumentId, `programChange:${event.channel}`]))) continue;
        replaced.add(JSON.stringify([instrumentId, midiStateField(event)]));
      }
      const needed = (value: RestoredControl) => !replaced.has(JSON.stringify([value.instrumentId, midiStateField(value.event)]));
      // A later track write cannot have changed the receiver before this jump.
      return [...entryStates.values()].flatMap(state => state.controls(!!state.program && needed(state.program),
        (control, forProgram) => (!control.firstWrite || comparePlaybackPoints(control.firstWrite,exit) < 0) &&
          (forProgram || needed(control))));
    },
  };
}

/** Track boundaries do not isolate channel state. Shared routes must express
 * the same effective program and controllers at every playback time. */
export function* sharedChannelChecks(timed: TimedEvent[], declarations: Map<string, Instrument[]>, partLabel: (id: string) => string = id => id): Generator<void> {
  const owners = new Map<string, Set<string>>(), ports = new Map<string, number>();
  for (const [part, values] of declarations) {
    ports.set(part, values[0]!.port);
    for (const value of values) {
      const key = `${value.port}:${value.channel}`, parts = owners.get(key) ?? new Set<string>(); parts.add(JSON.stringify([part, value.id])); owners.set(key, parts);
    }
  }
  // Include routes introduced by explicit playback instrument changes.
  for (const value of timed) if ('channel' in value.event && value.instrumentId) {
    const key = `${value.port ?? ports.get(value.part)}:${value.event.channel}`, parts = owners.get(key) ?? new Set<string>(); parts.add(JSON.stringify([value.part, value.instrumentId])); owners.set(key, parts);
  }
  const shared = new Map([...owners].filter(([, parts]) => parts.size > 1));
  if (!shared.size) return;
  // A control track addresses the whole receiver, including all the keys of a drum kit.
  const partOwners = new Map<string,string[]>();
  for (const [route, owners] of shared) for (const owner of owners) {
    const key = JSON.stringify([route,JSON.parse(owner)[0]]);
    const siblings = partOwners.get(key) ?? [];
    siblings.push(owner);
    partOwners.set(key,siblings);
  }
  const states = new Map<string, Map<string, Map<number, number>>>();
  const events = timed.filter(value => isAuthoredChannelControl(value.event)).sort((a, b) => a.at.compare(b.at) || (a.traversal ?? 0) - (b.traversal ?? 0) || (a.phase ?? 0) - (b.phase ?? 0));
  for (const [route, parts] of shared) states.set(route, new Map([...parts].map(part => [part, new Map()])));
  let work = 0;
  for (let first = 0; first < events.length;) {
    let last = first;
    const changed = new Set<string>();
    const transitions = new Map<string, Map<number, Map<string, number[]>>>();
    while (last < events.length && events[last]!.at.equals(events[first]!.at) && (events[last]!.traversal ?? 0) === (events[first]!.traversal ?? 0) && (events[last]!.phase ?? 0) === (events[first]!.phase ?? 0)) {
      const value = events[last++]!, event = value.event;
      if (!isAuthoredChannelControl(event)) continue;
      const route = `${value.port ?? ports.get(value.part)}:${event.channel}`, parts = states.get(route);
      if (parts) {
        const owner = JSON.stringify([value.part, value.instrumentId]);
        const receivers = value.notationControl ? partOwners.get(JSON.stringify([route,value.part]))! : [owner];
        const field = authoredStateField(event);
        const command = event.type === 'controller' && controllerCommand(field,true);
        let fields = transitions.get(route); if (!fields) { fields = new Map(); transitions.set(route, fields); }
        let paths = fields.get(field);
        if (!paths) {
          const initial = event.type === 'controller' ? initialControllerValue(field) : 0;
          paths = new Map([...parts].map(([part, state]) => [part, [state.get(field) ?? initial]]));
          fields.set(field, paths);
        }
        for (const receiver of receivers) {
          const current = parts.get(receiver)!;
          const amount = event.type === 'programChange'
            ? midiPatchNumber(current.get(0) ?? 0, current.get(32) ?? 0, event.programNumber)
            : event.value;
          const path = paths.get(receiver)!; if (command || path.at(-1) !== amount) path.push(amount);
          current.set(field, amount);
        }
        changed.add(route);
      }
      if (++work % 256 === 0) yield;
    }
    for (const route of changed) {
      for (const [field,paths] of transitions.get(route)!) {
        const signatures = new Set([...paths.values()].map(path => JSON.stringify(path)));
        if (signatures.size > 1) MidiOutputLimitation.channel('shared-transitions',uiMessage('Parts {parts} have conflicting shared MIDI channel state transitions on port {port}, channel {channel}, at beat {beat}.', {
          parts: [...new Set([...paths.keys()].map(owner => { const [part, instrument] = JSON.parse(owner) as [string, string]; return `${partLabel(part)} (${part}, ${instrument})`; }))].join(', '),
          port: Number(route.split(':')[0]) + 1, channel: Number(route.split(':')[1]) + 1, beat: events[first]!.at.toFraction(),
        }),route,[field,events[first]!.at.toFraction(),events[first]!.traversal,events[first]!.phase,[...paths]]);
      }
    }
    first = last;
  }
}
