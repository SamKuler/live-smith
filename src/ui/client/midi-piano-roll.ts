import type { MidiNotationTiming } from "../../attachments/midi-notation.js";

export interface PianoRollNote {
  pitch: number;
  startTime: number;
  duration: number;
  velocity?: number;
  muted?: boolean;
  layer?: "before" | "after";
  description?: string;
}
export interface MidiPianoRollData {
  notes: readonly PianoRollNote[];
  durationBeats: number;
  /** Explicit source beat domain; omitted callers retain 0..durationBeats. */
  range?: { start: number; end: number };
  notationTiming?: MidiNotationTiming;
  sourceTrackIndex?: number;
  /** Fix comparison views to the same pitch domain while their visible notes change. */
  pitchRange?: { low: number; high: number };
}

interface MidiScale { low: number; high: number }
function midiScale(midi: MidiPianoRollData): MidiScale {
  let low = 127, high = 0;
  for (const note of midi.notes) { low = Math.min(low, note.pitch); high = Math.max(high, note.pitch); }
  if (midi.pitchRange) ({ low, high } = midi.pitchRange);
  return { low: low > high ? 60 : Math.floor(low / 12) * 12,
    high: low > high ? 71 : Math.min(127, Math.ceil((high + 1) / 12) * 12 - 1) };
}
export function isMidiBlackKey(pitch: number): boolean {
  return [1, 3, 6, 8, 10].includes(pitch % 12);
}
export function midiNoteName(pitch: number, middleCOctave = 3): string {
  return `${["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][pitch % 12]}${Math.floor((pitch - 60) / 12) + middleCOctave}`;
}

const ns = "http://www.w3.org/2000/svg";
function node<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, number | string>, text?: string) {
  const element = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}

function drawKeyboard(keyboard: HTMLElement, rows: SVGGElement, scale: MidiScale, height: number, row: number) {
  const y = (pitch: number) => (scale.high - pitch) * row;
  const naturalPitches: number[] = [];
  keyboard.replaceChildren(); rows.replaceChildren();
  for (let pitch = scale.high; pitch >= scale.low; pitch--) {
    if (!isMidiBlackKey(pitch)) naturalPitches.push(pitch);
    rows.append(node("rect", { x: 0, y: y(pitch), width: 640, height: row,
      class: isMidiBlackKey(pitch) ? "piano-roll-row accidental" : "piano-roll-row" }));
    if (pitch % 12 === 0) rows.append(node("line", { x1: 0, x2: 640, y1: y(pitch) + row, y2: y(pitch) + row, class: "piano-roll-grid" }));
  }
  for (const [index, pitch] of naturalPitches.entries()) {
    const top = index === 0 ? 0 : (y(naturalPitches[index - 1]!) + y(pitch) + row) / 2;
    const bottom = index === naturalPitches.length - 1 ? height : (y(pitch) + y(naturalPitches[index + 1]!) + row) / 2;
    const key = document.createElement("span"); key.className = "piano-roll-key";
    key.style.top = `${top / height * 100}%`; key.style.height = `${(bottom - top) / height * 100}%`;
    key.title = `${midiNoteName(pitch)} (${pitch})`;
    if (pitch % 12 === 0) key.textContent = midiNoteName(pitch);
    keyboard.append(key);
  }
  for (let pitch = scale.high; pitch >= scale.low; pitch--) {
    if (!isMidiBlackKey(pitch)) continue;
    const key = document.createElement("span"); key.className = "piano-roll-key accidental";
    key.style.top = `${y(pitch) / height * 100}%`; key.style.height = `${row / height * 100}%`;
    key.title = `${midiNoteName(pitch)} (${pitch})`; keyboard.append(key);
  }
}

function beatLabel(value: number, span: number): string {
  if (span > 1) return String(Math.round(value));
  // Format detail views in fractions of a beat without assuming a time signature.
  if (span < .125) return String(Number(value.toPrecision(8)));
  const units = Math.round(Math.abs(value) * 16);
  const whole = Math.floor(units / 16), part = units % 16;
  if (part === 0) return String(value < 0 ? -whole : whole);
  const fraction = part % 2 ? (whole ? " " : "") + part + "/16"
    : ["", "⅛", "¼", "⅜", "½", "⅝", "¾", "⅞"][part / 2];
  return (value < 0 ? "−" : "") + (whole || "") + fraction;
}

