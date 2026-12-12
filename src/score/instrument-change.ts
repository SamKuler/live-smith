import { randomUUID } from 'node:crypto';
import type { Document, Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import { attributesAt } from './declaration-edit.js';
import { contextAt, indexMusicXml } from './index.js';
import { INSTRUMENT_CHANGE_PRESETS, instrumentChangePreset, instrumentChangeRoute, isInstrumentChangeElement, markInstrumentChange as own } from './instrument-change-read.js';
import { concertTransposeField, siblingAttributes, transposeHarmony, transposeNotationPitch } from './layout-pitch.js';
import { isOctave, nativePitchView, nativeTranspose, transferInterval, unison, type PitchViewInterval } from './layout-pitch-interval.js';
import { canRespellAccidental, writeAccidental } from './pitch-notation.js';
import { transformKey } from './layout-pitch-key.js';
import { placeDeclaration, staffDetailsSlot } from './measure-declarations.js';
import { measureTimeline } from './measure-timeline.js';
import { appendInstrumentTransposition } from './part-template.js';
import { soundingPlaybackPoints } from './playback-control-specs.js';
import { writeClef } from './set-clef.js';
import { ScoreError, type ScoreInstrumentChange } from './types.js';
import { captureReferenceTargets, checkRemovedXmlReferences } from './xml-bookmarks.js';
import { appendElement, child, childElements, childText, directText } from './xml.js';

type Preset = typeof INSTRUMENT_CHANGE_PRESETS[number];
type Route = NonNullable<ReturnType<typeof instrumentChangeRoute>>;
const presetInterval = (preset: Preset) => 'transpose' in preset ? preset.transpose : unison;

function conflict(): never {
  throw new ScoreError('invalid-edit', 'This passage has conflicting instrument changes or transpositions.');
}

function extraData(): never {
  throw new ScoreError('unsupported-musicxml', 'This instrument change contains additional MusicXML data.');
}

interface Mark {
  direction: Element;
  clef: Element;
  transpose: Element;
  concert?: Element;
}

function identify(field: Element, previous?: Element) {
  field.setAttribute('id', previous?.getAttribute('id') ?? 'ls-change-' + randomUUID());
  return field;
}

function scoreInstrument(document: Document, id: string, name: string) {
  const field = own(document.createElement('score-instrument'));
  field.setAttribute('id', id);
  appendElement(field, 'instrument-name', name);
  return field;
}

function midiInstrument(document: Document, id: string) {
  const field = own(document.createElement('midi-instrument'));
  field.setAttribute('id', id);
  return field;
}

/** Keep the implicit program and any captured patch until the first authored change. */
function ensureInstrument({ part, id, definition, patch }: Route) {
  const instrumentId = id ?? 'ls-instrument-' + randomUUID();
  if (!definition) {
    const before = childElements(part).find(value => ['player', 'midi-device', 'midi-instrument'].includes(value.localName!));
    const instrument = scoreInstrument(part.ownerDocument!, instrumentId, childText(part, 'part-name') || instrumentId);
    part.insertBefore(instrument, before ?? null);
  }
  if (!patch) part.appendChild(midiInstrument(part.ownerDocument!, instrumentId));
  return instrumentId;
}

function makeMark(document: Document, written: boolean, id: string, preset: Preset, label: string, original?: Mark): Mark {
  const direction = own(identify(document.createElement('direction'), original?.direction));
  direction.setAttribute('placement', 'above');
  const type = appendElement(direction, 'direction-type');
  identify(appendElement(type, 'words', label), original && child(child(original.direction, 'direction-type')!, 'words'));
  const sound = appendElement(direction, 'sound');
  const identity = appendElement(sound, 'instrument-change');
  identity.setAttribute('id', id);
  appendElement(identity, 'instrument-sound', preset.sound);
  const patch = appendElement(sound, 'midi-instrument');
  patch.setAttribute('id', id);
  appendElement(patch, 'midi-bank', '1');
  appendElement(patch, 'midi-program', String(preset.midiProgram + 1));
  const clef = own(identify(document.createElement('clef'), original?.clef));
  writeClef(clef, preset.clefs[0], 0);
  const transpose = document.createElement(written ? 'transpose' : 'for-part');
  const interval = own(written ? transpose : appendElement(transpose, 'part-transpose'));
  appendInstrumentTransposition(interval, presetInterval(preset));
  return { direction, clef, transpose };
}

/** Carry the signature itself. The incoming declaration retains its engraving, links and cancellation. */
function inheritedKey(document: Document, source?: Element) {
  const key = own(document.createElement('key'));
  if (!source) appendElement(key, 'fifths', '0');
  else for (const field of childElements(source)) {
    if (field.namespaceURI || !['fifths', 'mode', 'key-step', 'key-alter', 'key-accidental'].includes(field.localName!)) continue;
    appendElement(key, field.localName!, directText(field));
  }
  return key;
}

function requireGenerated(actual: Element, expected: Element) {
  const comparable = actual.cloneNode(true) as Element;
  for (const parent of [comparable, ...Array.from(comparable.getElementsByTagName('*'))]) {
    if (!childElements(parent).length && parent.localName !== 'midi-instrument') continue;
    for (const node of Array.from(parent.childNodes)) if (node.nodeType === 3 && !node.nodeValue?.trim()) parent.removeChild(node);
  }
  if (!comparable.isEqualNode(expected)) extraData();
}

/** Only retire fields the writer can recreate. Additional data can belong to another notation tool. */
function readMark(document: Document, written: boolean, direction: Element, fields: Element[], id: string | null | undefined) {
  const clef = fields.find(value => value.localName === 'clef');
  const transpose = fields.find(value => value.localName === (written ? 'transpose' : 'for-part'));
  const concert = written ? undefined : fields.find(value => value.localName === 'transpose');
  const key = fields.find(value => value.localName === 'key');
  const sound = child(direction, 'sound'), type = child(direction, 'direction-type');
  const preset = sound && instrumentChangePreset(sound), label = type && childText(type, 'words');
  if (!clef || !transpose || !id || !preset || !label || fields.length !== [clef, transpose, key, concert].filter(Boolean).length) extraData();
  const original = { direction, clef, transpose, ...(concert && { concert }) };
  const expected = makeMark(document, written, id, preset, label, original);
  requireGenerated(direction, expected.direction);
  requireGenerated(transpose, expected.transpose);
  requireGenerated(clef, expected.clef);
  if (concert) requireGenerated(concert, concertTransposeField(document, presetInterval(preset), true));
  if (key) requireGenerated(key, identify(inheritedKey(document, key), key));
  return original;
}

type Position = { measureIndex: number; offset: string | Fraction };
function compare(a: Position, b: Position) {
  return a.measureIndex - b.measureIndex || new Fraction(a.offset).compare(b.offset);
}

function inverse(interval: PitchViewInterval) {
  return { diatonic: -interval.diatonic, chromatic: -interval.chromatic };
}

// A saved transposition must not discard the original accidental's custom glyph or spelling.
function moveAccidental(mark: Element, alter: number, owner: string) {
  if (!canRespellAccidental(mark)) extraData();
  writeAccidental(mark, alter, owner);
}

/** Key placements and harmony display labels can lose their target in the new spelling. */
function moveKey(key: Element, interval: PitchViewInterval, previous: PitchViewInterval) {
  const moved = transformKey(key, interval, previous);
  if ((child(key, 'key-octave') || child(key, 'key-accidental') || !Number.isInteger(interval.chromatic)) &&
      !key.isEqualNode(transformKey(moved, inverse(interval), inverse(previous)))) extraData();
  key.parentNode!.replaceChild(moved, key);
}

function moveHarmony(element: Element, change: PitchViewInterval) {
  const moved = element.cloneNode(true) as Element;
  transposeHarmony(moved, change);
  const restored = moved.cloneNode(true) as Element;
  transposeHarmony(restored, inverse(change));
  if (!element.isEqualNode(restored)) extraData();
  element.parentNode!.replaceChild(moved, element);
}

/** A program and its interval take effect across all voices until the next change. */
export function writeInstrumentChange(document: Document, edit: ScoreInstrumentChange): void {
  const root = document.documentElement!, index = indexMusicXml(document);
  const { measure, offset } = staffDetailsSlot(index, edit.position);
  if (offset.equals(measure.span)) throw new ScoreError('invalid-edit', 'Choose a position before the end of the measure.');
  const partId = measure.partId;
  const route = instrumentChangeRoute(index, partId);
  if (!route) throw new ScoreError('invalid-edit', 'Choose a single pitched staff with one MIDI instrument.');
  const preset = INSTRUMENT_CHANGE_PRESETS.find(value => value.id === edit.presetId);
  if (!preset && edit.presetId !== null) throw new ScoreError('invalid-edit', 'Choose a single-staff pitched instrument preset.');
  const start = { measureIndex: measure.measureIndex, offset }, before = contextAt(measure, offset, 1);
  const written = nativePitchView(root) === 'written';
  const changes = index.annotations.directions.filter(item => item.measure.partId === partId && isInstrumentChangeElement(item.element))
    .sort((a, b) => compare(a.view.position, b.view.position));
  const here = changes.filter(item => compare(item.view.position, start) === 0);
  if (here.length > 1) conflict();
  const direction = here[0]?.element;
  if (!direction && !preset) return;
  const next = changes.find(item => compare(item.view.position, start) > 0);
  const end = next?.view.position;
  // A trailing grace note and the next downbeat can share an absolute beat but have different setups.
  const inside = (position: Position) => compare(position, start) >= 0 && (!end || compare(position, end) < 0);
  if (before.doubling || before.partTranspose?.interval.doubling || written && before.partTranspose || !written && !isOctave(nativeTranspose(before))) conflict();
  // Sound offsets can cross a barline. Use the same shared beat and offset precedence as MIDI export.
  const clock = measureTimeline(index), firstBeat = clock.start(measure).add(offset);
  const nextBeat = next && clock.at(next.measure, new Fraction(next.view.sound?.at ?? next.view.at));
  const local: Element[] = [];
  let inheritedSound: Element | undefined;
  let inheritedRoute = false;
  for (const bar of route.measures) for (const entry of bar.entries) {
    const { node, before: cursor } = entry;
    if (node.nodeType !== 1 || node.namespaceURI !== root.namespaceURI) continue;
    const element = node as Element, at = { measureIndex: bar.measureIndex, offset: cursor };
    if (element.localName === 'attributes' && inside(at)) {
      if (!compare(at, start)) local.push(...childElements(element));
      else if (child(element, 'transpose') || child(element, 'for-part')) conflict();
    }
    if (element === direction) continue;
    for (const { sound, at: localBeat, specs } of soundingPlaybackPoints(bar, entry, clock)) {
      if (!sound) continue;
      // A cropped part replays its prior patch before the new downbeat change.
      const identity = child(sound, 'instrument-change');
      const inherited = identity && sound === element && cursor.equals(0) &&
        !child(sound, 'offset') && !sound.hasAttribute('time-only') && specs.instruments.length === 1 &&
        identity.getAttribute('id') === route.id && isInstrumentChangeElement(identity) && instrumentChangePreset(sound);
      if (inherited) inheritedRoute = true;
      const beat = clock.at(bar, localBeat);
      if (beat.compare(firstBeat) < 0 || nextBeat && beat.compare(nextBeat) >= 0) continue;
      if (inherited && bar === measure && !inheritedSound) {
        inheritedSound = sound;
        continue;
      }
      if (identity || specs.instruments.some(value =>
        child(value, 'midi-program') || child(value, 'midi-bank') || child(value, 'midi-unpitched'))) conflict();
    }
  }
  const anchors = captureReferenceTargets(root);
  const fields = local.filter(isInstrumentChangeElement);
  const original = direction && readMark(document, written, direction, fields, route.id);
  if (!original && fields.length) conflict();
  let attributes = original?.transpose.parentElement;
  if (preset) {
    const mark = makeMark(document, written, ensureInstrument(route), preset, edit.label ?? preset.name, original);
    if (original) {
      for (const field of ['clef', 'transpose', 'direction'] as const) original[field].parentNode!.replaceChild(mark[field], original[field]);
    } else {
      attributes = attributesAt(measure, offset, route.measures[measure.measureIndex + 1]);
      if (child(attributes, 'clef') || child(attributes, 'transpose') || child(attributes, 'for-part')) {
        const added = document.createElement('attributes');
        measure.element.insertBefore(added, attributes.nextSibling);
        attributes = added;
      }
      placeDeclaration(attributes, mark.clef);
      placeDeclaration(attributes, mark.transpose);
      measure.element.insertBefore(mark.direction, (inheritedSound ?? attributes).nextSibling);
    }
    const value = presetInterval(preset);
    if (!written && (original?.concert || before.transpose || value.chromatic && isOctave(value))) {
      const concert = concertTransposeField(document, value, true);
      if (original?.concert) original.concert.parentNode!.replaceChild(concert, original.concert);
      else siblingAttributes(attributes!).appendChild(concert);
    }
  } else if (original) {
    const removed = [original.direction, ...fields];
    if (changes.length === 1 && !inheritedRoute) {
      const { definition, patch, id } = route;
      if (definition && isInstrumentChangeElement(definition)) {
        requireGenerated(definition, scoreInstrument(document, id!, childText(definition, 'instrument-name') ?? ''));
        removed.push(definition);
      }
      if (patch && isInstrumentChangeElement(patch)) {
        requireGenerated(patch, midiInstrument(document, id!));
        removed.push(patch);
      }
    }
    checkRemovedXmlReferences(root, removed, anchors.targets, extraData);
    const containers = new Set(fields.map(field => field.parentElement!));
    for (const field of removed) field.parentNode!.removeChild(field);
    for (const block of containers) if (!block.hasAttributes() && Array.from(block.childNodes).every(node => node.nodeType === 3 && !node.nodeValue?.trim())) block.parentNode!.removeChild(block);
  }

  const measures = indexMusicXml(document).measures.filter(value => value.partId === partId);
  const updated = measures[measure.measureIndex]!;
  const change = transferInterval(before, contextAt(updated, offset, 1));
  // The next mark may have been written before the part needed any concert octave resets.
  if (!written && change.chromatic && next) {
    const beat = new Fraction(next.view.position.offset);
    const previous = contextAt(next.measure, beat, 1);
    if (previous.transpose !== contextAt(measures[next.measure.measureIndex]!, beat, 1).transpose) {
      const part = previous.partTranspose?.element;
      if (previous.transpose || !part || !isInstrumentChangeElement(part)) conflict();
      siblingAttributes(part.parentElement!).appendChild(concertTransposeField(document, unison, true));
    }
  }
  if (change.chromatic || change.diatonic) {
    for (const note of index.notes.values()) if (note.view.partId === partId && note.view.pitch) {
      const { measureIndex, at } = note.view;
      if (inside({ measureIndex, offset: new Fraction(at).sub(route.measures[measureIndex]!.start) })) transposeNotationPitch(note, change, moveAccidental);
    }
    for (const { view, element } of index.annotations.annotations) if (view.kind === 'harmony' && view.position.partId === partId && inside(view.position))
      moveHarmony(element, change);
    for (const { view, element } of index.declarations) {
      if (view.kind !== 'key-signature' || view.partId !== partId || !element.parentNode) continue;
      if (inside(view)) moveKey(element, change, compare(view, start) ? change : unison);
      else if (end && !compare(view, end) && child(element, 'cancel')) moveKey(element, unison, change);
    }
  }
  if (preset && !local.some(value => value.localName === 'key')) {
    const moved = transformKey(inheritedKey(document, before.key), change);
    placeDeclaration(attributes!, identify(moved));
  }
  anchors.restore();
}
