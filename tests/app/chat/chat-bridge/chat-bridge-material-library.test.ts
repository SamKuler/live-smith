import { createScoreDraft } from '../../../../src/storage/score-drafts.js';
import { importScoreDocument } from '../../../../src/score/document.js';
import { saveLibraryPassage, readLibraryPassage } from '../../../../src/storage/material-library.js';
import { passagePreviewXml } from '../../../score/support/passage-preview.js';
import assert from "node:assert/strict";
import test from "node:test";
import { URL } from "node:url";
import { runAgentFlow } from "../../../../src/app/agent-flow.js";
import { readSessionAudioArtifact, savePluginAudioArtifact } from "../../../../src/storage/audio-artifacts.js";
import { saveMidiArtifact } from "../../../../src/storage/midi-artifacts.js";
import { midiBytes, meta, endTrack, noteTrack } from "../../../attachments/support/midi-test-helpers.js";
import { createSession, listSessions } from "../../../../src/storage/sessions.js";
import { isMaterialLibraryResponse } from "../../../../src/ui/client/wire-contracts/material-library.js";
import type { ChatDialogState } from "../../../../src/ui/chat-state.js";
import type { LiveInteractionContext } from "../../../../src/live/context.js";
import { audioStorageHarness, waveBytes } from "../../../storage/support/audio-storage-test-helpers.js";
import { liveContextPresentationFixture } from "../../context/support/live-context.test-harness.js";

