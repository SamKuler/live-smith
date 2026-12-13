import assert from 'node:assert/strict';
import test from 'node:test';
import { captureScorePassage } from '../../src/score/clipboard-fragment.js';
import { parseScoreClipboard } from '../../src/score/clipboard-validation.js';
import { importScoreDocument } from '../../src/score/document.js';
import { indexMusicXml } from '../../src/score/index.js';
import { passagePartXml } from '../../src/score/passage-part.js';
import { measureTimeline } from '../../src/score/measure-timeline.js';
import { markedTuplets } from '../../src/score/rhythm-tuplets.js';
import { hasBeamFlag } from '../../src/score/beam-flags.js';
import { beamGroups } from '../../src/score/rhythm-beams.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { validatePassageNotation } from '../../src/score/passage-notation.js';
import { child, childElements, childText, parseMusicXml } from '../../src/score/xml.js';
import { prepareScoreEngraving } from '../../src/ui/client/score/binding.js';
import { passagePreviewXml } from './support/passage-preview.js';

const bar = (number: string, body: string) => `<measure number="${number}">${body}</measure>`;
const pitch = (id: string, step: string, extra = '', chord = false) =>
  `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>upper</voice><type>quarter</type>${extra}</note>`;
const score = (bars: string) =>
  `<score-partwise xmlns:x="urn:private"><part-list><score-part id="K"><part-name>Strings</part-name></score-part></part-list><part id="K">${bars}</part></score-partwise>`;
const attrs =
  '<attributes><divisions>1</divisions><key><fifths>-3</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>C</sign><line>4</line><clef-octave-change>-1</clef-octave-change></clef><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>';
const forward = (n: number) => `<forward><duration>${n}</duration></forward>`;

test('passage engraving follows the written beat, selected voice and visible, native runs of a compound direction', () => {
  const printed =
    '<direction id="source-mark" placement="above" directive="yes">' +
    '<direction-type><words font-style="italic" color="url(#private)" x:address="hidden">dol<![CDATA[ce]]><x:data>hidden</x:data></words>' +
    '<words id="excluded">desk only</words><words print-object="no">hidden</words></direction-type>' +
    '<direction-type><rehearsal relative-x="-5" relative-y="12.5" enclosure="circle" color="#334455">A</rehearsal>' +
    '<rehearsal font-weight="normal">2</rehearsal></direction-type>' +
    '<direction-type><metronome parentheses="yes"><beat-unit>eighth</beat-unit><beat-unit-dot/><per-minute>90.5<x:data>hidden</x:data></per-minute></metronome></direction-type>' +
    '<direction-type><metronome><beat-unit>half</beat-unit><beat-unit>quarter</beat-unit></metronome></direction-type>' +
    '<direction-type><dynamics><sfzp/><other-dynamics>sub.<x:data>hidden</x:data></other-dynamics><x:f/></dynamics></direction-type>' +
    '<direction-type><pedal type="start"/></direction-type>' +
    '<offset>1</offset><voice>upper</voice><staff>1</staff>' +
    '<sound tempo="75" dynamics="98"><offset>2</offset></sound><listening><offset>1</offset></listening></direction>';
  const source = importScoreDocument(score(
    bar('1', attrs + forward(4)) +
    bar('2', forward(1) + '<attributes><divisions>3</divisions></attributes>' + printed +
      '<direction><direction-type><words>other line</words></direction-type><voice>lower</voice></direction>' +
      pitch('keep', 'D').replace('<duration>1', '<duration>3') + forward(6))
  ));
  const xml = captureScorePassage(source, ['keep'], 'keep', { hiddenWords: [{ annotationId: 'excluded' }] }).notation()!;
  assert.ok(validatePassageNotation(xml));
  const engraving = prepareScoreEngraving(xml, false, true);
  const [direction] = engraving.index.directions;
  assert.equal(engraving.index.directions.length, 1);
  assert.deepEqual(direction!.position, { partId: 'part-1', measureIndex: 0, offset: '4/3', staff: 1, voice: 'upper' });
  assert.deepEqual([direction!.placement, direction!.hasSound, direction!.hasListening, direction!.otherTypes], ['above', false, false, []]);
  const display = engraving.renderIndex.annotations;
  assert.deepEqual(display.map(a => [a.kind, a.at]), ['words','rehearsal','rehearsal','tempo','dynamics'].map(kind => [kind,'4/3']));
  assert.deepEqual(display.flatMap(a => a.kind === 'words' ? [a.text] : []), ['dolce']);
  assert.deepEqual(display.find(a => a.kind === 'tempo')?.value, { beat: { value: 'eighth', dots: 1 }, perMinute: '90.5' });
  assert.deepEqual(display.find(a => a.kind === 'dynamics')?.marks, [{ symbol: 'sfzp' }, { text: 'sub.' }]);
  const mark = engraving.rehearsalMarks.get(0)![0]!;
  assert.deepEqual([mark.dx, mark.dy, mark.runs.map(r => [r.text, r.weight, r.enclosure, r.color])], [
    -0.5, 1.25, [['A', 'bold', 'circle', '#334455'], ['2', 'normal', 'circle', '#334455']]
  ]);
  const doc = parseMusicXml(xml, true), words = doc.getElementsByTagName('words')[0]!;
  assert.equal(words.getAttribute('font-style'), 'italic');
  assert.equal(words.hasAttribute('color'), false);
  assert.equal(doc.getElementsByTagNameNS('urn:private', '*').length, 0);
  assert.equal(doc.getElementById('source-mark'), null);
  assert.deepEqual(engraving.renderIndex.notes.map(n => [n.at, n.duration]), [['1', '1']]);
});

