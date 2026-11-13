import Fraction from 'fraction.js';
import type { OpenSheetMusicDisplay, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import type { ScoreDocument, ScoreNote } from '../../../score/types.js';
import { bindScoreHeads, prepareScoreEngraving, type ScoreEngravingSource, type ScoreHeadBinding } from './binding.js';
import { selectionEngraver, type EngravingGlyph } from './engraving-ownership.js';
import type { ScoreCanvas, ScoreCanvasSelection } from './workspace.js';

export interface ScoreCanvasOptions {
  onFallback?(notes: readonly ScoreNote[]): void;
  onDragEnd?(event: { noteId: string; deltaX: number; deltaY: number }): void;
}
type BeamNote = VexFlowGraphicalNote['vfnote'][0] & { beam?: { getNotes(): VexFlowGraphicalNote['vfnote'][0][] } };
const importEngraver = () => import('opensheetmusicdisplay');
let engraving: ReturnType<typeof importEngraver> | undefined;

/** OSMD owns engraving; canonical note IDs own editing and selection. */
export function createScoreCanvas(onSelect?: (selection: ScoreCanvasSelection) => void, options: ScoreCanvasOptions = {}): ScoreCanvas & {
  unresolvedNotes(): readonly ScoreNote[];
} {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const element = document.createElement('div'); element.className = 'score-canvas-scroll'; element.tabIndex = 0;
  element.setAttribute('role', 'group'); element.setAttribute('aria-label', t('Score'));
  const canvas = document.createElement('div'); canvas.className = 'score-canvas'; element.append(canvas);
  let renderer: OpenSheetMusicDisplay | undefined, source: ScoreEngravingSource | undefined;
  let current: ScoreDocument | undefined, selected = new Set<string>(), bindings: ScoreHeadBinding[] = [], unresolved: ScoreNote[] = [];
  let loadedXml: string | undefined, layoutKey = '', generation = 0, disposed = false, work = Promise.resolve();
  let focusId: string | undefined, resizeFrame: number | undefined, previousWidth = 0;
  const targets = new Map<Element, ScoreHeadBinding>();
  const glyphs: EngravingGlyph[] = [];
  const paintOwners = new Map<Element, { ids: Set<string>; all: boolean }>(), painted = new Map<Element, string | null>();
  let drag: { noteId: string; pointerId: number; startX: number; startY: number; element: SVGElement } | undefined;
  let suppressClick = false;

  function restorePaint() { for (const [shape, style] of painted) { if (style === null) shape.removeAttribute('style'); else shape.setAttribute('style', style); } painted.clear(); }
  function paint() {
    restorePaint();
    const theme = getComputedStyle(element), root = getComputedStyle(document.documentElement);
    const accent = theme.getPropertyValue('--color-accent').trim() || root.getPropertyValue('--color-accent').trim();
    element.setAttribute('aria-label', t('Score'));
    if (onSelect) for (const binding of bindings) { binding.element.setAttribute('aria-pressed', String(selected.has(binding.note.id))); binding.element.setAttribute('aria-label', describe(binding.note)); }
    if (!accent) return;
    for (const [part, { ids, all }] of paintOwners) {
      if (!(all ? [...ids].every(id => selected.has(id)) : [...ids].some(id => selected.has(id)))) continue;
      const shapes = part.matches('path,text,circle,ellipse,line,rect,polygon,polyline') ? [part] : [...part.querySelectorAll('path,text,circle,ellipse,line,rect,polygon,polyline')];
      for (const shape of shapes) {
        if (!painted.has(shape)) painted.set(shape, shape.getAttribute('style'));
        const style = (shape as SVGElement).style;
        if (shape.getAttribute('fill') !== 'none') style.setProperty('fill', accent);
        if (shape.getAttribute('stroke') && shape.getAttribute('stroke') !== 'none' || shape.tagName.toLowerCase() === 'line') style.setProperty('stroke', accent);
      }
    }
  }
  function addPaint(part: Element | null | undefined, ids: readonly string[], all = false) {
    if (!part || !ids.length) return;
    const owners = paintOwners.get(part) ?? { ids: new Set<string>(), all }; for (const id of ids) owners.ids.add(id); paintOwners.set(part, owners);
  }
  function describe(note: ScoreNote) {
    const pitch = note.pitch ? `${note.pitch.step}${note.pitch.alter ? ` (${note.pitch.alter > 0 ? '+' : ''}${note.pitch.alter})` : ''}${note.pitch.octave}` : t(note.kind === 'rest' ? 'Rest' : 'Unpitched');
    const part = source!.index.parts.find(part => part.id === note.partId)!;
    const measure = part.measures[note.measureIndex]!, beat = new Fraction(note.at).sub(measure.at).add(1).toFraction();
    return `${part.name || part.id} · ${t('Measure')} ${measure.number} · ${t('Staff')} ${note.staff} · ${t('Voice')} ${note.voice} · ${t('Beat')} ${beat} · ${pitch} · ${t('Length')} ${note.duration}`;
  }
  function setRoving(id?: string) {
    if (!onSelect) return;
    focusId = bindings.some(binding => binding.note.id === id) ? id : bindings[0]?.note.id;
    element.tabIndex = bindings.length ? -1 : 0;
    for (const binding of bindings) binding.element.setAttribute('tabindex', binding.note.id === focusId ? '0' : '-1');
  }
  function installBindings(pitchClass: typeof import('opensheetmusicdisplay').Pitch) {
    restorePaint(); targets.clear(); paintOwners.clear(); cancelDrag();
    const result = bindScoreHeads(renderer!, source!, canvas, pitchClass); bindings = result.bindings; unresolved = result.unresolved;
    const order = new Map(source!.index.notes.map((note, index) => [note.id, index])); bindings.sort((left, right) => order.get(left.note.id)! - order.get(right.note.id)!);
    const byVex = new Map<VexFlowGraphicalNote['vfnote'][0], string[]>();
    const byHead = new Map<VexFlowGraphicalNote['vfnote'][0], Map<number, string>>();
    for (const binding of bindings) {
      const heads = byHead.get(binding.graphical.vfnote[0]) ?? new Map<number, string>();
      heads.set(binding.graphical.vfnoteIndex, binding.note.id); byHead.set(binding.graphical.vfnote[0], heads);
    }
    for (const binding of bindings) { const members = byVex.get(binding.graphical.vfnote[0]) ?? []; members.push(binding.note.id); byVex.set(binding.graphical.vfnote[0], members); }
    const completeVex = new Set(bindings.filter(binding => binding.graphical.getNoteheadSVGs().length === byVex.get(binding.graphical.vfnote[0])!.length).map(binding => binding.graphical.vfnote[0]));
    for (const binding of bindings) {
      const { element: head, graphical, note } = binding;
      head.dataset.noteId = note.id;
      if (onSelect) { head.setAttribute('role', 'button'); head.setAttribute('aria-label', describe(note)); }
      targets.set(head, binding); addPaint(head, [note.id]);
      const members = byVex.get(graphical.vfnote[0])!;
      for (const part of [graphical.getStemSVG(), graphical.getFlagSVG(), ...graphical.getLedgerLineSVGs()]) addPaint(part, members);
      const beam = (graphical.vfnote[0] as BeamNote).beam;
      const beamMembers = beam ? beam.getNotes().flatMap(member => byVex.get(member) ?? []) : members;
      if (beam?.getNotes().every(member => completeVex.has(member))) for (const part of graphical.getBeamSVGs()) addPaint(part, beamMembers, true);
    }
    for (const glyph of glyphs) {
      const ids = glyph.heads.map(head => byHead.get(head.note)?.get(head.index));
      if (ids.every((id): id is string => id !== undefined)) addPaint(glyph.element, ids, glyph.kind === 'tie');
    }
    for (const svg of canvas.querySelectorAll('svg')) { svg.setAttribute('role', 'group'); svg.setAttribute('aria-label', source!.index.title || t('Score')); }
    setRoving(focusId ?? [...selected][0]); paint(); options.onFallback?.(unresolved);
  }
  function matching(target: EventTarget | null): ScoreHeadBinding | undefined {
    if (!(target instanceof Element) || !canvas.contains(target)) return;
    for (let part: Element | null = target; part && part !== canvas; part = part.parentElement) { const binding = targets.get(part); if (binding) return binding; }
    return undefined;
  }
  function select(binding: ScoreHeadBinding, event: MouseEvent | KeyboardEvent) {
    setRoving(binding.note.id);
    onSelect?.({ noteId: binding.note.id, additive: event.metaKey || event.ctrlKey, range: event.shiftKey });
  }
  const click = (event: MouseEvent) => {
    if (suppressClick) { suppressClick = false; return; }
    const binding = matching(event.target); if (binding) select(binding, event);
  };
  const keydown = (event: KeyboardEvent) => {
    const binding = matching(event.target); if (!binding || event.isComposing) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(binding, event); }
    else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); const index = bindings.indexOf(binding);
      const next = event.key === 'Home' ? bindings[0] : event.key === 'End' ? bindings.at(-1)
        : bindings[Math.max(0, Math.min(bindings.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)))];
      if (next) { setRoving(next.note.id); next.element.focus({ preventScroll: true }); }
    }
  };
  const focusin = (event: FocusEvent) => { const binding = matching(event.target); if (binding) setRoving(binding.note.id); };
  const pointerdown = (event: PointerEvent) => {
    const binding = matching(event.target); if (!binding || event.button !== 0 || drag) return;
    suppressClick = false;
    drag = { noteId: binding.note.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, element: binding.element };
    binding.element.setPointerCapture?.(event.pointerId);
  };
  const pointerup = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const currentDrag = drag; drag = undefined;
    if (currentDrag.element.hasPointerCapture?.(event.pointerId)) currentDrag.element.releasePointerCapture(event.pointerId);
    const deltaX = event.clientX - currentDrag.startX, deltaY = event.clientY - currentDrag.startY;
    if (Math.hypot(deltaX, deltaY) >= 4) { suppressClick = true; options.onDragEnd?.({ noteId: currentDrag.noteId, deltaX, deltaY }); }
  };
  function cancelDrag() {
    const currentDrag = drag; drag = undefined; suppressClick = false;
    if (currentDrag?.element.hasPointerCapture?.(currentDrag.pointerId)) currentDrag.element.releasePointerCapture(currentDrag.pointerId);
  }
  const pointercancel = (event: PointerEvent) => { if (event.pointerId === drag?.pointerId) cancelDrag(); };
  if (onSelect) { element.addEventListener('click', click); element.addEventListener('keydown', keydown); element.addEventListener('focusin', focusin); }
  if (options.onDragEnd) {
    element.dataset.draggableNotes = 'true';
    element.addEventListener('pointerdown', pointerdown); element.addEventListener('pointerup', pointerup); element.addEventListener('pointercancel', pointercancel); element.addEventListener('lostpointercapture', pointercancel);
  }
  function enqueue(): Promise<void> {
    const ticket = generation;
    const job = work.then(async () => {
      if (disposed || ticket !== generation || !current) return;
      const theme = getComputedStyle(element), root = getComputedStyle(document.documentElement);
      const color = (name: string) => theme.getPropertyValue(name).trim() || root.getPropertyValue(name).trim();
      const key = JSON.stringify([element.clientWidth, color('--color-text'), color('--color-canvas'), color('--color-border-hover'), theme.fontFamily]);
      const reload = current.xml !== loadedXml;
      if (!reload && key === layoutKey) { paint(); return; }
      const savedFocus = matching(document.activeElement)?.note.id, savedScroll = { top: element.scrollTop, left: element.scrollLeft };
      canvas.style.minHeight = `${canvas.getBoundingClientRect().height}px`; element.setAttribute('aria-busy', 'true');
      try {
        const library = await (engraving ??= importEngraver());
        if (disposed || ticket !== generation) return;
        const settings = { backend: 'svg', autoResize: false, autoBeam: true, disableCursor: true, drawingParameters: 'compacttight',
          drawTitle: false, drawSubtitle: false, drawComposer: false, drawLyricist: false, drawPartNames: true,
          drawPartAbbreviations: true, drawMeasureNumbers: true, pageFormat: 'Endless', defaultColorMusic: color('--color-text'),
          colorStemsLikeNoteheads: true, defaultFontFamily: theme.fontFamily } as const;
        if (!renderer) { renderer = new (onSelect ? selectionEngraver(library.OpenSheetMusicDisplay, glyphs) : library.OpenSheetMusicDisplay)(canvas, settings); renderer.setLogLevel('error'); } else renderer.setOptions(settings);
        const engine = renderer;
        engine.EngravingRules.PageBackgroundColor = color('--color-canvas'); engine.EngravingRules.StaffLineColor = color('--color-border-hover');
        engine.EngravingRules.RenderMultipleRestMeasures = false; engine.EngravingRules.AutoGenerateMultipleRestMeasuresFromRestMeasures = false;
        engine.EngravingRules.TabRhythmRendered = true; engine.EngravingRules.TabBeamsRendered = true;
        engine.EngravingRules.AutoBeamTabs = true; engine.EngravingRules.TupletNumbersInTabs = true; engine.EngravingRules.TabTimeSignatureRendered = true;
        if (reload) {
          source = prepareScoreEngraving(current.xml);
          await engine.load(source.xml);
          if (disposed) { engine.clear(); engine.dispose(); return; }
          if (ticket !== generation) return;
          loadedXml = current.xml;
        }
        restorePaint(); glyphs.length = 0; engine.render(); layoutKey = key; previousWidth = element.clientWidth; installBindings(library.Pitch);
        if (savedFocus && (document.activeElement === document.body || element.contains(document.activeElement))) {
          setRoving(savedFocus); (bindings.find(binding => binding.note.id === focusId)?.element ?? element).focus({ preventScroll: true });
        }
        element.scrollTop = savedScroll.top; element.scrollLeft = savedScroll.left;
      } catch (error) {
        loadedXml = undefined; layoutKey = ''; bindings = []; glyphs.length = 0; targets.clear(); restorePaint(); paintOwners.clear();
        if (!disposed && ticket === generation) { renderer?.clear(); canvas.replaceChildren(); unresolved = source?.index.notes ?? []; options.onFallback?.(unresolved); element.tabIndex = 0; }
        throw error;
      } finally {
        if (ticket === generation) { canvas.style.minHeight = ''; element.setAttribute('aria-busy', 'false'); }
      }
    });
    work = job.catch(() => {}); return job;
  }
  const observer = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(() => {
    if (!element.clientWidth || element.clientWidth === previousWidth || disposed || resizeFrame !== undefined) return;
    resizeFrame = window.requestAnimationFrame(() => { resizeFrame = undefined; void enqueue().catch(() => {}); });
  }) : undefined;
  observer?.observe(element);
  return {
    element,
    update(document, ids) {
      if (disposed) return Promise.resolve();
      if (current?.xml !== document.xml) generation++;
      current = document; selected = new Set(ids); return enqueue();
    },
    unresolvedNotes: () => unresolved,
    dispose() {
      disposed = true; generation++; observer?.disconnect();
      if (resizeFrame !== undefined) window.cancelAnimationFrame(resizeFrame);
      cancelDrag();
      restorePaint(); renderer?.dispose(); renderer?.clear(); renderer = undefined;
      element.removeEventListener('click', click); element.removeEventListener('keydown', keydown); element.removeEventListener('focusin', focusin);
      element.removeEventListener('pointerdown', pointerdown); element.removeEventListener('pointerup', pointerup); element.removeEventListener('pointercancel', pointercancel); element.removeEventListener('lostpointercapture', pointercancel);
      targets.clear(); paintOwners.clear(); glyphs.length = 0; bindings = []; unresolved = []; drag = undefined; current = undefined; source = undefined; canvas.replaceChildren(); canvas.style.minHeight = '';
    },
  };
}
