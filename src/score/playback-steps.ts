import { yieldToHost } from '../runtime/host.js';

export function finishPlayback<T>(steps:Generator<void,T>):T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

export async function yieldPlayback<T>(steps:Generator<void,T>, signal?:AbortSignal):Promise<T> {
  let step = steps.next();
  while (!step.done) {
    await yieldToHost(signal);
    step = steps.next();
  }
  return step.value;
}
