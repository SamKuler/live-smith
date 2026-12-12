import type test from 'node:test';
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { build } from 'esbuild';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { createMusicXmlScoreFile } from '../../../../src/ui/client/notation/export.js';
import type { createScoreCanvas } from '../../../../src/ui/client/score/canvas.js';
import { installNotationDom } from '../../tools/support/notation-dom.js';

const bundle = (await build({
  stdin: { contents: "export { OpenSheetMusicDisplay } from 'opensheetmusicdisplay'; export { createScoreCanvas } from './src/ui/client/score/canvas.ts'; export { createMusicXmlScoreFile } from './src/ui/client/notation/export.ts';", resolveDir: process.cwd() },
  bundle: true, platform: 'browser', format: 'iife', globalName: 'ScorePages', write: false,
})).outputFiles[0]!.text;

export function beamRenderer(t: test.TestContext) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
  const { window } = dom;
  installNotationDom(window);
  Object.assign(window, { TextEncoder, TextDecoder });
  let width = 960, zoom = 1;
  Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', { get(this: HTMLElement) { return parseFloat(this.style.width) || width; } });
  for (const dimension of ['width', 'height']) Object.defineProperty(window.SVGSVGElement.prototype, dimension, {
    get(this: SVGSVGElement) { return { baseVal: { value: Number(this.getAttribute(dimension)) } }; },
  });
  window.eval(bundle);
  const api = window.ScorePages as { OpenSheetMusicDisplay: typeof OpenSheetMusicDisplay; createScoreCanvas: typeof createScoreCanvas; createMusicXmlScoreFile: typeof createMusicXmlScoreFile };
  const engine = api.OpenSheetMusicDisplay.prototype, render = engine.render;
  engine.render = function() { if (this.EngravingRules.PageFormat.IsUndefined) this.Zoom = zoom; render.call(this); };
  const hits: unknown[] = [];
  const canvas = api.createScoreCanvas(target => hits.push(JSON.parse(JSON.stringify(target))));
  Object.defineProperty(canvas.element, 'clientWidth', { get: () => width });
  window.document.body.append(canvas.element);
  t.after(() => { canvas.dispose(); dom.window.close(); });
  return { canvas, hits, api, window, resize(scale: number) { zoom = scale; width = Math.round(960 / scale); }, async exported(xml: string) {
    const file = await api.createMusicXmlScoreFile(xml, 'svg', 'Piano');
    return new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml');
  } };
}
