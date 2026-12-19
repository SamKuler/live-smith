import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MidiClip, MidiTrack, TakeLane, type Handle, type NoteDescription } from "@ableton-extensions/sdk";
import { assertEditScopesAllow, type EditScope } from "../../src/agent/edit-scopes.js";
import { createAgentRecoveryState, digestActionIdentity, executeAgentTool, type AgentLoopTraceEvent } from "../../src/agent/tool-execution.js";
import { activeRecoveryLedgerFromEvents } from "../../src/app/context/session-context.js";
import { decidePlanApproval } from "../../src/app/tools/tool-approvals.js";
import { createLiveMutationExecution } from "../../src/app/tools/live-tool-execution.js";
import { requiredEditScopesForPlan } from "../../src/live/action-permissions.js";
import { appendSessionEvent, loadSessionRecoveryEvents } from "../../src/storage/events.js";
import { createSession } from "../../src/storage/sessions.js";
import { validateAgentPlan, type AgentAction, type AgentPlan } from "../../src/agent/actions.js";
import { preflightAgentPlan } from "../../src/app/agent-request.js";
import { bindAgentPlanTargets, liveActionIdentityKeys } from "../../src/live/action-bindings.js";
import { AgentPlanExecutionError, executeAgentPlanWithProgress, type MidiCreationHooks } from "../../src/live/executor.js";
import { captureLiveActionPreflightObservation } from "../../src/live/preflight.js";
import { midiPreviewFixture } from "./support/action-preview.test-harness.js";

type CreateAction = Extract<AgentAction, { type: "create_midi_clip" }>;
const notes = [{ pitch: 60, velocity: 90, startTime: 0, duration: 1 }];
const externalNotes = [{ pitch: 45, velocity: 60, startTime: 1, duration: 2 }];
const action: CreateAction = { type: "create_midi_clip", trackName: "Bass", startBeat: 32, durationBeats: 8, name: "Phrase", notes, requireEmpty: true };

function arrangementHost(inLane = false) {
  const { context, track } = midiPreviewFixture();
  track.arrangementClips.length = 0;
  const writes: string[] = [];
  let nextId = 30n;
  const bounds = new WeakMap<MidiClip<"1.0.0">, { start: number; end: number }>();
  function lane(name: string): TakeLane<"1.0.0"> {
    return Object.defineProperties(Object.create(TakeLane.prototype), {
      name: { value: name }, handle: { value: { id: nextId++ } }, parent: { value: track }, clips: { value: [] },
    });
  }
  const first = lane("Take"), second = lane("Other");
  track.takeLanes.push(first, second);
  const container = inLane ? first : track;
  const clips = inLane ? first.clips : track.arrangementClips;
  const proposed = { ...action, ...(inLane ? { laneIndex: 0, laneName: "Take" } : {}) };
  const plan = { message: "Create MIDI clip", actions: [proposed] };
  function clip(parent: TakeLane<"1.0.0"> | MidiTrack<"1.0.0">, start: number, duration: number, name = "Untitled", initialNotes: NoteDescription[] = []) {
    const id = nextId++;
    let storedName = name, storedNotes = initialNotes;
    const value: MidiClip<"1.0.0"> = Object.defineProperties(Object.create(MidiClip.prototype), {
      parent: { value: parent, writable: true }, handle: { value: { id } },
      dataModel: { value: {
        getObjectCanonicalParent: () => parent.handle,
        getObjectIsOfClass: (handle: Handle, name: string) =>
          handle.id === parent.handle.id && name === (parent instanceof TakeLane ? TakeLane.className : MidiTrack.className),
        clipGetStartTime: () => bounds.get(value)!.start, clipGetEndTime: () => bounds.get(value)!.end,
        clipGetColor: () => 0n, clipGetMuted: () => false,
      } },
      startMarker: { value: 0 },
      endMarker: { value: duration }, looping: { value: false }, loopStart: { value: 0 }, loopEnd: { value: duration, writable: true },
      name: { configurable: true, get: () => storedName, set: (next: string) => { writes.push("name"); storedName = next; } },
      notes: { configurable: true, get: () => storedNotes, set: (next: NoteDescription[]) => { writes.push("notes"); storedNotes = next; } },
    });
    bounds.set(value, { start, end: start + duration });
    (parent instanceof TakeLane ? parent.clips : parent.arrangementClips).push(value);
    return value;
  }
  const create = (start: number, duration: number) => { writes.push("create"); return clip(container, start, duration); };
  Object.defineProperty(container, "createMidiClip", { configurable: true, value: async (start: number, duration: number) => create(start, duration) });
  function run(hooks?: MidiCreationHooks, check?: () => void, signal?: AbortSignal) {
    return executeAgentPlanWithProgress(context, plan, {}, signal, undefined, check, undefined, undefined, hooks);
  }
  function scopeCheck() {
    const required = requiredEditScopesForPlan(context, plan, bindAgentPlanTargets(context, plan));
    let scopes: EditScope[] = ["midi"];
    return { assert: () => assertEditScopesAllow(required, scopes), revoke: () => { scopes = []; } };
  }
  const guard = () => preflightAgentPlan(context, { target: {} } as never, plan, new AbortController().signal, async () => "Observed track");
  return { context, track, first, second, container, clips, plan, clip, create, writes, run, guard, scopeCheck, bounds };
}

