import { authorCrossStaffCues } from '../../score/support/cross-staff-cues.js';
import { assertBeamGeometry, beamFixture, pageCoordinates } from './support/beam-geometry.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM, VirtualConsole } from 'jsdom';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { importClipScore } from '../../../src/score/clip-source.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { exportScoreExcerptView, exportScoreOwnerXml, scoreLayoutView } from '../../../src/score/project.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import { documentInfoScore } from '../../score/support/document-info.js';
import { layoutXml } from '../../../src/score/layout-xml.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import type { ScoreLayout, StoredScoreLayout } from '../../../src/score/types.js';
import { resolveScorePageGeometry } from '../../../src/ui/client/notation/layout-rendering.js';
import type { createSavedScorePreview } from '../../../src/ui/client/score/preview.js';
import type { createScoreCanvas } from '../../../src/ui/client/score/canvas.js';
import type { createMusicXmlScoreFile } from '../../../src/ui/client/notation/export.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

const bundle=(await build({stdin:{contents:"export { createSavedScorePreview } from './src/ui/client/score/preview.ts'; export { createScoreCanvas } from './src/ui/client/score/canvas.ts'; export { createMusicXmlScoreFile } from './src/ui/client/notation/export.ts';",resolveDir:process.cwd()},bundle:true,platform:'browser',format:'iife',globalName:'ScorePages',write:false})).outputFiles[0]!.text;

const violin={
  id:'violin',name:'Violin',partIds:['V'],
  page:{paper:'letter',orientation:'landscape',margins:{top:14,right:18,bottom:11,left:20},staffSize:6,systemDistance:9},
  breaks:[{partId:'V',measureIndex:2,kind:'system'},{partId:'V',measureIndex:4,kind:'page'}],
} satisfies ScoreLayout;

test('SVG reserves diagram space for occupied strings and barres independently of the text divider', async t => {
  const { window, api } = harness(t);
  Object.defineProperty(window.SVGSVGElement.prototype, 'viewBox', { get(this: SVGSVGElement) {
    const [x, y, width, height] = this.getAttribute('viewBox')!.split(' ').map(Number);
    return { baseVal: { x, y, width, height } };
  } });
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    const width = (this.textContent ?? '').length * 8;
    const x = Number(this.getAttribute('x')) - (this.getAttribute('text-anchor') === 'end' ? width : 0);
    return { x, y: Number(this.getAttribute('y')), width, height: width ? 12 : 0 };
  } });
  const base = createScoreDocument({title:'Guitar',parts:[{id:'G',name:'Guitar',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}});
  const group = '<root><root-step>D</root-step></root><kind>major</kind><root><root-step>F</root-step></root><kind>minor</kind>';
  const openString = '<frame-note><string>1</string><fret>0</fret></frame-note>';
  const exportSvg = async (source: string) => {
    const file = await api.createMusicXmlScoreFile(source, 'svg', 'Guitar');
    return new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml');
  };
  const render = async (marker?: string, notes = openString, strings = 4, labelSide = 'left') => {
    const frame = marker === undefined ? '' : `<frame unplayed="${marker}"><frame-strings>${strings}</frame-strings><frame-frets>4</frame-frets><first-fret text="Another position" location="${labelSide}">2</first-fret>${notes}</frame>`;
    const source = base.xml.replace('<note', `<harmony>${group}${frame}</harmony><note`);
    const svg = await exportSvg(source);
    const symbol = svg.querySelector('.osmd-chord-symbol')!;
    const [start, , end] = symbol.querySelector('.vf-line path')!.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number);
    const diagram = symbol.querySelector('.score-harmony-frame');
    const scale = Number(diagram?.getAttribute('transform')?.match(/scale\(([^)]+)\)/)?.[1]);
    const origin = (side: string) => Number(diagram?.querySelector('.top-' + side)?.getAttribute('cx'));
    const open = diagram?.querySelector('.open-string');
    const finger = diagram?.querySelector('.finger-circle');
    const label = diagram?.querySelector('.fret-position');
    const barre = diagram?.querySelector('.barre');
    const indicators = [...symbol.querySelectorAll('.string-text')];
    const centers = indicators.map(mark => Number(mark.getAttribute('x')));
    if (open) centers.push(Number(open.getAttribute('cx')));
    const page = symbol.closest('svg')!, paper = svg.documentElement;
    const pointsPerUnit = parseFloat(paper.getAttribute('width')!) * 72 / 25.4 / Number(page.getAttribute('viewBox')!.split(' ')[2]);
    const dotDiameterPt = 2 * Number(finger?.getAttribute('r')) * scale * pointsPerUnit;
    return { diagram, dotDiameterPt, divider: end! - start!, diagramWidth: scale * (origin('right') - origin('left')),
      marks: indicators.map(label => label.textContent),
      indicatorSpan: scale * (Math.max(...centers) - Math.min(...centers)),
      dotRadii: [open, finger].map(dot => parseFloat(dot?.getAttribute('r') ?? '') * scale),
      barreGap: barre && Number(label?.getAttribute('x')) - Number(barre.getAttribute('x')) - Number(barre.getAttribute('width')) };
  };
  const text = await render(), short = await render('m'), long = await render('do not play');
  assert.ok(Math.abs(text.divider - short.divider) < .02);
  assert.ok(Math.abs(text.divider - long.divider) < .02);
  assert.ok(long.diagramWidth > short.diagramWidth && short.diagramWidth > text.divider);
  assert.deepEqual(long.marks, Array(3).fill('do not play'));

  for (const strings of [2, 4, 6, 8, 12]) {
    const note = '<frame-note><string>1</string><fret>2</fret><fingering>1</fingering></frame-note>';
    for (const marker of ['x', '休止']) {
      const { dotDiameterPt } = await render(marker, note, strings);
      assert.ok(dotDiameterPt >= 7.5 && dotDiameterPt <= 8.5, `${strings}-string A4 finger dot: ${dotDiameterPt} pt`);
    }
  }
  const wideFrame = '<frame><frame-strings>12</frame-strings><frame-frets>4</frame-frets><first-fret text="III">3</first-fret>'
    + '<frame-note><string>1</string><fret>3</fret><fingering>1</fingering></frame-note><frame-note><string>12</string><fret>0</fret></frame-note></frame>';
  const wideChord = '<harmony><root><root-step>E</root-step></root><kind>minor</kind>' + wideFrame + '</harmony>';
  const beats = [1, 1, 2].map(duration => wideChord + `<note><pitch><step>E</step><octave>4</octave></pitch><duration>${duration}</duration><voice>1</voice><type>${duration === 2 ? 'half' : 'quarter'}</type></note>`).join('');
  const dense = await exportSvg(base.xml.replace('Guitar</part-name>', '12-string acoustic guitar</part-name>')
    .replace(/<divisions>\d+<\/divisions>/, '<divisions>1</divisions>')
    .replace(/<note\b[^>]*>[\s\S]*?<\/note>/, beats)
    .replace('</part>', `<measure number="2"><print new-system="yes"/>${beats}</measure></part>`));
  const frames = [...dense.querySelectorAll('.score-harmony-frame')];
  assert.equal(frames.length, 6);
  const bounds = frames.map(frame => {
    const [x, y, scale] = frame.getAttribute('transform')!.match(/-?[\d.]+/g)!.map(Number);
    const dot = frame.querySelector('.finger-circle')!;
    const right = x! + scale! * (Number(dot.getAttribute('cx')) + Number(dot.getAttribute('r')));
    const pageWidth = Number(frame.closest('svg')!.getAttribute('viewBox')!.split(' ')[2]);
    assert.ok(right < pageWidth, `Fingering at ${right} crosses the page edge at ${pageWidth}`);
    const textX = Number(frame.parentElement!.querySelector(':scope > text')!.getAttribute('x'));
    return { y: y!, textX, left: x! + scale! * Number(frame.querySelector('.top-left')!.getAttribute('cx')) };
  });
  assert.ok(bounds[2]!.left < bounds[2]!.textX - 10);
  assert.ok(bounds.slice(3).every(({ y }) => Math.abs(y - bounds[3]!.y) < .1));

  const fretted = [2, 3, 5, 6].map(string => `<frame-note><string>${string}</string><fret>2</fret><fingering>2</fingering></frame-note>`).join('');
  const isolated = await render('omit string', openString + fretted, 6);
  const control = await render('', openString + fretted, 6);
  assert.deepEqual(isolated.marks, ['omit string']);
  assert.ok(isolated.dotRadii.every((radius, i) => radius > 0 && Math.abs(radius - control.dotRadii[i]!) < .02));
  assert.ok(Math.abs(isolated.diagramWidth - control.diagramWidth) < .02);

  const endpoints = [[2, 'start'], [1, 'stop']].map(([string, type]) =>
    `<frame-note><string>${string}</string><fret>2</fret><barre type="${type}"/></frame-note>`).join('');
  const barred = await render('do not play', endpoints, 4, 'right');
  assert.ok(barred.barreGap && barred.barreGap > 0);
  assert.ok(Math.abs(barred.divider - text.divider) < .02);

  const outerNotes = [3, 4].map(string => `<frame-note><string>${string}</string><fret>2</fret></frame-note>`).join('');
  const adjacent = await render('do not play', openString + outerNotes);
  const annotated = await render('do not play', openString.replace('</frame-note>', '<fingering>open thumb</fingering></frame-note>') + outerNotes);
  assert.deepEqual(annotated.marks, ['open thumb', 'do not play']);
  assert.ok(annotated.indicatorSpan > adjacent.indicatorSpan);
  assert.ok(Math.abs(annotated.dotRadii[0]! - adjacent.dotRadii[0]!) < .02);

  // Scale the synthetic glyph metrics with the font when SVGuitar changes coordinate systems.
  Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => ({
    font: '12px Arial', textAlign: 'left',
    measureText(this: {font: string; textAlign: string}, value: string) {
      const size = parseFloat(this.font) || 12, width = [...value].length * size / 2;
      const left = this.textAlign === 'center' ? width / 2 : this.textAlign === 'right' ? width : 0;
      return { width, actualBoundingBoxLeft: left, actualBoundingBoxRight: width - left,
        actualBoundingBoxAscent: .7 * size, actualBoundingBoxDescent: .1 * size,
        fontBoundingBoxAscent: .8 * size, fontBoundingBoxDescent: .2 * size };
    },
  }) });
  const labelled = (string: number, value: string) =>
    `<frame-note><string>${string}</string><fret>2</fret><fingering>${value}</fingering></frame-note>`;
  const longFingers = labelled(1, 'thumb') + labelled(2, 'ring finger');
  const { diagram } = await render('x', longFingers, 4, 'right');
  const measure = window.document.createElement('canvas').getContext('2d')!;
  const boxes = [...diagram!.querySelectorAll('text.finger-text')].map(text => {
    const shape = text.previousElementSibling!;
    const x = Number(text.getAttribute('x')), y = Number(text.getAttribute('y'));
    measure.font = text.getAttribute('font-size') + ' ' + text.getAttribute('font-family');
    measure.textAlign = 'center';
    const ink = measure.measureText(text.textContent!);
    const radius = Number(shape.getAttribute('r'));
    const left = radius ? Number(shape.getAttribute('cx')) - radius : Number(shape.getAttribute('x'));
    const top = radius ? Number(shape.getAttribute('cy')) - radius : Number(shape.getAttribute('y'));
    const right = left + (radius ? 2 * radius : Number(shape.getAttribute('width')));
    const bottom = top + (radius ? 2 * radius : Number(shape.getAttribute('height')));
    assert.ok(left < x - ink.actualBoundingBoxLeft && right > x + ink.actualBoundingBoxRight);
    assert.ok(top < y - ink.actualBoundingBoxAscent && bottom > y + ink.actualBoundingBoxDescent);
    return { left, right };
  }).sort((a, b) => a.left - b.left);
  assert.equal(boxes.length, 2);
  assert.ok(boxes[0]!.right < boxes[1]!.left);
  assert.ok(boxes[1]!.right < Number(diagram!.querySelector('.fret-position')!.getAttribute('x')));
});

