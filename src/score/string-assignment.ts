/** Independent overlap components choose distinct strings in caller preference order. */
export function assignStrings(candidates: readonly (readonly number[])[], neighbors: readonly (readonly number[])[]): { chosen: Map<number, number> } | { blocked: number[] } {
  const chosen = new Map<number, number>(), visited = new Set<number>();
  for (let root = 0; root < candidates.length; root++) {
    if (visited.has(root)) continue;
    const component = [root]; visited.add(root);
    for (let i = 0; i < component.length; i++) for (const next of neighbors[component[i]!]!) if (!visited.has(next)) { visited.add(next); component.push(next); }
    component.sort((a, b) => candidates[a]!.length - candidates[b]!.length || neighbors[b]!.length - neighbors[a]!.length);
    const cursor = component.map(() => 0);
    const available = (id: number, string: number) => neighbors[id]!.every(peer => chosen.get(peer) !== string);
    let depth = 0;
    while (depth < component.length) {
      const id = component[depth]!, options = candidates[id]!;
      let found = false;
      while (cursor[depth]! < options.length) {
        const string = options[cursor[depth]!]!; cursor[depth]!++;
        if (!available(id, string)) continue;
        chosen.set(id, string);
        if (component.slice(depth + 1).every(next => candidates[next]!.some(option => available(next, option)))) { found = true; break; }
        chosen.delete(id);
      }
      if (found) { depth++; if (depth < component.length) cursor[depth] = 0; }
      else {
        chosen.delete(id); cursor[depth] = 0; depth--;
        if (depth < 0) return { blocked: component };
        chosen.delete(component[depth]!);
      }
    }
  }
  return { chosen };
}
