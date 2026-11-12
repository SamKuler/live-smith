import type { OpenSheetMusicDisplay, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import type { MidiPianoRollData } from './midi-piano-roll.js';
import { midiNoteName } from './midi-piano-roll.js';
import { createStaffScorePage, StaffScoreError, type StaffScoreGrid, type StaffScorePage } from '../../score/projection/score.js';
import { prepareGuitarNotation, GuitarNotationError } from '../../score/projection/guitar.js';
import { scoreMusicXml, type ScoreView } from '../../score/projection/musicxml.js';
import { drawScoreEdgeTies } from './notation/edge-ties.js';
import { bindScoreInteraction, type ScoreNoteBinding } from './notation/interaction.js';

const importEngraver = () => import('opensheetmusicdisplay');
let engraving: ReturnType<typeof importEngraver> | undefined;
const loadEngraver = () => engraving ??= importEngraver();
const number = (value: number) => new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumFractionDigits: 4 }).format(value);
const PAGE_BARS = 8;

/** One stateful UI adapter; OSMD owns MusicXML engraving and responsive system breaks. */
export function createMidiNotation(input: { id: string; label(): string; view?: ScoreView }) {
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values)
    ?? Object.entries(values ?? {}).reduce((result, [key, value]) => result.replaceAll(`{${key}}`, value), text);
  const element = document.createElement('div'); element.className = 'midi-staff'; element.dataset.scoreView = input.view ?? 'staff';
  const controls = document.createElement('div'); controls.className = 'piano-roll-controls staff-controls';
  const previous = document.createElement('button'), next = document.createElement('button'), focus = document.createElement('button');
  for (const button of [previous, next, focus]) { button.type = 'button'; button.className = 'secondary'; }
  const range = document.createElement('output'); range.className = 'staff-range';
  const grid = document.createElement('select'); grid.className = 'staff-grid';
  for (const value of ['auto', '1/16', '1/32', 'triplet']) {
    const option = document.createElement('option'); option.value = value; grid.append(option);
  }
  const aligned = document.createElement('span'); aligned.className = 'staff-aligned';
  controls.append(previous, range, next, focus, grid);
  const scroll = document.createElement('div'); scroll.className = 'staff-scroll'; scroll.tabIndex = 0;
  const canvas = document.createElement('div'); canvas.className = 'staff-score'; canvas.id = input.id;
  scroll.append(canvas);
  const status = document.createElement('p'); status.className = 'field-hint'; status.setAttribute('role', 'status'); status.hidden = true;
  element.append(controls, scroll, aligned, status);
  let data: MidiPianoRollData | undefined, page: StaffScorePage | undefined, engine: OpenSheetMusicDisplay | undefined;
  let startBeat: number | undefined, revision = 0, disposed = false;
  let work = Promise.resolve();
  let renderedKey: string | undefined;
  let bindings: ScoreNoteBinding[] = [];
  let interaction: ReturnType<typeof bindScoreInteraction> | undefined;
  function busy(value: boolean) {
    element.setAttribute('aria-busy', String(value));
    previous.disabled = value || page?.previousStartBeat == null;
    next.disabled = value || page?.nextStartBeat == null;
    focus.disabled = value || page?.firstNoteBeat == null;
  }
  function describeNotes() {
    for (const svg of canvas.querySelectorAll('svg')) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', input.label()); }
    for (const binding of bindings) {
      const description = binding.describe(); binding.element.setAttribute('aria-label', description);
      let title = binding.element.querySelector<SVGTitleElement>('title');
      if (!title) { title = document.createElementNS('http://www.w3.org/2000/svg', 'title'); binding.element.append(title); }
      title.textContent = description;
    }
  }
  const focusedNote = () => bindings.find(binding => binding.element === document.activeElement);
  const closestNote = (entries: ScoreNoteBinding[], beat: number) => entries.reduce<ScoreNoteBinding | undefined>((best, candidate) =>
    !best || Math.abs(candidate.beat - beat) < Math.abs(best.beat - beat) ? candidate : best, undefined);
  function translateControls() {
    previous.textContent = t('Previous page'); next.textContent = t('Next page'); focus.textContent = t('Focus notes');
    grid.setAttribute('aria-label', t('Score resolution')); grid.title = t('Changes notation display only. Original MIDI is preserved.');
    grid.options[0]!.textContent = t('Automatic'); grid.options[1]!.textContent = '1/16'; grid.options[2]!.textContent = '1/32'; grid.options[3]!.textContent = t('Triplets');
    scroll.setAttribute('aria-label', t(input.view === 'guitar-tab' ? 'Guitar tablature' : 'Staff notation')); aligned.textContent = t('Notation timing aligned');
  }
  function render() {
    if (!data || disposed) return;
    const ticket = ++revision, midi = data;
    translateControls(); busy(true); status.hidden = true; status.textContent = '';
    work = work.then(async () => {
      if (disposed || ticket !== revision) return;
      // OSMD replaces its SVG container while loading; keep the reading viewport stable until the replacement is drawn.
      scroll.style.minHeight = `${Math.max(scroll.getBoundingClientRect().height, Number.parseFloat(scroll.style.minHeight) || 0)}px`;
      try {
        const score = createStaffScorePage(midi, { view: input.view ?? 'staff', ...(startBeat === undefined ? {} : { startBeat }), barCount: PAGE_BARS, grid: grid.value as StaffScoreGrid });
        const library = await loadEngraver();
        if (disposed || ticket !== revision) return;
        const theme = getComputedStyle(element);
        const color = theme.getPropertyValue('--color-text').trim();
        const accent = theme.getPropertyValue('--color-accent').trim();
        const background = theme.getPropertyValue('--color-canvas').trim();
        const staffColor = theme.getPropertyValue('--color-border-hover').trim();
        const xml = scoreMusicXml(score, { view: input.view ?? 'staff', ...(input.view === 'guitar-tab' ? { guitarPositions: prepareGuitarNotation(midi) } : {}) });
        const key = JSON.stringify([xml, scroll.clientWidth, color, accent, background, staffColor, theme.fontFamily,
          midi.notes.map(note => [note.pitch, note.startTime, note.duration])]);
        if (key !== renderedKey) {
          const savedFocus = focusedNote(), savedScroll = { top: scroll.scrollTop, left: scroll.scrollLeft };
          interaction?.dispose(); interaction = undefined; renderedKey = undefined;
          const options = { backend: 'svg', autoResize: false, autoBeam: true, disableCursor: true, drawingParameters: 'compacttight',
            drawTitle: false, drawSubtitle: false, drawComposer: false, drawLyricist: false, drawPartNames: false,
            drawPartAbbreviations: false, drawMeasureNumbers: true, renderSingleHorizontalStaffline: false, pageFormat: 'Endless',
            defaultColorMusic: color, colorStemsLikeNoteheads: true, defaultFontFamily: theme.fontFamily } as const;
          if (!engine) {
            engine = new library.OpenSheetMusicDisplay(canvas, options); engine.setLogLevel('error');
          } else engine.setOptions(options);
          engine.EngravingRules.PageBackgroundColor = background;
          engine.EngravingRules.StaffLineColor = staffColor;
          engine.EngravingRules.PageBottomMargin = 1;
          engine.EngravingRules.RenderXMeasuresPerLineAkaSystem = 4;
          engine.EngravingRules.TabRhythmRendered = true;
          engine.EngravingRules.TabBeamsRendered = true;
          engine.EngravingRules.AutoBeamTabs = true;
          engine.EngravingRules.TupletNumbersInTabs = true;
          engine.EngravingRules.TabTimeSignatureRendered = true;
          await engine.load(xml);
          if (disposed || ticket !== revision) return;
          const restoreFocus = focusedNote() ?? (document.activeElement === document.body ? savedFocus : undefined);
          engine.render();
          drawScoreEdgeTies(library, engine, score, color);
          bindings = bindNoteDescriptions(engine, score, midi);
          interaction = bindScoreInteraction(canvas, bindings, { normal: color, active: accent });
          renderedKey = key;
          if (restoreFocus) {
            const restored = bindings.find(binding => binding.key === restoreFocus.key)
              ?? closestNote(bindings.filter(binding => binding.sourceKey === restoreFocus.sourceKey), restoreFocus.beat)
              ?? closestNote(bindings.filter(binding => binding.sourceIndices.length > 0), restoreFocus.beat);
            (restored?.element ?? scroll).focus({ preventScroll: true });
          }
          scroll.scrollTop = savedScroll.top; scroll.scrollLeft = savedScroll.left;
        }
        describeNotes();
        page = score; startBeat = page.measures[0]?.startBeat ?? 0;
        const first = page.measures[0], last = page.measures.at(-1);
        range.textContent = first && last ? t('Bars {start}–{end}', { start: number(first.number), end: number(last.number) }) : '';
        aligned.hidden = !page.quantized;
        status.hidden = true; status.textContent = ''; busy(false);
      } catch (error) {
        if (disposed || ticket !== revision) return;
        page = undefined; renderedKey = undefined; range.textContent = '';
        interaction?.dispose(); interaction = undefined; bindings = [];
        engine?.clear(); canvas.replaceChildren(); aligned.hidden = true;
        status.hidden = false;
        status.textContent = t(error instanceof StaffScoreError ? error.message : 'The score could not be displayed. Try another resolution.', error instanceof GuitarNotationError ? { count: number(error.count), range: number(error.range) } : undefined);
        busy(false);
      } finally {
        if (disposed || ticket === revision) scroll.style.minHeight = '';
      }
    });
    return work;
  }
  function bindNoteDescriptions(renderer: OpenSheetMusicDisplay, score: StaffScorePage, midi: MidiPianoRollData) {
    const result = new Map<SVGElement, ScoreNoteBinding>();
    renderer.GraphicSheet.MeasureList.forEach((staves, measureIndex) => {
      const measure = score.measures[measureIndex]; if (!measure) return;
      // OSMD leaves empty graphical slots for measures covered by multimeasure rests.
      for (const stave of staves) for (const entry of stave?.staffEntries ?? []) for (const voice of entry.graphicalVoiceEntries) {
        const part = measure.voices.find(candidate => candidate.id === voice.parentVoiceEntry.ParentVoice.VoiceId);
        const beat = measure.startBeat + voice.parentVoiceEntry.Timestamp.RealValue * 4;
        const event = part?.events.find(candidate => Math.abs(candidate.startBeat - beat) < 1e-7);
        if (!event) continue;
        for (const note of voice.notes) {
          const group = (note as VexFlowGraphicalNote).getSVGGElement();
          if (!group) continue;
          const existing = result.get(group);
          if (existing) { existing.notes.push(note as VexFlowGraphicalNote); continue; }
          const sourceIndices = [...new Set(event.pitches.flatMap(pitch => pitch.sourceIndices))];
          const originals = sourceIndices.map(index => midi.notes[index]!);
          const describe = () => originals.length ? originals.slice(0, 8).map(source => t('Pitch {pitch} · beat {beat} · length {length}', {
            pitch: `${midiNoteName(source.pitch)} (${source.pitch})`, beat: number(source.startTime + 1), length: number(source.duration),
          })).join('; ') + (originals.length > 8 ? `; ${t('{count} more notes', { count: String(originals.length - 8) })}` : '')
            : t('Rest · beat {beat} · length {length}', { beat: number(beat + 1), length: number(note.sourceNote.Length.RealValue * 4) });
          const sourceKey = JSON.stringify([part!.clef, originals.map(source => [source.pitch, source.startTime, source.duration])]);
          const key = JSON.stringify([sourceKey, beat]);
          group.setAttribute('role', 'img'); group.setAttribute('tabindex', '0'); group.setAttribute('data-score-key', key);
          group.setAttribute('data-score-pitches', event.pitches.map(pitch => pitch.pitch).join(','));
          group.setAttribute('data-score-beat', String(beat));
          result.set(group, { element: group, notes: [note as VexFlowGraphicalNote], sourceIndices, key, sourceKey, beat, describe });
        }
      }
    });
    return [...result.values()];
  }
  previous.addEventListener('click', () => { if (page?.previousStartBeat != null) { startBeat = page.previousStartBeat; scroll.scrollTop = 0; render(); } });
  next.addEventListener('click', () => { if (page?.nextStartBeat != null) { startBeat = page.nextStartBeat; scroll.scrollTop = 0; render(); } });
  focus.addEventListener('click', () => { startBeat = undefined; scroll.scrollTop = 0; render(); });
  grid.addEventListener('change', render);
  let previousWidth = scroll.clientWidth, resizeFrame: number | undefined;
  const observer = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(() => {
    if (!scroll.clientWidth || scroll.clientWidth === previousWidth) return;
    previousWidth = scroll.clientWidth;
    if (resizeFrame === undefined) resizeFrame = window.requestAnimationFrame(() => { resizeFrame = undefined; render(); });
  }) : undefined;
  observer?.observe(scroll);
  return {
    element,
    get grid(): StaffScoreGrid { return grid.value as StaffScoreGrid; },
    update(value: MidiPianoRollData, resetView = false) {
      if (disposed) return;
      if (!data || resetView) { startBeat = undefined; scroll.scrollTop = 0; }
      data = value; render();
      return (async () => {
        let pending: Promise<void>;
        do { pending = work; await pending; } while (pending !== work);
      })();
    },
    dispose() {
      disposed = true; ++revision; observer?.disconnect();
      if (resizeFrame !== undefined) window.cancelAnimationFrame(resizeFrame);
      interaction?.dispose(); interaction = undefined; bindings = []; renderedKey = undefined;
      engine?.dispose(); engine = undefined; data = undefined; page = undefined; canvas.replaceChildren(); scroll.style.minHeight = ''; busy(false);
    },
  };
}
