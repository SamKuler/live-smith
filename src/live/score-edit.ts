import type { ExtensionContext, NoteDescription } from '@ableton-extensions/sdk';
import { parseAgentAction, validateScoreNoteExpression, type AgentAction, type ScoreNoteChange } from '../agent/action-schema.js';
import { throwIfAborted } from '../runtime/host.js';
import { UiMessageError, uiMessage } from '../i18n/ui-message.js';
import { captureClipNote } from '../score/clip-validation.js';
import type { ClipScoreSource } from '../score/types.js';
import { readBoundScoreClip, type ScoreClipBinding, type ScoreClipSnapshot } from './score-binding.js';

type Api = ExtensionContext<'1.0.0'>;
export type ScoreClipEditAction = Extract<AgentAction, { type: 'edit_midi_clip_notes' }>;

/** One accepted candidate, owned by the current request/Session or score window. */
export interface ScoreClipEditContext {
  binding: ScoreClipBinding;
  sourceRevision: number;
  baseline: ScoreClipSnapshot;
  sources: readonly ClipScoreSource[];
  candidateSources: readonly ClipScoreSource[];
  /** Recheck the owning Session, Set, grant (when applicable), and current operation.
   * The caller also supplies the existing synchronous Edit Scope boundary to the executor. */
  assertCurrent(): void;
}
export type ScoreClipEditResolver = (bindingId: string) => ScoreClipEditContext | undefined;

export interface BoundScoreClipEdit {
  readonly binding: ScoreClipBinding;
  readonly fingerprint: string;
  readonly resolve: () => ScoreClipEditContext;
}
export interface ScoreClipEditOutcome {
  bindingId: string;
  sourceRevision: number;
  mutated: boolean;
  snapshot: ScoreClipSnapshot;
  /** Source IDs remain local; selected values reflect the final pre-write observation. */
  sources: ClipScoreSource[];
}
const editErrors = {
  'binding-unavailable': 'The source Clip is no longer linked. Open it again to continue editing.',
  'revision-conflict': 'The linked score revision changed. Refresh the score before applying this edit.',
  'invalid-changes': 'The note changes do not match the current score edit. Refresh the score and try again.',
  'source-conflict': 'The source Clip notes changed in Live. Reconcile the draft with Live before applying it.',
  'geometry-conflict': 'The source Clip timing changed in Live. Refresh its linked score before applying it.',
  'ambiguous-selection': 'Identical source notes have different selection states. Clear their selection in Live and refresh the linked score before editing them.',
  'setter-failed': 'Live could not confirm the note write. Check the Clip before applying another edit.',
  'readback-mismatch': 'Live returned different notes or timing after the write. Check the Clip before applying another edit.',
  'readback-failed': 'The Clip could not be read after the write. Check Live before applying another edit.',
} as const;

export class ScoreClipEditError extends UiMessageError {
  constructor(
    readonly code: keyof typeof editErrors,
    readonly writeAttempted = false,
    readonly observed?: ScoreClipSnapshot,
  ) {
    super(uiMessage(editErrors[code]));
    this.name = 'ScoreClipEditError';
  }
}

const editableFields = ['pitch', 'startTime', 'duration', 'velocity', 'muted', 'probability', 'velocityDeviation', 'releaseVelocity'] as const;
const musicalFields = editableFields;
const geometryFields = ['startTime', 'endTime', 'duration', 'startMarker', 'endMarker', 'loopStart', 'loopEnd', 'looping'] as const;

/** Compare validated Clip backings, preserving fields that do not change. */
export function deriveScoreClipEditAction(
  bindingId: string, expectedSourceRevision: number,
  before: readonly ClipScoreSource[], after: readonly ClipScoreSource[],
): ScoreClipEditAction {
  const previous = sourceMap(before), candidate = sourceMap(after);
  const changes: ScoreNoteChange[] = [];
  for (const source of before) {
    const next = candidate.get(source.id);
    if (!next) { changes.push({ type: 'delete', sourceId: source.id }); continue; }
    const update: Extract<ScoreNoteChange, { type: 'update' }> = { type: 'update', sourceId: source.id };
    for (const field of editableFields) if (source[field] !== next[field]) {
      if (next[field] === undefined) throw new ScoreClipEditError('invalid-changes');
      Object.assign(update, { [field]: next[field] });
    }
    if (musicalKey({ ...source, ...noteFields(update) }) !== musicalKey(next)) throw new ScoreClipEditError('invalid-changes');
    if (Object.keys(update).length > 2) changes.push(update);
  }
  for (const source of after) if (!previous.has(source.id)) {
    try { validateScoreNoteExpression(source); } catch { throw new ScoreClipEditError('invalid-changes'); }
    changes.push({ type: 'insert', sourceId: source.id });
  }
  return parseAgentAction({ type: 'edit_midi_clip_notes', bindingId, expectedSourceRevision, changes }) as ScoreClipEditAction;
}

