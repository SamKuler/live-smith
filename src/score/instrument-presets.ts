/** MIDI keys and conventional five-line drum notation for the new-kit preset. */
export const GM_DRUM_KIT = [
  {key:36, name:'Bass drum', displayStep:'F', displayOctave:4, notehead:'normal'},
  {key:38, name:'Acoustic snare', displayStep:'C', displayOctave:5, notehead:'normal'},
  {key:42, name:'Closed hi-hat', displayStep:'G', displayOctave:5, notehead:'x'},
  {key:46, name:'Open hi-hat', displayStep:'G', displayOctave:5, notehead:'circle-x'},
  {key:45, name:'Low tom', displayStep:'A', displayOctave:4, notehead:'normal'},
  {key:50, name:'High tom', displayStep:'E', displayOctave:5, notehead:'normal'},
  {key:49, name:'Crash cymbal', displayStep:'A', displayOctave:5, notehead:'x'},
  {key:51, name:'Ride cymbal', displayStep:'F', displayOctave:5, notehead:'x'},
] as const;

/** Zero-based GM programs. Intervals run from written to sounding pitch, including octaves. */
export const SCORE_INSTRUMENT_PRESETS = [
  { id: 'piano', name: 'Piano', abbreviation: 'Pno.', group: 'Keyboards', clefs: ['treble', 'bass'], sound: 'keyboard.piano.grand', midiProgram: 0 },
  { id: 'guitar-tab', name: 'Guitar tablature', abbreviation: 'Gtr.', group: 'Plucked strings', clefs: ['tab'], sound: 'pluck.guitar.nylon-string', midiProgram: 24 },
  { id: 'drum-kit', name: 'Drum kit', abbreviation:'Dr.', group:'Percussion', clefs:['percussion'], drums:GM_DRUM_KIT },
  { id: 'piccolo', name: 'Piccolo', abbreviation: 'Picc.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.flutes.flute.piccolo', midiProgram: 72, transpose: { diatonic: 7, chromatic: 12 } },
  { id: 'flute', name: 'Flute', abbreviation: 'Fl.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.flutes.flute', midiProgram: 73 },
  { id: 'oboe', name: 'Oboe', abbreviation: 'Ob.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.oboe', midiProgram: 68 },
  { id: 'english-horn-f', name: 'English Horn in F', abbreviation: 'E. Hn.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.english-horn', midiProgram: 69, transpose: { diatonic: -4, chromatic: -7 } },
  { id: 'clarinet-eb', name: 'E♭ Clarinet', abbreviation: 'E♭ Cl.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.clarinet.eflat', midiProgram: 71, transpose: { diatonic: 2, chromatic: 3 } },
  { id: 'clarinet-bb', name: 'B♭ Clarinet', abbreviation: 'Cl.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.clarinet.bflat', midiProgram: 71, transpose: { diatonic: -1, chromatic: -2 } },
  { id: 'clarinet-a', name: 'Clarinet in A', abbreviation: 'A Cl.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.clarinet.a', midiProgram: 71, transpose: { diatonic: -2, chromatic: -3 } },
  { id: 'bass-clarinet-bb', name: 'B♭ Bass Clarinet', abbreviation: 'B. Cl.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.clarinet.bass', midiProgram: 71, transpose: { diatonic: -8, chromatic: -14 } },
  { id: 'bassoon', name: 'Bassoon', abbreviation: 'Bsn.', group: 'Woodwinds', clefs: ['bass'], sound: 'wind.reed.bassoon', midiProgram: 70 },
  { id: 'soprano-saxophone', name: 'B♭ Soprano Saxophone', abbreviation: 'S. Sax.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.saxophone.soprano', midiProgram: 64, transpose: { diatonic: -1, chromatic: -2 } },
  { id: 'alto-saxophone', name: 'E♭ Alto Saxophone', abbreviation: 'A. Sax.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.saxophone.alto', midiProgram: 65, transpose: { diatonic: -5, chromatic: -9 } },
  { id: 'tenor-saxophone', name: 'B♭ Tenor Saxophone', abbreviation: 'T. Sax.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.saxophone.tenor', midiProgram: 66, transpose: { diatonic: -8, chromatic: -14 } },
  { id: 'baritone-saxophone', name: 'E♭ Baritone Saxophone', abbreviation: 'Bar. Sax.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.saxophone.baritone', midiProgram: 67, transpose: { diatonic: -12, chromatic: -21 } },
  { id: 'horn-f', name: 'Horn in F', abbreviation: 'Hn.', group: 'Brass', clefs: ['treble'], sound: 'brass.french-horn', midiProgram: 60, transpose: { diatonic: -4, chromatic: -7 } },
  { id: 'trumpet-bb', name: 'B♭ Trumpet', abbreviation: 'Tpt.', group: 'Brass', clefs: ['treble'], sound: 'brass.trumpet.bflat', midiProgram: 56, transpose: { diatonic: -1, chromatic: -2 } },
  { id: 'trombone', name: 'Trombone', abbreviation: 'Tbn.', group: 'Brass', clefs: ['bass'], sound: 'brass.trombone', midiProgram: 57 },
  { id: 'tuba', name: 'Tuba', abbreviation: 'Tba.', group: 'Brass', clefs: ['bass'], sound: 'brass.tuba', midiProgram: 58 },
  { id: 'violin', name: 'Violin', abbreviation: 'Vln.', group: 'Bowed strings', clefs: ['treble'], sound: 'strings.violin', midiProgram: 40 },
  { id: 'viola', name: 'Viola', abbreviation: 'Vla.', group: 'Bowed strings', clefs: ['alto'], sound: 'strings.viola', midiProgram: 41 },
  { id: 'cello', name: 'Cello', abbreviation: 'Vc.', group: 'Bowed strings', clefs: ['bass'], sound: 'strings.cello', midiProgram: 42 },
  { id: 'double-bass', name: 'Double Bass', abbreviation: 'Cb.', group: 'Bowed strings', clefs: ['bass'], sound: 'strings.contrabass', midiProgram: 43, transpose: { diatonic: -7, chromatic: -12 } },
  { id: 'treble-staff', name: 'Treble staff', abbreviation: 'Tr.', group: 'Generic staves', clefs: ['treble'] },
  { id: 'bass-staff', name: 'Bass staff', abbreviation: 'Bs.', group: 'Generic staves', clefs: ['bass'] },
] as const;

export type ScoreInstrumentPresetId = typeof SCORE_INSTRUMENT_PRESETS[number]['id'];
export const SCORE_INSTRUMENT_PRESET_IDS: readonly ScoreInstrumentPresetId[] = SCORE_INSTRUMENT_PRESETS.map(preset => preset.id);
