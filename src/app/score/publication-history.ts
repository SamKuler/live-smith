import type { ProjectClipLedger } from '../../storage/score-live-project.js';
import type { ScorePublicationSelection, ScorePublicationView } from '../../ui/score-state.js';

/** The receipt owns output order. Repeated outputs for a part require multiple tracks. */
export function publicationHistory(ledger: ProjectClipLedger, projectKey: string, songId: bigint) {
  const last = ledger.lastPublication;
  if (!last) return;
  const receipt = ledger.publicationReceipts!.findLast(row => row.id === last.receiptId)!;
  const targets = new Map(ledger.targets.map(target => [target.targetId, target]));
  const outputs = receipt.targetIds.map(id => targets.get(id)!);
  const first = outputs[0]!;
  const local = outputs.every(({baseline}) => baseline.projectKey === projectKey && baseline.identity.song === String(songId));
  const selection: ScorePublicationSelection = {
    kind: last.kind,
    ...(last.layoutId ? {layoutId: last.layoutId} : {sourceId: first.sourceId!}),
    partIds: [...new Set(outputs.map(target => target.partId))],
    ...(first.baseline.snapshot.location.kind !== 'session' && {startBeat: first.baseline.snapshot.startTime}),
  };
  return {
    selection: local ? selection : undefined,
    tracks(view: ScorePublicationView) {
      const tracks = new Map<string, {trackId?: string; trackLabel: string}>();
      if (view.layoutId !== selection.layoutId || view.sourceId !== selection.sourceId) return tracks;
      for (const {partId, baseline} of outputs) {
        // A missing or ambiguous binding keeps its row so the picker skips name matching.
        const unique = local && !tracks.has(partId);
        tracks.set(partId, {trackLabel: baseline.snapshot.trackName, ...(unique && {trackId: baseline.identity.track})});
      }
      return tracks;
    },
  };
}
