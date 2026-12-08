import Fraction from 'fraction.js';
import { MidiChannelState, midiPatchNumber } from './midi-channel-state.js';
import { MidiOutputLimitation } from './midi-output-limitation.js';
import { playbackPatchField, type PlaybackEvent, type PlaybackTrack } from './source-playback.js';

// No write, one possible MIDI value, or differing values.
type Values = undefined | number | null;
function merge(a: Values, b: Values): Values {
  if (a === undefined) return b;
  return b === undefined || a === b ? a : null;
}

interface Component {
  // Values at a candidate last Program, or before another track's candidate.
  committed:Values;
  available:Values;
  required:boolean;
  usesPrior:boolean;
}
interface ProgramWrites {
  programs:Values;
  required:boolean;
  bank:Component[];
}

function together(a: ProgramWrites, b: ProgramWrites): ProgramWrites {
  return {programs:merge(a.programs,b.programs),required:a.required || b.required,
    bank:a.bank.map((left,index) => {
      const right = b.bank[index]!;
      const fromLeft = b.programs === undefined ? undefined : left.available;
      const fromRight = a.programs === undefined ? undefined : right.available;
      return {committed:merge(merge(left.committed,right.committed),merge(fromLeft,fromRight)),
        available:merge(left.available,right.available),required:left.required || right.required,usesPrior:left.usesPrior || right.usesPrior};
    })};
}

class TrackPatchWrites {
  private program: number | undefined;
  private programs: Values;
  readonly bank = [0,32].map(() => ({latest:undefined as number | undefined, all:undefined as Values,
    atLast:undefined as number | undefined, atAny:undefined as Values, since:undefined as Values, usesPrior:false}));

  write(point: PlaybackEvent) {
    const event = point.event;
    if (event.kind!=='channel') return;
    if ((event.status & 0xf0)===0xc0) {
      this.program = event.data[0]!;
      this.programs = merge(this.programs,this.program);
      for (const field of this.bank) {
        field.atLast = field.latest; field.atAny = merge(field.atAny,field.latest);
        field.usesPrior ||= field.latest === undefined;
        field.since = undefined;
      }
    } else if ((event.status & 0xf0)===0xb0 && (event.data[0]===0 || event.data[0]===32)) {
      const field = this.bank[event.data[0]===0 ? 0 : 1]!;
      field.latest = event.data[1]!;
      field.all = merge(field.all,field.latest); field.since = merge(field.since,field.latest);
    }
  }

  // A required prefix has run to its end. An independent track may have sent any prefix.
  prefix(required: boolean): ProgramWrites {
    return {programs:required ? this.program : this.programs,required:required && this.program!==undefined,
      bank:this.bank.map(field => required
        ? {committed:field.atLast,available:merge(field.atLast,field.since),required:field.atLast!==undefined,
          usesPrior:this.program!==undefined && field.atLast===undefined}
        : {committed:field.atAny,available:field.all,required:false,usesPrior:field.usesPrior})};
  }
}

function patchAt(writes: ProgramWrites, previous: Values, pending: Values[]): Values {
  if (writes.programs===undefined) return previous;
  const [high,low] = writes.bank.map((field,index) =>
    !field.required && field.usesPrior ? merge(field.committed,pending[index]) : field.committed);
  const committed = writes.programs===null || typeof high!=='number' || typeof low!=='number'
    ? null : midiPatchNumber(high,low,writes.programs);
  return writes.required ? committed : merge(previous,committed);
}

/** At the end of a beat every track's last Program has run. At a held note's attack only
 * its own prefix is required. The final Program in either case must follow every required
 * Program, including Bank Select writes which precede those Programs on their own tracks. */
