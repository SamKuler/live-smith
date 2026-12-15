import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { uiCatalogs } from '../../../src/ui/i18n/messages.js';
import type { createMidiPianoRoll, MidiPianoRollData } from '../../../src/ui/client/midi-piano-roll.js';

const script = (await build({ entryPoints: ['src/ui/client/midi-piano-roll.ts'], bundle: true,
  platform: 'browser', format: 'iife', globalName: 'Piano', write: false })).outputFiles[0]!.text;

function harness(t: test.TestContext, data: MidiPianoRollData) {
  const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { runScripts: 'outside-only' });
  Object.defineProperty(dom.window, 'LiveSmithI18n', { value: {
    t(text: string, values?: Record<string, string>) {
      const message = (dom.window.document.documentElement.lang === 'zh-CN' ? uiCatalogs['zh-CN'] : uiCatalogs.en)[text] ?? text;
      return Object.entries(values ?? {}).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), message);
    },
  } });
  dom.window.eval(`${script}\nglobalThis.Piano = Piano;`);
  const factory = (dom.window as unknown as { Piano: { createMidiPianoRoll: typeof createMidiPianoRoll } }).Piano;
  const view = factory.createMidiPianoRoll({ id: 'notes', label: () => 'Phrase' });
  dom.window.document.body.append(view.element); view.update(data, true);
  t.after(() => dom.window.close());
  return { dom, view, note: (pitch: number) => view.element.querySelector<SVGElement>(`.piano-roll-note[data-pitch="${pitch}"]`)! };
}

test('piano notes expose exact source details to keyboard focus and retain that note through metadata and locale refresh', t => {
  const data = { durationBeats: 32, notes: [
    { pitch: 60, startTime: .5, duration: 1.25, velocity: 90 },
    { pitch: 64, startTime: 4, duration: 2 },
  ] };
  const h = harness(t, data);
  const note = h.note(60); note.focus();
  assert.equal(h.dom.window.document.activeElement, note);
  assert.equal(note.tabIndex, 0); assert.equal(note.getAttribute('role'), 'img');
  assert.equal(note.getAttribute('aria-label'), 'Pitch C3 (60) · beat 1.5 · length 1.25');
  h.view.update(JSON.parse(JSON.stringify(data)), false);
  assert.equal(h.dom.window.document.activeElement, h.note(60));
  h.dom.window.document.documentElement.lang = 'zh-CN';
  h.view.update(JSON.parse(JSON.stringify(data)), false);
  assert.equal(h.dom.window.document.activeElement, h.note(60));
  assert.equal(h.note(60).getAttribute('aria-label'), '音高 C3 (60) · 拍位置 1.5 · 时长 1.25');
  assert.equal(h.note(60).querySelector('title')!.textContent, h.note(60).getAttribute('aria-label'));
});

test('horizontal scrolling from a focused note returns focus to timeline navigation when that note leaves the viewport', t => {
  const h = harness(t, { durationBeats: 64, notes: [
    { pitch: 60, startTime: 0, duration: 1 }, { pitch: 72, startTime: 24, duration: 1 },
  ] });
  h.note(60).focus();
  const wheel = new h.dom.window.WheelEvent('wheel', { deltaX: 640, bubbles: true, cancelable: true });
  h.view.element.querySelector('figure')!.dispatchEvent(wheel);
  const position = h.view.element.querySelector<HTMLInputElement>('.piano-roll-position')!;
  assert.equal(wheel.defaultPrevented, true); assert.equal(position.value, '16');
  assert.equal(h.dom.window.document.activeElement, position); assert.equal(h.note(60), null);
  assert.ok(h.note(72));
  position.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  assert.equal(position.value, '0'); assert.ok(h.note(60));
});

test('removing all notes from a full view leaves keyboard focus on the usable Full view control', t => {
  const h = harness(t, { durationBeats: 1, notes: [{ pitch: 60, startTime: 0, duration: 1 }] });
  h.note(60).focus(); h.view.update({ durationBeats: 1, notes: [] });
  assert.equal(h.view.element.querySelector<HTMLButtonElement>('.piano-roll-focus')!.disabled, true);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('.piano-roll-position')!.hidden, true);
  assert.equal(h.dom.window.document.activeElement, h.view.element.querySelector('.piano-roll-full'));
});

