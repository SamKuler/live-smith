import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { importMidiScore } from '../../../src/score/midi.js';
import type { ScoreMidiControlInspection } from '../../../src/score/midi-control-types.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import type { ScoreDocument } from '../../../src/score/types.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { endTrack, event, meta, midiBytes, noteTrack } from '../../attachments/support/midi-test-helpers.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

async function workspace(t: test.TestContext, project = false, controls = [...event(0, 0xb1, 7, 95), ...event(0, 0xc1, 21)]) {
  const lead = [...controls, ...noteTrack({ channel: 2 })];
  const pedal = Array.from({ length: 33 }, (_, i) => event(5, 0xb3, 64, i)).flat();
  const { document } = await importMidiScore(midiBytes({ tracks: [endTrack(480), lead,
    [...pedal, ...event(10, 0xb4, 11, 120), ...endTrack(305)]] }), { title: 'Piano' });
  document.layouts = [{ id: 'lead', name: 'Lead', partIds: ['P1'] }];
  return midiWorkspace(t, document, project);
}

async function midiWorkspace(t: test.TestContext, document: ScoreDocument, project = false) {
  const editor = await createScoreOwnerEditor(project ? projectFromLeaf(document) : document);
  const reads: unknown[] = [], writes: number[] = [];
  let gate: Promise<ScoreMidiControlInspection> | undefined, writeGate: Promise<void> | undefined, reject = false;
  const h = await scoreWorkspaceHarness(t, document, undefined, {
    workspace: scoreWorkspaceState(editor),
    actions: {
      async sourceView(id, _revision, pitchView, layoutId) { return scoreWorkspaceState(editor, id, pitchView, layoutId); },
      async inspectMidiControls(query, revision, scope) {
        reads.push(JSON.parse(JSON.stringify([query, revision, scope])));
        return gate ?? editor.inspectMidiControls(query, scope);
      },
      async edit(edits, revision, pitchView, layoutId) {
        const sourceId = h.view.sourceId;
        writes.push(revision);
        await writeGate;
        if (reject) throw new h.dom.window.Error('Rejected');
        const result = await editor.apply(JSON.parse(JSON.stringify(edits)), revision, {
          ...(sourceId && { sourceId }), ...(layoutId && { layoutId }), ...(pitchView && { pitchView }),
        });
        await h.view.update(scoreWorkspaceState(editor));
        return { ...scoreWorkspaceState(editor, sourceId, pitchView, layoutId),
          ...(result.midiControlSelection && { edit: { midiControlSelection: result.midiControlSelection } }) };
      },
      async history(direction, revision) {
        await editor[direction](revision);
        return scoreWorkspaceState(editor, h.view.sourceId);
      },
    },
  });
  const { window } = h.dom;
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new window.Event('close')); },
  });
  await h.view.whenIdle();
  const root = h.view.element;
  const dialog = () => root.querySelector<HTMLDialogElement>('dialog[open]')!;
  const field = (name: string) => root.querySelector<HTMLInputElement | HTMLSelectElement>('[name="' + name + '"]')!;
  const change = (name: string, value: string) => {
    const input = field(name); input.value = value;
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const idle = () => h.view.whenIdle();
  const button = (icon: string) => dialog().querySelector<HTMLButtonElement>('[data-icon-label="' + icon + '"]')!;
  const apply = async () => { dialog().querySelector<HTMLButtonElement>('button[type=submit]')!.click(); await idle(); };
  const rows = () => [...dialog().querySelectorAll<HTMLInputElement>('[name=midi-event]')];
  const menu = h.control('MIDI events…');
  function open() {
    const edit = root.querySelector('[role=menu][aria-label=Edit]')!;
    (edit.previousElementSibling as HTMLButtonElement).click(); menu.click();
  }
  return { ...h, root, window, menu, open, dialog, editor, field, rows, change, button, apply, reads, writes, idle,
    block(value?: Promise<ScoreMidiControlInspection>) { gate = value; }, blockWrite(value: Promise<void>) { writeGate = value; },
    reject(value: boolean) { reject = value; } };
}