export function bindScoreClipEdit(context: Api, action: ScoreClipEditAction, resolver?: ScoreClipEditResolver): BoundScoreClipEdit {
  const resolve = () => {
    const entry = resolver?.(action.bindingId);
    if (!entry) throw new ScoreClipEditError('binding-unavailable');
    entry.assertCurrent();
    if (entry.sourceRevision !== action.expectedSourceRevision) throw new ScoreClipEditError('revision-conflict');
    return entry;
  };
  const entry = resolve();
  const prepared = prepareScoreClipEdit(context, action, entry);
  return { binding: entry.binding, fingerprint: prepared.fingerprint, resolve };
}

export function observeScoreClipEdit(context: Api, action: ScoreClipEditAction, bound?: BoundScoreClipEdit) {
  if (!bound) throw new ScoreClipEditError('binding-unavailable');
  const entry = bound.resolve();
  if (entry.binding !== bound.binding) throw new ScoreClipEditError('binding-unavailable');
  const prepared = prepareScoreClipEdit(context, action, entry);
  if (prepared.fingerprint !== bound.fingerprint) throw new ScoreClipEditError('source-conflict', false, prepared.snapshot);
  return prepared;
}

/** All host reads and guards through the setter are synchronous; the SDK supplies no atomic CAS. */
export function executeScoreClipEdit(
  context: Api, action: ScoreClipEditAction, bound: BoundScoreClipEdit | undefined,
  signal?: AbortSignal, assertActionCurrent?: () => void,
): ScoreClipEditOutcome {
  throwIfAborted(signal);
  assertActionCurrent?.();
  const prepared = observeScoreClipEdit(context, action, bound);
  throwIfAborted(signal);
  if (!prepared.mutated) return { bindingId: action.bindingId, sourceRevision: action.expectedSourceRevision,
    mutated: false, snapshot: prepared.snapshot, sources: prepared.sources };
  try { bound!.binding.clip.notes = prepared.notes; }
  catch { throw new ScoreClipEditError('setter-failed', true, tryRead(context, bound!.binding)); }
  let observed: ScoreClipSnapshot;
  try { observed = readBoundScoreClip(context, bound!.binding); }
  catch { throw new ScoreClipEditError('readback-failed', true); }
  if (!scoreClipSnapshotMatches(observed, prepared.snapshot, prepared.sources)) {
    throw new ScoreClipEditError('readback-mismatch', true, observed);
  }
  return { bindingId: action.bindingId, sourceRevision: action.expectedSourceRevision,
    mutated: true, snapshot: observed, sources: prepared.sources };
}

function prepareScoreClipEdit(context: Api, action: ScoreClipEditAction, entry: ScoreClipEditContext) {
  // Validate the complete batch before constructing any host write.
  const parsed = parseAgentAction(action) as ScoreClipEditAction;
  const expected = deriveScoreClipEditAction(action.bindingId, action.expectedSourceRevision, entry.sources, entry.candidateSources);
  const canonicalChanges = (changes: readonly ScoreNoteChange[]) => changes.map(change => JSON.stringify([
    change.type, change.sourceId, ...editableFields.map(key => change.type === 'update' ? change[key] ?? null : null),
  ])).sort();
  if (JSON.stringify(canonicalChanges(parsed.changes)) !== JSON.stringify(canonicalChanges(expected.changes))) throw new ScoreClipEditError('invalid-changes');
  const snapshot = readBoundScoreClip(context, entry.binding);
  if (!validNotes(snapshot.notes)) throw new ScoreClipEditError('source-conflict', false, snapshot);
  if (geometryKey(snapshot) !== geometryKey(entry.baseline)) throw new ScoreClipEditError('geometry-conflict', false, snapshot);
  if (!sameMusic(entry.sources, entry.baseline.notes)) throw new ScoreClipEditError('invalid-changes');
  const mapping = matchSources(entry.sources, snapshot.notes, new Set(action.changes.filter(change => change.type !== 'insert').map(change => change.sourceId)), snapshot);
  const changes = new Map(action.changes.map(change => [change.sourceId, change]));
  const notes = snapshot.notes.map(note => ({ ...note }));
  const removed = new Set<number>();
  const sources: ClipScoreSource[] = [];
  for (const source of entry.sources) {
    const index = mapping.get(source.id)!;
    const change = changes.get(source.id);
    if (change?.type === 'delete') { removed.add(index); continue; }
    if (change?.type === 'update') notes[index] = { ...notes[index]!, ...noteFields(change) };
    sources.push({ id: source.id, ...notes[index]! });
  }
  const output = notes.filter((_note, index) => !removed.has(index));
  const candidates = sourceMap(entry.candidateSources);
  for (const change of action.changes) if (change.type === 'insert') {
    const source = candidates.get(change.sourceId)!;
    const { id, ...note } = source;
    const inserted = { ...note, selected: false };
    output.push(inserted);
    sources.push({ id, ...inserted });
  }
  const fingerprint = JSON.stringify({ clip: String(entry.binding.clip.handle.id), track: String(entry.binding.track.handle.id),
    geometry: geometryKey(snapshot), notes: musicKeys(snapshot.notes),
    sources: entry.sources.map(source => [source.id, musicalKey(source)]).sort(),
    candidate: entry.candidateSources.map(source => [source.id, musicalKey(source)]).sort(), revision: entry.sourceRevision });
  return { snapshot, notes: output, sources, fingerprint, mutated: action.changes.length > 0 };
}

