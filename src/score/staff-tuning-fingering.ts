import Fraction from 'fraction.js';
import { uiMessage } from '../i18n/ui-message.js';
import type { IndexedScoreNote } from './index.js';
import { notationChildren } from './notations.js';
import { fretForPitch } from './note-input-pitch.js';
import { setTab } from './operations.js';
import { playableStep, tuningRelations } from './staff-tuning-relations.js';
import type { TuningIndex } from './staff-tuning-slot.js';
import type { ScoreStaffTuningPosition } from './staff-tuning-types.js';
import { assignStrings } from './string-assignment.js';
import { ScoreError } from './types.js';
import { child } from './xml.js';

interface Tone {
  note: IndexedScoreNote; start: Fraction; end: Fraction; attack: Fraction; string: number;
  seed: boolean; canDisplace: boolean; frets: Map<number, number>;
}
interface Group {
  tones: Tone[]; string: number; options: number[]; conflicts: Set<Group>; blockers: Set<Group>;
}
function noAssignment(note: IndexedScoreNote): never {
  const { id, partId, measureIndex, staff } = note.view;
  throw new ScoreError('invalid-edit', uiMessage('No playable fingering for note {note} in part {part}, measure {measure}, staff {staff}.',
    { note: id, part: partId, measure: measureIndex + 1, staff }));
}

/** Enumerate simultaneous physical occupancies on this staff; grace events have their own chord clock. */
function overlaps(tones: Tone[], visit: (a: Tone, b: Tone) => void) {
  const pending = new Set<Tone>(), grace = new Map<string, Tone[]>();
  for (const tone of tones.sort((a, b) => a.start.compare(b.start))) {
    if (tone.note.view.grace) {
      const id = tone.note.chordLeaderId, chord = grace.get(id) ?? [];
      for (const member of chord) visit(member, tone);
      chord.push(tone); grace.set(id, chord);
    } else {
      for (const prior of pending) {
        if (prior.end.compare(tone.start) <= 0) pending.delete(prior);
        else visit(prior, tone);
      }
      pending.add(tone);
    }
  }
}

/** Try seeded groups with all other tones fixed, then free only their actual candidate-string blockers. */
function solveComponent(component: Group[]) {
  const active = new Set(component.filter(group => group.tones.some(t => t.seed)));
  while (true) {
    const groups = [...active], ids = new Map(groups.map((group, i) => [group, i]));
    const candidates = groups.map(group => {
      const occupied = new Set([...group.conflicts].filter(peer => !active.has(peer)).map(peer => peer.string));
      return group.options.filter(s => !occupied.has(s));
    });
    const neighbors = groups.map(group => [...group.conflicts].flatMap(peer => ids.has(peer) ? [ids.get(peer)!] : []));
    const assignment = assignStrings(candidates, neighbors);
    if ('chosen' in assignment) {
      for (const [i, string] of assignment.chosen) for (const tone of groups[i]!.tones) {
        if (tone.note.view.tab) setTab(tone.note.element, string, tone.frets.get(string)!);
      }
      return;
    }
    let expanded = false;
    for (const i of assignment.blocked) for (const peer of groups[i]!.blockers) if (!active.has(peer)) {
      active.add(peer); expanded = true;
    }
    if (!expanded) {
      const blocked = assignment.blocked.map(i => groups[i]!);
      const seed = blocked.flatMap(g => g.tones).find(t => t.seed) ?? groups.flatMap(g => g.tones).find(t => t.seed)!;
      noAssignment(seed.note);
    }
  }
}

