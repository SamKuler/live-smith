import Fraction from 'fraction.js';
import type { Fraction as OsmdFraction, Note, OpenSheetMusicDisplay, Pitch, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import { indexMusicXml } from '../../../score/index.js';
import type { ScoreIndex, ScoreNote } from '../../../score/types.js';
import { childElements, parseMusicXml, serializeMusicXml } from '../../../score/xml.js';

export interface ScoreEngravingSource {
  index: ScoreIndex;
  xml: string;
  voices: Map<string, Map<number, string>>;
}
export interface ScoreHeadBinding { sourceNote: Note; note: ScoreNote; graphical: VexFlowGraphicalNote; element: SVGElement }

/** Normalize MusicXML's string voices only in the engraver's disposable XML copy. */
export function prepareScoreEngraving(xml: string): ScoreEngravingSource {
  const document = parseMusicXml(xml), index = indexMusicXml(document).view;
  const groups = new Map<string, string>();
  for (const group of Array.from(document.getElementsByTagName('part-group'))) {
    const token = (group.getAttribute('number') ?? '1').replace(/[\x20\x09\x0d\x0a]+/g, ' ').replace(/^ | $/g, '');
    let mapped = groups.get(token);
    if (mapped === undefined) { mapped = String(groups.size + 1); groups.set(token, mapped); }
    group.setAttribute('number', mapped);
  }
  const voices = new Map<string, Map<number, string>>();
  for (const part of childElements(document.documentElement!, 'part')) {
    const forward = new Map<string, number>(), inverse = new Map<number, string>();
    for (const voice of Array.from(part.getElementsByTagName('voice'))) {
      const original = voice.textContent ?? '1';
      let normalized = forward.get(original);
      if (normalized === undefined) { normalized = forward.size + 1; forward.set(original, normalized); inverse.set(normalized, original); }
      voice.textContent = String(normalized);
    }
    // Omitted voices are voice 1 in MusicXML and must share its explicit representation.
    for (const note of Array.from(part.getElementsByTagName('note'))) {
      if (childElements(note, 'voice').length) continue;
      let normalized = forward.get('1');
      if (normalized === undefined) { normalized = forward.size + 1; forward.set('1', normalized); inverse.set(normalized, '1'); }
      const voice = document.createElement('voice'); voice.textContent = String(normalized);
      const before = childElements(note).find(entry => ['type', 'dot', 'accidental', 'time-modification', 'stem', 'notehead', 'staff', 'beam', 'notations', 'lyric'].includes(entry.localName ?? ''));
      note.insertBefore(voice, before ?? null);
    }
    voices.set(part.getAttribute('id')!, inverse);
  }
  return { index, xml: serializeMusicXml(document), voices };
}

const fraction = (value: OsmdFraction) => new Fraction(value.GetExpandedNumerator(), value.Denominator).mul(4).toFraction();
type Signature = { part: string; measure: number; staff: number; voice: string; at: string; grace: boolean; duration: string | null };
const bucket = (value: Signature) => JSON.stringify([value.part, value.measure, value.staff, value.voice, value.at, value.grace, value.duration]);
const key = (value: Signature, rest: boolean, pitch: readonly (string | number)[] | null) => JSON.stringify([bucket(value), rest, pitch]);
function collect<T>(map: Map<string, T[]>, id: string, value: T) { const entries = map.get(id) ?? []; entries.push(value); map.set(id, entries); }

/** Bind only a bijection. OSMD drops XML IDs and can merge or reparent source events. */
export function bindScoreHeads(renderer: OpenSheetMusicDisplay, source: ScoreEngravingSource, container: HTMLElement, pitchClass: typeof Pitch): {
  bindings: ScoreHeadBinding[]; unresolved: ScoreNote[];
} {
  const canonical = new Map<string, ScoreNote[]>(), rendered = new Map<string, Note[]>(), unpitched = new Set<string>();
  const starts = new Map(source.index.parts.map(part => [part.id, part.measures.map(measure => measure.at)]));
  for (const note of source.index.notes) {
    const signature: Signature = { part: note.partId, measure: note.measureIndex, staff: note.staff, voice: note.voice,
      at: new Fraction(note.at).sub(starts.get(note.partId)![note.measureIndex]!).toFraction(), grace: note.grace, duration: note.grace ? null : note.duration };
    if (note.kind === 'unpitched') unpitched.add(bucket(signature));
    const pitch = note.pitch ? [note.pitch.step, note.pitch.octave, note.pitch.alter ?? 0] : null;
    collect(canonical, key(signature, note.kind === 'rest', pitch), note);
  }
  const seen = new Set<Note>();
  for (const measure of renderer.Sheet.SourceMeasures) for (const vertical of measure.VerticalSourceStaffEntryContainers)
    for (const staff of vertical.StaffEntries) for (const voice of staff?.VoiceEntries ?? []) for (const note of voice.Notes) {
      if (seen.has(note)) continue;
      seen.add(note);
      const part = note.ParentStaff.ParentInstrument.IdString;
      const originalVoice = source.voices.get(part)?.get(note.ParentVoiceEntry.ParentVoice.VoiceId);
      if (originalVoice === undefined || note.ParentVoiceEntry.GraceAfterMainNote) continue;
      const signature: Signature = { part, measure: note.SourceMeasure.measureListIndex, staff: note.ParentStaff.Id, voice: originalVoice,
        at: fraction(note.ParentVoiceEntry.Timestamp), grace: !!note.IsGraceNote, duration: note.IsGraceNote ? null : fraction(note.Length) };
      // Unpitched display pitches are ordinary Pitch objects in OSMD; this bucket loses its kind evidence.
      if (unpitched.has(bucket(signature))) continue;
      const pitch = note.Pitch ? [pitchClass.getNoteEnumString(note.Pitch.FundamentalNote), note.Pitch.Octave + pitchClass.OctaveXmlDifference, note.Pitch.AccidentalHalfTones] : null;
      collect(rendered, key(signature, note.isRest(), pitch), note);
    }
  const candidates: ScoreHeadBinding[] = [];
  for (const [signature, notes] of canonical) {
    const sources = rendered.get(signature);
    if (notes.length !== 1 || sources?.length !== 1) continue;
    const note = sources[0]!;
    if (!note.isVisible()) continue;
    const graphical = renderer.EngravingRules.GNote(note) as VexFlowGraphicalNote | undefined;
    if (!graphical?.vfnote || !Number.isInteger(graphical.vfnoteIndex)) continue;
    const heads = graphical.getNoteheadSVGs();
    const members = graphical.parentVoiceEntry.notes.filter(member => (member as VexFlowGraphicalNote).vfnote?.[0] === graphical.vfnote[0]);
    const head = heads[graphical.vfnoteIndex];
    if (!head || heads.length !== members.length || !container.contains(head)) continue;
    candidates.push({ sourceNote: note, note: notes[0]!, graphical, element: head as unknown as SVGElement });
  }
  const owners = new Map<Element, ScoreHeadBinding[]>();
  for (const candidate of candidates) { const entries = owners.get(candidate.element) ?? []; entries.push(candidate); owners.set(candidate.element, entries); }
  const bindings = candidates.filter(candidate => owners.get(candidate.element)!.length === 1);
  const present = new Set(bindings.map(binding => binding.note.id));
  return { bindings, unresolved: source.index.notes.filter(note => !present.has(note.id)) };
}