function sourceMap(sources: readonly ClipScoreSource[]): Map<string, ClipScoreSource> {
  const result = new Map<string, ClipScoreSource>();
  for (const source of sources) {
    if (typeof source.id !== 'string' || !source.id.trim() || source.id !== source.id.trim() || result.has(source.id)) throw new ScoreClipEditError('invalid-changes');
    try { captureClipNote(source); } catch { throw new ScoreClipEditError('invalid-changes'); }
    result.set(source.id, source);
  }
  return result;
}
function noteFields(change: Extract<ScoreNoteChange, { type: 'update' }>): Partial<NoteDescription> {
  const result: Partial<NoteDescription> = {};
  for (const key of editableFields) if (change[key] !== undefined) Object.assign(result, { [key]: change[key] });
  return result;
}
function validNotes(notes: readonly NoteDescription[]): boolean {
  try { notes.forEach(note => captureClipNote(note)); return true; } catch { return false; }
}
function musicalKey(note: NoteDescription): string { return JSON.stringify(musicalFields.map(key => note[key] ?? null)); }
function musicKeys(notes: readonly NoteDescription[]): string[] { return notes.map(musicalKey).sort(); }
function sameMusic(a: readonly NoteDescription[], b: readonly NoteDescription[]): boolean { return JSON.stringify(musicKeys(a)) === JSON.stringify(musicKeys(b)); }
function geometryKey(snapshot: ScoreClipSnapshot): string { return JSON.stringify(geometryFields.map(key => snapshot[key])); }

/** Match complete musical values and occurrence; SDK records have no stable note ID. */
function matchSources(sources: readonly ClipScoreSource[], notes: readonly NoteDescription[], touched: ReadonlySet<string>, snapshot: ScoreClipSnapshot): Map<string, number> {
  if (!sameMusic(sources, notes)) throw new ScoreClipEditError('source-conflict', false, snapshot);
  const groups = new Map<string, number[]>();
  notes.forEach((note, index) => { const key = musicalKey(note); const group = groups.get(key) ?? []; group.push(index); groups.set(key, group); });
  const original = new Map<string, ClipScoreSource[]>();
  for (const source of sources) { const key = musicalKey(source); const group = original.get(key) ?? []; group.push(source); original.set(key, group); }
  const result = new Map<string, number>();
  for (const [key, group] of original) {
    const current = groups.get(key)!;
    // A mixed-selection duplicate group cannot establish which occurrence owns a source ID,
    // even when the getter returns the same apparent ordering on consecutive reads.
    if (group.length > 1 && group.some(source => touched.has(source.id)) &&
        (new Set(group.map(note => note.selected)).size > 1 || new Set(current.map(index => notes[index]!.selected)).size > 1)) {
      throw new ScoreClipEditError('ambiguous-selection', false, snapshot);
    }
    group.forEach((source, occurrence) => result.set(source.id, current[occurrence]!));
  }
  return result;
}
export function sourcesFromScoreClipReadback(sources: readonly ClipScoreSource[], observed: ScoreClipSnapshot): ClipScoreSource[] {
  const occurrences = matchSources(sources, observed.notes, new Set(), observed);
  return sources.map(source => ({ ...observed.notes[occurrences.get(source.id)!]!, id: source.id }));
}
function tryRead(context: Api, binding: ScoreClipBinding): ScoreClipSnapshot | undefined {
  try { return readBoundScoreClip(context, binding); } catch { return undefined; }
}

export function scoreClipGeometryMatches(left: ScoreClipSnapshot, right: ScoreClipSnapshot) {
  return geometryKey(left) === geometryKey(right);
}

/** Shared by readback and an explicit recovery read; labels and selection are presentation state. */
export function scoreClipSnapshotMatches(snapshot: ScoreClipSnapshot, geometry: ScoreClipSnapshot, sources: readonly ClipScoreSource[]): boolean {
  return validNotes(snapshot.notes) && scoreClipGeometryMatches(snapshot,geometry) && sameMusic(sources, snapshot.notes);
}