function partial(steps: number, pattern: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof AgentPlanExecutionError);
    assert.match(error.message, pattern);
    assert.equal(error.completedMutationCount, steps);
    assert.equal(error.completedActionCount, 0);
    return true;
  };
}

for (const inLane of [false, true]) {
  const label = inLane ? "Take Lane" : "main Arrangement";
  test(label + " rejects exact reuse in an empty range and retains normal updates", async () => {
    const h = arrangementHost(inLane);
    const old = h.clip(h.container, 32, 8, "Phrase", externalNotes);
    const parsed = validateAgentPlan(h.plan);
    assert.throws(() => bindAgentPlanTargets(h.context, parsed), /not empty.*32.*40/i);
    await assert.rejects(captureLiveActionPreflightObservation(h.context, parsed.actions[0]!, {}), /not empty.*32.*40/i);
    await assert.rejects(executeAgentPlanWithProgress(h.context, parsed, {}), /not empty/i);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(old.notes, externalNotes);
    const { requireEmpty: _empty, ...legacy } = h.plan.actions[0]!;
    for (const precondition of [{}, { requireEmpty: false }]) {
      const normal = validateAgentPlan({ ...h.plan, actions: [{ ...legacy, ...precondition }] });
      await executeAgentPlanWithProgress(h.context, normal, {});
      assert.deepEqual(old.notes, notes);
      old.notes = externalNotes;
    }
    assert.deepEqual(h.writes, ["notes", "notes", "notes", "notes"]);
  });

  test(label + " admits touching boundaries and ignores occupied sibling lanes", async () => {
    const h = arrangementHost(inLane);
    h.clip(h.container, 24, 8);
    h.clip(h.container, 40, 1);
    const other = h.clip(inLane ? h.track : h.first, 32, 8, "Phrase", externalNotes);
    h.clip(h.second, 32, 8);
    const guard = await h.guard();
    const preview = guard.previews?.[0];
    assert.equal(preview?.kind, "midi-notes");
    assert.deepEqual(preview.before.notes, []);
    assert.deepEqual(preview.after.notes, notes);
    const bindings = await guard();
    assert.deepEqual(requiredEditScopesForPlan(h.context, h.plan, bindings), ["midi"]);
    await h.run({
      before: async () => { await Promise.resolve(); h.writes.push("reserved"); },
      started: () => h.writes.push("started"),
      created: async (_index, object) => { assert.equal(object, h.clips.at(-1)); h.writes.push("returned"); },
    });
    assert.deepEqual(h.writes, ["reserved", "started", "create", "returned", "name", "notes"]);
    const created = h.clips.at(-1) as MidiClip<"1.0.0">;
    assert.equal(created.parent, h.container);
    assert.equal(created.name, "Phrase");
    assert.deepEqual(created.notes, notes);
    assert.deepEqual(other.notes, externalNotes);
  });

  for (const [boundary, start, end, requestedStart] of [
    ["adjacent", 7 / 960, 23 / 960, 23 / 960],
    ["one ULP occupied", 1 / 3, 5 / 6, 0.8333333333333333],
  ] as const) {
    test(label + " respects the SDK absolute endpoint when " + boundary, async () => {
      const h = arrangementHost(inLane);
      const plan = validateAgentPlan({ ...h.plan, actions: [{ ...h.plan.actions[0]!, startBeat: requestedStart, durationBeats: 1 }] });
      const bindings = bindAgentPlanTargets(h.context, plan);
      const old = h.clip(h.container, start, end - start, "Old", externalNotes);
      h.bounds.set(old, { start, end });
      assert.notEqual(old.startTime + old.duration, old.endTime);
      if (boundary === "adjacent") {
        await preflightAgentPlan(h.context, { target: {} } as never, plan, new AbortController().signal, async () => "Observed");
        await executeAgentPlanWithProgress(h.context, plan, {});
        assert.deepEqual(h.writes, ["create", "name", "notes"]);
      } else {
        assert.throws(() => bindAgentPlanTargets(h.context, plan), /not empty/i);
        await assert.rejects(captureLiveActionPreflightObservation(h.context, plan.actions[0]!, {}), error => {
          assert.ok(error instanceof Error);
          assert.ok(error.message.includes(old.name));
          assert.ok(error.message.includes(String(old.startTime)));
          assert.ok(error.message.includes(String(old.endTime)));
          return true;
        });
        await assert.rejects(executeAgentPlanWithProgress(h.context, plan, {}, undefined, bindings), partial(0, /not empty/i));
        assert.deepEqual(h.writes, []);
      }
      assert.deepEqual(old.notes, externalNotes);
    });
  }

  test(label + " configures and reads back a fractional Clip at beat 32", async () => {
    const h = arrangementHost(inLane);
    const durationBeats = 1 / 3;
    const phrase = [{ ...notes[0]!, duration: durationBeats }];
    const plan = validateAgentPlan({ ...h.plan, actions: [{ ...h.plan.actions[0]!, durationBeats, notes: phrase }] });
    const result = await executeAgentPlanWithProgress(h.context, plan, {});
    const clip = h.clips[0] as MidiClip<"1.0.0">;
    assert.notEqual(clip.duration, durationBeats);
    assert.equal(clip.endTime, 32 + durationBeats);
    assert.equal(clip.name, "Phrase");
    assert.deepEqual(clip.notes, phrase);
    assert.deepEqual(h.writes, ["create", "name", "notes"]);
    assert.equal(result.mutationCount, 1);
  });

  test(label + " binds the complete plan before a tiny overlap can leave a partial creation", async () => {
    const h = arrangementHost(inLane);
    const first = h.plan.actions[0]!;
    const second = { ...first, startBeat: 39.99999999, requireEmpty: false };
    const plan = validateAgentPlan({ ...h.plan, actions: [first, second] });
    assert.throws(() => bindAgentPlanTargets(h.context, plan), /overlapping/i);
    assert.deepEqual(h.writes, []);
    assert.doesNotThrow(() => bindAgentPlanTargets(h.context, { ...plan, actions: [{ ...first, requireEmpty: false }, second] }));
  });

  test(label + " rejects clips that cross either edge during confirmation", async () => {
    for (const [start, length] of [[31, 2], [39.99999999, 1]] as const) {
      const h = arrangementHost(inLane);
      const guard = await h.guard();
      const occupant = h.clip(h.container, start, length, "External", externalNotes);
      await assert.rejects(guard, /not empty/i);
      assert.deepEqual(occupant.notes, externalNotes);
      assert.deepEqual(h.writes, []);
    }
  });
}

