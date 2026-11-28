import { indexScoreView } from '../../../src/score/index.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import type { ScoreAnnotation } from '../../../src/score/annotation-types.js';
import type { SymbolInsert } from '../../../src/score/symbol-types.js';
import type { createNotationSymbolProperties, NotationSymbolPreset } from '../../../src/ui/client/score/notation-symbol-properties.js';

const script = (await build({ entryPoints: ['src/ui/client/score/notation-symbol-properties.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'Properties', write: false })).outputFiles[0]!.text;
const xml = `<score-partwise><part-list><score-part id="P"><part-name>Guitar</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><direction placement="above"><direction-type><words>Fine</words></direction-type><sound fine="2"/></direction>${['a', 'b', 'c', 'd'].map(id => `<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`).join('')}</measure><measure number="2"><note><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>`;
async function harness(t: test.TestContext) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  dom.window.eval(script + '\nglobalThis.createProperties = Properties.createNotationSymbolProperties;');
  const factory = (dom.window as unknown as { createProperties: typeof createNotationSymbolProperties }).createProperties;
  const editor = await createScoreEditor(importScoreDocument(xml));
  let form: ReturnType<typeof createNotationSymbolProperties>, submitted = Promise.resolve(), picking = false;
  function open(category: SymbolInsert['kind'], target?: ScoreAnnotation, preset?: NotationSymbolPreset) {
    form?.dispose(); const index = indexScoreView(editor.snapshot());
    form = factory({ index, category, target, preset, note: index.view.notes.find(note => note.id === 'a'), position: { partId: 'P', measureIndex: 0, offset: '0', staff: 1, voice: '1' },
      onCancel() {}, onReload() {}, onPick(active) { picking = active; },
      onSubmit() { submitted = editor.apply(JSON.parse(JSON.stringify(form.edits())), editor.snapshot().revision).then(() => {}); },
    }); dom.window.document.body.append(form.element); return form;
  }
  function set(name: string, value: string) { const control = form.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="symbol-${name}"]`)!; control.value = value; control.dispatchEvent(new dom.window.Event('input', { bubbles: true })); control.dispatchEvent(new dom.window.Event('change', { bubbles: true })); return control; }
  async function apply() { form.element.querySelector<HTMLButtonElement>('[data-score-action=apply-annotation]')!.click(); await submitted; }
  const annotations = () => inspectScoreDocument(editor.snapshot()).annotations;
  t.after(() => { form?.dispose(); dom.window.close(); });
  return { dom, editor, open, set, apply, annotations, picking: () => picking };
}

test('harmonic fields and score picking retain note ownership while switching technical markings', async t => {
  const h = await harness(t); h.open('note-mark', undefined, { kind: 'note-mark', mark: { type: 'harmonic', harmonic: 'natural' } });
  h.set('harmonic', 'artificial'); h.set('harmonic-pitch', 'touching-pitch'); await h.apply();
  const mark = h.annotations().find(value => value.kind === 'note-mark' && value.mark?.type === 'harmonic')!;
  assert.ok(mark.kind === 'note-mark'); assert.deepEqual(mark.mark, { type: 'harmonic', harmonic: 'artificial', pitch: 'touching-pitch' });
  const form = h.open('note-mark', mark);
  form.element.querySelector<HTMLButtonElement>('button[data-label="Pick on score"]')!.click(); assert.equal(h.picking(), true);
  form.pick(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'b')!); assert.equal(h.picking(), false); await h.apply();
  const moved = h.annotations().find(value => value.id === mark.id)!; assert.ok(moved.kind === 'note-mark'); assert.equal(moved.noteId, 'b');
  h.open('note-mark', moved); h.set('mark-type', 'tremolo'); h.set('strokes', ''); h.set('mark-type', 'harmonic'); h.set('harmonic', 'natural'); await h.apply();
  const restored = h.annotations().find(value => value.id === mark.id)!; assert.ok(restored.kind === 'note-mark'); assert.deepEqual(restored.mark, { type: 'harmonic', harmonic: 'natural', pitch: 'touching-pitch' });
});

test('paired notation uses both picked endpoints and preserves imported Fine playback length during placement edits', async t => {
  const h = await harness(t), form = h.open('paired-tremolo');
  h.set('strokes', '2');
  form.element.querySelectorAll<HTMLButtonElement>('button[data-label="Pick on score"]')[0]!.click();
  form.pick(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'b')!);
  form.element.querySelectorAll<HTMLButtonElement>('button[data-label="Pick on score"]')[1]!.click();
  form.pick(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'c')!); await h.apply();
  const span = h.annotations().find(value => value.kind === 'paired-tremolo')!;
  assert.ok(span.kind === 'paired-tremolo'); assert.deepEqual(span.start, { noteId: 'b' }); assert.deepEqual(span.end, { noteId: 'c' }); assert.equal(span.strokes, 2);
  const fine = h.annotations().find(value => value.kind === 'navigation' && value.symbol === 'fine')!;
  assert.ok(fine.kind === 'navigation'); assert.equal(fine.target, '2');
  h.open('navigation', fine); h.set('placement', 'below'); await h.apply();
  const edited = h.annotations().find(value => value.id === fine.id)!;
  assert.ok(edited.kind === 'navigation'); assert.equal(edited.target, '2'); assert.equal(edited.placement, 'below');
});

test('repeat endings submit typed bar boundaries and pass numbers while larger imported octave lines remain editable', async t => {
  const h = await harness(t); h.open('ending');
  h.set('end-measure', '2'); h.set('numbers', '1, 3'); h.set('ending-end', 'discontinue'); await h.apply();
  const ending = h.annotations().find(value => value.kind === 'ending')!;
  assert.ok(ending.kind === 'ending'); assert.deepEqual(ending.numbers, [1, 3]); assert.equal(ending.endBar?.measureIndex, 1); assert.equal(ending.endType, 'discontinue');
  const start = { partId: 'P', measureIndex: 0, offset: '0', staff: 1, voice: '1' };
  await h.editor.apply([{ type: 'insert-annotation', annotation: { kind: 'octave-shift', start, end: { ...start, offset: '2' }, shift: 'down', size: 22, placement: 'above' } }], h.editor.snapshot().revision);
  const octave = h.annotations().find(value => value.kind === 'octave-shift')!;
  const form = h.open('octave-shift', octave); assert.equal(form.element.querySelector<HTMLSelectElement>('[name=symbol-size]')!.value, '22');
  h.set('size', '15'); await h.apply();
  const converted = h.annotations().find(value => value.id === octave.id)!; assert.ok(converted.kind === 'octave-shift'); assert.equal(converted.size, 15);
});
