import type { ScoreDocument } from './types.js';
import type { createScoreEditor } from './editor.js';

/** The editable view of one document; file ownership and Live bindings stay in the host. */
export interface ScoreWorkspaceState {
  document: Pick<ScoreDocument, 'format' | 'version' | 'revision' | 'xml'>;
  canUndo: boolean;
  canRedo: boolean;
}

export function scoreWorkspaceState(editor: ReturnType<typeof createScoreEditor>): ScoreWorkspaceState {
  return { document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo };
}
