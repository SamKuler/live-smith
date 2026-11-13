import type { InstantaneousTempoExpression } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/VoiceData/Expressions/InstantaneousTempoExpression.js';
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

export interface TempoGlyph { element: Element; expression: InstantaneousTempoExpression }
interface TempoModifier { getCategory(): string; draw(stave: ReturnType<VexFlowMeasure['getVFStave']>, ...args: unknown[]): unknown }

/** Capture ownership while VexFlow draws: its modifier containers and tie IDs are shared by chord heads. */
export function selectionEngraver(Engine: typeof OpenSheetMusicDisplay, glyphs: EngravingGlyph[], tempos: TempoGlyph[] = []): typeof OpenSheetMusicDisplay {
  return class extends Engine {
    override render() {
      const calculator = this.GraphicSheet.GetCalculator as unknown as { createMetronomeMark(expression: InstantaneousTempoExpression): void };
      const create = calculator.createMetronomeMark, engine = this, restore: (() => void)[] = [];
      tempos.length = 0;
      calculator.createMetronomeMark = function(expression) {
        const index = expression.ParentMultiTempoExpression.SourceMeasureParent.measureListIndex;
        const modifiers = () => (engine.GraphicSheet.MeasureList[index] ?? []).flatMap(measure => (measure as VexFlowMeasure).getVFStave().getModifiers() as unknown as TempoModifier[]);
        const before = new Set(modifiers());
        create.call(this, expression);
        for (const modifier of modifiers().filter(value => !before.has(value) && value.getCategory() === 'stavetempo')) {
          const draw = modifier.draw;
          modifier.draw = function(stave, ...args) {
            const context = stave.getContext(), group = context.openGroup('score-tempo');
            try { const result = draw.call(this, stave, ...args); if (group instanceof Element) tempos.push({ element: group, expression }); return result; }
            finally { context.closeGroup(); }
          };
          restore.push(() => { modifier.draw = draw; });
        }
      };
      try { super.render(); } catch (error) { tempos.length = 0; throw error; }
      finally { calculator.createMetronomeMark = create; for (const reset of restore) reset(); }
    }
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
