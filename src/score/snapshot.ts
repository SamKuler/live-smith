import { admitReviewReferences,snapshotReviewComments } from './review-comments.js';
import { layoutWordLookup } from './layout-words.js';
import { layoutPartMeasures, snapshotLayouts } from './layouts.js';
import { snapshotClipBacking } from './clip-validation.js';
import { endpointResiduals } from './midi-endpoints.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { indexMusicXml } from './index.js';
import { performanceNotes, validateMidiPerformanceState } from './midi-performance.js';
import { parseMusicXml, serializeMusicXml } from './xml.js';
import { rational } from './rhythm-time.js';
import { ScoreError, type MidiScoreBacking, type ScoreDocument, type ScoreDocumentV2 } from './types.js';

function invalid(message: string): never { throw new ScoreError('invalid-edit', `Invalid score document: ${message}`); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('expected an object.');
  return value as Record<string, unknown>;
}

/** Shared admission for JSON persistence and editors; the returned document owns every nested value. */
export function snapshotScoreDocument(value: ScoreDocumentV2): ScoreDocumentV2;
export function snapshotScoreDocument(value: unknown): ScoreDocument;
export function snapshotScoreDocument(value: unknown): ScoreDocument {
  const input = object(cloneJsonValue(value));
  if (input.format !== 'musicxml' || input.version !== 1 && input.version !== 2 || !Number.isSafeInteger(input.revision) || (input.revision as number) < 0 || typeof input.xml !== 'string') {
    invalid('format, version, revision or XML is unsupported.');
  }
  const parsed = parseMusicXml(input.xml), index = indexMusicXml(parsed);
  const layouts = input.layouts === undefined ? undefined : snapshotLayouts(input.layouts,layoutPartMeasures(parsed.documentElement!),layoutWordLookup(()=>index));
  const review = admitReviewReferences(snapshotReviewComments(input.reviewComments).reviewComments,id=>id===undefined?index:undefined);
  if (input.version === 2) return {...review,...snapshotV2(input, index, serializeMusicXml(parsed)), ...(layouts?.length ? {layouts} : {})};
  const result: ScoreDocument = { ...review, format: 'musicxml', version: 1, revision: input.revision as number, xml: serializeMusicXml(parsed), ...(layouts?.length ? {layouts} : {}) };
  if (input.midi !== undefined && input.clipSource !== undefined) invalid('MIDI and Clip sources are mutually exclusive.');
  if (input.clipSource !== undefined) result.clipSource = snapshotClipBacking(input.clipSource, index);
  if (input.midi === undefined) return result;
  result.midi = snapshotMidiBacking(input.midi, index, false);
  return result;
}

function snapshotMidiBacking(value: unknown, index: ReturnType<typeof indexMusicXml>, sparse: boolean): MidiScoreBacking {
  const midi = object(value);
  validateMidiPerformanceState(midi.performance);
  if (!Array.isArray(midi.parts) || !Array.isArray(midi.bindings)) invalid('MIDI parts and bindings must be arrays.');
  const trackIds = new Set(midi.performance.tracks.map(track => track.id));
  const partIds = new Set(index.view.parts.map(part => part.id));
  const parts = new Map<string, MidiScoreBacking['parts'][number]>();
  for (const rawPart of midi.parts) {
    const part = object(rawPart);
    if (typeof part.partId !== 'string' || !partIds.has(part.partId) || parts.has(part.partId) ||
        typeof part.trackId !== 'string' || !trackIds.has(part.trackId) || !Number.isSafeInteger(part.channel) || (part.channel as number) < 1 || (part.channel as number) > 16) {
      invalid('MIDI part mapping has an invalid or repeated reference.');
    }
    parts.set(part.partId, { partId: part.partId, trackId: part.trackId, channel: part.channel as number });
  }
  if (!sparse && parts.size !== partIds.size) invalid('every score part requires its MIDI destination.');
  const sourceNotes = new Map(performanceNotes(midi.performance).map(note => [note.id, note]));
  const boundNotes = new Set<string>(), referencedSources = new Set<string>();
  const bindings: MidiScoreBacking['bindings'] = [];
  for (const rawBinding of midi.bindings) {
    const binding = object(rawBinding);
    if (typeof binding.noteId !== 'string' || boundNotes.has(binding.noteId) || !index.notes.has(binding.noteId) || !Array.isArray(binding.sourceIds)) {
      invalid('MIDI note binding has an invalid or repeated score identity.');
    }
    const note = index.notes.get(binding.noteId)!.view, part = parts.get(note.partId);
    if (!part) invalid('MIDI binding requires a part route.');
    if (note.kind === 'pitched' ? binding.sourceIds.length !== 1 : binding.sourceIds.length !== 0) {
      invalid('pitched score segments require exactly one MIDI source identity; other segments require zero.');
    }
    const ids = new Set<string>();
    for (const id of binding.sourceIds) {
      if (typeof id !== 'string' || ids.has(id)) invalid('MIDI source identities must be unique strings within a binding.');
      const source = sourceNotes.get(id);
      if (!source || source.trackId !== part.trackId || source.channel !== part.channel || source.pitch !== note.midiPitch) {
        invalid('MIDI source pitch, track or channel disagrees with its score binding.');
      }
      ids.add(id); referencedSources.add(id);
    }
    boundNotes.add(binding.noteId); bindings.push({ noteId: binding.noteId, sourceIds: [...ids] });
  }
  if ((!sparse && boundNotes.size !== index.notes.size) || referencedSources.size !== sourceNotes.size) invalid('MIDI bindings must cover every score and performance note.');
  const backing: MidiScoreBacking = { performance: midi.performance, bindings, parts: [...parts.values()] };
  if (midi.endpointResiduals !== undefined) backing.endpointResiduals = midi.endpointResiduals as MidiScoreBacking['endpointResiduals'] & {};
  backing.endpointResiduals = endpointResiduals(backing, index);
  return backing;
}