function score() {
  const score=createScoreDocument({title:'Festival suite',parts:[{id:'V',name:'Violin',presetId: 'treble-staff'},{id:'C',name:'Cello',presetId: 'bass-staff'}],measures:7,meter:{beats:4,beatType:4}});
  return importScoreDocument(score.xml.replace('<part-list>','<identification><creator type="composer">A. Composer</creator></identification><part-list>')
    .replaceAll('<rest measure="yes"/>','<pitch><step>C</step><octave>4</octave></pitch>'));
}
function harness(t:test.TestContext) {
  const errors:Error[]=[], console=new VirtualConsole();
  console.on('jsdomError',error=>errors.push(error));
  const dom=new JSDOM('<!doctype html><html><body></body></html>',{runScripts:'outside-only',virtualConsole:console});
  const {window}=dom;
  installNotationDom(window);
  Object.assign(window,{TextEncoder,TextDecoder});
  Object.defineProperty(window.HTMLElement.prototype,'offsetWidth',{get(this:HTMLElement){return parseFloat(this.style.width)||800;}});
  for(const dimension of ['width','height']) Object.defineProperty(window.SVGSVGElement.prototype,dimension,{
    get(this:SVGSVGElement){return {baseVal:{value:Number(this.getAttribute(dimension))}};},
  });
  window.eval(bundle);
  t.after(()=>{dom.window.close();assert.deepEqual(errors,[]);});
  return {window,api:(window as unknown as {ScorePages:{createSavedScorePreview:typeof createSavedScorePreview;createScoreCanvas:typeof createScoreCanvas;createMusicXmlScoreFile:typeof createMusicXmlScoreFile}}).ScorePages};
}

test('a saved version exports its chosen silent measures without requesting the portable original and closes obsolete selections',async t=>{
  const {window,api}=harness(t),doc=window.document;
  const score=createScoreDocument({title:'Quartet',parts:[{id:'V',name:'Violin',presetId: 'treble-staff'}],measures:4,meter:{beats:4,beatType:4}});
  const view={format:'musicxml' as const,version:1 as const,revision:3,xml:score.xml};
  const saved=Promise.withResolvers<{id:string;name:string;base64:string}>();
  const browser=window as unknown as {webkit:unknown;LiveSmithScoreFiles:{receive(value:unknown):void}};
  browser.webkit={messageHandlers:{scoreFile:{postMessage:saved.resolve}}};
  const preview=api.createSavedScorePreview(view,'Quartet',undefined,undefined,{full:async()=>assert.fail('excerpt requested full owner')}); doc.body.append(preview.element);

  const open=()=>{preview.element.querySelector<HTMLButtonElement>('.score-export > button')!.click();
    [...preview.element.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find(n=>n.textContent==='Export measure range…')!.click();};
  open();
  let form=preview.element.querySelector<HTMLFormElement>('.score-excerpt-form')!;
  form.querySelector<HTMLSelectElement>('[name=excerpt-first]')!.value='1';
  form.querySelector<HTMLSelectElement>('[name=excerpt-last]')!.value='2';
  form.querySelector<HTMLSelectElement>('[name=excerpt-format]')!.value='mxl';
  form.querySelector<HTMLButtonElement>('[type=submit]')!.click();
  const file=await saved.promise, zip=unzipSync(Buffer.from(file.base64,'base64'));
  const xml=new TextDecoder().decode(zip['score.musicxml']);
  const music=inspectScoreDocument({xml});
  assert.deepEqual(music.parts[0]!.measures.map(m=>m.number),['2','3']);
  assert.ok(music.notes.every(n=>n.kind==='rest')); assert.match(file.name,/2–3.*mxl/u);
  browser.LiveSmithScoreFiles.receive({id:file.id,status:'saved'}); await new Promise(resolve=>setTimeout(resolve,0));
  open(); form=preview.element.querySelector<HTMLFormElement>('.score-excerpt-form')!;
  preview.update({...view,revision:4},'Quartet'); assert.equal(form.isConnected,false); preview.dispose();
});

test('a saved Clip preview downloads the requested standalone excerpt and packages its retained playback',async t=>{
  const {window,api}=harness(t);
  const captured={muted:true,probability:0.25,velocityDeviation:-2.75};
  const {document,partId}=await importClipScore([{pitch:60,startTime:3,duration:3,...captured}],{title:'Capture',sourceEndBeat:8});
  const saved=Promise.withResolvers<{id:string;name:string;base64:string}>();
  const browser=window as unknown as {webkit:unknown;LiveSmithScoreFiles:{receive(value:unknown):void}};
  browser.webkit={messageHandlers:{scoreFile:{postMessage:saved.resolve}}};
  const preview=api.createSavedScorePreview(scoreLayoutView(document),'Capture',undefined,undefined,{
    full:async()=>assert.fail('excerpt requested full owner'),
    async excerpt(range) {
      assert.deepEqual(JSON.parse(JSON.stringify(range)),{first:1,last:1,partIds:[partId]});
      const {xml}=exportScoreExcerptView(document,range,{});
      return {name:'Capture.musicxml',format:'musicxml',bytes:Buffer.from(xml)};
    },
  });
  window.document.body.append(preview.element);
  preview.element.querySelector<HTMLButtonElement>('.score-export > button')!.click();
  [...preview.element.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find(n=>n.textContent==='Export measure range…')!.click();
  const form=preview.element.querySelector<HTMLFormElement>('.score-excerpt-form')!;
  form.querySelector<HTMLSelectElement>('[name=excerpt-first]')!.value='1';
  form.querySelector<HTMLSelectElement>('[name=excerpt-last]')!.value='1';
  form.querySelector<HTMLSelectElement>('[name=excerpt-format]')!.value='mxl';
  form.querySelector<HTMLButtonElement>('[type=submit]')!.click();
  const file=await saved.promise;
  const xml=new TextDecoder().decode(unzipSync(Buffer.from(file.base64,'base64'))['score.musicxml']);
  assert.equal(file.name,'Capture · Bars 2–2.mxl');
  const score=importScoreDocument(xml);
  assert.deepEqual(inspectScoreDocument(score).parts[0]!.measures.map(m=>m.number),['2']);
  assert.deepEqual((await projectScoreNotes(score)).notes.map(({muted,probability,velocityDeviation})=>({muted,probability,velocityDeviation})),[captured]);
  browser.LiveSmithScoreFiles.receive({id:file.id,status:'saved'});
  preview.dispose();
});

test('the formatter leaves room for a long lyric up to its own stop on the canvas and exported SVG', async t => {
  const {window, api} = harness(t);
  const xml = '<score-partwise><part-list><score-part id="V"><part-name>Voice</part-name></score-part></part-list><part id="V">'+
    '<measure number="1"><attributes><divisions>1</divisions></attributes>'+['C','D','E','F','G'].map((step,i) =>
      `<note id="n${i}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`).join('')+'</measure></part></score-partwise>';
  const canvas = api.createScoreCanvas(()=>{}), readOnly = api.createScoreCanvas();
  window.document.body.append(canvas.element,readOnly.element);
  t.after(()=>{canvas.dispose();readOnly.dispose();});
  function geometry(root:ParentNode) {
    const points = (node:Element) => (node.getAttribute('d')!.match(/-?[\d.]+/g) ?? []).map(Number);
    const lines = Array.from(root.querySelectorAll('.osmd-extender path'),points);
    const stems = Array.from(root.querySelectorAll('.vf-stem path, path.vf-stem'),points);
    assert.equal(lines.length,2); assert.equal(stems.length,5);
    assert.notEqual(lines[0]![1],lines[1]![1]); assert.equal(lines[0]![2],lines[1]![2]);
    assert.ok(lines.every(l => l[0]! < l[2]!));
    return { lines, stems };
  }
  const offsets: number[] = [];
  let short: ReturnType<typeof geometry> | undefined;
  for (const [word,stop] of [['la',3],['overwhelmed',3],['strengths',4],['la',3]] as const) {
    const editor = await createScoreOwnerEditor(importScoreDocument(xml));
    const tail = stop === 3 ? '_ next' : '_ _';
    await editor.apply([{type:'flow-lyrics',target:{kind:'selection',noteIds:['n0','n1','n2','n3','n4']},
      verses:[{verse:'1',text:'Hel-lo '+word+' '+tail},{verse:'2',text:'晴 天 好 '+tail}]}],0);
    const source = editor.documentView(), before = source.xml;
    await canvas.update(source,[],{pageView:true});
    const rendered = geometry(canvas.element);
    await readOnly.update(source,[],{pageView:true});
    assert.deepEqual(geometry(readOnly.element),rendered);
    if (word === 'la') { if (short) assert.deepEqual(rendered,short); short = rendered; }
    const svg = await api.createMusicXmlScoreFile(source.xml,'svg','Voice');
    assert.deepEqual(geometry(new window.DOMParser().parseFromString(new TextDecoder().decode(svg.bytes),'image/svg+xml')),rendered);
    offsets.push(rendered.lines[0]![2]! - rendered.stems[stop]![0]!);
    assert.equal(source.xml,before);
  }
  assert.ok(offsets.every(offset => Math.abs(offset-offsets[0]!) < .02));
});

test('a long lyric on the last note clears its barline and reaches the next measure across a system break', async t => {
  const {window,api} = harness(t), canvas = api.createScoreCanvas(()=>{});
  window.document.body.append(canvas.element); t.after(()=>canvas.dispose());
  const note = (id:number) => '<note id="n'+id+'"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>';
  const paths = (root:ParentNode) => Array.from(root.querySelectorAll('.osmd-extender path'),p => p.getAttribute('d')!);
  for (const systemBreak of [false,true]) {
    const measure = (number:number, setup:string) => '<measure number="'+number+'">'+setup+
      Array.from({length:4},(_,i)=>note((number-1)*4+i)).join('')+'</measure>';
    const source = importScoreDocument('<score-partwise><part-list><score-part id="V"><part-name>Voice</part-name></score-part></part-list><part id="V">'+
      measure(1,'<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>')+
      measure(2,systemBreak?'<print new-system="yes"/>':'')+'</part></score-partwise>');
    const editor = await createScoreOwnerEditor(source);
    await editor.apply([{type:'flow-lyrics',target:{kind:'selection',noteIds:['n3','n4']},verses:[{verse:'1',text:'overwhelmed _'},{verse:'2',text:'好 _'}]}],0);
    const view = editor.documentView();
    await canvas.update(view,[],{pageView:true});
    const svg = await api.createMusicXmlScoreFile(view.xml,'svg','Voice');
    const screen = paths(canvas.element);
    assert.deepEqual(paths(new window.DOMParser().parseFromString(new TextDecoder().decode(svg.bytes),'image/svg+xml')),screen);
    assert.equal(screen.length,systemBreak?4:2);
    for (const path of screen) {
      const [left,,right] = path.match(/-?[\d.]+/g)!.map(Number);
      assert.ok(right!>left!);
    }
  }
});

test('explicit lyric stops share canvas and SVG endpoints through a complete intermediate system on two staves',async t=>{
  const {window,api}=harness(t);
  const xml=(stop=1)=>{
    const lyric=(verse:string,text:string,type:string)=>`<lyric number="${verse}">${text?'<syllabic>single</syllabic><text>'+text+'</text>':''}<extend type="${type}"/></lyric>`;
    const note=(staff:number,b:number,i:number)=>{
      const first=b===0&&i===0, v1=staff===1?'top':'bass';
      const marks=(first?lyric('1',v1,'start'):b===2&&i===(staff===1?stop:2)?lyric('1','','stop'):'')
        +(staff===1?(first?lyric('2','other','start'):b===2&&i===0?lyric('2','','stop'):''):'');
      return `<note id="n${staff}${b}${i}"><pitch><step>C</step><octave>${staff===1?4:2}</octave></pitch><duration>1</duration><voice>S</voice><type>quarter</type><staff>${staff}</staff>${marks}</note>`;
    };
    return importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Choir</part-name></score-part></part-list><part id="P">'+[0,1,2].map(b=>
      '<measure number="'+(b+1)+'">'+(b?'<print new-system="yes"/>':'<attributes><divisions>1</divisions><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>')+
      [0,1,2,3].map(i=>note(1,b,i)).join('')+'<backup><duration>4</duration></backup>'+[0,1,2,3].map(i=>note(2,b,i)).join('')+'</measure>').join('')+'</part></score-partwise>');
  };
  const geometry=(root:ParentNode)=>Array.from(root.querySelectorAll('.osmd-extender path'),p=>(p.getAttribute('d')!.match(/-?[\d.]+/gu)??[]).map(Number)).sort((a,b)=>a[1]!-b[1]!);
  const svg=async(d:ReturnType<typeof xml>)=>new window.DOMParser().parseFromString(new TextDecoder().decode((await api.createMusicXmlScoreFile(d.xml,'svg','Lyrics')).bytes),'image/svg+xml');
  const source=xml(), canvas=api.createScoreCanvas(()=>{}); window.document.body.append(canvas.element);t.after(()=>canvas.dispose());
  await canvas.update(source,[],{pageView:true}); const screen=geometry(canvas.element), standalone=geometry(await svg(source));
  assert.equal(screen.length,9); assert.deepEqual(screen,standalone);
  for(let i=0;i<9;i+=3) {
    const [a,b,c]=screen.slice(i,i+3);assert.ok(a![1]!<b![1]! && b![1]!<c![1]!);
    assert.ok(screen.slice(i,i+3).every(l=>l[2]!>l[0]! && l[1]===l[3]));
  }
  assert.equal(screen[3]![2],screen[4]![2]);assert.equal(screen[4]![2],screen[5]![2]);
  const later=geometry(await svg(xml(2)));
  assert.deepEqual(later.filter((_,i)=>i!==6),standalone.filter((_,i)=>i!==6));
  assert.ok(later[6]![2]!>standalone[6]![2]!);
});