test("an asynchronous reservation cannot authorize a moved lane, occupied range, removed track, cancellation, or revoked scope", async () => {
  for (const change of ["occupied", "lane", "track", "cancel", "scope"] as const) {
    const h = arrangementHost(true);
    const controller = new AbortController();
    const scope = h.scopeCheck();
    await assert.rejects(h.run({
      before: async () => {
        await Promise.resolve();
        if (change === "occupied") h.clip(h.container, 33, 1, "External", externalNotes);
        if (change === "lane") h.track.takeLanes.reverse();
        if (change === "track") h.context.application.song.tracks.length = 0;
        if (change === "cancel") controller.abort();
        if (change === "scope") scope.revoke();
      },
      started: () => h.writes.push("started"), created: async () => { h.writes.push("returned"); },
    }, scope.assert, controller.signal), partial(0, /not empty|lane|track|aborted|edit scope/i));
    assert.deepEqual(h.writes, [], change);
  }
});

test("returned evidence survives external edits, overlap, movement, cancellation, and loss of scope before either setter", async () => {
  for (const phase of ["returned", "renamed"] as const) {
    for (const drift of ["overlap", "moved", "replaced", "marker", "name", "notes", "scope", "cancel"] as const) {
      const h = arrangementHost(true);
      const controller = new AbortController();
      const scope = h.scopeCheck();
      const change = (created: MidiClip<"1.0.0">) => {
        if (drift === "overlap") h.clip(h.container, 39, 2, "External", externalNotes);
        if (drift === "replaced") { h.clips.length = 0; h.clip(h.container, 32, 8, "Phrase", externalNotes); }
        if (drift === "moved") h.bounds.set(created, { start: 33, end: 41 });
        if (drift === "marker") Reflect.set(created, "loopEnd", 7);
        if (drift === "name") Object.defineProperty(created, "name", { value: "User name", writable: true });
        if (drift === "notes") Object.defineProperty(created, "notes", { value: externalNotes, writable: true });
        if (drift === "scope") scope.revoke();
        if (drift === "cancel") controller.abort();
      };
      await assert.rejects(h.run({
        before: async () => {},
        created: async (_index, object) => {
          assert.ok(object instanceof MidiClip);
          h.writes.push("returned");
          await Promise.resolve();
          if (phase === "returned") change(object);
          else {
            const name = Object.getOwnPropertyDescriptor(object, "name")!;
            Object.defineProperty(object, "name", { ...name, set(next) { name.set!.call(object, next); change(object); } });
          }
        },
      }, scope.assert, controller.signal), partial(phase === "returned" ? 1 : 2, /changed|empty|timing|location|available|edit scope|aborted/i));
      assert.deepEqual(h.writes, phase === "returned" ? ["create", "returned"] : ["create", "returned", "name"], phase + " " + drift);
      if (drift === "overlap" || drift === "replaced" || drift === "notes") assert.deepEqual((h.clips.at(-1) as MidiClip<"1.0.0">).notes, externalNotes);
    }
  }
});

