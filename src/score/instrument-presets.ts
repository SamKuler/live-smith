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

/** General MIDI programs use the zero-based numbering of MIDI program-change events. */
export const SCORE_INSTRUMENT_PRESETS = [
  { id: 'piano', name: 'Piano', abbreviation: 'Pno.', group: 'Keyboards', clefs: ['treble', 'bass'], sound: 'keyboard.piano.grand', midiProgram: 0 },
  { id: 'guitar-tab', name: 'Guitar tablature', abbreviation: 'Gtr.', group: 'Plucked strings', clefs: ['tab'], sound: 'pluck.guitar.nylon-string', midiProgram: 24 },
  { id: 'drum-kit', name: 'Drum kit', abbreviation:'Dr.', group:'Percussion', clefs:['percussion'], drums:GM_DRUM_KIT },
  { id: 'flute', name: 'Flute', abbreviation: 'Fl.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.flutes.flute', midiProgram: 73 },
  { id: 'clarinet-bb', name: 'B♭ Clarinet', abbreviation: 'Cl.', group: 'Woodwinds', clefs: ['treble'], sound: 'wind.reed.clarinet.bflat', midiProgram: 71, transpose: { diatonic: -1, chromatic: -2 } },
  { id: 'horn-f', name: 'Horn in F', abbreviation: 'Hn.', group: 'Brass', clefs: ['treble'], sound: 'brass.french-horn', midiProgram: 60, transpose: { diatonic: -4, chromatic: -7 } },
  { id: 'violin', name: 'Violin', abbreviation: 'Vln.', group: 'Bowed strings', clefs: ['treble'], sound: 'strings.violin', midiProgram: 40 },
  { id: 'viola', name: 'Viola', abbreviation: 'Vla.', group: 'Bowed strings', clefs: ['alto'], sound: 'strings.viola', midiProgram: 41 },
  { id: 'cello', name: 'Cello', abbreviation: 'Vc.', group: 'Bowed strings', clefs: ['bass'], sound: 'strings.cello', midiProgram: 42 },
  { id: 'treble-staff', name: 'Treble staff', abbreviation: 'Tr.', group: 'Generic staves', clefs: ['treble'] },
  { id: 'bass-staff', name: 'Bass staff', abbreviation: 'Bs.', group: 'Generic staves', clefs: ['bass'] },
] as const;

export type ScoreInstrumentPresetId = typeof SCORE_INSTRUMENT_PRESETS[number]['id'];
export const SCORE_INSTRUMENT_PRESET_IDS: readonly ScoreInstrumentPresetId[] = SCORE_INSTRUMENT_PRESETS.map(preset => preset.id);
