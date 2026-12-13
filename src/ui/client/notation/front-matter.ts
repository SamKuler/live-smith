import { scoreSourceTitle } from '../../../score/index.js';
import type { ScorePageGeometry } from '../../../score/layouts.js';
import type { MusicSheet, OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import type { ScoreFrontMatter } from '../../../score/types.js';
import { scorePageScale, setScorePageViewport } from './layout-rendering.js';

const ns = 'http://www.w3.org/2000/svg';
const serif = '"Times New Roman", "Songti SC", SimSun, serif';
const sans = 'Arial, SimHei, "PingFang SC", "Microsoft YaHei", sans-serif';

/** Keep authored line breaks. A long word can break only between graphemes. */
function wrap(value: string, context: CanvasRenderingContext2D, width: number) {
  const measure = (text: string) => context.measureText(text).width;
  return value.split(/\r\n?|\n/).flatMap(paragraph => {
    if (measure(paragraph) <= width) return [paragraph];
    const words = new Intl.Segmenter(undefined, { granularity: 'word' });
    const tokens = [...words.segment(paragraph)].flatMap(({ segment }) => measure(segment) <= width
      ? [segment] : Array.from(new Intl.Segmenter().segment(segment), item => item.segment));
    function flow(limit: number) {
      const lines: string[] = [];
      let line = '';
      for (const token of tokens) {
        if (line && token.trim() && measure(line + token) > limit) {
          lines.push(line.trimEnd());
          line = '';
        }
        line += line ? token : token.trimStart();
      }
      if (line) lines.push(line.trimEnd());
      return lines;
    }
    // Balance the title by finding the shortest line width that retains its line count.
    let rows = flow(width), low = 0, high = width;
    while (high - low > width / 100) {
      const mid = (low + high) / 2, shorter = flow(mid);
      if (shorter.length > rows.length) low = mid;
      else { high = mid; rows = shorter; }
    }
    return rows;
  });
}

function drawCover(svg: SVGSVGElement, page: ScorePageGeometry, sheet: MusicSheet, title: string, ink: string) {
  const { margins } = page;
  const [, , sheetWidth, sheetHeight] = svg.getAttribute('viewBox')!.split(/\s+/).map(Number);
  const unit = sheetWidth! / page.width;
  const width = sheetWidth! - (margins.left + margins.right) * unit;
  const height = sheetHeight! - (margins.top + margins.bottom) * unit;
  const x = margins.left * unit + width / 2, top = margins.top * unit;
  const context = document.createElement('canvas').getContext('2d')!;
  // The shorter printable edge is 180 mm on a standard A4 page.
  const size = Math.min(width, height) / 180;
  function block(value: string | undefined, mm: number, family = serif, style = 'normal') {
    const fontSize = size * mm;
    context.font = `${style} ${fontSize}px ${family}`;
    const rows = value ? wrap(value, context, width * .9) : [];
    return { rows, fontSize, family, style, height: rows.length * fontSize * 1.3 };
  }
  const composers = block(sheet.ComposerString, 7);
  const heading = block(title, 15, sans);
  const subtitle = block(sheet.SubtitleString, 6, serif, 'italic');
  const lyricists = block(sheet.LyricistString, 5.5);
  const copyright = block(sheet.CopyrightString, 3.6);
  const titleGap = composers.height ? 15 : 0, subtitleGap = subtitle.height ? 4 : 0;
  const staffGap = 17, staffHeight = 5, lyricGap = lyricists.height ? 14 : 0;
  const content = composers.height + heading.height + subtitle.height + lyricists.height
    + size * (titleGap + subtitleGap + staffGap + staffHeight + lyricGap);
  const fit = Math.min(1, height / (content + copyright.height + size * 16));
  let y = top + (height - (content + copyright.height) * fit) * .36;

  function print(group: ReturnType<typeof block>, opacity = 1) {
    for (const row of group.rows) {
      const text = document.createElementNS(ns, 'text');
      const font = group.fontSize * fit;
      text.setAttribute('x', String(x)); text.setAttribute('y', String(y + font));
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('font-family', group.family); text.setAttribute('font-style', group.style);
      text.style.fontSize = font + 'px';
      text.setAttribute('fill', ink); text.setAttribute('fill-opacity', String(opacity));
      text.style.whiteSpace = 'pre';
      text.textContent = row;
      svg.append(text);
      y += font * 1.3;
    }
  }
  const step = fit * size;
  print(composers);
  y += titleGap * step;
  print(heading);
  y += subtitleGap * step;
  print(subtitle, .83);
  y += staffGap * step;
  const staff = document.createElementNS(ns, 'path');
  staff.setAttribute('stroke', ink); staff.setAttribute('stroke-opacity', '.55');
  staff.setAttribute('stroke-width', String(step * .23));
  staff.setAttribute('d', Array.from({ length: 5 }, (_, line) => `M${x - 16 * step} ${y + line * staffHeight * step / 4}h${32 * step}`).join(''));
  svg.append(staff);
  y += (staffHeight + lyricGap) * step;
  print(lyricists, .85);
  y = top + height - (copyright.height + size * 4) * fit;
  print(copyright, .72);
}

/** OSMD retains its music-page indexes for note bindings and pointer coordinates. */
export function prependScorePages(host: HTMLElement, paper: readonly ScorePageGeometry[], engine: OpenSheetMusicDisplay,
  matter: ScoreFrontMatter, parts: readonly { name: string }[], fallbackTitle: string) {
  const first = host.querySelector('svg');
  if (!first) return;
  const pages = document.createDocumentFragment(), scale = scorePageScale(host);
  function leaf() {
    const wrapper = document.createElement('div'), svg = document.createElementNS(ns, 'svg');
    setScorePageViewport(svg, paper[pages.childElementCount]!, scale);
    svg.style.backgroundColor = first!.style.backgroundColor;
    wrapper.append(svg); pages.append(wrapper);
    return svg;
  }
  if (matter.cover) {
    // The engraver has applied authored overrides to OSMD's print labels.
    // These also include imported credits with styling or language attributes.
    const sheet = engine.Sheet, cover = leaf(), title = scoreSourceTitle(sheet.TitleString, parts) || fallbackTitle;
    cover.setAttribute('role', 'img');
    cover.setAttribute('aria-label', [title, sheet.SubtitleString, sheet.ComposerString, sheet.LyricistString, sheet.CopyrightString].filter(Boolean).join(' · '));
    drawCover(cover, paper[0]!, sheet, title, engine.EngravingRules.DefaultColorMusic);
  }
  for (let i = 0; i < (matter.blankPages ?? 0); i++) leaf().setAttribute('aria-hidden', 'true');
  host.prepend(pages);
}
