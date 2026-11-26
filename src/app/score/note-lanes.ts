import type { ClipScoreSource } from '../../score/types.js';

/** Live keeps one note per pitch and onset in a Clip; separate each coincident occurrence. */
export function splitLiveNoteLanes(notes:readonly ClipScoreSource[]):ClipScoreSource[][] {
  const groups=new Map<string,ClipScoreSource[]>();
  for(const note of notes) {
    const key=JSON.stringify([note.pitch,note.startTime]),group=groups.get(key)??[];
    group.push(note);groups.set(key,group);
  }
  const lanes:ClipScoreSource[][]=[[]];
  for(const group of groups.values()) {
    group.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    group.forEach((note,index)=>(lanes[index]??=[]).push(note));
  }
  return lanes;
}
