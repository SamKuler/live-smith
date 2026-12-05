import { importScoreDocument } from '../../../src/score/document.js';

export function linkedStaffScore() {
  const head=(id:string,staff:number,edge:string)=>'<note id="'+id+'"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="'+edge+'"/><voice>2</voice><type>quarter</type><staff>'+staff+'</staff><notations><tied type="'+edge+'"/></notations></note>';
  return importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>'+head('attack',2,'start')+head('release',1,'stop')+'<forward><duration>2</duration></forward></measure></part></score-partwise>');
}
