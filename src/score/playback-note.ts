import type { IndexedScoreNote } from './index.js';
import type { SourceNoteState } from './midi-export-state.js';
import { child } from './xml.js';
import { ScoreError } from './types.js';
import { uiMessage } from '../i18n/ui-message.js';

export interface PlaybackNoteContext {
  source: IndexedScoreNote;
  instrument: SourceNoteState['instrument'];
  pitch: number | undefined;
  port: number; channel: number;
  /** Undefined means the authored dynamic cannot determine audibility. */
  velocity: number | undefined;
  authoredVelocity?: number;
}
export interface ResolvedPlaybackNote extends PlaybackNoteContext {
  velocity: number; release: number;
  authoredRelease?: number;
}
export const DEFAULT_SCORE_VELOCITY = 80;
const dynamicsScale = 0.9;
export const velocityToSoundDynamics = (velocity: number) => String(velocity / dynamicsScale);
export function playbackDynamicValue(value: string): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(127, Math.round(parsed * dynamicsScale))) : undefined;
}
export function playbackDynamics(value: string): number {
  const parsed = playbackDynamicValue(value);
  if (parsed === undefined) throw new ScoreError('unsupported-musicxml', uiMessage('MIDI export requires a finite {label}.', { label: uiMessage('dynamic') }));
  return parsed;
}
export function hasPlaybackPitch(source: IndexedScoreNote): boolean {
  return source.view.kind !== 'rest' && !source.view.cue;
}
/** Complete source relations retain effective pitch and audibility before navigation. */
export function playbackNoteContext(source: IndexedScoreNote, state: SourceNoteState): PlaybackNoteContext {
  const instrument = state.instrument, element = source.element;
  const pitch = hasPlaybackPitch(source) ? source.view.kind === 'unpitched' ? instrument.unpitched : source.view.midiPitch : undefined;
  const authoredVelocity = element.hasAttribute('dynamics') ? playbackDynamicValue(element.getAttribute('dynamics')!) : state.explicitVelocity ? state.velocity : undefined;
  const velocity = element.hasAttribute('dynamics') ? authoredVelocity : state.velocity;
  return { source, instrument, pitch, port: instrument.port, channel: instrument.channel, velocity,
    ...(authoredVelocity === undefined ? {} : { authoredVelocity }) };
}
/** Read timing, identity and note expression without requiring MIDI to encode independent techniques. */
export function readPlaybackExpression(context: PlaybackNoteContext): ResolvedPlaybackNote {
  const {source,pitch,velocity}=context;
  if (source.view.cue) return {...context,velocity:0,release:64};
  if (source.view.kind==='unpitched' && pitch===undefined)
    throw new ScoreError('unsupported-musicxml','Unpitched notes require an explicit MIDI instrument note mapping.');
  if (velocity===undefined) throw new ScoreError('unsupported-musicxml',uiMessage('MIDI export requires a finite {label}.',{label:uiMessage('dynamic')}));
  const authoredRelease=source.element.hasAttribute('end-dynamics')?playbackDynamics(source.element.getAttribute('end-dynamics')!):undefined;
  return {...context,velocity,release:authoredRelease??64,...(authoredRelease===undefined?{}:{authoredRelease})};
}

/** Validate MIDI expression when the note has an occurrence on the selected path. */
export function resolvePlaybackNote(context: PlaybackNoteContext): ResolvedPlaybackNote {
  const { source, pitch } = context, element = source.element;
  if (source.view.cue) return { ...context, velocity: 0, release: 64 };
  if (child(element, 'play') || element.getAttribute('pizzicato') === 'yes') throw new ScoreError('unsupported-musicxml', 'MIDI export does not yet interpret explicit note playback techniques.');
  if (hasPlaybackPitch(source)) {
    if (source.unsupportedPlayback === 'doubling') throw new ScoreError('unsupported-musicxml', 'MIDI export does not yet interpret doubled instrument transposition.');
    if (source.unsupportedPlayback === 'repeat') throw new ScoreError('unsupported-musicxml', 'MIDI export does not yet expand measure or beat repeat shorthand.');
    if (source.view.kind !== 'unpitched' && (!Number.isSafeInteger(pitch) || pitch! < 0 || pitch! > 127)) throw new ScoreError('unsupported-musicxml', uiMessage('MIDI export cannot represent this {label}.', { label: uiMessage('sounding MIDI pitch') }));
  }
  return readPlaybackExpression(context);
}
export function isSoundingPlaybackNote(note: Pick<ResolvedPlaybackNote, 'pitch' | 'velocity'>): boolean {
  return note.pitch !== undefined && note.velocity > 0;
}