test("the Material Library bridge enforces active chat writes and streams exact retained audio independently", async t => {
  const h = await audioStorageHarness(t);
  const interaction: LiveInteractionContext = { presentation: liveContextPresentationFixture("Lead"), summary: "Lead", target: {},
    scope: { kind: "track", identity: "track-1", label: "Lead" } };
  const song = { handle: { id: 1n } };
  await runAgentFlow({ application: { song }, environment: { storageDirectory: h.storage }, ui: {
    showModalDialog: async (chatUrl: string) => {
      const route = (pathname: string) => { const url = new URL(chatUrl); url.pathname = pathname; return url; };
      const headers = { "Content-Type": "application/json" };
      const post = (body: object, url = route("/material-library")) => fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
      const command = (commandId: string, body: object) => fetch(route("/command"), { method: "POST",
        headers: { ...headers, "X-Live-Smith-Command-Id": commandId }, body: JSON.stringify(body) });
      const initial = await (await fetch(route("/state"))).json() as ChatDialogState;
      const sourceId = initial.activeSessionId!;
      const source = (await listSessions(h.storage)).find(session => session.id === sourceId)!;
      const destination = await createSession(h.storage, { title: "Other", projectKey: source.projectKey, scope: source.scope });
      const bytes = waveBytes();
      bytes.set([12, 17, 24], 48);
      const audio = await savePluginAudioArtifact(h.storage, sourceId, { pluginId: "local-render", serverId: "local",
        toolName: "render", label: "Retained take", bytes, format: "wav", signal: h.signal });
      const artifact = { kind: "audio", id: audio.id };
      const favoriteRequest = { action: "favorite", sessionId: sourceId, artifact };
      const noToken = route("/material-library"); noToken.search = "";
      assert.equal((await post(favoriteRequest, noToken)).status, 403);
      assert.equal((await post({ ...favoriteRequest, artifact: { ...artifact, path: "/tmp/private.wav" } })).status, 400);
      assert.equal((await post({ ...favoriteRequest, artifact: { ...artifact, kind: "device-parameters" } })).status, 400);
      assert.equal((await post({ ...favoriteRequest, sessionId: destination.id })).status, 409);
      const saved = await (await post(favoriteRequest)).json();
      assert.ok(isMaterialLibraryResponse(saved) && "favoriteId" in saved && saved.favoriteId);
      const { favoriteId } = saved;
      const listRequest = { action: "list", sessionId: sourceId, offset: 0 };
      const list = await (await post(listRequest)).json();
      assert.ok(isMaterialLibraryResponse(list) && "page" in list);
      assert.deepEqual(list.page.entries.map(entry => entry.id), [favoriteId]);
      const summary = list.page.entries[0]!;
      assert.equal(summary.kind, "audio");
      assert.equal(Object.hasOwn(summary, "sha256"), false);

      assert.equal((await post({ action: "use", sessionId: destination.id, id: favoriteId })).status, 409);
      const switched = await command("library-switch", { kind: "select_session", sessionId: destination.id });
      assert.equal(switched.status, 200); await switched.text();
      const inspect = await (await post({ action: "inspect", sessionId: destination.id, id: favoriteId })).json();
      assert.ok(isMaterialLibraryResponse(inspect) && "detail" in inspect && inspect.detail.entry.id === favoriteId);
      const file = route(`/library-audio/${favoriteId}`); file.searchParams.set("sessionId", destination.id);
      const deniedFile = new URL(file); deniedFile.searchParams.set("token", "wrong");
      assert.equal((await fetch(deniedFile)).status, 403);
      const partial = await fetch(file, { headers: { range: "bytes=48-50" } });
      assert.equal(partial.status, 206);
      assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), new Uint8Array([12, 17, 24]));
      const waveform = new URL(file); waveform.searchParams.set("waveform", "1");
      const waveformResponse = await fetch(waveform);
      assert.equal(waveformResponse.status, 200);
      assert.ok(Array.isArray((await waveformResponse.json()).peaks));
      assert.equal((await fetch(`${file}&sessionId=${sourceId}`)).status, 400);

      const use = { action: "use", sessionId: destination.id, id: favoriteId };
      const used = await (await post(use)).json();
      assert.ok(isMaterialLibraryResponse(used) && "artifact" in used);
      assert.deepEqual(await (await post(use)).json(), used);
      const copied = await readSessionAudioArtifact(h.storage, destination.id, used.artifact.id, h.signal);
      assert.deepEqual(copied.bytes, bytes);
      const removed = await (await post({ action: "remove", sessionId: destination.id, id: favoriteId })).json();
      assert.deepEqual(removed, { sessionId: destination.id, removed: true });
      assert.equal((await fetch(file)).status, 404);
      assert.deepEqual((await readSessionAudioArtifact(h.storage, destination.id, used.artifact.id, h.signal)).bytes, bytes);
      const midi = await saveMidiArtifact(h.storage, destination.id, { connectionId: "generator", serverId: "midi", toolName: "make",
        label: "Changing meter", signal: h.signal, bytes: midiBytes({ division: 1000, tracks: [
          [...meta(0, 0x58, [3, 2, 24, 8]), ...meta(3000, 0x58, [6, 3, 24, 8]), ...endTrack(3000)],
          noteTrack({ durationTicks: 6000 }),
        ] }) });
      const midiFavorite = await (await post({ action: "favorite", sessionId: destination.id, artifact: { kind: "midi", id: midi.id } })).json();
      assert.ok(isMaterialLibraryResponse(midiFavorite) && "favoriteId" in midiFavorite);
      await createScoreDraft(h.storage,sourceId,{id:'phrase',document:importScoreDocument(passagePreviewXml)});
      const passage=await saveLibraryPassage(h.storage,{sessionId:sourceId,projectKey:source.projectKey,owner:{kind:'draft',id:'phrase'},expectedRevision:0,label:'Phrase',noteIds:['r','a','h'],anchorNoteId:'a',signal:h.signal,assertCurrent(){}});
      const previewRequest={action:'passage-preview',sessionId:destination.id,id:passage.id};
      const passageText=await readLibraryPassage(h.storage,passage.id,h.signal);
      assert.equal((await post({...previewRequest,sessionId:sourceId})).status,409);
      assert.equal((await post({...previewRequest,id:midiFavorite.favoriteId})).status,404);
      assert.equal((await post({...previewRequest,target:{}})).status,400);
      assert.equal((await post({...previewRequest,view:'source'})).status,400);
      assert.equal((await post({...previewRequest,view:'notation',sessionId:sourceId})).status,409);
      const preview=await (await post(previewRequest)).json();
      assert.ok(isMaterialLibraryResponse(preview) && 'passagePreview' in preview && 'events' in preview.passagePreview);
      assert.equal(preview.id,passage.id);
      assert.deepEqual(preview.passagePreview.events.map(n=>[n.kind,n.pitch,n.startTime,n.duration]),[['rest',undefined,0,1],['pitched',58,1,2.5],['unpitched',42,1,1]]);
      assert.equal(await readLibraryPassage(h.storage,passage.id,h.signal),passageText);
      for (const [index,name] of ['Hi-hat','','Ta'.repeat(2050)].entries()) {
        const xml=passagePreviewXml.replace('Hi-hat',name).replace('<midi-unpitched>43</midi-unpitched>',index===0?'':'<midi-unpitched>43</midi-unpitched>');
        const draftId='drum-'+index;await createScoreDraft(h.storage,sourceId,{id:draftId,document:importScoreDocument(xml)});
        const saved=await saveLibraryPassage(h.storage,{sessionId:sourceId,projectKey:source.projectKey,owner:{kind:'draft',id:draftId},expectedRevision:0,label:'Drum '+index,noteIds:['h'],anchorNoteId:'h',signal:h.signal,assertCurrent(){}});
        const original=await readLibraryPassage(h.storage,saved.id,h.signal);
        const response=await (await post({...previewRequest,id:saved.id})).json();
        assert.ok(isMaterialLibraryResponse(response) && 'passagePreview' in response && 'events' in response.passagePreview);
        assert.equal(response.passagePreview.notationAvailable,true);
        const display=await (await post({...previewRequest,id:saved.id,view:'notation'})).json();
        assert.ok(isMaterialLibraryResponse(display) && 'passagePreview' in display && 'xml' in display.passagePreview);
        assert.equal(display.passagePreview.view,'notation');
        const event=response.passagePreview.events[0]!;
        assert.equal(event.pitch,index===0?undefined:42);
        assert.equal(event.instrument,index===0?'Hi-hat':index===1?undefined:name.slice(0,4095)+'…');
        assert.equal(await readLibraryPassage(h.storage,saved.id,h.signal),original);
      }
      const midiDetail = await (await post({ action: "inspect", sessionId: destination.id, id: midiFavorite.favoriteId })).json();
      assert.ok(isMaterialLibraryResponse(midiDetail) && "detail" in midiDetail);
      assert.deepEqual(midiDetail.detail.midi?.notationTiming, { ticksPerQuarterNote: 1000, timeSignatures: [
        { tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 2 },
        { tick: 3000, sourceTrackIndex: 0, numerator: 6, denominatorPower: 3 },
      ] });
      assert.equal(isMaterialLibraryResponse({ ...midiDetail, detail: { ...midiDetail.detail,
        midi: { ...midiDetail.detail.midi, notationTiming: { ticksPerQuarterNote: 0, timeSignatures: [] } } } }), false);
    },
  } } as never, interaction, { renderHtml: () => "<html></html>" });
});
