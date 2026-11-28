import { openBridgeEvents } from "../support/bridge-events.js";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import { request } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import { setImmediate } from "node:timers";
import { URL } from "node:url";
import { createChatBridge } from "../../../../src/app/chat/chat-bridge.js";
import { runAgentFlow } from "../../../../src/app/agent-flow.js";
import type { ScoreArtifactDiff, ScoreArtifactDiffLocation, ScoreArtifactDiffRequest, ScoreArtifactDiffLocationRequest } from "../../../../src/app/score/artifact-diff.js";
import { importScoreDocument, inspectScoreDocument } from "../../../../src/score/document.js";
import { importMidiScore } from "../../../../src/score/midi.js";
import { appendScoreSource, type ScoreOwnerDocument } from "../../../../src/score/project.js";
import { saveScoreArtifact, listScoreArtifacts } from "../../../../src/storage/score-artifacts.js";
import { listScoreDrafts } from "../../../../src/storage/score-drafts.js";
import { scoreNotationDiffProjectFixture, scoreVersionDiffLeafFixture, scoreVersionDiffProjectFixture } from "../../../score/support/score-version-diff.js";
import type { MidiArtifactDiff } from "../../../../src/app/midi/midi-artifact-diff.js";
import type { SessionArtifactDetail } from "../../../../src/app/session/session-artifacts.js";
import { saveMidiArtifact } from "../../../../src/storage/midi-artifacts.js";
import { createSession, listSessions, setSessionArchived } from "../../../../src/storage/sessions.js";
import { isScoreArtifactDiff, isScoreArtifactDiffLocation } from "../../../../src/ui/client/wire-contracts/score-artifact-diff.js";
import { isSessionArtifactDetail } from "../../../../src/ui/client/wire-contracts/artifacts.js";
import { isMidiArtifactDiff } from "../../../../src/ui/client/wire-contracts/midi-artifact-diff.js";
import { midiBytes, noteTrack } from "../../../attachments/support/midi-test-helpers.js";
import { audioStorageHarness } from "../../../storage/support/audio-storage-test-helpers.js";
import { liveContextPresentationFixture } from "../../context/support/live-context.test-harness.js";
import type { LiveInteractionContext } from "../../../../src/live/context.js";
import type { ChatDialogState } from "../../../../src/ui/chat-state.js";

const state = {} as ChatDialogState;
const headers = { "Content-Type": "application/json" };
const detail: SessionArtifactDetail = { sessionId: "session", artifact: { ref: { kind: "audio", id: "audio-1" },
  label: "Track", createdAt: "2026-10-03", sourceLabel: "Generator", audio: { jobId: "job", byteLength: 64_044, durationSeconds: 4, mediaType: "audio/wav", sampleRate: 8000, channels: 1 } } };
const diff: MidiArtifactDiff = { sessionId: "session", artifactRef: "midi-2", baseArtifactRef: "midi-1", baseVersion: 1,
  version: 2, beforeDurationBeats: 4, afterDurationBeats: 4, added: 0, removed: 0, modified: 0, unchanged: 0, parts: [] };
const scorePair = { sessionId: "session", artifactRef: "score-2", baseArtifactRef: "score-1", baseVersion: 1, version: 2 };
const scoreDiff: ScoreArtifactDiff = { ...scorePair, scope: "notated-notes",
  counts: { added: 0, removed: 0, modified: 0, incomparable: 0, unchanged: 0 }, offset: 0, limit: 1, total: 0, rows: [],
  documentInfoChanges: [{ kind: "work", before: { kind: "leaf", fields: { title: "Draft" } },
    after: { kind: "leaf", fields: { title: "Score" } } }] };
const longNativeNoteId = "音符:entry." + "n".repeat(160);
const scoreLocation: ScoreArtifactDiffLocation = { ...scorePair, side: "before", note: { noteId: longNativeNoteId,
  sourceId: "source-a", sourceName: "Trio", sourceIndex: 0, partId: "P1", partName: "Flute", partIndex: 0,
  measureIndex: 0, measureNumber: "A", at: "0", offset: "0", staff: 1, voice: "1", duration: "1/3",
  grace: false, pitch: { kind: "pitched", step: "C", octave: 4 }, pitchView: "written" },
  document: { format: "musicxml", version: 1, revision: 0, pitchView: "written", xml: scoreVersionDiffLeafFixture().before.xml } };
