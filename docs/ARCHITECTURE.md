# Live Smith Architecture

[Home](../README.md) · [User guide](USER_GUIDE.md) · [Model connections](MODEL_PROVIDERS.md) · [Development](DEVELOPMENT.md) · **Architecture**

[Module map](#module-map) · [Host compatibility](#extension-host-compatibility) · [Model backends](#model-connection-boundary) · [Plugins](#plugin-boundary) · [Skills](#skill-boundary) · [Attachments](#attachment-boundary) · [Artifacts](#artifact-boundary) · [Storage](#durable-local-storage)

## Request paths

[Activation](../src/extension.ts) creates one Live mutation queue and passes it
to the window host and the local MCP service. A chat turn, a score edit and an
external tool call have different entry points. They share the queue when
writing to the Set.

| Entry point | Who handles the request | Where to follow the result |
| --- | --- | --- |
| Chat | [Agent flow](../src/app/agent-flow.ts) handles the bridge and Session. [Agent request](../src/app/agent-request.ts) prepares model input and runs the tool loop. | [Model request flow](#model-request-flow) · [Approval and Undo](#approval-and-undo-semantics) · [Session history](#conversation-history-and-message-actions) |
| Score editor | The [score window](../src/app/score/windows.ts) opens a draft. The [score core](../src/score/editor.ts) applies notation edits. Publishing and linked edits bind parts to Live Clips. | [Score document](#score-documents-and-editing) · [Part mapping](#batch-publishing-to-live) · [Linked edits](#linked-edits-and-undo) |
| Interactive MIDI tool | [Tool windows](../src/app/tools/interactive-windows.ts) host a saved definition. The host owns execution, presets and saved results. | [Interactive tools](#interactive-midi-tools) · [Embedded scores](#score-working-copies-in-tools) · [MIDI previews](#embedded-midi-previews) |
| External MCP client | The [MCP service](../src/app/mcp/service.ts) authenticates the client and routes tool calls to its bound Session. | [MCP server](#local-mcp-server) · [Session Edit Scope](#session-edit-scope) · [Tool permissions](#mcp-tools-and-authority) |

The [mutation queue](../src/app/live-mutation-queue.ts) serializes writes.
Callers recheck target identity, permissions and state after entering the queue.
[Receipts](#bridge-publications-and-authoritative-receipts) record outcomes
across disconnects. [Session scope](#scope-identity-and-lifecycle) and
[durable storage](#durable-local-storage) determine which data survives a restart.

For implementation changes, start with [adding a Live action](#adding-a-live-action)
or [adding a model protocol](#adding-a-model-protocol). See the
[provider reference](MODEL_PROVIDERS.md#connection-backends) for wire formats
and the [development guide](DEVELOPMENT.md#verification) for verification.

## Module map

```text
src/
  extension.ts
    Registers Ableton commands and context-menu entrypoints.

  app/
    agent-flow.ts
      Owns the Agent runtime, bridge commands, OAuth readiness, and errors.
    window-hosts.ts
      Selects the persisted window host and owns one reusable browser runtime.
    agent-request.ts
      Runs one provider-neutral agent request, including attachment/Skill
      context, trace persistence, approval, preflight, and Live execution.
    live-mutation-queue.ts
      Serializes validated Live plans across dialogs in one extension activation;
      the caller revalidates state after acquiring the queue.
    midi-artifact-import.ts
      Validates Session artifact ownership and mediates queued Live MIDI import.
    network.ts
      Binds storage-scoped proxy settings to shared Fetch and WebSocket clients
      for model providers, audio services and Plugin applications.
    chat/
      chat-bridge.ts, chat-bridge-http.ts
        Own authenticated HTTP/WebSocket state, command admission, body bounds,
        correlation IDs and safe bridge errors.
      steering.ts, error-routing.ts, global-settings-events.ts
        Own follow-up admission, UI error routing and global settings notices.
    score/
      entry-menu.ts, windows.ts, window-bridge.ts, window-state.ts
        Open score windows and mediate draft revisions, edits and export.
      publication-operation.ts, publication-mapping.ts, publication-scene.ts
        Bind destinations, obtain approval and reconcile published Clips.
      live-window.ts, project-live-operation.ts, set-operation.ts
        Coordinate linked edits, Clip readback and Set-level controls.
    tools/
      tool-scope.ts, tool-approvals.ts, live-tool-execution.ts
        Check permissions and coordinate approval and execution of Live tools.
      interactive-windows.ts, interactive-runner.ts, interactive-scores.ts
        Host saved tools, run their algorithms and manage embedded scores.
    mcp/
      service.ts, server-transport.ts, tool-runtime.ts
        Serve external clients, authenticate requests and bind Session tools.
    audio/
      audio-generation.ts, audio-processing.ts, audio-polling.ts, audio-job-runtime.ts
        Coordinate remote tasks, durable audio jobs, recovery, bounded polling
        and prepared output retrieval.
      audio-asset-sources.ts, request-audio-sources.ts
        Bind admitted audio, stage Session outputs and mediate Live Project import.
      request-audio-tools.ts, audio-parameter-tool.ts
        Assemble request-bound tools and explicit parameter-panel execution.
      suno/
        suno-session-manager.ts, suno-model-catalog.ts, suno-upload.ts,
        suno-human-verification.ts, suno-parameter-suggestions.ts
          Own account lifecycle, catalog admission, upload receipts, user-driven
          verification and account-bound parameter suggestions.
    plugins/
      request-plugin-tools.ts
        Discover enabled installed and standalone MCP tools for one request,
        bind admitted configuration and permissions, and mediate artifacts.
      integration-connections.ts, built-in-plugin-runtime.ts
        Resolve private Connection snapshots and bind host networking, private
        credential callbacks and provider application workflows to Plugin factories.
      plugin-apps.ts, plugin-app-sandbox.ts, plugin-parameter-tool.ts
        Own MCP App sessions, browser sandbox resources and panel invocation.
      plugin-lifecycle.ts, user-skill-lifecycle.ts
        Own package/Skill installation, replacement, permission changes,
        dependent Session cleanup and uncertain-commit reconciliation.
    model/
      model-request.ts, model-reconnect.ts
        Resolve saved Session model selection, assemble provider-neutral requests
        and capability previews, and bound retries before model-turn acceptance.
      model-auth-send-fence.ts, profile-settings-events.ts
        Serialize Profile OAuth edits and sends, and publish committed settings notices.
      dialog-model-state.ts
        Owns dialog model catalogs, discovery receipts, OAuth projections and
        browser login lifetime. Admits catalogs against the current authentication
        generation and binds model requests to the admitted backend. Coordinates
        Profile credential cleanup and backend release when the dialog closes.
      dialog-model-backends.ts
        Own lazy shared OAuth lease acquisition, acquisition cancellation,
        backend invalidation and ordered release for one dialog.
    context/
      attachment-context.ts, skill-context.ts
        Select bounded attachment and Skill data without exposing storage details.
      session-context.ts, context-compaction.ts
        Derive scoped recovery context and bounded model checkpoints from events.
    session/
      session-mutation-fence.ts, session-claims.ts
        Serialize same-Session mutations and track active dialog ownership.
      session-tool-catalog.ts
        Assemble Session tool views without invoking tools.
      session-search.ts, search-contracts.ts
        Search local Session names and chat messages with bounded result pages.
      session-activity.ts
        Derive chat activity time independently of Session metadata revisions.
      session-artifacts.ts
        Project saved MIDI, audio, score, tool and parameter versions into the catalog.
      session-lifecycle.ts
        Own metadata-first deletion, pending cleanup and startup orphan
        reconciliation through the shared Session mutation boundary.
      session-approval-events.ts, session-edit-scope-events.ts,
      session-model-selection-events.ts, session-state-events.ts
        Publish committed Session metadata and scoped state invalidation.

  agent/
    action-schema.ts
      Single-source action descriptors that derive types, JSON schemas,
      runtime parsing, and model examples.
    actions.ts
      Plan validation, confirmation summaries, the action prompt, and the
      shared action-to-observation routing used by preflight and recovery.
    edit-scopes.ts
      Supported Session edit categories, strict scope parsing, and permission
      denial independent of the selected approval mode.
    loop.ts
      Provider-neutral bounded tool loop with cancellation and safety limits.
    progress.ts, system-instructions.ts
      Agent-facing progress labels and model instructions.

  attachments/
    audio.ts
      Strict, bounded WAV/MP3 inspection without decoding, executing metadata,
      or changing the owned source bytes.
    processor.ts, ooxml*.ts, odf.ts
      Inspect PDFs and enforce limits on ZIP and XML documents.
    office-parser.ts, office-parser.worker.ts
      Bundled officeparser/SheetJS extraction, visibility policy, presentation
      ordering, and bounded text projection in an owned Node worker.
    rich-rtf.ts
      Bounded built-in RTF visible-text and encoding extraction.

  audio-services/
    contracts.ts
      Typed audio protocol operations, private remote locators, historical job
      compatibility, and immutable audio asset contracts.
    lalal/
      LALAL.AI Public API v1 upload, multistem submission, task checks and
      cancellation, bounded protocol decoding and credential-free downloads.
    elevenlabs/
      Official music and sound-effect requests, bounded MP3 responses, and
      cancellation without automatic regeneration.
    google-lyria/
      Stateless Lyria Interactions generation plus bounded Lyria RealTime WSS
      collection, strict inline/base64 decoding, and PCM-to-WAV packaging.
    mureka/
      Official prompt-to-song and instrumental task submission, typed polling,
      stable output collection, and validated credential-free provider media
      downloads.
    suno-platform/
      First-party Suno Platform API-key generation, task polling, and bounded
      credential-free media collection through api.suno.com.
    sunoapi/
      SunoAPI submission and polling at the user-configured base URL, with
      credential-free provider media downloads.
    suno/
      Experimental Suno.com account-bound generation, custom parameters,
      extension/whole-song requests, bounded catalog/library reads, short-lived
      session-token exchange and authorized MP3 preparation with allowlisted CDN
      downloads. No browser impersonation or automatic download authorization.
    response-bytes.ts
      Shared bounded decoded-body reads with periodic cancellation yields and
      exact Content-Length checks only for unencoded responses.

  plugins/
    contracts.ts, manifest.ts, archive.ts
      Provider-neutral Plugin/package/tool contracts plus strict portable, Codex,
      and Claude manifest and bounded ZIP decoding.
    registry.ts
      Combines admitted built-in, installed, and standalone MCP toolsets and routes exact
      namespaced calls without a central operation switch.
    integration-connections.ts
      Plugin-owned and standalone MCP Connection configuration, write-only
      secrets, public views, and frozen schema-8 AudioService migration.
    builtins/
      Immutable provider Plugin definitions. Each definition owns its Connection
      descriptor, complete `tools()/parse()` contract, model constraints, and
      protocol factories.
    mcp/
      Bounded stdio and Streamable HTTP MCP configuration, lifecycle, tool
      discovery, invocation, cancellation, and result validation.
    artifacts.ts
      Read-only MIDI/audio staging and declared MIDI/WAV/MP3 output validation; never grants a
      Plugin direct Live mutation authority.

  skills/
    builtins.ts
      Bundled, read-only arrangement Skill registry and merged availability
      projection.
    format.ts
      Strict UTF-8 `SKILL.md` parser and safe Skill ID/summary contracts.
    plugin-package.ts
      Loads direct namespaced Skills from enabled immutable Plugin packages.

  live/
    action-bindings.ts
      Binds existing action targets to SDK handles and revalidates them after
      confirmation so ordered structural edits cannot drift to another object.
    context.ts
      Converts Live objects and selections into model-readable context.
    observer.ts
      Reads allowed Live state for model tools.
    object-id.ts
      Shared browser and host validation for serialized SDK object identities.
    preflight.ts
      Fingerprints action-specific Live identities and overwrite-sensitive state
      for revalidation immediately before execution.
    action-permissions.ts
      Derives complete-plan and per-action write scopes from bound Live objects,
      including the contents affected by container operations.
    executor.ts
      Applies validated and confirmed actions to the Live Set.
    audio-attachment-source.ts
      Reads an SDK-created temporary audio render through a bounded,
      race-checked regular-file snapshot without exposing its path.

  score/
    document.ts, index.ts, editor.ts
      Keep MusicXML, musical time and editing history consistent.
    project.ts, project-edits.ts, project-notation.ts
      Map occurrences to sources, apply project edits and project notation.
    note-performance.ts, midi-export.ts, midi-export-mixed.ts
      Resolve performance timing and encode MIDI for one or more sources.

  tools/
    contracts.ts, author-contract.ts, score-contract.ts
      Define saved interactive tools and the API available to tool authors.

  model/
    contracts.ts
      Normalized conversation, visible reasoning, tool-call, and model-turn
      contracts.
    profile.ts
      Named connection Profile, per-model configuration, and structural
      validation contracts.
    provider.ts
      Separates persisted Profile collections from the one effective runtime
      model, and owns normalized capability/evidence, context-usage, tool,
      transport, OAuth-auth, and backend contracts.
    reasoning.ts
      Defines reasoning effort values and validates reasoning selections.
    capabilities.ts
      API-mode fallbacks, known model policies, and manual override resolution.
    backend-registry.ts
      Exposes distinct Direct API and OAuth subscription backend contracts and
      owns one lazily created slot per subscription Profile/provider connection.
    shared-backend-manager.ts
      Ref-counts one OAuth backend manager per canonical storage directory.
    registry.ts
      Selects a Direct API transport from a validated API family/mode pair.
    oauth/
      credential-manager.ts, openai.ts, anthropic.ts, google.ts
        Profile/provider-scoped OAuth login, refresh, credential ownership, and
        safe account-state projection.
      openai-codex-protocol.ts, anthropic-protocol.ts, google-protocol.ts
        ChatGPT Codex Responses, Anthropic OAuth Messages, and Google
        Antigravity mapping into the common model-turn boundary.
      direct-transport-adapter.ts, google-catalog.ts
        Request-scoped adaptation into shared Direct transports and the bounded
        Antigravity catalog.
    transports/
      openai-responses.ts
      openai-chat.ts
      anthropic-messages.ts
      Protocol serialization, streaming, tool calls, and opaque state replay.
      openai-http.ts, anthropic-http.ts, provider-error-body.ts,
      openai-errors.ts, anthropic-errors.ts, retry-after.ts,
      server-sent-events.ts
      Explicit HTTP headers, endpoint resolution, bounded provider-error
      classification, and shared SSE framing without provider SDK runtime
      dependencies.

  runtime/
    system-browser.ts
      Validates browser destinations and delegates to the system handler.
    system-open.ts
      Dispatches caller-admitted URLs or local file copies to the fixed macOS
      or Windows default-application handler, without a shell.
    oauth-browser.ts
      Opens one allowlisted pending OAuth HTTPS URL through fixed macOS or
      Windows default-browser commands after provider login acquisition succeeds.
    host.ts
      Resolves host-provided Fetch and Abort APIs with explicit capability
      errors and shared cancellation checks.
    proxy-fetch.ts
      Resolves the saved No proxy, System proxy, or Manual proxy route shared by
      provider Fetch and WebSocket requests.
    proxy-websocket.ts
      Opens bounded direct, HTTP(S)-proxy, or SOCKS-proxy WebSockets with
      header-only provider authentication and cancellable text-message reads.
    network-proxy-error.ts
      Defines the fixed credential-free proxy diagnosis preserved through
      Direct API and OAuth error boundaries.
    undici-network-fetch.ts
      Applies isolated direct/proxy dispatchers to the host-provided Fetch and
      reselects the route for redirect targets without changing process-global
      network configuration; only a selected proxy hop failing before response
      headers is identified as a proxy error.
    network-node-globals.ts
      Supplies explicit Node URL, Blob, Buffer, process, immediate, and
      microtask bindings to bundled network libraries in the restricted
      Extension Host VM.
    system-proxy.ts
      Reads static macOS routes through fixed `scutil --proxy`, or current-user
      Windows Internet Settings through a fixed, read-only `reg.exe query`, and
      returns only validated, credential-free routes. Windows machine-scoped,
      connection-specific, and automatic PAC/WPAD routes remain outside this
      static reader; visible root automatic settings are rejected, not
      evaluated.

  storage/
    scope.ts
      Canonicalizes the Ableton-provided storage path once so every process,
      transaction, fence, and event registry shares one physical identity.
    settings.ts
      Explicit named-profile CRUD and global settings persistence.
    oauth-credentials.ts
      Strict private OAuth credential storage keyed by Profile and provider,
      refresh-token rotation, connection-finalization cleanup, logout deletion,
      and deterministic one-time legacy migration.
    settings-migrations.ts
      Current-schema validation plus registered adjacent-version migrations
      for historical settings files.
    persistence.ts
      Serializes operations per storage directory and tracks transactions
      whose commit outcome is unknown.
    sqlite.ts
      Manages records, inline chunks, media references, revision-bound reads
      and legacy data migration.
    media-files.ts
      Stages private media, reads and writes chunks, reuses files by digest
      and cleans up unreferenced objects.
    model-cache.ts
      Connection-fingerprint-slotted raw Direct API model-metadata cache;
      unsaved Draft discovery cannot evict another connection's slot, and an
      exact legacy Profile-ID slot remains read-only fallback;
      Live Smith's normalized subscription catalogs stay modal-only.
    events.ts, sessions.ts
      Chat session metadata, narrow Profile/model/reasoning selections, and the
      canonical event history.
    attachments.ts
      Validate image format and dimensions. Manage private attachment blobs,
      integrity metadata, ownership, quotas and Session-scoped cleanup.
    skills.ts
      Private bounded Skill catalog with recoverable replacement/deletion and
      selected-definition integrity checks.
    plugins.ts
      Private immutable Plugin archives, approvals, materialized runtime trees,
      separate mutable data directories, and recoverable catalog mutations.
    midi-artifacts.ts
      Immutable Session-owned Standard MIDI files and their version metadata.
    device-parameter-artifacts.ts
      Immutable parameter snapshots, durable application baselines and small
      per-parameter progress records, with Session-owned cleanup.
    score-drafts.ts, score-artifacts.ts, score-content.ts
      Editable drafts, saved score versions and associated content.
    score-live.ts, score-live-project.ts
      Persist target bindings, pending changes and confirmed Clip receipts.
    tool-artifacts.ts
      Versioned tools, per-version presets and independent run receipts.
      Session lists read summaries only.
    audio-artifacts.ts, audio-storage-budget.ts
      Immutable Plugin and portable Library audio, exact reads and the aggregate
      budget shared with provider-job assets.
    material-library.ts, material-reference.ts
      Global favorite ownership, bounded previews and copy-by-reference for
      exact MIDI, audio, score and tool versions.

  ui/
    chat-state.ts
      Safely serializes modal state plus the source identity and evidence for
      capability/model discovery results.
    chat-document.ts
      Composes the production and DOM-test chat document from one fragment map.
    templates/chat-dialog.html
      Chat layout and styles.
    client/*.script.html
      Shared WebView host adapter plus Profile/model settings, bridge lifecycle,
      attachment, local and Plugin Skill, Plugin manager, Connection, tool
      inspector, composer input, and session/timeline factories.
      The composer-input factory owns prompt commands, completion, and keyboard
      semantics; Bootstrap owns final composer/status presentation and explicit
      dependency and operation-policy wiring.
    client/score-window.ts, client/score-component.ts, client/score/workspace.ts
      Share the editing workspace between standalone and embedded scores.
    client/notation/
      Render scores, paginate layouts and prepare PDF and SVG output.
    client/markdown-renderer.ts
      Shared sanitized Markdown rendering for conversation content and the
      read-only built-in Skill viewer. Unresolved provider citation markers,
      including partial streaming markers, stay out of rendered prose; code
      spans and fenced code retain their literal content.
    client/wire-contracts/
      Browser-safe validators for untrusted model, Session, Plugin and bridge
      state data. Inputs are unknown; output guards and allowed field names
      reference canonical public DTO types.
    client/session-search.ts
      Owns Session search queries, cancellation, refresh and pagination state.
    client/connection-state.ts
      Owns one confirmed Connection snapshot, audio drafts and editor selection.
      Audio form values are derived projections; the full snapshot retains
      installed-Plugin and standalone MCP fields and ordering.
    client/audio-connection-editor.ts
      Owns form rendering/events, submission state, account controls,
      catalog presentation and transient secret input lifetime.
    client/audio-results.script.html
      Owns audio task cards, local and remote playback, pending download
      confirmation and result actions. Reads current Connection and account
      projections; sends commands through the bridge.
    client/bridge-contracts.ts
      Browser bundle entry registering typed validators, Connection state and
      Connection editor factories before the bridge and UI bootstrap.
```

### Extension Host compatibility

Extension code imports Node runtime values such as `URL`, `Buffer`, and process
data from their `node:` modules. Host-provided Fetch defaults and Abort APIs are
resolved only through `runtime/host.ts`, which reports missing capabilities
explicitly. `runtime/cancellation.ts` provides the platform-neutral cancellation
check, re-exported by the host boundary and shared with browser clients. Browser
controllers use their own `window.AbortController`. Provider HTTP traffic uses
that host Fetch with the pinned, lazily loaded Undici dispatcher graph in
`runtime/undici-network-fetch.ts`. Provider WSS traffic uses the bundled `ws`
client with explicit HTTP(S) or SOCKS proxy agents. Bundle-time Node bindings
provide the Node facilities expected by bundled dependencies; host Fetch remains
the network entrypoint. The host evaluates the extension bundle as a
script, so the CommonJS output is wrapped in a function to keep third-party
top-level declarations out of the host's global object. Route selection
remains in `runtime/proxy-fetch.ts` and is consumed by both network paths, so
No proxy, System proxy, and Manual proxy do not mutate the Extension Host's
process-global dispatcher or affect another extension. `model/json-clone.ts` clones
provider/Profile JSON without depending on `structuredClone`. `build.ts`
checks these boundaries and smoke-loads the extension entrypoint without ambient
Web APIs, while the runtime suite sends real direct and CONNECT-proxy requests
through an equivalent restricted VM. A successful Node import alone is not
proof of Extension Host compatibility. Byte-input boundaries use
`node:util.types.isUint8Array`, not realm-local `instanceof`: Node Buffers and
host-returned byte arrays may have a different intrinsic prototype in the
isolated VM. Genuine byte views retain the same size, format, ownership and
integrity checks; other views and prototype/tag lookalikes are not accepted.
`runtime/node-byte-globals.ts` binds bundled libraries' byte constructor to the
intrinsic used by Node Buffer. The lexical build injection keeps archive decoding
and integrity validation compatible with host-owned bytes while preserving the
VM's global constructor. The MXL runtime suite executes the bundled parser in a
separate VM against stored and compressed entries.
Direct `node:child_process` imports in project source are limited to
`runtime/system-open.ts`, `runtime/system-proxy.ts`,
`runtime/suno-human-verification.ts`, and `runtime/native-chat-window.ts`. These
modules run fixed OS handlers, read-only system-proxy queries, and the bundled
macOS verification and chat applications.
Approved MCP stdio servers use the official MCP SDK's process transport; their
command, environment, authorization, and cleanup contracts are described under
[MCP tools and authority](#mcp-tools-and-authority). The verification helper's
private input, bounded result, and lifecycle are described under
[external audio processing](#external-audio-processing).

## Score documents and editing

[Revisions](#document-revisions-and-transactions) ·
[Annotations](#annotations-and-review-comments) ·
[Rhythm and voices](#rhythm-and-voice-transformations) ·
[MIDI performance](#midi-input-and-performance) ·
[Layout](#part-and-page-layouts) · [Window](#standalone-score-window) ·
[Publishing](#batch-publishing-to-live) · [Linked edits](#linked-edits-and-undo)

`src/score/` stores notes, staves, voices, lyrics, articulations, and third-party extensions
in a complete MusicXML document. `xml.ts` uses xmldom to parse and serialize the document.
`index.ts` uses Fraction to index exact beat positions, transpositions, and tunings. Within
a measure, clef, transposition, and tuning changes apply across voices in musical time.
Attributes take effect before notes at the same beat. The next measure inherits the final
state in musical time, and the XML retains the original voice order.

In `index.ts`, `StaffSetup` tracks each staff's uncapoed tuning, capo position, effective
open-string pitches, and explicit alternate staff role. Each staff inherits its own state
in score time. `staff-tuning.ts` reads capo declarations. It also reads and writes the
processing instruction that clears inherited tuning. The editing index adds the capo offset
to the uncapoed pitches. Written pitch and transposition determine the sounding pitch
of native notes. Local tuning and capo declarations carry forward independently. An
invalid capo leaves the effective open-string pitches unknown until a valid declaration
takes effect.

Temporary clipboard sources index a snapshot of the effective open-string pitches
directly, preserving microtones, out-of-range values on unused strings, and unknown slots.
`pitch-arithmetic.ts` provides exact rational arithmetic for decimal values and formats
valid MusicXML decimals. Indexing, string and fret conversion, and pitch views all use
the same precision. Each MIDI output retains its integer pitch constraints.

`staff-role-types.ts` defines staff role positions, inspection results, and the
`set-staff-role` command. `staff-role.ts` reads and writes inheritable roles in native
MusicXML `staff-details/staff-type` elements. The window and the model use the same
editor entry point. Setting `regular`, `alternate`, or `ossia` and clearing a local
declaration use the standard edit transaction. Project views resolve the source first
and apply the edit at source scope. Tuning, capo, and other staff declarations at the
same beat retain their respective owners. The existing alternate staff rules determine
playback eligibility.

MusicXML `staff-size` stores the scale of reduced staves. Each staff tracks its normal
size and current ossia size separately. Project excerpts and repeat reentries carry the
context needed to restore the normal size. `staff-engraving.ts` scales staff lines,
noteheads, and symbols in local staff coordinates. Curves between staves of different
sizes use each endpoint's own staff for positioning. Before pagination, the layout engine
uses actual staff heights to compute spacing and collision profiles. Continuous view,
page view, export, and mouse hit testing share the same geometric transforms.

`instrument-change.ts` writes the text, instrument ID, MIDI Bank/Program, transposition,
and clef at a position as one editable MusicXML marking. `instrument-change-read.ts`
identifies these declarations and the applicable instrument presets. Measure and beat
determine the scope of a notation change. Comparisons of performance events with offsets
use their effective times. Edits preserve sounding pitches and note identities and reject
ancillary data that cannot be converted losslessly.

Project excerpts and standalone parts derive their initial sound from the instrument
active in the source. Trimming preserves the performance identity of instrument changes.
At the start of a slice, playback applies the inherited sound first, then the new marking.
Octave-only transpositions and part overrides are restored from their respective native
declarations.

`staff-tuning-types.ts` defines position-based tuning edits and queries.
`staff-tuning-inspect.ts` maps a display position in a project's full score or a named
part to its source and reads the open-string note names, capo position, and native
declaration status of each. The window, embedded component, and model share this query.
The host checks drafts and revisions for the window and component. The model reads the
exact score version. Queries keep each view independent.

`set-staff-tuning` updates local fields on the native staff and preserves sounding
pitches and performance bindings. The project resolves the source from the display
position at the requested revision. Publishing reprojects every occurrence that refers
to that source. Changes to the staff line count and tuning resets at the same beat
determine which string slots remain valid. The capo carries forward independently.
Fingering calculations use actual string occupancy and sustained notes on the staff to
move notes between strings as needed. Subsequent string and fret input in the same batch
uses the current tuning of the source candidate. Identical requests from multiple
occurrences for the same native field merge into one edit. Conflicts roll back the
entire batch. Edits that leave the source text unchanged retain the revision. Existing
source owners validate MIDI and Clip data.

`clefs.ts` builds a shared clef catalog from G, F, and C clefs on lines 1 through 5.
G2, F4, C3, and C4 retain the names `treble`, `bass`, `alto`, and `tenor`, respectively.
Other positions use codes such as G3 and F2. The edit schema, native declaration index,
symbol catalog, and property forms share this catalog. The separate `octaveChange` field
accepts 0, ±1, and ±2. Omitting it preserves the original declaration. An explicit 0
removes a plain octave element or writes 0 in place when the element carries extensions.

`declaration-index.ts` assigns positions and stable identities to clefs, key signatures,
and time signatures. It distinguishes native declarations from context added for display.
`declaration-edit.ts` and `set-clef.ts` use the same structural transaction to update or
move declarations by part, staff, and beat position.

`instrument-definition.ts` stores `{ clef, octaveChange? }` per staff. The octave change
defaults to 0. Private presets retain schemaVersion 1 and share a validator for reading
and writing. `part-template.ts` writes native `clef-octave-change` elements when creating
a score or adding a part. The instrument's `transpose` setting independently determines
how written pitches map to sounding pitches. Clef changes preserve the music and
performance data.

`meter-edit.ts` rebars the score while preserving absolute beat positions and performance
endpoints. It reuses the existing logic for moving musical streams, handling ties, and
tracking source timing residuals. Grouped meters, pickups, and fixed structural boundaries
all affect the new measure boundaries. The editor checks project aliases against the
source, part, staff, and original node together. The source retains ownership of hidden
ranges.

`files.ts` accepts UTF-8, UTF-16 with a BOM, and MXL archives, reading the first rootfile
in each archive. It decompresses content in memory only and uses adm-zip to check integrity
and uncompressed size. All working documents use MusicXML 4.0, including the standard
partwise DOCTYPE. Internal subsets, custom declarations, comments, and processing
instructions survive conversion. The original bytes of each import are stored separately.

### Document revisions and transactions

A persisted leaf score uses a `ScoreDocument` with `format: 'musicxml'`, `version: 2`,
`revision`, `xml`, `groups`, `bindings`, and `defaults`. The `groups` array holds MIDI
and Clip performance groups. Each entry in `bindings` identifies a notehead's performance
source by group ID and source ID within that group. The `defaults` array selects the
performance group for new notes in each part. New scores and standard MusicXML imports
start with three empty arrays. MIDI imports and Clip captures create `midi` or `clip`
groups and their routes directly in the leaf score. Unbound notes derive their
performance from the XML.

`leaf-transaction.ts` synchronously computes complete candidates for edits, pastes, and
cuts, retaining source data, feedback, and the input revision. `editor.ts` exclusively
owns the published document content, document view, monotonically increasing revision,
and full undo history. Initialization and writes return a Promise. Once the editor has
validated all candidate data and prepared the canonical XML view, it rechecks cancellation,
ownership, and the base revision. It then swaps the content, view, and history in a single
step. Undo and redo move entries between history stacks only after preparation succeeds.
Batches with no changes retain the revision and redo history.

Synchronous reads through snapshot and documentView, clipboard preparation, and history
availability checks always use the complete published state. The leaf score view consumes
canonical XML directly. The MIDI and Live outputs each check their own capabilities.

Pitch, string and fret, lyric, articulation, and rest entry use the same batch entry point
as adding notes to chords and deleting notes. A failed batch leaves the original document
intact. Editing a sustained note covers its tied segments. Removing the first note of a
chord preserves the voice's cursor span and the editing layers for beams and tuplets.
Each new note gets a distinct identity so a selection left over from a deletion cannot
match a new note.

For pitched and TAB input, `insert-event` and `add-chord-note` support instrument
selection. So do `set-pitch` and `set-tab` when converting a rest to a note. Each accepts
an `instrumentId` from the target part. Manual input and tool calls use the same rules
for instrument availability and inheritance at each beat. An in-place overwrite looks
up the instrument by staff, voice, and onset. A note added to a chord inherits the
selected notehead's instrument. Tied segments across measures share one assignment.
Project projections map instrument IDs back to the source alongside note IDs.

In MusicXML-only batches of pitch and fingering edits, the identities of a sustained
note's segments stay fixed between structural edits. Each command reads the current
pitch and tuning. Structural edits trigger a fresh analysis of the relationships.
Temporary unisons retain the intended logical targets. Preexisting ambiguity still
rolls back the entire batch.

Each part deletion coordinates the XML and source transactions as the command runs and
leaves at least one part. `measure-timeline.ts` pairs controlling measures across parts
in order to form shared control groups. Within each group, non-controlling measures
accumulate according to their actual spans. The longest part span in the group sets the
distance to the next shared anchor. The original index retains part-local coordinates.
The shared clock maps positions by partId and original measureIndex and explicitly
reports gaps and the end of the score.

A measure's right barline falls at its successor's left boundary or at the end of the
current control group. Notes, sources, and local cursors retain their own content
endpoints. When several zero-duration controlling measures share an instant, structural
positions still record the original measure and the order of the control groups.

Deleting a part preserves shared anchors with silent cursor spans and transfers
score-wide tempos, time signatures, and repeat boundaries where possible. The editor
checks time signature scope by part and staff and reports a conflict if it cannot
preserve that scope. A shared grace-note make-time requires a separate timing edit when
no surviving part supplies an equivalent value and the change affects the score-wide
timeline or surviving performance controls. A trailing zero-duration measure requires
a separate measure or timing edit if the surviving part's inherited meter cannot
represent it.

The editor removes obsolete source bindings by note identity and preserves the original
MIDI controls and other channels. When part-local coordinates change, it relocates
endpoint residuals to preserve actual MIDI and Clip performance timing. All commands in
a batch share one revision and one history entry.

### Measures and local meters

`insert-measures.ts` inserts a score-wide interval at an original measure boundary in the
reference part. A numeric end position uses that part's last right barline. Omitting the
boundary appends measures at the end of the full score. `measure-structure.ts` fills in
gaps as needed and splits original measures in other parts that straddle the shared
insertion point. It returns the original note identity for each continuation segment.
Layout applies multiple boundaries in batches by original measure, using the same
structural splitting rules.

`measure-declarations.ts` reads the full set of active declarations by musical time and
staff scope. The time signature just before the boundary determines the inserted length.
At the beginning of the score, the original opening meter applies. A pickup retains its
actual span. Free meter requires an explicit rational duration. The inserted region uses
the selected staff's meter. At the original successor, each staff resumes its native
meter. Original measure labels and the identities of notes and annotations survive
insertion.

Generated measures inherit the active clef, key signature, tuning, and transposition.
They record time signatures only for scopes that change. Restoration takes existing
authored declarations at the successor into account. An insertion at the beginning moves
reusable initial settings with their original IDs. Any restorations needed for native
polymeter and changes within the original measure stay at their musical positions.
Automatic continuation extends the score according to the current clock, preserving
each staff's own notation.

`meter-scope.ts` distinguishes the time signature on a staff from the clock that sets
measure length. Native MusicXML uses the declaration order of unnumbered time signatures
and those on the first staff. `staff-meter.ts` represents local meters by setting
the `number` attribute on a standard `time` element. A `live-smith-meter` processing
instruction records the role. Editing or removing a first-staff time signature that
supplied the clock preserves the original duration in a hidden time signature. The index,
MIDI, and the import baseline all read the clock through `primaryTime`. The declaration
editor lists only notation objects it can locate. Local edits use the same revision,
undo history, and part mapping and skip both measure restructuring and performance
rebuilding.

The `live-smith-barlines` processing instruction stores independent barline settings and
the offset of an excerpt's start within its local measure. `staff-barlines.ts` accumulates
rational beat lengths separately for each staff on the shared clock. It starts counting
again at the next effective time signature on that staff. Project meter changes preserve
the time signatures and declaration identities of independently barred staves. Original
nodes identify zero-duration measures. `staff-barline-engraving.ts` splits notes and rests
that cross barlines only in the engraving copy. Hit testing maps back to the original
notes.

Left and right repeat boundaries stay with their respective physical barlines. An ordinary
final barline can move to the new end. Control groups pair in encoded order, and measure
numbers retain their display semantics. A single part counts from its own origin. If a
multipart score lacks an initial controlling origin, a diagnostic identifies the part
and measure.

The source transaction for an insertion captures both shared and part-local endpoints.
Sources after the insertion move at both ends. Sustained sources that cross the boundary
extend at the end. Sources ending at the boundary retain their original end. New
continuation segments bind to the original source. Each residual changes by the
difference between the actual source displacement and the local coordinate displacement.
Later duration edits in the batch read the updated residuals.

XML-only continuations follow the actual sound tie conditions. New segments preserve the
necessary pitch, instrument, staff, voice, TAB, and tie semantics. Notation and performance
offsets map independently. Grace notes stay associated with the principal note or the
preceding note that supplies their time. The shared playback timing algorithm resolves
borrowed time and make-time.

Insertion feedback identifies the first new measure, selected staff, and requested voice.
The voice defaults to `1`. Insertion clears note and annotation selections. The UI, SDK,
and model use the same domain edit transaction. Public commands and extended commands
for trusted windows are generated from the same edit definitions.

### Annotations and review comments

Leaf scores and projects store review comments in the top-level `reviewComments` field.
A comment can target a native written notehead with an offset within its segment, a time
range on a staff, or a beat position on a project track. Project projections place markers
on screen using each playback visit's persistent occurrence and the range of native
measures it covers. Native music transactions track which noteheads survive and how staff
time shifts. When a target disappears, a source comment retains its last position in the
source score. Occurrence and project track comments retain their last positions in the
project projection.

A comment's `resolution` is either `open` or `resolved`. Stored comments omit the field
for `open`. Views, model pages, and version comparisons report both states explicitly.
Attachment and visibility have separate fields. `update-review-comment` requires at least
one of the body, target, or resolution. Setting the current resolution again leaves the
revision unchanged. Changes to the text, attachment, and resolution share the music's
document revision, undo history, and artifact hash. A comment-only change invalidates
only the previous preview. Complete MusicXML preserves comments in the project,
performance, or native notation payload.

`annotation-index.ts` derives inspection results for lyrics, text, rehearsal marks,
dynamics, tempo marks, chord symbols, slurs, and hairpins from the same XML. It tracks
ownership at both the direction container and individual endpoint levels. On intake,
the editor fills in missing persistent IDs and counts definitions and IDREF references
separately. Ambiguous annotations remain inspectable. Edits require a unique target.
The read index runs in the browser. On the host, `annotation-xml.ts`, `annotations.ts`,
and `annotation-spans.ts` assign UUIDs and modify the DOM.

Rehearsal marks within one `direction-type` are indexed by text segment. The first
segment's `relative-x` and `relative-y` position the entire group. Version comparisons
track both layout attributes. The direction container still determines the beat position.

Annotation and note edits share `SCORE_EDITS_SCHEMA`, revision checks, and atomic
transactions. Lyric edits target individual text segments. Leaf objects and entire
directions have separate update and delete commands. Untouched formatting, comments,
and extensions survive edits.

`symbol-types.ts`, `annotation-schema.ts`, `note-symbols.ts`, and `paired-symbols.ts`
define the full editing contract for note markings, grace notes, ties, octave lines,
pedals, and measure navigation. Adjacent processing instructions preserve the identities
of MusicXML leaf elements that cannot carry native IDs. Simple content retains its
standard internal structure. Natural and artificial harmonics use technical/harmonic.
Notation markings and performance semantics go to their respective outputs.

Slurs and hairpins resolve by part, type, number, and XML order. They can span staves,
and their endpoints can appear in reverse order in the XML. Notation symbols generated
by structural project projections receive stable identities based on the visible host,
occurrence, and note segment. The document view passes `generatedSymbolIds` to
`indexScoreView`. Generated marks and spans with generated endpoints remain addressable
with an empty `editableFields` list. The property panel and delete menu reflect their
read-only status. Only native symbols have a write address in `sourceNode`. Explicit
pairing and deletion of unresolved endpoints can repair ambiguous spans. Structural
changes to notes update the individual endpoint elements accordingly.

The `flow-lyrics` batch command targets a staff, voice, onset, and explicit source.
`lyric-flow.ts` plans the same batch of native lyrics for the window preview and the
host transaction. Each verse flows independently from the same starting point.
Replacement checks existing whole words and lyric extensions. `lyric-relations.ts`
pairs explicit endpoints for note transformations and engraving. OSMD reserves horizontal
space at each onset based on lyric width and the distance to the final notehead, then
draws extension lines across the actual systems. The canvas and graphics exports share
this implementation.

Annotation-only batches preserve MIDI and Clip performance sources. The editor creates
a source transaction when a command operates on notes.

`figured-bass.ts` assigns each figured bass column to the next regular onset in MusicXML
document order. Rows within a column run from top to bottom. The duration between columns
is converted to an exact beat count using the applicable divisions value for each column.
Extender lines pair by actual onset time, part, staff, voice, placement, and row number.
Excerpt selection, note transformations, and `figured-bass-engraving.ts` use these same
relationships.

When a figure spans measures, `figured-bass-rhythm.ts` distributes the remaining duration
among subsequent segments. It preserves the extender line or uses a hidden column to
position the next change of figures on the correct beat. Continuation columns generated
in project views are read-only. Edits use the original column ID to write to the source.

`harmony-symbol.ts` parses chord text with `chord-symbol` using a fixed English grammar.
`commands.ts` validates and preserves the public symbol structure. Before pitch conversion,
`layout-pitch-edits.ts` uses `resolveHarmonyWrite` to expand the symbol into root, kind,
bass, degrees, and kindText. The internal `replaceSpelling` intent passes through projection,
source field merging, and the final write. The public edit schema accepts only the original
text or structured input.

The adapter reads the package's internal modifier dictionary at the pinned version, 4.0.0.
It uses the parser's token boundaries to recover explicitly written lower degrees. To
check what the remaining modifiers contribute independently, it wraps each token in
parentheses to keep the fixed root and modifier roles distinct, then runs the same parser.
This module contains all access to the internal dictionary. Both Node and browser builds
verify the adapter.

`harmony-kinds.ts` defines the base degrees for each MusicXML kind. The alter and subtract
operations refer to existing degrees, and add uses the dominant chord as its baseline.
Root spelling, bass spelling, and suffix are stored separately as entered. The combination
of kind@text and degree@print-object displays the full suffix. The placeholder root for
`none` survives intake and view projection unchanged.

`harmony-display.ts` supplies the same label for inspection results and structured
properties. It reads the root, alteration, and local key of a numeral separately.
Native inversion text, degree symbols, parentheses, and accidentals all contribute to
the label's spelling. For an existing chord, the property editor applies the draft to
a copy of the node through `harmony-write.ts` and reads the display value back using
the same field ownership rules as a save.

Text submissions compare both musical structure and display value to detect changes.
They place root and bass accidentals on the default right side to match the input
spelling. Structural kind or degree changes clear stale suffixes. The root and bass
each own their display spelling, and structural field edits preserve the original
typographic placement. A degree update first matches retained degrees by musical value,
then updates their original nodes in place, preserving attributes, comments, and
extensions. Other chord groups, native IDs, and the frame remain intact.

`score/harmony-engraving.ts` installs native harmony containers and complete labels
before OSMD builds its graphics. Label width, beat position, vertical spacing, and
selection identity all participate in the same engraving pass. The stack-degrees
attribute controls the vertical placement of degrees within one chord. For multiple
chord groups, arrangement determines the width, height, offsets, and dividers of the
native label rows. The default arrangement is vertical.

`harmony-anchors.ts` collects chord positions from the final layout XML. Where a beat
has no onset with a duration, `spacing-anchors.ts` adds a hidden rest and restores the
cursor so VexFlow can allocate text width at the exact beat. These helper nodes exist
only in the temporary XML sent to the engraving engine. The canonical document, source
index, and saved files retain the original nodes and durations. The canvas, saved-version
preview, and PDF and SVG exports all use this process.

Modern functional chord notation and absolute chord roots share `insert-annotation` and
`update-annotation`. Creation requires exactly one of `numeral`, `root`, and `symbol`.
On update, `chordIndex` selects the native group, and each field of `numeral` can change
independently. The numeric scale degree and inversion use `numeral-root` and `inversion`,
respectively. Each element's `text` attribute stores its display spelling.

The authoring tools look up a traditional key signature with a mode at the actual source
staff and beat or use the group's `numeral-key`. Conversion between written and concert
pitch maps explicit local keys and absolute bass notes while preserving relative degrees
and inversions. Repeated occurrences share the explicit degree and inversion spellings
of the same source chord group. Inversion text requires a corresponding native node.
The editor compares the initial and final musical values of each group in the completed
candidate, allowing display-only changes to older scores without a key. A legacy
`function` stays in its group. The model, MCP, and manual authoring tools use the same
schema and XML writer to create editable objects.

The entire MusicXML harmony element owns `frame` and `print-frame`. Multiple chord groups,
parts, and repeated occurrences share the original diagram fields. Conversion between
written and concert pitch changes only the chord spelling. The model, MCP, and property
editor use the same command. Omitting `frame` preserves the diagram, and `null` removes
it. The engraver includes SVGuitar's standard vector diagram in the OSMD label bounds,
staff skyline, and the same selectable graphics group as the label. Native string numbers
and the first fret determine the physical finger positions shown.

`cue-edit.ts` toggles cue status for all segments of a note together, following notated
ties or the identity of the performance binding. `note-ties.ts` gives visual ties and
ordinary sound ties a common structure. Endpoint changes use the existing route
equivalence checks. At output time, `playback-bindings.ts` resolves cue status for
each bound source and preserves the original backing data. Cue grace notes neither
borrow playback time nor contribute make-time. MIDI output and projections that create
new Live notes omit the start and end events of cue notes. Candidates derived from
linked Clips preserve note identities and expression properties and silence cue notes
with the muted flag. Independent controller events follow their own routes.

`annotation-time.ts` resolves notation, playback, and listening positions together.
A direction offset affects notation by default. Only an explicit `sound="yes"` extends
it to associated playback and listening events. Child sound and listening elements each
give their own offset precedence. Moves within a measure preserve existing sound and
listening times. Changes in timing precision rescale the related fields together.

Numeric tempo in native XML derives from the metronome mark, with an explicit sound
tempo taking precedence. New tempo marks use an explicit playback offset. Moving a
direction with playback or listening data across measures requires preserving its
repeat pass. The current position command accepts moves within the same measure.

### Rhythm and voice transformations

`rhythm-edit.ts` handles duration changes, note entry at a specified position, and the
division of notes into notation segments. `rhythm-time.ts` handles exact timing and
`rhythm-xml.ts` rewrites the local XML stream. Both use the measure spans, beat groups,
stream cursors, and effective staff counts from the index.

In the browser, `score/rhythm-context.ts` resolves the target voice for mouse positioning,
snapping, and keyboard entry. When the user switches parts or staves, it picks an existing
voice in the target measure or on the target staff. For an empty staff, it assigns a voice
number unused in the part. An explicit voice selection persists within the same staff.

Edits keep other events at their original onsets, fill gaps with rests, and preserve valid
markings. Sustained notes retain their identities and ties across barlines. Changes to the
duration unit rescale the affected `duration` and `offset` values and restore the
inherited unit for subsequent unedited measures. Timing validation uses the notated
members and bracket hierarchy of each complete, unambiguous tuplet. Operations that cross
tuplet boundaries or leave a retained marking without an anchor fail before commit. Entry
at the end of the score uses the same shared boundary builder to fill gaps between parts
and extend the score according to the time signature in effect on the reference staff.

`scale-rhythm` scales each member’s start and end about the earliest shared beat position
in the closed selection. The window and leaf score transactions share the range and
collision planning in `rhythm-scale.ts`. Native nodes use the part’s measure grid and the
existing tie writer. Explicit tuplet units scale with the durations. For each endpoint,
the source transaction adds the written endpoint’s displacement on the shared timeline to
the performance endpoint. This preserves source routing, onset and release residuals, and
independent control events.

After each command writes the notation and backing performance data, validation checks the
resulting sound against the original playback passes and trim ranges. Native notes use the
same tie merging rules as MIDI export. Bound notes use integer ticks or Clip onset and
release beats from the current source. The same export projection applies expressive
offsets from the score. Mixed sources and SMF export resolve target part routes the same
way. They read the default track’s port prefix at the actual onset, account for occupied
channels, and preserve the channel allocation order for recorded notes. Scaling checks
audibility, performance endpoints, and receiving routes. The exporter checks MIDI encoding
limits separately. Overlapping native notes of the same pitch still use copies of the
encoding channel with identical control events.

`retrograde-events` uses the same closed selection and source transactions. It reflects
both endpoints of each sustained note across the same written interval `[L,R)` for all
selected voices. The notation segments within each sustained note move in their original
order. For complete tuplets, the start and stop markers move to the corresponding
boundaries of the reflected group. Voice collision checks use the space the events
actually occupy at the destination. The project uses the occurrence index to trace events
back to their canonical source. Trimmed sources and sources with multiple placements are
edited in the source view.

For `swap-voices`, `voice-exchange.ts` resolves the explicit set of staves and the
half-open written range on the shared timeline, then swaps two voices in place. Complete
noteheads, grace notes, explicit rests, and unambiguously assigned directions and
`forward` elements retain their native nodes. Ordinary rests and `forward` elements that
cross a boundary split at exact durations, preserving the original `divisions` and total
cursor span.

`voice-exchange-relations.ts` checks the candidate after both voices have moved. It
verifies tie boundaries, chord membership, beams, nested and implicit tuplets, lyrics,
time borrowed by grace notes, and the effective context of directions. If a relationship
changes, it identifies how far to extend the range.

`voice-exchange-directions.ts` indexes ordered direction anchors and their contexts by
part, staff, and voice. Native `direction-type` children of the same direction retain
their written anchors. For endpoints and Fine markings with established relationships,
those relationships determine the anchors. Dynamics retain both their written anchors and
their continuing effect. Staff assignment draws on actual notes, explicit `staff` values,
and connected native endpoints. If none of these identifies the staff, an edit scoped to a
subset of staves requires explicit selection of all applicable staves.

Grace notes and Fine use the existing plans for playback passes, borrowed time, and final
events. The checks compare the identity of each note that lends time, its duration, and
its performance endpoints on each pass. The same playback control reader handles `sound`
elements directly under a measure and those inside directions. A pre-existing local grace
note restriction can carry over only when the edit touches neither the members nor their
dependencies and the affected material is identical before and after the edit. Validation
always includes shared `make-time` and Fine.

A pinned form ticket holds a private copy of the original and its analysis. Each preview
validates the candidate and restores the private original. The ticket reuses the result
for `input` and `change` events with the same value. The leaf score transaction retains
the MIDI or Clip backing data and records the swap as one `ScoreOwner` revision with undo
and redo. The full project score uses `wholeSourceVisit` to accept a complete source that
occurs exactly once. Repeated and trimmed sources are edited in an explicit source view.
The window and tools share one schema. The temporary form holds a ticket for the native
written selection. Named layouts and pitch views only determine how to locate items on
screen.

Noteheads bound to recordings still take part in written relationship checks. The original
recording source determines their actual onsets. Native ties inherit recorded MIDI
channels by source part. The editable view reads the noteheads that carry a MusicXML `tie`
in the final score and traces each visible ID back to its native member and recording
binding or default channel. Tied segments created by project time signatures share the
original member’s assignment. When trimming removes a `tie`, the corresponding assignment
also leaves the view.

When a native playback tie could connect notes and only some members change voices,
preview and commit compare the members’ ports, channels, keys, exact beat positions, and
tie numbers on each actual playback pass. A separate check verifies which notes the
written ties belong to.

`voice-distribution.ts` expands chords into individual noteheads and groups them by part,
staff, and exact onset. `split-voices` assigns voices in descending order of sounding
pitch. `merge-voices` uses the longest note to carry the chord’s duration.
`voice-distribution-time.ts` reuses measure rewriting and duration spelling to handle
rests and gaps within the staff’s active range. Checks before and after redistribution
verify which notes own ties, grace notes, manual beams, lyrics, and markings. Recording
bindings retain the original note identities.

`split-staves` and `merge-staves` use the same rewrite process to assign noteheads within
a part to target staves and voices. The UI and transactions both use
`staff-distribution-selection.ts` to resolve the split pitch and staff range.
`staff-distribution.ts` converts written pitches using the transposition in effect at each
onset and checks inherited dynamics on every playback pass. Voice-specific directions move
with the full set of notes they belong to. For staff pedals on recordings,
`staff-recording-controls.ts` compares the actual receiving tracks, ports, channels,
timing, and event order before and after the edit.

`transform-events` anchors a move or copy to a specific notation segment and applies it to
the entire selection at once. `event-transform.ts` resolves the target position, mappings
for instrumental parts, staves, and voices, the pitch interval, and TAB string assignments
for the entire batch. The rhythm plan records source and target spans separately. Once all
destinations are known, it resolves occupied intervals, rests, and the notes that carry
chord durations. The whole selection moves by one displacement on the shared timeline.
Each target part maps that displacement to its own local positions. The same plan applies
once the gaps have been filled in.

A command specifies its destination with either an original measure position or an
explicit `sharedAt` value. The two forms are mutually exclusive. For destinations without
an original measure position, the read-only projection supplies `sharedAt` and a specific
gap. Pitch inference and writing use the same context in effect at that position. Measured
percussion events follow the same timing rules. Their tie identity includes the full set
of instruments. For a single instrument, implicit and explicit references are equivalent.

`rhythm-tuplets.ts` builds the tuplet hierarchy from the original bracket nodes and
notated members and records the exact boundaries. A tuplet that crosses a barline retains
its identity. Each bracket level keeps its own actual and normal units. The note’s
`time-modification` records the cumulative ratio. Moves and copies of complete tuplets
determine membership from the outer boundaries. Entry within a tuplet uses the note’s
cumulative ratio to determine its duration. When an operation reuses a target tuplet, that
tuplet alone owns the boundaries. If additional markings cannot coexist, the transaction
identifies the conflict.

`event-transform-xml.ts` preserves moved nodes and copies entire subtrees. It handles
standard definitions, references, and foreign content separately. Copies include only
recognized connections that lie entirely within the selection and resolve uniquely. The
original connections remain intact. Opaque payloads in foreign namespaces retain their
values. Moves and copies share the same source effect. A move preserves source identity. A
copy inherits performance attributes and receives a new identity. The returned selection
starts with the result segment that corresponds to the anchor, and the cursor takes that
segment’s destination position.

### Clipboard

`clipboard-fragment.ts` extracts a self-contained fragment from a pinned revision and
selection. It includes complete sustained notes, explicit rests, required tuplets, and
relationships that can be fully resolved. The clicked notation segment remains the anchor.
Declarations and references are remapped within the fragment. Performance sources carry
only the selected notes.

`clipboard-codec.ts` encodes the fragment as Base64 text with a version prefix and DEFLATE
compression. `fflate` handles encoding. `pako` limits decompressed output and checks for
the end of the stream, truncation, and trailing data. Acceptance checks cover the text
length limit, decompressed size, structure, and musical semantics.

`clipboard-instrument-routes.ts` identifies the instruments for the selected notes on each
actual playback pass. Drum sounds use the channel and key. Pitched instruments use the
sound and channel in effect at the onset. If one declaration produces different sounds at
different onsets, the fragment stores each distinct effective setting separately. A single
declaration must be able to represent every playback pass of a given written event. An
explicit mapping uses the target instrument. When preserving the source instrument, the
target score reuses a matching static sound and reassigns the channel if it conflicts.

`clipboard-paste.ts` indexes the source and destination separately and reuses the existing
rhythm, pitch, tablature, and relationship handling. `clipboard-cue.ts` allocates a
separate voice based on the native staff and the measures covered. It maps copied notes to
instruments already declared in the target part. A single leaf score transaction commits
the actual segment IDs of the new sustained notes, native cue notes, rests in the main
voice, and the source label. The clipboard and asset library share validation and writing.
A target in the project display is located by occurrence and confirmed in the
corresponding native source.

`clipboard-declarations.ts` builds a single declaration plan for all target mappings and
preserves the meaning of existing implicit instrument references in the target.

`overwrite-intervals.ts` computes the complement of the actual notated intervals by part,
staff, and voice. Regular note entry and paste share the trimming logic in
`overwrite-entry.ts`. Contiguous surviving segments regroup into logical sustained notes.
Original onset and release endpoints retain their expressive timing residuals. Internal
breaks create independent attacks. Preflight checks and writes use the same mapping to
shared beat positions. Updates to the backing source still trace the segments through
`sourceSegments`.

A regular paste uses the union of the intervals occupied by the written segments. An
insert paste clears a new time window in the mapped voices. Fully covered independent
target tuplets can be removed before the ratio check. Compatible tuplets reuse their
original boundaries. Surviving parent tuplets and partially retained groups still
constrain the write. Markings, references, carrier nodes, and existing target
relationships are reconciled against the nodes that survive.

When copying tuplets, the accepted output segments must cover the group completely and
provide a unique match for each endpoint. The operation then handles source clones and
target boundaries together. Target addresses and pairing numbers stay in place. Explicit
display settings from the source apply to the entire group. Where the source leaves
display settings unspecified, the target’s formatting and display slots carry over.
Numbers, units, and dots update to match the new notation. Direct copies and the clipboard
share reference protection. Positional bookmarks locate elements by their original names
and ordinal positions. Explicit ID references retain the corresponding addresses. The
transaction protects the source originals, unrecognized authored content, and
relationships that cannot be mapped.

Rhythm transactions in `source-sync.ts` process the target sustained notes and backing
source updates together. An incoming fragment has its own node index and sustained note
relationships. Matching IDs in the fragment and destination still refer to distinct
sources. The paste factory handles the fragment’s copy effects by creating new groups. The
same transaction splits or retires target events, retains the original data, and leaves
unaffected control events intact.

Paste assigns new identities and commits once. Performance groups containing only notes
use `routing: 'part'` and take their performance context from the target part. The current
document still generates playback for pure MusicXML notes. Cut, paste, and regular edits
share the same revisions, save queue, and undo history.

### MIDI input and performance

`note-playback.ts` stores three author-defined playback properties in native
`note/play/other-play` elements. They are `live-smith-muted`, `live-smith-probability`,
and `live-smith-velocity-deviation`. Each property takes its effective value from the
author’s override, then the original Clip recording, then the default. In
`set-note-playback`, omitted fields stay unchanged and `null` restores inheritance.
Explicit values of `false`, `1`, and `0` count as author overrides. The existing edit
transaction reconciles all members of a sustained note and their project aliases. Field
ownership survives the creation of continuation segments, migration after deletion of the
first segment, overwrites, and copy-and-paste operations. Other playing techniques, their
scopes, links, and bookmarks remain protected.

Readback of a published Clip compares the confirmed baseline, current projection, and host
observation field by field. A single leaf score transaction merges the results with pitch,
timing, velocity, and structural changes. For a directly captured source, readback clears
the effective author overrides only for fields accepted in that operation and updates the
corresponding recorded values. The existing atomic save commits the draft, ledger, and
history together. Performance identity and source ownership digests exclude expressive
fields.

The Live projection retains muted rows. Before channel allocation and project window
trimming, SMF export excludes both endpoints of each effectively muted note and preserves
the original control and pressure events. Notes with probability or velocity deviation
settings use a fixed velocity in the file.

Model note inspection and portable score content use the same lookup for effective values,
keyed by native identity. The canonical editing view preserves native overrides and
inheritance. Standalone parts and excerpts materialize the required effective values only
in the export copy. Reimport of a complete file uses the same generation rules to validate
the score content. The original file and recording data remain intact.

`midi.ts` projects MIDI into polyphonic MusicXML and retains the exact source identity of
each notation segment. `midi-performance.ts` uses the existing SMF parsing loop to capture
the complete original events and writes them with `midi-file`. Source meta and SysEx
events retain their payloads. Times remain integer ticks at the source PPQN. Display
quantization and performance timing are stored separately.

`midi-controls.ts` reads and writes imported SMF tracks directly. The original file’s port
prefixes, physical tracks, channels, and transmission order within each tick determine the
recipients of control events. Updates preserve event identity. Before committing a batch,
the module checks channel prefix ownership, split SysEx messages, and output limits. It
validates the full score and individual parts against the ports and channels in use before
and after the edit. All placements of a source score share its control events. Named parts
select events for export by performance route alone. Clipboard notes rerouted by part and
Live Clips use their own performance sources.

New scores and MusicXML documents store nonempty control tracks by native part in
`controlTracks`. Each event has a unique ID, a written tick position at 960 PPQ, a logical
channel within the part, and a control value. `notation-control-tracks.ts` resolves
available channels from instrument declarations. If a paste or instrument change alters an
automatically assigned channel, existing events follow the instrument’s identity. Deleting
a part removes its control tracks.

Structural edits move events within a part or across the full score. Trailing control
events count toward measure length. At export, repeats, project windows, and individual
parts map to actual playback positions and output channels. At a shared beat position,
note releases come first, followed by manually entered control events in saved order, then
note attacks. The control state to restore at a jump must be unambiguous. Full-score
MusicXML and MXL files preserve control tracks in the performance data field.

The workspace marks editable views with `hasMidiTracks`. The standalone window’s
`midi_controls` and the tool component’s `getMidiControls` read one page of events for a
given draft and revision. `focusEventId` locates an edited event if it still matches the
filter. Control events use the score’s edit and history transactions. Commit, undo, and
redo update only the draft and skip Live Clip writes.

`set-note-release-velocity` writes `note@end-dynamics` on the final sounding segment.
Native tie merging and recorded source projection identify the notehead responsible for
the actual release on each pass. Selected note properties, project aliases, and captured
Clip synchronization look up the same override by source identity. Clearing the author’s
value restores the original recorded event and its encoding. When three-way readback of a
captured Clip accepts an external velocity, it clears the corresponding effective override
and stores the external value in the recording source.

`midi-sync.ts` validates source note pairing at the end of the full edit batch. Pitch
changes preserve performance offsets, velocities, and untouched events. New notes land at
the source’s tick resolution. Regular rhythm edits quantize the exact endpoints once.
Structural insertions quantize a common time increment. Residuals capture the difference
between displacement on the shared timeline and changes in local coordinates. XML and MIDI
commit, undo, and redo together.

Moving notes between parts updates their target tracks and channels while preserving the
original event identities. Copies inherit the source notes’ note-off encoding, velocities,
and endpoint residuals. Unselected events remain unchanged.

New notes and notes that change onset or track use the MIDI port in effect after all
existing controls at the target onset. The release uses the same route. Edits confined to
the end position, pitch, or velocity and shifts of the entire structure preserve paired
routes. Destination lookups use the original prefix timeline. FIFO pairing and playback
projection use the actual endpoint routes. Structural transactions retain the initial
pairings and cumulative onset shifts. At the end of the batch, they distinguish structural
shifts from individual note moves and validate source identities across the complete
candidate.

`MidiPerformanceState` uses `version: 2` and supports a `notePort` override of 0–255 on
note endpoints. If the override is absent, the original prefix supplies the port. Undo and
redo restore the complete performance group and its notation.

Direct writes and mixed export use the same function to materialize ports. It inserts
temporary prefixes according to the actual event routes and restores the route in effect
on the control timeline. Temporary events appear only in the output. Source controls keep
their identities, payloads, times, and relative order.

`midi-endpoints.ts` stores exact tick residuals for each source note. Timing edits and
reopening the document preserve that endpoint precision. Splitting notation alone leaves
the original MIDI event bytes intact.

Measure insertion quantizes a common time increment at each group’s PPQN and stores the
quantization difference as a persistent residual. Non-note events shift from their
original tick positions and retain their payloads, tracks, identities, and order within
each tick. The source transaction updates the source note endpoints and a final check
verifies FIFO pairing. Required tempo, meter, program, and CC initialization stays at the
start. The end-of-track event (EOT) extends to cover new trailing silence. Clip endpoint
calculations use the stored rational coordinates and residuals, converting to host numbers
only at the end.

### Clip sources and timing

`clip-source.ts` assigns a source identity to each captured note and creates a Clip
performance group directly. The group stores all optional note properties, `sourceOrigin`,
`sourceEnd`, and exact endpoint residuals.

Original floating-point values are stored as received. Edits that change timing use
`Fraction` and a separate `Decimal` precision context for conversion. Canonical rational
strings have a limit of 128 characters. For negative start positions in new imports, the
score extends backward by whole measures in the default meter. A fixed origin preserves
the phase of the source beat grid and stays in place when notes are deleted. The display
projection uses a numeric offset. Source endpoints and persistent residuals retain exact
rational values. Existing documents keep their saved origins.

`source-sync.ts` applies one XML transformation per command and then dispatches source
effects by group. The two backends handle Clip record updates and SMF event pairing,
respectively. A group ID and an ID within that group together identify a source item.
`source-spans.ts` checks that each sustained note is continuous, that its tie numbers
match, and that the tie chain closes at both ends. Source identities keep repeated notes
of the same pitch distinct.

Clip performance beat positions are relative to `sourceOrigin` and feed into MIDI export
through the common performance projection. The Live notes projection follows the same
source traversal and preserves the Clip’s `muted`, `probability`, and `velocityDeviation`
values. Muted source rows retain stable identities and original endpoints. Standard MIDI
export filters out muted Note On and Note Off events. Probability and random velocity
deviation remain Clip metadata. Native bindings still determine whether alternate staves
and cue notes play. A captured row’s mute state is independent of its notation role.

Both performance projections use `midi-tick-grid.ts` to choose the PPQN. It selects an
exact integer grid when possible. Otherwise, it rounds to 32760 PPQN and rejects any
result that collapses durations or changes pairings between notes of the same pitch.
Export omits muted notes and includes all other notes, even those with zero probability.
The source document retains probability, velocity deviation, and selection state. The
default export velocity is 100 and the default release velocity is 64. Fractional values
within the valid seven-bit range are encoded as integers.

Explicit `staff-type=alternate` and `staff-type=ossia` suppress playback only for the
corresponding staff. The full notation still contributes to display, editing, and the
global timeline. For an unsplit note, the staff role at the original onset determines
playback eligibility for its entire duration. Ordinary playback ties and exact source
bindings follow the same eligibility rule. Original Clip events that fall entirely on
alternate staves retain their identities and expressive fields and are marked `muted` in
the synchronization candidate. Bindings that span different roles produce location
diagnostics at the performance boundary. Local saves preserve the original draft.
Selection of Note On and Note Off events from the original SMF takes place after complete
pairing. Independent control and device events follow the existing backend rules.

Staff-specific local controls use the staff role in effect at their actual positions.
Pedal events inferred from direction symbols and child `sound` elements each use their own
coordinates. Explicit pedal controls still take precedence over the corresponding symbols.
Tempo, time signatures, navigation, and numeric Fine values retain their full written
meaning. Trimming and re-entry restore the applicable prior state and canonical physical
routes. Derived score content omits explicit playback instructions that fall strictly
outside its window. A complete native leaf score retains its own trailing controls.

`project-written-pedals.ts` writes physical pedal boundaries for the window using the
actual ports, channels, and event order at each beat position. It reuses the existing
instrument routing and device state readers. The standard pedal attributes on
[`sound`](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/sound/) lack
an instrument target field. The current reader sends them to the part’s active routes.
When those routes cannot address the exact set of physical targets, the score retains the
original symbols and all representable controls. A score diagnostic identifies the
affected part, beat position, and channel. The complete source and MIDI retain per-channel
events.

The full project preserves original onsets and source controls. If trimming removes the
original onset and the current staff has the opposite playback role, a standalone score
uses the role of the synthesized notehead. A native pedal symbol inside the window may
lose its explicit control outside the window. A reader interpreting the score in isolation
may then infer playback from the symbol again. The projection preserves the original
symbols, roles, and note identities. Use project MIDI for precise performance interchange
and the source payload in the complete MusicXML or MXL file for further editing.

### MIDI export

`midi-export.ts` reads performance instructions from every part and projects notes from
the XML. It uses the shared index and Fraction arithmetic, then serializes the result with
midi-file.

`playback-itinerary.ts` derives a single playback itinerary from standard repeats and
endings across parts and from D.C., D.S., Segno, Coda, and Fine in `sound`. Fraction
values, source intervals, and phases at the same beat jointly locate cut points within a
measure. The itinerary merges matching declarations across parts. Topological levels
determine the execution queue. The original order within each part, source edges, and
explicit evidence that points coincide determine whether targets lie in the right
direction, jumps are valid, and actions at the landing point are in order. Reachability
queries yield and check for cancellation in proportion to the work performed. The
itinerary preserves the order of distinct beat positions, zero-duration phases, and actual
repeat and ending boundaries. Target names follow XML token comparison rules.

Each visit retains pass numbers for structural repeats and return regions, along with the
movement default. Ordinary notes, ties, and controls use the pass of the innermost
structural repeat. Outside a repeat they use the enclosing return region, then fall back
to the most recent local pass in progress or completed. Navigation instructions give their
own return region priority. A jump back to the start of an outer repeat resets inner
repeats. Source relationships and original event positions determine where events fall
relative to return region boundaries. When the order at a shared beat is ambiguous, an
event inherits the only compatible region. Events explicitly before the start or after the
end remain outside. Where candidates overlap, proven containment determines the innermost
region. Ordinary events, endings, and default navigation conditions share this assignment.
Source relationships still determine the order of effective actions and entry at a target.
On reentry after D.C. or D.S., `after-jump` determines whether to repeat again or take the
final-pass ending.

Synchronous grace note editing and asynchronous MIDI export drive the same core in
incremental steps. Export yields and checks for cancellation inside the processing loops.
Separate checks detect repeated execution states and enforce limits on actual output size.
The derived itinerary lives only for the current operation.

`playback-clock.ts` merges contiguous segments so a sustained note sounds with a single
attack. A jump out cuts the note short. A jump into a sustained note retriggers it and
restores the performance state at the destination. Each visit retains its condition
context. Changes in conditions within a continuous passage preserve the single attack.

The itinerary distinguishes a stop at Fine from a natural end. Fine cuts off notes and
controls, and each MIDI track gets a precisely timed end-of-track (EOT) event. A natural
end retains only the source tail accessible from the last segment actually reached.
Consumers handle `scoreEnd` and the tail of the output events separately.

`midi-export-grace.ts` allocates time borrowed by grace notes. `midi-export-state.ts`
resolves instrument and controller timelines for each repeat pass, restores the
destination state after a jump back, and validates shared channels. Controls on the target
beat that precede the target enter the restoration history according to their full
position. Controls actually emitted on entry override the corresponding state. Restored
values retain the provenance of the original declarations. Tempo and time signature
restoration retains every candidate at the latest applicable source position. Declarations
at the destination override earlier values. Restored controls and ordinary controls
undergo the same conflict checks, which identify both declarations.

`midi-export-maps.ts` consolidates tempo and time signatures by actual playback position
and phase. It yields to the host and checks for cancellation as it processes batches of
events. In format 1, the conductor track comes first. The SMF writer checks whether a
single conductor track can represent the time signatures. Note projection uses the shared
clock independently and still reports genuine tempo conflicts. MIDI export fails
explicitly when performance instructions cannot be represented or a document exceeds
current MIDI capacity. MusicXML preserves the complete score.

### Movements and projects

`src/score/movements.ts` creates independent leaf scores from measures as written in the
native score. Movement extraction and excerpt export share the measure clock,
relationships across boundaries, and declarations in effect at the start. Merging matches
parts in instrumentation order, unifies pitch representation, remaps notation IDs and
references in the second score, and checks the playback paths on both sides of the join.
Recorded notes move with their performance sources, control tracks with their written beat
positions, and layouts with their native objects. Review anchors on the source itself
return to the leaf score. The original project retains arrangement positions and Live
bindings.

The window checks the revision of each source draft in the same transaction that writes
the new draft. It switches the editor and undo history once storage confirms the write. If
the commit acknowledgment is lost, the window reuses the same draft ID. The model and MCP
read the specified artifact versions in the session and create independent version groups.

`src/score/project.ts` stores a nonrecursive `ScoreProjectV3` project. Each source holds a
complete `ScoreDocument`. Each occurrence references its source by stable ID. Its `at`
field gives a nonnegative position in project quarter-note beats and defaults to zero. Its
`laneId` selects the destination group of staves and defaults to the occurrence ID.
Occurrences of the same source can follow one another on one group of staves or occupy
separate staves.

`document-info.ts` reads and updates the title, creators by role, general copyright
notice, and simple first-page text credits directly in native MusicXML. When updating
printed copies with matching text, it preserves the formatting attributes of the original
text nodes. A project initially takes its metadata from the leaf score, then maintains its
own `title` and optional `documentInfo`. The standard header carries this metadata into
the full score and individual parts. Edits in a dedicated source view update that source's
working score. Metadata transactions, undo, and redo share the same revision and history
and preserve performance state. The paginated canvas, PDF, and SVG share the OSMD label
projection, which preserves multiple creators and line breaks in the title.

### Part and page layouts

Each layout's `frontMatter` records whether to include a cover and how many blank pages to
insert before the music. The paginated canvas and print export use
`notation/front-matter.ts` to position these pages according to paper size and margins.
OSMD lays out the music, and note positions retain its original page indices. Standalone
parts carry their original layout IDs. Import uses `openingLayoutId` to select the
matching layout.

`pageOverrides` uses one-based physical page numbers. The paginated canvas, version
preview, and export share `notation/layout-rendering.ts`. Page-specific settings take
precedence over MusicXML declarations at the top of the page. Remaining fields inherit the
layout defaults. Odd and even margins follow physical page numbers. As OSMD lays out the
score, `page-reflow.ts` adjusts the available system width and page height for each page.
It recomputes the layout when an automatic page break changes the width. PDF gives each
page its own paper size. SVG stacks pages using their actual heights and centers narrower
pages. Portable score import restores the original scaling before checking page margins
against the actual staff height in each layout.

When the last system reaches OSMD's stretch limit, `endingBreaks` redistributes the final
measures using the measured space available on each system and the minimum measure widths.
The calculation stops at a manual system or page break. A written measure that spans
multiple display columns stays together across system breaks.

Measure spacing shares time anchors with system breaks, page breaks, and boundaries
between groups of rests. Display and print projections map spacing to the final parts and
measures. The engraver combines spacing factors by shared time column and temporarily
adjusts OSMD's measure widths. A multimeasure rest uses the largest factor in its group.
Tighter spacing preserves the space OSMD measures for text overhangs and the width VexFlow
measures for symbols at each beat. The window's `/export/view` passes the score XML, cover
settings, and spacing coordinates for the current revision. MusicXML and MXL preserve
editable positions in layout metadata.

The score owner persists `layouts`. The full score and named parts share one music
document. Views filter notation nodes by canonical part ID. Project source views use the
source's own IDs. The window tracks the selected layout and whether the display is
continuous or paginated. Layout edits use separate transactions on the owner and share its
history. Applying page settings in bulk pins the revision when the form opens and submits
one batch of `set-layout` commands for the selected layouts. Each layout stores its own
page overrides and keeps its other layout fields from its own snapshot. Layout-only
changes skip publication of performance data to Live.

The canvas, PDF, and SVG read page geometry and system and page breaks from the projected
standard MusicXML. MusicXML for an individual part archives the visible music and its
layout. At a shared measure anchor, the first visible page declaration in part-list order
takes precedence. If no visible part supplies one, the anchor inherits the full page
declaration from the first hidden part. Padding durations provide candidate positions at
the same beat. When independent page-break anchors merge, diagnostics identify their
positions in the original score. Partial page settings inherit missing fields from the
document defaults. Excerpts carry forward page declarations within the selected range. The
first page uses the declaration at the start of the excerpt or the document defaults.
Named parts store explicit page breaks against the actual measures in the finished score.
The full project score includes the complete project and the original owner's layouts.

`ScorePitchView` selects written or sounding pitch. `layout-pitch.ts` generates visible
MusicXML from the canonical source's `transpose`, `for-part`, alternate clefs, and context
at each beat while preserving stable object identities. A project first determines the
time windows of the actual occurrences and which parts the layout shows. It projects each
occurrence using the context inherited from its canonical source and unifies pitch
declarations across the score. Native leaf scores and sources default to the file's pitch
representation. Full project scores and named parts prefer written pitch. When standard
notation limits prevent that representation, they use a uniform sounding-pitch
representation where possible and report the actual `pitchView`.

`scoreOwnerStructure` supplies the title, parts, and statistics for the canonical
arrangement to drafts, artifacts, and Live bindings. Source identity, layout acceptance,
and performance each have their own canonical data. Instruments that transpose only by
octaves follow standard notation conventions. Compound transpositions use the full
interval.

Measure selections use the controlling measure index and part ID in the currently visible
score body. `measure-excerpt.ts` first resolves the shared measure grid and preserves the
necessary time gaps before changing the set of parts. It generates standalone MusicXML
using the existing rules for opening declarations, sustained notes, notation references,
and layout conversion. Non-controlling measures within the selection retain their local
barlines. Named layouts and project occurrences use their respective display IDs. Source
views use local IDs. The standalone score body omits the owner's recovery payload. MXL,
PDF, and SVG use the same body. Editor reads pin the draft and revision. Embedded
downloads use the bound owner, and saved versions use the notation already authorized for
display.

The standalone window cancels file preparation when the excerpt target becomes invalid.
The encoder releases the typesetting container and the export slot for that operation.
Page conversions already in progress hold their own SVG and PDF instances. After handing a
file to the system for saving, the window waits for an acknowledgment keyed by file ID.
Save failures appear in the corresponding draft even if it has since advanced to a later
revision.

The window tracks the viewing mode separately for each layout and source identity.
Read-only view requests return a document with its actual `pitchView`. Regular state
broadcasts supply the base view. An edit batch can specify its pitch representation in the
outer request. The domain transaction maps edits back to native target positions before
running the existing source conflict checks and writing the changes. Visible note names,
intervals, and voice positions each belong to a specific view. Reads and edits that omit
the mode use the same rules to resolve the effective representation.

The window checks that a candidate can produce a unified full score before persisting it
and publishing the history update. Valid owners that cannot be displayed in a unified view
remain accessible for reading and repair through the source-level domain APIs. Switching
modes preserves canonical XML, performance provenance, revision, and history.
`openingPitchView` applies only to a newly opened draft in a host instance and arrives
with the initial state. After initialization the window's view selection takes over.

Notation export pins the draft, revision, layout, and pitch representation. All four
formats share the same projection. `projectNotation` assembles the project's native
representation or generates written or sounding pitch on request. `scoreLayoutContext`
determines the part selection before applying the target pitch representation. Named parts
save the visible parts. A separate original-file export provides the original bytes of
imported attachments.

Full MusicXML and MXL exports store the notation, performance data, or project sources
needed for round trips in a portable `gzip-base64` envelope that explicitly records
`pitchView` and `projectionVersion: 2`. Import validates the sources and layouts, then
checks the visible score body against the current projection rules. Restoring a project
after external pitch edits requires each change to map uniquely to a native source. A full
projection after writing back the changes must also match the externally edited score
body. If the payload is unknown or the body fails verification, import keeps the visible
notation.

Repeated occurrences, trimmed repeats, and leading empty measures in a project share the
same staff reentry logic. It reapplies first-beat changes using the actual width at the
start. A standard capo value of 0 restores the source's default capo. When known
open-string pitches must become unknown and the staff line count stays the same, the
generated `staff-details` contains a `live-smith-staff-tuning-reset` processing
instruction with empty data, followed by the tunings known for this segment. The
instruction clears only the current staff's open-string pitches. Staff roles inherit
independently, and the source XML stays intact. Third-party readers can play the standard
note pitches. They need to recognize the instruction to preserve the same editing behavior
for strings with unknown tunings. Inherited declarations receive deterministic addresses
by actual copy group. References in the retained body and score-wide `defaults` are
rewritten according to which group owns each target.

Authored layout settings use the canonical targets in `StoredScoreLayout`. Leaf scores
record native parts and exact written beats. Projects record placements, source positions,
and visit identities where needed. Generated gaps use their track clock, the source's
written clock, or its playback clock, as appropriate. Time transformations in
`source-sync.ts` move layout positions with the music. Transformations confined to one
voice preserve part boundaries. Deleting a half-open interval removes the targets within
it along with their music. Meter changes and window trimming affect only the current
printable positions. Owner snapshots validate and clean up targets according to ownership.
Temporarily hidden targets remain in saved data and history.

`ScoreLayoutInput` accepts current measure addresses and existing targets from the same
revision. `ScoreLayoutRead` separates authored settings that callers can write back from
each row's current position. The workspace, model, and embedded editor share the same read
and write contracts. `printScoreLayout` projects currently active targets to measure
references for the engraver. Authored rows that converge on one position remain separate.
The printed layout combines them, giving page breaks priority. Full MusicXML and MXL
exports retain all authored settings and check the score body against the current
projection. Standalone parts and excerpts convert targets to native boundaries in their
own files. Version comparison pairs entries by their original identities and offers
navigation only to measures it can locate in the current score.

`layout-rests.ts` identifies uninterrupted spans of silence using the projected visible
parts, controlling groups, and exact measure boundaries. It checks notes, staves, markings
that span measures, and the flow of time. OSMD draws standard `multiple-rest`
instructions. Native multimeasure rest counts undergo the same checks. The rendering copy
fills in durations for measures without notes while preserving the beat positions of
directions and mid-measure markings. Canonical measures, notes, and source data stay
intact. Portable layouts store the affected native rest styles and positions that survive
XML serialization. The printed result and the original rest settings are validated
separately.

The canvas binds each multimeasure rest to its actual measure range. Its accessible name
on focus includes the part, staff, and first and last measures. A collapsed range offers
only the expand action. Input first restores the geometry of ordinary measures. Input
awaiting expansion retains the revision and view identity from the start of the gesture. A
concurrent revision or a replacement document cancels stale gestures and queued input. The
same menu state controls temporary expansion in the current window. Publication and export
continue to use the saved layout.

### Edit ownership and project projection

Insert mode maps the scope selected in the interface to the command's `insertion.scope`. A
leaf document shifts music and performance endpoints after the insertion point in one
transaction. A project invokes the leaf transaction through the source view and then
projects the full score again.

A single projection generates the full score body and the node ownership table. Full-score
edits locate the occurrence, source, and original node. Each source derives its written
clock from its own controlling measures. Independent barlines align by beat. The part and
measure indices in the full score together identify the occurrence. Actual notes use the
occurrence namespace, and empty measures fill gaps. When MIDI import pads the final
measure, project projection checks the generated rests against the original events. The
actual EOT, written content, and explicit tail determine the occurrence length. The source
view retains the complete original score.

A single gesture runs a leaf transaction in each affected source. Once all succeed, they
commit together as one project revision. Feedback maps back to the full score through the
original occurrence. A single-source view uses local node IDs and shares undo history with
the full score.

Before publishing a revision, a draft retains the added files and an immutable manifest of
originals. The record header stores the manifest digest, length, and count. Versions,
favorites, and reopened drafts resolve manifests and files relative to their respective
storage roots.

A complete leaf score includes a performance payload when it contains performance groups
or separate performance time signature data. If a leaf score has no performance payload,
pitch conversion or attached review notes trigger inclusion of the native notation
payload. Other notation-only scores use the standard body with an optional layout. A
complete project payload includes each source document and its occurrences. Part exports
carry the visible body and applicable layout. Previews, source views, and printing use the
notation body.

`arrange-range.ts` computes project range operations on the source playback clock. A
linked copy keeps the original staves and sources. Each segment starts at the destination
beat plus its offset from the start of the selection. The operation trims both ends to a
half-open interval and preserves gaps between segments. Splitting and merging move segment
layout targets and review anchors within the same transaction. The project timing map,
sections, and source files remain independent.

Segments split from one segment share a `continuityId`. A note sustains across segments
only when they belong to the same group on the same staff and are contiguous in both
project beats and source beats. Independently placed segments have separate attacks. A
jump back, a gap, or a new staff establishes a fresh playback entry point. Explicit trim
windows keep fixed endpoints. When a complete source is split or joined into a loop,
`naturalEnds` records the original playback endpoint as a beat offset within the segment.
Restoring a complete pass retains control events at the end of the source file.

When independent placements merge into a loop, `playbackIds` preserves ownership of
published notes for each pass. After splitting or reopening, the notes can still be
compared with the original Clip's confirmed baseline. A copy at a new position gets a
separate identity. Source documents and Clip bindings keep their original identities.

Project `sections` store stable section IDs, playback beat positions, and text. The full
score positions them according to each source's actual playback passes and uses
`direction system="only-top"` for rehearsal marks. Source views retain their original
navigation and markings. SMF writes sections as FF 06 markers on the conductor track,
choosing a grid that preserves existing musical ticks and exact section beats. Extending
the project at the beginning shifts sections with existing occurrences. Moving a single
occurrence leaves sections at their project beats.

The project's optional `timing` field is the sole owner of explicit time signature and
tempo maps. `project-timing.ts` accepts stable event IDs, exact quarter-note positions,
and ramp intervals. The first edit creates events from the effective source map. By
default, the existing primary source continues to supply the map. Deleting the last event
of either type restores the source fallback for that type. A shortened first measure under
a time signature is stored as `pickup` at beat zero and as `firstBarLength` at later
positions. Moves and extensions at the beginning normalize both fields consistently.

Global time signatures redraw measure boundaries only in the project projection. Source
notation remains independent. Mappings for projected fragments of sustained notes retain
the original source, pass, and fragment offset. Edit acknowledgments favor the actual
fragment if it survives. `timingGlyphs` maps multiple printed representations in the full
score back to a single project event.

Tempo ramps vary BPM linearly with the project beat. MusicXML and SMF share the same
bounded sampling scheme. SMF first chooses a tick grid that preserves original events and
authored endpoints exactly, then fits interpolated samples to that grid. Authored events
take precedence at the same tick.

The tool editor reads local nodes through `getSourceView(sourceId, expectedRevision)` and
submits edits with the same source ID. The verified owner determines local download
permissions.

MIDI export computes performance events for each source, shifts all endpoints and tail
events by each occurrence's offset, and merges repeated performances on the same
destination track. The project reserves original MIDI channels and explicitly declared
channels before allocating available channels to other staves. Tracks share controller,
program, and pedal state on the physical port. On reentry, the effective routing
determines which state to restore.

Explicit project timing maps take precedence. By default, time signatures follow the first
source, and tempo follows the first declared, valid tempo stream in source order. Both use
project beat zero as their origin. Global controls can still be read independently from a
source whose occurrence has been removed.

The project's standard notation body uses the same authoritative tempo map and original
periods in microseconds. `playback-steps.ts` provides two ways to run the existing
playback calculations. Notation runs them synchronously, and asynchronous callers can
yield between steps. The original modules still handle source passes, control precedence,
and routing. `project-tempo-notation.ts` projects tempo positions that can round-trip on
the final notation clock, preserving native metronome markings and their identities.

The actual playback tail of a complete source determines whether a tempo event at the end
belongs to the project. This calculation is cached per source. For tempo points within
inserted time that notation cannot represent exactly, the existing notation diagnostics
report the project beat. The full source payload and project MIDI preserve those points.
Editable sources containing unsupported performance instructions still support notation
editing and saving.

### Playback order across sources

In `midi-export-mixed.ts`, `projectScorePerformance` combines performance groups and
unbound notes in a single projection before encoding. Both MIDI export and the per-note
performance projection use this result. Editing uses the static, canonical tie index.

`playback-note.ts` resolves the effective instrument, pitch, attack velocity and release
velocity. XML note occurrences and analysis of the full source share this context. The
analysis retains pitch and audibility wherever it can determine them. Only notes on the
playback path trigger checks for playing techniques, pitches that MIDI can encode and
valid numeric dynamics.

To link source fragments, the analysis considers which passes apply to each note and tie,
which notes can sound, how they are routed and where their physical boundaries coincide.
It retains ownership of fragments even where navigation cuts them out of playback. A
missing pitch mapping or invalid velocity leaves the source uncertain. Writeback checks
the entire connected component for unambiguous ownership. Logical performance events,
notated fragments and traversal occurrences remain distinct. When a link is ambiguous or
missing, the analysis retains the entire component and records the uncertainty. Static
editing still falls back to selecting the original note alone.

The editor writes each bound source back to a linked Clip once, using its full identity.
For unbound XML notes, it checks whether the full source is unambiguous and whether
different occurrences use any of the same source fragments. Navigation may truncate a
projection if it still represents one unambiguous occurrence. Uncertain ownership or
multiple occurrences that share a continuation prompt the user to export MIDI. Numeric
Fine values remain intact in the XML. If playback reaches one, the output diagnostic
identifies the location and the duration constraint.

Each note retains its resolved instrument and physical source time. Notes and controls use
the same effective routes. For both XML-only and mixed exports, `playback-routing.ts`
assigns separate channels to independent voices in unison and copies their performance
controls. Once routing is final, shared-state checks account for authored declarations,
control changes and zero-duration phases. XML and Clip endpoints enter the merge directly
as Fraction values. midi-file handles final encoding and decoding.

`source-playback.ts` unfolds complete source notes and raw controls over the same
continuous runs. It preserves Note On and Note Off templates, source references and event
order within each tick. Backward jumps restore known control state. If a jump on the
playback path involves opaque device state that cannot be restored, the diagnostic
identifies the location. Straight-through playback preserves the original event sequence.
Port state advances with each original event. Note On and Note Off events pair in FIFO
order by track, port, channel and pitch.

Authored controls follow the effective source routes. Bound notes retain their original
velocity unless the MusicXML sound or note element specifies dynamics explicitly. A
repeated path includes any reachable trailing rests. The exporter uses the original MIDI
writer's byte-preserving path only when the actual events are equivalent after the full
projection and all routing, control and timing conflict checks.

`source-sync.ts` uses actual bindings and receiving channels to determine whether a new
note belongs to the part's default recording. For notes that require independent playback,
the MusicXML `instrument` reference contains an empty `live-smith-native-instrument`
processing instruction. This distinguishes independent instruments from the default
recording when reopening the score, splitting tied notes or reorchestrating. Copying a
note to another part triggers a fresh decision for the destination.

Edit transactions determine the scope of a change from the recordings and noteheads that
survive the transaction. Before publishing a revision, they check the full score and any
affected saved part layouts through the actual export path. For existing export
limitations, they compare the source, effective receiver and failing input so independent
parts remain editable.

`playback-send-order.ts` defines event order within each track. `midi-channel-state.ts`
identifies each receiver by physical port and channel. A Program Change uses the Bank
Select in effect immediately before the message. Later bank writes take effect at the next
Program Change. At recorded attacks, channel switches, backward jumps in the score and
project window cuts, playback restores the active patch first, then the pending bank
selection. Mixed export reports a channel conflict if the order of messages on different
tracks at the same tick leaves the patch at note onset ambiguous.

Integer ticks in the saved MIDI determine performance timing. Edit planning still uses
endpoint residuals. The common time grid for mixed output must represent every original
MIDI event exactly. Tracks, ports, channels, control state and the pairing of notes at the
same pitch constrain the merge. The exporter reports a specific diagnostic for
combinations it cannot preserve. Mutes and Clip-specific expression follow the existing
MIDI conversion rules.

Importing a performance group records a baseline of projected time signatures for each
target part. The exporter matches each current declaration to the baseline by time and
meter. Inserting time shifts any original baseline entries that can still be identified.
New declarations retain their status as explicit edits. Conflict checks consider native
XML time signatures, edits that differ from the baseline and explicit tempo and meter
declarations from each source over the intervals where they apply.

`snapshotScoreDocument` validates both persisted data and the initial editor state. All
fragments of a sustained note must bind to the same source in one group or all remain
unbound. Each rest retains its own notated identity.

The host holds the complete performance sources. `documentView()` returns a lightweight
`ScoreDocumentView` (`version: 1`) containing XML, the revision and optional view
metadata. Before returning a view to callers, the editor and browser layout projections
use `cloneJsonValue` to isolate view metadata and nested source addresses. XML strings
retain value semantics, and cache hits reuse the parsed result. The view format evolves
independently of the internal storage version. Native MusicXML documents use their own
notation identities and tie relationships.

### Workspace and score interaction

`src/ui/client/score/workspace.ts` combines the editing controls and score canvas. The
host supplies a versioned interface for editing operations.

The engraver clones the document, splits measures, normalizes voices and fills in silent
measures. It then collects clef and chord symbol anchors from the same engraving index and
writes them to the copy in one pass. `binding.ts` divides this temporary copy into layout
columns using the shared timeline and original measure order. Zero-duration measures
retain their identities and relative order.

`clef-anchors.ts` collects mid-score clef positions from the index after layout and voice
normalization. `spacing-anchors.ts` normalizes divisions in measure order from the final
index. Where a beat lacks a note entry, it inserts an invisible rest after the last member
of the chord, then restores the XML cursor to its position at the insertion boundary.
These rests occupy a separate display voice, preserving visible note values, tuplet groups
and note identities. The original declaration, part and staff identify the exact time
mapping that links these beat positions to clef glyphs. The public index stays bound to
the original DOM.

The binding step uniquely matches fragments to OSMD by voice, exact time within the
column, staff, written pitch and notehead index. It then maps each match back to the
original note and fragment offset. Notes without a complete match remain editable through
the selection list. `canvas.ts` preserves the viewport and fragment focus. Selection
changes update only the highlighting. The engraver normalizes string voice IDs and creates
temporary subdivisions and empty columns only in the layout copy. The original document
retains its values.

Components share theme tokens, i18n, Shift range selection and modifier-key
multiselection. The host confirms the score, source MIDI and undo state together. The
workspace uses `indexScoreTies` on the current XML to select whole sustained notes. Both
selection counts and edit targets treat a sustained note as a single unit. The clicked
fragment separately anchors the input cursor and segment operations.

`engraving-ownership.ts` hooks into the drawing methods of the current OSMD 2.3 instance
to map the notehead indices of VexFlow modifiers and the endpoints of ties to their
respective SVG groups. A `finally` block restores the original drawing methods. Measure
numbers for each part contribute to the OSMD skyline of the corresponding staff and to
spacing between systems.

The engraver restores the original part and staff time signatures as OSMD rhythm
instructions at the exact points where they change. `mixed-meter-engraving.ts` combines
the original fractions into one VexFlow time signature. Layout accounts for the measured
width of each group of digits and each plus sign. OSMD uses a fraction of equivalent
duration for timing. Courtesy signatures at system breaks and hit testing preserve the
original grouping and staff. The read-only canvas and SVG/PDF export share the layout
logic for barlines, measure numbers and time signatures. The stem and flag of a single
note follow its notehead.

`manual-beaming.ts` selects consecutive notes in the same part and written voice for
beaming. OSMD lays out beams across measures, staves and layout columns. Before creating
graphical measures, the layout pass restores membership in each native Beam by part,
written voice, cue-note identity and exact beat position. Cue notes with duration and
ordinary small notes each use their own small glyphs in cross-staff layout. Grace notes
retain their stems and grouping.

When barlines differ across parts or a staff changes size, the engraver splits layout
columns within measures. Beams and tuplets retain their original rhythmic boundaries. They
connect by beat position within a system and render separately on either side of a system
break. The canvas uses the VexFlow note ID to find cross-staff stems and beam segments on
the SVG page containing the notehead. The canvas uses the full set of selected noteheads
to determine which shared beams to highlight. Accidentals, augmentation dots and ties
belong to individual notes in a chord.

String and fret controls use the effective tuning and clef from the index. Entering a note
on a rest uses the same `set-tab` command. For chord entry, `ScoreNoteInput` supports
written pitch, string and fret, or unpitched percussion. Drum notes use the instrument ID,
staff position and notehead of the native part. Project occurrences use native identities
to check input against the same source. Playback determines the channel and key from the
instrument mapping in effect at that beat.

Automatic fingering selects a string playable throughout a sustained note. Each tied
fragment uses the tuning in effect at its position to calculate the fret. Validation
accounts for overlapping use of a string across voices and preserves existing fingerings.

When a project cut exposes a continuation, the projected copy calculates its fret from the
open-string pitch at the visible position. If the original pitch cannot be played there,
the copy retains the source fingering in parentheses. `ScoreDocumentView.sourceFingerings`
provides the exact source location for each visible note ID. Layout keeps only visible
records. Published artifacts use the fields from the persisted snapshot.

String and fret edits derive the sounding pitch from the fragment and map it back to the
source onset. The target stays the same as the editor merges aliases and applies the edit.
The host validates it independently against the canonical source. The properties panel
shows the read-only source reference separately from explicit target values and submits
changes by field group. Actions that locate the original note track focus ownership
through asynchronous lookups.

The continuous entry queue submits one command at a time using the confirmed revision and
cursor. The on-screen piano keyboard submits sounding pitches, and the fretboard submits
string numbers and frets. The pitch projection stores the exact sounding pitch for each
visible note ID before rounding for spelling. This lets the keyboard reselect chord tones
by their original sounding pitches. As the workspace processes each queued command, it
resolves the parameters using the confirmed beat position, staff and pitch view. The
controls track only their visibility and the range of keys or frets on display.

`ScoreEditResult` reports the selection that survives the edit and the next input
position. It travels only with the acknowledgment for the corresponding command. Leaf
score transactions and project projections accumulate the targets of consecutive in-place
note property edits within a batch. Note insertion and deletion, rhythm rewrites and
annotations update the selection according to their own results. Part structure edits and
routine state updates preserve the view's selection. The UI keeps a cursor history for
confirmed local operations. Undo and redo restore the input position and selection.
Opening a new document or receiving an external revision that cannot be matched to a local
operation clears that view's history.

`transform-properties.ts` lets users edit the destination and interval for the full
selection in one properties panel. `interaction-geometry.ts` maps on-screen SVG
coordinates to layout columns and shared times. It then resolves the edit target from the
measure or gap in the original part. The grid follows the original part's beats. Dragging
a fragment subtracts its offset from the start of the original note.

`event-transform-plan.ts`, `event-transform-pitch.ts` and `event-transform-preview.ts`
expose the same read-only calculations to the browser and the domain code that applies
edits. Starting a drag freezes the document content, revision, selection and exact anchor.
Pointer movement draws only a preview. Releasing the pointer submits a single command. A
change to the content, layout or editing permissions cancels any uncommitted gesture. As
soon as layout starts for new content, the canvas disables interaction with the old
graphics. Interaction resumes when layout finishes. Drags across systems, on tablature or
on staves with octave lines preserve pitch. Users can enter exact intervals in the
properties panel.

Click entry and dragging share the staff, time and current clef mappings in
`interaction-geometry.ts`. The input grid includes the smallest subdivision needed for
dotted notes. Existing note onsets in the selected voice provide exact snap points. The
canvas submits only a proposed position and pitch. The workspace applies the change
through `insert-event` or `add-chord-note`. The latter requires the start of the entire
tied note.

Ordinary UI entry explicitly passes `placement: "overwrite"`. It replaces only the
half-open interval in the target voice, preserving sustained portions before and after it,
other voices and source expression. The API defaults to `empty`, which accepts entries
only in vacant space. Chord entry has its own mode. Ordinary entry advances the cursor,
while chord entry leaves it in place.

Mouse and keyboard input derive their parameters from the visible `ScoreNoteInput`.
Browser previews and the core share pitch, string and fret conversions in
`note-input-pitch.ts`. `clef-properties.ts` displays the original clef or editable presets
in the shared properties panel. The workspace submits changes through `set-clef`. The
fallback form for the initial clef also reads its original octave. It preserves imported
values outside the supported range until the user explicitly selects a supported value to
submit. Layout changes, read-only mode, property edits and teardown clear the input
preview. Asynchronous saves use the focus owner recorded at the start of the gesture.

`action-menu.ts` and `command-presentation.ts` coordinate menu focus, shortcut
descriptions and help. `command-search.ts` searches the menu entries mounted by each
workspace and its host. On activation, it verifies that the entry still belongs to the
menu, is visible and is ready to run. Ordinary actions use their original buttons. The
menu and search share clipboard handlers that receive the actual activation event,
preserving trusted user gestures and revision checks.

Search matches both current translations and canonical names. It uses the existing focus
owner to restore focus to an HTML control or SVG notehead. If a command opens a form, the
new form takes focus. `note-input-tools.ts` and `symbol-palette.ts` use the same OSMD
renderer to generate symbol graphics and load them as they become visible. `sidebar.ts`
combines the project and symbol views.

`symbol-properties.ts` routes fields for existing annotations, declarations, notation
symbols and project timing to their editors. They share the workspace's revision, draft
and recovery lifecycle. The panel submits a direct note property edit when the user
finishes changing the field. Complex position and endpoint forms have an explicit submit
action.

`score/shortcuts.ts` defines command IDs, default key bindings and the versioned override
format. A standalone score window uses trusted RPC to write the complete validated set of
overrides to a private SQLite preferences record. The revision check and write share a
storage transaction. Open windows apply committed updates. Embedded scores receive a
read-only projection through the component MessagePort from the trusted parent page.
Shortcut updates are independent of score revisions and Tool SDK score snapshots.

The source cache holds complete source snapshots. The project owner updates only shared
history state. Project timing events and their aliases in the printed score stay in the
project view. `octave-context.ts` converts between displayed and source pitches within the
known bounds of one- and two-octave lines. Unresolved spans impose a recoverable
restriction on input.

`annotation-binding.ts` uses OSMD source objects and uniquely matched notes to identify
the annotations behind each graphic. In the layout copy shared by the canvas and SVG/PDF
export, `binding.ts` merges the direct character data of simple text directions into one
text node. It preserves the order and attributes of MusicXML text elements and leaves
content with child elements intact. MusicXML and MXL preserve character markup for the
selected source score or part view.

Merged text and spans that lose information during rendering retain all candidate matches.
The same document index lets users select content that the renderer omits. The drawing
hook for numeric tempo markings applies only to the current instance. Layout completion
restores the original drawing method.

`annotation-properties.ts` provides field editing and endpoint previews in the same
properties panel. Selecting notes clears the annotation selection and vice versa.
Submissions include only changed fields. When the revision advances, the editor retains
recoverable input and requires a fresh read of the target. Canceling, switching to
read-only mode or reloading clears the endpoint preview. Locale and save status updates
preserve the current fields. Standalone windows and components embedded in tools share
these selection and submission rules.

The notation preview and editor share MusicXML, MXL, SVG and PDF export through
`notation/export.ts`. The editor uses the complete canonical document to preserve the
title, author and annotations. `notation/pdf-text.ts` uses jsPDF's standard font encoding
tables to determine which text can remain searchable. For other SVG text runs, the browser
lays out each entire run with font fallback and renders it as a transparent image at 600
DPI. Staff lines and note paths remain vector graphics. This path accepts only inline PNG
images, caps pixel allocation per text run and releases the canvas after use. PDF
conversion preserves the opacity of SVG paint colors. SVG and MusicXML retain the original
text.

### Drafts and versions

`storage/score-drafts.ts` stores editable drafts by Session. Each reserved draft ID has a
private JSONL file. SQLite manages the content references. The first line holds the
catalog summary, and the body contains the complete XML and optional performance sources.
Catalog reads are limited to 8 KiB.

Imported originals have separate content references and retain their original bytes.
Reading an original requires only the summary and its integrity data, so the file remains
recoverable even if the draft body is corrupt.

Saves compare revisions before writing. They can coalesce consecutive edits and accept
exact retries. A write with different content at the same revision fails. File publication
rechecks ownership of the operation immediately before the final SQLite change. Session
storage accounting, deletion, orphan cleanup and reuse of empty Sessions all account for
drafts and references to originals left by interrupted imports.

`storage/score-artifacts.ts` stores immutable score versions. The document body and
optional original have separate content references. Metadata includes the document summary
and the common `ArtifactVersion` record. `score-content.ts` handles canonical
serialization and hashing of complete documents. The Session artifact catalog reads only
summaries. Opening the details retrieves `scoreDocumentView()`. The host retains the raw
MIDI performance data. Default version selection skips unreadable content. Deleted
versions still count toward subsequent version numbers.

A draft's `lastPublished` links it to the published version. Before publication,
`pendingPublication` reserves the exact identity of the version. The storage layer
serializes publication and finalization together, running both within transactions. If an
acknowledgment is lost, recovery checks the existing owner or the deletion ledger. It then
completes the link or clears the reservation for an unpublished version. Recovery
preserves the original publication intent. Starting a new publication requires an explicit
command.

When autosave encounters a pending publication, it reconciles the reserved identity first
and then writes using the original compare-and-swap revision. Changes to the document body
from another window still cause a revision conflict. `openScoreArtifactDraft` reuses only
an unmodified draft of that exact version. Other edited drafts remain independent.

Publishing a draft and reopening a version each register a separate content reference for
the verified original. Reopening registers the draft and the reference to the original in
the same SQLite commit. Version reads, reference retention and retries after a failure
verify the hash of the original in chunks. A download reads the exact original bytes.
Deleting one owner leaves the other owners' references to the original intact.

The reader verifies older document bodies against the bytes and hashes recorded at save
time before accepting them as current canonical documents. To decide whether to reuse a
working copy or recognize an unchanged publication, the system compares the two documents
after validation and normalization. Immutable artifacts retain their original bytes,
hashes and imported files. Recovery validates the pendingPublication record against the
body actually stored in JSONL. New publication reservations use the current canonical
body. This keeps recovery working across format upgrades.

Each score entry in the Library keeps separate references to the document body and
original. Adding favorites, copying across Sessions, deleting items and calculating
storage use share the same rules for references and publication. Copying a score to
another Session creates a new work at v1. Reading an original is independent of parsing
the document body, so the imported file remains recoverable. Read-only scores in
conversations and the Library share the editor's canvas and export components.

When a Library write completes or its commit outcome is unknown, a dedicated Library
notification prompts windows using the same storage directory to refresh collections and
favorite links. Notifications use bridge revisions and replay on reconnection. Windows
retain their current page, selection and loaded previews.

### Model and tool edits

`app/score/artifact-tools.ts` exposes `save_score_artifact` and
`inspect_score_artifact` to the model and MCP. Creation accepts MusicXML. Revisions
use `SCORE_EDITS_SCHEMA`, the domain editor, and an exact document revision. They
preserve MIDI performance data and register a separate reference to the original
file based on the source version. The host locks the source selected by the user.
Inspection paginates voices, notes, and XML, counting XML offsets in Unicode code
points. If the outcome of a write is unknown, the tool returns the reserved artifact
ID for later inspection and stops the current execution chain. These operations
affect only scores in the Session. Live writes still go through central authorization,
scope checks, and the mutation queue.

`midi-controls` reads CC events, pitch bends, and program changes from native MIDI
tracks or part control tracks in notation-only drafts. Projects identify the source
score by `sourceId`. When both `groupId` and `trackId` are omitted, imported MIDI
defaults to the first track with notes or control events. A notation draft favors a
part that already has control events. Filters for `tick`, `channel`, `kind`, and the
CC `controller` apply before pagination. Pages default to 32 entries and allow up to
64. Track names display the first 48 Unicode code points, and the entire JSON page
is limited to 16384 code points. Tracks and events paginate independently. Pass
`nextTrackOffset` as `trackOffset` to continue reading tracks and `nextOffset` as
`offset` to continue reading events. Control events are written in separate batches
using the original track's ticks, channels, and event IDs. The host retains the raw
MIDI bytes and all other events.

Annotation and direction inspection also paginates at an exact revision and limits
response size by returning whole entries. If a single entry exceeds the limit, the
response marks its content as omitted and provides access to the paginated XML for
that revision, where the full content remains available. Part inspection reports
plain names, abbreviations, and global display overrides. Editing part names,
abbreviations, or order preserves source identity. Commands specify explicitly
whether to reset formatted display names.

`instrument-presets.ts` supplies browser-safe instrument metadata.
`part-template.ts` provides the standard MusicXML construction logic for creating
scores and appending parts. Each preset instance has its own instrument address.
The score stores the program, clef, tuning, and transposition. New parts use a
built-in preset or an exact revision of a private instrument definition. They
follow the exact measure timing of an explicitly selected reference part and start
without source routing. Each staff in the new part follows the shared timeline and
inherits the reference staff's local time signatures. Conflicting native time
signatures in an imported multi-staff score must first be reconciled to a common
timeline.

The command selects the reference staff with `referenceStaff`. It transposes that
staff's opening key signature once by the net interval and leaves it absent if the
staff has none. Concert-pitch scores use `for-part` to store part transpositions.
`transpose` can represent octave-only differences directly.
`inherited-part-declarations.ts` reconciles the key and time signatures actually
copied and their internal references. References to external addresses retain their
targets. The transaction rejects any migration that would lose information.

Private SQLite storage tracks custom notation presets by stable ID and revision.
The standalone editor can write presets. Local chat can retrieve them on demand
and use an exact revision. The Score interfaces for external MCP clients and
generation tools retain their respective score scopes. The window and model read
definitions before calling `ScoreOwner`. Native score creation and structural
transactions share a score template. History and export read declarations from the
score itself. Standard MusicXML fields carry parts, MIDI mappings, and TAB tunings.
A `miscellaneous-field` under the part's `identification` associates the default
appearance for note entry with a drum kit piece's instance ID. Project projection
and passage import update this reference through their respective address maps.
An explicit mapping to an existing kit piece preserves the target's defaults.

`ensemble-template.ts` extracts the instrumentation, opening notation, and static
page geometry from canonical parts, omitting the music. Projects use the full
score's lane order and layout part selections. Opening declarations come from
each lane's native source. The blank score uses a common pitch representation.
Instantiation remaps references to parts, kit pieces, and layouts.
`score-templates.ts` stores full-score templates and their revisions in private
SQLite records. Trusted score windows manage templates, and the local Session
model reads summaries. Both creation interfaces accept an ordered instrument list
in `parts` or resolve an exact template revision through `template`. The window
creates a standalone draft, and the model creates a Session artifact.

Each part can store an optional reference range and a comfortable range in concert
pitch as a versioned `miscellaneous-field` in the native
`score-part/identification/miscellaneous` element. Preset instantiation copies a
snapshot. `set-part-range` updates or clears it through source routing. The index
uses the staff transposition at note onset and exact semitone values to compare
pitches against inclusive bounds. The score view and tools receive the same
`rangeStatus`. For natural pitches at the limits of a source part's range, both
storage and comparison use a canonical spelling with `alter` omitted. Repeated
occurrences share this value.

When a change in spelling crosses a range boundary, the view carries the native
classification in `rangeStatusOverrides`, keyed by visible note ID. Projects trace
onsets through the existing occurrence and clipping maps. The editor canvas's
visibility toggle operates independently of document history, engraving export,
and performance projection.

`ScoreEditFeedback` carries a note selection, cursor, or selection of an annotation,
declaration, or project time event. Selecting a symbol leaves the note selection
empty. Only the view that issued the command receives the feedback.

### Standalone score window

`app/score/windows.ts` reuses workspaces by storage directory, Live Set, and Session.
The MIDI track menu opens a standalone document through `live-smith.open-score`.
The MidiClip menu captures the exact Clip directly. On macOS, the native app uses
its `score` document role and fixed `/score` entry point. The system browser hosts
the same interface. `entry-menu.ts` subscribes to saved language preferences and
serializes SDK menu removal and replacement. System language mode uses the host's
default interface language.

`window-state.ts` exclusively owns the current draft, edit history, and serial queue.
Each edit carries the draft ID and exact revision and passes through the shared
schema in `score/commands.ts`. Public state contains only the document view and save
status needed by the interface. The host retains the full MIDI performance data.
The queue waits for editor readiness and pending writes. Open, reload, and replace
operations swap drafts atomically once the candidate is ready. Close signals,
ownership checks, and connection checks govern candidates awaiting commit. The
Live integration layer retains responsibility for Live authorization.

If a write has an unknown outcome, the owner reconciles it against the original
content and revision before publishing further changes. A failed save leaves the
in-memory draft and undo history intact. Opening another draft, creating a score,
importing a file, and closing normally all wait for the current save to finish.

`storage/score-drafts.ts` records the last draft viewed in the standalone window
separately for each Session. A normal reopen reads the draft list and target
content in one storage transaction. If the record is missing or the target has
been removed, the window selects the most recently saved draft. An explicit Clip,
artifact, or draft takes precedence. Viewing a draft leaves its content revision
and modification time unchanged.

`new-score.ts` resolves instrument lists and template references. An ordered
instrument list can include the interface language for default part names in
system language mode. An explicit app language takes precedence. The window saves
a new candidate under a reserved ID and switches the active draft only after
confirming persistence. If the commit outcome is unknown, it checks the content
under that ID and reuses the retained candidate on retry. Before construction, it
checks the template and measure count against the existing XML element budget.

In named part layouts, `hiddenWords` stores the `annotationId` of the native text.
Project references also store `sourceId`. The source index verifies that the
reference resolves to a unique plain-text object. Deleting the native object
cleans up its references in the same transaction. Trimming or reordering
occurrences preserves them. Before inheriting global directions, layout projection
clears the direct text of the corresponding words elements while preserving each
direction's playback and listening offsets. At an exact revision, the window
retrieves the source identities of visible words and the native positions of
hidden items. Ordinary layout edits use the same `set-layout` transaction. Named
part files contain only the finished part. The full score retains the sources
and layout overrides.

A named layout stores native staff numbers and voice strings in `partSelections`.
`layout-selection.ts` handles member selection, consecutive display numbering,
and the reverse mapping. XML part extraction trims a copy of the music, using
the existing time index, chord relationships, and declaration handling to retain
timing and identity. Projects map selection candidates from the complete sources
to each lane so that occurrence boundaries leave all eligible voices available.
Staff structure transactions migrate selections in the order given by
`staffChanges`. When the last member disappears, the corresponding part or layout
is retired. Comments retain their native anchors. Visible objects determine how
markers are displayed and which comments are relevant.

For position edits in an extracted part, the owner first restores the native staff
number, then routes the edit through the project's occurrence and source mappings.
The receipt follows the reverse path to restore the visible cursor. Object IDs
remain stable. Standalone part exports strip selection metadata once the selection
has been applied. Full MusicXML/MXL exports preserve the original score and
authored layouts. MIDI still uses the original recording and score performance,
trimming contiguous visible passages within each actual playback pass. Both
project cache layers include each lane's selection range.

The workspace holds the canonical score and the current part projection separately.
When a named layout excludes a newly added part, the same confirmed operation
places the cursor through the full-score projection while preserving the layout's
membership and the edit's history entry. Replacing content at the same revision
invalidates stale receipts. Save broadcasts with identical content preserve valid
feedback. Positioning the score and moving keyboard focus are separate steps.
The latter depends on which component currently owns focus.

MIDI export waits for accepted edits to drain from the queue and verifies the draft
identity and revision before taking an in-memory snapshot. The window and embedded
SDK resolve the optional `layoutId` against layouts saved in that snapshot. The
default is the full score. Named parts filter the actual performance by canonical
part identity, preserving source endpoints, explicit physical routing, and control
events in use. The shared timeline, repeats, grace-note timing, and end time of the
full score still apply. Original metadata retains its port and channel prefix
associations as events enter the trimmed output stream. If an association cannot
be encoded, the exporter reports its source location. This read path allows
recovery after a failed save. The browser receives only the generated file bytes.
The full performance data stays on the host.

Publishing to Live uses the target identity of the complete source part. For each
destination, the window supplies an explicit source or layout address and checks
each target part's selection before saving and preparing the operation. Staff and
voice subsets remain available for file export. Direct publication requires
switching to a complete layout. Unfiltered parts follow the existing workflow.
Viewing and saving layouts leave `sourceChanged` untouched. Native music edits
remain subject to Link authorization and Edit Scope.

The `publish` and `favorite` commands save the current draft before publishing a
fixed version. Successful publication notifies the Session catalog to refresh.
Favorites retain that exact version. Chat passes the exact Session and artifact
IDs through `open_score`. The window owner verifies that the target belongs to
the Live Set before opening its working copy.

#### Window bridge and export

`window-bridge.ts` provides an authenticated local HTTP/WebSocket channel and
checks Host, Origin, token, and window instance. File imports use size-limited
binary requests. Edits use versioned RPC. Initial connection and temporary
disconnection each have a cleanup deadline. A failed save keeps the workspace
available for reconnection. Closing cancels pending window startup and waits for
accepted operations. Once a Session has been deleted, internal cleanup may release
its in-memory draft. Archiving and project mismatches remain subject to the usual
save requirements.

Authenticated read endpoints in the window and chat return the original file
bytes. `score/export-contracts.ts` defines file formats and safe naming rules. The
standalone window and embedded editor generate filenames for the export target,
reserving room for the part name and measure range when truncating a long title.
Native save supports MXL and common alternative extensions for XML and MIDI. MCP
provides portable MusicXML and original files through separate `score` and
`score-original` resources. Larger files use the existing download channel with
the same authorization checks.

`ui/client/score-window.ts` reuses the shared editing workspace and puts the file
menu and export controls on the same toolbar. The canvas handles score shortcuts.
Menus and input controls retain their own keyboard behavior. Only trusted
top-level documents can invoke native file pickers, set document titles, or open
save dialogs. File edits go through draft storage. Live writes use separate target
observation, permission checks, and the mutation queue.

`notation/clef-engraving.ts` maps the declared lines of G, F, and C clefs on a
five-line staff to VexFlow pitch and key signature placement. Clefs with the same
middle C position share a layout. Initial, inline, and end-of-system courtesy
clefs use the original clef glyphs, with octave numerals drawn in the music font.
The layout index passes `print-object` back to the native clef object. Hidden
clefs preserve pitch context while contributing no glyph, hit target, or
clearance for whole rests. End-of-system spacers retain the original engraving
width for cross-staff alignment. Declaration capture uses the factory's `visible`
parameter to identify visible modifiers. In measures with a visible mid-measure
clef change, a full-measure rest is placed at its onset and retains its full
duration. When a key signature is partially canceled, each natural keeps the
staff position of the original scale degree. The editor canvas, symbol previews,
and native score SVG/PDF exports share this adaptation.

### Live sources and readback

`app/score/live-window.ts` holds the current draft's exact Clip binding, in-memory
Link grant, revision snapshots queued in save order, and current Live operation.
To build the candidate list, it scans Arrangement, Session Slot, and Take Lane
metadata for MIDI Tracks in the current Song. After selection, `captureScoreClip`
reads the full source. Reopening an existing source preserves the edited draft.
Rereading reconciles the source within that draft, while an independent capture
creates a new draft. Runtime bindings belong to individual drafts, including
drafts captured from the same source. An explicit recapture first tries to
restore the selected draft if its source identity matches. This rule also applies
after closing and reopening the window.

The trusted entry point in `window-bridge.ts` calls `trustedOperate`. Ordinary
`operate` keeps edits local and revokes any previous Link. Trusted requests record
the connection generation at acceptance. Both grant issuance and the final write
recheck that generation and the actual connection. Local saves accepted on an
earlier connection and receipts for setter calls already in progress still run
to completion. The grant is bound to the current window, draft, and runtime
objects. Closing the window, disconnecting, switching drafts, invalidating the
Session, or observing a Live Set change revokes it.

When appending a Live Clip to the current draft, the window saves the source
document, the passage's position in the project, and the private source binding
together. Subtracting the source's `sourceOrigin` from the Clip markers gives the
occurrence's first segment, `[sourceStart, sourceEnd)`. For Arrangement occurrences
that extend beyond the loop end, `repeatFrom` and the total duration `playLength`
describe subsequent passes. Non-looping passages can also use `playLength` to
retain silence after the end marker. Capture begins at the earlier of the start
marker and loop start, so pickups at negative beat positions enter the notation
with the native range. The full score and MIDI use the same sequence of passes.
The last pass is trimmed to the remaining duration. All passes share the same
staff and source nodes. Selections in the view retain the pass identity. Session
uses a finite interval ending at the first encounter with the loop end or end
marker.

Arrangement uses the first positioned source as its reference. Moving the project
start earlier shifts all existing occurrences in the same revision, including
manually repeated passages. The caller specifies the Session position at capture.
Project history, the full score, and exports all read occurrences from the
document. The source ledger retains host identities and original positions.
Reopening a draft enumerates the objects supplied by the host in the current Song
again and verifies the Song, Track, parent object, and Clip identities. MusicXML,
artifact versions, and library copies carry only document content.

Explicit occurrence ranges use actual playback beats relative to the source,
including the start and excluding the end. MIDI trims resolved pairs of note
endpoints and control tracks, preserving source durations, PPQ, and any initial
state that can be safely reconstructed. The score splits written intervals by
the actual visits made during playback navigation. Each fragment retains its
source node, tie group, visit, and phase. Dragging in the full score subtracts
the layout fragment offset and the source trim offset separately. The source
draft and all occurrences share project history. Live Clip snapshots retain their
actual beat origin and end beat so different ranges can reuse the same content
and notation edits.

`score-binding.ts` reads the Song tempo and scale and the Session Scene time
signature and tempo from the live objects where available. Score import uses
the Scene's time signature when set. In Session View, `startTime` follows
playback and `endTime` gives the Clip length. Linked editing compares that
length, markers and loop settings. Arrangement and Take Lane Clips also
require matching start positions. The SDK's derived `duration` is kept for
display and excluded from conflict checks.
Capture context is separate from the values compared for note writes.
Changes to tempo or scale alone leave the note baseline valid.
The browser gets source context from the
latest read. The current Live Set tempo is observed separately. The SDK in use
provides neither a continuous subscription to Clip selection nor a complete
automation timeline. The window identifies objects through explicit source
operations.

Note snapshots retain only known fields of `NoteDescription`. The local document
owns score source IDs. Writes, refreshes, and recovery share the performance
value comparison in `clip-note-values.ts`. Omitted expression fields resolve to
their defaults for comparison, while the raw fields retain their captured form.
Pitch, beat position, duration, Clip geometry, and non-default expression values
must still match exactly. If the host fails to return a requested non-default
value on readback, the write remains unconfirmed.

`set-note-velocity` maps a selected notehead to a recorded source note or a
native sounding tie chain. It writes the standard MusicXML `note@dynamics`
attribute on every notated segment, with MIDI velocity 90 corresponding to 100%.
Clearing the attribute restores the score dynamics and recorded values for each
pass. Projects, named parts, and written-pitch views read the same authored value
by visible ID. Sounding ties follow the actual performance relationships for
each pass where available. Restoring a silent note involves checking its pitch,
voice, and physical routing against identifiable native fragments.

For a captured Clip, the system first compares the full numeric values of all
bound segments as MusicXML nonnegative decimals. It converts a percentage to MIDI
velocity only when every value is valid and all agree. Inconsistent segment
values, nonstandard text, zero velocity, and silent staff roles preserve the
original capture projection. When adopting an external velocity, the system uses
the final geometry and bindings to clear all effective overrides together. The
recorded values and updated notation commit in the same document. Velocity-only
writes reuse the current node index. Commands that change notation reconcile
comments at their own transaction boundaries so anchors follow the current
members after moves, deletions, or replacements in the same batch.

`clip-refresh.ts` checks coincident groups and unique matches across the complete
old and new note sets before reconciling written notes with performance sources.
Matching uses unique combinations of onset, duration, and pitch. A changed group
of coincident notes, a conflict in the same field, or a change that would lose
notation rejects the entire refresh. Independent local and external field changes
can merge. `window-state.ts` first stops Link, then commits the draft and source
baseline with the same SQLite companion. It publishes the new content and undo
history only after confirming the save. The values read from Live become the
observed baseline, and unsent local edits remain intact. Undoing a refresh keeps
the old values distinct from fresh host observations. An unknown save outcome
requires reconciling the complete candidate and baseline before restoring
in-memory state.

Each published note row stores a summary of native ownership and verifiable
member IDs alongside the local performance ID. Forward projection records the
members, pass, source, and clipping status. Only performance values reach the SDK.
Publication records ownership for each row where it can be established and
`null` otherwise. For whole-project targets, `targetId` identifies the ledger,
and performance ownership identifies the leaf score.

`published-clip-refresh.ts` merges onset, duration, pitch, attack velocity, and
release velocity independently using the last confirmed Live baseline, the current
score performance, and the latest Live readback. The candidate graph for published
notes retains all possible pairings that share a pitch or share both onset and
duration. It also accounts for repeated notes of the same pitch exchanging time
positions. For the remaining notes, the matcher uses all three coordinates to
identify the original position and compares each normalized expression value
independently. If a field value disappears at one position and appears at another
that shares two coordinates, the notes may have swapped positions. In that case,
the original score is preserved for the entire batch. Groups of notes with
identical coordinates are checked against their complete collections of
performance values.

For ordinary pitched notes, pitch is checked against the exact sounding pitch of
each native member. All members of the performed note carry its attack velocity.
The ending note identified by the native performance carries its release velocity.
Each timing edit starts from the exact endpoints produced for the same performance
ID by the playback pass, recording offsets, and project placement. Endpoint
changes are applied to the forward timeline for that pass, then mapped back to
shared score beats. Attacks use the right edge of time inserted for grace notes,
and releases use the left edge. Recorded notes retain the offsets between their
original endpoints and the notation.

A single leaf score transaction moves and splits each sustained note in the
notation and returns the members actually retained for each note. After
recomputing the performance, the system uses stable IDs to verify the target's
exact endpoints and ownership, the other output tracks, and linked Clips. It
updates member summaries only for sustained notes split in that transaction.
Repeated visits, clipping, track reassignment, or conflicts in the same field
leave the original score intact. The ledger retains the fields Live actually
returned. When a refresh only confirms a readback, the ledger commits separately
at the same draft revision, preserving undo and redo.

When the note count changes, groups with equal counts on both sides of the
candidate graph still follow the existing identity rules. In a group with unequal
counts, every row on the smaller side must uniquely match an unchanged musical
row on the other side before the remaining rows can qualify as additions or
deletions. Ambiguous replacements and deletions that conflict with local
performance edits leave the original score intact. Notes already deleted from the
source score are retired after verification against their performance IDs and the
complete membership recorded at confirmation. Independent local notes remain
only in the source score.

Insertions use the actual source window and performance timeline. A chord with
the same span provides an insertion point if it identifies a unique staff and
voice. On a single staff, a unique voice or a rest of measured duration provides
the usual insertion point. Native additions and deletions share one leaf score
transaction that captures the actual IDs of new members and recording endpoints
and protects annotations. The final candidate projection verifies the new
members, their entire playback pass, other outputs, and linked Clips before
confirming the actual SDK readback together with the draft.

Both the projected performance and the original recording index polyphonic key
pressure by MIDI port, channel, key, and note lifetime. The ledger stores the set
of keys with pressure data separately. Pitch readback checks for pressure on the
original or destination key during both the confirmed and current note lifetimes.
Pitch changes involving percussion keys or polyphonic key pressure remain
conflicts. Velocity changes retain the same key and recorded events. Offline
comparison uses the complete performance after track allocation. The capacity of
an existing Clip is checked when Link resumes writing.

### Project tempo and locators

`set-operation.ts` manages explicit synchronization of the current tempo and
section locators. Persistent mappings record `sectionId`, Song, `cueId`, name, and
time. The source's Arrangement origin provides the reference for beat conversion.
The operation preview includes every action. Its purpose and token are independent
of note Link. Each plan contains at most 64 actions and goes through the existing
validation, approval, scope checks, and preflight. Multiple stages share a single
project operation and total action count. Each subsequent stage recomputes the
remaining actions from persisted identities and the actual Live Set. Success is
recorded only after all stages finish.

Each cue identity returned on creation is persisted before naming so that a
failed naming step can resume with the same identity. A creation with an unknown
outcome and no returned identity remains unconfirmed. Execution, partial results,
and rechecks continue to use the Session lock, process-wide mutation queue, source
ledger, and Session receipts. Canceling a project review clears only its preview
and leaves note Link in place.

`publication-operation.ts` can create MIDI tracks and Arrangement Clips for
selected parts. It can also map parts to multiple existing MIDI tracks over the
same Arrangement interval or into the same new Scene. A single part can go
directly into an empty interval on an existing main track or Take Lane, or into
an empty Session slot.

`score/note-performance.ts` projects `Fraction` endpoints, stable identities,
and visible parts consistently for notes from XML-only scores, mixed sources,
and projects. Publication and Link for published targets restrict the part set
before resolving note performance. Both retain the full score's tempo, repeats,
and performance end time. Whole projects resolve sources and tracks by visible
part. The note projection retains the performance end time from the notation
and the original recording endpoints to determine Clip duration for individual
parts.

End times for hidden parts use the velocity, playback passes, and onset and
release offsets that can be read. An unresolved local pass yields no verifiable
performance. Missing offsets default to the notated endpoints. Selecting that
part returns the original diagnostic. Global tempo, navigation, the destinations
of numeric Fine markings, and shared time inserted for grace notes still validate
the passes each uses. Local MIDI control tails and physical channel routing
belong to MIDI file performance.

New targets use the selected parts' complete performance as their baseline and
preserve the source draft and original imports. Original capture targets use a
reversible source projection. For newly published targets, `live-target.ts`
recomputes every playback pass of their parts. If notes extend beyond a newly
created Clip's playback range, synchronization pauses and the document remains
saved.

### Batch publishing to Live

Batch mapping to Arrangement and publishing to a new Scene share the track picker in
`publication-mapping.ts`. Each track has a window-scoped key for restoring the
form and a separate authorization token for the current request. After complete
readback, `lastPublication` records the destination kind, layout and receipt ID.
`publication-history.ts` resolves parts, start beat and track identities from
that receipt for the same project, Song and score view. Explicit track defaults
take precedence. Partial or cancelled operations leave the previous receipt in use.
Each track token binds the draft revision, view, optional part, and actual track.
The review uses the same numbering as the list to distinguish parts with identical
names. The host records each track's identity, index, and name in part order. Each part
gets a distinct MIDI track and one Clip. All parts end at the same point in the
performance. A single approval covers the batch. Inside the queue, the host rechecks the
original draft, approval, scope, and bindings, then persists the write intent before
calling the SDK.

Batch mapping to Arrangement requires the `midi` scope. Each part's
`existingArrangement` identifies a main track in the same project. All parts share a
beat offset from the start of the project and a duration. The host preflights each
track before review and rechecks all main tracks, empty ranges and overwrite
targets before the first write. During execution, it checks each target in turn and records the Clip identity
and initial snapshot returned by the SDK. After an interruption, recovery uses those
identities to read back positions, range occupancy, names, and notes without writing
to Live. After partial completion, only confirmed parts take over the link.
Creation remains pending if the outcome is unknown.

For a new Scene, `publication-scene.ts` checks the append position and tracks. Both
the structure and MIDI scopes apply to the entire batch. Creating the Scene and
writing to empty slots each use a validated Live action plan.

The executor reports the Scene identity before naming it. The ledger records the
returned Scene and its new slots. Before each Clip configuration step, the host
checks the empty slot or the object it just created. Only targets that pass readback
can join the link. Recovery rechecks the returned Scene, track, slot, and Clip
identities, so it can still match them if the entire row has moved. Creating the
Scene alone counts as partial completion. If the creation call returned no identity,
the operation stays pending. Rechecks only read from Live.

Staff structure edits add or remove staves within a native part. The browser can use
`staff-structure-context.ts` to read the active slots from an index that merges
declarations at the same beat. `staff-structure-types.ts` supplies the shared numbering
map and transient `staffChanges`. Writes preserve timing through the existing
primitives for MusicXML nodes, stream offsets, and chord promotion. Each element's
scope determines how to interpret an omitted staff number or a declaration that
applies to all staves. The source structure transaction reconciles MIDI and Clip
bindings. Staff comments move or lose their anchors according to their native source,
part, and lane. Part identities, track preferences, and existing Clip targets persist.

The UI and the model submit edits through the same `ScoreOwnerEdit` contract. Project
structure edits apply only to native sources. Standalone windows pass an explicit,
ordered list of staff changes. The initiating view restores the cursor and selection
using the original positions and surviving objects. Broadcasts and late receipts
retain the association with each view. Live Link compares the actual projections and
enforces the original grant and Edit Scope. A candidate that only renumbers staves
and leaves the performance unchanged produces zero write actions.

An explicit `add-part` allocates a part ID within the native source. The document at
the start of the batch and every version available to undo or redo reserve the
identities of their original parts. When a leaf score becomes a project, the first
source inherits those identities. The host checks other sources independently by
source ID. Before a new part enters the edit history or links to Live, the draft
save transaction rechecks captured targets, active published targets, and pending
publications. Full score targets use the part address of the layout lane for that
source. A structure save checks ownership against the source group and part
registered for each target.

While a structure save awaits confirmation, the window retains the original
candidate, revision, edit feedback, and gesture grant. The original request or a
retry verifies the exact document and Clip ownership, then accepts the save once.
Gestures queued earlier use the same ownership evidence in the same draft
transaction. Publication and source operations that specify a draft revision recheck
the requested revision after saving. If save confirmation advances the revision,
the operation must start again from the updated score. Undo and Redo restore the
original parts and their associations.

### Target identity and recovery

In `storage/score-live-project.ts`, `targetId` identifies an individual host target.
An optional `sourceId` restricts it to a source document. Project-wide targets use
the visible part identity. A single source can link to multiple Clips. Before a leaf
score becomes a project, the host must confirm the leaf score's pending operations
and receipts. Bound Clips then move into the project ledger with the first source.

Publication persists the intent before executing validated actions to create tracks
and Clips. A Session intent records the Track, original row, and Slot identities and
retains the guard and bindings from review. Reordering tracks preserves identity.
Replacing a slot requires a new selection. The host rechecks that the slot is empty
before creation and verifies the actual Clip identity before each subsequent
configuration step. The executor reports the actual identity as soon as the SDK
returns the object, before any further setter runs. The host saves the target and
receipt after readback confirms the result. An unknown creation outcome stays
pending. Rechecks use only recorded SDK identities. Publication, note edits, and Set
operations share the existing queue, scopes, and rules for unfinished operations.
Enabling the link requires a separate grant.

When the same scope and part are published again, the confirmed new target takes
over the link. The old target is marked `retired` and remains available to resolve
historical receipts. Plans, windows, and project position calculations use the same
selection of current targets. After partial creation, only confirmed parts
switch targets.

For an existing Arrangement track, the operation digest fixes the project key,
track identity, and start beat. One-time sends and saved track preferences use the
same kind of selection token. If the initial preflight finds a partial overlap or
several Clips in the target range, the
window returns the selected beat and the intersecting Clips. The host rechecks the
original draft revision, source preference, and exact track before issuing fresh
standard options. The form keeps the track selected so the start beat can change.
For creation, preflight fixes the track and the empty half-open range. After creation, the host
rechecks the parent track, absolute start and end beats, playback markers, and range
occupancy before each configuration step.

`publication-overwrite.ts` binds an exact match to its existing Clip and parent.
The publication digest includes the Clip ID and its pre-edit snapshot. A host-only
`edit_midi_clip_notes` action rechecks the original notes, timing and identity
before the setter. The preview marks unchanged parts separately. Overwrites
require explicit approval even in Accept Everything. Already-synchronized linked
targets keep their grant and skip the write. Recovery compares the exact Clip
against the intended result and the original notes without repeating a setter.

Recovery first verifies the original project and Song, then reads back the Clip
using the identity the SDK actually returned. Intents for new tracks and Session
slots store the active project key on the operation. Intents for existing Arrangement
tracks take the key from the frozen destination. Once readback completes, the
baseline inherits the project key from the creation intent. For explicitly captured
Clips, the host stores the active project key when it registers the baseline.
Refreshes, gesture writes, and leaf score promotion retain this ownership. The window
resolves host handles for baselines in the current Live Set. Link admission and
queued writes check the same ownership. Targets from other Live Sets remain visible.
A fresh observation of a pending creation requires a matching project key.

The draft stores each source part's default MIDI track in `partTrackBindings`.
A leaf score and the first source in its project share the base source address.
Other sources use their source IDs. Full scores and named parts locate native parts
through the layout projection. Publication takes the notes from the currently
visible part. Saving a preference compares only the original row and the project
that owns it. Publication and Clip linking each verify the target of the current
operation. When an older Session is rebound in a different active Live Set, other
parts keep their original labels and require a new track selection.

If an explicitly added part reuses a released address, the structure save removes
the old default track entry in the same commit as the document. Track selection and
preference responses carry only the draft ID, requested revision, and candidate
list. The window refreshes its state to resolve document revision conflicts.

For destinations on existing tracks, the host records the creation reservation, SDK
call, returned identity, and durable evidence separately. A running execution frame
can verify the same operation and record evidence from its actual return value.
After a restart, recovery relies only on persisted identities. A Clip that was
created but only partly configured can yield a `partial` receipt with zero targets.
Reopening or rechecking still shows that result and retains the previous active
target. A recheck reads from Live, reconciles the ledger, and fills in missing
Session events under the same ID.

Take Lanes use the same single-output limit, empty-range creation and exact-match
overwrite rules as the main Arrangement track. The window's Lane token binds the
draft revision, source or layout, part, and actual Track and Lane handles. Saving a
track preference preserves this observation. Listing tracks or lanes again replaces
the previous candidates. On a range conflict, the host rechecks the selected Lane's
identity, row, name and parent before renewing both track and Lane choices.
To load candidates, the host checks the persisted revision
and the part in the view inside a draft storage transaction. It then synchronously
rechecks the connection, Live Set, and track token before issuing candidates.
Successful lookups and routine invalidations return compact responses. If the
client revision differs from the current editor revision, the host returns the
actual editor state. If another window advanced the persisted draft, the host
prompts for an explicit reload.

The intent's `existingArrangement.takeLane` stores the `laneId`, the row index at
review time (`takeLaneIndex`), and the name. The operation digest covers all three.
`ScorePublicationPart.laneIndex` still identifies the output for notes with the same
pitch and onset. At review and before every write, the host checks the Lane handle
at its original row, its parent track, and its name. `requireEmpty` checks occupancy
on that Lane over an absolute half-open range. Once the SDK returns,
`captureScoreClip` verifies the Clip, parent Lane, and Track. The host records the
Lane ID in the baseline's `identity.parent`.

Recovery locates the current row by the stable identity of the parent Lane. It
checks the exact bounds, markers, name, notes, and range occupancy of the Clip
returned by this creation call. A change in row index alone permits readback.
External replacement or unexplained content changes leave the operation pending.
Writes to an existing Lane use the `midi` Edit Scope and the original approval
policy. Live plays the Clip through the track's devices and routing.

Note projection uses the existing notes schema and has a separate budget from MIDI
file encoding. Source caching, window scans, and performance expansion each have
their own resource budgets. Initial publication validates each output against its
actual actions. For linked edits to published targets, the host validates note
fields and capacity for the entire candidate by part and lane, preserving the
confirmed playback marker bounds.

Live output uses the fewest tracks possible for the actual pitches and start beats.
Notes with the same pitch and onset go to separate Clips. Stable note identities
determine the assignment, and each projection target stores its output index.
Linked edits and undo recompute the entire part and check the capacity of existing
outputs before any write. If the edit needs more outputs than are available, the
host retains the original score and pauses the link. Republishing takes over from
the old targets once all outputs for a complete part pass verification. A partial
set of outputs leaves the old targets in place.

### Linked edits and undo

[Multi-source linking](../src/app/score/project-live-operation.ts) splits one gesture
into plans according to `MAX_AGENT_PLAN_ACTIONS`. Each plan contains up to 64 actions.
All plans share the grant for this linked edit. The host preflights all plans, then
rechecks each plan's targets, grant, and scope inside the write queue. A single SDK
`withinTransaction` call groups all changed Clips into one undo step. The host records
setter and readback results separately for each target. Confirmed targets advance
their baselines. Partial success revokes the link. `storage/score-live-project.ts`
stores the full candidate awaiting confirmation and the final compact receipt.
Missing Session events are recorded under the same operation ID.

The local queue saves each accepted revision, submits its Live candidate, and
returns the selection and cursor. Live operations acquire the Session mutation
fence first and then the activation's `LiveMutationQueue`. Each edit, undo, or redo
computes the changes between its saved snapshot and the last confirmed Live
baseline. When a delayed save is confirmed, each revision uses the connection and
grant from its original gesture for admission. The storage transaction checks the
current draft and its save ownership before confirming that revision's projection.
Earlier queued revisions can continue to sync if the document awaiting save
confirmation exactly matches the copy on disk and the original grant remains valid.
A change to the music produces one setter call and a receipt for that revision.
Notation-only edits require just a source check.

`createToolScope` subscribes to scope changes. The canonical preflight takes a fresh
observation inside the queue. Immediately before a synchronous setter call, the
executor rechecks the exact binding, source revision, grant, Live Set, and current
scope. Revoking Link or encountering a conflict clears the waiting queue.
Operations in progress finish readback and record their results independently.

`storage/score-live.ts` stores the full confirmed baseline, frozen pending candidate,
and compact receipts in the SQLite Session record `live/<draft>.json`. Large
documents use the existing file-backed SQLite references to keep draft summaries
bounded. Before writing, the host confirms the pending candidate and then the
`apply_requested` record for the exact `operationId`. Inside the serialized storage
section, it rechecks draft ownership, the pending candidate, and persisted
permissions, then completes the synchronous setter call and readback.

The host first advances the baseline, clears the pending candidate, and records the
receipt in a single Live document. It then writes the corresponding `apply_result`.
Storage serializes each record update. Durable identities coordinate commits across
records. If the outcome is unknown, the Apply operation stays unresolved. Chat and
MCP share the same recovery gate. An explicit recheck reads only a fresh, explicitly
selected binding, compares it with the frozen candidate or original baseline, and
fills in the result for the same `operationId`. The comparison uses the stored names,
indices, and identities.

At capture, the host registers `targetGroupId`, `targetPartId`, and `projectKey` to
identify the original Clip's source group, the target part, and the active Live Set,
respectively. Reopening and rechecking use these same identities. If the saved
document loses the exact target, the host revokes the grant and retains the binding
and unfinished operations. Operations already in progress finish under their
original intent. Writeback still requires the confirmed target part in the document.

`linked-clip-projection.ts` merges notes from the original Clip, other Clips, MIDI,
and XML for that part. Other parts remain independent. Notes from the original group
keep their identities and expression. Imported notes use stable source identities,
and their exact individual timings determine their placement in the target Clip.
Shared action validation checks new or modified expression parameters. Unchanged
observed values pass through intact.

Unbound XML notes use the same performance projection. If a single complete source
produces multiple occurrences through repeats, single-Clip writeback provides
instructions for exporting MIDI to preserve the uniqueness of the original source
identities. Source identity and Live authorization remain independent.

Local editing and saving continue while an operation is pending. Document upgrades
preserve the existing intent, baseline, and digest. Once recovery completes, the
original queue generates follow-up candidates from the current revision. Drift
checks include the Clip's playback and loop ranges.

## Interactive MIDI tools

`src/tools/` defines immutable tool documents, parameter schemas, note snapshots, and
the UI SDK contract for tool authors. `src/app/tools/interactive-toolset.ts` adds
creation, inspection in chunks, and explicit saving of runs to the Session's native
tool catalog. The model and MCP use the same execution entry point. Each tool
records the identity of the model or MCP client that created it. A revision produces a new
tool version based on the selected source version.

`interactive-instance.ts` binds a Session, a Live Set, and an exact tool version.
When it accepts a preview, it copies the parameters, seed, and Session MIDI input
and reserves a unique result ID. The next preview waits for the previous algorithm
process to exit. Input admission reads the validated original bytes and projects
them into a note snapshot.

The host separately maintains version 1 of `MidiFileSettings`. It stores the source
PPQN and arrays of tempo and meter events sorted by tick. Array order preserves the
order of events at the same tick. Tempo values retain integer microseconds per
quarter note, and time signatures retain all four original bytes. The host can
inherit the map from a Format 0 file or the global map from the first track of a
Format 1 file. The algorithm's MIDI input and output contain only notes. The host
reattaches the map when the algorithm returns.

For new files, `save_midi_artifact` and generator definitions with `inputKind: "none"`
accept optional `tempoBpm` (quarter notes per minute) and `timeSignature`
(`numerator`, `denominator`). Each supplied field adds a tick-zero event on a
shared conductor track. Omitted fields remain unspecified. The generator definition
owns these events across runs. Transformers inherit the source map and reject
timing overrides.

In `generate({input, parameters, seed, timing})`, `timing.ticksPerQuarterNote`
provides the source PPQN. For generators without input, the instance supplies 960
when it accepts the request. Every algorithm request includes `timing`. The runner
requires an integer PPQN from 1 to 32767. The algorithm uses that resolution to
calculate integer ticks. The host retains the tempo and meter maps. It rejects
output that ends before a map event or exceeds 32 tracks after counting each source
track and channel combination and the optional conductor track.

Before the runner starts, input admission raises `InteractiveMidiError` for
controller events, program changes, pitch bend, either form of aftertouch, SysEx,
other metadata, expressive release velocities, overlapping notes of the same pitch,
or unmatched note-offs. The window, model, and MCP use the same admission function.
Errors expose a fixed set of localizable reasons. The original file retains all its
bytes and remains available to read and export.

Standard note-offs with velocity 0 or 64 and note-ons with velocity 0 normalize to
note-offs with velocity 0. Each source track and channel combination gets its own
note track. Empty tracks drop out. The host supplies a name for missing or empty
track names, strips leading BOM characters from track names in new results, and
writes decoded text as UTF-8. Each track accepts a single name of up to 120
characters at its start. All output uses SMF Format 1. Each track's EOT falls at
the end of the output passage, normalizing individual source track endings.

In a transformation, note positions, note lengths, and the end of the output
passage must all fall on integer ticks at the source PPQN. Generators retain
rounding at 960 PPQN. The preview shows the final tick values that will be written.
Output follows the MIDI writer's rules for pitch range, timing, counts, and
overlapping notes of the same pitch. A preview may be empty. A saved MIDI file
requires at least one note. Writer diagnostics identify tracks and notes by their
one-based positions in the supplied arrays, even after sorting for overlap checks.
The tool window, model and MCP share the same numeric conflict details.

Previews live only in the instance. Saving first writes a run receipt with a
preallocated MIDI ID, then publishes the MIDI file and marks the run complete.
Stopping or closing the instance removes save and recovery requests still awaiting
admission from the Session mutation fence. A confirmed durable receipt marks the
save as accepted. From that point, stopping or closing waits for publication to
finish. The host still checks actual Session and Live Set permissions at the
Session mutation fence and at the final metadata write.

If the commit outcome is unknown, the host retains the run ID. Explicit recovery
checks the same receipt, MIDI digest, and tool provenance to avoid duplicate files.
If MIDI publication succeeds but marking the receipt complete fails, the host
returns the saved file with a pending status. Every receipt includes `midiFile` to
preserve the host's full timing information. The receipt input contains a reference
to the saved MIDI artifact and a snapshot from the run, or `null` for a run with
no input. Recovery uses the timing information and snapshot in the receipt.

Each extension activation owns one shared QuickJS runner. The model, MCP, and
standalone tool instances share two execution slots. Each execution starts a
separate Node child process for synchronous JSON computation in QuickJS. Temporary
files use the SDK directory when available, falling back to a dedicated
subdirectory in the system temporary directory. The parent process writes and
cleans up files along paths authorized by the host. The child process has read
access only to the resolved runner file.

The algorithm has a 64 MiB memory limit and a 2-second execution limit. Input and
output each have an 8 MiB limit. The outer process has a 5-second deadline.
Standalone request tests can inject a runner. Without a registered activation, a
request creates its own runner on first use and disposes of it on close. The SDK
provides no activation shutdown callback, so a process exit hook handles final
cleanup of the shared runner. Exact reads retrieve tool source and HTML. The catalog
carries only descriptions, versions, and provenance. File export, attachments, and
native drag operations accept only audio and MIDI.

The activation's `interactive-windows.ts` manages standalone windows. Tool windows
stay open when the originating chat closes. macOS supports separate native windows.
Windows uses the system browser. This execution path produces MIDI note snapshots
on demand. Live clock synchronization and real-time MIDI streaming fall outside the
current contract.

`interactive-window-state.ts` owns each window's parameters, input, exact revision,
and results. `interactive-window-bridge.ts` provides a separate token, instance ID,
and single WebSocket for each window. The first page connection has a startup
deadline. Losing an established connection closes the instance, sandbox, and server.
Accepted saves still complete under the run receipt rules. Every operation and
asynchronous publication rechecks the Session and Live Set. Changing the version or
input cancels the previous preview.

The trusted `/tool` document reuses UI tokens, i18n, the piano roll, and the component
for dragging saved MIDI out of the window. Generated HTML loads in an opaque-origin
`allow-scripts` iframe on the existing Plugin App sandbox's separate loopback origin.
This registration uses a fixed CSP that blocks network access. The window accepts
only the predefined SDK methods from the current frame. The host selects input from
saved MIDI artifacts in the same Session and passes source code as `srcdoc` data.
The SDK uses JSON state and result references. `tools/author-contract.ts` defines
the public interface.

`savePreset(name, id?)` creates and updates presets. Supplying an ID updates the
existing record in that exact revision. The trusted window also supports preset
removal. Preset changes verify that the Session is writable and check the version
inside the serialized storage section. Immediately before modifying SQLite, the host
rechecks the window lifecycle, source, and Live Set. Preset snapshots capture the
current parameters and seed. Displayed results retain the snapshots from their runs.
The trusted document displays host errors, run receipt recovery, and UI reload
controls.

In `midi-preview.ts`, `createMidiPreview` manages the choice of piano roll, guitar
fretboard, guitar tablature, or staff notation. Inline MIDI in chat, artifact
details, the library, and tool previews share this component. The piano roll is the
default. `midi-piano-roll.ts` handles drawing, zooming, and positioning the piano roll.
`tool-midi-preview.ts` binds the original tool input and result to view state and
sets the coordinate range for comparisons in both the trusted window and the author
SDK. The components share `styles/components/midi-preview.css`, theme tokens, and
i18n.

The title, status, and retry controls sit outside the area that shows or hides the
graphics. When switching views, the component holds a temporary height until the
parts finish loading and the latest score render completes. It preserves the
viewport height while OSMD rebuilds the SVG so the outer scroll container stays
stable. While parts load, the component keeps the rendered view in place with its
contents hidden. It updates the graphics once the notes arrive.

`action-preview` and `midi-artifact-diff-view` use the piano roll to show before and
after layers. `action-preview.renderAll` prioritizes captured action snapshots and
supplements them with notes from explicit MIDI write actions in the validated plan.
This covers plans that create a track and then write a Clip, as well as existing
chat history. Replacing a segment uses the Clip's source beat coordinates. Cards
without an observation snapshot show only the proposed notes. The operation status
reports execution results separately. Each tool result carries the input snapshot
from its run. Restoring a historical result uses that snapshot for comparison and
keeps the current input selection for the next run.

### Score working copies in tools

`LiveSmithTool.ui.mountScoreEditor` accepts a score artifact, a draft, the current
MIDI input, or the current run result. `tools/score-contract.ts` defines the shared
source, state, handle, and UTF-8 request budget. Tool authors submit batch edits
using the `edits` structure of `save_score_artifact` in the same tool catalog. The
component's `add-part` accepts only a built-in `presetId`.

Within a tool window, `app/tools/interactive-scores.ts` manages
`createScoreWindowState` by draft ID. Public component commands call the standard
`operate` method. Clipboard operations use a private entry point on the same owner
queue. Gesture authorization and Live linking in the trusted standalone window have
separate entry points.

MIDI capture reads the full source and passes it through `importMidiScore`. The host
retains the performance data and original file. The author component receives a
MusicXML document view. In `storage/score-drafts.ts`, the optional `toolSource` records
the tool family, version at capture, exact source, and copy number. Source lookup,
number allocation, ID reservation, and creation share the existing storage
transaction. If confirmation is uncertain, the reserved ID allows recovery. The host
limits `listScoreDrafts` to the current Session and tool family.

Tool windows share an owner for the same draft. Each component keeps its own
selection. Frame activation and retirement are tied to the actual connection and
tool version. Retirement invalidates new commands while allowing local saves already
in progress to complete. Initial capture, editing, undo, and publication go through
tool admission. Reading, saving, recovering, exporting, and closing a bound draft
use the storage permissions of its fixed Session. Open content remains available to
save and export after switching Live Sets. Closing saves all owners before
releasing window resources. If saving fails, the window retains the connection and
drafts for a retry.

`tool-score-editor.ts` reuses `score/workspace.ts`, the OSMD canvas, the theme, and
translations. The SDK's public handle mounts a trusted child iframe in place. The
author uses the handle to operate on the document view. The component inherits the
opaque sandbox and uses a one-time nonce in the document body to deliver a
`MessagePort` to the trusted top-level document. Registration binds the tool
generation, editor, and view. The component URL is visible. The main window token
and private port stay within the trusted boundary. State subscriptions start before
the initial read and use sequence numbers to reconcile updates. Size messages from
a verified source update the component height. Views of the same draft share its
owner until the last view is released.

`score/clipboard-adapter.ts` starts the browser clipboard request immediately during
a trusted action. The preparation result supplies the content to write. The native
adapter uses the `scoreClipboard` message handler, restricted by document role and
main frame origin. It returns only score fragments within the size limit. Raw
clipboard text, fragments, and private ports stay outside the author protocol.

For a cut, the workspace waits for the clipboard write to succeed, then rechecks
the local lifecycle, operation intent, and revision before requesting deletion
separately. The trusted top-level document writes to the clipboard and forwards
private commands. An intent that expires before dispatch stops there. A failed
receipt for an operation already sent leaves the outcome unknown. Page teardown
revokes intents still awaiting admission. The host finishes accepted saves.

In the trusted parent document, `tool-editor-export.ts` retrieves the host's full
current document and generates MusicXML, MXL, PDF, or SVG. MIDI export calls the
owner's `exportMidi` through an authenticated HTTP endpoint. The SDK, trusted parent
page, and host all measure the 1 MiB UTF-8 request budget over `{ method, params }`.
The routing envelope has a separate allowance of 4 KiB. Cancellation stops
generation before handoff to the system save dialog. After handoff, the operation
waits for the actual save result. Removing the component follows the same rule.
See the [development guide](DEVELOPMENT.md#embedding-the-score-editor) for API
examples.

### Embedded MIDI previews

Authors mount a preview with `LiveSmithTool.ui.mountMidiPreview(target, options?)`.
`options.view` accepts `piano-roll`, `guitar-fretboard`, `guitar-tab`, or `staff`.
The default is the piano roll. Users can switch views within the component. The
guitar fretboard uses exact source beat positions for beat selection and navigation
to the previous or next note. Tablature uses the same notation pipeline as staff
notation and represents pitch by string and fret.

Both guitar views use the same deterministic reference fingering. The open MIDI
pitches for strings 1–6 are 64, 59, 55, 50, 45, and 40, respectively. The supported
fret range is 0–24. String assignment accounts for strings still occupied by
sustained notes and flags notes that fall outside the range or conflict with an
occupied string. Fingering affects only the display and preserves the original MIDI.
The player judges hand position, reach, and playability.

`src/score/projection/score.ts` selects the display grid, source time signatures,
and logical pages. `src/score/projection/voices.ts` groups notes with identical
start and end times into chords. It assigns up to 4 independent rhythmic voices per
staff in standard notation and up to 6 on the single tablature staff.
`src/score/projection/rhythm.ts` splits durations, rests, and ties within each voice.
Long notes follow the rhythmic boundaries of their own voice.
`src/score/projection/musicxml.ts` serializes MusicXML. Bounded local calculations
determine the grid and pitch spelling while preserving the exact MIDI notes and
timing.

`midi-notation-view.ts` handles both standard notation and tablature. It loads
OpenSheetMusicDisplay 2.3.1 on demand. OSMD handles staff layout, automatic system
breaks, stems, flags, beams, and connecting marks. Each logical segment spans 8
measures. Dense passages split across pages according to the notation event budget.
Each page reflows into systems to fit the window width and scrolls vertically in a
viewport up to 640px high. `notation/interaction.ts` uses OSMD's full note coloring
API to keep noteheads, stems, beams, and ties in sync. Ties at logical page edges
use the same engine's half-tie layout. Within a page, MusicXML retains complete
tie pairs.

Standard notation and tablature bind to the selected source part. Entering either
view from All selects the first part by default and disables All. Leaving the view
restores the All option. The original tool input and result keep separate part
selections.

`attachments/midi-notation.ts` defines the source PPQN, track index, and time
signature events. The `midiFile` on each tool input or result provides the
corresponding source. The score follows actual meter changes, defaults to 4/4, and
supports denominators of 1, 2, 4, 8, 16, and 32. Read-only notation previews and
exports offer automatic, 1/16, 1/32, and triplet resolutions. If the grid cannot
represent a time signature boundary, the view displays an error and allows a
resolution change. It also reports voice and density limits when exceeded.
MusicXML pitches start at octave 0. For tracks containing MIDI pitches 0–11, the
view offers a way to open the piano roll and preserves the exact pitches.

`src/score/projection/guitar.ts` applies the same reference fingering to tablature
in MusicXML. OSMD handles rhythm, system breaks, and pagination. If quantization
makes distinct source notes overlap on the same physical string, the projection
fails with a suggestion to use a finer grid or standard notation. The original
fingering and all notes remain intact.

`notation/export-menu.ts` provides a shared export menu for both notation views.
`notation/export.ts` gathers all complete measures from the selected source part
independently of the 8-measure preview window. Exports and previews use the same
grid and voice projection. The source MIDI retains its original durations.
MusicXML uses UTF-8. `score/mxl-export.ts` packages the same document with fflate.
The first entry is an uncompressed `mimetype` file. That entry and
`META-INF/container.xml` follow the MusicXML container specification. The full
editor and previews of saved files first retrieve the portable document from the
host. Tool exports use the same permission and revision checks.

PDF export uses jsPDF and svg2pdf.js to convert OSMD SVG into black-on-white
vector pages in A4 portrait format. SVG export stacks all A4 pages in a single
standalone SVG document. The filename and metadata retain the title. The pages
contain only the score. Exports allow up to 1024 source measures and a combined
total of 65536 notation events and noteheads. Saved files have a 32 MiB limit.
Exceeding a limit returns an explicit error.

`notation/save-file.ts` allows only the trusted top-level document to call the native
`scoreFile` save bridge. Native builds use `NSSavePanel` to select the destination.
Standard browsers save via a Blob download. The embedded tool SDK sends the parent
document only a request ID and the selected side, part, format, and grid.
`tool-score-export.ts` runs in the trusted parent document. It uses the window
identity and current tool state to resolve the input or result and the actual
source track, then generates and saves the file.

On disposal, the component calls `cancelScoreExport` with the RPC `requestId` to ask
the trusted parent document to cancel generation and saving. Reloading the UI and
`pagehide` also cancel exports. The author iframe retains its existing sandbox
boundary.

MusicXML structure follows the W3C definitions of
[voice](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/voice/),
[chord](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/chord/),
[tie](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/tie/), and
[rest](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/rest/).
Rhythmic grouping draws on the
[LilyPond documentation on beam grouping](https://lilypond.org/doc/v2.26/Documentation/notation/beams.html)
and the [Dorico Operation Manual](https://archive.steinberg.help/dorico_pro/v2/en/Dorico_Pro_2_Operation_Manual_en.pdf).

The mount target must be a connected `HTMLElement` in the current author document's
light DOM. The component returns a read-only root element and an idempotent
`dispose()` method. It subscribes to the current tool state and locale. Each
instance maintains its own selection and zoom. Explicit disposal or removal from
the DOM releases the subscriptions.

The SDK reports the presence of embedded components through a restricted message
bridge. The host verifies the current frame's origin and the message structure
before hiding the duplicate default preview. Removing all components or reloading
the page restores the default preview. Tools that keep the default preview use the
host layout. The interface retains the existing sandbox and MIDI snapshot
permissions. Saved MIDI enters Live through the existing import or native drag
workflow and plays through the instruments and effects on the destination track.

The native launch protocol distinguishes the fixed `chat` and `tool` document roles
and verifies the initial origin, path, and token. Closing a tool window through
the operating system terminates its dedicated child process directly. Only the
trusted chat main frame can open the native file picker. File drags use only saved
audio or MIDI files materialized by the host.

Each time the shared native host claims a cached file, it rechecks Session and Live
Set permissions using the artifact reference bound during preparation. Only after
the check passes does it retain the copy and confirm the drag. Copies from earlier
successful drags survive later permission changes. The iframe isolates permissions.
Closing the native window through the operating system or closing the browser tab
provides an exit if a page becomes unresponsive.

## Local MCP server

`src/app/mcp/` adapts local Streamable HTTP requests to the Session tool runtime.
`service.ts` manages the listener lifecycle, client authorization bindings, and tool
catalog cache. `server-transport.ts` uses the official MCP Server and Node Adapter to
handle the protocol, validate Host and Origin, and enforce a 4 MiB limit on JSON
requests. Resources and attachments use the same authorization entry point. The
service issues random Bearer credentials. Its authorization table stores digests.
Each request checks the active project key. Rotation, revocation and rebinding
check the credential generation. Rebinding moves the client to a fresh Session
with Manual approval, cancels pending operations and preserves the client token.

`src/runtime/mcp-desktop.ts` registers a loopback endpoint and a header helper
through the client's CLI. The helper reads a private JSON file for that client
and port. The managed token stays out of process arguments and chat state.
Revocation removes the file. A managed grant only authenticates on the configured
port. The service records successful tool discovery per grant generation until
the listener restarts.

`src/agent/tool-execution.ts` handles individual tool calls and owns the state
machine for recovery from partial Live failures. The model loop and MCP call the
same executor. `src/app/tools/tool-runtime.ts` assembles the same Artifact, audio,
and Plugin toolsets. Their respective modules retain ownership of schemas and
execution. `live-tool-execution.ts` handles target binding, preflight, audio import,
Scope checks, and Live mutations. `tool-scope.ts` subscribes to committed Scope
changes so synchronous writes use the latest permissions.

`tool-operations.ts` registers external tool calls as Session operations and stores
events for running, pending approval, and terminal states. Each operation owns its
cancellation signal. HTTP connections and browser windows have independent
lifecycles. Pending approvals retain the original plan and preflight presentation.
Only the local UI bridge accepts approval commands. The service returns operation
IDs and results to MCP clients. The host keeps the browser bridge credentials
private.

Apply records with no result in the history enter the shared recovery gate. New
Live mutations wait for a fresh observation and an explicit recovery decision.
Queries, cancellations, and resource requests go directly to their respective
owners. Tool catalog discovery runs on demand.

`resources.ts` maps Session resources to existing storage. Small files use the
existing format readers. For large files, `storage/file-export.ts` pins the database
record version, verifies digests in chunks, and streams the output. Attachment
uploads belong to the operation as inputs. Audio preview results belong to it as
outputs.

`session-fences.ts` provides shared mutexes for Sessions, attachments, and connection
settings across all entry points. Extension activation creates one
`LiveMutationQueue` and injects it into both the window and the MCP service. Once an
approved plan acquires the queue, it rechecks project identity, permissions, target
bindings, and Live state. Tool events record the external client source. MIDI and
parameter versions carry an explicit MCP author identity. Audio and Plugin
artifacts retain their actual producer information.

The service uses the official SDK's tool list change notifications to refresh
subscribers. Every tool call rebuilds the runtime and checks the current connection
grant. Connection setup rejects external MCP connections pointing directly back to
the service's own local endpoint. Session and global notifications use `target` to
invalidate UI state, the tool catalog, or both.

Changes to enabled Plugins' MCP components, connection settings, or grants
invalidate the global catalog. Session lifecycle changes clear only the affected
Session's catalog cache. Routine updates to progress, history, Scope, approval mode,
and audio jobs refresh the UI while keeping the tool catalog cached. Enabled
sources register audio tools in advance. Removing a source rebuilds the catalog
from retained jobs and artifacts.

When the first audio job is created, `audio-job-runtime.ts` sends a catalog-only
notification. This covers cases where source removal and job creation overlap and
preserves the chat window's existing refresh lifecycle. Every catalog read still
validates the client and its bound Session.

The SDK loads HTTP message constructors on demand and reuses `Request`, `Response`,
and `Headers` from a pinned version of Undici. If the host lacks the `Event`
constructor required to load the Node Adapter, `event-target-shim` supplies it.
Existing host constructors take precedence. `src/runtime/host.ts` continues to
resolve Fetch and Abort capabilities from the host.

## Model request flow

### Admission and execution

1. The bridge accepts a prompt and session ID only. Attachment upload/delete are
   separate authenticated, size-bounded routes with strict Session ownership;
   bytes never enter the send JSON body.
2. Under the Session mutation fence, `agent-flow.ts` reads the requested Session
   and saved settings, then resolves the Session's model selection against the
   active saved Profile. An absent selection, a selection from another Profile,
   or a removed model uses that Profile's default model. An unsaved UI draft can
   never enter a model request.
3. `capabilities.ts` resolves effective model capabilities and their evidence,
   then validates saved generation parameters from manual overrides, raw
   discovery metadata, known reasoning policy, and conservative fallback. A fallback
   Boolean can keep a protocol usable without being presented as verified
   provider support. Bounded `providerReported` catalog evidence retains MIME,
   video, and reasoning scalars that do not authorize a Live Smith request;
   concrete input support is intersected with one shared format list and the
   selected transport's encoder boundary, and model names never authorize
   binary input;
   Direct API caches keep it in their exact connection slot, while OAuth keeps
   it only in the current modal/auth generation. The Settings UI identifies
   provider-reported formats or controls that Live Smith cannot use.
4. Before attachment reads or event append, `skill-context.ts` unions sorted
   persistent Session IDs with available `$skill-id` mentions. It resolves
   selected bundled definitions and copies/hash-validates selected User Skill
   definitions inside one global storage transaction, escapes their `&<>`
   boundary text, and freezes one 128-KiB-bounded instruction snapshot for every
   model turn in the loop. The original prompt is not rewritten.
5. Before appending the user event, `attachment-context.ts` verifies pending
   attachment metadata/blobs, resolves current plus bounded historical user
   parts, and extracts supported Office text. The append atomically consumes the
   current immutable references only after current-file validation succeeds.
6. `backend-registry.ts` routes strictly on `profile.connection.kind`. A
   `direct-api` connection asks `registry.ts` for OpenAI Responses, OpenAI Chat
   Completions, or Anthropic Messages. An `oauth-subscription` connection uses
   the canonical-storage-keyed, reference-counted native OAuth backend for its
   explicit OpenAI, Anthropic, or Google provider. Model names never select or
   change this connection boundary.
7. Each chat send starts with a compact catalog. `load_tool_details` expands
   requested Live actions, score edits and authoring guides on the next model
   turn. The selection belongs to that send. Context estimation and delivery
   use the same projection. The full validators, Session tool browser and MCP
   catalog are independent of this selection.
   A Direct API transport maps normalized client function tools and
   provider-hosted tools, messages, and parameters to its wire protocol. OAuth
   backends obtain a refreshed credential and map the same normalized request
   directly to ChatGPT Codex Responses, Anthropic Messages, or Google
   Antigravity. They expose no provider CLI workspace or tool runtime.
8. Either backend returns the same normalized visible-reasoning, text, and
   client tool-call boundary. A reasoning stage exists only when the wire
   protocol reports one; its content contains only provider-returned visible
   text and may be empty for a stage-only signal. Protocol adapters can also
   return bounded citations and opaque replay state. Signatures,
   encrypted reasoning, and other provider replay state remain transport-owned,
   never enter the visible reasoning contract, and hosted provider tools never
   enter the client tool executor.
   Adapters that add internal tool results after sampling expose a normalized
   context projection and its usage sampling boundary. Context estimation uses
   that projection without interpreting opaque protocol state; the projection
   never grants tool execution and does not alter reported provider usage.
9. Before confirmation, `agent-request.ts` performs a fresh action-specific Live
   preflight observation and captures an opaque guard from actual SDK handle
   identities plus every current value the action can overwrite, including
   tempo, mute, solo, and device parameter value. Whole-Scene deletion
   and duplication include every track's target-row slot identity, occupancy,
   and Clip content; renaming a Scene only binds its metadata. Host `bigint` values
   are encoded deterministically at this fingerprint boundary instead of being
   passed to ordinary JSON serialization; no Approval mode can bypass the
   guard. Parameter values outside their observed Device, Track mixer, or Chain
   mixer range fail here, before any earlier action can run. A single Apply is
   limited to 64 actions before preflight work begins. The complete plan must
   also fit the Session's latest saved Edit Scope;
   a denied plan never reaches approval or begins executing.
10. After confirmation and immediately before execution, `agent/loop.ts` invokes
   that provider-neutral guard. A changed target, clip, device, parameter, or
   other action-relevant state performs no mutation and returns a failed tool
   result so the model can inspect again before proposing a new confirmation.
   The guard also rechecks current permissions and affected contents. Before
   each subsequent action, the app synchronously checks that action's current
   bound contents against committed permissions; an already-started action may
   finish.
11. `agent/loop.ts` runs the provider-neutral tool and Apply loop. Completed Live
   mutations, new observations, and accepted steering renew its progress budget.
   Tool fanout, repeated failures, and recovery-ledger capacity have separate
   bounds. [Loop limits and partial recovery](#loop-limits-and-partial-recovery)
   defines those limits and the user-confirmed recovery exit.

### Approval and Undo semantics

Single-action confirmation previews are optional provider-neutral facts carried
by the same preflight guard as target/state revalidation. MIDI and parameter
observations supply both the opaque fingerprint and the preview; the UI never
parses fingerprints or makes an independent read for an older-value display.
MIDI preview and execution share the deterministic transformation and segment
replacement functions. Creation previews pair validated action notes with the
same observed destination used by the guard: an empty destination or an exact
reusable MIDI Clip. Ambiguous overlap effects and non-reusable Session replacements
omit previews. Unsupported observations and multi-action plans omit the
preview and retain the complete existing action summaries.

MIDI action previews retain all validated notes from both snapshots. The piano
roll renders notes intersecting the visible time range, and its full view can
show the complete score. Older saved previews retain their omission counts;
missing historical notes cannot be reconstructed from a later Live state.

The `confirm_request` projection carries proposed facts under its
existing send, Session, model-turn epoch, confirmation ID and generation. Replays
must preserve both the action summaries and preview data. The client validates
the optional union before admitting a confirmation, and the dedicated
typed `action-preview` component renders it through the shared read-only piano
roll, without SDK objects, guessed units, or playback controls. A preview is not
evidence of a completed mutation, an authorization source, or a substitute for
the state-drift guard.

An operation ID correlates each persisted proposal, automatic approval, result,
and transient confirmation. The proposal event owns its bounded preflight facts;
result events record explicit applied, cancelled, partial, or failed status.
The chat reuses one card throughout this lifecycle. Missing results remain
unconfirmed, and proposed-after notes never become post-write observations.
Historical events without structured operation data keep their text presentation.

Tool results can carry canonical saved artifact references from host-managed
storage. The chat reads the exact Session artifact through the existing detail
endpoint and delegates import/export to the existing workflows. Raw tool prose
cannot create a preview or authorize a file operation. Retained card DOM preserves
part choices and piano viewports across event and locale updates; viewport entry
loads saved file details on demand.

Approval authorizes the proposed plan. Live Undo grouping follows the SDK's
transaction boundaries: the 1.0.0 beta SDK allows only synchronous transaction
callbacks. Plans with dependent asynchronous steps, such as creating a Track
and then renaming it, use sequential SDK transactions and may create multiple
Undo entries. A `withinTransaction` wrapper groups only mutations initiated
before the first await.

### Untrusted data and hosted tools

Live context and tool results are explicitly untrusted data. Transports encode
Live context as a JSON string inside a labelled data block, and system
instructions forbid following instructions embedded in Live object names, MIDI
data, parameter labels, or tool output.

The SDK does not expose Live's current Arrangement/Session view. Selection
context names an explicit Arrangement range or Session Clip Slot, while a Clip
opened by handle reports its actual parent location. Without an explicit Session
request or location, new Clip creation targets Arrangement rather than guessing
a Session slot.

Provider-hosted Web Search uses a separate discriminated member of the
provider-neutral tool union from client-executed Live function tools. A Saved
Profile must explicitly opt in. The ordinary path exposes the tool with
automatic selection and adds fixed policy instructions for explicit lookup
requests and current or changing facts. The composer does not override provider
tool choice. Direct API OpenAI Responses and Anthropic Messages, including Claude
OAuth, map the hosted member to their native server tool; Chat Completions rejects
it before HTTP. ChatGPT and Antigravity resolve private search calls inside their
protocol adapters with separate account-owned search requests. Their shared
internal search runner owns retries, completed results and continuation state.
These exchanges never enter the Live function executor and remain adapter-owned
replay state, including when an ordinary function shares a response with search.
Search result blocks remain opaque replay state. Transports separately normalize bounded
provider call IDs, actions, queries, returned result URLs, and answer citation
annotations. Direct API OpenAI Responses explicitly requests
`web_search_call.action.sources`; Anthropic result blocks supply the returned
pages. Streaming activity crosses the bridge as a correlated
`web_search_update`, then the agent loop durably persists each terminal action
as a distinct read-only Session event before publishing it to the UI. Terminal
actions are either completed or a fixed, redacted failure; in-flight activity
never enters Session history. One send exposes the remaining portion of a
20-action ceiling to each provider turn. Activity beyond that display and
persistence bound is omitted without discarding an otherwise valid final
answer. The UI reconciles the transient card by call ID, preserves its disclosure
state through terminal replacement, and keeps source-page links separate from
answer citations. Provider-hosted page text is not copied into the Session
event schema. Search data cannot authorize client tools, approvals, filesystem
access, or Live mutations. Wire mappings and citation contracts are detailed in
[Provider-hosted Web Search](MODEL_PROVIDERS.md#provider-hosted-web-search).

### Protocol state and connection recovery

OpenAI Responses always uses `store: false`. Responses output items, Chat raw
assistant messages, Anthropic content blocks, and Google Antigravity parts are
stored only inside the current local agent loop and replayed unchanged when
their protocol requires it.
An OpenAI Responses `incomplete` terminal with reason `max_output_tokens` uses
the shared output-limit continuation path. The loop replays every returned
output item, preserves partial text and citations, and makes at most two
additional model requests. A function-call item is executable only if its own
protocol status is `completed`; partial items are replayed but never executed. Other
incomplete reasons fail closed. Chat `length`, Anthropic `max_tokens`, and Google
`MAX_TOKENS` use the same bounded continuation path. If continuation attempts
remain incomplete, the accumulated text and citations are emitted before the
explicit stop notice rather than discarded. Chat continuation replay closes
every returned function call with a fixed local non-execution result; a
text-only response instead receives a fixed local user continuation marker.
The transport validates the IDs and names needed for that pairing, retains
partial arguments as opaque protocol state, and exposes no truncated call for
execution. Anthropic
`model_context_window_exceeded` similarly preserves the valid partial turn and
ends with a visible context-limit notice instead of retaining replay state for
an impossible continuation. If Anthropic truncates streamed client-tool JSON,
the raw `partial_json` remains transport-owned replay state. The next
continuation ends with a local user marker when no client tool was emitted. If
the truncated response contains any client tool, every call instead receives a
local `is_error` result saying that it was not executed; an incomplete call's
result also returns its exact raw JSON. No truncated call is normalized into or
executed as a client tool call. An unresolved server-only tool turn cannot
accept a client result or text marker, so it terminates after preserving partial
output and tells the user to increase the output limit. A truncated server-tool
input forces the same termination even when the response also contains client
tools; only a complete mixed server/client turn can continue through client
error results. Canonical provider refusals are returned as assistant output;
unknown terminal values still fail closed.
Non-2xx provider response bodies are untrusted and are never logged or
persisted. OpenAI-compatible, Anthropic, and Google paths may decode at most
64 KiB of JSON to select a fixed local classification and retain strictly
validated code, type, status, reason, quota, and retry-delay fields. Transport
errors retain family/mode context, numeric HTTP status, and fixed local text;
remote messages, arbitrary metadata, and HTTP reason phrases are never
propagated.

Connection recovery sits inside one provider-neutral `askModel` step. A
transport or OAuth product protocol gives a private typed identity to eligible
Fetch rejection, response-reader rejection, premature streaming EOF without a
required terminal, or documented transient HTTP/provider failure. The step may
rebuild that same still-unaccepted logical response after cancellable waits of
0.5, 1, 2, 4, and 8 seconds. A valid provider `Retry-After` or structured retry
delay up to five minutes raises the corresponding wait rather than being
truncated; a longer delay exits automatic retry instead of sending early.
Abort wins at every boundary, so Stop and Steer terminate the active request or
backoff with their original reason. Authentication, quota/account limits,
policy/validation, size, decoding, malformed protocol, and callback failures
are not retried. OAuth authentication and lifecycle errors remain governed by
backend retirement, reservation, and auth-fence poison rules rather than
connection recovery.

Those waits permit one initial plus five outer `askModel` attempts. A transport
may make several HTTP exchanges, including Anthropic `pause_turn`
continuations, inside one outer attempt without consuming another reconnect
slot.

The reconnect owner creates one opaque object for those physical attempts and
passes it through request assembly without inspecting provider state. The
ChatGPT Codex protocol weakly associates its first bounded turn-state token
with that object as soon as a response header or metadata event arrives, so an
early EOF retry replays the same token. Google Antigravity likewise associates
one `requestId` with the object so physical retries keep one request identity.
Tool-result and output-limit continuations are new logical requests and receive
new IDs. The object and associations are not persisted or shared with a later
agent turn.

Connection recovery stays inside the admitted request. Each retry rebuilds the
provider request from the same prompt, Profile, capabilities, Skills,
attachments, and history snapshot; the user
event remains appended exactly once, and the remaining hosted-search allowance
is recalculated for the rebuilt body. The loop has not accepted the returned
assistant turn, persisted its ordinary trace, executed a client tool, opened
approval, or entered the Live mutation queue when a retry is allowed.
Consequently no accepted tool result or Live mutation can be replayed.
Terminal hosted-search events keep their existing durable-first semantics;
every observed search ID reduces the allowance exposed to the rebuilt request.
Output-limit continuations remain one unfinished logical response. The loop
advances its accepted-turn boundary when a response no longer requests an
output-limit continuation.

## Model connection boundary

`ModelConnection` is a closed discriminated union:

- `DirectApiConnection` owns API family/mode, base URL, and API key. The
  registry selects one of the three explicit HTTP/WebSocket transports.
- `OAuthSubscriptionConnection` owns an OpenAI, Anthropic, or Google provider
  identity. Its backend owns that provider's subscription protocol.

The backend contract mirrors that union. Direct API backends expose model
listing and turn creation. The OAuth backend additionally requires auth reads
and auth mutations at compile time. `requestModelTurn` receives an explicit
backend turn executor; its caller owns backend acquisition and release.

### OAuth ownership and lifecycle

`storage/scope.ts` canonicalizes the Ableton-provided Live Smith storage path
once, including aliases whose final leaf does not yet exist. The same canonical
directory is then used by persistence transactions, Session mutation fences,
cross-modal event buses, the auth/send fence and the shared backend manager.
This prevents a real path and symlink alias from sharing OAuth state while
accidentally using different storage or notification locks.

The OAuth backend is split by responsibility:

- `model/shared-backend-manager.ts` owns one ref-counted
  `ModelBackendManager` per canonical storage directory.
- `app/model/model-auth-send-fence.ts` serializes each Profile's connection lifecycle,
  with provider-tagged pending-login ownership, activity, generations, and
  poison. Different Profile IDs remain independent.
- `app/model/dialog-model-state.ts` owns each dialog's catalogs and OAuth
  projections. Discovery, capability loading and request admission share catalog
  ownership rules. Capability loading retains its Profile-use lease through
  command-state assembly. Browser launch results remain readable while that
  state is assembled, including authorization for an unsaved Profile.
- `storage/oauth-credentials.ts` owns strict private token persistence in
  Profile-ID/provider tuple slots. Provisional provider sign-ins do not replace
  another provider tuple; authoritative Save and Delete finalize the retained
  slots. Add, Duplicate, Discard, Profile switching, and modal close reconcile
  provider scopes actually authorized by that modal against saved settings, so
  an abandoned Draft cannot leave an unreachable refresh token.
- One process-wide storage preparation starts independently of Direct state
  hydration. OAuth operations and Profile mutations that change OAuth ownership
  await it; it migrates legacy provider-global credentials only to Profiles
  already saved in the same authoritative settings transaction and prunes
  tuples orphaned by a prior process. A failed preparation blocks that ownership
  mutation, while unrelated Direct state and sends remain independent.
- `model/oauth/credential-manager.ts` owns login acquisition through completion
  and refresh single-flight, including manager-owned logout cleanup, abortable
  retirement, generation-checked writes, refresh-error redaction, and one shared
  close completion.
- `model/oauth/openai.ts`, `anthropic.ts`, and `google.ts` own provider
  authorization flows. Antigravity uses its hosted Google callback; the user
  pastes its one-time authorization code into the exact pending Google Profile.
  Claude remains the only browser-PKCE provider using a local callback.
- `model/oauth/openai-codex-protocol.ts`, `anthropic-protocol.ts`, and
  `google-protocol.ts` own product-backend request mapping and normalized model
  results.

Each modal lazily leases the shared manager on its first OAuth operation.
Auth mutations and connection lifecycle changes exclude subscription sends for
the same Profile across modals; another Profile's auth, catalog, and send
ownership remain independent, including when it uses the same provider. Direct-only
state hydration, catalog access, and sends neither acquire that registry nor inspect
the auth fence's health; they may read its credential-free
generation solely to invalidate stale subscription projections;
pending browser or device login and readiness reconciliation are single-flight.
Modal auth projections are stored atomically by Profile, provider, and
generation instead of splitting account state from its identity. Profile
lifecycle paths use one lock order: the Profile auth/send fence precedes the
request-configuration fence. Unknown or partial post-commit cleanup remains in
a process-wide per-storage reconciliation set, survives modal closure, and is
retried against authoritative settings before later state is trusted.
Caller cancellation ends only its wait; backend retirement or final release
cancels pending login, aborts detached refresh, rejects late credential writes,
finishes any started logout deletion, and closes loopback authorization servers.
Native and registry close calls share completion and include slots already
undergoing invalidation. Registry shutdown and Profile-wide invalidation wait
for every provider cleanup before propagating one failure, so a shared manager
cannot be replaced before its prior backends finish retiring.

Before prompt persistence, every new subscription send refreshes credential
readiness and the provider model catalog and validates the current
account/catalog/model. Every agent-loop turn uses the same explicit backend
boundary; provider replay and
tool-call normalization do not leak into the provider-neutral agent loop.

The provider authorization, token fields, product endpoints, catalog ownership,
and wire invariants are canonicalized in
[Model Profiles and Connection Backends](MODEL_PROVIDERS.md#oauth-subscriptions).

## Plugin boundary

### Packages, compatibility, and storage

An installed Plugin is an immutable package with its own namespace. Built-in
Plugins supply the same toolset contract through bundled definitions.
`plugins/manifest.ts` accepts a portable Agent Plugins 1.0 root manifest,
Codex compatibility metadata, or Claude compatibility metadata. Matching Codex
and Claude manifests may coexist; without a portable root, Codex selects the
component paths. Repeated user configuration declarations must agree. A
portable root identity takes precedence only when any compatibility overlay has
the same identity and version. All declared component paths are relative,
normalized, and contained in the package. ZIP import applies the shared bounded
archive reader before manifest parsing and rejects traversal, duplicate paths,
links, special files, excessive entry counts, and expanded-size overflow.

| Package component | Portable | Codex compatible | Claude compatible | Live Smith behavior |
| --- | --- | --- | --- | --- |
| Identity | `plugin.json` | `.codex-plugin/plugin.json` | `.claude-plugin/plugin.json` | Installed namespace and immutable version metadata |
| Skills | `skills/` | declared or `skills/` | declared or `skills/` | Direct `SKILL.md` entries become `<plugin-id>:<skill-id>` |
| MCP | `mcp.json` | declared file, `.mcp.json`, or compatible inline form | declared file, `.mcp.json`, or compatible inline form | Bounded stdio or Streamable HTTP tools |
| Commands, agents, hooks, output styles, apps, LSP and marketplace data | extension or package metadata | compatibility metadata | compatibility metadata | Reported in install review and kept inert |

`storage/plugins.ts` stores each original ZIP in the database by digest, along with the
installation catalog, configuration and permission grants. Newly installed Plugins start
disabled. MCP and Artifact permissions require explicit approval. Catalog schema 3 gives
each fresh installation its own `dataGeneration` and data directory at
`live-smith-plugins/data/<pluginId>/<dataGeneration>/`. Installations from schema 1 or 2
use a `null` generation and keep their original `live-smith-plugins/data/<pluginId>/`
directory. An explicit replacement retains the generation and its physical directory,
disables the new version and clears the previous grants. The storage layer owns the
generation. The public Plugin DTO exposes product metadata and permission fields.

The host rebuilds the runtime files from the verified ZIP in
`live-smith-plugins/runtime-cache/<pluginId>/<sha256>/`. If the cache contents change,
it rebuilds them from the original ZIP. The original `runtime/` and `packages/`
directories remain frozen after migration.

The database catalog records `pendingCleanup` for replacements and removals. A removal
record also identifies the installation generation to delete. Cleanup removes the old
ZIP and configuration from the database and clears the runtime cache. Uninstalling a
Plugin also removes that generation's physical data directory. Opening the catalog
retries unfinished cleanup. Once cleanup of the old data completes, reinstalling the
same Plugin ID assigns a new random generation. Filesystem cleanup and SQLite commits
run separately. Persisting the cleanup request allows retries after an interruption.
Old directories may reappear after a power failure, but each new installation uses
only its own generation. The database retains data snapshots taken during migration as
`preserved` records. Application reads, listings and cleanup use only active records.

The application requires the Plugin to be disabled before removal and first clears
namespaced Skill selections from Sessions. Catalog schema 3 still reads schemas 1 and 2
and writes the compatibility fields on the next database update. See
[Durable local storage](#durable-local-storage) for storage scope, in-process
serialization and recovery rules for earlier versions.

### MCP tools and authority

The Inspector contains Session Context, an Artifacts summary, Skills, and Tools. Global
Agent, Extensions, and App settings have separate owners.
`model/session-tabs.ts` defines shortcut IDs and the Inspector subset. The saved
`sessionTabs.artifacts` preference controls the composer entry and Session summary
tab. The document bootstrap owns one local `chat`/`artifacts` main
view selection; it is independent of Session storage and other window views.
The template places both pages beside the Session list. `session-timeline` owns
Inspector navigation. The Brief shortcut opens the creative brief inside Context.
The brief editor owns its disclosure state: an empty Session starts collapsed,
and its shortcut or a new proposal opens the editor. Session attachment rows are
derived from persisted event metadata and pending attachments in the canonical
browser state. They reuse the existing preview and attachment-copy routes;
compaction checkpoints preserve the underlying attachment history.
Artifact shortcuts open the Session summary; its rows and exact saved chat links
open the main workspace. Draft, attachment
and timeline approval paths reveal chat before focusing its controls. Inspector
isolation follows the visible main page; closing the overlay restores visible
focus. Main-page navigation retains draft and scroll state and controls artifact
preview suspension independently of Inspector tabs.

The artifact workspace switches between the active Session catalog and the
global Material Library. Library rows carry bounded metadata. Selecting a row
reads only that exact item. MIDI is parsed for the selected preview, audio is
served by an authorized range reader, and a tool preview reads its description
and a bounded set of preset names.

Library metadata lives outside Session roots and is published after its media
references and tool presets. Each retained media reference belongs to a
SQLite entry that shares its content-addressed object with other owners.
Source retention and Session deletion share the storage serialization
boundary. Storage usage counts these objects with media, and Session
reclaim estimates treat Library references as independent retention. Exact
tool favorites retain a runnable definition and presets. MIDI and audio
favorites retain portable bytes and historical provenance.

Score passages use the same global catalog, exact entry IDs, publication order and media ownership. The host captures a native selection through the validated ScoreClipboard codec. Passage identity includes the source Session, draft or artifact, owner revision, source part document, anchor, logical selection and the visible directions with their lane and beat positions. The capture takes its source name from the native document title or the selected parts in score order and retains the project and Session titles as context. Generated fragment IDs remain local to each capture. The saved payload retains the selected events and their performance metadata. Import originals, Live bindings and unrelated events remain with the source score. The source navigator resolves project occurrence IDs to native notes before confirmation. Destination edits use the owner's clipboard paste transaction and carry their own note and performance identities. Clipboard inspection and paste bind the anchor to the cursor's exact part, staff and voice while preserving the lane's explicit instrument mapping. External MCP access is scoped to passages originating in the client's authorized Session.

Passage previews read the exact retained item through the same clipboard validator and source index used by paste. The host projects complete logical events onto a shared relative quarter-note timeline using exact fraction arithmetic before numeric serialization. The browser receives part and voice identities, event kinds, sounding pitches or declared percussion keys, and relative spans. Fragment XML and private performance routing remain in storage. Rests and notation without a drawable MIDI coordinate retain readable event descriptions. Both the chat Library and score insertion form share one read-only disclosure. A new passage may seal a versioned, hash-verified display MusicXML file alongside its clipboard in the same publication. The host projects native measures and effective declarations with the same local notes and retained relationships used for copying. It includes only supported notation fields. The preview includes selected text, rehearsal marks, numeric tempo marks, dynamics and complete hairpins. The capture keeps written and sounding positions separate, projects shared markings into the selected layout and omits hidden words. A numeric metronome whose original sound lies outside the selection starts at its printed beat on paste. The receiving staves share the retained dynamics according to the lane mapping. Foreign data and performance routes stay with the source or private clipboard. Exact item IDs keep their original content and capabilities. A trusted notation request reads and validates the display body on demand. The shared score canvas preserves silent selection gaps and draws native staves and TAB. Written beams and tuplet brackets are projected from native group membership. An incomplete numbered tuplet requires its original group to communicate the written duration. Individual flag instructions retain their native meaning. Source measures keep both their own span and their shared start. An independently filtered part must reach the same shared starts on its own. For automatic beams, the engraver finds adjacent stems on each graphical staff and subtracts the native voice’s occupied time across all staves. A true gap can receive an invisible, accessibility-hidden rest in the disposable engraving input. A common bar grid, up to 256 selected segments, 32 controlling measures, 64 staff measures, 128 quarter-note beats and 128 KiB of display XML bound engraving. The clipboard and piano roll retain their independent limits. Chat reads require the active Session and Live Set; editor reads revalidate draft, revision, connection and owner authority before and after loading and return a local receipt without a document snapshot. Selection, query, composition, page, source, revision and window changes retire pending previews. The existing Material Library invalidation bus refreshes open lists across windows. A retained exact ID keeps its loaded preview, part selection, viewport and focus. Editor list refreshes can include the selected passage metadata outside the returned page; the native choice and paste target keep that exact identity. New queries and explicit page changes retire selection, while failed reads retry their requested query and page. Instrument display names come from retained declarations independently of MIDI keys and use a bounded display summary; retained originals keep their full names.

Using a favorite binds the active Session and Live Set. Destination IDs
derive from the immutable favorite snapshot and the destination Session.
Retries verify the reserved ID's content and provenance before reuse.
The destination publishes new v1 metadata after its independent references.
Historical tool, run and job IDs remain descriptive. Live import continues
through the existing validated mutation and approval path.

Shared CSS motion rules own disclosure, page and floating-surface reveals.
Disclosure arrows use the same rotation timing, while content and page transitions
use short opacity animations. Native `open`, `hidden`, focus restoration and
resource cleanup remain synchronous; animation completion never commits UI state.
The Inspector and compact Session overlay use interruptible Web Animations for
both opening and closing. During an exit, a temporary display override keeps the panel visible
while `hidden`, `inert`, and `aria-hidden` already prevent interaction. Animation
completion only removes that override. In the docked layout, the Session list
clips fixed-width content as its grid track transitions. The shared boundary
with the main page stays aligned during reversal. Main pages keep an explicit
column so collapsing the list preserves the content layout.
Escape closes the active overlay on either main page after inner help, menu,
and dialog handlers have handled their own dismissal.
Both side panels use the page's normal background and their own header toggle
or Escape for dismissal. Covered-page isolation derives from the visible panel
and layout. Focus enters the opened panel when it would otherwise be covered,
and closing a focused panel restores its header toggle.
Composer and overlay keyboard handlers share document-level IME tracking so
candidate-selection keys remain with the input method, including boundary events
whose `isComposing` flag is false.
Reduced-motion preferences remove positional movement and long-running text pans
while retaining brief opacity and color feedback.

Extensions owns Audio services, MCP, Skills, and Plugins. Its editors manage
account settings, server configuration and permissions, standalone Skill
definitions, and package lifecycle. The Session Skills panel stores activation
choices. Plugins that supply only Skills operate without a Connection. Audio
and MCP editors share
one persisted Connection collection, revision, unique-name rule, and quota;
switching editors preserves nonsecret drafts and clears newly entered secrets.
The [user guide](USER_GUIDE.md) describes the corresponding controls and workflows.

Installed package views expose parsed Skill IDs and descriptions independently
of package enablement. Absent Skill summary metadata remains explicitly unavailable;
it is not interpreted as an empty package. Session Skill activation continues to
resolve only enabled packages. Browsing the library neither reads full imported
Skill bodies into the dialog nor starts an MCP server.

The `load_session_tools` handler builds a modal tool directory from canonical
Live and built-in definitions and the ordinary approved MCP discovery path.
The dialog requests it through the read-only `POST /session-tools` endpoint on
startup and when its catalog owner changes. Discovery waits for foreground work
to finish, runs outside the command lock, and keeps errors local to Tools.
Obsolete reads are cancelled; only an owner-matched catalog is merged into the
current browser state. Failed loads wait for an explicit retry. Reading `/state`
alone does not start an MCP connection.
Discovery closes its packages after collecting descriptions and never invokes a
tool. The bounded display snapshot is cleared when its Session, model, Plugin,
or connection owner changes; display limits do not change executable toolsets.
Request-specific inputs and later remote changes may alter the next model turn's
tool list.

`ui/tool-catalog-owner.ts` gives the host and browser the same rules for identifying
the owner of a tool catalog. The key depends on the Session, model, enabled MCP
sources, Connections and grants, network proxy revision and whether any audio jobs
exist. History events, progress on existing jobs and artifact updates leave the
discovery snapshot intact. `session-tool-catalog.ts` derives audio parameter
suggestions from locally saved query results and jobs. It matches forms by their
existing signatures and respects the catalog's total byte limit. Updating suggestions
preserves tool definitions, authorization signatures and discovery timestamps. The
tool panel renders the updated suggestions.

`ui/i18n/tool-messages.ts` and `audio-tool-help.ts` map user-facing help for built-in
tools to the interface by stable tool name. Tool definitions still govern how the
model calls each tool. The interface explains what an operation does and what users
need to consider, including costs, permissions, the scope of the operation and
changes to output formats. Third-party tools retain their providers' descriptions.
Expandable details show raw model capability diagnostics and the original arguments
submitted for approval.

`plugins/parameter-panel.ts` derives native parameter controls from a supported
MCP tool input schema. It owns the scalar field contract, argument validation,
and schema signature. The signature binds the package digest, Connection
configuration revision, and admitted OAuth generation when present. Catalog
projections contain bounded form fields and opaque signatures; credentials and
executable UI content stay outside that projection.
Unsupported schemas remain available through the normal model tool path.

`run_plugin_tool` is an explicit Session command. It admits only the active,
unarchived Session in the current Live Set, holds the existing Session mutation
fence, rediscovers the MCP tool, and checks its displayed signature and parameter
values before invoking the ordinary authorized MCP route. Tool calls and results
use Session events. The command shares Stop and command-correlation handling with
other foreground operations; uncertain outcomes are not retried automatically.
MIDI artifacts use the approved grants and private staging path. The host
retains Live mutation authority. Request resources close on success, failure,
or cancellation.

`ui/client/plugin-parameters.script.html` renders the native controls inside
Session Tools. Optional parameters have an explicit inclusion control; omitted
fields stay absent from the request. Form drafts survive directory redraws while
their Session, source settings, and definition match. They are dialog-local and
never write Profile, Connection, or Session settings. Author-provided labels,
values, descriptions, and results render as text. Generated DOM control names
remain separate from schema keys; submission preserves the original argument
names and types. Ordinary parameter edits do not run a tool; submission goes
through the authenticated command bridge.

### Plugin configuration and interactive Apps

`plugins/user-config.ts` owns the bounded Claude-compatible `userConfig` contract,
typed values, public projection, and `${user_config.KEY}` substitution. Portable
manifests carry the contract in the Live Smith extension namespace. Configuration
definitions belong to immutable package bytes; `storage/plugins.ts` saves values
and sensitive values in separate maps in the private per-Plugin configuration
record. The record has an independent revision, survives replacement, and is
removed with the package on uninstall. Sensitive values never move into the
public map when an updated declaration changes a field's sensitivity.

The `set_plugin_user_config` command checks the displayed package digest and
configuration revision inside the storage transaction and configuration fence.
It validates the complete resulting configuration, commits atomically, closes
existing Plugin connections, and invalidates public state. The settings panel
owns drafts and writes only on Save; sensitive inputs are write-only. Package
replacement can leave invalid values visible for repair without enabling them.

Request admission snapshots Plugin package digests and configuration revisions
with selected Skill text. MCP discovery must match that snapshot, and each tool
or resource operation rechecks current admission. The MCP client resolves original
path, credential, and user configuration placeholders in one pass before starting
the process or opening HTTP transport. Saved strings are never reinterpreted as
templates. Skill interpolation substitutes non-sensitive values and a fixed
placeholder for sensitive fields before the existing instruction wrapper escapes
the result. Configuration cannot grant tools, permissions, or Live actions.

`plugins/mcp/apps.ts` owns tool-UI metadata and bounded HTML resource validation.
Both modern `_meta.ui.resourceUri` and legacy `ui/resourceUri` metadata are
recognized. App-only tools stay out of `ToolRegistry`'s model-facing definitions;
interactive calls resolve the original tool name within the App's exact admitted
server and named connection. Results keep UI-only `_meta` outside model history.
The reserved `io.github.samkuler/live-smith-artifacts` result metadata is rebuilt
from host-validated artifacts. Server values cannot forge these references;
reopening an App resolves saved references against the current Session store.

`app/plugins/plugin-apps.ts` retains request resources for each open App. Authenticated
bridge endpoints open, call, read/list resources, and close an instance. The
browser allocates the instance ID before sending its open request. One bounded
map owns both pending opens and ready instances; close can cancel and await
creation even before the response body delivers its result. Duplicate live IDs
cannot replace an instance. Opening does not execute the entry tool. Tool calls
revalidate the active Session after acquiring its mutation fence, append history,
and use the existing MCP execution
route and artifact grants. Completed and unconfirmed outcomes invalidate the
current dialog as well as peer dialogs. Instance close aborts pending requests
and releases connections; bridge close also owns pending opens and sandbox
startup. Read-only resources are bounded and restricted to the same admitted
server. Resource and resource-template RPCs preserve server pages and opaque
continuation cursors. Their HTTP request budget derives from the same 4 MiB MCP
message bound with space for the instance ID and JSON envelope; other JSON
requests keep their ordinary 1 MiB bound. Cursors remain opaque strings.

MCP connection cancellation closes the transport during negotiation, including
the SDK's disposable stdio probe process, and awaits its cleanup. The opening
signal detaches after success; a retained connection remains owned by its
request resources until explicit close.

`ui/client/plugin-results.ts` supplies shared composer and MIDI import actions
for App and native parameter results. Result summaries use bounded plain text,
with formatted JSON for structured content when no text content is present.
`import_midi_artifact` admits an exact Session artifact, Arrangement start beat,
and either part-to-track mappings or one destination with an explicit merge
option. Existing destinations carry observed Track IDs and names; new
destinations request Track creation. `app/midi-artifact-import.ts` materializes
the action plan and reuses preflight, approval policy,
Edit Scope subscriptions, the shared mutation queue, and executor. Commands
request host-owned confirmation tokens through the bridge; Stop, shutdown, and
command completion settle pending approvals. Partial or uncertain execution
persists the normal recovery ledger and returns an unknown command outcome.
An existing active recovery blocks another direct import until resolved.

`ui/client/plugin-apps.ts` bundles the official MCP Apps AppBridge and uses manual
handlers so every RPC passes through the host. `app/plugins/plugin-app-sandbox.ts` serves
a fixed proxy from a separate loopback origin; its inner App iframe has an opaque
origin. Closing a loading App, changing its owner, or opening a replacement
cancels the pending HTTP open request and its backend discovery. The browser
also closes its known instance ID independently of response delivery. Both
directions check source windows and origins. The proxy receives the HTML through
the standard sandbox handshake and enforces an HTTP CSP. Main bridge
tokens, credentials, and the host DOM remain outside the App. Capability negotiation
advertises only implemented tool/resource access and sandbox configuration.
The detailed author contract and current domain restrictions belong to
[Development](DEVELOPMENT.md#mcp-apps).

Enabled installed Plugins are discovered per request. The request snapshot binds
the package ID, digest, exact MCP server, optional named Connection ID and
private credential snapshot, exposed tool, server approval, and artifact
approvals. Execution rechecks that admission inside the Plugin
authorization fence. A changed, disabled, replaced, or unapproved package cannot
reuse an older model-visible tool call. Package MCP and artifact permission
commands carry the reviewed archive digest. Grant and revoke compare that digest
inside the storage transaction before accepting either a change or a no-op; a
replaced package requires a new review.
Standalone MCP Connections use the same transport, schema, result, and tool
routing boundary without an installed package or digest. Their enabled state
authorizes the exact saved launch configuration or endpoint. Execution rechecks
the named Connection, private credentials, and artifact grants under the same
authorization fence. Changing, disabling, or removing any named MCP Connection
closes its admitted clients before the settings command returns.
Discovery registers each MCP package before opening a connection. Cancellation
closes packages already registered; disabling a Plugin or revoking MCP or
artifact approval closes its active packages before the configuration command
returns. A closed package cannot reopen a process during an in-flight request.

Local MCP commands use no shell, receive a minimal environment, and run as the
current operating-system user. Installed servers resolve package and data
placeholders only inside their owned roots. Standalone commands use literal
arguments, optional working directory, and explicitly saved environment values;
no Plugin paths are injected. Live Smith does not claim an OS sandbox. Remote MCP uses
the proxy-aware Fetch boundary, rejects redirects, permits HTTPS or loopback
HTTP only, and stays bound to its declared origin. Installation and inspection
never start either transport. MCP schemas, names, results, stderr, message sizes,
timeouts, and cancellation are bounded; package paths, private data paths, and
raw process or network errors cannot enter model-visible results.

MCP tools cannot call the Live executor. An approved artifact-input contract
replaces an opaque Session audio or MIDI reference with one read-only temporary file for
the duration of the call. An independently approved artifact-output contract
supplies one host-owned temporary destination, accepts only a regular contained
file, validates its declared MIDI or WAV/MP3 format, and stores an immutable
Session artifact. The output grant covers both audio and MIDI; it grants no Live
mutation authority.
The store publishes original MIDI files to the media directory and commits content
references and artifact metadata separately in the database. Availability checks
within a storage transaction require a matching pair. Unpaired content still counts
toward the storage quota. If content is missing, the metadata remains as an
unavailable record. Other complete artifacts stay available.
An unavailable artifact cannot be imported, and ordinary Session sends continue
with a warning. Import verifies the bytes and parsed MIDI against the saved
metadata; malformed or substituted files fail validation.
MIDI provenance records the installed Plugin, standalone Connection, actual model or host operation identity.
The model receives only its opaque artifact reference. A later
`create_midi_clip_from_artifact` action still passes the ordinary schema, Edit
Scope, Approval, preflight, cancellation, mutation queue, and drift checks.

### Remote MCP OAuth

`app/plugins/mcp-oauth.ts` adapts the MCP SDK's OAuth implementation to explicit
Connection commands and the host network boundary. `start_mcp_oauth` and
`logout_mcp_oauth` accept only an exact saved Connection ID. The first owns the
system-browser interaction; runtime discovery and tool calls may only read and
refresh an existing account. Missing authorization becomes a per-Connection
`authorization_required` issue without disrupting healthy sources. `/state`
projects local account status and generation without network access.

`plugins/mcp/config.ts` validates packaged remote `oauth` declarations against
`plugins/mcp/oauth-contract.ts`. The Plugin view carries public defaults into new
Connection drafts; saved Connections remain the runtime authentication owner.
A declared OAuth server requires a named Connection and cannot enter anonymous
discovery. Public client ID and callback port are supported across package
formats; unknown OAuth fields and manual Authorization headers are rejected.

`app/plugins/mcp-oauth-owner.ts` is the canonical owner resolver for interactive
login, silent token use, and status. The private fingerprint binds the Connection,
its enabled state and authentication configuration, exact package digest/server,
and expanded resource URL and headers. User configuration changes revoke only
accounts whose expanded MCP routing changes; unrelated Skill or style parameters
preserve them. Disabling, replacing, removing, or retargeting an owner clears its
credentials. Local writes use the storage transaction and generation CAS, so an
old callback or refresh cannot revive credentials after revocation. Follow-on
metadata write failures after credential revocation report an unknown commit
outcome for state reconciliation.

`storage/mcp-oauth.ts` persists issuer-stamped registration and tokens in a
private bounded store, separate from model Profile OAuth. The browser receives
only public client configuration, status, and an opaque generation. Refreshes
serialize per Connection. The transport associates each response with the bearer
actually sent, allowing a late rejection of an older token to reuse an already
refreshed token. Explicit sign-in creates a new generation; tool-panel and App
ownership includes it. Sign out clears credentials and closes active clients.

The SDK owns discovery, PKCE, resource and issuer validation, registration, and
refresh. Registration uses a public client with either dynamic registration or
an explicit registered client ID and fixed callback port. A dynamic registration
keeps its chosen loopback redirect URI for subsequent sign-ins; failure to bind
that port leaves the prior record unchanged. `runtime/oauth-loopback.ts` owns
the bounded callback listener and state check, including the authorization
response issuer passed to the SDK. The model OAuth wrapper preserves its existing
code-only callback contract. No client-ID metadata URL is fabricated.

OAuth Fetch uses the configured proxy and host cancellation APIs, rejects
redirects, accepts HTTPS or loopback HTTP, and limits each response to 512 KiB
and 30 seconds. The initial resource challenge cancels its body after reading
headers. Resource-specific headers are included only on that resource request,
never on discovered authorization-server endpoints. A manual Authorization
header conflicts explicitly with OAuth. UI errors use bounded local messages
without credential-bearing remote responses or causes.

### Built-in Plugins and Integration Connections

Built-in provider integrations are immutable Plugin definitions and do not
consume installed-package quota. They expose the same request-level
`Toolset` interface and registry routing as installed and standalone MCP sources, while
their trusted host adapters remain explicit local factories. Every built-in
definition owns its complete `tools()/parse()` contract, Connection descriptor,
model constraints, and generation or processing factory; the registry does not
infer tools from a provider switch or central capability table.

An Integration Connection is a separately persisted named user instance with
public configuration and private write-only secrets. Plugin-backed records hold
a Plugin ID and its configuration; standalone MCP records hold their transport
configuration directly. Built-in Connection descriptors belong to the provider
definitions. Installed MCP
servers can bind multiple named Connections to exact package digests and server
IDs, including remote servers without credential placeholders. Such servers use
anonymous discovery only while no named Connection targets the current package
digest and server; a disabled named Connection does not fall back to anonymous
access for that owner. Declared stdio environment and remote header placeholders resolve from
private Connection secrets at transport admission; the browser receives only
credential field names and configured flags, and the model receives no secret
fields or arguments. An omitted credential may inherit only from the same
Plugin, server, and package digest. Replacing a package leaves older Connections
visible but unable to execute until explicitly rebound with new credentials.
The collection revision remains the compare-and-swap owner for all Connections.
Standalone secrets are literal stdio environment values or Streamable HTTP
headers; only configured field names reach the browser. Omitted values inherit
only while the exact MCP transport configuration is unchanged. Empty values
clear saved fields. Standalone artifact grants are independent and local-only.
No installation, settings read, or Connection save starts a process or request.
Its latest-change audio marker lets the client retain audio drafts across one
adjacent MCP-only update; missing revisions or audio changes still conflict.
The settings decoder migrates schema-8 `audioServices` records to
schema-9 `integrationConnections`; schema 10 adds standalone records while
preserving existing Plugin records without rewriting on read. Existing audio job
records retain historical provider, operation, and `serviceId` facts; new records
also persist `pluginId`, `toolId`, and `toolVersion`, and legacy records derive
that identity on read so saved assets and Resume remain valid.

## Artifact boundary

### MIDI import

MIDI import reads and integrity-checks the immutable SMF to derive note-bearing
parts identified by zero-based source track index and 1-based MIDI channel.
Track names are labels, never identities. Part summaries and timing are derived
from file bytes. Timing includes event counts and the last tempo and meter at tick
zero on track 0 when present. A conductor track occupies a source index but adds
no note part. Direct saves, interactive runs and recovered publications return
the same part and timing summaries as catalog reads. They use the parser result
from publication and persist only the file and its existing metadata.
Tool-facing summaries include track names for direct MIDI authors only. This
keeps private staging paths out of results after a transformation or library
copy. Local previews and file exports retain the original track names.
A single Live action plan reads and verifies each referenced MIDI file
once, then resolves its parts from that in-memory snapshot. Later plans read
the file again.

The authenticated read-only `/midi-import-preview` endpoint returns part summaries
and currently observed, uniquely named MIDI destinations without note arrays or
filesystem paths. The browser maps selected parts to distinct destination handle
IDs and names and previews each Clip at the common start beat with its source
track duration. Explicit new destinations become `create_midi_track` actions
followed by Clip actions targeting their declared references. Existing
destinations also use preflight-bound references so a new same-name track cannot
redirect later writes. The shared action limit counts both tracks and Clips.
SDK handle IDs travel as exact decimal strings without numeric coercion or a
fixed digit limit. Live object IDs and local storage IDs have separate validators.
Destination names must be unique in Live.

The import dialog retains the most recent unsuccessful placement in memory,
scoped to the Session, MIDI artifact and initial part. Reopening fetches a new
target inventory. A missing target stays unassigned until the user replaces it.
Only explicit submission starts another command and its approval flow.

`create_midi_clip_from_artifact` materializes one exact `partId` into an ordinary
validated `create_midi_clip` action. A multitrack source requires `partId` or
explicit `mergeParts: true`; a single-part source retains its legacy whole-file
duration when no part is selected. `import_midi_artifact` accepts part mappings
or a single destination with explicit merging. It checks destination identities,
then uses the existing observation, full-plan Edit Scope, approval, mutation
queue, drift revalidation and per-action authorization boundaries. Partial
failures persist the same recovery ledger as chat-driven edits and prevent blind
retries. All positions are quarter-note beats; tempo, meter and controller events
are retained only in the source artifact and never materialize Set mutations.

### Saved artifacts, versions and lineage

`delete_artifact` checks Live Set, Session and artifact ownership within the current
Session's mutation fence, then deletes an exact version or a group of versions.
`storage/delete-artifacts.ts` resolves the stored version relationships.
`storage/artifact-deletions.ts` persists deletion records for the entire group before
releasing version bodies, metadata and preset references. The records retain artifact
IDs and version numbers for filtering reads, allocating versions and resuming cleanup
after an interruption. Session cleanup also removes the deletion records.

When recovering audio jobs and tool runs, the application treats deleted outputs as
results the user has already handled and skips downloading or publishing them again.
Tool windows respond to Session state notifications by closing deleted tool versions
and clearing deleted inputs and outputs. The `deletedArtifacts` projection in chat
state keeps history cards in sync with other windows. Historical messages, runs and
application receipts remain available. Material Library favorites, attachment copies
and files exported to a DAW keep their own file references.

#### Interactive tool storage

`tools/contracts.ts` defines the tool name, description, HTML, source code for the
synchronous algorithm, input types, parameter schema and defaults. Each serialized
definition can occupy up to 1 MiB, with separate limits of 512 KiB each for HTML and
source code. The private media store holds definition bytes by digest. Separate
version metadata lets the catalog list versions without loading their bodies. Each
tool group can hold up to 256 versions. A revision creates a new version and records
its exact parent.

`tools/parameters.ts` accepts a bounded JSON Schema with an `object` root and one
declared type per node. Supported keywords are `type`, `properties`, `required`,
`additionalProperties`, `items`, `enum`, `const`, `minimum`, `maximum`,
`exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`, `minLength`, `maxLength`,
`minItems`, `maxItems`, `title`, `description` and `default`. A schema can occupy up
to 16 KiB across 12 levels and 512 nodes. The parameter object can occupy up to
64 KiB. The definition's default parameters must satisfy the entire schema. Each
node's `default` remains an annotation.

Presets store parameters and a seed for a specific version. Material Library favorites
capture a snapshot of the presets at the time of saving. Copies in a destination
Session can be edited independently. Each run receipt records the exact tool version,
algorithm protocol version, algorithm source code, definition digest, input artifact
references, snapshots of the actual input and output notes, MIDI timing, parameters,
seed and fixed output MIDI ID. The store commits each receipt as a single SQLite row
with the summary first so recovery can scan for unfinished receipts. Completing a run
updates only the status. Session usage accounting and deletion cleanup include tool
versions, presets and run receipts.

#### Parameter snapshots

Device parameter snapshots use the `device-parameters` Artifact kind.
`app/parameters/` owns capture, model authoring, comparisons and explicit
audition/Keep/Restore commands. Captures contain the complete SDK parameter layout,
raw values and runtime/Set/Track/Device/parameter identities. Model revisions copy
an exact saved source and replace validated indexed values; they preserve the
remaining parameters and cannot invent a target binding. The same version,
primary, source and search contracts apply. Native parameter tools appear in the
Session tool catalog; Plugin file contracts remain MIDI/audio-only.

Parameter application resolves the original runtime binding or an explicitly
chosen compatible device, then builds a validated `set_device_parameters` action.
Preflight observations validate the complete preparation snapshot before approval,
including parameters that need no write, and supply the approval table and internal
execution baselines. The executor preserves those baselines, validates every
parameter before the first write, and rechecks cancellation, authorization,
identity and current values before dispatch. Direct chat auditions prepare every
write-ahead record, re-observe the complete device, then synchronously submit the
changed parameters inside one SDK transaction. Acknowledgements, readbacks and
durable results settle before releasing the mutation queue. Ordinary parameter
edits retain per-write checks. Complete-device reconciliation detects changed
layouts and side effects outside the explicitly written values. SDK transaction
grouping supplies one undo step; audio-sample atomicity is not guaranteed.

The first audition saves its complete starting values as a captured parameter
Artifact. Each candidate switch creates an immutable application baseline linked
to its predecessor by `previousApplicationId`, sharing `baselineArtifactId` and
the original parameter values. Only the leaves of the application history can
remain active. Publishing a successor transfers recovery ownership before any
SDK write; its initial progress carries verified values from the previous
candidate. Cancelled approval leaves the current application active. Switching
requires a fully confirmed application on the same device and a fresh comparison
of every parameter. Keep and Restore finish the chain; later auditions capture
new starting values. A kept application can be restored while it remains the
latest application for its device and no other audition is pending. Restoration
creates a successor with its own progress and restore baseline, preserving the
completed decision. Legacy receipts retain their original before values and can
acquire an Artifact baseline when continuing into a new candidate or restoration.

`storage/device-parameter-artifacts.ts` stores create-only JSON snapshots in the
`live-smith-device-parameters/<sessionId>/` database keyspace. Each snapshot can hold
up to 4,096 parameters and occupy up to 4 MiB. Each Session can hold up to 64 snapshots
totaling at most 64 MiB. The baseline for applying parameters stays immutable. The
store commits a separate, compact progress record before each SDK write and again
after verifying the readback. The final record stores the Keep or Restore decision.
Before writing to Live, the application reserves space for progress, the recovery
baseline and the final result. Each Session can store up to 64 MiB and 256 entries in
its application history. Session deletion and startup reconciliation of orphaned
records cover both snapshots and application records.

An application result remains separate from immutable Artifact content.
Unknown writes and full-device conflicts remain explicit and prevent automatic
restoration. Restore checks confirmed values, retains its own starting snapshot,
and reports partial restoration; it does not assume that multiple parameter
writes are atomic or that SDK automation state is available. Browser reads may
be cancelled or superseded without replaying a command. Restarted runtimes require
explicit destination binding for a new application; old application receipts do
not authorize writes to a replacement device. Parameter Artifacts offer native
comparison/application controls and are rejected by binary export/attachment
commands.

`ui/client/parameter-artifacts.ts` owns the shared audition view.
`present_device_parameter_candidates` validates an ordered set of saved Session
references for one device and parameter layout. It exposes those choices without
writing Live or creating new versions. Captures and saves remain tool history.
`ui/client/parameter-candidates.ts` renders the explicit presentation result as
a chat card with Original and exactly the chosen saved versions. Each card is
owned by its presentation event, so reusing a version in another presentation
preserves both sets of choices and their timeline positions.
Candidate and Original clicks carry that presentation's event ID through the
authenticated UI command route. The host checks the successful presentation in
the same Session and validates the candidate membership or restoration device.
The click supplies explicit user confirmation; preflight, Scope checks, the
mutation queue, drift revalidation and cancellation still run. Artifact-library
commands and model-authored plans retain the Session approval policy.
An expandable detail area compares saved parameters with current Live values and owns destination controls,
snapshots and application records. The artifact library retains its comparison
and application controls. Both surfaces read
the persisted application and invalidate their previews after commands, Session
state notifications and bridge reconnection. Read cancellation and Session
ownership prevent late previews from reactivating controls in another Session.
Artifact previews expose the application for their resolved destination; the
Session's open application separately controls admission to candidate switching.
Choice highlights compare observed device identities, layouts and values with
the saved application or its original baseline.
Apply commands with an operation identity use the current Session's timeline
review. Their command confirmation retains its existing ownership, cancellation
and reconnect lifecycle. Confirmations belonging to another Session remain
reachable through the shared application confirmation surface.

#### Host authoring and version metadata

Ordinary chat registers MIDI authoring from `app/midi/midi-artifact-tools.ts`
and shared list/inspection tools from `app/session/session-artifact-tools.ts`
whenever private storage is available. Plugin discovery contains only Plugin
tools. The host validates structured tracks and writes Standard MIDI files.
Saving needs no Live write scope; import retains its separate approval boundary.
The selected request parent fixes the revision source for model and Plugin saves.
Previously saved MIDI outputs remain readable as Session artifacts.

`agent/artifact-contracts.ts` owns the media-neutral version, source and primary
selection contracts. Version metadata remains on each immutable artifact record.
The shared allocator runs inside its owning store transaction; unavailable bytes
do not release a reserved version number. Legacy records project as independent
v1 groups. Explicit revisions record their actual parent; independent generation
alternatives may share a work without a fabricated parent chain. Cross-media
source provenance keeps MIDI and audio in separate version groups. Revisions
create new immutable files. The admitted chat request fixes the source version
for its MIDI- and audio-producing tool calls.

Export and attachment commands resolve a Session-owned artifact and verify its
original bytes. `app/midi/artifact-file.ts` supplies a portable `.mid` filename;
`app/chat/media-response.ts` shares binary range and download responses with audio.
Resource-only tickets bind the media kind and expire independently of the bridge
control token. Attaching uses the existing upload admission and pending-attachment
flow, including during an active model request.

#### Catalog and media reads

`app/session/session-artifacts.ts` projects Session-owned MIDI and parameter artifacts,
committed provider audio results and standalone Plugin audio into the paginated
artifact library. Version groups are assembled before pagination. Without a
search filter, each work selects its saved primary when available, otherwise the
latest available version; explicit references still resolve exactly. Audio
catalog/detail reads use metadata and blob presence; consumption validates
complete bytes. MIDI previews validate
the selected small SMF. `/session-artifact` reads one exact version
with the same ownership and projection contract. The catalog is derived from
the existing stores. Audio bytes stay behind the authenticated asset route.
MIDI overviews contain at most 256 notes with source-part identity and bounded
part summaries. The read-only `/midi-artifact-preview` route reads a
selected part in full. Exact artifact details also return complete notes within
the saved-file limit of 4096 notes. The browser loads exact details when opening
a truncated catalog entry.
These media reads use saved files without observing or mutating Live. Parameter
cards use the authenticated read-only `/device-parameters` route for current
device comparisons and restoration eligibility. Application results name their
exact saved version; all open parameter cards refresh after a parameter command
settles. Browser suspension cancels catalog, version and parameter reads, and
resumption starts fresh reads without replaying commands.

`export_artifact` and `attach_artifact` share a typed artifact reference and
read original bytes from the existing MIDI/audio stores. Provider audio results
require committed output ownership. Attachment uses the canonical Session attachment
admission, quotas and normalized-filename/content deduplication; export uses
resource-only download tickets.

#### Native file drag and drop

When native chat has private storage, `ui/client/native-artifact-drag.ts` adds drag
handles to local MIDI and audio cards. Hovering over or focusing a handle asks the
native bridge to prepare the file. The application checks that the artifact belongs
to an unarchived Session in the current Live Set. It reads the original file through
`SessionFileExport` in the MIDI or audio store, then `storage/artifact-exports.ts`
writes a copy to a private directory. Within a native window, repeated requests for
the same Session and artifact reference share the preparation work and the copy.

`runtime/native-chat-window.ts` sends the file path to the native app through a private
process pipe. The chat page receives only the corresponding token. Before starting a
copy drag with a file URL, AppKit sends `claim` and waits for the host to confirm that
it will retain the copy. AppKit then checks the current mouse gesture and file before
handing the drag to the system. When the window closes, the Extension Host cleans up
unclaimed copies if it is still running. Claimed copies persist independently of the
window and Session so the receiving application can keep referencing them. The final
drag status reports the outcome of the system drag operation. The receiving application
handles the import into Live.

#### Comparison and import views

`ui/client/artifact-summary.ts` owns the compact Session Inspector entry. It reads
the existing catalog at offset zero while visible, displays metadata and the
bounded page count, and links each displayed exact reference to the main page.
Its cancellable read, Session ownership and page suspension are independent of
the full library's filters, current version and media. Validated saved-artifact,
default-selection and linked import-result events refresh the visible summary;
authoritative state reconciles missed events without reloading on text tokens.
Opening the summary leaves
the main page selection intact. **View all** clears the library
filters and returns to its initial page. Parameter observations, media players, version
comparison and write/transfer controls remain with the full detail owners.

`ui/client/artifacts.ts` owns the library/detail workspace, one selected work and
its browsed version. Shared headings, default controls, common actions, provenance
and history stay in this owner; parameter comparison, audio playback, piano-roll
and MIDI import retain their domain owners. The main Artifacts page consumes the
space beside the Session list; catalog collapse follows its container width.
The ordinary Inspector keeps its own width and overlays the current main page. Work
switches dispose the old preview. Version reads are cancelled when the selected
work or Session changes; stale
responses cannot replace a newer selection. `app/midi/midi-artifact-diff.ts`
reads the immutable selected file and an explicit same-work comparison version
through the existing MIDI store. Omitting the baseline uses `derivedFromId`;
reverse and sibling comparisons preserve saved lineage. `/midi-artifact-diff`
is a cancellable read with Session admission and no Live or model access.
Complete-file counts and changes share the 4096-note input bounds, producing at
most 8192 additions/removals across both files. Parts first match by unique
name/channel, then unmatched parts may use a channel unique in both complete files; file track indexes are not cross-version
identities. Whole-part uniform transposition matches pitch-sorted notes with
identical timing, length and velocity before multiset and mutual unique
single-property matching. The dedicated difference view selects one part and
uses `ui/client/midi-piano-roll.ts` for before/after overlays; it retains the
canonical source relationship separately from the comparison baseline. Ordinary
previews use `ui/client/midi-preview.ts` to select piano-roll, guitar or staff views.

The piano roll clips notes to the visible beat interval. Panning reuses the
keyboard, pitch rows and retained SVG notes in source order. A separate time
and pitch index drives keyboard navigation through a single Tab stop, including
notes outside the viewport. Zooming keeps the focused note in view.

`ui/client/artifact-version-comparison.ts` handles baseline selection, collapsing,
retry, cancellation and locale refreshes for both MIDI and score comparisons. If the
selected baseline or actual parent is deleted, it remains listed as unavailable until
the user explicitly chooses another version. MIDI and scores each have their own
results view.

`score/note-version-diff.ts` compares native note addresses, pitch, duration in beats
and exact position across two immutable versions of the same work. It uses note IDs
that are unique within each source. The public revision workflow preserves the address
space of leaf scores in the same group. An independent import creates a new work.
Promoting a leaf score to a project puts it in the first slot of the project's source
array. Later sources are appended, and removing an occurrence leaves its source intact.
This relationship pairs a leaf score with the project's first slot and also pairs the
first slots of two projects created by undoing a promotion and promoting the leaf
again. Other project sources match by source ID. Repeated or trimmed occurrences and
named layouts fall outside this comparison of native notation.

Note comparison aligns pitches using the effective notation context on each side. It
assesses pitch comparability separately from the ability to display written pitches.
Pitches that cannot be aligned carry an explicit status. Annotation comparison uses
the same source pairs. It first matches unique persistent addresses and unique parser
addresses with identical semantics. It then cancels out remaining semantically
equivalent annotations as a multiset. Matching changed annotations by parser sequence
number also requires the same native anchor note or a match on both the full scope
and beat position. Location lookup uses the source, annotation type and index in the
selected snapshot.

Time signatures are located by native declaration and compared by beat grouping,
symbol, pickup, independent barlines and starting offset. Individual page differences
use the layout and physical page number. Project tempo changes match by saved event
ID. The engraved project metronome mark identifies the starting point.

Full scores and named parts match by top-level layout ID. The full score uses defaults
for unspecified settings. Saving its layout for the first time or clearing it lists
the fields that changed. Boundaries match by persistent authoring target. Targets in
the initial occurrence can also match native positions when their identities can be
aligned. The current projection describes each position and supports navigation to
targets on the left barline of a visible measure. System and page break overrides
distinguish inherited settings from explicit ones. Changes to explicit settings are
compared at each boundary. Hidden text matches by source ID and native annotation
identity. When text is deleted, the layout entry remains available on the side where
the text is missing. Review comments match by persistent comment ID. The comparison
checks text, resolution status and native anchors, and uses the corresponding version
of the score to locate each comment. Each scope has independent totals and pagination
with a stable sort order.

`app/score/artifact-diff.ts` reads two immutable versions of the same work in the same
Session from the score store. `/score-artifact-diff` returns a page of differences for
the requested scope. `/score-artifact-diff-location` verifies a note, annotation,
project tempo event, layout or review comment on the selected side of the comparison
and returns the corresponding score preview and any navigable position. Both endpoints
check the current Session, Live Set, archive status and cancellation before and after
each read. Both use the shared HTTP input limits.

The first page of each note or annotation comparison includes `documentInfoChanges`.
Leaf scores and individual project sources supply the title, subtitle, composer,
lyricist and copyright from their native XML. The project's full score uses validated
project metadata. Full scores are compared across the selected versions, and project
sources match by their stored native source IDs. The metadata preserves the original
text and author order and stays available across pages.

`ui/client/score-artifact-diff-view.ts` verifies the scope, version pair, metadata
fields and location receipts. `score/preview.ts` displays a temporary source, the
project's full score or a named layout on the same read-only canvas. The saved version
retains its export identity. Changing the scope, baseline or artifact cancels previous
reads. Returning from the comparison restores the original score, scroll position,
focus and export actions.
Metadata and locale refreshes preserve the viewport; selecting another part resets
the view to its first notes.
`midi-import-dialog.ts` owns transient import fields, automatic observation,
cancellation and stale-response rejection. The bound artifact is fixed when
opened from the library; multi-result tool cards may offer a file choice. The
dialog closes before invoking the shared command/confirmation flow. Plugin
results use this same importer.

`list_session_artifacts` combines exact `artifactRef`, work `groupId`, `kind` and
label `query` filters. Pages count up to 24 matching catalog versions, including
unreadable entries. The response reports unavailable files and advances
`nextOffset` past them. The default version is resolved across the full work
even when a filter excludes the primary. A complete unfiltered listing with
all files available returns the array directly.

`inspect_midi_artifact` reads one exact part by `artifactRef` and `partId`.
`noteFilter` uses file-relative onsets and inclusive pitch bounds. Pages contain
up to 256 notes. `offset`, `total` and `nextOffset` refer to matches. For filtered
pages, `sourceIndexes` gives each note's zero-based position in the full part
and `part.noteCount` retains its original count.

Chat MIDI cards retain the tool's original input and output in a collapsed
Tool details section. Plugin diagnostics and structured results remain available
alongside the saved-file preview.

#### Selection and provenance

The persisted `candidate`, `candidateSelection`, and `parentCandidate` names
remain compatible with existing Session histories. The `candidate` event records
a `continue` selection using a typed `{ kind, id }` reference, or a `primary`
selection containing a typed work reference and an optional exact version.
A null candidate clears the corresponding source or work primary. Primary writes
validate Session ownership and group membership. Model artifact listings expose
`primary` and `defaultForWork` while preserving explicit references. Historical
`prefer` events remain readable; current library projections and selection
commands use `continue` and `primary`. Selection events stay outside the visible
chat timeline. These durable events preserve the pending source selection across
compaction and reload. A successfully persisted initial chat `user` event
consumes the selection and stores its `parentCandidate`.
The admitted request carries that fixed reference and its user event ID to every
subsequent model `tool_call` as `parentCandidate` and `requestEventId`. Steered
messages and manual tool calls leave the pending selection intact. A failure before
the initial message commit therefore leaves the source available for retry.

Chat state derives `pendingArtifactSource` from the full source selection context and
excludes deleted artifacts. An explicit `null` means the source was cleared or the
initial message consumed it. Message history paginates independently. The composer's
source tag reads the name and version through the existing artifact details API.
It cancels stale reads by Session and exact reference. Removing the tag uses
`select_artifact`. The device parameter capture action appears under both **All** and
**Parameters** in the current conversation.

Generation provenance references the original tool-call and result events and
their public arguments. Owned artifact or audio-job IDs correlate the result;
initial requests and terminal events bound unmatched calls. Nested calls retain
their enclosing owner, and steering remains within the active request.
Overlapping same-name calls keep their provenance unknown. Artifact views never
read current Connection credentials or pretend missing historical arguments are
known. Shortened parameter previews retain the original event reference. A
source selection does not authorize generation or mutation: Continue prepares
a composer draft, MIDI import uses the ordinary mapped import path, and audio
import uses the existing chat action/preflight path. Read-only browsing, differences and
playback remain available during generation; selection commands share the Session
mutation fence and validate ownership again before writing their event.

Artifact catalog type filtering and search filter names, version labels and source labels before
group pagination. Source labels include aliases from the supported UI catalogs;
user-authored names remain literal. A matching exact version is selected even
when the group's primary version does not match; the group's complete version
and provenance metadata remains available. The query belongs to the library view and resets
on Session changes. Read cancellation is independent of artifact mutations, so
typing a new query cannot release an outstanding selection or transfer command.
If a catalog shrinks beyond the requested page, the library reads the last valid
page, including page zero for an empty catalog.

Parameter history projects existing durable applications for all versions in a
work. Import history pairs persisted `apply_requested` and `apply_result` operation
IDs. MIDI import proposals retain host-validated typed artifact references before
materialization removes source file IDs; audio imports retain their asset references
in the validated plan. Unfinished proposals project an unknown outcome. Legacy
imports without exact source identity remain unassociated. The read projection
never establishes observed current Live state or grants write authority.

The artifact audio player shares the attachment viewer's transport controls and
waveform workflow. Suspension cancels the preview read and pauses playback.
Disposal releases the media source. The Session projection supplies validated
byte length, duration, sample rate and channel count for MP3 decode admission.

## Skill boundary

### Definitions and presentation

A Skill is one declarative UTF-8 `SKILL.md` definition from the bundled registry,
the standalone User Skill catalog, or an enabled immutable Plugin package. The
standalone parser requires exactly plain `name` and `description` frontmatter;
the compatibility parser requires `description`, permits a matching or omitted
`name`, and validates but does not interpret other plain-scalar fields. Both
require a non-empty Markdown body and reject malformed UTF-8, BOMs, unsafe
controls, ambiguous YAML constructs, and files larger than 64 KiB. The standalone
User Skill catalog permits 32 definitions and 1 MiB total; built-ins and Plugin Skills consume
neither quota. A standalone import is one file: directories, scripts, binaries,
assets, nested references, Plugins, MCP servers, executables, and caller-supplied
paths are outside that route.

`skills/builtins.ts` contains the three canonical arrangement definitions and
merges every available source. Built-ins are available in every Session, start
disabled, never create storage, and cannot be installed, replaced, or deleted.
`skills/plugin-package.ts` reads only direct `<skills-directory>/<id>/SKILL.md`
entries, requires a safe matching local ID, and exposes them as
`<plugin-id>:<skill-id>`. Nested files remain inert package resources. Application
state projects `source: "built-in" | "user" | "plugin"` plus a Plugin ID when
applicable, without a body, hash, archive byte, or path.

For Skills, `ChatDialogState` and `ChatBridgeState` expose only summaries and
active IDs. The composed dialog document separately embeds a script-safe snapshot of
canonical built-in definitions for its local read-only viewer; those bodies are
not part of generic state or HTTP/WebSocket state payloads. Viewing follows the
available-source discriminator, does not change activation, and reads only the
bundled built-in bodies. User and Plugin Skill bodies never enter generic state.
The viewer shares the conversation's sanitized Markdown
renderer; raw HTML and images remain inert text, and links are limited to HTTP,
HTTPS, and mailto destinations.

### Storage and activation

`storage/skills.ts` derives database keys from validated Skill IDs and uses the same
in-process storage queue as Sessions. Installation, replacement and deletion retain
`pendingMutation` and staging records while committing the body and final catalog
state in separate steps. Reopening the catalog resumes recorded changes. Recovery also
completes pending changes imported during migration in the database copy. The original
catalog, bodies and staging files remain frozen.

Recovery clears internal staging and temporary catalog records that the catalog no
longer references. Other unknown content fails catalog validation. Listing a stable
catalog reads only summaries and record lengths. Only selected bodies undergo full
byte limit, SHA-256 and format checks. Catalog operations require an active storage
transaction, which waits for registered operations to finish before it exits.
Enabled Plugin Skill definitions are instead read and hash-verified from the
immutable archive under the same storage transaction that snapshots availability.
Disabling a Plugin removes those Skills from new request admission. Product-level
Plugin disable commits the disabled state before clearing namespaced selections
from Sessions. A failed Session cleanup leaves the Plugin disabled; request and
UI projection ignore those inactive IDs, and later disable, enable, or delete
commands retry the cleanup before enabling or removing the Plugin.

`AgentSession.activeSkillIds` is an optional, sorted, unique list of at most four
safe IDs. Activation validates the Session and the combined available IDs, then
writes the Session inside the same global storage transaction. Normal active
Sessions can add or remove available Skills. Archived and foreign-project
Sessions allow removal-only changes so a user can unblock User Skill deletion
without restoring a historical Live binding. Deletion scans all current,
historical, and archived Sessions in the same transaction and refuses while any
still references the ID.

### Request snapshot and authority

The per-Session mutation fence labels active sends. A cross-dialog
`set_session_skills` command fails immediately while that Session is sending;
otherwise queue order determines whether activation precedes the next send. A
send resolves persistent IDs and lexical `$skill-id` candidates in one storage
transaction before attachments or event append. A historical User Skill with a
built-in ID remains authoritative; deleting that override reveals the built-in
definition. New imports using a reserved built-in ID are rejected. Unknown
mentions remain plain prompt text. Inline code, CommonMark backtick/tilde
fences, email/path tokens, currency-like numeric tokens, and numeric-leading
IDs are not mention syntax. The prompt and persisted user event remain
byte-for-byte unchanged.

Selected definitions are escaped at the wrapper boundary, sorted by ID, and
limited to 128 KiB after final UTF-8 rendering. The same immutable block is used
for every model turn. A send also snapshots the global Custom Instructions value
with its other configuration. System order is the fixed built-in safety
instructions, the hard Session Edit Scope block, the bounded JSON-encoded Custom
Instructions block when present, the lower-priority Skill boundary and rendered
Skill blocks, then the Live action system prompt. Empty optional context uses the
canonical base system instructions without extra wrappers.
Skill IDs/descriptions, their `built-in`, `user`, or `plugin` source, optional
Plugin ID, and active IDs may enter chat state; bodies, hashes, frontmatter
source, archive bytes, and paths never enter chat state, Session events, logs,
or errors.

Skills are declarative workflow guidance. Activating one cannot install or
execute scripts, binaries, MCP servers, Plugins, nested resources, or arbitrary
paths; change Connection settings; grant an MCP or artifact permission; add
tools; or add Live actions. An enabled Plugin may expose separately approved MCP
tools, but its Skill text grants no authority to them. A Skill never expands the
built-in action schema or tool set. Every action remains subject to
observation, schema validation, Approval policy, preflight, cancellation,
process-wide mutation serialization, and state-drift revalidation. Skill
Markdown has lower priority than system and safety instructions and cannot
authorize secrets, filesystem access, unsupported provider fields, or actions
outside the built-in schema.

The request, selected Skills, and Custom Instructions guide the deliverable:
editable Live material, rendered audio, or a combination. When materially
different outcomes remain possible, the agent uses relevant Live context and
asks for clarification where needed. External generation tools produce rendered
Session audio. Available tools follow the saved authorization and resolved
capabilities.

### Bridge routes

The authenticated local bridge exposes a raw `POST /skills` route with exact
`text/markdown; charset=utf-8`, a 64-KiB reader, a bounded process-wide read
permit, timeout, optional explicit replacement, and an ID/SHA-256 receipt.
`DELETE /skills/:id` is idempotent after confirmed absence. Both use command
correlation and authoritative-state reconciliation. `/send` stays exactly
`{ prompt, sessionId }`; activation is the strict
`{ kind: "set_session_skills", sessionId, skillIds }` command.

## Attachment boundary

### Size limits and private storage

`src/attachments/contracts.ts` defines the canonical stored media types and
browser import formats. Storage, event validation, and composed WebView scripts
consume that same format contract. The supported categories and concrete
formats are listed in [Attachments](USER_GUIDE.md#attachments).
Attachment admission reuses an identical pending file by name, byte length and
content hash inside the Session attachment mutation fence. Consumed attachments
do not participate in this deduplication.
Pending Session state allows four files and at most two local WAV/MP3 originals.
Persistent storage admits audio originals up to 2 GiB each. Images have a 5 MiB
per-file limit and 16 MiB subtotal. Documents have a 20 MiB per-file limit and
subtotal. Inline model requests have a separate 128 MiB binary budget, four-file
count, two-audio count and 15-minute per-audio limit. Audio processing tools apply
their own [processing limits](MODEL_PROVIDERS.md#stem-separation).
Audio model input carries original bytes; protocol adapters perform Base64 encoding
only where their wire format requires it. Remote size rejection is reported without
transcoding, truncating or replacing the saved source. A request-size rejection
is persisted as an error named `input_too_large`. Subsequent requests omit
earlier native binary history from automatic replay, retaining its text markers
and local files; newly attached excerpts remain eligible. The server
detects the actual file type and is authoritative over WebView extension/MIME
hints.

MIDI is a locally extracted document with canonical media type `audio/midi`,
limited to 8 MiB. It follows document admission and extraction rules.
Image conversion reads at most 20 MiB of source data and applies the stored-image
quotas to its resulting PNG bytes. Conversion runs inside the serialized
attachment operation, so hashing, response reconciliation, Session controls,
and Send admission refer to the converted file. A failed conversion leaves the
remaining batch files eligible for admission. Audio formats requiring conversion
produce an explicit WAV/MP3 export instruction.

For persistent uploads, the browser sends the File object directly to the bridge endpoint
and computes SHA-256 in bounded chunks to reconcile the result if the response is
interrupted. The server streams the original to staging and checks WAV and MP3 files
with bounded range reads. It reads images and documents in full within their respective
size limits to validate their formats. The database stores attachment metadata and
media references separately for each Session. Creation uses create-only semantics and
retries on ID collisions. If commit confirmation fails, the application treats the
outcome as unknown. Startup cleanup finishes before the bridge accepts commands. See
[Durable local storage](#durable-local-storage) for media publication and reclamation
rules.

### Local inspection

PDFs receive bounded envelope checks and an encryption-token check before use;
this is not PDF sanitization, page-count validation, or visual rendering. A PDF
is carried as a native binary model part only when the active saved
`RuntimeProfile` resolves `inputs.pdf === true` and its protocol is OpenAI
Responses, Anthropic Messages, or Google Antigravity. Live Smith does not
support PDF input through OpenAI Chat Completions, regardless of what a
compatible endpoint may offer.

Audio inspection accepts only RIFF/WAVE with PCM format tag 1 or IEEE-float
format tag 3, and MP3 with MPEG-1 or MPEG-2 Layer III frames. The inspector
checks WAV structure and sample math, channel count, sample rate, MP3 frame
continuity, and duration without decoding the audio. ID3 is not executed or
interpreted as instructions, but inspection is not cleaning or sanitization.
The immutable attachment remains the complete original file, including embedded
metadata.

File upload may create a pending audio attachment without consulting the active
Profile. The beta SDK permits direct file reads only inside the extension's
storage and temporary directories; an observed Audio Clip, Sample, or Simpler
`filePath` therefore cannot be copied into an attachment. Users provide original
source files through the composer's paste or drop boundary. Arrangement audio
model input uses `resources.renderPreFxAudio` and reads only the SDK-created
temporary render through a bounded regular-file snapshot.

DOCX, XLSX, and PPTX are admitted by a bounded local OOXML ZIP/XML inspector. It
rejects malformed packages and packages with detected macro, VBA, ActiveX, or
macrosheet signals, and it never exposes embedded binary parts to the model.
This is not general OOXML sanitization; unrecognized embedded binary parts are
discarded rather than interpreted or sent.
Modern Office and OpenDocument content extraction runs through pinned bundled
officeparser and SheetJS libraries. `scripts/build-document-parser.ts` embeds a
self-contained slim parser script; its native module resolver is disabled so
production workers never require a runtime `node_modules` directory. The
parent Extension VM imports only Node worker APIs and retains its existing
restricted-global compatibility boundary. `runtime/document-parser.ts` admits
two active parsers, cancels queued waits, and terminates active workers on
cancellation or a 30-second deadline. Worker V8 heaps have a 128-MiB old-generation
and 16-MiB young-generation limit; these do not bound ArrayBuffer allocations.
Input, ZIP expansion, XML and output bounds apply separately. Workers receive
document bytes and extraction policy, an empty environment, and no storage
paths or credentials. Worker isolation bounds execution and heap usage; it is
not an operating-system sandbox. Raw diagnostics stay out of host logs.

An adapter constructs parser input from declared semantic OOXML parts, validates
root and namespace identity, and maps relationship-addressed parts to canonical
filenames. Unreferenced archive members cannot match the library's part selectors.
The adapter retains explicit Word/PPTX visibility rules and validates declared
PowerPoint ordering against parsed slides. SheetJS results retain sheet identity,
sparse coordinates, stored values and formulas; formula stubs carry an unavailable
cached-value marker. Hidden XLSX sheets, rows and columns and explicitly hidden
ODS sheets and collapsed or filtered rows and columns are omitted. ODP hidden
pages and their notes are omitted while visible pages retain their slide numbers.
ODF sheet and page visibility resolves referenced and inherited styles from
`content.xml` and `styles.xml`. ODF
namespace aliases are canonicalized before extraction. Spreadsheet input contains
only active semantic branches. The spreadsheet adapter preserves
element and attribute ownership before the library removes namespace prefixes;
style definitions are parsed separately, with cell format references and
calculation date metadata retained for SheetJS. Missing formula caches are marked
from typed source values and semantic paragraph text before library defaults can
replace their absence. XML indentation is not a cache; explicit text spaces,
tabs and line breaks retain their empty-element representation. Sheet names,
IDs and referenced part roles must be unambiguous. Inline ODF text fields retain
their text without introducing new spreadsheet structure. Results carry semantic
text and omission markers. Extraction is capped at 100,000 Unicode code points per file
and 200,000 code points across the request; per-file truncation is labelled in
the untrusted document wrapper, while a current request that exceeds the
aggregate limit fails before event append.

Ordinary text is identified by strict UTF-8 or UTF-16 decoding and content
validation rather than a code-extension allowlist. HTML, XML, scripts, and
configuration files remain inert text. RTF extraction interprets visible text
and Unicode escapes while omitting binary objects and non-text destinations.
OpenDocument text, spreadsheets, and presentations use the same bounded ZIP
inspection and ordered XML parsing, with manifest, encryption, and macro
checks. Legacy DOC, XLS, and PPT ingestion is unsupported. Historical MIME
references remain valid Session data and client wire references. The shared
reference-format registry supplies their display labels without restoring
ingestion support. They become explicit unsupported-context
markers before attachment reads; a pending legacy attachment must be removed
or replaced before sending. Embedded images, chart geometry, and
Office style rendering are outside this local text representation.
These formats share the extracted-text budgets and untrusted-data envelope.

The shared Standard MIDI parser owns both attachment inspection and generated
MIDI artifact validation. Attachment context supports SMF formats 0, 1, and 2
with PPQN timing, at most 256 tracks, 200,000 events, and 100,000 note-ons. Track
summaries precede interleaved event detail so truncation preserves the existence
of every track. Beat positions use quarter notes, channels are numbered 1–16,
and pitch/program values use 0–127. Tempo and meter changes, names, notes,
programs, controllers, pitch bend, and pressure events retain their track and
position. Unfinished notes have an explicit unknown duration; unmatched note
offs are labelled. Text metadata is bounded to 4 KiB per event and 256 KiB
total; unknown metadata and SysEx payloads retain their type and length without
exposing binary contents. The final extraction summary reports total and
represented counts. Generated artifacts retain their existing stricter
format-0/1, track, note, duration, and complete-note requirements before Live
import.

Additional images are rasterized to a static PNG only when the WebView can
decode them; SVG rasterization excludes active content and external resource
references. Image conversion has a 30-second deadline, observes cancellation,
and releases object URLs and canvas buffers. Stored PNG output is authoritative;
source image files are not modified or uploaded alongside it. Audio ingestion
preserves WAV/MP3 bytes without decoding, resampling or channel mixing. Other
audio formats require explicit conversion before ingestion.

### Attachment viewing

Authenticated attachment and saved-audio routes bind each read to an exact
Session-owned reference. GET can stream the full file or one byte range. HEAD
returns metadata. Range reads check file identity, length, and record revision.
Complete streams also check SHA-256. Opening a local copy verifies the complete
source before dispatch. Read cancellation follows the dialog and HTTP connection
lifecycle.

The shared browser attachment viewer owns inline image/audio elements, compact
play/pause and seek controls, and the image dialog. Session changes, removed
elements and dialog close release media resources; ordinary streaming updates
preserve mounted playback controls.
WAV preview requests use the authenticated media URL with `waveform=1`. The
server reads bounded ranges and returns duration and sampled peaks. These peaks
guide navigation and can miss short transients. Playback uses the original URL.
For WAV excerpts, the browser sends start and end times. The host verifies the
original by streaming its digest, then copies sample-aligned PCM or float data
and its format chunk into a bounded WAV. MP3 waveform and excerpt admission
requires both the source and its estimated decoded PCM to fit the 128 MiB budget
before the browser reads bytes. The browser AudioContext uses the source sample
rate, a 30-second deadline, and a second size check on the decoded result. Explicit
MP3 excerpt export writes 16-bit PCM at the original sample rate and channel
count. Playback and whole-file reuse are available when decode admission fails.
Closing the dialog aborts reads and discards late results.

Saved copies and excerpts use fresh attachment IDs. Whole-file copies share the
same immutable media content. Their provenance
records the source ID, optional range, and replaced draft IDs, bounded to 16 KiB
per reference. The pending projection excludes replaced draft IDs; consuming a
reference also excludes those IDs from subsequent pending projections without
reading consumed historical metadata. Deleting an unsent replacement restores
its previous draft source. Original bytes and source metadata remain private,
readable Session attachments. Event and attachment snapshots deep-copy provenance.
The existing attachment fence admits a replacement against the pending snapshot
and quota in one create-only save. The browser rejects replacement of a reference
reserved by its Send, Steer or Queue snapshot; queued work never owns mutable
source bytes. A stale snapshot in another dialog fails send admission rather
than changing an admitted request.

Default-application opening is an explicit command using Session and attachment
IDs. The host writes a private temporary copy with a MIME-derived extension and
launches the OS handler without a shell. Text/code uses `.txt`. Copies handed
to external applications remain after the dialog closes so lazy reads and
external edits can finish; their temporary directory is left to OS/user cleanup.

### Send admission and historical context

Upload, pending-quota validation, deletion, request preparation, and user-event
append share a short process-wide attachment fence per Session. A send holds
the separate Session mutation fence through its agent loop; lifecycle mutations
acquire the Session fence and then the attachment fence. Uploading a later draft
can therefore finish during generation without changing an admitted message.
Each Send and Steer binds an ordered snapshot of attachment IDs; selection is
resolved against the target Session's pending files under the attachment fence.
Operations check cancellation at their defined boundaries; upload hashing, audio/PDF/OOXML inspection, Office
extraction, history reads, and waiting for the fence yield, recheck cancellation,
or terminate the owned parser worker. Pending references are completely
resolved before the user event is appended. A confirmed append consumes those exact immutable IDs even
if the provider later fails; unknown append outcomes remain
`PromptPersistence=unknown` until authoritative state is refreshed. An ID can
occur in only one user event, consumed IDs cannot be deleted, and corrupt
duplicate occurrences fail closed. A current validation, capability, binary
budget, or extracted-text-budget failure leaves the files pending.

Current files reserve request capacity first. Historical candidates are
selected newest-first within the remaining count, raw-byte, image, document,
and extracted-text budgets, but the final conversation remains chronological;
only selected/current blobs are opened and verified. Missing, corrupt,
profile-incompatible, and over-budget historical files become fixed untrusted
markers instead of failing the new send. Assistant history is text-only.

### Model input mapping

The provider-neutral model contract carries typed user text, image, native PDF,
and audio parts. Transports recheck the corresponding input capability before
network I/O. OAuth OpenAI and Google map verified images to product-backend
input parts, while OAuth Anthropic uses the same image blocks as Messages.
Antigravity maps catalog-verified images, PDFs, WAV, and MP3 as inline data.
Audio additionally requires explicit `supported` evidence on the active saved
`RuntimeProfile`; only Direct OpenAI Chat Completions and Google Antigravity
deliver it. OpenAI Responses and Anthropic Messages reject audio locally.
Model tool support is unrelated and is not a gate. Text, rich documents, tables,
and MIDI content are locally
extracted and encoded with its filename and media type in a JSON-escaped block
explicitly labelled untrusted. File names, embedded metadata, document text,
audio, and other binary content have no instruction authority. Attachment IDs
and local paths are not exposed. A current audio attachment may become a Live
sample only through the separate host-created request locator described below;
the model cannot turn attachment content or an arbitrary path into that
capability. See
[Input mapping](MODEL_PROVIDERS.md#input-mapping)
for protocol encodings and capability evidence.

### Current-request audio SampleSources

After the current user event is committed, `request-audio-sources.ts` assigns
each current audio attachment a locator containing that event ID and its stable
audio-only index. The locator is placed in trusted request instructions, while
the file bytes, filename, and embedded metadata remain untrusted model input.
Only the current send owns the locator registry: historical attachments never
enter it, and an old locator fails on the next send. The locator exposes no
attachment storage ID, blob path, staging path, or Live-managed path to model
context, confirmation text, or Apply results. The committed user event retains
its exact internal attachment references for history and ownership checks.

Preflight binds the locator to its exact immutable audio reference without
reading a filesystem path. After confirmation and after the Live mutation queue
is acquired, the app prepares every unique request audio source used by the
plan before executing any Live action. Preparation re-reads the blob with the
exact expected reference, which rechecks ownership, metadata, size, audio
inspection fields, and SHA-256. Verified bytes are written to a private
temporary `.wav` or `.mp3` chosen from the detected media type, passed to
`resources.importIntoProject`, followed by immediate best-effort staging
cleanup. Only the path returned by Live is given to Clip, Simpler, or Drum Pad
SDK calls.

If at least one new file was imported, the complete confirmed plan is
revalidated again before its first Live action. This places imports before all
plan mutations and avoids treating an earlier action in the same plan as
external drift. Cancellation, new steering, scope changes, drift, or a later
action failure after import records the project copy as partial progress. The
managed path is cached only for the current send, so multiple actions using the
same source import it once. Session deletion removes the private attachment but
not the Live Project copy. The beta SDK exposes neither rollback nor deletion
for imported files, so a failed later step may leave an unused project copy.

## Configuration boundaries

### External audio processing

#### Orchestration and provider adapters

`plugins/builtins/provider-tools.ts` supplies shared schema builders, while every
built-in Plugin directly owns its resulting `tools()/parse()` contract and
protocol factory. `agent/audio-tool-parser.ts` contains only shared strict syntax
parsing. `app/audio/request-audio-tools.ts` binds input references to the current
request's attachments, same-Session saved results, or an isolated Arrangement
Audio Clip range and exposes each Provider's namespaced Plugin toolset.
`app/audio/audio-processing.ts` owns the asynchronous lifecycle and calls the selected
Plugin factory through the proxy-aware Fetch or WebSocket boundary.
`app/audio/audio-generation.ts` owns generation responses and saved-result recovery;
`app/plugins/integration-connections.ts` resolves the exact named Plugin Connection and
credential owner. Tool admission captures immutable private connection snapshots; public
tool choices are derived from those same snapshots. Initial operations reject
changes to the selected connection before uploading input or submitting paid
work, and adapters retain the admitted connection rather than reloading a new
account. Changes to unrelated connections do not invalidate the request.
`audio-job-runtime.ts` shares active-job exclusion and verified local recovery
across operations.
Plugin definitions own generation model selection, account-query methods and
output collection policy. Automatic collection stages completed audio locally;
explicit collection retains observed remote identities until a selected download
is authorized. Shared generation code resolves these behaviors from the Plugin
contract. An adapter that declares submission authorization ownership holds its
own settings lease and acknowledges the actual dispatch through the submission
callback; other adapters use the host's lease after preparation. Neither path
holds the lease while waiting for a user-driven verification window.
Provider rules have one owner across schema construction, request parsing,
pre-job validation and protocol encoding. Mureka's text bounds and model
restrictions live in `audio-services/mureka/mureka-rules.ts`. Plugins select
read-only or paid text invocations; the host retains connection admission,
post-read ownership checks, the paid authorization lease and confirmed result
recording. Text invocations do not create audio jobs or mutate Live.
`app/plugins/built-in-plugin-runtime.ts` binds application facilities to the
existing Plugin factories. Suno account, verification, upload and suggestion
workflows live in `app/audio/suno/`; the service protocol remains in
`audio-services/suno/` and does not access application storage or dialogs.
`audio-services/google-lyria/google-lyria.ts` keeps both Gemini music protocols inside one
provider adapter. Batch models issue one stateless Interactions request and
validate the final inline audio block. The realtime model authenticates in the
WSS header, waits for setup, collects only the requested amount of raw PCM, and
packages it as a local WAV. Model-specific fixed duration and instrumental-only
constraints are projected into the admitted tool schema and rechecked before a
job exists. Interactive steering is outside the current tool contract.

#### Suno website accounts

`runtime/suno-website.ts` opens fixed `https://suno.com/create` and
`https://platform.suno.com/` destinations through the system default-browser
handler. Website navigation is independent of saved connections
and is never evidence of authentication. No browser process, profile directory,
extension or debugging connection is owned by Live Smith.
`app/audio/suno/suno-human-verification.ts` separately creates the production Suno adapter
and binds an in-app challenge to the admitted account/configuration and proxy
revision. `runtime/suno-human-verification.ts` stages the bundled native
capsule in a private temporary directory and executes its fixed entrypoint with
no arguments or inherited environment. A bounded private stdin/stdout exchange
returns the requested proof; raw process errors and causes never escape. The
native helper monitors its parent and enforces its own lifetime; it exits and
removes only the exact owned, credential-free temporary capsule if the host dies.
The macOS helper uses nonpersistent WebKit data and an actual HTTPS Suno
document, accepts only main-frame first-party callbacks, and blocks its own
paid routes. The isolated client uses official components after manual action,
settles stale/expired attempts, and bounds loader and callback waits. An
authenticated loopback CONNECT tunnel supplies explicit direct routing where
WebKit's default settings would otherwise inherit the OS proxy. It tunnels TLS
without changing site origin, certificates or browser identity and closes with
the verification lease. Manual/system proxy routing remains user-selected.
Official Suno Platform connections are ordinary API-key audio connections. Their
transport is isolated from the following website-session lifecycle and never
receives a Suno.com Cookie.
`app/audio/suno/suno-session-manager.ts` binds explicitly imported Suno Cookies to exact
saved audio connection IDs. Import and refresh use the bounded Suno-only
`audio-services/suno/suno-session.ts` verifier through proxy-aware Fetch. The adapter
reads the current Clerk client/session identity; it never automates Google
login or extracts browser data. Both Clerk `__client` token exchange and current
`__session` + `__client_uat` touch/rotation are supported. Verified rotations
are atomically saved to the same private connection without overwriting a
concurrent user reimport. Generation uses a separate private HTTP client that
resolves short-lived account/session-bound tokens only when needed for a request
and supplies a persistent private device ID plus the web protocol's bounded
browser-token header.
`storage/suno-sessions.ts` owns private per-connection credentials outside public
settings. Global settings changes clear the prior credential owner only after
validation and revision checks, before persistence, under the same global-settings
fence as import/refresh/disconnect. Cleanup uses the current storage transaction
rather than nesting it. Failed imports preserve a previously saved credential.
Credential-free verification evidence is shared per storage scope across dialogs,
so one window's failed refresh invalidates the others' status for that credential.
Local views do not trigger network requests and do not present disk-only identity
as freshly verified authentication after an extension-host restart. `sunoAccounts` projects only bounded account
identity and status, never a Cookie. Explicit saved enablement and a private
credential are required for tool admission; UI identity is not runtime authority.
Private admission snapshots bind the exact Suno account and user-controlled
configuration; a verified automatic Cookie rotation reloads only that account's
current private credential. Recovery fingerprints likewise bind verified account
IDs so rotation does not orphan accepted tasks. Custom options are typed,
capability-gated and validated against
the selected account's model catalog. Read-only preparation and the endpoint's
required challenge checks precede the paid submission boundary. `audio-services/suno/suno-verification.ts`
owns transient proof validation and provider-specific lifetimes. A successful
challenge adds only proof fields to the original prepared body, consumed once;
the HTTP boundary rechecks freshness after authentication and the app rechecks
account/network admission before dispatch. Generation holds the shared global
settings lifecycle fence only after preparation, through authentication and the
bounded paid receipt, not while the human solves a challenge. Known pre-dispatch rejections use
`AudioSubmissionNotStartedError`, not the unknown-paid-outcome path. Challenge
preflight applies to the shared `v2-web` generation endpoint. Whole-song and
replacement concatenation validate their source and submit directly to `concat/v2`;
remaster uses its dedicated `upsample` endpoint. These routes retain the same
dispatch authorization and receipt persistence boundaries. A multi-clip receipt is persisted atomically
before polling and has immutable ID/role associations, including failed siblings.
Only library/job-observed clip IDs on the selected connection can be used by the
chat tools for extension/whole-song requests or retrieval of existing songs.
`retrieve_music` is admitted through the model tool path and does not call
generation preparation or submission:
its first durable job record includes the selected immutable clip manifest, and
collection/recovery uses those same IDs. Repeated retrieval reuses an exact existing
Session/service/account/manifest job without replacing unknown generation outcomes.
Remote text is bounded untrusted data; no generic HTTP tool or credential-bearing
locator reaches the chat model.
Closing a dialog neither disconnects the saved account nor closes a user's browser.
`app/audio/suno/suno-model-catalog.ts` owns one modal-only, read-only model catalog for the
explicit `load_suno_models` command. The saved connection ID and verified account
bind its ownership; ordinary display/model/enablement edits and automatic Cookie
rotation do not change the account catalog. Publication revalidates that owner and tags the
current audio-settings revision. Auth lifecycle changes, including a same-Cookie
reimport in another dialog, invalidate it. Public state contains only bounded
model IDs, names and explicit availability/default flags, never private
fingerprints, credentials or raw billing data. Loading never enables a service
or writes a model selection; the existing settings command owns explicit Save.
If credential cleanup succeeds and the following settings write fails, the
compound command reports an uncertain/partial outcome, invalidates peer state,
and returns an authoritative readback.
This is an external-effect tool category, separate from Live observations and
Live mutation recovery. Chat transports continue to exchange ordinary function
calls and textual results. When an enabled processing service can consume the
audio but the chat model cannot, the host validates and retains the attachment
without adding its bytes to the model request.

#### Manual tools and model audio input

`plugins/builtins/parameter-panel.ts` derives per-connection manual forms from
the same tool schemas and parsers used by model calls. Schema descriptions supply
field help; owner-scoped data supplies suggestions. Catalog signatures bind
the schema and saved connection identity. `run_audio_tool` rederives that
signature under admission authorization, validates the complete arguments, and
uses the existing request audio runtime without invoking a chat model. It holds
the Session send fence, records tool calls and results, and retains the ordinary
generation authorization, cancellation and durable job lifecycle. Manual forms
offer saved Session assets and Arrangement sources; request-only attachment
locators remain exclusive to model requests. Observed Suno clip IDs are scoped
to the Session, connection configuration and verified account; credential
rotation preserves ownership. The host derives Clip, model and Persona
suggestions from matching job ownership and query results tagged with the public
connection/account/model identity. Untagged historical queries remain readable
but supply no suggestions. Private fingerprints never enter the form descriptor.
Browser form drafts are transient and cleared when their Session, account or
saved configuration changes.

For a runtime with function tools plus verified audio-input delivery,
`listen_to_audio_asset` reads one immutable local asset already registered from
the current Session. The tool is absent for incompatible Profiles. Admission
checks the shared request binary quota before reading, revalidates the exact
metadata and content hash, records the textual tool result, and only then attaches
the original WAV or MP3 bytes to the next model turn. The accepted-input callback updates
quota only after trace reporting, so a failed trace cannot admit the audio part.
Remote-only outputs and preview frames are never eligible.

#### Durable jobs and uploads

An audio job stores its operation, exact service ID, optional model ID and
user-authored display title, input asset
when applicable, requested stems, credential-owner
fingerprint, accepted remote IDs, status, and collected output records. The key
itself is stored only in private settings. A job exists before submission;
accepted remote IDs are committed before honoring cancellation of the local wait.
A missing submit reply leaves an explicit unknown outcome and is never replayed
automatically. Resume first reconciles and verifies complete local results,
even if the connection has been disabled, removed, or replaced. Only an
incomplete local result proceeds to saved-connection authorization and the
original credential fingerprint check before querying the existing task.

Suno uploads use a separate typed receipt in the same job store. The frozen
source hash, upload ID and initialized clip ID have separate meanings and cannot
be replaced. `stage` retains the last confirmed step while `pendingStage`
records the durable intent for the next remote mutation. An acknowledged reply
advances the confirmed step and clears that intent. Local receipt commits have
a bounded retry independent of provider calls. The owning workflow may clear
an intent only when it establishes that no remote request started. Recovery
polls or advances only acknowledged safe stages; unresolved intents and legacy
mutation-stage markers cannot replay a create, transfer, finish or initialize
request. Signed upload locations and form credentials are never persisted or
projected into Session state, so a receipt at `created` cannot resume transfer.
The Session audio Resume command uses the shared global-settings authorization
fence before advancing a confirmed upload stage, with the original connection
and account rechecked before each remote mutation.

#### Output collection and explicit downloads

Task-based generation acknowledges an immutable remote output ID/role mapping
before collection. Downloads may refresh their URLs, but cannot change the
confirmed output identities during recovery. Required roles derive from that
mapping, so one- and two-track results can finish local bookkeeping even when
the remote service is offline. Historical role-only records remain readable;
complete local results recover normally, while incomplete records with saved
outputs cannot acquire unverified replacement identities. An old record with no
saved outputs can adopt its first mapping without changing its confirmed shape.
One failed download or invalid audio output does not prevent collecting other
available outputs; systemic storage failures end the current collection attempt.
For Suno, remote completion and local collection have separate meanings. A
`ready` job retains successful `remoteOutputs` as a validated subset of its
immutable manifest, without creating local assets. Generation, existing-song
retrieval and Resume stop at this remote result; they never authorize or fetch
downloads. The UI can lazily open Suno's own embedded player for an exact
successful clip ID. This cross-origin sandbox has no parent credentials or
referrer and does not expose its playback data as a SampleSource or model input.
The active Session's result nodes live in a collapsible shelf above the composer,
not in global App settings. Collapse and Session switches stop embedded/local
playback, while ordinary result refreshes retain unchanged player nodes. A
single preview control opens/closes each result, preferring verified local audio
when downloaded rather than duplicating its online result. Jobs are ordered by
creation time, with derived chronological numbers and a newest marker; download
updates do not make an older generation newest. Historical jobs without display
titles use their operation label. Public `remoteOutcome` derives only from the
confirmed manifest/terminal facts and does not classify a deliberately unchosen
local download as a failed generation. The shelf identifies the latest result
separately from earlier issues.
A failed/unknown job opens its diagnostic details without replacing its durable
record; completed results keep operational detail secondary to Preview/Download.
Audio jobs count as Session content even without a title or chat events. Such
Sessions remain visible in history and cannot be recycled by New Session as
pristine empty drafts. Unreadable content is not evidence of emptiness.

`download_audio_output` is an explicit one-output Session command, separate from
model tools. It owns the job lock, reconciles existing local results, resolves
the original account fingerprint, and downloads only a validated successful
output. Its provider adapter can authorize that single song through Suno's
normal download endpoint after a fresh explicit locked response, then must
recheck unlocked permission before preparing the MP3. Already-unlocked songs
and already-saved local assets do not spend another download allowance. There
are no quota-purchase routes or automatic authorization retries. Preparation and
transfer retain a cancellable deadline, strict media hosts and no forbidden or
playback locator fallback. Download failures preserve remote previews and saved
siblings; they do not turn completed generation into a failed generation.
One process-local owner excludes concurrent execution of the
same job. Remote processing does not acquire the Live mutation queue.

Paid submission receipts that reach true response EOF may finish bounded local
validation when cancellation or the request deadline arrives in the same turn.
The validated remote identifier is saved before cancellation ends the local
workflow. Partial responses and responses without EOF remain unconfirmed;
ordinary status reads and downloads retain their cancellation checks.

#### Asset storage and Live import

`storage/audio-jobs.ts` and `storage/audio-assets.ts` manage bounded metadata and
create-only audio references in SQLite, isolated by Session. Original audio files live
in the media directory. Input snapshots and individual outputs stay immutable and
undergo integrity checks on use. The store commits the asset metadata receipt before
the audio reference. A receipt becomes usable only when its content is complete.
Deterministic asset IDs derived from the job and role let recovery find committed
assets that the job record has yet to reference. Recovery verifies the digest again
before reuse.

Readers bind to a database record revision. Updating or deleting the record invalidates
existing readers. Callers that need both the job and its recoverable assets reuse one
validated metadata snapshot. Per-asset and per-Session quotas are independent of chat
attachment quotas. The job tracks remote readiness and local completion separately.
Individual saved results are available immediately. The job reaches local completion
once all required outputs have been saved in full.
`audio-services/audio-output.ts` maps neutral output roles to musical descriptors.
Provider adapters translate their protocol roles at their boundary. Historical
provider-prefixed role keys are handled by `audio-output-compatibility.ts` and keep
their original asset IDs and recovery manifests. No role normalization renames
already stored files. Job `artifactSource` is fixed at creation, so resumed or
later-downloaded outputs retain their admitted source. Version grouping considers
compatible complete-output categories across the work; stems and source snapshots
retain component provenance independently.

`storage/audio-artifacts.ts` stores standalone Plugin WAV/MP3 outputs with Plugin
ownership and provenance. Session audio resolves either a Plugin record or a
committed provider-job output. Playback and export use the streamed file
interface. Plugin inputs and processing tools can read complete bounded assets.
Both stores consume one Session audio byte budget under the storage transaction. Session
deletion and orphan cleanup include both stores. Newly produced Plugin audio is
registered before the tool returns, making it available to the admitted audio
input and SampleSource capabilities in the same request. Audio tools are admitted
when services, saved results or approved audio-producing Plugin tools exist.

The job record is authoritative for provider task UI; conversational tool results describe
the state observed at that turn and are not rewritten on later recovery.

`audio-asset-sources.ts` populates the send-scoped managed SampleSource registry
from saved results belonging to the current Session. `audio_asset` references
carry only an opaque asset reference. Preparation verifies the exact expected
asset and streams it to a private file for the shared lazy sample-import helper.
The existing preflight, complete-plan Scope check, approval policy,
mutation queue and post-import revalidation remain in force. Processing tools
never create or modify Live objects themselves. Timing metadata records the
input snapshot and is not a promise of sample-accurate separation alignment.

#### Read and export routes

Authenticated local audio-result routes validate Session and asset ownership,
serve verified bytes with byte-range support, and never redirect a WebView to a
provider download URL. `export_artifact` accepts an exact MIDI/audio reference,
verifies the owned local file, and opens
the OS default browser with a short-lived, resource-only ticket. This reads the
saved asset without taking the Session mutation fence, so export remains
available during an active model request. The download
route accepts only GET/HEAD for that asset, checks the loopback host and request
origin, and serves an attachment disposition. Tickets expire after two minutes,
are bounded to 20 per dialog, and are cleared on close; they cannot authenticate
chat, settings or mutation routes. The dialog's control token never leaves with
the export. Native WebView download navigation is not used. The
separate online preview embeds only the fixed Suno player origin on user action,
without routing or persisting its media. The top-level `integrationConnections`
view is the sole browser projection of Connection settings; it includes only
configuration and configured-secret names, while the private secret values and
settings collection are omitted. Saved keys are omitted from full-state and
incremental UI projections. Stop or runtime shutdown cancels unfinished local
work and attempts bounded remote cancellation where available; retained remote
tasks may be resumed explicitly, without replaying a stopped Live plan. Session deletion
and orphan cleanup remove private audio data alongside other Session data, while
Live-managed imported copies remain owned by Live.

User settings, limits, and provider-specific behavior are documented under
[external audio tools](MODEL_PROVIDERS.md#external-audio-tools).

### Write ownership and Profile revisions

Only profile CRUD/activation and the dedicated global-settings command write the
settings file. The global command owns the default Queue/Steer follow-up
behavior, context-usage visibility, chat shortcut visibility, interface mode and
language, network proxy selection, custom instructions, and Integration
Connections. It applies exactly one setting per
transaction, advances only that setting's revision, and is allowed while sends
are active. It broadcasts the complete committed global settings to every open
dialog for the same storage directory. Sending,
discovering models, and creating/selecting/renaming/deleting sessions do not
write configuration. Old flattened provider settings and environment variables
are not configuration sources.

Profile edits use optimistic concurrency without adding a second persistent
revision: the Save command carries a fixed-length SHA-256 revision of the
normalized Saved Profile that opened the Draft, and the settings transaction
recomputes it from the current same-ID record before replacement. The dialog
state projects only the active Profile's revision, so unrelated Profile saves do
not conflict. A mismatch is recoverable, and one window cannot silently erase
models or parameters saved by another.

The `sessionTabs` chat shortcut preference has its own decimal revision. Settings without
these fields use Context, Brief and Artifacts at revision `0`; an empty list hides
the shortcut row. Storage normalizes the selected IDs to the canonical navigation
order. Newer preference events take precedence over delayed snapshots.

### Interface language

The UI language preference (`system` or a registered locale) has its own decimal revision
and uses the existing one-setting global command and complete settings events.
Missing historical language fields resolve to `system` and revision `0` without
rewriting settings on read. Language never changes model prompts, connection
configuration, authorization, or Session ownership.

`src/i18n/languages.ts` is the single language registry. It defines canonical
locale IDs, native picker labels, system-language aliases, and the fallback
locale; settings types and validation derive from it. The same registry is
injected with per-locale catalogs into the client, so its picker and wire
validation accept the same language IDs. Locale resolution checks exact tags and
then less-specific tags against the registry. Missing translations fall back to
the English source message.

`src/ui/i18n/` owns source-message catalogs with named interpolation fields. The
composed client injects escaped catalog data into a dedicated translator. Only
explicitly marked authored template nodes and UI rendering calls are translated;
user/model content, SDK names, Skill bodies and raw provider/SDK output remain
data. Locale refresh updates presentation without replacing drafts. Confirmation
copy binds interpolation values when the decision opens and can translate those
same values again while preserving its pending decision.

Feature dictionaries merge into one catalog of source strings. Shared entries keep
the same meaning and translation. Scores and other domains define enum values and
display strings separately. Source strings spell out specialized meanings such as lyric
extension lines and syllables. Submissions retain the original enum values.

The UI catalog localizes built-in Live tool descriptions. External MCP tools retain
their original descriptions. The native host receives localized labels for a fixed
set of menu items through a restricted main-frame bridge. The window title remains
Live Smith.

`ui/client/inline-help.ts` manages question-mark tooltips and their keyboard behavior
throughout the interface. Floating UI positions the tooltips within the viewport.
Longer reference material appears in expandable sections. Errors, the consequences of
granting permissions and warnings about data loss during import stay with the relevant
actions.

`src/i18n/ui-message.ts` owns serializable application-message descriptors and
their English fallback, shared by UI and audio orchestration. Authored audio job
notices, progress and terminal status carry descriptors; historical strings and
provider diagnostics remain original data. Model-facing audio tool results format
descriptor messages into English without translating raw parameters. Storage and
wire readers bound and validate descriptors before rendering them.

External operation progress uses the same descriptors in Session storage and UI
state. MCP response projection formats them into plain English strings. Historical
progress strings, caller names, tool results, and file names retain their original
content; application-owned tool labels use the UI message catalog.

Parameter comparison errors use the same descriptors. App-authored command and
parameter-read failures may carry a validated `displayMessage` beside their
English error text; command SSE errors preserve the same descriptor. The browser
retains descriptors across locale changes and keeps bound device and parameter
names literal. Unknown technical errors retain their original text.

Action-confirmation headings and rows carry serializable `{ source, values }`
messages rather than preformatted English. Nested messages describe application
copy; string parameters remain raw names, identifiers, or JSON. The client
validates the message shape before accepting a confirmation and compares replayed
messages structurally while preserving action order and confirmation identity.
Language refresh retains Session menu and deletion controls, keyboard focus,
running status, and command-outcome warnings. Global language values are reapplied
after Session-causal state merging, and the shared operation state owns the
language selector's lock.

### Cross-dialog settings invalidation

Every committed Profile Save, activation, or deletion publishes a
credential-free `profile_settings_changed` invalidation to the other modal
bridges for the same storage directory. The originating bridge suppresses its
own correlated notification because its command response already carries the
new state. Each peer records that publication as a required global Send-state
revision, immediately gates Send, reloads authoritative state, and keeps the
gate closed if that reload fails. User Skill installation, replacement, and
deletion publish the same global barrier. Profile and User Skill mutations hold
a short process-wide request-configuration fence through durable commit and
publication. Send snapshots the saved Profile and exact active Skill
definitions under that fence, then rechecks the client's admitted revision
before appending the prompt. The request therefore uses either the earlier
configuration snapshot or rejects; it cannot silently assemble a request from
an unseen replacement. Each bridge reconnect-replays its latest invalidation so
an SSE gap cannot leave a stale model label or Skill catalog usable.

Each global setting has its own persisted canonical nonnegative decimal-string
revision (`"0"` or a positive value without leading zeroes). A write increments
only the changed setting under a process-wide per-storage fence. Increment and
comparison operate on decimal digits rather than JavaScript numbers, so ordering
has no safe-integer ceiling.
The same fence covers an unknown-commit readback and publication, so another
dialog cannot overtake that reconciliation and have its value attributed to the
wrong command. Each bridge caches the highest revision of each setting, overlays
older fields in full-state snapshots, and replays the merged values when an event
stream connects or reconnects. Each modal bridge likewise reconnect-replays the
latest approval-mode patch for every Session, so an SSE gap cannot leave an ABA
change hidden behind an older full-state cut. The client uses the same
length-first, then lexicographic total order, so an HTTP response serialized
before a newer SSE event cannot roll the control back. A bridge state snapshot
may seed a revision, but a correlated event for the same value and revision
replaces that synthetic provenance and is replayed.

Session edit-scope patches have their own Session-keyed projection and are also
replayed on reconnect. A scope command owns only `editScopes` and `updatedAt`;
an older command or full-state response cannot replace a scope patch published
after its captured causal cut. Scope changes never write Profile or global
settings, and do not change the approval mode.

### Durable local storage

`storage/sqlite.ts` uses Node's built-in `node:sqlite` to manage `live-smith.sqlite3`
in the storage root. The database holds Profiles, Sessions, events, model caches,
OAuth, MCP and Suno credentials, parameter records, User Skills and Plugin settings.
Size-limited Plugin ZIPs stay in inline database chunks. The database also manages
metadata and references for attachments, MIDI and audio. The original bytes live in
the private `live-smith-media/` directory. Legacy managed paths such as
`live-smith-midi/<id>/…` serve as logical keys. Each domain module controls its format
versions, quotas and ownership checks.

The database uses general-purpose record tables and dedicated event tables.

| Table | Purpose |
| --- | --- |
| `storage_state` | Tracks storage format migrations, import statistics and the revision for general-purpose records. |
| `legacy_sources` | Identifies migrated originals to determine which legacy copies qualify for cleanup. |
| `entries`, `chunks` | Store records by logical path. `entries` holds lengths, digests, revisions and media object references. `chunks` holds inline JSON, text and Plugin ZIPs. |
| `session_event_logs`, `session_event_records` | Store Session history summaries and individual events, including superseded events needed for receipts, artifact provenance and Live recovery. |
| `session_conversation_events` | Projects the active conversation for paging, search, model context, and the current checkpoint and brief proposal. |
| `session_event_attachments`, `session_event_consumed_attachments`, `session_event_send_receipts` | Index historical attachment metadata, consumed attachment IDs and send receipts. |

Each record stores its byte length, SHA-256 digest and an increasing revision number.
The store commits a record and all its 64 KiB inline chunks in one SQLite transaction.
It writes original media to private staging in bounded chunks, verifies the length
and digest, publishes the file by content digest and then commits the logical
reference. Multiple independent records can reference the same content. Removing or
replacing a reference frees the media file once its last reference is gone. Startup
cleanup removes abandoned staging files and unreferenced objects. A create-only
conflict preserves the existing record. Media readers bind to both file identity and
record revision. Updating, deleting or recreating a record under the same key
invalidates existing readers. Full reads verify the digest. Partial previews read
only the required range.

To publish media, the store closes the staging file's write handle, creates a hard
link under the final name in the same directory and removes the staging name. The
SHA-256 digest supplies the final filename. Domain metadata preserves the original
filename and media type. Publication requires a filesystem that supports hard links
in the storage directory. Multiple database references can point to the same
published file.

`storage/events.ts` stores one SQLite row per Session event. The Session and an
increasing sequence number define page boundaries. Appending writes only new events
and their associated indexes. The append transaction checks the uniqueness of Steer
receipts and consumed attachments. Legacy event logs are imported once in their
original order, keeping historical sequence numbers independent of timestamps.
Approval and recovery queries span the entire saved history and read the event types
each needs.

Asynchronous transactions in `storage/persistence.ts` serialize application operations
on the same storage directory within one process and wait for all registered
operations to finish. Routine record updates use short, synchronous SQLite
transactions. Network requests and Live SDK operations have independent lifetimes.
Workflows spanning multiple records keep their existing commit order, pending
recovery records and compensating actions. SQLite write locks protect database
consistency. The in-process queue orders application reads, modifications and writes.
Each data directory should serve one Extension Host instance.

SQLite uses `journal_mode=DELETE` and `synchronous=EXTRA`, with `fullfsync` enabled
on macOS. These synchronization settings apply to database transactions. Media files
rely on filesystem write and publication semantics. A sudden power failure can leave
referenced media missing or corrupt. Readers treat this content as unavailable. On
POSIX systems, storage directories use mode `0700` and the database and original media
files use `0600`. If database commit confirmation fails, the store reports
`StorageCommitOutcomeUnknownError`. Callers reconcile the outcome against persisted
state. The store propagates unknown database formats, corruption and ordinary I/O
errors to callers. Failed domain record validation also blocks subsequent overwrites.

On first access, the store imports managed legacy files in chunks and verifies source
identity, size, modification time, the file inventory and database integrity. Original
media goes into the media directory. All other records go into the database. One
transaction commits the imported database records and the completion marker. Before
converting an existing SQLite v1 database, the store saves `live-smith.sqlite3.v1-backup`.
Migration converts inline media chunks to file references and commits those references
and the schema version in one database transaction. If import or upgrade fails, the
database transaction rolls back. Legacy sources and existing backups remain available
for a retry once the problem is resolved. Legacy JSON format upgrades, recovery of
pending Skill changes and Plugin cleanup run on the imported database records. All
subsequent application reads and writes use the current database and media directory.
The original managed files remain intact.

Plugin subprocesses continue to use mutable data directories on disk. Existing
installations keep `live-smith-plugins/data/<pluginId>/`. Each fresh installation uses
a separate, randomly named generation directory under that path. Replacing a Plugin
retains the current generation. Reinstalling it after removal assigns a new one.
The initial migration also saves the regular files present at that time as `preserved`
records. This snapshot retains the contents at migration time and stays outside
application listings, overwrites and deletions. Later Plugin runs can modify the
current data directory. Explicit removal cleans up the generation in the catalog
record. Old directories that reappear after a power failure remain isolated from new
installations. The store rebuilds `runtime-cache/` from the ZIP in the database and
retains the original `runtime/` directory. Native drag copies and temporary files for
Plugin calls each follow their own lifecycle.

Session deletion commits removal of the metadata before clearing events and related
records from the database. An unknown commit outcome or a cleanup failure triggers
the existing pending cleanup process. Each retry first confirms that the Session was
deleted. Startup reconciliation continues to handle orphaned records. Errors sent to
the WebView use fixed types and sanitized messages.

When application settings open or the user explicitly refreshes them,
`storage/management.ts` totals file lengths, counts each file identity once and uses
SQLite's free page count to report reclaimable database space. Migration records the
identities of legacy files in the same transaction as the import. Cleanup candidates
must appear in both the managed inventory and the legacy source records. Mutable
Plugin data is excluded. A one-time verification fills in source records for v1
upgrades and databases missing those records. Each regular legacy file must match
its recorded path, length and SHA-256 digest. The record inventory of a v1 database
backup must match the current database. Unverified files and files that have since
changed stay in place and count toward their respective storage categories.

The cleanup command carries the revision of the displayed inventory. Before deleting
files, the store rechecks the inventory, database integrity and each file's identity.
It removes legacy sources individually and clears empty directories. A changed file
requires a fresh inventory. If cleanup fails partway through, the remaining files
stay available for retry after a refresh.

`storage/session-usage.ts` reads Session usage when the user opens Session management
in storage settings or explicitly refreshes it. Content size includes saved Session
metadata, event payloads, private records and files deduplicated within each Session.
The media inventory records reference ownership and retention flags. The browser uses
the union of the selected Sessions to estimate the total size of files that would
lose all their references. Overall storage statistics account for SQLite page and
index overhead. The existing compaction command reclaims free pages.

`/session-storage-usage` exposes the usage inventory across projects through the local
bridge using the existing authentication, request cancellation and parameter checks.
`/session-events` pages through chat history and checks that the Session belongs to
the current project. Bulk deletion from the storage list calls `delete_session` once
per Session and uses the Session mutation fence, task coordination and cleanup
recovery. After a partial failure, the list refreshes with the remaining selections
intact. Cleanup and `VACUUM` use the existing storage queue.

[Development data](DEVELOPMENT.md#development-data) covers when to shut down before
backup, restore or initial migration and describes compatibility with older versions.

### Settings schema compatibility

Settings schema version 10 combines model connection Profiles, per-model
configuration collections, Plugin-backed and standalone MCP Integration Connections, the strict
`defaultFollowUpBehavior` value `queue | steer`, the
context-usage visibility flag, the validated `none | system | manual` network
proxy selection, bounded global Custom Instructions, and an independent canonical nonnegative
decimal-string revision for each global setting. It validates legacy
`approvalMode` for compatibility, but runtime authorization never reads that
field. Subscription model configurations persist reasoning mode and optional
effort but no unconsumed output-token placeholder. Direct and subscription
models may both store an optional configured context-window size and automatic
compaction threshold; these fields are local context policy and never become
provider request-body overrides. The decoder removes the historical subscription
output field from older nested Profiles without rewriting on read.

Persisted settings use adjacent migrations: v1 maps `autoApprove` into v2, v2
wraps flat Profiles into the nested v3 connection shape, and v3 is
shape-discriminated before migrating to v4. Version 4's single model becomes
the default entry in a version-5 model configuration list. Version 5 migrates to
version 6 by preserving the follow-up behavior revision and enabling context
usage at its initial revision. Version 6 normalizes legacy Codex subscription
connections into provider-scoped OpenAI OAuth connections in version 7. Version
7 adds the explicit No proxy default and its initial revision in version 8.
Version 8 migrates the historical `audioServices` collection and its secret,
model, callback, enablement, ID, name, and revision facts to Plugin-keyed
`integrationConnections` in version 9. Version 9 preserves those Plugin records
in version 10, whose Connection union also admits standalone MCP configurations.
A v3 containing both
follow-up fields must contain only flat Profiles and preserves its
behavior/revision; a v3 containing neither must contain only nested Profiles
and receives Queue at revision `"0"`. Partial fields, mixed Profile shapes, and
unknown fields fail closed. Reads never rewrite the file; the next authorized
settings mutation persists version 10. A future version or incomplete adjacent
migration chain is reported as settings corruption.

### Capability projections

Capability previews and discovered model lists carry an explicit source identity
in `ChatDialogState`, together with field-level evidence for temperature,
output/context limits, reasoning, and input modalities. Both command HTTP
responses and SSE state events use that identity, so an unsaved Profile draft
cannot be confused with the active saved Profile when the two channels arrive
in either order. Explicit model loading also carries the successful command ID;
the editor applies a catalog only when that receipt matches its own request.
Direct API reloads merge newly discovered IDs for the same connection and
replace after a Draft connection change. Subscription reloads reconcile to the
current auth-generation catalog while retaining settings for model IDs that
remain. Models from different APIs or OAuth Profiles/providers/accounts
therefore cannot mix.
The UI receives only the process-local numeric auth generation, never OAuth
credentials, and keeps auth, editor catalog, and active subscription runtime
projections generation-coherent across delayed HTTP and SSE state merges. An
auth generation belongs to one exact Profile/provider connection: delayed
projections compare generations only when both identities match, while an
authoritative connection switch adopts that connection's projection regardless
of its numeric generation.
On window initialization, an eligible signed-in subscription with a missing
catalog gets one background restoration attempt through
`POST /session-model-capabilities`. This read-only route accepts only the strict
`load_session_model_capabilities` payload, reuses its app handler, and shares
the state-read disconnect and shutdown cancellation lifecycle. It never acquires
the foreground command slot or broadcasts command-state updates. The client
coalesces pending reads for the same Profile revision and auth generation and
uses the existing causal state merge without locking the composer or Session
navigation. If navigation changed the response's target Session, one passive
state read obtains the current runtime projection. It restores same-account
capability evidence for Settings and the composer without saving the Profile,
changing the Session selection, or applying a new Draft model collection.
Failures retain unverified evidence without blocking ordinary UI operations;
the composer model selector or Settings' Load Models can retry explicitly.
Ordinary `/chat` and `/state` hydration remains passive; the restored catalog
is still modal-only and auth-generation scoped.
Failure reconciliation cannot promote a stale durable cache. Conservative
fallback values remain `unverified`; only known
policy, explicit discovery metadata, or a manual override may make the preview
authoritative.

### Profile and Session model state

Profile state has three deliberate boundaries: incomplete `DraftProfile` values
enter through settings commands, only validated `SavedProfile` values reach
storage, and generation plus the active UI summary consume one materialized
`RuntimeProfile`. Each representation retains the same `direct-api` or
`oauth-subscription` discriminant. Model discovery uses the Draft connection
gate and therefore does not require a Profile name or selected model. Secrets
enumeration returns only Direct API keys; OAuth credentials stay inside private
Profile-ID/provider tuple storage.

A Session's model selection stores only `profileId`, `model`, and an optional
`reasoningEffort` override. It does not duplicate connection settings, generation
parameters, capabilities, hosted-tool policy, Extra Body, or credentials. At send
admission, the active saved Profile supplies those values and the selected model
is materialized and validated as one `RuntimeProfile`. A selection from another
Profile or a model removed from that Profile falls back to the active Profile's
default model.
Restoring, selecting, creating, deleting, or archiving a Session can change the
active Session. After the successful command releases its UI lock, a missing
subscription catalog triggers the existing background capability read. The
saved effort therefore becomes selectable once catalog evidence confirms that
the active model supports it; request coalescing and auth-generation guards are
unchanged.

## Adding a model protocol

A new wire protocol requires a new `ModelTransport` implementation and a valid
family/mode branch in `registry.ts`. Keep model-name matching in
`capabilities.ts`; transports must make decisions from the resolved capabilities,
not model names. Add request-capture and multi-step replay tests for the new
transport before changing the registry.

## Adding a Live action

1. Add one descriptor to `src/agent/action-schema.ts`; it derives the action
   type, tool JSON schema, strict runtime parser, and model example together.
2. Add its confirmation summary, protected-action classification, and
   action-to-observation routing in `src/agent/actions.ts`.
3. Implement target binding, preflight fingerprints, and execution in `src/live/`.
4. Add focused parsing, schema, confirmation, execution, and state-drift/recovery
   tests for the action's observable behavior.
5. Run the required [verification](DEVELOPMENT.md#verification).

### Targeted Live observations

`inspect_device` accepts up to seven `additionalDevices` alongside the first
device. Each selector has its own track, device and pagination fields. Each
device receives at most `floor(100 / deviceCount)` parameters per call.
`inspect_mixer` accepts up to seven `additionalTracks` using the same track
selectors, including Return and Main. Each omitted track uses the Session
target independently.

Live parameter inspections and `inspect_device_parameter_artifact` take the
union of case-insensitive `parameterNames` fragments and zero-based
`parameterRanges` specified by `offset` and `limit`. The result keeps each
matching parameter once in device order, with its original index. Live
`parameterOffset` and snapshot `offset` count matches. Value-item pages are
independent. Snapshot pages hold up to 64 parameters. Live and snapshot writes
both validate distinct indexes, exact parameter names and raw value bounds
against the target before applying changes.

In `inspect_midi_clip`, the top-level `startBeat` locates an Arrangement Clip.
`noteFilter.startBeat` and `noteFilter.endBeat` select Clip-relative note onsets
from the first boundary up to, but excluding, the second. `minPitch` and
`maxPitch` are inclusive. Positions in the report are one-based ordinals in the
complete Clip ordered by onset and pitch. `noteOffset` counts matches.

### Target identity and structural edits

When actions in one `apply_live_actions` call depend on a track that is renamed
or created earlier in that call, express the dependency with top-level
`targets`, creator `ref`, and consumer `trackRef`. Top-level targets and every
name-based action target bind to existing SDK handles. Existing Scenes, Cue
Points, Devices and their parents, Rack Chains, Clips, Clip Slots, Take Lanes, mixer
parameters, and Live sample sources are bound per action as well. Current-request
audio sources instead bind their exact send-scoped locator and immutable
attachment reference. Execution uses those bindings directly, so an earlier
delete or insertion cannot make a later index/path resolve to a different object.
Creating, replacing, or deleting Session Slot content invalidates that Slot's
pre-bound Clip and SampleSource dependencies, so the binder rejects any later
consumer in the same plan before confirmation and requires a staged inspection.
Main Arrangement Clip creation likewise invalidates only existing Clips in the
creation range that Live can replace or truncate. Exact named MIDI reuse and
Clip targets outside that range remain valid; Take Lane creation keeps its
separate empty-range rule. Two SDK Clip creations in one main Arrangement lane
must have non-overlapping ranges; an omitted audio duration keeps the potentially
affected range open because the SDK derives it from the sample at execution.
Replacing an existing Simpler Sample likewise invalidates only that old Sample
source; later actions that depend on the unchanged Simpler remain valid.
Deleting a Track likewise invalidates its complete group-descendant tree; a later
bound Track target or Live SampleSource from that tree is rejected before
confirmation, while unrelated Tracks remain valid in the same plan.
A creator `ref` never
binds to a same-name existing track: execution always creates a new track and
binds the returned handle for later actions. Preflight revalidates existing
handles inside the extension-activation-wide mutation queue after confirmation.
All dialogs opened by that activation share the queue. Do not infer aliases from
display-name changes. Use staged apply/inspect/apply calls when later actions
require state only Live can return.

Regular Track targets use an unambiguous `trackName`. Return targets use the
role-relative zero-based index plus an optional current-name guard; Main uses its
unique role plus an optional name guard. Return and Main targets still bind and
revalidate opaque Track handles. They are accepted only by device-chain actions,
exact device parameter or device duplicate/delete actions, and exact Track or
Rack Chain mixer parameter actions. Their observations and Session-scope restoration enumerate
the separate Song collections without treating them as regular Tracks or reading
regular-only Clip, Take Lane, Arm, group, or structural state.

Scene creation, duplication, and deletion shift Session View row indexes. The
validator therefore rejects a structural Scene edit followed in the same plan
by a Scene-index target, Session Clip Slot target, or Session audio source. This
is staged explicitly: apply the structural edit, inspect the resulting Session
View, then submit the index-dependent work. Prebinding a prior Slot and silently
using it after an insertion would authorize a different sequential meaning.

### MIDI authoring and transforms

Whole-Clip main Arrangement-lane MIDI authoring uses `create_midi_clip` and
accepts 0-4096 notes per action. An empty named Clip is the staging anchor for
longer work. Newly authored notes use `[0, durationBeats]`. Reusing a Clip
requires its start marker and first playback pass to map this complete section
directly; incompatible playback geometry uses the normal replacement policy.
Arrangement, Session and Take Lane paths share this reuse decision.
With `requireEmpty: true`, Arrangement MIDI creation requires the selected
main lane or Take Lane to be empty throughout `[startBeat, startBeat + durationBeats)`.
Live supplies absolute Clip start and end beats. Adjacent Clips can share an
endpoint. Binding and preflight reject every overlap,
including an exact named match. Execution rechecks the bound destination after
reservation and before the SDK call. Each setter checks the returned Clip's
identity, placement, timing, name and notes and the continued absence of other
overlapping Clips. A final read verifies the requested content. A lost SDK reply
keeps the Apply open. The agent requires a fresh Set observation and user
reconciliation before further changes, including after the Session reopens.
An explicit `requireEmpty: false` and an omitted field share the historical
ordinary creation identity during recovery.
`replace_midi_clip_segment` then targets that exact arrangement Clip by track,
name, and start beat. Existing note times and segment ranges use Clip source
beats, independent of Arrangement position and playback markers. Each segment
removes only overlapping notes, preserves non-overlapping notes, and sorts the
result deterministically. Overlap checks use the bound Clip handle so different
track locators cannot bypass them. Preflight fingerprints the full current Clip
and execution rechecks the source range before assigning notes.
Every note must state its velocity explicitly; validation never invents a hidden
musical default.

Deterministic whole-Clip MIDI transforms target exactly one Arrangement or
Session MIDI Clip. The action binding captures the Clip handle before
confirmation, preflight fingerprints every current note, and execution applies
transpose, start quantization, velocity scaling, or beat shifting locally. A
transform writes the complete resulting note set only after validation. Pitch
and velocity edits preserve existing source timing, including hidden notes.
Timing edits use the source extent defined by the end marker, active loop end
and stored note ends; the visible Arrangement duration does not truncate that
extent. Invalid output performs no mutation. Optional SDK note fields are
preserved unchanged.

Each preflight pass evaluates deterministic MIDI edits in plan order against
temporary note state keyed by the bound Clip handle. Whole-Clip and segment
replacement, transforms, and relevant Clip properties advance that state before
later edits are checked. A known invalid result rejects the plan before approval
or mutation, independently of whether a preview can be displayed. Drift
fingerprints still describe the observed Live state. Actions that recreate a
Clip require a fresh observation before a later action can target its replacement.

### Take Lane Clip creation

`create_midi_clip` and `create_arrangement_audio_clip` can target an existing
Take Lane with its zero-based lane index and an optional current-name guard.
Omitting the locator selects the main Arrangement lane. `inspect_take_lane`
resolves the same guarded locator and pages exact Clip names, types, starts, durations, and MIDI note counts so the model can
inspect every relevant range before proposing a write. Preflight binds the
Track, Take Lane, any exact reusable named MIDI
Clip, and the audio SampleSource before confirmation, then fingerprints the
lane handle and name, the exact reusable MIDI Clip when present, and the audio
SampleSource again inside the mutation queue. The requested range is separately
rechecked for overlap; unrelated Clip changes elsewhere in the lane do not
invalidate confirmation. MIDI creation requires a MIDI Track; audio creation
requires an Audio Track and an explicit duration when it targets a Take Lane.

Take Lane creation uses only an empty requested range. A named MIDI Clip with
the exact name, start, and duration can be updated idempotently when `requireEmpty` is omitted or false, without
calling the SDK creation method. Other overlap is rejected because the SDK does
not define a safe replacement contract for Take Lane creation. Multiple writes
to one bound lane in a plan must also have non-overlapping ranges. Creating a
lane and then writing it requires separate apply, inspect, and apply calls.
MIDI and Audio Clip writes require their corresponding content scopes.
Take Lane MIDI is limited to one whole-Clip creation or exact named update of
at most 4096 notes. Segment replacement and deterministic MIDI transforms keep
their existing main Arrangement or Session Clip locators.

### Audio analysis and SDK limits

`analyze_audio_clip` is a client-executed read-only observation. It resolves one
Arrangement Audio Clip on an Audio Track and refuses same-track overlap in the
Clip beat range. The SDK `Resources.renderPreFxAudio` service renders that range
to its extension temp directory using Live's configured Record File Type. Live
Smith opens a supported returned WAV without following symlinks, validates one
stable bounded regular-file snapshot, streams
PCM or IEEE-float samples with cancellation and cooperative yielding, and
returns path-free sample peak, RMS, crest factor, per-channel DC offset,
maximum absolute channel DC offset, silent-frame ratio at a 0.001 amplitude
threshold, and clipped-sample metrics. These are pre-effects track statistics,
not realtime monitoring or integrated LUFS. The Track, Clip, audible-content
settings, beat range, and overlap isolation are snapshotted before rendering
and revalidated afterward; the summary uses only the verified snapshot. An AIFF
render is rejected because the current bounded parser and model input contract
accept WAV but do not transcode host files. Live Smith closes the verified file
handle but does not unlink the pathname afterward because the
beta SDK exposes no atomic handle-based cleanup contract; pathname lifecycle
therefore remains with the SDK temp directory.

`read_arrangement_audio` reuses the same isolated Arrangement Clip resolution,
range render, overlap check, cancellation, and post-render state revalidation.
It is exposed only when the runtime has tools plus verified audio input and the
active protocol can carry audio after a client tool result. The rendered WAV is
requested with explicit Arrangement start/end beats. The actual WAV is checked
against the ordinary per-file duration and byte
limits and the combined request quota. Its bytes are bound to the text tool
result only in the current in-memory agent transcript; trace events and Session
history persist no base64 or local path. OpenAI Chat serializes the complete
tool-result batch before a synthetic untrusted user audio part. The subscription
backend places a
reference in its transcript and sends the bytes as a separate audio input.
OpenAI Responses and Anthropic Messages do not expose the tool and reject any
such part defensively. The render is pre-effects Arrangement audio and excludes
the track device chain, sends, and master mix. The SDK has no equivalent render
for Session View Clips or Take Lanes.

The beta SDK render call has no cancellation parameter. Live Smith cancels the
caller's wait immediately, but keeps the unresolved host render and any returned
temp-file consumption as owner of an activation-scoped queue. Later renders wait
for that work to settle instead of accumulating orphan SDK work or racing a
reused temp path. Waiting callers remain independently cancellable.

The [current Extensions SDK](DEVELOPMENT.md#prerequisites) exposes no Automation
Envelope object or automation-point editing API. Live Smith can set parameter
values directly. Envelope editing remains outside the action and observation
contracts.

### Device and sample operations

The Extensions SDK accepts an exact built-in name through
`insertDevice`, but exposes no Browser, installed-device catalog, list, or
search API, and its insertion failure callback carries no host detail. The
agent therefore must not present a bundled name list as current-host truth.
Rejected insertions are runtime evidence: the persisted partial result names the
failed action, but does not prove that the device name is unavailable. The model
re-inspects the target and continues only with missing work using a changed name,
placement, or target only when observed evidence supports that repair. Repeating
an insertion is a literal request for another instance; the executor never
silently reuses a same-name device. Single parameter writes resolve by exact
observed name after case/whitespace normalization. Bulk parameter writes bind
observed indexes, exact names and parameter handles, allowing duplicate names
without guessing. Ordered bulk actions inherit only verified values written by
earlier actions in the same plan; unrelated changes still invalidate execution.

Rack Chains use the existing Track plus Rack `devicePath` locator followed by a
zero-based Chain index. `inspect_rack_chain` makes empty Chains observable and
returns direct device indexes and paths, a Drum receiving note when present,
and exact Chain Volume, Panning, and Send parameters. Preflight binds the Rack,
Chain, and target mixer parameter handles; `insert_chain_device` also consumes
the bound Chain instead of resolving its index again during execution.

`create_rack_chain` appends one empty Chain to an existing non-Drum
`RackDevice`. Append-only creation preserves existing Chain indexes. The new
Chain does not exist at plan admission, so later work uses an explicit
apply/inspect/apply stage. A plan creates at most one Chain per Rack locator so
its replay identity remains unambiguous after a later partial failure. Drum Rack
creation uses `configure_drum_pad`, which owns receiving-note uniqueness and
composite partial completion. The SDK exposes no Chain name, delete, duplicate,
move, zone, routing, activator, or selection API. Live Smith leaves these
operations to Live.

Drum Pad configuration also has explicit intent. Filling an empty pad refuses to
overwrite a chain that already contains devices. Replacing a sample requires an
exact observed Simpler path and changes only that Simpler, preserving the rest
of the Rack chain. Both replacement forms are protected actions: Manual and
Low Risk require explicit confirmation, while Accept Everything approves
them automatically without bypassing the remaining safety checks.
Sample confirmations show the complete observed source locator, including an
Arrangement start beat and a Simpler path/index. Session audio creation is
explicitly create-or-replace: a source, Warp, or loop mismatch deletes the
existing slot Clip before recreating it with the requested settings.

The model never executes arbitrary JavaScript or unrestricted filesystem/API
operations.

## Sessions and safety

### Scope identity and lifecycle

Sessions are isolated by an activation-scoped project key and the selected Live
object's opaque SDK handle ID. Track, clip, device, and other object scopes stay
distinct even when their action target also retains an owning track; display
labels never determine session identity. Because the beta SDK exposes no stable
Set identifier across activation, historical object names are presented only as
reference labels and never as evidence that two objects are the same. All
unarchived prior-activation Sessions with retained content
remain visible in the Sessions pane. A Session whose scope kind matches the
current opening scope may use Continue here; this does not match names or infer
identity. The command sends only the Session ID,
and `restore_session` atomically binds the history to the current server-owned
handle while preserving the first binding as `originScope`. Rename, archive,
unarchive, and delete operate on current or historical Sessions. `archivedAt`
and `activeSkillIds` are optional additive fields. `approvalMode` is also
optional for backward compatibility; a missing value resolves to `manual`,
while new Sessions initialize `manual`. Existing Session files require
no migration. `editScopes` is likewise additive: missing metadata resolves to all
supported categories, while an empty list is read-only. New Sessions initialize
every current category. Present scope lists must contain distinct,
supported values; malformed persisted permissions fail validation rather than
falling back to All. Deleting a Session removes these settings with the same
metadata record.
Live object availability is independent of Session availability. Send and manual
compaction preserve the saved conversation when the original object or opening
selection cannot be resolved. `app/context/session-context.ts` supplies a shared
unavailable-context summary and an empty default target. Explicitly addressed
Live observations and actions retain their ordinary validation and authorization
boundaries. Availability resolution never automatically rebinds the Session by
name or current selection.
The dialog reserves an active Session ID before the first message, but opening
a scope or choosing New Session does not persist an untouched empty Session.
The storage module shares these transient records across dialogs for the same
canonical storage directory. Session reads include them, so Approval mode, model
selection, Skills, attachments, and Send keep using the same ID. An explicit
metadata change, archive/restore, or the first event, attachment, MIDI artifact,
or interactive tool write persists that Session under the existing storage transaction.
Unrelated transient records
are never included in the write. A confirmed saved record supersedes its
in-memory reservation, including after an uncertain commit. The persisted
Session format is unchanged. New and renamed titles are limited to 80 Unicode
code points. Older longer titles remain readable through a bounded projection
and are repaired naturally by the next Session write.

Opening a scope reserves one only when no current unarchived Session already
matches that exact project and scope identity. Default resolution and explicit
New Session creation share a process-wide project-and-scope creation fence, so
concurrent dialogs cannot both
win the same find-or-create race. New Session reuses the current candidate first,
then the newest matching candidate, only when its current state is
pristine: blank title, no origin/archive marker, no model choice or creative
brief, no non-default Approval mode, unrestricted Edit Scope, no active Skills, no events, no
attachments, audio jobs, MIDI or interactive tool content, and no active or queued send. Content absence is
rechecked under the candidate's Session mutation fence, and the final decision
rejects any Session operation queued behind that check. Approval and Edit Scope
writes share a separate
candidate-intent fence so they remain writable during a send without racing
Session reuse. Any current non-default state makes an empty conversation distinct
and preserves it. No navigation or close path implicitly deletes a Session, because
another dialog can still own local draft or running state for that ID;
untouched transient records do not become saved history.
Each open dialog also holds process-local claims for the Sessions it has used.
Automatic empty-Session reuse skips a candidate claimed by another dialog,
because that dialog may own an unsent draft or paused Queue that is intentionally
absent from storage. The claim lasts until that dialog closes; explicit Session
selection may still join a claimed Session.

Current and History lists keep Sessions with a title, creative brief, events,
attachments, audio jobs, MIDI artifacts, or window-local
draft/queued/running work. The current dialog also keeps every
Session that has been active in that dialog, so an untouched empty Session remains
reachable after switching until the dialog closes. With search cleared, unvisited
empty Sessions stay hidden, and a new dialog does not inherit the prior dialog's
visibility. Explicitly archived Sessions remain visible for management. Track identity, timestamps, and
permission or model settings do not count as conversation content.
The app derives `ChatSessionSummary.hasContent` and `lastMessageAt` under the
storage transaction; these are UI metadata and are never persisted.
`ChatSessionSummary.contextLabel` exposes the bound object's name in the current
project as a separate display field. The active Session and composer context share
one observation. Other Sessions resolve only the name. Historical and unavailable
objects use the persisted `scope.label`. The field follows the bridge's causal rules
for merging state. The Session title, binding identity and metadata modification
time remain independent.
`lastMessageAt` comes from saved user/assistant events. Displayed activity time
is the later of that timestamp and the Session's metadata `updatedAt`; metadata
revision ordering retains its existing meaning. MIDI content reads do not reacquire
the transaction held by the state snapshot. Unreadable content remains visible
instead of being assumed empty. The complete Session membership stays in bridge
state because the client uses missing IDs to reconcile deleted Sessions and
their local drafts. Only list rendering and bulk selection omit inactive empty
records; hiding them never deletes or rewrites their saved data.

### Session context, concurrency, and Approval

Session search is an authenticated read-only bridge operation over the same local
Session collection exposed by Current, History and Archived. It matches each
Session's displayed name (`title || scope.label`) and saved user/assistant text,
returning one bounded excerpt per matching
Session with an optional message reference. Results are sorted by activity and
paginated after matching; the UI preserves that order within Current, History
and Archived, including range selection.
Unreadable histories are counted, and deleted Session IDs are removed before
delivery. Results use the same activity time as Session timestamps, including
historical messages without rewriting their Session metadata. A name match
remains available when its history cannot be read. Search uses Session summaries
and matches literal substrings against the stored user and assistant text projection.
The browser owns query, pagination
and cancellation, validates each response against its query receipt, and retains
the existing list's navigation and mutation boundaries.
The client combines message timestamps from events and authoritative snapshots
by retaining the latest confirmed value, independently of metadata revisions.
Committed chat messages from foreground or background Sessions, peer Session
invalidations and successful event-stream recovery invalidate active searches.
Input composition defers these refreshes until composition ends, even if the
query text is unchanged. Active-message tracking excludes tool and reasoning
events; generic peer invalidations still refresh search because their payload
does not identify which Session fields changed.

Bulk Skill disable submits a remove-one-Skill intent for each confirmed Session.
The server filters the current saved selection inside its Session/storage
mutation boundary, preserving unrelated concurrent additions or removals.

The Live context observer produces both the detailed summary and a structured
presentation for the same resolved interaction. `ChatDialogState.liveContext`
is a Session-owned display projection: it records availability, object kind,
opening-selection provenance, and only verified Arrangement beat positions.
It is not persisted, does not contain SDK handles, and never authorizes a write.
The bridge client validates this projection and reconciles it with the active
Session and context summary under the same causal ownership rules. Missing or
mismatched context cannot leave another Session's target visible in the composer.
There is no global selection subscription; refreshing an opening selection
re-observes its original handles and range.

The Context overview uses `liveContext` to show the name and type of the object bound
to the current Session, the selection range and availability. When the target is
available, **Observed details (original text)** expands to show the full observation
summary. The model and the interface use separate messages when the target becomes
unavailable.

The context strip opens the existing Inspector without replacing the current draft
or selecting a task mode. Direct requests use the same Session conversation and
Send admission. The Scope read-only shortcut uses the existing explicit
`set_session_edit_scopes` command with an empty list.

Concurrency boundaries have distinct ownership:

| Boundary | Scope | Responsibility |
| --- | --- | --- |
| Storage transaction | Canonical storage directory | Serialize durable settings, Session, event, attachment, and Skill mutations. |
| Session mutation fence | Storage directory and Session ID | Hold one Session's send, Skill activation, and lifecycle boundary through reconciliation. |
| Attachment mutation fence | Storage directory and Session ID | Serialize uploads, pending-file deletion, and admission of attachment snapshots for Send and Steer. Lifecycle operations acquire the Session fence first. |
| OAuth auth/send fence | Canonical storage directory and Profile ID | Keep one editable connection lifecycle coherent with its sends while tracking pending login, activity, and generations per provider. |
| Live mutation queue | Extension activation | Execute one validated Live plan at a time across dialogs, including request-audio import and revalidation after import. |

These are in-process coordination boundaries, not locks between independent
Extension Host processes. Different Sessions may observe and plan in parallel;
the Live mutation queue serializes their writes. Session Approval changes have
their own intent fence and remain available during a send as described below.

Model context is independent of the visible history window. It uses the complete
uncompacted user/assistant history plus
provider-neutral text records of Tool calls, Tool results, and Apply results, or
the latest persisted compaction checkpoint followed by that same newer tail.
Historical activity is labelled untrusted and potentially stale, never restores
opaque provider replay state or binary Tool output, and requires a fresh Live
observation before mutation. A checkpoint's position in the event log is its
boundary; a later checkpoint never reimports raw events already represented by
an older one. The separate recovery projection still uses the latest 12 persisted
Apply results, rejected tool inputs, and errors (at most 12,000 characters).
Recovery records never gain instruction authority. The bridge permits one
active send per Session while different Sessions may observe and plan in
parallel. A process-wide lease keyed by normalized storage directory and
Session ID spans exact Session lookup, attachment consumption, the provider/tool
loop, all trace/error persistence, and the final authoritative state snapshot.
Skill activation and Session rename/archive/unarchive/delete use the same
Session lease. Pending-file upload/deletion uses the separate short attachment
fence; lifecycle operations acquire both in Session-then-attachment order, so
another dialog cannot delete a Session and then have a running send recreate its
event log. A send never falls back to another Session when its requested ID is
missing. Waiting operations recheck cancellation immediately after acquiring
the lease. A committed event, attachment, Skill activation, or lifecycle change
invalidates peer modal state for that Session. The peer bridge records the
invalidation revision before admitting another Send. Different Sessions still
overlap. Within one modal, Profile and model-discovery writes are locked in both
the dialog and bridge while any send is active. A peer Profile mutation may
commit after request assembly; the running request retains its admitted
request-start snapshot. The active
Session's Approval mode and Edit Scope selectors are exceptions: they remain
writable during a send and are read again from that Session before each new Apply
decision. A committed change is broadcast to other open dialogs for the same
storage directory. Manual requests user
approval for every plan; an explicit sound-choice click supplies that approval
through its validated presentation event. Low Risk automatically approves only plans outside the protected
action set. Accept Everything automatically approves every authorized, validated
plan, including deletes and replacement writes within Edit Scope. An automatic decision persists a
distinct `apply_auto_approved` Session event with the selected mode; this
records the approval source without claiming that Live grouped the plan into a
single Undo entry. Accept Everything changes approval only and cannot bypass
Edit Scope, observation, action-schema validation, preflight, the process-wide mutation
queue, cancellation, or target/state-drift revalidation. Profile,
RuntimeProfile, attachment, and Skill state remain the request-start snapshot.

Committed Session events, attachments, metadata, and lifecycle changes publish
a storage-scoped invalidation to peer dialogs. A peer marks that Session stale
before its SSE refresh begins. `/state?sessionId=...` reads that exact target
while holding its mutation fence, without changing the modal's selected
Session. An inactive Session does not claim full-content coverage from the
currently selected Session; its refresh waits until it is selected, while an
automatic background Send remains fail closed. Unknown storage outcomes publish
the same invalidation because the mutation may already have committed.

The Send JSON contract remains only `prompt` and `sessionId`. The bundled client
adds separate decimal headers for the latest authoritative global state it has
applied and the latest full-content state applied for the target Session. A
bridge compares both acknowledgements with its required revisions before
entering the agent flow and rechecks after the Profile and Skill snapshot. A
409 response, a generated state response, or a lost response never clears the
requirement; only a later request carrying sufficient acknowledgements can pass.
Full state advances target-Session coverage only when that Session is the
state's `activeSessionId`, although an authoritative summary may prove that a
deleted or archived target is no longer sendable.

### Chat drafts

The active Session snapshot includes the local message and brief draft when
persistent storage is available. The client checkpoints pending edits in the
tab's session storage and coalesces writes to `/session-draft`. The host
validates the project and Session under the storage transaction and compares
the expected revision before replacing the draft. Replaying an identical
write returns the existing revision. If a receipt is lost, the client checks
the Session snapshot before writing different text or clearing the draft.
It adopts a newer revision only when the saved content matches the unconfirmed
write. The tab keeps that write alongside any newer edits across reloads.
Archiving waits for the target Session's pending writes and stops on a save
failure or revision conflict.

SQLite stores drafts separately from conversation events and the saved creative
brief. The draft participates in Session visibility, storage accounting and
deletion. Restoring text is local to the composer and brief editor. Sending,
editing an earlier turn and publishing a brief retain their own handlers.

### Session creative brief

`AgentSession.creativeBrief` is optional private Session metadata, bounded to
8,000 Unicode code points. Missing historical metadata resolves to an empty
brief. A nonblank brief counts as retained content and prevents automatic reuse
of a pristine Session. New Sessions do not copy it from another Session or a
Profile.

The `set_session_creative_brief` command accepts only the Session ID, new text,
and expected saved text. The Session mutation fence and storage transaction
serialize its compare-and-set update; cancellation is checked before persistence.
A mismatch returns a conflict without changing storage. Committed and uncertain
writes publish the existing storage-scoped Session invalidation. Browser command
responses own only the target Session's brief and update timestamp, while each
window retains its separate per-Session draft. Explicit conflict review updates
the draft's base; only Save submits the replacement. Saving waits for active
requests to finish, while local editing remains available during generation.

Each admitted request carries the saved brief separately from conversation
history through the provider-neutral request builder. Automatic and manual
compaction receive the same brief; their checkpoints never replace it. The
next send reads the same saved brief when the Session selects another model.
Current Live facts remain observational context and do not update the brief.
`propose_creative_brief` has no storage or configuration write callback. It emits
a bounded tool result containing the suggested text and its saved base. The
Session editor validates that result and loads it into a draft only on explicit
review; accepting it still uses the same compare-and-set Save command.

### Session Edit Scope

Older Session files may contain the retired `writeBoundary` field. The storage
reader accepts and omits that field from current Session records without rewriting
files on read. A subsequent explicit Session metadata write saves the canonical
format without it. Saved category Edit Scope and Approval remain unchanged; the
retired field does not create a hidden runtime restriction.

The independent categories are `midi`, `audio`, `devices`, `mixer`, and
`structure`; their user-facing meanings are described in
[Editing and approvals](USER_GUIDE.md#editing-and-approvals). Scope metadata
is distinct from `ConversationScope`, which identifies a Session's context and
does not authorize writes or restrict reads to a particular track.

`live/action-permissions.ts` exhaustively maps action contracts to write scopes.
Generic Clip actions use the actual bound MIDI or Audio Clip type, not an action
or object name. Session Clip replacement includes any occupied slot's existing
content category. Whole-track deletion and duplication include mixer state,
devices, Arrangement and Session Clips, Take Lanes, and grouped descendants.
Scene operations inspect the bound Scene's current row. Range clearing checks
the actual overlapping Arrangement Clips; an empty range remains a no-op. Sample
sources are reads and do not grant or require write permission for the source.
Unidentified dynamic targets fail closed and require inspection or staged work.

A new Rack Chain requires both `devices` and `mixer`, because creation adds a
device container with its own mixer. Duplicating or deleting a Rack that owns
Chains also requires both categories. Drum Pad filling adds `mixer` only when it
must create a new Drum Chain; editing an existing pad does not claim a mixer
write. Exact Chain mixer parameter changes require only `mixer`.

The `devices` scope includes instruments and effects. The beta SDK exposes
neither a reliable general device-category field nor a catalog for classifying
an insertion in advance. Authorization therefore uses the shared category.

The app reads authoritative Session permissions before each model turn, the
complete plan's confirmation boundary, and queued execution. Each request
subscribes to committed scope changes before its first refresh. A local event
generation prevents an older in-flight read from replacing a newer committed
policy. The final Live-state check happens after asynchronous policy refresh;
scope assertions after that check and before each action are synchronous, so
authorization adds no disk await between the drift guard and a Live mutation.
The subscription updates later actions when another dialog commits permissions
during an SDK await. Like the mutation queue, this live synchronization is
in-process; direct file edits are picked up by the next authoritative refresh.
An unknown commit immediately invalidates running requests' authorization before
readback begins. Readback publishes recovered permissions while holding the same
Session intent fence; if it also fails, requests stay unauthorized until a
successful refresh or committed update restores their permissions.

Instructions inform the model of the saved policy, but enforcement remains
outside the model. A denial before any actual mutation produces an
explicit tool result without creating an unfinished-operation ledger. If
permissions are narrowed after an action completes, remaining forbidden work
stops and the normal partial-recovery ledger preserves completed mutations.
Permission changes do not roll back changes or interrupt the middle of an SDK
action. Only the explicit `set_session_edit_scopes` Session command changes the
scope; Send, Skills, model tool arguments, and confirmation cannot broaden it.

### Queued follow-ups

Composer control commands use one fixed registry and parser. They are recognized
only when `/` is the first character; unknown commands and invalid arguments stay
in the draft and never fall through to `/send`. `/steer <message>` and
`/queue <message>` select the existing active-send path explicitly and send their
argument as an ordinary request when the Session is idle. Their active-send
forms use that Send's already admitted runtime context, while their idle forms
retain the ordinary Profile and auth admission gates. A failed idle submission
keeps the transport prompt in recovery while restoring the exact Slash source
draft to an untouched composer. `/clear` invokes the
existing `new_session` command, so the previous Session is retained and an old
background send remains bound to it. `/compact [instructions]` invokes the strict
`compact_session` Session command and never creates a user event. Skill and Slash
completion share one accessible listbox, while `$skill` mentions remain ordinary
prompt content. The active-send button remains Stop; Enter submits follow-ups and
control commands, while Cmd/Ctrl+Enter remains an alias. Shift- or Alt-modified
Enter stays a line break even when combined with a send modifier. Repeated keydown
events cannot submit a completed suggestion or resubmit a composer draft. The
composer tracks the input-method composition lifecycle and checks both
`isComposing` and the IME-processing key code 229 before interpreting keyboard
shortcuts. This includes confirmation keys delivered after `compositionend` with
`isComposing: false`; they remain native and cannot select a completion, submit,
queue, steer, or execute a control command. Composition end or blur releases the
lifecycle state, and the next ordinary Enter is not delayed by a cooldown. A
running manual compaction also owns the Stop control. Stop is correlated to the
exact command ID and requests cancellation; it cannot abort a different or later
command. The bridge retains a bounded set of recently admitted or pre-stopped
command IDs and rejects reuse, so a delayed Stop cannot cross command generations.

The composer has one follow-up dispatcher and one running control, Stop. Its
persisted global default is Queue. A Queue submission is captured in a
Session-scoped, window-local FIFO and is not appended to the event log early.
After the current send reaches a terminal state, the next item starts through the
ordinary `/send` path with its own send ID. It therefore reacquires the Session
lease and snapshots the then-current Profile, auth generation, capabilities,
Skills, attachments, history, recovery ledger, and Approval state. Stop
terminates only the running send; a queued next turn starts after that terminal
barrier. Queue promotion is
retried whenever a command, attachment operation, or Skill operation releases
its blocker. A pending Close decision is also a promotion barrier. Any turn that
is definitely not persisted, including the original
send, is reinserted at a paused FIFO head; a promoted turn with an unknown
outcome uses the same recovery slot. An original turn with an unknown outcome
also pauses its queued tail, without duplicating the uncertain original prompt.
If a promoted turn is confirmed persisted, only its remaining tail is paused;
the current head is never duplicated. A paused recovery does not count as
runnable work for Profile, Skill, or attachment repair, but it remains owned by
the window and included in Close warnings.
Composer value and revision are captured at send start and refreshed when a
Queue submission consumes the current draft.
The failed text therefore refills only an untouched empty composer, while any
newer draft is preserved. A restored recovery draft, or an explicit edit of its
paused item, remains associated with that item's queue identity. Send consumes
that exact head even when its text has been edited; it never submits both the
edited version and the old original. Consuming the draft as a Slash command or
explicitly editing a historical message ends that recovery-edit association
without dropping the paused item. If the user instead sends the preserved newer
draft, that deliberate
turn runs first and then resumes the retained head; a failure of the newer turn
reinserts it ahead of the retained work. No recovery path silently discards a
queued prompt or lets a later command pump skip the failed original. A typed
unavailable-Session terminal state cancels the shifted item and remaining FIFO
with a visible count even when refreshed state is
unavailable; prompts are never moved to another Session. Opening the Close
confirmation suspends every queue pump. Cancel resumes eligible work; acceptance
keeps promotion suspended while the window closes and discards pending items
without creating user events.
Changing the default affects the next submission immediately and never
reclassifies an item already queued or submitted.
The default is global and carries a monotonic decimal revision, so any
authoritative response may advance it without letting an older response roll it
back. This revisioned global reconciliation is independent of Session snapshot
ownership.

Foreground command, attachment, Skill, and explicit state reconciliation use
their full sendable `sessions` list to reconcile window-local follow-up
ownership. A background send terminal owns only its target Session metadata,
activity, Queue, recovery, and composer provenance; it never treats unrelated
Sessions missing from its older snapshot as deleted. If that target is
authoritatively deleted or archived, target-scoped reconciliation removes or
moves only that record.

### Bridge publications and authoritative receipts

Tool results carry an optional persisted `outcome`: `success`, `failed`,
`unknown` or `stopped`. New Agent and manual tool paths record the known outcome
independently of loop continuation. Storage and browser validators accept it only
on tool results. The timeline uses this field directly; historical results with
no reliable outcome remain readable and display as unconfirmed. Existing Apply
operation metadata retains its own lifecycle.

Apply proposal metadata optionally carries the validated `AgentPlan` snapshot,
including ordered actions and declared target references. Agent, MIDI import,
and parameter-application paths persist this snapshot before approval. Storage
and browser boundaries validate it with the canonical plan validator. The
timeline uses it for per-action parameter disclosures in Manual and automatic
approval histories; older proposals retain their text summaries. These snapshots
are presentation data, while execution continues to use the admitted runtime
plan, preflight bindings, Edit Scope checks, and mutation queue.
Manual confirmation publications also carry this plan for direct MIDI and
parameter commands. Chat history and command approval share the ordered action
renderer; confirmation replies contain only the opaque confirmation ID and
approval decision.

`agent-flow.ts` produces an unversioned domain state. At the WebView boundary,
each runtime bridge stamps every full `ChatBridgeState` exactly once with its own
monotonic decimal publication revision; the matching HTTP and WebSocket payload share
that identity. A full state also carries the publication revision captured
before its asynchronous request work as `bridgeStateCoveredThroughRevision`.
Read-only `/state` captures its cut after waiting for the requesting view’s pending
command, attachment, and navigation handlers and before building the snapshot; mutation
responses retain their request cut. Other views can read committed state while a peer
command waits for approval.
That cut, not the later publication identity, says which projection patches the
snapshot is guaranteed to include. Incremental WebSocket patches that change the
client-held projection carry revisions from the same local sequence, including
reconnect replays. The sequence is neither persisted nor compared across runtimes
and is not a storage freshness clock: an async snapshot can finish after a newer
patch. Mutable patches are skipped only when the current full-state cut already
covers them. Confirmation state is processed by its exact ID and generation.
The bridge publishes revisioned `send_activity` ownership at admission and
before each active Send's reconnect replay. Pages adopt only known Sessions
and newer, non-retired owners; transient model output cannot establish Send
ownership. A competing local Send retains its own outcome and draft recovery
before reconnecting to the admitted peer. Peer command activity and pending
approval remain deferred while a local command outcome is pending; terminal
or replacement activity invalidates the deferred approval.

`/events` uses the existing `ws` library to upgrade the connection to WebSocket. The
handshake requires exact matches for the loopback Host, Origin and bridge token.
HTTP requests continue to carry Send, commands, confirmations and Stop. The upgraded
event connection runs independently of the browser's regular HTTP connection pool.
Each text message carries an array of events. Initial replay and subsequent events
share one ordered writer. Any message from the client closes the event connection.
A write that reaches Node's high-water mark is already accepted; the writer waits
for `drain` and queues subsequent frames. Pending work is limited to 4 MiB and
4096 frames per client, with a 15-second drain deadline. Overflow or a stalled
socket retires only that client. One large accepted snapshot or initial replay
can drain without being treated as a failed connection. Closing a connection
releases its queue, timer and listeners.

WebSocket reconnection alone is not treated as recovery: the client blocks new
work until one authoritative full state is validated for the current connection.
Disconnect, timeout and page disposal cancel the old read; its late response
cannot apply state, settle Sends or release queued work. A recovery read has a
15-second deadline. Transport errors and HTTP 408, 429 and 5xx responses receive
up to three retries after 500, 1000 and 2000 milliseconds. Invalid state and other
HTTP failures remain blocked. After recovery fails, **Retry connection** starts a
new read sequence without resubmitting commands or prompts. Page restoration
opens a fresh stream and reconciles state. A recovered snapshot also settles
completed Sends whose HTTP and terminal WebSocket deliveries were both lost.
Durable steering correlation is represented in both incremental and full-state
Session-event projections, so either one can reconcile an unresolved steer. The
client runs every authoritative HTTP/WebSocket state through one complete wire
decoder, including nested Session, Profile, model, auth, attachment, and
activity records. State-change and terminal envelopes are decoded before a
revision is consumed, a request is settled, or a projection is mutated. A
successful or failed JSON HTTP response is also decoded against its endpoint's
exact envelope before it can settle a command, Send, Steer, confirmation, or
Stop; Stop additionally requires the echoed send ID to match the request.
A contradictory unknown command outcome or mismatched Stop response is treated
as response loss and enters authoritative reconciliation instead of mutating UI.
A target-only background merge advances
the publication identity but not the dialog-wide cut; it records coverage only
for the target fields it actually adopted. Approval and activity projections
keep per-Session frontiers so a fuller snapshot may supersede an earlier patch
without claiming coverage for fields that the client preserved. Patches that change Session
activity carry the exact status and message written by the bridge; the client
does not invent a second activity projection for confirmations or steering.
Confirmation and steering HTTP acknowledgements echo the same revision and
activity as their WebSocket publication, so either delivery path is idempotent and a
later response cannot erase a newer visible status. A point HTTP receipt advances
only the observed publication identity and its named projection frontier; it
never advances the dialog-wide snapshot cut. An acknowledgement without an
activity projection leaves the current canonical activity unchanged. An exact
confirmation-resolution WebSocket also completes the matching in-flight UI decision;
after an HTTP transport loss, the client waits a bounded interval for that
authoritative event before falling back to Stop reconciliation. A different,
later confirmation for the same send is also authoritative forward progress:
it releases the prior wait before presenting the new decision. Every
confirmation carries a safe-integer generation that increases without gaps
within its active
send and is shared by its request, resolution WebSocket, and HTTP receipt. The client
keeps only the highest resolved generation on the attempt, so an older same-ID
reconnect replay cannot restore a completed or steering-superseded decision and
the replay guard uses constant space. Queue entries have a separate logical
`queueId`; every actual `/send` invocation allocates a fresh transport
correlation ID, so a delayed terminal from a failed attempt cannot match its
retry.

### Conversation history and message actions

The active Session snapshot includes the latest 100 persisted events at most.
`/session-events` loads up to 100 events in insertion order before or after a
cursor, or around an exact event ID for search navigation. Pages are scoped to
the Session and its history identity. The client discards stale responses after
a view change, merges contiguous pages and deduplicates by event ID. Paging keeps
message focus and scroll position. Saved attachment metadata, the latest brief
proposal and the compaction marker have separate projections. Active approvals
remain actionable independently of the visible history page.

Copy writes the original message text through the browser clipboard API, with
a temporary document-selection fallback for embedded webviews. It does not copy
speaker labels, UI controls, or private attachment paths. Unchanged message DOM
nodes remain mounted across timeline updates so selection, keyboard focus, and
copy feedback survive. Focus on a transient reasoning disclosure transfers only
to its next matching durable event; an intervening durable event or new
reasoning draft expires that handoff before a later Send can claim it. Entry
motion is limited to new messages in the visible Session, not history navigation,
persistence reconciliation, or each stream delta.
Assistant replies and activity use the full conversation content width; only
user bubbles retain a narrower maximum. Initial latest-message positioning waits
for a non-zero timeline layout and the next animation frame. That one-time
intent ends after positioning, a Session change, or user scroll interaction;
there is no scroll-triggered history loading or continuous layout polling.

A message edit belongs to one Session's composer. Selecting a user message
preserves the prior draft for cancellation. The Send body stays limited to
`prompt` and `sessionId`. The optional `X-Live-Smith-Message-Edit` header
identifies the user event and the last event observed when editing began.
The host checks both against that Session before preparing model context and
again when committing the replacement. Context starts at the most recent
checkpoint before the selected message.

The append transaction marks the selected event and all later events as
superseded, rotates the history ID, updates counts and appends the replacement
with a fresh receipt. Failed admission leaves the existing conversation intact.
The streamed user event identifies the replaced event so each window can drop
the old tail before rendering the new reply. The next state snapshot resets
paging against the new history ID. Live recovery, previously consumed files
and saved artifacts retain their original records across edits.

Historical text that resembles a composer command is restored with the idle
`/queue` wrapper so resending preserves the literal message. Previously sent
attachments remain in the Session library. A revised message sends only its
current draft attachments.

### Transient model turns and context usage

Transient model output uses a separate per-send `modelTurnEpoch`, not the
bridge publication revision. A physical provider retry advances the epoch and
atomically restores the assistant, visible-reasoning, and in-flight search
projection checkpoint captured before that logical request; this preserves any
earlier output-limit continuation prefix while discarding only the failed
attempt. A terminal hosted-search event removes its ID from both the active
projection and that checkpoint because durable progress cannot be rolled back.
Replanning or accepting a complete turn advances the epoch and clears the prior
transient projection. Every new `/events` connection receives one
exact `model_turn_state` snapshot for each active, non-stopped send before any
open confirmation is replayed. That snapshot carries the current draft, bounded
search map, progress text, and highest resolved confirmation generation. Its
context-usage field is tri-state: absent before this send accepts a model turn,
an exact pair after an accepted turn with authoritative usage, and `null` after
an accepted turn without it. Absence preserves the Session's prior window-local
value; `null` explicitly clears it. The
reconnectable assistant draft is independently limited to 1 MiB of cumulative
UTF-8 bytes. The client replaces same-epoch transient state atomically, rejects
lower epochs, and uses the confirmation frontier plus each request's generation
to prevent a resolved or steering-superseded decision from reopening.
Background Sessions retain their own projection until selected.

Context utilization is scoped to the latest accepted model turn, including
hosted-tool continuations and excluding output-limit fragments. A transport
attaches it only when both provider-reported used tokens and
an authoritative context-window size are available. Direct API and OAuth
protocol adapters normalize terminal protocol usage when their model metadata
or the selected model's explicit local context setting supplies the denominator.
Output-limit continuations, reconnect attempts, and
turns superseded by Steer do not advance the meter. The bridge keeps the value
for active-send recovery, while the WebView retains the latest value per Session
for that window. A newly started send preserves the prior value until its first
accepted turn; an accepted turn without authoritative usage clears it and
renders unavailable. It is not persisted in Session history and is not a
traffic or billing accumulator. Missing evidence renders as unavailable rather
than zero or an estimated percentage.

Before each ordinary sampling request, the app compares a provider-neutral
estimate of the assembled request with the selected model's compaction threshold.
After an accepted provider turn, its exact usage is the baseline and only the
estimated newer context is added. Binary wire encodings and duplicate opaque
replay state are not treated as text tokens. The explicit threshold is used when
present; otherwise a known context window defaults to 90%. The active model and
connection summarize the current history with tools and visible deltas disabled,
so Direct API and every OAuth subscription backend share one behavior without a
provider-specific compact endpoint. A later large Tool result can trigger another
checkpoint in the same send. A successful checkpoint is persisted before
in-memory history is replaced, clears the stale exact meter, and the next ordinary
accepted turn restores an exact value. A failed summary writes no checkpoint and
does not silently discard history. The manual `compact_session` command acquires
the same Session mutation boundary and saved Profile/model/OAuth requester as a
Send, but disables tools and appends only a compaction event. Its optional
instructions add one-time preservation priorities without becoming a user turn.
Manual and automatic compaction both receive the admitted global Custom
Instructions and Session creative brief.
A new manual checkpoint requires conversation activity after the latest
checkpoint, so repeated `/compact` commands cannot accumulate empty checkpoint
markers. Model reconnect notices for a manual checkpoint use command-correlated,
transient WebSocket updates. They are neither Session activity nor durable state and are
not replayed after reconnect. Stop is definitive only while cancellation is
observed before checkpoint persistence begins. Once the checkpoint append starts,
an acknowledged durable commit wins; an indeterminate commit continues through
the existing unknown-outcome state reconciliation path.

`model_turn_state` is an ephemeral recovery snapshot: it neither advances the
dialog-wide state cut nor claims durable Session history. The bridge does not
retain an WebSocket event log, accept a durable cursor, or replay arbitrary missed
frames. Durable events and command outcomes still converge through their
existing Session/state reconciliation paths. The EventSource connection error
is only a status overlay; opening the replacement stream reveals the latest
underlying state, Profile gate, command, Queue, Stop, or restored per-send
progress instead of overwriting it.

### Causal field ownership

Send, command, attachment, and Skill attempts capture a
causal baseline for all Session records, the active Session identity and its
events, pending attachments, the Live context projection, and per-Session
activity. Direct responses and response-loss `/state` reconciliation both carry
that original baseline. A response arriving after a newer command, terminal, or
approval event uses a three-way merge, so it keeps newer fields and keyed list
entries while accepting non-conflicting changes committed by the response
instead of trusting cross-connection arrival order. Persisted events are
immutable and merge by ID only within the same active-Session projection; a
Session switch adopts the new projection as a whole. A conflicting duplicate
keeps the already observed entry. A Send owns its active Live context projection:
`contextSummary`, structured `liveContext`, and `sessionContinueTarget`. It may initialize
its target title only
while that field still matches the attempt baseline; a later explicit rename
wins. It also owns consumed attachment IDs, context, and activity.
Other full-state responses adopt that projection when its current fields still
match their causal baseline, and preserve the current projection when it has moved
ahead independently.
Rename/approval/Skill commands own only their named Session fields, but a
baseline-later patch for the same field still wins. Archive/delete own target
activity removal; restore/unarchive do not. An explicit
restore/archive/unarchive/delete command owns its target's collection move. An
unavailable-Session terminal owns its target's authoritative remove or move. If
the target is still visible, it also owns the fallback active selection and that
Session's projection; a background failure does not. Target fields and unrelated
Session membership still use the same baseline merge. Its pending unavailable
marker is recomputed from each new authoritative state rather than surviving a
later target recovery. Removed
queued items contribute a structured
window-local canceled count. Separate cancellations aggregate, remain visible
beside foreground progress, and are not stored back as server state. Queues,
drafts, and visible state for valid foreground or peer Sessions remain intact.

### In-loop steering

An active send can additionally accept bounded text and attachment steering for
its exact bridge-owned send ID. The current send owner persists each steering
message as an ordinary user event before acknowledging it or adding it to model
context. Storage keeps a strict `(sendId, steerId, content SHA-256)` receipt
covering the prompt and ordered attachment IDs for idempotency and conflict
detection. The UI projection removes the storage-only
hash and exposes only a bounded `(sendId, steerId)` `steeringAck` on that same
user event. Receiving the event therefore persists the timeline item and
reconciles the matching steer atomically, even when the later HTTP response or
`steer_accepted` frame is lost. Terminal acknowledgement reconciliation reads
the authoritative target Session state, not the separately merged projection
for whichever Session is currently visible.
An exact retry returns the original event without rewriting the log, while a
receipt reused for different content fails closed. Mid-loop `$skill` text does
not load another Skill snapshot. Steering aborts only the current provider
call, discards its unaccepted partial output, and replans from the last
protocol-complete local context. If OpenAI Responses is between output-limit
continuation calls, the loop removes the entire unfinished continuation suffix,
including opaque provider state, before adding steering. Stop remains the
terminal cancellation path for the whole send.

Steered files pass the same extraction and capability checks as initial files,
within the active request's remaining attachment budgets. Rejected file admission
leaves the files pending and lets the active request continue. Accepted files
become typed user parts at the next safe boundary and remain in the durable
user event; audio references also join the request's audio sources.

A newly submitted steering message supersedes an open confirmation without
approving it. The loop checks again before each tool, after confirmation, inside
the mutation queue, after state revalidation, and between individual validated
Live actions. An action that already crossed its execution boundary is allowed
to finish; later actions in that plan are withheld and the completed results
enter the same partial-recovery ledger used by Stop and host failures. Confirmed
Live mutations enter one process-wide queue; after acquiring the queue lock,
each plan repeats its preflight immediately before execution.
Steering detected at the first per-action guard has no completed action and is
therefore a clean supersession, not a partial host failure; it closes the tool
call and replans without opening a recovery ledger. A guard reached after any
completed action retains the partial-recovery path.

### Loop limits and partial recovery

The ordinary chat loop uses a rolling 12-step no-progress window, a limit of
32 tool calls per model turn, and a three-attempt limit for an identical invalid
tool call. An excessive tool batch returns a regrouping result before any call
in that batch executes. Distinct validation errors can continue within the
progress window. Six host failures without an intervening Live mutation stop the request; an
actual mutation resets that counter.

Completed Live mutations, new distinct observations, and accepted steering
renew the rolling window. Successful no-ops and repeated identical observations
leave it unchanged. The first automatic observation after a particular failure
has its own progress key and can renew the window once. One send accepts at most
32 distinct steering IDs. Productive multi-stage work can continue while it
meets these progress and safety limits.

An active partial-recovery ledger accepts at most 5,120 completed-action digests.
The staged-work threshold preserves repair headroom for the historical
4,096-entry format. The persistence bound reserves room for one final plan's
known identities and identities discovered during partial execution, including
when that historical ledger is full. Admission checks capacity before execution.
`resolve_live_recovery` requires a trusted current-request recovery observation
and explicit user confirmation to keep completed changes and close the
unfinished operation. Every Approval mode uses this confirmation; resolving the
ledger leaves Live unchanged.

Host observation, preflight, and execution failures are classified separately
and returned for evidence-based recovery rather than being counted as malformed
arguments. Observation argument objects reject unknown fields and invalid
optional values instead of silently falling back to the selected object. Command and send WebSocket
events carry the initiating request's correlation ID, and Stop identifies its
target send, so delayed state, completion, error, or cancellation traffic cannot
affect a later operation. State reads that arrive during a command wait for the
entire command handler, including body parsing and unknown-outcome
reconciliation, before building their snapshot. Send failures report whether
the user event was already persisted: the UI restores only prompts that
definitely were not stored. Persisted, unknown, and HTTP-success fallback paths
remain busy until an authoritative state refresh succeeds. If Stop initially
reports a non-terminal send, the UI polls with the same send correlation ID and
refreshes state only after that send reaches terminal state.
After local Send validation, the timeline immediately projects the submitted
prompt from the in-memory send attempt as an ordinary user message. This local
projection has no Session event ID and is not durable history. The exact persisted
initial user event replaces it when the correlated Session event arrives, without
changing its visible presentation. A definitely
`not_persisted` outcome removes the projection and follows the existing draft
recovery rules, while an unknown outcome keeps it attached to the unresolved
send until authoritative reconciliation. Steering and queued follow-ups retain
their separate projections and cannot acknowledge this initial prompt.
If cancellation arrives after one or more irreversible execution operations,
including a project audio import or a Live action, their partial apply result is
persisted and published before cancellation propagates; later actions in the
plan are not executed. Recovery carries the number of fully completed plan
actions separately from preparation-operation results, so an import never makes
an unstarted action replay-protected. A simultaneous host failure remains a
partial failure rather than being converted into a successful cancellation result.
For a non-cancelled action failure, including a rejection of the first action,
the completed mutations and exact failed action are persisted as a recoverable
apply result before being returned to the model. The bounded loop immediately
refreshes the narrowest available current Live state (the affected track when
known, the exact device for parameter failures, otherwise song or Set state).
Another mutation is gated until that refresh or an equivalent explicit inspection
succeeds. A failed device or MIDI Clip refresh needs an unfiltered first page
covering the original request. Device batches share a smaller page budget, so
recovery uses a single device. The in-loop ledger rejects semantic resubmission
of actions already completed
by the failed plan, using resolved Live track identity so `trackRef` cannot be
changed to an equivalent `trackName` to bypass the guard. The model can therefore
propose only missing work without depending on a guessed device catalog.
Persisted Apply/rejected-tool/error recovery context is available on the next
send in the same Session, not only inside one in-memory loop. Partial Apply and
partial Stop events also persist a strict recovery ledger containing only
SHA-256 semantic action-identity digests. The next send hydrates that ledger to
reject an equivalent replay before confirmation. Creator actions retain a
canonical song-level identity before and after Live returns the created Track,
independent of the temporary `ref`. Successful intermediate repair Applies add
their completed identities to the still-active ledger. Only a final successful
repair plan that explicitly sets `resolvesPriorFailure` persists the cleared
state. `resolve_live_recovery` is the user-authorized exit when remaining steps
should be abandoned. Recovery loaded from an earlier request first requires a
successful `inspect_live_set`; a new partial failure may use its successful
automatic target refresh or a later matching recovery inspection. A mutating
intermediate repair invalidates that evidence and requires another
`inspect_live_set`, while a no-op does not. Rejection preserves the exact ledger;
confirmation persists the normal inactive recovery record without Undo or any
Live mutation.
If the inactive recovery event's commit or publication cannot be confirmed, the
request reports an unconfirmed outcome and invalidates Session state for an
authoritative reload; it does not guess whether the ledger remains active. A
host rejection with zero completed mutations is deliberately transient:
it still blocks a false success in the current loop, but it emits no persistent
replay ledger and a later successful alternative clears it without a model-owned
flag. Cross-request recovery therefore exists only when actual Live side effects
need replay protection. Tool-free completion prose remains subordinate to an
active unresolved failure. The same invalid tool error still
stops at the configured repeated-error limit. If the result cannot be persisted,
the failure remains fatal so the model can never retry without knowing what
already changed. Device parameter values outside the freshly observed range are
rejected rather than silently clamped after confirmation.

### Window host lifetime

Request tool resources have one cleanup owner from the first external resource
acquisition through later initialization, event persistence and execution. Once
the complete tool registry is available it owns that cleanup; earlier setup
failures still release the admitted Plugin connections.

`createAgentRuntime` owns the shared authenticated loopback HTTP/WebSocket bridge,
subscriptions, Provider resources and tasks. Opening a page creates a separate view.
The view closure owns the current Session, status hints, tool catalog, Session claims
and Plugin App instances. Each view also has its own model discovery catalog, OAuth
drafts and sign-in owner. Disposing of the view clears temporary authentication data.
Views share the underlying backend manager and the locks for Profile, provider and
authentication generations. The shared runtime owns Session data, Send, operations
awaiting approval, Stop, storage locks and the Live write queue.

`viewId` selects the view through the `X-Live-Smith-View-Id` HTTP header and the
`/events` query parameter. The bridge's authentication rules apply. Send still takes
`{ prompt, sessionId }`, and Session commands keep their own fields. `POST /view-session`
selects or creates a Session while commands and operations awaiting approval on other
pages can continue. Selecting an existing Session reads a consistent snapshot. A Send
already in progress stays bound to its original Session.

Committing shared data notifies the other views. For each view, the bridge tracks the
latest global and Session invalidations from other views. It checks that the view has
covered both revisions when admitting a Send and again after reading the request
snapshot. The initiating view reconciles its state from its own operation response.
Other views each fetch a full snapshot for their current selection from `/state`.
When a command finishes, the initiating page's state supplies shared fields according
to which operation owns them. Other pages retain their selections and display caches.

Each `GET /chat` creates a separate document view. The optional `sessionId` in the
page URL restores a valid, unarchived Session in the current project. A malformed
Session ID returns a request error. A missing Session, one from another project or an
archived Session triggers the default Session selection rules.

In the system browser, the client updates the URL as the current Session changes.
Refreshing or duplicating the page creates a new owner and restores that selection.
Native windows and Live dialogs keep the initial document URL authorized by the host
and switch Sessions through view requests. Only the page configuration, HTTP header
and event connection carry `viewId`. The `/chat` query accepts `token` and `sessionId`.
After a brief disconnection, the same document reconnects to its own view.

Once the last event connection closes and all in-flight requests finish, the bridge
retains the view for five minutes before releasing its claims, Plugin Apps and display
caches. Active Send requests and requests awaiting approval retain their view resources
until they finish. Shared Session and task data persist. `runAgentFlow` owns
the modal wrapper and closes that runtime when `showModalDialog` returns.
`window-hosts.ts` retains one browser runtime per Extension activation and launches
its exact tokenized URL through the loopback-enabled system browser opener. An
opening failure retires newly created resources and reports a URL-free host error.

The saved `interfaceMode` preference defaults to `modal` for historical settings;
its decimal revision orders command responses and peer publications. The document's
host capability is fixed when created, so changing the preference only affects
future invocations. Browser documents hide the modal Close control.

In `native` mode, `window-hosts.ts` starts a separate chat runtime for each window.
On macOS, `runtime/native-chat-window.ts` launches the bundled `Live Smith.app`. The
app loads the same chat page in a nonmodal AppKit window with a nonpersistent
WKWebView. Main-frame navigation and the native messaging bridge are restricted to
the local `/chat` URL and token specified at launch. The bridge accepts messages only
from the main frame. The app reports `ready` once the chat close handler is available.
If the user closes the window or quits the app before then, the native app sends
`cancelled`. The host waits for the process to exit and cleanup to finish before
throwing `NativeChatCancelledError`. The controller then ends the open request
normally. If the native app is unavailable or fails to launch, the controller opens
a modal dialog in Live with access to preferences.

`runtime/native-app.ts` extracts the native chat and Suno verification apps into a
private directory under `environment.tempDirectory` using the Extension Host's file
access permissions.

If the Extension Host is running when the window closes, it releases the chat runtime
and removes the temporary app bundle. If the Extension Host exits unexpectedly, the
native app quits when its process pipe closes or it detects a change of parent
process. The host may exit before it can clean up the temporary app bundle and any
unclaimed file copies prepared for dragging. Cleanup depends on the host staying
alive and covers only the current run.

Live modal dialogs and native windows use `requestClose` to confirm closure. It checks
in-flight operations, queued messages and draft owners, including drafts from other
Sessions and write-only credential inputs. Once native chat is ready, system requests
to close the window or quit the app follow the same process. The current page
flushes pending chat draft writes before making the close decision. Unsubmitted
credential inputs and queued follow-ups stay local to the page.

Repeated browser invocations with the same Set, object and exact selection reuse
the runtime. Each newly opened page starts from the invocation Session; existing
pages retain their own Session selections. A different invocation retires an idle
runtime; a busy runtime rejects that change until its work finishes or is stopped.
A subsequent modal invocation owns a separate runtime without cancelling browser
work. A changed SDK Song handle retires the old browser runtime on the next invocation.
The SDK exposes no Extension deactivation hook; otherwise the retained runtime
lasts for the Extension process. `close` remains idempotent and owns resource cleanup.

A persisted `pagehide` suspends preview reads and media playback while retaining
cached-page views. `pageshow` resumes preview loading; final page destruction
disposes the views. Reconnection restores the bridge without leaving retained
MIDI cards bound to disposed resources.

Disconnecting browser HTTP/WebSocket connections does not cancel admitted sends or pending
confirmations. Reopening replays authoritative activity, transient model output and
pending confirmation state. The authenticated `command_activity` WebSocket projection
publishes the admitted command ID, optional Session ID and stopping flag, and
replays its current value before command confirmations. A terminal null clears
remote command ownership on reconnect. Its independent revision ordering rejects
stale activity; fresh pages consume the same command confirmation, progress,
terminal state and Stop protocol as the initiating page.
Stop and runtime shutdown still cancel work. Page-local
drafts and queued follow-ups are not durable background jobs.

ExtensionContext and the SDK Song handle establish the current project's identity.
Live can reuse the Song and Main Track handles when another `.als` file
opens. The SDK exposes neither a document generation nor load or close events.
When handles are reused, automatic project identity checks retain the previous identity. Earlier
grants and pending plans without a specific object binding may still apply. Object
preflight checks can detect invalid bindings. Operations such as creating tracks or
changing tempo require a separate project lifecycle signal to guarantee isolation
across Live Sets. Before switching projects, stop the current task. After switching,
restart the Extension so the new runtime binds to the new project.

The available SDK identity is captured before asynchronous opening and checked before exposing
the runtime. It is checked again at send admission, observation, preflight, queued mutation acquisition
and between executor actions; MIDI import consumes the same runtime guard.
Managed sample staging checks that authority immediately before importing into
the project and after recording the completed import. Arrangement-derived audio
carries an ephemeral authority callback through queued rendering, returned-byte
validation and provider dispatch. Persisted attachments and audio artifacts are
independent snapshots and retain their existing upload/resume semantics.

### Reconciliation and dialog shutdown

Command mutations whose follow-up state cannot be built use the same
unknown-outcome reconciliation path as uncertain storage commits. Closing the
modal or retiring its runtime aborts active work and
waits for send and command handlers to finish their terminal cleanup. Read-only
chat/state connections are destroyed instead, so an unresponsive state build
cannot prevent the modal flow from returning.

### Action diagnostics

Scene actions describe Session View structure: `sceneIndex` identifies the
target, `newName` is the desired name, and `sceneName` is only an optional exact
current-name guard. Arrangement section markers use Cue Points. Preflight and
post-failure recovery share one action-to-observation router: indexed Scene
requests page directly to the target, while a top-level Device selected by
`deviceIndex` uses the exact indexed Device inspection rather than an ambiguous
name-only tree lookup. Validation errors retain the action position and type and
give deterministic target-field repair guidance without rewriting model
arguments. Timeline details preserve a long first error line when its summary
must be truncated, and failed or partial Applies open by default, so the UI and
model both retain the complete diagnostic. Confirmation rows preserve the
validated plan's original order and action numbers; category headings may repeat
rather than reordering mutations before the user authorizes them.

### Strict bridge inputs and Stop

Bridge JSON inputs are strict route-specific contracts. The optional
`X-Live-Smith-Attachment-Ids` header selects up to four unique pending IDs for
Send or Steer. An explicit empty list selects no files; an omitted header keeps
legacy Send selection of all pending files and text-only Steer. Queue entries
retain their attachment references, excluding them from the next composer draft
until the entry is sent or restored for editing. Send accepts only
`prompt` and `sessionId`. Steer accepts the same two fields but requires the
exact active `X-Live-Smith-Send-Id` plus a unique
`X-Live-Smith-Steer-Id`; its prompt is limited to 64 KiB of UTF-8, with at most
eight unsettled and 32 total submissions per send. Same-ID retries are
idempotent only when their prompt and attachment selection are identical and do not supersede a later
confirmation again. The durable receipt remains authoritative after the send
leaves memory, so a terminal same-ID retry can return success only for the exact
original send, prompt, and attachment selection. If a storage commit and the receipt read are both
uncertain, `/steer` returns a prompt-free
`steeringOutcome: "unknown"`; the client retains the same ID. The authenticated
`/send-receipt` lookup verifies the exact prompt and ordered attachments against
persisted Send or Steer receipts across all pages. A matching receipt confirms
the message, and a confirmed absence permits retry. A conflict or unresolved read
keeps the pending identity. Send-owned Session activity carries the exact send ID.
Reconnect settles
a local attempt from `completed` state only when that ID matches, so an older
completed activity cannot terminate a newly submitted request. Until that
reconciliation, only the byte-identical guidance may retry
with the retained ID; edited Steer text and Queue submission cannot abandon the
possibly committed receipt. Queue starts another request through the unchanged
Send contract; its mode is never added to that body. The global-settings command
accepts `kind: "save_global_settings"` plus exactly one validated field:
`defaultFollowUpBehavior`, `showContextUsage`, `networkProxy`, `interfaceMode`,
`uiLanguage`, `integrationConnections`, `customInstructions`, or `sessionTabs`.
Session, Profile, and subscription-auth commands accept only their
command-specific fields; confirmation and Stop reject body fields they do not
own. Stop targets the exact send ID in its header. While that send is active it
returns `terminal: false`; after cleanup it returns `terminal: true` plus the
consumed `promptPersistence` classification (`persisted`, `not_persisted`, or
`unknown`) for that stopped send. The UI uses that classification before
recovering or advancing Queue work, and an explicit Stop intent remains sticky
if an automatic recovery poll was already running. A Send registers its
correlation ID before reading the request body, so Stop during a slow admission
prevents that request from starting and later reports `not_persisted`. Stop for
an ID that has not arrived yet leaves a bounded process-local tombstone; a later
Send with that ID is rejected, repeated Stop is stable, and correlation IDs are
never intentionally reusable. Once Stop is requested, non-durable stream
progress, deltas, searches, and confirmations
cannot reopen the send's terminal activity; a durable late Session event may
still publish, but it carries the stopped activity. If a Stop-first terminal
classification is `unknown` while the original Send response is outstanding,
the client waits up to the five-second reconciliation budget for a
definitive Send outcome before falling back to unknown recovery. JSON bodies
are bounded to 1 MiB before parsing, except for the MCP App resource-pagination
requests described above, whose budget accommodates opaque MCP cursors. User
Skill Markdown source is never a JSON field; it uses the separate authenticated
raw route described above.
