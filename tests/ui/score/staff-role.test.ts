import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import type { ScoreStaffRoleInspection } from '../../../src/score/staff-role-types.js';
import type { ScoreWorkspaceActions } from '../../../src/ui/client/score/workspace.js';
import { staffRolePosition, staffRoleProject, staffRoleXml } from '../../app/score/support/staff-role.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

const leaf = importScoreDocument(staffRoleXml);

async function workspace(t: test.TestContext, owner: Parameters<typeof createScoreOwnerEditor>[0] = leaf, inspect?: ScoreWorkspaceActions['inspectStaffRole']) {
  const editor = await createScoreOwnerEditor(owner);
  const edits: unknown[] = [];
  const h = await scoreWorkspaceHarness(t, leaf, undefined, {
    workspace: scoreWorkspaceState(editor),
    actions: {
      async sourceView(id, _revision, pitchView, layoutId) { return scoreWorkspaceState(editor, id, pitchView, layoutId); },
      async inspectStaffRole(position, revision, scope) {
        return inspect ? inspect(position, revision, scope) : editor.staffRoleAt(position, scope);
      },
      async edit(editsToApply, revision, pitchView, layoutId) {
        const sourceId = h.view.sourceId;
        const scope = { ...(sourceId ? { sourceId } : {}), ...(pitchView ? { pitchView } : {}), ...(layoutId ? { layoutId } : {}) };
        const commands = JSON.parse(JSON.stringify(editsToApply));
        edits.push([commands, revision, scope]);
        await editor.apply(commands, revision, scope);
        await h.view.update(scoreWorkspaceState(editor));
        return scoreWorkspaceState(editor, sourceId, pitchView, layoutId);
      },
      async history(direction, revision) {
        await editor[direction](revision);
        return scoreWorkspaceState(editor, h.view.sourceId);
      },
    },
  });
  await h.view.whenIdle();
  const { window } = h.dom;
  const form = () => h.view.element.querySelector<HTMLElement>('.score-staff-role-properties');
  const select = () => form()!.querySelector<HTMLSelectElement>('[name=staff-role-role]')!;
  const button = (label: string) => [...form()!.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => (button.getAttribute('aria-label') ?? button.textContent) === label)!;
  function menu(label: string) {
    const panel = h.view.element.querySelector<HTMLElement>(`[role=menu][aria-label="${label}"]`)!;
    (panel.previousElementSibling as HTMLButtonElement).click();
  }
  function open() {
    menu(window.document.documentElement.lang === 'zh-CN' ? '乐谱' : 'Score');
    const item = h.view.element.querySelector('button > [data-label="Staff playback…"]')?.closest('button');
    assert.ok(item, 'Score menu offers Staff playback');
    item.click();
  }
  function choose(value: string) {
    select().value = value;
    select().dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  function history(direction: 'Undo' | 'Redo') {
    menu(window.document.documentElement.lang === 'zh-CN' ? '编辑' : 'Edit');
    h.control(direction).click();
    return h.view.whenIdle();
  }
  return { ...h, editor, edits, document: window.document, form, select, button, open, choose, history };
}

test('staff playback reflects an imported role and uses the edit history to apply and clear a declaration', async t => {
  const h = await workspace(t);
  await h.clickNote('lower');
  h.open(); await h.view.whenIdle();
  assert.equal(h.select().value, 'cue');
  assert.equal(h.select().selectedOptions[0]!.disabled, true);
  assert.deepEqual([...h.select().options].filter(option => !option.disabled).map(option => option.value), ['regular', 'alternate', 'ossia']);
  assert.equal(h.document.activeElement, h.select());
  assert.equal(h.button('Apply').disabled, true);

  h.choose('alternate');
  h.document.documentElement.lang = 'zh-CN';
  h.view.translate();
  assert.equal(h.select().selectedOptions[0]!.textContent, '并列记谱');
  assert.equal(h.control('Staff playback…').textContent, '谱表演奏…');
  assert.equal(h.document.activeElement, h.select());
  h.button('应用').click(); await h.view.whenIdle();
  assert.equal(h.form(), null);
  assert.deepEqual(h.edits, [[[{ type: 'set-staff-role', position: staffRolePosition, role: 'alternate' }], 0, { pitchView: 'written' }]]);
  assert.equal(h.editor.staffRoleAt(staffRolePosition).role, 'alternate');

  await h.history('Undo');
  assert.equal(h.editor.staffRoleAt(staffRolePosition).role, 'cue');
  await h.history('Redo');
  assert.equal(h.editor.staffRoleAt(staffRolePosition).role, 'alternate');

  h.open(); await h.view.whenIdle();
  h.button('恢复谱表演奏的继承值').click();
  h.button('应用').click(); await h.view.whenIdle();
  const inherited = h.editor.staffRoleAt(staffRolePosition);
  assert.deepEqual([inherited.role, inherited.declaredHere], ['cue', false]);
});

test('the first staff can become an ossia and change size locally at an inherited beat', async t => {
  const h = await workspace(t, importScoreDocument(staffRoleXml.replace('<duration>4</duration>', '<duration>2</duration>')
    .replace('<type>half</type><staff>1</staff></note>', '<type>quarter</type><staff>1</staff></note>' +
      '<note id="answer"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>')));
  const size = () => h.form()!.querySelector<HTMLInputElement>('[name=staff-role-size]')!;
  function change(value: string) {
    size().value = value;
    size().dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  }
  await h.clickNote('upper');
  h.open(); await h.view.whenIdle();
  assert.equal(size().disabled, true);
  h.choose('ossia');
  assert.equal(size().value, '75');
  assert.equal(size().disabled, false);
  for (const invalid of ['', '49', '81.2', '101']) {
    change(invalid);
    assert.equal(h.button('Apply').disabled, true);
  }
  change('68');
  h.button('Apply').click(); await h.view.whenIdle();
  const position = { ...staffRolePosition, staff: 1, offset: '0' };
  assert.equal(h.editor.staffRoleAt(position).size, 68);
  await h.clickNote('answer');
  h.open(); await h.view.whenIdle();
  assert.equal(size().value, '68');
  assert.equal(h.button('Apply').disabled, true);
  change('83');
  h.button('Apply').click(); await h.view.whenIdle();
  assert.deepEqual(h.edits[1], [[{ type: 'set-staff-role', position: { ...position, offset: '1' }, role: 'ossia', size: 83 }], 1, { pitchView: 'written' }]);
  assert.equal(h.editor.staffRoleAt(position).size, 68);
  assert.equal(h.editor.staffRoleAt({ ...position, offset: '1' }).size, 83);
  await h.history('Undo');
  assert.equal(h.editor.staffRoleAt({ ...position, offset: '1' }).size, 68);
});

test('project inspection opens the exact original staff and edits all of its occurrences', async t => {
  const { owner, sourceId, positions, noteIds } = staffRoleProject();
  const h = await workspace(t, owner);
  await h.clickNote(noteIds[1]!);
  h.open(); await h.view.whenIdle();
  assert.equal(h.select().value, 'cue');
  assert.equal(h.select().disabled, true);
  assert.equal(h.button('Apply').hidden, true);
  assert.equal(h.document.activeElement, h.button('Open source'));
  h.button('Open source').click(); await h.view.whenIdle();
  assert.equal(h.view.sourceId, sourceId);
  const { voice: _voice, ...revealed } = h.reveals.at(-1)!;
  assert.deepEqual(revealed, staffRolePosition);
  h.choose('alternate');
  h.button('Apply').click(); await h.view.whenIdle();
  assert.deepEqual(h.edits, [[[{ type: 'set-staff-role', position: staffRolePosition, role: 'alternate' }], 0, { pitchView: 'written', sourceId }]]);
  assert.deepEqual(positions.map(position => h.editor.staffRoleAt(position).role), ['alternate', 'alternate']);
});

test('a pending staff playback lookup is retired by a revision change and reload uses the chosen cursor', async t => {
  const response = Promise.withResolvers<ScoreStaffRoleInspection>();
  const requested: unknown[] = [];
  const h = await workspace(t, leaf, async (position, revision, scope): Promise<ScoreStaffRoleInspection> => {
    requested.push(JSON.parse(JSON.stringify([position, revision, scope])));
    return revision === 0 ? response.promise : h.editor.staffRoleAt(position, scope);
  });
  await h.clickNote('lower');
  await h.key('n'); await h.key('ArrowRight');
  h.open();
  await h.editor.apply([{ type: 'set-staff-role', position: staffRolePosition, role: 'regular' }], 0);
  await h.view.update(scoreWorkspaceState(h.editor)); await h.view.whenIdle();
  response.resolve({ ...h.editor.staffRoleAt(staffRolePosition), documentRevision: 0, role: 'cue' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.button('Apply').disabled, true);
  h.button('Reload fields').click(); await h.view.whenIdle();
  const cursor = { ...staffRolePosition, offset: '3/2' };
  assert.deepEqual(requested, [[cursor, 0, { pitchView: 'written' }], [cursor, 1, { pitchView: 'written' }]]);
  assert.equal(h.select().selectedOptions[0]!.textContent, 'Regular · Inherited');
  assert.equal(h.button('Restore inheritance for Staff playback').disabled, true);
  h.choose('regular');
  h.button('Apply').click(); await h.view.whenIdle();
  assert.equal(h.editor.staffRoleAt(cursor).declaredHere, true);
});

test('the property distinguishes default playback and an unrecognized imported role', async t => {
  const imported = importScoreDocument(staffRoleXml.replace('<staff-type>cue</staff-type>', '<staff-type>future</staff-type>'));
  const h = await workspace(t, imported);
  await h.clickNote('upper');
  h.open(); await h.view.whenIdle();
  assert.equal(h.select().selectedOptions[0]!.textContent, 'Regular · Inherited');
  assert.equal(h.select().querySelector<HTMLOptionElement>('option[value=alternate]')!.disabled, true);

  await h.clickNote('lower');
  h.open(); await h.view.whenIdle();
  assert.equal(h.select().selectedOptions[0]!.textContent, 'Unknown · Inherited');
  h.choose('alternate');
  h.button('Apply').click(); await h.view.whenIdle();
  assert.equal(h.editor.staffRoleAt(staffRolePosition).role, 'alternate');
});
