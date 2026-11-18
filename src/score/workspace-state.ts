import type { ScoreSection } from './section-mark.js';
import type { ScoreProjectOccurrence } from './project.js';
import type { ScoreDocumentView } from './types.js';
import type { ScoreEditor } from './editor.js';

/** The editable view of one document; file ownership and Live bindings stay in the host. */
export interface ScoreWorkspaceState {
  document: ScoreDocumentView;
  canUndo: boolean;
  canRedo: boolean;
  sourceId?: string;
  occurrences?: (ScoreProjectOccurrence & { at: string })[];
  sections?: ScoreSection[];
  sectionAnchorBeats?: Record<string,string>;
  sources?: { id: string; title: string }[];
}

export function scoreWorkspaceState(editor: Pick<ScoreEditor, 'documentView' | 'canUndo' | 'canRedo'> & { readonly projectSources?: ScoreWorkspaceState['sources']; readonly occurrences?: ScoreWorkspaceState['occurrences']; readonly sections?: ScoreWorkspaceState['sections']; readonly sectionAnchorBeats?: ScoreWorkspaceState['sectionAnchorBeats'] }, sourceId?: string): ScoreWorkspaceState {
  const sources = editor.projectSources;
  const anchors = sourceId===undefined ? editor.sectionAnchorBeats : undefined;
  return { ...(anchors && Object.keys(anchors).length ? {sectionAnchorBeats:{...anchors}} : {}), ...(sources ? { sources, ...(editor.sections ? { sections: editor.sections } : {}), ...(editor.occurrences ? { occurrences: editor.occurrences } : {}) } : {}), ...(sourceId ? { sourceId } : {}), document: editor.documentView(sourceId), canUndo: editor.canUndo, canRedo: editor.canRedo };
}
