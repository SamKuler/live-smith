import { Validator, type Schema } from '@cfworker/json-schema';
import Fraction from 'fraction.js';
import { isArtifactLabel } from '../../agent/artifact-contracts.js';
import type { ToolActor } from '../../agent/tool-actor.js';
import type { ModelTool } from '../../model/provider.js';
import type { Toolset } from '../../plugins/registry.js';
import { throwIfAborted } from '../../runtime/host.js';
import { SCORE_EDITS_SCHEMA, SCORE_PUBLIC_EDITS_SCHEMA, SCORE_STAFF_ROLE_POSITION_SCHEMA } from '../../score/commands.js';
import { FULL_SCORE_LAYOUT_ID } from '../../score/layouts.js';
import { measureExcerptChoices } from '../../score/measure-excerpt.js';
import { extractMovement, joinMovements, movementScore } from '../../score/movements.js';
import { SCORE_MIDI_CONTROL_QUERY_SCHEMA } from '../../score/midi-control-schema.js';
import { inspectOwnerMidiControls } from '../../score/midi-control-scope.js';
import { markedTuplets } from '../../score/rhythm-tuplets.js';
import { importScoreDocument, inspectScoreDocument, indexScoreView } from '../../score/document.js';
import { reviewProjection } from '../../score/review-comments.js';
import { editableScoreSource, scoreLayoutContext, scoreLayoutReads, exportScoreOwnerXml, importPortableScore, scoreLayoutPitchView, scoreOwnerView, type ScoreOwnerDocument } from '../../score/project.js';
import { scoreNotePlaybackView } from '../../score/note-velocity-view.js';
import { scoreNotePlaybackReader } from '../../score/note-playback-inspect.js';
import { projectNotation } from '../../score/project-notation.js';
import { createScoreOwnerEditor, type ScoreEditorWork } from '../../score/editor.js';
import { inspectScoreStaffRole } from '../../score/staff-role.js';
import type { ScoreStaffRolePosition } from '../../score/staff-role-types.js';
import { inspectScoreStaffTuning } from '../../score/staff-tuning-inspect.js';
import type { ScoreStaffTuningPosition, ScoreStaffTuningScope } from '../../score/staff-tuning-types.js';
import { SCORE_PITCH_VIEWS, ScoreError, type ScorePitchView } from '../../score/types.js';
import { SCORE_ARRANGEMENT_GUIDE, SCORE_ORCHESTRATION_GUIDE } from '../../tools/score-contract.js';
import { createStorageId, isSafeStorageId } from '../../storage/id.js';
import { isStorageCommitOutcomeUnknownError } from '../../storage/persistence.js';
import { readScoreArtifact, saveScoreArtifact, scoreArtifactSummary, ScoreArtifactStorageError, type ScoreArtifact } from '../../storage/score-artifacts.js';

import { newScoreSchema, parseNewScoreOptions, resolveNewScoreDocument } from './new-score.js';
import { instrumentTool, operateInstrumentLibrary, resolveEditInstruments } from './instrument-library.js';
import { readScoreTemplateLibrary, scoreTemplateTool, type ScoreTemplateRead } from './template-library.js';
import { requireLibrarySession } from '../../storage/material-library.js';
import { passageTool, listPassages, requirePassageSession } from './passage-library.js';
import { readLibraryPassage, saveLibraryPassage, MaterialLibraryError } from '../../storage/material-library.js';
import { mutateMaterialLibrary } from '../session/material-library-events.js';
import { parsePasteCue } from '../../score/clipboard-cue.js';
import type { ScorePasteTarget } from '../../score/types.js';
import type { ClipboardLaneMapping } from '../../score/clipboard-paste.js';

const templateValidator = new Validator(scoreTemplateTool.function.parameters);
const instrumentValidator = new Validator(instrumentTool.function.parameters);
const passageValidator = new Validator(passageTool.function.parameters);
type MovementSource = { artifactRef: string; expectedRevision: number; sourceId?: string };
type ArtifactMovement = MovementSource & ({ first: number; last: number } | { append: MovementSource });
const ordinal = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } satisfies Schema;
const movementSource = {
  type: 'object', additionalProperties: false, required: ['artifactRef', 'expectedRevision'],
  properties: { artifactRef: { type: 'string', minLength: 1 }, expectedRevision: ordinal, sourceId: { type: 'string', minLength: 1 } },
} satisfies Schema;
const movementSchema = {
  ...movementSource, properties: { ...movementSource.properties, first: ordinal, last: ordinal, append: movementSource },
  if: { required: ['append'] }, then: { not: { anyOf: [{ required: ['first'] }, { required: ['last'] }] } },
  else: { required: ['first', 'last'] },
} satisfies Schema;

function scoreSaveSchema(model: boolean): Schema {
  const creation = { xml: { type: 'string', minLength: 1 }, movement: movementSchema, ...(model && { create: newScoreSchema }) } satisfies Record<string, Schema>;
  const modes = Object.keys(creation);
  return {
    type: 'object', additionalProperties: false,
    properties: {
      label: { type: 'string', minLength: 1, maxLength: 120 }, ...creation,
      revisionOf: { type: 'string' }, layoutId: { type: 'string', minLength: 1 }, sourceId: { type: 'string' }, pitchView: { enum: [...SCORE_PITCH_VIEWS] },
      expectedRevision: ordinal, edits: model ? SCORE_EDITS_SCHEMA : SCORE_PUBLIC_EDITS_SCHEMA,
    },
    not: { required: ['sourceId', 'layoutId'] },
    oneOf: [
      ...modes.map(name => ({ required: ['label', name], maxProperties: 2 })),
      { required: ['edits', 'expectedRevision'], not: { anyOf: modes.map(name => ({ required: [name] })) } },
    ],
  };
}
const saveSchema = scoreSaveSchema(true);
const { additionalProperties: _queryOnly, properties: { offset: itemOffset, limit: controlLimit, ...eventFilters },
  ...controlQueryRules } = SCORE_MIDI_CONTROL_QUERY_SCHEMA;