export function refingerStaff(before: TuningIndex, after: TuningIndex, pos: ScoreStaffTuningPosition,
  sustainKeys: (notes: TuningIndex['notes']) => Map<string, string>) {
  const notes = new Map([...after.notes].filter(([, n]) => n.view.partId === pos.partId && n.view.staff === pos.staff &&
    n.view.kind !== 'rest' && n.declaredString !== undefined));
  const isSeed = (note: IndexedScoreNote) => {
    const i = note.declaredString! - 1;
    return !!note.view.tab && note.view.midiPitch !== undefined && note.tuning?.[i] !== before.notes.get(note.view.id)!.tuning?.[i];
  };
  if (![...notes.values()].some(isSeed)) return;
  const measure = before.measures.find(m => m.partId === pos.partId && m.measureIndex === pos.measureIndex)!;
  const editAt = measure.start.add(pos.offset);
  const keys = sustainKeys(before.notes), attacks = new Map<string, Fraction>();
  for (const [id, note] of before.notes) {
    const key = keys.get(id)!, start = new Fraction(note.view.at), earliest = attacks.get(key);
    if (!earliest || start.compare(earliest) < 0) attacks.set(key, start);
  }
  const relations = tuningRelations(before, keys, notes), tones = new Map<string, Tone>();
  for (const [id, note] of notes) {
    const old = before.notes.get(id)!, { tab, midiPitch } = note.view, string = note.declaredString!, seed = isSeed(note);
    const changedSetup = note.tuning?.length !== old.tuning?.length || note.tuning?.some((v, i) => v !== old.tuning?.[i]);
    const tech = notationChildren(note.element, 'technical');
    const physical = relations.fixedTechnique.has(id) || tech.some(e => child(e, 'harmonic') || child(e, 'bend'));
    const open = tech.some(e => child(e, 'open-string'));
    const valid = tab && midiPitch !== undefined && (!open || tab.fret === 0) &&
      fretForPitch(old.tuning?.[string - 1], midiPitch) === tab.fret;
    const frets = new Map<number, number>();
    if ((seed || valid) && tab && midiPitch !== undefined) {
      for (const [i, value] of (note.tuning ?? []).entries()) {
        const fret = fretForPitch(value, midiPitch);
        if (fret === undefined || open && fret !== 0 || relations.uncertainTie.has(id) && i + 1 !== string ||
          physical && (i + 1 !== string || old.tuning?.[i] !== value || fret !== tab.fret)) continue;
        frets.set(i + 1, fret);
      }
    } else if (!seed) frets.set(string, tab?.fret ?? 0);
    const start = new Fraction(note.view.at);
    const attack = attacks.get(keys.get(id)!)!;
    const canDisplace = !!valid && !!changedSetup && attack.compare(editAt) >= 0 && [...frets.keys()].some(candidate => candidate !== string);
    tones.set(id, { note, start, attack, end: start.add(note.view.duration), string, seed, canDisplace, frets });
  }
  const groupOf = new Map<string, Group>(), groups: Group[] = [];
  for (const [id, tone] of tones) {
    if (groupOf.has(id)) continue;
    const group: Group = { tones: [tone], string: tone.string, options: [], conflicts: new Set(), blockers: new Set() };
    groups.push(group); groupOf.set(id, group);
    for (const member of group.tones) for (const peer of relations.links.get(member.note.view.id) ?? []) {
      if (!groupOf.has(peer)) { groupOf.set(peer, group); group.tones.push(tones.get(peer)!); }
    }
    group.options = [...tone.frets.keys()].filter(s => group.tones.every(t => t.frets.has(s)));
    const oldFret = tone.note.view.tab?.fret ?? 0;
    group.options.sort((a, b) => Number(b === tone.string) - Number(a === tone.string) ||
      Math.abs(tone.frets.get(a)! - oldFret) - Math.abs(tone.frets.get(b)! - oldFret) || tone.frets.get(a)! - tone.frets.get(b)! || a - b);
  }
  for (const { kind, ids } of relations.techniques) {
    const group = groupOf.get(ids[0]!)!;
    group.options = group.options.filter(s => ids.every((id, i) => {
      if (!i) return true;
      const a = tones.get(ids[i - 1]!)!, b = tones.get(id)!;
      const from = a.frets.get(s)!, to = b.frets.get(s)!;
      return playableStep(kind, from, to) && Math.sign(to - from) === Math.sign(b.note.view.tab!.fret - a.note.view.tab!.fret);
    }));
  }
  function conflict(a: Tone, b: Tone, allowDisplacement: boolean) {
    const left = groupOf.get(a.note.view.id)!, right = groupOf.get(b.note.view.id)!;
    if (left === right) { left.options = []; return; }
    if (!left.options.includes(right.string) && !right.options.includes(left.string) && !left.options.some(s => right.options.includes(s))) return;
    left.conflicts.add(right); right.conflicts.add(left);
    if (allowDisplacement && b.canDisplace && b.attack.compare(a.start) >= 0 && left.options.includes(b.string)) left.blockers.add(right);
    if (allowDisplacement && a.canDisplace && a.attack.compare(b.start) >= 0 && right.options.includes(a.string)) right.blockers.add(left);
  }
  overlaps([...tones.values()], (a, b) => conflict(a, b, true));
  for (const [a, b] of relations.separate) conflict(tones.get(a)!, tones.get(b)!, false);
  const visited = new Set<Group>();
  for (const seed of groups) {
    if (visited.has(seed) || !seed.tones.some(t => t.seed)) continue;
    const component = [seed]; visited.add(seed);
    for (const group of component) for (const peer of group.conflicts) if (!visited.has(peer)) { component.push(peer); visited.add(peer); }
    solveComponent(component);
  }
}
