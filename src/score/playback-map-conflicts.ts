import type Fraction from 'fraction.js';

/** Changes with the same musical position and execution phase must agree on their value. */
export function playbackMapConflicts<T>() {
  const positions=new Map<string,{value:string;source:T}>();
  return (kind:string,at:Fraction,phase:number,traversal:number,value:string,source:T):T|undefined=>{
    const key=JSON.stringify([kind,at.toFraction(),phase,traversal]),prior=positions.get(key);
    if (prior && prior.value!==value) return prior.source;
    positions.set(key,{value,source});
    return undefined;
  };
}