test('selected part page view and standalone SVG share physical staves, headers and breaks across pages',async t=>{
  const {window,api}=harness(t), source=score(), original=source.xml;
  const projected=layoutXml(original,violin), selected:string[]=[];
  const canvas=api.createScoreCanvas(choice=>{if ('noteId' in choice) selected.push(choice.noteId);});
  window.document.body.append(canvas.element); t.after(()=>canvas.dispose());
  const view={...source,xml:projected}, notes=inspectScoreDocument(view).notes;
  await canvas.update(view,[],{pageView:true});
  const pages=Array.from(canvas.element.querySelectorAll('svg'));
  assert.equal(pages.length,2);
  const pageCounts=(pages:SVGSVGElement[])=>pages.map(page=>page.querySelectorAll('.vf-measure').length);
  assert.deepEqual(pageCounts(pages),[4,3]);
  assert.equal(pages[0]!.querySelectorAll('.osmd-staffline').length,2);
  assert.match(pages[0]!.textContent!,/Festival suite/u);
  assert.match(pages[0]!.textContent!,/A\. Composer/u);
  const [,,width,height]=pages[0]!.getAttribute('viewBox')!.split(' ').map(Number);
  assert.ok(Math.abs(width!-279.4*40/6)<.001);
  assert.ok(Math.abs(height!-215.9*40/6)<.001);
  const origin=(line:Element)=>{
    const coordinates=line.querySelector('.vf-stave path')!.getAttribute('d')!.match(/^M([\d.]+) ([\d.]+)/u)!;
    return {x:Number(coordinates[1]),y:Number(coordinates[2])};
  };
  const systems=pages[0]!.querySelectorAll('.osmd-staffline');
  const first=origin(systems[0]!), second=origin(systems[1]!);
  const mmPerUnit=6/40;
  assert.ok(first.x>second.x,'the initial instrument label occupies its own column');
  assert.ok(Math.abs(second.x*mmPerUnit-20)<.2,'later systems start at the page margin');
  assert.ok((second.y-first.y)*mmPerUnit>=6+9-.1,'the next staff clears the preceding staff and system distance');
  const last=notes.at(-1)!;
  const head=pages[1]!.querySelector(`[data-note-id="${last.id}"]`)!;
  head.dispatchEvent(new window.MouseEvent('click',{bubbles:true}));
  assert.deepEqual(selected,[last.id]);
  await canvas.update(view,[last.id],{pageView:true});
  assert.equal(head.getAttribute('aria-pressed'),'true');
  const file=await api.createMusicXmlScoreFile(original,'svg','Festival',undefined,violin);
  const svg=new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes),'image/svg+xml');
  const exports=Array.from(svg.querySelectorAll<SVGSVGElement>('svg > svg'));
  assert.deepEqual(pageCounts(exports),pageCounts(pages));
  for(const [i,page] of pages.entries()) {
    assert.equal(exports[i]!.getAttribute('viewBox'),page.getAttribute('viewBox'));
    assert.deepEqual([...exports[i]!.querySelectorAll('.vf-stave path')].map(path=>path.getAttribute('d')),
      [...page.querySelectorAll('.vf-stave path')].map(path=>path.getAttribute('d')));
  }
  assert.ok(Math.abs(parseFloat(svg.documentElement.getAttribute('width')!)-279.4)<.001);
  assert.ok(Math.abs(parseFloat(svg.documentElement.getAttribute('height')!)-2*215.9)<.001);
  const wider={...violin,page:{...violin.page!,margins:{...violin.page!.margins,left:31},systemDistance:20}};
  await canvas.update({...view,xml:layoutXml(original,wider)},[],{pageView:true});
  const spaced=canvas.element.querySelector('svg')!.querySelectorAll('.osmd-staffline');
  assert.ok(Math.abs((origin(spaced[1]!).x-second.x)*mmPerUnit-11)<.2);
  assert.ok((origin(spaced[1]!).y-origin(spaced[0]!).y)*mmPerUnit>=6+20-.1);
  await canvas.update(view,[]);
  assert.equal(canvas.element.querySelectorAll('svg').length,1);
  assert.equal(source.xml,original);
});

test('unconfigured custom import keeps physical page dimensions and standalone part XML omits private full-score data',async t=>{
  const {api}=harness(t), source=score();
  const xml=source.xml.replace('<part-list>','<defaults><scaling><millimeters>8</millimeters><tenths>40</tenths></scaling><page-layout><page-width>1110</page-width><page-height>1400</page-height><page-margins type="both"><left-margin>50</left-margin></page-margins></page-layout></defaults><part-list>')
    .replace('<attributes>','<print><page-layout><page-width>1200</page-width></page-layout></print><attributes>');
  const oversize=xml.replace('<page-width>1200</page-width>','<page-width>30000</page-width>');
  assert.equal(resolveScorePageGeometry(oversize).width,6000);
  await assert.rejects(api.createMusicXmlScoreFile(oversize,'pdf','Oversize'),/5080 mm/u);
  const size=resolveScorePageGeometry(xml);
  assert.deepEqual([size.width,size.height,size.margins.left,size.staffSize],[240,280,10,8]);
  const whole=exportScoreOwnerXml({...importScoreDocument(xml),layouts:[{ ...violin, breaks: [
    { target: { kind: 'native', partId: 'V', at: '8' }, kind: 'system' },
    { target: { kind: 'native', partId: 'V', at: '16' }, kind: 'page' },
  ] }]}).replace('</miscellaneous>','<miscellaneous-field name="Live Smith score project v3">original-private-sources</miscellaneous-field></miscellaneous>');
  const subset=await api.createMusicXmlScoreFile(whole,'musicxml','Part',undefined,{id:'solo',name:'Solo',partIds:['V']});
  const part=new TextDecoder().decode(subset.bytes), visible=inspectScoreDocument({xml:part});
  assert.deepEqual(visible.parts.map(value=>value.id),['V']);
  assert.deepEqual(visible.notes.map(n=>[n.id,n.at,n.duration]),inspectScoreDocument({xml}).notes.filter(n=>n.partId==='V').map(n=>[n.id,n.at,n.duration]));
  assert.equal(resolveScorePageGeometry(part).width,240);
  assert.doesNotMatch(part,/original-private-sources|Live Smith score layouts v1/u);
});

test('SVG preview and standalone export render tall custom paper beyond the canvas backend limit',async t=>{
  const {window,api}=harness(t), source=score();
  const xml=source.xml.replace('<part-list>','<defaults><scaling><millimeters>2</millimeters><tenths>40</tenths></scaling><page-layout><page-width>12000</page-width><page-height>40000</page-height></page-layout></defaults><part-list>');
  const canvas=api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(()=>canvas.dispose());
  await canvas.update({...source,xml},[],{pageView:true});
  const page=canvas.element.querySelector('svg')!;
  const dimensions=(svg:Element)=>svg.getAttribute('viewBox')!.split(' ').slice(2).map(value=>Math.round(Number(value)));
  assert.deepEqual(dimensions(page),[12000,40000]);
  assert.equal(page.querySelectorAll('.vf-measure').length,14);
  const file=await api.createMusicXmlScoreFile(xml,'svg','Tall');
  const svg=new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes),'image/svg+xml');
  assert.deepEqual(dimensions(svg.querySelector('svg > svg')!),[12000,40000]);
  assert.deepEqual(['width','height'].map(key=>svg.documentElement.getAttribute(key)),['600mm','2000mm']);
});

