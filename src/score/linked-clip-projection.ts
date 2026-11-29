import { Buffer } from 'node:buffer';
import Fraction from 'fraction.js';
import { snapshotScoreDocument } from './snapshot.js';
import { scorePerformanceView } from './performance-groups.js';
import { indexMusicXml } from './index.js';
import { parseMusicXml } from './xml.js';
import { performanceNotes } from './midi-performance.js';
import { clipFractionNumber, clipRational } from './clip-time.js';
import { indexPlaybackBindings, linkedAttackVelocity, playbackBindingKey } from './playback-bindings.js';
import { linkedXmlNotes } from './midi-export.js';
import { projectScorePerformance } from './midi-export-mixed.js';
import { clipNoteInterval } from './clip-midi-export.js';
import { noteVelocityValue } from './playback-note.js';
import { ScoreError, type ScoreDocument, type ClipScoreSource } from './types.js';

const fail = (message: string): never => { throw new ScoreError('invalid-edit', message); };
const identity = (kind: string, value: unknown) => `ls-score-${kind}-v1:${Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')}`;

export async function projectLinkedClip(document: ScoreDocument, groupId: string, partId: string, signal?: AbortSignal): Promise<ClipScoreSource[]> {
  return (await linkedClipPlayback(document, groupId, partId, signal)).sources;
}

export async function linkedClipPlayback(document: ScoreDocument, groupId: string, partId: string, signal?: AbortSignal) {
  const score = scorePerformanceView(snapshotScoreDocument(document));
  const index = indexMusicXml(parseMusicXml(score.xml));
  const target = score.groups.find(group => group.id === groupId);
  if (!target || target.kind !== 'clip') return fail('The linked Clip source group is unavailable.');
  if (!index.view.parts.some(part => part.id === partId)) return fail('The linked score part is unavailable. Capture the Clip again.');
  const origin = clipRational(target.sourceOrigin), bindings = indexPlaybackBindings(score.bindings, index);
  const selected = (group: string, source: string) => {
    const binding = bindings.get(playbackBindingKey(group, source));
    return binding?.notes[0]!.view.partId === partId ? binding : undefined;
  };
  const result: ClipScoreSource[] = [], owners = new Set(target.sources.map(source => source.id));
  const add = (source: ClipScoreSource) => {
    if (owners.has(source.id)) fail('A linked Clip source identity conflicts with a projected note.');
    owners.add(source.id); result.push(source);
  };
  const performance = await projectScorePerformance(score, signal ? {signal} : {}, 'linked');
  const authoredReleases = new Map<string, ReadonlySet<string>>();
  function expression(binding: NonNullable<ReturnType<typeof selected>>, group: string, source: string, interval: {start:Fraction; end:Fraction}, recordedVelocity: number) {
    const velocity = linkedAttackVelocity(binding);
    const ids = binding.notes.some(note => note.element.hasAttribute('end-dynamics'))
      ? performance.linkedReleases!(playbackBindingKey(group, source), interval.start, interval.end, recordedVelocity) : undefined;
    const release = ids?.size ? noteVelocityValue(Array.from(ids, id => index.notes.get(id)!), 'end-dynamics') : null;
    if (ids && typeof release === 'number' && group === groupId) authoredReleases.set(source, ids);
    return {...(velocity === undefined ? {} : {velocity}), ...(typeof release === 'number' ? {releaseVelocity:release} : {})};
  }
  for (const source of target.sources) {
    const binding = selected(groupId, source.id);
    if (binding) result.push(binding.alternate || binding.cue ? { ...source, muted: true } : { ...source, ...expression(binding, groupId, source.id, clipNoteInterval(source, origin), source.velocity ?? 100) });
  }
  for (const group of score.groups) {
    if (group.id === groupId) continue;
    if (group.kind === 'clip') {
      for (const source of group.sources) {
        const binding = selected(group.id, source.id);
        if (!binding || binding.alternate) continue;
        const { id, selected: _selected, ...fields } = source;
        const interval = clipNoteInterval(source, clipRational(group.sourceOrigin));
        add({ ...fields, ...expression(binding, group.id, id, interval, source.velocity ?? 100), id: identity('ref', [group.id, id]), startTime: clipFractionNumber(interval.start.add(origin)), selected: false,
          ...(binding.cue ? { muted: true } : {}) });
      }
    } else {
      const ppq = group.performance.ticksPerQuarterNote;
      for (const source of performanceNotes(group.performance)) {
        const binding = selected(group.id, source.id);
        if (!binding || binding.alternate) continue;
        const interval = {start:new Fraction(source.startTick, ppq), end:new Fraction(source.endTick, ppq)};
        add({
          id: identity('ref', [group.id, source.id]), pitch: source.pitch,
          startTime: clipFractionNumber(interval.start.add(origin)), duration: clipFractionNumber(interval.end.sub(interval.start)),
          velocity: source.velocity, releaseVelocity: source.releaseVelocity,
          ...expression(binding, group.id, source.id, interval, source.velocity), selected: false,
          ...(binding.cue ? { muted: true } : {}),
        });
      }
    }
  }
  const bound = new Set(score.bindings.map(binding => binding.noteId));
  const projected = linkedXmlNotes(performance, partId, bound), consumedSources = new Set<string>();
  for (const note of projected) {
    if (!note.sourceComplete) fail('The score contains an ambiguous tie source. Export MIDI to preserve its playback.');
    if ([...note.sourceNoteIds].some(id => consumedSources.has(id))) fail('Repeated XML playback has multiple occurrences of one source note. Export MIDI to use the expanded performance.');
    for (const id of note.sourceNoteIds) consumedSources.add(id);
  }
  for (const note of projected) add({
    id: identity('xml', note.logicalId), pitch: note.pitch!, startTime: clipFractionNumber(note.start.add(origin)),
    duration: clipFractionNumber(note.end.sub(note.start)), velocity: note.velocity, releaseVelocity: note.release, selected: false,
  });
  return {sources:result, authoredReleases};
}

export function linkedPartCandidates(document: ScoreDocument, groupId: string): string[] {
  if (document.version === 1 && groupId === 'legacy-clip' && document.clipSource) return [document.clipSource.partId];
  const routes = document.version === 2 ? document.defaults : scorePerformanceView(document).defaults;
  return routes.filter(route => route.groupId === groupId).map(route => route.partId);
}

export function resolveLinkedPart(document: ScoreDocument, groupId: string, recorded?: string): string {
  const candidates = recorded ? [recorded] : linkedPartCandidates(document, groupId);
  const parts = [...new Set(candidates)];
  if (parts.length !== 1 || !indexMusicXml(parseMusicXml(document.xml)).view.parts.some(part => part.id === parts[0])) {
    return fail('The linked score part cannot be identified. Capture the Clip again.');
  }
  return parts[0]!;
}
