import { Context } from 'tone/build/esm/core/context/Context.js';
import { DummyContext } from 'tone/build/esm/core/context/DummyContext.js';
import { setContext } from 'tone/build/esm/core/Global.js';
import { Clock } from 'tone/build/esm/core/clock/Clock.js';
import { Gain } from 'tone/build/esm/core/context/Gain.js';
import { Limiter } from 'tone/build/esm/component/dynamics/Limiter.js';
import { Filter } from 'tone/build/esm/component/filter/Filter.js';
import { Synth } from 'tone/build/esm/instrument/Synth.js';
import { MembraneSynth } from 'tone/build/esm/instrument/MembraneSynth.js';
import { NoiseSynth } from 'tone/build/esm/instrument/NoiseSynth.js';
import { WaveShaper } from 'tone/build/esm/signal/WaveShaper.js';
import { AUDITION_DENSITY_ERROR, AUDITION_RELEASE, AUDITION_VOICE_LIMIT, type AuditionNote } from './midi-audition-timing.js';

// Tone 15 evaluates global defaults even with explicit contexts; Noise also allocates its buffer there.
// Keep that synchronous fallback resource-free between calls. Every audible node has an explicit owner.
const emptyContext = new DummyContext();
setContext(emptyContext);
function inContext<T>(context: Context, operation: () => T): T {
  setContext(context);
  try { return operation(); } finally { setContext(emptyContext); }
}

export const AUDITION_TICK = .025;
export interface AuditionAudio {
  now(): number;
  resume(): Promise<void>;
  start(callback: (time: number) => void): number;
  note(note: AuditionNote, time: number, duration: number): void;
  cut(time: number): void;
  volume(value: number): void;
  silence(time?: number): void;
  dispose(): void;
}
type VoiceKind = 'melody' | 'membrane' | 'noise';
type Voice = { kind: VoiceKind; end: number; audibleEnd: number; gate: Gain; synth: Synth | MembraneSynth | NoiseSynth; filter?: Filter };

/** Owns one playback graph. An explicit OfflineContext supports rendering the same graph for verification. */
export function createAuditionAudio(context = new Context({ clockSource: 'timeout', lookAhead: .05, updateInterval: .025 })): AuditionAudio {
  const gain = inContext(context, () => new Gain({ context, gain: .6 }).connect(context.rawContext.destination));
  // Native compressors can overshoot on coherent chord attacks. Soft saturation bounds those transients.
  const saturation = inContext(context, () => new WaveShaper({ context, mapping: Math.tanh, length: 4097 }).connect(gain));
  const limiter = inContext(context, () => new Limiter({ context, threshold: -6 }).connect(saturation));
  const voices: Voice[] = [];
  let clock: Clock | undefined;
  let disposed = false;
  const now = () => context.currentTime;
  return {
    now,
    resume: () => context.resume(),
    start(callback) {
      const start = context.now() + .01;
      clock = inContext(context, () => new Clock({ context, frequency: 1 / AUDITION_TICK, callback }));
      clock.start(start);
      return start;
    },
    note(note, time, duration) {
      if (disposed) return;
      const drums = note.channel === 10;
      const membrane = drums && (note.pitch <= 36 || [41, 43, 45, 47, 48, 50, 60, 61, 64, 65, 66, 67].includes(note.pitch));
      const kind: VoiceKind = drums ? membrane ? 'membrane' : 'noise' : 'melody';
      const occupied = voices.filter(voice => voice.audibleEnd > time + 1e-8).length;
      if (occupied >= AUDITION_VOICE_LIMIT) throw new Error(AUDITION_DENSITY_ERROR);
      let voice = voices.find(value => value.kind === kind && value.end <= time + 1e-8);
      inContext(context, () => {
        if (!voice) {
          const envelope = { attack: .003, decay: .06, sustain: .65, release: AUDITION_RELEASE };
          const synth = kind === 'noise' ? new NoiseSynth({ context, volume: -24, envelope, noise: { type: 'white' } })
            : kind === 'membrane' ? new MembraneSynth({ context, volume: -18, envelope, pitchDecay: .025, octaves: 3 })
              : new Synth({ context, volume: -21, envelope, oscillator: { type: 'triangle' } });
          const filter = kind === 'noise' ? new Filter({ context, type: 'highpass', frequency: 1000 }) : undefined;
          const gate = new Gain({ context, gain: 1 }).connect(limiter);
          if (filter) { synth.connect(filter); filter.connect(gate); } else synth.connect(gate);
          voice = { kind, end: 0, audibleEnd: 0, gate, synth, ...(filter ? { filter } : {}) };
          voices.push(voice);
        }
        voice.gate.gain.setValueAtTime(1, time);
        voice.audibleEnd = voice.end = time + duration + AUDITION_RELEASE;
        if (voice.synth instanceof NoiseSynth) {
          // GM hats/cymbals use a shorter, lighter noise burst than snare/clap voices.
          const metal = [42, 44, 46, 49, 51, 52, 53, 55, 57, 59].includes(note.pitch);
          voice.filter!.frequency.setValueAtTime(metal ? 6000 : note.pitch === 39 ? 1800 : 900, time);
          voice.synth.triggerAttackRelease(duration, time, note.velocity * (metal ? .45 : 1));
        } else {
          const pitch = membrane && note.pitch <= 36 ? 32 : note.pitch;
          voice.synth.triggerAttackRelease(440 * 2 ** ((pitch - 69) / 12), duration, time, note.velocity);
        }
      });
    },
    cut(time) {
      for (const voice of voices) {
        if (voice.audibleEnd <= time) continue;
        voice.gate.gain.setValueAtTime(0, time);
        voice.audibleEnd = time;
        // Reuse only after the original source ends: NoiseSynth can still own a scheduled release tail.
      }
    },
    volume(value) { gain.gain.setValueAtTime(value, now()); },
    silence(time = now()) {
      gain.gain.cancelScheduledValues(time);
      gain.gain.setValueAtTime(0, time);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clock?.dispose(); clock = undefined;
      for (const voice of voices) { voice.synth.dispose(); voice.filter?.dispose(); voice.gate.dispose(); }
      voices.length = 0;
      limiter.dispose();
      saturation.dispose();
      gain.dispose();
      context.dispose();
    },
  };
}
