import type { ScoreLayout } from './types.js';

export type LayoutScope=Pick<ScoreLayout,'partIds'|'partSelections'>;
type Check=(scope:LayoutScope)=>void;

/** Aliases may arrive before or after their shared native edit executes. */
export function aliasLayoutScopes(first:LayoutScope) {
  const scopes=[first], checks:Check[]=[];
  return {
    add(scope:LayoutScope) { for (const check of checks) check(scope); scopes.push(scope); },
    observe(check:Check) { for (const scope of scopes) check(scope); checks.push(check); },
  };
}
export type EditScope=LayoutScope|ReturnType<typeof aliasLayoutScopes>;
/** One shared duration command can collect independently requested sustains from several lanes. */
export type DurationMemberScopes=Map<string,ReturnType<typeof aliasLayoutScopes>>;

export function checkEditScope(scope:EditScope,check:Check) {
  if ('observe' in scope) scope.observe(check);
  else check(scope);
}
