import { XMLSerializer } from '@xmldom/xmldom';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { readScoreDocumentInfo } from '../../src/score/document-info.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, scoreOwnerView } from '../../src/score/project.js';
import { child, childElements, childText, localReferenceId, parseMusicXml, XML_NAMESPACE } from '../../src/score/xml.js';
import { documentInfoScore } from './support/document-info.js';

function metadata(xml: string) {
  const root = parseMusicXml(xml, true).documentElement!;
  const identification = child(root, 'identification');
  return {
    title: inspectScoreDocument({ xml }).title,
    movement: childText(root, 'movement-title'),
    workNumber: childText(child(root, 'work')!, 'work-number'),
    creators: (identification ? childElements(identification, 'creator') : []).map(node => [node.getAttribute('type'), node.textContent]),
    rights: (identification ? childElements(identification, 'rights') : []).map(node => [node.getAttribute('type') ?? '', node.getAttribute('xml:lang') ?? '', node.textContent]),
    source: identification && childText(identification, 'source'),
    credit: childElements(root, 'credit').map(credit => new XMLSerializer().serializeToString(credit)),
  };
}

test('native score information updates the authored fields and their print equivalents in one revision', async () => {
  const score = importScoreDocument(documentInfoScore);
  const editor = await createScoreOwnerEditor(score), revision = score.revision;
  const before = metadata(score.xml);
  assert.equal(before.title, 'Original\nTitle');
  const changes = { title: 'Updated\nTitle', subtitle: 'New subtitle', composers: ['Alice New', 'Dorothy Reed'], lyricists: [], copyright: '' };
  const notifications: boolean[] = [], work = { revisionAccepted: (_revision: number, performanceChanged: boolean) => notifications.push(performanceChanged) };
  await editor.apply([{ type: 'set-document-info', changes }], revision, work);
  const next = editor.documentView();
  assert.equal(next.revision, revision + 1);
  const after = metadata(next.xml);
  assert.equal(after.title, changes.title);
  assert.deepEqual([after.workNumber, after.movement, after.source], ['Op. 12', 'Second movement', 'Source archive 14']);
  assert.deepEqual(after.creators, [['composer', 'Alice New'], ['composer', 'Dorothy Reed'], ['arranger', 'Olive Field'], ['translator', 'Jia Li']]);
  assert.deepEqual(after.rights, [['music', 'fr', 'Droits musicaux']]);
  assert.deepEqual(after.credit, [
    before.credit[0]!.replace('Original', 'Updated'),
    before.credit[1]!.replace('Original subtitle', 'New subtitle'),
    before.credit[2]!.replace('Ada Bell', 'Alice New'),
    before.credit[3], before.credit[4],
  ]);
  assert.deepEqual(inspectScoreDocument(next).notes, inspectScoreDocument(score).notes);
  await editor.apply([{ type: 'set-document-info', changes }], next.revision, work);
  assert.equal(editor.documentView().revision, next.revision);
  await editor.undo(next.revision, work);
  assert.equal(editor.documentView().xml, score.xml);
  await editor.redo(next.revision + 1, work);
  assert.equal(editor.documentView().xml, next.xml);
  assert.deepEqual(notifications, [false, false, false]);
  const exported = exportScoreOwnerXml(editor.snapshot());
  assert.deepEqual(metadata(exported), after);
});

test('a project owns one set of fields while its editable sources and portable source XML stay independent', async () => {
  const first = importScoreDocument(documentInfoScore);
  const second = importScoreDocument(documentInfoScore.replace('Ada Bell', 'Second source author'));
  const project = appendScoreSource(first, second);
  const editor = await createScoreOwnerEditor(project);
  assert.deepEqual(metadata(editor.documentView().xml).creators, [['composer', 'Ada Bell'], ['composer', 'Dorothy Reed'], ['lyricist', 'Jean Brown']]);
  const initialSources = project.sources;
  await editor.apply([{ type: 'set-document-info', changes: { title: 'New project', subtitle: 'Across the sea', composers: ['Project author'], copyright: 'New project rights' } }], project.revision);
  const edited = editor.snapshot();
  assert.equal(edited.version, 3);
  assert.deepEqual(edited.sources, initialSources);
  assert.equal(metadata(editor.documentView().xml).title, 'New project');
  assert.deepEqual(metadata(editor.documentView().xml).creators, [['composer', 'Project author'], ['lyricist', 'Jean Brown']]);
  assert.ok(metadata(editor.documentView().xml).credit.some(credit => credit.includes('Across the sea')));
  await editor.apply([{ type: 'set-document-info', changes: { title: 'Independent source', composers: ['Source author'] } }], edited.revision, { sourceId: edited.sources[1]!.id });
  const updated = editor.snapshot();
  assert.equal(updated.version, 3);
  assert.deepEqual(updated.sources[0], initialSources[0]);
  assert.equal(metadata(scoreOwnerView(updated, updated.sources[1]!.id).xml).title, 'Independent source');
  assert.equal(metadata(scoreOwnerView(updated).xml).title, 'New project');
  const archive = exportScoreOwnerXml(updated);
  const restored = importPortableScore(importScoreDocument(archive));
  assert.equal(restored.version, 3);
  assert.deepEqual(restored.sources, updated.sources);
  assert.deepEqual(restored.documentInfo, updated.documentInfo);
});


