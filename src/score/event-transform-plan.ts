import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { tiedNotes, assertCompleteSourceTies } from './ties.js';
import { rational } from './rhythm-time.js';
import { tupletAt, ratioFor, type RhythmTuplet } from './rhythm-tuplets.js';
import { uiMessage } from '../i18n/ui-message.js';
import { ScoreError, type ScoreEventLane, type ScoreEventTransform } from './types.js';
import type { Change } from './rhythm-edit.js';

const laneKey = (lane: ScoreEventLane) => JSON.stringify([lane.partId, lane.voice, lane.staff]);
const endOf = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration);
export function transformError(message: string): never {
  throw new ScoreError('invalid-edit', uiMessage(message));
}

/** Expand the selected logical events independently of their eventual destination. */
export function resolveTransformSelection(index: ReturnType<typeof indexMusicXml>, noteIds: readonly string[], anchorNoteId: string, sourcePeers?: (id: string) => readonly string[] | undefined, sourceTuplets?: ReadonlyMap<string, RhythmTuplet>) {
  const lookup = (id: string) => { const note = index.notes.get(id); if (!note) throw new ScoreError('missing-note', 'The selected note is no longer in this score.'); return note; };
  const selected = new Set<string>(), events: IndexedScoreNote[][] = [];
  for (const id of noteIds) {
    if (selected.has(id)) continue;
    const note = lookup(id);
    if (note.view.grace) transformError('Grace notes are attached to this selection. Choose notes without attached grace notes.');
    const peers = (note.view.kind !== 'rest' ? sourcePeers?.(id)?.map(lookup) ?? tiedNotes(note, index.notes.values()) : [note]).sort((a, b) => new Fraction(a.view.at).compare(b.view.at));
    if (note.view.kind !== 'rest') assertCompleteSourceTies(peers);
    if ([...index.notes.values()].some(n => n.view.grace && n.view.partId === note.view.partId && n.view.voice === note.view.voice && new Fraction(n.view.at).equals(peers[0]!.view.at))) transformError('Grace notes are attached to this selection. Choose notes without attached grace notes.');
    for (let i = 1; i < peers.length; i++) if (!endOf(peers[i - 1]!).equals(peers[i]!.view.at)) transformError('Select the complete continuous sustained note.');
    peers.forEach(n => selected.add(n.view.id)); events.push(peers);
  }
  // A complete rhythmic group carries its plain rest members as part of its time structure.
  for (const peers of [...events]) {
    const root = peers[0]!, tuplet = sourceTuplets?.get(root.view.id) ?? tupletAt([...index.notes.values()], root.view.partId, root.view.voice, new Fraction(root.view.at));
    if (!tuplet || tuplet.complete === false) continue;
    const members = [...index.notes.values()].filter(n => n.view.partId === root.view.partId && n.view.voice === root.view.voice && new Fraction(n.view.at).compare(tuplet.start) >= 0 && endOf(n).compare(tuplet.end) <= 0);
    if (!members.filter(n => n.view.kind !== 'rest').every(n => selected.has(n.view.id))) continue;
    for (const rest of members.filter(n => n.view.kind === 'rest' && !selected.has(n.view.id))) {
      const plain = (e: Element): boolean => !e.namespaceURI && Array.from(e.attributes).every(a => !a.namespaceURI && (e !== rest.element || a.name === 'id')) && Array.from(e.childNodes).every(n => n.nodeType === 3 || n.nodeType === 1 && plain(n as Element)) && (e === rest.element || ['rest', 'duration', 'voice', 'type', 'dot', 'time-modification', 'actual-notes', 'normal-notes', 'normal-type', 'normal-dot', 'staff', 'notations', 'tuplet', 'tuplet-actual', 'tuplet-normal', 'tuplet-number', 'tuplet-type', 'tuplet-dot'].includes(e.localName!));
      if (plain(rest.element)) { selected.add(rest.view.id); events.push([rest]); }
    }
  }
  const anchor = lookup(anchorNoteId);
  if (!selected.has(anchor.view.id)) transformError('Choose an anchor inside the selected events.');
  return { selected, events, anchor };
}

