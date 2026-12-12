import type { Element } from '@xmldom/xmldom';
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { DEFAULT_SCORE_PAGE, scorePageDimensions, scorePageTenths, validateScorePageGeometry, type ScorePageGeometry } from '../../../score/layouts.js';
import { firstPageMargins, firstPrintPageFields } from '../../../score/layout-xml.js';
import { ScoreError, type ScoreDocumentInfo, type ScoreFrontMatter } from '../../../score/types.js';
import { child, childElements, childText, parseMusicXml } from '../../../score/xml.js';

const defaults = DEFAULT_SCORE_PAGE;

function field(element:Element|undefined, name:string):number|undefined {
  const text=element && childText(element,name);
  if (!text?.trim()) return undefined;
  const value=Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/** MusicXML units are tenths of a staff space; scaling specifies a physical length per number of tenths. */
export function resolveScorePageGeometry(xml:string):ScorePageGeometry {
  const root=parseMusicXml(xml,'project-body').documentElement!, settings=child(root,'defaults');
  const scaling=settings && child(settings,'scaling');
  const millimeters=field(scaling,'millimeters'), tenths=field(scaling,'tenths');
  const mmPerTenth=millimeters && millimeters>0 && tenths && tenths>0 ? millimeters/tenths : defaults.staffSize/40;
  const page=settings && child(settings,'page-layout'), system=settings && child(settings,'system-layout');
  const first=firstPrintPageFields(childElements(root,'part')), globalMargins=firstPageMargins(page);
  const length=(name:string,global:Element|undefined,fallback:number)=>{
    const local=first.get(name), value=local===undefined ? field(global,name) : Number(local);
    return value===undefined ? fallback : value*mmPerTenth;
  };
  const margin=(side:keyof ScorePageGeometry['margins'])=>length(side+'-margin',globalMargins,defaults.margins[side]);
  const fallback=scorePageDimensions(defaults);
  const result={
    width:length('page-width',page,fallback.width), height:length('page-height',page,fallback.height),
    staffSize:mmPerTenth*40, systemDistance:length('system-distance',system,defaults.systemDistance),
    margins:{top:margin('top'),right:margin('right'),bottom:margin('bottom'),left:margin('left')},
  };
  validateScorePageGeometry(result);
  return result;
}

export const pageEngravingOptions = {
  drawingParameters:'default', drawTitle:true, drawSubtitle:true, drawComposer:true, drawLyricist:true,
  drawPartNames:true, drawPartAbbreviations:true, drawMeasureNumbers:true, defaultFontFamily:'helvetica',
  newSystemFromXML:true, newPageFromXML:true,
} as const;

/** Four OSMD spaces span a normal staff, each ten engraving pixels at zoom 1. */
export function configureScorePage(engine:OpenSheetMusicDisplay,host:HTMLElement,page:ScorePageGeometry, info: ScoreDocumentInfo & { title: string }, frontMatter?: ScoreFrontMatter) {
  const paperPixels=Math.max(1,Math.round(page.width*(96/25.4)));
  if (!Number.isFinite(paperPixels)) throw new ScoreError('invalid-edit','Choose a finite paper size.');
  host.style.width=paperPixels+'px';
  const widthPx=host.offsetWidth||paperPixels;
  const heightPx=widthPx/(page.width/page.height), zoom=widthPx/scorePageTenths(page.width,page.staffSize);
  if (!(heightPx>0 && Number.isFinite(heightPx) && zoom>0 && Number.isFinite(zoom))) {
    throw new ScoreError('invalid-edit','Choose a finite page size and staff scale.');
  }
  engine.setCustomPageFormat(page.width,page.height);
  engine.Zoom=zoom;
  const rules=engine.EngravingRules, spaces=(mm:number)=>scorePageTenths(mm,page.staffSize)/10;
  rules.PageLeftMargin=spaces(page.margins.left);
  rules.PageRightMargin=spaces(page.margins.right);
  rules.PageTopMargin=spaces(page.margins.top);
  rules.PageBottomMargin=spaces(page.margins.bottom);
  rules.MinimumDistanceBetweenSystems=spaces(page.systemDistance);
  rules.TabRhythmRendered=true;
  rules.TabBeamsRendered=true;
  rules.AutoBeamTabs=true;
  rules.TupletNumbersInTabs=true;
  rules.TabTimeSignatureRendered=true;
  const credits = !frontMatter?.cover;
  rules.RenderTitle = rules.RenderSubtitle = rules.RenderComposer = rules.RenderLyricist = rules.RenderCopyright = credits;
  const sheet = engine.Sheet;
  const labels = [
    ['TitleString', info.title], ['SubtitleString', info.subtitle], ['ComposerString', info.composers?.join('\n')],
    ['LyricistString', info.lyricists?.join('\n')], ['CopyrightString', info.copyright],
  ] as const;
  // The generic reader resolves one creator per role and may prefer print credits to identification.
  let changed = false;
  for (const [label, value] of labels) if (value && sheet[label] !== value) {
    sheet[label] = value;
    changed = true;
  }
  if (changed) engine.updateGraphic();
}
