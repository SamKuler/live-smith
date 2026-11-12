import assert from "node:assert/strict";
import test from "node:test";
import * as esbuild from "esbuild";
import { JSDOM } from "jsdom";
import type * as GuitarViews from "../../../src/ui/client/midi-guitar-views.js";
import type { MidiPianoRollData } from "../../../src/ui/client/midi-piano-roll.js";

const bundle = (await esbuild.build({ entryPoints: ["src/ui/client/midi-guitar-views.ts"], bundle: true,
  platform: "browser", format: "iife", globalName: "GuitarViews", write: false })).outputFiles[0]!.text;
function harness(t: test.TestContext) {
  const dom = new JSDOM("<!doctype html><html lang='en'><body></body></html>", { runScripts: "outside-only" });
  dom.window.eval(`${bundle}\nglobalThis.GuitarViews = GuitarViews;`);
  t.after(() => dom.window.close());
  const factories = (dom.window as unknown as { GuitarViews: typeof GuitarViews }).GuitarViews;
  const mount = (kind: "createGuitarFretboard", data: MidiPianoRollData) => {
    const view = factories[kind]({ id: kind, label: () => "Phrase" });
    dom.window.document.body.append(view.element); view.update(data);
    t.after(() => view.dispose()); return view;
  };
  const input = (element: HTMLInputElement, value: string, type = "change") => {
    element.value = value; element.dispatchEvent(new dom.window.Event(type, { bubbles: true }));
  };
  return { dom, mount, input };
}
const openChord: MidiPianoRollData = { durationBeats: 4,
  notes: [40, 45, 50, 55, 59, 64].map(pitch => ({ pitch, startTime: 0, duration: 2 })) };
function positions(root: HTMLElement) {
  return [...root.querySelectorAll<SVGGElement>("g[data-string]")]
    .map(note => [Number(note.dataset.pitch), Number(note.dataset.string), Number(note.dataset.fret)]).sort((a, b) => a[0]! - b[0]!);
}

test("fretboard shows the six-string open chord and leaves input untouched", t => {
  const h = harness(t);
  const source = JSON.stringify(openChord);
  const fretboard = h.mount("createGuitarFretboard", openChord);
  const expected = [[40, 6, 0], [45, 5, 0], [50, 4, 0], [55, 3, 0], [59, 2, 0], [64, 1, 0]];
  assert.deepEqual(positions(fretboard.element), expected);
  assert.equal(JSON.stringify(openChord), source);
  assert.equal(fretboard.element.querySelector(".guitar-unassigned")!.hasAttribute("hidden"), true);
});

test("fretboard shows fretted notes through fret 24 using Live octave names", t => {
  const h = harness(t);
  const data = { durationBeats: 2, notes: [{ pitch: 60, startTime: 0, duration: 1 }, { pitch: 88, startTime: 1, duration: 1 }] };
  const fretboard = h.mount("createGuitarFretboard", data);
  assert.deepEqual(positions(fretboard.element), [[60, 2, 1]]);
  assert.match(fretboard.element.querySelector("g[data-pitch]")!.getAttribute("aria-label")!, /C3/);
  fretboard.element.querySelectorAll<HTMLButtonElement>("button")[1]!.click();
  assert.deepEqual(positions(fretboard.element), [[88, 1, 24]]);
});

test("fretboard includes onset, excludes note end and navigates distinct note events", t => {
  const h = harness(t);
  const view = h.mount("createGuitarFretboard", { durationBeats: 8, notes: [
    { pitch: 40, startTime: 2, duration: 1 }, { pitch: 45, startTime: 3, duration: .5 },
  ] });
  const beat = view.element.querySelector<HTMLInputElement>("input[type=number]")!;
  const [previous, next] = view.element.querySelectorAll<HTMLButtonElement>("button");
  assert.equal(beat.value, "3"); assert.equal(previous!.disabled, true);
  assert.deepEqual(positions(view.element), [[40, 6, 0]]);
  next!.click(); assert.equal(beat.value, "4");
  assert.deepEqual(positions(view.element), [[45, 5, 0]]); assert.equal(next!.disabled, true);
  previous!.click(); assert.equal(beat.value, "3");
  h.input(beat, "3.999"); assert.deepEqual(positions(view.element), [[40, 6, 0]]);
  h.input(beat, "4.5"); assert.deepEqual(positions(view.element), []);
  const slider = view.element.querySelector<HTMLInputElement>("input[type=range]")!;
  h.input(slider, "4", "input"); assert.deepEqual(positions(view.element), [[45, 5, 0]]);
});