test('comparison notes retain the exact before or after focus identity and description across a redraw', t => {
  const data: MidiPianoRollData = { durationBeats: 4, notes: [
    { pitch: 60, startTime: 0, duration: 1, layer: 'before', description: 'Original note: C3, beat 1, length 1' },
    { pitch: 60, startTime: 0, duration: 2, layer: 'after', description: 'Updated note: C3, beat 1, length 2' },
  ] };
  const h = harness(t, data);
  h.view.element.querySelector<SVGElement>('[aria-label="Updated note: C3, beat 1, length 2"]')!.focus();
  h.view.update(JSON.parse(JSON.stringify(data)), false);
  assert.equal(h.dom.window.document.activeElement?.getAttribute('aria-label'), 'Updated note: C3, beat 1, length 2');
});

test('fractional panning displays whole-beat ticks and bounds while retaining exact notes and sub-beat zoom', t => {
  const data = { durationBeats: 32, notes: [{ pitch: 60, startTime: 5.125, duration: .375, velocity: 90 }] };
  const h = harness(t, data);
  const position = h.view.element.querySelector<HTMLInputElement>('.piano-roll-position')!;
  position.value = '5.1057'; position.dispatchEvent(new h.dom.window.Event('input'));
  assert.equal(position.value, '5.1057');
  assert.deepEqual([...h.view.element.querySelectorAll('.piano-roll-beats span')].map(tick => tick.textContent), ['9', '13', '17', '21']);
  assert.equal(h.view.element.querySelector('.piano-roll-scale')!.textContent, 'Beats 6–22 · C3–B3');
  assert.equal(position.getAttribute('aria-valuetext'), 'Beats 6–22');
  assert.equal(h.note(60).getAttribute('aria-label'), 'Pitch C3 (60) · beat 6.125 · length 0.375');
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.refresh();
  assert.equal(h.view.element.querySelector('.piano-roll-scale')!.textContent, '第 6–22 拍 · C3–B3');
  for (let index = 0; index < 6; index++) h.view.element.querySelector<HTMLButtonElement>('.piano-roll-zoom-in')!.click();
  assert.equal(h.view.element.querySelector('.piano-roll-span')!.textContent, '0.25 拍');
  const subdivisions = [...h.view.element.querySelectorAll('.piano-roll-beats span')].map(tick => tick.textContent);
  assert.ok(new Set(subdivisions).size > 1);
  assert.ok(subdivisions.includes('6¼'));
  assert.equal(h.note(60).getAttribute('aria-label'), '音高 C3 (60) · 拍位置 6.125 · 时长 0.375');
  assert.deepEqual(data.notes, [{ pitch: 60, startTime: 5.125, duration: .375, velocity: 90 }]);
});

test('an explicit negative source range stays reachable through pan, Home, End, focus and full view', t => {
  const data: MidiPianoRollData = { durationBeats: 48, range: { start: -8, end: 40 }, notes: [
    { pitch: 60, startTime: -7.5, duration: .25 }, { pitch: 72, startTime: 24, duration: 1 },
  ] };
  const h = harness(t, data);
  const position = h.view.element.querySelector<HTMLInputElement>('.piano-roll-position')!;
  assert.ok(h.note(60), 'The negative source note is initially reachable');
  assert.equal(position.min, '-8'); assert.equal(position.max, '24'); assert.equal(position.value, '-8');
  const key = (key: string) => position.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
  key('End'); assert.equal(position.value, '24'); assert.ok(h.note(72)); assert.equal(h.note(60), null);
  key('Home'); assert.equal(position.value, '-8'); assert.ok(h.note(60));
  key('ArrowRight'); assert.equal(position.value, '-4');
  key('ArrowLeft'); assert.equal(position.value, '-8');
  const figure = h.view.element.querySelector('figure')!;
  figure.dispatchEvent(new h.dom.window.WheelEvent('wheel', { deltaX: 640, bubbles: true, cancelable: true }));
  assert.equal(position.value, '8');
  figure.dispatchEvent(new h.dom.window.WheelEvent('wheel', { deltaX: -1280, bubbles: true, cancelable: true }));
  assert.equal(position.value, '-8'); assert.ok(h.note(60));
  position.value = '-6.75'; position.dispatchEvent(new h.dom.window.Event('input'));
  assert.equal(position.value, '-6.75'); assert.equal(h.note(60), null);
  h.view.element.querySelector<HTMLButtonElement>('.piano-roll-full')!.click();
  assert.equal(position.hidden, true); assert.equal(position.value, '-8');
  assert.ok(h.note(60)); assert.ok(h.note(72));
  h.view.element.querySelector<HTMLButtonElement>('.piano-roll-focus')!.click();
  assert.equal(position.hidden, false); assert.equal(position.value, '-8'); assert.ok(h.note(60));
  assert.deepEqual(data.range, { start: -8, end: 40 });
});

