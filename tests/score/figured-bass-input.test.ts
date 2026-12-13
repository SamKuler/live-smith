import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScoreEdits } from '../../src/score/commands.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { bassFigureSign, formatBassFigures, parseBassFigures } from '../../src/score/figured-bass-input.js';

test('figured bass entry keeps stack order, accidental position and overstrikes', () => {
  const figures = parseBassFigures(' ♯6  4\n♭ ♮ # 10+\t5/ 4\\ 3| ');
  assert.deepEqual(figures, [
    { prefix: 'sharp', number: '6' }, { number: '4' }, { prefix: 'flat' }, { prefix: 'natural' },
    { prefix: 'sharp' }, { number: '10', suffix: 'plus' }, { number: '5', suffix: 'slash' },
    { number: '4', suffix: 'back-slash' }, { number: '3', suffix: 'vertical' },
  ]);
  assert.deepEqual(parseBassFigures(formatBassFigures(figures)), figures);
  assert.deepEqual(parseBassFigures('bb6 x4 3##'), [
    { prefix: 'flat-flat', number: '6' }, { prefix: 'double-sharp', number: '4' }, { number: '3', suffix: 'sharp-sharp' },
  ]);
  for (const prefix of ['sharp', 'flat', 'natural', 'sharp-sharp', 'double-sharp', 'flat-flat', 'plus']) {
    assert.deepEqual(parseBassFigures(bassFigureSign(prefix)), [{ prefix }]);
  }
});

test('figures and standalone extensions retain independent MusicXML line states', () => {
  const figures = parseBassFigures('6_ _ _. 4_stop 3_continue _start 7_untyped');
  assert.deepEqual(figures, [
    { number: '6', extend: 'start' }, { extend: 'continue' }, { extend: 'stop' }, { number: '4', extend: 'stop' },
    { number: '3', extend: 'continue' }, { extend: 'start' }, { number: '7', extend: true },
  ]);
  assert.deepEqual(parseBassFigures(formatBassFigures(figures)), figures);
});

test('editing one figure preserves imported spellings and suffix-only accidentals on reopen', async () => {
  const score = importScoreDocument(
    '<score-partwise><part-list><score-part id="P1"><part-name>Continuo</part-name></score-part></part-list>' +
    '<part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes>' +
    '<figured-bass id="stack"><figure><figure-number>4</figure-number></figure>' +
    '<figure><footnote>Editorial gap</footnote></figure>' +
    '<figure><prefix>arrow: up</prefix><figure-number>6 [alt]</figure-number><suffix>style_50%</suffix><extend/></figure>' +
    '<figure><suffix>sharp</suffix></figure><figure><prefix>#</prefix><figure-number>7</figure-number></figure>' +
    '<figure><figure-number>6+</figure-number></figure></figured-bass>' +
    '<note id="bass"><pitch><step>C</step><octave>3</octave></pitch><duration>1</duration></note></measure></part></score-partwise>');
  const editor = await createScoreEditor(score);
  const stack = inspectScoreDocument(score).annotations.find(mark => mark.kind === 'figured-bass')!;
  const figures = parseBassFigures(formatBassFigures(stack.figures).replace(/^4/u, '#5'));
  await editor.apply(parseScoreEdits([{ type: 'update-annotation', annotationId: stack.id,
    change: { kind: 'figured-bass', figures } }]), score.revision);
  const xml = parseMusicXml(editor.snapshot().xml);
  const rows = childElements(xml.getElementById('stack')!, 'figure');
  assert.equal(child(rows[1]!, 'footnote')?.textContent, 'Editorial gap');
  const reopened = inspectScoreDocument(importScoreDocument(editor.snapshot().xml));
  assert.deepEqual(reopened.annotations.find(mark => mark.kind === 'figured-bass')?.figures, [
    { prefix: 'sharp', number: '5' }, {},
    { prefix: 'arrow: up', number: '6 [alt]', suffix: 'style_50%', extend: true },
    { suffix: 'sharp' }, { prefix: '#', number: '7' }, { number: '6+' },
  ]);
});

test('a malformed figure rejects the entire stack', () => {
  for (const text of ['', '  ', '—', '6/4', '6 4oops', '3++', '7 #b', '/5', '6__', '_stp', '6 [::]', '[%:4:]', '[%20:4:]']) {
    assert.equal(parseBassFigures(text), null, text);
  }
});