test("an overlapping Clip arriving during SDK creation stops ordinary agent execution before any setter", async () => {
  const h = arrangementHost();
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  Object.defineProperty(h.container, "createMidiClip", { value: async (start: number, duration: number) => {
    const clip = h.create(start, duration);
    started.resolve();
    await release.promise;
    return clip;
  } });
  const work = h.run();
  await started.promise;
  const other = h.clip(h.container, 36, 4, "Phrase", externalNotes);
  release.resolve();
  await assert.rejects(work, partial(1, /not empty/i));
  assert.deepEqual(h.writes, ["create"]);
  assert.deepEqual(other.notes, externalNotes);
  assert.equal(h.clips[0]?.name, "Untitled");
});

test("readback accepts explicit SDK expression defaults and the full validated MIDI beat precision", async () => {
  const h = arrangementHost();
  const requested = [{ ...notes[0]!, startTime: 1e-150 }];
  const parsed = validateAgentPlan({ ...h.plan, actions: [{ ...h.plan.actions[0]!, notes: requested }] });
  Object.defineProperty(h.container, "createMidiClip", { value: async (start: number, duration: number) => {
    const clip = h.create(start, duration);
    const original = Object.getOwnPropertyDescriptor(clip, "notes")!;
    Object.defineProperty(clip, "notes", {
      ...original,
      set(values: NoteDescription[]) {
        original.set!.call(clip, values.map(note => ({ muted: false, probability: 1, velocityDeviation: 0, releaseVelocity: 64, ...note })));
      },
    });
    return clip;
  } });
  const outcome = await executeAgentPlanWithProgress(h.context, parsed, {});
  assert.equal(outcome.mutationCount, 1);
  const clip = h.clips[0] as MidiClip<"1.0.0">;
  assert.equal(clip.notes[0]?.startTime, 1e-150);
  assert.equal(clip.notes[0]?.releaseVelocity, 64);
});

