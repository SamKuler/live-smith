import { standardGuitarStrings, presetDefinition, type InstrumentDefinition } from '../../../score/instrument-definition.js';
import { createInstrumentRangeFields } from './instrument-range-fields.js';
import { CLEF_LABELS } from './declaration-properties.js';
import { SCORE_NOTEHEADS, WRITTEN_PITCH_STEPS } from '../../../score/types.js';
import { parseWrittenPitchLabel, writtenPitchLabel } from './labels.js';
import { createScorePropertyFields } from './property-fields.js';

const choices = (values:readonly string[]) => values.map(value => [value,value] as const);
const clefs = Object.entries(CLEF_LABELS);
const t = (key:string) => window.LiveSmithI18n?.t(key) ?? key;

export function createNotationPresetFields(initial:InstrumentDefinition) {
  const element = document.createElement('fieldset');
  element.className = 'score-preset-fields';
  const fields = createScorePropertyFields(element,'notation-preset');
  const name = fields.input('name',initial.name,'Name');
  name.maxLength = 128; name.required = true;
  const abbreviation = fields.input('abbreviation',initial.abbreviation ?? '','Abbreviation');
  abbreviation.maxLength = 128;
  const kind = fields.select('kind',[['pitched','Pitched staves'],['tab','Tablature'],['percussion','Drum notation']],initial.kind,'Notation');
  const body = document.createElement('div'); body.className = 'score-preset-notation'; element.append(body);
  function number(parent:HTMLElement,key:string,label:string,value:number,min:number,max:number) {
    const field = fields.input(key,String(value),label,'number',parent);
    field.required = true; field.min = String(min); field.max = String(max); field.step = '1';
    return field;
  }
  function render(def:InstrumentDefinition):()=>InstrumentDefinition {
    body.replaceChildren();
    const base = () => ({name:name.value.trim(),...(abbreviation.value.trim() ? {abbreviation:abbreviation.value.trim()} : {})});
    // Built-in MusicXML instrument declarations travel with copies of their original notation.
    const playback = def.kind === 'percussion' ? {} : {
      ...(def.sound ? {sound:def.sound} : {}), ...(def.midiProgram !== undefined ? {midiProgram:def.midiProgram} : {}),
      ...(def.midiBank !== undefined ? {midiBank:def.midiBank} : {})
    };
    const range = def.kind !== 'percussion' ? createInstrumentRangeFields('notation-preset', def.range) : undefined;
    const rangeValue = () => {
      const value = range?.read();
      return value ? {range: value} : {};
    };
    if (def.kind === 'pitched') {
      const top = fields.select('first-clef',clefs,def.clefs[0]!,'First staff',body);
      const lower = fields.select('second-clef',[['','None'],...clefs],def.clefs[1] ?? '','Second staff',body);
      const steps = number(body,'diatonic','Written to sounding · scale steps',def.transpose?.diatonic ?? 0,-70,70);
      const semitones = number(body,'chromatic','Written to sounding · semitones',def.transpose?.chromatic ?? 0,-120,120);
      body.append(range!.element);
      return () => ({...base(),...playback,...rangeValue(),kind:'pitched',clefs:[top.value,...(lower.value ? [lower.value] : [])] as typeof def.clefs,
        ...(steps.valueAsNumber || semitones.valueAsNumber ? {transpose:{diatonic:steps.valueAsNumber,chromatic:semitones.valueAsNumber}} : {})});
    }
    if (def.kind === 'tab') {
      const strings = fields.input('tuning',def.tuning.map(writtenPitchLabel).join(' '),'Open strings, first to last', 'text',body);
      strings.required = true; strings.placeholder = 'E4 B3 G3 D3 A2 D2';
      const capo = number(body,'capo','Capo',def.capo ?? 0,0,24);
      body.append(range!.element);
      return () => {
        const tuning = strings.value.trim().split(/\s+/u).map(value => {
          const pitch = parseWrittenPitchLabel(value);
          if (!pitch) throw new Error(t('Enter a note name and octave, such as E4 or D♭3.'));
          return pitch;
        });
        if (tuning.length < 4 || tuning.length > 8) throw new Error(t('Enter four to eight open strings.'));
        return {...base(),...playback,...rangeValue(),kind:'tab',tuning,...(capo.valueAsNumber ? {capo:capo.valueAsNumber} : {})};
      };
    }
    const rows = document.createElement('div'); rows.className = 'score-preset-drums'; body.append(rows);
    const add = fields.button('Add drum',() => addDrum({name:'',key:38,displayStep:'C',displayOctave:5,notehead:'normal'}).focus(),body);
    type Drum = Extract<InstrumentDefinition,{kind:'percussion'}>['drums'][number];
    const readers = new Map<HTMLElement,()=>Drum>();
    function addDrum(drum:Drum) {
      const row = document.createElement('div'); row.className = 'score-preset-drum'; rows.append(row);
      const drumName = fields.input('drum-name',drum.name,'Drum name','text',row); drumName.maxLength = 128; drumName.required = true;
      const key = number(row,'drum-key','MIDI key',drum.key,0,127);
      const step = fields.select('drum-step',choices(WRITTEN_PITCH_STEPS),drum.displayStep,'Display step',row,false);
      const octave = number(row,'drum-octave','Display octave',drum.displayOctave,0,9);
      const head = fields.select('drum-notehead',choices(SCORE_NOTEHEADS),drum.notehead,'Notehead',row);
      fields.button('Remove drum',() => { readers.delete(row); row.remove(); add.disabled = false; add.focus(); },row);
      readers.set(row,() => ({name:drumName.value.trim(),key:key.valueAsNumber,displayStep:step.value as typeof drum.displayStep,
        displayOctave:octave.valueAsNumber,notehead:head.value as typeof drum.notehead}));
      add.disabled = readers.size >= 128;
      return drumName;
    }
    for (const drum of def.drums) addDrum(drum);
    return () => {
      if (!readers.size) throw new Error(t('Add at least one drum.'));
      return {...base(),kind:'percussion',drums:[...readers.values()].map(read => read())};
    };
  }
  let read = render(initial);
  kind.addEventListener('change',() => {
    const next = kind.value;
    read = render(next === initial.kind ? initial : next === 'pitched' ? presetDefinition('treble-staff') :
      next === 'tab' ? {kind:'tab',name:'',tuning:standardGuitarStrings} : {kind:'percussion',name:'',drums:[]});
  });
  return {element,focus:() => name.focus(),read() {
    for (const node of Array.from(element.elements)) if (node instanceof HTMLInputElement && !node.reportValidity()) return;
    return read();
  }};
}