test('lower part preview and export inherit the first-page declaration and use defaults for fields omitted by a visible override',async t=>{
  const {window,api}=harness(t), source=score();
  const original=source.xml.replace('<part-list>','<defaults><scaling><millimeters>8</millimeters><tenths>40</tenths></scaling><page-layout><page-width>1110</page-width><page-height>1400</page-height></page-layout></defaults><part-list>')
    .replace('<attributes>','<print><page-layout><page-height>1380</page-height><page-width>1200</page-width><page-margins type="both"><left-margin>70</left-margin><right-margin>65</right-margin></page-margins></page-layout><system-layout><system-distance>45</system-distance></system-layout></print><attributes>');
  const solo={id:'solo',name:'Cello',partIds:['C']}, owner=importScoreDocument(original), saved=owner.xml;
  const canvas=api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(()=>canvas.dispose());
  const projected=layoutXml(saved,solo);
  await canvas.update({...owner,xml:projected},[],{pageView:true});
  const [, ,width,height]=canvas.element.querySelector('svg')!.getAttribute('viewBox')!.split(' ').map(Number);
  assert.ok(Math.abs(width!-1200)<.001 && Math.abs(height!-1380)<.001);
  const portable=exportScoreOwnerXml({...owner,layouts:[solo]},solo.id);
  const standalone=new TextDecoder().decode((await api.createMusicXmlScoreFile(saved,'musicxml','Cello',undefined,solo)).bytes);
  for (const xml of [portable,standalone]) {
    assert.deepEqual(resolveScorePageGeometry(xml),resolveScorePageGeometry(saved));
    assert.deepEqual(inspectScoreDocument({xml}).parts.map(p=>p.id),['C']);
  }
  const lowerPrint='<print><page-layout><page-height>1315</page-height><page-margins type="odd"><right-margin>80</right-margin></page-margins></page-layout></print>';
  const lower=saved.replace(/(<part id="C"><measure[^>]*>)/u,'$1'+lowerPrint);
  const size=resolveScorePageGeometry(layoutXml(lower,solo));
  assert.deepEqual([size.width,size.height,size.margins.left,size.margins.right,size.systemDistance],[222,263,15,16,9]);
  const wholeGeometry=resolveScorePageGeometry(lower.replace('<page-height>1380</page-height>',''));
  assert.deepEqual([wholeGeometry.width,wholeGeometry.height,wholeGeometry.margins.left,wholeGeometry.margins.right],[240,280,14,13]);
  const authored=resolveScorePageGeometry(layoutXml(lower,{...solo,page:violin.page!}));
  assert.ok(Math.abs(authored.width-279.4)<.001 && Math.abs(authored.height-215.9)<.001);
  assert.equal(owner.xml,saved);
});

for (const stage of ['fonts', 'decode', 'conversion'] as const) test(`cancelling a PDF waiting for ${stage} releases its encoder and print host`, { timeout: 10000 }, async t => {
  const { window, api } = harness(t), doc = window.document;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const nextEntered = Promise.withResolvers<void>(), nextRelease = Promise.withResolvers<void>();
  let next = false, decoding: HTMLImageElement | undefined;
  Object.defineProperty(doc, 'fonts', { value: { get ready() {
    if (next) { nextEntered.resolve(); return nextRelease.promise; }
    if (stage === 'fonts') { entered.resolve(); return release.promise; }
    return Promise.resolve();
  } } });
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  Object.defineProperty(window.SVGElement.prototype, 'getCTM', { value: () => ({ a: 1, b: 0, c: 0, d: 1 }) });
  Object.defineProperty(window.SVGSVGElement.prototype, 'viewBox', { get(this: SVGSVGElement) {
    return { baseVal: { width: Number(this.getAttribute('viewBox')!.split(' ')[2]) } };
  } });
  const style = doc.createElement('style'); style.textContent = 'svg text { stroke-width: 0px; font-size: 14px; }'; doc.head.append(style);
  window.HTMLImageElement.prototype.decode = function () {
    if (stage !== 'decode') return Promise.resolve();
    decoding = this; entered.resolve(); return release.promise;
  };
  const getContext = window.HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', { value(this: HTMLCanvasElement) {
    return Object.assign(getContext.call(this, '2d')!, { drawImage() {} });
  } });
  window.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQUDAAAACkAGE0Zn1yAAAAAElFTkSuQmCC';
  const src = Object.getOwnPropertyDescriptor(window.HTMLImageElement.prototype, 'src')!;
  Object.defineProperty(window.HTMLImageElement.prototype, 'src', { ...src, set(this: HTMLImageElement, url: string) {
    src.set!.call(this, url);
    if (url.startsWith('data:image/png;')) {
      this.width = this.height = 1; entered.resolve();
      void release.promise.then(() => this.dispatchEvent(new window.Event('load')));
    }
  } });
  const xml = score().xml, controller = new window.AbortController();
  const oldPdf = api.createMusicXmlScoreFile(xml.replaceAll('Festival suite', '乐谱'), 'pdf', 'Old', controller.signal);
  let newPdf: typeof oldPdf | undefined;
  try {
    await Promise.race([entered.promise, oldPdf.then(() => assert.fail('PDF finished before reaching ' + stage))]);
    const oldHost = doc.body.querySelector('div[aria-hidden=true]')!;
    assert.ok(oldHost.querySelector('svg'));
    await assert.rejects(api.createMusicXmlScoreFile(xml, 'mxl', 'Concurrent'), /already in progress/);
    controller.abort();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(oldHost.isConnected, false);
    await assert.rejects(oldPdf, { name: 'AbortError' });
    if (stage === 'decode') assert.equal(decoding!.hasAttribute('src'), false);
    const replacement = await api.createMusicXmlScoreFile(xml, 'mxl', 'Replacement');
    assert.equal(new TextDecoder().decode(unzipSync(replacement.bytes)['score.musicxml']), xml);
    next = true;
    newPdf = api.createMusicXmlScoreFile(xml, 'pdf', 'Current');
    await Promise.race([nextEntered.promise, newPdf.then(() => assert.fail('Second PDF skipped its font wait'))]);
    const currentHost = doc.body.querySelector('div[aria-hidden=true]')!;
    if (stage === 'decode') release.reject(new Error('Superseded image decode failed'));
    else release.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(currentHost.isConnected && currentHost.querySelector('svg'));
    await assert.rejects(api.createMusicXmlScoreFile(xml, 'mxl', 'Concurrent'), /already in progress/);
    nextRelease.resolve();
    assert.equal(new TextDecoder().decode((await newPdf).bytes.slice(0, 5)), '%PDF-');
    assert.equal(doc.body.childElementCount, 0, 'Both conversions release their print and measurement elements');
  } finally { release.resolve(); nextRelease.resolve(); await Promise.allSettled([oldPdf, newPdf]); }
});

test('the published full score produces two landscape Letter pages in SVG and PDF',async t=>{
  const {window,api}=harness(t), source=score();
  const {publishedScoreView}=await import('../../../src/score/project.js');
  const full: StoredScoreLayout = { page: violin.page!, id: 'full-score', name: 'Conductor', breaks: [
    { target: { kind: 'native', partId: 'V', at: '16' }, kind: 'page' },
  ] };
  const {xml}=publishedScoreView({...source,layouts:[full]});
  const svgFile=await api.createMusicXmlScoreFile(xml,'svg','Festival');
  const svg=new window.DOMParser().parseFromString(new TextDecoder().decode(svgFile.bytes),'image/svg+xml');
  assert.deepEqual(Array.from(svg.querySelectorAll('svg > svg'),p=>p.querySelectorAll('.vf-measure').length),[8,6]);
  assert.ok(Math.abs(parseFloat(svg.documentElement.getAttribute('width')!)-279.4)<.001);
  assert.ok(Math.abs(parseFloat(svg.documentElement.getAttribute('height')!)-431.8)<.001);
  Object.defineProperty(window.SVGElement.prototype,'getBBox',{value(this:SVGElement) {
    return {x:0,y:0,width:(this.textContent??'').length*8,height:12};
  }});
  Object.defineProperty(window.document,'fonts',{value:{ready:Promise.resolve()}});
  const pdf=await api.createMusicXmlScoreFile(xml,'pdf','Festival');
  const content=new TextDecoder('latin1').decode(pdf.bytes);
  const boxes=Array.from(content.matchAll(/\/MediaBox\s*\[\s*0\.?\s+0\.?\s+([\d.]+)\s+([\d.]+)\s*\]/gu));
  assert.equal(boxes.length,2);
  for(const [,width,height] of boxes) {
    assert.ok(Math.abs(Number(width)-792)<.01);
    assert.ok(Math.abs(Number(height)-612)<.01);
  }
});


