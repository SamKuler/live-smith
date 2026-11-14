import { readFileSync } from 'node:fs';
import { importScoreDocument } from '../../../src/score/document.js';
import { scorePerformanceView } from '../../../src/score/performance-groups.js';
import { parseMusicXml, serializeMusicXml, child, childElements, appendElement } from '../../../src/score/xml.js';

export type SourceContext = 'none' | 'note' | 'rounded' | 'direction' | 'conditional-direction' | 'pass' | 'cue' | 'independent';
export function sourceContextScore(mode: SourceContext) {
  const xml = parseMusicXml(readFileSync(new URL('./midi-export/ending-source-context.musicxml', import.meta.url), 'utf8'));
  const part = child(xml.documentElement!, 'part')!, measures = childElements(part, 'measure'), alternative = xml.getElementById('a')!;
  if (mode === 'none') { alternative.parentNode!.removeChild(child(measures[1]!, 'backup')!); alternative.parentNode!.removeChild(alternative); }
  else if (mode === 'rounded') alternative.setAttribute('dynamics', '0.1');
  else if (mode === 'direction' || mode === 'conditional-direction') {
    alternative.removeAttribute('dynamics'); appendElement(alternative, 'staff', '2'); appendElement(child(measures[0]!, 'attributes')!, 'staves', '2');
    const direction = xml.createElement('direction'); appendElement(appendElement(direction, 'direction-type'), 'words', 'piano'); appendElement(direction, 'staff', '2');
    const sound = appendElement(direction, 'sound'); sound.setAttribute('dynamics', '0'); if (mode === 'conditional-direction') sound.setAttribute('time-only', '1');
    alternative.parentNode!.insertBefore(direction, alternative);
  } else if (mode === 'pass') { alternative.removeAttribute('dynamics'); alternative.setAttribute('time-only', '3'); }
  else if (mode === 'cue') { alternative.removeAttribute('dynamics'); alternative.insertBefore(xml.createElement('cue'), child(alternative, 'pitch')!); }
  else if (mode === 'independent') for (const id of ['b', 'c']) { const note = xml.getElementById(id)!; note.removeChild(child(note, 'tie')!); }
  const score = scorePerformanceView(importScoreDocument(serializeMusicXml(xml)));
  score.groups.push({ id: 'target', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] });
  score.defaults = [{ partId: 'P', groupId: 'target' }];
  return score;
}
