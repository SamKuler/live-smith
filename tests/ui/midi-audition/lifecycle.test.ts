import assert from 'node:assert/strict';
import test from 'node:test';
import { createMidiAudition } from '../../../src/ui/client/midi-audition.js';
import type { AuditionAudio } from '../../../src/ui/client/midi-audition-audio.js';
import { AUDITION_RELEASE, AUDITION_VOICE_LIMIT, type AuditionNote } from '../../../src/ui/client/midi-audition-timing.js';
import type { InteractiveToolResult } from '../../../src/tools/author-contract.js';
const result = (id = 'one', notes = [{ pitch: 60, startTime: 0, duration: 2, velocity: 100 }]): InteractiveToolResult => ({ resultId: id, parameters: {}, seed: 0,
  output: { durationBeats: 4, tracks: [{ name: 'Piano', channel: 1, notes }] } });
class Audio implements AuditionAudio {
  time = 0; disposed = 0; gain = 0; silences: number[] = []; notes: { note: AuditionNote; time: number; duration: number }[] = [];
  callback: ((time: number) => void) | undefined;
  resumed: Promise<void> = Promise.resolve();
  ends: number[] = [];
  cuts: number[] = [];
  now() { return this.time; }
  resume() { return this.resumed; }
  start(callback: (time: number) => void) { this.callback = callback; return this.time + .01; }
  note(note: AuditionNote, time: number, duration: number) {
    assert.ok(this.ends.filter(end => end > time + 1e-8).length < AUDITION_VOICE_LIMIT, 'audible voice budget exceeded');
    this.ends.push(time + duration + AUDITION_RELEASE);
    this.notes.push({ note, time, duration });
  }
  cut(time: number) { this.cuts.push(time); this.ends = this.ends.map(end => Math.min(end, time)); }
  volume(value: number) { this.gain = value; }
  silence(time = this.time) { this.silences.push(time); }
  dispose() { this.disposed++; }
  tick(time: number) { this.time = time; this.callback?.(time); }
}
function fixture() {
  const owners: Audio[] = [], errors: string[] = [];
  const player = createMidiAudition({ changed() {}, failed: message => errors.push(message), createAudio() { const audio = new Audio(); owners.push(audio); return audio; } });
  return { player, owners, errors };
}
test('pause keeps position, resumes spanning notes and stop releases each owner once', async () => {
  const { player, owners } = fixture(); player.setResult(result()); await player.play();
  owners[0]!.tick(.01); owners[0]!.time = .41; player.pause();
  assert.equal(player.snapshot().status, 'paused'); assert.ok(Math.abs(player.snapshot().positionSeconds - .4) < 1e-8); assert.equal(owners[0]!.disposed, 1);
  await player.play(); assert.equal(owners[1]!.notes.length, 1); assert.ok(Math.abs(owners[1]!.notes[0]!.duration - .6) < 1e-8);
  player.stop(); player.stop(); assert.equal(owners[1]!.disposed, 1); assert.equal(player.snapshot().positionSeconds, 0);
});
test('pending resume cannot start after stop or a replacement result', async () => {
  const { player, owners } = fixture(); player.setResult(result());
  let resume!: () => void;
  const promise = new Promise<void>(resolve => { resume = resolve; });
  const factory = createMidiAudition({ changed() {}, failed() {}, createAudio() { const audio = new Audio(); audio.resumed = promise; owners.push(audio); return audio; } });
  factory.setResult(result()); const started = factory.play(); factory.stop(true); factory.setResult(result('two'));
  resume(); await started;
  assert.equal(owners[0]!.disposed, 1); assert.equal(owners[0]!.callback, undefined); assert.equal(factory.snapshot().status, 'stopped');
});
test('loop replaces at its boundary and valid empty results silence it', async () => {
  const { player, owners } = fixture(); player.setResult(result()); player.setLoop(true); await player.play();
  owners[0]!.tick(.01); player.setResult(result('two', [{ pitch: 67, startTime: 0, duration: 1, velocity: 90 }]));
  assert.equal(player.snapshot().result?.resultId, 'one'); owners[0]!.tick(2);
  assert.equal(player.snapshot().result?.resultId, 'two'); assert.equal(owners[0]!.notes.at(-1)!.note.pitch, 67);
  player.setResult(result('empty', [])); assert.equal(owners[0]!.disposed, 1); assert.equal(player.snapshot().status, 'stopped');
});
test('end silences at the exact boundary, frees the owner and replay starts at zero', async () => {
  const { player, owners } = fixture(); player.setResult(result()); await player.play();
  owners[0]!.tick(.01); owners[0]!.tick(2); assert.equal(owners[0]!.silences.at(-1), 2.01);
  owners[0]!.tick(2.04); assert.equal(player.snapshot().status, 'ended'); assert.equal(owners[0]!.disposed, 1);
  await player.play(); assert.equal(player.snapshot().positionSeconds, 0); assert.equal(owners.length, 2); player.stop();
});
test('speed resumes at the same musical position and scales crossing-tempo durations', async () => {
  const { player, owners } = fixture(); const value = result(); value.midiFile = { version: 1, ticksPerQuarterNote: 960, globalEvents: [{ type: 'tempo', tick: 960, microsecondsPerQuarterNote: 1000000 }] };
  player.setResult(value); await player.play(); owners[0]!.tick(.01); assert.equal(owners[0]!.notes[0]!.duration, 1.5);
  owners[0]!.time = .51; player.setSpeed(2); await Promise.resolve();
  assert.equal(owners[0]!.disposed, 1); assert.equal(owners[1]!.notes[0]!.duration, .5); player.stop();
});
test('same-pitch notes across tracks keep independent durations', async () => {
  const { player, owners } = fixture(); const value = result(); value.output.tracks.push({ name: 'Other', channel: 2, notes: [{ pitch: 60, startTime: .5, duration: .25, velocity: 100 }] });
  player.setResult(value); await player.play(); owners[0]!.tick(.01); owners[0]!.tick(.26);
  assert.deepEqual(owners[0]!.notes.map(n => n.duration), [1, .125]); player.stop();
});
test('density failure leaves the result available and creates no audio resources', async () => {
  const { player, owners, errors } = fixture(); player.setResult(result('dense', Array.from({length:65},()=>({pitch:60,startTime:0,duration:1,velocity:100}))));
  await player.play(); assert.equal(owners.length, 0); assert.equal(errors.length, 1); assert.equal(player.snapshot().result?.resultId, 'dense');
});

