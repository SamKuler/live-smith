import type * as Osmd from 'opensheetmusicdisplay';
import type { StaffScorePage } from '../../../score/projection/score.js';

type IdentifiedTie = Osmd.GraphicalTie['vfTies'][number] & { setStartNoteId(id: string): void };

/** OSMD 2.3 exposes tie layout as protected; this adapter reuses its system-break layout for fragment edges. */
export function drawScoreEdgeTies(library: typeof Osmd, renderer: Osmd.OpenSheetMusicDisplay, page: StaffScorePage, color: string): void {
  class EdgeTieLayout extends library.VexFlowMusicSheetCalculator {
    layout(tie: Osmd.GraphicalTie) {
      const note = (tie.StartNote ?? tie.EndNote) as Osmd.VexFlowGraphicalNote;
      this.layoutGraphicalTie(tie, true, !!note.getSVGGElement()?.classList.contains('vf-tabnote'));
    }
  }
  let calculator: EdgeTieLayout | undefined;
  const start = page.measures[0]!.startBeat, end = page.measures.at(-1)!.endBeat;
  renderer.GraphicSheet.MeasureList.forEach((staves, measureIndex) => {
    const measure = page.measures[measureIndex];
    if (!measure) return;
    for (const stave of staves) for (const entry of stave?.staffEntries ?? []) for (const voice of entry.graphicalVoiceEntries) {
      const beat = measure.startBeat + voice.parentVoiceEntry.Timestamp.RealValue * 4;
      const event = measure.voices.find(part => part.id === voice.parentVoiceEntry.ParentVoice.VoiceId)?.events
        .find(candidate => Math.abs(candidate.startBeat - beat) < 1e-7);
      if (!event) continue;
      const incoming = Math.abs(event.startBeat - start) < 1e-7;
      const outgoing = Math.abs(event.startBeat + event.durationBeats - end) < 1e-7;
      if (!incoming && !outgoing) continue;
      for (const graphical of voice.notes) {
        const note = graphical as Osmd.VexFlowGraphicalNote;
        const pitch = note.sourceNote.Pitch;
        if (!pitch) continue;
        const midiPitch = (pitch.Octave + library.Pitch.OctaveXmlDifference + 1) * 12 + pitch.FundamentalNote + pitch.AccidentalHalfTones;
        const projected = event.pitches.find(value => value.pitch === midiPitch);
        if (!projected) continue;
        for (const direction of [
          ...(incoming && projected.tieFromPrevious ? ['in' as const] : []),
          ...(outgoing && projected.tieToNext ? ['out' as const] : []),
        ]) {
          const tie = new library.GraphicalTie(note.sourceNote.NoteTie ?? new library.Tie(note.sourceNote, library.TieTypes.SIMPLE),
            direction === 'out' ? note : undefined, direction === 'in' ? note : undefined);
          (calculator ??= new EdgeTieLayout(renderer.EngravingRules)).layout(tie);
          const backend = renderer.Drawer.Backends[note.ParentMusicPage.PageNumber - 1]!;
          for (const part of tie.vfTies) {
            (part as IdentifiedTie).setStartNoteId(note.getSVGId());
            part.setContext(backend.getContext()).draw();
          }
          note.setColor(color, { applyToNoteheads: false, applyToStem: false, applyToFlag: false,
            applyToModifiers: false, applyToMultiRestMeasure: false, applyToTies: true });
        }
      }
    }
  });
}