test("a lost SDK response keeps the start witness and never adopts the visible Clip", async () => {
  const h = arrangementHost();
  Object.defineProperty(h.container, "createMidiClip", { value: async (start: number, duration: number) => {
    h.create(start, duration);
    throw new Error("SDK response lost");
  } });
  await assert.rejects(h.run({
    before: async () => {},
    started: () => h.writes.push("started"),
    created: async () => { h.writes.push("returned"); },
  }), partial(0, /response lost/i));
  assert.deepEqual(h.writes, ["started", "create"]);
  assert.equal(h.clips[0]?.name, "Untitled");
  await assert.rejects(h.run(), /not empty/i);
  assert.deepEqual(h.writes, ["started", "create"]);
});

test("a returned Clip with a changed parent or an unacknowledged setter is never reported complete", async () => {
  for (const change of ["parent", "ignored-name", "ignored-notes", "failed-evidence"] as const) {
    const h = arrangementHost();
    await assert.rejects(h.run({
      before: async () => {},
      created: async (_index, object) => {
        assert.ok(object instanceof MidiClip);
        h.writes.push("returned");
        if (change === "parent") Reflect.set(object, "parent", h.second);
        if (change === "failed-evidence") throw new Error("Evidence write failed");
        if (change === "ignored-name" || change === "ignored-notes") {
          const field = change === "ignored-name" ? "name" : "notes";
          const original = Object.getOwnPropertyDescriptor(object, field)!;
          Object.defineProperty(object, field, { ...original, set() { h.writes.push("ignored-" + field); } });
        }
      },
    }), partial(change === "ignored-notes" ? 3 : change === "ignored-name" ? 2 : 1, /changed|Evidence write failed/i));
    const expected = ["create", "returned"];
    if (change === "ignored-name") expected.push("ignored-name");
    if (change === "ignored-notes") expected.push("name", "ignored-notes");
    assert.deepEqual(h.writes, expected);
  }
});

test("the agent retains an unconfirmed Apply through replay and reopening when the SDK call has no returned identity", async t => {
  const directory = await mkdtemp(join(tmpdir(), "arrangement-creation-"));
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });
  for (const response of ["lost", "missing"] as const) {
    const h = arrangementHost();
    Object.defineProperty(h.container, "createMidiClip", { value: async () => {
      h.writes.push("called");
      if (response === "lost") throw new Error("SDK response lost");
    } });
    const signal = new AbortController().signal;
    const session = await createSession(directory, { title: "Create Clip", projectKey: "test-set",
      scope: { kind: "track", identity: "10", label: "Bass" } });
    const history = () => loadSessionRecoveryEvents(directory, session.id);
    const execution = createLiveMutationExecution({ context: h.context, interaction: { target: {} } as never,
      storageDirectory: directory, sessionId: session.id, signal, assertLiveSetCurrent() {},
      readEditScopes: async () => ["midi"], currentEditScopes: () => ["midi"], requestAudioSources: new Map(), onProgress() {} });
    const options = {
      ...execution, preflightActions: h.guard, confirmActions: async () => true, confirmRecoveryResolution: async () => true,
      observe: async () => "No visible Clip", async onEvent(event: AgentLoopTraceEvent) {
        await appendSessionEvent(directory, session.id, event);
      },
    };
    const call = { id: "write", name: "apply_live_actions", arguments: JSON.stringify(h.plan) };
    const current = createAgentRecoveryState();
    assert.equal((await executeAgentTool(options, call, current)).failed, true);
    await executeAgentTool(options, call, current);
    assert.deepEqual(h.writes, ["called"], "A still-empty range cannot authorize a retry");
    const events = await history();
    const restored = createAgentRecoveryState(activeRecoveryLedgerFromEvents(events));
    await executeAgentTool(options, call, restored);
    assert.deepEqual(h.writes, ["called"], "A new request must reconcile the open Apply");
    assert.equal(events.filter(event => event.kind === "apply_requested").length, 1);
    assert.equal(events.filter(event => event.kind === "apply_result" && event.applyOperation).length, 0);
    await executeAgentTool(options, { id: "observe", name: "inspect_live_set", arguments: "{}" }, restored);
    await executeAgentTool(options, { id: "reconcile", name: "resolve_live_recovery", arguments: "{}" }, restored);
    assert.equal(activeRecoveryLedgerFromEvents(await history()), undefined);
    assert.deepEqual(h.writes, ["called"]);
  }
});

