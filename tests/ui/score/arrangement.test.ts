import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { parseMidiPerformance } from '../../../src/score/midi-performance.js';
import { importMidiScore } from '../../../src/score/midi.js';
import type { ScoreDocument, ScoreOwnerEdit } from '../../../src/score/types.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { endTrack, event, midiBytes } from '../../attachments/support/midi-test-helpers.js';
import { readInlineHelp } from '../support/inline-help.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

async function arrangement(t: test.TestContext, keys?: ScoreDocument) {
  const source = (id: string) => ({ id, document: createScoreDocument({
    title: id, parts: [{ id: 'P', name: id, presetId: 'treble-staff' }], measures: 2, meter: { beats: 4, beatType: 4 },
  }) });
  const sources = [source('Lead'), keys ? { id: 'Keys', document: keys } : source('Keys'), source('Extra')];
  const editor = await createScoreOwnerEditor({
    format: 'score-project', version: 3, revision: 0, title: 'Duo', sources, layouts: [{ id: 'desk', name: 'Desk' }],
    occurrences: [
      { id: 'lead', sourceId: 'Lead', at: '2', sourceStart: '1', sourceEnd: '5' },
      { id: 'keys', sourceId: 'Keys', at: '4' },
      { id: 'other', sourceId: 'Lead', at: '4', sourceStart: '3', sourceEnd: '5' },
    ],
  });
  const state = () => scoreWorkspaceState(editor);
  const calls: ScoreOwnerEdit[][] = [];
  const h = await scoreWorkspaceHarness(t, sources[0]!.document, undefined, { workspace: state(), actions: {
    async edit(edits, revision, pitchView, layoutId) {
      const command: ScoreOwnerEdit[] = JSON.parse(JSON.stringify(edits));
      calls.push(command);
      await editor.apply(command, revision, { ...(pitchView && { pitchView }), ...(layoutId && { layoutId }) });
      return state();
    },
    async history(direction, revision) { await editor[direction](revision); return state(); },
    async sourceView(id, _revision, pitchView, layoutId) { return scoreWorkspaceState(editor, id, pitchView, layoutId); },
  } });
  await h.view.whenIdle();
  function fill(name: string, value: string) {
    const input = h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
    input.value = value;
    input.dispatchEvent(new h.dom.window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    return input;
  }
  const open = () => h.control('Arrange sources…').click();
  return { ...h, editor, calls, open, fill, occurrences: () => editor.occurrences! };
}

test('a project beat splits only the picked occurrence and joins its matching neighbour on the same staff', async t => {
  const h = await arrangement(t), original = h.occurrences();
  h.open();
  const picker = h.fill('score-occurrence', 'lead');
  assert.equal(h.dom.window.document.activeElement, picker);
  assert.equal(h.control('Join with next').disabled, true);
  h.fill('occurrence-start', '18');
  const split = h.fill('occurrence-split-at', ' 4 ');
  split.focus(); split.form!.requestSubmit();
  assert.equal(h.control('Copy linked range').disabled, true);
  assert.equal(h.control('Remove occurrence').disabled, true);
  await h.view.whenIdle();
  assert.deepEqual(h.calls[0], [{ type: 'split-occurrence', occurrenceId: 'lead', at: '4' }]);
  assert.equal(h.dom.window.document.activeElement?.getAttribute('aria-haspopup'), 'menu');
  const second = h.occurrences().find(item => item.laneId === 'lead' && item.at === '4')!;
  assert.equal(second.sourceStart, '3');
  h.open();
  h.fill('score-occurrence', 'other');
  assert.equal(h.control('Join with next').disabled, true);
  h.fill('score-occurrence', 'lead');
  const join = h.control('Join with next');
  const neighbour = picker.querySelector<HTMLOptionElement>(`option[value="${second.id}"]`)!;
  assert.equal(readInlineHelp(join), neighbour.text);
  join.click();
  await h.view.whenIdle();
  assert.deepEqual(h.calls[1], [{ type: 'join-occurrences', firstId: 'lead', secondId: second.id }]);
  assert.deepEqual(h.occurrences(), original);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.ok(h.occurrences().some(item => item.id === second.id));
});

test('project range entry is independent of source edits, works on every staff and survives a rejected placement', async t => {
  const h = await arrangement(t), original = h.occurrences();
  h.open();
  h.fill('project-range-start', ' 7/2 ');
  h.fill('project-range-end', '6');
  const target = h.fill('project-range-at', '4');
  h.fill('score-occurrence', 'source:Extra');
  assert.ok(h.control('Split occurrence').closest('[hidden]'));
  h.view.element.querySelector<HTMLDetailsElement>('.score-arrangement-window')!.open = true;
  h.fill('occurrence-source-start', '1');
  target.focus(); target.form!.requestSubmit();
  await h.view.whenIdle();
  assert.equal(h.dom.window.document.activeElement, target);
  assert.deepEqual(h.occurrences(), original);
  assert.deepEqual(h.calls[0], [{ type: 'copy-project-range', start: '7/2', end: '6', at: '4' }]);
  h.fill('project-range-at', ' 16 ');
  h.control('Copy linked range').click();
  await h.view.whenIdle();
  assert.deepEqual(h.calls[1], [{ type: 'copy-project-range', start: '7/2', end: '6', at: '16' }]);
  const copies = h.occurrences().filter(item => !original.some(value => item.id === value.id));
  assert.deepEqual(copies.map(item => [item.laneId, item.at]).sort(), [['keys', '33/2'], ['lead', '16'], ['other', '33/2']]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.occurrences(), original);
});

test('switching occurrences clears the split draft and Escape leaves the project controls without committing', async t => {
  const h = await arrangement(t);
  h.open();
  const split = h.fill('occurrence-split-at', '4');
  h.fill('score-occurrence', 'keys');
  assert.equal(split.value, '');
  split.form!.requestSubmit();
  assert.deepEqual(h.calls, []);
  split.focus();
  split.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.ok(split.closest('[hidden]'));
  assert.equal(h.dom.window.document.activeElement?.getAttribute('aria-haspopup'), 'menu');
  h.fill('score-source', 'Lead'); await h.view.whenIdle();
  assert.equal(h.control('Arrange sources…').hidden, true);
  assert.deepEqual(h.calls, []);
});

test('a named layout retains placement while project-wide operations require the full score', async t => {
  const h = await arrangement(t);
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  await h.view.whenIdle();
  assert.equal(h.view.layoutId, 'desk');
  h.open();
  assert.ok(h.control('Copy linked range').closest('[hidden]'));
  assert.ok(h.control('Split occurrence').closest('[hidden]'));
  assert.ok(h.control('Join with next').closest('[hidden]'));
  h.fill('score-occurrence', 'lead');
  h.fill('occurrence-start', '9');
  h.control('Move occurrence').click();
  await h.view.whenIdle();
  assert.equal(h.occurrences().find(item => item.id === 'lead')!.at, '9');
});

test('repeating a joined MIDI loop carries the terminal control of every visit on its staff', async t => {
  const { document } = await importMidiScore(midiBytes({ tracks: [[
    ...event(0, 0xb2, 1, 0), ...event(0, 0x92, 60, 90), ...event(480, 0x82, 60, 30),
    ...event(3360, 0xb2, 1, 73), ...endTrack(),
  ]] }), { title: 'Keys' });
  const h = await arrangement(t, document);
  async function terminalBeats() {
    const midi = parseMidiPerformance(await exportScoreMidi(h.editor.snapshot()));
    return midi.tracks.flatMap(track => track.events.flatMap(e =>
      e.kind === 'channel' && (e.status & 0xf0) === 0xb0 && e.data[0] === 1 && e.data[1] === 73
        ? [e.tick / midi.ticksPerQuarterNote] : []));
  }
  h.open();
  h.fill('score-occurrence', 'keys');
  h.fill('occurrence-start', '12');
  h.control('Place another occurrence').click();
  await h.view.whenIdle();
  assert.deepEqual(h.calls[0], [{ type: 'place-occurrence', sourceId: 'Keys', at: '12', laneId: 'keys', repeatOf: 'keys' }]);
  const second = h.occurrences().find(item => item.laneId === 'keys')!;
  assert.equal(second.at, '12');
  h.open();
  h.control('Join with next').click();
  await h.view.whenIdle();
  assert.deepEqual(h.calls[1], [{ type: 'join-occurrences', firstId: 'keys', secondId: second.id }]);
  assert.deepEqual(h.occurrences().filter(item => item.sourceId === 'Keys'), [{
    id: 'keys', sourceId: 'Keys', at: '4', sourceStart: '0', sourceEnd: '8', repeatFrom: '0', playLength: '16',
  }]);
  assert.deepEqual(await terminalBeats(), [12, 20]);
  h.open();
  h.fill('occurrence-start', '20');
  h.view.element.querySelector<HTMLDetailsElement>('.score-arrangement-window')!.open = true;
  h.fill('occurrence-source-start', '0.0');
  h.fill('occurrence-source-end', '16/2');
  h.control('Place another occurrence').click();
  await h.view.whenIdle();
  assert.deepEqual(await terminalBeats(), [12, 20, 28, 36]);
  assert.deepEqual(h.calls[2], [{ type: 'place-occurrence', sourceId: 'Keys', at: '20', laneId: 'keys', repeatOf: 'keys' }]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(await terminalBeats(), [12, 20]);
});

test('placing an edited source range or an unused source respects the chosen bounds and staff', async t => {
  const h = await arrangement(t);
  h.open();
  h.fill('score-occurrence', 'lead');
  h.view.element.querySelector<HTMLDetailsElement>('.score-arrangement-window')!.open = true;
  h.fill('occurrence-source-start', ' 2 ');
  h.view.element.querySelector<HTMLInputElement>('[name=separate-occurrence-staff]')!.click();
  h.control('Place another occurrence').click();
  await h.view.whenIdle();
  assert.deepEqual(h.calls[0], [{ type: 'place-occurrence', sourceId: 'Lead', at: '2', sourceStart: '2', sourceEnd: '5' }]);
  const added = h.occurrences().at(-1)!;
  assert.deepEqual([added.sourceId, added.laneId, added.sourceStart, added.sourceEnd], ['Lead', undefined, '2', '5']);
  h.open();
  h.fill('score-occurrence', 'source:Extra');
  h.fill('occurrence-start', ' 1/2 ');
  h.control('Place another occurrence').click();
  await h.view.whenIdle();
  assert.deepEqual(h.calls[1], [{ type: 'place-occurrence', sourceId: 'Extra', at: '1/2' }]);
  assert.equal(h.occurrences().at(-1)!.sourceId, 'Extra');
});
