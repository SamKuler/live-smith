import assert from 'node:assert/strict';
import test from 'node:test';
import { MidiClip, MidiTrack, Song } from '@ableton-extensions/sdk';
import { bindAgentPlanTargets, boundTrackForAction } from '../../src/live/action-bindings.js';
import { requiredEditScopesForPlan } from '../../src/live/action-permissions.js';
import { executeAgentPlanWithProgress, AgentPlanExecutionError } from '../../src/live/executor.js';
import { bindScoreClipEdit, executeScoreClipEdit, deriveScoreClipEditAction, ScoreClipEditError } from '../../src/live/score-edit.js';
import { scoreEditFixture } from './support/score-edit.test-harness.js';

for (const kind of ['arrangement', 'session', 'take-lane'] as const) {
  test(`${kind}: exact binder, MIDI scope and executor use the bound Clip instead of an ambient same-name track`, async () => {
    const f = scoreEditFixture(kind);
    const wrongTrack = f.object(MidiTrack.prototype, { ...f.trackData, handle: { id: 99n }, arrangementClips: [] });
    f.songData.tracks.unshift(wrongTrack);
    const action = f.action(), plan = { message: 'Edit notes', actions: [action] };
    const bindings = bindAgentPlanTargets(f.context, plan, { track: wrongTrack }, undefined, f.resolver);
    assert.equal(boundTrackForAction(action, 0, bindings), f.track);
    assert.equal(bindings.actionObjects.get(0)!.clip, f.clip);
    assert.deepEqual(requiredEditScopesForPlan(f.context, plan, bindings), ['midi']);
    const original = f.clipData.notes;
    const outcome = await executeAgentPlanWithProgress(f.context, plan, { track: wrongTrack }, undefined, bindings);
    assert.equal(f.writes(), 1);
    assert.equal(outcome.mutationCount, 1);
    assert.equal(outcome.scoreEdits![0]!.snapshot.notes[0]!.pitch, 62);
    assert.deepEqual(f.clipData.notes, [{ ...original[0]!, pitch: 62 }, ...original.slice(1)]);
    assert.equal(original[0]!.pitch, 60);
    assert.notEqual(f.clipData.notes[1], original[1]);
  });
}

test('reordering distinguishable notes maps complete musical values and keeps newest selected and optional presence', () => {
  const f = scoreEditFixture();
  const action = f.action(), bound = bindScoreClipEdit(f.context, action, f.resolver);
  const first = { ...f.clipData.notes[0]!, selected: false };
  const second = { ...f.clipData.notes[1]!, selected: true, velocity: undefined } as unknown as typeof first;
  f.clipData.notes = [f.clipData.notes[2]!, second, first];
  const result = executeScoreClipEdit(f.context, action, bound);
  assert.deepEqual(f.clipData.notes, [{ ...f.entry.sources[2]!, id: undefined }, second, { ...first, pitch: 62 }].map((note) => { const { id: _id, ...rest } = note as typeof note & { id?: string }; return rest; }));
  assert.equal(Object.hasOwn(f.clipData.notes[1]!, 'velocity'), true);
  assert.equal(result.sources.find(source => source.id === 'source-0')!.selected, false);
  assert.equal(f.writes(), 1);
});

test('launching a Session Clip between approval and write leaves the bound edit valid', () => {
  const f = scoreEditFixture('session');
  const action = f.action();
  const bound = bindScoreClipEdit(f.context, action, f.resolver);
  f.clipData.startTime = 32;
  executeScoreClipEdit(f.context, action, bound);
  assert.equal(f.writes(), 1);
  assert.equal(f.clipData.notes[0]!.pitch, 62);
});