test('an empty score accepts control events at written positions on the selected part and follows undo', async t => {
  const document = createScoreDocument({ title: 'Duo', parts: [
    { id: 'V', name: 'Violin', presetId: 'violin' }, { id: 'D', name: 'Drums', presetId: 'drum-kit' },
  ], measures: 1, meter: { beats: 4, beatType: 4 } });
  const h = await midiWorkspace(t, document);
  assert.equal(h.menu.hidden, false);
  h.open(); await h.idle();
  h.change('midi-track', '1'); await h.idle();
  assert.equal(h.rows().length, 0);
  assert.equal(h.field('midi-channel').value, '10');
  h.change('midi-controller', '11'); h.change('midi-value', '93');
  h.change('midi-tick', '3841'); await h.apply();
  assert.deepEqual(h.writes, []);
  h.change('midi-tick', '1440');
  assert.equal(h.dialog().querySelector('output')!.textContent, 'Written beat 2 1/2');
  await h.apply();
  const target = { groupId: 'notation', trackId: 'D' };
  const first = h.editor.inspectMidiControls(target).events[0]!;
  assert.deepEqual(first.control, { kind: 'cc', controller: 11, value: 93 });
  assert.equal(first.tick, 1440);
  assert.equal(first.channel, 10);
  assert.equal(h.rows().find(row => row.checked)?.value, first.eventId);
  h.change('midi-tick', '3840'); h.change('midi-value', '42'); await h.apply();
  const changed = h.editor.inspectMidiControls(target).events[0]!;
  assert.deepEqual(changed, { ...first, tick: 3840, control: { ...first.control, value: 42 } });
  h.button('Delete event').click(); await h.idle();
  assert.equal(h.rows().length, 0);
  assert.equal(h.editor.inspectMidiControls(target).total, 0);
  h.button('Close').click();
  h.control('Undo').click(); await h.idle();
  h.open(); await h.idle();
  assert.equal(h.rows().find(row => row.checked)?.value, changed.eventId);
  assert.equal(h.field('midi-tick').value, '3840');
});

