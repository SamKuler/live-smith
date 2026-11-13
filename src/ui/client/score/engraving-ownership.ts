import type { OpenSheetMusicDisplay, VexFlowGraphicalNote, VexFlowMeasure } from 'opensheetmusicdisplay';

type VexNote = VexFlowGraphicalNote['vfnote'][0];
interface Drawable {
  draw(): unknown;
  getAttribute(name: string): string;
  getContext(): { openGroup(name: string, id: string): Node | undefined; closeGroup(): void };
}
interface Modifier extends Drawable { getNote(): VexNote; getIndex(): number }
interface Tie extends Drawable { first_note?: VexNote; last_note?: VexNote; first_indices: number[]; last_indices: number[] }
export interface EngravingGlyph {
  element: Element;
  heads: { note: VexNote; index: number }[];
  kind: 'modifier' | 'tie';
}

/** Capture ownership while VexFlow draws: its modifier containers and tie IDs are shared by chord heads. */
export function selectionEngraver(Engine: typeof OpenSheetMusicDisplay, glyphs: EngravingGlyph[]): typeof OpenSheetMusicDisplay {
  return class extends Engine {
    protected override createOrRefreshRenderBackend(pageWidth?: number) {
      super.createOrRefreshRenderBackend(pageWidth);
      const drawer = this.Drawer, drawSheet = drawer.drawSheet;
      drawer.drawSheet = function (sheet) {
        glyphs.length = 0;
        const restore: (() => void)[] = [], seen = new Set<Drawable>();
        function capture(drawable: Drawable, kind: EngravingGlyph['kind'], heads: EngravingGlyph['heads']) {
          if (seen.has(drawable)) return;
          seen.add(drawable);
          const draw = drawable.draw;
          drawable.draw = function () {
            const context = this.getContext(), group = context.openGroup(`score-${kind}`, this.getAttribute('id'));
            try {
              const result = draw.call(this);
              if (group instanceof Element) glyphs.push({ element: group, heads, kind });
              return result;
            } finally { context.closeGroup(); }
          };
          restore.push(() => { drawable.draw = draw; });
        }
        try {
          for (const staves of sheet.MeasureList) for (const measure of staves) {
            if (!measure) continue;
            for (const entry of measure.staffEntries) for (const voice of entry.graphicalVoiceEntries) for (const note of voice.notes) {
              const vex = (note as VexFlowGraphicalNote).vfnote?.[0] as (VexNote & { getModifiers(): Modifier[] }) | undefined;
              for (const modifier of vex?.getModifiers() ?? []) capture(modifier, 'modifier', [{ note: modifier.getNote(), index: modifier.getIndex() }]);
            }
            for (const tie of (measure as VexFlowMeasure).vfTies as unknown as Tie[]) {
              const heads = [
                ...(tie.first_note ? tie.first_indices.map(index => ({ note: tie.first_note!, index })) : []),
                ...(tie.last_note ? tie.last_indices.map(index => ({ note: tie.last_note!, index })) : []),
              ];
              capture(tie, 'tie', heads);
            }
          }
          return drawSheet.call(this, sheet);
        } catch (error) { glyphs.length = 0; throw error; }
        finally { for (const reset of restore) reset(); drawer.drawSheet = drawSheet; }
      };
    }
  };
}
