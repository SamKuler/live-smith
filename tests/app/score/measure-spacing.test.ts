import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { URL } from 'node:url';
import { createScoreArtifactToolset } from '../../../src/app/score/artifact-tools.js';
import { readSessionArtifact } from '../../../src/app/session/session-artifacts.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import type { ScorePrintView } from '../../../src/score/export-contracts.js';
import type { ScoreLayoutRead } from '../../../src/score/types.js';
import { isSessionArtifactDetail } from '../../../src/ui/client/wire-contracts/artifacts.js';
import type { ScoreWindowSnapshot } from '../../../src/ui/score-state.js';
import { routedPitchedXml } from '../../score/support/pitched-instrument-input.js';
import { connectScoreWindow, scoreWindowFixture } from './support/window-fixture.js';

const selected = ({ draft }: ScoreWindowSnapshot) => ({ draftId: draft.id, expectedRevision: draft.revision });

test('published spacing stays independent in conductor and part views through model revisions and file downloads', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  await channel.call('state');
  const imported = await h.state.importFile('Duet.musicxml', Buffer.from(routedPitchedXml));
  const full = { id: 'full-score', name: 'Conductor' }, part = { id: 'winds', name: 'Winds', partIds: ['P'] };
  const initial = await channel.call('edit', { ...selected(imported), edits: [{ type: 'set-layout', layout: part }] });
  const midi = (layoutId: string) => h.state.exportMidi({ ...selected(initial), layoutId });
  const conductorMidi = await midi(full.id), windsMidi = await midi(part.id);
  const conductor = [{ partId: 'P', measureIndex: 0, percent: 85 }];
  const winds = [{ partId: 'P', measureIndex: 1, percent: 125 }];
  const edited = await channel.call('edit', { ...selected(initial), edits: [
    { type: 'set-layout', layout: { ...full, measureSpacing: conductor } },
    { type: 'set-layout', layout: { ...part, measureSpacing: winds } },
  ] });
  assert.equal(edited.saveState, 'saved');
  const published = await channel.call('publish', selected(edited)), artifactRef = published.draft.published!.id;
  const owner = { storageDirectory: h.directory, sessionId: h.session.id, projectKey: h.session.projectKey, signal: createHostAbortController().signal };
  const detail = await readSessionArtifact({ ...owner, artifact: { kind: 'score', id: artifactRef } });
  assert.deepEqual(detail.artifact.score!.document!.measureSpacing, conductor);
  assert.ok(isSessionArtifactDetail(detail));

  const tools = createScoreArtifactToolset({ ...owner, actor: { kind: 'model', profileId: 'profile', model: 'composer' }, assertLiveSetCurrent() {} });
  const read = await tools.callTool({ name: 'inspect_score_artifact', id: 'read', arguments: JSON.stringify({ artifactRef, section: 'layouts' }) });
  assert.ok(!read.failed, read.content);
  const page = JSON.parse(read.content) as { documentRevision: number; layouts: ScoreLayoutRead[] };
  assert.deepEqual(page.layouts, published.workspace.layouts);
  const { layout, positions } = page.layouts.find(row => row.layout.id === part.id)!;
  assert.deepEqual(positions.measureSpacing!.map(p => [p.partId, p.measureIndex]), [['P', 1]]);
  assert.deepEqual(layout.measureSpacing, [{ target: { kind: 'native', partId: 'P', at: '4' }, percent: 125 }]);
  const revised = await tools.callTool({ name: 'save_score_artifact', id: 'space', arguments: JSON.stringify({
    revisionOf: artifactRef, expectedRevision: page.documentRevision, edits: [{ type: 'set-layout', layout: {
      ...layout, measureSpacing: [{ ...layout.measureSpacing![0], percent: 180 }],
    } }],
  }) });
  assert.ok(!revised.failed, revised.content);
  const opened = await channel.call('open_artifact', { artifactId: revised.artifacts![0]!.id });
  assert.deepEqual(opened.workspace.document.measureSpacing, conductor);
  const url = new URL(h.bridge.url), headers = { Origin: url.origin, 'Content-Type': 'application/json' };
  const files = [];
  for (const [layoutId, spacing, parts, baseline] of [
    [full.id, conductor, ['P', 'Q'], conductorMidi],
    [part.id, [{ ...winds[0]!, percent: 180 }], ['P'], windsMidi],
  ] as const) {
    const request = { ...selected(opened), layoutId };
    const view = await channel.call('source_view', request);
    assert.deepEqual(view.workspace.document.measureSpacing, spacing);
    const download = async (format: string) => {
      url.pathname = '/export/' + format;
      const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(request) });
      assert.equal(response.status, 200);
      return response;
    };
    const print = await (await download('view')).json() as ScorePrintView;
    assert.deepEqual(print.measureSpacing, spacing);
    assert.deepEqual(inspectScoreDocument(print).parts.map(p => p.id), parts);
    assert.deepEqual(await h.state.exportMidi(request), baseline);
    for (const format of ['musicxml', 'mxl']) {
      const bytes = new Uint8Array(await (await download(format)).arrayBuffer());
      files.push({ format, bytes, layoutId, spacing, baseline });
    }
  }
  for (const { format, bytes, layoutId, spacing, baseline } of files) {
    const reopened = await h.state.importFile(layoutId + '.' + format, bytes);
    assert.equal(reopened.workspace.openingLayoutId, layoutId === full.id ? undefined : layoutId);
    const request = { ...selected(reopened), layoutId };
    assert.deepEqual((await channel.call('source_view', request)).workspace.document.measureSpacing, spacing);
    assert.deepEqual(await h.state.exportMidi(request), baseline);
  }
});
