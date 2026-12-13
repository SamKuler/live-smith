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
| Score editor | The [score window](../src/app/score/windows.ts) opens a draft. The [score core](../src/score/editor.ts) applies notation edits. Publishing and linked edits bind parts to Live Clips. | [Score document](#乐谱文档与编辑内核) · [Part mapping](#批量发布到-live) · [Linked edits](#联动与撤销) |
| Interactive MIDI tool | [Tool windows](../src/app/tools/interactive-windows.ts) host a saved definition. The host owns execution, presets and saved results. | [Interactive tools](#交互式-midi-工具) · [Embedded scores](#工具内的乐谱工作副本) · [MIDI previews](#嵌入-midi-预览) |
| External MCP client | The [MCP service](../src/app/mcp/service.ts) authenticates the client and routes tool calls to its bound Session. | [MCP server](#对外-mcp-执行边界) · [Session Edit Scope](#session-edit-scope) · [Tool permissions](#mcp-tools-and-authority) |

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

## 乐谱文档与编辑内核

[文档修订](#文档修订与事务) · [标注](#标注与审阅备注) · [节奏与声部](#节奏与声部变换) · [MIDI 演奏](#midi-输入与演奏) · [排版](#分谱与页面布局) · [窗口](#独立乐谱窗口) · [发布](#批量发布到-live) · [联动](#联动与撤销)

`src/score/` 使用完整 MusicXML 文档保存音符、谱表、声部、歌词、奏法和外部扩展信息。
`xml.ts` 通过 xmldom 解析与序列化，`index.ts` 以 Fraction 建立精确节拍、移调和调弦索引。
小节内的谱号、移调和调弦按音乐时间对所有声部生效，同拍属性先于音符；下一小节继承音乐
时间上的最终状态，XML 中的声部排列顺序保持原样。
`index.ts` 的 `StaffSetup` 保存每个谱表的裸弦、变调夹、有效空弦及明确的备用角色，按实际乐谱时间独立继承。`staff-tuning.ts` 读取 capo 声明，并识别、书写清空继承调弦的处理指令。编辑索引统一使用裸弦加 capo 的结果，原生音符的实音继续由书写音高与移调确定。局部调弦和 capo 声明各自继承；无效 capo 使有效空弦未知，后续合法声明恢复。剪贴板临时来源直接索引有效空弦快照，保留微分音、未使用的越界弦值及未知槽位。`pitch-arithmetic.ts` 共用十进制有理数运算及合法的 MusicXML 十进制书写，索引、弦品转换和音高视图保持相同精度。MIDI 出口沿用各自的整数音高约束。

`staff-role-types.ts` 定义谱表角色的位置、检查结果与 `set-staff-role` 命令。`staff-role.ts` 在原生 MusicXML 的 `staff-details/staff-type` 查询和写入继承状态，窗口与模型共用编辑器入口。`regular`、`alternate`、`ossia` 和清除局部声明沿用普通编辑事务；工程视图先定位来源，再以来源作用域写入。同拍的定弦、变调夹和其他谱表声明保持各自归属，播放资格由现有 alternate 规则统一处理。

小谱表通过 MusicXML 的 `staff-size` 保存比例。每行分别跟踪普通尺寸和当前 ossia 尺寸，工程裁切和反复重入会带上恢复普通尺寸所需的上下文。`staff-engraving.ts` 在谱表的局部坐标系中缩放谱线、音头和符号。跨尺寸连线按两端各自的谱表定位。分页前按各行的实际高度计算间距和碰撞轮廓。连续视图、分页、导出和鼠标命中均使用同一套几何变换。

`instrument-change.ts` 将位置上的文字、乐器标识、MIDI Bank/Program、移调和谱号作为同一个可编辑标记写入 MusicXML。`instrument-change-read.ts` 负责识别这些声明与适用的乐器预设。记谱范围按小节和拍位确定，带偏移的演奏事件按生效时刻比较。编辑入口保留实音和音符身份，拒绝无法无损转换的附加数据。工程片段和独立分谱从来源的有效乐器恢复初始音色。裁切时保留换乐器声明的演奏身份，切片起点依次应用继承音色和新标记。纯八度移调与分谱覆写按各自的原生声明恢复。

`staff-tuning-types.ts` 定义位置寻址的调弦写入与查询。`staff-tuning-inspect.ts` 将工程总谱或命名分谱的显示位置映射到来源，读取空弦音名、变调夹及其原生声明状态。窗口、嵌入组件和模型共用该查询。宿主为窗口和组件核对草稿与修订，模型读取精确的乐谱版本。查询保持各视图独立。
`set-staff-tuning` 更新原生谱表的局部字段，保持音符实音及演奏绑定。工程按请求修订的显示位置定位来源，所有引用该来源的出现项随发布重新投影。同拍改宽和调弦重置界定弦槽的有效范围，变调夹独立继承。指法计算按谱表内的实际占弦和持续关系完成必要换弦。同批后续弦品输入读取该来源候选的当前调弦。多个出现项可合并对同一原生字段的等值请求，冲突使整批回滚。原文等值操作保持修订，MIDI/Clip 数据继续由现有来源所有者校验。

`clefs.ts` 从 G、F、C 与第 1 至第 5 线派生统一谱号目录。G2、F4、C3、C4 分别沿用 `treble`、`bass`、`alto`、`tenor`，其余线位使用 G3、F2 等代码。编辑 schema、原生声明索引、符号目录与属性表单共用该目录；`octaveChange` 独立接纳 0、±1、±2。省略时保留原声明，显式 0 清除普通八度元素，含扩展载荷的元素原位写入 0。`declaration-index.ts` 为谱号、调号和拍号建立位置与稳定身份，区分原生声明和显示补齐的上下文。`declaration-edit.ts` 与 `set-clef.ts` 共用结构事务，按分部、谱表、拍位更新或移动声明。
`instrument-definition.ts` 为每个谱表保存 `{ clef, octaveChange? }`，缺省八度为 0。私有预设保持 schemaVersion 1，保存与读取共用验证器；`part-template.ts` 在新建及添加分部时写入原生 `clef-octave-change`。乐器 `transpose` 单独决定书写音到实音的映射。谱号改变保持原音乐与演奏数据。

`meter-edit.ts` 在保持音乐绝对拍位及演奏端点的前提下重新划分小节，复用既有流移动、延音及来源残差逻辑。分组拍号、弱起和固定结构边界参与同一划分。工程别名按来源、分部、谱表和原节点共同校验，隐藏区间保持来源所有权。
`files.ts` 接纳 UTF-8、带 BOM 的 UTF-16，以及按首个 rootfile 读取的 MXL；压缩内容仅在
内存中展开，并由 adm-zip 检查完整性与解压大小。
工作文档统一使用 MusicXML 4.0，标准 partwise DOCTYPE 同步到该版本；内部子集、
自定义声明、注释与处理指令保留。导入原件独立保存原始字节。

### 文档修订与事务

持久叶谱 `ScoreDocument` 使用 `format: 'musicxml'`、`version: 2`、`revision`、`xml`、
`groups`、`bindings` 和 `defaults`。`groups` 保存 MIDI 与 Clip 演奏组，`bindings` 以组 ID
和组内来源 ID 标识音头的演奏来源，`defaults` 决定各分部新增音符的演奏组。新建乐谱和
标准 MusicXML 导入建立三个空数组。MIDI 导入与 Clip 捕获直接建立叶谱内的 `midi` 或 `clip` 组和对应的路由。
未绑定音符从 XML 生成演奏。

`leaf-transaction.ts` 同步计算完整编辑、粘贴和剪切候选，保留来源数据、反馈与输入修订。
`editor.ts` 独占已发布正文、文档视图、单调修订和完整撤销历史。初始化与写入返回 Promise；
候选的完整数据校验及 canonical XML 视图准备成功后，复查取消、所有者和基线修订，随后一次
交换正文、视图与历史。Undo/Redo 在准备成功后移动历史栈，无变化批次保留原修订及重做记录。
同步 snapshot、documentView、剪贴板准备和历史可用性始终读取完整已发布状态。叶显示直接
消费 canonical XML，MIDI 和 Live 输出能力分别在对应出口校验。
音高、弦品、歌词、奏法、休止符输入、和弦加音及删除经过同一批次入口；失败保留原文档。
持续音的编辑覆盖其延音片段，和弦首音移除时
保留声部游标跨度、符杠与连音组的编辑层。新音符使用独立身份，删除后的选择不能命中新音符。
有音高和 TAB 的 `insert-event`、`add-chord-note` 以及将休止符转为音符的 `set-pitch`、`set-tab`
接受目标分部的 `instrumentId`。输入与工具调用共用拍点上的可用乐器及继承规则。原位覆盖按谱表、声部和起始位置取值，
和弦加音按选中音头取值，跨小节的延音分段共享同一归属。工程投影将乐器 ID 和音符 ID 一同映回来源。
纯 MusicXML 的批量音高与弦品修改在非结构操作区间内固定持续音的片段身份，逐条读取
当前音高与调弦；结构编辑后重新解析关系。临时同音保持原逻辑目标，原有歧义仍触发整批回滚。
分部删除在每条命令时协调 XML 与来源事务，保留至少一个分部。`measure-timeline.ts` 以各部按顺序出现的 controlling 小节建立共同控制组，组内
non-controlling 小节按实际跨度累计，组内各部最大跨度连接下一共同锚点。原索引保留
分部局部坐标；共享时钟按 partId 与原 measureIndex 映射，并显式返回间隙及谱尾。
右小节线取后继左边界或当前控制组末端；音符、来源和局部游标保留自身内容端点。
多个零时长控制小节共享物理时刻时，结构位置继续携带原小节及控制组顺序。
分部删除以无声游标跨度保留共同锚点，迁移可承载的全谱速度、
拍号和反复边界。拍号按分部与谱表作用域检查，无法保留的作用域返回冲突。共享倚音
make-time 无等值幸存提供者且影响全谱时间线或幸存演奏控制时，需要独立的时间编辑。
尾部零时长小节无法在幸存分部继承的拍号下表达时，需要独立的小节或时间编辑。
来源绑定按音符身份清理，原 MIDI 控制与其他通道保留；分部局部坐标变化时重定位端点
残差，保持 MIDI 与 Clip 的实际演奏时间。单批命令共用一次修订与历史记录。

### 小节与局部拍号

`insert-measures.ts` 在参照分部的原小节边界插入全谱共同时间段；数字尾部位置使用
该部最后右小节线，省略边界时追加至完整乐谱末尾。`measure-structure.ts` 具体化必要
间隙并拆分其他分部中跨越共享插入点的原小节，返回延续片段的原音符身份。排版所需的
多个边界按原小节批量应用，共用同一结构拆分规则。
`measure-declarations.ts` 按音乐时间及谱表作用域读取完整有效声明；插入长度取边界左侧
拍号，首端取原起点，弱起保持其实际跨度。自由节拍要求明确有理数时长。插入区采用所选
谱表拍号，原后继恢复各谱表原生拍号；原小节标签、音符及标注身份继续保留。
合成小节继承有效谱号、调号、调弦与移调，仅写实际变化的拍号作用域；后继已有的作者
声明参与恢复。首端插入迁移可复用的原始初始设置并保留其 ID，原生异拍的必要恢复及
原小节内部变化保持在对应音乐位置。自动续写按当前时钟延长，各谱表保持自身记谱。

`meter-scope.ts` 区分谱表上的拍号和决定小节长度的时钟。原生 MusicXML 沿用未编号拍号及第一谱表拍号的声明顺序。`staff-meter.ts` 用带 `number` 的标准 `time` 表达局部拍号，通过 `live-smith-meter` 处理指令记录角色。编辑或移除原先承担时钟的第一行拍号时，原时值以隐藏拍号保留。索引、MIDI 和导入基线共用 `primaryTime` 读取时钟，声明编辑器只列出可定位的记谱对象。局部编辑沿用同一修订、撤销和分谱映射，跳过重分小节和演奏重建。

`live-smith-barlines` 处理指令保存独立划线选项与裁切起点在局部小节中的偏移。`staff-barlines.ts` 在共享时钟上按谱表累计有理数拍长，遇到该行的下一条有效拍号时重新起算。工程换拍保留独立行的拍号和声明身份，零时长小节按原节点定位。`staff-barline-engraving.ts` 仅在刻谱副本中拆分跨线音符和休止，命中结果回到原音符。
原左右反复边界随各自物理小节线保留，普通尾部终止线可移至新增末尾。控制组按编码
顺序配对，小节编号保留显示语义。单部分部从自身原点累计；多部首端缺控制原点时，
诊断定位具体分部与小节。

插入的来源事务分别捕获共享端点与分部局部端点。后侧来源移动两端，跨界持续来源延长
终点，边界结束的来源保持原终点；新延续片段绑定原来源。残差按实际来源增量与局部
坐标增量的差更新，同批后续时值编辑读取更新后的残差。纯 XML 延续使用实际 sound tie
条件，新段保留必要的音高、乐器、谱表、声部、TAB 和延音语义。记谱与演奏 offset 独立
映射，倚音保持主音或前侧供体归属，借时与 make-time 继续由共享播放时间算法解析。
插入反馈返回首个新增小节、所选谱表和请求中的声部；省略声部时使用 `1`，音符及标注
选择清空。UI、SDK 和模型操作共用领域编辑事务。公开命令和可信窗口的扩展命令从同一组编辑定义生成。

### 标注与审阅备注

叶谱与工程在顶层 `reviewComments` 保存审阅备注。备注引用原生书写音头与段内偏移、谱表时间区间或工程轨拍位。工程投影通过每次播放访问的持久出现项和原生小节覆盖区间计算屏幕标记。原生音乐事务跟踪音头保留关系和谱表时间移动。目标删除后，来源备注保存来源谱上的最后位置，出现项与工程轨备注保存工程投影中的最后位置。处理状态由备注实体的 `resolution` 保存，值为 `open` 或 `resolved`，持久化时省略 `open`。视图、模型页和版本对照明确输出两种状态，挂接与可见性沿用各自字段。`update-review-comment` 接纳正文、目标与处理状态中的至少一项，重复状态沿用原修订。正文、重挂、处理状态与音乐共用文档修订、撤销历史及产物哈希。备注单独变更仅使旧预览过期。完整 MusicXML 在工程、演奏或原生记谱载荷中保存备注。

`annotation-index.ts` 从同一 XML 派生歌词、文字、排练记号、力度、速度、和弦、连奏线与渐强渐弱的
检查结果，并保留方向容器和具体端点的归属。接纳时补齐持久 ID，定义与 IDREF 分别计数；
有歧义的标注保持可检查，变更需要唯一目标。读取索引可在浏览器运行，UUID 分配与
DOM 变更由宿主的 `annotation-xml.ts`、`annotations.ts` 和 `annotation-spans.ts` 执行。
同一 `direction-type` 的排练记号按文本段索引，首段的 `relative-x` 和 `relative-y` 定位整组。版本比较记录这两个排版属性，拍位仍由方向容器决定。

标注编辑与音符编辑共用 `SCORE_EDITS_SCHEMA`、修订检查和原子事务。歌词按实际文本段
编辑，叶对象与整个 direction 分别拥有修改和删除命令；未修改的格式、注释及扩展保留。
`symbol-types.ts`、`annotation-schema.ts`、`note-symbols.ts` 与 `paired-symbols.ts`承载音符标记、倚音、延音、八度线、踏板及小节导航的完整编辑合同。原生 ID 不可承载的 MusicXML 叶元素使用相邻处理指令保留身份，简单内容内部保持标准结构。自然与人工泛音沿用 technical/harmonic；记谱标记和实际演奏语义分别进入对应出口。
连奏线与渐强渐弱按 part、类型、number 和 XML 顺序解析，允许跨谱表及反向 XML 端点。
工程结构投影生成的记谱符号按可见宿主、出现项和音符片段分配稳定身份。`generatedSymbolIds` 随文档视图传入 `indexScoreView`，生成标记及含生成端点的跨度保留定位能力，`editableFields` 为空；属性表和删除菜单按生成标记的只读能力呈现。`sourceNode` 仅为真实原生符号提供写入地址。
明确配对和未解析端点删除用于修复有歧义的跨度。音符结构变化继续协调具体端点元素。
批量歌词命令 `flow-lyrics` 以谱表、声部、起音和明确来源定位，`lyric-flow.ts` 为窗口预览和宿主事务规划同一批原生歌词。各节按相同起点独立分配，替换检查既有整词和延长关系。`lyric-relations.ts` 为音符变换与刻谱配对显式端点。OSMD 实例按歌词宽度与终止音头的间距为起音预留横向空间，再按实际谱行绘制延长线；画布与图形导出使用同一实现。
纯标注批次保留 MIDI/Clip 演奏来源，来源事务在实际音符操作时创建。

`figured-bass.ts` 按 MusicXML 文档顺序将每列数字低音归入下一个普通起音。列内各行自上而下，列间时值按各自的 divisions 换算为精确拍数。延续线按实际起音时间、分部、谱表、声部、位置和行号配对。节选范围、音符变换与 `figured-bass-engraving.ts` 共用这组关系。跨小节时，`figured-bass-rhythm.ts` 把剩余时值分配给后续片段，保留延续线或用隐藏列定位下一次换数字的拍点。工程视图自动生成的延续列只读，编辑通过原列 ID 写回来源。

`harmony-symbol.ts` 用固定 English 语法的 `chord-symbol` 解析和弦文本。`commands.ts` 校验并保留公共 symbol 形状，`layout-pitch-edits.ts` 在音高转换前通过 `resolveHarmonyWrite` 展开为 root、kind、bass、degrees 和 kindText。内部 `replaceSpelling` 意图随投影、来源字段归并和最终写入传递，公共编辑 schema 仅接受原文本或结构输入。该适配器读取固定 4.0.0 包的内部修饰符字典，沿用解析器的 token 边界恢复显式低音级；检查其余修饰符的独立贡献时，通过各 token 的括号保留固定根音及角色边界，继续使用同一解析器。内部字典适配集中在此模块，Node 与浏览器构建共同验证。`harmony-kinds.ts` 定义 MusicXML kind 基底；alter/subtract 相对既有音级，add 相对 dominant 基准。输入的根音、低音拼写和后缀各自保存，完整后缀通过 kind@text 与 degree@print-object 配合显示。`none` 的占位根音在接纳与视图投影中保持原样。

`harmony-display.ts` 为检查结果和结构属性提供同一标签。numeral 的根音、变音与局部调号分别读取；原生转位文字、音级符号、括号和变音号参与标签拼写。已有和弦的属性草稿在该节点的副本上调用 `harmony-write.ts`，按与保存相同的字段归属读回显示值。文本提交按音乐结构和显示值共同判定变化，并将根音和低音的变音号置于输入拼写对应的默认右侧。结构性 kind/degree 修改清理过时后缀；根音、低音分别拥有各自的显示拼写，结构字段编辑保留原排印位置。音级更新先匹配保留音级的音乐值，再更新其原节点，保留该节点的属性、注释与扩展。其他和弦组、原生 ID 和 frame 继续保留。

`score/harmony-engraving.ts` 在 OSMD 图形构造前安装原生和弦容器和完整标签，使标签宽度、拍位、上下间距与选择身份参与同一刻谱流程。stack-degrees 控制单个和弦内各音级的纵向位置。多组和弦的 arrangement 决定原生标签各行的宽高、偏移和分隔线，省略时使用垂直排列。`harmony-anchors.ts` 收集最终排版 XML 中的和弦拍位；`spacing-anchors.ts` 在缺少带时值起音的位置加入隐藏休止与游标恢复，使 VexFlow 按精确拍位分配文字宽度。辅助节点只存在于交给刻谱引擎的临时 XML；规范文档、来源索引和保存文件保持原节点与时值。画布、保存版预览及 PDF/SVG 共用该流程。

现代功能和弦与绝对根音共用 `insert-annotation` / `update-annotation`。新建时 `numeral`、`root`、`symbol` 三选一；更新时 `chordIndex` 指定原生组，`numeral` 的各项可单独修改。数值音级与转位分别使用 `numeral-root` 和 `inversion`，显示拼写保存在各自的 `text` 属性。作者入口从实际来源的谱表与拍位查找带调式的传统调号，或使用组内的 `numeral-key`。书写／实音转换映射显式局部调与绝对低音，相对级数和转位沿用原值。重复出现项对同一来源和弦组共用明示的级数与转位拼写，转位文字要求相应原生节点存在。最终候选按组比较初始与最终音乐值，接受无调性旧谱的纯显示修改。旧式 `function` 保留在所属组。模型、MCP 与手工作者经同一 schema 和 XML writer 生成可编辑对象。

MusicXML 的 `frame` 与 `print-frame` 由整项 harmony 持有。多个 chord group、分谱和重复出现项共用原件的图字段；书写／实音转换只改和弦拼写。模型、MCP 和属性编辑使用同一命令，省略 `frame` 时保留图，`null` 移除图。刻谱器将 SVGuitar 的标准矢量图纳入 OSMD 标签边界、谱表天际线与同一个可选图组，按原生弦号和首品显示物理指位。

`cue-edit.ts` 通过记谱持续关系或演奏绑定身份切换完整提示音符。`note-ties.ts` 统一视觉延音与普通声音延音的结构；端点改动沿用路由等价检查。`playback-bindings.ts` 在输出时解析绑定来源的提示状态，保留原始 backing。提示倚音不参与播放借时与 make-time。MIDI 和新建 Live 音符投影省略提示音符的起止事件；关联 Clip 的派生候选保留音符身份和表达属性，使用 muted 静音。独立控制器事件继续走其实际路由。

`annotation-time.ts` 统一记谱位置与播放、监听位置。direction offset 默认只影响记谱，
显式 `sound="yes"` 才影响关联播放与监听；子 sound/listening 的 offset 各自优先。
同小节移动保留已有 sound/listening 时点，精度变化同步换算相关字段。原生 XML 的数字速度
沿用 metronome 推导，显式 sound tempo 优先；新建速度标记使用明确的播放偏移。
携带播放或监听信息的方向跨小节迁移须保持反复遍次归属，当前位置命令接纳同小节变更。

### 节奏与声部变换

`rhythm-edit.ts` 处理设置时值、定点输入和记谱分段。`rhythm-time.ts`、`rhythm-xml.ts`
分别负责精确时间与局部 XML 流改写，消费索引中的小节跨度、拍组、流游标与生效谱表数。
浏览器的 `score/rhythm-context.ts` 统一解析输入目标声部。切换分部或谱表时采用目标小节或谱表已有声部，空谱表分配分部内未使用的编号；同一谱表内保留显式声部选择。鼠标定位、吸附与键盘输入共用该规则。
编辑固定其他事件的起点，补齐休止并保留有效标注；跨小节持续音保持身份与延音关系。
时值单位调整同时换算相关 duration/offset，并恢复后续未编辑小节的继承单位。
完整、可解释的连音组按记谱成员和括线层级参与时间校验；跨组或无法定位保留标注的操作在提交前失败。
尾部输入通过相同共享边界构造器补齐分部间隙并按参照谱表的有效拍号扩谱。

`scale-rhythm` 按闭合选区最早的共享拍位缩放各成员起止点。窗口和叶事务共用 `rhythm-scale.ts` 的范围及碰撞规划。原生节点沿用分部小节尺和延音写回器，显式连音单位随时值一起变化。来源事务将书写端点各自的共享位移加到实际演奏端点，保留源路由、起止残差及独立控制事件。每条命令完成记谱与后备演奏写回后，候选按真实发音核对原播放遍次和裁切范围。原生音使用与 MIDI 导出相同的延音合并规则；绑定音使用当前来源的整数 tick 或 Clip 起释拍位，经同一导出投影叠加谱面表达偏移。混合来源与 SMF 导出共用目标分部路由解析，按实际起音读取默认轨道的端口前缀，并保留已占用的通道和录制音的通道分配次序。可听性、演奏端点和接收路由参与缩放校验，独立的 MIDI 编码限制由导出器检查。原生同音重叠继续使用带有相同控制事件的编码声道副本。

`retrograde-events` 使用相同的闭合选择和来源事务。所有选中声部在同一书写区间 [L,R) 反射持续音的两端。每个持续音内部的记谱片段正向迁移，完整连音组将原有起止标记分别迁至镜像边界；实际目标占位参与声部碰撞检查。工程通过出现项索引回到规范来源，裁切或多次放置的来源在来源视图中编辑。

`swap-voices` 由 `voice-exchange.ts` 解析明确的谱表集合与共享时钟上的半开书写范围，原位交换两个声部。完整音头、装饰音、显式休止和可确定归属的方向及 forward 保留原生节点；普通跨界休止与 forward 沿用精确时值分段，保持原 divisions 和总游标跨度。`voice-exchange-relations.ts` 在同时置换后的候选中核对延音边界、和弦归属、符杠、嵌套及隐式连音组、歌词、grace 借时和方向的有效上下文，关系改变时返回具体扩大范围提示。`voice-exchange-directions.ts` 按分部、谱表与声部建立有序方向锚点和上下文索引，同一方向载体的原生 direction-type 子节点保有书写锚点，已接管的端点和 Fine 使用各自关系；力度同时保有书写锚点和持续上下文。谱表归属汇总实际音符、显式 staff 及相连原生端点的证据；证据为空时，部分谱表编辑需要明确选择全部适用谱表。grace 与 Fine 沿用播放遍次、借时和末事件规划，比较每遍的出借身份、时值和演奏端点；直属小节与方向内的 sound 共用播放控制读取。既有局部 grace 限制仅在实际成员与依赖均未触及、候选前后完全相同时保留，共享 make-time 与 Fine 始终参与校验。固定表单票据持有私有原件与分析；每次预览验证候选后恢复私有原件，同值 input/change 共用该票据的结果。叶事务保留 MIDI/Clip backing，沿用一次 ScoreOwner 修订、撤销及重做。工程总谱通过 `wholeSourceVisit` 接纳完整唯一来源；重复和裁切通过显式来源视图编辑。窗口与工具共用同一个 Schema，临时表单持有原生书写选区票据，命名布局与音高视图继续只负责显示寻址。 录制绑定的音头继续参与书写关系校验，其实际起音归原录制来源。原生延音按来源分部继承录制 MIDI 通道；可编辑视图从最终谱面读取实际含 MusicXML tie 的音头，按可见 ID 回溯原生成员及其录制绑定或默认通道。工程拍号切出的延音片段共享原成员归属；裁切移除 tie 时，相应归属也退出视图。对可能相接且只有部分成员换声部的原生发声延音，预览和提交按实际遍次的端口、通道、键位、精确拍位与连线编号比较成员；这与书写连线的归属分别校验。

`voice-distribution.ts` 将和弦展开为完整音头，按分部、谱表和精确起音分组。`split-voices` 按实音从高到低分配声部，`merge-voices` 使用最长音符作为和弦的时值载体。`voice-distribution-time.ts` 复用小节重写和时值拼写，在谱表有效范围内处理休止和空拍。重排前后校验延音、装饰音、手动符杠、歌词和标记的归属，录音绑定沿用原始音符身份。

`split-staves` 和 `merge-staves` 将同一分部的音头分配到目标谱表和声部，沿用上述重写流程。`staff-distribution-selection.ts` 供界面与事务共同解析分界音和谱表范围。`staff-distribution.ts` 以起音处的有效移调换算书写音，并在每次演奏遍历中核对继承力度。与声部绑定的指示跟随完整的归属音符移动。录音上的谱表踏板由 `staff-recording-controls.ts` 比较改动前后的实际接收轨道、端口、通道、时间与事件顺序。

`transform-events` 以具体记谱片段为锚点，同时移动或复制完整选区。`event-transform.ts`
解析目标时位、乐器分部/谱表/声部映射、音程和整批 TAB 分弦，节奏规划分别记录源与目标
跨度，并在全部目标确定后处理占用、休止与和弦承载音。整组选区使用同一共享位移，
各目标分部独立映射到其局部位置；间隙具体化后重用同一计划。命令目标支持原小节位置
或显式 sharedAt，两种形式互斥。只读投影以 sharedAt 和具体间隙描述尚无原小节位置的
目标，音高推导与写入共同读取该位置的有效上下文。计量打击乐事件沿用相同时间流程；
其延音身份使用完整乐器集合，单一乐器的缺省引用与显式引用等价。
`rhythm-tuplets.ts` 以原始括线节点与记谱成员建立连音组父子关系，记录精确边界。跨小节延续同组身份。每层括线保留自身的实际与占用单位，音符的 time-modification 记录累计比例。移动和复制完整组按外层边界判断成员；组内录入按音符的累计比例确定时值。
复用目标组时由该组唯一持有边界；额外标注无法同时保留时，事务返回具体冲突。

`event-transform-xml.ts` 保留移动节点与完整复制子树，分别处理标准定义、引用及外来内容。
复制后的已知连线只包含选区内完整且唯一解析的关系，来源连线保持；外来命名空间的
不透明 payload 沿用原值。移动与复制共用来源 effect，前者保持来源身份，后者继承演奏属性
并分配新身份。返回选择以锚点对应的结果片段开头，游标使用该片段的目标位置。

### 剪贴板

`clipboard-fragment.ts` 从固定修订与选区提取独立片段，包含完整持续音、显式休止符、
必要的连音组与可完整解析的关系，锚点保留点击的记谱段。声明和引用在片段内重新定位，
演奏来源只携带所选音符。`clipboard-codec.ts` 使用版本前缀、DEFLATE 与 Base64 文本；
fflate 负责编码，pako 以有界输出检查流结束、截断和尾随数据。接纳同时检查文本预算、
解压后大小、结构与音乐语义。

`clipboard-instrument-routes.ts` 按实际演奏遍次取得选中音符的乐器。鼓件使用通道与键位，有音高的乐器使用起音时的音色及通道。
同一声明在不同起音上产生不同音色时，片段按有效设置分别保存。单个书写事件的各遍演奏须能用同一声明表达。
显式映射采用目标乐器。保留来源时，目标谱复用相同静态音色，通道冲突时重新分配。

`clipboard-paste.ts` 分别索引源与目标，复用节奏、音高、六线谱和关系处理。
`clipboard-cue.ts` 按原生谱表和覆盖小节分配独立声部，将复制音映射至目标分部已声明的乐器。新持续音的实际段 ID、原生提示音、主休止和来源文字在同一叶事务内提交。剪贴板和素材库共用检查与写入；工程显示落点按出现项定位后，在对应原生来源确认。
`clipboard-declarations.ts` 为全部目标映射建立一次声明计划，保留目标原有的隐式乐器含义。
`overwrite-intervals.ts` 按分部、谱表和声部计算实际记谱区间的补集，普通录入与粘贴通过 `overwrite-entry.ts` 复用同一裁切。连续的存活片段在逻辑持续音层重组，原起音／释音端保留表现残差，内部断点独立起音。提前检查和真实写入使用同一共享拍位映射，实际来源补写仍经 `sourceSegments` 追溯。
普通粘贴采用写出片段的区间并集，插入粘贴清开映射声部的新时间窗口。完整覆盖的独立目标连音组可在比例接纳前退休；兼容组复用原边界，存活父组及部分成员继续约束写入。标注、引用、载体和原目标关系按实际存活节点协调。
连音组复制在已接纳的写出段上证明完整覆盖和唯一端点对应，再统一处理源克隆与目标边界。
目标的地址和配对编号保持，来源的显式显示设置整组应用。来源未指定显示时沿用目标格式和显示槽，
数字、单位与附点按新的书写更新。直接复制与剪贴板复用引用保护；位置书签沿原元素名和序号定位，
显式 ID 引用保持对应地址。来源原件、未知作者内容和无法对应的关系继续受事务保护。
`source-sync.ts` 的节奏事务统一消费目标持续音与来源补写。外来片段持有自己的节点索引和持续音关系，同名 ID 也属于独立来源；它的复制效果交给粘贴工厂创建新组。目标原事件由同一事务拆分或退休，保留原件与未改变的控制事件。
粘贴分配新身份并一次提交；仅含音符的演奏组采用 `routing: 'part'`，使用目标分部的演奏
上下文。纯 MusicXML 音符继续由当前文档生成演奏。剪切、粘贴与普通编辑共用修订、保存
队列和撤销历史。

### MIDI 输入与演奏

`note-playback.ts` 将三种作者播放属性存入原生 `note/play/other-play`：`live-smith-muted`、`live-smith-probability`、`live-smith-velocity-deviation`。有效值依次取作者覆盖、Clip 原录制值及默认值。`set-note-playback` 省略的字段保持原样，`null` 恢复继承，明确的 `false`、`1` 和 `0` 保留为作者值。完整持续音成员与工程别名沿现有编辑事务归并；生成续段、删头迁移、覆写与复制粘贴保留字段归属。其他播放技法及其作用范围、链接和书签继续受保护。

已发布 Clip 回读按字段比较确认基线、当前投影和宿主观测，与音高、时间、力度及结构差异在同一叶事务合并。直接捕获来源回采只清理本次接纳字段的有效作者覆盖，并更新对应录制值。草稿、账本与历史沿既有原子保存流程提交，表现字段不进入演奏身份及来源归属摘要。Live 投影保留静音行；SMF 在通道分配与工程裁窗前排除有效静音的成对端点，原控制和压力事件保留，概率与偏移采用固定力度编码。

模型音符检查与便携正文使用按原生身份定位的有效值查询。规范编辑视图保留原生覆盖与继承；独立分谱和摘录仅在导出副本补齐需要的有效值，完整文件复入的正文校验使用相同生成规则。原始文件与录制后备数据保持原样。

`midi.ts` 将 MIDI 投影为多声部 MusicXML，并为每个记谱片段保留精确来源身份。
`midi-performance.ts` 复用现有 SMF 解析循环保存完整原始事件，使用 midi-file 写出；
源 meta 与 SysEx 保留 payload，时间保持源 PPQN 的整数 tick。显示量化与演奏时间分别保存。

`midi-controls.ts` 直接读写导入的 SMF 轨道。原文件的端口前缀、物理轨道、通道和同刻度发送顺序决定控制事件的接收者。
更新保留事件身份。批次提交前检查通道前缀归属、分包 SysEx 和输出限制，并按改动前后的端口和通道校验总谱及分谱。
原谱的控制事件由所有编排位置共享，命名分谱只按演奏路由选取导出事件。按分部重新路由的剪贴板音符和 Live Clip 使用各自的演奏来源。

新建乐谱和 MusicXML 使用 `controlTracks` 按原生分部保存有内容的控制轨。每个事件有独立 ID、960 PPQ 的书写刻度、分部内的逻辑通道和控制值。
`notation-control-tracks.ts` 从乐器声明解析可用通道。粘贴或换器导致自动通道变化时，已有事件跟随乐器身份迁移。分部删除会一并移除其控制轨。
结构编辑按分部或总谱移动事件，尾部控制事件参与小节长度计算。反复、工程窗口与分谱在导出时映射到实际演奏位置和输出通道。
同拍先释键，再按保存顺序发送手动控制事件，最后起音。跳转处需要恢复的控制状态须可确定。完整总谱的 MusicXML/MXL 通过演奏数据字段保留控制轨。

工作区通过 `hasMidiTracks` 标识可编辑的视图。独立窗口的 `midi_controls` 与工具组件的 `getMidiControls` 按草稿与修订号读取一页事件，
`focusEventId` 用于定位修改后仍符合筛选条件的事件。控制事件沿用乐谱的编辑和历史事务，提交、撤销与重做只更新草稿，跳过 Live Clip 写入。

`set-note-release-velocity` 写入发声末段的 `note@end-dynamics`。原生延音合并和录制来源投影提供各遍实际释放音头，选音属性、工程别名与捕获 Clip 联动按来源身份读取同一覆盖。清除作者值后沿用原录制事件及其编码。捕获 Clip 三方回采在接纳外部力度时清除对应的有效覆盖，并将外部值保存在录制来源。

`midi-sync.ts` 在完整编辑批次结束时验证源音符配对，音高修改保留演奏偏移、力度和未修改事件；
新增输入按源 tick 精度落点。普通节奏编辑在精确端点上一次量化，结构插入按统一增量
量化；共享位移与局部坐标变化之差进入残差。XML 和 MIDI 共同提交、撤销与重做。
跨分部移动更新被选音符的目标 track/channel，保留原事件身份；复制继承源音符的
结束事件编码、力度和端点残差，未选中的事件保持。
新增或改变起点/轨道的音符读取目标起音时刻全部既有控制之后的 MIDI port，释键沿用
同一路由；仅改变终点、音高、力度及结构整体平移时保持已配对路由。原 prefix 时间线
负责目标查询，端点实际路由负责 FIFO 配对与播放投影。结构事务保留入口配对及累计起点
平移量，在最终批次区分结构平移与音符迁移，并校验完整候选的来源身份。
`MidiPerformanceState` 使用 `version: 2`，支持音符端点的 `notePort` 覆盖，合法范围为
0–255，省略时读取原 prefix。Undo/Redo 恢复完整演奏组和对应的记谱。
直接写出和 mixed 导出共用端口物化函数，按实际事件路由插入临时 prefix，并恢复控制
时间线的路由。临时事件只进入输出，源控制的身份、payload、时点和相互顺序保持。
`midi-endpoints.ts` 为每个来源音符保存精确 tick 残差，时间编辑与重新打开后继续使用
同一端点精度。单纯记谱分段保持原 MIDI 事件字节。
小节插入按每组 PPQN 统一量化时间增量，量化差进入持久残差。非音符事件按原实际 tick
平移，保留 payload、轨道、身份与同 tick 次序；来源音符端点由来源事务更新，最终验证
FIFO 配对。首端保留必要 tempo、meter、program 与 CC 初始化，EOT 覆盖新增空白尾部。
Clip 端点在保存的有理数坐标和残差上计算，最后转换为宿主数值。

### Clip 来源与时间定位

`clip-source.ts` 为每个捕获音符分配来源身份，直接建立 Clip 演奏组。该组保存音符的完整
可选属性、`sourceOrigin`、`sourceEnd` 和精确端点残差。
原始浮点值直接保留；实际时间修改使用 Fraction 和独立的 Decimal 精度上下文转换，
规范有理数字符串限制为 128 字符。新导入的负起点按默认拍号向前扩展整小节，
固定原点保留源节拍相位；删除音符保持原点不变。显示投影使用数值平移，
来源端点与持久残差继续采用精确有理数，已有文档沿用保存的原点。
`source-sync.ts` 对每条命令执行一次 XML 变换，再按组派发来源效果；两个后端分别处理
记录更新与 SMF 事件配对。来源身份以组 ID 与组内 ID 共同确定。
`source-spans.ts` 校验完整持续音的连续性、延音编号与首尾闭合，
重复同音通过来源身份保持独立。

Clip 来源的演奏拍位从 `sourceOrigin` 计算，由统一演奏投影送入 MIDI 导出。
Live notes 投影沿同一来源遍历保留 Clip 的 `muted`、`probability` 和 `velocityDeviation`，静音来源行仍携带稳定身份及原始端点。标准 MIDI 导出继续过滤静音 Note On/Off，概率与随机偏移保持为 Clip 元数据。并列谱表和提示音的播放资格仍由原生绑定决定；捕获行的静音状态独立于记谱角色。
`midi-tick-grid.ts` 为两种演奏投影共用 PPQN 选择：可表达时采用精确整数网格，
否则以 32760 PPQN 舍入，拒绝时值坍缩和同音配对改变。静音音符省略，概率、力度偏差
与选择状态保留在源文档中；导出包含其余全部音符，概率为零也沿用这一转换规则。
缺省导出力度为 100、释放力度为 64，合法七位范围内的小数按整数编码。

显式 `staff-type=alternate` 和 `staff-type=ossia` 只排除对应谱表的演奏贡献，完整记谱继续参与显示、编辑和全局时钟。未拆分音符以原起音角色决定全段资格；普通声响延音和精确绑定使用同一资格，全部备用的原 Clip 事件保留身份与表现字段，在联动候选中置 muted。真实跨角色绑定在演奏边界提供位置诊断，本地保存保留原稿。原始 SMF 的 on/off 在完整配对后选择，独立控制和设备事件沿原有后端处理。
指定谱表的局部控制在其真实生效时位读取角色；方向图形推断的踏板和子 sound 使用各自的坐标，显式踏板仍接管相应图形。tempo、拍号、导航和数值 Fine 继续使用完整书面语义。裁切和重入恢复有效的历史状态与规范物理路由，严格超出派生窗口的显式播放指令退出该正文；完整原生叶谱保留自己的控制尾。
`project-written-pedals.ts` 按实际端口、通道和同拍顺序写入窗口的物理踏板边界，复用现有乐器路由与设备状态读取。标准 [`sound`](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/sound/) 的踏板属性没有乐器目标字段；当前读取器按分部的活动路由发送。无法准确覆盖物理目标组时，保留真实图形和可表达控制，并以谱面诊断指出具体分部、拍位与通道。完整来源和 MIDI 保留逐通道事件。

完整工程保存原始起音与来源控制。原起音被裁去且当前谱表角色相反时，独立正文按合成音头角色解释。窗口内的原生踏板图形若失去其窗口外显式控制，单独解读正文的读取器也可能重新推导该图形的播放。投影保留真实图形、角色和音符身份；精确演奏交换使用工程 MIDI，继续编辑使用完整 MusicXML/MXL 的来源载荷。

### MIDI 导出

`midi-export.ts` 读取全部分部的演奏指令并生成 XML 音符投影，使用共享索引、Fraction
及 midi-file 序列化。`playback-itinerary.ts` 归约各部标准反复、ending 与 sound 中的
D.C./D.S./Segno/Coda/Fine，生成唯一派生播放路线。Fraction、原区间与同拍阶段共同定位
小节内切点；一致的跨部声明归并。拓扑层次用于执行排队，原部顺序、来源边与明确共点
关系用于目标方向、有效跳转和落点动作的语义检查；可达查询按实际工作量让出并检查取消。
不同物理拍点、零时长阶段和真实反复/结尾边界保留明确顺序。目标名称按 XML token 比较。每次访问保留结构反复、
返回区域与乐章默认遍次。普通音符、tie、控制采用最内层结构反复，其外采用返回区域，
再继承最近执行或完成的局部遍次；导航指令优先采用自身返回区域。外层回跳重置内层，
返回区域通过来源关系与事件原始位置解释边界；同拍端点缺少明确先后时继承唯一兼容区域，
明确位于起点前或终点后的事件保持区域外。重叠候选依据可证明的包含关系选择最内层，
普通事件、ending 与导航默认条件共用该归属；有效动作及目标进入仍按来源关系检查次序。
D.C./D.S. 重入按 after-jump 选择重新反复或最终遍结尾。同步倚音编辑与异步 MIDI 导出
驱动同一个可分段执行的核心，导出在实际处理循环让出并检查取消。重复执行状态与
真实输出容量分别校验，派生路线保持在当前操作内。
`playback-clock.ts` 合并连续区段，持续音保持一次起音；跳出时截断，跳入活跃长音时重新
起音并恢复目的地演奏状态。条件上下文沿各次访问保留，正常连续区段内的条件变化继续
共享一次起音。路线终点区分 Fine 与自然结束；Fine 截止音符与控制，各 MIDI 轨道重建
精确 EOT。自然结束仅保留实际到达的末段可访问的源尾，scoreEnd 与输出事件尾分别消费。`midi-export-grace.ts`
处理倚音借时；`midi-export-state.ts` 按反复遍次解析乐器和控制器时间线，恢复跳回目的地
状态并校验共享通道。同拍目标前的控制按完整点位进入恢复历史，入口实际发射的控制
覆盖其对应状态；恢复结果保留真实作者来源。速度和拍号保留最新有效源时点的全部候选，
目标即时声明覆盖既有值，实际恢复与普通控制共用冲突验证并定位两处声明。
`midi-export-maps.ts` 按实际播放时点与阶段归约速度和拍号，实际事件处理
分段让出宿主并检查取消。格式 1 的 conductor 位于首轨；单 conductor 拍号可表示性由
实际 SMF 出口校验，音符投影独立消费共享时钟并保留真实速度冲突诊断。无法表达的演奏指令和超出
当前 MIDI 容量的文档会明确失败，完整乐谱仍由 MusicXML 保存。

### 乐章与工程

`src/score/movements.ts` 以原生书写小节为单位创建独立叶谱。提取与选段导出共用小节时钟、跨界关系和起始声明。合并按配器顺序匹配分部，统一音高表示，重映射右侧记谱身份和引用，并核对接合前后的演奏路径。录制音符、控制轨与布局分别按演奏来源、书写拍位和原生对象重定位。来源本身的审阅锚点转回叶谱，编排位置和 Live 绑定归原工程所有。

窗口在写入新草稿的同一事务内核对各来源草稿的修订。确认落盘后才切换编辑器和撤销历史。提交回执丢失时复用同一草稿 ID。模型和 MCP 读取会话内的指定产物版本，创建独立版本组。

`src/score/project.ts` 保存非递归的 `ScoreProjectV3` 工程。每份来源持有完整的 `ScoreDocument`，
出现项用稳定 ID 引用来源，`at` 指定非负的工程四分音符拍位，缺省为零。`laneId` 指定目的谱表组，缺省为该出现项的 ID。相同来源可在一组谱表上依次摆放，也可占用独立谱表。
`document-info.ts` 读取和原位更新原生 MusicXML 的标题、指定角色作者、通用版权及第一页的简单文字 credit。更新文字匹配的印刷副本时沿用原文字节点的排版属性。工程在初建时从叶谱取得资料，之后由既有 `title` 和可选 `documentInfo` 独立持有，通过标准头部进入总谱及各分谱。显式来源视图写入该来源的工作谱。资料事务及其撤销、重做沿用同一修订和历史，保持演奏状态。分页画布与 PDF、SVG 共用 OSMD 标签投影，保留多位作者及标题换行。

### 分谱与页面布局

每份布局的 `frontMatter` 保存封面开关和谱前空白页数。分页画布与打印导出共用 `notation/front-matter.ts`，按纸张尺寸和边距放置前置页。乐谱正文仍由 OSMD 排版，音符定位沿用其原有页索引。独立分谱携带原布局身份，导入时通过 `openingLayoutId` 选择对应布局。

`pageOverrides` 使用从 1 开始的物理页码。分页画布、版本预览和导出共用 `notation/layout-rendering.ts`，单页设置优先于页首 MusicXML 声明，其余字段继承布局默认值。奇偶页边距按物理页判断。`page-reflow.ts` 在 OSMD 排谱时按页调整谱行可用宽度和页面高度，自动换页产生宽度变化时重新排谱。PDF 为每页建立独立纸面，SVG 按实际页高累加并将窄页居中。便携乐谱导入先恢复原稿缩放，再用各布局实际的谱表高度校验单页边距。

末行达到 OSMD 的伸缩上限时，`endingBreaks` 根据已测量的谱行空间和小节最小宽度重新分配尾部小节。计算范围止于手动换行或分页处。同一个书写小节拆成多个显示列时，仍作为整体换行。

小节间距与换行、分页和休止分界共用时间锚点。显示与打印投影将间距重定位到最终分部及小节。刻谱端按共享时间列合并比例，临时调整 OSMD 的小节宽度，折叠休止取组内最大值。收紧时保留 OSMD 测得的文字延展空间和 VexFlow 在各拍点的图形宽度。窗口的 `/export/view` 传递本次修订的谱面 XML、封面设置和间距坐标。MusicXML 与 MXL 使用布局元数据保留编辑位置。

乐谱所有者持久化 `layouts`，同一音乐文档供总谱和命名分谱共享。视图用规范分部 ID 筛选记谱节点，工程来源视图沿用来源自己的 ID。窗口持有当前布局选择和连续／分页状态。布局修改通过独立的所有者事务保存，共享历史。批量应用页面设置在表单打开时固定修订，以一批 `set-layout` 提交所选布局。页面属性保存为各布局的独立覆盖，其他目标的布局字段沿用各自快照。仅排版变化跳过 Live 演奏发布。画布、PDF、SVG 从投影后的标准 MusicXML 读取整页几何与换行／分页。分谱 MusicXML 归档可见音乐和本布局。共享小节锚点按分部表谱序采用首个可见页面声明，缺少可见声明时继承首个隐藏分部的完整页面声明。补齐时长为同一拍位提供候选落点，独立分页锚点合并时报告原谱位置。局部页面缺项沿用文档默认值。摘录承接范围内的页面声明，首页采用当前摘录起点的声明或文档默认值。具名分谱的显式分页按成稿中的实际小节归档。工程总谱携带完整工程及原所有者布局。

`ScorePitchView` 表示书写或实音视图。`layout-pitch.ts` 从规范来源的 `transpose`、`for-part`、替代谱号和拍位上下文生成可见 MusicXML，同时保留稳定对象身份。工程先确定实际出现项的时间窗和布局可见分部，再按规范来源的继承上下文分别投影，统一全谱音高声明。原生叶谱和来源的默认读取沿用文件表示，工程总谱与命名分谱优先采用书写表示；遇到标准记谱范围限制时采用可表达的统一实音，并报告实际 `pitchView`。`scoreOwnerStructure` 提供规范排布的标题、分部与统计，供草稿、产物和 Live 绑定读取；来源身份、布局接纳和演奏拥有独立的规范数据。纯八度乐器沿用记谱惯例，复合移调按完整音程处理。

小节选区通过当前可见正文的控制小节序号和分部 ID 寻址。`measure-excerpt.ts` 先解析共享小节尺，在变更分部集合前保留必要的时间间隔，沿原有入口声明、延音、谱面引用和布局转换生成独立 MusicXML。区内的非控制小节维持局部小节线。命名布局和工程出现项使用各自的显示身份，来源视图使用本地身份。独立正文不携带所有者恢复载荷。MXL、PDF 和 SVG 消费同一正文。编辑器的读取请求固定草稿及修订，嵌入下载沿用已绑定的所有者，保存版本直接使用获准显示的谱面。

独立窗口在摘录目标失效时取消文件准备。编码器释放本次使用的排印容器和导出占用，已开始的页面转换持有自己的 SVG 与 PDF 实例。文件交给系统保存后，窗口按文件 ID 等待回执。即使草稿已有后续修订，保存失败仍显示在所属草稿中。

查看模式由窗口按布局和来源身份分别持有。只读视图请求返回带实际 `pitchView` 的文档，常规状态广播仍提供基础视图。编辑批次可在外壳指定其音高表示，领域事务按原生目标位置反解后再执行既有来源冲突检查与写回；可见音名、音程和声部位置均有明确所属视图。省略模式的读取与编辑共用有效表示解析。窗口工作要求候选能生成统一总谱，在持久化与历史发布前校验；合法但无法统一显示的所有者仍可通过来源级领域接口读取和修复。模式切换保留规范 XML、演奏来源、修订及历史。`openingPitchView` 仅绑定宿主实例中新打开的草稿，随首次状态一同交付，初始化后由窗口的查看选择接管。

记谱导出固定草稿、修订、布局与音高表示，四种格式共用相同投影。`projectNotation` 装配工程原生表示，或按请求生成书写音、实音。`scoreLayoutContext` 先确定分谱范围，再应用目标音高表示。命名分谱保存可见分部，导入附件原始字节由独立原件出口提供。
完整 MusicXML/MXL 将需要带回的记谱、演奏或工程来源写入 `gzip-base64` 便携信封，明确记录 `pitchView` 与 `projectionVersion: 2`。导入校验来源和布局，再按当前规则核对可见正文。工程中的外部改音必须唯一映射到原生来源，且写回后的完整重投影与外部正文一致，才能恢复为工程。未知载荷或正文核对失败时保留可见谱面。

工程的再次出现、裁切反复和前导空小节共用谱表重入逻辑，按实际起始宽度重放首拍补丁。标准 capo 0 恢复来源的默认变调夹。已知裸弦需回到未知且线数保持时，生成的 `staff-details` 使用空数据 `live-smith-staff-tuning-reset` 处理指令，再写本段已知调弦。该指令只清当前谱表的裸弦，谱表角色独立继承，来源 XML 保持原样；第三方读取器从标准音符音高保留演奏，需理解该指令才能恢复相同的未知弦编辑语义。继承声明按实际复制组分配确定性地址，保留正文和全谱 defaults 的引用依实际目标归属重写。

布局作者数据使用 `StoredScoreLayout` 的规范目标，叶谱记录原生分部和精确书写拍，工程记录放置、来源位置及必要的访问身份；生成空白使用其所属的轨道、来源书写或播放时钟。`source-sync.ts` 的真实时间变换同时迁移布局位置，单声部变换保持分部边界，删除半开区间内的目标随所属音乐退役。改拍和裁窗只影响当前可打印位置。所有者快照按目标归属验证与清理，暂不可见的目标参与保存和历史。

`ScoreLayoutInput` 接纳当前小节地址及同修订已有目标，`ScoreLayoutRead` 将可回写的作者设置与逐行当前位置分开。工作区、模型与嵌入编辑器共用读取与写入合同。`printScoreLayout` 将当前有效目标投影为排印器的小节引用；合流作者行保持独立，纸面按分页优先合并。完整 MusicXML/MXL 保留全部作者设置，并以当前投影核对正文；独立分谱和摘录转换为其自身文件中的原生边界。版本比较按作者身份配对，只为可定位的当前小节提供跳转。

`layout-rests.ts` 按投影后的可见分部、控制组与精确小节边界规划完整静默区段，核对音符、谱表、跨小节标记和时间流。标准 multiple-rest 指令交给 OSMD 绘制。原生计数经过相同核对；绘制副本为无音符小节补齐时长，同时保留指令及中部记号的拍位。规范小节、音符和来源数据保持原值。便携布局保存受影响的原生休止样式及可跨 XML 序列化恢复的位置，纸面与休止基线分别验证。

画布将折叠条绑定到真实小节范围，聚焦名称包含分部、谱表与首尾小节。折叠区间只提供展开操作，实际输入先恢复普通小节几何。待展开输入保留发起时的修订与视图身份；并发修订或文档替换取消旧手势和已排队输入。当前窗口的临时展开由同一菜单状态控制，发布和导出继续读取保存布局。

### 编辑归属与工程投影

插入模式把界面范围映射到命令的 `insertion.scope`，叶文档在同一事务内调整输入位置以后的音乐和演奏端点。工程通过来源视图调用叶事务，随后重新投影总谱。

总谱正文与节点归属表由同一投影生成。整谱编辑按出现项、来源及原节点定位，每份来源先按自身控制小节求出书写时钟，独立小节线按拍位对齐。总谱分部和小节索引共同标识所在出现项，真实音符沿用出现项命名空间，间隔使用空白小节。MIDI 导入补齐末小节时，工程投影用原始事件重新核对生成的休止，按真实 EOT、实际书写内容和显式尾部确定出现项长度。来源视图保留完整原谱。一次手势在各受影响来源中分别执行叶事务，全部成功后共同提交一个工程修订。反馈按原出现项映回总谱。单来源视图沿用本地节点 ID，与总谱共享撤销历史。
草稿在发布新修订前保留追加的文件和不可变原件清单，记录头保存清单摘要、长度和数量。
版本、收藏和重开的草稿按各自的存储根解析清单及文件。完整叶谱在含有演奏组或独立的演奏拍号数据时写入演奏载荷。无演奏载荷的叶谱在转换音高或附带审阅备注时写入原生记谱载荷。其余纯谱按标准正文保存，可附带布局。完整工程载荷包括各来源文档及其出现项。分谱导出携带可见正文及适用布局，预览、来源视图和打印使用记谱正文。
工程区间操作在 `arrange-range.ts` 中按来源演奏时钟计算。关联复制保留原有谱表与来源，目标起拍加上各片段相对选区起点的时差。首尾按半开区间裁切，片段之间保留空白。拆分和合并在同一事务中迁移片段排版目标与审阅锚点。工程时间图、段落与来源文件保持独立。

从同一片段拆出的各段共享 `continuityId`。只有在同一谱表上同时满足工程拍位、来源拍位连续的同组片段才会延续发声。手动放置的独立片段分别起音。跳回、间隔和新谱表建立新的演奏入口。显式裁窗保留固定终点。完整来源拆分或合为循环时，`naturalEnds` 保存原始演奏终点在片段内的相对拍位。恢复完整遍次时保留源文件末端的控制事件。独立放置合为循环时，`playbackIds` 按遍次保留已发布音符的归属。拆分和重开后仍可对照原 Clip 的确认基线，复制到新位置则分配独立身份。来源文档和 Clip 绑定沿用原身份。

工程的 `sections` 保存稳定段落 ID、演奏拍位和文字。总谱按各来源的实际演奏遍次定位，排练记号使用 `direction system="only-top"`；来源视图保留原有导航与记号。SMF 将段落写为 conductor 轨的 FF 06，选取同时保留已有音乐 tick 和段落准确拍位的网格。工程前扩时段落与已有出现项一同平移，移动单个出现项保留段落的工程拍位。
工程可选的 `timing` 独占显式拍号与速度图。`project-timing.ts` 接纳稳定事件 ID、精确四分音符拍位及渐变区间；首次编辑从有效来源图建立事件，缺省继续使用既有主来源。每类删除最后一个事件后恢复来源回退。拍号的首个短小节在零拍保存为 `pickup`，在后续位置保存为 `firstBarLength`，移动与前扩统一规范化两者。
全局拍号只重划工程投影，来源记谱保持独立；投影续音片段映射保留原来源、遍次与片段偏移，编辑回执优先保留仍存活的实际片段。`timingGlyphs` 将总谱的多个印刷别名映射回唯一工程事件。速度渐变按工程拍位线性改变 BPM，MusicXML 和 SMF 消费同一有界采样。SMF 先选择能精确保留原始事件和作者端点的 tick 网格，再容纳内插采样；同 tick 的作者事件优先。

工具编辑器通过 `getSourceView(sourceId, expectedRevision)` 读取本地节点并以相同来源 ID 提交编辑。
本地下载权限由已验证的 owner 决定。MIDI 逐来源求出演奏事件，按出现项平移完整端点与尾事件，在同一目的轨合并重复演奏。工程先预留原 MIDI 与明确声明的通道，再为其他谱表分配可用通道。各轨共用物理端口上的控制器、音色与踏板状态，重新进入时按有效路由恢复。显式工程时间图优先；缺省拍号参考首份来源，速度按来源顺序采用首个声明的有效速度流，两者均以工程零点为原点。全局控制可从已移除出现项的来源独立读取。
工程标准正文沿用同一权威速度图及原始微秒周期。`playback-steps.ts` 为既有演奏计算提供同步记谱与异步让出两种驱动；来源遍次、控制优先级和路由仍由原模块负责。`project-tempo-notation.ts` 在最终记谱时钟上投影可往返的速度拍位，保留原生节拍器图形与身份。完整来源的实际演奏尾决定末端速度是否属于工程，按来源缓存计算。无法精确表达的插时内速度点由既有谱面诊断带出工程拍位；完整来源载荷和工程 MIDI 保留这些点。可编辑但含未支持演奏指令的来源继续保留记谱与保存能力。

### 混合来源的演奏顺序

`midi-export-mixed.ts` 的 `projectScorePerformance` 将演奏组和未绑定音符纳入同一编码前投影，
供 MIDI 出口和音符演奏投影消费。编辑使用静态 canonical tie 索引。`playback-note.ts` 统一解析有效乐器、音高、力度和释放，
XML 音符实例与其完整来源分析消费同一上下文。完整来源分析保留可判断的音高与发声性；
奏法、MIDI 音高可表示性和数值力度的诊断在音符进入实际播放路径时执行。来源连接按
note/tie 遍次、有效发声候选、路由与共享物理边界建立，并保留导航裁切之外的片段归属。
缺少音高映射或有效力度的来源保留不确定性，关联的来源组件沿用写回确定性检查。演奏逻辑事件、记谱片段和
traversal occurrence 分开。歧义或缺失连接保留完整组件及不确定性，静态编辑仍使用
原单音符选择回退。linked Clip 的绑定源按完整身份写回一次；未绑定 XML 检查完整来源的
确定性和实际消费集合的交集，单次确定投影可含导航裁切。不确定归属或共用 continuation
的多次实例返回 MIDI 导出提示。数值 Fine 保留 XML 原值，实际输出返回可定位的时值限制。
每个音符保留解析后的乐器和物理来源时刻，音符与控制共用实际路由。`playback-routing.ts`
为纯 XML 与混合出口分配独立同音声部通道，并复制其演奏控制；共享状态检查在实际路由
确定后处理作者声明、控制变化与零时长阶段。XML 与 Clip 的 Fraction 端点直接进入合并，
midi-file 负责最终编解码。`source-playback.ts` 按共同连续区段展开完整来源音符与原控制，
保留 On/Off 模板、来源引用及同 tick 顺序，跳回时恢复已知控制状态。实际跳转涉及无法恢复的
opaque 设备状态时返回定位诊断；直线演奏保持原事件序列。端口状态随每条原事件推进，
音符按 track、port、channel、pitch FIFO 配对。作者控制映射到实际来源路由；没有显式
sound/note dynamics 的绑定音符保留原力度。重复路径的终点包含可达的休止尾部。
原 MIDI writer 的字节保真路径在完整投影、路由、控制与时间冲突检查后按实际事件等价选择。
`source-sync.ts` 用实际绑定及接收通道判断新音符是否属于分部的默认录音。
需独立演奏的音符在 MusicXML 的 `instrument` 引用内保存空处理指令 `live-smith-native-instrument`，
使重开、延音拆分和重新配器可以区分默认录音与独立乐器。复制到其他分部时按目标重新判定。
编辑事务按最终仍存在的录音和音头收集影响范围，在发布修订前用实际导出路径核对总谱和已保存的相关分谱。
遇到既有导出限制时，按来源、实际接收端及失败输入核对，保留独立分部的编辑能力。

`playback-send-order.ts` 统一轨内事件顺序。`midi-channel-state.ts` 以物理端口和通道区分接收器，
Program Change 采用该消息之前的 Bank Select，后写入的银行留到下一次 Program Change 生效。
录音起音、通道切换、谱内跳回与工程裁窗先恢复活动音色，再恢复待选银行。跨轨同 tick 的发送顺序无法唯一确定起音音色时，
混合导出会报告通道冲突。

已保存 MIDI 的整数 tick 是演奏时间的权威，端点残差继续用于编辑规划；混合输出的
共同时间网格必须精确容纳原 MIDI 事件。轨道、端口、通道、控制状态及同音配对共同
约束合并；无法保留的组合返回明确诊断。静音与 Clip 专属表达沿用既有 MIDI 转换规则。
导入演奏组时记录各目标分部的拍号投影基线，当前声明按时点及拍号
与基线逐项匹配。时间插入迁移仍可识别的原基线条目，新增声明保留显式编辑身份。
XML 原生拍号、偏离基线的修改及各来源明确的速度/拍号
按有效时间区间参与冲突校验。

`snapshotScoreDocument` 是持久数据与编辑器初始化共用的校验入口。完整持续音的全部
片段共同绑定一个组内来源，或全部保持未绑定；休止符保留各自的记谱身份。
完整演奏来源由宿主持有，`documentView()` 提供轻量的 `ScoreDocumentView`（`version: 1`），包含 XML、修订及可选视图元数据。编辑器和浏览器版式投影在公开返回时通过 `cloneJsonValue` 隔离视图元数据及嵌套来源地址；XML 字符串沿用值语义，缓存命中保持既有解析结果。
视图格式与内部持久版本分开演进。原生 MusicXML 文档使用自身记谱身份和延音关系。

### 工作区与谱面交互

`src/ui/client/score/workspace.ts` 组合编辑控件与谱面画布，接受宿主提供的版本化操作接口。
`binding.ts` 在一次性副本上按共享时间与原小节顺序切分排版列，保留零时长小节的身份和顺序。`clef-anchors.ts` 从排版与声部归一化后的索引收集曲中谱号位置。`spacing-anchors.ts` 按最终索引的小节顺序归一化单位，在完整和弦成员之后为缺少同拍音符入口的位置加入不可见休止，再恢复该插入边界的原游标。辅助休止使用独立显示声部，保留原可见音值、连音组和音符身份。其拍位通过原声明、分部和谱表的精确时间映射绑定到谱号字形；公开索引绑定原始 DOM。刻谱入口先克隆文档，再切分小节、归一化声部和物化静音小节，最后从同一刻谱索引收集谱号及和弦锚点并一次写入副本。
片段先按声部、列内精确时间、谱表、书写音高和音头索引与 OSMD 建立唯一映射，再回到原音符及
片段偏移；无法完整命中的音符仍可从选择列表编辑。`canvas.ts` 保留原视口和片段焦点，选择变化
只更新高亮。字符串声部、临时分段及空列仅存在于排版副本，原文档保持原值。
组件共用主题 token、i18n、Shift 范围选择与修饰键多选；谱面、源 MIDI 与撤销状态由宿主统一确认。
工作区按当前 XML 的 `indexScoreTies` 选择完整持续音，并按持续音计算数量和编辑目标；
点击的记谱段单独保留输入游标与分段锚点。`engraving-ownership.ts` 通过当前 OSMD 2.3
实例的绘制入口，将 VexFlow modifier 的音头索引及 tie 端点映射到各自 SVG 组。
临时绘制包装在 `finally` 恢复；各部编号参与所属谱表的 OSMD skyline 与系统间距计算。
原分部及谱表拍号在准确变化位置恢复为 OSMD 的节拍指令。`mixed-meter-engraving.ts` 将原始分数组合为单个 VexFlow 拍号，按各组数字和加号的实际宽度参与排版。OSMD 通过等时值分数计算时钟，换行预告和谱面命中沿用原分组及谱表。只读画布与 SVG/PDF 导出共用小节线、编号与拍号的排版适配。单音符干与符尾跟随音头。
`manual-beaming.ts` 按同一分部、同一书写声部的连续音符确定符杠选区。跨小节、跨谱表和跨排版列的符杠由 OSMD 统一布局。排版先按分部、书写声部、提示音身份和精确拍位恢复原生 Beam 的成员，再创建图形小节。带时值的提示音及普通小音符使用各自的小字形参与跨谱表布局，装饰音保留自己的符干和分组。异步分部与小谱表尺寸变化会在小节内部切分排版列。符杠与连音组沿用原生节奏边界，同一谱行内按拍位连接，换行后分别绘制。画布在音头所在的 SVG 页内按 VexFlow 音符 ID 找到跨谱表符干与杠段，按共享符杠的完整音头选区高亮；和弦各音的升降号、附点与延音线保持独立归属。
弦品控件消费索引中的有效调弦与谱号，休止符输入使用同一 `set-tab` 命令。和弦输入的
`ScoreNoteInput` 分为书写音高、弦品和无固定音高打击乐。鼓音使用原生分部的乐器 ID、谱位和符头。工程各出现项通过原生身份核对同一来源的输入，演奏按拍位生效的乐器映射确定通道与键位。自动指法为完整持续音选择共同可用的琴弦，
各延音片段依自己的调弦计算品位。声部间实际重叠的占弦参与校验，已有指法保持原值。
工程裁切续音按可见位置的有效空弦生成品位。该位置无法表示原音时，生成副本保留带括号的来源指法，`ScoreDocumentView.sourceFingerings` 按可见音符 ID 提供精确来源定位。布局只保留可见记录，发布产物沿用持久快照字段。弦品编辑从片段求实音后映射回来源起音，在别名归并及执行中保持同一目标；宿主从规范来源独立校验。属性栏分开显示只读来源参考和显式目的值，并按修改的字段组提交，来源动作沿异步查询和焦点所有权定位原音符。
连续输入队列按已确认的修订与游标逐项提交。屏幕钢琴键盘提交实音，指板提交弦号和品位。
音高投影按可见音符 ID 保留拼写舍入前的精确实音，供和弦琴键按原生实音重选。
工作区消费队列时，以已确认的拍位、谱表和音高视图解析参数。控件仅维护显隐与键位或品位窗口。
`ScoreEditResult` 按编辑结果提供存活选择和下一输入位置，
只随对应命令回执发送。叶事务和工程投影累积同批连续原位音符属性修改的目标。增删音符、节奏重写及标注
按各自结果更新选区。分部结构编辑与普通状态发布保留视图选择。界面维护与本地确认操作对应的游标历史，
撤销重做恢复输入位置与选区，新文档或无法对应的外部修订清除该视图历史。

`transform-properties.ts` 在同一属性区提供整组选区的目标与音程编辑；`interaction-geometry.ts`
将实际 SVG 屏幕坐标转换为排版列和共享时刻，再由原分部的小节或间隙还原编辑目标。
网格遵循原分部拍位；跨片段拖动扣除被抓片段相对原音符的偏移。`event-transform-plan.ts`、`event-transform-pitch.ts`
与 `event-transform-preview.ts` 向浏览器提供与领域写入共用的只读计算。
拖动冻结正文、修订、选区与具体锚点，移动阶段只绘制候选，松开时提交一个命令；
正文、排版或编辑权限变化会取消未提交手势。画布在新正文开始排版时同步撤销旧图形的
交互资格，排版完成后恢复。跨系统拖动、六线谱与含八度线指令的谱表保留音高，
精确音程由属性区输入。

点击录入与拖动共用 `interaction-geometry.ts` 的谱表、时间和当前谱号映射。输入网格包含
附点的最小单位，所选声部中已有音符的起音提供精确吸附点。画布仅提交位置与音高候选，
工作区通过现有 `insert-event` 或 `add-chord-note` 事务完成修改；后者要求完整延音的起点。普通界面输入显式传 `placement: "overwrite"`，仅替换目标声部的半开时段，保留前后续音、其他声部及来源表达。API 缺省保持 `empty` 的空位接纳。和弦输入由独立模式控制；普通输入和和弦输入分别推进或保留光标。
鼠标与键盘以当前可见的 `ScoreNoteInput` 生成录入参数，浏览器预览和内核共用
`note-input-pitch.ts` 的音高与弦品换算。`clef-properties.ts` 在共享属性区呈现原始谱号或可编辑预设，
工作区通过 `set-clef` 提交实际变更。起始谱号回退表单同时读取原八度，保留范围外的导入值，显式选择后提交支持的值。输入预览在排版变化、只读、
属性编辑和销毁时清除。异步保存采用手势开始时的焦点归属。

`action-menu.ts` 与 `command-presentation.ts` 统一菜单焦点、快捷键说明和帮助。`command-search.ts` 消费各工作区及宿主实际挂载的菜单条目，在激活时核对成员身份、可见性与忙碌状态。普通操作沿用原按钮，剪贴板操作由菜单和搜索共享接收真实激活事件的处理器，保留可信手势和修订检查。搜索按当前翻译源与规范名称匹配，通过既有焦点所有权恢复 HTML 控件或 SVG 音头；实际执行后的新表单接管焦点。`note-input-tools.ts`、`symbol-palette.ts` 使用同一 OSMD 生成按可见性加载的符号图形，`sidebar.ts` 组合工程和符号两个视图。`symbol-properties.ts` 分派已有标注、声明、记谱符号与工程时间字段，共用工作区的修订、草稿和恢复生命周期。直接音符属性按完成的字段变化提交，复杂位置和端点表单保留明确的提交操作。
`score/shortcuts.ts` 定义命令 ID、默认键位与版本化覆盖格式。独立乐谱窗口通过可信 RPC 将整份已验证的覆盖写入私有 SQLite 偏好记录，修订核对和写入共用存储事务。现有窗口应用已提交的更新，内嵌乐谱通过可信父页面的组件 MessagePort 接收只读投影。快捷键更新独立于乐谱修订和 Tool SDK 的乐谱快照。

来源缓存保存完整来源快照，工程所有者仅更新共享历史状态；工程时间事件及其印刷别名留在工程视图。`octave-context.ts` 在一、二个八度的明确线条范围内换算显示音高和来源音高，未解析区间保持可恢复的输入限制。

`annotation-binding.ts` 使用 OSMD 的源对象与已唯一绑定的音符建立标注图形归属。
`binding.ts` 在画布与 SVG/PDF 共用的排版副本中将简单文字方向的直接字符合并为单个文本节点，
保留词叶顺序、属性和含子元素的内容。MusicXML 与 MXL 按选定的源谱或分谱视图保留字符标记。
合并文字和存在信息损失的跨度保留完整候选；未绘制内容由同一文档索引提供选择入口。
数字速度的绘制捕获局限于当前实例，并随排版完成恢复。`annotation-properties.ts`
在同一属性区提供字段编辑和端点预览，音符与标注选择互斥。字段提交只携带实际变化，
修订推进后保留可恢复输入并要求重新读取目标。取消、只读和重新载入会清除端点预览；
locale 与保存状态更新保持当前字段。独立窗口与工具嵌入组件共用这些选择和提交语义。

记谱预览与编辑器共用 `notation/export.ts` 的 MusicXML、MXL、SVG 和 PDF 导出。
编辑器使用完整的标准文档保留标题、作者与标注。`notation/pdf-text.ts` 根据 jsPDF 的
标准字体编码表保留可搜索文字；其余完整 SVG 文字段由浏览器的字体回退和排版转为
600 DPI 透明图像，谱线和音符路径保持矢量。该路径只接纳内联 PNG，按文字段限制像素
分配并释放画布；PDF 转换保留 SVG 绘制颜色的透明度，SVG 与 MusicXML 继续保存原始文字。

### 草稿与版本

`storage/score-drafts.ts` 按 Session 保存可编辑草稿。每个预留草稿 ID 对应一个私有 JSONL
文件，由 SQLite 管理内容引用。首行保存目录摘要，正文保存完整 XML 与可选演奏来源；目录读取限制在 8 KiB。
导入原件使用独立内容引用并保留原始字节。原件读取只依赖摘要和摘要中的完整性信息，
草稿正文损坏时仍可恢复原件。保存按修订号比较后写入，允许合并连续编辑和精确重试，
同一修订的不同内容会拒绝覆盖。文件发布在最终 SQLite 变更前再次检查操作归属。
Session 的空间统计、删除、遗留内容清理与空会话复用共同识别草稿及中断导入留下的原件引用。

`storage/score-artifacts.ts` 保存不可变乐谱版本，正文与可选原件分别持有内容引用，元数据
记录文档摘要和通用 `ArtifactVersion`。`score-content.ts` 统一完整文档的规范序列化与
摘要。Session 产物目录只读取摘要；打开详情后取得 `scoreDocumentView()`，原始 MIDI
演奏数据继续由宿主持有。默认版本跳过不可读取的内容，已删除版本仍参与后续编号。

草稿的 `lastPublished` 保存已发表版本关联，`pendingPublication` 在发布前预留精确身份。
发布与收尾使用同一个存储串行区间内的事务内操作。确认丢失时，恢复核对既有 owner 或
删除账本，随后完成关联或清理未发表预留。恢复流程保留原有发布意图；新的发表由显式
命令发起。自动保存遇到待核对的发布时，先协调该身份再按原 compare-and-swap 修订写入，
其他窗口的正文修订继续触发冲突。`openScoreArtifactDraft` 只复用对应精确版本且未修改的
草稿，其他编辑稿保持独立。
草稿发布与版本重开为已校验的原件登记独立内容引用。重开时在同一 SQLite 提交中登记
草稿和原件引用。版本读取、引用保留和失败重试
分块校验原件摘要，下载原件时读取确切字节。删除任一所有者时，其余所有者的原件引用继续有效。
旧正文先按保存时的字节与哈希校验，再接纳为当前规范文档。工作副本复用与未变化发布
比较两份已接纳文档；不可变产物的旧字节、哈希和原件保留。pendingPublication 校验
JSONL 中实际保存的正文，新建发布预留则使用当前规范正文，保持格式升级后的恢复能力。

素材库的 score 条目分别保留正文和原件引用。收藏、跨 Session 复制、删除及存储统计
沿用共同的引用与发布边界；复制到另一 Session 后建立新作品 v1。原件读取独立于正文
解析，便于恢复导入文件。对话与素材库的只读谱面共用编辑器画布和导出组件。
素材库写入完成或提交结果未知时，独立的 Library 通知使同一存储目录中的窗口刷新集合
及收藏关系。通知沿用桥接修订和重连重放，保留当前分页、选择与已加载预览。

### 模型与工具编辑

`app/score/artifact-tools.ts` 为模型和 MCP 提供 `save_score_artifact` 与
`inspect_score_artifact`。新建接纳 MusicXML；修订复用 `SCORE_EDITS_SCHEMA`、领域编辑器
与精确文档修订，保留 MIDI 演奏数据，并根据源版本登记独立原件引用。用户选定的来源由宿主锁定。检查
接口对声部、音符和 XML 分页；XML 偏移以 Unicode 码点计数。写入结果未知时返回预留
产物 ID，并终止当前执行链，供后续检查。所有操作只改变 Session 乐谱内容，Live 写入
继续由中央授权、作用域检查与 mutation queue 处理。

`midi-controls` 从原生 MIDI 轨道或纯记谱稿的分部控制轨读取 CC、弯音和音色切换。工程通过 `sourceId` 指定原谱。
省略 `groupId` 和 `trackId` 时，导入 MIDI 优先选择有音符或控制事件的第一轨，记谱稿优先选择已有控制事件的分部。
`tick`、`channel`、`kind` 和 CC 的 `controller` 在分页前筛选。每页默认 32 条、最多 64 条，
轨名显示前 48 个 Unicode 码点，整页 JSON 上限为 16384 个码点。轨道列表和事件列表分别分页。
`nextTrackOffset` 传给 `trackOffset` 续读轨道，`nextOffset` 传给 `offset` 续读事件。控制事件单独成批写入，使用原轨 tick、通道和事件 ID，
原始 MIDI 字节和其他事件由宿主保管。

标注和方向检查同样按精确版本分页，并以完整条目控制回复大小。超大单项明确返回
内容省略状态和该版本的 XML 分页入口，完整内容仍可读取。分部检查提供普通名称、缩写和全局显示覆盖事实；
分部名称、缩写与顺序编辑保留来源身份，格式化显示的重置由命令显式指定。`instrument-presets.ts` 提供浏览器安全的乐器元数据，`part-template.ts` 为新建与追加共用标准 MusicXML 构造。预设实例使用独立的乐器地址，program、谱号、调弦和移调保存于正文。新增分部由内建预设或精确版本的私有乐器定义实例化，沿用显式参考分部的精确小节时钟，初始没有来源路由。新分部沿用共享时钟，并将参考谱表的局部拍号继承到新分部各行。导入的多谱表原生拍号冲突时需先统一时钟。命令以 `referenceStaff` 指定参照谱表，该谱表的首拍调号按净音程转换一次，缺席保持缺席，实音正文使用 `for-part` 保存分谱移调，纯八度差可由 `transpose` 直接表示。`inherited-part-declarations.ts` 协调实际复制的调号、拍号及其内部引用；外向地址保留，无法无损迁移时由事务拒绝。自定义记谱预设以稳定 ID 和修订存入私有 SQLite。独立编辑窗口拥有预设写入权限，本地聊天可按需检索并使用精确版本。外部 MCP 和生成工具的 Score 接口沿用各自的乐谱范围。窗口与模型在进入 ScoreOwner 前读取定义；原生新建和结构事务共用谱面模板，历史和导出读取谱内声明。标准 MusicXML 字段承载分部、MIDI 映射与 TAB 定弦；分部 identification 下的 miscellaneous-field 保存鼓件实例 ID 关联的录入默认外观。工程投影和乐段导入使用各自的地址映射更新这一引用。显式映射到已有目标鼓件保留目标默认外观。

`ensemble-template.ts` 从规范分部提取无音乐的编制、首拍记谱和静态页几何。工程沿用整谱 lane 顺序与布局选部，首拍声明取自各 lane 的原生来源。空白正文统一音高表示，分部、鼓件和布局引用在实例化时重编址。`score-templates.ts` 通过私有 SQLite 记录保存整谱模板及修订。可信乐谱窗口管理模板，本地会话模型读取摘要。窗口和模型的新建入口以 `parts` 指定有序乐器编制，或以 `template` 解析确切模板修订，分别创建独立草稿或会话产物。


分部的可选实音参考范围与舒适范围以版本化 `miscellaneous-field` 保存于原生 `score-part/identification/miscellaneous`。预设实例化时复制快照，`set-part-range` 经来源路由更新或清除。索引按音符起点的谱表移调和精确半音值比较闭区间，向谱面和工具提供相同的 `rangeStatus`。来源分部的自然音端点以省略 `alter` 统一写入和比较，重复出现项共用同一规范值。视图在拼写换算跨过区间边界时，通过 `rangeStatusOverrides` 按可见音符 ID 携带原生分类；工程使用既有出现项和裁切映射追溯起音。编辑画布的可见开关独立于文档历史、刻谱导出和演奏投影。

`ScoreEditFeedback` 携带音符选择、游标、标注、声明或工程时间事件的选择；符号选择存在时音符选择为空，反馈只交给对应命令的发起视图。

### 独立乐谱窗口

`app/score/windows.ts` 按存储目录、Live Set 和 Session 复用工作区；MIDI 轨道菜单通过
`live-smith.open-score` 打开独立文档，MidiClip 菜单直接捕获精确 Clip。macOS 复用原生程序的 `score` 文档角色和 `/score`
固定入口，系统浏览器承载相同界面。`entry-menu.ts` 订阅已保存的语言设置，串行注销并
替换 SDK 菜单；系统语言模式沿用宿主侧的默认界面语言。

`window-state.ts` 独占当前草稿、编辑历史与顺序队列。每次编辑携带草稿 ID 和精确修订，
经 `score/commands.ts` 的共享 Schema 接纳。公开状态只包含界面所需的文档视图和保存状态，
完整 MIDI 演奏数据留在宿主。队列等待编辑器就绪及写入完成，打开、重载和替换在候选就绪后
整体交换草稿；关闭信号、所有者和连接检查约束尚未提交的候选。Live 授权继续由联动边界
负责。未知写入结果先按原始内容与修订协调，再发布后续修改；
保存失败保留内存稿和撤销历史。打开其他草稿、新建、导入和正常关闭先完成当前保存。
`storage/score-drafts.ts` 按 Session 单独记录独立窗口最近查看的草稿 ID。常规重开在同一存储事务中读取草稿列表与目标正文，记录缺失或目标已移除时按最近保存时间选择。指定 Clip、产物或草稿的入口优先打开指定目标。查看记录独立于正文修订和修改时间。
`new-score.ts` 解析乐器编制或模板引用。有序乐器编制可携带界面语种，用于系统语言下的默认分部名，显式应用语言优先。新建候选以预留 ID 保存，确认持久化后才切换活动草稿；提交结果未知时按同 ID 和正文核对，重试沿用已保留的候选。构造前按模板和小节数检查既有 XML 元素额度。
命名分谱的 `hiddenWords` 保存原生文字的 `annotationId`，工程引用同时保存 `sourceId`。来源索引验证对象唯一且具有普通文字语义；原生删除随事务清理引用，出现项的裁切和重排保留引用。布局投影在承接全局指示前清空对应文字叶的直接文本，保留各方向的演奏和监听偏移。窗口按精确修订取得可见词的来源身份与隐藏项的原生位置；普通布局编辑沿用同一 `set-layout` 事务。命名分谱文件只保存成稿，完整总谱保存来源和布局覆盖。

命名布局的 `partSelections` 保存原生谱表编号与声部字符串。`layout-selection.ts` 统一成员选择、连续显示编号及其反向映射；XML 分谱在复制的正文上裁出音乐，沿现有时间索引、和弦关系与声明处理保留节拍和身份。工程候选从完整来源映射至各 lane，避免出现项裁窗截断可选声部。谱表结构事务按有序 `staffChanges` 迁移选择，最后成员消失时退役对应分部或布局。评论的原生锚点保持，显示标记及相关性按可见对象映射。

分谱位置编辑在 owner 入口先恢复原生谱表，再经过工程的出现项和来源路由。回执沿相反方向恢复可见光标，稳定对象 ID 保持。独立分谱导出移除已物化的选择元数据；完整 MusicXML/MXL 保留原稿与作者布局。MIDI 继续消费原始录制及谱面演奏，在实际播放遍次内裁切连续可见段，两层工程缓存均包含 lane 的选择范围。

工作区把规范正文和当前分谱投影分别持有。新增分部被命名布局排除时，已确认的同一操作通过总谱投影交付光标，保留原布局成员与该次编辑历史。同修订正文替换会淘汰旧回执；相同正文的保存广播保留有效反馈。谱面定位与键盘焦点分别完成，后者受实际焦点归属约束。
MIDI 导出等待已接纳的编辑队列，核对草稿身份和修订后取得内存快照。窗口与嵌入 SDK 的可选 `layoutId` 由该快照中的保存布局解析；缺省为总谱。命名分谱按规范分部身份筛选实际演奏，保留来源端点、显式物理路由和使用中的控制事件。全谱的共享时间线、反复、倚音时钟与结束时点继续生效。原始元数据的端口和通道前缀归属随事件进入裁切后的编码流；无法表达的归属返回来源位置。该读取允许保存失败后的内容恢复；浏览器只接收生成的文件字节，完整演奏 backing 保留在宿主。
Live 发布沿用完整来源分部的目标身份。窗口向各发布目的地提交明确的来源或布局地址，在保存与准备前逐一核对目标分部的选择范围。谱表或声部子集保持文件导出能力，直接发布要求切换到完整布局；未筛选分部使用原流程。布局查看与保存不会触发 sourceChanged，原生音乐编辑继续遵守 Link 授权与 Edit Scope。
`publish` 与 `favorite` 命令在当前草稿保存后发布固定版本；成功发布通知 Session 目录
更新，收藏继续保留该精确版本。`open_score` 从聊天携带精确 Session 与产物 ID，窗口
所有者检查其 Live Set 归属后打开对应工作副本。

#### 窗口桥接与导出

`window-bridge.ts` 提供认证的本机 HTTP/WebSocket 通道，检查 Host、Origin、令牌与窗口
实例。文件导入走有界二进制请求，编辑走版本化 RPC。连接启动和暂时断线各有回收期限；
保存失败时保留工作区供重连。关闭会取消尚未完成的窗口启动并等待已接纳操作。Session
被实际删除后，内部回收路径可以释放其内存稿；归档或工程不匹配仍按保存约束处理。
原件导出经窗口或聊天的认证读取接口返回字节。文件格式和安全命名由
`score/export-contracts.ts` 统一定义。独立窗口和嵌入编辑器根据导出目标生成文件名，分谱名和小节范围在截短长标题时保留各自的空间。原生保存支持 MXL，以及 XML、MIDI 的通用后缀别名。MCP 使用独立的 `score` 与 `score-original` 资源读取便携 MusicXML 和原件，
较大的内容沿用受授权保护的下载通道。

`ui/client/score-window.ts` 复用共享编辑工作区，在同一工具栏提供文件菜单和导出。
谱面快捷键由画布接收，菜单和输入控件保留各自的键盘语义。原生文件选择、文档标题和
保存对话框只接受受信任顶层文档。文件编辑使用草稿存储边界，Live 写入继续由独立的
目标观察、权限和变更队列负责。

`notation/clef-engraving.ts` 将五线谱 G、F、C 谱号的声明线位映射到 VexFlow 音高和调号布局。相同中央 C 位置的谱号共用排布，谱首、行内和行末提示使用原谱号字形，并以音乐字体绘制八度数字。排版索引中的 `print-object` 赋回原生谱号对象，隐藏谱号保留音高上下文并跳过字形、点击目标与整休止避让。行末跨谱表对齐占位保留原刻谱宽度，声明捕获沿工厂的 `visible` 参数识别实际可见的修饰符。含可见曲中谱号的整小节休止按起点排布，原音值保持完整。部分取消调号时，还原号保留原音级的谱位。编辑画布、符号预览和原生乐谱 SVG/PDF 导出共用此适配。

### Live 来源与回读

`app/score/live-window.ts` 持有当前草稿的精确 Clip binding、内存 Link grant、按保存顺序
排队的修订快照与当前 Live 操作。候选列表遍历当前 Song 中 MIDI Track 的 Arrangement、Session Slot 和
Take Lane 元数据，选择后通过 `captureScoreClip` 读取完整来源。重复打开已有来源保留
修改稿；重新读取在当前草稿内协调来源，独立捕获另建新稿。运行期 binding 按草稿保留，同来源新稿各自持有绑定；
明确再次捕获优先恢复当前选中且来源身份相符的草稿，关闭重开后同样遵循这一规则。
`window-bridge.ts` 的可信入口调用 `trustedOperate`，
普通 `operate` 保持本地编辑并撤销先前 Link。可信请求捕获接纳时的连接代际，grant 与
最终写入复核该代际及实际连接；旧连接已接纳的本地保存和已开始的 setter 回执继续完成。
grant 绑定当前窗口、草稿和运行期对象，
关闭、断线、切稿、Session 失效或已观察到的 Set 切换会将其撤销。

向当前草稿追加 Live Clip 时，窗口同时保存来源文档、工程片段的位置和私有来源绑定。
Clip 标记减去来源的 `sourceOrigin` 后得到出现项的首段 `[sourceStart, sourceEnd)`。跨越循环终点的 Arrangement 出现项以 `repeatFrom` 和总时长 `playLength` 表示后续各遍。非循环片段也可用 `playLength` 保留结束标记之后的静音。捕获范围从开始标记与循环起点中较早的位置开始，负拍前奏随原生范围进入记谱。总谱与 MIDI 共用遍次序列，最后一遍按剩余时长裁切。每遍共享同一谱表和来源节点，显示选择保留遍次身份。Session 使用首次抵达循环终点或结束标记的有限区间。
Arrangement 以首个定位来源为参照；前移工程起点时，同一修订平移全部已有出现项，包含手动重复的片段。Session 位置由捕获者指定。工程历史、总谱和导出都读取文档中的出现项。来源账本保留宿主身份和原始位置；重开草稿时从当前 Song 重新枚举宿主提供的对象，核对 Song、Track、父对象和 Clip 身份。MusicXML、产物版本和素材库副本只携带文档内容。
显式出现项区间使用相对来源的实际演奏拍位，左右端点分别包含和排除。MIDI 从解析后的成对端点及控制轨道裁切，保留来源时值、PPQ 与安全可重建的入口状态。谱面按已执行的导航访问切分书写区间，每个片段保留来源节点、延音组、访问和相位。全谱拖动分别扣除排版分片偏移与来源裁切偏移，源稿和各个出现项共用工程历史。Live Clip 快照保留其真实拍位原点与结束拍，内容及谱面编辑可在不同区间中复用。

`score-binding.ts` 从实际对象读取可用的 Song 速度、音阶和 Session Scene 拍号、速度。捕获上下文与音符写入比较分离；速度或音阶变化本身不使音符基线失效。浏览器的来源上下文来自最近一次读取，当前 Set 速度单独观察。所用 SDK 没有连续选中 Clip 的订阅或完整自动化时间图，窗口通过显式来源操作确定对象。

音符快照只保存 `NoteDescription` 的已知字段，乐谱来源 ID 由本地文档持有。写入、刷新和恢复共用 `clip-note-values.ts` 的演奏值比较：省略的表现字段按默认值解析，原始字段仍按捕获形式保留。音高、拍位、时长、Clip 几何和非默认表现值继续精确核对；宿主未回读所请求的非默认值时，写入结果保持待确认。

`set-note-velocity` 将所选音头映射到来源录制音或原生发声延音，在其各记谱段写入标准 MusicXML `note@dynamics`（以 MIDI 力度 90 为 100%）。清除属性恢复各遍的谱面动态和录制值。工程、命名分谱与记谱音高视图按可见 ID 读取同一作者值。发声延音优先使用各遍的实际演奏关系。恢复静默音时按可确定的原生片段复核其音高、声部和物理路由。捕获 Clip 先按 MusicXML 非负十进制的完整数值比较各绑定片段，只有一致的合法百分比才换算为 MIDI 力度。分段值各异、非标准文本、零力度和静默谱表角色保留原捕获投影。采纳外部力度时按最终几何和绑定集中清除已生效的覆盖，录制值与更新后的记谱在同一文档中提交。 单独写入力度沿用当前节点索引。改变记谱的命令在各自的事务边界重新协调备注，使同批移动、删除或替换后的锚点指向当前成员。

`clip-refresh.ts` 在完整旧、新音符集合上检查重合组和唯一对应，再协调书写音符与演奏来源。起点、时值、音高的唯一坐标组合用于匹配；变化后的重合组、同字段冲突及不能保留记谱的变更拒绝整次刷新。互不冲突的本地与外部字段可合并。`window-state.ts` 先停止联动，以同一 SQLite companion 提交草稿和来源基线，确认保存后才发布新正文与撤销历史。读取值成为已观察基线，本地未发送的修改继续保留；撤销刷新不会把旧值当成新的宿主观测。未知保存结果先核对完整候选与基线，再恢复内存状态。

已发布音符行随本地演奏 ID 保存原生归属摘要和可核对的成员 ID。前向投影记录成员、遍次、来源与裁切状态，SDK 只接收演奏值。发布时为每行保存可证的归属，无法确证时保存 `null`。全工程目标以 `targetId` 定位账本，叶谱从演奏归属中取得。

`published-clip-refresh.ts` 按上次确认的 Live 基线、当前谱面演奏和本次 Live 读数，分别合并起拍、时值、音高、起音力度与释键力度。已发布音符的候选图保留同音高及同起拍、同持续时值的所有可能配对，并保留重复音高的时间交换解释。对余下的音符，匹配器按三项坐标对应原位，并独立比较规范化的各项表现值。若一个位置失去某个字段值，同时与它共享双坐标的另一位置获得了同一值，这也可能是音符换位，整批保留原稿。坐标完全重合的音符组按完整演奏值集合核对。普通定音音高按每个原生成员的精确实音核对，起音力度由完整演奏成员共同承载，释键力度由原生演奏确定的结束音符承载。每个时间改动以同一演奏 ID 经遍次、录制偏移和工程放置产生的精确首尾为参照，将端点改变量应用于该演奏遍次的正向时钟，再逆算共享谱拍。起音与释音分别使用倚音插时的右缘和左缘，录制音保留原始端点与记谱的偏移。叶事务一次移动和拆写各持续音，返回各自实际保留的成员。重算演奏后，按稳定 ID 核对目标的精确端点、归属、其余分轨和关联 Clip，仅为本次拆写的持续音更新成员摘要。重复访问、裁切、重新分轨或同字段冲突均保留原谱。账本保留 Live 实际返回的字段。仅确认读数时，账本在同一草稿修订单独提交，保留撤销和重做。

音符数量改变时，候选图中记录数量相等的一组仍按原有身份规则匹配。一组数量不等时，较少的一侧必须全部与另一侧的未变音乐行唯一对应，剩余行才可视为新增或删除。无法判定的替换以及删除与本地演奏改动冲突时，保留原谱。原谱已删除的音符按演奏 ID 和确认时记录的完整成员核对退役；本地独立音符只保留在原谱。新增位置沿用实际来源窗口和演奏时钟。同跨度和弦的唯一谱表和声部提供插入位置，单谱表的唯一声部或计量休止提供常规插入位置。原生增删在同一叶事务完成，包含新增成员的实际 ID、录制端点与标注保护。最终候选投影核对新增成员、完整所属遍次、其他输出和关联 Clip，然后将本次 SDK 实际读数与草稿一同确认。

前向演奏与原始录制按 MIDI 端口、通道、音键和音符生命周期索引逐键压力。账本单独保存压力键集合。回读音高时核对已确认和当前两个生命周期中涉及原键或目的键的压力。打击乐键位及涉及逐键压力的音高改动保留为冲突。力度改动沿用同一音键及录制事件。离线比较使用分轨后的完整演奏，旧 Clip 容量在重新联动写入时检查。

### 工程速度与定位标记

`set-operation.ts` 管理显式当前速度和段落定位标记同步。持久映射记录 sectionId、Song、cueId、名字和时间；来源的 Arrangement 原点负责拍位转换。操作预览包含完整动作，目的与令牌独立于音符 Link。每个最多 64 动作的计划经过现有验证、审批、作用域与预检，多个阶段共用一条工程操作和总数，后继阶段依据已持久化的身份与实际 Set 重算剩余动作。全部完成后才记录成功。每次创建返回的 cue 身份先持久化，后续命名失败可沿原身份恢复；没有返回身份的未知创建保持未确认。执行、部分结果与重查继续使用 Session 锁、进程 mutation queue、来源账本及 Session 回执。取消工程审核仅清除对应预览，音符 Link 独立保留。

`publication-operation.ts` 可为选定分部新建 MIDI 轨道和 Arrangement Clip，也可将分部映射到多条既有 MIDI 轨道的同一编曲时段或同一新 Scene。单分部可直接写入已有主轨或 Take Lane 的空时段，也可使用空 Session 槽位。`score/note-performance.ts` 统一投影纯 XML、混合来源及工程音符的 Fraction 端点、稳定身份和可见分部；发布与已发布目标的联动在解析音符演奏前限定分部，沿用总谱速度、反复与演奏终点；整工程按可见分部定位来源与轨道。音符投影保留写作演奏终点与录制原始端点，用于独立分部的 Clip 时长。计算隐藏分部的终点时使用可读的力度、遍次和起止偏移。无法解析的局部遍次没有可确认的演奏，缺失的偏移沿用记谱端点；选中该部时返回原诊断。全局速度、导航、数值 Fine 的目标与共享倚音插时继续校验各自使用的遍次。局部 MIDI 控制尾与物理通道路由属于 MIDI 文件演奏。新目标以所选分部的完整演奏为基线，保留原稿与导入原件。原始捕获目标采用可逆来源投影，新发布目标通过 `live-target.ts` 重算其分部的所有演奏遍次。音符超出新建 Clip 的播放范围时暂停同步，文档保持已保存状态。

### 批量发布到 Live

编曲批量映射与新 Scene 共用 `publication-mapping.ts` 选轨表单，读取来源分部的默认轨道。轨道令牌绑定草稿修订、视图、可选分部和实际轨道，审核沿用列表中同名分部的序号。宿主按分部顺序固定轨道身份、序号和名称。每个分部对应一条不同的 MIDI 轨道和一个 Clip，整批共用演奏终点。一次审批覆盖整批，队列内复核原稿、审批、作用域与绑定，持久化写入意图后才调用 SDK。

编曲批量映射使用 `midi` 作用域。各分部的 `existingArrangement` 记录同一工程中的主轨，共用从工程起点算起的拍偏移和时长。审核前逐轨预检，首次写入前复核全部主轨及空白区间。执行中逐轨核对目标，记录 SDK 返回的 Clip 身份和初始快照。中断后按这些身份只读回查位置、区间占用、名称和音符。部分完成时仅为已确认的分部接管联动，创建结果不明时保留待确认状态。

新 Scene 由 `publication-scene.ts` 核对追加位置和轨道，结构与 MIDI 两项作用域共同约束整批发布。创建 Scene 与写入空槽分别使用已验证的 Live 动作计划。

执行器在命名前交付 Scene 身份，账本记录返回的 Scene 和新槽位。每次配置 Clip 前核对空槽或刚创建的对象，联动只接纳回读通过的目标。恢复按返回的 Scene、轨道、槽位及 Clip 身份重查，允许移动整行后的身份匹配。只有 Scene 已创建时也会记录部分完成。缺少创建返回身份时保持待确认，重查期间只读 Live。

谱表结构在原生分部内增删行。浏览器可消费的 `staff-structure-context.ts` 从同拍声明合并后的索引读取有效槽位，`staff-structure-types.ts` 提供共同编号映射与临时 `staffChanges`。写入沿现有 MusicXML 节点、流位移和和弦晋升原语维护真实时序，按元素作用域处理缺省谱表与全谱表声明。来源结构事务调和 MIDI/Clip 绑定，谱表评论按原生 source、part 与 lane 归属迁移或脱锚。分部身份、轨道偏好和既有 Clip 目标保持。

界面与模型通过同一 ScoreOwnerEdit 合同提交；工程结构修改限定原生来源。独立窗口显式传递有序谱表变化，发起视图按原位置和幸存对象恢复光标及选区，广播和晚回执保持各视图归属。Live Link 继续比较实际投影差量并执行原授权与 Edit Scope；只改变编号且演奏相同的候选产生零写入动作。

显式 `add-part` 在原生来源内分配分部标识。批首正文、可撤销及可重做的正文都保留原分部的身份。叶谱晋升时，首个来源承接这一身份；其他来源按来源 ID 独立核对。草稿在新分部进入编辑历史和 Live 联动之前，于保存事务内复核捕获目标、有效的已发布目标及未决发布。总谱目标使用该来源的编排 lane 分部地址。结构保存按各目标登记的来源组和分部核对归属。结构保存应答待确认时，窗口保留原候选、修订、编辑反馈和手势授权。重试保存或原请求核对精确正文及 Clip 归属后接纳一次；较早入队的手势在同一草稿事务中沿用相同的归属证据。指定草稿修订的发布及来源操作在保存后复核请求修订；保存确认推进修订时，操作须从更新后的谱面重新发起。Undo 和 Redo 恢复原分部及其关联。

### 目标身份与恢复

`storage/score-live-project.ts` 的 `targetId` 标识独立宿主目标，`sourceId` 可选地限定来源文档；整工程目标使用可见分部身份。同一来源可关联多个 Clip。叶谱晋升为工程时，已绑定的 Clip 随首个来源转入工程账本，晋升前须确认叶谱的待决操作及回执。发布先持久化 intent，再执行已验证的新轨与新 Clip 动作。Session 意图记录 Track、原行和 Slot 身份，沿用审核时的 guard 与 bindings；轨道重排保留身份，槽位替换要求重新选择。新建调用前复核空槽，返回后依据真实 Clip 身份复核每次配置。executor 在 SDK 返回对象后、后续 setter 前回报真实身份；读回确认后保存目标与回执。未知创建保持待核对，重查只使用已记录的 SDK 身份。发布、音符和 Set 操作共享已有队列、作用域与未完成操作边界，开启联动仍需独立授权。
同一范围与分部再次发布时，已确认的新目标接管联动；旧目标标记为 retired，继续供历史回执解析。当前目标选择统一用于计划、窗口和工程位置计算，部分创建仅接管已确认的分部。
既有 Arrangement 轨的操作摘要固定工程键、轨道身份和起拍。一次性发送与记住轨道使用同类选择令牌。初次预检发现目标区间已被占用时，窗口返回所选拍位和相交 Clip。宿主复核原草稿修订、来源偏好及精确轨道后签发新的普通选项，表单保留选轨供调整起拍。预检固定轨道与半开空区间；创建后在每次配置前复核父轨、绝对起讫拍、播放标记和占用。恢复先核对原工程及 Song，再按实际返回的 Clip 身份读回。新轨与 Session 槽的意图把激活工程键记在操作上，既有 Arrangement 轨意图从已冻结的目的地取得它。完成回读时，基线继承创建意图的工程键；显式捕获的 Clip 在登记基线时保存当前激活的工程键。刷新、手势写入和叶谱晋升沿用这份归属。窗口为当前 Set 的基线解析宿主 handle，Link 准入与排队写入复核相同归属。来自其他 Set 的目标仍可查看，未决创建的重新观察要求匹配已记录的工程键。
草稿的 `partTrackBindings` 保存来源分部的默认 MIDI 轨。叶谱与工程首来源共用基础来源地址，其他来源使用来源 ID。总谱和命名分谱通过编排投影定位原生分部，发布音符仍取当前可见分部。偏好保存只比较原行及其工程归属，发布和 Clip 联动各自核对本次操作的目标。历史 Session 在另一个活动 Set 重绑时，其他分部保留原标签，须重新选轨。显式新部复用已释放地址时，结构保存将原默认轨道行的清理与正文一同提交。选轨和偏好应答仅携带草稿 ID、请求修订和候选列表。实际文档修订冲突通过窗口状态刷新处理。
既有轨目的地的创建预约、SDK 调用、返回身份和持久证据分别记录。活执行帧可核对同一操作并补记其真实返回证据；重启恢复只采用已保存的身份。已创建但配置不完整的 Clip 可产生零目标 partial 回执，重开与重查继续显示该结果并保留旧活动目标。重查只读取、协调账本和补记同 ID 的 Session 事件。
Take Lane 发布沿用既有 Arrangement 空段动作、单输出限制与 `existingClipCreation`。窗口的 Lane token 绑定草稿修订、来源或布局、分部及真实 Track/Lane handle；轨道偏好保存保留本次观察，重新枚举轨道或 Lane 替换旧候选。候选读取在草稿存储事务内校验持久修订与视图分部，随后同步复核连接、Set 及轨道 token 再签发。候选成功及普通失效使用紧凑回复；客户端修订与当前编辑器不一致时返回实际编辑器状态，持久草稿由其他窗口推进时提示显式重载。意图的 `existingArrangement.takeLane` 保存 `laneId`、审核行号 `takeLaneIndex` 和名称，操作摘要覆盖这些字段。`ScorePublicationPart.laneIndex` 继续表示同拍同音的输出编号。审核和每次写前核对 Lane 在原行的 handle、父轨与名称，`requireEmpty` 按绝对半开区间检查该 Lane 的占用。SDK 返回后通过 `captureScoreClip` 核对 Clip、父 Lane 和 Track，并将 Lane ID 写入基线的 `identity.parent`。恢复按稳定父 Lane 查找当前行，精确核对本次返回 Clip 的几何、标记、名称、音符和区间占用；行号变化本身允许读取，外部替换或未知内容变化保持待确认。既有 Lane 的写入沿用 `midi` Edit Scope 和原审批策略，Live 播放沿用轨道设备与路由。
音符投影复用现有 notes 模式，与 MIDI 文件编码额度分开；来源缓存、窗口扫描和演奏展开各自受实际资源预算约束。初次发布按实际动作验证每个输出，已发布目标联动按分部和 lane 校验完整候选的音符字段与容量，同时保留已确认的播放标记边界。
Live 输出按实际音高与起拍分配最少输出轨，同拍同音使用独立 Clip。稳定音符身份确定输出分配，投影目标保存输出索引；联动与撤销重算完整分部，在任何写入前确认已有输出容量。新增输出不足时保留原谱并暂停联动。重新发布按完整分部核对全部输出后接管旧目标，部分输出保持未接管状态。

### 联动与撤销

[多来源联动](../src/app/score/project-live-operation.ts)按 `MAX_AGENT_PLAN_ACTIONS` 将一次手势拆成多组计划。每组最多 64 个动作，共用本次联动授权。宿主先完成全部计划的预检，在写入队列内复核每组的目标、授权和作用域，再调用一次 SDK `withinTransaction`，将有变化的 Clip 放进同一撤销组。各目标单独记录 setter 和读回结果；已确认目标推进基线，部分成功会撤销联动。待确认的完整候选与最终紧凑回执由 `storage/score-live-project.ts` 保存，补记 Session 事件沿用同一操作 ID。

本地队列保存已接受的修订后提交对应的 Live 候选，并返回 selection/cursor。Live 操作按
Session mutation fence → activation LiveMutationQueue 顺序运行。每次编辑或撤销、重做使用
其已保存的快照与最近确认的 Live baseline 计算差量。补存时，各修订在确认保存后沿用
原手势的连接和 grant 接纳。存储事务校验当前草稿及其保存归属，
再确认该修订的投影。待确认保存的正文与磁盘精确一致且仍持有原授权时，排队中的先前修订
可以继续同步。音乐差量产生一次 setter 和对应修订的回执，纯记谱修改仅检查来源。
`createToolScope` 订阅范围变化，canonical preflight 在队列内重新观察，executor 在同步
setter 边界复查精确 binding、source revision、grant、Set 和当前范围。撤销 Link 或遇到
冲突会清空等待项，已开始的操作独立完成读回与结果记录。

`storage/score-live.ts` 在 SQLite 的 Session 记录 `live/<draft>.json` 中保存已确认完整
baseline、固定 pending candidate 和紧凑回执。大正文使用既有 file-backed SQLite 引用，
草稿摘要保持有界。写前依次确认 pending 与精确 operationId 的 `apply_requested` 记录，
在存储串行区间内复核草稿归属、pending 与已保存权限，并完成同步 setter 和读回。
结果先在单条 Live 正文中推进 baseline、释放 pending 并记录回执，再写对应 `apply_result`。
存储串行边界覆盖各次记录修改；跨记录提交由持久身份协调。未知结果保留未解决 Apply，
聊天和 MCP 共用既有恢复阻挡。显式重新检查只读取新鲜且明确选择的 binding，比较固定候选
或原 baseline，并补齐同一 operationId 的结果；存档名称、索引和身份用于比较。
捕获时直接登记 `targetGroupId`、`targetPartId` 与 `projectKey`，分别确定原 Clip 来源组、
目标分部及活动 Set。重开和重查沿用这些身份。保存后的正文失去精确目标时撤销 grant，
保留 binding 与未完成操作。已开始的操作按原 intent 完成，写回仍要求正文包含已确认的目标分部。
`linked-clip-projection.ts` 为该分部合并原 Clip、外来 Clip、MIDI 与 XML 音符；
其他分部保持独立。原组音符保留身份及表达，外来音符使用稳定的来源身份，并按各自
精确时间换算到目标 Clip。新增或修改的表达参数通过共享动作校验，未修改的观察值保留。
未绑定 XML 音符消费同一演奏投影；同一完整来源产生多个重复实例时，单 Clip 写回返回
可执行的 MIDI 导出提示，保持原来源身份的唯一性。来源身份与 Live grant 各自持有独立职责。
pending 期间本地编辑和保存继续进行；文档升级保持已有 intent、baseline 与 digest，
恢复完成后由原队列从当前修订生成后续候选。Clip 的播放和循环范围继续参与漂移检查。

## 交互式 MIDI 工具

`src/tools/` 定义不可变工具正文、参数 Schema、音符快照和 UI SDK 作者契约。
`src/app/tools/interactive-toolset.ts` 将创建、分块检查和显式运行保存接入 Session
原生工具目录，模型与 MCP 使用相同执行入口。创建者保留实际模型或 MCP 身份；
修订建立新的工具版本，选择的源版本约束本次修订。

`interactive-instance.ts` 绑定 Session、Live Set 和精确工具版本。预览接纳时复制参数、
seed 与 Session MIDI 输入，独占结果 ID；后续预览等待旧算法进程退出后再启动。
输入接纳读取已校验原始字节，再投影为音符快照。宿主独立持有 `MidiFileSettings`
version 1：源 PPQN 与按 tick 排序的 tempo/meter 事件数组；数组顺序保留同 tick
事件顺序，速度保留整数微秒/四分音符，拍号保留四个原始字节。Format 0 的地图或
Format 1 第一轨的全局地图可以继承。算法的 MIDI input/output 只收发音符，宿主在算法返回后重新附加地图。
`generate({input, parameters, seed, timing})` 的 `timing.ticksPerQuarterNote` 提供源
PPQN；无输入的生成器由实例接纳时提供 960。算法请求必带 `timing`，runner 校验 PPQN
为 1–32767 整数。算法按该精度计算整数 tick，tempo/meter 仍由宿主持有。
输出缩短到地图事件之前、源轨×通道与可选指挥轨合计超过 32 轨时明确拒绝。

控制器、音色切换、弯音、两类触后、SysEx、其他元数据、表现性释键力度及同音重叠、
未配对释键在 runner 前由 `InteractiveMidiError` 拒绝；窗口与模型/MCP 使用同一
接纳函数。错误公开固定可本地化原因，原文件保留完整字节并继续支持读取与导出。
常规 note-off 0/64 和 note-on velocity 0 归一化为 note-off 0。音符轨按轨×通道
拆分，空轨省略；缺失或空轨名合成轨名，新结果移除轨名开头的 BOM 字符，文本解码后写为 UTF-8，每轨只接受起点处
一个最多 120 字符的名称。输出统一为 SMF Format 1；各轨 EOT 使用输出段落终点，源独立轨尾归一化。

变换输出的音符位置、长度与段落终点须能由源 PPQN 的整数 tick 表示；生成器延续
960 PPQN 舍入。预览显示最终写入的 tick 数据。输出复用 MIDI writer 的音域、
时序、数量与同音重叠规则。预览可以为空，永久 MIDI 至少含一个音符。

预览只保留在实例内。保存先以预分配 MIDI ID 写入运行回执，再发布 MIDI，最后更新
完成状态。Stop 或关闭会从 Session mutation fence 移除尚未接纳的保存或恢复请求。
已确认的持久回执代表接受保存，此后 Stop 或关闭仍会等待该发布完成；
实际 Session 与 Set 权限仍在 Session mutation fence 和最终元数据写入处检查。
未知提交结果保留 run ID，显式恢复核对同一回执、MIDI 摘要及工具来源，避免重复文件。
MIDI 已发布而回执完成写入失败时返回已保存文件与 pending 状态。回执必带 `midiFile`
以固定完整宿主时序。回执输入为已保存 MIDI 产物的引用和运行快照，无输入时为 `null`。
恢复使用回执中的时序和快照。

Extension activation 拥有一个共享 QuickJS runner，模型、MCP 与独立工具实例共同
使用两个执行名额。每次执行启动独立的 Node 子进程，在 QuickJS 中进行同步 JSON
计算。临时文件优先使用 SDK 提供的目录，未提供时使用系统临时目录中的独立子目录。
父进程沿宿主授权的路径写入和清理，子进程仅获准读取解析后的 runner 文件。
算法的内存上限为 64 MiB，执行上限为 2 秒，输入和输出各限 8 MiB，外层进程
截止时间为 5 秒。独立请求测试可以注入 runner；未注册 activation 的调用使用
请求自有的惰性 runner，并在请求关闭时 dispose。SDK 没有 activation shutdown 回调，
共享 runner 的最终清理由进程退出钩子承担。工具源码和 HTML 通过精确读取获得，目录
只携带描述、版本与来源。文件导出、附件和原生拖拽入口仅接受音频与 MIDI。

独立窗口由 activation 的 `interactive-windows.ts` 管理，关闭来源聊天保留工具窗口。
macOS 支持独立原生窗口，Windows 使用系统浏览器。该运行路径按需产生 MIDI 音符快照，
Live 时钟同步和实时 MIDI 流在当前合同之外。
`interactive-window-state.ts` 拥有各窗口的参数、输入、精确修订和结果；
`interactive-window-bridge.ts` 为每个窗口提供独立 token、实例 ID 和单个 WebSocket。
首个页面连接有启动期限；已建立连接断开即关闭实例、沙箱和服务器。已接受保存仍按
运行回执的规则完成。每次操作与异步发布重查 Session 和 Set，版本或输入变更取消旧预览。

可信 `/tool` 文档复用 UI token、i18n、钢琴卷帘和已保存 MIDI 拖出组件。生成 HTML
通过现有 Plugin App sandbox 的独立 loopback origin 和 opaque `allow-scripts` iframe
加载；该注册使用固定无网络 CSP。窗口只接纳当前 frame 的固定 SDK 方法，输入由宿主
从同一 Session 的已保存 MIDI 产物中选择，源码作为 srcdoc 数据传递。SDK 使用 JSON
状态和结果引用，公开接口由 `tools/author-contract.ts` 定义。预设创建与更新使用
`savePreset(name, id?)`，有 ID 时更新该精确修订中的已有记录。可信窗口另提供移除预设。
预设变更在存储串行区间内验证可写 Session 和版本，SQLite 实际变更前再次检查窗口生命
周期、来源与 Live Set。预设快照保存当前参数和 seed，已显示结果保留运行时快照。
宿主错误、运行回执恢复与界面重载由可信文档显示。

`midi-preview.ts` 的 `createMidiPreview` 拥有钢琴卷帘、吉他指板、六线谱和五线谱的视图选择，
供聊天内联 MIDI、产物详情、素材库和工具预览复用，默认显示钢琴卷帘。
`midi-piano-roll.ts` 管理钢琴卷帘绘制、缩放和定位；`tool-midi-preview.ts` 负责工具
原始输入/结果的状态绑定和比较坐标域，供可信窗口与作者 SDK 共用。
组件共享 `styles/components/midi-preview.css`、主题 token 和 i18n。
标题、状态与重试入口位于图形显隐区域之外。视图切换等待声部读取和最新一次谱面绘制完成后
释放临时高度；OSMD 重建 SVG 时保留原视口高度，避免外层滚动容器在中间状态收缩。
声部读取期间保留已绘制视图并隐藏内容，收到音符后再更新图形。
`action-preview` 与 `midi-artifact-diff-view` 继续使用钢琴卷帘呈现 before/after 修改图层。
`action-preview.renderAll` 优先使用已捕获的动作快照，并从已校验计划中的显式 MIDI
写入动作补充音符预览，覆盖同一计划先建轨再写片段和已有聊天记录。分段替换沿用 Clip
源拍坐标。缺少观测快照的卡片只展示拟写入音符；执行结果由操作状态独立呈现。
每个工具结果携带运行时的输入快照；历史结果恢复后，比较视图沿用该快照，当前输入选择继续用于下一次运行。

### 工具内的乐谱工作副本

`LiveSmithTool.ui.mountScoreEditor` 接受乐谱产物、草稿、当前 MIDI 输入或当前运行结果。
`tools/score-contract.ts` 统一来源、状态、handle 和 UTF-8 请求预算。工具作者按同一工具目录中
`save_score_artifact` 的 `edits` 结构提交批量编辑。组件的 `add-part` 只接受内置 `presetId`。`app/tools/interactive-scores.ts` 在工具窗口内按草稿 ID 管理
`createScoreWindowState`，公开组件命令调用普通 `operate`。剪贴板使用同一所有者队列的
私有入口，可信独立窗口的手势授权与 Live 联动入口保持独立。

MIDI 捕获读取完整来源并经过 `importMidiScore`，宿主持有演奏数据和原件；作者组件
获得 MusicXML 文档视图。`storage/score-drafts.ts` 的可选 `toolSource` 记录工具作品组、
捕获版本、精确来源和副本序号。来源查询、序号分配、预留 ID 与创建复用既有存储事务，
未知确认可按该 ID 恢复。`listScoreDrafts` 由宿主限定到当前会话与工具作品组。

工具窗口共享同稿 owner，每个组件保持独立选择。frame 的激活、退役绑定真实连接和
工具版本；退役后的新命令失效，已进入的本地保存可以完成。首次捕获、编辑、撤销和
发表经过工具接纳；已绑定草稿的读取、保存、恢复、导出和最终关闭使用固定会话的
存储权限。切换 Live Set 后已打开的内容仍可保存和导出。关闭先保存全部 owner，
再释放窗口资源；保存失败保留可重试的连接与草稿。

`tool-score-editor.ts` 复用 `score/workspace.ts`、OSMD 画布、主题和翻译。
SDK 的公开 handle 在原位挂载可信子 iframe，作者通过 handle 操作文档视图。
组件继承 opaque sandbox，通过正文中的一次性 nonce 向可信顶层交付 MessagePort；
注册绑定工具代际、编辑器和视图。组件 URL 可见，主窗口令牌与私有 port 保留在可信边界内。
状态订阅先于初始读取建立，并按序列对齐；组件高度由经过来源校验的尺寸消息更新。
同稿视图共享草稿所有者，最后一个视图释放后才解除关联。

`score/clipboard-adapter.ts` 在可信操作中立即发起浏览器剪贴板请求，写入内容由准备结果
提供。原生适配器使用限定文档角色及主 frame 来源的 `scoreClipboard` 消息处理器，
只返回有界的乐谱片段。原始剪贴板文本、片段和私有 port 均不进入作者协议。
剪切由工作区等待写入成功，再复核本地生命周期、操作意图与修订，单独请求删除。
可信顶层负责剪贴板写入与私有命令转发。发送前失效的意图停止，已发送操作的失败回执
保留结果未知语义。页面销毁撤销尚未接纳的意图，宿主继续完成已接纳的保存。

`tool-editor-export.ts` 在可信父文档取得宿主当前完整文档，生成 MusicXML/MXL/PDF/SVG；
MIDI 通过认证 HTTP 出口调用 owner 的 `exportMidi`。SDK、可信父页与宿主统一计量
`{ method, params }` 的 1 MiB UTF-8 请求预算，路由封装另留 4 KiB。取消在系统保存
交接前终止生成；交接后等待真实保存结果，组件移除同样遵守此结果边界。
开发接口示例见[开发文档](DEVELOPMENT.md#嵌入乐谱编辑器)。

### 嵌入 MIDI 预览

作者通过 `LiveSmithTool.ui.mountMidiPreview(target, options?)` 挂载预览。
`options.view` 接受 `piano-roll`、`guitar-fretboard`、`guitar-tab` 或 `staff`，默认钢琴卷帘，
组件内可切换视图。吉他指板按原始精确 beat 提供拍点选择与前后音符导航；
六线谱使用与五线谱共用的记谱管线，以弦与品位表示音高。
两种吉他视图共用确定性参考指法：1–6 弦开放 MIDI 音高为 64、59、55、50、45、40，
支持 0–24 品。分配考虑重叠音的持续占弦，越界及占弦冲突的音符保留明确反馈。
指法作为显示投影保留原 MIDI；手位、跨度和实际演奏可行性由演奏者判断。

`src/score/projection/score.ts` 选择显示网格、来源拍号与逻辑页；`src/score/projection/voices.ts` 将同起止音符
合为和弦，五线谱每个谱表最多分配 4 个独立节奏声部，六线谱单谱表最多分配 6 个。`src/score/projection/rhythm.ts` 在各声部内拆分
时值、休止和延音线，长音按自身声部的节奏边界记谱；`src/score/projection/musicxml.ts` 序列化
MusicXML。网格和音名拼写使用有界的本地推导，原 MIDI 音符与时间保持精确。
`midi-notation-view.ts` 统一五线谱与六线谱，按需加载 OpenSheetMusicDisplay 2.3.1，由 OSMD 负责谱表布局、
自动换行、符干、符尾、符杠和连接线。逻辑段固定为 8 小节，密集内容依据记谱事件预算
拆页；每页随窗口宽度自动排成多行，在最高 640px 的视口内纵向滚动。
`notation/interaction.ts` 通过 OSMD 的完整音符着色接口同步符头、符干、符杠及延音线。
逻辑页边缘的延音使用同一引擎的半延音排版，页内 MusicXML 保留完整的延音配对。

五线谱与六线谱绑定所选实际来源 part；从全部 part 进入时默认首个 part，并禁用 All，退出后
恢复 All 选项。工具原始输入与结果分别保存 part 选择。
`attachments/midi-notation.ts` 定义源 PPQN、轨道索引与拍号事件；工具输入和结果的
`midiFile` 提供对应来源。谱面跟随真实拍号变更，缺省 4/4，支持分母 1、2、4、8、16、32。
自动、1/16、1/32 和三连音精度用于只读谱面预览与导出；当前网格无法表示拍号边界时显示
错误并允许调整精度，超出声部或密度范围时显示对应提示。
MusicXML 音高以 octave 0 为下界；MIDI 0–11 的分轨提供钢琴卷帘查看入口，原音高保持精确。

`src/score/projection/guitar.ts` 将同一参考指法接入六线谱 MusicXML；OSMD 负责其节奏、自动换行
与分页。量化后同一物理弦上的不同原始音符若重叠，统一拒绝该投影并提示更细精度
或五线谱，保留原指法与完整音符。`notation/export-menu.ts` 为两种记谱视图提供统一导出入口，
`notation/export.ts` 从所选实际来源 part 汇集完整小节，独立于 8 小节预览窗口。
导出与预览使用相同网格及声部投影，源 MIDI 保留原始时值。MusicXML 使用 UTF-8；
`score/mxl-export.ts` 使用 fflate 包装相同正文，首条未压缩的 mimetype 与 META-INF/container.xml 遵循 MusicXML 容器规范。完整编辑器和已保存预览先取得宿主的便携正文，工具导出通过同一权限与修订检查。
PDF 经 jsPDF 与 svg2pdf.js 将 OSMD SVG 转为白底黑色 A4 纵向矢量页面；SVG 将
所有 A4 页面堆叠到一个独立 SVG 文档。标题保留在文件名与元数据中，谱面正文由乐谱组成。
导出预算为 1024 个来源小节及 65536 个记谱事件与符头的合计工作量，保存文件上限
为 32 MiB；超限返回明确错误。

`notation/save-file.ts` 仅允许可信顶层文档调用原生 `scoreFile` 保存桥，原生端通过
`NSSavePanel` 选择保存路径。普通浏览器通过 Blob 下载保存。嵌入工具 SDK 仅向父文档
发送带请求 ID 的 side、part、format 与 grid 选择；`tool-score-export.ts` 在可信父文档
按窗口身份与当前工具状态解析输入或结果及真实来源分轨，再生成和保存文件。
组件销毁通过 `cancelScoreExport` 按 RPC `requestId` 请求可信父文档中止生成与保存；
界面重载和 `pagehide` 同样中止导出。作者 iframe 沿用既有沙箱边界。

MusicXML 结构语义参考 W3C 的 [voice](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/voice/)、
[chord](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/chord/)、
[tie](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/tie/) 和
[rest](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/rest/) 定义；
节奏分组参考 [LilyPond 符杠分组文档](https://lilypond.org/doc/v2.26/Documentation/notation/beams.html)
与 [Dorico 记谱操作手册](https://archive.steinberg.help/dorico_pro/v2/en/Dorico_Pro_2_Operation_Manual_en.pdf)。

目标须为当前作者文档普通 DOM 树（light DOM）中已连接的 `HTMLElement`；返回只读根元素
与幂等 `dispose()`。组件订阅当前工具状态和 locale，多实例各自保存选择与缩放状态。显式销毁或 DOM 移除释放订阅。
SDK 通过受限消息桥报告嵌入组件是否存在，宿主校验当前 frame 来源和消息结构后隐藏
重复的默认预览；全部移除或页面重载后恢复默认预览。沿用默认预览的工具继续使用
宿主布局。该接口沿用现有沙箱和 MIDI 快照权限边界。
保存后的 MIDI 通过既有导入或原生拖拽入口进入 Live，
由目标轨道上的乐器和效果播放。

原生启动协议区分 `chat` 与 `tool` 固定文档角色，校验原始 origin、路径及 token。
工具窗口系统关闭直接结束该独立子进程；原生文件选择仅对可信聊天主 frame 开放，
文件拖拽仅使用宿主物化的已保存音频或 MIDI。共享原生宿主在每次领取缓存文件时，
通过准备时绑定的产物引用重新检查 Session 与 Set 权限；通过后才保留副本并确认拖拽。
此前成功拖出的副本在后续权限失效时继续保留。iframe 提供权限隔离；原生系统关闭和
浏览器标签页关闭提供失控页面的退出路径。

## 对外 MCP 执行边界

`src/app/mcp/` 将本机 Streamable HTTP 请求适配到 Session 工具运行环境。
`service.ts` 拥有监听生命周期、客户端授权绑定与工具目录缓存；`server-transport.ts`
通过官方 MCP Server 和 Node Adapter 处理协议、Host/Origin 校验及 4 MiB JSON 请求
上限。资源和附件接口使用同一授权入口。客户端秘密以随机 Bearer 凭据发放，私有
存储仅保存其摘要；轮换与撤销使用凭据代次确认目标。

`src/agent/tool-execution.ts` 拥有单次工具执行和 Live 部分失败恢复状态机。
模型循环与 MCP 均调用该执行器。`src/app/tools/tool-runtime.ts` 装配同一组
Artifact、音频和 Plugin Toolset，原业务模块继续拥有 Schema 和实际执行。
`live-tool-execution.ts` 统一目标绑定、预检查、音频导入、Scope 检查与 Live 修改。
`tool-scope.ts` 订阅已提交的 Scope 变化，使同步写入边界能使用最新权限。

`tool-operations.ts` 将外部工具调用登记为 Session 操作，并保存运行、待审批和
终态事件。操作持有自身取消信号，HTTP 连接与浏览器窗口各自拥有独立生命周期。
待审批对象保留原始计划和预检查展示；审批命令只经本地 UI 桥接接收。
服务对 MCP 客户端返回操作标识和业务结果，浏览器桥接凭据由宿主自行持有。
历史中尚无结果的 Apply 记录进入共享恢复门禁；新的 Live 修改等待重新观察与
显式恢复决定。查询、取消和资源请求直接访问各自所有者，工具目录发现按需执行。

`resources.ts` 将 Session 资源映射到原有存储。小文件使用现有格式读取器；大型
文件通过 `storage/file-export.ts` 绑定数据库记录版本、分块校验摘要并流式输出。
附件上传以操作输入保存归属，音频试听结果以操作输出保存归属。

`session-fences.ts` 提供各入口共用的 Session、附件与连接配置互斥实例。
Extension 激活创建一个 `LiveMutationQueue`，同时注入窗口和 MCP 服务。
获准方案取得该队列后再次校验工程身份、权限、目标绑定和 Live 状态。
外部客户端来源写入工具事件，MIDI 和参数版本使用明确的 MCP 作者身份；音频和
Plugin 产物继续保留实际生产者信息。

服务通过官方 SDK 的工具目录变更通知刷新订阅者；每次业务调用重建运行环境并
核对当前连接授权。直接指向自身本机入口的外部 MCP 连接在连接边界被拒绝。
Session 与全局通知使用 `target` 区分界面状态、工具目录或两者的失效。
已启用 Plugin 的 MCP 组件、连接配置与授权变化使全局目录失效；Session 生命周期
变化只清除对应 Session 的目录缓存。普通进度、历史、Scope、审批模式与音频任务
更新继续刷新界面，工具目录保持缓存。音频工具由已启用的来源预先注册，移除来源时
再依据保留的任务与产物重建目录。首个音频任务的创建由 `audio-job-runtime.ts`
统一发送仅工具目录通知，覆盖连接移除与任务创建交错的情形，并保留聊天窗口的
原有刷新生命周期。每次目录读取仍验证客户端及绑定 Session 的有效性。
SDK 的 HTTP 消息构造器延迟加载，复用固定版本 Undici 的 Request/Response/Headers。
Node Adapter 加载所需的 Event 在宿主缺失时由 `event-target-shim` 提供；已有构造器保持
宿主实现。Fetch 和 Abort 能力继续由 `src/runtime/host.ts` 从宿主解析。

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
7. A Direct API transport maps normalized client function tools and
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

`storage/plugins.ts` 将原始 ZIP 按摘要存入数据库，并保存安装目录、配置和授权记录。
安装后的 Plugin 默认关闭，MCP 与 Artifact 权限等待显式授权。目录 schema 3
为每次全新安装保存独立的 `dataGeneration`，数据目录为
`live-smith-plugins/data/<pluginId>/<dataGeneration>/`。历史 schema 1/2 的安装
使用 `null` 代次，继续访问原 `live-smith-plugins/data/<pluginId>/`。显式替换
保留安装代次和对应真实目录，关闭新版本并清空旧授权。代次由存储层持有，公开
Plugin DTO 保持产品元数据与授权字段。
运行文件由已验证的 ZIP 重建到 `live-smith-plugins/runtime-cache/<pluginId>/<sha256>/`；
缓存内容发生变化时从原始 ZIP 重建。迁移前的 `runtime/` 和 `packages/` 原件保持冻结。

数据库目录记录保存替换、删除对应的 `pendingCleanup`，删除记录同时绑定目标安装
代次。清理删除数据库中的旧 ZIP、配置和运行缓存，并在卸载时清理该代次的真实
data 目录；打开目录时重试未完成清理。旧 data 清理完成后，该 Plugin ID 才能
重新安装，并获得新的随机代次。文件系统清理与 SQLite 提交分别执行，持久化清理
意图负责中断后的重试。断电后物理目录可能重现；新的安装只绑定自己的代次，从而
保持与旧数据的逻辑隔离。迁移时保存的 data 快照标记为 `preserved`，保留在数据库中，
业务读取、列举和清理均使用活动记录。

应用层删除要求 Plugin 处于关闭状态，并先清理 Session 中带命名空间的 Skill 选择。
目录 schema 3 继续读取历史 schema 1/2；兼容字段的写回发生在数据库中的下一次修改。
存储范围、进程串行边界与旧版恢复规则见[持久化契约](#durable-local-storage)。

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

`ui/tool-catalog-owner.ts` 统一宿主与浏览器的目录归属判定，依赖 Session、模型、
已启用的 MCP 来源、连接与授权、网络代理版本及音频任务是否存在。历史事件、
已有任务的进度和产物更新保持发现快照。`session-tool-catalog.ts` 从本地保存的
查询结果与任务投影音频参数建议，按现有签名匹配表单，并沿用目录的总字节限制。
建议更新保留工具定义、授权签名与发现时间；工具面板依据更新后的投影重新渲染。

内置工具的用户说明由 `ui/i18n/tool-messages.ts` 和 `audio-tool-help.ts` 管理，
通过稳定工具名映射到界面；模型调用规则仍由工具定义拥有。界面说明操作目的和
用户需要判断的后果，费用、权限、覆盖范围和输出格式变化保留。第三方工具描述
沿用提供者内容；模型能力的原始诊断数据与审批原始参数保留在可展开详情中。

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
MIDI 原件发布到媒体目录，数据库分别提交内容引用和业务元数据。存储事务内的可用
性判断保留两者的配对关系。未配对内容仍计入存储配额。缺失内容的元数据保留为不可
用记录，其他完整产物继续可用。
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
Track names are labels, never identities. Part summaries and tempo/meter event
counts are read-derived; historical artifact metadata requires no migration.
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

`delete_artifact` 在当前 Session 的 mutation fence 内检查 Set、Session 和产物所有权，
按精确版本或版本组执行删除。`storage/delete-artifacts.ts` 解析存储中的版本关系；
`storage/artifact-deletions.ts` 先持久化整组删除记录，再释放版本正文、元数据和预设
引用。删除记录保留产物 ID 和版本编号，供读取过滤、版本分配和中断后的清理使用。
Session 清理同时回收删除记录。

音频任务和工具运行恢复将已删除输出视为用户已处理的结果，避免重新下载或发布。
工具窗口根据 Session 状态通知关闭已删除的工具版本，并清除已删除的输入和输出。
聊天状态中的 `deletedArtifacts` 投影使历史卡片与其他窗口同步；历史消息、运行和
应用回执保留。素材库收藏、附件副本和 DAW 导出文件继续使用各自的文件引用。

#### 交互式工具存储

`tools/contracts.ts` 定义工具名称、说明、HTML、同步算法源码、输入类型、参数
Schema 和默认值。定义序列化后上限为 1 MiB，HTML 和源码各限 512 KiB。
定义字节按摘要保存在私有媒体存储中，版本元数据独立保存，目录读取无需加载正文。
同一工具组最多保存 256 个版本。修订创建新版本并保留精确父版本。

`tools/parameters.ts` 接收根类型为 `object` 的有界 JSON Schema，每个节点声明一个
类型。可用关键字包括 `type`、`properties`、`required`、`additionalProperties`、
`items`、`enum`、`const`、`minimum`、`maximum`、`exclusiveMinimum`、
`exclusiveMaximum`、`multipleOf`、`minLength`、`maxLength`、`minItems`、
`maxItems`、`title`、`description` 和 `default`。Schema 上限为 16 KiB、12 层和
512 个节点，参数对象上限为 64 KiB。定义中的默认参数须满足整个 Schema，
节点上的 `default` 作为注解保留。

预设保存具体版本的参数与种子。素材库收藏保留当时的预设快照，复制到目的 Session 后
可独立编辑。运行回执保存具体版本、算法协议版本、算法源码、
定义摘要、输入产物引用、实际输入与输出的音符快照、MIDI 时序、参数、种子和固定输出 MIDI ID。
每条回执以单条 SQLite 记录提交，摘要位于记录开头，便于恢复时扫描待完成回执。
完成操作只更新状态。会话用量统计及删除清理包括工具版本、预设和运行回执。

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

`storage/device-parameter-artifacts.ts` 在数据库的
`live-smith-device-parameters/<sessionId>/` 键空间保存 create-only 快照 JSON。
每份快照最多 4,096 个参数、4 MiB；每个 Session 最多 64 份、合计 64 MiB。
应用基线保持不可变；独立的小型进度记录在每次 SDK 写入前、验证回读后分别提交。
终态记录保存 Keep/Restore 决定。写入 Live 前，为进度、恢复基线和最终结果预留
空间；每个 Session 的应用历史上限为 64 MiB、256 条。Session 删除和启动时的
孤立记录协调同时覆盖快照与应用记录。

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

#### 原生文件拖放

原生聊天具备私有存储时，`ui/client/native-artifact-drag.ts` 为本地 MIDI 和音频卡片
绑定拖出控件。悬停或聚焦时向原生桥接请求准备文件。应用层校验当前 Live Set 及
未归档 Session 的归属，通过 MIDI 和音频存储的 `SessionFileExport` 读取原始文件，
再由 `storage/artifact-exports.ts` 在私有目录中写入副本。同一原生窗口内相同的
Session 与产物引用复用一次准备及同一份副本。

`runtime/native-chat-window.ts` 通过私有进程管道把文件路径交给原生应用，聊天页面
只接收对应令牌。AppKit 在发起文件 URL 的复制拖放前发送 `claim`，收到宿主保留确认后
再检查当前鼠标手势和文件，随后向系统提交拖放。窗口结束时，由仍在运行的
Extension Host 清理未领取副本。已领取副本独立于窗口和 Session 持久保留，
供接收应用引用。拖放结束状态表示系统拖放操作的结果，Live 中的导入由接收端完成。

#### Comparison and import views

`ui/client/artifact-summary.ts` owns the compact Session Inspector entry. It reads
the existing catalog at offset zero while visible, displays metadata and the
bounded page count, and links each displayed exact reference to the main page.
Its cancellable read, Session ownership and page suspension are independent of
the full library's filters, current version and media. Validated saved-artifact,
default-selection and linked import-result events refresh the visible summary;
authoritative state reconciles missed events without reloading on text tokens.
Opening the summary leaves
the main page selection intact. **Open artifact library** clears the library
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

The piano-roll component owns beat zoom and horizontal navigation, clips drawing
to its visible beat interval, and accepts notes and presentation labels without
storage, Session or Live dependencies.

`ui/client/artifact-version-comparison.ts` 统一 MIDI 与乐谱的基准选择、折叠、重试、取消和语言刷新。已选基准或实际父件被删除时保留不可用选项，由显式选择改变比较对象。各领域保留自己的结果视图。
`score/note-version-diff.ts` 比较同一作品两份不可变端点的原生音符地址、音高、拍长与精确位置，使用来源内的唯一 note ID。同组叶谱由公开修订流程保持地址空间，独立导入建立新作品。项目来源数组由晋升建立首槽，后续只追加；移除出现项保留来源。叶谱与项目、撤销后再次晋升的两个基础槽沿用这项构造关系，其他项目来源按 source ID 配对。出现项的重复、裁切与命名布局独立于此原生比较范围。
音符比较按双方有效的记谱上下文对齐音高。可证明的关系与可显示的书写值分开处理，不可对齐的音高保留显式状态。标注范围沿用同一套来源配对。唯一持久地址及语义相同的唯一解析器地址优先配对，其余语义等值标注按多重集消去。用解析器的顺序编号配对改动时，还须有相同的原生附着音符或完整作用域与拍位。位置读取使用选定快照的来源、标注类型及索引序号。拍号按原生声明定位，比较拍组、符号、弱起、独立小节线和起始偏移。单页差异按布局与物理页码定位。工程速度按保存的事件 ID 比较，工程节拍器的刻谱投影用于定位起点。

总谱和命名分谱按顶层 layout ID 比较。总谱缺少显式设置时使用默认值，首次保存或清除总谱布局会列出变更的字段。边界按持久作者目标配对，首次放置的可校准身份可与原生位置配对。当前投影提供位置说明，并为落在可见小节左线的目标提供定位。换行与分页覆盖区分继承和明确设置，明确设置的变化按边界比较。隐藏文字使用来源 ID 和原生标注身份，删除文字时保留缺失侧的布局入口。审阅备注按持久备注 ID 配对，比较文字、处理状态与原生锚点，读取相应版本的谱面来定位。各范围独立计算总数与分页，保留稳定顺序。

`app/score/artifact-diff.ts` 通过乐谱存储读取同会话、同作品的不可变版本对。 `/score-artifact-diff` 根据范围读取差异页， `/score-artifact-diff-location` 按选定的版本侧核对音符、标注、工程速度、布局或审阅备注，返回对应的预览谱面与可定位的位置。两个端点均在读取前后核对当前 Session、Live Set、归档与取消，沿用通用 HTTP 入参预算。

音符与标注范围的首页携带 `documentInfoChanges`。叶谱与各工程来源从原生 XML 读取标题、副标题、作曲、作词和版权，工程全谱使用已校验的工程资料。全谱按版本对比较，工程来源按各自保存的原生 source ID 配对。资料保留原文及作者顺序，翻页期间持续可读。

`ui/client/score-artifact-diff-view.ts` 核对范围、版本对、资料字段及定位回执。 `score/preview.ts` 在同一只读画布中展示临时来源、工程总谱或命名布局，正式版本继续持有导出身份。切换范围、基准或产物时取消旧读取，返回恢复原谱面、滚动、焦点与导出操作。
Metadata and locale refreshes preserve the viewport; selecting another part resets
the view to its first notes.
`midi-import-dialog.ts` owns transient import fields, automatic observation,
cancellation and stale-response rejection. The bound artifact is fixed when
opened from the library; multi-result tool cards may offer a file choice. The
dialog closes before invoking the shared command/confirmation flow. Plugin
results use this same importer.
`inspect_midi_artifact` in the host artifact toolset reads one exact source part with a 256-note page and `nextOffset`, allowing subsequent chat turns
to inspect the saved material without first importing it into Live.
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

聊天状态中的 `pendingArtifactSource` 从完整的来源选择上下文投影，并排除已删除的
产物；明确的 `null` 表示来源已清空或被首次消息消费。消息历史分页保持独立。
输入框的来源标签通过现有产物详情接口读取名称与版本，按会话和精确引用取消过期
读取；移除操作沿用 `select_artifact`。设备参数采集入口在当前对话的全部和参数分类中显示。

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

`storage/skills.ts` 从已验证的 Skill ID 派生数据库键，并使用与 Session 相同的
进程内存储队列。安装、替换、删除保留 `pendingMutation` 与 staging 记录，分步
提交正文及最终目录状态；重新打开时继续完成已记录的变更。迁移导入的历史 pending
变更同样在数据库副本中恢复，旧 catalog、正文及 staging 原件保持冻结。
未被目录引用的内部 staging 与临时目录记录由恢复流程清理，其他未知内容使目录
校验失败。稳定目录列举只读取摘要与记录长度，选中的正文才执行完整字节上限、
SHA-256 和格式校验。目录能力绑定到活动存储事务；事务退出前等待已登记操作完成。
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

持久化上传将浏览器的 File 直接发送至桥接端点，并用有界分块计算 SHA-256 以协调
响应中断后的结果。服务端流式暂存原件，通过有界范围读取检查 WAV/MP3。图像和文档
在各自大小限制内读取完整内容以校验格式。附件在数据库中保存按 Session 隔离的
元数据与媒体引用。创建采用 create-only 语义并在 ID 冲突后重试，提交确认失败进入
结果未知处理。启动清理在接受桥接命令前完成。媒体发布与回收规则见
[持久化契约](#durable-local-storage)。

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

`storage/audio-jobs.ts` 和 `storage/audio-assets.ts` 拥有按 Session 隔离的有界
元数据与 create-only 音频引用，保存在 SQLite。音频原件位于媒体目录。输入快照与
每个输出保持不可变，使用时验证完整性。资产元数据回执先于音频引用提交，具备完整
内容的回执才可作为可用结果。确定性的 job/role 资产 ID 允许恢复已经提交、尚未写入 job 记录的内容，
并重新验证摘要后复用。读取器绑定数据库记录 revision，更新或删除使旧读取器
失效。需要任务与可恢复资产的调用方复用同一份已验证元数据快照。单份资产与
Session 配额独立于聊天附件配额。远端就绪与本地完成分别记录；所需输出保存完整后
任务才进入本地完成状态，已保存的单个结果可先行使用。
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

各功能词典合并为同一源文案目录，共用词条保持同一语义和译值。乐谱等领域的枚举值
与显示文案分别定义；歌词延长线、音节等专业含义使用明确的源文案，提交保留原枚举值。

内置 Live 工具说明由界面目录本地化，外部 MCP 工具提供的说明沿用原文。原生宿主
通过受限的主框架桥接接收固定菜单项的本地化标签，窗口标题保持 Live Smith。

界面统一使用 `ui/client/inline-help.ts` 管理问号提示及其键盘交互，由 Floating UI
在视口内定位。较长的参考说明使用可展开的区块，错误、权限后果和导入数据损失提示
保留在对应操作界面。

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

`storage/sqlite.ts` 使用 Node 内置 `node:sqlite` 管理存储根目录中的
`live-smith.sqlite3`。Profiles、Session、事件、模型缓存、OAuth/MCP/Suno 凭据、
参数记录、User Skill 和 Plugin 配置保存在数据库中。有界的 Plugin ZIP 继续保存在
数据库的内联分块中。附件、MIDI 和音频的业务元数据及引用也由数据库管理，原始字节
保存在私有 `live-smith-media/` 目录。旧受管理路径如 `live-smith-midi/<id>/…` 用作
逻辑键。各业务模块拥有格式版本、配额和归属校验。

数据库使用通用记录表与专用事件表：

| 表 | 职责 |
| --- | --- |
| `storage_state` | 存储格式迁移状态、导入统计和通用记录 revision |
| `legacy_sources` | 已迁移原文件的身份记录，用于核定旧副本清理范围 |
| `entries`、`chunks` | 按逻辑路径保存记录；`entries` 保存长度、摘要、revision 和媒体对象引用，`chunks` 保存内联 JSON、文本及 Plugin ZIP |
| `session_event_logs`、`session_event_records` | 会话历史摘要和逐条事件，支持按 Session 与序号分页 |
| `session_event_attachments`、`session_event_consumed_attachments`、`session_event_send_receipts` | 历史附件元数据、已消费附件标识和发送回执索引 |

记录保存字节长度、SHA-256 和递增 revision。内联内容以 64 KiB 分块，记录与全部
分块在一个 SQLite 事务内提交。媒体原件以有界分块写入私有暂存区，校验长度与摘要后
按内容摘要发布，再提交逻辑引用。同一内容可由多个独立记录引用。删除或替换引用后，
媒体文件在无引用时回收。启动时清理废弃暂存和未引用对象。create-only 冲突保留已有
记录。媒体读取绑定文件身份和记录 revision，更新、删除和同键重建使旧读取器失效。
完整读取校验摘要，局部预览读取所需范围。

媒体发布先关闭暂存文件的写入句柄，再在同一目录建立正式文件名的硬链接并移除暂存名。
正式文件以 SHA-256 命名，原始文件名和媒体类型由业务元数据保存。这个发布步骤要求
存储目录所在文件系统支持硬链接；多个业务引用通过数据库共同指向同一个正式文件。

`storage/events.ts` 在 SQLite 中为每个 Session 事件保存一行，以 Session 和递增序号
定位页边界。追加只写入新事件及相关索引。Steer 回执和已消费附件的唯一性在追加事务内
检查。旧事件日志按原有顺序一次性导入，历史序号独立于时间戳。审批与恢复查询跨越完整
已保存历史，按各自所需事件类型读取。

`storage/persistence.ts` 的异步事务只负责同一进程内、同一存储目录的业务串行协调，
并等待事务内登记的操作完成。常规记录更新使用短同步 SQLite 事务；网络请求与 Live
SDK 操作保持各自生命周期。跨记录工作流继续使用已有提交顺序、pending 恢复记录和
业务补偿。SQLite 的写入锁负责数据库一致性，业务读改写顺序由进程内队列负责，
同一数据目录应由一个 Extension Host 实例使用。

SQLite 使用 `journal_mode=DELETE`、`synchronous=EXTRA`，macOS 同时启用
`fullfsync`。这些同步设置适用于数据库事务。媒体依赖文件系统写入和发布语义，突然
断电可能造成已引用的媒体缺失或损坏，读取时会按不可用内容处理。POSIX 存储目录
权限为 `0700`，数据库和媒体原件为 `0600`。数据库提交确认失败报告
`StorageCommitOutcomeUnknownError`，调用方通过已保存状态协调结果。数据库格式
未知、损坏及普通 I/O 故障会向上报告；领域记录校验失败同样阻止后续覆盖写入。

首次访问逐块导入受管理的旧文件，校验源身份、大小、修改时间、文件清单和数据库完整性。
媒体原件进入媒体目录，其余记录进入数据库。导入的数据库记录与完成标记在同一个事务
提交。已有 SQLite v1 数据库在转换前保留 `live-smith.sqlite3.v1-backup`，迁移把内联
媒体分块转为文件引用，并在同一个数据库事务提交引用和 schema 版本。导入和升级失败
时回滚数据库事务，保留旧源及已有备份，排除故障后重新尝试。历史 JSON 格式升级、Skill
pending 恢复和 Plugin 清理在导入后的数据库记录上执行。后续业务读写使用当前数据库和
媒体目录，旧受管理原件保持原样。

Plugin data 继续作为可变真实目录供子进程使用。历史安装沿用
`live-smith-plugins/data/<pluginId>/`；全新安装绑定该路径下的独立随机代次目录，
替换沿用当前代次，卸载后重装获得新代次。首次迁移将当时的普通文件另存为
`preserved` 记录；该快照保留迁移时内容，排除在业务列举、覆盖和删除范围之外。
Plugin 的后续运行可修改当前 data 目录，显式卸载按目录记录中的代次清理；断电后
重现的旧目录保持与新安装隔离。`runtime-cache/` 是从数据库 ZIP 重建的缓存，
旧 `runtime/` 保留。
原生拖出副本与 Plugin 调用临时文件仍由各自文件生命周期管理。

Session 删除先提交元数据移除，再清理数据库中的事件与关联记录。提交结果未知或
清理失败进入已有的 pending-cleanup 流程；重试前确认 Session 已删除，启动协调
继续处理孤立记录。面向 WebView 的错误保持固定类型和脱敏信息。

`storage/management.ts` 在应用设置打开或显式刷新时统计文件长度，按文件身份去重，
通过 SQLite 空闲页信息报告可回收数据库空间。迁移在同一事务保存旧源的文件身份；
旧备份候选取受管理清单与该来源记录的交集，排除可变 Plugin data。v1 升级及缺少
来源记录的数据库通过一次性校验补录来源。旧普通文件的路径、长度和 SHA-256 必须
与已保存记录匹配，v1 数据库备份的记录清单必须与当前库匹配。未确认或后来改变的
文件保持原路径，占用归入对应的文件类别。
清理命令携带已展示清单的 revision；
执行前复核清单、数据库完整性和每个文件的身份，逐项删除旧源并回收空目录。
文件变化会要求重新读取清单，部分删除后的失败保留剩余文件供刷新后重试。

`storage/session-usage.ts` 在存储区打开会话管理或显式刷新时读取会话用量。内容大小按
已保存的会话元数据、事件 payload、私有记录和会话内去重文件计算；媒体清单包含引用
归属与保留标记。浏览器按选中会话的并集估算最终失去全部引用的文件大小。SQLite 页与
索引开销由整体存储统计报告，空闲页通过既有压缩命令回收。
`/session-storage-usage` 通过本地桥接提供跨工程的用量清单，沿用认证、请求取消与参数
校验。聊天历史由 `/session-events` 分页读取，按当前工程校验会话归属。
存储列表的批量删除逐项调用 `delete_session`，沿用 Session mutation fence、任务协调
与清理恢复；部分失败后刷新清单，保留剩余选择。
清理及 `VACUUM` 使用现有存储队列。

备份、恢复、首次迁移前的停机要求与旧版兼容边界由
[开发数据指南](DEVELOPMENT.md#development-data)说明。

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

SDK `1.0.0-beta.1` exposes no Automation Envelope object or automation-point
read/write operation. Automation is therefore outside the current action and
observation contracts; no parameter-write approximation is presented as
Automation support.

### Device and sample operations

Extensions SDK 1.0.0-beta.1 accepts an exact built-in name through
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
composite partial completion. SDK 1.0.0-beta.1 exposes no Chain name, delete,
duplicate, move, zone, routing, activator, or selection API; Live Smith does not simulate
those operations through child devices.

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
`ChatSessionSummary.contextLabel` 单独投影当前工程中绑定对象的名称。活动会话与
输入框上下文共用一次观察，其他会话仅解析名称；历史及不可用对象使用持久化的
`scope.label`。该显示字段沿用桥接状态的因果合并规则，会话标题、绑定身份和
元数据修改时间保持独立。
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

Context 概览从 `liveContext` 渲染当前 Session 绑定对象的名称和种类、选区范围与可用性。
完整观察摘要仅在目标可用时通过 **Observed details (original text)** 展开。供模型使用的
目标失联提示与界面文案各自独立。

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

`/events` 使用现有 `ws` 库升级为 WebSocket；握手校验精确 loopback Host、Origin
和 bridge token。HTTP 请求继续承载 Send、命令、确认与 Stop。升级后的事件连接
独立于浏览器的普通 HTTP 连接池。每个文本消息承载事件数组，初始回放与后续
事件使用同一有序写入器。客户端发来的消息关闭事件连接。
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

Use as draft copies historical user text into the current Session's composer;
it never rewrites events, reuses a Send ID, rolls back Live work, or reattaches
consumed attachments. Replacing existing text requires confirmation, followed by
revalidation of the Session, source, draft revision, and draft-edit lock.
Generation and attachment upload leave text editing available. Draft revisions
include file additions and removals. Failed requests are restored automatically
only when their original composer draft was known to be empty and no later
draft edit occurred; other failures remain available for explicit editing. The next
Send uses ordinary admission and preserves all existing recovery history.
Historical text that would parse as a composer command is restored with the
existing idle `/queue` wrapper so its body remains a model request, not a local
command.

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
Another mutation is gated until that refresh or an explicit inspection succeeds,
and an in-loop ledger rejects semantic resubmission of actions already completed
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

`createAgentRuntime` 拥有共享的认证 loopback HTTP/WebSocket bridge、订阅、
Provider 资源和任务。每次打开页面创建独立视图，视图闭包拥有当前 Session、状态
提示、工具目录、Session claims 与 Plugin App 实例。
每个视图独立持有模型发现目录、OAuth 草稿与登录 owner，回收时执行临时认证清理；
底层 backend manager 和 Profile/provider/auth generation 互斥继续共享。
Session 数据、Send、待审批操作、Stop、存储互斥和 Live 写入队列属于共享运行环境。

`viewId` 通过 `X-Live-Smith-View-Id` HTTP 头与 `/events` 查询参数选择展示视图，
它沿用 bridge 的认证边界。Send 保持 `{ prompt, sessionId }`；Session 命令保持
各自字段。`POST /view-session` 处理选择与新建 Session，其他页面的业务命令或
待审批操作可以继续运行。选择已有 Session 读取一致快照，运行中的 Send 保持
其原 Session 绑定。

共享数据提交会通知其他视图。bridge 为每个视图保留外来失效的覆盖水位，Send
入场及请求快照读取后继续检查这两个覆盖水位。发起视图通过自己的操作响应
收敛状态；其他视图从各自 `/state` 获取当前选择对应的完整快照。命令终态携带的
发起页状态按操作归属合并共享字段；其他页保留自己的选择和展示缓存。

每次 `GET /chat` 创建独立文档视图。页面 URL 中的可选 `sessionId` 恢复当前工程内
有效、未归档的 Session 选择。Session ID 格式错误返回请求错误；不存在、其他工程
或已归档的选择沿用默认 Session 解析。
系统浏览器中的客户端随当前 Session 更新 URL，刷新或复制页面时创建新 owner 并恢复该选择。
原生窗口与 Live 内对话框保持宿主授权的初始文档地址，会话切换通过视图请求完成。
`viewId` 仅由页面配置、HTTP 头和事件连接持有；`/chat` 查询参数接受 `token` 与
`sessionId`。同一文档短暂断线后继续连接自己的视图。
最后一个事件连接断开且全部在途请求结束后，视图保留五分钟，再释放 claims、
Plugin Apps 与展示缓存。在途 Send 和待审批请求保留其视图资源直到结束；
共享 Session 与任务数据继续保留。 `runAgentFlow` owns
the modal wrapper and closes that runtime when `showModalDialog` returns.
`window-hosts.ts` retains one browser runtime per Extension activation and launches
its exact tokenized URL through the loopback-enabled system browser opener. An
opening failure retires newly created resources and reports a URL-free host error.

The saved `interfaceMode` preference defaults to `modal` for historical settings;
its decimal revision orders command responses and peer publications. The document's
host capability is fixed when created, so changing the preference only affects
future invocations. Browser documents hide the modal Close control.

`native` 模式由 `window-hosts.ts` 为每个窗口启动独立聊天运行时，并由
`runtime/native-chat-window.ts` 启动 macOS 上内嵌的 `Live Smith.app`。该应用使用
非模态 AppKit 窗口与非持久化 WKWebView 加载同一聊天页面。主框架导航和原生消息
桥接限定到启动时指定的带令牌本机 `/chat` 页面，桥接仅接收主框架消息。程序在
聊天关闭入口就绪后报告 `ready`。用户在就绪前主动关闭窗口或退出应用时，
原生应用发送 `cancelled`。宿主等待进程结束和清理流程完成，再抛出
`NativeChatCancelledError`，控制器随后正常结束本次打开。原生程序不可用或启动失败时，
控制器打开 Live 模态对话框，保留偏好设置入口。

原生聊天与 Suno 验证程序由 `runtime/native-app.ts` 解包到
`environment.tempDirectory` 下的私有目录，沿用 Extension Host 的文件访问授权。

Extension Host 仍在运行时，关闭窗口会释放聊天运行时，并由宿主清理临时程序包。
Extension Host 意外退出时，原生应用在进程管道关闭或检测到父进程变化后退出。
宿主清理流程可能来不及运行，留下临时程序包及未领取的准备副本。该清理流程依赖
宿主存活，范围限于当前运行。

Live 模态和原生窗口沿用 `requestClose` 的关闭确认，检查在途操作、待发送队列及
草稿持有者，包括非当前 Session 的草稿和只写凭据输入。原生聊天就绪后的系统关闭与
退出请求也进入该流程。草稿和凭据输入仍由当前页面持有。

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

当前工程身份由 ExtensionContext 和 SDK Song handle 建立。SDK 1.0.0 beta.1
在打开另一个 `.als` 时可以沿用 Song 与 Main Track handle，且缺少文档代次或
加载、关闭事件。此时自动工程身份检查仍保留原值，旧授权与无具体对象绑定的
待执行计划可能继续适用。对象级 preflight 能检查已绑定对象的失效；创建轨道、
修改 tempo 等操作需要独立的工程生命周期信号才能保证跨 Set 隔离。切换工程前
停止当前任务，切换后重新启动 Extension，以新的运行环境建立工程绑定。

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
