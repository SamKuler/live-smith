import { uiMessage } from '../../../i18n/ui-message.js';
import type { indexMusicXml } from '../../../score/index.js';
import { printedBeat } from '../../../score/position-label.js';
import { planRhythmScale } from '../../../score/rhythm-scale.js';
import { ScoreError, type ScoreRhythmScale } from '../../../score/types.js';
import { formatScoreMessage as localize, scorePartLabel } from './labels.js';
import { createScorePropertyFields } from './property-fields.js';

export function createRhythmScaleProperties(index: ReturnType<typeof indexMusicXml>, noteIds: readonly string[],
  onSubmit: () => void, onCancel: () => void) {
  const element = document.createElement('div'); element.className = 'score-annotation-properties score-rhythm-scale';
  const fields = createScorePropertyFields(element, 'scale-rhythm');
  const ratio = fields.select('factor', [['double', '2×'], ['half', '½×']], 'double', 'Scale rhythm', element, false);
  const preview = document.createElement('output'); element.append(preview);
  const actions = document.createElement('div'); actions.className = 'score-property-group'; element.append(actions);
  const apply = fields.button('Apply', onSubmit, actions); fields.button('Cancel', onCancel, actions);
  let busy = false, blocked = false;
  function command(): ScoreRhythmScale {
    return { type: 'scale-rhythm', factor: ratio.value === 'half' ? 'half' : 'double', noteIds: [...noteIds] };
  }
  function update() {
    const lines: string[] = [];
    try {
      planRhythmScale(index, command(), undefined, ({ start, end, targetEnd, lanes }, clock) => {
        for (const lane of lanes) {
          const position = (at: typeof start) => {
            let target = clock.locate(lane.partId, at);
            if (target.kind === 'gap') target = clock.locate(lane.partId, at, 'end');
            return target.kind === 'measure' ? printedBeat(index, { ...lane, measureIndex: target.measure.measureIndex, offset: target.offset.toFraction() })
              : uiMessage('Score quarter beat {beat}', { beat: at.add(1).toFraction() });
          };
          const name = localize(uiMessage('{part} · staff {staff} · voice {voice}', {
            part: scorePartLabel(index.view.parts, lane.partId), staff: lane.staff, voice: lane.voice
          }));
          lines.push(name + ' · ' + localize(uiMessage('Start {start} · End {end} → {target}', {
            start: position(start), end: position(end), target: position(targetEnd)
          })));
        }
      });
      blocked = false;
    } catch (reason) {
      lines.push(localize(reason instanceof ScoreError ? reason.displayMessage : 'The score could not be updated. Try again.'));
      blocked = true;
    }
    preview.textContent = lines.join('\n');
    apply.disabled = busy || blocked;
  }
  ratio.addEventListener('change', update); update();
  return {
    element, command() { if (blocked) throw new Error(preview.textContent!); return command(); },
    focus: () => ratio.focus(), dispose: () => element.remove(), translate: update,
    setBusy(value: boolean) { busy = value; for (const control of fields.controls) control.disabled = value; apply.disabled = value || blocked; }
  };
}
