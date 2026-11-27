import { indexScoreView } from './index.js';
import { namedScoreLayout } from './layouts.js';
import { projectDeclarationPosition } from './project-edits.js';
import { projectNotation } from './project-notation.js';
import { projectSource, scoreLayoutContext, scoreLayoutView, scoreOwnerView, type ScoreOwnerDocument } from './project.js';
import { rational } from './rhythm-time.js';
import { staffTuningSlot, type TuningIndex } from './staff-tuning-slot.js';
import type { ScoreStaffTuningPosition, ScoreStaffTuningScope, ScoreStaffTuningInspection } from './staff-tuning-types.js';
import { ScoreError, type ScorePitchView } from './types.js';

export function inspectScoreStaffTuning(owner: ScoreOwnerDocument, position: ScoreStaffTuningPosition, scope: ScoreStaffTuningScope = {}): ScoreStaffTuningInspection {
  let { sourceId } = scope;
  const { layoutId } = scope;
  if (layoutId !== undefined && sourceId !== undefined) throw new ScoreError('invalid-edit', 'Choose a score source or a score layout.');
  if (sourceId !== undefined && owner.version !== 3) throw new ScoreError('invalid-edit', 'Choose a score source to edit.');
  if (layoutId !== undefined) {
    const layout = namedScoreLayout(owner.layouts, layoutId);
    if (layout.partIds && !layout.partIds.includes(position.partId)) throw new ScoreError('invalid-edit', 'Choose a visible score part.');
  }
  const displayed = { ...position, offset: rational(position.offset).toFraction() };
  let native = displayed, index: TuningIndex, pitchView: ScorePitchView;
  if (owner.version === 3 && sourceId === undefined) {
    const layout = layoutId === undefined ? undefined : scoreLayoutContext(owner, layoutId, scope.pitchView);
    const project = layout?.project ?? projectNotation(owner, 'stable', false, scope.pitchView);
    pitchView = layout?.view.pitchView ?? project.view.pitchView;
    native = projectDeclarationPosition(displayed, project.measures, (id, occurrence) => {
      const part = project.resolve(id, occurrence);
      sourceId = part.sourceId;
      return part.localId;
    });
    index = project.sourceNativeIndex(sourceId!).index;
  } else {
    pitchView = layoutId === undefined ? scoreOwnerView(owner, sourceId, scope.pitchView).pitchView : scoreLayoutView(owner, layoutId, scope.pitchView).pitchView;
    index = indexScoreView(owner.version === 3 ? projectSource(owner, sourceId!).document : owner);
  }
  const { lines, setup, tunings, capos } = staffTuningSlot(index, native);
  return {
    documentRevision: owner.revision, pitchView, position: displayed, source: { ...(sourceId !== undefined ? { sourceId } : {}), position: native },
    lines,
    strings: Array.from({ length: lines }, (_, i) => ({
      string: i + 1, pitch: setup?.pitches?.[i] ?? null,
      effectiveOpen: setup?.effective[i] ?? null, declaredHere: tunings.has(i + 1),
    })),
    capo: { value: setup ? setup.capo : 0, declaredHere: capos.length > 0 },
  };
}
