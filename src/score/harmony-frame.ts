import type { Element } from '@xmldom/xmldom';
import { MAX_SCORE_EDIT_COMMANDS, ScoreError } from './types.js';
import { appendElement, child, childElements, childText, directText, orderedChild, replaceText } from './xml.js';

export interface FrameNote {
  string: number;
  fret: number;
  fingering?: string;
  barre?: 'start' | 'stop';
}
export interface HarmonyFrame {
  strings: number;
  frets: number;
  firstFret?: { value: number; text?: string; location?: 'left' | 'right' };
  unplayed?: string;
  notes: FrameNote[];
}
export interface ImportedFrameIssue { reason: string; strings: string | null; frets: string | null; noteCount: number }
export interface HarmonyFrameFields { frame?: HarmonyFrame | null; printFrame?: boolean }

const frameOrder = ['frame-strings', 'frame-frets', 'first-fret', 'frame-note'];
const noteOrder = ['string', 'fret', 'fingering', 'barre'];
const fail = (reason: string): never => { throw new ScoreError('invalid-edit', reason); };

/** Adjacent low-to-high endpoints identify disjoint barres on each physical fret. */
export function frameBarres(frame: HarmonyFrame) {
  const ends = new Map<number, FrameNote[]>();
  for (const note of frame.notes) if (note.barre) {
    const row = ends.get(note.fret) ?? [];
    row.push(note); ends.set(note.fret, row);
  }
  const pairs: { start: FrameNote; stop: FrameNote }[] = [];
  for (const row of ends.values()) {
    row.sort((left, right) => right.string - left.string);
    for (let index = 0; index < row.length; index += 2) {
      const start = row[index]!, stop = row[index + 1];
      if (!stop || start.barre !== 'start' || stop.barre !== 'stop' || start.string <= stop.string)
        fail('Choose a low-string start and a high-string end on the same fret for each barre.');
      pairs.push({ start, stop: stop! });
    }
  }
  return pairs;
}

