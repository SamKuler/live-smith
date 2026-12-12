import type { MidiEvent } from 'midi-file';
import type { MidiPerformanceEvent } from './midi-performance.js';

type ChannelMessage = Pick<Extract<MidiPerformanceEvent,{kind:'channel'}>,'kind' | 'status' | 'data'>;
export type AuthoredChannelControl = Extract<MidiEvent,{type:'programChange' | 'controller'}>;

export function authoredChannelControl(event: AuthoredChannelControl): ChannelMessage {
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
    if (event.type === 'programChange') this.set(0xc0, event.programNumber, point);
    else this.set(event.controllerType, event.value, point);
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