const notationDiff: ScoreArtifactDiff = { ...scorePair, scope: "markings-tempo-layouts", counts: { added: 0, removed: 0, modified: 0 },
  offset: 0, limit: 1, total: 0, rows: [], documentInfoChanges: [] };
const layoutTarget = { kind: "layout", layoutId: "band", boundary: { kind: "break", partId: "分部.1", measureIndex: 0 } } as const;
const layoutLocation: ScoreArtifactDiffLocation = { ...scorePair, side: "before", target: layoutTarget, document: scoreLocation.document,
  position: { partId: layoutTarget.boundary.partId, measureIndex: 0, offset: "0", staff: 1, voice: "1" } };
const cases = [
  { path: "/session-artifact", input: { sessionId: "session", artifact: { kind: "midi", id: "midi-1" } }, result: detail,
    invalid: [{ artifact: { kind: "midi", id: "../foreign" } }, { artifact: { kind: "other", id: "midi-1" } },
      { artifact: { kind: "midi", id: "midi-1", path: "/private/midi" } }, { artifact: undefined }] },
  { path: "/midi-artifact-diff", input: { sessionId: "session", artifactRef: "midi-2" }, result: diff,
    invalid: [{ artifactRef: "../foreign" }, { artifactRef: undefined }] },
  { path: "/score-artifact-diff", input: { sessionId: "session", artifactRef: "score-2", baseArtifactRef: "score-1", offset: 0, limit: 1 }, result: scoreDiff,
    invalid: [{ artifactRef: "../foreign" }, { artifactRef: undefined }, { baseArtifactRef: null },
      { offset: -1 }, { offset: 0.25 }, { offset: Number.MAX_SAFE_INTEGER + 1 }, { limit: 0 }, { limit: 257 }, { limit: "64" }, { side: "before" }] },
  { path: "/score-artifact-diff-location", input: { sessionId: "session", artifactRef: "score-2", baseArtifactRef: "score-1",
    side: "before", sourceId: "source-a", noteId: longNativeNoteId }, result: scoreLocation,
    invalid: [{ artifactRef: "../foreign" }, { baseArtifactRef: "../foreign" }, { sourceId: "source:a" },
      { side: "current" }, { side: undefined }, { noteId: "" }, { noteId: 2 }, { noteId: undefined }, { offset: 0 }] },
  { path: "/score-artifact-diff", input: { sessionId: "session", artifactRef: "score-2", baseArtifactRef: "score-1",
    scope: "markings-tempo-layouts", limit: 1 }, result: notationDiff,
    invalid: [{ scope: "tempo" }, { scope: null }, { scope: [] }, { target: layoutTarget }] },
  { path: "/score-artifact-diff-location", input: { sessionId: "session", artifactRef: "score-2", baseArtifactRef: "score-1",
    side: "before", target: layoutTarget }, result: layoutLocation,
    invalid: [{ sourceId: "source-a" }, { noteId: "note-a" }, { position: layoutLocation.position }, { target: null },
      { target: { ...layoutTarget, xml: "<score-partwise/>" } },
      { target: { ...layoutTarget, boundary: { ...layoutTarget.boundary, measureIndex: -1 } } },
      { target: { ...layoutTarget, boundary: { ...layoutTarget.boundary, partId: "" } } },
      { target: { kind: "annotation", annotationKind: "tempo", ordinal: 1.5 } },
      { target: { kind: "project-tempo", eventId: "../mark" } }] },
];
function route(url: string, pathname: string): URL { const target = new URL(url); target.pathname = pathname; return target; }

