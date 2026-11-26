import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { DOMParser } from '@xmldom/xmldom';
import type { compressMusicXml } from '../../src/score/mxl-export.js';
import type { importScoreFile as ImportScoreFile } from '../../src/score/files.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { mxl, container, scoreXml, changeZipHeaders } from '../score/support/mxl.js';

for (const minify of [false,true]) test(`MXL ${minify ? 'production' : 'development'} bundle imports Node and foreign byte views inside the Extension VM`,async t=>{
  const result=await build({ stdin:{contents:"export { importScoreFile } from './src/score/files.js'; export { compressMusicXml } from './src/score/mxl-export.js';",resolveDir:process.cwd()},bundle:true,platform:'node',format:'cjs',write:false,minify,
    inject:['src/runtime/network-node-globals.ts'],banner:{js:'(function () {'},footer:{js:'})();'},logLevel:'silent' });
  const module:{exports:Partial<{importScoreFile:typeof ImportScoreFile;compressMusicXml:typeof compressMusicXml}>}={exports:{}};
  const context=vm.createContext({module,exports:module.exports,require:createRequire(import.meta.url)});
  const intrinsic=vm.runInContext('Uint8Array',context);
  vm.runInContext(result.outputFiles[0]!.text,context,{timeout:5000});
  assert.equal(vm.runInContext('Uint8Array',context),intrinsic);
  assert.equal(vm.runInContext('typeof Buffer',context),'undefined');
  const importFile=module.exports.importScoreFile!;
  const exported=module.exports.compressMusicXml!(Buffer.from(scoreXml));
  assert.equal(importFile(exported,'exported.mxl').xml,importFile(Buffer.from(scoreXml),'score.musicxml').xml);
  const directory=mkdtempSync(join(tmpdir(),'live-smith-mxl-host-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));

  for(const level of [0,6] as const) {
    const file=join(directory,`score-${level}.mxl`);
    writeFileSync(file,mxl(undefined,{},level));
    const bytes=readFileSync(file),before=Buffer.from(bytes);
    Object.assign(context,{sourceBytes:bytes});
    assert.equal(vm.runInContext('sourceBytes instanceof Uint8Array',context),false);
    const foreign=vm.runInContext('(() => { const bytes=new Uint8Array(sourceBytes.length+8); bytes.set(sourceBytes,3); return bytes.subarray(3,bytes.length-5); })()',context) as Uint8Array;
    assert.equal(foreign instanceof Uint8Array,false);
    assert.equal(foreign.byteOffset,3);
    for(const input of [bytes,foreign]) {
      const document=importFile(input,'score.mxl'),view=inspectScoreDocument(document);
      assert.equal(view.title,'Theme & variation 🎵');
      assert.equal(view.notes.length,5);
      assert.deepEqual(view.notes.find(note=>note.id==='melody')!.tab,{string:2,fret:5});
      const xml=new DOMParser().parseFromString(document.xml,'application/xml');
      assert.equal(xml.getElementsByTagName('text')[0]!.textContent,'春のété ♯ 🎵');
      assert.equal(xml.getElementsByTagNameNS('urn:score-fixture','keep')[0]!.textContent,'unchanged');
    }
    assert.deepEqual(bytes,before);
    assert.deepEqual(Buffer.from(foreign),before);
  }

  const invalid=(bytes:Uint8Array,message:RegExp)=>assert.throws(()=>importFile(Buffer.from(bytes),'score.mxl'),{name:'ScoreError',code:'invalid-musicxml',message});
  invalid(changeZipHeaders(mxl(),'scores/main.musicxml',(view,offset,central)=>view.setUint32(offset+(central?16:14),0,true)),/integrity validation/);
  invalid(changeZipHeaders(mxl(),'scores/main.musicxml',(view,offset,central)=>view.setUint32(offset+(central?24:22),1,true)),/integrity validation|uncompressed size/);
  invalid(changeZipHeaders(mxl(),'scores/main.musicxml',(view,offset,central)=>{if(!central)view.setUint16(offset+6,1,true);}),/conflicting entry metadata/);
  invalid(changeZipHeaders(mxl(),'scores/main.musicxml',(view,offset,central)=>view.setUint16(offset+(central?8:6),1,true)),/Encrypted MXL/);
  invalid(mxl(container(),{'../unused.xml':scoreXml}),/unsafe or ambiguous entry path/);
  assert.equal(vm.runInContext('Uint8Array',context),intrinsic);
});