test('one accepted batch inserts, updates, deletes and preserves hidden notes without clamping inherited properties', () => {
  const f = scoreEditFixture();
  f.entry.candidateSources = [f.entry.candidateSources[0]!, f.entry.sources[2]!,
    { id: 'new-source', pitch: 64, startTime: -3, duration: 1, velocity: 75.5, probability: 0.5, selected: true }];
  const action = f.action();
  const result = executeScoreClipEdit(f.context, action, bindScoreClipEdit(f.context, action, f.resolver));
  assert.equal(f.writes(), 1);
  assert.deepEqual(result.sources.map(source => source.id), ['source-0', 'source-2', 'new-source']);
  assert.equal(f.clipData.notes[2]!.selected, false);
  assert.equal(f.clipData.notes[2]!.startTime, -3);
  assert.equal(f.clipData.notes[2]!.velocity, 75.5);
  assert.equal(f.clipData.notes[0]!.velocity, 171.25);
  assert.equal(f.clipData.notes[1]!.startTime, 18);
});

test('unchanged musical source and selected-only candidate make zero writes', () => {
  const f = scoreEditFixture();
  f.entry.candidateSources = f.entry.sources.map(source => ({ ...source, selected: false }));
  const action = f.action();
  assert.deepEqual(action.changes, []);
  const result = executeScoreClipEdit(f.context, action, bindScoreClipEdit(f.context, action, f.resolver));
  assert.equal(result.mutated, false);
  assert.equal(f.writes(), 0);
  assert.equal(f.clipData.notes[0]!.selected, true);
});

for (const notes of [
  [{ pitch: 60, startTime: 0, duration: 1, selected: false }, { pitch: 60, startTime: 0, duration: 1, selected: false }],
  [{ pitch: 60, startTime: 0, duration: 1 }, { pitch: 60, startTime: 0, duration: 1 }],
]) test('identical occurrences with uniform selection retain count and independent source IDs', () => {
  const f = scoreEditFixture('arrangement', notes);
  const action = f.action();
  executeScoreClipEdit(f.context, action, bindScoreClipEdit(f.context, action, f.resolver));
  assert.deepEqual(f.clipData.notes.map(note => note.pitch), [62, 60]);
  assert.equal(f.writes(), 1);
});

for (const when of ['baseline', 'latest'] as const) test(`${when} mixed selection on identical musical records rejects ambiguous source attribution`, () => {
  const f = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1, selected: false }, { pitch: 60, startTime: 0, duration: 1, selected: when === 'baseline' }]);
  const action = f.action();
  if (when === 'baseline') assert.throws(() => bindScoreClipEdit(f.context, action, f.resolver), isCode('ambiguous-selection'));
  else {
    const bound = bindScoreClipEdit(f.context, action, f.resolver);
    f.clipData.notes[1]!.selected = true;
    assert.throws(() => executeScoreClipEdit(f.context, action, bound), isCode('ambiguous-selection'));
  }
  assert.equal(f.writes(), 0);
});

test('untouched mixed-selection duplicate notes remain intact when editing a distinguishable note', () => {
  const f = scoreEditFixture('arrangement', [{ pitch: 67, startTime: -1, duration: 2 }, { pitch: 60, startTime: 0, duration: 1, selected: true }, { pitch: 60, startTime: 0, duration: 1, selected: false }]);
  const action = f.action();
  const bound = bindScoreClipEdit(f.context, action, f.resolver);
  f.clipData.notes.reverse();
  executeScoreClipEdit(f.context, action, bound);
  assert.deepEqual(f.clipData.notes.map(note => [note.pitch, note.selected]), [[60, false], [60, true], [69, undefined]]);
});

for (const invalidate of [
  (f: ReturnType<typeof scoreEditFixture>) => { f.entry.sourceRevision++; },
  (f: ReturnType<typeof scoreEditFixture>) => { f.clipData.notes[1]!.duration += 0.01; },
  (f: ReturnType<typeof scoreEditFixture>) => { f.clipData.loopStart += 0.01; },
  (f: ReturnType<typeof scoreEditFixture>) => { f.clipData.startTime += 1; f.clipData.endTime += 1; },
  (f: ReturnType<typeof scoreEditFixture>) => { f.clipData.parent = f.slot; },
  (f: ReturnType<typeof scoreEditFixture>) => { f.trackData.arrangementClips = [f.object(MidiClip.prototype, { ...f.clipData, handle: { id: 20n } })]; },
  (f: ReturnType<typeof scoreEditFixture>) => { f.application.song = f.object(Song.prototype, { ...f.songData, handle: { id: 30n } }); },
  (f: ReturnType<typeof scoreEditFixture>) => { f.entry.assertCurrent = () => { throw new Error('Host authorization revoked'); }; },
]) test(`final setter guard rejects ${invalidate.toString().split('=>')[1]}`, () => {
  const f = scoreEditFixture(), action = f.action();
  const bound = bindScoreClipEdit(f.context, action, f.resolver);
  invalidate(f);
  assert.throws(() => executeScoreClipEdit(f.context, action, bound));
  assert.equal(f.writes(), 0);
});

