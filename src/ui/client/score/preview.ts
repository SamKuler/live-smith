import { watchScoreFocus } from './focus-ownership.js';
import { createReviewCommentPanel,reviewPosition } from './review-comments.js';
import type { ReviewCommentView } from '../../../score/types.js';
import { measureExcerptView, type MeasureExcerpt } from '../../../score/measure-excerpt.js';
import { excerptFileTitle } from '../notation/excerpt-form.js';
import { UiMessageError } from '../../../i18n/ui-message.js';
import type { ScoreArtifactDiffLocation } from '../../../app/score/artifact-diff.js';
import type { ScoreDocumentView } from '../../../score/types.js';
import { createScoreCanvas } from './canvas.js';
import { createMusicXmlScoreFile } from '../notation/export.js';
import { createScoreExportMenu, notationExportFormats, originalChoices, isOriginalChoice, originalChoiceId, originalChoiceLabel, type OriginalChoice } from '../notation/export-menu.js';
import { saveScoreFile } from '../notation/save-file.js';
import { scoreFileName, type ScoreFile } from '../../../score/export-contracts.js';
import { compressMusicXml } from '../../../score/mxl-export.js';

export interface ScorePreviewNavigation { signal:AbortSignal;current():boolean;ownsFocus():boolean;finish():void }

export interface ScorePreviewHeading { title: string; context?: string; pageNumber?: number }

type ReviewDocumentReader = (comment: ReviewCommentView, signal: AbortSignal) => Promise<ScoreDocumentView | undefined>;
interface PreviewVisit {
  label(): string | ScorePreviewHeading;
  onReturn(): void;
  openingNavigation: ScorePreviewNavigation;
  readReview?: ReviewDocumentReader;
  message?: string;
}
export interface SavedScoreDownloads {
  full?(signal:AbortSignal):Promise<ScoreFile>;
  excerpt?(range:MeasureExcerpt,signal:AbortSignal):Promise<ScoreFile>;
}

