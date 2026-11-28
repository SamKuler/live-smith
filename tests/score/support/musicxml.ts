/** Two voices, a TAB staff and notation that must survive unrelated edits. */
export const annotatedScore = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0" xmlns:custom="urn:score-fixture">
  <work><work-title>Theme &amp; variation &#x1F3B5;</work-title></work>
  <identification><creator type="composer">Test composer</creator><miscellaneous><miscellaneous-field name="retained">original</miscellaneous-field></miscellaneous></identification>
  <part-list><score-part id="P1"><part-name>Guitar</part-name><score-instrument id="I1"><instrument-name>Guitar</instrument-name></score-instrument></score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>3</divisions><key><fifths>1</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>1</staves><clef><sign>TAB</sign><line>5</line></clef>
    <staff-details><staff-lines>6</staff-lines><staff-tuning line="1"><tuning-step>E</tuning-step><tuning-octave>2</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>A</tuning-step><tuning-octave>2</tuning-octave></staff-tuning><staff-tuning line="3"><tuning-step>D</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="4"><tuning-step>G</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="5"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="6"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes>
    <direction placement="above"><direction-type><words font-style="italic">let ring</words></direction-type><sound tempo="92"/></direction>
    <note id="melody" dynamics="83"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification><notations><articulations><staccato/></articulations><slur type="start" number="1"/><technical><string>2</string><fret>5</fret><fingering>1</fingering></technical></notations><lyric number="1"><syllabic>single</syllabic><text>été</text></lyric><custom:keep key="value">unchanged</custom:keep></note>
    <note id="chord"><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>
    <note id="next"><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type><accidental>sharp</accidental><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification><notations><slur type="stop" number="1"/></notations></note>
    <forward><duration>10</duration><voice>1</voice></forward><backup><duration>12</duration></backup>
    <note id="bass"><pitch><step>E</step><octave>2</octave></pitch><duration>12</duration><voice>2</voice><type>whole</type></note>
    <barline location="right"><bar-style>light-heavy</bar-style></barline>
  </measure><measure number="2"><attributes><divisions>12</divisions></attributes><note id="rest"><rest measure="yes"/><duration>48</duration><voice>1</voice></note></measure></part>
</score-partwise>`;

export const twoNotePhrase = '<score-partwise><part-list><score-part id="P"><part-name>Cello</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="first"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type></note><note id="last"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type></note></measure></part></score-partwise>';
