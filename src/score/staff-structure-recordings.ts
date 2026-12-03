import Fraction from 'fraction.js';
import { isDeepStrictEqual } from 'node:util';
import { finishPlayback } from './finish-playback.js';
import { orderedClipNotes, type ClipPlaybackExpression } from './clip-midi-export.js';
import { performanceNotes } from './midi-performance.js';
import { xmlPlaybackSteps } from './midi-export.js';
import { playbackBindingKey, linkedAttackVelocity } from './playback-bindings.js';
import { linkedSourceAttack, recordedNotePlayback, sourceNoteProjector } from './source-playback.js';
import { decimalText } from './rhythm-time.js';
import { NOTE_PLAYBACK_FIELDS, readNotePlayback, writeNotePlayback } from './note-playback.js';
import { noteVelocityValue, velocityToSoundDynamics } from './playback-note.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { writtenNoteBeat } from './section-note-beats.js';
import { ScoreError, type ScoreDocument } from './types.js';
import { uiMessage } from '../i18n/ui-message.js';

interface RecordedEvent extends ClipPlaybackExpression { start: Fraction; end: Fraction; velocity: number; release?: number | undefined; channel?: number; clip: boolean }
type Index = ReturnType<typeof indexMusicXml>;

function carry(from: IndexedScoreNote, to: IndexedScoreNote, attack: boolean) {
  if (from === to) return;
  for (const field of attack ? ['attack','dynamics','time-only','pizzicato'] : ['release','end-dynamics']) {
    const raw = from.element.getAttribute(field);
    if (raw === null) to.element.removeAttribute(field);
    else to.element.setAttribute(field,field === 'attack' || field === 'release' ?
      decimalText(new Fraction(raw).div(from.divisions).mul(to.divisions)) : raw);
  }
  if (attack) {
    const playback = readNotePlayback(from.element);
    writeNotePlayback(to.element,Object.fromEntries(NOTE_PLAYBACK_FIELDS.map(field => [field,playback[field] ?? null])));
  }
}

/** Removing a written segment can expose a different attack or release on a capture with residual timing. */
export function retainStaffRecordings(document: ScoreDocument, index: Index, partId: string, staff: number) {
  const affected = new Set<string>(), retained = new Set<string>();
  for (const b of document.bindings) {
    const note = index.notes.get(b.noteId)!;
    if (note.view.partId !== partId) continue;
    (note.view.staff === staff ? affected : retained).add(playbackBindingKey(b.source.groupId,b.source.sourceId));
  }
  for (const key of affected) if (!retained.has(key)) affected.delete(key);
  if (!affected.size) return;
  const events = new Map<string,RecordedEvent>();
  for (const group of document.groups) {
    if (group.kind === 'clip') for (const {source,start,end} of orderedClipNotes(group,true)) {
      const key = playbackBindingKey(group.id,source.id);
      if (affected.has(key)) events.set(key,{...source,start,end,velocity:source.velocity ?? 100,release:source.releaseVelocity,clip:true});
    } else for (const note of performanceNotes(group.performance)) {
      const key = playbackBindingKey(group.id,note.id), ppq = group.performance.ticksPerQuarterNote;
      if (affected.has(key)) events.set(key,{start:new Fraction(note.startTick,ppq),end:new Fraction(note.endTick,ppq),velocity:note.velocity,release:note.releaseVelocity,channel:note.channel-1,clip:false});
    }
  }
  function inspect(score: ScoreDocument, native: Index) {
    const parts = new Set([partId]), excluded = new Set(score.bindings.map(b => b.noteId));
    const xml = finishPlayback(xmlPlaybackSteps(score,{parts},{excluded},true,{index:native,unavailable:new Set()}));
    const project = sourceNoteProjector(xml,parts);
    return new Map([...events].map(([key,event]) => {
      const binding = xml.bindings.get(key)!;
      const visits = xml.runs.map((_,i) => project(binding,event.start,event.end,i));
      const releaseIds = new Set(visits.flatMap(v => v?.releaseNoteId ? [v.releaseNoteId] : []));
      const release = releaseIds.size ? noteVelocityValue(Array.from(releaseIds,id=>native.notes.get(id)!),'end-dynamics') : null;
      const state = {
        visits: visits.map(v => v && [v.on.toFraction(),v.off.toFraction(),v.velocity ?? event.velocity,v.release ?? event.release,v.channel ?? event.channel,recordedNotePlayback(v.attackNote,event)]),
        linked: event.clip && [linkedAttackVelocity(binding) ?? event.velocity,typeof release==='number'?release:event.release,
          recordedNotePlayback(linkedSourceAttack(xml.clock,binding,event.start),event)],
      };
      return [key,{state,binding,clock:xml.clock,visits}];
    }));
  }
  const original = inspect(document,index);
  const inherited = new Map<string,{noteId:string;velocity:number}>();
  function carryExpression() {
    for (const [key,{binding,clock,visits}] of original) {
      const event = events.get(key)!;
      const ordered = [...binding.notes].sort((a,b)=>new Fraction(a.view.at).compare(b.view.at));
      const notes = ordered.filter(n=>n.view.staff!==staff);
      const left = ordered.indexOf(notes[0]!), right = ordered.indexOf(notes.at(-1)!);
      const gap = ordered.slice(left,right).find(n=>n.view.staff===staff);
      if (gap) throw new ScoreError('invalid-edit',uiMessage('Source {source}, part {part}, staff {staff}, measure {measure}: removing a middle segment would disconnect this recording.',{source:key,part:partId,staff,measure:gap.view.measureIndex+1}));
      const attack = (group: IndexedScoreNote[]) => linkedSourceAttack(clock,{...binding,notes:group},event.start)!;
      const release = (group: IndexedScoreNote[]) => group.findLast(n=>writtenNoteBeat(clock,n).compare(event.end)<0) ?? group[0]!;
      const oldAttack = attack(ordered), nextAttack = attack(notes);
      carry(oldAttack,nextAttack,true);
      carry(release(ordered),release(notes),false);
      // Explicit per-staff dynamics can disappear with the old attack's staff.
      const velocities = new Set(visits.flatMap(v=>v?.attackNote===oldAttack && v.velocity!==undefined ? [v.velocity] : []));
      if (oldAttack!==nextAttack && velocities.size===1 && !oldAttack.element.hasAttribute('dynamics'))
        inherited.set(key,{noteId:nextAttack.view.id,velocity:[...velocities][0]!});
    }
  }
  function verify(candidate: ScoreDocument, native: Index) {
    let current = inspect(candidate,native);
    let refreshed = false;
    for (const [key,{noteId,velocity}] of inherited) if (!isDeepStrictEqual(current.get(key)!.state,original.get(key)!.state)) {
      native.notes.get(noteId)!.element.setAttribute('dynamics',velocityToSoundDynamics(velocity));
      refreshed = true;
    }
    if (refreshed) current = inspect(candidate,native);
    for (const [key,{state,binding}] of original) if (!isDeepStrictEqual(current.get(key)!.state,state))
      throw new ScoreError('invalid-edit',uiMessage('Source {source}, part {part}, staff {staff}, measure {measure}: the surviving segments cannot retain the recorded playback expression.',{
        source:key,part:partId,staff,measure:binding.notes.find(n=>n.view.staff===staff)!.view.measureIndex+1}));
  }
  return {carryExpression,verify};
}