const controlFilters = { ...eventFilters, trackOffset: itemOffset };
const inspectSchema = {
  type: 'object', additionalProperties: false, required: ['artifactRef', 'section'],
  allOf: [
    { if: { required: ['layoutId'] }, then: { properties: { section: { enum: ['xml', 'staff-tuning', 'staff-role', 'midi-controls', 'parts', 'notes', 'tuplets', 'declarations', 'annotations', 'directions', 'review-comments'] } }, not: { required: ['sourceId'] } } },
    { if: { properties: { section: { enum: ['staff-tuning', 'staff-role'] } } }, then: { required: ['position'] }, else: { not: { required: ['position'] } } },
    { if: { properties: { section: { const: 'staff-tuning' } } }, then: { properties: { limit: { maximum: 256 } } } },
    { if: { properties: { section: { const: 'movement-bars' } } }, then: { properties: { limit: { maximum: 256 } }, not: { required: ['pitchView'] } } },
    { if: { properties: { section: { const: 'midi-controls' } } }, then: {
      ...controlQueryRules, properties: { limit: controlLimit, layoutId: { const: FULL_SCORE_LAYOUT_ID } }, not: { required: ['pitchView'] },
    }, else: { not: { anyOf: Object.keys(controlFilters).map(name => ({ required: [name] })) } } },
    { if: { properties: { section: { const: 'staff-role' } } }, then: { properties: { offset: { const: 0 }, limit: { const: 1 } } } },
  ],
  properties: { artifactRef: { type: 'string' }, layoutId: { type: 'string', minLength: 1 }, sourceId: { type: 'string' }, section: { enum: ['summary', 'sources', 'movement-bars', 'occurrences', 'sections', 'timing', 'layouts', 'parts', 'notes', 'tuplets', 'declarations', 'annotations', 'directions', 'staff-tuning', 'staff-role', 'midi-controls', 'review-comments','xml'] },
    pitchView: { enum: [...SCORE_PITCH_VIEWS] }, position: SCORE_STAFF_ROLE_POSITION_SCHEMA,
    ...controlFilters, offset: itemOffset, limit: { type: 'integer', minimum: 1, maximum: 16384 } },
} satisfies Schema;
const saveValidator = new Validator(saveSchema), inspectValidator = new Validator(inspectSchema);
const midiControlGuide = 'Inspect midi-controls before editing controller, pitch bend or program events. Submit insert-midi-control, update-midi-control or remove-midi-control with the inspected groupId and trackId. Update and removal use eventId. Supply tick, channel and control on insert or update. Pass sourceId for a project and keep MIDI controls in their own batch.';
const staffStructureGuide = 'Use add-staff with partId, one-based referenceStaff, side above or below, and optional clef {clef,octaveChange?}. Omit clef to inherit the reference staff setup. Use delete-staff with partId and one-based staff to remove that staff and its contents. Structure edits in a project require sourceId and local partId from that source. Each command uses the staff numbering after earlier commands in the batch.';

const scoreEditGuide = [
  'For an independent score, provide label as title and movement with artifactRef, expectedRevision from documentRevision and, for a project, sourceId. Add inclusive first and last indices from movement-bars for an all-part extract, or append with a second such reference to join two distinct complete sources in order.',
  SCORE_ARRANGEMENT_GUIDE, 'Inspect occurrences on the saved artifactRef for current IDs and documentRevision.',
  staffStructureGuide, 'Inspect staff-role for the staff position and notes for note IDs.', SCORE_ORCHESTRATION_GUIDE, midiControlGuide,
].join(' ');

