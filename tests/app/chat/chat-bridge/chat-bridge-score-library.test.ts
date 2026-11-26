import { canonicalStorageDirectory } from '../../../../src/storage/scope.js';
import { openBridgeEvents, readEvent } from '../support/bridge-events.js';
import { createScoreWindowState } from '../../../../src/app/score/window-state.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import test from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import { runAgentFlow } from '../../../../src/app/agent-flow.js';
import { createSession, listSessions } from '../../../../src/storage/sessions.js';
import { saveScoreArtifact } from '../../../../src/storage/score-artifacts.js';
import { createScoreOwnerEditor } from '../../../../src/score/editor.js';
import { importPortableScore, scoreLayoutView } from '../../../../src/score/project.js';
import { isSessionArtifactDetail } from '../../../../src/ui/client/wire-contracts/artifacts.js';
import { resolveScorePageGeometry } from '../../../../src/ui/client/notation/layout-rendering.js';
import { parseMusicXml } from '../../../../src/score/xml.js';
import { importScoreDocument } from '../../../../src/score/document.js';
import { isMaterialLibraryResponse } from '../../../../src/ui/client/wire-contracts/material-library.js';
import type { ChatDialogState } from '../../../../src/ui/chat-state.js';
import type { LiveInteractionContext } from '../../../../src/live/context.js';
import { audioStorageHarness } from '../../../storage/support/audio-storage-test-helpers.js';
import { liveContextPresentationFixture } from '../../context/support/live-context.test-harness.js';
import { annotatedScore } from '../../../score/support/musicxml.js';

