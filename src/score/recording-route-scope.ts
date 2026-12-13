import type { TimedEvent } from './midi-export.js';
import { sharedChannelChecks } from './midi-export-state.js';
import type { PlaybackEvent, PlaybackTrack } from './source-playback.js';
import { declaredDevicePorts, singleDevicePort, instrument, instrumentDevicePorts } from './playback-instruments.js';
import { resolvePlaybackNote, readPlaybackExpression } from './playback-note.js';
import { ScoreError } from './types.js';
import { MidiOutputLimitation } from './midi-output-limitation.js';
import type { Element } from '@xmldom/xmldom';

/** A part can send several instruments to different addresses. Keep format diagnostics with their source. */
export function captureRouteChecks() {
  const devices = new Map<string, ReturnType<typeof declaredDevicePorts>>();
  const multiPort = new Map<string, MidiOutputLimitation>();
  return {
    port(part: Element, instrumentId: string | null) {
      const partId = part.getAttribute('id')!;
      let assignments = devices.get(partId);
      if (!assignments) {
        assignments = declaredDevicePorts(part);
        devices.set(partId, assignments);
        try { singleDevicePort(part,assignments); }
        catch (error) {
          if (!(error instanceof MidiOutputLimitation)) throw error;
          multiPort.set(part.getAttribute('id')!, error);
        }
      }
      return instrumentDevicePorts(assignments,instrumentId)[0]!;
    },
    additionalPorts(part: string, instrumentId: string, primary: number) {
      if (!multiPort.has(part)) return [];
      return [...new Set(instrumentDevicePorts(devices.get(part)!,instrumentId))].filter(port => port !== primary);
    },
    instrument(element: Element, fallback: Parameters<typeof instrument>[1]) {
      return instrument(element,fallback,true);
    },
    note(context: Parameters<typeof resolvePlaybackNote>[0]) {
      try { return resolvePlaybackNote(context); }
      catch (error) {
        if (!(error instanceof ScoreError) || error.code !== 'unsupported-musicxml') throw error;
        return {...readPlaybackExpression(context),recordingIssue:error};
      }
    },
    issue(part: string, stateIssue?: ScoreError) {
      return multiPort.get(part) ?? stateIssue;
    },
  };
}

export function channelAddress(point: PlaybackEvent) {
  return point.event.kind === 'channel' ? point.port + ':' + (point.event.status & 15) : undefined;
}

export interface ControlImpact {
  controlAddresses: ReadonlySet<string>;
  controlInstruments?: ReadonlyMap<string,ReadonlySet<string>>;
  sourceId?: string;
}

export function captureAddresses(tracks: PlaybackTrack[], controls?: ControlImpact) {
  const addresses = new Set(controls?.controlAddresses);
  // Resolve automatic channels only after each layout and project lane has been routed.
  if (controls?.controlInstruments) for (const track of tracks) for (const point of track.events) {
    const check = point.recordingCheck;
    if (!check?.authored?.instrumentId || check.sourceId !== controls.sourceId ||
        !controls.controlInstruments.get(check.authored.part)?.has(check.authored.instrumentId)) continue;
    const address = channelAddress(point);
    if (address) {
      addresses.add(address);
      addresses.add(point.port + ':sysex');
    }
  }
  for (const track of tracks) for (const note of track.notes) {
    if (!note.reassignedRecording) continue;
    for (const point of [note.on,note.off]) {
      const address = channelAddress(point);
      if (address) {
        addresses.add(address);
        addresses.add(point.port + ':sysex');
      }
    }
  }
  return addresses;
}

export function retainCaptureTracks(tracks: PlaybackTrack[], addresses: ReadonlySet<string>) {
  for (const track of tracks) {
    track.notes = track.notes.filter(note => addresses.has(channelAddress(note.on)!));
    track.events = track.events.filter(point => addresses.has(channelAddress(point) ?? (point.event.kind === 'sysex' ? point.port + ':sysex' : '')));
    if (track.recordingLimits) track.recordingLimits = track.recordingLimits.filter(limit => addresses.has(limit.port + ':' + limit.channel));
  }
}

export function* checkCaptureSends(tracks: PlaybackTrack[]) {
  // Each occurrence inherits and restores its own source state. Compare the sends which survived that window.
  const controls = new Map<string, TimedEvent[]>();
  for (const track of tracks) if (track.recordingLimits?.length) throw track.recordingLimits[0]!.issue;
  for (const track of tracks) for (const point of track.events) {
    const check = point.recordingCheck;
    const issue = check?.issue ?? check?.instrumentIssue;
    if (issue) throw issue;
    if (!check?.authored || point.event.kind !== 'channel') continue;
    const status = point.event.status & 0xf0, channel = point.event.status & 15;
    const [data,amount] = point.event.data;
    const event = status === 0xc0 ? {type:'programChange' as const,deltaTime:0,channel,programNumber:data!}
      : status === 0xe0 ? {type:'pitchBend' as const,deltaTime:0,channel,value:data! + amount! * 128 - 8192}
      : status === 0xb0 ? {type:'controller' as const,deltaTime:0,channel,controllerType:data!,value:amount!} : undefined;
    if (!event) continue;
    const placement = check.placement ?? '', values = controls.get(placement) ?? [];
    values.push({...check.authored,...(point.notationControl && {notationControl:true}),port:point.port,at:point.at,traversal:point.traversal,order:point.order,event});
    controls.set(placement,values);
  }
  for (const values of controls.values()) yield* sharedChannelChecks(values,new Map());
}
