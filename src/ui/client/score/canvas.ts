import { writtenPitchLabel } from './labels.js';
import { bindScoreAnnotations, type AnnotationGlyph, type AnnotationBindings } from './annotation-binding.js';
import { annotationLabel } from './annotation-properties.js';
import Fraction from 'fraction.js';
import type { OpenSheetMusicDisplay, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import type { ScoreDocument, ScoreNote } from '../../../score/types.js';
import { bindScoreHeads, prepareScoreEngraving, type ScoreEngravingSource, type ScoreHeadBinding } from './binding.js';
import { selectionEngraver, type EngravingGlyph, type TempoGlyph } from './engraving-ownership.js';
import type { ScoreCanvas, ScoreCanvasSelection, ScoreCanvasDecoration } from './workspace.js';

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
  annotationBindings(): AnnotationBindings;
} {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const element = document.createElement('div'); element.className = 'score-canvas-scroll'; element.tabIndex = 0;
  element.setAttribute('role', 'group'); element.setAttribute('aria-label', t('Score'));
  const canvas = document.createElement('div'); canvas.className = 'score-canvas'; element.append(canvas);
  let renderer: OpenSheetMusicDisplay | undefined, source: ScoreEngravingSource | undefined;
  let current: ScoreDocument | undefined, selected = new Set<string>(), bindings: ScoreHeadBinding[] = [], unresolved: ScoreNote[] = [];
  let loadedXml: string | undefined, layoutKey = '', generation = 0, disposed = false, work = Promise.resolve();
  let focusId: string | undefined, resizeFrame: number | undefined, previousWidth = 0;
  const glyphs: EngravingGlyph[] = [], tempos: TempoGlyph[] = [];
  let annotationBindings: AnnotationBindings = { glyphs: [], unrendered: [], unresolved: [] }, decoration: ScoreCanvasDecoration = {};
  type FocusTarget = { key: string; element: SVGElement; note?: ScoreHeadBinding; annotation?: AnnotationGlyph };
  let focusTargets: FocusTarget[] = [];
  const focusByElement = new Map<Element, FocusTarget>();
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
    const selectedAnnotations = new Set(decoration.annotationId ? [decoration.annotationId] : []);
    const direction = source?.index.directions.find(value => value.id === decoration.annotationId);
    if (direction) for (const annotation of source!.index.annotations) if (direction.childIds.includes(annotation.id) || 'endpoints' in annotation && annotation.endpoints.some(endpoint => direction.childIds.includes(endpoint.id))) selectedAnnotations.add(annotation.id);
    for (const glyph of annotationBindings.glyphs) { glyph.element.setAttribute('aria-pressed', String(glyph.ids.some(id => selectedAnnotations.has(id)))); glyph.element.setAttribute('aria-label', glyph.ids.map(id => source!.index.annotations.find(value => value.id === id)).filter(value => value !== undefined).map(target => annotationLabel(target, source!.index)).join(' / ')); }
    if (!accent) return;
    const paintIds = new Set([...selected, ...(decoration.endpointNoteIds ?? [])]);
    for (const [part, { ids, all }] of paintOwners) {
      if (!(all ? [...ids].every(id => paintIds.has(id)) : [...ids].some(id => paintIds.has(id)))) continue;
      paintElement(part, accent);
    }
    for (const glyph of annotationBindings.glyphs) if (glyph.ids.some(id => selectedAnnotations.has(id))) paintElement(glyph.element, accent);
  }
  function paintElement(part: Element, accent: string) {
    const shapes = part.matches('path,text,circle,ellipse,line,rect,polygon,polyline') ? [part] : [...part.querySelectorAll('path,text,circle,ellipse,line,rect,polygon,polyline')];
      for (const shape of shapes) {
        if (!painted.has(shape)) painted.set(shape, shape.getAttribute('style'));
        const style = (shape as SVGElement).style;
        if (shape.getAttribute('fill') !== 'none') style.setProperty('fill', accent);
        if (shape.getAttribute('stroke') && shape.getAttribute('stroke') !== 'none' || shape.tagName.toLowerCase() === 'line') style.setProperty('stroke', accent);
      }
  }
  function addPaint(part: Element | null | undefined, ids: readonly string[], all = false) {
    if (!part || !ids.length) return;
    const owners = paintOwners.get(part) ?? { ids: new Set<string>(), all }; for (const id of ids) owners.ids.add(id); paintOwners.set(part, owners);
  }
  function describe(note: ScoreNote) {
    const pitch = note.pitch ? writtenPitchLabel(note.pitch) : t(note.kind === 'rest' ? 'Rest' : 'Unpitched');
    const part = source!.index.parts.find(part => part.id === note.partId)!;
    const measure = part.measures[note.measureIndex]!, beat = new Fraction(note.at).sub(measure.at).add(1).toFraction();
    return `${part.name || part.id} · ${t('Measure')} ${measure.number} · ${t('Staff')} ${note.staff} · ${t('Voice')} ${note.voice} · ${t('Beat')} ${beat} · ${pitch} · ${t('Length')} ${note.duration}`;
  }
  function setRoving(id?: string) {
    if (!onSelect) return;
    const annotationPrefix = id?.startsWith('annotation:') ? id.slice(0, id.lastIndexOf(':') + 1) : undefined;
    focusId = focusTargets.some(target => target.key === id) ? id : focusTargets.find(target => annotationPrefix && target.key.startsWith(annotationPrefix))?.key ?? focusTargets[0]?.key;
    element.tabIndex = focusTargets.length ? -1 : 0;
    for (const target of focusTargets) target.element.setAttribute('tabindex', target.key === focusId ? '0' : '-1');
  }
  function installBindings(library: typeof import('opensheetmusicdisplay')) {
    restorePaint(); paintOwners.clear(); cancelDrag();
    const result = bindScoreHeads(renderer!, source!, canvas, library.Pitch); bindings = result.bindings; unresolved = result.unresolved;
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
      addPaint(head, [note.id]);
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
    focusByElement.clear();
    annotationBindings = onSelect ? bindScoreAnnotations(renderer!, source!, bindings, tempos, canvas, library) : { glyphs: [], unrendered: [], unresolved: [] };
    focusTargets = bindings.map(binding => ({ key: `note:${binding.note.id}`, element: binding.element, note: binding }));
    const segments = new Map<string, number>();
    for (const glyph of annotationBindings.glyphs) {
      glyph.element.dataset.annotationIds = JSON.stringify(glyph.ids);
      if (glyph.ids.length === 1) glyph.element.dataset.annotationId = glyph.ids[0]!;
      glyph.element.setAttribute('role', 'button');
      glyph.element.setAttribute('aria-label', glyph.ids.map(id => source!.index.annotations.find(value => value.id === id)).filter(value => value !== undefined).map(target => annotationLabel(target, source!.index)).join(' / '));
      const key = JSON.stringify(glyph.ids), segment = segments.get(key) ?? 0; segments.set(key, segment + 1);
      focusTargets.push({ key: `annotation:${key}:${segment}`, element: glyph.element, annotation: glyph });
    }
    for (const target of focusTargets) focusByElement.set(target.element, target);
    for (const svg of canvas.querySelectorAll('svg')) { svg.setAttribute('role', 'group'); svg.setAttribute('aria-label', source!.index.title || t('Score')); }
    setRoving(focusId ?? (selected.size ? `note:${[...selected][0]}` : undefined)); paint(); options.onFallback?.(unresolved);
  }
  function matching(target: EventTarget | null): FocusTarget | undefined {
    if (!(target instanceof Element) || !canvas.contains(target)) return;
    for (let part: Element | null = target; part && part !== canvas; part = part.parentElement) {
      const found = focusByElement.get(part); if (found) return found;
    }
    return undefined;
  }
  function select(target: FocusTarget, event: MouseEvent | KeyboardEvent) {
    setRoving(target.key);
    if (target.annotation) onSelect?.({ annotationIds: target.annotation.ids });
    else if (target.note) onSelect?.({ noteId: target.note.note.id, additive: event.metaKey || event.ctrlKey, range: event.shiftKey });
  }
  const click = (event: MouseEvent) => {
    if (suppressClick) { suppressClick = false; return; }
    const target = matching(event.target); if (target) select(target, event);
  };
  const keydown = (event: KeyboardEvent) => {
    const target = matching(event.target); if (!target || event.isComposing) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(target, event); }
    else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); const index = focusTargets.indexOf(target);
      const next = event.key === 'Home' ? focusTargets[0] : event.key === 'End' ? focusTargets.at(-1)
        : focusTargets[Math.max(0, Math.min(focusTargets.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)))];
      if (next) { setRoving(next.key); next.element.focus({ preventScroll: true }); }
    }
  };
  const focusin = (event: FocusEvent) => { const target = matching(event.target); if (target) setRoving(target.key); };
  const pointerdown = (event: PointerEvent) => {
    const binding = matching(event.target)?.note; if (!binding || event.button !== 0 || drag) return;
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
      if (!reload && key === layoutKey) { paint(); reveal(); return; }
      const savedFocus = matching(document.activeElement)?.key, savedScroll = { top: element.scrollTop, left: element.scrollLeft };
      canvas.style.minHeight = `${canvas.getBoundingClientRect().height}px`; element.setAttribute('aria-busy', 'true');
      try {
        const library = await (engraving ??= importEngraver());
        if (disposed || ticket !== generation) return;
        const settings = { backend: 'svg', autoResize: false, autoBeam: true, disableCursor: true, drawingParameters: 'compacttight',
          drawTitle: false, drawSubtitle: false, drawComposer: false, drawLyricist: false, drawPartNames: true,
          drawPartAbbreviations: true, drawMeasureNumbers: true, pageFormat: 'Endless', defaultColorMusic: color('--color-text'),
          colorStemsLikeNoteheads: true, defaultFontFamily: theme.fontFamily } as const;
        if (!renderer) { renderer = new (onSelect ? selectionEngraver(library.OpenSheetMusicDisplay, glyphs, tempos) : library.OpenSheetMusicDisplay)(canvas, settings); renderer.setLogLevel('error'); } else renderer.setOptions(settings);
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
        restorePaint(); glyphs.length = 0; engine.render(); layoutKey = key; previousWidth = element.clientWidth; installBindings(library);
        if (savedFocus && (document.activeElement === document.body || element.contains(document.activeElement))) {
          setRoving(savedFocus); (focusTargets.find(target => target.key === focusId)?.element ?? element).focus({ preventScroll: true });
        }
        element.scrollTop = savedScroll.top; element.scrollLeft = savedScroll.left; reveal();
      } catch (error) {
        loadedXml = undefined; layoutKey = ''; bindings = []; glyphs.length = 0; tempos.length = 0; focusByElement.clear(); focusTargets = []; annotationBindings = { glyphs: [], unrendered: source?.index.annotations.map(value => value.id) ?? [], unresolved: [] }; restorePaint(); paintOwners.clear();
        if (!disposed && ticket === generation) { renderer?.clear(); canvas.replaceChildren(); unresolved = source?.index.notes ?? []; options.onFallback?.(unresolved); element.tabIndex = 0; }
        throw error;
      } finally {
        if (ticket === generation) { canvas.style.minHeight = ''; element.setAttribute('aria-busy', 'false'); }
      }
    });
    work = job.catch(() => {}); return job;
  }
  function reveal() { if (!decoration.revealAnnotation) return; const glyph = annotationBindings.glyphs.find(value => value.ids.includes(decoration.revealAnnotation!)); glyph?.element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }
  const observer = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(() => {
    if (!element.clientWidth || element.clientWidth === previousWidth || disposed || resizeFrame !== undefined) return;
    resizeFrame = window.requestAnimationFrame(() => { resizeFrame = undefined; void enqueue().catch(() => {}); });
  }) : undefined;
  observer?.observe(element);
  return {
    element,
    update(document, ids, nextDecoration = {}) {
      if (disposed) return Promise.resolve();
      if (current?.xml !== document.xml) generation++;
      current = document; selected = new Set(ids); decoration = nextDecoration; return enqueue();
    },
    unresolvedNotes: () => unresolved,
    annotationBindings: () => annotationBindings,
    dispose() {
      disposed = true; generation++; observer?.disconnect();
      if (resizeFrame !== undefined) window.cancelAnimationFrame(resizeFrame);
      cancelDrag();
      restorePaint(); renderer?.dispose(); renderer?.clear(); renderer = undefined;
      element.removeEventListener('click', click); element.removeEventListener('keydown', keydown); element.removeEventListener('focusin', focusin);
      element.removeEventListener('pointerdown', pointerdown); element.removeEventListener('pointerup', pointerup); element.removeEventListener('pointercancel', pointercancel); element.removeEventListener('lostpointercapture', pointercancel);
      paintOwners.clear(); focusByElement.clear(); annotationBindings = { glyphs: [], unrendered: [], unresolved: [] }; focusTargets = []; tempos.length = 0; glyphs.length = 0; bindings = []; unresolved = []; drag = undefined; current = undefined; source = undefined; canvas.replaceChildren(); canvas.style.minHeight = '';
    },
  };
}
