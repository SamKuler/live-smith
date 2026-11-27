import type { ScoreBeamChange } from '../../../score/types.js';
import { createScorePropertyFields } from './property-fields.js';

export function createBeamProperties(
  choices: { id: string; label: string; secondary: boolean }[],
  apply: (change: ScoreBeamChange) => void, cancel: () => void,
) {
  const element = document.createElement('form');
  element.className = 'score-note-properties'; element.tabIndex = -1;
  const fields = createScorePropertyFields(element,'beam');
  const actions = [
    ['group','Group primary beam'], ['split-primary','Break primary beam'],
    ...(choices.some(c => c.secondary) ? [['split-secondary','Break secondary beams']] : []), ['auto','Restore automatic beaming'],
  ] as [string,string][];
  const mode = fields.select('action',actions,'group','Beaming');
  const boundary = fields.select('boundary',[], '', 'Break before',element,false);
  function updateBoundary() {
    const previous = boundary.value;
    boundary.replaceChildren();
    const splitting = mode.value.startsWith('split-');
    boundary.parentElement!.hidden = !splitting;
    if (!splitting) return;
    for (const choice of choices) if (mode.value !== 'split-secondary' || choice.secondary) {
      const option = document.createElement('option'); option.value = choice.id; option.textContent = choice.label; boundary.append(option);
    }
    if (Array.from(boundary.options).some(o=>o.value===previous)) boundary.value = previous;
  }
  mode.addEventListener('change',updateBoundary); updateBoundary();
  const submit = document.createElement('button'); submit.className='secondary'; submit.type='submit';
  submit.dataset.label='Apply beaming'; submit.textContent=window.LiveSmithI18n?.t('Apply beaming') ?? 'Apply beaming'; element.append(submit);
  fields.button('Cancel',cancel,element);
  element.addEventListener('submit',event=>{
    event.preventDefault();
    const kind = mode.value as ScoreBeamChange['kind'];
    apply(kind === 'split-primary' || kind === 'split-secondary' ? {kind,beforeNoteId:boundary.value} : {kind});
  });
  return { element, focus: () => mode.focus() };
}