export function* midiWindowState(points: PlaybackEvent[], sustained: ReadonlySet<PlaybackEvent>,
  trackOf: (point:PlaybackEvent) => PlaybackTrack) {
  const state = new MidiChannelState<PlaybackEvent>(), empty = new TrackPatchWrites().prefix(false);
  const ambiguousAttacks = new Set<PlaybackEvent>();
  let pending: Values[] = [0,0], active: Values = 0, sounding: Values;
  for (let first=0; first<points.length;) {
    let end=first;
    const lanes = new Map<PlaybackTrack,TrackPatchWrites>();
    const attacks: {track:PlaybackTrack; point:PlaybackEvent; own:ProgramWrites}[] = [];
    while (end<points.length && points[end]!.at.equals(points[first]!.at)) {
      if (end%256===0) yield;
      const point = points[end++]!, track = trackOf(point);
      let lane = lanes.get(track);
      if (!lane) { lane = new TrackPatchWrites(); lanes.set(track,lane); }
      if (sustained.has(point)) attacks.push({track,point,own:lane.prefix(true)});
      else { lane.write(point); state.write(point.event,point); }
    }
    let required = empty;
    const written: Values[] = [undefined,undefined];
    for (const lane of lanes.values()) {
      required = together(required,lane.prefix(true));
      for (const [index,field] of lane.bank.entries()) written[index] = merge(written[index],field.latest);
    }
    if (attacks.length) {
      // Prefix and suffix reductions give each attack all other tracks' possible sends in O(1).
      const other = new Map<PlaybackTrack,ProgramWrites>();
      const tracks = [...lanes].map(([track,lane])=>({track,optional:lane.prefix(false)}));
      let prefix = empty, suffix = empty;
      for (const {track,optional} of tracks) { other.set(track,prefix); prefix = together(prefix,optional); }
      for (const {track,optional} of tracks.reverse()) {
        other.set(track,together(other.get(track)!,suffix)); suffix = together(suffix,optional);
      }
      for (const {track,point,own} of attacks) {
        const patch = patchAt(together(own,other.get(track)!),active,pending);
        if (patch === null) ambiguousAttacks.add(point);
        sounding = merge(sounding,patch);
      }
    }
    active = patchAt(required,active,pending);
    pending = pending.map((before,i)=>written[i]===undefined ? before : written[i]);
    first=end;
  }
  return {state,ambiguousAttacks,known:active!==null && pending.every(value=>value!==null),sustainsPatch:sounding===undefined || sounding===active};
}

/** Bank Select and Program Change form one patch even when SMF stores them on separate tracks. */
export function mixedPatchChecks() {
  const routes = new Map<string,PlaybackEvent[]>();
  const owners = new Map<PlaybackEvent,PlaybackTrack>();
  const attacks = new Set<PlaybackEvent>();
  function observe(track:PlaybackTrack, point:PlaybackEvent, tick:number) {
    const event = point.event;
    if (event.kind !== 'channel') return;
    const attack = (event.status & 0xf0) === 0x90 && event.data[1]! > 0;
    if (!attack && playbackPatchField(point) === undefined) return;
    const key = point.port + ':' + (event.status & 15);
    const points = routes.get(key) ?? [];
    const send = {...point,at:new Fraction(tick)};
    points.push(send);
    owners.set(send,track);
    if (attack) attacks.add(send);
    routes.set(key,points);
  }
  function* validate() {
    for (const [address,points] of routes) {
      if (points.every(point => owners.get(point) === owners.get(points[0]!))) continue;
      // Preserve raw SMF streams when no other source contributes to this address.
      const first = points[0]!;
      if (points.every(point => (point.controlOwner ?? point.source) === (first.controlOwner ?? first.source))) continue;
      points.sort((a,b)=>a.at.compare(b.at));
      const trackOf = (point:PlaybackEvent) => owners.get(point)!;
      const {ambiguousAttacks} = yield* midiWindowState(points,attacks,trackOf);
      if (!ambiguousAttacks.size) continue;

      // A captured attack can already depend on its own SMF tracks' file order. Only a new
      // ambiguity is a merge conflict. Replay each involved source once, in isolation.
      const inputs = new Map<string,PlaybackEvent[]>();
      for (const attack of ambiguousAttacks) inputs.set(attack.source,[]);
      for (const point of points) if (!point.controlOwner) inputs.get(point.source)?.push(point);
      for (const original of inputs.values()) {
        const prior = yield* midiWindowState(original,attacks,trackOf);
        for (const point of prior.ambiguousAttacks) ambiguousAttacks.delete(point);
      }
      const attack = ambiguousAttacks.values().next().value;
      if (attack) MidiOutputLimitation.channel('recorded-control-state',
        'MIDI source groups sharing a channel have independent control state.',address,
        [attack.at.valueOf(),attack.source,attack.event,points.filter(p=>!attacks.has(p) && p.at.compare(attack.at)<=0)
          .map(p=>[p.source,p.at.valueOf(),p.event])]);
    }
  }
  return {observe,validate};
}