test('an ending hairpin survives a cut at the next downbeat without adding an extra measure', () => {
  const wedge = (kind: string) => '<direction placement="below"><direction-type><wedge number="3" type="' + kind +
    '" line-type="dashed"/></direction-type><voice>upper</voice></direction>';
  const source = importScoreDocument(score(
    bar('5', attrs + forward(2) + wedge('crescendo') + pitch('left', 'E') + wedge('continue') + pitch('right', 'F')) +
    bar('6', wedge('stop') + pitch('other', 'G'))
  ));
  const shown = (ids: string[]) => {
    const xml = captureScorePassage(source, ids, ids[0]!).notation()!;
    assert.ok(validatePassageNotation(xml));
    return prepareScoreEngraving(xml, false, true).renderIndex;
  };
  const full = shown(['left', 'right']), span = full.annotations.find(a => a.kind === 'wedge');
  assert.ok(span?.kind === 'wedge');
  assert.equal(full.parts[0]!.measures.length, 1);
  assert.deepEqual([span.number, span.shape, span.placement], [3, 'crescendo', 'below']);
  assert.deepEqual(span.endpoints.map(e => [e.type, e.at]), [['crescendo','2'],['continue','3'],['stop','4']]);
  assert.equal(shown(['right']).directions.length, 0);
});