test("comparison updates preserve selected beat, clamp it to duration and honor explicit reset", t => {
  const h = harness(t);
  const view = h.mount("createGuitarFretboard", { durationBeats: 12, notes: [{ pitch: 40, startTime: 4, duration: 6 }] });
  const beat = view.element.querySelector<HTMLInputElement>("input[type=number]")!;
  h.input(beat, "8.5");
  view.element.hidden = true;
  view.update({ durationBeats: 10, notes: [{ pitch: 45, startTime: 0, duration: 10 }] }, false);
  assert.equal(beat.value, "8.5"); assert.equal(view.element.hidden, true);
  assert.deepEqual(positions(view.element), [[45, 5, 0]]);
  view.update({ durationBeats: 2, notes: [{ pitch: 40, startTime: 1, duration: 1 }] }, false);
  assert.equal(beat.value, "3"); assert.deepEqual(positions(view.element), []);
  view.update({ durationBeats: 2, notes: [{ pitch: 40, startTime: 1, duration: 1 }] }, true);
  assert.equal(beat.value, "2"); assert.deepEqual(positions(view.element), [[40, 6, 0]]);
});

test("fretboard exposes out-of-range and occupied-string notes instead of dropping them", t => {
  const h = harness(t);
  const data = { ...openChord, notes: [...openChord.notes, { pitch: 64, startTime: 0, duration: 2 }, { pitch: 39, startTime: 0, duration: 2 }] };
  const fretboard = h.mount("createGuitarFretboard", data);
  const status = fretboard.element.querySelector<HTMLElement>(".guitar-unassigned")!;
  assert.equal(status.hidden, false);
  assert.match(status.textContent!, /D♯1.*Outside guitar range/);
  assert.match(status.textContent!, /E3.*All available strings occupied/);
});

test("dense unassigned notes keep bounded summaries", t => {
  const h = harness(t);
  const data = { durationBeats: 4, notes: Array.from({ length: 64 }, () => ({ pitch: 39, startTime: 0, duration: 2 })) };
  const fretboard = h.mount("createGuitarFretboard", data);
  const feedback = fretboard.element.querySelector(".guitar-unassigned")!;
  assert.match(feedback.textContent!, /64 unassigned notes/);
  assert.match(feedback.textContent!, /60 more notes/);
  assert.equal(feedback.querySelectorAll("span[title]").length, 4);
});

