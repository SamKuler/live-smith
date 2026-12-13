import type { DirectionPosition } from '../../../score/annotation-types.js';
import type { ScoreDeclaration } from '../../../score/declaration-types.js';
import { annotationLabel, createAnnotationProperties, type AnnotationCategory, type AnnotationTarget, type AnnotationPreset } from './annotation-properties.js';
import { createDeclarationProperties, declarationLabel, type DeclarationCategory, type DeclarationPreset } from './declaration-properties.js';
import { createNotationSymbolProperties, type NotationSymbolPreset } from './notation-symbol-properties.js';
import { isNotationSymbolKind } from './notation-symbol-labels.js';
import type { ScoreAnnotation } from '../../../score/annotation-types.js';
import type { SymbolInsert } from '../../../score/symbol-types.js';
import { createProjectTimingProperties, isProjectTiming, projectTimingLabel, type ProjectTimingPreset, type ProjectTimingTarget } from './project-timing-properties.js';

export type ScoreSymbolTarget = AnnotationTarget | ScoreDeclaration | ProjectTimingTarget;
export type ScoreSymbolCategory = AnnotationCategory | DeclarationCategory | SymbolInsert['kind'] | ProjectTimingTarget['kind'];
export function isNoteOwnedSymbol(category: ScoreSymbolCategory): boolean {
  switch (category) {
    case 'lyric': case 'figured-bass': case 'articulation': case 'note-mark': case 'grace':
    case 'slur': case 'tie': case 'slide': case 'hammer-on': case 'pull-off': case 'paired-tremolo':
      return true;
    default:
      return false;
  }
}
export type ScoreSymbolPreset = DeclarationPreset | NotationSymbolPreset | AnnotationPreset | ProjectTimingPreset;
export function isDeclaration(target: ScoreSymbolTarget): target is ScoreDeclaration {
  return 'kind' in target && ['clef', 'key-signature', 'time-signature'].includes(target.kind);
}
export function symbolPosition(target: ScoreSymbolTarget): DirectionPosition {
  return isDeclaration(target) ? { partId: target.partId, measureIndex: target.measureIndex, offset: target.offset, staff: target.staff, voice: null } : target.position;
}
export function symbolLabel(target: ScoreSymbolTarget, index: Parameters<typeof annotationLabel>[1]) {
  return isProjectTiming(target) ? projectTimingLabel(target) : isDeclaration(target) ? declarationLabel(target, index) : annotationLabel(target, index);
}

export function createSymbolProperties(options: Omit<Parameters<typeof createAnnotationProperties>[0], 'target' | 'category' | 'onCategory' | 'preset'> & {
  target?: ScoreSymbolTarget | undefined; category: ScoreSymbolCategory; onCategory(category: ScoreSymbolCategory): void;
  preset?: ScoreSymbolPreset | undefined; fullProject?: boolean; moving?: boolean; onMove(): void;
  clock: import('../../../score/measure-timeline.js').MeasureTimeline;
  onMeterStaff(staff: number): void;
  projectBeatAt?: Parameters<typeof createDeclarationProperties>[0]['projectBeatAt'];
}) {
  if (options.target && isProjectTiming(options.target) || options.category === 'project-meter' || options.category === 'project-tempo') {
    return createProjectTimingProperties({ ...options, target: options.target as ProjectTimingTarget | undefined, category: options.category as ProjectTimingTarget['kind'], preset: options.preset as ProjectTimingPreset | undefined, at: options.projectBeat ?? '0' });
  }
  if (options.target && isDeclaration(options.target) || !options.target && ['clef', 'key-signature', 'time-signature'].includes(options.category)) {
    return createDeclarationProperties({ ...options, preset: options.preset as DeclarationPreset | undefined, target: options.target as ScoreDeclaration | undefined, category: options.category as DeclarationCategory });
  }
  const kind = options.target && 'kind' in options.target ? options.target.kind : options.category;
  if (isNotationSymbolKind(kind)) return createNotationSymbolProperties({ ...options, category: kind, target: options.target as ScoreAnnotation | undefined, preset: options.preset as NotationSymbolPreset | undefined });
  return createAnnotationProperties({ ...options, preset: options.preset as AnnotationPreset | undefined, target: options.target as AnnotationTarget | undefined, category: options.category as AnnotationCategory });
}
export type ScoreSymbolProperties = ReturnType<typeof createSymbolProperties>;
