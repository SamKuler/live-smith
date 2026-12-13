import { MidiTrack, type ExtensionContext } from '@ableton-extensions/sdk';
import { validateAgentPlan } from '../../agent/actions.js';
import { uiMessage, UiMessageError } from '../../i18n/ui-message.js';
import type { SceneCreationHooks } from '../../live/executor.js';
import type { ScorePublicationIntent, ScorePublicationSessionSlot } from '../../storage/score-live-project.js';
import type { ScoreSceneDestination } from '../../ui/score-state.js';

type Api = ExtensionContext<'1.0.0'>;
type SceneIntent = NonNullable<ScorePublicationIntent['scene']>;
export interface SceneAppendDestination {
  kind: 'new-scene';
  name: string;
  tracks: (ScoreSceneDestination['tracks'][number] & {trackId: string})[];
}

export const sceneChanged = () => new UiMessageError(uiMessage('The Scene or selected MIDI tracks changed. Review the destinations again.'));
const unconfirmed = () => new UiMessageError(uiMessage('The new Scene could not be confirmed. Check the Live result before publishing again.'));

/** Writes pin the reviewed row. Recovery can follow the returned Scene if the musician moves it. */
export function readPublishedScene(context: Api, scene: SceneIntent, mode: 'write' | 'recheck') {
  const rows = context.application.song.scenes;
  const index = mode === 'write' ? scene.index : rows.findIndex(row => String(row.handle.id) === scene.sceneId);
  const row = rows[index];
  if (!scene.sceneId || !row || String(row.handle.id) !== scene.sceneId) throw unconfirmed();
  return { index, name: row.name };
}

export function prepareSceneAppend(context: Api, destination: SceneAppendDestination, partCount: number) {
  const { name, tracks } = destination;
  if (tracks.length !== partCount || new Set(tracks.map(t => t.trackId)).size !== partCount)
    throw new UiMessageError(uiMessage('Choose a different MIDI track for each part.'));
  const song = context.application.song;
  const original = song.scenes.map(scene => scene.handle.id);
  const index = original.length;
  const plan = validateAgentPlan({ message: 'Publish score to new Scene', actions: [{type:'create_scene', index:-1, name}] });
  const preview: ScoreSceneDestination = {
    sceneIndex: index, sceneName: name, tracks: tracks.map(({trackIndex, trackName, partLabel}) => ({trackIndex, trackName, ...(partLabel && {partLabel})})),
  };

  function selectedTracks() {
    const all = song.tracks;
    return tracks.map(({ trackId, trackIndex, trackName }) => {
      const track = all[trackIndex];
      if (!(track instanceof MidiTrack) || String(track.handle.id) !== trackId || track.name !== trackName) throw sceneChanged();
      return track;
    });
  }

  // The clip slots do not exist at review time. Bind the real tracks and the append boundary now.
  function beforeAppend() {
    const rows = song.scenes;
    if (rows.length !== index || original.some((id, i) => rows[i]!.handle.id !== id)) throw sceneChanged();
    for (const track of selectedTracks()) if (track.clipSlots.length !== index) throw sceneChanged();
  }
  beforeAppend();

  function slots(scene: SceneIntent) {
    readPublishedScene(context, scene, 'write');
    return selectedTracks().map((track): ScorePublicationSessionSlot => {
      const slot = track.clipSlots[index];
      if (!slot || slot.parent?.handle.id !== track.handle.id || slot.clip !== null) throw sceneChanged();
      return { trackId: String(track.handle.id), slotIndex: index, slotId: String(slot.handle.id) };
    });
  }

  function checkCreated(operation: ScorePublicationIntent, expectedName = name) {
    const row = readPublishedScene(context, operation.scene!, 'write');
    if (row.name !== expectedName) throw unconfirmed();
    const selected = selectedTracks();
    for (const [i, part] of operation.parts.entries()) {
      const slot = selected[i]!.clipSlots[index];
      if (!slot || String(slot.handle.id) !== part.sessionSlot?.slotId || slot.clip !== null) throw sceneChanged();
    }
  }

  // Once the row is bound, each Clip write rechecks its own slot through the regular Session guard.
  function checkTrack(operation: ScorePublicationIntent, partIndex: number, trackIndex: number, trackName: string) {
    const target = tracks[partIndex]!;
    if (target.trackIndex !== trackIndex || target.trackName !== trackName) throw sceneChanged();
    if (readPublishedScene(context, operation.scene!, 'write').name !== name) throw unconfirmed();
  }

  function creation(operation: ScorePublicationIntent, persist: () => Promise<void>, read: () => Promise<ScorePublicationIntent>) {
    const scene = operation.scene!;
    let called = false, initialName: string;
    const hooks: SceneCreationHooks = {
      async before() { scene.started = true; await persist(); },
      started() { called = true; },
      async created(row) {
        if (original.includes(row.handle.id)) throw unconfirmed();
        scene.sceneId = String(row.handle.id);
        try {
          initialName = row.name;
          const observed = slots(scene);
          if (new Set(observed.map(slot => slot.slotId)).size !== observed.length) throw sceneChanged();
          for (const [i, part] of operation.parts.entries()) part.sessionSlot = observed[i]!;
        } finally {
          // Even when the slot list is unavailable, retain the returned Scene identity for recheck.
          try { await persist(); }
          catch {
            const saved = await read();
            if (saved.scene?.sceneId !== scene.sceneId) {
              if (!saved.scene?.started || saved.scene.sceneId) throw unconfirmed();
              await persist();
            }
          }
        }
      },
    };
    return {
      hooks,
      check() { if (scene.sceneId) checkCreated(operation, initialName); else beforeAppend(); },
      async clearUncalledReservation() {
        if (called || !scene.started) return;
        delete scene.started;
        await persist();
      },
    };
  }

  return { scene: { index, name }, plan, preview, beforeAppend, checkCreated, checkTrack, creation };
}