export const scoreArtifactTools = [{ type: 'function', function: {
  name: 'save_score_artifact',
  description: 'Save a Session score without changing Live. Create with label and complete MusicXML xml, or with label and create containing title, measures, meter and ordered parts, or title, measures and the exact template reference from list_score_templates. Provide meter for templates without a suggested time signature. Use preset strings or exact choices from list_score_notation_presets in parts. To revise, edit an exact artifactRef with revisionOf, expectedRevision and a batch of edits. For project-view edits, use inspected project IDs and positions. To edit music from a named layout, pass its layoutId together with the visible IDs and positions from that view. For direct source edits, inspect with sourceId and submit the native IDs and positions with the same sourceId. Later string/fret edits in the same batch use the updated tuning. Read editable IDs and documentRevision with inspect_score_artifact. Pass the returned pitchView to interpret edits in that notation. Sources default to their native notation. The full project prefers written notation and falls back to concert notation when required by notation limits. The next-chat score source selected by the user is locked and supplies revisionOf automatically; it accepts edits only. Each changed revision saves a new immutable version with the source MIDI performance and original file preserved. An unchanged batch returns the existing version. On an uncertain save, inspect the returned reserved artifactRef before starting another save. ' + scoreEditGuide,
  parameters: saveSchema,
} }, { type: 'function', function: {
  name: 'inspect_score_artifact',
  description: 'Read an exact Session score version. Choose summary, sources, movement-bars, occurrences, sections, timing, layouts, parts, notes, tuplets, declarations, annotations, directions, staff-tuning, staff-role, midi-controls, review-comments or xml. For midi-controls, use a full score or a project sourceId. Tracks flagged notation use written quarter notes at 960 PPQ, one track per part. Choose a listed channel on these tracks. Imported MIDI uses its own tracks and timebase. Omit pitchView and named layouts. The page includes tracks and events from the first populated track. Set groupId and trackId together to select a track. Filter by exact tick, channel (1–16), kind (cc, pitch-bend, program-change) and, for cc, controller. Tick is absolute in the source track at its ticksPerQuarterNote. CC numbers, values and programs use 0–127. Pitch bend uses -8192 to 8191, centered at 0. Events use item offset and limit 1–64 (default 32). Use nextOffset as offset to continue events. Use nextTrackOffset as trackOffset to continue the track list independently. Keep the same filters. Review comments list their stable IDs, text, resolution (open or resolved), attachment status and first visible position. Use update-review-comment with commentId and resolution to resolve or reopen at the exact expectedRevision. Declarations provide stable clef, key and time IDs, staff scope and exact measure positions. A time-signature with a numbered staff is local to that staff. Its value.independentBarlines is true when the staff has its own repeating barlines. Omit independentBarlines on revision to keep the setting. A null staff denotes a shared meter. set-clef supports G/F/C on staff lines 1–5: treble=G2, bass=F4, alto=C3, tenor=C4; the other positions use their sign and line, such as G3 or F2. octaveChange is an independent display shift from -2 to 2; omitting it preserves an existing declaration and 0 clears the shift. Pass the inspected id as declarationId and reuse the position and pitchView for an exact revision. Use set-clef, set-key-signature or set-time-signature to edit a supported value, move-declaration to reposition it, and delete-declaration to restore inheritance. Tuplet IDs belong to written group markers. Create a group with create-tuplet using position, actual and normal counts, and unit; use ordinary insert-event to fill its slots. Use edit-tuplet with a tupletId to reshape the ratio, change bracket visibility, or dissolve the group. Layouts return entries with layout and positions. The layout contains page settings, optional frontMatter (cover: true and/or blankPages: 1–8), visible canonical parts, partSelections, break targets, measureSpacing (target and percent, 75–300), rest split targets and hiddenWords. In a named layout, use partSelections entries with partId and staves. Each row has its native one-based staff number and optional nonempty array of native voice strings. Omit voices to include the whole staff. An unlisted part remains complete wherever it is visible. Read the full score or its source for native staff and voice identities. Named layout notation uses consecutive visible staff numbers. Pass its layoutId when submitting edits with positions from that view. The positions arrays report one current display position per saved break or rest split; measureIndex appears when the boundary is printable. A named layout hides a native words annotation by annotationId and, in a project, sourceId. Read annotations in that source to get the local ID. Restore its visibility by removing the reference from hiddenWords. Submit set-layout with the complete entry.layout or remove-layout with its layoutId in a separate owner-level batch. Keep existing target values to preserve boundaries. To add or move a boundary, use the inspected full-score partId and zero-based measureIndex. For a single physical page, add a pageOverrides entry with a unique one-based pageNumber, paper, orientation and all four margins in mm. Count the cover and blank pages. Staff size and system distance follow the layout. Remove an entry to restore the page defaults and omit pageOverrides when empty. To share default page settings, submit one set-layout per selected layout in the same batch, changing only layout.page. The built-in full-score layout includes every part. Sources list stable IDs and titles. For movement-bars pass sourceId only for a project and omit layoutId and pitchView. Page with offset and limit (1–256). Each bar has a zero-based index for its controlling group and a printed label that can repeat. Timing lists project-owned meter and tempo events with stable IDs, exact quarter positions, and optional ramp endpoints. Use set-project-meter, set-project-tempo or remove-project-timing in the full score. Sections list section IDs, exact performed project beats and text. Use add-section, update-section or remove-section in a full-score revision. Occurrences list source IDs, exact project starts and optional half-open source windows. playLength spans all visits; repeatFrom is the source beat revisited after sourceEnd. Use set-occurrence-window or pass sourceStart and sourceEnd when placing an occurrence. Set both endpoints to null to restore the whole source. Pass sourceId to read that source with its local editable IDs. Set pitchView to written or concert to choose the displayed notation. Notation pages return the effective pitchView for subsequent pages and edits. Summary has counts, version, documentRevision and original-file metadata. Parts and notes accept layoutId for the visible layout or sourceId for the native source. Parts can include a sounding pitch range. Use set-part-range with inclusive playable bounds and optional nested comfortable bounds, or null to clear. Eligible pitched notes return rangeStatus. For a playing note, attackVelocity is its native override or null for inheritance; mixed identifies differing fragments and unavailable identifies uncertain playback. Use set-note-velocity with noteId and velocity (1–127 or null). releaseVelocity reports the native release override with the same inheritance and availability states. Use set-note-release-velocity with noteId and releaseVelocity (0–127 or null). Parts include names, abbreviations, display overrides and declared percussion instrument IDs with zero-based MIDI keys and optional defaultAppearance for new entries. A keys array lists the declared alternatives for an instrument with timed mapping changes. For insert-event, add-chord-note or conversion of a rest, pass the selected instrumentId, displayStep, displayOctave and notehead in an unpitched input. On an existing drum note, set-unpitched accepts the fields to change across its sustain. Staff-role requires position with partId, zero-based measureIndex, exact measure-relative quarter-note offset and one-based staff. staffRole returns the effective role, declaredHere for a local role declaration, size for an ossia staff, and source with the native position. staffRole.instrumentChange contains {presetId,label} only at a local instrument change. To edit a project source with set-staff-role or set-instrument-change, use staffRole.source.position with its sourceId and the pitchView from a source read. Staff-tuning requires position with partId, zero-based measureIndex, exact quarter-note offset from the measure start and one-based staff. It returns physical open-string pitches, capo and which values are declared at that position. Use sourceId to read a source or layoutId to filter the read by a named layout. To edit in place in the full score or a named layout, submit set-staff-tuning with tuning.position and pass the returned layoutId and pitchView to save_score_artifact. For a direct edit to a project source, use tuning.source.position and pass tuning.source.sourceId to save_score_artifact. Omit unchanged strings or capo and use null to clear a local declaration. Parts, notes, annotations, directions and staff-tuning use item offsets with limit 1–256 (default 64); notes include editable IDs, rests, voice/staff and exact rational quarter-note times. Part, annotation, direction and tuning pages can contain fewer items than the requested limit and share the 16384-code-point JSON payload budget; oversized individual items are explicitly omitted with an XML paging fallback. Annotation run and chord indexes belong to this documentRevision. Harmony groups include their complete displayed symbol and independent root, kind, text, bass and degrees. Insert or update kind harmony with symbol (e.g. Cm7, F#7(b9)/A#, N.C.) in the returned pitchView, or use structural fields; choose one input form. Updates require chordIndex. A harmony owns one shared frame with physical strings, frets, optional firstFret and unplayed mark, and frame-note entries in notes. Fret 0 is open, absent strings are unplayed. Pair barre start on the larger string with stop on the smaller string at the same fret. Omit frame to retain it, set it to null to clear it, and use printFrame for score visibility. The text parser retains root and bass spelling; C11 omits 3, C13/maj13 omit 11, and alt expands b5,#5,b9,#9,#11,b13. For a portable MusicXML export, request xml with a layout.id from layouts or full-score, and omit sourceId. XML uses Unicode code-point offsets with limit 1–16384 (default 8192); concatenate pages using nextOffset to reconstruct the complete XML for the selected view. Summary accepts offset 0 and limit 1. MIDI backing and original bytes remain host-owned.',
  parameters: inspectSchema,
} }, passageTool, instrumentTool, scoreTemplateTool] satisfies ModelTool[];