test("empty data disables beat navigation and fretboard can recover and dispose", t => {
  const h = harness(t);
  const view = h.mount("createGuitarFretboard", { durationBeats: 0, notes: [] });
  assert.ok([...view.element.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button,input")].every(control => control.disabled));
  assert.equal(view.element.querySelectorAll("g[data-pitch]").length, 0);
  view.update(openChord); assert.deepEqual(positions(view.element), [[40, 6, 0], [45, 5, 0], [50, 4, 0], [55, 3, 0], [59, 2, 0], [64, 1, 0]]);
  view.dispose(); view.update(openChord); assert.equal(view.element.childElementCount, 0);
});

test("fretboard follows offscreen fingers inside its own scroll container and keeps a visible manual viewport", t => {
  const h = harness(t);
  const data = { durationBeats: 4, notes: [{ pitch: 40, startTime: 0, duration: 1 }, { pitch: 88, startTime: 1, duration: 1 }] };
  const view = h.mount("createGuitarFretboard", data);
  const scroll = view.element.querySelector<HTMLElement>(".guitar-fretboard-scroll")!;
  Object.defineProperty(scroll, "clientWidth", { get: () => 480 });
  h.dom.window.document.documentElement.scrollLeft = 17;
  h.dom.window.document.body.scrollLeft = 23;
  view.element.querySelectorAll<HTMLButtonElement>("button")[1]!.click();
  const highFinger = view.element.querySelector<SVGCircleElement>("g[data-pitch] circle")!;
  const highX = Number(highFinger.getAttribute("cx"));
  const radius = Number(highFinger.getAttribute('r'));
  assert.ok(scroll.scrollLeft > 0);
  assert.ok(highX - radius >= scroll.scrollLeft && highX + radius <= scroll.scrollLeft + scroll.clientWidth);
  assert.equal(h.dom.window.document.documentElement.scrollLeft, 17);
  assert.equal(h.dom.window.document.body.scrollLeft, 23);
  const manualLeft = highX + radius - scroll.clientWidth;
  scroll.scrollLeft = manualLeft;
  view.update(data, false); assert.equal(scroll.scrollLeft, manualLeft);
  view.element.querySelectorAll<HTMLButtonElement>("button")[0]!.click();
  const lowX = Number(view.element.querySelector("g[data-pitch] circle")!.getAttribute("cx"));
  assert.ok(lowX - radius >= scroll.scrollLeft && lowX + radius <= scroll.scrollLeft + scroll.clientWidth);
  view.update({ durationBeats: 2, notes: [{ pitch: 40, startTime: 0, duration: 1 }, { pitch: 88, startTime: 0, duration: 1 }] });
  assert.ok(lowX - radius >= scroll.scrollLeft && lowX + radius <= scroll.scrollLeft + scroll.clientWidth);
});

test("fretboard fulfills a pending reveal after sizing and preserves manual scrolling until a new reset", t => {
  const h = harness(t);
  let callback: (() => void) | undefined, observed: Element | undefined, disconnects = 0;
  Object.defineProperty(h.dom.window, "ResizeObserver", { value: class {
    constructor(refresh: () => void) { callback = refresh; }
    observe(element: Element) { observed = element; }
    disconnect() { disconnects += 1; }
  } });
  const data = { durationBeats: 2, notes: [{ pitch: 88, startTime: 0, duration: 1 }] };
  const view = h.mount("createGuitarFretboard", data);
  const scroll = view.element.querySelector<HTMLElement>(".guitar-fretboard-scroll")!;
  let width = 520;
  Object.defineProperty(scroll, "clientWidth", { get: () => width });
  assert.equal(observed, scroll);
  callback!(); assert.ok(scroll.scrollLeft > 0);
  scroll.scrollLeft = 0;
  callback!(); assert.equal(scroll.scrollLeft, 0, "height-only resize keeps manual scrolling");
  width = 400;
  callback!(); assert.equal(scroll.scrollLeft, 0);
  width = 0; callback!();
  width = 480; scroll.scrollLeft = 0; callback!(); assert.equal(scroll.scrollLeft, 0);
  width = 0; view.update(data, true);
  width = 480; callback!(); assert.ok(scroll.scrollLeft > 0);
  view.dispose(); assert.equal(disconnects, 1);
  width = 300; scroll.scrollLeft = 0; callback!(); assert.equal(scroll.scrollLeft, 0);
});

test('fretboard retains the focused note through data and locale refreshes', t => {
  const h = harness(t);
  const data = { durationBeats: 4, notes: [{ pitch: 60, startTime: 0, duration: 2 }, { pitch: 64, startTime: 0, duration: 2 }] };
  const view = h.mount("createGuitarFretboard", data);
  const finger = view.element.querySelector<SVGElement>('g[data-pitch]')!;
  finger.focus(); assert.equal(h.dom.window.document.activeElement, finger);
  view.update({ ...data, notes: data.notes.map(note => ({ ...note })).reverse() }, false);
  assert.equal(h.dom.window.document.activeElement?.getAttribute('data-pitch'), '60');
  assert.ok(view.element.contains(h.dom.window.document.activeElement));
  Object.defineProperty(h.dom.window, 'LiveSmithI18n', { value: { t: (text: string) => `Localized ${text}` } });
  view.update(data, false);
  assert.equal(h.dom.window.document.activeElement?.getAttribute('data-pitch'), '60');
  assert.ok(h.dom.window.document.activeElement?.getAttribute('aria-label')?.startsWith('Localized '));
  const external = h.dom.window.document.createElement('button'); h.dom.window.document.body.append(external); external.focus();
  view.update(data, false); assert.equal(h.dom.window.document.activeElement, external);
});

test("fretboard returns a disappearing note's focus to an operable local control", t => {
  const h = harness(t);
  const view = h.mount("createGuitarFretboard", { durationBeats: 32, notes: [{ pitch: 40, startTime: 0, duration: 1 }] });
  view.element.querySelector<SVGElement>('g[data-pitch]')!.focus();
  h.input(view.element.querySelector<HTMLInputElement>('input[type=number]')!, '3');
  assert.ok(view.element.contains(h.dom.window.document.activeElement));
  assert.equal(h.dom.window.document.activeElement, view.element.querySelector('.guitar-fretboard-scroll'));
});

test('fretboard preserves an offscreen manual viewport through refresh, hidden visibility and resize until explicit navigation', t => {
  const h = harness(t);
  let resized: (() => void) | undefined;
  Object.defineProperty(h.dom.window, 'ResizeObserver', { value: class {
    constructor(callback: () => void) { resized = callback; }
    observe() {}
    disconnect() {}
  } });
  const data = { durationBeats: 4, notes: [{ pitch: 60, startTime: 0, duration: 1 }, { pitch: 88, startTime: 1, duration: 1 }] };
  const view = h.mount('createGuitarFretboard', data);
  const scroll = view.element.querySelector<HTMLElement>('.guitar-fretboard-scroll')!;
  let width = 300;
  Object.defineProperty(scroll, 'clientWidth', { get: () => width });
  resized!();
  scroll.scrollLeft = 700; scroll.dispatchEvent(new h.dom.window.Event('scroll'));
  view.update(data, false); assert.equal(scroll.scrollLeft, 700);
  view.element.hidden = true; width = 0; resized!(); view.update(data, false);
  view.element.hidden = false; width = 300; view.update(data, false); resized!();
  assert.equal(scroll.scrollLeft, 700);
  width = 280; resized!(); assert.equal(scroll.scrollLeft, 700);
  view.update(data, true); assert.ok(scroll.scrollLeft < 700);
  view.element.querySelectorAll<HTMLButtonElement>('button')[1]!.click();
  assert.ok(scroll.scrollLeft > 700);
  h.input(view.element.querySelector<HTMLInputElement>('input[type=number]')!, '1');
  assert.ok(scroll.scrollLeft < 700);
  scroll.scrollLeft = 0;
  h.input(view.element.querySelector<HTMLInputElement>('input[type=range]')!, '2', 'input');
  assert.ok(scroll.scrollLeft > 700);
});
