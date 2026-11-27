import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export function beamFixture(name: string): string {
  return readFileSync(new URL('./cross-staff/' + name + '.musicxml', import.meta.url), 'utf8');
}

/** All coordinates come from the paths drawn by the SVG backend, including the stem ends. */
export function assertBeamGeometry(root: ParentNode, stemCount: number, beamCount: number) {
  function coordinates(selector: string) {
    return Array.from(root.querySelectorAll(selector), glyph => {
      const path = glyph.matches('path') ? glyph : glyph.querySelector('path');
      return path!.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number);
    });
  }
  const stems = coordinates('.vf-stem'), beams = coordinates('.vf-beam');
  assert.equal(stems.length, stemCount);
  assert.equal(beams.length, beamCount);
  for (const stem of stems) {
    const [x, y1, , y2] = stem as [number, number, number, number];
    const hits = beams.filter(p => Math.min(p[0]!, p[4]!) - 0.02 <= x && x <= Math.max(p[0]!, p[4]!) + 0.02);
    assert.ok(hits.includes(beams[0]!), 'the primary beam reaches every stem');
    for (const p of hits) {
      const t = (x - p[0]!) / (p[4]! - p[0]!);
      const top = p[1]! + t * (p[7]! - p[1]!);
      const bottom = p[3]! + t * (p[5]! - p[3]!);
      // SVG strokes reach half their 1.5-unit width beyond the path centerline.
      assert.ok(Math.max(y1, y2) + 0.8 >= Math.min(top, bottom) && Math.max(top, bottom) + 0.8 >= Math.min(y1, y2));
    }
  }
  return beams;
}
