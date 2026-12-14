import assert from "node:assert/strict";
import test from "node:test";
import { activeRecoveryLedgerFromEvents } from "../../src/app/context/session-context.js";
import { createAgentRecoveryState, executeAgentTool } from "../../src/agent/tool-execution.js";

test("unconfirmed Live writes require fresh observation and explicit reconciliation before replay", async () => {
  const plan = { message: "Create track", actions: [{ type: "create_midi_track" as const, name: "Bass" }] };
  const initial = activeRecoveryLedgerFromEvents([{ id: "proposal", createdAt: "2026-10-16T00:00:00Z", kind: "apply_requested", content: "Create track",
    applyOperation: { id: "interrupted-apply", status: "proposed", plan } }]);
  const recovery = createAgentRecoveryState(initial);
  let writes = 0, approvals = 0;
  const options = { observe: async () => "Current Set includes Bass", preflightActions: async () => async () => undefined,
    confirmActions: async () => true, confirmRecoveryResolution: async () => { approvals++; return true; },
    executeActions: async () => { writes++; return { results: ["Created Bass"], mutationCount: 1 }; } };
  const call = { id: "repeat", name: "apply_live_actions", arguments: JSON.stringify(plan) };
  assert.equal((await executeAgentTool(options, call, recovery)).failed, true);
  assert.equal(writes, 0);
  assert.equal((await executeAgentTool(options, { id: "resolve-too-early", name: "resolve_live_recovery", arguments: "{}" }, recovery)).failed, true);
  assert.equal(approvals, 0);
  await executeAgentTool(options, { id: "inspect", name: "inspect_live_set", arguments: "{}" }, recovery);
  assert.equal((await executeAgentTool(options, call, recovery)).failed, true);
  await executeAgentTool(options, { id: "resolve", name: "resolve_live_recovery", arguments: "{}" }, recovery);
  assert.equal(approvals, 1);
  assert.equal((await executeAgentTool(options, call, recovery)).failed, false);
  assert.equal(writes, 1);
});

test("a narrow read cannot release a failed Live refresh for the same device or Clip", async () => {
  const device = { trackName: "Lead", deviceName: "Synth" };
  const clip = { trackName: "Lead", clipName: "Verse" };
  const scenarios = [
    { required: { type: "inspect_device", ...device }, subset: { ...device, parameterNames: ["Unrelated"] } },
    { required: { type: "inspect_device", ...device }, subset: {
      ...device, trackName: "Bass", additionalDevices: [{ ...device, parameterRanges: [{ offset: 400, limit: 1 }] }],
    } },
    { required: { type: "inspect_device_tree", ...device }, subset: { ...device, parameterOffset: 100 } },
    { required: { type: "inspect_midi_clip", ...clip }, subset: { ...clip, noteFilter: { minPitch: 120 } } },
    { required: { type: "inspect_midi_clip", ...clip }, subset: { ...clip, noteOffset: 80 } },
  ] as const;
  for (const { required, subset } of scenarios) {
    const recovery = createAgentRecoveryState();
    recovery.requiredObservation = required;
    let writes = 0;
    const options = { observe: async () => "Read complete", preflightActions: async () => async () => undefined,
      confirmActions: async () => true, executeActions: async () => { writes++; return { results: ["Updated"], mutationCount: 1 }; } };
    const call = (name: string, args: object) => executeAgentTool(options, { name, id: name, arguments: JSON.stringify(args) }, recovery);
    const apply = () => call("apply_live_actions", { message: "Set tempo", actions: [{ type: "set_tempo", tempo: 126 }] });
    assert.equal((await call(required.type, subset)).failed, false);
    await apply();
    assert.equal(writes, 0);
    const { type, ...target } = required;
    assert.equal((await call(type, target)).failed, false);
    assert.equal((await apply()).failed, false);
    assert.equal(writes, 1);
  }
});