test('printed word runs match plain text and MusicXML exports keep the source character markup', async t => {
  const {window,api} = harness(t);
  const base = createScoreDocument({title:'Study',parts:[{id:'V',name:'Violin',presetId: 'treble-staff'}],measures:3,meter:{beats:4,beatType:4}});
  function scoreWords(mixed:boolean) {
    const main = '<words id="first" xml:lang="fr" font-style="italic" color="#aa4433">'+(mixed?'<![CDATA[Al]]>':'Al')+'</words>'+
      '<words id="middle" xml:lang="de" font-weight="bold">'+(mixed?'p<!--keep--><?layout keep?><![CDATA[ha]]>':'pha')+'</words>'+
      '<words id="vendor">Private<ext:label xmlns:ext="urn:editor">VendorOnly</ext:label>Word</words><words id="last">Desk</words>';
    const directions = [
      main,
      '<words id="tempo" xml:lang="it">'+(mixed?'<![CDATA[Allegro]]>':'Allegro')+'</words>',
      '<words id="literal">'+(mixed?'<![CDATA[<A]]><!--keep-->&amp;B&gt;':'&lt;A&amp;B&gt;')+'</words>',
    ];
    let measure = 0;
    return importScoreDocument(base.xml.replaceAll(/<note\b/gu, match => {
      const words = directions[measure++]!;
      return '<direction placement="above"><direction-type>'+words+'</direction-type>'+
        (measure===2?'<sound tempo="93"/>':'')+'</direction>'+match;
    }));
  }
  Object.defineProperty(window.SVGElement.prototype,'getBBox',{value(this:SVGElement) {
    return {x:0,y:0,width:(this.textContent??'').length*8,height:12};
  }});
  Object.defineProperty(window.document,'fonts',{value:{ready:Promise.resolve()}});
  async function svgWords(xml:string, layout?:ScoreLayout) {
    const file = await api.createMusicXmlScoreFile(xml,'svg','Study',undefined,layout);
    const svg = new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes),'image/svg+xml');
    return Array.from(svg.querySelectorAll('text'),text => [text.textContent,
      ...['font-family','font-style','font-weight','fill','x','y'].map(attr => text.getAttribute(attr))]);
  }
  async function pdfWords(xml:string, layout?:ScoreLayout) {
    const file = await api.createMusicXmlScoreFile(xml,'pdf','Study',undefined,layout);
    const bytes = Buffer.from(file.bytes);
    const runs = Array.from(bytes.toString('latin1').matchAll(/\/Length (\d+)\s*\/Filter \/FlateDecode\s*>>\s*stream\r?\n/gu), stream => {
      const start = stream.index + stream[0].length;
      const page = inflateSync(bytes.subarray(start,start+Number(stream[1]))).toString('latin1');
      return Array.from(page.matchAll(/\(([^()]*)\) Tj/gu), word => word[1]!);
    });
    return runs.flat();
  }
  const source = scoreWords(true), plain = scoreWords(false), before = source.xml;
  const layout:ScoreLayout = {id:'desk',name:'Desk',hiddenWords:[{annotationId:'first'}]};
  for (const usedLayout of [undefined,layout]) {
    const expected = usedLayout ? 'phaDesk' : 'AlphaDesk';
    const svg = await svgWords(before,usedLayout), pdf = await pdfWords(before,usedLayout);
    assert.deepEqual(svg,await svgWords(plain.xml,usedLayout));
    assert.deepEqual(pdf,await pdfWords(plain.xml,usedLayout));
    for (const label of [expected,'Allegro','<A&B>']) {
      assert.ok(svg.some(row => row[0]===label),label);
      assert.ok(pdf.includes(label),label);
    }
    for (const label of ['Private','VendorOnly','PrivateWord',usedLayout?'AlphaDesk':'phaDesk']) {
      assert.ok(svg.every(row => row[0]!==label),label);
      assert.ok(!pdf.includes(label),label);
    }
    const expectedXml = usedLayout ? layoutXml(before,usedLayout) : before;
    const xml = await api.createMusicXmlScoreFile(before,'musicxml','Study',undefined,usedLayout);
    const mxl = await api.createMusicXmlScoreFile(before,'mxl','Study',undefined,usedLayout);
    const member = unzipSync(new Uint8Array(mxl.bytes))['score.musicxml']!;
    assert.deepEqual(Buffer.from(xml.bytes),Buffer.from(expectedXml));
    assert.deepEqual(Buffer.from(member),Buffer.from(expectedXml));
    const document = parseMusicXml(new TextDecoder().decode(member),true);
    assert.equal(document.getElementById('first')!.textContent,usedLayout?'':'Al');
    assert.equal(document.getElementById('first')!.getAttribute('xml:lang'),'fr');
    assert.deepEqual(Array.from(document.getElementById('middle')!.childNodes,node => node.nodeType),[3,8,7,4]);
    assert.equal(document.getElementsByTagNameNS('urn:editor','label')[0]!.textContent,'VendorOnly');
  }
  assert.equal(source.xml,before);
});

test('saved rest ranges draw native bars on both staves in continuous, paginated, SVG and PDF output',async t=>{
  const {window,api}=harness(t);
  const original=createScoreDocument({title:'Quiet',parts:[{id:'P',name:'Piano',presetId: 'piano'}],measures:5,meter:{beats:3,beatType:4}});
  const layout:ScoreLayout={id:'full-score',name:'Piano',multiMeasureRests:{splitBefore:[{partId:'P',measureIndex:2}]}};
  const view={...original,xml:layoutXml(original.xml,layout)}, canvas=api.createScoreCanvas(()=>{});
  window.document.body.append(canvas.element);t.after(()=>canvas.dispose());
  const bars=(root:ParentNode)=>root.querySelectorAll('.osmd-multi .vf-multirest').length;
  for (const pageView of [false,true]) {
    await canvas.update(view,[],{pageView});assert.equal(bars(canvas.element),4);
    assert.deepEqual(Array.from(canvas.element.querySelectorAll('[data-rest-range]'),el=>el.getAttribute('aria-label')).sort(),[
      'Piano · Staff 1 · Expand measures 1–2 (2 measures)','Piano · Staff 1 · Expand measures 3–5 (3 measures)',
      'Piano · Staff 2 · Expand measures 1–2 (2 measures)','Piano · Staff 2 · Expand measures 3–5 (3 measures)',
    ]);
  }
  await canvas.setRestExpansion!(true);assert.equal(bars(canvas.element),0);
  const svgFile=await api.createMusicXmlScoreFile(original.xml,'svg','Quiet',undefined,layout);
  const svg=new window.DOMParser().parseFromString(new TextDecoder().decode(svgFile.bytes),'image/svg+xml');
  assert.equal(bars(svg),4);
  let pdfBars=0;
  Object.defineProperty(window.SVGElement.prototype,'getBBox',{value(this:SVGElement){
    return {x:0,y:0,width:(this.textContent??'').length*8,height:12};
  }});
  Object.defineProperty(window.document,'fonts',{value:{get ready(){
    pdfBars=bars(window.document);return Promise.resolve();
  }}});
  const pdf=await api.createMusicXmlScoreFile(original.xml,'pdf','Quiet',undefined,layout);
  assert.equal(new TextDecoder().decode(pdf.bytes.slice(0,5)),'%PDF-');assert.equal(pdfBars,4);
});

test('reference range metadata leaves SVG engraving and PDF drawing streams unchanged', async t => {
  const {window, api} = harness(t), initial = score(), editor = await createScoreOwnerEditor(initial);
  await editor.apply([{type:'set-part-range',partId:'V',range:{playable:{low:{step:'G',octave:7},high:{step:'G',octave:8}}}}],0);
  const changed = editor.documentView();
  assert.ok(inspectScoreDocument(changed).notes.some(n => n.rangeStatus === 'outside-playable'));
  Object.defineProperty(window.SVGElement.prototype,'getBBox',{value(this:SVGElement){
    return {x:0,y:0,width:(this.textContent ?? '').length*8,height:12};
  }});
  Object.defineProperty(window.document,'fonts',{value:{ready:Promise.resolve()}});
  async function engraving(xml:string) {
    const svg = await api.createMusicXmlScoreFile(xml,'svg','Desks');
    const image = new window.DOMParser().parseFromString(new TextDecoder().decode(svg.bytes),'image/svg+xml');
    const shapes = [...image.querySelectorAll('text,path,rect,line,ellipse,polygon,polyline,circle')].map(node =>
      [node.localName,node.textContent,...['d','points','x','y','transform','style','stroke','fill'].map(key => node.getAttribute(key))]);
    const pdf = await api.createMusicXmlScoreFile(xml,'pdf','Desks'), bytes = Buffer.from(pdf.bytes);
    const streams = Array.from(bytes.toString('latin1').matchAll(/\/Length (\d+)\s*\/Filter \/FlateDecode\s*>>\s*stream\r?\n/gu), stream => {
      const start = stream.index + stream[0].length;
      return inflateSync(bytes.subarray(start,start+Number(stream[1])));
    });
    assert.ok(shapes.length && streams.length);
    return {shapes, streams};
  }
  assert.deepEqual(await engraving(changed.xml),await engraving(initial.xml));
});

test('concert and written layouts render their bound note and key in SVG and the PDF paint input', async t => {
  const { window, api } = harness(t);
  const source = importScoreDocument(await readFile('tests/ui/score/fixtures/clarinet.musicxml', 'utf8'));
  const layout: StoredScoreLayout = { id: 'clarinet', name: 'Clarinet', partIds: ['P'], page: violin.page! };
  const owner = { ...source, layouts: [layout] };
  const chosen: string[] = [];
  const canvas = api.createScoreCanvas(value => { if ('noteId' in value) chosen.push(value.noteId); });
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  const originY = (element: Element) => Number(element.getAttribute('d')!.match(/^M\s*[\d.-]+[ ,]+([\d.-]+)/u)![1]);
  const footprint = (root: ParentNode) => {
    const notehead = root.querySelector('.vf-notehead path, path.vf-notehead')!;
    const staff = root.querySelector('.vf-stave path')!;
    const clef = root.querySelector('.vf-clef path, path.vf-clef')!;
    const aboveStaff = (element: Element) => Number((originY(element) - originY(staff)).toFixed(2));
    return {
      staffOffset: aboveStaff(notehead),
      clefOffset: aboveStaff(clef),
      keyGlyphs: root.querySelectorAll('.vf-keysignature path, path.vf-keysignature').length,
    };
  };
  const rendered = [];
  for (const [mode, step, fifths] of [['written', 'D', '2'], ['concert', 'C', '0']] as const) {
    const view = scoreLayoutView(owner, layout.id, mode), xml = exportScoreOwnerXml(owner, layout.id, mode);
    const notation = new window.DOMParser().parseFromString(xml, 'application/xml');
    assert.equal(notation.querySelector('key fifths')!.textContent, fifths);
    assert.equal(notation.querySelector('clef sign')!.textContent, 'G');
    const note = inspectScoreDocument(view).notes[0]!;
    assert.deepEqual([note.id, note.pitch?.step, note.midiPitch], ['head', step, 60]);
    await canvas.update(view, ['head'], { pageView: true });
    const button = canvas.element.querySelector('[data-note-id="head"]')!;
    assert.match(button.getAttribute('aria-label')!, new RegExp(step + '4'));
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const drawn = footprint(canvas.element);
    const svg = await api.createMusicXmlScoreFile(xml, 'svg', 'Clarinet');
    const drawing = new window.DOMParser().parseFromString(new TextDecoder().decode(svg.bytes), 'image/svg+xml');
    assert.deepEqual(footprint(drawing), drawn);
    let pdfPaint: ReturnType<typeof footprint> | undefined;
    Object.defineProperty(window.document, 'fonts', { configurable: true, value: { get ready() {
      const print = window.document.querySelector('[aria-hidden=true][inert]') ?? window.document.querySelector('body > div[aria-hidden=true]')!;
      pdfPaint = footprint(print);
      return Promise.resolve();
    } } });
    const pdf = await api.createMusicXmlScoreFile(xml, 'pdf', 'Clarinet');
    const body = new TextDecoder('latin1').decode(pdf.bytes);
    assert.equal([...body.matchAll(/\/Type \/Page\b/g)].length, 1);
    assert.deepEqual(pdfPaint, drawn);
    rendered.push(drawn);
  }
  assert.deepEqual(chosen, ['head', 'head']);
  assert.ok(rendered[1]!.staffOffset > rendered[0]!.staffOffset);
  assert.equal(rendered[0]!.clefOffset, rendered[1]!.clefOffset);
  assert.ok(rendered[0]!.keyGlyphs > rendered[1]!.keyGlyphs);
});

test('SVG and PDF paint retain authored flags beside automatic beams',async t=>{
  const {window,api}=harness(t);
  const xml='<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'+['C','D','E','F'].map((step,i)=>'<note><pitch><step>'+step+'</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type>'+(i<2?'<?live-smith-beaming flag?>':'')+'</note>').join('')+'</measure></part></score-partwise>';
  const paths=(node:ParentNode)=>[node.querySelectorAll('path.vf-flag').length,node.querySelectorAll('path.vf-beam').length];
  const svg=await api.createMusicXmlScoreFile(xml,'svg','Flags');
  assert.deepEqual(paths(new window.DOMParser().parseFromString(new TextDecoder().decode(svg.bytes),'image/svg+xml')),[2,1]);
  let painted:number[]=[];
  Object.defineProperty(window.SVGElement.prototype,'getBBox',{value(this:SVGElement){return {x:0,y:0,width:(this.textContent??'').length*8,height:12};}});
  Object.defineProperty(window.document,'fonts',{value:{get ready(){painted=paths(window.document);return Promise.resolve();}}});
  const pdf=await api.createMusicXmlScoreFile(xml,'pdf','Flags');
  assert.equal(new TextDecoder().decode(pdf.bytes.slice(0,5)),'%PDF-'); assert.deepEqual(painted,[2,1]);
});