for (const firstExplicit of [false, true]) {
  for (const resolvedTarget of [false, true]) {
    test(`partial recovery blocks equivalent MIDI writes (${firstExplicit ? "false to omitted" : "omitted to false"}, ${resolvedTarget ? "track alias" : "same locator"})`, async t => {
      const directory = await mkdtemp(join(tmpdir(), "arrangement-replay-"));
      t.after(() => rm(directory, { recursive: true, force: true }));
      const session = await createSession(directory, { title: "Write Clip", projectKey: "test-set", approvalMode: "everything",
        scope: { kind: "track", identity: "10", label: "Bass" } });
      const host = midiPreviewFixture(externalNotes);
      const { context, track, clip } = host;
      Object.defineProperty(context.application.song, "tempo", { get: () => 120, set() { throw new Error("Tempo write failed"); } });
      const signal = new AbortController().signal;
      const interaction = { target: { track } } as never;
      const scopes: EditScope[] = ["midi", "structure"];
      const execution = createLiveMutationExecution({ context, interaction, storageDirectory: directory, sessionId: session.id,
        signal, assertLiveSetCurrent() {}, readEditScopes: async () => scopes, currentEditScopes: () => scopes,
        requestAudioSources: new Map(), onProgress() {} });
      let confirmations = 0, preflights = 0;
      const options = { ...execution, observe: async () => "Observed track",
        preflightActions: async (plan: AgentPlan) => {
          preflights++;
          return preflightAgentPlan(context, interaction, plan, signal, async () => "Observed");
        },
        confirmActions: async (plan: AgentPlan) => {
          confirmations++;
          return decidePlanApproval(directory, session.id, plan, async () => assert.fail("Expected Accept Everything"));
        },
        async onEvent(event: AgentLoopTraceEvent) { await appendSessionEvent(directory, session.id, event); },
      };
      const { requireEmpty: _guard, trackName: _name, ...create } = action;
      const first = { ...create, trackName: "Bass", ...(firstExplicit ? { requireEmpty: false } : {}) };
      const repeat = { ...create, ...(resolvedTarget ? { trackRef: "bass" } : { trackName: "Bass" }),
        ...(firstExplicit ? {} : { requireEmpty: false }) };
      const call = (plan: AgentPlan) => ({ id: "apply", name: "apply_live_actions", arguments: JSON.stringify(plan) });
      const current = createAgentRecoveryState();
      await executeAgentTool(options, call({ message: "Write notes and tempo", actions: [first, { type: "set_tempo", tempo: 130 }] }), current);
      assert.deepEqual(clip.notes, notes);
      const events = await loadSessionRecoveryEvents(directory, session.id);
      assert.equal(events.at(-1)?.applyOperation?.status, "partial");
      clip.notes = [{ ...notes[0]!, pitch: 72 }];
      const reopened = createAgentRecoveryState(activeRecoveryLedgerFromEvents(events));
      const historical = validateAgentPlan({ message: "Write", actions: [{ ...create, trackName: "Bass" }] }).actions[0]!;
      const exclusive = { ...historical, requireEmpty: true };
      const stored = reopened.completedActionDigests;
      for (const key of [JSON.stringify(historical), ...liveActionIdentityKeys(historical, track)]) {
        assert.ok(stored.has(digestActionIdentity(key)), "Historical omitted-policy identity remains readable");
      }
      for (const key of [JSON.stringify(exclusive), ...liveActionIdentityKeys(exclusive, track)]) {
        assert.ok(!stored.has(digestActionIdentity(key)), "An empty-range creation is a distinct operation");
      }
      for (const recovery of [current, reopened]) {
        const result = await executeAgentTool(options, call({ message: "Repeat", ...(resolvedTarget ? { targets: { bass: { trackName: "Bass" } } } : {}), actions: [repeat] }), recovery);
        assert.ok(result.failed);
        assert.equal(confirmations, 1);
        assert.equal(clip.notes[0]?.pitch, 72);
      }
      assert.equal(preflights, resolvedTarget ? 3 : 1);
      assert.equal(host.writes, 2);
    });
  }
}
