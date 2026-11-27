import { annotatedScore } from './musicxml.js';

export const documentInfoScore = annotatedScore.replace(/<work>.*?<\/work>/us, `<work><work-number>Op. 12</work-number><work-title>Original
Title</work-title></work><movement-number>2</movement-number><movement-title>Second movement</movement-title>`)
  .replace(/<identification>.*?<\/identification>/us, '').replace('<part-list>', `<identification>
<creator type="composer">Ada Bell</creator><creator type="composer">Dorothy Reed</creator>
<creator type="arranger">Olive Field</creator><creator type="translator">Jia Li</creator>
<creator type="lyricist">Jean Brown</creator>
<rights>Copyright 2010</rights><rights type="music" xml:lang="fr">Droits musicaux</rights>
<source>Source archive 14</source>
</identification>
<credit page="1"><credit-type>title</credit-type><credit-words font-size="20">Original
Title</credit-words></credit>
<credit page="1"><credit-type>subtitle</credit-type><credit-words font-style="italic">Original subtitle</credit-words></credit>
<credit page="1"><credit-type>composer</credit-type><credit-words justify="right">Ada Bell
Dorothy Reed</credit-words></credit>
<credit page="1"><credit-type>title</credit-type><credit-words font-weight="bold">For</credit-words><credit-words font-style="italic"> the festival</credit-words></credit>
<credit page="2"><credit-type>rights</credit-type><credit-words xml:lang="fr">Droits réservés</credit-words></credit>
<part-list>`);