for (const entry of cases) {
  const label = "scope" in entry.input ? entry.path + " with notation scope" : "target" in entry.input ? entry.path + " with notation target" : entry.path;
  test(`${label} authenticates exact bounded inputs and emits no foreground events`, async () => {
    const calls: unknown[] = [];
    const read = async (input: unknown, signal: AbortSignal) => { calls.push(input); assert.equal(signal.aborted, false); };
    const bridge = await createChatBridge({ buildState: async () => state, renderHtml: () => "",
      handleCommand: async () => assert.fail("Read endpoints must not run commands"), handleSend: async () => {},
      readSessionArtifact: async (input, signal) => { await read(input, signal); return detail; },
      readMidiArtifactDiff: async (input, signal) => { await read(input, signal); return diff; },
      readScoreArtifactDiff: async (input, signal) => { await read(input, signal); return input.scope === "markings-tempo-layouts" ? notationDiff : scoreDiff; },
      readScoreArtifactDiffLocation: async (input, signal) => { await read(input, signal); return input.target ? layoutLocation : scoreLocation; },
    });
    const target = route(bridge.url, entry.path);
    const events = await openBridgeEvents(route(bridge.url, "/events"));
    const post = (body: string, url = target, requestHeaders: Record<string, string> = headers) => fetch(url, { method: "POST", headers: requestHeaders, body });
    try {
      for (const token of ["", "incorrect"]) {
        const denied = new URL(target); denied.search = token ? `token=${token}` : "";
        const response = await post(JSON.stringify(entry.input), denied); assert.equal(response.status, 403); await response.text();
      }
      for (const suffix of ["&extra=1", `&token=${target.searchParams.get("token")}`]) {
        const response = await post(JSON.stringify(entry.input), new URL(`${target}${suffix}`)); assert.equal(response.status, 400); await response.text();
      }
      for (const body of ["{", "null", "[]", ...[{ path: "/private/midi" }, { sessionId: "../other" }, ...entry.invalid]
        .map((patch) => JSON.stringify({ ...entry.input, ...patch })), `${JSON.stringify(entry.input)}${" ".repeat(1024 * 1024)}`]) {
        const response = await post(body); assert.equal(response.status, 400, body.slice(0, 120)); await response.text();
      }
      const wrongType = await post(JSON.stringify(entry.input), target, { "Content-Type": "text/plain" });
      assert.equal(wrongType.status, 400); await wrongType.text();
      if (entry.path.startsWith("/score-")) {
        const body = JSON.stringify(entry.input);
        const wrongOrigin = await post(body, target, { ...headers, Origin: "https://foreign.invalid" });
        assert.equal(wrongOrigin.status, 403); await wrongOrigin.text();
        const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
          const outgoing = request(target, { method: "POST", headers: { ...headers, Host: "foreign.invalid" } }, incoming => {
            incoming.resume();
            incoming.on("end", () => resolve(incoming.statusCode));
            incoming.on("error", reject);
          });
          outgoing.on("error", reject).end(body);
        });
        assert.equal(wrongHost, 403);
      }
      const wrongMethod = await fetch(target); assert.equal(wrongMethod.status, 404); await wrongMethod.text();
      assert.deepEqual(calls, []);
      const accepted = await post(JSON.stringify(entry.input), target, { ...headers, Origin: target.origin });
      assert.equal(accepted.status, 200); assert.match(accepted.headers.get("cache-control")!, /no-store/u);
      assert.deepEqual(await accepted.json(), entry.result); assert.deepEqual(calls, [entry.input]);
      await bridge.close(); assert.deepEqual(await events.all(), []);
    } finally { await bridge.close(); }
  });

  for (const ending of ["disconnect", "bridge close"] as const) {
    test(`${label} ${ending} cancels only the read and waits for cleanup`, { timeout: 3_000 }, async () => {
      const entered = Promise.withResolvers<void>(); const aborted = Promise.withResolvers<void>(); const cleanup = Promise.withResolvers<void>();
      const read = async (_input: unknown, signal: AbortSignal): Promise<never> => {
        entered.resolve(); await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        aborted.resolve(); await cleanup.promise; throw signal.reason;
      };
      const bridge = await createChatBridge({ buildState: async () => state, renderHtml: () => "",
        handleCommand: async () => state, handleSend: async () => {}, readSessionArtifact: read, readMidiArtifactDiff: read,
        readScoreArtifactDiff: read, readScoreArtifactDiffLocation: read });
      const controller = new AbortController();
      const pending = fetch(route(bridge.url, entry.path), { method: "POST", headers, body: JSON.stringify(entry.input), signal: controller.signal })
        .then((response) => ({ response }), (error: unknown) => ({ error }));
      let closing: Promise<void> | undefined;
      try {
        assert.equal(await Promise.race([entered.promise.then(() => "entered"), pending.then(() => "settled")]), "entered");
        const command = await fetch(route(bridge.url, "/command"), { method: "POST", headers: { ...headers, "X-Live-Smith-Command-Id": "during-artifact-read" },
          body: JSON.stringify({ kind: "new_session" }) });
        assert.equal(command.status, 200); await command.text();
        let closeSettled = false;
        if (ending === "disconnect") controller.abort(); else closing = bridge.close().then(() => { closeSettled = true; });
        await aborted.promise; assert.ok("error" in await pending);
        if (ending === "bridge close") { await new Promise<void>((resolve) => setImmediate(resolve)); assert.equal(closeSettled, false); }
        else { const response = await fetch(route(bridge.url, "/state")); assert.equal(response.status, 200); await response.text(); }
        cleanup.resolve(); await (closing ?? bridge.close());
      } finally { controller.abort(); cleanup.resolve(); await pending; await (closing ?? bridge.close()); }
    });
  }
}

