import type { Element } from '@xmldom/xmldom';
import type { ClipPlaybackExpression } from './clip-midi-export.js';
import { ScoreError } from './types.js';
import { bookmarkTarget, captureReferenceTargets, checkRemovedXmlReferences } from './xml-bookmarks.js';
import { appendElement, childElements, directText, orderedChild, replaceText, XMLNS_NAMESPACE } from './xml.js';

export const NOTE_PLAYBACK_FIELDS = ['muted', 'probability', 'velocityDeviation'] as const;
export const NOTE_PLAYBACK_DEFAULTS = { muted: false, probability: 1, velocityDeviation: 0 } as const;
type NotePlaybackField = typeof NOTE_PLAYBACK_FIELDS[number];
export type NotePlaybackPatch = { [Field in NotePlaybackField]?: Required<ClipPlaybackExpression>[Field] | null };

const playTypes = {
  muted: 'live-smith-muted',
  probability: 'live-smith-probability',
  velocityDeviation: 'live-smith-velocity-deviation',
} satisfies Record<NotePlaybackField, string>;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export function isNotePlaybackNumber(field: Exclude<NotePlaybackField, 'muted'>, value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) &&
    (field === 'probability' ? value >= 0 && value <= 1 : value >= -127 && value <= 127);
}

function fieldEntries(play: Element, field: NotePlaybackField) {
  return childElements(play, 'other-play').filter(mark => mark.getAttribute('type') === playTypes[field]);
}

function readField(play: Element, field: NotePlaybackField): boolean | number | undefined {
  const entries = fieldEntries(play, field);
  return entries.length === 1 ? readEntry(entries[0]!, field) : undefined;
}

function readEntry(mark: Element, field: NotePlaybackField): boolean | number | undefined {
  if (childElements(mark).length) return;
  const raw = directText(mark).trim();
  if (field === 'muted') return raw === 'true' ? true : raw === 'false' ? false : undefined;
  if (!decimal.test(raw)) return;
  const value = Number(raw);
  return isNotePlaybackNumber(field, value) ? value : undefined;
}

function authoredPlayback(plays: readonly Element[]): ClipPlaybackExpression {
  if (plays.length !== 1 || plays[0]!.hasAttribute('id')) return {};
  const play = plays[0]!;
  const muted = readField(play, 'muted');
  const probability = readField(play, 'probability');
  const velocityDeviation = readField(play, 'velocityDeviation');
  return {
    ...(typeof muted === 'boolean' ? { muted } : {}),
    ...(typeof probability === 'number' ? { probability } : {}),
    ...(typeof velocityDeviation === 'number' ? { velocityDeviation } : {}),
  };
}

/** Read the valid, note-wide author declarations without absorbing unrelated playback instructions. */
export function readNotePlayback(note: Element): ClipPlaybackExpression {
  return authoredPlayback(childElements(note, 'play'));
}

function unreadableFields(plays: readonly Element[], authored: ClipPlaybackExpression): ReadonlySet<NotePlaybackField> {
  return new Set(NOTE_PLAYBACK_FIELDS.filter(field => authored[field] === undefined &&
    plays.some(play => fieldEntries(play, field).length > 0)));
}

/** A damaged or instrument-scoped field is not an inherited note-wide value. */
export function unreadableNotePlaybackFields(note: Element): ReadonlySet<NotePlaybackField> {
  const plays = childElements(note, 'play');
  return unreadableFields(plays, authoredPlayback(plays));
}

export function resolveNotePlayback(note: Element, recorded?: ClipPlaybackExpression): Required<ClipPlaybackExpression> {
  const plays = childElements(note, 'play');
  const authored = authoredPlayback(plays);
  if (unreadableFields(plays, authored).size)
    throw new ScoreError('unsupported-musicxml', 'This note has invalid or instrument-scoped playback values.');
  return {
    muted: authored.muted ?? recorded?.muted ?? NOTE_PLAYBACK_DEFAULTS.muted,
    probability: authored.probability ?? recorded?.probability ?? NOTE_PLAYBACK_DEFAULTS.probability,
    velocityDeviation: authored.velocityDeviation ?? recorded?.velocityDeviation ?? NOTE_PLAYBACK_DEFAULTS.velocityDeviation,
  };
}

const textNode = (node: { nodeType: number }) => node.nodeType === 3 || node.nodeType === 4;
function hasAdditionalAttributes(element: Element, owned?: string) {
  return Array.from(element.attributes).some(attribute => attribute.namespaceURI !== XMLNS_NAMESPACE &&
    (attribute.namespaceURI || attribute.name !== owned));
}
function hasOwnedPayload(mark: Element) {
  return !hasAdditionalAttributes(mark, 'type') && Array.from(mark.childNodes).every(textNode);
}

