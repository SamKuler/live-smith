import type { InteractiveToolResult } from '../../tools/author-contract.js';
import { AUDITION_TICK, createAuditionAudio, type AuditionAudio } from './midi-audition-audio.js';
import { AUDITION_DENSITY_ERROR, assertAuditionCapacity, auditionNoteDuration, createAuditionScore, type AuditionScore } from './midi-audition-timing.js';

type Score = { result: InteractiveToolResult; timing: AuditionScore };
export type AuditionStatus = 'stopped' | 'starting' | 'playing' | 'paused' | 'ended';

export function createMidiAudition(options: { changed(): void; failed(message: string): void; createAudio?: () => AuditionAudio }) {
  let current: Score | undefined, pending: Score | undefined;
  let audio: AuditionAudio | undefined;
  let status: AuditionStatus = 'stopped';
  let generation = 0, speed = 1, volume = .6, loop = false;
  let offset = 0, anchor = 0, cursor = 0, finishAt: number | undefined;
  const deletedResults = new Set<string>();

  function position() {
    if (!current) return 0;
    return Math.max(0, Math.min(current.timing.duration,
      status === 'playing' && audio ? offset + (audio.now() - anchor) * speed : offset));
  }
  function release() {
    ++generation;
    const owner = audio; audio = undefined;
    owner?.silence(); owner?.dispose(); finishAt = undefined;
  }
  function stop(clear = false) {
    release(); status = 'stopped'; offset = 0;
    if (pending) current = pending;
    pending = undefined;
    if (clear) current = undefined;
    options.changed();
  }
  function fail(reason: unknown) {
    stop();
    options.failed(reason instanceof Error && reason.message === AUDITION_DENSITY_ERROR ? reason.message : 'MIDI audition is unavailable. Try again.');
  }
  function schedule(time: number) {
    const owner = audio;
    if (!owner || !current || status !== 'playing') return;
    if (finishAt !== undefined) {
      if (owner.now() >= finishAt) { release(); status = 'ended'; offset = current.timing.duration; options.changed(); }
      return;
    }
    try {
      const until = time + AUDITION_TICK;
      while (current) {
        const score = current.timing;
        const boundary = anchor + (score.duration - offset) / speed;
        while (cursor < score.notes.length) {
          const note = score.notes[cursor]!;
          const start = anchor + (note.start - offset) / speed;
          if (start >= until || start >= boundary) break;
          cursor++;
          owner.note(note, start, auditionNoteDuration(note, speed));
        }
        if (boundary >= until) break;
        if (!loop) { finishAt = boundary; owner.silence(boundary); break; }
        if (pending) { owner.cut(boundary); current = pending; pending = undefined; options.changed(); }
        anchor = boundary; offset = 0; cursor = 0;
      }
    } catch (reason) { fail(reason); }
  }
  async function play() {
    if (!current?.timing.notes.length || status === 'playing' || status === 'starting') return;
    if (status === 'ended') offset = 0;
    const request = ++generation;
    let owner: AuditionAudio | undefined;
    try {
      assertAuditionCapacity(current.timing, speed, loop);
      owner = (options.createAudio ?? createAuditionAudio)();
      audio = owner; status = 'starting'; options.changed();
      await owner.resume();
      if (request !== generation || audio !== owner) return;
      owner.volume(volume);
      anchor = owner.start(schedule);
      cursor = 0;
      while (cursor < current.timing.notes.length && current.timing.notes[cursor]!.start < offset) {
        const note = current.timing.notes[cursor++]!;
        const remaining = Math.min(note.end, note.start + auditionNoteDuration(note, speed) * speed) - offset;
        if (remaining > 0) owner.note(note, anchor, remaining / speed);
      }
      status = 'playing'; options.changed();
    } catch (reason) { if (request === generation) fail(reason); }
  }
  function pause() {
    if (status !== 'playing' && status !== 'starting') return;
    offset = position(); release(); status = 'paused'; options.changed();
  }
  function reconcileDeletedResults(ids: readonly string[]) {
    for (const id of ids) deletedResults.add(id);
    const deleted = (score: Score | undefined) => score !== undefined && deletedResults.has(score.result.resultId);
    const currentDeleted = deleted(current), pendingDeleted = deleted(pending);
    if (!currentDeleted && !pendingDeleted) return;
    release(); status = 'stopped'; offset = 0;
    current = pending && !pendingDeleted ? pending : currentDeleted ? undefined : current;
    pending = undefined;
    options.changed();
  }
  return {
    snapshot() {
      const seconds = position();
      return { status, result: current?.result, positionSeconds: seconds, durationSeconds: current?.timing.duration ?? 0,
        beat: current?.timing.beatAtSeconds(seconds) ?? 0, loop, speed, volume };
    },
    setResult(result: InteractiveToolResult) {
      const existing = [current, pending].find(score => score?.result.resultId === result.resultId);
      const saved = result.saved ?? existing?.result.saved;
      result = { ...result, ...(saved ? { saved } : {}) };
      if (deletedResults.has(result.resultId)) return;
      if (existing) { existing.result = result; options.changed(); return; }
      const next = { result, timing: createAuditionScore(result.output, result.midiFile) };
      if (!next.timing.notes.length) { stop(true); current = next; options.changed(); return; }
      if (status === 'playing' && loop) {
        try { assertAuditionCapacity(next.timing, speed, true); pending = next; }
        catch (reason) { fail(reason); current = next; options.changed(); }
      } else { stop(true); current = next; options.changed(); }
    },
    reconcileDeletedResults,
    play,
    pause,
    stop,
    setLoop(value: boolean) {
      if (current && value) {
        try { assertAuditionCapacity(current.timing, speed, true); if (pending) assertAuditionCapacity(pending.timing, speed, true); }
        catch (reason) { fail(reason); return; }
      }
      const restart = value && finishAt !== undefined;
      if (restart) pause();
      loop = value;
      if (!loop && pending) { const next = pending; stop(true); current = next; }
      options.changed();
      if (restart) void play();
    },
    setSpeed(value: number) {
      const resume = status === 'playing' || status === 'starting';
      if (resume) pause();
      speed = value; options.changed();
      if (resume) void play();
    },
    setVolume(value: number) { volume = value; audio?.volume(value); options.changed(); },
  };
}
export type MidiAudition = ReturnType<typeof createMidiAudition>;