test('edited identification reaches paginated engraving, SVG and PDF including both composers and copyright', async t => {
  const { window, api } = harness(t);
  const owner = await createScoreOwnerEditor(importScoreDocument(documentInfoScore));
  const changes = { title: 'Revised\nTitle', subtitle: 'Programme subtitle', composers: ['Alice New', 'Dorothy Reed'],
    lyricists: ['Mina May'], copyright: 'Copyright 2040' };
  await owner.apply([{ type: 'set-document-info', changes }], 0);
  const view = owner.documentView();
  const canvas = api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  const lines = (root: ParentNode) => [...root.querySelectorAll('svg text')].map(text => text.textContent?.trim());
  function check(root: ParentNode) {
    const painted = lines(root);
    for (const value of ['Revised', 'Title', changes.subtitle, ...changes.composers, ...changes.lyricists, changes.copyright])
      assert.equal(painted.filter(text => text === value).length, 1, `painted ${value}: ${painted.join(' | ')}`);
    assert.ok(!painted.includes('Original') && !painted.includes('Ada Bell') && !painted.includes('Second movement'));
  }
  await canvas.update(view, [], { pageView: true });
  check(canvas.element);

  const svg = await api.createMusicXmlScoreFile(view.xml, 'svg', 'Revised Title');
  const drawing = new window.DOMParser().parseFromString(new TextDecoder().decode(svg.bytes), 'image/svg+xml');
  check(drawing);

  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  let pdfPaint: string[] | undefined;
  Object.defineProperty(window.document, 'fonts', { value: { get ready() {
    const print = window.document.querySelector('[aria-hidden=true][inert]') ?? window.document.querySelector('body > div[aria-hidden=true]')!;
    pdfPaint = lines(print).filter((value): value is string => !!value);
    return Promise.resolve();
  } } });
  const pdf = await api.createMusicXmlScoreFile(view.xml, 'pdf', 'Revised Title');
  assert.equal(new TextDecoder().decode(pdf.bytes.slice(0, 5)), '%PDF-');
  assert.deepEqual(pdfPaint, lines(drawing).filter(Boolean));
});

function pianoSystems(systems: number[][][], octaves = [4, 4]) {
  const measures: string[] = [];
  for (const system of systems) for (const [index, sizes] of system.entries()) {
    const attributes = measures.length ? '' : `<divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time><staves>${sizes.length}</staves>` +
      sizes.map((_, i) => `<clef number="${i + 1}"><sign>G</sign><line>2</line></clef>`).join('');
    const details = sizes.map((size, i) => `<staff-details number="${i + 1}"><staff-size>${size}</staff-size></staff-details>`).join('');
    const notes = sizes.map((_, i) => `<note><pitch><step>B</step><octave>${octaves[i]}</octave></pitch><duration>1</duration>
      <voice>${i + 1}</voice><type>quarter</type><staff>${i + 1}</staff></note>`).join('<backup><duration>1</duration></backup>');
    const lineBreak = measures.length && index === 0 ? '<print new-system="yes"/>' : '';
    measures.push(`<measure number="${measures.length + 1}">${lineBreak}<attributes>${attributes}${details}</attributes>${notes}</measure>`);
  }
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
    <part id="P">${measures.join('')}</part></score-partwise>`);
}

function staffEdges(page: Element) {
  return Array.from(page.querySelectorAll('.osmd-staffline'), line => {
    const bars = Array.from(line.querySelectorAll('.vf-stave'), stave => Array.from(stave.querySelectorAll('path'), pageCoordinates));
    return { top: Math.min(...bars.map(bar => bar[0]![1]!)), bottom: Math.max(...bars.map(bar => bar.at(-1)![1]!)) };
  });
}

test('staff spacing follows the largest size on each system and exports the same page coordinates', async t => {
  const { window, api } = harness(t);
  const canvas = api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  const score = pianoSystems([[[100, 100]], [[50, 100]], [[100, 75]], [[50, 50]], [[50, 75], [100, 100]]]);
  await canvas.update(score, [], { pageView: true });
  const screen = Array.from(canvas.element.querySelectorAll('svg'), staffEdges);
  const rows = screen.flat();
  assert.equal(rows.length, 10);
  const gap = rows[1]!.top - rows[0]!.bottom;
  for (const [i, height] of [80, 60, 70, 40, 80].entries()) {
    const top = rows[2 * i]!, bottom = rows[2 * i + 1]!;
    assert.ok(Math.abs(bottom.top - top.bottom - gap) < .1, `system ${i + 1} has ${bottom.top - top.bottom} of clear space instead of ${gap}`);
    assert.ok(Math.abs(bottom.bottom - top.top - gap - height) < .1);
  }
  const file = await api.createMusicXmlScoreFile(score.xml, 'svg', 'Piano');
  const exported = new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml');
  assert.deepEqual(Array.from(exported.querySelectorAll('svg > svg'), staffEdges), screen);
});

test('ledger notes retain clearance when both staves shrink', async t => {
  const { window, api } = harness(t);
  const canvas = api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  await canvas.update(pianoSystems([[[100, 100]], [[50, 50]]], [2, 6]), [], { pageView: true });
  const heads = Array.from(canvas.element.querySelectorAll('.vf-notehead'), head => pageCoordinates(head).filter((_, i) => i % 2));
  const gap = (i: number) => Math.min(...heads[i + 1]!) - Math.max(...heads[i]!);
  // The two snapped rows may each round to a different pixel.
  assert.ok(gap(2) > 0 && Math.abs(gap(2) - gap(0)) < 2, `normal gap ${gap(0)}, reduced gap ${gap(2)}`);
});

test('a custom inter-system gap starts at the visible edges of a single scaled staff', async t => {
  const { window, api } = harness(t);
  const canvas = api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  const score = pianoSystems([[[100]], [[50]], [[100]]]);
  const xml = score.xml.replace('<part-list>', '<defaults><system-layout><system-distance>150</system-distance></system-layout></defaults><part-list>');
  await canvas.update({ ...score, xml }, [], { pageView: true });
  const rows = staffEdges(canvas.element);
  assert.ok(Math.abs(rows[1]!.top - rows[0]!.bottom - 150) < 1);
  assert.ok(Math.abs(rows[2]!.top - rows[1]!.bottom - 150) < 1);
});

test('automatic page breaks use the compacted staff height', async t => {
  const { window, api } = harness(t);
  const canvas = api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  async function firstPageSystems(size: number) {
    const score = pianoSystems(Array.from({ length: 12 }, () => [[size, size]]));
    await canvas.update(score, [], { pageView: true });
    return staffEdges(canvas.element.querySelector('svg')!).length / 2;
  }
  const normal = await firstPageSystems(100), small = await firstPageSystems(50);
  assert.ok(small > normal, `first page holds ${normal} normal systems and ${small} small systems`);
  assert.equal(await firstPageSystems(100), normal);
});

test('pitch entry follows the nearer printed staff at either edge of an ossia', async t => {
  const { window, api } = harness(t), hits: unknown[] = [];
  const canvas = api.createScoreCanvas(undefined, { entry: {
    active: () => true,
    current: () => ({ snap: '1', input: { kind: 'pitched', pitch: { step: 'C', octave: 4 } }, voiceAt: p => String(p.staff) }),
    commit: target => hits.push(JSON.parse(JSON.stringify(target))),
  } });
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  await canvas.update(pianoSystems([[[50, 100]], [[100, 50]]]), [], { pageView: true });
  const page = canvas.element.querySelector('svg')!;
  Object.defineProperty(page, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
  let zoom = 1, pageTop = 0;
  Object.defineProperty(page, 'createSVGPoint', { value: () => ({ x: 0, y: 0, matrixTransform() {
    return { x: this.x / zoom, y: (this.y - pageTop) / zoom };
  } }) });
  const rows = staffEdges(page), heads = page.querySelectorAll('.vf-notehead');
  for (const [index, y] of [[1, rows[1]!.top - 16], [2, rows[2]!.bottom + 16]] as const) {
    const head = heads[index]!, xs = pageCoordinates(head).filter((_, i) => i % 2 === 0);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    for (const action of ['pointermove', 'click']) {
      head.dispatchEvent(new window.MouseEvent(action, { bubbles: true, clientX: x, clientY: y }));
      if (action === 'pointermove') {
        const preview = page.querySelector('.score-entry-preview ellipse')!;
        assert.ok(Math.abs(Number(preview.getAttribute('cy')) - y) < 2);
      }
    }
  }
  // Chromium truncates click coordinates to integers after a subpixel pointer release.
  const head = heads[0]!, xs = pageCoordinates(head).filter((_, i) => i % 2 === 0);
  zoom = .65;
  const y = zoom * (rows[0]!.top + rows[0]!.bottom) / 2;
  pageTop = Math.floor(y) + .95 - y;
  const clientX = zoom * (Math.min(...xs) + Math.max(...xs)) / 2, clientY = y + pageTop;
  head.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX, clientY }));
  head.dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: Math.floor(clientX), clientY: Math.floor(clientY) }));
  assert.deepEqual(hits, [
    { partId: 'P', measureIndex: 0, staff: 2, offset: '0', kind: 'pitched', pitch: { step: 'B', octave: 5 } },
    { partId: 'P', measureIndex: 1, staff: 1, offset: '0', kind: 'pitched', pitch: { step: 'B', octave: 3 } },
    { partId: 'P', measureIndex: 0, staff: 1, offset: '0', kind: 'pitched', pitch: { step: 'B', octave: 4 } },
  ]);
});

test('an interior size change keeps a triplet selectable and spans all three stems in print', async t => {
  const { window, api } = harness(t), hits: unknown[] = [];
  const canvas = api.createScoreCanvas(target => hits.push(JSON.parse(JSON.stringify(target))));
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  const notes = ['C', 'D', 'E'].map((step, i) => `<note id="n${i}"><pitch><step>${step}</step><octave>5</octave></pitch>
    <duration>1</duration><voice>1</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>
    <stem>down</stem><staff>1</staff>${i === 1 ? '' : `<notations><tuplet type="${i ? 'stop' : 'start'}" bracket="yes"/></notations>`}</note>`).join('');
  const source = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>3</divisions><time><beats>1</beats><beat-type>4</beat-type></time>
    <staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>
    ${notes}</measure></part></score-partwise>`);
  const editor = await createScoreEditor(source);
  const check = (page: ParentNode) => {
    const beams = assertBeamGeometry(page, 3, 1);
    const brackets = page.querySelectorAll('.vf-tuplet');
    assert.equal(brackets.length, 1);
    const edges = Array.from(brackets[0]!.querySelectorAll('rect'), rect => Number(rect.getAttribute('x')));
    assert.ok(Math.min(...edges) < beams[0]![0]! && Math.max(...edges) > beams[0]![4]!);
  };
  await canvas.update(source, []);
  const id = canvas.element.querySelector<SVGElement>('[data-tuplet-id]')!.dataset.tupletId!;
  for (const [i, offset] of ['1/3', '2/3'].entries()) {
    await editor.apply([{ type: 'set-staff-role', position: { partId: 'P', staff: 2, measureIndex: 0, offset }, role: 'ossia', size: 65 + 10 * i }], i);
    const score = editor.snapshot();
    for (const pageView of [false, true]) {
      await canvas.update(score, [], { pageView, tupletId: id });
      check(canvas.element);
      const bracket = canvas.element.querySelector(`[data-tuplet-id="${id}"]`)!;
      assert.equal(bracket.getAttribute('aria-pressed'), 'true');
      bracket.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      assert.deepEqual(hits.at(-1), { tupletId: id });
    }
    const file = await api.createMusicXmlScoreFile(score.xml, 'svg', 'Triplet');
    check(new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml'));
  }
  // An up-stem beam puts the number outside the upper edge of the first system.
  const upward = importScoreDocument(source.xml.replaceAll('<stem>down</stem>', '<stem>up</stem>').replaceAll('<octave>5</octave>', '<octave>4</octave>'));
  const other = await createScoreEditor(upward);
  await other.apply([{ type: 'set-staff-role', position: { partId: 'P', staff: 1, measureIndex: 0, offset: '1/3' }, role: 'ossia', size: 65 }], 0);
  await canvas.update(other.snapshot(), []);
  check(canvas.element);
  const number = pageCoordinates(canvas.element.querySelector('.vf-tuplet path')!).filter((_, i) => i % 2);
  const beam = pageCoordinates(canvas.element.querySelector('.vf-beam')!).filter((_, i) => i % 2);
  assert.ok(Math.min(...number) >= 0, 'the tuplet number clears the page edge');
  assert.ok(Math.max(...number) < Math.min(...beam), 'the tuplet number clears the shared beam');
});

