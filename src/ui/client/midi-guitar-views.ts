import { GUITAR_MAX_FRET, GUITAR_OPEN_PITCHES, mapGuitarNotes, type GuitarMappedNote } from "./guitar-note-mapping.js";
import { createMidiTimeline, midiNoteName, type MidiPianoRollData } from "./midi-piano-roll.js";

type Translate = (text: string, values?: Record<string, string>) => string;
interface GuitarViewInput { id: string; label(): string }
const tuning = ["E", "B", "G", "D", "A", "E"];
const reference = "Standard tuning · fingering reference";
const translate: Translate = (text, values) => window.LiveSmithI18n?.t(text, values)
  ?? Object.entries(values ?? {}).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), text);
const number = (value: number) => new Intl.NumberFormat(document.documentElement.lang || undefined,
  { maximumFractionDigits: 4 }).format(value);
function svgNode(tag: string, attributes: Record<string, number | string>, text?: string) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}
function stringLabel(string: number, y: number) {
  const label = document.createElement('span'); label.className = 'guitar-string-label'; label.style.top = `${y}px`;
  const index = document.createElement('span'); index.className = 'guitar-string-index'; index.textContent = String(string);
  const pitch = document.createElement('span'); pitch.textContent = tuning[string - 1]!;
  label.append(index, pitch); label.title = `${string} · ${midiNoteName(GUITAR_OPEN_PITCHES[string - 1]!)}`;
  return label;
}
function navigationIcon(direction: 'previous' | 'next') {
  const icon = svgNode('svg', { viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': 'true', fill: 'none' });
  icon.append(svgNode('path', { d: direction === 'previous' ? 'm14 6-6 6 6 6' : 'm10 6 6 6-6 6',
    stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return icon;
}
function noteLabel(mapped: GuitarMappedNote, t: Translate): string {
  const location = "position" in mapped
    ? t("String {string} · fret {fret}", { string: String(mapped.position.string), fret: String(mapped.position.fret) })
    : t(mapped.reason === "range" ? "Outside guitar range" : "All available strings occupied");
  return t("{pitch} · {position} · beat {beat} · length {length}", {
    pitch: midiNoteName(mapped.note.pitch), position: location,
    beat: number(mapped.note.startTime + 1), length: number(mapped.note.duration),
  });
}
function noteKeys(mapped: GuitarMappedNote[]): string[] {
  const occurrences = new Map<string, number>();
  return mapped.map(({ note }) => {
    const semantic = JSON.stringify([note.pitch, note.startTime, note.duration]);
    const occurrence = occurrences.get(semantic) ?? 0;
    occurrences.set(semantic, occurrence + 1);
    return `${semantic}:${occurrence}`;
  });
}
function focusedNote(svg: Element): string | undefined {
  const active = document.activeElement;
  return active && svg.contains(active) ? active.getAttribute('data-note-key') ?? undefined : undefined;
}
function restoreNoteFocus(svg: Element, key: string | undefined, fallback: HTMLElement) {
  if (key === undefined) return;
  const note = [...svg.querySelectorAll<SVGElement>('g[data-note-key]')].find(element => element.getAttribute('data-note-key') === key);
  (note ?? fallback).focus({ preventScroll: true });
}

/** A beat-selected, read-only standard guitar fingering reference. */
export function createGuitarFretboard(input: GuitarViewInput) {
  const root = document.createElement("div"); root.className = "guitar-fretboard";
  const controls = document.createElement("div"); controls.className = "piano-roll-controls guitar-beat-controls";
  const previous = document.createElement("button"); previous.type = "button"; previous.className = "secondary";
  const next = document.createElement("button"); next.type = "button"; next.className = "secondary";
  previous.append(navigationIcon('previous')); next.append(navigationIcon('next'));
  const beatLabel = document.createElement("label"); beatLabel.className = "guitar-beat-label";
  const beatText = document.createElement("span");
  const beatInput = document.createElement("input"); beatInput.type = "number"; beatInput.min = "1"; beatInput.step = "any";
  beatInput.setAttribute("aria-controls", input.id); beatLabel.append(beatText, beatInput);
  const slider = document.createElement("input"); slider.type = "range"; slider.min = "1"; slider.step = "any";
  slider.className = "guitar-beat-position"; slider.setAttribute("aria-controls", input.id);
  controls.append(previous, beatLabel, next, slider);
  const figure = document.createElement("figure"); figure.className = "guitar-fretboard-figure";
  const neck = document.createElement('div'); neck.className = 'guitar-neck';
  const strings = document.createElement('div'); strings.className = 'guitar-string-labels'; strings.setAttribute('aria-hidden', 'true');
  const scroll = document.createElement("div"); scroll.className = "guitar-fretboard-scroll"; scroll.tabIndex = 0;
  const svg = svgNode("svg", { id: input.id, viewBox: "0 0 1032 208", role: "img", "aria-describedby": `${input.id}-caption` });
  scroll.append(svg);
  const caption = document.createElement("figcaption"); caption.id = `${input.id}-caption`;
  caption.className = "piano-roll-scale";
  neck.append(strings, scroll); figure.append(neck, caption);
  const unavailable = document.createElement("p"); unavailable.className = "guitar-unassigned";
  unavailable.setAttribute("role", "status");
  root.append(controls, figure, unavailable);
  let data: MidiPianoRollData | undefined;
  let mapped: GuitarMappedNote[] = [];
  let keys: string[] = [];
  let events: number[] = [];
  let beat = 0;
  let disposed = false;
  let activeFrets: number[] = [];
  let pendingReveal = false;
  const fretBoundary = (fret: number) => 36 + 972 * (1 - 2 ** (-fret / 12)) / .75;
  const fretX = (fret: number) => fret === 0 ? 14 : (fretBoundary(fret - 1) + fretBoundary(fret)) / 2;
  const fingerRadius = 11;
  function revealActiveNotes() {
    if (disposed || !pendingReveal) return;
    if (activeFrets.length === 0) { pendingReveal = false; return; }
    const width = scroll.clientWidth;
    if (width <= 0) return;
    pendingReveal = false;
    const left = fretX(Math.min(...activeFrets)) - fingerRadius;
    const right = fretX(Math.max(...activeFrets)) + fingerRadius;
    const current = scroll.scrollLeft;
    if (left >= current && right <= current + width) return;
    scroll.scrollLeft = Math.max(0, right - left > width || left < current ? left : right - width);
  }
  const endBeat = () => Math.max(0, data?.durationBeats ?? 0);
  const previousBeat = () => events.findLast(value => value < beat);
  const nextBeat = () => events.find(value => value > beat);
  function render(reveal = false) {
    if (!data || disposed) return;
    const focus = focusedNote(svg);
    if (reveal) pendingReveal = true;
    beat = Math.max(0, Math.min(endBeat(), beat));
    previous.title = translate("Previous notes"); next.title = translate("Next notes");
    previous.setAttribute('aria-label', previous.title); next.setAttribute('aria-label', next.title);
    previous.disabled = previousBeat() === undefined; next.disabled = nextBeat() === undefined;
    beatText.textContent = translate("Beat");
    beatInput.setAttribute("aria-label", translate("Beat")); slider.setAttribute("aria-label", translate("Beat"));
    for (const control of [beatInput, slider]) {
      control.max = String(endBeat() + 1); control.value = String(beat + 1); control.disabled = data.notes.length === 0;
    }
    slider.setAttribute("aria-valuetext", translate("Beat {beat}", { beat: number(beat + 1) }));
    svg.setAttribute("aria-label", `${input.label()} · ${translate("Beat {beat}", { beat: number(beat + 1) })}`);
    scroll.setAttribute("aria-label", translate("Guitar fretboard"));
    caption.textContent = translate(reference);
    svg.replaceChildren(); strings.replaceChildren();
    svg.append(svgNode('rect', { x: 36, y: 40, width: 972, height: 144, rx: 3, class: 'guitar-neck-surface' }));
    for (let fret = 0; fret <= GUITAR_MAX_FRET; fret += 1) {
      const x = fretX(fret);
      svg.append(svgNode("text", { x, y: 24, class: "guitar-fret-number", "text-anchor": "middle" }, String(fret)));
      if (fret > 0) svg.append(svgNode("line", { x1: fretBoundary(fret), x2: fretBoundary(fret), y1: 40, y2: 184, class: "guitar-fret-wire" }));
      if ([3, 5, 7, 9].includes(fret % 12)) svg.append(svgNode('circle', { cx: x, cy: 112, r: 4, class: 'guitar-inlay' }));
      if (fret > 0 && fret % 12 === 0) for (const y of [76, 148]) svg.append(svgNode('circle', { cx: x, cy: y, r: 4, class: 'guitar-inlay' }));
    }
    svg.append(svgNode("line", { x1: 36, x2: 36, y1: 40, y2: 184, class: "guitar-nut" }));
    const active = mapped.filter(({ note }) => note.startTime <= beat && beat < note.startTime + note.duration);
    const activeStrings = new Set(active.flatMap(note => 'position' in note ? [note.position.string] : []));
    for (let string = 1; string <= 6; string += 1) {
      const y = 52 + (string - 1) * 24;
      svg.append(svgNode("line", { x1: 36, x2: 1008, y1: y, y2: y, class: `guitar-string${activeStrings.has(string) ? ' active' : ''}`, "stroke-width": .5 + string * .2 }));
      const label = stringLabel(string, y); label.classList.toggle('active', activeStrings.has(string)); strings.append(label);
    }
    activeFrets = active.flatMap(note => "position" in note ? [note.position.fret] : []);
    for (const mappedNote of active) {
      if (!("position" in mappedNote)) continue;
      const { string, fret } = mappedNote.position;
      const x = fretX(fret), y = 52 + (string - 1) * 24;
      const group = svgNode("g", { "data-string": string, "data-fret": fret, "data-pitch": mappedNote.note.pitch, 'data-note-key': keys[mappedNote.index]!,
        role: "img", "aria-label": noteLabel(mappedNote, translate), tabindex: 0 });
      group.append(svgNode("title", {}, noteLabel(mappedNote, translate)));
      group.append(svgNode("circle", { cx: x, cy: y, r: fingerRadius, class: "guitar-finger" }));
      group.append(svgNode("text", { x, y: y + 4, "text-anchor": "middle", class: "guitar-finger-label" }, String(fret)));
      svg.append(group);
    }
    const missing = active.flatMap(note => "position" in note ? [] : [note]);
    unavailable.hidden = missing.length === 0; unavailable.replaceChildren();
    if (missing.length) {
      unavailable.append(`${translate("{count} unassigned notes", { count: number(missing.length) })}: `);
      for (const [index, note] of missing.slice(0, 4).entries()) {
        const detail = document.createElement("span"); detail.title = noteLabel(note, translate);
        detail.textContent = `${midiNoteName(note.note.pitch)} · ${translate(note.reason === "range"
          ? "Outside guitar range" : "All available strings occupied")}`;
        if (index > 0) unavailable.append("; ");
        unavailable.append(detail);
      }
      if (missing.length > 4) unavailable.append(`; ${translate("{count} more notes", { count: number(missing.length - 4) })}`);
    }
    restoreNoteFocus(svg, focus, scroll); revealActiveNotes();
  }
  const movePrevious = () => { beat = previousBeat() ?? beat; render(true); };
  const moveNext = () => { beat = nextBeat() ?? beat; render(true); };
  const editBeat = () => { const value = beatInput.valueAsNumber; if (Number.isFinite(value)) { beat = value - 1; render(true); } else render(); };
  const slideBeat = () => { beat = slider.valueAsNumber - 1; render(true); };
  previous.addEventListener("click", movePrevious); next.addEventListener("click", moveNext);
  beatInput.addEventListener("change", editBeat); slider.addEventListener("input", slideBeat);
  const Observer = window.ResizeObserver;
  const observer = Observer ? new Observer(revealActiveNotes) : undefined;
  observer?.observe(scroll);
  return {
    element: root,
    update(value: MidiPianoRollData, resetView = false) {
      if (disposed) return;
      const first = !data; data = value; mapped = mapGuitarNotes(value.notes); keys = noteKeys(mapped);
      events = [...new Set(value.notes.map(note => note.startTime))].sort((a, b) => a - b);
      if (first || resetView) beat = events[0] ?? 0;
      render(first || resetView);
    },
    dispose() {
      if (disposed) return;
      disposed = true; observer?.disconnect(); previous.removeEventListener("click", movePrevious); next.removeEventListener("click", moveNext);
      beatInput.removeEventListener("change", editBeat); slider.removeEventListener("input", slideBeat);
      data = undefined; mapped = []; keys = []; events = []; activeFrets = []; pendingReveal = false; root.replaceChildren();
    },
  };
}

/** Six string rows share the piano roll's time viewport and navigation. */
export function createGuitarTab(input: GuitarViewInput) {
  let disposed = false;
  let previousNotes: MidiPianoRollData["notes"] | undefined;
  let mapped: GuitarMappedNote[] = [];
  let keys: string[] = [];
  let highlight: SVGElement | undefined, hoveredKey: string | undefined, focusedKey: string | undefined;
  const noteDetails = new Map<string, { label: string; left: number; y: number; width: number; durationWidth: number; fontSize: number; svgWidth: number }>();
  function refreshHighlight() {
    if (!highlight || disposed) return;
    highlight.replaceChildren();
    const detail = noteDetails.get(hoveredKey ?? '') ?? noteDetails.get(focusedKey ?? '');
    if (!detail) return;
    const left = Math.max(0, Math.min(detail.left, detail.svgWidth - detail.width));
    highlight.append(svgNode('rect', { x: left, y: detail.y - 9, width: detail.width, height: 18, class: 'guitar-tab-label-background' }));
    highlight.append(svgNode('rect', { x: detail.left, y: detail.y + 7, width: detail.durationWidth, height: 2, class: 'guitar-tab-duration' }));
    highlight.append(svgNode('text', { x: left + detail.width / 2, y: detail.y + 5, 'text-anchor': 'middle', 'font-size': detail.fontSize, class: 'guitar-tab-fret' }, detail.label));
  }
  const timeline = createMidiTimeline({ ...input, render(svg, data, range, t) {
    if (disposed) return;
    const focus = focusedNote(svg);
    noteDetails.clear();
    if (previousNotes !== data.notes) { previousNotes = data.notes; mapped = mapGuitarNotes(data.notes); keys = noteKeys(mapped); }
    const figure = svg.parentElement!; figure.classList.add("guitar-tab-chart");
    const makeAxis = (tag: string, className: string) => {
      let element = figure.querySelector<HTMLElement>(`.${className}`);
      if (!element) { element = document.createElement(tag); element.className = className; figure.append(element); }
      element.replaceChildren(); return element;
    };
    const labels = makeAxis("div", "piano-roll-keyboard");
    const ticks = makeAxis("div", "piano-roll-beats");
    const caption = makeAxis("figcaption", "piano-roll-scale"); caption.id = `${input.id}-scale`;
    const missing = mapped.filter(note => !("position" in note));
    const height = missing.length ? 176 : 148;
    figure.style.setProperty("--piano-roll-height", `${height}px`);
    const actualWidth = svg.getBoundingClientRect().width || svg.clientWidth || 480;
    svg.setAttribute("viewBox", `0 0 ${actualWidth} ${height}`); svg.replaceChildren();
    const start = range.startBeat, end = start + range.beats;
    const x = (beat: number) => (beat - start) / range.beats * actualWidth;
    const fontSize = 14;
    const rowY = (row: number) => 24 + row * 20;
    const clef = document.createElement('span'); clef.className = 'guitar-tab-clef'; clef.textContent = 'TAB';
    clef.setAttribute('aria-hidden', 'true'); labels.append(clef);
    for (let row = 0; row < (missing.length ? 7 : 6); row += 1) {
      const y = rowY(row);
      if (row < 6) svg.append(svgNode("line", { x1: 0, x2: actualWidth, y1: y, y2: y, class: "guitar-string" }));
      if (row === 6) {
        const label = document.createElement('span'); label.className = 'guitar-string-label'; label.style.top = `${y}px`;
        label.textContent = '?'; label.title = t('Unassigned notes'); labels.append(label);
      }
    }
    const step = 2 ** Math.ceil(Math.log2(range.beats / 4));
    const beats = new Set([start, end]);
    for (let beat = Math.ceil(start / step) * step; beat < end - step / 3; beat += step) if (beat > start + step / 3) beats.add(beat);
    for (const beat of [...beats].sort((a, b) => a - b)) {
      const label = document.createElement("span"); label.textContent = number(beat + 1);
      label.style.left = `${(beat - start) / range.beats * 100}%`;
      label.style.transform = `translateX(${beat === end ? -100 : beat === start ? 0 : -50}%)`; ticks.append(label);
    }
    const visible = mapped.filter(({ note }) => note.startTime < end && note.startTime + note.duration > start)
      .sort((a, b) => a.note.startTime - b.note.startTime || a.index - b.index);
    const rowOf = (note: GuitarMappedNote) => "position" in note ? note.position.string - 1 : 6;
    const occupiedUntil = Array<number>(7).fill(-Infinity);
    const unassignedOnsets = new Map<number, { firstIndex: number; pitches: string[] }>();
    for (const entry of visible) {
      if ("position" in entry) continue;
      const group = unassignedOnsets.get(entry.note.startTime) ?? { firstIndex: entry.index, pitches: [] };
      group.pitches.push(midiNoteName(entry.note.pitch)); unassignedOnsets.set(entry.note.startTime, group);
    }
    const nextOnset = new Map<number, number>();
    for (let row = 0; row < 7; row += 1) {
      let onset = Infinity, next = Infinity;
      for (const entry of visible.filter(note => rowOf(note) === row).reverse()) {
        if (entry.note.startTime !== onset) { next = onset; onset = entry.note.startTime; }
        nextOnset.set(entry.index, next);
      }
    }
    let crowded = false;
    for (const entry of visible) {
      const row = rowOf(entry), y = rowY(row);
      const left = x(Math.max(start, entry.note.startTime)), right = x(Math.min(end, entry.note.startTime + entry.note.duration));
      const unassignedOnset = unassignedOnsets.get(entry.note.startTime);
      const label = "position" in entry ? String(entry.position.fret) : unassignedOnset!.pitches.slice(0, 4).join(" / ")
        + (unassignedOnset!.pitches.length > 4 ? ` +${unassignedOnset!.pitches.length - 4}` : "");
      const duplicate = row === 6 && unassignedOnset!.firstIndex !== entry.index;
      const labelWidth = Math.max(16, label.length * fontSize * .6 + 6);
      noteDetails.set(keys[entry.index]!, { label, left, y, width: labelWidth, durationWidth: Math.max(.75, right - left), fontSize, svgWidth: actualWidth });
      const freeEnd = Math.min(actualWidth, x(nextOnset.get(entry.index)!) - 3);
      const showLabel = !duplicate && left >= occupiedUntil[row]! && left + labelWidth <= freeEnd;
      if (showLabel) occupiedUntil[row] = left + labelWidth + 3;
      else if (!duplicate) crowded = true;
      const title = noteLabel(entry, t);
      const group = svgNode("g", { "data-pitch": entry.note.pitch, "data-start": entry.note.startTime, 'data-note-key': keys[entry.index]!,
        ...( "position" in entry ? { "data-string": entry.position.string, "data-fret": entry.position.fret } : { "data-reason": entry.reason }),
        class: 'guitar-tab-note', role: "img", "aria-label": title, tabindex: 0 });
      group.append(svgNode("title", {}, title));
      group.append(svgNode("rect", { x: left, y: y + 7, width: Math.max(.75, right - left), height: 2,
        class: "guitar-tab-duration" }));
      if (!showLabel) group.append(svgNode("line", { x1: left, x2: left, y1: y - 4, y2: y + 4, class: "guitar-tab-onset" }));
      if (showLabel) {
        group.append(svgNode("rect", { x: left, y: y - 9, width: labelWidth, height: 18, class: "guitar-tab-label-background" }));
        group.append(svgNode("text", { x: left + labelWidth / 2, y: y + 5, 'text-anchor': 'middle', "font-size": fontSize, class: "guitar-tab-fret" }, label));
      }
      svg.append(group);
    }
    highlight = svgNode('g', { class: 'guitar-tab-highlight', 'aria-hidden': 'true', 'pointer-events': 'none' });
    svg.append(highlight);
    caption.textContent = [t(reference), t("Beats {start}–{end}", { start: number(start + 1), end: number(end + 1) }),
      ...(crowded ? [t("Zoom in to read close notes")] : []),
      ...(missing.length ? [t("{count} unassigned notes", { count: number(missing.length) }), t("Outside guitar range"), t("All available strings occupied")].filter((_, index) =>
        index === 0 || missing.some(note => !("position" in note) && note.reason === (index === 1 ? "range" : "strings"))) : []),
    ].join(" · ");
    restoreNoteFocus(svg, focus, timeline.element.querySelector<HTMLButtonElement>('.piano-roll-full')!);
    refreshHighlight();
  } });
  timeline.element.classList.add("guitar-tab");
  function noteKeyAt(target: EventTarget | null): string | undefined {
    const note = target instanceof Element ? target.closest('.guitar-tab-note') : null;
    return note && timeline.element.contains(note) ? note.getAttribute('data-note-key') ?? undefined : undefined;
  }
  const pointerOver = (event: PointerEvent) => { hoveredKey = noteKeyAt(event.target); refreshHighlight(); };
  const pointerOut = (event: PointerEvent) => { hoveredKey = noteKeyAt(event.relatedTarget); refreshHighlight(); };
  const focusIn = (event: FocusEvent) => { focusedKey = noteKeyAt(event.target); refreshHighlight(); };
  const focusOut = (event: FocusEvent) => { focusedKey = noteKeyAt(event.relatedTarget); refreshHighlight(); };
  timeline.element.addEventListener('pointerover', pointerOver); timeline.element.addEventListener('pointerout', pointerOut);
  timeline.element.addEventListener('focusin', focusIn); timeline.element.addEventListener('focusout', focusOut);
  const Observer = window.ResizeObserver;
  const observer = Observer ? new Observer(() => { if (!disposed) timeline.refresh(); }) : undefined;
  observer?.observe(timeline.element);
  return {
    element: timeline.element,
    update(data: MidiPianoRollData, resetView = false) { if (!disposed) timeline.update(data, resetView); },
    dispose() {
      if (disposed) return;
      disposed = true; observer?.disconnect(); previousNotes = undefined; mapped = []; keys = []; noteDetails.clear(); highlight = undefined;
      timeline.element.removeEventListener('pointerover', pointerOver); timeline.element.removeEventListener('pointerout', pointerOut);
      timeline.element.removeEventListener('focusin', focusIn); timeline.element.removeEventListener('focusout', focusOut);
      timeline.element.replaceChildren();
    },
  };
}
