import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { validateInstrumentDefinition } from '../../../src/score/instrument-definition.js';
import type { createNotationPresetFields } from '../../../src/ui/client/score/notation-preset-fields.js';

const script=(await build({entryPoints:['src/ui/client/score/notation-preset-fields.ts'],bundle:true,platform:'browser',format:'iife',globalName:'Fields',write:false})).outputFiles[0]!.text;
test('notation preset fields read and edit each staff clef and display octave with separate instrument transposition', t=>{
  const dom=new JSDOM('<!doctype html><body></body>',{runScripts:'outside-only'});t.after(()=>dom.window.close());
  const create=dom.window.eval(script+'\nFields.createNotationPresetFields;') as typeof createNotationPresetFields;
  const initial={kind:'pitched' as const,name:'Parts',clefs:[{clef:'G3' as const,octaveChange:2},{clef:'F2' as const,octaveChange:-2}],transpose:{diatonic:-1,chromatic:-2}};
  const form=create(initial);dom.window.document.body.append(form.element);
  const field=(name:string)=>form.element.querySelector<HTMLSelectElement>(`[name=notation-preset-${name}]`)!;
  assert.deepEqual([field('first-clef').value,field('first-clef-octave').value,field('second-clef').value,field('second-clef-octave').value],['G3','2','F2','-2']);
  assert.deepEqual(JSON.parse(JSON.stringify(form.read())),initial);
  field('first-clef').value='C5';field('first-clef-octave').value='-1';
  const value=JSON.parse(JSON.stringify(form.read()));validateInstrumentDefinition(value);
  assert.equal(value.kind,'pitched'); if (value.kind!=='pitched') assert.fail('Expected pitched staves');
  assert.deepEqual(value.clefs,[{clef:'C5',octaveChange:-1},{clef:'F2',octaveChange:-2}]);assert.deepEqual(value.transpose,initial.transpose);
  field('second-clef').value='';field('second-clef').dispatchEvent(new dom.window.Event('change'));
  assert.equal(field('second-clef-octave').disabled,true);assert.equal(form.read()!.kind,'pitched');
  assert.equal((form.read() as typeof initial).clefs.length,1);
  const legacy=create({kind:'pitched',name:'Legacy',clefs:['treble','bass']});
  dom.window.document.body.append(legacy.element);
  assert.deepEqual(JSON.parse(JSON.stringify(legacy.read())),{kind:'pitched',name:'Legacy',clefs:[{clef:'treble',octaveChange:0},{clef:'bass',octaveChange:0}]});
});
