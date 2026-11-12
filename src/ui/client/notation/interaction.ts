import type { ColoringOptions, VexFlowGraphicalNote } from 'opensheetmusicdisplay';

export interface ScoreNoteBinding {
  element: SVGElement;
  notes: VexFlowGraphicalNote[];
  sourceIndices: number[];
  key: string;
  sourceKey: string;
  beat: number;
  describe(): string;
}
const wholeNote: ColoringOptions = { applyToNoteheads: true, applyToStem: true, applyToFlag: true,
  applyToBeams: true, applyToModifiers: true, applyToLedgerLines: true, applyToTies: true };
const beamOnly: ColoringOptions = { applyToNoteheads: false, applyToStem: false, applyToFlag: false,
  applyToBeams: true, applyToModifiers: false, applyToLedgerLines: false, applyToTies: false,
  applyToMultiRestMeasure: false };

/** OSMD exposes the VexFlow note; auto beams retain their member list on that note. */
type BeamedNote = VexFlowGraphicalNote['vfnote'][0] & { beam?: { getNotes(): VexFlowGraphicalNote['vfnote'][0][] } };

/** Coordinate shared notation parts while pointer and keyboard can select different notes. */
export function bindScoreInteraction(container: HTMLElement, bindings: ScoreNoteBinding[], colors: { normal: string; active: string }) {
  const targets = new Map<Element, Set<ScoreNoteBinding>>();
  const notes = [...new Set(bindings.flatMap(binding => binding.notes))];
  const byVexNote = new Map<VexFlowGraphicalNote['vfnote'][0], VexFlowGraphicalNote[]>();
  for (const note of notes) {
    const key = note.vfnote[0]; const entries = byVexNote.get(key) ?? [];
    entries.push(note); byVexNote.set(key, entries);
  }
  const beamOwners = new Map<VexFlowGraphicalNote, VexFlowGraphicalNote[]>();
  for (const note of notes) {
    const beam = (note.vfnote[0] as BeamedNote).beam;
    const members = beam ? beam.getNotes().flatMap(member => byVexNote.get(member) ?? []) : [note];
    beamOwners.set(note, members.filter(member => member.getBeamSVGs().length > 0));
  }
  for (const binding of bindings) {
    const parts: Element[] = [binding.element];
    for (const note of binding.notes) parts.push(...[note.getStemSVG(), note.getFlagSVG()].filter((part): part is HTMLElement => !!part),
      ...note.getNoteheadSVGs(), ...note.getModifierSVGs(), ...note.getLedgerLineSVGs(), ...note.getTieSVGs(),
      ...(beamOwners.get(note) ?? []).flatMap(owner => owner.getBeamSVGs()));
    for (const part of parts) {
      const entries = targets.get(part) ?? new Set<ScoreNoteBinding>(); entries.add(binding); targets.set(part, entries);
    }
  }
  let hovered = new Set<ScoreNoteBinding>(), focused = new Set<ScoreNoteBinding>();
  let painted = new Set<VexFlowGraphicalNote>(), paintedBeams = new Set<VexFlowGraphicalNote>();
  function matching(target: EventTarget | null): Set<ScoreNoteBinding> {
    if (!(target instanceof Element) || !container.contains(target)) return new Set();
    for (let part: Element | null = target; part && part !== container; part = part.parentElement) {
      const result = targets.get(part); if (result) return result;
    }
    return new Set();
  }
  function color(note: VexFlowGraphicalNote, value: string) {
    note.setColor(value, wholeNote);
    // VexFlow TabNote draws stems, flags and dots within its note group;
    // OSMD's separate stave-note getters do not identify those shapes.
    const group = note.getSVGGElement();
    if (group?.classList.contains('vf-tabnote')) for (const shape of group.querySelectorAll('path, text, circle, ellipse, line')) {
      if (shape.getAttribute('fill') !== 'none') shape.setAttribute('fill', value);
      if (shape.hasAttribute('stroke')) shape.setAttribute('stroke', value);
    }
  }
  function paint() {
    for (const note of painted) color(note, colors.normal);
    for (const note of paintedBeams) note.setColor(colors.normal, beamOnly);
    const selected = new Set([...hovered, ...focused]);
    const sources = new Set([...selected].flatMap(binding => binding.sourceIndices));
    const active = bindings.filter(binding => selected.has(binding) || binding.sourceIndices.some(index => sources.has(index)));
    painted = new Set(active.flatMap(binding => binding.notes));
    paintedBeams = new Set([...painted].flatMap(note => beamOwners.get(note) ?? []));
    for (const note of painted) color(note, colors.active);
    for (const note of paintedBeams) note.setColor(colors.active, beamOnly);
  }
  const over = (event: Event) => { hovered = matching(event.target); paint(); };
  const out = (event: Event) => { hovered = matching((event as PointerEvent).relatedTarget); paint(); };
  const focusIn = (event: Event) => { focused = matching(event.target); paint(); };
  const focusOut = (event: Event) => { focused = matching((event as FocusEvent).relatedTarget); paint(); };
  container.addEventListener('pointerover', over); container.addEventListener('pointerout', out);
  container.addEventListener('focusin', focusIn); container.addEventListener('focusout', focusOut);
  focused = matching(document.activeElement); paint();
  return {
    dispose() {
      container.removeEventListener('pointerover', over); container.removeEventListener('pointerout', out);
      container.removeEventListener('focusin', focusIn); container.removeEventListener('focusout', focusOut);
      hovered.clear(); focused.clear(); paint(); targets.clear();
    },
  };
}
