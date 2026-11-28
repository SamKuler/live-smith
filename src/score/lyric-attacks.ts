import Fraction from 'fraction.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { lyricLane } from './lyric-relations.js';
import { rational } from './rhythm-time.js';
import { indexScoreTies, tieNumber } from './ties.js';
import { ScoreError, type LyricFlowEdit } from './types.js';

export interface LyricSlot {
  members: IndexedScoreNote[]; carrier: IndexedScoreNote; attack?: IndexedScoreNote | undefined; ambiguous: boolean;
  index: number; at: Fraction; inRhythm: boolean;
}
/** The written sequence includes every lyric owner. Only ordinary pitched attacks take a text token. */
export function lyricAttacks(index: ReturnType<typeof indexMusicXml>, target: LyricFlowEdit['target'], ties = indexScoreTies(index.notes.values())) {
  let lane: string, start: Fraction | undefined;
  const selectedNotes: IndexedScoreNote[] = [];
  if (target.kind === 'selection') {
    for (const id of target.noteIds) {
      const note = index.notes.get(id);
      if (!note) throw new ScoreError('invalid-edit', 'Select notes in the current score.');
      selectedNotes.push(note);
    }
    if (!selectedNotes.length) throw new ScoreError('invalid-edit', 'Select notes in the current score.');
    lane = lyricLane(selectedNotes[0]!);
    if (selectedNotes.some(note => lyricLane(note) !== lane)) throw new ScoreError('invalid-edit', 'Choose lyric notes on one staff and in one voice.');
  } else {
    const { partId, staff, voice, measureIndex, offset } = target.position;
    const measure = index.measures.find(m => m.partId === partId && m.measureIndex === measureIndex), beat = rational(offset);
    if (!measure || beat.compare(0) < 0 || beat.compare(measure.span) > 0) throw new ScoreError('invalid-edit', 'Choose a lyric position inside the measure.');
    lane = JSON.stringify([partId, staff, voice]); start = measure.start.add(beat);
  }

  const written = new Map<string, IndexedScoreNote[]>();
  for (const note of index.notes.values()) if (lyricLane(note) === lane) {
    const {at,grace,cue} = note.view;
    // At a shared timestamp each printed grace/cue chord retains its own position in XML order.
    const key = JSON.stringify(grace || cue ? [at,grace,cue,note.chordLeaderId] : [at]);
    const members = written.get(key) ?? []; members.push(note); written.set(key,members);
  }
  const slots: LyricSlot[] = [], slotFor = new Map<IndexedScoreNote,LyricSlot>();
  for (const members of [...written.values()].sort((a,b) => new Fraction(a[0]!.view.at).compare(b[0]!.view.at))) {
    const inRhythm = !members[0]!.view.grace && !members[0]!.view.cue;
    const pitched = members.filter(note => note.view.kind === 'pitched');
    const attacks = inRhythm ? pitched.filter(note => ties.groups.get(note.view.id)![0] === note && (!tieNumber(note, 'stop') || ties.ambiguous.has(note.view.id))) : [];
    const attack = attacks.find(note => !note.view.chord) ?? attacks[0];
    const slot = { members, inRhythm, carrier: attack ?? pitched[0] ?? members[0]!, attack, at: new Fraction(members[0]!.view.at), index: slots.length,
      ambiguous: new Set(members.map(n => n.chordLeaderId)).size > 1 || pitched.some(n => ties.ambiguous.has(n.view.id)) };
    slots.push(slot); for (const member of members) slotFor.set(member,slot);
  }
  const selected = new Set<LyricSlot>();
  for (const note of selectedNotes) {
    const slot = slotFor.get(note)!;
    if (!slot.inRhythm || note.view.kind !== 'pitched') continue;
    if (ties.ambiguous.has(note.view.id)) throw new ScoreError('invalid-edit', 'Resolve the selected ambiguous tie before entering lyrics.');
    if (slot.attack) selected.add(slot);
    else {
      const first = slotFor.get(ties.groups.get(note.view.id)![0]!);
      if (!first) throw new ScoreError('invalid-edit', 'Select the lyric attack on its original staff.');
      selected.add(first);
    }
  }
  const eligible = slots.filter(s => s.attack && (start ? s.at.compare(start) >= 0 : selected.has(s)));
  return { slots, slotFor, eligible, ties };
}
