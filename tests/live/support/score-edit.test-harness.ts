import type { NoteDescription } from '@ableton-extensions/sdk';
import { captureScoreClip } from '../../../src/live/score-binding.js';
import { deriveScoreClipEditAction, type ScoreClipEditContext } from '../../../src/live/score-edit.js';
import { scoreClipFixture } from './score-clip.test-harness.js';

export function scoreEditFixture(kind: 'arrangement' | 'session' | 'take-lane' = 'arrangement', notes?: NoteDescription[]) {
  const f = scoreClipFixture(kind);
  f.clipData.notes = notes ?? [
    { pitch: 60, startTime: -0.25, duration: 1.125, velocity: 171.25, muted: true, probability: 1.5,
      velocityDeviation: -131.5, releaseVelocity: 201.5, selected: true },
    { pitch: 60, startTime: -0.25, duration: 1.125 },
    { pitch: 67, startTime: 18, duration: 2 },
  ];
  let writes = 0;
  let write: (notes: NoteDescription[]) => void = notes => { f.clipData.notes = notes; };
  Object.defineProperty(f.clip, 'notes', {
    configurable: true, get: () => f.clipData.notes,
    set: (notes: NoteDescription[]) => { writes++; write(notes); },
  });
  const captured = captureScoreClip(f.context, f.clip);
  const sources = captured.snapshot.notes.map((note, index) => ({ id: `source-${index}`, ...note }));
  const entry: ScoreClipEditContext = {
    binding: captured.binding, baseline: captured.snapshot, sourceRevision: 4, sources,
    candidateSources: sources.map((source, index) => ({ ...source, pitch: source.pitch + (index === 0 ? 2 : 0) })),
    assertCurrent() {},
  };
  return { ...f, entry, writes: () => writes, setWrite: (fn: typeof write) => { write = fn; },
    resolver: (id: string) => id === 'owned-binding' ? entry : undefined,
    action: () => deriveScoreClipEditAction('owned-binding', 4, entry.sources, entry.candidateSources) };
}