/** Saved versions use the editor's engraving surface with portable document exports. */
export function createSavedScorePreview(document: ScoreDocumentView, title: string, readOriginal?: (signal: AbortSignal, fileId?: string) => Promise<ScoreFile>, files?: import('../../../storage/score-drafts.js').ScoreOriginalFile[], downloads?: SavedScoreDownloads,readSource?:(id:string,signal:AbortSignal)=>Promise<ScoreDocumentView>) {
  const t = (source: string) => window.LiveSmithI18n?.t(source) ?? source;
  const element = window.document.createElement('section'); element.className = 'artifact-score-preview';
  const heading = window.document.createElement('div'); heading.className = 'artifact-score-preview-heading';
  const titleBlock = window.document.createElement('div'); titleBlock.className = 'artifact-score-preview-title';
  const label = window.document.createElement('h3'); label.className = 'artifact-preview-heading';
  const context = window.document.createElement('p'); context.className = 'field-hint'; context.hidden = true;
  titleBlock.append(label, context);
  const status = window.document.createElement('p'); status.className = 'field-hint'; status.hidden = true; status.setAttribute('role', 'alert');
  const canvas=createScoreCanvas(undefined,{review:{open:openComments}});
  const list=window.document.createElement('button');
  list.type='button';list.className='secondary';
  list.textContent=t('Review comments…');
  list.addEventListener('click',()=>openComments());
  let activeNavigation:AbortController|undefined;
  let reviewDocument:ScoreDocumentView|undefined;
  const comments=createReviewCommentPanel({
    comments:()=>(reviewDocument??current).reviewCommentViews??[],parts:()=>canvas.displayedParts((reviewDocument??current).xml),scope:()=>String(generation),writable:()=>false,
    reveal:c=>{void showMarker(c);},cancelReveal:cancelNavigation,
    close:()=>{cancelNavigation();if(reviewDocument)restoreCurrent();comments.close();canvas.element.focus();}
  });
  function cancelNavigation() {
    const previous=activeNavigation;
    activeNavigation=undefined;
    previous?.abort();
  }
  function openComments(id?:string) {
    cancelNavigation();
    comments.open(id);
  }
  function beginNavigation():ScorePreviewNavigation {
    cancelNavigation();
    menu.close();
    const controller=new window.AbortController(),focus=watchScoreFocus();
    activeNavigation=controller;
    controller.signal.addEventListener('abort', focus.dispose, { once: true });
    const finish = () => {
      if (controller.signal.aborted) return;
      controller.signal.removeEventListener('abort', focus.dispose);
      focus.dispose();
    };
    return {signal:controller.signal,current:()=>!disposed && activeNavigation===controller,ownsFocus:focus.isHeld,finish};
  }
  async function navigate(action:(navigation:ScorePreviewNavigation)=>Promise<void>) {
    const nav=beginNavigation();
    try {await action(nav);}
    catch(reason){if(nav.current())error(reason);}
    finally{nav.finish();}
  }
  async function revealMarker(c:ReviewCommentView,nav:ScorePreviewNavigation) {
    const marker=c.markers[0];
    if(!marker||!nav.current())return;
    const p=reviewPosition(marker);
    await canvas.unfoldPosition?.(p);
    if(!nav.current())return;
    canvas.revealPosition?.(p);
    if(marker.noteId&&nav.ownsFocus())canvas.focusNote?.(marker.noteId);
  }
  function showMarker(c:ReviewCommentView) {
    return navigate(async nav=>{
      if(c.markers.length || c.detached===c.segments)return revealMarker(c,nav);
      const destination: PreviewVisit = visit ?? {
        label: () => t('Review comments'), onReturn: () => { restoreCurrent(); list.focus(); }, openingNavigation: nav,
        async readReview(comment, signal) {
          if (current.reviewCommentViews?.find(item => item.id === comment.id)?.markers.length) return current;
          const sourceId = comment.sourceIds[0];
          if (sourceId && readSource) return readSource(sourceId, signal);
        },
      };
      const doc = await destination.readReview?.(c, nav.signal);
      if (!doc || !nav.current()) return;
      const comment = doc.reviewCommentViews?.find(item => item.id === c.id);
      if (comment) await showReviewDocument(doc, comment, destination, nav);
    });
  }
  let current = document, name = title, disposed = false, generation = 0, exporting: AbortController | undefined;
  const back = window.document.createElement('button'); back.type = 'button'; back.className = 'secondary action-tooltip score-preview-return'; back.hidden = true;
  const locationStatus = window.document.createElement('p'); locationStatus.className = 'field-hint'; locationStatus.setAttribute('role', 'status'); locationStatus.hidden = true;
  let visit: PreviewVisit | undefined;
  let savedScroll: { top: number; left: number } | undefined;
  back.addEventListener('click', () => visit?.onReturn());
  type Choice = typeof notationExportFormats[number] | OriginalChoice;
  const menu = createScoreExportMenu<Choice>([...notationExportFormats, ...originalChoices(files, !!readOriginal)], format => { void exportFile(format); }, format => originalChoiceLabel(files, format),undefined,()=>{
    if (disposed||visit||exporting) return;
    const captured=current;
    return {xml:captured.xml,writtenIds:[],onOpen:cancelNavigation,current:()=>!disposed&&!visit&&captured.xml===current.xml&&captured.revision===current.revision,
      save:(format,range)=>{void exportFile(format,range);}};
  }); menu.element.hidden = false;
  heading.append(titleBlock, list, menu.element, back); element.append(heading, locationStatus, status,comments.element, canvas.element);
  function error(reason: unknown) { status.hidden = false; status.textContent = reason instanceof UiMessageError ? window.LiveSmithI18n?.format?.(reason.displayMessage)??reason.message : reason instanceof Error ? reason.message : t('The score could not be updated. Try again.'); }
  async function exportFile(format: Choice, range?:MeasureExcerpt) {
    if (disposed || visit || exporting) return;
    const controller = new window.AbortController(); exporting = controller; menu.update(true); status.hidden = true;
    try {
      let file: ScoreFile;
      const read = range ? downloads?.excerpt && ((signal:AbortSignal)=>downloads.excerpt!(range,signal)) : downloads?.full;
      if (isOriginalChoice(format)) file = await readOriginal!(controller.signal, originalChoiceId(format));
      else if ((format === 'musicxml' || format === 'mxl') && read) {
        file = await read(controller.signal);
        if (format === 'mxl' || range) file = { name: scoreFileName(range ? excerptFileTitle(name,range) : name, format), format,
          bytes: format === 'mxl' ? compressMusicXml(file.bytes) : file.bytes };
      } else {
        const view = range ? measureExcerptView(current.xml, range, { id: 'full-score', name, ...(current.measureSpacing && { measureSpacing: current.measureSpacing }) }) : current;
        file = await createMusicXmlScoreFile(view, format, range ? excerptFileTitle(name, range) : name, controller.signal);
      }
      if (!disposed && !controller.signal.aborted) await saveScoreFile(file);
    } catch (reason) { if (!disposed && !controller.signal.aborted) error(reason); }
    finally { if (exporting === controller) exporting = undefined; if (!disposed) menu.update(Boolean(exporting)); }
  }
  function refreshLabels(text = visit?.label()) {
    titleBlock.hidden = Boolean(reviewDocument);
    list.textContent = t('Review comments…');
    comments.refresh();
    label.textContent = typeof text === 'string' ? text : text?.title ?? t('Score preview');
    const contextText = typeof text === 'string' ? '' : text?.context ?? '';
    context.textContent = contextText;
    context.hidden = !contextText;
    back.hidden = !visit;
    list.hidden = Boolean(visit) || !current.reviewCommentViews?.length;
    if (visit) {
      back.textContent = t('Return to score preview'); back.dataset.tooltip = back.textContent;
    }
    locationStatus.hidden = !visit?.message;
    locationStatus.textContent = visit?.message ? t(visit.message) : '';
    menu.update(Boolean(exporting)); menu.element.hidden = Boolean(visit);
  }
  function paintCurrent() {
    const ticket = ++generation;
    void canvas.update(current, [],current.reviewCommentViews?{reviewComments:current.reviewCommentViews}:{}).then(() => {
      if (disposed || ticket !== generation) return;
      canvas.element.style.visibility = '';comments.refresh();
      if (savedScroll) {
        canvas.element.scrollTop = savedScroll.top; canvas.element.scrollLeft = savedScroll.left; savedScroll = undefined;
      }
    }).catch(reason => { if (!disposed && ticket === generation) error(reason); });
  }
  function restoreCurrent(navigation?:ScorePreviewNavigation) {
    if(navigation && !navigation.current() && visit?.openingNavigation!==navigation)return false;
    cancelNavigation();
    if (!visit || disposed) return false;
    reviewDocument=undefined;comments.close();visit = undefined; status.hidden = true; canvas.element.style.visibility = 'hidden';
    refreshLabels(); paintCurrent(); return true;
  }
  function update(value: ScoreDocumentView, title: string) {
    const changed = current.xml !== value.xml || current.revision !== value.revision;
    if (changed) { cancelNavigation();menu.close();reviewDocument=undefined;comments.close();exporting?.abort(); status.hidden = true; visit = undefined; savedScroll = undefined; }
    current = value; name = title; refreshLabels();
    if (visit) canvas.refreshAccessibleNames(); else paintCurrent();
  }
  async function showReviewDocument(doc:ScoreDocumentView,c:ReviewCommentView,destination:PreviewVisit,nav:ScorePreviewNavigation){
    if(!nav.current())return;
    savedScroll??={top:canvas.element.scrollTop,left:canvas.element.scrollLeft};
    reviewDocument=doc;visit=destination;status.hidden=true;
    exporting?.abort();menu.close();refreshLabels();const ticket=++generation;
    await canvas.update(doc,[],doc.reviewCommentViews?{reviewComments:doc.reviewCommentViews}:{});
    if(!nav.current()||ticket!==generation)return;
    canvas.element.style.visibility='';comments.open(c.id,nav.ownsFocus());await revealMarker(c,nav);
  }
  async function showComparisonLocation(location: ScoreArtifactDiffLocation, label: () => string | ScorePreviewHeading, onReturn: () => void, nav?:ScorePreviewNavigation, readReview?:ReviewDocumentReader):Promise<void> {
    if(!nav)return navigate(active=>showComparisonLocation(location,label,onReturn,active,readReview));
    if (!nav.current()) return;
    if ('comment' in location) return showReviewDocument(location.document, location.comment,
      { label, onReturn, openingNavigation: nav, ...(readReview ? { readReview } : {}) }, nav);
    comments.close();reviewDocument=undefined;
    savedScroll ??= { top: canvas.element.scrollTop, left: canvas.element.scrollLeft };
    visit = { label, onReturn, openingNavigation: nav }; canvas.element.style.visibility = 'hidden';
    exporting?.abort(); menu.close(); status.hidden = true;
    const heading = label();
    const pageNumber = typeof heading === 'string' ? undefined : heading.pageNumber;
    refreshLabels(heading);
    const ticket = ++generation;
    const artifactId = location.side === 'before' ? location.baseArtifactRef : location.artifactRef;
    const note = 'note' in location ? location.note : undefined;
    const target = 'target' in location ? location.target : undefined;
    const position = 'note' in location ? location.note : location.position;
    const layout = target?.kind === 'layout' ? target.layoutId : undefined;
    const scope = target?.kind === 'annotation' ? ['native', target.sourceId] : target?.kind === 'project-tempo' ? ['project'] :
      layout === undefined ? ['native', note?.sourceId] : ['layout', layout];
    try {
      await canvas.update(location.document, note ? [note.noteId] : [], {
        viewId: JSON.stringify([artifactId, ...scope]), pageView: layout !== undefined,
        ...(location.document.frontMatter && { frontMatter: location.document.frontMatter }),
        ...(location.document.pageOverrides && { pageOverrides: location.document.pageOverrides }),
      });
      if (!nav.current() || ticket !== generation) return;
      if (position) await canvas.unfoldPosition!(position);
      if (!nav.current() || ticket !== generation) return;
      if (note && canvas.unresolvedNotes().some(unresolved => unresolved.id === note.noteId))
        visit.message = 'Showing the measure. The notehead could not be identified.';
      else if (target?.kind === 'annotation') visit.message = 'Showing the measure with this marking.';
      else if (target?.kind === 'project-tempo' && !position) visit.message = 'Showing the full score. This project beat has no visible tempo mark.';
      refreshLabels(); canvas.element.style.visibility = '';
      if (position) canvas.revealPosition!(position);
      else if (pageNumber === undefined || !canvas.revealPage(pageNumber)) {
        canvas.element.scrollTop = 0; canvas.element.scrollLeft = 0;
        if (pageNumber !== undefined) {
          visit.message = 'Showing the full score. This page is unavailable in this layout.';
          refreshLabels();
        }
      }
    } catch (reason) { if (nav.current() && ticket === generation) error(reason); }
  }
  update(document, title);
  return { element, update, beginNavigation, showComparisonLocation, restoreCurrent, refresh() { if (!disposed) update(current, name); },
    suspend() { exporting?.abort(); menu.close(); comments.close();restoreCurrent(); },
    dispose() { cancelNavigation();disposed = true; ++generation; exporting?.abort(); menu.dispose(); canvas.dispose(); element.remove(); } };
}