test("canonical artifact detail and differences read exact Session versions without observing Live", async (t) => {
  const h = await audioStorageHarness(t); let refreshes = 0;
  const interaction: LiveInteractionContext = { presentation: liveContextPresentationFixture("Lead"), summary: "Lead", target: {},
    scope: { kind: "track", identity: "track-1", label: "Lead" } };
  interaction.selectionContext = { refresh: () => { refreshes++; return interaction; } };
  await runAgentFlow({ application: { song: { handle: { id: 1n } } }, environment: { storageDirectory: h.storage },
    ui: { showModalDialog: async (url: string) => {
      const initial = await (await fetch(route(url, "/state"))).json() as ChatDialogState; const sessionId = initial.activeSessionId!;
      const save = (pitch: number, revisionOf?: string) => saveMidiArtifact(h.storage, sessionId, { connectionId: "generator", serverId: "midi", toolName: "make",
        label: "Lead", bytes: midiBytes({ tracks: [noteTrack({ pitch })] }), ...(revisionOf ? { revisionOf } : {}), signal: h.signal });
      const original = await save(60); const revision = await save(72, original.id);
      const reads = [{ pathname: "/session-artifact", body: { sessionId, artifact: { kind: "midi", id: original.id } } },
        { pathname: "/midi-artifact-diff", body: { sessionId, artifactRef: revision.id } }];
      const before = refreshes;
      for (const request of reads) {
        const response = await fetch(route(url, request.pathname), { method: "POST", headers, body: JSON.stringify(request.body) });
        assert.equal(response.status, 200); const result = await response.json();
        if (isSessionArtifactDetail(result)) { assert.equal(result.artifact.ref.id, original.id); assert.equal(result.artifact.versions!.length, 2); }
        else {
          assert.ok(isMidiArtifactDiff(result)); assert.equal(result.baseArtifactRef, original.id); assert.equal(result.modified, 1);
          assert.equal(result.parts[0]!.transposeSemitones, 12);
          assert.deepEqual(result.parts[0]!.properties, { pitch: 1, startTime: 0, duration: 0, velocity: 0 });
        }
      }
      assert.equal(refreshes, before);
      const current = (await listSessions(h.storage)).find((session) => session.id === sessionId)!;
      const other = await createSession(h.storage, { title: "Other", projectKey: current.projectKey, scope: current.scope });
      const selected = await fetch(route(url, "/command"), { method: "POST", headers: { ...headers, "X-Live-Smith-Command-Id": "select-artifact-session" },
        body: JSON.stringify({ kind: "select_session", sessionId: other.id }) });
      assert.equal(selected.status, 200); await selected.text();
      for (const request of reads) {
        const response = await fetch(route(url, request.pathname), { method: "POST", headers, body: JSON.stringify(request.body) });
        assert.equal(response.status, 409); assert.match((await response.json() as { error: string }).error, /active Session/u);
      }
    } },
  } as never, interaction, { renderHtml: () => "<html></html>" });
});