export const externalScoreArtifactTools = scoreArtifactTools.filter(tool => tool.function.name !== instrumentTool.function.name && tool.function.name !== scoreTemplateTool.function.name).map(tool => {
  if (tool.function.name !== 'save_score_artifact') return tool;
  return { ...tool, function: { ...tool.function, parameters: scoreSaveSchema(false),
    description: 'Save a Session score from complete MusicXML or revise an exact score version with a batch of edits. ' + scoreEditGuide,
  } };
});
const externalSaveValidator = new Validator(externalScoreArtifactTools[0]!.function.parameters);

export function scoreArtifactView(artifact: ScoreArtifact) {
  return { kind: 'score' as const, artifactRef: artifact.id, label: artifact.label, createdAt: artifact.createdAt,
    version: artifact.version, ...scoreArtifactSummary(artifact) };
}

export function createScoreArtifactToolset(input: {
  storageDirectory: string; sessionId: string; actor: ToolActor; signal: AbortSignal;
  projectKey: string; assertLiveSetCurrent(): void; revisionOf?: string;
}): Toolset {
  const sourceSessionId = input.actor.kind === 'mcp' ? input.sessionId : undefined;
  function current() { throwIfAborted(input.signal); input.assertLiveSetCurrent(); }
  async function movementDocument(request: ArtifactMovement, title: string) {
    async function read(ref: MovementSource, owner?: ScoreOwnerDocument) {
      if (!isSafeStorageId(ref.artifactRef) || ref.sourceId !== undefined && !isSafeStorageId(ref.sourceId))
        throw new ScoreError('invalid-edit', 'Choose a valid label and exact Session score reference.');
      if (!owner) {
        try { ({ document: owner } = await readScoreArtifact(input.storageDirectory, input.sessionId, ref.artifactRef, input.signal)); }
        catch (error) {
          if (error instanceof ScoreArtifactStorageError) throw new ScoreError('invalid-edit', 'Saved score artifact data is unavailable or invalid.');
          throw error;
        }
        current();
      }
      if (owner.revision !== ref.expectedRevision) throw new ScoreError('revision-conflict', 'The score revision changed. Reload before editing.');
      return { owner, score: movementScore(owner, ref.sourceId) };
    }
    const left = await read(request);
    if (!('append' in request)) return extractMovement(left.score, request.first, request.last, title);
    const sameArtifact = request.append.artifactRef === request.artifactRef;
    if (sameArtifact && request.append.sourceId === request.sourceId)
      throw new ScoreError('invalid-edit', 'Choose two different score sources to join.');
    const right = await read(request.append, sameArtifact ? left.owner : undefined);
    return joinMovements(left.score, right.score, title);
  }
  return { id: 'live-smith.score-authoring', tools: () => input.actor.kind === 'model' ? scoreArtifactTools : externalScoreArtifactTools,
    async callTool(call) {
      let args: Record<string, unknown>;
      try {
        const value: unknown = JSON.parse(call.arguments);
        const validator = call.name === 'list_score_templates' && input.actor.kind === 'model' ? templateValidator :
          call.name === 'list_score_notation_presets' && input.actor.kind === 'model' ? instrumentValidator :
          call.name === 'save_score_artifact' ? (input.actor.kind === 'model' ? saveValidator : externalSaveValidator) : call.name === 'inspect_score_artifact' ? inspectValidator : call.name === 'score_passage_library' ? passageValidator : undefined;
        if (!validator?.validate(value).valid) throw new ScoreError('invalid-edit', 'Provide valid score tool arguments.');
        args = value as Record<string, unknown>;
        if (args.label !== undefined && !isArtifactLabel(args.label) || args.revisionOf !== undefined && !isSafeStorageId(args.revisionOf) ||
            args.artifactRef !== undefined && !isSafeStorageId(args.artifactRef) || args.sourceId !== undefined && !isSafeStorageId(args.sourceId)) throw new ScoreError('invalid-edit', 'Choose a valid label and exact Session score reference.');
        if (call.name === 'score_passage_library' && input.revisionOf && args.artifactRef !== undefined && args.artifactRef !== input.revisionOf)
          throw new ScoreError('invalid-edit', 'Choose the score source selected by the user.');
        if (call.name === 'save_score_artifact') {
          if (input.revisionOf && (args.edits === undefined || args.revisionOf !== undefined && args.revisionOf !== input.revisionOf)) {
            throw new ScoreError('invalid-edit', 'Apply edits to the score source selected by the user; omit revisionOf or use that exact reference.');
          }
          if (args.edits !== undefined && !isSafeStorageId(input.revisionOf ?? args.revisionOf)) {
            throw new ScoreError('invalid-edit', 'Provide revisionOf for the exact saved score to edit.');
          }
        }
      } catch (error) { throwIfAborted(input.signal); return invalid(error); }

      let reservedId: string | undefined, projectTimingSelection:string|undefined, createdCommentIds:string[]|undefined;
      try {
        current();
        if (call.name === 'list_score_templates') {
          await requireLibrarySession(input.storageDirectory,input.sessionId,input.projectKey);
          const result = await readScoreTemplateLibrary(input.storageDirectory,args as ScoreTemplateRead);
          await requireLibrarySession(input.storageDirectory,input.sessionId,input.projectKey);
          current();
          const detail = result.templateDetails;
          const content = JSON.stringify(detail ? {...detail, parts:detail.parts.slice(0,24).map(name=>[...name].slice(0,128).join(''))} : result.templatePage);
          return {content,progressKey:content};
        }
        if (call.name === 'list_score_notation_presets') {
          await requireLibrarySession(input.storageDirectory,input.sessionId,input.projectKey);
          const result = await operateInstrumentLibrary(input.storageDirectory,args,current);
          await requireLibrarySession(input.storageDirectory,input.sessionId,input.projectKey);
          current();
          const content = JSON.stringify(result.instrumentPage ?? result.instrumentDefinition);
          return {content,progressKey:content};
        }
        if (call.name === 'inspect_score_artifact') {
          const { artifact, document } = await readScoreArtifact(input.storageDirectory, input.sessionId, args.artifactRef as string, input.signal);
          const content = inspectPage(artifact, document, args);
          current();
          const pitchView = 'pitchView' in content ? content.pitchView : undefined;
          const position = 'tuning' in content ? content.tuning?.position : 'staffRole' in content ? content.staffRole?.position : undefined;
          return { content: JSON.stringify(content), progressKey: JSON.stringify([artifact.id, artifact.sha256, args.section, args.sourceId, args.layoutId, pitchView, content.offset, content.limit,
            ...('trackId' in content ? [content.groupId, content.trackId, content.trackOffset, args.tick, args.channel, args.kind, args.controller] : []),
            ...(position ? [position.partId, position.measureIndex, position.offset, position.staff] : [])]) };
        }
        const passage = call.name === 'score_passage_library';
        if (passage && args.action === 'list') {
          const page = await listPassages(input.storageDirectory, { ...input, ...(sourceSessionId ? { sourceSessionId } : {}), assertCurrent: current, offset: args.offset as number ?? 0,
            ...(typeof args.query === 'string' ? { query: args.query } : {}) });
          return { content: JSON.stringify(page), progressKey: JSON.stringify(page) };
        }
        if (passage && args.action === 'save') {
          const entry = await mutateMaterialLibrary(input.storageDirectory, () => saveLibraryPassage(input.storageDirectory, {
            ...input, owner: { kind: 'artifact', id: args.artifactRef as string }, expectedRevision: args.expectedRevision as number,
            ...(typeof args.sourceId === 'string' ? { sourceId: args.sourceId } : {}), ...(typeof args.layoutId === 'string' ? { layoutId: args.layoutId } : {}),
            noteIds: args.noteIds as string[], anchorNoteId: args.anchorNoteId as string, label: args.label as string, assertCurrent: current }));
          return { content: JSON.stringify({ id: entry.id, label: entry.label }), progressKey: entry.id };
        }
        const revisionOf = input.revisionOf ?? (passage ? args.artifactRef : args.revisionOf) as string | undefined;
        let document: ScoreOwnerDocument, label: string, revisionSource: ScoreArtifact | undefined;
        if (revisionOf) {
          const source = await readScoreArtifact(input.storageDirectory, input.sessionId, revisionOf, input.signal);
          const work: ScoreEditorWork = { signal: input.signal, assertCurrent: current,
            ...(typeof args.layoutId==='string'&&!passage ? {layoutId:args.layoutId} : {}),
            ...(source.artifact.original ? { promotion: { originals: { current: 'original' } } } : {}),
            ...(typeof args.sourceId === 'string' ? { sourceId: args.sourceId } : {}),
            ...(args.pitchView !== undefined ? { pitchView: args.pitchView as ScorePitchView } : {}) };
          const editor = await createScoreOwnerEditor(source.document, work);
          let edited: { document: ScoreOwnerDocument; projectTimingSelection?: string; createdCommentIds?:string[] };
          if (passage) {
            const access = {...input,assertCurrent:current};
            await requirePassageSession(input.storageDirectory,access);
            if (source.document.revision !== args.expectedRevision) throw new ScoreError('revision-conflict','The score revision changed. Reload before editing.');
            const text = await readLibraryPassage(input.storageDirectory, args.id as string, input.signal, sourceSessionId);
            const target = args.target as ScorePasteTarget, lanes = args.lanes as ClipboardLaneMapping[] | undefined;
            const scope = { ...work, ...(typeof args.layoutId === 'string' ? { layoutId: args.layoutId } : {}) }, cue = parsePasteCue(args.cue);
            if (args.action === 'inspect') {
              const inspection = editor.inspectClipboard(text, target, lanes, Number(args.expectedRevision), scope, cue);
              const page = boundedScoreItems(inspection.lanes, args.offset as number ?? 0, 64, source.artifact.id, {});
              await requirePassageSession(input.storageDirectory,access);
              return { content: JSON.stringify({ ...inspection, lanes: page.entries, total: page.total, nextOffset: page.nextOffset }),
                progressKey: JSON.stringify([source.artifact.id, args.id, args.sourceId, args.layoutId, args.target, args.lanes, args.cue, args.offset]) };
            }
            edited = await editor.pasteClipboard(text, target, lanes, args.expectedRevision as number, scope, cue);
          } else {
            const edits = args.edits as import('../../score/types.js').ScoreOwnerEdit[];
            if (edits.some(edit => edit.type === 'add-part' && 'instrumentId' in edit)) {
              await requireLibrarySession(input.storageDirectory,input.sessionId,input.projectKey);
              work.instrumentDefinitions = await resolveEditInstruments(input.storageDirectory,edits,input.actor.kind === 'model');
            }
            edited = await editor.apply(edits,args.expectedRevision as number,work);
          }
          document=edited.document;createdCommentIds=edited.createdCommentIds; projectTimingSelection=edited.projectTimingSelection;
          if (document.revision === source.document.revision) {
            current();
            return savedResult(source.artifact, true,projectTimingSelection);
          }
          label = args.label as string ?? source.artifact.label;
          revisionSource = source.artifact;
        } else if (args.movement !== undefined) {
          label = (args.label as string).trim();
          document = await movementDocument(args.movement as ArtifactMovement, label);
        } else {
          let initial:ScoreOwnerDocument;
          if (args.create !== undefined) {
            const create = parseNewScoreOptions(args.create);
            await requireLibrarySession(input.storageDirectory,input.sessionId,input.projectKey);
            initial = await resolveNewScoreDocument(input.storageDirectory,create,'system',input.actor.kind === 'model');
          } else initial = importPortableScore(importScoreDocument(args.xml as string));
          document = (await createScoreOwnerEditor(initial, { signal: input.signal, assertCurrent: current })).snapshot();
          label = args.label as string;
        }
        current();
        reservedId = createStorageId('score');
        const savedInput = {
          id: reservedId, document, label, source: input.actor, projectKey: input.projectKey, signal: input.signal, assertCurrent: current,
        };
        const artifact = await saveScoreArtifact(input.storageDirectory, input.sessionId,
          revisionSource ? { ...savedInput, revisionOf: revisionSource } : savedInput);
        return savedResult(artifact,false,projectTimingSelection,createdCommentIds);
      } catch (error) {
        const outcomeUnknown = isStorageCommitOutcomeUnknownError(error);
        if (!outcomeUnknown) throwIfAborted(input.signal);
        if (error instanceof ScoreError || error instanceof MaterialLibraryError) return invalid(error);
        if (call.name === 'score_passage_library' && args.action === 'save') return {
          content: 'The passage save could not be confirmed. Retry the same source revision, selection and anchor to recover the Library entry.',
          failed: true, stop: true, ...(outcomeUnknown ? { outcomeUnknown: true } : {}),
        };
        return { content: JSON.stringify({ error: 'Score storage could not be confirmed. Inspect this Session’s saved score artifacts before retrying.',
          ...(reservedId ? { artifactRef: reservedId } : {}) }), failed: true, stop: true,
          ...(outcomeUnknown ? { outcomeUnknown: true } : {}) };
      }
    },
  };
}