test('loop replacement cuts 64 late release tails before admitting 64 early voices', async () => {
  const { player, owners, errors } = fixture();
  const chord = (startTime: number, id: string) => result(id, Array.from({ length: 64 }, () => ({ pitch: 60, startTime, duration: 1, velocity: 100 })));
  player.setResult(chord(3, 'late')); player.setLoop(true); await player.play();
  owners[0]!.tick(1.51); assert.equal(owners[0]!.notes.length, 64);
  player.setResult(chord(0, 'early')); owners[0]!.tick(2);
  assert.deepEqual(errors, []); assert.equal(player.snapshot().status, 'playing');
  assert.deepEqual(owners[0]!.cuts, [2.01]); assert.equal(owners[0]!.notes.length, 128);
  assert.equal(player.snapshot().result?.resultId, 'early'); player.stop();
});

test('same-result Save metadata updates current and queued identities without restarting audio', async () => {
  const { player, owners } = fixture(); const first = result(); player.setResult(first); player.setLoop(true); await player.play();
  player.setResult({ ...first, saved: { artifactRef: 'midi_one', runId: first.resultId } });
  assert.equal(player.snapshot().result?.saved?.artifactRef, 'midi_one'); assert.equal(owners[0]!.disposed, 0);
  player.setResult(first); assert.equal(player.snapshot().result?.saved?.artifactRef, 'midi_one');
  const next = result('two'); player.setResult(next); player.setResult({ ...next, saved: { artifactRef: 'midi_two', runId: next.resultId } });
  player.setResult(next); owners[0]!.tick(2);
  assert.equal(player.snapshot().result?.saved?.artifactRef, 'midi_two'); assert.equal(owners.length, 1); player.stop();
});

for (const deleted of ['current', 'pending'] as const) test(`deleting ${deleted} result stops audio and rejects its stale saved or unsaved snapshots`, async () => {
  const { player, owners } = fixture(); const first = { ...result(), saved: { artifactRef: 'midi_one', runId: 'one' } };
  const second = { ...result('two'), saved: { artifactRef: 'midi_two', runId: 'two' } };
  player.setResult(first); player.setLoop(true); await player.play(); player.setResult(second);
  player.reconcileDeletedResults([deleted === 'current' ? 'one' : 'two']);
  assert.equal(owners[0]!.disposed, 1); assert.equal(player.snapshot().status, 'stopped');
  const retained = deleted === 'current' ? 'two' : 'one';
  assert.equal(player.snapshot().result?.resultId, retained);
  player.setResult(deleted === 'current' ? first : second); player.setResult(result(deleted === 'current' ? 'one' : 'two'));
  player.reconcileDeletedResults([]);
  assert.equal(player.snapshot().result?.resultId, retained); assert.equal(owners.length, 1);
  await player.play(); assert.equal(owners.length, 2); player.stop();
});

test('unrelated tombstones keep looping and deletion remains authoritative after clearing retained results', async () => {
  const { player, owners } = fixture(); player.setResult(result()); player.setLoop(true); await player.play();
  player.reconcileDeletedResults(['other']); assert.equal(player.snapshot().status, 'playing'); assert.equal(owners[0]!.disposed, 0);
  player.stop(true); player.reconcileDeletedResults(['one']);
  player.setResult(result()); assert.equal(player.snapshot().result, undefined);
  player.setResult({ ...result(), saved: { artifactRef: 'midi_one', runId: 'one' } });
  assert.equal(owners[0]!.disposed, 1); assert.equal(player.snapshot().result, undefined);
  player.setResult(result()); assert.equal(player.snapshot().result, undefined);
});