test("score HTTP reads return exact native notes from immutable versions and recheck Session and Live Set authority", { timeout: 10_000 }, async t => {
  const h = await audioStorageHarness(t);
  let refreshes = 0, modelCalls = 0;
  const song = { handle: { id: 1n } };
  const interaction: LiveInteractionContext = { presentation: liveContextPresentationFixture("Lead"), summary: "Lead", target: {},
    scope: { kind: "track", identity: "track-1", label: "Lead" } };
  interaction.selectionContext = { refresh: () => { refreshes++; return interaction; } };
  await runAgentFlow({ application: { song }, environment: { storageDirectory: h.storage },
    ui: { showModalDialog: async (url: string) => {
      const initial = await (await fetch(route(url, "/state"))).json() as ChatDialogState;
      const sessionId = initial.activeSessionId!;
      const session = (await listSessions(h.storage)).find(candidate => candidate.id === sessionId)!;
      const other = await createSession(h.storage, { title: "Other", projectKey: session.projectKey, scope: session.scope });
      const save = (document: ScoreOwnerDocument, revisionOf?: string) => saveScoreArtifact(h.storage, sessionId,
        { document, label: "Score", source: { kind: "editor" }, ...(revisionOf ? { revisionOf } : {}) });
      const leaf = scoreVersionDiffLeafFixture();
      const withNativeId = (xml: string) => importScoreDocument(xml.replace('id="melody"', `id="${longNativeNoteId}"`));
      const base = await save(withNativeId(leaf.before.xml));
      const target = await save(withNativeId(leaf.after.xml), base.id);
      const project = scoreVersionDiffProjectFixture();
      const midi = await importMidiScore(midiBytes({ tracks: [noteTrack({ pitch: 72 })] }), { title: "MIDI source" });
      const projectBase = await save(project.before);
      const projectWithMidi = appendScoreSource(project.before, midi.document);
      const projectTarget = await save(projectWithMidi, projectBase.id);
      const midiSource = projectWithMidi.sources.at(-1)!;
      assert.ok(midiSource.document.groups.some(group => group.kind === "midi"));

      const post = (pathname: string, input: unknown, extraHeaders?: Record<string, string>) =>
        fetch(route(url, pathname), { method: "POST", headers: { ...headers, ...extraHeaders }, body: JSON.stringify(input) });
      const diff = (input: ScoreArtifactDiffRequest) => post("/score-artifact-diff", input);
      const locate = (input: ScoreArtifactDiffLocationRequest) => post("/score-artifact-diff-location", input);
      const pair = { sessionId, artifactRef: target.id };
      const lookup = { ...pair, side: "before" as const, noteId: longNativeNoteId };
      const notation = await scoreNotationDiffProjectFixture();
      const notationBase = await save(notation.before), notationAfter = await save(notation.after, notationBase.id);
      const notationPair = { sessionId, artifactRef: notationAfter.id, scope: "markings-tempo-layouts" as const };
      const snapshot = await listScoreArtifacts(h.storage, sessionId);
      const drafts = await listScoreDrafts(h.storage, sessionId);
      const beforeReads = refreshes;
      const response = await diff(pair);
      assert.equal(response.status, 200);
      const changed = await response.json() as ScoreArtifactDiff;
      assert.equal(changed.scope, "notated-notes");
      assert.equal(changed.baseArtifactRef, base.id);
      assert.equal(changed.counts.modified, 1);
      assert.deepEqual(changed.documentInfoChanges, []);
      assert.ok(changed.rows[0]?.kind === "modified");
      assert.equal(changed.rows[0].before.noteId, longNativeNoteId);
      assert.equal(changed.rows[0].after.noteId, longNativeNoteId);
      for (const [side, step] of [["before", "C"], ["after", "D"]] as const) {
        const response = await locate({ ...lookup, side });
        assert.equal(response.status, 200);
        const result = await response.json() as ScoreArtifactDiffLocation;
        assert.ok("note" in result);
        assert.deepEqual([result.side, result.note.noteId, result.note.pitch], [side, longNativeNoteId, { kind: "pitched", step, octave: 4 }]);
        assert.equal(inspectScoreDocument(result.document).notes.find(note => note.id === longNativeNoteId)?.pitch?.step, step);
      }
      const midiNote = inspectScoreDocument(midiSource.document).notes.find(note => note.kind !== "rest")!;
      const midiLocation = await locate({ sessionId, artifactRef: projectTarget.id, side: "after", sourceId: midiSource.id, noteId: midiNote.id });
      assert.equal(midiLocation.status, 200);
      const midiResult = await midiLocation.json() as ScoreArtifactDiffLocation;
      assert.ok("note" in midiResult);
      assert.deepEqual(Object.keys(midiResult).sort(), ["artifactRef", "baseArtifactRef", "baseVersion", "document", "note", "sessionId", "side", "version"]);
      assert.deepEqual(Object.keys(midiResult.document).sort(), ["format", "pitchView", "revision", "version", "xml"]);
      assert.deepEqual([midiResult.note.sourceId, midiResult.note.noteId, midiResult.document.xml], [midiSource.id, midiNote.id, midiSource.document.xml]);
      const wrongSource = await locate({ sessionId, artifactRef: projectTarget.id, side: "before", sourceId: midiSource.id, noteId: midiNote.id });
      assert.ok(wrongSource.status >= 400);
      assert.match((await wrongSource.json() as { error: string }).error, /note is unavailable/u);
      const result = await diff(notationPair);
      assert.equal(result.status, 200);
      const marks = await result.json();
      assert.ok(isScoreArtifactDiff(marks) && marks.scope === "markings-tempo-layouts");
      const words = marks.rows.find(row => row.category === "annotation" && row.kind === "modified" && row.after.content.kind === "words");
      assert.ok(words?.category === "annotation" && words.kind === "modified");
      const notationLookup = { sessionId, artifactRef: notationAfter.id, side: "after" as const, target: words.after.target };
      const located = await locate(notationLookup);
      const native = await located.json();
      assert.ok(isScoreArtifactDiffLocation(native) && "position" in native);
      assert.deepEqual([native.target, native.position?.measureIndex, native.document.xml],
        [words.after.target, 1, notation.after.sources[0]!.document.xml]);
      const missingBase = await diff({ ...notationPair, baseArtifactRef: "missing-version" });
      assert.ok(missingBase.status >= 400);
      assert.match((await missingBase.json() as { error: string }).error, /Saved score artifact data is unavailable/u);
      assert.deepEqual(await listScoreArtifacts(h.storage, sessionId), snapshot);
      assert.deepEqual(await listScoreDrafts(h.storage, sessionId), drafts);
      assert.equal(refreshes, beforeReads);
      assert.equal(modelCalls, 0);

      let commandId = 0;
      const select = async (id: string) => {
        const response = await post("/command", { kind: "select_session", sessionId: id },
          { "X-Live-Smith-Command-Id": `score-diff-select-${++commandId}` });
        assert.equal(response.status, 200, await response.text());
      };
      const open = fs.open;
      async function readWhileChanging(sha256: string, read: () => Promise<Response>, change: () => void | Promise<void>) {
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const paused = t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
          if (basename(String(args[0])) === sha256) {
            entered.resolve();
            await release.promise;
          }
          return open(...args);
        });
        syncBuiltinESMExports();
        const pending = read();
        try {
          assert.equal(await Promise.race([entered.promise.then(() => "reading"), pending.then(() => "responded")]), "reading");
          await change();
        } finally {
          paused.mock.restore();
          syncBuiltinESMExports();
          release.resolve();
        }
        return pending;
      }
      const changedSession = await readWhileChanging(notationBase.sha256, () => diff(notationPair), () => select(other.id));
      assert.equal(changedSession.status, 409);
      assert.match((await changedSession.json() as { error: string }).error, /active Session changed/u);
      const inactive = await locate(notationLookup);
      assert.equal(inactive.status, 409); await inactive.text();
      await select(sessionId);

      const changedSet = await readWhileChanging(notationBase.sha256, () => locate(notationLookup), () => { song.handle.id = 2n; });
      assert.ok(changedSet.status >= 400);
      assert.match((await changedSet.json() as { error: string }).error, /Live Set changed/u);
      song.handle.id = 1n;

      const archived = await readWhileChanging(base.sha256, () => diff(pair), async () => { await setSessionArchived(h.storage, sessionId, true); });
      assert.equal(archived.status, 404); await archived.text();
      const archivedLocation = await locate(lookup);
      assert.equal(archivedLocation.status, 404); await archivedLocation.text();
      assert.equal(modelCalls, 0);
    } },
  } as never, interaction, { renderHtml: () => "<html></html>", requestModelTurn: async () => { modelCalls++; return { content: "", toolCalls: [] }; } });
});
