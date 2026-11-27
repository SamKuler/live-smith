import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';

/** Two independent eighth-note runs in a single written voice, serialized in interleaved staff order. */
export async function authorCrossStaffCues(smallOrdinary: boolean) {
  function eighth(id: string, staff: number, cue: boolean) {
    const size = smallOrdinary && !cue ? ' size="cue"' : '';
    return '<note id="'+id+'">'+(cue ? '<cue/>' : '')+'<pitch><step>'+(cue ? 'G' : 'C')+'</step><octave>'+
      (staff === 1 ? 5 : 3)+'</octave></pitch><duration>4</duration><voice>keys</voice><type'+size+'>eighth</type><stem>'+
      (staff === 1 ? 'down' : 'up')+'</stem><staff>'+staff+'</staff></note>';
  }
  const grace = '<note id="g"><grace/><pitch><step>B</step><octave>4</octave></pitch><voice>keys</voice><type>eighth</type><staff>1</staff></note>';
  const backup = '<backup><duration>4</duration></backup>';
  const source = importScoreDocument('<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>'+
    '<part id="P"><measure number="1"><attributes><divisions>8</divisions><time><beats>1</beats><beat-type>4</beat-type></time><staves>2</staves>'+
    '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>'+
    grace+eighth('n0',1,false)+backup+eighth('q0',2,true)+eighth('n1',2,false)+backup+eighth('q1',1,true)+'</measure></part></score-partwise>');
  const editor = await createScoreEditor(source);
  await editor.apply([{type:'set-beaming', noteIds:['n0','n1'], change:{kind:'group'}}], 0);
  const ordinary = editor.documentView().xml;
  await editor.apply([{type:'set-beaming', noteIds:['q0','q1'], change:{kind:'group'}}], 1);
  return {source, ordinary, editor};
}
