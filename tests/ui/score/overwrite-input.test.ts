import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { childText, parseMusicXml } from '../../../src/score/xml.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

function crossStaffSustain() {
  const note = (id: string, staff: number, ties: readonly ('start' | 'stop')[], color?: string) => `
    <note id="${id}"${color ? ` color="${color}"` : ''}>
      <pitch><step>C</step><octave>4</octave></pitch>
      <duration>2</duration>${ties.map(type => `<tie type="${type}"/>`).join('')}
      <voice>1</voice><type>half</type>${color ? '<stem>down</stem>' : ''}<staff>${staff}</staff>
      <notations>${ties.map(type => `<tied type="${type}"/>`).join('')}</notations>
    </note>`;
  return importScoreDocument(`<score-partwise version="4.0">
    <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
    <part id="P1">
      <measure number="1">
        <attributes>
          <divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves>
          <clef number="1"><sign>G</sign><line>2</line></clef>
          <clef number="2"><sign>F</sign><line>4</line></clef>
        </attributes>
        ${note('upper-head', 1, ['start'])}
        ${note('lower-middle', 2, ['stop', 'start'], '#345678')}
      </measure>
      <measure number="2">
        ${note('upper-middle', 1, ['stop', 'start'])}
        ${note('lower-tail', 2, ['stop'], '#765432')}
      </measure>
    </part>
  </score-partwise>`);
}

test('keyboard overwrite keeps the lower staff segments of a cross-staff sustain and undoes in one step', async t => {
  const h = await scoreWorkspaceHarness(t, crossStaffSustain());
  await h.view.whenIdle();
  const before = h.editor.snapshot();

  await h.clickNote('upper-head');
  h.control('Note input').click();
  h.view.element.querySelector<HTMLButtonElement>('button[aria-label="Quarter"]')!.click();
  await h.key('ArrowRight');
  h.view.element.querySelector<HTMLButtonElement>('button[aria-label="Whole"]')!.click();
  await h.key('e');

  const edited = h.editor.snapshot();
  assert.equal(edited.revision, before.revision + 1, h.view.element.querySelector('[role="alert"]')?.textContent ?? undefined);
  const pitched = inspectScoreDocument(edited).notes.filter(note => note.kind === 'pitched');
  const printed = parseMusicXml(edited.xml);
  assert.deepEqual(pitched.filter(note => note.staff === 2).map(note => {
    const element = printed.getElementById(note.id)!;
    return [note.id, note.voice, note.at, note.duration, note.midiPitch, element.getAttribute('color'), childText(element, 'stem')];
  }), [
    ['lower-middle', '1', '2', '2', 60, '#345678', 'down'],
    ['lower-tail', '1', '6', '2', 60, '#765432', 'down'],
  ]);
  assert.deepEqual(pitched.filter(note => note.staff === 1).map(note => [note.at, note.duration, note.midiPitch]), [
    ['0', '1', 60], ['1', '1', 64], ['2', '2', 64], ['4', '1', 64], ['5', '1', 60],
  ]);
  h.control('Note input').click();
  await h.clickNote('lower-tail');
  const upperRemainder = pitched.find(note => note.staff === 1 && note.at === '5')!;
  assert.deepEqual(new Set(h.view.selection()), new Set([upperRemainder.id, 'lower-tail']));

  const undo = h.control('Undo');
  assert.equal(undo.disabled, false);
  undo.click();
  await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot(), { ...before, revision: before.revision + 2 });
  assert.equal(undo.disabled, true);
});
