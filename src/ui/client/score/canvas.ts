import { sameJsonData } from '../wire-contracts/primitives.js';
import { selectsFocusedScoreItem } from '../../../score/shortcuts.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { uiMessage, formatUiMessage } from '../../../i18n/ui-message.js';
import { prependScorePages } from '../notation/front-matter.js';
import { pageEngravingOptions, renderScorePages } from '../notation/layout-rendering.js';
import { createScoreInteractionGeometry } from './interaction-geometry.js';
import { displayedScorePitch } from './octave-context.js';
import { noteViewPosition } from '../../../score/position-label.js';
import { scorePositionLabel, scorePartLabel, notePitchLabel, sourceFingeringLabel, rangeWarningLabel, writtenPitchLabel } from './labels.js';
import { bindScoreAnnotations, type AnnotationGlyph, type AnnotationBindings } from './annotation-binding.js';
import { annotationLabel } from './annotation-properties.js';
import { declarationLabel } from './declaration-properties.js';
import { bindScoreDeclarations, type DeclarationGlyph, type DeclarationBindings } from './declaration-binding.js';
import Fraction from 'fraction.js';
import type { OpenSheetMusicDisplay, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import type { ScoreNote, ScorePart, ScorePosition } from '../../../score/types.js';
import { bindScoreHeads, measureWidthFactors, prepareScoreEngraving, type ScoreEngravingSource, type ScoreHeadBinding } from './binding.js';
import { selectionEngraver, type EngravingGlyph, type DrawnExpression, type DrawnDeclaration } from './engraving-ownership.js';
import type { ScoreCanvas, ScoreCanvasSelection, ScoreCanvasDecoration, ScoreCanvasInteractions, ScoreTransformTicket, ScoreTransformDrop } from './workspace.js';
import { watchScoreFocus } from './focus-ownership.js';

export interface ScoreCanvasOptions extends ScoreCanvasInteractions {
  preserveGaps?: boolean;
  onFallback?(notes: readonly ScoreNote[]): void;
}
type BeamNote = VexFlowGraphicalNote['vfnote'][0] & { beam?: { isCrossStaff?: boolean; getNotes(): VexFlowGraphicalNote['vfnote'][0][] } };
const importEngraver = () => import('opensheetmusicdisplay');
let engraving: ReturnType<typeof importEngraver> | undefined;

/** OSMD owns engraving; canonical note IDs own editing and selection. */
export function createScoreCanvas(onSelect?: (selection: ScoreCanvasSelection) => void, options: ScoreCanvasOptions = {}): ScoreCanvas & {
  refreshAccessibleNames(): void;
  revealPage(pageNumber: number): boolean;
  displayedParts(xml: string): readonly ScorePart[];
  unresolvedNotes(): readonly ScoreNote[];
  annotationBindings(): AnnotationBindings;
  declarationBindings(): DeclarationBindings;
} {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const element = document.createElement('div'); element.className = 'score-canvas-scroll'; element.tabIndex = 0;
  element.setAttribute('role', 'group'); element.setAttribute('aria-label', t('Score'));
  const canvas = document.createElement('div'); canvas.className = 'score-canvas'; element.append(canvas);
  let renderer: OpenSheetMusicDisplay | undefined, source: ScoreEngravingSource | undefined;
  let current: Parameters<ScoreCanvas['update']>[0] | undefined, selected = new Set<string>(), bindings: ScoreHeadBinding[] = [], unresolved: ScoreNote[] = [];
  let paginated = false;
  let expandedRests=false;
  let loadedXml: string | undefined, layoutKey = '', generation = 0, disposed = false, work = Promise.resolve();
  let focusId: string | undefined, resizeFrame: number | undefined, previousWidth = 0;
  let restoringFocus = false, focusRequest: ReturnType<typeof watchScoreFocus> | undefined;
  const glyphs: EngravingGlyph[] = [], drawnExpressions: DrawnExpression[] = [], drawnDeclarations: DrawnDeclaration[] = [];
  let annotationBindings: AnnotationBindings = { glyphs: [], unrendered: [], unresolved: [] }, decoration: ScoreCanvasDecoration = {};
  let declarationBindings: DeclarationBindings = { glyphs: [], unrendered: [] };
  type FocusTarget = { key: string; element: SVGElement; note?: ScoreHeadBinding; annotation?: AnnotationGlyph; declaration?: DeclarationGlyph; tuplet?: {id:string;label:string}; rest?:{first:string;last:string;count:number;start:number;partId:string;staff:number}; clef?: {partId:string;staff:number} };
  let focusTargets: FocusTarget[] = [];
  const focusByElement = new Map<Element, FocusTarget>();
  const paintOwners = new Map<Element, { ids: Set<string>; all: boolean }>(), painted = new Map<Element, string | null>();
  let geometry: ReturnType<typeof createScoreInteractionGeometry> | undefined;
  let entryPointer: { x: number; y: number } | undefined;
  let drag: { binding: ScoreHeadBinding; ticket: ScoreTransformTicket; pointerId: number; startX: number; startY: number; grabX: number; grabY: number; element: SVGElement; active: boolean; layout: number; drop?: ScoreTransformDrop | undefined; lastX: number; lastY: number; selectedBefore: Set<string> } | undefined;
  let dragFrame: number | undefined, layoutGeneration = 0, layoutReady = false;
  const dragStatus = document.createElement('output'); dragStatus.className = 'score-transform-status'; dragStatus.hidden = true; dragStatus.setAttribute('aria-live', 'polite'); element.append(dragStatus);
  let suppressClick = false;

  function restorePaint() { for (const [shape, style] of painted) { if (style === null) shape.removeAttribute('style'); else shape.setAttribute('style', style); } painted.clear(); }
  let labelLanguage: string | undefined;
  function refreshAccessibleNames() {
    const lang = document.documentElement.lang;
    if (!source || labelLanguage === lang) return;
    labelLanguage = lang;
    element.setAttribute('aria-label', t('Score'));
    for (const svg of canvas.querySelectorAll('svg[role=group]')) svg.setAttribute('aria-label', source.index.title || t('Score'));
    for (const { element: head, note } of bindings) {
      const reference = current && sourceFingeringLabel(current, note);
      const overrides = current?.rangeStatusOverrides;
      const status = overrides && Object.hasOwn(overrides, note.id) ? overrides[note.id] : note.rangeStatus;
      const warning = decoration.showRangeWarnings && rangeWarningLabel(status);
      if (warning) head.dataset.rangeWarning = status!;
      else delete head.dataset.rangeWarning;
      const hint = [reference, warning].filter(Boolean).join(' · ');
      if (onSelect) head.setAttribute('aria-label', [describe(note), hint].filter(Boolean).join(' · '));
      let title = head.querySelector<SVGTitleElement>(':scope > title[data-score-note-hint]');
      if (hint) {
        if (!title) {
          title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
          title.dataset.scoreNoteHint = '';
          head.prepend(title);
        }
        if (reference) title.dataset.sourceFingering = ''; else delete title.dataset.sourceFingering;
        title.textContent = hint;
      } else title?.remove();
    }
    const annotations = new Map(source.index.annotations.map(value => [value.id, value]));
    for (const glyph of annotationBindings.glyphs) {
      const labels = glyph.ids.map(id => annotations.get(id)).filter(value => value !== undefined).map(value => annotationLabel(value, source!.canonical));
      glyph.element.setAttribute('aria-label', labels.join(' / '));
    }
    const declarations = new Map(source.index.declarations.map(value => [value.id, value]));
    for (const glyph of declarationBindings.glyphs) {
      const labels = glyph.ids.map(id => declarationLabel(declarations.get(id)!, source!.canonical));
      glyph.element.setAttribute('aria-label', labels.join(' / ') + (glyph.staff ? ` · ${t('Staff')} ${glyph.staff}` : ''));
    }
    for (const target of focusTargets) {
      if (target.tuplet) target.element.setAttribute('aria-label', t('Tuplet') + ' ' + target.tuplet.label);
      else if (target.clef) target.element.setAttribute('aria-label', `${t('Edit clef')} · ${scorePartLabel(source.index.parts, target.clef.partId)} · ${t('Staff')} ${target.clef.staff}`);
      else if (target.rest) target.element.setAttribute('aria-label', restLabel(target.rest));
    }
  }
  let paintedReview:{geometry:typeof geometry;comments:ScoreCanvasDecoration['reviewComments']}|undefined;
  function foldedReviewLocation(p:import('../../../score/types.js').ReviewPosition) {
    const col=source?.measureColumns.get(JSON.stringify([p.partId,p.measureIndex]))?.left;
    const glyph=col===undefined?undefined:focusTargets.find(f=>f.rest&&f.rest.partId===p.partId&&f.rest.staff===p.staff&&f.rest.start<=col&&col<f.rest.start+f.rest.count)?.element;
    const svg=glyph?.ownerSVGElement,ctm=svg?.getScreenCTM?.();
    if(!glyph||!svg||!ctm)return;
    const rect=glyph.getBoundingClientRect(),point=svg.createSVGPoint();
    point.x=rect.left+rect.width/2;point.y=rect.top;
    const at=point.matrixTransform(ctm.inverse());
    return {svg,x:at.x,y:at.y-12};
  }
  function paintComments() {
    if(paintedReview?.geometry===geometry && paintedReview?.comments===decoration.reviewComments)return;
    paintedReview={geometry,comments:decoration.reviewComments};
    for(const badge of canvas.querySelectorAll('.score-review-marker,.score-review-span'))badge.remove();
    if(!geometry||!options.review)return;
    const groups=new Map<SVGSVGElement,Map<string,{x:number;y:number;comments:Map<string,string>}>>();
    for(const c of decoration.reviewComments??[])for(const m of c.markers) {
      for(const span of geometry.reviewSpans(m)){
        const line=document.createElementNS('http://www.w3.org/2000/svg','line');
        line.classList.add('score-review-span');line.setAttribute('aria-hidden','true');
        line.setAttribute('x1',String(span.x1));line.setAttribute('x2',String(span.x2));line.setAttribute('y1',String(span.y));line.setAttribute('y2',String(span.y));span.svg.append(line);
      }
      const p=geometry.reviewLocation(m)??foldedReviewLocation(m.position);if(!p)continue;
      const page=groups.get(p.svg)??new Map();groups.set(p.svg,page);
      const key=Math.round(p.x)+','+Math.round(p.y),group=page.get(key)??{x:p.x,y:p.y,comments:new Map()};page.set(key,group);group.comments.set(c.id,c.text);
    }
    for(const [svg,page] of groups)for(const {x,y,comments} of page.values()) {
      const ns='http://www.w3.org/2000/svg', g=document.createElementNS(ns,'g'), dot=document.createElementNS(ns,'circle'), label=document.createElementNS(ns,'text');
      g.classList.add('score-review-marker');g.setAttribute('tabindex','0');g.setAttribute('role','button');g.setAttribute('aria-label',[...comments.values()].join(' / '));g.setAttribute('transform','translate('+x+' '+y+')');
      dot.setAttribute('r','8');label.setAttribute('text-anchor','middle');label.setAttribute('dy','.33em');label.textContent=comments.size>1?String(comments.size):'•';g.append(dot,label);
      const open=()=>options.review?.open([...comments.keys()][0]!);
      g.addEventListener('click',e=>{e.stopPropagation();open();});
      g.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();open();}});
      svg.append(g);
    }
  }
  function paint() {
    paintComments();
    restorePaint();
    const theme = getComputedStyle(element), root = getComputedStyle(document.documentElement);
    const accent = theme.getPropertyValue('--color-accent').trim() || root.getPropertyValue('--color-accent').trim();
    refreshAccessibleNames();
    if (onSelect) for (const binding of bindings) binding.element.setAttribute('aria-pressed', String(selected.has(binding.note.id)));
    const selectedAnnotations = new Set([...(decoration.annotationId ? [decoration.annotationId] : []), ...(decoration.projectSymbolIds ?? []), ...(decoration.annotationIds ?? [])]);
    const direction = source?.index.directions.find(value => value.id === decoration.annotationId);
    if (direction) for (const annotation of source!.index.annotations) if (direction.childIds.includes(annotation.id) || 'endpoints' in annotation && annotation.endpoints.some(endpoint => direction.childIds.includes(endpoint.id))) selectedAnnotations.add(annotation.id);
    for (const glyph of annotationBindings.glyphs) glyph.element.setAttribute('aria-pressed', String(glyph.ids.some(id => selectedAnnotations.has(id))));
    for (const glyph of declarationBindings.glyphs) {
      const active = glyph.ids.some(id => id === decoration.declarationId || decoration.projectSymbolIds?.includes(id));
      glyph.element.setAttribute('aria-pressed', String(active));
      if (accent && active) paintElement(glyph.element, accent);
    }
    for (const target of focusTargets) if (target.tuplet) {
      target.element.setAttribute('aria-pressed',String(target.tuplet.id===decoration.tupletId));
      if (accent && target.tuplet.id===decoration.tupletId) paintElement(target.element,accent);
    }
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
        if (shape.matches('.score-harmony-frame .finger-text')) continue;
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
  function restLabel(range:NonNullable<FocusTarget['rest']>) {
    const label='Expand measures {first}–{last} ({count} measures)';
    const values={first:range.first,last:range.last,count:String(range.count)};
    const name=window.LiveSmithI18n?.t(label,values)??formatUiMessage(uiMessage(label,values));
    return scorePartLabel(source!.index.parts,range.partId)+' · '+t('Staff')+' '+range.staff+' · '+name;
  }
  function describe(note: ScoreNote) {
    const pitch = notePitchLabel(source!.index, note);
    const part = source!.index.parts.find(part => part.id === note.partId)!;
    const position = scorePositionLabel(source!.canonical, noteViewPosition(source!.index, note));
    return `${scorePartLabel(source!.index.parts, part.id)} · ${position} · ${t('Staff')} ${note.staff} · ${t('Voice')} ${note.voice} · ${pitch} · ${t('Length')} ${note.duration}${note.cue ? ' · '+t('Cue note') : ''}`;
  }
  function setRoving(id?: string) {
    if (!onSelect && !options.clef && !options.entry) return;
    const annotationPrefix = id?.startsWith('annotation:') ? id.slice(0, id.lastIndexOf(':') + 1) : undefined;
    focusId = focusTargets.some(target => target.key === id) ? id : focusTargets.find(target => annotationPrefix && target.key.startsWith(annotationPrefix))?.key ?? focusTargets[0]?.key;
    element.tabIndex = focusTargets.length ? -1 : 0;
    for (const target of focusTargets) target.element.setAttribute('tabindex', target.key === focusId ? '0' : '-1');
  }
  function installBindings(library: typeof import('opensheetmusicdisplay')) {
    restorePaint(); paintOwners.clear(); cancelInteraction();
    const result = bindScoreHeads(renderer!, source!, canvas, library.Pitch, options.preserveGaps); bindings = result.bindings; unresolved = result.unresolved;
    const order = new Map(source!.index.notes.map((note, index) => [note.id, index])); bindings.sort((left, right) => order.get(left.note.id)! - order.get(right.note.id)! || new Fraction(left.fragmentOffset).compare(right.fragmentOffset));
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
      if (onSelect) head.setAttribute('role', 'button');
      addPaint(head, [note.id]);
      const members = byVex.get(graphical.vfnote[0])!;
      const beam = (graphical.vfnote[0] as BeamNote).beam;
      // OSMD draws a cross-staff beam and all its stems in the lowest staff's measure group.
      const beamPage = beam?.isCrossStaff ? head.ownerSVGElement : undefined;
      const glyphId = 'vf-' + graphical.getSVGId();
      const stem = beamPage ? beamPage.getElementById(glyphId + '-stem') :
        graphical.getStemSVG() ?? graphical.getSVGGElement()?.querySelector(':scope > .vf-stem');
      for (const part of [stem, graphical.getFlagSVG(), ...graphical.getLedgerLineSVGs()]) addPaint(part, members);
      if (beam && beam.getNotes().every(member => completeVex.has(member))) {
        const beamMembers = beam.getNotes().flatMap(member => byVex.get(member)!);
        if (beamPage) {
          for (let i = 0; ; i++) {
            const segment = beamPage.getElementById(glyphId + '-beam' + i);
            if (!segment) break;
            addPaint(segment, beamMembers, true);
          }
        } else for (const segment of graphical.getBeamSVGs()) addPaint(segment, beamMembers, true);
      }
    }
    for (const glyph of glyphs) {
      if (glyph.kind==='tuplet') continue;
      const ids = glyph.heads.map(head => byHead.get(head.note)?.get(head.index));
      if (ids.every((id): id is string => id !== undefined)) addPaint(glyph.element, ids, glyph.kind === 'tie');
    }
    focusByElement.clear();
    annotationBindings = onSelect ? bindScoreAnnotations(renderer!, source!, bindings, drawnExpressions, canvas, library, glyphs) : { glyphs: [], unrendered: [], unresolved: [] };
    declarationBindings = onSelect ? bindScoreDeclarations(source!, drawnDeclarations) : { glyphs: [], unrendered: [] };
    focusTargets = onSelect ? bindings.map(binding => ({ key: `note:${JSON.stringify([binding.note.id, binding.fragmentOffset])}`, element: binding.element, note: binding })) : [];
    if (onSelect || options.entry || options.review) for (const range of source!.restRanges) {
      for (const measure of renderer!.GraphicSheet.MeasureList[range.start]??[]) {
        if (!measure?.isMultiRestMeasure()) continue;
        const glyph=measure.getSVGGElement()?.querySelector<SVGElement>('.vf-multirest');
        if (!glyph) continue;
        const staff=measure.ParentStaff,part=staff.ParentInstrument.IdString;
        const number=(column:number)=>source!.measureNumbers.get(JSON.stringify([part,column]))!;
        glyph.setAttribute('role','button'); glyph.dataset.restRange=JSON.stringify([range.start,range.end]);
        addGlyphHitArea(glyph as SVGGraphicsElement,[]);
        focusTargets.push({key:JSON.stringify(['rest',part,staff.Id,range.start]),element:glyph,rest:{start:range.start,partId:part,staff:staff.Id,first:number(range.start),last:number(range.end),count:range.end-range.start+1}});
      }
    }
    const segments = new Map<string, number>();
    for (const glyph of annotationBindings.glyphs) {
      glyph.element.dataset.annotationIds = JSON.stringify(glyph.ids);
      if (glyph.ids.length === 1) glyph.element.dataset.annotationId = glyph.ids[0]!;
      glyph.element.setAttribute('role', 'button');
      const key = JSON.stringify(glyph.ids), segment = segments.get(key) ?? 0; segments.set(key, segment + 1);
      focusTargets.push({ key: `annotation:${key}:${segment}`, element: glyph.element, annotation: glyph });
    }
    const headBounds = declarationBindings.glyphs.length || options.clef || glyphs.some(glyph => glyph.kind === 'tuplet')
      ? bindings.map(binding => binding.element.getBoundingClientRect()) : [];
    for (const [ordinal, glyph] of declarationBindings.glyphs.entries()) {
      glyph.element.dataset.declarationIds = JSON.stringify(glyph.ids); glyph.element.setAttribute('role', 'button');
      addGlyphHitArea(glyph.element as SVGGraphicsElement, headBounds);
      focusTargets.push({ key: `declaration:${JSON.stringify(glyph.ids)}:${ordinal}`, element: glyph.element, declaration: glyph });
    }
    const groupsByNote=new Map<string,ScoreEngravingSource['tuplets']>();
    for (const group of source!.tuplets) for (const id of group.noteIds) {
      const matches=groupsByNote.get(id)??[]; matches.push(group); groupsByNote.set(id,matches);
    }
    const groupGlyphs=new Map<string,number>();
    for (const glyph of glyphs) {
      if (glyph.kind!=='tuplet' || !(glyph.element instanceof SVGElement)) continue;
      if (!glyph.element.querySelector('path,text,line,rect,polyline,polygon')) continue;
      const rendered=glyph.heads.map(head=>byVex.get(head.note));
      if (!rendered.length || rendered.some(ids=>!ids?.length)) continue;
      const notes=new Set(rendered.flatMap(ids=>ids!)), first=notes.values().next().value!;
      const candidates=(groupsByNote.get(first)??[]).filter(group=>[...notes].every(id=>group.noteIds.includes(id)));
      const exact=candidates.filter(group=>group.noteIds.length===notes.size);
      const group=exact.length===1 ? exact[0] : candidates.length===1 ? candidates[0] : undefined;
      if (!group) continue;
      const ordinal=groupGlyphs.get(group.id)??0; groupGlyphs.set(group.id,ordinal+1);
      addGlyphHitArea(glyph.element as SVGGraphicsElement,headBounds);
      glyph.element.dataset.tupletId=group.id; glyph.element.setAttribute('role','button');
      focusTargets.push({key:`tuplet:${group.id}:${ordinal}`,element:glyph.element,tuplet:{id:group.id,label:`${group.actual}:${group.normal}`}});
    }
    geometry = options.transform || options.entry || options.clef || options.review ? createScoreInteractionGeometry(renderer!, source!, bindings, library) : undefined;
    if (options.clef) for (const clef of geometry!.initialClefBindings()) {
      const { element: glyph, partId, staff, measureIndex } = clef;
      if (declarationBindings.glyphs.some(value => value.element.contains(glyph))) continue;
      addGlyphHitArea(glyph as SVGGraphicsElement, headBounds);
      glyph.dataset.clefPartId = partId; glyph.dataset.clefStaff = String(staff);
      glyph.setAttribute('role', 'button');
      focusTargets.push({ key: `clef:${JSON.stringify([partId, staff, measureIndex])}`, element: glyph, clef: { partId, staff } });
    }
    for (const target of focusTargets) focusByElement.set(target.element, target);
    if (focusByElement.size) {
      // VexFlow gives shared note groups, stems and flags broad hit boxes that can cover another voice.
      for (const shape of canvas.querySelectorAll('[pointer-events="bounding-box"]')) {
        if (!focusByElement.has(shape)) shape.setAttribute('pointer-events', 'none');
      }
      const noteHits = focusTargets.filter(target => target.note).map(target => ({
        target,
        hit: createNoteHeadHitArea(target.element as SVGGraphicsElement),
      }));
      for (const { target, hit } of noteHits) {
        target.element.setAttribute('pointer-events', 'visiblePainted');
        if (hit) {
          // The painted head takes precedence over its own transparent hit area.
          target.element.before(hit);
          focusByElement.set(hit, target);
        }
      }
    }
    for (const svg of canvas.querySelectorAll('svg:not([role],[aria-hidden])')) svg.setAttribute('role', 'group');
    labelLanguage = undefined;
    setRoving(focusId ?? focusTargets.find(target => target.note && selected.has(target.note.note.id))?.key); paint(); options.onFallback?.(unresolved);
  }
  function matching(target: EventTarget | null, point?: Pick<MouseEvent, 'clientX' | 'clientY'>): FocusTarget | undefined {
    if (!(target instanceof Element) || !canvas.contains(target)) return;
    for (let part: Element | null = target; part && part !== canvas; part = part.parentElement) {
      const found = focusByElement.get(part);
      if (!found) continue;
      // A transparent note hit area may overlap a neighboring painted head.
      if (point && found.note && part !== found.element) {
        for (const hit of document.elementsFromPoint(point.clientX, point.clientY)) {
          const painted = matching(hit);
          if (painted?.note && painted.element.contains(hit)) return painted;
        }
      }
      return found;
    }
    return undefined;
  }
  function select(target: FocusTarget, event: MouseEvent | KeyboardEvent) {
    setRoving(target.key);
    if (target.rest && hasCurrentGeometry()) void setRestExpansion(true).catch(()=>{});
    else if (target.clef) {
      if (hasCurrentGeometry()) options.clef?.(target.clef);
    } else if (target.tuplet) onSelect?.({tupletId:target.tuplet.id});
    else if (target.declaration) onSelect?.({ declarationIds: target.declaration.ids, ...(target.declaration.staff ? { staff: target.declaration.staff } : {}) });
    else if (target.annotation) onSelect?.({ annotationIds: target.annotation.ids });
    else if (target.note) {
      if (event instanceof MouseEvent && document.activeElement !== target.element) target.element.focus({ preventScroll: true });
      onSelect?.({ noteId: target.note.note.id, additive: event.metaKey || event.ctrlKey, range: event.shiftKey });
    }
  }
  const click = (event: MouseEvent) => {
    if (suppressClick) { suppressClick = false; return; }
    const target = matching(event.target, event);
    const grid=options.review?.grid?.();
    if(grid && !target?.rest && hasCurrentGeometry()) {
      if(target?.note){options.review?.pick?.({kind:'note',noteId:target.note.note.id});return;}
      const position=geometry?.reviewPoint(event.clientX,event.clientY,grid);
      if(position){options.review?.pick?.({kind:'point',position});return;}
    }
    if (target?.rest || target?.clef || target?.declaration) { select(target, event); return; }
    if (options.entry?.active()) {
      if (event.button !== 0 || !(event.target instanceof Element) || !canvas.contains(event.target) || !hasCurrentGeometry()) return;
      const controls = options.entry.current();
      if (controls?.symbol?.noteOwned && target?.note) { clearEntry(); select(target, event); return; }
      // Clicks can discard the subpixel part of the release, enough to change
      // the nearest pitch on a reduced staff. Match it to the same screen pixel.
      const pointer = entryPointer && Math.floor(entryPointer.x) === event.clientX && Math.floor(entryPointer.y) === event.clientY
        ? entryPointer : { x: event.clientX, y: event.clientY };
      const hit = controls && geometry?.entryTargetAt(pointer.x, pointer.y, controls);
      if (hit) { clearEntry(); options.entry.commit(hit.target); }
      return;
    }
    if (target) select(target, event);
  };
  const keydown = (event: KeyboardEvent) => {
    const target = matching(event.target); if (!target || event.defaultPrevented || isImeKeyboardEvent(event)) return;
    if (selectsFocusedScoreItem(event.key, options.keyboardCommand?.(event))) {
      if (!target.rest && !target.clef && !target.declaration && options.entry?.active() && !(target.note && options.entry.current()?.symbol?.noteOwned)) return;
      event.preventDefault(); event.stopPropagation(); select(target, event);
    }
    else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); const index = focusTargets.indexOf(target);
      const edges = target.note ? focusTargets.filter(value => value.note) : focusTargets;
      const next = event.key === 'Home' ? edges[0] : event.key === 'End' ? edges.at(-1)
        : focusTargets[Math.max(0, Math.min(focusTargets.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)))];
      if (next) { setRoving(next.key); next.element.focus({ preventScroll: true }); }
    }
  };
  const focusin = (event: FocusEvent) => { const target = matching(event.target); if (target) setRoving(target.key); };
  const hasCurrentGeometry = () => layoutReady && loadedXml === current?.xml && element.getAttribute('aria-busy') !== 'true';
  const pointerdown = (event: PointerEvent) => {
    suppressClick = false;
    const binding = matching(event.target, event)?.note;
    if (!binding || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || drag || !options.transform || !geometry || !hasCurrentGeometry() || options.entry?.active()) return;
    const ticket = options.transform.begin(binding.note.id, event.altKey ? 'copy' : 'move', binding.fragmentOffset); if (!ticket) return;
    const rect = binding.element.getBoundingClientRect();
    drag = { binding, ticket, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, grabX: event.clientX - rect.x - rect.width / 2, grabY: event.clientY - rect.y - rect.height / 2, element: binding.element, active: false, layout: layoutGeneration, lastX: event.clientX, lastY: event.clientY, selectedBefore: selected };
    if (event.target !== binding.element) {
      event.preventDefault();
      binding.element.focus({ preventScroll: true });
    }
    binding.element.setPointerCapture?.(event.pointerId);
  };
  function previewDrag() {
    if (!drag || !geometry || drag.layout !== layoutGeneration) return;
    const current = drag;
    if (!current.active && Math.hypot(current.lastX - current.startX, current.lastY - current.startY) < 4) return;
    if (!current.active) { selected = new Set(current.ticket.noteIds); paint(); }
    current.active = true; suppressClick = true;
    const drop = geometry.transformTargetAt(current.ticket, current.binding, current.lastX - current.grabX, current.lastY - current.grabY, Math.abs(current.lastY - current.startY) >= 4);
    const preview = drop ? options.transform?.preview(current.ticket, drop) : undefined;
    current.drop = preview ? drop : undefined;
    dragStatus.hidden = false;
    if (!preview) { geometry.clear(); dragStatus.textContent = t('Choose a score position, or use Move… for exact destination lanes.'); return; }
    geometry.paintTransformPreview(preview);
    const target = preview.target, part = source!.index.parts.find(value => value.id === target.partId)!;
    const anchor = preview.notes.find(note => note.sourceNoteId === current.ticket.anchorNoteId);
    const shownPitch = anchor?.pitch && ('measureIndex' in target ? displayedScorePitch(source!.index, target, anchor.pitch) : anchor.pitch);
    dragStatus.textContent = `${t(current.ticket.mode === 'copy' ? 'Copy to…' : 'Move…')} · ${scorePartLabel(source!.index.parts, part.id)} · ${'measureIndex' in target ? scorePositionLabel(source!.canonical, target) : `${t('Quarter beat')} ${new Fraction(target.sharedAt).add(1).toFraction()}`} · ${t('Staff')} ${target.staff} · ${t('Voice')} ${target.voice} · ${preview.preserve ? t('Keep sounding pitch') : shownPitch ? writtenPitchLabel(shownPitch) : ''}`;
  }
  const pointermove = (event: PointerEvent) => {
    if (options.entry?.active()) {
      if (event.target instanceof Element && canvas.contains(event.target) && !matching(event.target)?.clef) {
        entryPointer = { x: event.clientX, y: event.clientY };
        refreshEntryPreview();
      } else clearEntry();
      return;
    }
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.lastX = event.clientX; drag.lastY = event.clientY;
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= 4) event.preventDefault();
    if (dragFrame === undefined) dragFrame = window.requestAnimationFrame(() => { dragFrame = undefined; previewDrag(); });
  };
  function finishDrag(notify: boolean) {
    const previous = drag; drag = undefined;
    if (dragFrame !== undefined) { window.cancelAnimationFrame(dragFrame); dragFrame = undefined; }
    if (previous?.active) { selected = previous.selectedBefore; paint(); }
    geometry?.clear(); dragStatus.hidden = true; dragStatus.textContent = '';
    if (previous?.element.hasPointerCapture?.(previous.pointerId)) previous.element.releasePointerCapture(previous.pointerId);
    if (notify && previous) options.transform?.cancel(previous.ticket);
    return previous;
  }
  const pointerup = (event: PointerEvent) => {
    if (options.entry?.active() && event.button === 0) entryPointer = { x: event.clientX, y: event.clientY };
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.lastX = event.clientX; drag.lastY = event.clientY; previewDrag();
    const current = finishDrag(false); if (!current) return;
    if (current.active && current.drop && current.layout === layoutGeneration) options.transform?.commit(current.ticket, current.drop);
    else options.transform?.cancel(current.ticket);
  };
  function cancelDrag() { finishDrag(true); }
  function clearEntry() {
    if (!entryPointer) return;
    entryPointer = undefined;
    geometry?.clear();
  }
  function refreshEntryPreview() {
    if (!entryPointer || !geometry) return;
    const controls = hasCurrentGeometry() ? options.entry?.current() : undefined;
    if (!controls) { geometry.clear(); return; }
    geometry.paintEntryPreview(geometry.entryTargetAt(entryPointer.x, entryPointer.y, controls), controls.symbol);
  }
  function refreshEntry() {
    if (!options.entry) return;
    const active = options.entry.active();
    if (active) element.dataset.scoreEntry = 'true';
    else delete element.dataset.scoreEntry;
    if (active) {
      if (drag) cancelDrag();
      geometry?.paintEntryCursor(hasCurrentGeometry() ? options.entry.current()?.cursor : undefined);
      refreshEntryPreview();
    } else { clearEntry(); geometry?.clearCursor(); }
  }
  function cancelInteraction() { clearEntry(); cancelDrag(); geometry?.clearCursor(); }
  function revealEditingTarget() {
    if (!layoutReady || decoration.revealAnnotation) return;
    const target = geometry?.entryCursor ?? (selected.size === 1 ? bindings.find(binding => selected.has(binding.note.id))?.element : undefined);
    const nearest = { block: 'nearest', inline: 'nearest', container: 'nearest' } as const;
    target?.scrollIntoView?.(nearest);
  }
  const pointercancel = (event: PointerEvent) => { clearEntry(); if (event.pointerId === drag?.pointerId) cancelDrag(); };
  const escapeDrag = (event: KeyboardEvent) => { if (event.key === 'Escape' && drag && !event.isComposing) { event.preventDefault(); event.stopPropagation(); cancelDrag(); } };
  if (onSelect || options.entry || options.clef) { element.addEventListener('click', click); element.addEventListener('keydown', keydown); element.addEventListener('focusin', focusin); }
  if (options.transform || options.entry) {
    element.addEventListener('pointermove', pointermove); element.addEventListener('pointerup', pointerup); element.addEventListener('pointercancel', pointercancel);
  }
  if (options.entry) {
    element.addEventListener('pointerleave', clearEntry); element.addEventListener('scroll', clearEntry);
  }
  if (options.transform) {
    element.dataset.draggableNotes = 'true';
    element.addEventListener('pointerdown', pointerdown); element.addEventListener('lostpointercapture', pointercancel); element.addEventListener('keydown', escapeDrag, true);
  }
  function ownsCanvasFocus() {
    return document.hasFocus() && (document.activeElement===document.body || element.contains(document.activeElement));
  }
  function restoreRenderFocus(previous:FocusTarget, unfolding:boolean) {
    if (previous.rest && unfolding) {
      const {partId,staff,start}=previous.rest;
      const first=focusTargets.find(target=>target.note?.note.partId===partId && target.note.note.staff===staff &&
        source?.measureColumns.get(JSON.stringify([partId,target.note.note.measureIndex]))?.left===start);
      if (first) {
        setRoving(first.key); first.element.focus({preventScroll:true}); first.element.scrollIntoView?.({block:'nearest'});
      } else {
        const group=renderer?.GraphicSheet.MeasureList[start]?.find(bar=>bar?.ParentStaff.ParentInstrument.IdString===partId && bar.ParentStaff.Id===staff)?.getSVGGElement();
        element.focus({preventScroll:true}); group?.scrollIntoView?.({block:'nearest'});
      }
      return;
    }
    setRoving(previous.key);
    (focusTargets.find(target=>target.key===focusId)?.element??element).focus({preventScroll:true});
  }
  function enqueue(unfolding=false): Promise<void> {
    const ticket = generation;
    const job = work.then(async () => {
      if (disposed || ticket !== generation || !current) return;
      const theme = getComputedStyle(element), root = getComputedStyle(document.documentElement);
      const color = (name: string) => theme.getPropertyValue(name).trim() || root.getPropertyValue(name).trim();
      const pageView = !!decoration.pageView;
      const frontMatter = pageView ? decoration.frontMatter : undefined;
      const key = JSON.stringify([pageView, element.clientWidth, color('--color-text'), color('--color-canvas'), color('--color-border-hover'), theme.fontFamily]);
      const reload = current.xml !== loadedXml || paginated !== pageView;
      if (!reload && key === layoutKey) { layoutReady = true; paint(); reveal(); refreshEntry(); return; }
      cancelInteraction(); layoutGeneration++; layoutReady = false;
      const savedFocus = matching(document.activeElement), savedScroll = { top: element.scrollTop, left: element.scrollLeft };
      canvas.style.minHeight = `${canvas.getBoundingClientRect().height}px`; element.setAttribute('aria-busy', 'true');
      try {
        const library = await (engraving ??= importEngraver());
        if (disposed || ticket !== generation) return;
        if (renderer && paginated !== pageView) {
          renderer.clear(); renderer.dispose(); renderer = undefined; loadedXml = undefined; canvas.replaceChildren();
        }
        paginated = pageView;
        canvas.classList.toggle('score-page-view',pageView);
        const settings = { backend: 'svg', autoResize: false, autoBeam: true, disableCursor: true, drawingParameters: 'compacttight',
          ...(options.preserveGaps ? {fillEmptyMeasuresWithWholeRest:0} : {}),
          drawTitle: false, drawSubtitle: false, drawComposer: false, drawLyricist: false, drawPartNames: true,
          drawPartAbbreviations: true, drawMeasureNumbers: true, pageFormat: 'Endless', defaultColorMusic: color('--color-text'),
          colorStemsLikeNoteheads: true, defaultFontFamily: theme.fontFamily, ...(pageView ? pageEngravingOptions : {}) } as const;
        if (!renderer) { renderer = new (selectionEngraver(library, { glyphs, expressions: drawnExpressions, declarations: drawnDeclarations, getSource: () => source, captureGlyphs: !!onSelect }))(canvas, settings); renderer.setLogLevel('error'); } else {
          const { drawingParameters, ...options } = settings;
          renderer.setOptions(options);
        }
        const engine = renderer;
        engine.EngravingRules.PageBackgroundColor = color('--color-canvas'); engine.EngravingRules.StaffLineColor = color('--color-border-hover');
        engine.EngravingRules.RenderMultipleRestMeasures = true; engine.EngravingRules.AutoGenerateMultipleRestMeasuresFromRestMeasures = false;
        engine.EngravingRules.TabRhythmRendered = true; engine.EngravingRules.TabBeamsRendered = true;
        engine.EngravingRules.AutoBeamTabs = true; engine.EngravingRules.TupletNumbersInTabs = true; engine.EngravingRules.TabTimeSignatureRendered = true;
        if (reload) {
          source = prepareScoreEngraving(current.xml, expandedRests, options.preserveGaps, current.measureSpacing);
          // An empty OSMD fallback preserves an authored title even when it
          // matches the reader's own placeholder. Covers supply the part names.
          await engine.load(source.xml, frontMatter?.cover ? '' : undefined);
          if (disposed) { engine.clear(); engine.dispose(); return; }
          if (ticket !== generation) return;
          loadedXml = current.xml;
        } else source!.widthFactors = measureWidthFactors(source!.measureColumns, current.measureSpacing);
        engine.EngravingRules.RenderMeasureNumbers = true;
        const focusToRestore=matching(document.activeElement) ??
          (document.activeElement===document.body && savedFocus && !savedFocus.element.isConnected ? savedFocus : undefined);
        restorePaint(); glyphs.length = 0;
        if (pageView) {
          const pages = renderScorePages(engine, canvas, decoration, source!, library);
          if (frontMatter) prependScorePages(canvas, pages, engine, frontMatter, source!.index.parts, t('Score'));
        } else {
          canvas.style.width = '';
          engine.render();
        }
        layoutKey = key; previousWidth = element.clientWidth; installBindings(library); layoutReady = true;
        element.scrollTop = savedScroll.top; element.scrollLeft = savedScroll.left;
        if (focusToRestore && ticket===generation && ownsCanvasFocus()) {
          restoringFocus = true;
          try { restoreRenderFocus(focusToRestore, unfolding); }
          finally { restoringFocus = false; }
        }
        reveal();
      } catch (error) {
        loadedXml = undefined; layoutKey = ''; geometry = undefined; bindings = []; glyphs.length = 0; drawnExpressions.length = 0; drawnDeclarations.length = 0; focusByElement.clear(); focusTargets = []; annotationBindings = { glyphs: [], unrendered: source?.index.annotations.map(value => value.id) ?? [], unresolved: [] }; declarationBindings = { glyphs: [], unrendered: source?.index.declarations.map(value => value.id) ?? [] }; restorePaint(); paintOwners.clear();
        if (!disposed && ticket === generation) { renderer?.clear(); canvas.replaceChildren(); unresolved = source?.index.notes ?? []; options.onFallback?.(unresolved); element.tabIndex = 0; }
        throw error;
      } finally {
        if (ticket === generation) {
          canvas.style.minHeight = ''; element.setAttribute('aria-busy', 'false');
          refreshEntry(); revealEditingTarget();
        }
      }
    });
    work = job.catch(() => {}); return job;
  }
  function reveal() { if (!decoration.revealAnnotation) return; const glyph = [...annotationBindings.glyphs, ...declarationBindings.glyphs].find(value => value.ids.some(id => id === decoration.revealAnnotation || decoration.projectSymbolIds?.includes(id))); glyph?.element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }
  const observer = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(() => {
    if (!element.clientWidth || disposed || resizeFrame !== undefined) return;
    if (element.clientWidth === previousWidth) { revealEditingTarget(); return; }
    cancelInteraction(); layoutGeneration++; layoutReady = false;
    resizeFrame = window.requestAnimationFrame(() => { resizeFrame = undefined; void enqueue().catch(() => {}); });
  }) : undefined;
  function setRestExpansion(expanded:boolean) {
    if (expanded===expandedRests) return work;
    expandedRests=expanded;
    cancelInteraction(); generation++; layoutGeneration++; layoutReady=false; loadedXml=undefined;
    options.restDisplayChanged?.();
    return enqueue(expanded);
  }
  function unfoldPosition(position:Pick<ScorePosition,'partId'|'measureIndex'>) {
    const column=source?.measureColumns.get(JSON.stringify([position.partId,position.measureIndex]))?.left;
    if (column!==undefined && source!.restRanges.some(range=>column>=range.start && column<=range.end)) {
      if (!expandedRests) return setRestExpansion(true);
      if (!layoutReady) return work;
    }
  }
  function revealPosition(position:ScorePosition):void {
    const pending=unfoldPosition(position);
    if (pending) {void pending.then(()=>{if (!disposed && layoutReady) revealPosition(position);}).catch(()=>{}); return;}
    if (!layoutReady || loadedXml !== current?.xml || !renderer) return;
    const owner = source!.timeline.measureMap.get(JSON.stringify([position.partId, position.measureIndex])); if (!owner) return;
    const shared = source!.timeline.start(owner).add(position.offset), groupIndex = source!.timeline.groupIndex(owner);
    const bounds = source!.measureColumns.get(JSON.stringify([position.partId, position.measureIndex]))!;
    let column = owner.span.equals(0) ? bounds.left : source!.intervals.findIndex((value, i) => i >= bounds.left && i <= bounds.right && value.groupIndex === groupIndex && shared.compare(value.start) >= 0 && shared.compare(value.end) < 0);
    if (column < 0) column = bounds.right;
    const measure = renderer.GraphicSheet.MeasureList[column]?.find(value => value?.ParentStaff.ParentInstrument.IdString === position.partId && value.ParentStaff.Id === position.staff);
    const group = measure?.getSVGGElement();
    if (group && canvas.contains(group)) group.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
  function focusEngravedNote(id?: string, sharedAt?: string) {
    if(id && !onSelect && options.review){const head=bindings.find(b=>b.note.id===id)?.element;if(head){head.setAttribute('tabindex','-1');head.focus({preventScroll:true});return;}}
    const candidates = focusTargets.filter(target => target.note?.note.id === id);
    const at = sharedAt === undefined ? undefined : new Fraction(sharedAt);
    const preferred = at ? candidates.filter(target => new Fraction(target.note!.sharedAt).compare(at) <= 0).at(-1) : undefined;
    const key = (preferred ?? candidates[0])?.key;
    if (id && !key) { element.focus({ preventScroll: true }); return; }
    setRoving(key); (focusTargets.find(target => target.key === focusId)?.element ?? element).focus({ preventScroll: true });
  }
  function cancelFocusRequest() {
    focusRequest?.dispose();
    focusRequest = undefined;
  }
  observer?.observe(element);
  return {
    element,
    update(document, ids, nextDecoration = {}) {
      if (disposed) return Promise.resolve();
      const viewChanged=nextDecoration.viewId!==decoration.viewId;
      if (viewChanged) {expandedRests=false;loadedXml=undefined;}
      const coverChanged = nextDecoration.pageView && nextDecoration.frontMatter?.cover !== decoration.frontMatter?.cover;
      if (coverChanged) loadedXml = undefined;
      const pagesChanged = coverChanged || nextDecoration.pageView && (
        nextDecoration.frontMatter?.blankPages !== decoration.frontMatter?.blankPages ||
        !sameJsonData(nextDecoration.pageOverrides, decoration.pageOverrides));
      const spacingChanged = !sameJsonData(current?.measureSpacing, document.measureSpacing);
      if (spacingChanged || pagesChanged) layoutKey = '';
      if (viewChanged || pagesChanged || spacingChanged || current?.xml !== document.xml || current.revision !== document.revision || !!decoration.pageView !== !!nextDecoration.pageView) { cancelFocusRequest(); cancelInteraction(); generation++; layoutGeneration++; layoutReady = false; }
      if (current?.sourceFingerings !== document.sourceFingerings || current?.rangeStatusOverrides !== document.rangeStatusOverrides || decoration.showRangeWarnings !== nextDecoration.showRangeWarnings) labelLanguage = undefined;
      current = document; selected = new Set(drag?.active ? drag.ticket.noteIds : ids); decoration = nextDecoration; return enqueue();
    },
    revealPosition, unfoldPosition, setRestExpansion, refreshAccessibleNames,
    revealPage(pageNumber) {
      const page = canvas.querySelectorAll(':scope > div > svg')[pageNumber - 1];
      page?.scrollIntoView?.({ block: 'start', inline: 'nearest' });
      return !!page;
    },
    displayedParts(xml){return loadedXml===xml && source?source.index.parts:[];},
    restDisplay:()=>({available:!!source?.restRanges.length,expanded:expandedRests}),
    refreshEntry,
    cancelInteraction,
    focusAnnotation(id) {
      const target = focusTargets.find(item => item.annotation?.ids.includes(id));
      if (!target) return false;
      setRoving(target.key);
      target.element.focus({ preventScroll: true });
      target.element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      return true;
    },
    focusNote(id, sharedAt) {
      cancelFocusRequest();
      const owner=id && source?.index.notes.find(note=>note.id===id);
      const pending=owner && unfoldPosition(owner);
      if (pending) {
        const ticket = generation, focus = watchScoreFocus(() => restoringFocus);
        focusRequest = focus;
        void pending.then(() => {
          if (focusRequest === focus && generation === ticket && !disposed && focus.isHeld()) focusEngravedNote(id, sharedAt);
        }).catch(() => {}).finally(() => { if (focusRequest === focus) cancelFocusRequest(); });
      } else {
        focusEngravedNote(id, sharedAt);
      }
    },
    unresolvedNotes: () => unresolved,
    annotationBindings: () => annotationBindings,
    declarationBindings: () => declarationBindings,
    dispose() {
      disposed = true; generation++; observer?.disconnect();
      cancelFocusRequest();
      if (resizeFrame !== undefined) window.cancelAnimationFrame(resizeFrame);
      cancelInteraction(); geometry = undefined;
      restorePaint(); renderer?.dispose(); renderer?.clear(); renderer = undefined;
      element.removeEventListener('click', click); element.removeEventListener('keydown', keydown); element.removeEventListener('focusin', focusin);
      element.removeEventListener('pointermove', pointermove); element.removeEventListener('keydown', escapeDrag, true); element.removeEventListener('pointerdown', pointerdown); element.removeEventListener('pointerup', pointerup); element.removeEventListener('pointercancel', pointercancel); element.removeEventListener('lostpointercapture', pointercancel);
      element.removeEventListener('pointerleave', clearEntry); element.removeEventListener('scroll', clearEntry);
      paintOwners.clear(); focusByElement.clear(); annotationBindings = { glyphs: [], unrendered: [], unresolved: [] }; declarationBindings = { glyphs: [], unrendered: [] }; focusTargets = []; drawnExpressions.length = 0; drawnDeclarations.length = 0; glyphs.length = 0; bindings = []; unresolved = []; drag = undefined; current = undefined; source = undefined; canvas.replaceChildren(); canvas.style.minHeight = '';
    },
  };
}