test('a filtered part receives the common tempo and rehearsal while the original staff keeps its private directions', () => {
  const mark = (body: string) => `<direction><direction-type>${body}</direction-type><offset>1</offset></direction>`;
  const source = importScoreDocument(
    '<score-partwise><part-list><score-part id="A"><part-name>A</part-name></score-part><score-part id="B"><part-name>B</part-name></score-part></part-list>' +
    '<part id="A">' + bar('1', attrs.replace('<divisions>1', '<divisions>2') +
      mark('<words>bow</words>') + mark('<dynamics><f/></dynamics>') + mark('<rehearsal>R</rehearsal>') +
      mark('<metronome><beat-unit>quarter</beat-unit><per-minute>112</per-minute></metronome>') +
      pitch('a', 'D').replace('<duration>1', '<duration>2')) + '</part>' +
    '<part id="B">' + bar('1', attrs + '<direction><direction-type><words>breath</words></direction-type></direction>' +
      pitch('b', 'E')) + '</part></score-partwise>'
  );
  const xml = captureScorePassage(source, ['a', 'b'], 'a').notation()!;
  const index = prepareScoreEngraving(passagePartXml(xml, 'part-2')!, false, true).renderIndex;
  assert.deepEqual(index.annotations.map(a => [a.kind, a.at, 'text' in a ? a.text : a.kind === 'tempo' && a.value?.perMinute]).sort(),
    [['rehearsal', '1/2', 'R'], ['tempo', '1/2', '112'], ['words', '0', 'breath']]);
  assert.deepEqual(index.notes.map(n => [n.pitch?.step, n.at, n.duration]), [['E', '0', '1']]);
});

test('a native passage retains the selected chord members and their real bar positions across a silent bar', () => {
  const source = importScoreDocument(
    score(
      bar('41', attrs + forward(4)) +
        bar(
          '42',
          forward(1) +
            pitch('leader', 'C') +
            pitch(
              'keep',
              'E',
              '<notations><slur type="start"/></notations><lyric><text>hold</text></lyric><play><other-play type="route">private</other-play></play><x:payload>private</x:payload>',
              true
            ) +
            pitch('top', 'G', '', true) +
            forward(2) +
            '<direction><direction-type><words>private</words></direction-type></direction>'
        ) +
        bar('43', pitch('excluded', 'B') + forward(3)) +
        bar(
          '44',
          forward(2) +
            '<note id="rest"><rest/><duration>1</duration><voice>lower</voice><type>quarter</type></note>' +
            pitch('release', 'C', '<notations><slur type="stop"/></notations>')
        )
    )
  );
  const original = JSON.stringify(source),
    capture = captureScorePassage(source, ['keep', 'top', 'release', 'rest'], 'top');
  const xml = capture.notation()!;
  assert.ok(validatePassageNotation(xml));
  const native = parseMusicXml(xml, true),
    { view, notes } = indexMusicXml(native);
  assert.deepEqual(
    view.parts[0]!.measures.map((m) => [m.number, m.duration]),
    [
      ['42', '4'],
      ['43', '4'],
      ['44', '4']
    ]
  );
  assert.deepEqual(
    view.notes.map((n) => [n.kind, n.at, n.duration, n.chord, n.pitch?.step, n.voice]),
    [
      ['pitched', '1', '1', false, 'E', 'upper'],
      ['pitched', '1', '1', true, 'G', 'upper'],
      ['rest', '10', '1', false, undefined, 'lower'],
      ['pitched', '11', '1', false, 'C', 'upper']
    ]
  );
  const first = [...notes.values()][0]!;
  assert.equal(first.transpose, -2);
  const setup = native.getElementsByTagName('attributes').item(0)!;
  assert.equal(childText(child(setup, 'clef')!, 'line'), '4');
  assert.equal(childText(child(setup, 'clef')!, 'clef-octave-change'), '-1');
  assert.equal(childText(child(setup, 'key')!, 'fifths'), '-3');
  assert.equal(childText(child(setup, 'time')!, 'beats'), '4');
  assert.deepEqual(
    Array.from(native.getElementsByTagName('slur')).map((s) => s.getAttribute('type')),
    ['start', 'stop']
  );
  assert.equal(native.getElementsByTagName('text')[0]!.textContent, 'hold');
  assert.equal(
    native.getElementsByTagName('play').length +
      native.getElementsByTagName('direction').length +
      native.getElementsByTagNameNS('urn:private', '*').length,
    0
  );
  assert.equal(prepareScoreEngraving(xml, false, true).renderIndex.notes.filter((n) => n.kind === 'rest').length, 1);
  const content = parseScoreClipboard(capture.text);
  assert.deepEqual(new Set(view.notes.map((n) => n.id)), new Set(content.events.flatMap((e) => e.segments.map((n) => n.id))));
  assert.equal(JSON.stringify(source), original);
});

