import { drumNameLabel } from './labels.js';
import { GM_DRUM_KIT } from '../../../score/instrument-presets.js';
import { SCORE_NOTEHEADS, WRITTEN_PITCH_STEPS, type ScoreNote, type ScorePart, type ScorePercussionInput, type ScorePercussionChange } from '../../../score/types.js';

export function createPercussionFields(t: (text:string) => string, entering: () => boolean) {
  const select = (name:string) => { const el = document.createElement('select'); el.name = name; el.required = true; return el; };
  const option = (value:string, label:string) => { const el = document.createElement('option'); el.value = value; el.textContent = label; return el; };
  const instrument = select('percussion-instrument'), step = select('percussion-step'), octave = select('percussion-octave'), head = select('percussion-notehead');
  step.append(...WRITTEN_PITCH_STEPS.map(value => option(value,value)));
  octave.append(...Array.from({length:10},(_,i) => option(String(i),String(i))));
  head.append(...SCORE_NOTEHEADS.map(value => { const item = option(value,t(value)); item.dataset.label = value; return item; }));
  const fields = new Map<HTMLSelectElement,keyof Omit<ScorePercussionInput,'kind'>>([[instrument,'instrumentId'],[step,'displayStep'],[octave,'displayOctave'],[head,'notehead']]);
  const dirty = new Set<keyof Omit<ScorePercussionInput,'kind'>>();
  let catalog:ScorePart['percussion'], observed:readonly ScoreNote[] = [];
  function appearance(input?:Partial<Pick<ScorePercussionInput,'displayStep'|'displayOctave'|'notehead'>>) {
    step.value = input?.displayStep ?? 'B'; octave.value = String(input?.displayOctave ?? 4); head.value = input?.notehead ?? 'normal';
  }
  const label = (item: NonNullable<ScorePart['percussion']>[number]) =>
    drumNameLabel(item) + ' · MIDI ' + (item.key ?? item.keys!.join(' / '));
  function choose() {
    const selected = catalog?.find(item => item.id === instrument.value);
    const example = observed.find(note => note.percussion?.instrumentId === instrument.value)?.percussion;
    appearance(selected?.defaultAppearance ?? example ?? (selected?.gmChannel ? GM_DRUM_KIT.find(item => item.key === selected.key) : undefined));
  }
  instrument.addEventListener('input', () => { if (entering()) choose(); });
  instrument.addEventListener('change', () => { if (entering()) choose(); });
  return {
    instrument, step, octave, head, controls:[instrument,step,octave,head],
    update(items: ScorePart['percussion'], notes:readonly ScoreNote[], selected?:ScoreNote['percussion']) {
      observed = notes;
      if (catalog !== items) {
        catalog = items;
        const previous = instrument.value;
        instrument.replaceChildren(...(catalog ?? []).map(item => option(item.id,label(item))));
        if (catalog?.some(item => item.id === previous)) instrument.value = previous; else choose();
      }
      if (selected) { instrument.value = selected.instrumentId; appearance(selected); }
    },
    mark(control:EventTarget|null) { const key = fields.get(control as HTMLSelectElement); if (key) dirty.add(key); },
    reset() { dirty.clear(); },
    change(input:ScorePercussionInput): ScorePercussionChange { return {kind:'unpitched',...Object.fromEntries([...dirty].map(key => [key,input[key]]))}; },
    get changed() { return dirty.size > 0; },
    translate() { for (const [i,item] of (catalog ?? []).entries()) instrument.options[i]!.textContent = label(item); },
    input():ScorePercussionInput { return {kind:'unpitched',instrumentId:instrument.value,displayStep:step.value as ScorePercussionInput['displayStep'],displayOctave:Number(octave.value),notehead:head.value as ScorePercussionInput['notehead']}; }
  };
}