/** Resolve one revision's complete occurrences before planning destination intervals. */
export function resolveEventTransform(index: ReturnType<typeof indexMusicXml>, edit: ScoreEventTransform, sourcePeers?: (id: string) => readonly string[] | undefined): Change[] {
  return planEventTransform(index, index, edit, sourcePeers);
}

/** Plan source events against the destination score without mixing their identities. */
export function planEventTransform(sourceIndex: ReturnType<typeof indexMusicXml>, index: ReturnType<typeof indexMusicXml>, edit: ScoreEventTransform, sourcePeers?: (id: string) => readonly string[] | undefined, sourceTuplets?: ReadonlyMap<string, RhythmTuplet>, preserveInstruments = false): Change[] {
  const { selected, events, anchor } = resolveTransformSelection(sourceIndex, edit.noteIds, edit.anchorNoteId, sourcePeers, sourceTuplets);
  const lookup = (id: string) => sourceIndex.notes.get(id)!;
  const measure = index.measures.find(m => m.partId === edit.target.partId && m.measureIndex === edit.target.measureIndex);
  const last = index.measures.filter(m => m.partId === edit.target.partId).at(-1);
  const offset = rational(edit.target.offset);
  if (!last || offset.compare(0) < 0 || (!measure && (edit.target.measureIndex !== last.measureIndex + 1 || !offset.equals(0))) || measure && offset.compare(measure.span) > 0) transformError('Choose a beat inside the measure.');
  const target = measure ? measure.start.add(offset) : last.start.add(last.span), delta = target.sub(anchor.view.at);
  const sourceLanes = new Map([...selected].map(id => { const v = lookup(id).view; return [laneKey(v), v] as const; }));
  const mappings = new Map<string, ScoreEventLane & { instrumentId?: string }>();
  for (const mapping of edit.lanes ?? []) {
    const key = laneKey(mapping.from);
    if (!sourceLanes.has(key) || mappings.has(key) || !mapping.to.voice.trim()) transformError('Map every selected source lane to one explicit destination.');
    mappings.set(key, mapping.to);
  }
  if (edit.lanes && mappings.size !== sourceLanes.size) transformError('Map every selected source lane to one explicit destination.');
  if (!edit.lanes) for (const [key, lane] of sourceLanes) mappings.set(key, { partId: lane.partId, voice: lane.voice, staff: lane.staff });
  if (mappings.get(laneKey(anchor.view))!.partId !== edit.target.partId) transformError('The anchor destination must match the target part.');
  return events.map(originals => {
    const root = originals[0]!, before = { start: new Fraction(root.view.at), end: endOf(originals.at(-1)!) }, after = { start: before.start.add(delta), end: before.end.add(delta) };
    if (after.start.compare(0) < 0) transformError('The selected events would move before the score begins.');
    const lanes = new Map(originals.map(note => [note.view.id, mappings.get(laneKey(note.view))!]));
    const destination = lanes.get(root.view.id)!;
    if (originals.some(note => { const lane = lanes.get(note.view.id)!; return lane.partId !== destination.partId || lane.voice !== destination.voice; })) transformError('Keep every segment of a sustained note in one destination part and voice.');
    if (!index.view.parts.some(p => p.id === destination.partId)) transformError('Choose a part that exists in this score.');
    if (root.view.kind !== 'pitched' && edit.pitch && (edit.pitch.chromatic !== 0 || edit.pitch.diatonic !== 0)) transformError('Select pitched notes before applying a pitch interval.');
    const tuplet = sourceTuplets?.get(root.view.id) ?? tupletAt([...sourceIndex.notes.values()], root.view.partId, root.view.voice, before.start), ratio = ratioFor(tuplet);
    return { originals, source: edit.mode === 'move' ? 'retain' : 'copy', before, after, partId: destination.partId, voice: destination.voice, staff: destination.staff, kind: root.view.kind, ratio, ...(tuplet ? { tuplet } : {}), transform: { root, lanes, ...(preserveInstruments ? { preserveInstruments: true } : {}), ...(edit.pitch ? { pitch: edit.pitch } : {}) } };
  });
}
