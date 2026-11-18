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
  sources?: { id: string; title: string }[];
}

export function scoreWorkspaceState(editor: Pick<ScoreEditor, 'documentView' | 'canUndo' | 'canRedo'> & { readonly projectSources?: ScoreWorkspaceState['sources']; readonly occurrences?: ScoreWorkspaceState['occurrences'] }, sourceId?: string): ScoreWorkspaceState {
  const sources = editor.projectSources;
  return { ...(sources ? { sources, ...(editor.occurrences ? { occurrences: editor.occurrences } : {}) } : {}), ...(sourceId ? { sourceId } : {}), document: editor.documentView(sourceId), canUndo: editor.canUndo, canRedo: editor.canRedo };
}