test('binding resolver absence, foreign IDs and revocation fail before any host write', () => {
  const f = scoreEditFixture();
  assert.throws(() => bindAgentPlanTargets(f.context, { message: '', actions: [f.action()] }), isCode('binding-unavailable'));
  assert.throws(() => bindScoreClipEdit(f.context, { ...f.action(), bindingId: 'foreign' }, f.resolver), isCode('binding-unavailable'));
  let current = true;
  const bound = bindScoreClipEdit(f.context, f.action(), id => current ? f.resolver(id) : undefined);
  current = false;
  assert.throws(() => executeScoreClipEdit(f.context, f.action(), bound), isCode('binding-unavailable'));
  assert.equal(f.writes(), 0);
});

test('repeating the same exact Clip in a score plan fails before its first setter', () => {
  const f = scoreEditFixture();
  const action = f.action();
  assert.throws(() => bindAgentPlanTargets(f.context, { message: 'Duplicate', actions: [action, action] }, {}, undefined, f.resolver), /one complete score note edit/);
  assert.equal(f.writes(), 0);
});

test('invalid batches and mismatched accepted candidate fail with zero setters', () => {
  const f = scoreEditFixture();
  for (const changes of [
    [{ type: 'update', sourceId: 'missing', pitch: 62 }],
    [{ type: 'insert', sourceId: 'source-0' }],
    [{ type: 'delete', sourceId: 'source-0' }],
    [{ type: 'update', sourceId: 'source-0', pitch: 63 }],
    [{ type: 'update', sourceId: 'source-0', pitch: 62 }, { type: 'delete', sourceId: 'source-0' }],
  ]) assert.throws(() => bindScoreClipEdit(f.context, { ...f.action(), changes } as never, f.resolver));

  assert.throws(() => deriveScoreClipEditAction('owned-binding', 4, f.entry.sources, [f.entry.sources[0]!, f.entry.sources[0]!]), isCode('invalid-changes'));
  assert.equal(f.writes(), 0);
});

test('explicit expression updates retain other attributes and reject external expression drift', () => {
  const f = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1, velocity: 80, releaseVelocity: 20, probability: 0.5, selected: true }]);
  f.entry.candidateSources = f.entry.sources.map(source => ({ ...source, velocity: 55, releaseVelocity: 30 }));
  const action = f.action();
  assert.deepEqual(action.changes, [{ type: 'update', sourceId: 'source-0', velocity: 55, releaseVelocity: 30 }]);
  const bound = bindScoreClipEdit(f.context, action, f.resolver);
  executeScoreClipEdit(f.context, action, bound);
  assert.deepEqual(f.clipData.notes, [{ pitch: 60, startTime: 0, duration: 1, velocity: 55, releaseVelocity: 30, probability: 0.5, selected: true }]);
  assert.equal(f.writes(), 1);
  const drift = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }]);
  drift.entry.candidateSources = drift.entry.sources.map(source => ({ ...source, velocity: 55 }));
  const next = drift.action(), held = bindScoreClipEdit(drift.context, next, drift.resolver);
  drift.clipData.notes[0]!.velocity = 70;
  assert.throws(() => executeScoreClipEdit(drift.context, next, held), isCode('source-conflict'));
  assert.equal(drift.writes(), 0);
});