function snapshotV2(input: Record<string, unknown>, index: ReturnType<typeof indexMusicXml>, xml: string): ScoreDocumentV2 {
  if (input.midi !== undefined || input.clipSource !== undefined) invalid('legacy backing cannot appear in a version 2 document.');
  if (!Array.isArray(input.groups) || !Array.isArray(input.bindings) || !Array.isArray(input.defaults)) invalid('groups, bindings and defaults must be arrays.');
  const groups: ScoreDocumentV2['groups'] = [], bindings: ScoreDocumentV2['bindings'] = [], defaults: ScoreDocumentV2['defaults'] = [];
  const groupIds = new Set<string>(), boundIds = new Set<string>();
  for (const value of input.groups) {
    const group = object(value);
    if (typeof group.id !== 'string' || !group.id.length || groupIds.has(group.id) || (group.kind !== 'midi' && group.kind !== 'clip')) invalid('invalid group identity or kind.');
    groupIds.add(group.id);
  }
  for (const value of input.bindings) {
    const binding = object(value), source = object(binding.source);
    if (typeof binding.noteId !== 'string' || boundIds.has(binding.noteId) || index.notes.get(binding.noteId)?.view.kind !== 'pitched' ||
        typeof source.groupId !== 'string' || !groupIds.has(source.groupId) || typeof source.sourceId !== 'string' || !source.sourceId.length) invalid('invalid binding.');
    boundIds.add(binding.noteId); bindings.push({ noteId: binding.noteId, source: { groupId: source.groupId, sourceId: source.sourceId } });
  }
  for (const value of input.groups) {
    const group = object(value), id = group.id as string;
    if (group.routing !== undefined && group.routing !== 'part') invalid('invalid group routing.');
    const routing = group.routing === 'part' ? { routing: 'part' as const } : {};
    const local = bindings.filter(binding => binding.source.groupId === id).map(binding => ({ noteId: binding.noteId, sourceIds: [binding.source.sourceId] }));
    if (group.kind === 'midi') {
      if (!Array.isArray(group.endpointResiduals)) invalid('MIDI residuals are required.');
      const backing = snapshotMidiBacking({ ...group, bindings: local }, index, true);
      if (group.routing === 'part') {
        const pairs = performanceNotes(backing.performance), noteEvents = new Set(pairs.flatMap(note => [note.onEventId, note.offEventId]));
        if (backing.performance.tracks.some(track => track.events.some(event => event.kind === 'channel' ? !noteEvents.has(event.id) : event.kind !== 'meta' || event.metaType !== 0x2f))) invalid('part-routed MIDI contains non-note events.');
      }
      groups.push({ id, kind: 'midi', ...routing, performance: backing.performance, parts: backing.parts, endpointResiduals: backing.endpointResiduals! });
    } else {
      const backing = snapshotClipBacking({ ...group, partId: '', bindings: local }, index, true);
      const { partId: _partId, bindings: _bindings, ...performance } = backing;
      groups.push({ id, kind: 'clip', ...routing, ...performance });
    }
  }
  const partIds = new Set(index.view.parts.map(part => part.id)), defaultParts = new Set<string>();
  for (const value of input.defaults) {
    const route = object(value);
    if (typeof route.partId !== 'string' || !partIds.has(route.partId) || defaultParts.has(route.partId) || typeof route.groupId !== 'string') invalid('invalid default route.');
    const group = groups.find(item => item.id === route.groupId);
    if (!group || group.kind === 'midi' && !group.parts.some(part => part.partId === route.partId)) invalid('default route has no group destination.');
    defaultParts.add(route.partId); defaults.push({ partId: route.partId, groupId: route.groupId });
  }
  if(input.meterPlayback!==undefined && input.meterPlayback!=='primary-part')invalid('invalid meter playback owner.');
  let meterProjections: NonNullable<ScoreDocumentV2['meterProjections']> | undefined;
  if (input.meterProjections !== undefined) {
    if (!Array.isArray(input.meterProjections)) invalid('invalid meter projection baselines.');
    meterProjections = [];
    const projectedParts = new Set<string>();
    for (const value of input.meterProjections) {
      const projection = object(value);
      if (typeof projection.partId !== 'string' || !partIds.has(projection.partId) || projectedParts.has(projection.partId) ||
          typeof projection.groupId !== 'string' || !groupIds.has(projection.groupId) || !Array.isArray(projection.changes)) invalid('invalid meter projection reference.');
      projectedParts.add(projection.partId);
      let previous = rational('0');
      const changes = projection.changes.map(value => {
        const change = object(value);
        if (typeof change.at !== 'string' || !Number.isSafeInteger(change.numerator) || (change.numerator as number) < 1 || (change.numerator as number) > 255 ||
            !Number.isSafeInteger(change.denominator) || (change.denominator as number) < 1 || (change.denominator as number) > 128 ||
            ((change.denominator as number) & ((change.denominator as number) - 1)) !== 0) invalid('invalid meter projection change.');
        const at = rational(change.at);
        if (at.compare(previous) < 0 || at.compare(100000) > 0) invalid('invalid meter projection position.');
        previous = at;
        return { at: at.toFraction(), numerator: change.numerator as number, denominator: change.denominator as number };
      });
      meterProjections.push({ partId: projection.partId, groupId: projection.groupId, changes });
    }
  }
  bindings.sort((a, b) => a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0);
  return { format: 'musicxml', version: 2, revision: input.revision as number, xml, groups, bindings, defaults, ...(input.meterPlayback ? {meterPlayback:input.meterPlayback} : {}), ...(meterProjections ? { meterProjections } : {}) };
}
