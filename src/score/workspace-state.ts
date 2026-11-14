import type { ScoreDocumentView } from './types.js';
import type { ScoreEditor } from './editor.js';

/** The editable view of one document; file ownership and Live bindings stay in the host. */
export interface ScoreWorkspaceState {
  document: ScoreDocumentView;
  canUndo: boolean;
  canRedo: boolean;
}

export function scoreWorkspaceState(editor: ScoreEditor): ScoreWorkspaceState {
  return { document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo };
}
