import type { ScoreSection } from './section-mark.js';
import type { ScoreProjectOccurrence } from './project.js';
import type { ScoreDocumentView, ScoreLayoutRead, ScorePitchView, ScoreProjectTiming } from './types.js';
import type { ScoreEditor } from './editor.js';

/** The editable view of one document; file ownership and Live bindings stay in the host. */
export interface ScoreWorkspaceState {
  document: ScoreDocumentView;
  /** The pitch representation declared by a file when first opened in this draft. */
  openingPitchView?: ScorePitchView;
  /** Select the exported part's own layout on initial import. */
  openingLayoutId?: string;
  /** Author settings for set-layout and their display positions at this revision. */
  layouts?: ScoreLayoutRead[];
  layoutPartChoices?: import('./types.js').ScoreLayoutPartChoice[];
  hasMidiTracks?: true;
  canUndo: boolean;
  canRedo: boolean;
  sourceId?: string;
  occurrences?: (ScoreProjectOccurrence & { at: string; joinNext?: string })[];
  sections?: ScoreSection[];
  timing?: ScoreProjectTiming;
  timingGlyphs?: Record<string, string>;
  sectionAnchorBeats?: Record<string, string>;
  sources?: { id: string; title: string }[];
}

export function scoreWorkspaceState(
  editor: Pick<ScoreEditor, 'documentView' | 'canUndo' | 'canRedo'> & {
    hasMidiTracks?: ScoreEditor['hasMidiTracks'];
    readonly layouts?: ScoreWorkspaceState['layouts'];
    readonly layoutPartChoices?: ScoreWorkspaceState['layoutPartChoices'];
    readonly projectSources?: ScoreWorkspaceState['sources'];
    readonly occurrences?: ScoreWorkspaceState['occurrences'];
    readonly timingGlyphs?: ScoreWorkspaceState['timingGlyphs'];
    readonly timing?: ScoreWorkspaceState['timing'];
    readonly sections?: ScoreWorkspaceState['sections'];
    readonly sectionAnchorBeats?: ScoreWorkspaceState['sectionAnchorBeats'];
  },
  sourceId?: string,
  pitchView?: ScorePitchView,
  layoutId?: string,
): ScoreWorkspaceState {
  const sources = editor.projectSources;
  const layouts = editor.layouts;
  const choices = sourceId===undefined ? editor.layoutPartChoices : undefined;
  const anchors = sourceId === undefined ? editor.sectionAnchorBeats : undefined;
  const timing = sourceId === undefined ? editor.timing : undefined;
  const timingGlyphs = timing ? editor.timingGlyphs : undefined;
  return {
    ...(layouts ? {layouts} : {}),
    ...(choices && {layoutPartChoices:choices}),
    ...(anchors && Object.keys(anchors).length ? { sectionAnchorBeats: { ...anchors } } : {}),
    ...(sources
      ? {
          sources,
          ...(timing ? { timing, ...(timingGlyphs ? { timingGlyphs } : {}) } : {}),
          ...(editor.sections ? { sections: editor.sections } : {}),
          ...(editor.occurrences ? { occurrences: editor.occurrences } : {}),
        }
      : {}),
    ...(sourceId ? { sourceId } : {}),
    ...(editor.hasMidiTracks?.(sourceId, layoutId) && { hasMidiTracks: true }),
    document: editor.documentView(sourceId, pitchView, layoutId),
    canUndo: editor.canUndo,
    canRedo: editor.canRedo,
  };
}