/** A read-only note viewport. Callers supply notes and presentation labels, not host or storage services. */
export function createMidiPianoRoll(input: { id: string; label(): string; focusLabel?(): string }) {
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values)
    ?? Object.entries(values ?? {}).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), text);
  const root = document.createElement("div"); root.className = "midi-piano-roll";
  const controls = document.createElement("div"); controls.className = "piano-roll-controls";
  const makeButton = (className: string, action: () => void) => {
    const button = document.createElement("button"); button.type = "button";
    button.className = `secondary ${className}`; button.addEventListener("click", action); return button;
  };
  const zoomOut = makeButton("piano-roll-zoom-out", () => zoom(span * 2)); zoomOut.textContent = "−";
  const zoomIn = makeButton("piano-roll-zoom-in", () => zoom(span / 2)); zoomIn.textContent = "+";
  const width = document.createElement("output"); width.className = "piano-roll-span";
  const focus = makeButton("piano-roll-focus", () => { focusNotes(); render(); });
  const full = makeButton("piano-roll-full", () => { start = domainStart(); span = total(); render(); });
  const zoomControls = document.createElement("div");
  const viewControls = document.createElement("div");
  zoomControls.append(zoomOut, width, zoomIn);
  viewControls.append(focus, full);
  controls.append(zoomControls, viewControls);
  const figure = document.createElement("figure"); figure.className = "piano-roll-chart";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.id = input.id; svg.classList.add("piano-roll-canvas"); svg.setAttribute("role", "group");
  svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("aria-describedby", `${input.id}-scale`);
  figure.append(svg);
  const position = document.createElement("input"); position.type = "range"; position.className = "piano-roll-position";
  position.min = "0"; position.step = "any"; position.setAttribute("aria-controls", input.id);
  root.append(controls, figure, position);
  let data: MidiPianoRollData | undefined;
  let start = 0;
  let span = 1;
  const domainStart = () => data?.range?.start ?? 0;
  const domainEnd = () => data?.range?.end ?? Math.max(1, data?.durationBeats ?? 1);
  const total = () => domainEnd() - domainStart();
  const clamp = () => { span = Math.min(total(), Math.max(.25, span)); start = Math.max(domainStart(), Math.min(domainEnd() - span, start)); };
  const rows = node("g", {}), grid = node("g", {}), notes = node("g", {});
  svg.append(rows, grid, notes);
  const keyboard = document.createElement("div"); keyboard.className = "piano-roll-keyboard"; keyboard.setAttribute("aria-hidden", "true");
  const ticks = document.createElement("div"); ticks.className = "piano-roll-beats";
  const caption = document.createElement("figcaption"); caption.className = "piano-roll-scale"; caption.id = input.id + "-scale";
  figure.append(keyboard, ticks, caption);
  const visible = new Map<number, SVGRectElement>();
  let scale: MidiScale, row: number, height: number, order: number[] = [];
  let active: number | undefined;
  let entry: SVGRectElement | undefined;
  function setEntry(rect: SVGRectElement | undefined) {
    if (entry === rect) return;
    if (entry) entry.tabIndex = -1;
    entry = rect;
    if (entry) entry.tabIndex = 0;
  }
  let language = "";
  let number: Intl.NumberFormat;

  function focusNotes() {
    active = undefined;
    span = Math.min(total(), 16);
    const first = order.length ? data!.notes[order[0]!]!.startTime : undefined;
    start = first === undefined ? domainStart() : Math.floor((first - span / 8) * 4) / 4;
  }

  function renderGrid() {
    ticks.replaceChildren(); grid.replaceChildren();
    const step = 2 ** Math.ceil(Math.log2(span / 4));
    const major = span > 1 ? Math.max(1, step) : span >= .25 ? Math.max(.125, step) : step;
    const minor = span > 1 ? major / 4 : step;
    const first = Math.ceil(start / minor) * minor;
    for (let i = 0; i <= (start + span - first) / minor; i++) {
      const beat = first + i * minor, x = (beat - start) / span * 640;
      const strong = beat % major === 0;
      grid.append(node("line", { x1: x, x2: x, y1: 0, y2: height, class: strong ? "piano-roll-grid" : "piano-roll-grid minor" }));
      if (!strong) continue;
      const label = document.createElement("span");
      label.textContent = beatLabel(beat + 1, span);
      label.style.left = x / 640 * 100 + "%";
      label.style.transform = `translateX(${x < 40 ? 0 : x > 600 ? -100 : -50}%)`;
      ticks.append(label);
    }
  }

  function createNote(note: PianoRollNote, index: number) {
    const description = note.description ?? t("Pitch {pitch} · beat {beat} · length {length}", {
      pitch: midiNoteName(note.pitch) + " (" + note.pitch + ")", beat: number.format(note.startTime + 1), length: number.format(note.duration),
    });
    const rectangle = node("rect", {
      y: (scale.high - note.pitch + .1) * row, height: Math.max(1, row * .8), rx: 1,
      class: "piano-roll-note" + (note.layer ? " " + note.layer : ""), "data-pitch": note.pitch,
      role: "img", tabindex: -1, "aria-label": description, "data-index": index,
      "data-note-key": JSON.stringify([index, note.pitch, note.startTime, note.duration, note.layer ?? null]),
    });
    rectangle.style.opacity = String(note.muted ? .25 : note.velocity === undefined ? .8 : .3 + note.velocity / 127 * .7);
    rectangle.append(node("title", {}, description));
    return rectangle;
  }

  function renderNotes() {
    const end = start + span;
    // Keep source order (including comparison layers) while reusing notes that stay in view.
    let next = notes.firstElementChild;
    for (const [index, note] of data!.notes.entries()) {
      const left = Math.max(start, note.startTime), right = Math.min(end, note.startTime + note.duration);
      let rect = visible.get(index);
      if (right <= left) {
        if (rect) {
          if (rect === next) next = rect.nextElementSibling;
          rect.remove(); visible.delete(index);
        }
        continue;
      }
      if (!rect) {
        rect = createNote(note, index);
        notes.insertBefore(rect, next);
        visible.set(index, rect);
      } else next = rect.nextElementSibling;
      const onset = (left - start) / span * 640;
      const length = Math.min(640 - onset, Math.max(1, (right - left) / span * 640));
      rect.setAttribute("x", String(onset));
      if (rect.getAttribute("width") !== String(length)) {
        rect.setAttribute("width", String(length));
        rect.setAttribute("stroke-width", String(Math.min(2.5, length * .4)));
      }
    }
    if (active !== undefined && !visible.has(active)) active = undefined;
    const first = active ?? order.find(i => visible.has(i));
    setEntry(first === undefined ? undefined : visible.get(first));
  }

  function render(rebuild = false) {
    if (!data) return;
    const focused = notes.contains(document.activeElement) ? document.activeElement?.getAttribute("data-note-key") : null;
    if (rebuild || language !== document.documentElement.lang) {
      language = document.documentElement.lang;
      number = new Intl.NumberFormat(language || undefined, { maximumSignificantDigits: 5 });
      scale = midiScale(data);
      const count = scale.high - scale.low + 1;
      height = Math.max(144, Math.min(288, count * 8)); row = height / count;
      figure.style.setProperty("--piano-roll-height", height + "px");
      svg.setAttribute("viewBox", "0 0 640 " + height);
      drawKeyboard(keyboard, rows, scale, height, row);
      visible.clear(); notes.replaceChildren();
    }
    clamp();
    const bounds = { start: beatLabel(start + 1, span), end: beatLabel(start + span + 1, span) };
    svg.setAttribute("aria-label", input.label());
    position.min = String(domainStart()); position.max = String(domainEnd() - span); position.value = String(start); position.hidden = span >= total();
    position.style.setProperty("--piano-roll-thumb-width", `${span / total() * 100}%`);
    position.setAttribute("aria-label", t("Scroll MIDI timeline")); position.setAttribute("aria-valuetext", t("Beats {start}–{end}", bounds));
    width.textContent = t(span === 1 ? "{beats} beat" : "{beats} beats", { beats: String(Number(span.toFixed(4))) });
    zoomOut.disabled = span >= total(); zoomIn.disabled = span <= .25;
    zoomOut.setAttribute("aria-label", t("Zoom out")); zoomOut.title = t("Zoom out");
    zoomIn.setAttribute("aria-label", t("Zoom in")); zoomIn.title = t("Zoom in");
    focus.textContent = input.focusLabel?.() ?? t("Focus notes"); focus.disabled = data.notes.length === 0;
    full.textContent = t("Full view");
    renderGrid(); renderNotes();
    caption.textContent = t("Beats {start}–{end} · {low}–{high}", {
      ...bounds, low: midiNoteName(scale.low), high: midiNoteName(scale.high),
    });
    if (focused && !notes.contains(document.activeElement)) {
      const replacement = active === undefined ? undefined : visible.get(active);
      if (replacement?.dataset.noteKey === focused) replacement.focus({ preventScroll: true });
      else (!position.hidden ? position : !focus.disabled ? focus : full).focus({ preventScroll: true });
    }
  }

  notes.addEventListener("focusin", event => {
    const rect = event.target as SVGRectElement;
    active = Number(rect.dataset.index);
    setEntry(rect);
  });
  notes.addEventListener("keydown", event => {
    if (event.altKey || event.metaKey || event.ctrlKey || active === undefined) return;
    const i = order.indexOf(active);
    const target = event.key === "Home" ? order[0] : event.key === "End" ? order.at(-1)
      : event.key === "ArrowRight" || event.key === "ArrowUp" ? order[i + 1]
      : event.key === "ArrowLeft" || event.key === "ArrowDown" ? order[i - 1] : undefined;
    if (target === undefined) return;
    event.preventDefault(); event.stopPropagation();
    if (!visible.has(target)) pan(data!.notes[target]!.startTime - span / 2);
    visible.get(target)?.focus({ preventScroll: true });
  });

  function zoom(nextSpan: number) {
    if (!data) return;
    const center = start + span / 2;
    let anchor = center, distance = Infinity;
    for (const index of visible.keys()) {
      const note = data.notes[index]!;
      const mid = (Math.max(note.startTime, start) + Math.min(note.startTime + note.duration, start + span)) / 2;
      if (index === active) { anchor = mid; break; }
      if (nextSpan < span && Math.abs(mid - center) < distance) {
        distance = Math.abs(mid - center); anchor = mid;
      }
    }
    span = Math.min(total(), Math.max(.25, nextSpan));
    start = anchor - span / 2;
    render();
  }
  function pan(nextStart: number) { start = nextStart; render(); }
  position.addEventListener("input", () => pan(Number(position.value)));
  position.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    pan(event.key === "Home" ? domainStart() : event.key === "End" ? domainEnd() - span : start + (event.key === "ArrowLeft" ? -1 : 1) * span / 4);
  });
  figure.addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.metaKey || span >= total()) return;
    const delta = event.deltaX || (event.shiftKey ? event.deltaY : 0);
    if (!delta) return;
    const pixels = event.deltaMode === 1 ? delta * 16 : event.deltaMode === 2 ? delta * (svg.clientWidth || 640) : delta;
    event.preventDefault(); pan(start + pixels / (svg.clientWidth || 640) * span);
  }, { passive: false });
  return {
    element: root,
    refresh: () => render(true),
    update(value: MidiPianoRollData, resetView = false) {
      const reset = !data || resetView;
      data = value;
      order = value.notes.map((_, i) => i).sort((a, b) =>
        value.notes[a]!.startTime - value.notes[b]!.startTime || value.notes[a]!.pitch - value.notes[b]!.pitch);
      if (reset) focusNotes();
      render(true);
    },
  };
}