export function validateHarmonyFrame(frame: HarmonyFrame): void {
  const first = frame.firstFret?.value ?? 1;
  if (!Number.isSafeInteger(frame.strings) || frame.strings < 2 || !Number.isSafeInteger(frame.frets) || frame.frets < 1 || !Number.isSafeInteger(first) || first < 1)
    fail('Choose at least two strings and positive fret numbers.');
  // The grid creates one editable target per position, including the open row.
  if (frame.strings * (frame.frets + 1) > MAX_SCORE_EDIT_COMMANDS)
    fail('This diagram exceeds the score editor’s grid size.');
  if (!frame.notes.length) fail('Choose an open or fretted string.');
  const positions = new Set<string>(), fingers = new Map<number, number>();
  for (const note of frame.notes) {
    if (!Number.isSafeInteger(note.string) || note.string < 1 || note.string > frame.strings ||
        !Number.isSafeInteger(note.fret) || (note.fret === 0 ? !!note.barre : note.fret < first || note.fret - first >= frame.frets))
      fail('Place each finger inside the displayed strings and frets.');
    const key = note.string + ':' + note.fret;
    if (positions.has(key)) fail('Choose one finger or barre endpoint per string and fret.');
    positions.add(key);
    if (!note.barre) {
      if (fingers.has(note.string)) fail('Choose one open or fretted position per string.');
      fingers.set(note.string, note.fret);
    }
  }
  for (const { start, stop } of frameBarres(frame)) {
    for (let string = stop.string; string <= start.string; string++) {
      const finger = fingers.get(string);
      if (finger !== undefined && finger < start.fret) fail('Place the sounding finger at or above the barre on its string.');
    }
  }
}
const attr = (node: Element, name: string) => node.hasAttribute(name) ? { [name]: node.getAttribute(name)! } : {};
function readNote(node: Element): FrameNote {
  const fingering = childText(node, 'fingering'), endpoint = child(node, 'barre');
  const type = endpoint?.getAttribute('type');
  const barre = !endpoint ? undefined : type === 'start' || type === 'stop' ? type : fail('Choose a start or end for each barre.');
  return { string: Number(childText(node, 'string')), fret: Number(childText(node, 'fret')),
    ...(fingering !== undefined ? { fingering } : {}), ...(barre ? { barre } : {}) };
}
export function readHarmonyFrame(harmony: Element): { frame?: HarmonyFrame; frameIssue?: ImportedFrameIssue; printFrame?: boolean } {
  const node = child(harmony, 'frame');
  const print = harmony.hasAttribute('print-frame') ? { printFrame: harmony.getAttribute('print-frame') === 'yes' } : {};
  if (!node) return print;
  try {
    const first = child(node, 'first-fret'), location = first?.getAttribute('location');
    if (location && location !== 'left' && location !== 'right') fail('Choose the left or right side for the first fret.');
    const frame: HarmonyFrame = { strings: Number(childText(node, 'frame-strings')), frets: Number(childText(node, 'frame-frets')),
      ...(first ? { firstFret: { value: Number(directText(first)), ...attr(first, 'text'), ...(location ? { location: location as 'left' | 'right' } : {}) } } : {}),
      ...attr(node, 'unplayed'), notes: childElements(node, 'frame-note').map(readNote) };
    validateHarmonyFrame(frame);
    return { ...print, frame };
  } catch (error) {
    if (!(error instanceof ScoreError)) throw error;
    return { ...print, frameIssue: { reason: error.message, strings: childText(node, 'frame-strings') ?? null,
      frets: childText(node, 'frame-frets') ?? null, noteCount: childElements(node, 'frame-note').length } };
  }
}
function setAttribute(node: Element, key: string, value: string | undefined) {
  if (value === undefined) node.removeAttribute(key); else node.setAttribute(key, value);
}
function numberLeaf(node: Element, name: string, value: number, order: string[]) {
  const leaf = orderedChild(node, name, order);
  if (!directText(leaf).trim() || Number(directText(leaf)) !== value) replaceText(leaf, String(value));
  return leaf;
}
export function writeHarmonyFrame(harmony: Element, { frame, printFrame }: HarmonyFrameFields) {
  if (printFrame !== undefined) harmony.setAttribute('print-frame', printFrame ? 'yes' : 'no');
  if (frame === undefined) return;
  if (frame === null) { const old = child(harmony, 'frame'); if (old) harmony.removeChild(old); return; }
  validateHarmonyFrame(frame);
  const node = orderedChild(harmony, 'frame', ['frame', 'offset', 'footnote', 'level', 'staff']);
  numberLeaf(node, 'frame-strings', frame.strings, frameOrder);
  numberLeaf(node, 'frame-frets', frame.frets, frameOrder);
  setAttribute(node, 'unplayed', frame.unplayed);
  if (frame.firstFret) {
    const first = numberLeaf(node, 'first-fret', frame.firstFret.value, frameOrder);
    setAttribute(first, 'text', frame.firstFret.text); setAttribute(first, 'location', frame.firstFret.location);
  } else { const old = child(node, 'first-fret'); if (old) node.removeChild(old); }
  const previous = childElements(node, 'frame-note');
  const matched = new Set<Element>();
  const positions = new Map<string, Element>(), strings = new Map<string, Element[]>();
  for (const entry of previous) {
    const string = Number(childText(entry, 'string')), fret = Number(childText(entry, 'fret'));
    positions.set(string + ':' + fret, entry);
    const key = string + ':' + (child(entry, 'barre')?.getAttribute('type') ?? '');
    const row = strings.get(key) ?? []; row.push(entry); strings.set(key, row);
  }
  const nodes = frame.notes.map(value => { const entry = positions.get(value.string + ':' + value.fret); if (entry) matched.add(entry); return entry; });
  // Reserve unchanged points first, then carry each moved finger's XML appearance with its string and role.
  for (const row of strings.values()) row.reverse();
  for (const [i, value] of frame.notes.entries()) {
    let entry = nodes[i];
    if (!entry) {
      const row = strings.get(value.string + ':' + (value.barre ?? ''));
      do { entry = row?.pop(); } while (entry && matched.has(entry));
      entry ??= appendElement(node, 'frame-note');
    }
    matched.add(entry);
    numberLeaf(entry, 'string', value.string, noteOrder); numberLeaf(entry, 'fret', value.fret, noteOrder);
    if (value.fingering !== undefined) replaceText(orderedChild(entry, 'fingering', noteOrder), value.fingering);
    else { const old = child(entry, 'fingering'); if (old) entry.removeChild(old); }
    if (value.barre) orderedChild(entry, 'barre', noteOrder).setAttribute('type', value.barre);
    else { const old = child(entry, 'barre'); if (old) entry.removeChild(old); }
    nodes[i] = entry;
  }
  for (const entry of previous) if (!matched.has(entry)) node.removeChild(entry);
  const retained = childElements(node, 'frame-note');
  if (nodes.some((entry, i) => entry !== retained[i])) for (const entry of nodes) node.appendChild(entry!);
}
