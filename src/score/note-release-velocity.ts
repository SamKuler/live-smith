import Fraction from 'fraction.js';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { finishPlayback } from './finish-playback.js';
import { xmlPlaybackSteps } from './midi-export.js';
import { clipPlaybackNotes } from './clip-midi-export.js';
import { performanceNotes } from './midi-performance.js';
import { playbackBindingKey } from './playback-bindings.js';
import { recordedReleaseReader, sourceNoteProjector } from './source-playback.js';
import { ScoreError, type ScoreDocument } from './types.js';

/** An authored endpoint must belong to the same complete native sustain on every visit. */
function releaseOwnership() {
  const owners = new Map<string, string>(), endpoints = new Map<string, Set<string>>();
  const uncertain = new Set<string>();
  return {
    visit(key: string, members: Iterable<string>, terminal: string | undefined) {
      if (terminal === undefined) uncertain.add(key);
      else {
        const ids = endpoints.get(key) ?? new Set<string>();
        ids.add(terminal); endpoints.set(key, ids);
      }
      for (const id of members) {
        const previous = owners.get(id);
        if (previous !== undefined && previous !== key) { uncertain.add(previous); uncertain.add(key); }
        owners.set(id, key);
      }
    },
    read(id: string) {
      const owner = owners.get(id);
      return owner === undefined || uncertain.has(owner) ? undefined : endpoints.get(owner);
    },
  };
}

export function scoreReleaseTargets(document: ScoreDocument, index: ReturnType<typeof indexMusicXml>) {
  type Targets = ReturnType<typeof releaseOwnership>['read'];
  const byPart = new Map<string, Targets>();
  const groups = document.version === 2 ? document.groups : [];
  const excluded = new Set(document.version === 2 ? document.bindings.map(b => b.noteId) : []);
  function project(parts?: Set<string>) {
    const unavailable = new Set<string>(), ownership = releaseOwnership();
    const xml = finishPlayback(xmlPlaybackSteps(document, parts ? {parts} : {}, {excluded}, true, {index, unavailable}));
    for (const note of xml.notes) {
      const members = [...note.sourceNoteIds];
      ownership.visit('native:' + note.logicalId, members, note.sourceComplete && !members.some(id => unavailable.has(id)) ? note.releaseNoteId ?? note.source.view.id : undefined);
    }
    const releaseEnds = recordedReleaseReader(xml, sourceNoteProjector(xml, parts));
    function recording(key: string, start: Fraction, end: Fraction, velocity: number) {
      const binding = xml.bindings.get(key);
      if (!binding || parts && !parts.has(binding.notes[0]!.view.partId)) return;
      const members = binding.notes.map(note => note.view.id);
      if (members.some(id => unavailable.has(id))) return;
      for (const id of releaseEnds(key, start, end, velocity) ?? []) ownership.visit(key, members, id);
    }
    for (const group of groups) {
      if (group.kind === 'clip') for (const note of clipPlaybackNotes(group))
        recording(playbackBindingKey(group.id, note.source.id), note.start, note.end, note.velocity);
      else {
        const ppq = group.performance.ticksPerQuarterNote;
        for (const note of performanceNotes(group.performance))
          recording(playbackBindingKey(group.id, note.id), new Fraction(note.startTick, ppq), new Fraction(note.endTick, ppq), note.velocity);
      }
    }
    return ownership.read;
  }
  let whole: Targets | undefined, triedWhole = false;
  return (id: string): IndexedScoreNote[] => {
    const note = index.notes.get(id);
    if (!note || note.view.kind === 'rest' || note.view.cue || note.alternate) return [];
    if (!triedWhole) {
      triedWhole = true;
      try { whole = project(); } catch (error) { if (!(error instanceof ScoreError)) throw error; }
    }
    const part = note.view.partId;
    let targets = whole ?? byPart.get(part);
    if (!targets) {
      try { targets = project(new Set([part])); }
      catch (error) { if (!(error instanceof ScoreError)) throw error; targets = () => undefined; }
      byPart.set(part, targets);
    }
    return Array.from(targets(id) ?? [], end => index.notes.get(end)!);
  };
}