test('the first attributes block carries the actual mixed staff setup, inherited tuning and capo', () => {
  const setup = attrs
    .replace('<clef>', '<staves>2</staves><clef number="1">')
    .replace(
      '</clef>',
      '</clef><clef number="2"><sign>TAB</sign><line>4</line></clef><staff-details number="2"><staff-lines>4</staff-lines>' +
        ['D', 'A', 'D', 'F']
          .map(
            (step, i) =>
              `<staff-tuning line="${i + 1}"><tuning-step>${step}</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>`
          )
          .join('') +
        '<capo>2</capo></staff-details>'
    );
  const source = importScoreDocument(
    score(
      bar('3', setup + forward(4)) +
        bar(
          '4',
          pitch('staff', 'D', '<staff>1</staff>') +
            '<backup><duration>1</duration></backup>' +
            pitch(
              'tab',
              'D',
              '<staff>2</staff><notations><technical><string>2</string><fret>5</fret></technical></notations>'
            ).replace('upper', 'tab-voice')
        )
    )
  );
  const xml = captureScorePassage(source, ['staff', 'tab'], 'tab').notation()!,
    doc = parseMusicXml(xml),
    first = doc.getElementsByTagName('attributes')[0]!;
  const details = child(first, 'staff-details')!;
  assert.equal(childText(first, 'staves'), '2');
  assert.deepEqual(
    childElements(first, 'clef').map((c) => [c.getAttribute('number'), childText(c, 'sign'), childText(c, 'line')]),
    [
      ['1', 'C', '4'],
      ['2', 'TAB', '4']
    ]
  );
  assert.deepEqual(
    childElements(details, 'staff-tuning').map((t) => childText(t, 'tuning-step')),
    ['D', 'A', 'D', 'F']
  );
  assert.equal(childText(details, 'capo'), '2');
  assert.deepEqual(
    indexMusicXml(doc).view.notes.map((n) => [n.staff, n.tab]),
    [
      [1, undefined],
      [2, { string: 2, fret: 5 }]
    ]
  );
  assert.ok(validatePassageNotation(xml));
  assert.ok(!validatePassageNotation(xml.replace('</part>', '<direction/> </part>')));
});

test('complete tied chains and written percussion survive independently of MIDI routing', () => {
  const doc = importScoreDocument(passagePreviewXml.replace('<midi-unpitched>43</midi-unpitched>', ''));
  const tie = parseMusicXml(captureScorePassage(doc, ['b'], 'b').notation()!);
  assert.deepEqual(
    indexMusicXml(tie).view.notes.map((n) => [n.pitch?.step, n.at, n.duration]),
    [
      ['C', '1', '2'],
      ['C', '3', '1/2']
    ]
  );
  const drum = parseMusicXml(captureScorePassage(doc, ['h'], 'h').notation()!);
  assert.equal(childText(drum.getElementsByTagName('unpitched')[0]!, 'display-step'), 'G');
  assert.equal(drum.getElementsByTagName('notehead')[0]!.textContent, 'x');
  assert.equal(drum.getElementsByTagName('instrument-name')[0]!.textContent, 'Hi-hat');
  assert.equal(
    drum.getElementsByTagName('instrument')[0]!.getAttribute('id'),
    drum.getElementsByTagName('score-instrument')[0]!.getAttribute('id')
  );
  assert.equal(drum.getElementsByTagName('midi-instrument').length, 0);
});

test('two distant notes retain the complete clipboard without opening an oversized notation display', () => {
  const doc = importScoreDocument(
    score(
      bar('1', attrs + pitch('a', 'C') + forward(3)) +
        Array.from({ length: 40 }, (_, i) => bar(String(i + 2), forward(4))).join('') +
        bar('42', pitch('b', 'D'))
    )
  );
  const saved = captureScorePassage(doc, ['a', 'b'], 'a');
  assert.equal(saved.notation(), undefined);
  assert.equal(parseScoreClipboard(saved.text).events.length, 2);
});