test('a tie or slur crossing imported staff sizes follows the head at each end', async t => {
  const { window, api } = harness(t);
  const canvas = api.createScoreCanvas(() => {});
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  const body = (kind: string, start: number, end: number) => {
    const bars = [start, end].map((size, i) => `<measure number="${i + 1}"><attributes>
      ${i ? '' : '<divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef>'}
      <staff-details><staff-size>${size}</staff-size></staff-details></attributes>
      <note id="n${i}"><pitch><step>C</step><octave>3</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type>
      <notations><${kind} type="${i ? 'stop' : 'start'}" placement="below"/></notations></note></measure>`).join('');
    return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Strings</part-name></score-part></part-list><part id="P">${bars}</part></score-partwise>`);
  };
  for (const [kind, start, end] of [['slur', 125, 40], ['tied', 40, 125]] as const) {
    const source = body(kind, start, end);
    await canvas.update(source, []);
    const file = await api.createMusicXmlScoreFile(source.xml, 'svg', 'Strings');
    const output = new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml');
    for (const page of [canvas.element, output]) {
      const path = pageCoordinates(page.querySelector(kind === 'slur' ? '.osmd-slur path' : '.vf-stavetie path')!);
      const ends = [path[1]!, path[kind === 'slur' ? 7 : 5]!];
      const [a, b] = Array.from(page.querySelectorAll('.vf-notehead'), (shape, i) => {
        const scale = (i ? end : start) / 100;
        const ys = pageCoordinates(shape).filter((_, j) => j % 2);
        const center = (Math.max(...ys) + Math.min(...ys)) / 2;
        return { height: (Math.max(...ys) - Math.min(...ys)) / scale, gap: (ends[i]! - center) / scale };
      });
      assert.ok(Math.abs(a!.height - b!.height) < .1);
      assert.ok(a!.gap > a!.height / 2 && a!.gap < a!.height);
      assert.ok(Math.abs(a!.gap - b!.gap) < .1);
    }
  }
});

test('page view, SVG and PDF scale only the ossia and connect its stems to the piano beam across pages', async t => {
  const { window, api } = harness(t);
  const first = beamFixture('alternating'), measure = first.match(/<measure\b[\s\S]*?<\/measure>/)![0];
  const second = measure.replace('number="1"', 'number="2"').replace(/id="n(\d+)"/g, 'id="m$1"');
  const xml = first.replace(measure, measure.replace('</attributes>', '<staff-details number="2"><staff-type>ossia</staff-type></staff-details></attributes>') + second);
  const layout: ScoreLayout = { id: 'piano', name: 'Piano', partIds: ['P'], breaks: [{ partId: 'P', measureIndex: 1, kind: 'page' }] };
  const view = importScoreDocument(layoutXml(xml, layout));
  const canvas = api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  await canvas.update(view, [], { pageView: true });

  function pageHeights(page: Element) {
    const heights = Array.from(page.querySelectorAll('.osmd-staffline'), line => {
      const heights = Array.from(line.querySelectorAll('.vf-stave'), staff => {
        const lines = Array.from(staff.querySelectorAll('path'), pageCoordinates);
        return lines.at(-1)![1]! - lines[0]![1]!;
      });
      assert.equal(new Set(heights).size, 1, 'courtesy signatures continue on the same staff lines');
      return heights[0]!;
    });
    assertBeamGeometry(page, 4, 3);
    const stems = Array.from(page.querySelectorAll('.vf-stem'), pageCoordinates);
    const heads = Array.from(page.querySelectorAll('.vf-notehead'), shape => {
      const path = pageCoordinates(shape);
      const xs = path.filter((_, i) => i % 2 === 0), ys = path.filter((_, i) => i % 2);
      return { left: Math.min(...xs), right: Math.max(...xs), center: (Math.min(...ys) + Math.max(...ys)) / 2 };
    });
    for (const [x, start] of stems) {
      assert.ok(heads.some(head => head.left <= x! && x! <= head.right && Math.abs(head.center - start!) < .1));
    }
    assert.deepEqual(heights, [40, 30]);
    return staffEdges(page);
  }
  const screen = Array.from(canvas.element.querySelectorAll('svg'), pageHeights);
  assert.equal(screen.length, 2);
  const file = await api.createMusicXmlScoreFile(view.xml, 'svg', 'Piano');
  const svg = new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml');
  assert.deepEqual(Array.from(svg.querySelectorAll('svg > svg'), pageHeights), screen);
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  let print: typeof screen | undefined;
  Object.defineProperty(window.document, 'fonts', { value: { get ready() {
    const host = window.document.querySelector('body > div[aria-hidden=true]')!;
    print = Array.from(host.querySelectorAll('svg'), pageHeights);
    return Promise.resolve();
  } } });
  await api.createMusicXmlScoreFile(view.xml, 'pdf', 'Piano');
  assert.deepEqual(print, screen);
});

test('two pages and two score instances keep independent cross-staff selections during SVG export', async t => {
  const {window, api} = harness(t);
  const source = beamFixture('crossHooks');
  const first = source.match(/<measure\b[\s\S]*?<\/measure>/)![0];
  const second = first.replace('number="1"', 'number="2"').replace(/id="n(\d+)"/g, 'id="m$1"');
  const score = importScoreDocument(source.replace(first, first + second));
  const layout: ScoreLayout = {id: 'piano', name: 'Piano', partIds: ['P'], breaks: [{partId: 'P', measureIndex: 1, kind: 'page'}]};
  const view = {...score, xml: layoutXml(score.xml, layout)};
  const canvases = [api.createScoreCanvas(() => {}), api.createScoreCanvas(() => {})];
  for (const [i, canvas] of canvases.entries()) {
    window.document.body.append(canvas.element); t.after(() => canvas.dispose());
    await canvas.update(view, (i ? ['m0','m1','m2'] : ['n0','n1','n2']), {pageView: true});
  }
  const exported = await api.createMusicXmlScoreFile(score.xml, 'svg', 'Beam study', undefined, layout);
  const svg = new window.DOMParser().parseFromString(new TextDecoder().decode(exported.bytes), 'image/svg+xml');
  const exportedPages = svg.querySelectorAll('svg > svg');
  assert.equal(exportedPages.length, 2);
  for (const [i, canvas] of canvases.entries()) {
    const pages = canvas.element.querySelectorAll('svg');
    assert.equal(pages.length, 2);
    for (const [j, page] of pages.entries()) {
      const output = exportedPages[j]!;
      assert.deepEqual(assertBeamGeometry(output, 3, 3), assertBeamGeometry(page, 3, 3));
      const painted = (root: Element) => Array.from(root.querySelectorAll<SVGElement>('.vf-beam')).filter(el =>
        (el.matches('path') ? el : el.querySelector<SVGElement>('path')!).style.fill === 'rgb(255, 159, 26)');
      assert.equal(painted(page).length, i === j ? 3 : 0);
      assert.equal(painted(output).length, 0);
    }
  }
});

test('standalone SVG keeps the same two measured cue and ordinary cross-staff groups as the printed score', async t => {
  const {window,api} = harness(t), {editor} = await authorCrossStaffCues(true), view = editor.documentView();
  const canvas = api.createScoreCanvas(() => {});
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  function shape(glyph: Element) { return (glyph.matches('path') ? glyph : glyph.querySelector('path')) as SVGElement; }
  const visible: string[] = [];
  for (const prefix of ['n','q']) {
    await canvas.update(view, [prefix+'0',prefix+'1'], {pageView:true});
    const selected = window.document.createElementNS('http://www.w3.org/2000/svg','g');
    for (const glyph of canvas.element.querySelectorAll('.vf-stem,.vf-beam')) {
      const path = shape(glyph);
      if ([path.style.stroke,path.style.fill].includes('rgb(255, 159, 26)')) {
        selected.append(glyph.cloneNode(true));
        visible.push(path.getAttribute('d')!);
      }
    }
    assertBeamGeometry(selected,2,1);
  }
  const file = await api.createMusicXmlScoreFile(view.xml,'svg','Cue study');
  const svg = new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes),'image/svg+xml');
  const paths = Array.from(svg.querySelectorAll('.vf-stem,.vf-beam'),g => shape(g).getAttribute('d')!);
  for (const d of visible) {
    const at = paths.indexOf(d); assert.notEqual(at,-1);
    paths.splice(at,1);
  }
  assert.equal(svg.querySelectorAll('.vf-beam').length,2);
  assert.equal(paths.length,1,'the unmeasured grace note has a separate stem');
});

test('a hidden enclosed word draws no glyph or hit target in page view and SVG export',async t=>{
  const {window,api}=harness(t), original=score();
  const marks='<direction placement="above"><direction-type><words id="target" enclosure="rectangle" default-x="5">HideSolo</words><words id="keep">KeepSibling</words></direction-type></direction>';
  const leaf=importScoreDocument(original.xml.replace('<note',marks+'<note'));
  const editor=await createScoreOwnerEditor(leaf), layout={id:'desk',name:'Desk'};
  await editor.apply([{type:'set-layout',layout}],0);
  const canvas=api.createScoreCanvas(()=>{});window.document.body.append(canvas.element);t.after(()=>canvas.dispose());
  const selected=()=>editor.documentView(undefined,undefined,'desk');
  await canvas.update(selected(),[],{pageView:true});
  assert.match(canvas.element.textContent!,/HideSolo/u);
  await editor.apply([{type:'set-layout',layout:{...layout,hiddenWords:[{annotationId:'target'}]}}],1);
  await canvas.update(selected(),[],{pageView:true});
  const marksOnPage=canvas.annotationBindings().glyphs;
  assert.ok(marksOnPage.some(g=>g.ids.includes('keep')));
  assert.ok(marksOnPage.every(g=>!g.ids.includes('target')));
  const clean=leaf.xml.replace(/<words id="target"[^>]*>HideSolo<\/words>/u,'');
  async function engraving(xml:string) {
    const file=await api.createMusicXmlScoreFile(xml,'svg','Desk');
    const svg=new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes),'image/svg+xml');
    return [...svg.querySelectorAll('text,path,rect,line,ellipse,polygon,polyline,circle')].map(node=>[node.localName,node.textContent,...['d','points','width','height','x','y','x1','y1','x2','y2','transform'].map(key=>node.getAttribute(key))]);
  }
  assert.doesNotMatch(canvas.element.textContent!,/HideSolo/u);
  assert.match(canvas.element.textContent!,/KeepSibling/u);
  assert.deepEqual(await engraving(selected().xml),await engraving(clean));
});

test('a page override repacks measures at automatic page boundaries, preserving staff scale and note owners', async t => {
  const { window, api } = harness(t), selected: string[] = [];
  const canvas = api.createScoreCanvas(choice => { if ('noteId' in choice) selected.push(choice.noteId); });
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  const source = pianoSystems([Array.from({ length: 90 }, () => [100])]);
  const xml = source.xml.replace('<part-list>', '<defaults><scaling><millimeters>8</millimeters><tenths>40</tenths></scaling>' +
    '<page-layout><page-width>700</page-width><page-height>500</page-height></page-layout></defaults><part-list>');
  const view = { ...source, xml };
  const pages = () => [...canvas.element.querySelectorAll('svg')];
  const counts = (page: Element) => [...page.querySelectorAll('.osmd-staffline')].map(line => line.querySelectorAll('.vf-measure').length);
  await canvas.update(view, [], { pageView: true });
  const original = pages().map(counts);
  const override = { pageNumber: 2, paper: 'letter', orientation: 'landscape', margins: { left: 31, top: 45, right: 18, bottom: 90 } } as const;
  const revised = { pageOverrides: [override] };
  await canvas.update(view, [], { pageView: true, ...revised });
  const printed = pages(), [first, second, third] = printed;
  assert.deepEqual(counts(first!), original[0]);
  assert.ok(counts(second!)[0]! > original[1]![0]!, 'the wider second page fits more measures per system');
  assert.equal(counts(third!)[0], original[1]![0]);
  assert.deepEqual(second!.getAttribute('viewBox')!.split(' ').map(Number), [0, 0, 1397, 1079.5]);
  const x = (stave: Element) => pageCoordinates(stave.querySelector('path')!)[0]! / 5;
  assert.ok(Math.abs(x(second!.querySelector('.vf-stave')!) - 31) < .1);
  const rows = staffEdges(second!);
  assert.ok(rows[0]!.top >= 45 * 5 && rows.at(-1)!.bottom < (215.9 - 90) * 5);
  assert.ok(rows.every(row => Math.abs(row.bottom - row.top - 40) < .1));
  assert.deepEqual(printed.flatMap(page => [...page.querySelectorAll('.vf-notehead[data-note-id]')].map(head => head.getAttribute('data-note-id'))),
    inspectScoreDocument(view).notes.map(note => note.id));
  const hit = third!.querySelector('[data-note-id]')!;
  hit.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(selected, [hit.getAttribute('data-note-id')]);
  await canvas.update(view, [], { pageView: true });
  assert.deepEqual(pages().map(counts), original);
});

test('a native page-layout follows its printed break and local paper wins on that physical page only', async t => {
  const { window, api } = harness(t), canvas = api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  const source = pianoSystems([[[100]], [[100]], [[100]]]);
  const xml = source.xml.replace('<part-list>', '<defaults><scaling><millimeters>8</millimeters><tenths>40</tenths></scaling>' +
    '<page-layout><page-width>1000</page-width><page-height>1400</page-height>' +
    '<page-margins type="even"><left-margin>150</left-margin></page-margins></page-layout></defaults><part-list>')
    .replace('<print new-system="yes"/>', '<print new-page="yes"><page-layout><page-width>1300</page-width></page-layout></print>')
    .replace('<print new-system="yes"/>', '<print new-page="yes"/>');
  const view = { ...source, xml };
  const pages = () => [...canvas.element.querySelectorAll('svg')];
  const dimensions = () => pages().map(page => page.getAttribute('viewBox')!.split(' ').slice(2).map(Number));
  await canvas.update(view, [], { pageView: true });
  assert.deepEqual(dimensions(), [[1000, 1400], [1300, 1400], [1000, 1400]]);
  const secondLeft = () => pageCoordinates(pages()[1]!.querySelector('.vf-stave path')!)[0]!;
  assert.ok(Math.abs(secondLeft() - 150) < .1);
  const revised = { pageOverrides: [{ pageNumber: 2, paper: 'a4', orientation: 'landscape',
    margins: { top: 15, left: 25, bottom: 15, right: 15 } } as const] };
  await canvas.update(view, [], { pageView: true, ...revised });
  assert.deepEqual(dimensions(), [[1000, 1400], [1485, 1050], [1000, 1400]]);
  assert.ok(Math.abs(secondLeft() - 125) < .1);
});

test('a page that cannot fit one complete system reports the physical page and leaves continuous editing available', async t => {
  const { window, api } = harness(t), canvas = api.createScoreCanvas(() => {});
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  const base = pianoSystems([[[100, 100]], [[100, 100]]]);
  const view = { ...base, xml: base.xml.replace('<print new-system="yes"/>', '<print new-page="yes"/>') };
  for (const margins of [{ top: 140, bottom: 145, left: 15, right: 15 }, { top: 15, bottom: 15, left: 105, right: 100 }]) {
    const decoration = { frontMatter: { cover: true as const },
      pageOverrides: [{ pageNumber: 3, paper: 'a4' as const, orientation: 'portrait' as const, margins }] };
    await assert.rejects(canvas.update(view, [], { pageView: true, ...decoration }), /page 3/u);
    await assert.rejects(api.createMusicXmlScoreFile({ ...view, ...decoration }, 'svg', 'Piano'), /page 3/u);
    await canvas.update(view, []);
    assert.equal(canvas.element.querySelectorAll('.vf-notehead[data-note-id]').length, 4);
  }
});

test('a native page too short for ledger notes requires more space on the numbered physical page', async t => {
  const { window, api } = harness(t), canvas = api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  const source = pianoSystems([[[100]], [[100]]], [8]);
  const xml = source.xml.replace('<part-list>', '<defaults><scaling><millimeters>8</millimeters><tenths>40</tenths></scaling>' +
    '<page-layout><page-margins type="both"><top-margin>10</top-margin><bottom-margin>10</bottom-margin>' +
    '<left-margin>20</left-margin><right-margin>20</right-margin></page-margins></page-layout></defaults><part-list>')
    .replace('<print new-system="yes"/>', '<print new-page="yes"><page-layout><page-width>250</page-width><page-height>60</page-height></page-layout></print>')
    .replace('<octave>8</octave>', '<octave>4</octave>');
  const view = { ...source, xml };
  await assert.rejects(canvas.update(view, [], { pageView: true }), /page 2/u);
  await assert.rejects(api.createMusicXmlScoreFile({ xml, frontMatter: { cover: true } }, 'svg', 'Piano'), /page 3/u);
  await canvas.update(view, [], { pageView: true, pageOverrides: [{ pageNumber: 2, paper: 'a4', orientation: 'portrait',
    margins: { top: 15, left: 15, right: 15, bottom: 15 } }] });
  const fixed = canvas.element.querySelectorAll('svg')[1]!;
  assert.ok(staffEdges(fixed)[0]!.bottom < Number(fixed.getAttribute('viewBox')!.split(' ')[3]));
});

test('first-page credits follow asymmetric printable margins and clear the first staff in page view and SVG', async t => {
  const { window, api } = harness(t), canvas = api.createScoreCanvas();
  window.document.body.append(canvas.element); t.after(() => canvas.dispose());
  const view = importScoreDocument(documentInfoScore);
  const paper = { pageNumber: 1, paper: 'a4', orientation: 'portrait', margins: { top: 50, left: 120, right: 5, bottom: 15 } } as const;
  const credits = (root: ParentNode) => ['title', 'subtitle', 'composer', 'lyricist', 'copyright'].map(role => {
    const words = [...root.querySelectorAll('.osmd-' + role + ' text')];
    assert.ok(words.length > 0, role);
    return words.map(word => ({ x: Number(word.getAttribute('x')) * 7 / 40, y: Number(word.getAttribute('y')) * 7 / 40 }));
  });
  await canvas.update(view, [], { pageView: true });
  const normal = credits(canvas.element);
  await canvas.update(view, [], { pageView: true, pageOverrides: [paper] });
  const printed = credits(canvas.element), [title, subtitle, composer, lyricist, copyright] = printed;
  assert.ok(printed.flat().every(point => point.x >= 120 && point.x < 205 && point.y > 50));
  assert.ok(title!.at(-1)!.y < subtitle![0]!.y && subtitle!.at(-1)!.y < Math.min(composer![0]!.y, lyricist![0]!.y));
  const staff = staffEdges(canvas.element)[0]!;
  assert.ok(Math.max(composer!.at(-1)!.y, lyricist!.at(-1)!.y) < staff.top * 7 / 40);
  assert.ok(copyright![0]!.y > staff.bottom * 7 / 40);
  const svg = await api.createMusicXmlScoreFile({ xml: view.xml, pageOverrides: [paper] }, 'svg', 'Piano');
  assert.deepEqual(credits(new window.DOMParser().parseFromString(new TextDecoder().decode(svg.bytes), 'image/svg+xml')), printed);
  const mirrored = { ...paper, margins: { top: 10, left: 5, right: 120, bottom: 15 } };
  await canvas.update(view, [], { pageView: true, pageOverrides: [mirrored] });
  for (const [index, point] of credits(canvas.element).flat().entries()) {
    assert.ok(Math.abs(printed.flat()[index]!.x - point.x - 115) < .1);
    assert.ok(Math.abs(printed.flat()[index]!.y - point.y - 40) < .2);
  }
  await canvas.update(view, [], { pageView: true, pageOverrides: [{ ...paper, pageNumber: 2 }] });
  assert.deepEqual(credits(canvas.element), normal);
});
