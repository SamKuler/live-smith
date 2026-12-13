import { isMidiControlEdit } from './midi-control-types.js';
import { isArrangementEdit, isOccurrenceRangeEdit, isDistributionEdit, ScoreError, type ScoreLayout, type ScoreOwnerEdit } from './types.js';

export function layoutAllowsStructure(layout?:Pick<ScoreLayout,'partSelections'>) {
  return !layout?.partSelections;
}

export function assertLayoutEditScope(commands:readonly ScoreOwnerEdit[], layout?:Pick<ScoreLayout,'partSelections'>) {
  if (layout && commands.some(isOccurrenceRangeEdit))
    throw new ScoreError('invalid-edit', 'Use the full-score view for a separate project edit.');
  if (layout && commands.some(isMidiControlEdit))
    throw new ScoreError('invalid-edit', 'Open the full score or its MIDI source to access MIDI events.');
  if (layout && commands.some(e => e.type === 'set-instrument-change'))
    throw new ScoreError('invalid-edit', 'Open the full score or its source to change the score structure.');
  if (!layoutAllowsStructure(layout) && commands.some(e=>isArrangementEdit(e) ||
      isDistributionEdit(e)||e.type==='add-staff'||e.type==='delete-staff'||e.type==='set-staff-role'||e.type==='insert-measures'||
      e.type==='add-part'||e.type==='delete-part'||e.type==='reorder-parts'||e.type==='set-part-abbreviation'||e.type==='set-part-name'||e.type==='set-part-range'))
    throw new ScoreError('invalid-edit','Open the full score or its source to change the score structure.');
}