test('a mid-measure declaration and written microtone survive a partial slur selection', () => {
  const source = importScoreDocument(
    score(
      bar(
        '12',
        attrs +
          pitch('start', 'C', '<notations><slur type="start" number="2"/></notations>') +
          '<attributes><key><fifths>1</fifths></key><clef><sign>F</sign><line>3</line></clef></attributes>' +
          pitch(
            'micro',
            'D',
            '<accidental>quarter-sharp</accidental><notations><slur type="stop" number="2"/></notations>'
          ).replace('<step>D</step>', '<step>D</step><alter>0.5</alter>')
      )
    )
  );
  const xml = captureScorePassage(source, ['micro'], 'micro').notation()!;
  const doc = parseMusicXml(xml, true),
    index = indexMusicXml(doc),
    note = index.view.notes[0]!;
  assert.deepEqual([note.at, note.pitch?.alter, note.midiPitch], ['1', 0.5, 60.5]);
  assert.equal(doc.getElementsByTagName('slur').length, 0);
  assert.deepEqual(
    Array.from(doc.getElementsByTagName('clef')).map((c) => [childText(c, 'sign'), childText(c, 'line')]),
    [
      ['C', '4'],
      ['F', '3']
    ]
  );
  assert.deepEqual(
    Array.from(doc.getElementsByTagName('fifths')).map((n) => n.textContent),
    ['-3', '1']
  );
  assert.ok(validatePassageNotation(xml));
});

test('an interior meter change consumes a column on every visible staff', () => {
  const names = ['A', 'B', 'C'],
    declarations = names.map((id) => `<score-part id="${id}"><part-name>${id}</part-name></score-part>`).join('');
  function capture(changes: number) {
    const change = forward(1) + '<attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes>';
    const parts = names
      .map(
        (id, i) =>
          `<part id="${id}">${bar('1', attrs + pitch('note-' + id, 'D') + (i === 0 ? change.repeat(changes) + forward(1) : forward(changes + 1)))}</part>`
      )
      .join('');
    const source = importScoreDocument(`<score-partwise><part-list>${declarations}</part-list>${parts}</score-partwise>`);
    return captureScorePassage(
      source,
      names.map((id) => 'note-' + id),
      'note-A'
    );
  }
  assert.ok(capture(19).notation());
  const dense = capture(22);
  assert.equal(dense.notation(), undefined);
  assert.equal(parseScoreClipboard(dense.text).events.length, 3);
});

test('written beams keep only source neighbours and the promoted chord carrier inherits their levels', async () => {
  const b = (v: string) => '<beam>' + v + '</beam>';
  const p = (id: string, mark: string, chord = false) => pitch(id, 'C', mark, chord).replace('quarter', 'eighth');
  const source = importScoreDocument(
    score(
      bar(
        '1',
        attrs.replace('<divisions>1', '<divisions>2') +
          p('a', b('begin')) +
          p('ap', '', true) +
          p('b', b('end')) +
          p('c', b('begin')) +
          p('d', b('end'))
      )
    )
  );
  const partial = captureScorePassage(source, ['ap', 'd'], 'ap');
  const ix = (xml: string) => indexMusicXml(parseMusicXml(xml, true));
  const cut = ix(partial.notation()!);
  assert.deepEqual(
    [...cut.notes.values()].map((n) => [n.view.at, hasBeamFlag(n.element)]),
    [
      ['0', true],
      ['3/2', true]
    ]
  );
  assert.equal(beamGroups([...cut.notes.values()]).length, 0);
  const retained = ix(captureScorePassage(source, ['ap', 'b', 'c', 'd'], 'ap').notation()!);
  assert.deepEqual(
    beamGroups([...retained.notes.values()]).map((g) => g.members.map((n) => n.view.at)),
    [
      ['0', '1/2'],
      ['1', '3/2']
    ]
  );
  const target = importScoreDocument(score(bar('1', attrs + forward(4))));
  const pasted = await (
    await createScoreEditor(target)
  ).pasteClipboard(partial.text, { partId: 'K', staff: 1, voice: 'upper', measureIndex: 0, offset: '0' }, undefined, 0);
  assert.equal(beamGroups([...ix(pasted.document.xml).notes.values()]).length, 0);
});

