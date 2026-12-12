import type { Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import type { ScoreClef } from './clefs.js';
import type { indexMusicXml } from './index.js';
import { SCORE_INSTRUMENT_PRESETS } from './instrument-presets.js';
import { staffContexts } from './staff-structure-context.js';
import type { ScoreStaffRolePosition } from './staff-role-types.js';
import { child, childElements, childText } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
type Preset = typeof SCORE_INSTRUMENT_PRESETS[number];
export const INSTRUMENT_CHANGE_PRESETS = SCORE_INSTRUMENT_PRESETS.filter(
  (preset): preset is Extract<Preset, { midiProgram: number; clefs: readonly [ScoreClef] }> =>
    'midiProgram' in preset && preset.clefs.length === 1 && preset.clefs[0] !== 'tab',
);

export const instrumentChangeMarker = 'live-smith-instrument-change';

export function markInstrumentChange(field: Element) {
  field.insertBefore(field.ownerDocument!.createProcessingInstruction(instrumentChangeMarker, ''), field.firstChild);
  return field;
}

/** The marker identifies fields managed together. MusicXML carries their values. */
export function isInstrumentChangeElement(element: Element): boolean {
  for (let owner: Element | null = element; owner; owner = owner.parentElement) {
    if (owner.localName === 'measure' || owner.localName === 'score-part') break;
    // Pitch projection carries the interval's contents between transpose and part-transpose.
    if (owner.namespaceURI || !['direction', 'clef', 'key', 'for-part', 'transpose', 'part-transpose', 'score-instrument', 'midi-instrument', 'instrument-change'].includes(owner.localName!)) continue;
    const field = owner.localName === 'for-part' ? child(owner, 'part-transpose') : owner;
    if (field && Array.from(field.childNodes).some(node => node.nodeType === 7 && node.nodeName === instrumentChangeMarker)) return true;
  }
  return false;
}

function pairedPatch(sound: Element, identity: Element) {
  const id = identity.getAttribute('id');
  if (!id || childElements(identity).length !== 1 || !childText(identity, 'instrument-sound')) return;
  return childElements(sound, 'midi-instrument').find(value => value.getAttribute('id') === id && child(value, 'midi-program'));
}

function instrumentSoundPreset(identity: Element, patch: Element) {
  const name = childText(identity, 'instrument-sound'), program = Number(childText(patch, 'midi-program'));
  if (Number(childText(patch, 'midi-bank') ?? 1) !== 1) return;
  return INSTRUMENT_CHANGE_PRESETS.find(preset => preset.sound === name && preset.midiProgram + 1 === program);
}

export function instrumentChangePreset(sound: Element) {
  const identity = child(sound, 'instrument-change'), patch = identity && pairedPatch(sound, identity);
  if (identity && patch) return instrumentSoundPreset(identity, patch);
}

/** A replay can restore the part's original timbre, including a non-GM bank. */
export function playableInstrumentChange(sound: Element, identity: Element, part: Element) {
  const patch = pairedPatch(sound, identity);
  if (!patch) return false;
  if (instrumentSoundPreset(identity, patch)) return true;
  const matches = (value: Element) => value.getAttribute('id') === identity.getAttribute('id');
  const initial = childElements(part, 'score-instrument').find(matches), midi = childElements(part, 'midi-instrument').find(matches);
  return !!initial && !!midi && childText(initial, 'instrument-sound') === childText(identity, 'instrument-sound') &&
    Number(childText(midi, 'midi-program')) === Number(childText(patch, 'midi-program')) &&
    Number(childText(midi, 'midi-bank') ?? 1) === Number(childText(patch, 'midi-bank') ?? 1);
}

export function instrumentChangeAt(index: Index, position: ScoreStaffRolePosition) {
  const offset = new Fraction(position.offset);
  const direction = index.annotations.directions.find(({ view, element }) =>
    view.position.partId === position.partId && view.position.measureIndex === position.measureIndex &&
    (view.position.staff ?? 1) === position.staff && offset.equals(view.position.offset) && isInstrumentChangeElement(element));
  if (!direction) return;
  const sound = child(direction.element, 'sound'), type = child(direction.element, 'direction-type');
  const preset = sound && instrumentChangePreset(sound);
  if (preset && type) return { presetId: preset.id, label: childText(type, 'words') ?? preset.name };
}

export function instrumentChangeRoute(index: Index, partId: string) {
  const measures = index.measures.filter(bar => bar.partId === partId);
  const root = measures[0]?.element.ownerDocument!.documentElement!;
  const list = root && child(root, 'part-list');
  const part = list && childElements(list, 'score-part').find(value => value.getAttribute('id') === partId);
  if (!part) return;
  const definitions = childElements(part, 'score-instrument'), patches = childElements(part, 'midi-instrument');
  const definition = definitions[0], patch = patches[0];
  const id = definition?.getAttribute('id') ?? patch?.getAttribute('id');
  if (definitions.length > 1 || patches.length > 1 || (definition || patch) && !id ||
      definition && definition.getAttribute('id') !== id || patch && (patch.getAttribute('id') !== id ||
        child(patch, 'midi-unpitched'))) return;
  for (const bar of measures) for (const context of staffContexts(bar)) {
    const clef = context.clefs.get(1), setup = context.staffSetups.get(1);
    if (context.staffCount !== 1 || setup?.effective.some(value => value !== undefined) ||
        clef && !['C', 'F', 'G'].includes(childText(clef, 'sign')?.trim() ?? '')) return;
  }
  for (const { view, element } of index.notes.values()) if (view.partId === partId) {
    if (view.staff !== 1 || view.kind === 'unpitched' || view.tab ||
        childElements(element, 'instrument').some(reference => reference.getAttribute('id') !== id)) return;
  }
  return { part, id, definition, patch, measures };
}

export function supportsInstrumentChanges(index: Index, partId: string): boolean {
  return !!instrumentChangeRoute(index, partId);
}
