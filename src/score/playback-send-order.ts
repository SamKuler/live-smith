import type Fraction from 'fraction.js';
import TinyQueue from 'tinyqueue';
import { comparePlaybackEvents, type PlaybackEvent, type PlaybackTrack } from './source-playback.js';

function priority(value: PlaybackEvent) {
  if (value.event.kind !== 'channel') return value.source.startsWith('xml:') ? 1 : 2;
  const status = value.event.status & 0xf0;
  if (status === 0x80 || status === 0x90 && value.event.data[1] === 0) return 0;
  return status === 0x90 ? 2 : 1;
}

const compareBeat = (left: Fraction, right: Fraction) => left.compare(right);

/** Each source stream retains its own order. Only its current head competes with other streams. */
export function* orderedTrackSends(track: PlaybackTrack, compareTime = compareBeat): Generator<PlaybackEvent> {
  const streams = new Map<string | symbol,PlaybackEvent[]>(), restores = new Map<PlaybackEvent,PlaybackEvent[]>();
  for (const point of [...track.events].sort(comparePlaybackEvents)) {
    if (point.beforeAttack) {
      const group = restores.get(point.beforeAttack) ?? [];
      group.push(point); restores.set(point.beforeAttack,group);
    } else {
      const key = point.laneStream ?? point.source, stream = streams.get(key) ?? [];
      stream.push(point); streams.set(key,stream);
    }
  }
  const pending = [...streams.values()], cursors = pending.map(() => 0);
  const head = (i: number) => pending[i]![cursors[i]!]!;
  const heap = new TinyQueue<number>([], (a,b) => {
    const left = head(a), right = head(b);
    return compareTime(left.at,right.at) || left.traversal-right.traversal || left.intervalIndex-right.intervalIndex ||
      priority(left)-priority(right) || a-b;
  });
  pending.forEach((_,i) => heap.push(i));
  // FF21 describes the addresses of stored events. Preserve the recording's prefix and allow
  // materializeMidiPorts to address injected messages independently of that prefix.
  let prefixes: PlaybackEvent[] = [];
  while (heap.length) {
    const index = heap.pop()!, point = head(index);
    if (prefixes.length && comparePlaybackPosition(prefixes[0]!,point) !== 0) {
      yield* prefixes; prefixes = [];
    }
    if (!restores.size) yield point;
    else if (point.event.kind === 'meta' && point.event.metaType === 0x21) prefixes.push(point);
    else {
      const group = restores.get(point);
      if (group) yield* group;
      yield* prefixes; prefixes = [];
      yield point;
    }
    cursors[index]!++;
    if (cursors[index]! < pending[index]!.length) heap.push(index);
  }
  yield* prefixes;
}

function comparePlaybackPosition(left: PlaybackEvent, right: PlaybackEvent) {
  return left.at.compare(right.at) || left.traversal-right.traversal || left.intervalIndex-right.intervalIndex;
}

/** An inherited send and the recorded messages bracketing its own attack share a source sequence. */
export function sequencedAttackControl(restored: PlaybackEvent, recorded: PlaybackEvent) {
  if (restored.copiedControl || recorded.copiedControl) {
    if (!restored.copiedControl || !recorded.copiedControl || restored.copiedControl.trackId !== recorded.copiedControl.trackId) return false;
    restored = restored.copiedControl.point; recorded = recorded.copiedControl.point;
  }
  const attack = restored.beforeAttack;
  return !!attack && !recorded.beforeAttack && attack.source === recorded.source &&
    comparePlaybackPosition(attack,recorded) === 0 && attack.order !== recorded.order;
}

/** Equal beats from different tracks share a timestamp, with no inter-track precedence. */
export function* orderedPlaybackSends(tracks: Iterable<PlaybackTrack>) {
  type Head = {track:PlaybackTrack; sends:Generator<PlaybackEvent>; point:PlaybackEvent; index:number};
  const heap = new TinyQueue<Head>([],(a,b) => a.point.at.compare(b.point.at) || a.index-b.index);
  let index = 0;
  for (const track of tracks) {
    const sends = orderedTrackSends(track), first = sends.next();
    if (!first.done) heap.push({track,sends,point:first.value,index:index++});
  }
  while (heap.length) {
    const head = heap.pop()!;
    yield {track:head.track,point:head.point};
    const next = head.sends.next();
    if (!next.done) { head.point = next.value; heap.push(head); }
  }
}