function savedResult(artifact: ScoreArtifact, unchanged = false,projectTimingSelection?:string,createdCommentIds?:string[]) {
  return { content: JSON.stringify({ artifacts: [scoreArtifactView(artifact)], ...(createdCommentIds?{createdCommentIds}:{}), ...(projectTimingSelection?{projectTimingSelection}:{}), ...(unchanged ? { unchanged: true } : {}) }),
    artifacts: [{ kind: 'score' as const, id: artifact.id }], progressKey: JSON.stringify([artifact.id, artifact.sha256]) };
}
function invalid(error: unknown) {
  return { content: error instanceof ScoreError || error instanceof MaterialLibraryError ? error.message : 'Provide valid score tool arguments.', failed: true, invalidArguments: true };
}

const scorePageBudget = 16384, trackNameLimit = 48;
function remainingScoreBudget(value: unknown, remaining: number) {
  for (const _character of JSON.stringify(value)) { if (--remaining < 0) break; }
  return remaining;
}

function fitScoreItems<T>(values: readonly T[], remaining: number): T[] {
  const entries: T[] = [];
  for (const value of values) {
    remaining = remainingScoreBudget(value, remaining - (entries.length ? 1 : 0));
    if (remaining < 0) break;
    entries.push(value);
  }
  return entries;
}

