import { scorePassagePreview, type PassagePreviewMode } from '../../score/passage-preview.js';
import type { Schema } from '@cfworker/json-schema';
import { MAX_SEARCH_QUERY_LENGTH } from '../session/search-contracts.js';
import { MAX_SCORE_EDIT_COMMANDS, SCORE_PASTE_TARGET_SCHEMA } from '../../score/commands.js';
import { listLibraryMaterials, requireLibrarySession, readLibraryPassageView, inspectLibraryMaterial, MaterialLibraryError, type MaterialSummary } from '../../storage/material-library.js';
import { throwIfAborted } from '../../runtime/host.js';

const id: Schema = { type: 'string', minLength: 1 };
const offset: Schema = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const source = { artifactRef: id, sourceId: id, expectedRevision: offset };
const lane: Schema = {
  type: 'object', additionalProperties: false, required: ['partId', 'staff', 'voice'],
  properties: { partId: id, staff: { type: 'integer', minimum: 1 }, voice: id, instrumentId: id },
};
const destination = {
  ...source, id, layoutId: id, cue: { type: 'object', additionalProperties: false, properties: { label: { type: 'string', minLength: 1, maxLength: 4096 }, instrumentId: id } }, target: SCORE_PASTE_TARGET_SCHEMA,
  lanes: { type: 'array', maxItems: MAX_SCORE_EDIT_COMMANDS, items: {
    type: 'object', additionalProperties: false, required: ['lane', 'to'], properties: { lane: id, to: lane },
  } },
} satisfies Record<string, Schema>;
function action(name: string, properties: Record<string, Schema>, required: string[]): Schema {
  return { type: 'object', additionalProperties: false, required: ['action', ...required], properties: { action: { const: name }, ...properties } };
}
export const passageTool = { type: 'function' as const, function: {
  name: 'score_passage_library',
  description: 'Save named selected score events to the Material Library or reuse a passage. List by name with query and offset. Save from an exact Session score version with noteIds and anchorNoteId. Passages retain visible text, rehearsal marks, numeric tempo, dynamics and complete hairpins within the selection. Cue overlays omit these directions. For a named layout on a single score, pass layoutId and its visible note IDs. Projects require a native sourceId. Inspect an item at the destination to obtain lane IDs, then paste at the explicit target to publish a new destination version. Multiple lanes need explicit part, voice and staff mapping. Paste overwrites by default. Set target.insertion.scope to voice, part or score to shift time. Use cue: {} to overlay a silent cue from one pitched lane. Set cue.label for an unnamed source and cue.instrumentId to select a declared destination instrument. A project cue inspection at a visible measure returns the native source and position for an explicit paste. A locked score source must match artifactRef. External MCP clients can use passages saved from their authorized Session.',
  parameters: { type: 'object', not: { required: ['sourceId', 'layoutId'] }, oneOf: [
    action('list', { query: { type: 'string', maxLength: MAX_SEARCH_QUERY_LENGTH }, offset }, []),
    action('save', {
      ...source, layoutId: id, label: { type: 'string', minLength: 1, maxLength: 120 }, anchorNoteId: id,
      noteIds: { type: 'array', minItems: 1, maxItems: MAX_SCORE_EDIT_COMMANDS, uniqueItems: true, items: id },
    }, ['artifactRef', 'expectedRevision', 'label', 'noteIds', 'anchorNoteId']),
    action('inspect', { ...destination, offset }, ['artifactRef', 'expectedRevision', 'id', 'target']),
    action('paste', destination, ['artifactRef', 'expectedRevision', 'id', 'target']),
  ] } satisfies Schema,
} };

interface PassageAccess { sessionId: string; projectKey: string; signal: AbortSignal; assertCurrent(): void }

export async function requirePassageSession(directory: string, input: PassageAccess) {
  await requireLibrarySession(directory, input.sessionId, input.projectKey);
  throwIfAborted(input.signal);
  input.assertCurrent();
}

function passageSummary(entry: MaterialSummary) {
  return entry.kind === 'passage' ? { id: entry.id, label: entry.label, ...entry.passage,
    savedAt: entry.savedAt, sourceLabel: entry.origin.sourceLabel } : undefined;
}

export async function listPassages(directory: string, input: PassageAccess & { query?: string; offset: number; sourceSessionId?: string; selectedId?: string }) {
  await requirePassageSession(directory, input);
  const page = await listLibraryMaterials(directory, { ...input, kind: 'passage' });
  const entries = page.entries.flatMap(entry => { const summary = passageSummary(entry); return summary ? [summary] : []; });
  let selected = entries.find(entry => entry.id === input.selectedId);
  if (input.selectedId && !selected) {
    try {
      const { entry } = await inspectLibraryMaterial(directory, input.selectedId, input.signal);
      if (!input.sourceSessionId || entry.origin.sessionId === input.sourceSessionId) selected = passageSummary(entry);
    } catch (error) { if (!(error instanceof MaterialLibraryError)) throw error; }
  }
  await requirePassageSession(directory, input);
  return { offset: page.offset, total: page.total, entries, ...(selected ? { selected } : {}) };
}

export async function readPassagePreview(directory: string, id: string, signal: AbortSignal, view:PassagePreviewMode = 'piano-roll') {
  const content=await readLibraryPassageView(directory,id,signal,view);
  if (content.view==='notation') return content;
  const preview=scorePassagePreview(content.text);
  if(content.notationAvailable) preview.notationAvailable=true;
  return preview;
}
