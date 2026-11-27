import { yieldToHost } from '../runtime/host.js';

export { finishPlayback } from './finish-playback.js';

export async function yieldPlayback<T>(steps:Generator<void,T>, signal?:AbortSignal):Promise<T> {
  let step = steps.next();
  while (!step.done) {
    await yieldToHost(signal);
    step = steps.next();
  }
  return step.value;
}
