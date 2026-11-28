export interface RepeatMark<T> {
  kind: 'forward'|'backward'|'ending'|'ending-end';
  at:number;
  origin:T;
}

/** Pair the written boundaries before applying playback counts or return-region policy. */
export function repeatStructure<T>(marks:Iterable<RepeatMark<T>>, last:number) {
  const forward:RepeatMark<T>[]=[], openEndings:RepeatMark<T>[]=[];
  const scopes:{id:string;start:number;end:number;extent:number;opening?:RepeatMark<T>;closing:RepeatMark<T>}[]=[];
  const endings:{start:number;end:number;opening:RepeatMark<T>;closing?:RepeatMark<T>;owner:string}[]=[];
  for (const mark of marks) {
    if (mark.kind==='forward') forward.push(mark);
    else if (mark.kind==='backward') {
      const opening=forward.pop();
      scopes.push({id:'repeat:'+scopes.length,start:opening?.at??0,end:mark.at,extent:mark.at,...(opening?{opening}:{}),closing:mark});
    } else if (mark.kind==='ending') openEndings.push(mark);
    else {
      const opening=openEndings.pop();
      if (opening) endings.push({start:opening.at,end:mark.at,opening,closing:mark,owner:''});
    }
  }
  for(const opening of openEndings) {
    const closing=scopes.filter(s=>s.end>=opening.at).sort((a,b)=>a.end-b.end)[0];
    endings.push({start:opening.at,end:closing?.end??last,opening,owner:''});
  }
  return {scopes,endings,forward};
}

export function consecutiveEndings(prior:{end:number},current:{start:number},intervalAt:(index:number)=>number) {
  return intervalAt(current.start)<=intervalAt(prior.end)+1;
}

export function bindRepeatEndings<E extends {start:number;end:number;owner:string}>(scopes:readonly {start:number;end:number;extent:number;id:string}[],
  endings:E[], intervalAt:(index:number)=>number, returnOwner:(ending:E)=>string|undefined) {
  endings.sort((a,b)=>a.start-b.start);
  for (const [i,ending] of endings.entries()) {
    const closing=scopes.filter(scope=>ending.start<=scope.end && scope.end<=ending.end).sort((a,b)=>b.start-a.start)[0];
    const prior=endings[i-1];
    const inherited=prior&&consecutiveEndings(prior,ending,intervalAt) ? prior.owner : undefined;
    ending.owner=closing?.id??inherited??returnOwner(ending)??'';
    const scope=scopes.find(scope=>scope.id===ending.owner);
    if (scope) scope.extent=Math.max(scope.extent,ending.end);
  }
}