type HitBounds = { left:number; top:number; right:number; bottom:number };

function createNoteHeadHitArea(head: SVGGraphicsElement) {
  const bounds = head.getBBox?.();
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
  const hit = createHitArea([{ left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + bounds.height }]);
  hit.classList.add('score-note-hit-area');
  const transform = head.getAttribute('transform');
  if (transform !== null) hit.setAttribute('transform', transform);
  return hit;
}

/** Use the actual engraved bounds. Keep note heads reachable even when a manual placement overlaps the bracket. */
function addGlyphHitArea(glyph: SVGGraphicsElement, heads: readonly DOMRect[]) {
  const bounds = glyph.getBBox?.(), screen = glyph.getScreenCTM?.();
  if (!bounds || !screen || bounds.width <= 0 || bounds.height <= 0) return;
  const inverse = screen.inverse(), client = glyph.getBoundingClientRect();
  let areas: HitBounds[] = [{ left:bounds.x-2, top:bounds.y-2, right:bounds.x+bounds.width+2, bottom:bounds.y+bounds.height+2 }];
  for (const note of heads) {
    if (note.width<=0 || note.height<=0 || note.right<client.left-4 || note.left>client.right+4 ||
        note.bottom<client.top-4 || note.top>client.bottom+4) continue;
    const corners = [note.left,note.right].flatMap(x=>[note.top,note.bottom].map(y=>({
      x:inverse.a*x+inverse.c*y+inverse.e, y:inverse.b*x+inverse.d*y+inverse.f,
    })));
    const head = {
      left:Math.min(...corners.map(point=>point.x)), right:Math.max(...corners.map(point=>point.x)),
      top:Math.min(...corners.map(point=>point.y)), bottom:Math.max(...corners.map(point=>point.y)),
    };
    areas=areas.flatMap(area=>{
      const left=Math.max(area.left,head.left), top=Math.max(area.top,head.top);
      const right=Math.min(area.right,head.right), bottom=Math.min(area.bottom,head.bottom);
      if (left>=right || top>=bottom) return [area];
      return [
        {...area,bottom:top}, {...area,top:bottom},
        {left:area.left,top,right:left,bottom}, {left:right,top,right:area.right,bottom},
      ].filter(piece=>piece.left<piece.right && piece.top<piece.bottom);
    });
  }
  if (areas.length) glyph.insertBefore(createHitArea(areas),glyph.firstChild);
}

function createHitArea(areas: readonly HitBounds[]) {
  const hit=document.createElementNS('http://www.w3.org/2000/svg','path');
  hit.setAttribute('d',areas.map(({left,top,right,bottom})=>`M ${left} ${top} H ${right} V ${bottom} H ${left} Z`).join(' '));
  hit.setAttribute('fill','none'); hit.setAttribute('pointer-events','fill'); hit.setAttribute('aria-hidden','true');
  return hit;
}