test('a fractional explicit source range fits its entire domain without expanding through zero', t => {
  const h = harness(t, { durationBeats: .125, range: { start: -.25, end: -.125 },
    notes: [{ pitch: 60, startTime: -.25, duration: .125 }] });
  const position = h.view.element.querySelector<HTMLInputElement>('.piano-roll-position')!;
  assert.ok(h.note(60)); assert.equal(position.hidden, true); assert.equal(position.value, '-0.25');
  assert.equal(h.view.element.querySelector<HTMLButtonElement>('.piano-roll-zoom-in')!.disabled, true);
  h.view.element.querySelector<HTMLButtonElement>('.piano-roll-full')!.click();
  assert.equal(position.min, '-0.25'); assert.equal(position.max, '-0.25');
  assert.equal(h.view.element.querySelector('.piano-roll-span')!.textContent, '0.125 beats');
});

test('zoom keeps an isolated note in view and exposes the sub-beat range to the keyboard', t => {
  const h = harness(t, { durationBeats: 32, notes: [{ pitch: 60, startTime: 12, duration: .25 }] });
  const zoom = h.view.element.querySelector<HTMLButtonElement>('.piano-roll-zoom-in')!;
  for (const beats of [8, 4, 2, 1, .5, .25]) {
    zoom.click();
    assert.ok(h.note(60));
    assert.equal(h.view.element.querySelector('.piano-roll-span')!.textContent, beats === 1 ? '1 beat' : beats + ' beats');
  }
  assert.equal(zoom.disabled, true);
  const position = h.view.element.querySelector<HTMLInputElement>('.piano-roll-position')!;
  assert.equal(position.value, '12');
  assert.equal(position.getAttribute('aria-valuetext'), 'Beats 13–13¼');
  assert.equal(h.view.element.querySelector('.piano-roll-scale')!.textContent, 'Beats 13–13¼ · C3–B3');
});

test('one Tab stop follows chronological keyboard navigation, including chords and offscreen notes', t => {
  const h = harness(t, { durationBeats: 48, notes: [60, 52, 70, 67].map((pitch, i) =>
    ({ pitch, startTime: [2, 2, 39, 12][i]!, duration: 1 })) });
  const stops = () => [...h.view.element.querySelectorAll<SVGRectElement>('.piano-roll-note')].filter(note => note.tabIndex === 0);
  const step = (key: string, pitch: number) => {
    h.dom.window.document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
    assert.ok(h.note(pitch));
    assert.equal(h.dom.window.document.activeElement, h.note(pitch));
    assert.deepEqual(stops(), [h.note(pitch)]);
  };
  assert.deepEqual(stops(), [h.note(52)]);
  h.note(52).focus();
  step('ArrowRight', 60);
  step('ArrowRight', 67);
  const old = h.note(67);
  h.view.element.querySelector<HTMLButtonElement>('.piano-roll-zoom-in')!.click();
  assert.equal(h.note(67), old);
  step('ArrowRight', 70);
  step('ArrowLeft', 67);
  step('Home', 52);
  step('End', 70);
  h.view.element.querySelector<HTMLButtonElement>('.piano-roll-full')!.click();
  assert.deepEqual(stops(), [h.note(70)]);
});