const textCredit = (role: string, text: string, attributes = '') => `<credit page="1"><credit-type>${role}</credit-type><credit-words${attributes}>${text}</credit-words></credit>`;
function scoreWithHeader(header: string, rootAttributes = '') {
  const score = createScoreDocument({ title: 'Test score', parts: [{ id: 'P1', name: 'Violin', presetId: 'treble-staff' }],
    measures: 1, meter: { beats: 4, beatType: 4 } });
  return importScoreDocument(score.xml.replace('<score-partwise ', '<score-partwise ' + rootAttributes).replace('<part-list>', header + '<part-list>'));
}

test('split print rights and all exact mirrors update and clear through the same field', async () => {
  const values = ['Music by Alice', 'Words by Bob'];
  const print = textCredit('rights', values[0]!, ' default-y="80"') + textCredit('rights', values[1]!, ' default-y="55"');
  const variants = [
    print,
    '<identification>' + values.map(value => '<rights>' + value + '</rights>').join('') + '</identification>'
      + print + textCredit('rights', values.join('\n'), ' default-y="40"'),
  ];
  for (const header of variants) {
    const editor = await createScoreOwnerEditor(scoreWithHeader(header));
    const exported = () => parseMusicXml(exportScoreOwnerXml(editor.snapshot()), true).documentElement!;
    const printed = () => childElements(exported(), 'credit').map(credit => {
      const words = child(credit, 'credit-words')!;
      return [words.getAttribute('default-y'), words.textContent];
    });
    assert.equal(readScoreDocumentInfo(exported()).copyright, values.join('\n'));
    const revised = ['Music by Cara', 'Words by Diego'];
    await editor.apply([{ type: 'set-document-info', changes: { copyright: revised.join('\n') } }], 0);
    const expected = [['80', revised[0]], ['55', revised[1]]];
    if (header.startsWith('<identification>')) expected.push(['40', revised.join('\n')]);
    assert.deepEqual(printed(), expected);
    assert.equal(readScoreDocumentInfo(exported()).copyright, revised.join('\n'));
    await editor.apply([{ type: 'set-document-info', changes: { copyright: '' } }], 1);
    assert.deepEqual(printed(), []);
    assert.equal(readScoreDocumentInfo(exported()).copyright, undefined);
    assert.equal(editor.documentView().revision, 2);
    await editor.apply([{ type: 'set-document-info', changes: { copyright: '' } }], 2);
    assert.equal(editor.documentView().revision, 2);
  }

  const editor = await createScoreOwnerEditor(scoreWithHeader(print));
  await editor.apply([{ type: 'set-document-info', changes: { copyright: '' } }], 0);
  const xml = exportScoreOwnerXml(editor.snapshot());
  assert.equal(readScoreDocumentInfo(parseMusicXml(xml, true).documentElement!).copyright, undefined);
  await editor.apply([{ type: 'set-document-info', changes: { copyright: '' } }], 1);
  assert.equal(editor.documentView().revision, 1);
});

test('split copyright preserves paragraph spacing on the first export and repeats as a no-op', async () => {
  const original = ['Music rights', 'Words rights', 'Edition rights'];
  const declarations = '<identification>' + original.map(value => '<rights>' + value + '</rights>').join('') + '</identification>';
  const print = original.map(value => textCredit('rights', value)).join('');
  for (const copyright of ['Music notice\n\nWords notice', '\nMusic notice\nWords notice\n\n', 'Music notice\n \t\nWords notice']) {
    const editor = await createScoreOwnerEditor(scoreWithHeader(declarations + print));
    const commands = [{ type: 'set-document-info', changes: { copyright } }] as const;
    await editor.apply(commands, 0);
    const xml = exportScoreOwnerXml(editor.snapshot());
    const root = parseMusicXml(xml, true).documentElement!;
    const printed = childElements(root, 'credit').map(credit => childText(credit, 'credit-words'));
    const declared = childElements(child(root, 'identification')!, 'rights').map(node => node.textContent);
    assert.equal(readScoreDocumentInfo(root).copyright, copyright);
    assert.equal(declared.join('\n'), copyright);
    assert.equal(printed.join('\n'), copyright);
    await editor.apply(commands, 1);
    assert.equal(editor.documentView().revision, 1);
    assert.equal(exportScoreOwnerXml(editor.snapshot()), xml);

    await editor.apply([{ type: 'set-document-info', changes: { copyright: '' } }], 1);
    const cleared = parseMusicXml(exportScoreOwnerXml(editor.snapshot()), true).documentElement!;
    assert.equal(readScoreDocumentInfo(cleared).copyright, undefined);
    assert.deepEqual(childElements(cleared, 'credit'), []);
    assert.deepEqual(childElements(child(cleared, 'identification')!, 'rights'), []);
  }
});