test('partial tuplet brackets keep their native time ratios and full adjacent groups retain distinct endpoints', async () => {
  const ratio = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const source = importScoreDocument(
    score(
      bar(
        '1',
        attrs.replace('<divisions>1', '<divisions>3') +
          ids
            .map((id, i) =>
              pitch(
                id,
                'C',
                ratio +
                  (i % 3 === 1
                    ? ''
                    : '<notations><tuplet number="1" bracket="yes" type="' + (i % 3 === 0 ? 'start' : 'stop') + '"/></notations>')
              ).replace('quarter', 'eighth')
            )
            .join('')
      )
    )
  );
  const groups = (xml: string) =>
    [...markedTuplets(indexMusicXml(parseMusicXml(xml, true)).notes.values()).values()].map((g) => g.notes.map((n) => n.view.at));
  const cut = captureScorePassage(source, ['a', 'f'], 'a');
  assert.equal(cut.notation(), undefined);
  assert.deepEqual(
    parseScoreClipboard(cut.text).events.map((e) => [e.segments[0]!.at, e.segments[0]!.duration, e.tuplet?.complete]),
    [
      ['0', '1/3', false],
      ['5/3', '1/3', false]
    ]
  );
  const unnumbered = importScoreDocument(source.xml.replaceAll('bracket="yes"', 'bracket="no" show-number="none"'));
  const display = captureScorePassage(unnumbered, ['a', 'f'], 'a').notation()!;
  assert.equal(parseMusicXml(display, true).getElementsByTagName('tuplet').length, 0);
  const full = captureScorePassage(source, ids, 'a').notation()!;
  assert.ok(validatePassageNotation(full));
  const originalGroups = [
    ['0', '1/3', '2/3'],
    ['1', '4/3', '5/3']
  ];
  assert.deepEqual(groups(full), originalGroups);
  const pasted = await (
    await createScoreEditor(source)
  ).pasteClipboard(cut.text, { partId: 'K', staff: 1, voice: 'upper', measureIndex: 0, offset: '0' }, undefined, 0);
  assert.deepEqual(groups(pasted.document.xml), originalGroups);
});

