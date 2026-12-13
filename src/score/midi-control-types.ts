export const NOTATION_CONTROL_PPQ = 960;
export const NOTATION_CONTROL_GROUP = 'notation';

/** One-based channels and zero-based controller and program numbers. */
export type ScoreMidiControl =
  | { kind: 'cc'; controller: number; value: number }
  | { kind: 'pitch-bend'; value: number }
  | { kind: 'program-change'; value: number };

interface MidiTrackTarget {
  groupId: string;
  trackId: string;
}

interface MidiControlPoint {
  tick: number;
  channel: number;
  control: ScoreMidiControl;
}

/** Equal ticks retain array order. Channels address the part's initial instrument declarations. */
export interface ScoreControlTrack {
  partId: string;
  events: (MidiControlPoint & { eventId: string })[];
}

export type ScoreMidiControlEdit = MidiTrackTarget & (
  | ({ type: 'insert-midi-control'; beforeEventId?: string } & MidiControlPoint)
  | ({ type: 'update-midi-control'; eventId: string; beforeEventId?: string } & MidiControlPoint)
  | { type: 'remove-midi-control'; eventId: string }
);

export function isMidiControlEdit(edit: { type: string }): edit is ScoreMidiControlEdit {
  return edit.type === 'insert-midi-control' || edit.type === 'update-midi-control' || edit.type === 'remove-midi-control';
}

export interface ScoreMidiControlScope {
  sourceId?: string;
  layoutId?: string;
}

export interface ScoreMidiControlQuery extends Partial<MidiTrackTarget> {
  tick?: number;
  channel?: number;
  kind?: ScoreMidiControl['kind'];
  controller?: number;
  /** Follow an edited event to its page if it still matches the active filters. */
  focusEventId?: string;
  offset?: number;
  limit?: number;
}

export interface ScoreMidiControlInspection extends MidiTrackTarget {
  tracks: (MidiTrackTarget & {
    notation?: true;
    name: string;
    index: number;
    ticksPerQuarterNote: number;
    endTick: number;
    channels: number[];
  })[];
  offset: number;
  limit: number;
  total: number;
  events: (MidiControlPoint & { eventId: string; port: number })[];
}
