import type { MidiEvent } from 'midi-file';
import type { ScoreMidiControl } from './midi-control-types.js';
import type { MidiPerformanceEvent } from './midi-performance.js';

type ChannelMessage = Pick<Extract<MidiPerformanceEvent,{kind:'channel'}>,'kind' | 'status' | 'data'>;
export type AuthoredChannelControl = Extract<MidiEvent,{type:'programChange' | 'controller' | 'pitchBend'}>;

export function isAuthoredChannelControl(event: MidiEvent): event is AuthoredChannelControl {
  return event.type === 'controller' || event.type === 'programChange' || event.type === 'pitchBend';
}

export function notationMidiEvent(control: ScoreMidiControl, channel: number): AuthoredChannelControl {
  switch (control.kind) {
    case 'cc': return { type:'controller', deltaTime:0, channel, controllerType:control.controller, value:control.value };
    case 'program-change': return { type:'programChange', deltaTime:0, channel, programNumber:control.value };
    case 'pitch-bend': return { type:'pitchBend', deltaTime:0, channel, value:control.value };
  }
}

export function initialControllerValue(controller: number) {
  if (controller === 7) return 100;
  if (controller === 8 || controller === 10) return 64;
  return controller === 11 ? 127 : 0;
}

/** Parameter selection, data entry and channel-mode messages cannot be replayed as independent values. */
export function controllerCommand(controller: number, notation = false) {
  return controller === 6 || controller === 38 || controller >= 96 && controller <= 101 ||
    (notation ? controller >= 120 : controller === 120 || controller === 121 || controller === 123);
}

export function authoredStateField(event: AuthoredChannelControl) {
  return event.type === 'controller' ? event.controllerType : event.type === 'programChange' ? 0xc0 : 0xe0;
}

export function authoredChannelControl(event: AuthoredChannelControl): ChannelMessage {
  if (event.type === 'pitchBend') {
    const value = event.value + 8192;
    return {kind:'channel',status:0xe0 | event.channel,data:[value & 127,value >> 7]};
  }
  return event.type === 'programChange'
    ? {kind:'channel',status:0xc0 | event.channel,data:[event.programNumber]}
    : {kind:'channel',status:0xb0 | event.channel,data:[event.controllerType,event.value]};
}

export function channelStateField(event: ChannelMessage) {
  const status = event.status & 0xf0;
  if (status === 0xb0) return event.data[0]!;
  if (status === 0xc0 || status === 0xd0 || status === 0xe0) return status;
}

/** A Program Change selects one patch from the two pending seven-bit Bank Select fields. */
export function midiPatchNumber(high: number, low: number, program: number) {
  return (high * 128 + low) * 128 + program;
}

interface ChannelControl<T> { point:T; order:number; amount:number }

/** One receiver's controls in send order. Program Change commits the bank selected at that message. */
export class MidiChannelState<T> {
  private readonly latest = new Map<number,ChannelControl<T>>();
  private selectedBank: (ChannelControl<T> | undefined)[] = [];
  private order = 0;

  write(event: ChannelMessage | {kind:'meta' | 'sysex'}, point: T): void {
    if (event.kind !== 'channel') return;
    const field = channelStateField(event);
    if (field === undefined) return;
    this.set(field, event.data[(event.status & 0xf0) === 0xb0 ? 1 : 0]!, point);
  }

  /** Written instruments still have logical channels until audible routes are allocated. */
  writeAuthored(event: AuthoredChannelControl, point: T) {
    this.set(authoredStateField(event),event.type === 'programChange' ? event.programNumber : event.value,point);
  }

  private set(field: number, amount: number, point: T) {
    this.latest.set(field,{point,order:this.order++,amount});
    if (field === 0xc0) this.selectedBank = [this.latest.get(0), this.latest.get(32)];
  }

  latestPoint(field: number) { return this.latest.get(field)?.point; }
  get program() { return this.latest.get(0xc0)?.point; }
  get activePatch(): number { return this.patchAfter(); }

  /** A same-tick program commits the bank already pending on the receiver for any unwritten component. */
  patchAfter(previous?: MidiChannelState<T>): number {
    if (!this.latest.has(0xc0) && previous) return previous.activePatch;
    return midiPatchNumber(
      this.selectedBank[0]?.amount ?? previous?.latest.get(0)?.amount ?? 0,
      this.selectedBank[1]?.amount ?? previous?.latest.get(32)?.amount ?? 0,
      this.latest.get(0xc0)?.amount ?? 0,
    );
  }
  get pendingBank() { return (this.latest.get(0)?.amount ?? 0) * 128 + (this.latest.get(32)?.amount ?? 0); }
  bankAtProgram() {
    return [0,32].map((field,index) => {
      const selected = this.selectedBank[index];
      return {field,amount:selected?.amount ?? 0,active:selected?.point,pending:this.latestPoint(field)};
    });
  }

  controls(includeProgramBank: boolean, include?: (point:T,forProgram:boolean) => boolean): T[] {
    const points = new Set([...this.latest.values()].filter(control => !include || include(control.point,false)));
    if (includeProgramBank) for (const control of this.selectedBank) if (control && (!include || include(control.point,true))) points.add(control);
    return [...points].sort((a,b) => a.order-b.order).map(control => control.point);
  }
}
