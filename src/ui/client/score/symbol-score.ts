import type { WrittenDuration } from '../../../score/types.js';
import { durationBeats } from '../../../score/rhythm-time.js';

/** Small valid scores let the shared engraver supply notation artwork. */
export function symbolScore(content: string, attributes = '<clef><sign>G</sign><line>2</line></clef>'): string {
  return `<score-partwise version="4.0"><part-list><score-part id="P"><part-name/></score-part></part-list><part id="P"><measure number="1" implicit="yes"><attributes><divisions>1024</divisions>${attributes}</attributes>${content}</measure></part></score-partwise>`;
}
export function symbolNote(duration: WrittenDuration = { value: 'quarter', dots: 0 }, content = '<pitch><step>B</step><octave>4</octave></pitch>', notation = ''): string {
  return `<note>${content}<duration>${durationBeats(duration).mul(1024).toFraction()}</duration><type>${duration.value}</type>${'<dot/>'.repeat(duration.dots)}${notation}</note>`;
}