test('pickup spans remain native and a standalone part must preserve the following common bar start', () => {
  const make = (body: string) => '<measure number="0" implicit="yes">' + body + '</measure>';
  const a = make(attrs + pitch('a', 'C')) + bar('1', pitch('b', 'G') + forward(3));
  const b = make(attrs + pitch('x', 'E') + forward(3)) + bar('1', pitch('y', 'A') + forward(3));
  const source = importScoreDocument(
    '<score-partwise><part-list><score-part id="A"><part-name>A</part-name></score-part><score-part id="B"><part-name>B</part-name></score-part></part-list><part id="A">' +
      a +
      '</part><part id="B">' +
      b +
      '</part></score-partwise>'
  );
  const saved = (ids: string[]) => captureScorePassage(source, ids, 'a');
  const sole = saved(['a']).notation()!;
  assert.equal(indexMusicXml(parseMusicXml(sole, true)).measures[0]!.span.toFraction(), '1');
  const missing = saved(['a', 'b']);
  assert.equal(missing.notation(), undefined);
  assert.equal(parseScoreClipboard(missing.text).events.length, 2);
  const both = saved(['a', 'b', 'x', 'y']).notation()!,
    ix = indexMusicXml(parseMusicXml(both, true)),
    clock = measureTimeline(ix);
  assert.deepEqual(
    ix.measures.map((m) => [clock.start(m).toFraction(), m.span.toFraction()]),
    [
      ['0', '1'],
      ['4', '4'],
      ['0', '4'],
      ['4', '4']
    ]
  );
  assert.equal(passagePartXml(both, 'part-1'), undefined);
  assert.ok(passagePartXml(both, 'part-2'));
  const pickup = saved(['a', 'x']).notation()!,
    narrow = passagePartXml(pickup, 'part-1')!;
  assert.equal(indexMusicXml(parseMusicXml(narrow, true)).measures[0]!.span.toFraction(), '1');
  const shortPart = (mark: string) => {
    const delayed = '<direction><direction-type>' + mark + '</direction-type><offset>2</offset></direction>';
    const marked = importScoreDocument(source.xml.replace(pitch('x', 'E') + forward(3), delayed +
      pitch('x', 'E').replace('<duration>1</duration>', '<duration>4</duration>')));
    const whole = captureScorePassage(marked, ['a', 'x'], 'a').notation()!;
    return passagePartXml(whole, 'part-1');
  };
  assert.equal(shortPart('<rehearsal>B</rehearsal>'), undefined);
  assert.ok(shortPart('<words>solo</words>'));
});

test('concert pitch defaults and independent transposition declarations survive opening and later bar starts', () => {
  const trans = '<transpose><chromatic>0</chromatic><octave-change>-1</octave-change><double above="yes"/></transpose>';
  const part =
    '<for-part><part-clef><sign>F</sign><line>4</line></part-clef><part-transpose><diatonic>2</diatonic><chromatic>3</chromatic></part-transpose></for-part>';
  const source = importScoreDocument(
    score(
      bar('1', attrs + pitch('a', 'G')) +
        bar('2', '<attributes>' + trans + '</attributes><attributes>' + part + '</attributes>' + pitch('b', 'C'))
    ).replace('<part-list>', '<defaults><concert-score/></defaults><part-list>')
  );
  for (const ids of [['a', 'b'], ['b']]) {
    const xml = captureScorePassage(source, ids, ids[0]!).notation()!,
      doc = parseMusicXml(xml, true);
    assert.ok(validatePassageNotation(xml));
    assert.equal(doc.getElementsByTagName('concert-score').length, 1);
    assert.equal(doc.getElementsByTagName('double')[0]!.getAttribute('above'), 'yes');
    const setup = doc.getElementsByTagName('for-part')[0]!.parentNode!;
    assert.equal(child(setup, 'transpose'), undefined);
    assert.equal(validatePassageNotation(xml.replace('<concert-score/>', '')), false);
  }
});

test('partial sixteenth-note beams keep the source intersection at each written level', () => {
  const source = importScoreDocument(
    score(
      bar(
        '1',
        attrs.replace('<divisions>1', '<divisions>4') +
          ['a', 'b', 'c', 'd']
            .map((id, i) =>
              pitch(
                id,
                'C',
                `<beam number="1">${['begin', 'continue', 'continue', 'end'][i]}</beam><beam number="2">${i % 2 ? 'end' : 'begin'}</beam>`
              ).replace('quarter', '16th')
            )
            .join('')
      )
    )
  );
  const xml = captureScorePassage(source, ['b', 'c'], 'b').notation()!,
    index = indexMusicXml(parseMusicXml(xml, true));
  assert.ok(validatePassageNotation(xml));
  assert.deepEqual(
    beamGroups([...index.notes.values()])
      .map((g) => [g.number, g.members.map((n) => n.view.at)])
      .sort(),
    [
      [1, ['1/4', '1/2']],
      [2, ['1/4']],
      [2, ['1/2']]
    ].sort()
  );
});
