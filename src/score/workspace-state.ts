import type { ScoreDocumentView } from './types.js';
import type { ScoreEditor } from './editor.js';

/** The editable view of one document; file ownership and Live bindings stay in the host. */
export interface ScoreWorkspaceState {
  document: ScoreDocumentView;
  canUndo: boolean;
  canRedo: boolean;
  sourceId?: string;
  sources?: { id: string; title: string }[];
}

export function scoreWorkspaceState(editor: Pick<ScoreEditor, 'documentView' | 'canUndo' | 'canRedo'> & { readonly projectSources?: ScoreWorkspaceState['sources'] }, sourceId?: string): ScoreWorkspaceState {
  const sources = editor.projectSources;
  return { ...(sources ? { sources } : {}), ...(sourceId ? { sourceId } : {}), document: editor.documentView(sourceId), canUndo: editor.canUndo, canRedo: editor.canRedo };
}
