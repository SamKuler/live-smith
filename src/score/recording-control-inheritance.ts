import { isInstrumentChangeElement } from './instrument-change-read.js';
import type Fraction from 'fraction.js';
import { type AuthoredChannelControl, channelStateField, MidiChannelState } from './midi-channel-state.js';
import type { TimedEvent } from './midi-export.js';
import type { PlaybackRoute } from './mixed-part-route.js';
import { playbackBindingKey, receivesPlaybackControl, type PlaybackBindings } from './playback-bindings.js';
import { orderedPlaybackSends } from './playback-send-order.js';
import type { PlaybackEvent, PlaybackTrack } from './source-playback.js';
import { ScoreError } from './types.js';

type AuthoredControl = TimedEvent & {event:AuthoredChannelControl};

function isControl(point:TimedEvent): point is AuthoredControl {
  return point.event.type === 'controller' || point.event.type === 'programChange';
}

interface AuthoredHistory {
  points: AuthoredControl[];
  next: number;
  state: MidiChannelState<TimedEvent>;
  hasPatch: boolean;
  instrumentId: string | undefined;
  staff: number | undefined;
}

/** Follow physical sends so only missing controls are restored before a recorded attack. */
export function* inheritRecordingControls(
  timed: readonly TimedEvent[], initialPatch: ReadonlySet<TimedEvent>, tracks: ReadonlyMap<string,PlaybackTrack>,
  bindings: PlaybackBindings, hidden: ReadonlySet<string>,
  emitAuthor: (value: TimedEvent, route: PlaybackRoute, issue: ScoreError | undefined, stream: string, attack: PlaybackEvent) => PlaybackEvent,
) {
  const authorHistories = new Map<string,Map<string,AuthoredHistory>>();
  for (const value of timed) {
    if ((!value.sourceControl && !initialPatch.has(value)) || !isControl(value)) continue;
    const histories = authorHistories.get(value.part) ?? new Map<string,AuthoredHistory>();
    const staff = value.sourceControl?.staff, key = JSON.stringify([value.instrumentId,staff]);
    let history = histories.get(key);
    if (!history) {
      history = {points:[],next:0,state:new MidiChannelState(),hasPatch:false,instrumentId:value.instrumentId,staff};
      histories.set(key,history);
    }
    history.points.push(value);
    authorHistories.set(value.part,histories);
  }
  if (!authorHistories.size) return;
  for (const histories of authorHistories.values()) for (const history of histories.values())
    history.points.sort((a,b) => a.at.compare(b.at));
  let inheritanceWork = 0;
  const checkpoint = () => {
    if (++inheritanceWork > 400000) throw new ScoreError('unsupported-musicxml', 'Playback state resolution exceeds the 400000-step MIDI processing budget.');
    return inheritanceWork % 256 === 0;
  };
  const attacks = new Map([...tracks.values()].flatMap(track => track.notes.map(note => [note.on,note] as const)));
  const receivers = new Map<string,MidiChannelState<PlaybackEvent>>();
  // A different SMF track at this beat cannot be used as evidence of an earlier send.
  const sameBeat = new Map<PlaybackTrack,Map<string,MidiChannelState<PlaybackEvent>>>();
  const writes: {receiver:MidiChannelState<PlaybackEvent>; point:PlaybackEvent}[] = [];
  let beat: Fraction | undefined;
  for (const {track,point} of orderedPlaybackSends(tracks.values())) {
    if (checkpoint()) yield;
    if (point.event.kind !== 'channel') continue;
    if (!beat?.equals(point.at)) {
      for (const {receiver,point:sent} of writes) {
        if (checkpoint()) yield;
        receiver.write(sent.event,sent);
      }
      writes.length = 0; sameBeat.clear(); beat = point.at;
    }
    const channel = point.event.status & 15, address = point.port+':'+channel;
    let receiver = receivers.get(address);
    if (!receiver) { receiver = new MidiChannelState(); receivers.set(address,receiver); }
    let local = sameBeat.get(track);
    if (!local) { local = new Map(); sameBeat.set(track,local); }
    let current = local.get(address);
    if (!current) { current = new MidiChannelState(); local.set(address,current); }
    const send = (sent: PlaybackEvent) => {
      current.write(sent.event,sent);
      writes.push({receiver,point:sent});
    };
    const note = attacks.get(point);
    if (!note) { if (channelStateField(point.event) !== undefined) send(point); continue; }
    const route = {port:point.port,channel,track:track.id,owner:note.groupId};
    const bound = bindings.get(playbackBindingKey(note.groupId,note.sourceId))?.notes ?? [];
    const received = (field: number) => current.latestPoint(field) ?? receiver.latestPoint(field);
    const destination = (value: TimedEvent) => received(value.event.type === 'controller' ? value.event.controllerType : 0xc0);
    const needs = (value: TimedEvent) => {
      const prior = destination(value);
      return !prior || prior.at.compare(value.at)<0;
    };
    for (const history of authorHistories.get(note.partId)?.values() ?? []) {
      if (checkpoint()) yield;
      const scope = {partId:note.partId, staff:history.staff, instrumentId:history.instrumentId};
      if (!bound.some(source => !hidden.has(source.view.id) && receivesPlaybackControl(source,scope))) continue;
      while (history.next < history.points.length && history.points[history.next]!.at.compare(note.on.at) <= 0) {
        if (checkpoint()) yield;
        const point = history.points[history.next++]!;
        history.state.writeAuthored(point.event,point);
        if (point.sourceControl && (point.event.type === 'programChange' || point.event.type === 'controller' &&
            (point.event.controllerType === 0 || point.event.controllerType === 32))) history.hasPatch = true;
      }
      const program = history.state.program;
      const restoreProgram = !!program && history.hasPatch && needs(program);
      // Later recorded programs normally take precedence. A written instrument also fixes the transposition.
      const mark = program?.sourceControl?.element;
      if (!restoreProgram && mark && isInstrumentChangeElement(mark) && (current.program ?? receiver.program)?.exact &&
          current.patchAfter(receiver) !== history.state.activePatch)
        throw new ScoreError('invalid-edit', 'A recorded program conflicts with this instrument change. Edit the program in MIDI events first.');
      const controls = history.state.controls(restoreProgram,(point,forProgram) => {
        const initial = initialPatch.has(point);
        if (initial && !history.hasPatch) return false;
        if ((initial || forProgram) && point.event.type === 'controller') {
          const prior = destination(point)?.event;
          const amount = prior?.kind === 'channel' ? prior.data[1] : 0;
          if (point.event.value === amount) return false;
        }
        return forProgram || needs(point);
      });
      if (restoreProgram && program.event.type === 'programChange') {
        const select: TimedEvent[] = [];
        for (const {field,amount,active,pending} of history.state.bankAtProgram()) {
          const prior = received(field);
          if (prior?.event.kind !== 'channel' || prior.event.data[1] === amount) continue;
          const control = (value:number): TimedEvent => ({...(active ?? program),
            event:{type:'controller',channel:route.channel,controllerType:field,value,deltaTime:0}});
          // A Program can commit bank zero before the source ever writes either Bank Select component.
          if (!active) select.push(control(amount));
          if (!pending || prior.at.compare(pending.at)>=0) controls.push(control(prior.event.data[1]!));
        }
        controls.splice(controls.indexOf(program),0,...select);
      }
      const stream = 'xml:inherit:' + JSON.stringify([note.partId,history.instrumentId,history.staff,route.port,route.channel]);
      for (const value of controls) {
        if (checkpoint()) yield;
        const inherited = emitAuthor({...value,at:note.on.at,traversal:note.on.traversal,intervalIndex:note.on.intervalIndex},
          route,note.on.recordingCheck?.instrumentIssue,stream,note.on);
        send(inherited);
      }
    }
  }
}
