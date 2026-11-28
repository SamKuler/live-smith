import Fraction from 'fraction.js';
import type { GraphicalLyricEntry, GraphicalMeasure, GraphicalStaffEntry, OpenSheetMusicDisplay, StaffLine, VexFlowVoiceEntry } from 'opensheetmusicdisplay';
import type { ScoreEngravingSource } from './binding.js';

export interface LyricAddress { part: string; staff: number; voice: string; column: number; offset: string }
export const lyricAddressKey = (a: LyricAddress, verse: string) => JSON.stringify([a.part,a.staff,a.voice,a.column,a.offset,verse]);
interface Calculator {
  calculateMeasureXLayout(measures: GraphicalMeasure[]): number;
  calculateSingleStaffLineLyricsPosition(line: StaffLine, verses: string[]): GraphicalStaffEntry[];
  calculateLyricExtend(lyric: GraphicalLyricEntry): void;
  calculateSingleLyricWordWithUnderscore(line: StaffLine, start: number, end: number, y: number): void;
}
function entryOffset(entry: GraphicalStaffEntry) {
  const f = entry.relInMeasureTimestamp;
  return new Fraction(f.GetExpandedNumerator(),f.Denominator).mul(4).toFraction();
}
function x(entry: GraphicalStaffEntry) { return entry.parentMeasure.PositionAndShape.RelativePosition.x + entry.PositionAndShape.RelativePosition.x; }

