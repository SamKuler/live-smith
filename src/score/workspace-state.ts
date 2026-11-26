import type { ScoreSection } from './section-mark.js';
import type { ScoreProjectOccurrence } from './project.js';
import type { ScoreDocumentView, ScoreLayout, ScoreProjectTiming } from './types.js';
import type { ScoreEditor } from './editor.js';

/** The editable view of one document; file ownership and Live bindings stay in the host. */
export interface ScoreWorkspaceState {
  document: ScoreDocumentView;
  layouts?: ScoreLayout[];
  canUndo: boolean;
  canRedo: boolean;
  sourceId?: string;
  occurrences?: (ScoreProjectOccurrence & { at: string })[];
  sections?: ScoreSection[];
  timing?: ScoreProjectTiming;
  timingGlyphs?: Record<string, string>;
  sectionAnchorBeats?: Record<string, string>;
  sources?: { id: string; title: string }[];
}

export function scoreWorkspaceState(
  editor: Pick<ScoreEditor, 'documentView' | 'canUndo' | 'canRedo'> & {
    readonly layouts?: ScoreWorkspaceState['layouts'];
    readonly projectSources?: ScoreWorkspaceState['sources'];
    readonly occurrences?: ScoreWorkspaceState['occurrences'];
    readonly timingGlyphs?: ScoreWorkspaceState['timingGlyphs'];
    readonly timing?: ScoreWorkspaceState['timing'];
    readonly sections?: ScoreWorkspaceState['sections'];
    readonly sectionAnchorBeats?: ScoreWorkspaceState['sectionAnchorBeats'];
  },
  sourceId?: string
): ScoreWorkspaceState {
  const sources = editor.projectSources;
  const layouts = editor.layouts;
  const anchors = sourceId === undefined ? editor.sectionAnchorBeats : undefined;
  const timing = sourceId === undefined ? editor.timing : undefined;
  const timingGlyphs = timing ? editor.timingGlyphs : undefined;
  return {
    ...(layouts ? {layouts} : {}),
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
    document: editor.documentView(sourceId),
    canUndo: editor.canUndo,
    canRedo: editor.canRedo,
  };
}
