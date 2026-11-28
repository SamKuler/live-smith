import type { Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { playbackContext, playbackRuns } from './playback-clock.js';
import { playbackPasses } from './global-controls.js';
import { playbackItinerary } from './playback-itinerary.js';
import { boundPartChannels, declaredInstrumentChannels, partInstruments, routedInstrument } from './playback-instruments.js';
import { notePlaybackControls, noteStatesInRun } from './note-playback-controls.js';
import { noteVelocityValue, playbackDynamicValue, playbackNoteContext, velocityToSoundDynamics } from './playback-note.js';
import { indexPlaybackTies, indexScoreTies, indexTieConnections, tieNumber, type PlaybackTieIndex, type PlaybackTieNote, type ScoreTieIndex } from './ties.js';
import { ScoreError, type ScorePerformanceGroup } from './types.js';
import { child } from './xml.js';

type NoteIndex = ReturnType<typeof indexMusicXml>;
const playable = (note: IndexedScoreNote) => !note.alternate && !note.view.cue && note.view.kind !== 'rest';

function velocityTieGroups(notes: PlaybackTieNote[], applies: (note: IndexedScoreNote, value: string | null) => boolean,
  written: () => ScoreTieIndex): PlaybackTieIndex & { competitors: ReadonlySet<string> } {
  const sounding = indexPlaybackTies(notes, applies);
  if (!notes.some(note => note.velocity === 0)) return { ...sounding, competitors: sounding.uncertain };

  const complete = new Map([...sounding.groups].filter(([id]) => !sounding.uncertain.has(id)));
  const potential = indexPlaybackTies(notes.map(note => note.velocity === 0 ? {...note, velocity: 1} : note), applies);
  const byNote = new Map(notes.map(note => [note.source, note]));
  const unknownPitches = notes.filter(note => note.pitch === undefined);
  for (const family of new Set(potential.groups.values())) {
    const missing = family.filter(note => !complete.has(note.view.id));
    if (!missing.length) continue;
    // A complete component even with every possible competitor has just one membership.
    if (!potential.uncertain.has(family[0]!.view.id)) {
      for (const note of missing) complete.set(note.view.id, family);
      continue;
    }
    const notation = written();
    const neighbors = [...new Set([...family.map(note => byNote.get(note)!), ...unknownPitches])];
    // Try the proposed written sustain on its sound route with other unisons at their actual velocities.
    for (const cohort of new Set(missing.map(note => notation.groups.get(note.view.id)!))) {
      if (cohort.some(note => notation.ambiguous.has(note.view.id)) || !cohort.some(note => byNote.get(note)?.velocity === 0)) continue;
      const selected = new Set(cohort);
      const revived = indexPlaybackTies(neighbors.map(note => selected.has(note.source) ? {...note, velocity: 1} : note), applies);
      const first = cohort[0]!.view.id, peers = revived.groups.get(first);
      if (peers && !revived.uncertain.has(first) && peers.length === selected.size && peers.every(note => selected.has(note))) {
        for (const note of peers) complete.set(note.view.id, peers);
      }
    }
  }
  return { groups: complete, uncertain: new Set([...potential.groups.keys()].filter(id => !complete.has(id))), competitors: potential.uncertain };
}

/** A bound recording owns its fragments. For native notes only sounding ties join attacks. */
export function noteVelocityTargets<K>(index: NoteIndex, bindings: ReadonlyMap<string, K>, groups: readonly ScorePerformanceGroup[]) {
  const recorded = new Map<K, IndexedScoreNote[]>(), tied = new Map<string, IndexedScoreNote[]>();
  for (const note of index.notes.values()) {
    const owner = bindings.get(note.view.id);
    if (owner !== undefined) {
      const peers = recorded.get(owner) ?? [];
      peers.push(note); recorded.set(owner, peers);
    } else if (playable(note) && child(note.element, 'tie')) {
      const lane = JSON.stringify([note.view.partId, note.view.voice]), peers = tied.get(lane) ?? [];
      peers.push(note); tied.set(lane, peers);
    }
  }

  const resolved = new Map<string, readonly IndexedScoreNote[]>();
  const sensitive = new Map<string, { inheritedSilence: Set<boolean>; refresh(): void }>();
  let clock: ReturnType<typeof measureTimeline> | undefined, path: ReturnType<typeof playbackItinerary> | undefined;
  function resolveLane(lane: readonly IndexedScoreNote[]) {
    clock ??= measureTimeline(index); path ??= playbackItinerary(clock);
    const { partDeclaration, view: { partId } } = lane[0]!;
    const {channels} = declaredInstrumentChannels(partDeclaration.parentNode as Element, boundPartChannels(groups), false, new Set([partId]));
    const instruments = partInstruments(partDeclaration, channels, routedInstrument);
    const changes = notePlaybackControls(index.measures, clock, { part: partId, dynamics: true, staves: new Set(lane.map(note => note.view.staff)) });
    const points = lane.map(note => {
      const measure = clock!.measureMap.get(measureKey(partId, note.view.measureIndex))!;
      const start = clock!.at(measure, new Fraction(note.view.at));
      return {note, start, end: start.add(note.view.duration), point: path!.point(measure, start, note.element)};
    });
    const pointByNote = new Map(points.map(point => [point.note, point]));
    const runs = playbackRuns(path);
    if (lane.length * runs.length > 400000) throw new ScoreError('invalid-edit', 'Playback state resolution exceeds the 400000-step MIDI processing budget.');
    const visits = runs.map(run => ({
      states: noteStatesInRun(clock!, path!, run, [...lane], changes, instruments, routedInstrument),
      applies(note: IndexedScoreNote, value: string | null) {
        const {point} = pointByNote.get(note)!;
        return path!.applies(playbackPasses(value), point, playbackContext(run, point));
      },
    }));
    // Only notes meeting at the same numbered boundary can affect each other's sounding identity.
    const boundaries = indexTieConnections(lane, (note, edge) => {
      const number = tieNumber(note, edge);
      if (number === undefined) return;
      const point = pointByNote.get(note)!;
      return JSON.stringify([number, (edge === 'start' ? point.end : point.start).toFraction()]);
    });
    let written: ScoreTieIndex | undefined;
    for (const family of new Set(boundaries.groups.values())) {
      function refresh() {
        const uncertain = new Set<string>(), signatures = new Map<string, string>();
        for (const {view: {id}} of family) { resolved.delete(id); sensitive.delete(id); }
        for (const {states, applies} of visits) {
          const source = family.map(note => {
            const {start, end} = pointByNote.get(note)!;
            return { ...playbackNoteContext(note, states.get(note.view.id)!), start, end };
          });
          const ties = velocityTieGroups(source, applies, () => written ??= indexScoreTies(lane));
          for (const id of ties.competitors) {
            const entry = sensitive.get(id) ?? { inheritedSilence: new Set<boolean>(), refresh };
            entry.inheritedSilence.add(states.get(id)!.velocity === 0);
            sensitive.set(id, entry);
          }
          for (const id of ties.uncertain) uncertain.add(id);
          for (const members of new Set(ties.groups.values())) {
            const key = JSON.stringify(members.map(n => n.view.id).sort());
            for (const {view: {id}} of members) {
              if (signatures.has(id) && signatures.get(id) !== key) uncertain.add(id);
              signatures.set(id, key); resolved.set(id, members);
            }
          }
        }
        for (const {view: {id}} of family) {
          const members = resolved.get(id);
          if (!members || members.some(member => uncertain.has(member.view.id))) resolved.set(id, []);
        }
      }
      refresh();
    }
  }

  function members(id: string): readonly IndexedScoreNote[] {
    const note = index.notes.get(id);
    if (!note || !playable(note)) return [];
    const owner = bindings.get(id);
    if (owner !== undefined) {
      const peers = recorded.get(owner)!;
      return peers.every(playable) ? peers : [];
    }
    if (!child(note.element, 'tie')) return [note];
    if (!resolved.has(id)) {
      const lane = tied.get(JSON.stringify([note.view.partId, note.view.voice]))!;
      try { resolveLane(lane); }
      catch (error) {
        if (!(error instanceof ScoreError)) throw error;
        for (const member of lane) resolved.set(member.view.id, []);
      }
    }
    return resolved.get(id)!;
  }
  function write(notes: readonly IndexedScoreNote[], velocity: number | null) {
    const previous = noteVelocityValue(notes);
    if (previous === velocity) return;
    const refresh = new Set<() => void>();
    for (const {element, view: {id}} of notes) {
      const affected = sensitive.get(id);
      if (affected) {
        const raw = element.getAttribute('dynamics');
        const oldVelocity = raw === null ? null : playbackDynamicValue(raw);
        for (const silent of affected.inheritedSilence) {
          const before = oldVelocity === null ? silent : oldVelocity === 0;
          const after = velocity === null && silent;
          if (oldVelocity === undefined || before !== after) refresh.add(affected.refresh);
        }
      }
      if (velocity === null) element.removeAttribute('dynamics');
      else element.setAttribute('dynamics', velocityToSoundDynamics(velocity));
    }
    for (const resolve of refresh) resolve();
  }
  return { members, write };
}
