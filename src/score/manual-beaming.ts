import Fraction from 'fraction.js';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { beamDepth, beamGroups, beamLevel, supportedHook, writeBeamValue } from './rhythm-beams.js';
import { ScoreError, type ScoreBeamEdit } from './types.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { hasBeamFlag, setBeamFlag } from './beam-flags.js';
import { childElements, directText } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
const invalid = (message: string): never => { throw new ScoreError('invalid-edit',message); };
const levels = (note: IndexedScoreNote) => beamDepth(note.element,new Fraction(note.view.duration));
const endOf = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration);
function records(note: IndexedScoreNote) {
  return new Map(childElements(note.element,'beam').map(beam => [beamLevel(beam),beam]));
}

/** A stem owns the beaming of every pitch in its chord. Sort stems by the written clock, including backup/forward. */
export function beamSelection(index: Index, noteIds: readonly string[]) {
  const members = new Map<string, IndexedScoreNote>();
  for (const id of noteIds) {
    const member = index.notes.get(id);
    if (!member) throw new ScoreError('missing-note','The selected note is no longer in this score.');
    const leader = index.notes.get(member.chordLeaderId)!;
    if (member.view.staff !== leader.view.staff || member.view.voice !== leader.view.voice)
      invalid('Choose beam events on one staff and voice.');
    members.set(leader.view.id,leader);
  }
  const notes = [...members.values()].sort((a,b) => new Fraction(a.view.at).compare(b.view.at));
  if (notes.length < 2) invalid('Choose at least two consecutive notes for beaming.');
  const first = notes[0]!, last = notes.at(-1)!;
  const start = new Fraction(first.view.at), end = endOf(last);
  for (const [i,n] of notes.entries()) {
    if (n.view.staff !== first.view.staff || n.view.voice !== first.view.voice || n.view.partId !== first.view.partId || n.view.measureIndex !== first.view.measureIndex)
      invalid('Choose beam events on one staff and voice within one measure.');
    if (n.view.grace || n.view.cue !== first.view.cue || n.view.kind === 'rest' || levels(n) < 1)
      invalid('Choose measured eighth notes or shorter notes of the same cue size.');
    if (i && !endOf(notes[i-1]!).equals(n.view.at)) invalid('Choose consecutive beam events without rests, gaps or overlaps.');
  }
  const chordMarks: IndexedScoreNote[] = [];
  for (const n of index.notes.values()) {
    if (n.view.chord && members.has(n.chordLeaderId)) {
      if (n.view.staff !== first.view.staff || n.view.voice !== first.view.voice) invalid('Choose beam events on one staff and voice.');
      const owner = members.get(n.chordLeaderId)!;
      if (n.view.duration !== owner.view.duration || n.view.grace !== owner.view.grace || n.view.cue !== owner.view.cue ||
          levels(n) !== levels(owner) || childElements(n.element,'dot').length !== childElements(owner.element,'dot').length)
        invalid('Choose chord tones with a common written duration and stem.');
      const beams = records(n);
      if (beams.size) {
        const leader = records(owner);
        for (const [level, record] of beams) {
          const match = leader.get(level);
          if (!match || directText(match).trim() !== directText(record).trim())
            invalid('Resolve independent beam marks on this chord tone before editing the stem.');
        }
        chordMarks.push(n);
      }
    }
    if (n.view.partId !== first.view.partId || n.view.voice !== first.view.voice || n.view.staff !== first.view.staff ||
        n.view.cue !== first.view.cue || n.view.chord || n.view.grace || members.has(n.view.id)) continue;
    if (new Fraction(n.view.at).compare(end)<0 && endOf(n).compare(start)>0) invalid('Choose consecutive beam events without rests, gaps or overlaps.');
  }
  if (beamGroups([...index.notes.values()].filter(n=>n.view.partId===first.view.partId && n.view.voice===first.view.voice && n.view.cue===first.view.cue)).some(group =>
    group.members.some(n=>members.has(n.view.id)) && group.members.some(n=>!members.has(n.view.id))))
    invalid('Select the complete existing beam group.');
  const secondaryBreaks = new Set<string>();
  for (let i = 1; i < notes.length; i++) {
    const left = notes[i-1]!, right = notes[i]!;
    if (levels(left) >= 2 && levels(right) >= 2 && followsExisting(left,right,1)) secondaryBreaks.add(right.view.id);
  }
  return {notes, chordMarks, secondaryBreaks};
}

function followsExisting(left: IndexedScoreNote, right: IndexedScoreNote, level: number): boolean {
  const previous = records(left).get(level), next = records(right).get(level);
  return !(previous && !['begin','continue'].includes(directText(previous).trim()) ||
    next && !['continue','end'].includes(directText(next).trim()) ||
    level === 1 && (hasBeamFlag(left.element) || hasBeamFlag(right.element)));
}

export function editBeaming(index: Index, edit: ScoreBeamEdit): void {
  const { notes, chordMarks, secondaryBreaks } = beamSelection(index,edit.noteIds);
  const before = 'beforeNoteId' in edit.change ? index.notes.get(edit.change.beforeNoteId)?.chordLeaderId : undefined;
  const split = notes.findIndex(note => note.view.id === before);
  if ('beforeNoteId' in edit.change && split < 1)
    invalid('Choose a break before a selected note after the first event.');
  const depths = notes.map(levels);
  if (edit.change.kind === 'split-secondary' && !secondaryBreaks.has(notes[split]!.view.id))
    invalid('Choose a secondary break between two sixteenth notes or shorter notes.');
  const existing = notes.map(records);
  const result = notes.map(()=>new Map<number,string>());
  const flags = new Set<number>();
  const kind = edit.change.kind;
  if (kind !== 'auto') {
    let parent: boolean[] = [];
    for (let level = 1; level <= Math.max(...depths); level++) {
      const edges = notes.map((_,i) => {
        if (i === 0 || Math.min(depths[i]!,depths[i-1]!) < level || level > 1 && !parent[i]) return false;
        if (i === split && (kind === 'split-primary' || kind === 'split-secondary' && level === 2)) return false;
        if (level === 1 && kind === 'group') return true;
        return followsExisting(notes[i-1]!,notes[i]!,level);
      });
      for (const i of notes.keys()) {
        if (depths[i]! < level) continue;
        const left = edges[i], right = edges[i+1];
        if (left || right) result[i]!.set(level, left ? right ? 'continue' : 'end' : 'begin');
        else if (level === 1) flags.add(i);
        else if (!flags.has(i)) {
          const prior = existing[i]!.get(level), hook = prior && directText(prior).trim();
          result[i]!.set(level,supportedHook(result[i]!.get(level-1)!,hook));
        }
      }
      parent = edges;
    }
  }
  const positions = new Map(notes.map((note,i)=>[note.view.id,i]));
  for (const n of [...notes,...chordMarks]) {
    const i = positions.get(n.chordLeaderId)!, desired = result[i]!, marks = records(n);
    if ([...marks.values()].some(mark => mark.getAttribute('repeater') === 'yes'))
      invalid('Convert the imported repeater beam to a tremolo before editing its beaming.');
    if (marks.size !== childElements(n.element,'beam').length) invalid('Resolve duplicate beam levels on this note first.');
    for (const [level,beam] of marks) if (!desired.has(level)) writeBeamValue(beam,null);
    for (const [level,type] of desired) {
      const beam = marks.get(level) ?? appendOrderedNoteChild(n.element,'beam');
      if (!marks.has(level)) beam.setAttribute('number',String(level));
      writeBeamValue(beam,type);
    }
    if (!n.view.chord) setBeamFlag(n.element,flags.has(i));
  }
}