test('changing a subtitle preserves addressed print text and its link target', async () => {
  const addressed = textCredit('subtitle', 'Addressed subtitle', ' id="source-note"');
  const reference = '<credit><link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#source-note"/><credit-words>Reference</credit-words></credit>';
  const editor = await createScoreOwnerEditor(scoreWithHeader(addressed + textCredit('subtitle', 'Editable subtitle') + reference));
  const exported = () => parseMusicXml(exportScoreOwnerXml(editor.snapshot()), true);
  await editor.apply([{ type: 'set-document-info', changes: { subtitle: '' } }], 0);
  const doc = exported(), root = doc.documentElement!;
  assert.equal(readScoreDocumentInfo(root).subtitle, undefined);
  assert.equal(childElements(root, 'credit').length, 2);
  const link = root.getElementsByTagName('link').item(0)!;
  const id = localReferenceId(link.getAttributeNodeNS('http://www.w3.org/1999/xlink', 'href')!);
  assert.equal(id, 'source-note');
  assert.equal(doc.getElementById(id)?.textContent, 'Addressed subtitle');
});

test('a generic copyright round-trips without editing inherited or explicit language rights', async () => {
  const header = '<identification xml:lang="fr"><rights>Droits français</rights><rights xml:lang="de">Deutsches Recht</rights></identification>'
    + textCredit('rights', 'Rubrique française');
  let editor = await createScoreOwnerEditor(scoreWithHeader(header, 'xml:lang="fr" '));
  const exported = () => parseMusicXml(exportScoreOwnerXml(editor.snapshot()), true).documentElement!;
  const identification = () => child(exported(), 'identification')!;
  const copyright = () => readScoreDocumentInfo(exported()).copyright;
  const rights = () => childElements(identification(), 'rights').map(right => [right.getAttributeNS(XML_NAMESPACE, 'lang'), right.textContent]);
  const originals = [[null, 'Droits français'], ['de', 'Deutsches Recht']];
  assert.equal(copyright(), undefined);
  await editor.apply([{ type: 'set-document-info', changes: { copyright: '' } }], 0);
  assert.equal(editor.documentView().revision, 0);
  await editor.apply([{ type: 'set-document-info', changes: { copyright: 'General copyright' } }], 0);
  assert.equal(copyright(), 'General copyright');
  assert.deepEqual(rights(), [['', 'General copyright'], ...originals]);
  editor = await createScoreOwnerEditor(importScoreDocument(exportScoreOwnerXml(editor.snapshot())));
  assert.equal(copyright(), 'General copyright');
  await editor.apply([{ type: 'set-document-info', changes: { copyright: '' } }], 0);
  assert.equal(copyright(), undefined);
  assert.equal(identification().getAttributeNS(XML_NAMESPACE, 'lang'), 'fr');
  assert.deepEqual(rights(), originals);
  assert.deepEqual(childElements(exported(), 'credit').map(item => childText(item, 'credit-words')), ['Rubrique française']);
});

test('a cleared native title retains its field through reopen, rewrite and history', async () => {
  for (const workTitle of [true,false]) {
    const xml = workTitle ? documentInfoScore : documentInfoScore.replace(/<work-title>.*?<\/work-title>/su,'');
    const initial = importScoreDocument(xml);
    const editor = await createScoreOwnerEditor(initial);
    const set = (title:string) => [{type:'set-document-info' as const,changes:{title}}];
    const cleared = await editor.apply(set(''),0);
    const reopened = await createScoreOwnerEditor(cleared.document);
    const inspect = () => {
      const view = reopened.documentView(), root = parseMusicXml(view.xml).documentElement!;
      return [inspectScoreDocument(view).title,readScoreDocumentInfo(root).title,
        childText(child(root,'work')!,'work-title'),childText(root,'movement-title'),childText(child(root,'work')!,'work-number')];
    };
    const expected = (title:string) => [title,title,workTitle ? title : undefined,workTitle ? 'Second movement' : title,'Op. 12'];
    assert.deepEqual(inspect(),expected(''));
    assert.equal((await reopened.apply(set(''),1)).document.revision,1);
    await reopened.apply(set('New title'),1);
    assert.deepEqual(inspect(),expected('New title'));
    await reopened.undo(2);
    assert.deepEqual(inspect(),expected(''));
    await reopened.redo(3);
    assert.deepEqual(inspect(),expected('New title'));
    await editor.undo(1);
    assert.equal(editor.documentView().xml,initial.xml);
  }
});
