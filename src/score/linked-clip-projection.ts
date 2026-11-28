import { Buffer } from 'node:buffer';
import Fraction from 'fraction.js';
import { snapshotScoreDocument } from './snapshot.js';
import { scorePerformanceView } from './performance-groups.js';
import { indexMusicXml } from './index.js';
import { parseMusicXml } from './xml.js';
import { performanceNotes } from './midi-performance.js';
import { clipFractionNumber, clipNumberFraction, clipRational } from './clip-time.js';
import { indexPlaybackBindings, linkedAttackVelocity, playbackBindingKey } from './playback-bindings.js';
import { projectXmlPlayback } from './midi-export.js';
import { ScoreError, type ScoreDocument, type ClipScoreSource } from './types.js';

const fail = (message: string): never => { throw new ScoreError('invalid-edit', message); };
const identity = (kind: string, value: unknown) => `ls-score-${kind}-v1:${Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')}`;

export async function projectLinkedClip(document: ScoreDocument, groupId: string, partId: string, signal?: AbortSignal): Promise<ClipScoreSource[]> {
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
  function attack(binding: NonNullable<ReturnType<typeof selected>>) {
    const velocity = linkedAttackVelocity(binding);
    return velocity === undefined ? {} : { velocity };
  }
  for (const source of target.sources) {
    const binding = selected(groupId, source.id);
    if (binding) result.push(binding.alternate || binding.cue ? { ...source, muted: true } : { ...source, ...attack(binding) });
  }
  for (const group of score.groups) {
    if (group.id === groupId) continue;
    if (group.kind === 'clip') {
      for (const source of group.sources) {
        const binding = selected(group.id, source.id);
        if (!binding || binding.alternate) continue;
        const { id, selected: _selected, ...fields } = source;
        add({ ...fields, ...attack(binding), id: identity('ref', [group.id, id]), startTime: clipFractionNumber(clipNumberFraction(source.startTime).sub(clipRational(group.sourceOrigin)).add(origin)), selected: false,
          ...(binding.cue ? { muted: true } : {}) });
      }
    } else {
      const ppq = group.performance.ticksPerQuarterNote;
      for (const source of performanceNotes(group.performance)) {
        const binding = selected(group.id, source.id);
        if (!binding || binding.alternate) continue;
        add({
          id: identity('ref', [group.id, source.id]), pitch: source.pitch,
          startTime: clipFractionNumber(new Fraction(source.startTick, ppq).add(origin)), duration: clipFractionNumber(new Fraction(source.endTick - source.startTick, ppq)),
          velocity: source.velocity, ...attack(binding), releaseVelocity: source.releaseVelocity, selected: false,
          ...(binding.cue ? { muted: true } : {}),
        });
      }
    }
  }
  const bound = new Set(score.bindings.map(binding => binding.noteId));
  const projected = await projectXmlPlayback(score, partId, bound, signal), consumedSources = new Set<string>();
  for (const note of projected) {
    if (!note.sourceComplete) fail('The score contains an ambiguous tie source. Export MIDI to preserve its playback.');
    if ([...note.sourceNoteIds].some(id => consumedSources.has(id))) fail('Repeated XML playback has multiple occurrences of one source note. Export MIDI to use the expanded performance.');
    for (const id of note.sourceNoteIds) consumedSources.add(id);
  }
  for (const note of projected) add({
    id: identity('xml', note.logicalId), pitch: note.pitch!, startTime: clipFractionNumber(note.start.add(origin)),
    duration: clipFractionNumber(note.end.sub(note.start)), velocity: note.velocity, releaseVelocity: note.release, selected: false,
  });
  return result;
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