function boundedScoreItems<T>(values: readonly T[], offset: number, limit: number, artifactRef: string, scope: ScoreStaffTuningScope) {
  const total = values.length;
  if (offset > total) throw new ScoreError('invalid-edit', 'Score page is out of range.');
  const omitted = (itemOffset: number) => ({ itemOffset, contentOmitted: true as const,
    reason: 'This item exceeds the inspection page budget. Read its complete content through XML pages.',
    read: { artifactRef, ...scope, section: 'xml', offset: 0, limit: 16384 } });
  const entries: (T | ReturnType<typeof omitted>)[] = fitScoreItems(values.slice(offset, offset + limit), scorePageBudget - 2);
  if (offset < total && !entries.length) entries.push(omitted(offset));
  const nextOffset = offset + entries.length;
  return { entries, total, ...(nextOffset < total ? { nextOffset } : {}) };
}

function inspectPage(artifact: ScoreArtifact, owner: ScoreOwnerDocument, args: Record<string, unknown>) {
  const section = args.section as string, offset = args.offset as number ?? 0;
  const limit = args.limit as number ?? (section === 'xml' ? 8192 : section === 'summary' || section === 'staff-role' ? 1 : 64);
  if (section === 'midi-controls') {
    const { artifactRef: _ref, section: _section, sourceId, layoutId, trackOffset: requested, ...query } = args;
    const trackOffset = requested as number ?? 0;
    const scope = { ...(typeof sourceId === 'string' ? { sourceId } : {}), ...(typeof layoutId === 'string' ? { layoutId } : {}) };
    const { tracks, events, ...inspection } = inspectOwnerMidiControls(owner, query, scope);
    if (trackOffset > tracks.length) throw new ScoreError('invalid-edit', 'Score page is out of range.');
    const page = { ...scoreArtifactView(artifact), ...scope, section, ...inspection, paginationUnit: 'items', trackOffset, trackCount: tracks.length };
    const envelope = { ...page, nextTrackOffset: tracks.length, nextOffset: inspection.total };
    const candidates = tracks.slice(trackOffset).map(track => ({ ...track, name: [...track.name.slice(0, trackNameLimit * 2)].slice(0, trackNameLimit).join('') }));
    // Each list must be able to advance, even when the orchestra spans multiple pages.
    const trackBudget = remainingScoreBudget({ ...envelope, tracks: [], events: events.slice(0, 1) }, scorePageBudget);
    const listed = fitScoreItems(candidates, trackBudget);
    const eventBudget = remainingScoreBudget({ ...envelope, tracks: listed, events: [] }, scorePageBudget);
    const entries = fitScoreItems(events, eventBudget);
    if (eventBudget < 0 || candidates.length && !listed.length || events.length && !entries.length)
      throw new ScoreError('invalid-edit', 'MIDI track or event identifiers exceed the score inspection page budget.');
    const nextOffset = inspection.offset + entries.length, nextTrackOffset = trackOffset + listed.length;
    return { ...page, tracks: listed, events: entries, ...(nextOffset < inspection.total ? { nextOffset } : {}),
      ...(nextTrackOffset < tracks.length ? { nextTrackOffset } : {}) };
  }
  if (section === 'occurrences') {
    if (args.sourceId !== undefined || limit > 256) throw new ScoreError('invalid-edit', 'Score item pages accept a limit of at most 256 items.');
    const items = owner.version === 3 ? owner.occurrences : [];
    if (offset > items.length) throw new ScoreError('invalid-edit', 'Score page is out of range.');
    const page = items.slice(offset, offset + limit).map(({ naturalEnds: _, continuityId: _origin, playbackIds: _ids, ...item }) => ({ ...item, at: item.at ?? '0' }));
    return { ...scoreArtifactView(artifact), section, offset, limit, total: items.length, paginationUnit: 'items', occurrences: page,
      ...(offset + page.length < items.length ? { nextOffset: offset + page.length } : {}) };
  }
  if (section === 'timing') {
    if (args.sourceId !== undefined || limit>256) throw new ScoreError('invalid-edit','Choose a full project timing page of up to 256 events.');
    const timing=owner.version===3 ? owner.timing : undefined;
    const items=[...(timing?.meter??[]).map(e=>({kind:'meter',...e})),...(timing?.tempo??[]).map(e=>({kind:'tempo',...e}))];
    if (offset>items.length) throw new ScoreError('invalid-edit','Score page is out of range.');
    return {...scoreArtifactView(artifact),section,offset,limit,total:items.length,timing:items.slice(offset,offset+limit),paginationUnit:'items',
      ...(offset+limit<items.length?{nextOffset:offset+limit}:{})};
  }
  if (section === 'sections' || section === 'layouts') {
    if (args.sourceId !== undefined || limit > 256) throw new ScoreError('invalid-edit','Score item pages accept a limit of at most 256 items.');
    const items = section==='layouts' ? scoreLayoutReads(owner) : owner.version === 3 ? owner.sections ?? [] : [];
    if (offset > items.length) throw new ScoreError('invalid-edit','Score page is out of range.');
    return { ...scoreArtifactView(artifact), section, offset, limit, total:items.length, [section]:items.slice(offset,offset+limit), paginationUnit:'items',
      ...(offset+limit < items.length ? {nextOffset:offset+limit} : {}) };
  }
  if (section === 'sources') {
    if (args.sourceId !== undefined || limit > 256) throw new ScoreError('invalid-edit', 'Score item pages accept a limit of at most 256 items.');
    const sources = owner.version === 3 ? owner.sources : [];
    if (offset > sources.length) throw new ScoreError('invalid-edit', 'Score page is out of range.');
    const page = sources.slice(offset, offset + limit).map(source => ({ id: source.id, title: inspectScoreDocument(source.document).title.slice(0, 240) }));
    return { ...scoreArtifactView(artifact), section, offset, limit, total: sources.length, paginationUnit: 'items', sources: page,
      ...(offset + page.length < sources.length ? { nextOffset: offset + page.length } : {}) };
  }
  const sourceId = args.sourceId as string | undefined, layoutId = args.layoutId as string | undefined;
  const pitchView = args.pitchView as ScorePitchView | undefined;
  if (sourceId !== undefined && owner.version !== 3) throw new ScoreError('invalid-edit', 'Choose a score source to edit.');
  if (section === 'summary') {
    if (offset !== 0 || limit !== 1) throw new ScoreError('invalid-edit', 'Summary uses offset 0 and limit 1.');
    return { ...scoreArtifactView(artifact), section, offset, limit };
  }
  if (section === 'xml') {
    let total = 0, xml = '';
    const view = layoutId === undefined ? scoreOwnerView(owner, sourceId, pitchView) : {
      pitchView: scoreLayoutPitchView(owner, layoutId, pitchView), xml: exportScoreOwnerXml(owner, layoutId, pitchView),
    };
    for (const character of view.xml) {
      if (total >= offset && total < offset + limit) xml += character;
      total++;
    }
    if (offset > total) throw new ScoreError('invalid-edit', 'XML page is out of range.');
    return { ...scoreArtifactView(artifact), section, offset, limit, total, paginationUnit: 'unicode-code-points', xml, pitchView: view.pitchView,
      ...(sourceId ? { sourceId } : {}), ...(layoutId ? { layoutId } : {}),
      ...(offset + limit < total ? { nextOffset: offset + limit } : {}) };
  }
  if (limit > 256) throw new ScoreError('invalid-edit', 'Score item pages accept a limit of at most 256 items.');
  if (section === 'movement-bars') {
    const scope = sourceId ? { sourceId } : {};
    const { bars } = measureExcerptChoices(editableScoreSource(owner, sourceId).xml, []);
    const { entries, total, nextOffset } = boundedScoreItems(bars.map((label, index) => ({ index, label })), offset, limit, artifact.id, scope);
    return { ...scoreArtifactView(artifact), ...scope, section, offset, limit, total, bars: entries, paginationUnit: 'items',
      ...(nextOffset !== undefined && { nextOffset }) };
  }
  if (section==='review-comments') {
    const layout=sourceId===undefined?scoreLayoutContext(owner,layoutId,pitchView):undefined;
    const view=layout?.view??scoreOwnerView(owner,sourceId,pitchView);
    const rows=reviewProjection(owner,view.xml,sourceId,layout?.project,layout?.view.layout).list().filter(c=>
      sourceId===undefined && (!layoutId || layoutId==='full-score') || c.related).map(c=>({
        id:c.id,text:c.text,resolution:c.resolution,segments:c.segments,detached:c.detached,position:c.markers[0]??null,
        status:c.detached===c.segments?'detached':c.detached?'partial':c.markers.length?'visible':'outside-view',sourceIds:c.sourceIds
      }));
    const {entries,total,nextOffset}=boundedScoreItems(rows,offset,limit,artifact.id,{layoutId:'full-score'});
    return {...scoreArtifactView(artifact),section,offset,limit,total,paginationUnit:'items',reviewComments:entries,
      ...(sourceId?{sourceId}:{}),...(layoutId?{layoutId}:{}),...(nextOffset!==undefined?{nextOffset}:{})};
  }
  if (section === 'staff-role') {
    const view = { ...(sourceId ? { sourceId } : {}), ...(layoutId ? { layoutId } : {}) };
    const staffRole = inspectScoreStaffRole(owner, args.position as ScoreStaffRolePosition, { ...view, ...(pitchView ? { pitchView } : {}) });
    return { ...scoreArtifactView(artifact), ...view, section, offset, limit, pitchView: staffRole.pitchView, staffRole };
  }
  if (section === 'staff-tuning') {
    const view = { ...(sourceId ? { sourceId } : {}), ...(layoutId ? { layoutId } : {}) };
    const { strings, ...tuning } = inspectScoreStaffTuning(owner, args.position as ScoreStaffTuningPosition, { ...view, ...(pitchView ? { pitchView } : {}) });
    const scope = { ...view, pitchView: tuning.pitchView };
    const { entries, nextOffset } = boundedScoreItems(strings, offset, limit, artifact.id, scope);
    return { ...scoreArtifactView(artifact), ...scope, section, offset, limit, total: tuning.lines, paginationUnit: 'items',
      tuning: { ...tuning, strings: entries }, ...(nextOffset !== undefined ? { nextOffset } : {}) };
  }
  const layout = layoutId === undefined ? undefined : scoreLayoutContext(owner, layoutId, pitchView);
  const projection = layout?.project ?? (section === 'notes' && owner.version === 3 && !sourceId && !layout ? projectNotation(owner, pitchView) : undefined);
  const document = layout?.view ?? projection?.view ?? scoreOwnerView(owner, sourceId, pitchView);
  const scope = { pitchView: document.pitchView, ...(sourceId ? { sourceId } : {}), ...(layoutId ? { layoutId } : {}) };
  const indexed = indexScoreView(document, true), index = indexed.view;
  if (section === 'annotations' || section === 'directions' || section === 'declarations' || section==='tuplets') {
    const values = section==='tuplets' ? [...markedTuplets(indexed.notes.values()).values()].map(group=>group.view) : index[section];
    const { entries, total, nextOffset } = boundedScoreItems<unknown>(values, offset, limit, artifact.id, scope);
    return { ...scoreArtifactView(artifact), ...scope, section, offset, limit, total, paginationUnit: 'items',
      timing: { unit: 'quarter-note-beats', encoding: 'fraction', at: 'score-start', offset: 'measure-start', measureIndex: 'zero-based' },
      [section]: entries, ...(nextOffset !== undefined ? { nextOffset } : {}) };
  }
  const total = section === 'parts' ? index.parts.length : index.notes.length;
  if (offset > total) throw new ScoreError('invalid-edit', 'Score page is out of range.');
  const partPage = section === 'parts' ? boundedScoreItems(index.parts.map(part => ({
    partId:part.id, name:part.name, abbreviation:part.abbreviation, nameDisplay:part.nameDisplay, abbreviationDisplay:part.abbreviationDisplay,
    ...(part.range ? {range:part.range} : {}),
    ...(part.pitchedInstruments ? {pitchedInstruments:part.pitchedInstruments} : {}),
    ...(part.requiresNoteInstrument ? {requiresNoteInstrument:true} : {}),
    ...(part.percussion ? {percussion:part.percussion.map(({gmChannel:_channel,...item}) => item)} : {}),
    measureCount:part.measures.length, firstMeasure:part.measures[0], lastMeasure:part.measures.at(-1),
  })), offset, limit, artifact.id, scope) : undefined;
  const page = partPage ? [] : index.notes.slice(offset, offset + limit);
  const {noteVelocities:velocities, noteReleaseVelocities:releases} = partPage ? {} : scoreNotePlaybackView(owner, sourceId, projection, () => page);
  const effectivePlayback = scoreNotePlaybackReader(owner, sourceId, projection);
  const entries = partPage?.entries ?? page.map(note => ({ ...note,
    ...effectivePlayback(note.id).values,
    releaseVelocity: note.kind === 'rest' ? 'unavailable' : releases && Object.hasOwn(releases,note.id) ? releases[note.id] : null,
    attackVelocity: note.kind === 'rest' ? 'unavailable' : velocities && Object.hasOwn(velocities,note.id) ? velocities[note.id] : null,
    offset: new Fraction(note.at).sub(index.parts.find(part => part.id === note.partId)!.measures[note.measureIndex]!.at).toFraction() }));
  return { ...scoreArtifactView(artifact), ...scope, section, offset, limit, total, paginationUnit: 'items',
    timing: { unit: 'quarter-note-beats', encoding: 'fraction', at: 'score-start', offset: 'measure-start', measureIndex: 'zero-based' },
    [section]: entries, ...(offset + entries.length < total ? { nextOffset: offset + entries.length } : {}) };
}
