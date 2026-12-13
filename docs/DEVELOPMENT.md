# Live Smith Development Guide

[Home](../README.md) · [User guide](USER_GUIDE.md) · [Model connections](MODEL_PROVIDERS.md) · **Development** · [Architecture](ARCHITECTURE.md)

[Prerequisites](#prerequisites) · [Run from source](#install-and-run) · [Verify](#verification) · [Package](#packaging) · [Local data](#development-data) · [Backup and restore](#备份与恢复)

Use this guide to work on the extension. For a published `.ablx`, follow
[release installation](../README.md#getting-started). Before contributing,
read the [repository guidelines](../AGENTS.md).

## Prerequisites

- Node.js 24.16.0 or newer.
- Ableton Live 12 Suite Beta 12.4.15b5 or a later build with Extensions support.
- Ableton Extensions SDK `1.0.0-beta.1` and its Extensions CLI.
- `unzip` on `PATH` for package verification.

Place the SDK and CLI archives in `extensions-sdk-1/` before installing
dependencies. See the [SDK setup guide](../extensions-sdk-1/README.md) for the
download link and exact filenames used by [package.json](../package.json).
Keep the SDK archives, source, examples, documentation and license copy local.

The CLI's archive dependencies use the `glob` and `minimatch` security overrides
in `package.json`. Their CommonJS APIs are exercised by the release packaging
test, including nested assets and exclusion patterns. Keep these overrides until
the CLI dependency chain accepts patched versions directly. Run `npm run package`
when changing the CLI or these overrides.

## Install and run

From the repository root, use the path to your Extensions-enabled copy of Live.

```sh
npm ci
npm start -- --live "/Applications/Ableton Live 13 Beta.app"
```

`npm start` builds the development bundle and launches the Extensions CLI.
Keep that terminal open. With the extension enabled, right-click in Live.

| To try | Start from | Command |
| --- | --- | --- |
| Edit a score locally | A MIDI track or MIDI Clip | **Score editor** |
| Work with the assistant | A track, Clip or device | **Ask Live Smith** |

[Connect a model](MODEL_PROVIDERS.md#connect-a-model) under **Settings → Agent**
for chat. The score editor, builds and automated tests run independently of
model sign-in.

For repeated launches, copy [.env.example](../.env.example) to `.env`, set
`EXTENSION_HOST_PATH` to your application path and run `npm start`. Live Smith
reads model endpoints and credentials from saved Profiles.

### Restart after a change

The Extension Host loads `dist/extension.js` at startup. Save drafts, close
the extension windows, stop the CLI with **Ctrl+C** and run the same start
command again. Leave the Set open. Reusing the [storage directory](#development-data)
keeps local data, including Profiles and conversation history. The new host
creates a new project identity. Check the target Clip before enabling linked edits.

### Build without Live

```sh
npm run build
```

Both builds type-check the source and tests and check Extension Host compatibility.
The build compiles Tailwind entries in `src/ui/styles/` and embeds the CSS
in the dialog HTML inside `dist/extension.js`.

The document parser bundles pinned `officeparser` and SheetJS distributions.
The parser runs inside the extension. See the [vendor notes](../vendor/README.md)
for the SheetJS archive source and checksum.

### Native macOS helpers

The bundle includes two AppKit/WebKit applications for macOS 14 or later.
`src/runtime/native/chat-capsule.json` supplies the Live Smith window and
`src/runtime/native/verifier-capsule.json` supplies Suno's verification helper.
Both builds use `scripts/native-app-capsule.ts` to verify the app contents and
fingerprints of the sources, Info.plist and build scripts. When an input changes,
build on macOS with Command Line Tools to generate and ad-hoc sign universal
arm64/x86_64 binaries. Other platforms use the matching macOS-built capsules.

Native file drags use copies in the private `live-smith-exports/` directory.
An unexpected host exit can leave staged copies and temporary applications.
Use the DAW's **Collect All and Save** before removing exports a Set may still
reference. See [native file retention](ARCHITECTURE.md#原生文件拖放).

## Verification

Run the full check locally before handing off changes.

```sh
npm run verify
```

The tests use fixtures and synthetic credentials. The dependency audit needs
access to the npm registry. To isolate a failure, run the relevant step.

| Command | Coverage |
| --- | --- |
| `npm run test:core` | Core modules, storage, Live adapters, model protocols, direct requests and CONNECT-proxy requests in a restricted VM |
| `npm run test:ui` | Dialog and editor interactions in the DOM, UI modules and localization |
| `npm run build:dev` and `npm run build` | Type checking and development and production bundles |
| `npm run verify:client` | Syntax of the assembled dialog client |
| `npm run verify:plugins` | Plugin fixture manifests, file containment, tracked data, executable bits and possible credentials |
| `npm audit --json` | Dependency advisory report |

Maintainers run the check on the exact merge result. Keep private SDK archives
out of repository secrets, shared caches and privileged workflows that execute
untrusted contributions.

[Host checks](#host-checks) · [Native file drags](#原生窗口与文件拖放) · [MIDI tools](#交互式-midi-工具验证) · [Embedded editor](#嵌入乐谱编辑器) · [Score editor](#乐谱编辑器验证) · [Batch publishing](#在-live-中验证批量发布) · [MCP](#mcp-服务验证) · [Audio](#audio-service-verification) · [Plugins](#plugin-compatibility-and-author-testing)

### Test organization

Test modules live under `tests/`, mirroring their source module directories.
Test helpers live in each module's `support/` directory.
Attachment document fixtures live under `tests/attachments/fixtures/`.
Application coordinator and bridge tests use subject directories such as
`tests/app/agent-flow/`, `tests/app/agent-request/`, and
`tests/app/chat/chat-bridge/`. Audio protocol tests use provider directories
under `tests/audio-services/`. UI tests group composer, conversation, audio,
Inspector, Session, layout and internationalization behavior under `tests/ui/`.
For example, `tests/app/audio/suno/` covers orchestration, while
`tests/audio-services/suno/` covers provider requests and responses.
TypeScript checking includes production source and the complete test tree.

The [interactive window fixture](../tests/app/tools/support/window-fixture.ts)
shares the compiled renderer and SDK within a test process. Each window gets
its own storage, runtime and connection.

Typed bridge validators and Connection state/editor code are compiled through
`scripts/build-client-script.ts` for both the production dialog and its DOM
harness. `tsc` checks their public DTO references and field names. The composer
injects host-owned constants into this browser bundle before registering the
legacy bridge factory and bootstrapping the UI. Translation coverage scans both
TypeScript modules and authored script fragments recursively.

### Host checks

DOM tests exercise interaction and state. In the target Live build, also check
geometry, focus, host integration, cancellation and shutdown. Resize both the
Live dialog and the macOS window. Check that help popovers fit or scroll and
that native menu items follow the interface language.

Use an authorized test account to check OAuth login, token refresh and real
provider requests. Keep personal credentials out of automated tests.

### 原生窗口与文件拖放

自动化测试覆盖窗口启动、启动取消与回退、拖出消息协议、文件副本生命周期和聊天卡片交互。
在 macOS 的 Ableton Live 中，按[用户指南](USER_GUIDE.md#原生文件拖出)打开原生聊天，
分别将本地 MIDI 和音频从卡片拖到对应轨道，确认 Live 中出现可用的 Clip，并在关闭聊天后
检查工程仍可读取引用的音频。带未保存草稿关闭窗口时，检查取消确认后草稿仍可编辑。
实际投放由 AppKit 和 Live 处理，需在宿主中验证。

### 交互式 MIDI 工具验证

`src/tools/author-contract.ts` 是模型作者提示与窗口 SDK 类型的共同入口。
`generate({ input, parameters, seed, timing })` 同步返回音符和拍点组成的 JSON 快照。
`timing` 是必填的算法请求字段。`timing.ticksPerQuarterNote` 在变换时使用源 PPQN，
无输入的生成器使用 960。算法源码与
作者 HTML 分别执行，作者页面通过 `window.LiveSmithTool` 读取状态和发起操作。
`savePreset(name)` 新建预设，`savePreset(name, id)` 更新当前修订的既有预设。
作者页面预先加载 `src/ui/styles/tool-author.css`，复用 Live Smith 的字体、颜色、
间距和基础控件样式。可在一组控件的容器上使用 `.tool-fields`，在垂直排列的标签上
使用 `.tool-field`，并用 `aria-pressed` 表示切换按钮的状态。作者 HTML 中的 CSS
可覆盖默认样式，也可用 SVG、Canvas 和动画实现专用界面。窗口提供版本、MIDI 输入、
预设、种子、运行、保存、导出和统一音符预览，作者页面负责工具参数与专用交互。
作者页面可调用 `LiveSmithTool.ui.mountMidiPreview(target, options?)`，把统一 MIDI 预览放入自己的
布局。`target` 必须已连接到当前作者文档的普通 DOM 树（light DOM）。返回值提供只读 `element: HTMLElement`
和 `dispose(): void`；`element` 是组件根节点。组件自动跟随工具状态和界面语言，支持
输入/结果切换、缩放、定位与全曲范围；比较绑定结果中的 `input` 快照。每次挂载都有
独立的视图状态。`dispose()` 可重复调用，移除组件 DOM 后也会释放订阅。
`options` 的类型为 `{ view?: 'piano-roll' | 'guitar-fretboard' | 'guitar-tab' | 'staff' }`，
默认视图为钢琴卷帘，组件内可随时切换。吉他指板按原始精确 beat 选择拍点及导航
前后音符；六线谱通过 OSMD 显示弦、品位和节奏，并自动换行与分页。

两种吉他视图共用确定性的参考指法：标准六弦，1–6 弦开放音的 MIDI 音高依次为
64、59、55、50、45、40，品位范围为 0–24。映射按音符持续时间处理占弦，越界或
占弦冲突导致无法表示的音符会显示反馈。参考指法用于查看音高与弦位的对应关系；
实际演奏仍需判断手位和跨度。视图保留原 MIDI 音符与时间。

`staff` 与 `guitar-tab` 提供所选一个真实来源 part 的只读记谱视图。从全部 part 进入时默认首个 part，记谱视图期间
禁用 All，退出后恢复原选择；工具原始输入与结果分别保存 part 选择。谱面以 8 小节
为逻辑段，密集内容按事件预算拆页，OSMD 根据窗口宽度自动换行，最高 640px 的视口
支持纵向滚动。五线谱每个谱表支持最多 4 个独立节奏声部，六线谱单谱表最多 6 个；
同起止音符合为和弦。同一弦上的不同原始音符若在量化后重叠，投影返回错误并提示
更细精度或五线谱，保留原指法与完整音符。
谱面精度可选自动、1/16、1/32 或三连音，用于预览与导出的量化，原 MIDI 保留精确时值。
谱面跟随来源拍号变更，缺省 4/4；支持分母 1、2、4、8、16、32。当前精度无法表示
拍号边界时显示错误并允许切换精度。源 PPQN 与拍号经 `MidiNotationTiming` 传入，
工具 SDK 的输入对象和结果对象均提供 `midiFile`，包含 `version: 1`、`ticksPerQuarterNote` 与
`globalEvents`。窗口未选择输入时，状态的 `input` 为 `null`。
`src/score/projection/{score,rhythm,voices,musicxml,guitar}.ts` 负责有界的记谱适配，`midi-notation-view.ts`
通过 OpenSheetMusicDisplay 处理 MusicXML 排版。
两种记谱视图共用 PDF、SVG、MusicXML、MXL 导出菜单；导出从当前输入或结果的所选来源
part 汇集完整小节。PDF 为 A4 纵向白底黑色矢量页面，SVG 将这些页面纵向堆叠为
独立文档，MusicXML 保存 UTF-8 记谱数据，MXL 压缩相同正文。导出限制为 1024 个来源小节、65536 个
记谱事件与符头的合计工作量及 32 MiB 文件大小，超限返回错误。
`notation/export.ts` 按需加载 jsPDF 与 svg2pdf.js，`notation/save-file.ts` 在可信顶层
原生窗口调用 `NSSavePanel` 保存桥，浏览器使用下载。嵌入 SDK 发送请求 ID 和
side、part、format、grid 选择，由父文档的 `tool-score-export.ts` 解析自有状态并导出。
组件销毁时通过 `cancelScoreExport` 按 RPC `requestId` 中止父文档中的生成与保存；
重载和 `pagehide` 同样中止导出。实现边界见 [架构说明](ARCHITECTURE.md)。
```js
const preview = LiveSmithTool.ui.mountMidiPreview(document.getElementById("preview"));
// 页面主动结束该预览时释放组件。
preview.dispose();
```

存在嵌入预览时，窗口隐藏默认预览；全部移除或作者页面重载后恢复默认预览。
通用表单使用标准 HTML 控件和既有注入样式。`midi-preview.ts` 的 `createMidiPreview`
统一四种视图，供聊天内联 MIDI、产物详情、素材库和工具预览复用。
`tool-midi-preview.ts` 负责工具原始输入/结果的状态绑定；宿主与作者 SDK 共用这一层。
组件样式由 `styles/components/midi-preview.css` 提供，沿用相同主题 token 和本地化。
操作预览和产物差异视图继续通过钢琴卷帘显示 before/after 修改图层。
DOM 测试覆盖坐标域、缩放和定位交互。
发声验证使用保存后导入或拖入 Live 的 MIDI，并检查目标轨道上的乐器和效果。
完整的隔离、参数与持久化边界见[架构文档](ARCHITECTURE.md#交互式-midi-工具)。

本地测试包含独立运行器、真实 SQLite 存储、模型工具调用、浏览器脚本和受限消息桥。
`tests/ui/tools/fixtures/` 提供测试用的步进鼓机、和弦生成器和 MIDI 变换器定义。
检查窗口布局时使用实际浏览器，检查 macOS 原生关闭与 MIDI 拖出时使用 Ableton Live
宿主。窗口测试使用测试 Session；实际拖出前准备独立测试工程。

### 嵌入乐谱编辑器

`LiveSmithTool.ui.mountScoreEditor(target, { source, fresh? })` 复用独立窗口的乐谱工作区、
选择、输入、撤销和导出控件。目标须已连接到作者文档的普通 DOM 树。
`source` 支持以下四种精确来源：

- `{ kind: 'score-artifact', artifactRef }`：当前会话中的乐谱版本。
- `{ kind: 'score-draft', draftId }`：当前会话中的已保存草稿。
- `{ kind: 'midi-input', artifactRef }`：工具当前选择的 MIDI 输入。
- `{ kind: 'midi-result', resultId }`：工具当前运行结果。

MIDI 来源读取完整文件并建立独立工作副本。相同来源默认恢复已有副本；显式设置
`fresh: true` 可重新捕获 MIDI 来源。再次运行工具保留已打开的乐谱草稿。
`LiveSmithTool.ui.listScoreDrafts()` 返回当前会话、当前工具作品组的已保存 MIDI 工作副本，
可用于窗口关闭后的恢复入口。

```js
const toolState = await LiveSmithTool.ready();
const editor = LiveSmithTool.ui.mountScoreEditor(document.getElementById('score'), {
  source: { kind: 'midi-input', artifactRef: toolState.input.ref.id },
});
await editor.ready();
const state = editor.getState();
await editor.saveVersion(state.workspace.document.revision);
```

多来源工程的 `state.workspace.sources` 列出各来源的 `id` 和标题。用 `editor.getSourceView(sourceId, expectedRevision)` 读取该来源的谱面 XML，再把其中的音符或标注 ID 传给 `editor.edit(edits, expectedRevision, sourceId)`。修订号取自 `state.workspace.document.revision`。一次撤销作用于整个工程，各个挂载窗口可以查看不同的来源。

`editor.getView(expectedRevision, { sourceId, layoutId, pitchView })` 可显式读取总谱、命名分谱或来源的音高表示；`sourceId` 与 `layoutId` 互斥，二者都省略时读取总谱。`pitchView` 为 `written` 或 `concert`。返回文档的 `pitchView` 表示该 XML 中音高值的解释方式。用 `editor.edit(edits, expectedRevision, sourceId, view.pitchView, layoutId)` 提交编辑，沿用读取时的来源或布局。省略选项时，叶谱和来源采用原生表示，工程总谱与命名分谱优先采用书写表示；按当前可见范围受标准记谱限制时返回可表达的实音。默认编辑采用同一解析结果，显式模式按所指定的表示解释。查询结果只交给调用方，各组件的查看模式独立。

在命名分谱上编辑音乐或审阅备注时，用分谱的显示谱表编号和可见 ID 构造命令，再调用 `editor.edit(edits, expectedRevision, undefined, view.pitchView, layoutId)`。总谱编辑省略来源和布局参数。

#### 读取分部与谱表

`editor.getStaffTuning(position, expectedRevision, { sourceId, layoutId, pitchView })` 读取指定谱表拍位的调弦。`position` 包含 `partId`、零基 `measureIndex`、精确四分音符分数 `offset` 和一基 `staff`。结果包含实际 `documentRevision`、`pitchView`、显示 `position`、原生 `source.position`、弦数、各弦的裸弦音名、有效空弦音高与 `declaredHere`，以及变调夹值。弦号从谱面最上方的 `1` 开始；未知值为 `null`。该读取保持组件当前视图和草稿内容。

调弦写入使用 `set-staff-tuning`，字段为 `position`、可选 `strings: [{ string, pitch }]` 和可选 `capo`。`pitch` 沿用 `WrittenPitch`，表示加变调夹前的实际空弦音；两种音高视图使用相同值。省略字段保留现状，`null` 撤去本拍局部声明，`capo: 0` 明确关闭变调夹。

调弦命令的坐标与 `edit` 参数须来自同一视图。

| 编辑视图 | 命令的 `position` | 提交调用 |
| --- | --- | --- |
| 总谱 | `tuning.position` | `editor.edit(edits, tuning.documentRevision, undefined, tuning.pitchView)` |
| 命名分谱 | `tuning.position` | `editor.edit(edits, tuning.documentRevision, undefined, tuning.pitchView, layoutId)` |
| 工程原生来源 | `tuning.source.position` | `editor.edit(edits, tuning.documentRevision, tuning.source.sourceId, tuning.pitchView)` |

聊天及 MCP 使用 `inspect_score_artifact` 的 `staff-tuning` 分页读取调弦，并按上述坐标规则调用 `save_score_artifact` 保存新版本。

通过 `editor.edit` 提交 `{type:'set-note-playback', noteId, muted, probability, velocityDeviation}` 可编辑完整持续音的播放设置。至少填写一个字段，省略保持原值，`null` 清除该字段的作者覆盖并恢复录制值或默认值。静音为布尔值；概率范围 0–1，力度偏移范围 −127–127，两者允许有限小数。明确的 `false`、`1` 和 `0` 与继承分别保存。聊天及 MCP 的 `inspect_score_artifact` 在 notes 分页返回可确定的三个有效值；无法确定的字段为 `unavailable`。`save_score_artifact` 接受同一命令，并沿当前修订与来源作用域写入。

`editor.getStaffRole(position, expectedRevision, { sourceId, layoutId, pitchView })` 使用同一谱表坐标读取有效 MusicXML 角色，返回 `documentRevision`、`pitchView`、显示 `position` 和原生 `source`。读取得到的 `role` 可为 `regular`、`alternate`、`cue`、`editorial` 或 `ossia`。未知或冲突的导入值为 `null`，没有角色声明时沿用 `regular`。布尔字段 `declaredHere` 标识原生拍位是否含局部声明。读取可用 `sourceId` 或 `layoutId` 指定视图。

用 `set-staff-role` 提交 `position: inspection.source.position` 与 `role`。可写入 `regular`、`alternate` 或 `ossia`，传 `null` 清除本拍局部声明并恢复继承。`alternate` 用于同一分部内有前一谱表的并列记谱。以 `editor.edit(edits, inspection.documentRevision, inspection.source.sourceId, inspection.pitchView)` 提交。工程写入使用查询返回的原生来源 ID，作用于该来源的各个出现项。

`role: 'ossia'` 可带整数 `size`，表示标准谱表高度的百分比，范围 50–100，默认 75。`editor.getStaffRole` 在小谱表上返回有效的 `size`，在换乐器的拍位还会返回 `instrumentChange` 的 `presetId` 和 `label`。

`set-instrument-change` 使用同一原谱 `position` 和乐器 `presetId`，可选 `label` 指定 1–120 个字符的谱面标记。命令的 `presetId` 枚举取自内置目录中带 MIDI 音色的单行有音高五线谱预设，如 `trumpet-bb`、`bass-clarinet-bb` 和 `baritone-saxophone`。删除时只传位置和 `presetId: null`。独立总谱或工程来源谱的单谱表分部可写入，程序会保留实音并更新书写音与演奏音色。通用文字和谱号操作保留切换标记的整组关联。

#### 布局与标注

布局的 `frontMatter` 独立于纸张设置。通过 `set-layout` 提交完整布局，附加 `frontMatter: { cover: true, blankPages: 1 }` 即可在封面后留一页空白。两个字段均可单独使用。`blankPages` 接受 1–8 的整数，移除对应字段即可取消设置，两个字段都移除时省略 `frontMatter`。分页预览和整份 PDF、SVG 使用选定布局。导出小节选区只保留正文。原生来源视图独立于布局。

`pageOverrides` 按物理页码保存单页设置。每项包含唯一的正整数 `pageNumber`、`paper`、`orientation` 和毫米单位的 `margins`。例如 `{pageNumber: 2, paper: 'a4', orientation: 'landscape', margins: {top: 15, right: 15, bottom: 15, left: 25}}`。封面和空白页计入页码。各页共用布局的谱表高度与谱行间距。删除最后一项时省略该字段。

通过 `set-layout` 在布局中加入 `measureSpacing: [{ partId: 'P1', measureIndex: 1, percent: 150 }]`，即可调整 P1 的第二小节。比例为 75–300 的整数，100 表示正常间距。读取结果的 `layout.measureSpacing` 存放持久位置和比例，`positions.measureSpacing` 提供当前小节坐标。修改已有行时保留该行的 `target`，删除对应行可移除设置。当前视图只包含可见位置，经裁切的小节坐标从零重新计数。

`insert-annotation` 和 `update-annotation` 可为 `words`、`rehearsal`、`dynamics`、`tempo`、`harmony` 和 `figured-bass` 指定印刷偏移。已有的 `lyric` 也可更新偏移。字段 `relativeX` 向右为正，`relativeY` 向上为正，单位为十分之一谱间。文字组和力度组由首项定位，和弦更新时传入 `chordIndex`，偏移作用于整个和弦符号。读取 `editableFields` 确认可写的轴。更新时省略某一轴会保留原值，`0` 表示显式零偏移，`null` 移除该轴的偏移属性。工程段落由工程的段落命令管理。

在嵌入式编辑器中，`getMidiControls({}, expectedRevision)` 读取可编辑轨道和当前事件页。工程须传第三个参数 `{sourceId}`。选择带 `notation: true` 的分部轨道时，使用该轨道的 `groupId`、`trackId` 和 `channels` 中的通道号。写入刻度以 960 PPQ 计算，范围为 0 至 `endTick`。导入 MIDI 使用轨道自身的 `ticksPerQuarterNote`。将 `insert-midi-control`、`update-midi-control` 和 `remove-midi-control` 作为独立批次交给 `edit`。更新、删除时使用原事件的 `eventId`，同拍排序可指定 `beforeEventId`。

#### 声部与编排

`set-beaming` 的 `noteIds` 可跨连续小节和谱表，须选齐同一分部、同一书写声部中的连续节奏位置和已有符杠组。`change.kind` 支持 `group`、`auto`、`split-primary` 和 `split-secondary`。断开主杠或次级杠时，用 `change.beforeNoteId` 指定新组首音，使用音符身份区分不同小节的相同拍位。

`split-voices` 和 `merge-voices` 均使用 `noteIds`，选中一个音头即包含整个和弦。拆分时可传 `voices` 指定从高音到低音的声部名称，数量至少覆盖最大的同时起音组。合并时用 `voice` 指定目标声部，默认值为 `"1"`。返回的 `edit.selection` 包含编辑后的音符 ID，可继续用于下一次编辑。选区跨越裁切或反复位置时，在对应的 `sourceId` 下使用来源音符 ID。

跨谱表命令沿用 `noteIds` 和 `edit.selection`，选区限定在同一分部，谱表编号从 1 开始。以钢琴为例，先提交 `{type: 'split-staves', noteIds, upperStaff: 1, lowerStaff: 2, splitPitch: 60}`。分界 `splitPitch` 是 1–127 的整数，按实音比较，等于分界的音归上方。可用 `upperVoice`、`lowerVoice` 分别指定声部，默认均为 `"1"`。合并时从至少两个谱表选音，提交 `{type: 'merge-staves', noteIds, staff: 1, voice: '1'}`，省略 `voice` 时使用 `"1"`。目标谱表须在乐段中存在。覆盖目标音符、破坏连音或改变录音控制路由的修改会使整批操作回滚。

工程视图可带 `sourceFingerings`，以显示音符 ID 为键，值为 `{ sourceId, localNoteId, measureIndex, staff }`。它标识无法在裁切位置表示、因而显示为括号来源指法的续音；`measureIndex` 是来源小节的零基序号，`staff` 是一基谱表号。该映射用于显示参考和定位原音符，弦品编辑仍提交当前可见 ID，由宿主按片段上下文映射。读取来源后，可用其 `localNoteId` 和 `sourceId` 编辑原起音。普通音符和来源视图省略该映射。

`state.workspace.occurrences` 列出各出现项的 `id`、`sourceId`、`at` 和可选 `laneId`、`sourceStart`、`sourceEnd`。在整谱调用 `editor.edit([{ type: "move-occurrence", occurrenceId, at: "5/2" }], revision)` 可设置起拍。以 `place-occurrence` 提交 `sourceId` 和 `at` 放置一次，加入 `laneId: original.laneId ?? original.id` 可沿用原谱表。以 `set-occurrence-window` 提交 `occurrenceId` 和一对精确的来源演奏端点，可设置半开区间 `[sourceStart, sourceEnd)`。两个端点都传 `null` 时恢复完整来源。`place-occurrence` 也接受一对来源端点。原样重复现有片段时，传入相同的 `sourceId` 和 `repeatOf: occurrenceId`，省略来源端点和循环字段，保留原片段各遍的末端控制事件。以 `remove-occurrence` 提交 `occurrenceId` 可移除片段。编排命令单独成批提交。聊天工具用 `inspect_score_artifact` 的 `occurrences` 分页获取同一组标识。

工程总谱支持以下编排命令。拍位为从零开始的四分音符拍数字符串，允许分数。整批沿用当前工程修订，省略 `sourceId` 与命名分谱的 `layoutId`。

- `{ type: "copy-project-range", start: "2", end: "8", at: "16" }` 将各谱表在工程区间 `[2,8)` 内的片段关联复制到第 16 拍。目标与现有片段冲突时整批回滚。
- `{ type: "split-occurrence", occurrenceId, at: "9/2" }` 在工程第 4.5 拍拆开该片段。前段保留原 ID，后段使用新 ID。
- `{ type: "join-occurrences", firstId, secondId }` 按播放顺序合并同来源、同谱表且能连成单一区间或循环的相邻片段。工作区的 `occurrences[].joinNext` 提供可组合的下一片段 ID。合并保留前段 ID。

编辑后从返回的 `workspace.occurrences` 读取新标识。模型和 MCP 通过 `inspect_score_artifact` 重新读取 `occurrences` 与 `documentRevision`。

创建独立乐章时，用 `inspect_score_artifact` 的 `movement-bars` 分页获取来源小节。每项的 `label` 是印刷编号，`index` 是从零开始的书写顺序。工程需指定 `sourceId`。向 `save_score_artifact` 提交 `label` 与 `movement`，生成新的乐谱产物。若本轮已选定继续创作的版本，保存操作只接收该版本的编辑。

- 提取使用 `movement: { artifactRef, expectedRevision, first, last }`。两个索引均包含在内，`expectedRevision` 取产物的 `documentRevision`。
- 合并使用 `movement: { artifactRef, expectedRevision, append: { artifactRef, expectedRevision } }`。两端分别指定产物版本，工程来源在对应的对象中附上 `sourceId`。合并使用完整来源谱。

#### 编辑命令与修订

调用方在挂载前检查来源是否可用。返回 handle 提供 `ready`、`getState`、`onStateChange`、
`getView`、`getSourceView`、`getStaffTuning`、`getStaffRole`、`edit`、`history`、`save`、`reload`、`saveVersion`、`export` 和幂等 `dispose`。
编辑采用 `ScoreOwnerEdit[]` 与 `expectedRevision`，整批原子提交；`history` 接受 `undo` 或
`redo`。状态中的文档提供可编辑的 MusicXML 视图，宿主持有完整演奏来源。
`set-cue` 使用 `noteId` 与 `enabled` 修改完整逻辑持续音；多选作为同一批命令提交。`ScoreNote.cue` 从规范 XML 派生，播放投影保留独立控制事件，来源 backing 和原件保持完整。
`set-part-name` 与 `set-part-abbreviation` 使用分部 ID 编辑普通文字，后者接受 `null` 删除缩写；
目标存在全局格式化显示时，设置 `resetDisplay: true` 可移除该字段的显示覆盖。
`reorder-parts` 的 `partIds` 包含全部分部 ID，调整顺序时保留分部组成员。
`delete-part` 使用 `partId` 删除分部及其演奏绑定；每个命令执行后至少保留一个分部。批次可先新增再删除，已保留的全谱控制随结构迁移。
`add-staff` 使用 `partId`、一基 `referenceStaff`、`side: "above" | "below"` 和可选 `clef: {clef, octaveChange?}`。新谱表继承参照行的有效初始设置并采用 regular 角色；省略 clef 可保留 TAB、percussion 等原生谱号。`delete-staff` 使用 `partId` 与一基 `staff`，每个有效上下文至少保留一行。工程中须指定 `sourceId`，使用来源中的原生分部 ID。同一批命令按前一条完成后的编号执行。
结构回执的 `staffChanges` 按执行顺序提供 `{type: "add" | "delete", partId, staff}`，staff 表示新增后的序号或删除前的序号。窗口、工具和工作区接受部分编辑反馈；仅明确的 `selection` 替换选区，省略时沿幸存对象 ID 保留选择。`cursor` 属于最终候选位置，调用方对旧数字位置应用结构映射后应避免再次映射最终 cursor。所有改动共享保存、撤销和重做历史。

`insert-measures` 使用 `partId`、`staff` 和可选 `voice` 选择参照谱表；`beforeMeasureIndex` 为参照分部的原小节边界，等于小节数时使用该部最后右小节线，省略时追加至完整乐谱末尾。可选 `count` 默认 1，自由节拍使用 `durationBeats` 指定每小节四分音符拍数。
`create-tuplet` 使用 `position`、`actual`、`normal` 与 `unit`（`WrittenDuration`）建立完整的一组休止占位，回执给出 `tupletSelection` 和第一个输入游标。用相同单位的普通 `insert-event` 填充，按回执游标前进。`edit-tuplet` 使用组 ID `tupletId` 与 `change`。可设 `{kind:"ratio",actual,normal}`、`{kind:"bracket",visible}` 或 `{kind:"dissolve"}`。前者重排完整等分组，后者恢复各单位的普通时值。通过 `inspect_score_artifact` 的 `tuplets` 段读取组 ID 和音符成员。
`transform-events.target` 使用 `{partId, measureIndex, offset}` 或 `{partId, sharedAt}`，两种时间地址互斥。粘贴目标复用该地址并携带 `voice` 与 `staff`；普通输入游标仍为原小节位置。
提交 `pitchView` 时，`transform-events.pitch.basis: "written"` 按该表示的记谱音程解释；`sounding` 与保持实音的移动继续按发声处理。各持续音根据自身和目标谱表的有效上下文换算，预览与提交使用同一规则。
`add-part` 要求唯一的 `partId`、`referencePartId` 和一基 `referenceStaff`，并指定内建 `presetId`。`name` 可选。可信工作区及本地模型还可用私有乐器的 `instrumentId` 与 `instrumentRevision` 代替 `presetId`。新分部沿用参考分部的小节和拍号，参照谱表确定初始调号。多谱表有效拍号不一致时拒绝。新增分部不自动绑定来源，回执提供首个输入位置。名称和顺序操作不产生反馈，混合批次返回最后一个有意义的选择或游标。
`insert-event.placement` 可取 `empty` 或 `overwrite`；缺省 `empty`，界面输入使用 `overwrite`。覆盖限于目标谱表和声部的输入时段，延续片段与未覆盖来源保持可追踪。
`set-clef` 要求 `partId`、一基 `staff`、零基 `measureIndex`、精确四分音符偏移 `offset` 和 `clef`，可选 `octaveChange` 和 `declarationId`。编辑初始谱号时显式提交目标分部的首小节与 `offset: "0"`。`set-key-signature` 指定升降号数、调式和谱表作用域。`set-time-signature` 用 `scope: 'part' | 'score'` 调整分部或来源全谱的小节划分。`move-declaration`、`delete-declaration` 使用 `inspect_score_artifact` 的 `declarations` 段返回的稳定 ID。

为下谱表指定 6/8，可提交 `{ type: 'set-time-signature', scope: 'staff', partId: 'P1', measureIndex: 0, offset: '0', staff: 2, groups: [{ beats: 6, beatType: 8 }] }`。新建时省略 `declarationId`，修改时沿用目标谱表拍号的 ID。局部范围要求一基 `staff`，弱起 `pickup` 由分部或全谱设置。移动时在 `position.staff` 指定目标行。分谱使用当前显示的谱表编号，宿主将其映射回来源。在 `scope: 'staff'` 中设置 `independentBarlines: true` 可按当前谱表的拍号独立划线。编辑时省略此字段保留已有选择，显式传 `false` 恢复共享小节线。工程拍号生效期间，工程视图支持新建和修改可见的独立拍号，其他局部拍号从来源视图编辑。
音符标记、泛音、倚音、延音及演奏线条、小节线、反复与跳转共用 `insert-annotation`、`update-annotation`、`delete-annotation`。具体判别联合由 `src/score/symbol-types.ts` 定义，字段接纳由共享 Schema 提供。修改 imported 对象时先读取 `editableFields` 和诊断，再提交对应字段。
`set-project-meter` 使用 `at`、`groups`、可选 `eventId` 与 `symbol`；零拍的 `pickup` 和后续位置的 `firstBarLength` 表示首个短小节长度，传 `null` 清除。`set-project-tempo` 使用 `at`、`bpm` 及可选 `ramp: {endAt,endBpm}`；省略 ramp 即普通速度点。`remove-project-timing` 使用 `eventId`。这些工程命令单独成批，在完整工程视图提交，可将独立文档升级为工程。模型以 `inspect_score_artifact` 的 `timing` 分页读取相同事件，组件从 `state.workspace.timing` 取得状态。

工作区的 `layouts` 返回 `ScoreLayoutRead[]`，每项的 `layout` 是可原样回写的作者设置，`positions.breaks`、`positions.splitBefore` 和可选的 `positions.measureSpacing` 分别与作者行一一对应。位置项中的 `measureIndex` 仅在当前可打印时存在，`positionLabel` 描述原位置。`foldedPass: true` 表示该目标与另一遍共用同一印刷小节，重新选择该小节会捕获另一遍。通过省略 `sourceId` 的独立批次提交 `set-layout`（完整 `ScoreLayoutInput`）或 `remove-layout`；修改页面或文字显隐时展开读取项的 `layout`，保持其他字段。命名分谱的 `partIds` 使用完整文档中的规范分部 ID，省略时包含所有分部。`full-score` 是保留的总谱 ID。命名分谱的 `hiddenWords` 条目使用普通文字的原生 `annotationId`，工程条目还包含该文字的 `sourceId`。通过 `section="annotations"` 读取叶谱或指定来源的原生 ID；编辑布局时，仅在引用条目内提供来源 ID。移除一条引用即可恢复该文字。模型通过 `inspect_score_artifact(section="layouts")` 列出设置，使用 `section="xml", layoutId` 分页取得同一版本的可移植 MusicXML。
`ScoreLayoutInput.partSelections?: {partId:string;staves:{staff:number;voices?:string[]}[]}[]` 细化命名分谱中的可见音乐。`partIds` 仍选择分部；未列入 `partSelections` 的可见分部完整保留。`staff` 使用原生一基编号，`voices` 使用区分大小写的原生声部字符串；省略 `voices` 包含整行，明确选择可在部分时段为空。选择数组非空，各层身份唯一。总谱保持完整内容。工程的分部地址使用 lane 的显示 ID，来源视图继续使用原生地址。

从分谱提交音符、拍位、标记、剪贴板和检查请求时传递同一 `layoutId`、修订号及音高视图。宿主将连续的显示谱表编号映射回原生行，再使用既有工程来源路由；返回光标映射到该分谱。`set-layout` 与 `remove-layout` 仍修改 owner 布局。只切换或保存选择不会修改音乐来源。完整文件保留筛选配置，独立分谱文件物化所选内容；MIDI 从来源演奏裁出相应连续段。

`ScoreLayoutInput.multiMeasureRests: { splitBefore: [{ partId, measureIndex }] }` 启用当前布局的自动多小节休止；空数组使用自动分界，省略该设置沿用原谱的休止写法。新建或重新定位分界使用完整文档的规范分部 ID 与零基小节索引。已有行使用读取结果中的 `{target}` 保留作者位置；换行和分页条目另含 `kind`。宿主在当前修订内解析小节地址，持久化精确的原生或工程来源位置。保留引用须属于同一布局的同一集合。`positions` 是读取结果，不提交到 `set-layout`。界面、MusicXML/MXL、PDF 与 SVG 使用同一可打印投影，窗口临时展开状态独立于保存布局。
`insert-event`、`set-duration`、`delete-events` 和剪贴板剪切、粘贴可携带 `insertion: { scope: "voice" | "part" | "score" }`。范围作用于单份来源。多来源工程通过 `sourceId` 提交这些操作。

#### 导出与组件生命周期

`export(format, expectedRevision, { signal, layoutId, pitchView }?)` 支持 `midi`、`musicxml`、`mxl`、`pdf`、`svg`，
所有格式都可用 `layoutId` 导出已保存的分谱，省略时导出总谱。MusicXML、MXL、PDF、SVG 可用 `pitchView` 选择实音或书写表示。MIDI 按布局的分部、谱表和声部从来源演奏中导出可见片段，可传入 `signal` 取消。方法返回 `saved`、`downloaded` 或 `cancelled`。导出在发起时固定草稿、修订、布局和模式；文件交给系统保存对话框后，以系统实际结果为准。

模型和 MCP 的 `inspect_score_artifact` 可用 `layoutId` 读取命名分谱，用 `sourceId` 读取原生来源，两者均省略时读取总谱。`pitchView` 选择记谱音高表示。根据读取的音符或标注调用 `save_score_artifact` 修订时，将响应的 `documentRevision` 传给 `expectedRevision`，同时传入响应中的实际 `pitchView` 以及对应的 `layoutId` 或 `sourceId`。完整 MusicXML 与 MXL 重开时按文件的音高表示和当前投影核对正文及内嵌来源。
`{ method, params }` 的 UTF-8 编码上限为 1 MiB，超限整批拒绝。

`element` 是承载可信编辑界面的 iframe。调用方使用公开 handle 读取状态和提交操作，
组件内部 DOM 与剪贴板权限由宿主维护。剪切、复制、粘贴由组件中的用户操作发起，
公开 SDK 保持文档编辑接口。组件的普通粘贴覆盖映射后的音符和休止实际占用区间；插入粘贴按已有 scope 推进，再清开目标映射的完整新窗口。两者在同一文档候选中更新记谱与演奏来源，并共享撤销。

同一草稿的多个组件共享修订，各自保留选择和游标。移除组件释放其视图和订阅；
工具窗口负责草稿保存与关闭。组件的本地编辑通过普通乐谱操作入口接纳，Live 联动由
独立乐谱窗口管理。`tests/ui/tools/fixtures/score-editor.json` 提供使用实际 SDK 的工具定义；
`tests/app/tools/interactive-scores.test.ts` 覆盖临时存储、来源、修订和恢复边界。

### 乐谱编辑器验证

`tests/score/` 覆盖 MusicXML 与 MIDI 的原始数据保留、精确时值索引、原子编辑和撤销。
来源模型用例核对演奏组与记谱绑定的保存、无变化操作、原子提交和 Undo/Redo。
异步小节用例使用实际 MusicXML，核对控制组共享起点、重新汇合、重复路径、跨界长音、
目标间隙和只读来源保留。小节插入用例核对全谱与分部局部时钟、原始 MIDI/Clip 端点、持久残差、控制事件次序、
首端初始化与尾部空白区间；后续时值编辑和批次撤销同时验证 XML、来源与拍号基线。
条件延音、反复边界、正负 offset 和倚音借时通过重新解析导出 MIDI 的端点验证，
MusicXML XSD 检查负责格式与元素顺序。工程时间图用例覆盖裁切、循环、多来源、弱起前移、投影续音选择与原始控制事件；渐变速度需同时核对作者端点的精确 tick 和积分播放时长。共享命令另经作者 SDK、模型修订入口及 fake Live
联动验证，Clip 几何与音符表达继续遵循原授权写入合同。
混合导出需重新解析输出 MIDI，核对来源整数 tick、控制器与其他原始事件、打击乐通道、
端口隔离和无来源音符；只统计音符数量不足以验证演奏保留。
Live 来源刷新用例通过实际窗口事务核对重合音符归属、歌词与表现值、来源重排、持久化失败和撤销后的写入。工程控制用例核对 scope 收紧、窗口断开、定位点身份漂移、未知创建及多阶段同步；阶段之间的外部变化须保留无关标记和此前已确认的身份。SDK 模拟覆盖调用协议，实机检查另外确认当前 Live 版本的读写与设备行为。
`tests/app/score/` 使用临时存储及真实 loopback HTTP/WebSocket 检查文件导入、草稿恢复、
修订冲突、未知写入结果、MIDI 下载及取消与窗口关闭；`tests/ui/score/` 驱动实际文档脚本和 OSMD，验证
音符与标注选择、连续输入、时值编辑、游标撤销、菜单键盘归属及编辑请求。标注用例覆盖
复杂歌词的单字段修改、组合方向、跨行跨度、歧义候选、端点预览取消和多视图修订。

数字低音使用 `insert-annotation` 和 `update-annotation`。新建时将 `kind` 设为 `figured-bass`，指定 `noteId`，按从上到下的顺序传入 `figures`，例如 `[{"prefix":"sharp","number":"6"},{"number":"4"}]`。同一音符的前置列需要填写以四分音符为单位的 `duration` 字符串。更新时指定 `annotationId`，将末列的 `duration` 设为 `null` 可恢复自动时值。用例覆盖跨小节延续、分谱裁切和重复片段回写。验收时在导出后重开 MXL，核对各列拍位、SVG 和 PDF 中的变音符号及延续线，并逐字节比较编辑前后的 MIDI。

整组变换用例覆盖延音链中段锚点、跨谱表移动与复制、目标音程和演奏来源保留。
拖动用例检查移动期间零写入、松开单次提交、取消与旧排版失效，并核对预览和领域写入
使用相同目标。异步谱面用例核对临时片段与原音符、原小节线、零时长列和标注的归属，
并检查间隙目标、跨分部映射及完整 SVG 导出。独立窗口与工具 SDK 都通过真实共享工作区提交和撤销。
剪贴板验证覆盖持续音、连音组、乐器声明、演奏属性、跨分部映射和一次撤销；同时核对
写入失败、准备期间修订变化、组件关闭及提交回执未知时的源音符状态。
浏览器验收可在可信顶层安装内存剪贴板替身，通过实际菜单和已阻止默认行为的谱面快捷键
验证组件。作者帧保持原有权限，检查真实跨源隔离、无 CSP 来源的 CORS 负例、多视图状态、
焦点转移与长谱滚动。JSDOM 的 MessageChannel 用例覆盖消息和生命周期逻辑。
原生程序的文件选择和系统确认框需另行在
WKWebView 中验收；系统剪贴板、原生 Edit 菜单与嵌入谱面的快捷键同样需要实机验证。
协议测试与编译只覆盖对应边界。

谱面点选须使用真实浏览器坐标核对可见符头和空心中心，包含相邻和弦、多声部重叠、TAB 文字及异步小节的显示分片。
同时核对点击、拖拽起点与分片偏移、取消、重绘焦点及录入模式。透明命中区不得遮住其他符头的可见绘图；
JSDOM 事件派发只验证路由。系统浏览器入口分别使用 Chromium、WebKit 和 Firefox 验收，宿主 WebView 另行验证。

浏览器验收包含导入 MIDI/MusicXML、修改音高、撤销重做、刷新恢复、新建和切换草稿，
并检查宽窗口与 480px 窄窗口下的文件菜单位置。输入验收还包含无音符的有效空谱、快速
连续输入、跨小节续接及撤销后继续输入。MIDI、PDF、SVG、MusicXML 和 MXL 应从实际导出入口
生成后重新读取；MIDI 使用独立解码器核对演奏事件，PDF 需渲染页面检查文字、符号与分页。
标注验收需点击实际绘制区域，检查文字合并后的候选选择、跨行连奏线高亮、歌词连续输入、
未提交端点的取消，以及独立窗口与嵌入组件在中英文和窄窗口中的字段布局。分别检查
深色界面的选区颜色与白底导出文件的符号、歌词和线条。
备用谱表验收同时核对保留的两套原生记谱、实际声音事件及原 Clip 的 muted 候选。反复与裁切需比较完整工程 MIDI、便携重开及独立标准正文，检查局部控制、真实偏移、全局速度、角色重入和结束时点。使用实际导出文件验证原件与来源的恢复，并核对独立正文在缺少演奏上下文时的输出。
速度图验证比较工程、带载荷重开及独立标准正文的有效 SMF tempo 事件与 EOT，覆盖未放置来源、原始微秒周期、显式工程渐变、裁切、反复、插时和真实演奏尾。不可演奏来源的本地编辑与保存能力需另行保留；无法精确表示的速度点核对其位置诊断和完整工程演奏。

版本与素材库验收包含保存 v1、收藏、继续编辑后保存 v2，以及打开旧版本时保留已修改草稿。
检查源对话删除、移除收藏后其他副本仍可读取，原件下载与上传字节一致。产物和素材库的
实际 chat DOM 用例位于 `tests/ui/inspector/chat-dialog.score-artifacts.test.ts`；窗口与
HTTP 集成用例覆盖发布确认丢失、精确 Session 打开、原件导出及取消。模型工具和 MCP
共用运行时，定向测试验证固定来源修订、分页、原件/MIDI 保留与未知结果核对。
乐谱版本比较使用 `tests/score/note-version-diff.test.ts` 与 `tests/app/score/artifact-diff.test.ts` 核对来源身份、精确位置、分页和只读准入。真实聊天 DOM 与浏览器还覆盖基准删除、同名分部移动、反向版本查看、未放置来源、语言切换、迟到的读取和刻谱，以及返回后的高亮、焦点和导出身份。

#### 在 Live 中验证批量发布

1. 在独立测试 Set 中准备两条 MIDI 轨道，各加载一个乐器。使用手动审批，打开一份 4/4 拍、四小节、两个分部的乐谱。
2. 在第二条轨道的前四小节放一个 Clip。选择 **Live → 发送到 Live… → 编曲视图 → 批量映射到已有轨道**，分别选轨，起始偏移填 `0`。确认提示占用，第一条轨道保持空白。
3. 保留映射，将起始偏移改为 `16`。核对审核中的两条轨道和起止拍，取消一次后检查工程保持原样。重新提交并批准，两条轨道的 Clip 应从第 5 小节开始、长度一致。核对原 Clip、设备、速度和场景列表。
4. 开启 **联动编辑**，修改一个分部的音符后撤销。核对对应 Clip 的变化、另一个分部的内容和实际发声的乐器。
5. 在 **Session 视图 → 新建场景** 中复用两条轨道。确认新场景追加到末尾，两个 Clip 从各自第 0 拍开始，编曲视图中已创建的 Clip 保留。

遇到中断，先核对 Live 中的实际结果，再执行 **重新检查 Live**。
[编曲发布测试](../tests/app/score/live-arrangement-batch.test.ts)与[联动批次测试](../tests/app/score/live-project-batches.test.ts)覆盖冲突、写入与恢复路径。

### MCP 服务验证

对外 MCP 使用官方 Server 与 Node Adapter，官方 Client 用于互操作验证；
依赖版本由 `package.json` 与锁文件管理。`tests/app/mcp/` 覆盖真实 HTTP 工具发现、调用、凭据撤销、审批后的状态变化、
共享写入队列及 Session 文件隔离。`tests/runtime/mcp-host.test.ts` 在受限 VM 中加载
bundle，再通过真实 MCP Client 完成鉴权请求和工具调用。

`tests/ui/inspector/chat-dialog.mcp-service.test.ts` 通过实际对话脚本的 DOM 事件
验证服务配置、客户端创建、凭据清理和外部 Apply。真实宿主验证使用独立 Live Set：
启用服务、创建客户端、读取上下文、观察目标，然后提交一次可撤销的小幅修改，
确认界面审批和实际 Live 结果。宿主停止后确认监听端口释放。

私有 SQLite 数据库内的 `live-smith-mcp-server-clients.json` 记录保存 Session 绑定、客户端名称、凭据
代次与摘要。客户端原始凭据由创建命令的一次性结果交付。操作状态和作者信息
写入对应 Session 的事件记录，输出音频复用 Session 附件存储。

### Audio service verification

Audio tests use injected services, synthetic credentials, and local media. They
run without uploading user audio or spending generation credits or processing
minutes. Provider-specific coverage includes:

| Provider | Automated coverage |
| --- | --- |
| Suno Platform | Captured `/v0/audio` requests and responses |
| Mureka | Captured music and lyric requests, task polling, and result validation |
| Google Lyria | Captured Interactions responses, scripted Live Music WebSocket messages, and PCM-to-WAV conversion |
| Suno.com | Captured HTTP requests, injected default-browser handlers, native process replay, and verification-client DOM events |

Real-service checks require a configured test account. Verify account access,
model entitlement, billing or quota, regional availability, safety acceptance,
and media delivery with that account. In Ableton Live, also check separated-stem
timing, Warp settings, playback, Stop, and import behavior.

Suno.com checks use the local Cookie form. Initial sign-in opens the OS default
browser. When generation requests human verification, the native helper loads
the requested official component on an HTTPS Suno page. In the Extension Host,
check that the helper launches, let the account owner complete the challenge,
and confirm both an accepted generation receipt and a valid downloaded file.

Check remote generation, online preview, download authorization, and Live import
as separate steps. Use the Live dialog for the embedded player and download
confirmation. JSDOM covers their interactions; the host check covers WebView
playback and network policy. See [原生窗口与文件拖放](#原生窗口与文件拖放)
for checks involving local audio files dragged from chat.

### UI styling conventions

The dialogs' shared visual tokens live in `src/ui/styles/tokens.css`; reusable
control and disclosure roles live under `src/ui/styles/components/`;
dialog-specific composition lives in `chat.css` and `result.css`. Tailwind
Preflight is omitted deliberately because the WebView already owns its base
element contract. Keep semantic classes used by the client scripts as stable
behavior hooks, and use the shared theme and component roles for presentation
instead of adding a provider-specific theme or a later override layer.

Use Tailwind theme tokens and `@apply` for reusable, standard presentation such
as spacing, dimensions, typography, colors, borders, visibility, overflow, and
ordinary interaction states. Keep native CSS when it expresses a browser or
layout contract more clearly: custom properties, exact grid or flex formulas,
container queries, keyframes and transforms, pseudo-element content, native or
WebKit appearance, SVG paint, data-URL assets, precise focus outlines, and
state-specific translucent values. Use shared tokens consistently across both
Tailwind utilities and native CSS.

The entries disable source scanning because client fragments contain runtime
strings and use semantic DOM hooks; compose shared rules with complete Tailwind
utilities through `@apply`. If direct template utilities are introduced later,
explicitly register only their source files and never construct utility names
through interpolation. Do not use generated utility classes as client-script
selectors.

For visual changes, compare the affected states in Chromium after transitions
and animations settle. Verification includes keyboard focus, hover, disabled,
open and hidden states, narrow container boundaries, Composer child focus versus
its outer focus boundary, floating panels, Agent and App settings, the
collapsed/open Session audio shelf, Inspector drawer focus, and long translated
labels. Browser-native controls can paint non-deterministically; verify their
geometry and surrounding layout when their appearance varies between runs. The
Suno version picker can be tested with a read-only catalog load; selecting,
saving or discarding a version must not generate audio or implicitly enable a
connection.

### Adding a language

To add an interface language, register its canonical locale ID, native name, and
system-language aliases in `src/i18n/languages.ts`, then add its message catalog to
`uiCatalogs` in `src/ui/i18n/messages.ts`. Preserve named interpolation fields and
keep raw object names and model content out of translation keys. The language
picker, settings type, and client/server validation derive from the registry. Catalog tests check translated coverage
and interpolation fields for every registered non-English locale.

### Plugin compatibility and author testing

Plugin packages are ZIP archives with either `plugin.json`,
`.codex-plugin/plugin.json`, or `.claude-plugin/plugin.json` at their package
root. One enclosing distribution directory is accepted. A portable package uses
the Agent Plugins 1.0 schemas and discovers `skills/` plus `mcp.json` by their
fixed names. Codex and Claude compatibility manifests may point to a Skills
directory and MCP configuration; unsupported commands, agents, hooks, output
styles, apps, LSP servers, and marketplace metadata remain inert and appear in
the install review.

MCP transport support is bounded to local stdio and Streamable HTTP. Portable
stdio entries use an executable token, optional arguments, and an optional
working directory contained in `${PLUGIN_ROOT}` or `${PLUGIN_DATA}`. Live Smith
starts no process during inspection or installation. The user must enable the
Plugin and approve each MCP server; local commands then execute without a shell
with the current operating-system user's permissions. Do not put API keys,
tokens, authorization headers, or other credentials in a package or fixture.
For host-managed credentials, declare `${NAME}` or `${NAME:-default}` only in
stdio `env` values or Streamable HTTP `headers` values. Plugin settings expose
each placeholder name as a write-only field on a named Integration Connection.
One MCP server may declare at most eight distinct credential names.
Multiple connections can bind the same server; tool identities include the
Connection ID. Secrets stay in private settings and never enter tool schemas or
arguments. Replacing a package requires an explicit credential rebind.

An MCP tool can opt into the artifact bridge with
`_meta["io.github.samkuler/live-smith-artifacts"]` version 1. MIDI and audio inputs
are opaque Session references in the model schema and read-only temporary files
at call time. Exactly one declared output is written to a host-created temporary
path and validated before immutable Session storage. Its descriptor is
`{ "argument": "destination", "kind": "midi", "label": "Variation" }` or
`{ "argument": "destination", "kind": "audio", "format": "wav", "label": "Processed take" }`.
Audio accepts `wav` (the default) or `mp3`; detected bytes must match the declaration.
Importing saved output into Live is a separate operation. Artifact input and
output permissions are approved independently after the MCP server itself.
Older version 1 declarations may include a `continuation` hint. The host ignores
that hint and uses the tool's declared artifact inputs and outputs normally.

The committed fixtures under `test-fixtures/plugins/` exercise portable, Codex,
and Claude package discovery. `tests/plugins/compatibility-fixtures.test.ts` packs
those exact files and verifies install, disabled defaults, MCP approval, Skill
loading, a real stdio tool call, disable, and uninstall. Add format changes to
these fixtures and tests rather than creating credential-bearing or executable
samples. Keep every fixture file tracked and mode `0644`.

#### Native Plugin parameter panels

Session Tools builds parameter panels directly from MCP `inputSchema`.
No extra manifest component, HTML file, or UI metadata is required. Both
installed Plugins and standalone MCP connections use the same panel contract.
The portable fixture's `echo` tool demonstrates text, bounded integers, an enum,
and a Boolean parameter without external services.

Supported schemas describe an object with up to 32 named scalar properties:
`string`, `number`, `integer`, or `boolean`. Property `title` and `description`
provide labels and hints; `default` initializes a control. `enum` supplies up to
64 typed choices. Numeric fields support `minimum`, `maximum`,
`exclusiveMinimum`, `exclusiveMaximum`, and `multipleOf`. Inclusive finite bounds
with a compatible step enable a slider alongside the number input; other numeric
constraints retain the validated number input. Strings support
`minLength` and `maxLength`, measured in Unicode code points, with a 16,384-code-point
panel limit. `required` controls property presence. Optional fields can be
omitted explicitly, including optional Booleans whose value is false.

The object may declare `additionalProperties` as a Boolean; panel calls send
only declared properties. Nested objects, arrays, references, unions, patterns,
formats, and other unsupported constraints disable the form for that tool,
preserving its ordinary chat availability. Parameter payloads are bounded to
64 KiB, individual form descriptions to 16 KiB, and the directory's combined
form descriptions to 256 KiB. Host-managed artifact output paths stay outside
the form; declared audio inputs use existing Session asset references.

Selecting **Run tool** sends one typed argument object directly to the tool.
The host validates values and rechecks the current definition and Connection
before execution. Changing a package, schema, or Connection invalidates an older
form. Results are recorded in Session history and shown in the panel; generated
MIDI is saved as a Session artifact for a separate Live import. **Stop** requests
cancellation; it does not undo work already performed by the external server.
Parameter controls do not establish a persistent background service or playback
scheduler.

Tool descriptions are collapsed separately from their controls. Tools with an
MCP App offer the custom interface first and keep **Standard parameter form**
as an expandable alternative. Completed results share the same host actions:
**Use in chat** appends a reference to the composer without sending it, and
saved MIDI exposes **Import into Live** through the shared import dialog described in
the [user guide](USER_GUIDE.md#importing-saved-midi). Import uses the ordinary
Session Edit Scope, approval, and recovery boundaries and can run independently
of a model connection.

#### Persistent Plugin configuration

Compatibility manifests may declare Claude Code's `userConfig` object. Portable
packages put the same object under
`extensions["io.github.samkuler.live-smith"].userConfig` in root `plugin.json`.
Matching Codex and Claude manifests can coexist in one package; any repeated
configuration declarations must agree. Portable identity and component locations
remain canonical. Without a portable manifest, the Codex manifest selects the
component locations when both compatibility manifests are present.

Each field declares `type`, `title`, and `description`. Supported types are
`string`, `number`, `boolean`, `file`, and `directory`; optional attributes are
`required`, `default`, `options`, `multiple`, `sensitive`, `min`, and `max`.
`multiple` applies to strings. `options` applies to a non-sensitive, single
string and requires a matching default or a required selection. Limits are 64
fields, 64 list entries or choices, 8,192 characters per value, and 64 KiB per
configuration. String limits use UTF-16 code units. File and directory fields
accept path text and grant no file access by themselves.

```json
{
  "userConfig": {
    "style": {
      "type": "string", "title": "Style", "description": "Default music style",
      "options": ["ambient", "jazz"], "default": "ambient"
    },
    "phrase_bars": {
      "type": "number", "title": "Phrase length", "description": "Default phrase length in bars",
      "min": 1, "max": 32, "default": 8
    }
  }
}
```

Users edit these fields under **Extensions → Plugins → Plugin parameters**.
Save commits configuration; Discard restores saved values; Restore defaults
changes the draft without clearing saved secrets. Sensitive inputs are
write-only, with an explicit clear action. Values live in host-owned private
Plugin storage, separately from the immutable package and mutable `PLUGIN_DATA`.
They survive restarts and package replacement; deleting the Plugin removes
them. A replacement revalidates values against its new declaration. Invalid
values remain visible for repair. Missing required values or values that fail
validation prevent enabling the Plugin. Configuration edits take effect on
subsequent requests.

Selected Plugin Skill bodies can reference `${user_config.style}`. MCP launch
and connection fields can reference the same values, for example
`"env": { "BUFFER_BARS": "${user_config.buffer_bars}" }`. Expansion is a single
text substitution; substituted values are never evaluated or expanded again.
Lists expand as JSON arrays, and numbers/Booleans retain their JSON text form.
Sensitive references in Skills become `[sensitive value]`; actual sensitive
values are available only to authorized MCP configuration. Bare `${NAME}`
credential placeholders and package-path placeholders retain their existing
MCP meaning. Live Smith supports these `user_config` references in portable,
Codex-compatible, and Claude-compatible packages.

#### MCP Apps

An approved MCP server can provide an interactive interface using the MCP Apps
extension `io.modelcontextprotocol/ui`. Register a tool with
`_meta.ui.resourceUri: "ui://example/app.html"` and serve the corresponding
resource as `text/html;profile=mcp-app`. The deprecated
`_meta["ui/resourceUri"]` spelling is also accepted. UI metadata is retained
outside the model tool schema. Tools with visibility `["app"]` remain available
to their App and are omitted from model tool lists.

The tool directory shows **Open interface**, and discovered interfaces also
appear on their Plugin card. Opening reads the resource without invoking the
entry tool. The interface may then call its server tools. The host uses the
official `@modelcontextprotocol/ext-apps` AppBridge for initialization, tool
input/result notifications, resource reads/listing, scoped tool calls,
cancellation, sizing, and teardown. A prior saved invocation supplies its
actual input and model-visible result when the interface reopens. UI-only
result `_meta` is delivered to the current interface and is not stored in
Session history. Standard parameter forms remain available for supported
tool input schemas.

Resource and resource-template list RPCs return one server page. Apps pass its
opaque `nextCursor` back as `cursor` to request the next page. MCP messages are
bounded to 4 MiB; pagination requests allow that cursor budget plus the host's
instance ID and JSON envelope. Cursors are not interpreted as URLs or paths.

The host reserves `_meta["io.github.samkuler/live-smith-artifacts"]` in App
results for `{ "version": 1, "artifacts": [...] }`. Its entries contain validated
Session MIDI/audio references and summaries. Server-supplied values at this key are
replaced. Reopening rebuilds these references from saved history and the current
Session artifact store. The host result controls display the entry tool's result;
background App helper calls do not replace it. Other UI-only metadata is not
restored from history.

Views run in an opaque inner iframe behind a sandbox proxy on a separate
loopback origin. The host enforces CSP from the resource's `_meta.ui.csp`.
Supported domain entries are exact HTTPS origins and loopback HTTP origins;
wildcards, WebSocket origins, browser permissions, model-context updates,
chat messages, external-link requests, and downloads are not advertised.
Bundle scripts and styles into the HTML when no external resources are needed.
Images, media, and fonts may use local `data:` and `blob:` resources.
The interface receives neither the chat bridge token nor connection credentials.
Its RPC is restricted to its original server/connection and is revalidated before
execution. Calls and results enter Session history. Closing cancels pending
operations and releases the server connection; cancellation cannot undo effects
already performed by a server. UI-local drafts are not automatically saved as
Plugin configuration; persistent application data can be managed by server tools
under `PLUGIN_DATA`.

Build the offline Pattern Lab example, which uses the official App SDK and a
deterministic local note generator:

```sh
npx tsx scripts/build-plugin-app-example.ts /private/tmp/live-smith-mcp-app.zip
```

Install the ZIP, enable the Plugin, approve its `fixture` MCP server and its
**MIDI output** permission, then open its interface. The fixture includes matching
portable, Codex, and Claude manifests. Its interface exercises mode selection,
parameter controls, scoped App-only tools, and saved MIDI results with a local
generator.

## Packaging

```sh
npm run package
```

The command builds the production bundle, creates `Live-Smith-<version>.ablx`
and runs `npm run verify:package`. To recheck an existing package against
`dist/extension.js` and validate the Plugin fixtures, run just the verification
step. It requires `unzip` on `PATH`. Keep generated bundles and packages out of
source control.

Package notices are maintained in
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). Build and package verification
check declared dependency versions against `package-lock.json` so notices must
be updated with dependency upgrades.

## Development data

`npm start` uses the Git-ignored `.live-smith-data/` directory. Profiles and
Session history therefore survive an Extension Host restart. To choose another
persistent directory, pass it after the npm argument separator:

```sh
npm start -- --storage-directory /absolute/path/to/live-smith-data
```

The later CLI option overrides the development default. Other launch methods
use the storage directory supplied by the Ableton host. When the host supplies
no directory, settings and Session metadata remain in process memory until the
host exits. OAuth credentials, installed Plugins, MIDI/audio artifacts,
interactive tools, Material Library favorites and device parameter snapshots
require persistent storage.

持久化数据由 `live-smith.sqlite3` 和 `live-smith-media/` 共同保存。数据库包含
Profiles、Integration Connections、Session 元数据与事件、模型缓存、凭据、参数
记录、User Skill、Plugin ZIP/配置及媒体引用。附件、音频和 MIDI 的原件位于独立
媒体目录。数据库与旧源备份可能包含明文 API key、OAuth token 或 Cookie，整个
存储目录均按私有数据维护。

私有存储目录所在的文件系统需要支持硬链接。Windows 可使用本地 NTFS；exFAT 和
FAT32 不满足当前媒体文件发布要求。此要求针对私有存储目录，导入附件的原文件可以
位于其他文件系统。文件发布与引用关系见[持久化契约](ARCHITECTURE.md#durable-local-storage)。

| 位置 | 内容与生命周期 |
| --- | --- |
| `live-smith.sqlite3` | 结构化记录、历史事件、内联内容和媒体引用，含长度、摘要和版本 |
| `live-smith-media/` | 以内容摘要命名的媒体原件，由独立记录共享 |
| `live-smith.sqlite3-journal` | 可能存在的 SQLite 恢复日志 |
| `live-smith.sqlite3.v1-backup` | SQLite v1 升级前生成的只读数据库副本 |
| `live-smith-plugins/data/<pluginId>/<dataGeneration>/` | 新安装的独立可变数据目录。替换保留代次，卸载按代次清理 |
| `live-smith-plugins/data/<pluginId>/` | 迁移前安装沿用的数据目录 |
| `live-smith-plugins/runtime-cache/` | 从数据库中的 ZIP 重建的运行缓存 |
| `live-smith-exports/` | 原生文件拖出副本，生命周期由原生窗口的领取状态控制 |
| 迁移前的 JSON、媒体、Skill、Plugin `packages/` 与 `runtime/` | 保留的历史原件 |

数据库逻辑键沿用原来的相对路径，例如 `live-smith-settings.json`、
`oauth/credentials.json`、`suno-session-<serviceId>.json`、
`live-smith-midi/<sessionId>/` 和 `live-smith-device-parameters/<sessionId>/`。
交互式工具的版本、预设与运行回执使用 `live-smith-tool-artifacts/<sessionId>/`，
跨 Session 收藏使用 `live-smith-material-library/`。
这些键继续支持原有 ID、格式版本和跨记录引用。各域的存储边界见
[持久化契约](ARCHITECTURE.md#durable-local-storage)。

### 首次打开已有数据

打开旧数据前，关闭使用该目录的 Extension Host 与 Plugin 子进程，为完整目录建立
离线备份。预留能同时容纳旧源、数据库及事务日志、新媒体原件和 SQLite v1 备份的磁盘
空间。每个存储目录由一个 Extension Host 实例使用。

初始化逐块读取旧普通文件，校验源身份、大小、修改时间和导入前后的文件清单。媒体
原件进入 `live-smith-media/`，数据库提交结构化记录、媒体引用和迁移完成标记。
已有 SQLite v1 数据库先生成 `live-smith.sqlite3.v1-backup`，再将内联媒体转为
文件引用。旧源和已有备份保持原样。迁移失败时数据库事务回滚，排除故障后可重新
打开。迁移完成后，使用当前数据库与媒体目录读写。

迁移时的 Plugin data 普通文件另存为数据库中的 `preserved` 快照。已有 Plugin
运行继续访问原 data 目录，该目录可以更新；快照保持迁移时内容。新安装使用独立
的随机代次目录，替换保持代次，卸载后重装创建新代次。目录清理遇到失败时会重试；
断电后可能重现的旧目录与新安装保持逻辑隔离。
Skill 的未完成安装、替换、删除，以及 Plugin 的未完成清理，在导入后的数据库记录上
恢复。Plugin 运行缓存使用独立的 `runtime-cache/` 路径。

### 存储维护

设置页提供占用统计、旧备份清理和数据库空间回收，操作见
[用户指南](USER_GUIDE.md#storage-management)。占用按实际文件长度统计，同一文件的
多个硬链接只计一次；数据库空闲页是数据库占用的子集。

旧备份清理使用具有迁移来源记录且保持原样的旧文件清单，包含旧 JSON、媒体、Skill、
Plugin packages 和 SQLite v1 备份。迁移后新放入或修改的文件仍保留在原路径，
占用归入对应的文件类别。
当前数据库、媒体目录、Plugin data、运行缓存、导出副本及其他
文件保持独立生命周期。清理完成后，这些已删除副本不再用于旧版本恢复。
数据库空间回收通过 SQLite `VACUUM` 执行。缺少持久存储目录时，磁盘管理操作不可用。

### 备份与恢复

完整备份应在 Extension Host 和 Plugin 子进程关闭后复制整个私有数据目录。
同时保存 `live-smith.sqlite3`、完整的 `live-smith-media/`、存在的 SQLite 日志、
Plugin 当前 data 目录、v1 备份及历史原件。异常退出后留存的事务日志属于数据库
恢复状态。恢复前关闭所有使用者，再将整份备份恢复到单独目录并通过
`--storage-directory` 选择该目录。

运行期间备份数据库应使用 [SQLite Online Backup API](https://sqlite.org/backup.html)
或 `VACUUM INTO` 创建一致快照。直接复制正在写入的单个数据库文件可能混合不同
事务的内容；事务日志与数据库也需要保持匹配。详见
[SQLite 备份与事务日志说明](https://sqlite.org/howtocorrupt.html#_backup_or_restore_while_a_transaction_is_active)。
在线数据库快照只包含 SQLite 记录和媒体引用。完整恢复点需要离线保存同一时点的
数据库、媒体目录和 Plugin data。

旧原件与 v1 备份反映迁移时的状态。需要旧版时，使用独立的迁移前完整备份目录，
同时保留当前数据的完整备份。当前数据库或媒体损坏时，从同一恢复点的完整备份
恢复。

### 长会话读取边界

会话事件逐条写入 SQLite。首次打开和后续分页每次读取至多 100 条事件。用户主动
加载的连续页面保留在当前视图，DOM 随加载量增长。会话附件库读取独立的历史附件
元数据。会话搜索在保存的用户和助手消息文本中匹配子串，扫描成本仍随候选文本量增长。
模型上下文和审批恢复从保存的历史独立读取。

内置 Skills 随扩展打包。已启用 Plugin 的 Skills 来自数据库保存的不可变 ZIP，
使用 `<plugin-id>:<skill-id>` 标识；导入的 User Skills 使用独立数据库键空间。
Suno Cookie 的导入、验证、过期与断开流程见
[Cookie connection workflow](MODEL_PROVIDERS.md#sunocom-website-sign-in)。
历史 `suno-browser/<serviceId>/` 可能包含私有浏览器数据；当前运行时保持其原样，
它们由所有者在关闭相关旧浏览器后单独维护。

私有开发数据的删除、分享、同步和归档遵循所有者授权。移除 worktree 或更换启动
位置时保留该目录。凭据归属见[credential storage](MODEL_PROVIDERS.md#credential-storage)。