test('cancellation and final host boundary stop a write; renames refresh labels and keep exact identity', () => {
  const f = scoreEditFixture(), action = f.action();
  const bound = bindScoreClipEdit(f.context, action, f.resolver);
  const controller = new AbortController(); controller.abort();
  assert.throws(() => executeScoreClipEdit(f.context, action, bound, controller.signal));
  assert.throws(() => executeScoreClipEdit(f.context, action, bound, undefined, () => { throw new Error('Scope revoked'); }));
  assert.equal(f.writes(), 0);
  f.trackData.name = 'Renamed'; f.clipData.name = 'Renamed Clip';
  const outcome = executeScoreClipEdit(f.context, action, bound);
  assert.equal(outcome.snapshot.trackName, 'Renamed');
  assert.equal(outcome.snapshot.clipName, 'Renamed Clip');
  assert.equal(f.writes(), 1);
});

for (const failure of ['throw-before', 'throw-after', 'wrong-notes', 'invalid-notes', 'read-failure'] as const) test(`${failure} reports an attempted write and actual available observation through executor cause`, async () => {
  const f = scoreEditFixture();
  f.setWrite(notes => {
    if (failure === 'throw-before') throw new Error('private setter failure');
    f.clipData.notes = notes;
    if (failure === 'throw-after') throw new Error('private setter failure');
    if (failure === 'wrong-notes') f.clipData.notes = notes.slice(1);
    if (failure === 'invalid-notes') f.clipData.notes[1]!.velocity = Number.NaN;
    if (failure === 'read-failure') f.objects.delete(f.clip.handle.id);
  });
  const action = f.action(), plan = { message: '', actions: [action] };
  const bindings = bindAgentPlanTargets(f.context, plan, {}, undefined, f.resolver);
  await assert.rejects(executeAgentPlanWithProgress(f.context, plan, {}, undefined, bindings), error => {
    assert.ok(error instanceof AgentPlanExecutionError);
    assert.ok(error.cause instanceof ScoreClipEditError);
    assert.equal(error.completedMutationCount, 0);
    assert.equal(error.cause.writeAttempted, true);
    assert.equal(error.cause.observed?.notes[0]?.pitch, failure === 'throw-before' || failure === 'wrong-notes' ? 60 : failure === 'throw-after' || failure === 'invalid-notes' ? 62 : undefined);
    assert.equal(error.message.includes('private setter failure'), false);
    return true;
  });
  assert.equal(f.writes(), 1);
});

test('the final synchronous host boundary is followed by fresh notes and cancellation checks', async () => {
  for (const revoke of ['notes', 'abort'] as const) {
    const f = scoreEditFixture(), plan = { message: 'Edit score', actions: [f.action()] };
    const bindings = bindAgentPlanTargets(f.context, plan, {}, undefined, f.resolver);
    const controller = new AbortController();
    let checks = 0;
    await assert.rejects(executeAgentPlanWithProgress(f.context, plan, {}, controller.signal, bindings, () => {
      if (++checks === 2) {
        if (revoke === 'notes') f.clipData.notes[0]!.duration++;
        else controller.abort();
      }
    }));
    assert.equal(checks, 2);
    assert.equal(f.writes(), 0);
  }
});

test('nonfinite latest expression state fails before the setter instead of colliding with an absent value', () => {
  const f = scoreEditFixture(), action = f.action();
  const bound = bindScoreClipEdit(f.context, action, f.resolver);
  f.clipData.notes[1]!.probability = Number.NaN;
  assert.throws(() => executeScoreClipEdit(f.context, action, bound), isCode('source-conflict'));
  assert.equal(f.writes(), 0);
});

test('exchanging pitches of distinguishable sources performs the source edits even when the musical multiset stays equal', () => {
  const f = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1, selected: true }, { pitch: 62, startTime: 0, duration: 1, selected: false }]);
  f.entry.candidateSources = f.entry.sources.map(source => ({ ...source, pitch: source.pitch === 60 ? 62 : 60 }));
  const action = f.action();
  const result = executeScoreClipEdit(f.context, action, bindScoreClipEdit(f.context, action, f.resolver));
  assert.equal(f.writes(), 1);
  assert.equal(result.mutated, true);
  assert.deepEqual(f.clipData.notes.map(note => [note.pitch, note.selected]), [[62, true], [60, false]]);
});