test('the real chat bridge previews retained scores and exports independent original files with Session admission', async t => {
  const h = await audioStorageHarness(t);
  const interaction: LiveInteractionContext = { presentation: liveContextPresentationFixture('Lead'), summary: 'Lead', target: {},
    scope: { kind: 'track', identity: 'track-1', label: 'Lead' } };
  await runAgentFlow({ application: { song: { handle: { id: 1n } } }, environment: { storageDirectory: h.storage }, ui: {
    showModalDialog: async (chatUrl: string) => {
      const route = (pathname: string) => { const url = new URL(chatUrl); url.pathname = pathname; return url; };
      const headers = { 'Content-Type': 'application/json' };
      const post = (body: object) => fetch(route('/material-library'), { method: 'POST', headers, body: JSON.stringify(body) });
      const command = (id: string, body: object) => fetch(route('/command'), { method: 'POST', headers: { ...headers, 'X-Live-Smith-Command-Id': id }, body: JSON.stringify(body) });
      const initial = await (await fetch(route('/state'))).json() as ChatDialogState;
      const sourceId = initial.activeSessionId!, sourceSession = (await listSessions(h.storage)).find(value => value.id === sourceId)!;
      const destination = await createSession(h.storage, { title: 'Destination', projectKey: sourceSession.projectKey, scope: sourceSession.scope });
      const authored = await createScoreOwnerEditor(importScoreDocument(annotatedScore));
      await authored.apply([{type:'set-layout',layout:{id:'full-score',name:'Conductor',
        page:{paper:'letter',orientation:'landscape',margins:{left:10,right:10,top:15,bottom:15},staffSize:8,systemDistance:13},
        breaks:[{partId:'P1',measureIndex:1,kind:'page'}]}}],0);
      const document = authored.snapshot();
      function checkPreview(xml:string) {
        const page = resolveScorePageGeometry(xml);
        assert.ok(Math.abs(page.width-279.4)<.001 && Math.abs(page.height-215.9)<.001);
        assert.equal(parseMusicXml(xml).getElementsByTagName('measure')[1]!.getElementsByTagName('print')[0]!.getAttribute('new-page'),'yes');
        assert.equal(xml,scoreLayoutView(document).xml);
      }
      const original = zipSync({ 'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>'), 'score.musicxml': strToU8(annotatedScore) });
      const artifact = await saveScoreArtifact(h.storage, sourceId, { document, label: 'Theme', source: { kind: 'editor' },
        original: { name: '原谱.MXL', mediaType: 'application/vnd.recordare.musicxml', bytes: original } });
      const detail = await (await fetch(route('/session-artifact'), {method:'POST',headers,body:JSON.stringify({sessionId:sourceId,artifact:{kind:'score',id:artifact.id}})})).json();
      assert.ok(isSessionArtifactDetail(detail) && detail.artifact.score?.document);
      checkPreview(detail.artifact.score.document.xml);
      const notifications = await openBridgeEvents(route('/events'));
      t.after(() => notifications.close());
      const saved = await (await post({ action: 'favorite', sessionId: sourceId, artifact: { kind: 'score', id: artifact.id } })).json();
      assert.ok(isMaterialLibraryResponse(saved) && 'favoriteId' in saved && saved.favoriteId);
      const { favoriteId } = saved;
      const editor = await createScoreWindowState({ storageDirectory: await canonicalStorageDirectory(h.storage), sessionId: sourceId, projectKey: sourceSession.projectKey, uiLanguage: 'en' });
      try {
        await editor.operate('favorite', { draftId: editor.snapshot().draft.id, expectedRevision: editor.snapshot().workspace.document.revision });
      } finally { await editor.close(); }
      await readEvent(notifications, 'material_library_invalidated');
      await readEvent(notifications, 'material_library_invalidated');
      assert.equal(notifications.received.filter(event => event.type === 'material_library_invalidated').length, 2, 'Both committed chat and score-window favorites notify the Library');
      const file = (kind: 'artifact' | 'library', id: string, sessionId: string) => { const url = route(`/score-original/${kind}/${id}`); url.searchParams.set('sessionId', sessionId); return url; };
      const checkFile = async (url: URL) => {
        const response = await fetch(url); assert.equal(response.status, 200);
        assert.equal(response.headers.get('x-score-format'), 'mxl'); assert.equal(decodeURIComponent(response.headers.get('x-score-filename')!), '原谱.MXL');
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(original));
      };
      await checkFile(file('artifact', artifact.id, sourceId));
      const invalid = file('library', favoriteId, sourceId); invalid.searchParams.set('token', 'invalid'); assert.equal((await fetch(invalid)).status, 403);
      assert.equal((await fetch(`${file('library', favoriteId, sourceId)}&sessionId=${destination.id}`)).status, 400);
      assert.equal((await fetch(file('artifact', artifact.id, destination.id))).status, 404);
      assert.equal((await command('switch-score-chat', { kind: 'select_session', sessionId: destination.id })).status, 200);
      const inspected = await (await post({ action: 'inspect', sessionId: destination.id, id: favoriteId })).json();
      assert.ok(isMaterialLibraryResponse(inspected) && 'detail' in inspected && inspected.detail.score?.document);
      checkPreview(inspected.detail.score.document.xml);
      const archive = file('library',favoriteId,destination.id);
      archive.pathname=archive.pathname.replace('score-original','score-musicxml');
      const archived=await fetch(archive);
      assert.equal(archived.status,200);
      assert.deepEqual(importPortableScore(importScoreDocument(await archived.text())).layouts,document.layouts);
      assert.deepEqual(Object.keys(inspected.detail.score.document).sort(), ['format', 'revision', 'version', 'xml']);
      const used = await (await post({ action: 'use', sessionId: destination.id, id: favoriteId })).json();
      assert.ok(isMaterialLibraryResponse(used) && 'artifact' in used && used.artifact.kind === 'score');
      assert.equal((await command('delete-score-source', { kind: 'delete_session', sessionId: sourceId })).status, 200);
      await checkFile(file('library', favoriteId, destination.id));
      await checkFile(file('artifact', used.artifact.id, destination.id));
      assert.equal((await post({ action: 'remove', sessionId: destination.id, id: favoriteId })).status, 200);
      await readEvent(notifications, 'material_library_invalidated');
      assert.equal(notifications.received.filter(event => event.type === 'material_library_invalidated').length, 3);
      await notifications.close();
      assert.equal((await fetch(file('library', favoriteId, destination.id))).status, 404);
      await checkFile(file('artifact', used.artifact.id, destination.id));
    },
  } } as never, interaction, { renderHtml: () => '<html></html>' });
});