export function hasUnsupportedNotePlay(note: Element, mode?: 'ownership'): boolean {
  const plays = childElements(note, 'play');
  if (!plays.length) return false;
  const play = plays[0]!;
  const marks = childElements(play);
  const scopeAttribute = mode === 'ownership' && marks.length ? 'id' : undefined;
  if (plays.length > 1 || hasAdditionalAttributes(play, scopeAttribute) || directText(play).trim() ||
      Array.from(play.childNodes).some(node => node.nodeType === 7)) return true;
  if (marks.some(mark => mark.namespaceURI !== play.namespaceURI || mark.localName !== 'other-play' ||
      !NOTE_PLAYBACK_FIELDS.some(field => playTypes[field] === mark.getAttribute('type')) ||
      hasAdditionalAttributes(mark, 'type') ||
      Array.from(mark.childNodes).some(node => !textNode(node) && node.nodeType !== 8))) return true;
  return mode !== 'ownership' && marks.length !== Object.keys(authoredPlayback(plays)).length;
}

/** A rewritten measure can change the owner prefix or the order of any referenced playback descendant. */
export function captureNotePlaybackReferences(root: Element, measures: Iterable<Element>) {
  const references = captureReferenceTargets(root, { subtrees: measures });
  const targets = [...references.targets].filter(([, target]) => {
    for (let node: Element | null = target; node && node.localName !== 'note'; node = node.parentElement) {
      const parent = node.parentElement;
      if (node.localName === 'play' && parent?.localName === 'note' && parent.namespaceURI === node.namespaceURI) return true;
    }
    return false;
  });
  return {
    protectDeletion(plays: Element[]) {
      if (plays.length) checkRemovedXmlReferences(root, plays, references.targets, playbackReferenceLost);
    },
    restore() {
      references.restore(new Set(targets.map(([marker]) => marker)));
      for (const [marker, target] of targets)
        if (root.contains(marker) && bookmarkTarget(marker) !== target) playbackReferenceLost();
    },
  };
}

function playbackReferenceLost(): never {
  throw new ScoreError('unsupported-musicxml', 'Move the MusicXML reference to a surviving note or marking before editing.');
}

function unmergeable(): never {
  throw new ScoreError('unsupported-musicxml', 'This note has scoped or annotated playback instructions that cannot be edited without changing their meaning.');
}

export function writeNotePlayback(note: Element, patch: NotePlaybackPatch): void {
  const fields = NOTE_PLAYBACK_FIELDS.filter(field => patch[field] !== undefined);
  if (!fields.length) return;
  const plays = childElements(note, 'play');
  let play = plays[0];
  if (plays.length > 1 || play?.hasAttribute('id')) {
    if (fields.some(field => patch[field] !== null)) unmergeable();
    return;
  }
  const edits = fields.map(field => {
    const value = patch[field]!;
    if (value !== null && (field === 'muted' ? typeof value !== 'boolean' : !isNotePlaybackNumber(field, value)))
      throw new ScoreError('invalid-edit', 'Choose valid note playback values.');
    const entries = play ? fieldEntries(play, field) : [];
    const mark = entries[0];
    const previous = mark ? readEntry(mark, field) : undefined;
    if (entries.length > 1 || mark && (previous === undefined || value === null && !hasOwnedPayload(mark))) unmergeable();
    return { field, value, mark, previous };
  });
  const removed = edits.flatMap(({ value, mark }) => value === null && mark ? [mark] : []);
  const addsEntry = edits.some(({ value, mark }) => value !== null && !mark);
  const removesPlay = play && removed.length > 0 && !addsEntry && !play.attributes.length &&
    Array.from(play.childNodes).every(node => node.nodeType === 3 && !node.nodeValue?.trim() || removed.some(mark => mark === node));
  const root = note.ownerDocument?.documentElement;
  const anchors = (addsEntry || removed.length) && root?.contains(note) ? captureReferenceTargets(root, note) : undefined;
  if (anchors && removed.length) checkRemovedXmlReferences(root!, removesPlay ? [play!] : removed, anchors.targets, playbackReferenceLost);
  for (const { field, value, mark, previous } of edits) {
    if (value === null) {
      if (mark) play!.removeChild(mark);
    } else if (mark) {
      if (value !== previous) replaceText(mark, String(value));
    } else {
      play ??= orderedChild(note, 'play', ['play', 'listen']);
      appendElement(play, 'other-play', String(value)).setAttribute('type', playTypes[field]);
    }
  }
  if (removesPlay) note.removeChild(play!);
  anchors?.restore();
}