test('readback compares the accepted result even when a setter mutates its input array', () => {
  const f = scoreEditFixture(), action = f.action();
  f.setWrite(notes => { notes[0]!.pitch++; f.clipData.notes = notes; });
  assert.throws(() => executeScoreClipEdit(f.context, action, bindScoreClipEdit(f.context, action, f.resolver)), error =>
    error instanceof ScoreClipEditError && error.code === 'readback-mismatch' && error.writeAttempted && error.observed?.notes[0]?.pitch === 63);
  assert.equal(f.writes(), 1);
});

test('readback permits getter reorder and selected-only changes while verifying the complete musical multiset', () => {
  const f = scoreEditFixture(), action = f.action();
  f.setWrite(notes => { f.clipData.notes = notes.map(note => ({ ...note, selected: false })).reverse(); });
  const result = executeScoreClipEdit(f.context, action, bindScoreClipEdit(f.context, action, f.resolver));
  assert.equal(result.mutated, true);
  assert.equal(result.snapshot.notes[2]!.pitch, 62);
  assert.equal(f.writes(), 1);
});

test('a release update preserves its approved SDK field presence through the mutation guard',()=>{
  const f=scoreEditFixture('session',[{pitch:60,startTime:0,duration:1,releaseVelocity:45}]);
  const note={id:'source-0',pitch:60,startTime:0,duration:1};
  f.entry.candidateSources=[{...note,releaseVelocity:64}];
  const explicit=f.action(), bound=bindScoreClipEdit(f.context,explicit,f.resolver);
  f.entry.candidateSources=[note];
  assert.throws(()=>executeScoreClipEdit(f.context,explicit,bound),isCode('source-conflict'));
  assert.equal(f.writes(),0);
  f.entry.candidateSources=[{...note,releaseVelocity:64}];
  executeScoreClipEdit(f.context,explicit,bound);
  assert.deepEqual(f.clipData.notes,[{pitch:60,startTime:0,duration:1,releaseVelocity:64}]);
});

test('an omitted expression and its explicit default produce no setter; undoing a nondefault value writes its default', () => {
  const f = scoreEditFixture('session', [{ pitch: 60, startTime: 0, duration: 1, velocity: 100, releaseVelocity: 64,
    muted: false, probability: 1, velocityDeviation: 0 }]);
  f.entry.candidateSources = [{ id: 'source-0', pitch: 60, startTime: 0, duration: 1 }];
  const noChange = f.action();
  assert.equal(executeScoreClipEdit(f.context, noChange, bindScoreClipEdit(f.context, noChange, f.resolver)).mutated, false);
  assert.equal(f.writes(), 0);

  const changed = scoreEditFixture('session', [{ pitch: 60, startTime: 0, duration: 1, probability: 0.5 }]);
  changed.entry.candidateSources = f.entry.candidateSources;
  const undo = changed.action();
  executeScoreClipEdit(changed.context, undo, bindScoreClipEdit(changed.context, undo, changed.resolver));
  assert.equal(changed.clipData.notes[0]!.probability, 1);
  assert.equal(changed.writes(), 1);
});

for (const field of ['pitch', 'startTime', 'duration', 'velocity', 'muted', 'probability', 'velocityDeviation', 'releaseVelocity'] as const) {
  test(`readback rejects different ${field} after an insert`, () => {
    const f = scoreEditFixture('session', []);
    f.entry.candidateSources = [{ id: 'new', pitch: 60, startTime: 1, duration: 0.5, velocity: 80,
      muted: true, probability: 0.5, velocityDeviation: -3.5, releaseVelocity: 32 }];
    f.setWrite(notes => {
      const note = { ...notes[0]! };
      if (field === 'pitch' || field === 'startTime' || field === 'duration') note[field] += 1;
      else delete note[field];
      f.clipData.notes = [note];
    });
    const action = f.action();
    assert.throws(() => executeScoreClipEdit(f.context, action, bindScoreClipEdit(f.context, action, f.resolver)),
      error => error instanceof ScoreClipEditError && error.code === 'readback-mismatch' && error.writeAttempted);
    assert.equal(f.writes(), 1);
  });
}

function isCode(code: ScoreClipEditError['code']) {
  return (error: unknown) => error instanceof ScoreClipEditError && error.code === code && !error.writeAttempted;
}