test('source part switches drop incompatible filters and offer only the selected part’s channels', async t => {
  const document = importScoreDocument(`<score-partwise><part-list>
    <score-part id="A"><part-name>Keys</part-name>
      <score-instrument id="K1"><instrument-name>Piano</instrument-name></score-instrument>
      <score-instrument id="K2"><instrument-name>Organ</instrument-name></score-instrument>
      <midi-instrument id="K1"><midi-channel>2</midi-channel></midi-instrument>
      <midi-instrument id="K2"><midi-channel>6</midi-channel></midi-instrument></score-part>
    <score-part id="B"><part-name>Bass</part-name>
      <score-instrument id="B1"><instrument-name>Bass</instrument-name></score-instrument>
      <midi-instrument id="B1"><midi-channel>4</midi-channel></midi-instrument></score-part>
    </part-list>${['A', 'B'].map(id => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions>
      <time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><rest/><duration>4</duration></note></measure></part>`).join('')}
    </score-partwise>`);
  const h = await midiWorkspace(t, document, true);
  assert.equal(h.menu.hidden, true);
  const sourceId = scoreWorkspaceState(h.editor).sources![0]!.id;
  h.change('score-source', sourceId); await h.idle();
  assert.equal(h.menu.hidden, false);
  h.open(); await h.idle();
  const choices = (name: string) => [...(h.field(name) as HTMLSelectElement).options].map(option => option.value);
  assert.deepEqual(choices('midi-channel'), ['2', '6']);
  assert.deepEqual(choices('midi-filter-channel'), ['', '2', '6']);
  h.change('midi-filter-channel', '6'); await h.idle();
  assert.equal(h.field('midi-channel').value, '6');
  h.change('midi-track', '1'); await h.idle();
  assert.equal(h.field('midi-filter-channel').value, '');
  assert.deepEqual(choices('midi-channel'), ['4']);
  assert.deepEqual(h.reads.at(-1), [{ groupId: 'notation', trackId: 'B' }, 0, { sourceId }]);
  h.change('midi-kind', 'pitch-bend'); h.change('midi-value', '-500'); await h.apply();
  const page = h.editor.inspectMidiControls({ groupId: 'notation', trackId: 'B' }, { sourceId });
  assert.deepEqual(page.events.map(({ channel, control }) => [channel, control]), [[4, { kind: 'pitch-bend', value: -500 }]]);
});

test('MIDI edits keep the native event selected across broadcasts, same-tick ordering, moves and undo', async t => {
  const h = await workspace(t);
  assert.deepEqual(h.reads, []);
  h.open(); await h.idle();
  assert.equal((h.field('midi-track') as HTMLSelectElement).selectedIndex, 1);
  assert.equal(h.window.document.activeElement, h.rows()[0]);
  const original = h.editor.inspectMidiControls({}).events;
  h.rows()[1]!.click();
  assert.equal(h.field('midi-kind').value, 'program-change');
  h.change('midi-value', '128'); await h.apply();
  assert.deepEqual(h.writes, []);
  h.change('midi-value', '0'); await h.apply();
  assert.equal(h.editor.inspectMidiControls({}).events[1]!.control.value, 0);
  assert.equal(h.rows().find(row => row.checked)?.value, original[1]!.eventId);
  h.button('New event').click();
  assert.equal(h.window.document.activeElement, h.field('midi-tick'));
  h.change('midi-kind', 'cc'); h.change('midi-controller', '32'); h.change('midi-value', '8');
  h.change('midi-before', original[1]!.eventId);
  await h.apply();
  const added = h.editor.inspectMidiControls({}).events;
  assert.deepEqual(added.map(e => e.control), [original[0]!.control, {kind: 'cc', controller: 32, value: 8}, {kind: 'program-change', value: 0}]);
  assert.equal(h.rows().find(row => row.checked)?.value, added[1]!.eventId);
  h.change('midi-kind', 'pitch-bend'); h.change('midi-value', '-8192'); h.change('midi-channel', '16'); h.change('midi-tick', '481');
  await h.apply();
  assert.deepEqual(h.writes, [0, 1]);
  h.change('midi-tick', '240');
  h.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  assert.equal(h.dialog().querySelector('output')!.textContent, '第 1 1/2 拍');
  assert.equal(h.field('midi-value').value, '-8192');
  await h.apply();
  const moved = h.editor.inspectMidiControls({}).events[2]!;
  assert.deepEqual(moved, { ...added[1], tick: 240, channel: 16, control: { kind: 'pitch-bend', value: -8192 } });
  h.button('Delete event').click(); await h.idle();
  assert.deepEqual(h.writes, [0, 1, 2, 3]);
  assert.deepEqual(h.editor.inspectMidiControls({}).events.map(item => item.eventId), original.map(item => item.eventId));
  h.button('Close').click();
  h.control('Undo').click(); await h.idle();
  assert.deepEqual(h.editor.inspectMidiControls({}).events[2], moved);
});

test('native track, channel and CC filters survive removal of the sole event on the last page', async t => {
  const h = await workspace(t);
  h.open(); await h.idle();
  h.change('midi-track', '2'); await h.idle();
  h.change('midi-filter-channel', '4'); await h.idle();
  h.change('midi-filter-kind', 'cc'); await h.idle();
  h.change('midi-filter-controller', '64'); await h.idle();
  h.button('Next page').click(); await h.idle();
  const { groupId, trackId } = h.editor.inspectMidiControls({}).tracks[2]!;
  const filter = { groupId, trackId, channel: 4, kind: 'cc', controller: 64 } as const;
  assert.deepEqual(h.reads.slice(-2), [[{ ...filter, offset: 32 }, 0, {}], [{ groupId, trackId, tick: 165, offset: 0, limit: 64 }, 0, {}]]);
  assert.equal(h.field('midi-value').value, '32');
  const moved = h.rows()[0]!.value;
  h.change('midi-tick', '0'); await h.apply();
  assert.equal(h.rows().length, 32);
  assert.equal(h.rows()[0]!.value, moved);
  assert.equal(h.rows()[0]!.checked, true);
  h.change('midi-tick', '480'); await h.apply();
  assert.equal(h.rows().length, 1);
  assert.equal(h.rows()[0]!.value, moved);
  h.button('Delete event').click(); await h.idle();
  assert.equal(h.editor.inspectMidiControls(filter).total, 32);
  assert.equal(h.rows().length, 32);
  assert.equal(h.rows().at(-1)!.checked, true);
  assert.equal(h.button('Previous page').disabled, true);
  assert.equal(h.button('Next page').disabled, true);
  h.button('New event').click();
  h.change('midi-tick', '360'); await h.apply();
  assert.equal(h.rows().length, 1);
  assert.equal(h.field('midi-tick').value, '360');
  h.change('midi-channel', '5'); await h.apply();
  assert.equal(h.rows().length, 32);
  assert.equal(h.field('midi-filter-channel').value, '4');
  assert.equal(h.rows().at(-1)!.checked, true);
  h.change('midi-filter-kind', 'pitch-bend'); await h.idle();
  assert.equal(h.rows().length, 0);
  assert.equal(h.field('midi-kind').value, 'pitch-bend');
  h.change('midi-tick', '480'); h.change('midi-value', '8191'); await h.apply();
  assert.equal(h.editor.inspectMidiControls({ groupId, trackId, channel: 4, kind: 'pitch-bend' }).events[0]!.control.value, 8191);
});

test('imported MIDI controls stay scoped to the selected source and rejected writes retain the editable draft', async t => {
  const h = await workspace(t, true);
  assert.equal(h.menu.hidden, true);
  const sourceId = scoreWorkspaceState(h.editor).sources![0]!.id;
  h.change('score-source', sourceId); await h.idle();
  h.open(); await h.idle();
  assert.deepEqual(h.reads, [[{}, 0, { sourceId }]]);
  h.change('midi-value', '51');
  h.reject(true); await h.apply();
  assert.equal(h.dialog().querySelector('[role=alert]')!.textContent, 'Rejected');
  assert.equal(h.field('midi-value').value, '51');
  h.reject(false); await h.apply();
  assert.equal(h.editor.inspectMidiControls({}, { sourceId }).events[0]!.control.value, 51);
  assert.equal(h.reads.length, 2);
  h.view.setReadOnly(true);
  assert.equal(h.dialog(), null);
  assert.equal(h.menu.disabled, true);
});

test('stale MIDI reads cannot replace a newer revision or open in a linked layout', async t => {
  const h = await workspace(t);
  const deferred = Promise.withResolvers<ScoreMidiControlInspection>();
  const old = h.editor.inspectMidiControls({});
  h.block(deferred.promise); h.open();
  const reading = h.idle();
  const { groupId, trackId } = old;
  await h.editor.apply([{ type: 'remove-midi-control', groupId, trackId, eventId: old.events[0]!.eventId }], 0);
  await h.view.update(scoreWorkspaceState(h.editor)); await reading;
  assert.equal(h.dialog(), null);
  h.block(); h.open(); await h.idle();
  deferred.resolve(old);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.rows().length, 1);
  assert.equal(h.rows()[0]!.value, old.events[1]!.eventId);
  h.button('Close').click();
  h.root.querySelector<HTMLButtonElement>('button[data-layout-id=lead]')!.click(); await h.idle();
  assert.equal(h.menu.hidden, true);
  assert.deepEqual(h.reads, [[{}, 0, {}], [{}, 1, {}]]);
});

test('same-tick order spans native pages and ports independently of the event filters', async t => {
  const h = await workspace(t, false, [
    ...meta(0, 0x21, [3]), ...event(0, 0xc0, 42), ...event(0, 0xb1, 32, 17),
    ...Array.from({ length: 63 }, (_, i) => event(0, 0xb1, 1, i)).flat(),
    ...meta(0, 0x21, [5]), ...event(0, 0xb1, 32, 17),
  ]);
  const first = h.editor.inspectMidiControls({ limit: 64 }).events;
  const last = h.editor.inspectMidiControls({ offset: 64 }).events[1]!;
  h.open(); await h.idle();
  h.button('Next page').click(); await h.idle();
  const moved = h.rows()[0]!.value;
  const before = h.field('midi-before') as HTMLSelectElement;
  assert.ok(![...before.options].some(option => option.value === moved));
  h.change('midi-before', first[0]!.eventId); await h.apply();
  assert.deepEqual(h.editor.inspectMidiControls({ limit: 2 }).events.map(item => item.eventId), [moved, first[0]!.eventId]);

  h.change('midi-filter-kind', 'cc'); await h.idle();
  h.change('midi-filter-channel', '2'); await h.idle();
  h.change('midi-filter-controller', '32'); await h.idle();
  const choices = h.rows();
  assert.deepEqual(choices.map(row => row.value), [first[1]!.eventId, last.eventId]);
  assert.match(choices[0]!.getAttribute('aria-label')!, /Port 3/);
  assert.match(choices[1]!.getAttribute('aria-label')!, /Port 5/);
  h.button('New event').click();
  h.change('midi-value', '88');
  h.change('midi-before', first[0]!.eventId);
  const navigate = async (offset: number) => {
    const choice = [...before.options].find(option => option.dataset.offset === String(offset))!;
    before.selectedIndex = choice.index;
    before.dispatchEvent(new h.window.Event('change', { bubbles: true }));
    await h.idle();
  };
  await navigate(64);
  assert.equal(before.value, first[0]!.eventId);
  assert.match([...before.options].find(option => option.value === last.eventId)!.textContent!, /Port 5/);
  h.change('midi-before', last.eventId);
  await navigate(0);
  assert.equal(before.value, last.eventId);
  assert.equal(h.field('midi-value').value, '88');
  await h.apply();
  const controls = h.editor.inspectMidiControls({ kind: 'cc', controller: 32 }).events;
  assert.deepEqual(controls.map(item => [item.port, item.control.value]), [[3, 17], [5, 88], [5, 17]]);
});

test('changing a draft tick retires late order replies even when filters omit the destination', async t => {
  const h = await workspace(t);
  h.open(); await h.idle();
  h.change('midi-filter-kind', 'cc'); await h.idle();
  const original = h.editor.inspectMidiControls({});
  const deferred = Promise.withResolvers<ScoreMidiControlInspection>();
  h.block(deferred.promise);
  h.change('midi-tick', '120');
  h.block(); h.change('midi-tick', '0'); await h.idle();
  h.change('midi-before', original.events[1]!.eventId);
  deferred.resolve({ ...original, events: [], total: 0 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.field('midi-before').value, original.events[1]!.eventId);
});

test('an intervening owner revision and rejected MIDI edit retire the stale draft without resubmitting it', async t => {
  const h = await workspace(t);
  h.open(); await h.idle();
  const write = Promise.withResolvers<void>();
  h.blockWrite(write.promise);
  h.change('midi-value', '99');
  const waiting = h.apply();
  const { groupId, trackId, events } = h.editor.inspectMidiControls({});
  await h.editor.apply([{ type: 'remove-midi-control', groupId, trackId, eventId: events[1]!.eventId }], 0);
  await h.view.update(scoreWorkspaceState(h.editor));
  write.reject(new h.window.Error('The score revision changed. Reload before editing.'));
  await waiting;
  assert.equal(h.dialog(), null);
  assert.equal(h.root.querySelector<HTMLElement>('.score-error')!.hidden, false);
  assert.deepEqual(h.writes, [0]);
  h.open(); await h.idle();
  assert.equal(h.field('midi-value').value, '95');
  assert.equal(h.rows().length, 1);
});
