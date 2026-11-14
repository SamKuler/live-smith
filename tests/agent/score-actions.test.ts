import assert from 'node:assert/strict';
import test from 'node:test';
import { Validator } from '@cfworker/json-schema';
import { parseAgentAction, agentActionJsonSchemas, agentActionPromptExamples, isModelAgentAction } from '../../src/agent/action-schema.js';
import { validateAgentPlan, requiresExplicitConfirmation, summarizeActionPlan } from '../../src/agent/actions.js';
import { liveSmithTools } from '../../src/agent/tool-definitions.js';

const action = { type: 'edit_midi_clip_notes', bindingId: 'owned-binding', expectedSourceRevision: 4,
  changes: [{ type: 'update', sourceId: 'source-0', pitch: 62, startTime: -1.25, duration: 2.125 }] };

test('canonical score action parser accepts exact negative-time source edits and protects update/delete', () => {
  assert.deepEqual(parseAgentAction(action), action);
  for (const changes of [action.changes, [{ type: 'delete', sourceId: 'source-0' }]]) {
    assert.equal(requiresExplicitConfirmation(validateAgentPlan({ message: 'Edit Clip', actions: [{ ...action, changes }] })), true);
  }
  const insertion = validateAgentPlan({ message: 'Edit Clip', actions: [{ ...action, changes: [{ type: 'insert', sourceId: 'fresh' }] }] });
  assert.equal(requiresExplicitConfirmation(insertion), false);
  assert.equal(summarizeActionPlan(insertion).includes('owned-binding'), false);
});

test('score action parser preserves expression-only updates with fractional, zero and false values', () => {
  const expressionAction = { ...action, changes: [
    { type: 'update', sourceId: 'source-0', velocity: 127, muted: false, probability: 0, velocityDeviation: -12.25, releaseVelocity: 0 },
    { type: 'update', sourceId: 'source-1', velocity: 75.5, probability: 0.375, velocityDeviation: 0, releaseVelocity: 31.25 },
  ] };
  assert.deepEqual(parseAgentAction(expressionAction), expressionAction);
  assert.equal(requiresExplicitConfirmation(validateAgentPlan({ message: 'Edit expression', actions: [expressionAction] })), true);
});

test('ordinary apply tool validation rejects host score actions while retaining neighboring MIDI actions', () => {
  const tool = liveSmithTools().find(tool => tool.function.name === 'apply_live_actions')!;
  const validator = new Validator(tool.function.parameters as never);
  assert.equal(validator.validate({ message: 'Edit Clip', actions: [action] }).valid, false);
  assert.equal(validator.validate({ message: 'Edit Clip', actions: [{ type: 'transpose_midi_notes', trackName: 'Lead', startBeat: 0, semitones: 2 }] }).valid, true);
  assert.equal(isModelAgentAction(parseAgentAction(action)), false);
  assert.equal(new Validator({ oneOf: agentActionJsonSchemas() } as never).validate(action).valid, false);
  assert.equal(agentActionPromptExamples().some(example => example.includes(action.type)), false);
});

for (const invalid of [
  { ...action, approved: true }, { ...action, skipApproval: true }, { ...action, actor: 'user' },
  { ...action, expectedSourceRevision: -1 }, { ...action, expectedSourceRevision: 1.5 },
  { ...action, changes: [{ type: 'insert', sourceId: 'new', pitch: 60 }] },
  { ...action, changes: [{ type: 'update', sourceId: 'source-0', selected: false }] },
  { ...action, changes: [{ type: 'update', sourceId: 'source-0', velocity: 128 }] },
  { ...action, changes: [{ type: 'update', sourceId: 'source-0' }] },
  { ...action, changes: [{ type: 'update', sourceId: 'source-0', duration: 0 }] },
  { ...action, changes: [{ type: 'update', sourceId: 'source-0', pitch: 128 }] },
  { ...action, changes: [{ type: 'update', sourceId: 'source-0', startTime: Infinity }] },
  { ...action, changes: [{ type: 'delete', sourceId: 'source-0' }, { type: 'insert', sourceId: 'source-0' }] },
]) test(`strict score action rejects ${JSON.stringify(invalid)}`, () => {
  assert.throws(() => parseAgentAction(invalid));
});