/** Layout creates the staff lines afresh on each render. Draw explicit stops through OSMD's native lyric line primitive. */
export function installLyricExtends(engine: OpenSheetMusicDisplay, source: ScoreEngravingSource, unitInPixels: number) {
  const calculator = engine.GraphicSheet.GetCalculator as unknown as Calculator, original = calculator.calculateLyricExtend;
  const place = calculator.calculateSingleStaffLineLyricsPosition, rules = engine.EngravingRules;
  const baselines = new Map<StaffLine, Map<string,number>>();
  const measureWidth = calculator.calculateMeasureXLayout;
  type Tickable = VexFlowVoiceEntry['vfStaveNote'];
  const padding = new Map<Tickable, { pixels: number; restore(): void }>();
  function endpoint(lyric: GraphicalLyricEntry) {
    const entry = lyric.StaffEntryParent, measure = entry.parentMeasure, part = measure.ParentStaff.ParentInstrument.IdString;
    const voice = source.voices.get(part)?.get(lyric.LyricsEntry.Parent.ParentVoice.VoiceId);
    const stop = voice && source.lyricStops.get(lyricAddressKey({part, staff: measure.ParentStaff.Id, voice,
      column: measure.parentSourceMeasure.measureListIndex, offset: entryOffset(entry)}, lyric.LyricsEntry.VerseNumber))?.stop;
    if (!stop) return;
    const ends = (engine.GraphicSheet.MeasureList[stop.column] ?? []).filter(m => m?.ParentStaff === measure.ParentStaff)
      .flatMap(m => m.staffEntries).filter(e => entryOffset(e) === stop.offset &&
        e.graphicalVoiceEntries.some(v => v.parentVoiceEntry && source.voices.get(part)?.get(v.parentVoiceEntry.ParentVoice.VoiceId) === stop.voice));
    return ends.length === 1 ? ends[0] : undefined;
  }
  calculator.calculateMeasureXLayout = function(measures) {
    const width = measureWidth.call(this, measures), missing = new Map<Tickable, number>();
    for (const measure of measures) {
      if (!measure?.isVisible()) continue;
      for (const entry of measure.staffEntries) for (const lyric of entry.LyricsEntries) {
        const stop = endpoint(lyric);
        if (!stop) continue;
        // A later measure may start a new system. Reserve this segment up to the current barline.
        const right = stop.parentMeasure === measure ? stop.PositionAndShape.RelativePosition.x + stop.PositionAndShape.BorderMarginRight : width;
        const deficit = entry.PositionAndShape.RelativePosition.x + lyric.GraphicalLabel.PositionAndShape.BorderMarginRight + rules.HorizontalBetweenLyricsDistance - right;
        if (deficit <= 0) continue;
        const voice = entry.graphicalVoiceEntries.find(v => v.parentVoiceEntry === lyric.LyricsEntry.Parent) as VexFlowVoiceEntry | undefined;
        if (voice?.vfStaveNote) missing.set(voice.vfStaveNote, Math.max(missing.get(voice.vfStaveNote) ?? 0, deficit * unitInPixels));
      }
    }
    if (!missing.size) return width;
    // Feed missing right-side space to the same VexFlow formatter that aligns every staff in this column.
    for (const [note, pixels] of missing) {
      const existing = padding.get(note);
      if (existing) { existing.pixels += pixels; continue; }
      const original = note.getMetrics, own = Object.hasOwn(note, 'getMetrics');
      const constraint = { pixels, restore() { if (own) note.getMetrics = original; else Reflect.deleteProperty(note, 'getMetrics'); } };
      padding.set(note, constraint);
      note.getMetrics = function() {
        const metrics = original.call(this);
        return {...metrics, extraRightPx: metrics.extraRightPx + constraint.pixels};
      };
    }
    return measureWidth.call(this, measures);
  };
  let carried: Map<StaffLine,Set<string>> | undefined;
  function carriedVerses() {
    if (carried) return carried;
    carried = new Map();
    for (const {start,stop,verse} of source.lyricStops.values()) {
      if (start.column === stop.column) continue;
      for (const column of engine.GraphicSheet.MeasureList.slice(start.column,stop.column+1)) {
        const staffLine = column.find(m => m?.ParentStaff.ParentInstrument.IdString === start.part && m.ParentStaff.Id === start.staff)?.ParentStaffLine;
        if (!staffLine) continue;
        const verses = carried.get(staffLine) ?? new Set(); verses.add(verse); carried.set(staffLine,verses);
      }
    }
    return carried;
  }
  calculator.calculateSingleStaffLineLyricsPosition = function(line,verses) {
    const entries = place.call(this,line,verses), extra = carriedVerses().get(line);
    if (!extra) return entries;
    const lyrics = entries.flatMap(e => e.LyricsEntries), present = [...new Set(lyrics.map(l => l.LyricsEntry.VerseNumber))];
    if ([...extra].every(v => present.includes(v))) return entries;
    const rows = verses.filter(v => present.includes(v) || extra.has(v)), width = line.PositionAndShape.Size.width;
    const spacing = rules.LyricsHeight + rules.VerticalBetweenLyricsDistance;
    const base = lyrics.length ? Math.min(...lyrics.map(l=>l.VerseLineY)) :
      Math.max(rules.StaffHeight,line.SkyBottomLineCalculator.getBottomLineMaxInRange(0,width)+rules.LyricsYMarginToBottomLine) + spacing + rules.LyricsYOffsetToStaffHeight;
    const positions = new Map(rows.map((verse,i)=>[verse,base+i*spacing]));
    for (const lyric of lyrics) {
      const y = positions.get(lyric.LyricsEntry.VerseNumber)!;
      lyric.GraphicalLabel.PositionAndShape.RelativePosition.y += y - lyric.VerseLineY;
    }
    line.SkyBottomLineCalculator.updateBottomLineInRange(0,width,Math.max(...positions.values(),...lyrics.map(l=>l.VerseLineY+l.HeightBelowVerseLine)));
    baselines.set(line,positions);
    return entries;
  };
  calculator.calculateLyricExtend = function(lyric) {
    const start = lyric.StaffEntryParent, measure = start.parentMeasure, verse = lyric.LyricsEntry.VerseNumber;
    const end = endpoint(lyric);
    if (!end) return original.call(this,lyric);
    const lines = [...new Set(engine.GraphicSheet.MeasureList.slice(measure.parentSourceMeasure.measureListIndex,end.parentMeasure.parentSourceMeasure.measureListIndex+1)
      .flatMap(column => column.filter(m => m?.ParentStaff === measure.ParentStaff).map(m => m.ParentStaffLine)))];
    const first = lines.indexOf(measure.ParentStaffLine), last = lines.indexOf(end.parentMeasure.ParentStaffLine);
    if (first < 0 || first > last) return original.call(this,lyric);
    for (const [i,line] of lines.slice(first,last+1).entries()) {
      const measures = line.Measures.filter(m => !m.IsExtraGraphicalMeasure), firstEntry = measures.find(m => m.staffEntries.length)?.staffEntries[0];
      if (!firstEntry) continue;
      const right = measures.at(-1)!.PositionAndShape;
      const from = i === 0 ? x(start) + lyric.GraphicalLabel.PositionAndShape.BorderMarginRight : x(firstEntry);
      const to = first+i === last ? x(end) + end.PositionAndShape.BorderMarginRight : right.RelativePosition.x + right.Size.width;
      const row = i === 0 ? lyric : measures.flatMap(m => m.staffEntries.flatMap(e => e.LyricsEntries)).find(l => l.LyricsEntry.VerseNumber === verse);
      const y = (baselines.get(line)?.get(verse) ?? (row ?? lyric).VerseLineY) - lyric.GraphicalLabel.Label.fontHeight/4;
      if (to > from) this.calculateSingleLyricWordWithUnderscore(line,from,to,y);
    }
  };
  return () => {
    calculator.calculateMeasureXLayout = measureWidth;
    calculator.calculateLyricExtend = original; calculator.calculateSingleStaffLineLyricsPosition = place;
    for (const constraint of padding.values()) constraint.restore();
  };
}
