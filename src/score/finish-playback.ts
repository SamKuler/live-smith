export function finishPlayback<T>(steps: Generator<void,T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}
