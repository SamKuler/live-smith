# Live Smith User Guide

[Home](../README.md) · **User guide** · [Model connections](MODEL_PROVIDERS.md) · [Development](DEVELOPMENT.md) · [Architecture](ARCHITECTURE.md)

Start with [release installation](../README.md#getting-started) or the
[source build](DEVELOPMENT.md#prerequisites). The [release notes](https://github.com/SamKuler/live-smith/releases)
list the features included in each download.

| Task | Where to start |
| --- | --- |
| Ask about a track, Clip or selection | [Workspace](#workspace) · [Sessions](#sessions-and-creative-brief) · [Chat commands](#chat-commands) |
| Open a MIDI Clip as a score | [Quick start](../README.md#score-editor) · [Score editor](#独立乐谱编辑器) · [Note input](#输入音符) · [Send parts to Live](#发送到-live) |
| Prepare a part for printing | [Part layouts](#总谱与分谱) · [Page setup](#页面与排版) · [Export](#导出乐谱) |
| Compare work or bring it into another Set | [Artifacts](#artifacts-and-versions) · [Material Library](#material-library) · [Score versions](#comparing-score-versions) |
| Make or import MIDI | [Interactive MIDI tools](#interactive-midi-tools) · [MIDI import](#importing-saved-midi) · [Drag files on macOS](#原生文件拖出) |
| Try a sound or process a recording | [Device snapshots](#device-parameter-snapshots) · [Audio services](#audio-services) · [Attachments](#attachments) |
| Control what can change | [Edit Scope and approvals](#editing-and-approvals) · [Tools](#running-tools) · [Skills](#skills) · [Plugins and MCP](#plugins-and-mcp-connections) |
| Configure Live Smith | [Model and network settings](#model-and-network-settings) · [Windows and language](#interface-preferences) · [Storage](#storage-management) |

## Workspace

Live Smith helps you understand, arrange, and edit a Live Set through conversation.
Select a track, Clip, device, or another supported Live object and choose
**Ask Live Smith**. Your conversation starts with that musical context.

The **Context** row above the message input shows the Live object or selection
that opened the Session. Select it to see the object's name and kind or the
selection type, along with the Arrangement beat range when available. Expand
**Observed details (original text)** to read the full observation for an available
object or selection. Context stays with the Session as you select other objects
in Live. The interface marks a bound object that has become unavailable. The
Session's **Scope** control sets the categories of edits the assistant may make
throughout the Set.

Describe what you want to do in the message box and continue the conversation
as the work develops. You can inspect Context while keeping your message draft.
The message box grows as you type, then scrolls within a fixed maximum height
to leave room for conversation history.

The Inspector separates **Session** views (**Context**, **Artifacts**, **Skills**, **Tools**)
from global **Settings** (**Agent**, **Extensions**, **App**). Context contains the
creative brief, bound Live object, context usage and the next message's
attachments. **Skills** lets you choose workflow instructions for the Session.
**Artifacts** provides a compact saved-work summary. Select a work to open its full detail page.
Click outside the Inspector or press **Esc** to close it from either the
conversation or artifact workspace. Form drafts stay available when reopened.
Open help, menus, and dialogs handle **Esc** first.

### Interface help

Hover briefly over a **?** button or the approval selector to read its explanation.
Hover help appears after 600 ms; keyboard focus shows it immediately. Opening or
using the approval selector dismisses its help until you leave the control.
Activate a **?** button to keep the explanation open. Press **Esc**, activate the button
again, or click outside to close it. Longer explanations use expandable sections.
Errors, unavailable actions, and import data-loss warnings
appear in the relevant view or confirmation.

## Sessions and creative brief

### Finding a Session

**Search sessions** finds displayed Session names and saved user/assistant messages
across current, historical and archived Sessions. Untitled Sessions use their
saved Live context label. Message matches show an excerpt. Search ignores
letter case and matches literal text. Clear the search or press Escape to
restore the full list. If a saved history cannot be read, the list reports it.
Within Current, History and Archived, results are ordered by the latest saved
message or Session settings change. The **Updated** date shows that activity
time.

### Reading a conversation

A Session opens at the latest page of its conversation and activity history.
Use **Load earlier messages** to extend the view. A message match from **Search
sessions** opens the page containing that message. From there, use **Load
earlier messages**, **Load newer messages**, or **Return to latest**.
These controls only change the conversation view. The Session's saved history,
attachments, and model context have their own lifecycles.

### Saved context and drafts

**Sessions** keep conversation and action history with their Live context.
In the current Set, the Session list and composer follow the name of the
bound track, Clip or device. Renaming it leaves the Session title unchanged.
Historical Sessions and unavailable objects show their saved context names.
If the original Live object is deleted, the Session can still receive messages
and compact its conversation. Its context is marked unavailable. Choose an
available Live object explicitly when asking for an operation that needs a
target.

A Session is saved when you send a message, change its settings or add an
attachment. Opening a new, untouched conversation keeps it temporary. With
search cleared, Current and History keep empty Sessions you opened in the
current window visible until you close it. Other empty entries in those groups
are hidden, with saved data preserved. Archived entries and Sessions with
conversations or unsent drafts stay visible.
The Live dialog's **Close** button asks before discarding unsaved drafts, including
messages and creative briefs from other Sessions used in that window.
Previous Sessions can be restored explicitly; matching names alone do not make
an old conversation the same Live object.

### Creative brief

**Creative brief** keeps the current Session's style, references, section structure,
track roles, and material to preserve in one editable document. Open
**Session → Context**, or use the **Brief** shortcut above the message input,
edit the brief and choose **Save brief**. It can hold up to 8,000 characters and
stays available after model changes and context compaction.
The Chinese interface calls this **创作要求**, with an **要求** shortcut.
An empty editor starts collapsed in Context. The shortcut opens it and focuses
the input; saved requirements and new model suggestions remain easy to review.

The model can suggest a brief. **Edit suggestion** puts it into a local draft;
confirm replacing any unsaved edits when opening a suggestion.
**Save brief** accepts it. Unsaved drafts remain separate for each Session in
that window. If another window changes the saved brief, review the current
text before keeping or replacing your draft. Use the brief for creative intent;
the assistant reads current tempo and other Live state directly from Live.

### Reusing messages

Hover over a message, or focus its controls with the keyboard, to copy its
original text. **Use as draft** copies a user message into the composer. Edit it
and choose **Send** to start a new request. The earlier message stays in history,
and existing Live edits stay applied. Failed requests that are paused also offer
**Edit and resend** to replace the pending request with your edited version. Replacing an existing
draft asks for confirmation. Add any files you want to send with the new request.
Text drafts stay editable during generation and attachment upload.

### Chat commands

Press Enter to submit the composer. Shift+Enter inserts a line break, and the
Cmd/Ctrl+Enter shortcut also submits it. Place a command at the start of the
message to use one of these actions:

- `/compact [instructions]` summarizes the current Session into a checkpoint;
  optional instructions describe what to preserve. It requires an idle Session
  with new conversation activity since the last checkpoint. **Stop** requests
  cancellation, though a checkpoint already being saved may still finish.
- `/steer <message>` guides an active response immediately; while idle, it starts
  an ordinary request.
- `/queue <message>` schedules a turn after the active response; while idle, it
  starts an ordinary request.
- `/clear` switches to a fresh Session. The previous Session and any work still
  running there remain available in History.

## Running tools

**Session → Tools** lists the available tools. The list loads when the dialog
opens and refreshes when the Session or tool sources change. You can also
choose **Reload tools** to refresh it or retry a failed load. Loading waits
for current work to finish, while the composer stays editable. It reads tool
descriptions from enabled, approved MCP sources; running a tool is a separate
action. Available tools can change with the next request's inputs and connection
settings.

Built-in Live tool descriptions follow the interface language. Descriptions from
external MCP sources appear as supplied.

Expand an MCP tool to edit its supported parameters and select **Run tool**.
Parameter forms remain editable during generation; **Run tool**
becomes available when the current operation finishes.
Native controls use the tool's defaults, choices, and value limits. The tool
runs directly, and its result appears in the panel and Session history without
a model request. Use the composer's **Stop** control to cancel a running tool.
Parameter drafts last within the current dialog and Session; switching Sessions
or changing connections resets them.
Tools that provide an MCP App also offer **Open interface**. The Plugin supplies
the layout and interaction; its interface runs in an isolated frame and uses the
same approved MCP server. Closing the interface cancels pending operations.

Chat keeps consecutive tool activity in an expandable group. Open a card to read
its result or input parameters; long details scroll inside the card.

## Artifacts and versions

**Artifacts → This chat** collects saved MIDI, scores, audio, device parameter
snapshots and interactive MIDI tools. Each work has its own versions.
Other files stay with the messages that contain them.

Choose **Artifacts** above the composer to see a summary. Select a work
to open its details or choose **Open artifact library** to browse everything.
Closing either side panel with its header button or Escape returns focus to that panel's control.
Going back to chat restores the previous Session list layout.
**Browse artifacts** opens the work list at narrow widths. Parameter tables and
expanded source details follow the detail page's vertical scroll.
Switching works stops the previous audio preview. Select a version to inspect,
export or continue working on. Each version shows its source, which can be an older
version in the same group. Choose **Default** to set the version selected
when you next open the entry. Choose the pressed **Default** button again to restore the latest available
version as the default. Export, attachment and revision actions always use the
version you have selected.

Use the **More (⋯)** menu to delete one version or the entire artifact.
Remaining versions keep their numbers. Deleting the default selects the latest
remaining version. Deleting a selected source clears it from the composer.
Deleting a tool version closes its open windows. Previously saved MIDI, copies
in the Material Library, message attachments and files imported into Live remain
available.

**Search artifacts** searches names, version labels and localized sources across
this Session's complete saved catalog. Results are grouped and paginated after
matching. Select a result to open the matching version. Combine a type filter
with a search to narrow the list. Clearing the search and choosing **All**
restores the full catalog. Search runs locally.

### Material Library

Select **Save to Library** in a MIDI, score, audio or tool version to keep that exact
version in **Material Library** across chats and Live Sets. A tool favorite
includes the presets saved to that version at the time. Open the Library to
search by name, filter by type and preview a saved item. MIDI and audio
favorites preserve the original files and their origin. Score favorites retain
the complete notation document, source performance and any imported original.
Tool favorites keep a runnable definition and its presets.

**Use in this chat** adds a Session-owned v1 and opens its artifact details.
For a tool, it also opens the copied tool. Scores provide **Edit in this chat**,
which opens their copied version in the score editor. Using the same favorite again in the
same chat selects its existing copy. The copy can have its own versions and
preset edits. Later edits to the source presets and later tool versions leave
the favorite's captured presets and version intact. You can remove a favorite
from its Library detail or toggle it
off from the source version. Removal asks for confirmation and deletes the
Library copy with its captured presets. Existing chat copies are kept.
Library items survive deletion of their source
chat, and Session copies survive removal of the favorite. To bring copied
MIDI into Live, use **Import into Live** and follow the Session's Edit Scope
and approval settings. Device parameter snapshots stay in their Session's
target-bound workflow.

### Saved results and sources

Alternative results from the built-in generators are grouped together when
they have compatible output types. Revisions keep their source information
when you resume a job or download it later. Stems are listed as separate
components of their source audio. MIDI and audio have separate version groups,
including when one was generated from the other.

**Attach to message** and **Export** are available for both MIDI and audio.
They use the selected version's saved file. Attaching the same file again
reuses its pending attachment; distinct versions and outputs stay separate.
Model input support and attachment limits still apply when sending.

**Generation parameters** appears when the original tool call is available. Refreshing the list retains the
selected version and audio playback; **Back to chat** pauses artifact audio and
returns to the composer with its draft and attachments. Continuing in chat,
preparing an audio import and attaching a saved file also return to chat.
A manual parameter or MIDI approval opens the corresponding timeline review.
Saved audio offers a waveform, seek, volume and loop controls. WAV previews use
sampled peaks and may miss brief transients. Playback remains available if the
waveform cannot be loaded.
**Operation history** shows persisted parameter applications and associated import
outcomes. Version links only change the preview. Interrupted operations remain
unknown; partial results retain their status. Older imports without a saved source
association have no version history entry. Historical receipts describe past
operations; parameter comparisons read current Live values separately.

**Continue creating** selects the version as the source for your next chat
request and adds a message draft. Describe the
changes you want, then send it through the usual model and tool permissions.
The chip above the message input shows the chosen source and version.
Remove the chip to keep writing without using that source. Your draft and
the saved version stay intact.
The source selection clears when that message is saved; Steer and manual tool
calls leave it available for the next request. Results from the request retain
their link to that source.

Use **Import into Live** for MIDI. For saved audio, **Prepare import** drafts a
request in chat so you can specify a destination and start beat. Both workflows
use the Session's Edit Scope and approval settings.

### Comparing and previewing MIDI

**Version comparison** compares the selected version with its source by default.
You can choose another version in the same work as the baseline. It reads both
complete MIDI files and shows a change summary and an overlaid piano roll for
the selected part. Summaries cover transposition, pitch, timing, length and
velocity. The chart places both versions on the same beat and pitch scales.
Renamed parts can still match through a unique MIDI channel; ambiguous parts
or notes may appear as additions and removals. The comparison covers note data;
tempo, meter and controller events remain in the saved files. A removed comparison
version remains marked unavailable. Choose another saved version to continue.

MIDI preview and comparison share a scrollable piano roll. Zoom, move
horizontally, focus the first notes or changes, or choose **Full view**. Long
files initially show a 16-beat window near the first relevant note. **Preview
part** selects one MIDI track/channel part to display. The saved file and export
keep every part; **Import into Live** carries the part choice into the import dialog.
Timeline ticks and visible-range summaries use whole beats; note details retain
their precise positions and durations.

Live action reviews show the proposed notes for each explicit MIDI write,
including plans that create a track and its Clips together. Saved operation
history retains these previews. **Before** comparison is available when an
observed snapshot was captured; the operation status records the execution outcome.

Ask in chat to create a MIDI idea and save it to the Session. Newly saved model
and Plugin MIDI results appear in chat. Previously saved MIDI results stay
available in **Artifacts**. Expand the tool result for a note preview, part
selection and the **Export MIDI**, **Import into Live**
and **Open artifact** actions. Each card refers to its saved version. Older
text-only results remain available through Artifacts. Saving a MIDI file uses
local artifact storage; importing it into Live is a separate edit.

### Choosing a score position

The Measure field shows the printed bar number in the current part and view. Repeated
numbers include their score order. An unnumbered bar shows its order, and **After the
last measure** selects the append position where available. Position summaries follow
the time signature at the indicated staff and beat. Fields labeled **Quarter beat**
use quarter-note units.

### Comparing score versions

Open **Version comparison** in a score artifact. The default comparison runs
from the source version to the selected version. Use the version picker to
compare two saves of the same work or replace a deleted baseline.

Choose a view under **Show**.

- **Notes** lists additions, removals and changes to pitch, duration or position
  by part, measure and exact beat.
- **Markings, tempo, and layouts** covers text, rehearsal marks, dynamics, lyrics,
  figured bass, time signatures, independent barlines and metronome marks.
  Project tempo changes include the start beat, BPM and ramp endpoint. Both
  full scores and named parts include covers, blank pages, page settings,
  measure spacing, breaks and multimeasure rests. Part comparisons also show
  names and which parts, staves, voices and text are visible.
- **Review comments** shows the text, status and location on each side.
  Use the location button to find the comment in that version.

Notes and markings are grouped by source. Repeated passages from the same
source share one set of changes. **Score information** shows the original title,
subtitle, composer, lyricist and copyright for the full score and each numbered
source. Switching views keeps the baseline and returns to the first page.

Select a version number in a change row to inspect that side. Notes link to
noteheads or measures, markings to source measures and tempo changes to visible
metronome marks. The row retains the exact beat even when the mark is hidden.
Page settings link to the affected page. Breaks and rest splits link to visible
measure boundaries. If the page or boundary is unavailable, the preview opens
the corresponding layout and the row keeps the original position.

Comparison is read-only. **Return to score preview** restores the original score,
scroll position, focused row and export selection.

### Importing saved MIDI

Completed tool results offer **Use in chat**, which adds a reference to the
composer. Saved MIDI offers **Import into Live**, opening a separate import dialog
that reads the file's source parts and current Live tracks automatically. Select
the parts to import, use new MIDI tracks or map them to existing destinations,
and choose a common Arrangement start beat. A single part can use the Session's
bound MIDI track; a bound Arrangement range supplies the suggested start.
**Merge all parts into one Clip** combines the complete file explicitly. The
preview shows new tracks and resulting Clip boundaries before the ordinary
Session approval flow. New tracks require the corresponding Edit Scope.
Tempo, meter and controller events remain in the saved file; import writes notes
only and leaves the Set's tempo and meter unchanged. An interrupted import
preserves recovery information and must be inspected before retrying.

### MIDI export and revisions

Ask the current model to save a MIDI artifact to generate a standalone file.
MIDI revisions are grouped as **v1, v2, …**. Creating a revision preserves every
previous file, including when starting from an older version. **Attach to message**
adds the selected version to the next message as a MIDI attachment. **Export MIDI**
downloads that exact version as a standard `.mid` file with its original tracks,
channels and events. Import or drag the file into Live, Cubase or another
compatible DAW. Choose instruments and effects there to hear the MIDI.

### 原生文件拖出

在 macOS 14 或更高版本中，按[界面偏好设置](#interface-preferences)选择
**独立窗口（macOS）**，然后重新打开 Live Smith。按住产物卡片上的
**拖出 MIDI（Drag MIDI）** 或 **拖出音频（Drag audio）**，拖到 Live 中的对应轨道
或 Finder 文件夹。聊天窗口可以保持打开。产物库、聊天中的 MIDI 预览、Plugin 文件结果和
已下载的音频均可使用卡片上的拖出控件。远程音频需先用 **保存到会话（Save to Session）**。

MIDI 保留原文件的轨道、通道和事件，音频保留原始 WAV 或 MP3 格式。开始拖出后，
本机副本会继续保留，供 DAW 在聊天关闭或 Session 删除后引用。
宿主意外退出时，导出目录里可能留下仅为拖出准备的副本。清理目录前，先用 DAW
的收集并保存功能保存工程引用的文件。
**Export** 仍可通过默认浏览器下载文件。由 Live Smith 执行导入时，MIDI 使用
**Import into Live**，音频使用 **Prepare import**。两者都遵循 Session 编辑范围和审批流程。

### Device parameter snapshots

In **Artifacts → This chat**, open **All** or **Parameters** and choose
**Save device parameter snapshot** to capture the selected device's exposed
parameters, including those of devices inside Racks. Captured snapshots and AI-proposed versions
have distinct source labels. Ask the model to capture a device or select a saved
snapshot as the next-chat source to propose a new version. Saving and comparing
versions do not change Live. The parameter table shows complete saved values and
ranges, with filtering and a **Compare with** choice for current Live values or
another version in the same work.

When finished sounds are ready for audition, the agent can offer a **Sound
comparison** card for one device. It chooses which saved versions to present
according to the conversation. Capturing and saving parameters keep the versions
in Artifacts; the comparison card appears through an explicit presentation.
Its choices include **Original** and the selected sound candidates.
Long choice names stay on one line; their full names are available in the
tooltip and **Sound details**. Select a candidate to hear it, or
select **Original** to return to the values from before auditioning. The selected
choice stays highlighted across browser reconnection. **Sound details** shows
saved parameters against current Live values, device selection, snapshots and application
records. Artifacts also offers **Audition**. Play a Clip or your instrument
in Live to hear each version. Clicking a candidate or **Original** confirms that
selection and applies it directly, including in Manual mode. Each audition keeps
the Session's Scope, device binding and state checks. The changed parameters are
submitted together after preparation, followed by result verification. Choose another candidate for the same
device to switch directly between
versions. Each switch checks the complete device state and preserves the values
from before the first audition.
Applying or restoring through Artifacts follows the Session's approval mode.
When approval is required, the proposed changes and Apply/Cancel controls appear
in the current chat, using the same review flow as agent edits.

The first audition saves a **Before audition** parameter artifact.
**Open original snapshot** opens its complete values. Every candidate remains
saved in Artifacts. The comparison card switches directly between the candidates
and Original. In Artifacts, **Keep** finishes a confirmed audition with
the current values; **Restore** remains available afterward.
Restoration preserves the earlier decision in history and rechecks the device's
current values before writing. Unconfirmed or externally changed results offer
**Finish audition** with their inspection details.
**Default** continues to control the version selected by default in the
artifact library. A later audition captures a new starting snapshot.

The application history keeps original values, confirmed results and unfinished
changes across browser reconnection. Restore checks the target and all current
values again. Conflicting edits, changed parameter layouts and unconfirmed writes
require inspection before continuing. An unfinished switch retains confirmed
changes from earlier candidates for recovery. Finish the current audition before
choosing another device.
Live Smith also checks whether changing one parameter affected others on the
device. Application can stop partway through and can create several Live Undo
steps.

After the Extension Host restarts or you switch Live Sets, choose a compatible
destination to apply a saved snapshot. Restoring a previous application requires
the original device in the same running Live Set and Extension Host.

Snapshots store raw parameter values exposed by Live. Their scope covers
parameters; automation, sample files and private plug-in preset state require
other capture methods. Display labels are shown as supplied by Live, while
comparisons and edits use raw numeric values. A snapshot can hold up to 4,096
parameters and 4 MiB. Capture succeeds with the complete snapshot or reports
that a limit was exceeded.

### Interactive MIDI tools

Ask the model to create a reusable MIDI generator or transformer. Each saved tool keeps its
interface, algorithm, parameter schema and defaults as an immutable version. Select **Continue
creating** on a tool to request a revision of that exact version. The model can inspect its full
source in chunks, repair an algorithm error, and save the next version.

Choose **Artifacts → This chat → Tools**, select a version and choose **Open tool**.
Each window has its own input, parameters, seed and preview. For a transformer,
choose a saved MIDI artifact from the same Session under **Input MIDI**. The
tool works with notes and beat timing. Transformers retain source PPQN precision and
the global tempo/meter map from Format 0 or the first track of Format 1. The host
preserves that map even when the algorithm returns entirely new notes. Use whole
source ticks for transformed timing and keep the output long enough for the map.
Generators use 960 ticks per beat; preview reflects the saved timing. Tool algorithms receive
that resolution through `timing.ticksPerQuarterNote` so they can calculate whole ticks.

Controller events, pitch bend, pressure, program changes, SysEx, unsupported metadata,
expressive release velocities and ambiguous same-pitch overlaps produce a specific
error before the algorithm runs. The original file remains available for reading and
export. Standard releases (note-off 0/64 or note-on velocity 0) normalize to note-off 0.
Each note-bearing source track/channel becomes an output track; empty tracks are omitted,
missing names are generated, leading BOM characters are removed, names are written as UTF-8, and output track endings use
the section length. Each source track may have one initial name of at most 120 characters.
Output uses SMF Format 1. The 32-track output limit includes a conductor track when a tempo/meter map is present. Open **Preset and seed options** beside **Preset** to enter a seed
or choose **New seed** for another variation.

**Run** creates a temporary preview. Editing parameters keeps the last preview
visible until you run again. **Save MIDI** saves the displayed preview as a MIDI
artifact in the Session. **Saved results** lets you reopen earlier saved output
from the selected tool version. If a save needs confirmation, choose **Finish
saving result** to recover that output. Saved MIDI can be exported, attached,
imported into Live or dragged from a supported native window. An explicit run
requested through the model also saves a MIDI artifact with its tool version
shown as the source.

#### MIDI 预览与乐谱导出

聊天中的 MIDI、产物详情、素材库和工具窗口均可切换钢琴卷帘、吉他指板、六线谱和五线谱，
默认显示钢琴卷帘。钢琴卷帘支持缩放、
定位音符和查看全曲；指板按原始精确拍点导航，可选择拍点并跳到前后音符。
六线谱以弦与品位记谱，由 OpenSheetMusicDisplay 排列节奏、谱行和页面。操作修改预览与产物差异对照使用钢琴卷帘展示
修改前后的音符。

五线谱和六线谱均显示一个所选来源分轨，可用分轨菜单切换。从“全部”进入时默认首个分轨，退出记谱视图后
恢复“全部”选项；工具窗口的原始输入与结果各自保留分轨选择。谱面以 8 小节为一段，
密集内容分成较小页面，按窗口宽度自动换行，可在谱面内上下滚动。
五线谱自动使用高音、低音或双谱表，支持每个谱表最多 4 个节奏声部，并显示和弦、
休止符和延音线。可选择自动、1/16、1/32 或三连音谱面精度；精度用于谱面预览和乐谱导出，原 MIDI
时值保持精确。谱面跟随源文件的拍号变更，缺省使用 4/4，支持分母 1、2、4、8、16、32。
当前精度无法表示拍号边界时会显示提示，可切换精度后继续查看。
包含 MIDI 0–11 超低音的分轨可通过钢琴卷帘查看完整音高。

五线谱和六线谱提供相同的乐谱导出菜单，可选择 PDF、SVG、MusicXML 或 MXL。
导出包含当前所选来源分轨的完整数据，覆盖预览当前 8 小节段以外的小节；工具预览
按当前原始输入或结果选择导出。PDF 使用白底黑色矢量谱面与 A4 纵向分页；SVG 将
A4 页面纵向排列在一个独立文档中；MusicXML 以 UTF-8 保存完整记谱数据，供乐谱软件
继续编辑。MXL 使用 ZIP 压缩同一份 MusicXML 正文。文件名和文件元数据保留标题，PDF 与 SVG 谱面正文显示乐谱内容。
PDF 标准字体支持的文字可选取和搜索；其他文字段使用系统字体以 600 DPI 图像保留外观，
这些文字段在 PDF 中仅供阅读。谱线和音符保持矢量，SVG 与 MusicXML 保留原始文字。
原生窗口打开系统保存对话框，浏览器使用下载。导出最多处理 1024 个来源小节和
65536 个记谱事件及符头的合计工作量，文件上限为 32 MiB；超出范围时显示错误，
可缩短 MIDI 片段后重试。

吉他视图使用标准六弦调弦与 0–24 品，两种视图共用同一参考指法。超出音域或因
重叠占弦而无法显示的音符会有提示，原 MIDI 保持完整。六线谱的单谱表支持最多 6 个独立节奏声部。量化后同一弦上的不同原始音符若重叠，
谱面提示选择更细精度或五线谱，参考指法和原始音符保持完整。演奏时可按手位和跨度调整指法。

工具可将同一预览嵌入专用界面；嵌入预览显示时，窗口默认预览收起，嵌入组件全部移除后
恢复。界面语言随 Live Smith 设置更新。输入与结果同时存在时，可切换原始 MIDI 与结果，并使用相同的
音高和时间范围比较；结果始终与运行时的输入快照比较。保存结果后，将 MIDI 导入
Live，或从支持的原生窗口拖入 Live，在目标轨道上通过其乐器和效果播放。

#### Presets and window lifetime

Selecting a preset applies its parameters and seed. Open **Preset and seed
options** to save the current settings. **New preset** and **Save as new preset**
ask for a name and create a new entry. **Update preset** opens the selected
preset's name for editing and saves the current parameters and seed to that
entry. **Remove preset** deletes the selected entry and keeps the current
controls and preview. Presets belong to the selected version. To take a tool
and its presets to another Session, use **Save to Library**, then **Use in
this chat** from the destination Session's Material Library.

Closing the source chat leaves the tool window available in its owning Session
and Live Set. Closing a tool stops its preview and any save still waiting for
admission. A save accepted by storage can finish if its Session and Set remain
available. **System browser** opens tools in browser tabs. Other preferences
use a separate native window on supported macOS versions, with a browser
fallback on Windows. Use the system close button or close the browser tab to
exit an unresponsive tool. **Reload interface** is available after an
interface error. **Continue in chat** selects the exact tool version to revise.

## 独立乐谱编辑器

右键点击 MIDI 轨道或 MIDI Clip，选择 **乐谱编辑器**。可以直接在本机写谱、编辑和导出。
从 Clip 打开会读取它的音符。要把现有编曲分到多条轨道上，参见[发送到 Live](#发送到-live)。

[新建与导入](#新建与导入) · [输入音符](#输入音符) · [切换乐器与调弦](#切换乐器与调弦) · [声部与谱表](#声部与谱表) · [符号与标注](#符号与标注) · [审阅备注](#审阅备注) · [联动编辑](#联动编辑) · [版本与素材库](#版本与素材库)

### 新建与导入

通过 **Live → 读取 Live Clip**，可打开编曲、Session 或 Take Lane 中的 MIDI Clip，
也可选择 **添加到当前总谱**。编曲中的同名片段可以按轨道和起止拍位区分。
同一会话复用已打开的编辑器窗口。编辑器独立于聊天窗口，可使用系统浏览器或 macOS 原生窗口。

通过 **文件 → 导入乐谱** 打开 MIDI、MusicXML、XML 或 MXL 文件。导入原件随草稿保存在本地；MIDI 保留原始演奏时间、
力度及其他事件，谱面中的量化用于记谱。通过 **文件 → 打开已保存的乐谱…** 切换当前会话的草稿。从 MIDI 轨道重开编辑器时，优先恢复上次查看的草稿。若该草稿已删除，则打开最近保存的一份。同名草稿会显示修改日期和时间，有原始文件时还会显示文件名。

**文件 → 新建乐谱** 可设置标题、小节数和拍号。第一行默认为钢琴，直接在行内选择乐器或通用谱表。点击 **＋** 增加一个分部，用行内按钮调整顺序或移除分部。同一种乐器可以选多次。新建乐谱和添加分部共用乐器目录。木管包括短笛、长笛、双簧管、F 调英国管、大管、单簧管（降 E、降 B、A 调）、降 B 低音单簧管和萨克斯管（高音、中音、次中音、上低音）。铜管包括 F 调圆号、降 B 小号、长号和大号。弓弦乐器包括小提琴、中提琴、大提琴和低音提琴。还可选择钢琴、吉他六线谱、鼓组和高低音谱表。乐器预设写入对应的谱号、移调和默认 MIDI 音色编号。

### 工具栏与快捷键

顶部菜单按 **文件、编辑、输入、乐谱、Live、帮助** 分组。在 **编辑** 和 **乐谱** 菜单中，用 ↑、↓ 选择命令，→ 展开子菜单，← 或 Escape 返回上一级。

**帮助 → 快捷键** 列出当前键盘操作与鼠标手势。在独立乐谱窗口中选择某条命令的键位，即可按键录入。键位已分配时，选择替换或取消。可以恢复单条命令或全部默认键位，也可以复制导出的快捷键 JSON，在另一处粘贴并应用。保存后的键位用于本机的乐谱窗口及工具内嵌乐谱编辑器。音符录入期间，方向键用于移动光标和调整待录音高。
**帮助 → 查找命令…** 可按中英文命令名或菜单分组查找操作，结果显示完整菜单路径和已有快捷键。谱面持有焦点时，默认用 Command/Ctrl+Shift+P 打开搜索；方向键选择结果，Enter 执行，Escape 返回原位置。
工具栏提供音符时值、附点、升降号、休止符、和弦与声部选择；其他时值位于 **更多音符时值**。
悬停按钮可查看名称。侧栏在 **工程** 与 **符号** 间切换，工程页用于选择来源、分部和工程时间事件。

编辑器将选中音符与标注的属性放在谱面下方。文件和编辑菜单位于顶部，属性展开时谱面顶部固定。

### 输入音符

开启 **音符输入**，在工具栏选择时值、附点和升降号，再点击五线谱的谱线或线间。
横向位置吸附到拍点，纵向位置按该处谱号和受支持的八度线确定音高；悬停显示录入预览，竖线表示持续保留的输入位置。
切换谱表时，输入使用目标谱表的声部，上下两行可在同一拍录入各自的音符。普通输入覆盖当前谱表和声部内对应的时段，其他谱表和声部的音符保持；跨谱表延音的连接随覆盖断点调整。撤销恢复整次覆盖。
六线谱的 **弦品** 模式使用配置的品位，**音高** 模式按所点琴弦计算对应品位。
开启 **和弦输入** 后，同一拍输入等时值的和弦音，光标保持原位；关闭后恢复逐音推进。**休止符录入** 切换为休止符。

同一分部使用多件乐器时，覆盖音符、填入休止符或添加和弦音会沿用落点已有的乐器。
空拍或同拍有多件乐器时，可在下方的 **乐器** 菜单中选择。同名乐器会附上谱内编号。
在同一谱表和声部连续输入时，空拍沿用上次选择。和弦中的各个音也可分别选择乐器。

通过 **输入 → 钢琴键盘** 或 **输入 → 指板** 打开录入控件。点击琴键或弦品，或聚焦后按 Enter 或空格，即可在当前光标和声部写入音符。时值、附点、连音组、和弦与插入模式沿用谱面录入设置。琴键按实音标记，例如中央 C 为 C4，编谱时按当前谱表的调号、移调与八度线显示。和弦输入时，点击已有准确实音的琴键会选中该音头。同拍的微分音与相邻琴键可以共存。在 TAB 谱表点击琴键会为该音选择可用弦位，点击指板则使用指定弦品。指板按当前拍点的调弦与变调夹显示，品 0 从变调夹起算。可通过 **乐谱 → 乐器 → 调弦与变调夹…** 补充定弦。

选中一个音符后打开钢琴键盘，键盘会定位到该音的实音八度。打开指板时，已标注的弦品会进入可见范围。使用箭头切换八度或品位范围。使用关闭按钮或在控件内按 Escape 可收起控件，保留音符输入模式。谱面获得焦点后，Escape 退出音符输入。

谱面获得焦点后，A–G 输入音符，Enter 输入当前配置，左右方向键移动输入位置，上下方向键调整待输入音高，Shift 配合上下键调整八度。展开 **位置** 可填写精确拍点。
普通输入后光标前进，正常拍号的乐谱在末尾续接小节。N 切换输入模式，Escape 返回选择模式；撤销可恢复此前的输入位置。

在新建乐谱或添加分部时选择 **打击乐 → 鼓组**。开启 **音符输入**，在属性栏选择鼓件和时值，再点击该分部的拍点或按 Enter。**和弦输入** 可在同一拍叠加鼓件，**休止符录入** 写入同一声部的休止符。选中已有鼓音后可更换鼓件，或单独修改显示音名、八度、符头和时值。鼓组提供底鼓、军鼓、踩镲、通鼓和吊镲等常用 General MIDI 键位。导入乐谱沿用分部的乐器名称。同一鼓音可持续越过后续起音的映射变更。拆分记谱或给延音换鼓件时，延音的每个发声端点须使用相同的 MIDI 端口、通道和键位；发生变化时，编辑器会指出分部、小节及小节内的四分音符偏移。鼓件菜单显示当前拍点的 MIDI 映射，同一位置在不同反复遍次使用的键位并列显示。多选鼓音后更改符头、鼓件或谱位，只更新所选属性。显示谱位和符头用于记谱，MIDI 导出和发送到 Live 使用鼓件的演奏键位。

按 **I** 或在 **输入** 菜单打开 **插入模式**，再选择当前声部、当前分部或整个来源乐谱。输入音符、粘贴、剪切、删除及改变时值会按所选范围移动后续音乐。再次按 **I** 恢复普通输入。多来源工程可在对应的来源视图使用插入模式。

### 选择与编辑

选中音符后，下方显示音高与时值属性。完成字段修改或点击时值按钮即提交，一次撤销恢复该次修改。
**输入** 菜单提供和弦输入。在 **编辑** 菜单可删除选区，**编辑 → 移调** 可将音符升高或降低半音、八度。选择休止符后输入音高可写入新音符。
延音链按一个持续音选择和编辑，输入光标保留在点击的记谱位置。连奏线和连音组中的
音符保持独立选择；符梁在对应音符全部选中时高亮。
工程重分小节生成的延音线可直接选择并查看首尾位置，其属性为只读。修改持续音的音高或时值时，选择相应音头；原生延音线继续支持端点编辑、删除及撤销重做。
六线谱默认按弦号和品位输入，可在同一属性行切换到音高输入。添加和弦音时选择另一根
琴弦；音高输入会依据当前调弦分配空闲琴弦。空白六线谱的休止符可从音符选择列表定位。
含变调夹的 MusicXML 按当前谱表的调弦和 capo 解释弦品输入。工程裁切到持续音中途时，六线谱会按片段位置换算品位；当前位置无法弹出原音的指法以括号保留。选中后可查看来源指法，并用 **查看来源音符** 定位原来的起音。输入新的弦号和品位会按片段位置修改实际音高，零品也可使用。单独修改时值时，尚未填写完整的弦品保持草稿。

Shift 选择一段，Command/Ctrl 点击增减选择。谱面的默认键位用上下方向键按半音移调，配合
Shift 按八度移调。Command/Ctrl+Z 撤销，Command/Ctrl+Shift+Z 重做。无法直接命中的
谱面元素可通过工具栏的音符选择列表定位。

将长音从中间拆开时，两段在原位通过延音线连起来。分开移动后各自起音。拆分经过装饰音时，若独立 MusicXML 无法精确表达借用时值，编辑器会提示具体分部和小节。保留完整工程或导出 MIDI 可保留实际演奏时值。

选中一个或多个音头，在下方属性中打开 **力度…**。起音力度可设为 1–127，释键力度可设为 0–127，两项分别继承。和弦中的音头可单独选择。多选显示 **力度各异** 时，只填写要改的那一项，再点 **应用**。延音的释键力度写入实际结束发声的音头，同一来源的重复与裁切片段共享设置。标准 MIDI、发布到 Live 和已绑定 Clip 的更新都采用明确的释键力度。选择 **继承释键力度** 并应用后，已绑定 Clip 恢复原录制值，标准 MIDI 沿用七位整数换算；原生乐谱默认使用 64。

### 时值与连音组

在当前拍点打开 **乐谱 → 连音组 → 新建连音组…**，设置实际音符数、占用音符数和单位时值。确认后，输入位置停在第一个休止占位，可直接用平时的音符输入逐个填入。单击括线或比例数字可编辑组，也可在选中组内音符后使用 **编辑连音组…**。在已有组内的新建连音组使用外层的时值比例。选中内层音符后，可在连音属性中按层级选择要编辑的括线。连音组可跨小节，跨小节的持续音以延音线连接。隐藏括线保留演奏时值。调整比例或解除所选层会改变成员时值，扩展区间需要有可用空间。插入时间增加组内的书写时值，保留各层比例。再改比例时，现有成员随比例缩放，实际音符数的增减按该层单位在组尾补入或收回空位。解除一层保留组内已录入的内容。
在同一分部的同一书写声部中，选择连续的八分或更短音符，打开 **编辑 → 音符 → 编辑符杠…**。选择 **连接主符杠** 可跨拍、跨小节连杠。选择 **断开主符杠** 或 **断开次级符杠** 后，按小节号和拍位指定新组的起点。次级断点保留主符杠，适用于相邻的十六分或更短音符。书写时值一致且共用符干的和弦，任选一个音头即可选中该节奏位置；编辑已有符杠时，选区须包含完整组。**恢复自动分组** 按谱面的默认规则显示选区。每次应用可单独撤销，音高和演奏时值保持原样。钢琴等多谱表分部可以把同一组的音符写在不同谱表上。跨谱表分组时，请选齐这段时间内该声部的全部节奏位置。同一行的符杠可以穿过小节线。换行或翻页时，每行分别绘制，单独落在一行的音符显示符尾。MusicXML 可保存第 1–8 层符杠，覆盖八分至 1024 分音符。当前刻谱引擎最多绘出五层，256、512 和 1024 分音符的其余层级保存在 MusicXML 中。

选择乐段后打开**编辑 → 乐段 → 节奏增减值…**，也可以在命令搜索中找到此操作。选择 **2×** 或 **½×**，按分部、谱表和声部核对起点、原终点与新终点，再点**应用**。预览使用谱上的小节号，拍点从 1 开始并标明单位。多个分部、谱表和声部共用选区最早起音，和弦、延音和完整连音组一起缩放。增长可以占用同一声部的普通休止，缩短会留下休止。遇到其他事件时按提示调整选区，超过原有小节时先添加小节。反复中的音符须保留原播放遍次和每次实际奏出的片段。若缩放使乐段越过端口切换，或使录制音换用其他接收通道，编辑器会提示调整选区。带有提前起音或延迟释放的音符，缩放后仍须有可演奏的正时长。一次撤销恢复整段及其源演奏。重复或裁切的编排片段可打开对应来源后调整。

选择音符或休止后打开**编辑 → 乐段 → 选区逆行…**，核对各声部共用的起止拍位，再点**执行逆行**。选区从最早起音到最晚释音，完整延音、和弦及连音组一起参与。原来最后结束的音会移到选区起点，音高、时值和附着的歌词随音保留。速度、踏板、反复和 MIDI 控制保留在原拍位。只选部分音符时，其余音符保持原位；如果镜像后会发生重叠或拆开和弦、连线，编辑器会提示调整选区。重复或裁切的工程片段可打开来源后编辑，一次撤销可恢复整段及源演奏。

退出输入模式后，选择音符并修改时值；其他音符的起点保持原位，
缩短后的空白补为休止。**编辑 → 音符 → 记谱分段** 在指定拍点拆分持续音，并保留延音关系。
在连音组内录入或调整时值时，各层比例相乘。导入的连音组需要完整的括线和可确定的单位时值才能调整比例。

### 乐谱模板与记谱预设

通过 **文件 → 存为乐谱模板…** 保存整谱的分部、开头记谱设置、页面设置和命名分谱。模板保存在本机，可在其他会话使用。通过 **文件 → 乐谱模板…** 搜索、重命名或移除模板。新建乐谱时可点 **选择模板…**，核对分部和模板修订，再填写新谱标题、小节数及拍号。原谱开头使用混合拍号、加法拍号或自由拍号时，请为新谱明确填写一个共用拍号。

从模板新建时，乐谱包含新生成的整小节休止。作者、音符、速度、段落和 Live 目标留在原谱。新谱创建后可独立编辑，模板和原谱的后续变更各自生效。

在新建乐谱或添加分部的乐器选择器旁打开 **记谱预设…**。搜索后可直接选用，或复制已有预设再编辑。新建预设可给一至两个有音高谱表分别选择 G、F、C 的第 1 至第 5 线谱号及显示八度。显示八度可选原位、高或低一个八度、高或低两个八度。书写音到实音的音级差和半音数单独填写。例如，降 B 乐器填 −1 和 −2。TAB 按第一弦到最后一弦填写四至八个开放弦音高，可设置变调夹。鼓谱中的每个鼓件各有名称、MIDI 键、谱位和默认符头。点击 **保存并选用**，预设即应用到当前分部行。

有音高谱表和 TAB 预设可以展开 **参考音域（实音）**，输入最低音与最高音，例如 C3 和 G5。可另填参考范围内的舒适音域。音名支持升降号与小数变化音，例如 C(+0.5)4。要修改当前分部，打开 **乐谱 → 分部与谱表 → 分部…**，编辑同一组字段或点 **清除音域**，然后应用。
选中单音时，属性栏会提示超出设定范围的音。**乐谱 → 布局与显示 → 显示音域提示** 可在符头上标出越界音，实线表示超出参考音域，点线表示超出舒适音域。书写音与实音视图按同一实音判定。音域随 MusicXML 和 MXL 保存，提示仅用于编辑，所有音仍可照常录入和演奏。

记谱预设保存在本机，可在其他会话中使用。选用时会将该版本的设置写入乐谱。此后编辑或移除预设，已有乐谱继续使用谱内设置。Live 轨道上的设备与路由决定实际音色。

### 切换乐器与调弦

**乐谱 → 乐器 → 切换乐器…** 从选中的音符、休止符或标记所在的拍位换乐器。可选乐器与新建乐谱中的木管、铜管和弓弦乐器相同。
「谱面标记」默认使用乐器名，可改成演奏者习惯的简称。单击已有的切换标记可以更换乐器、改名或移除。工程中请打开对应的来源谱修改。引用这份来源的各处会一起更新，单独隐藏某个分谱上的文字仍会保留切换。

切换适用于使用单个音色的单行五线谱，影响该分部各声部，持续到下一个切换点。书写谱按新乐器调整音符、调号与和弦标记，实音保持不变。
例如长笛的 E5 换成降 B 单簧管后，书写谱显示 F♯5，两者听起来都是 E5。导出 MIDI 会写入音色库和音色编号，Live 播放仍使用轨道上的设备。
如果原 MIDI 的音色切换会覆盖目标乐器，请先在 **编辑 → MIDI 事件…** 中核对对应的轨道、通道和音色。

**乐谱 → 乐器 → 谱表演奏…** 可在当前拍位选择三种演奏方式。

- **正常演奏** 使用该谱表上的音符。
- **并列记谱** 用于同一音乐的另一种写法，例如五线谱下方的 TAB。声音来自前面的常规谱表。
- **Ossia 小谱表** 用于标出可选奏法。先选已有谱表，或通过 **乐谱 → 分部与谱表 → 添加谱表…** 增加一行，再设为小谱表。默认大小为 75%，可调至 50%–100%。小谱表可以独立写音符，播放和 MIDI 导出跳过这行音符。

设置从当前位置延续到下一次更改。要限定一段小谱表，在末尾切回「正常演奏」。恢复继承按钮可清除本拍的设置。在工程总谱或分谱中先选 **打开来源**，再修改来源谱表。

**乐谱 → 乐器 → 调弦与变调夹…** 打开当前位置的空弦音高和变调夹设置。在工程总谱或命名分谱中应用修改后，窗口留在当前视图，工程中引用该原始乐谱的各处同步更新。也可点击 **打开来源** 跳到原始乐谱的对应位置。

每根弦可分别修改或恢复继承，变调夹设为 `0` 表示从这里开始不用变调夹。点击 **应用** 后保留原音高，按新设置重算品位；原弦放不下时，会结合其他声部重新安排可用琴弦。无法保留既有奏法或完整安排音符时，错误会指出具体位置，整次修改保持原状。一次撤销恢复整次设置与指法变化。

MusicXML 可以把同一音乐的附加谱表标为备用，例如标准谱下方的六线谱。编辑器保留两套音符与标记，按文件声明的普通谱表生成演奏；两套谱表在本地分别编辑。

### 分部与小节

使用 **乐谱 → 插入小节…** 在当前小节前后插入，或在完整乐谱末尾追加小节。默认使用所选谱表的完整有效拍号；自由节拍需填写每小节时长。跨插入位置的持续音会延续，联动编辑保留 Live Clip 的播放和循环范围。

使用 **乐谱 → 分部与谱表 → 添加分部…** 选择乐器、名称和参照谱表。新增分部沿用参照分部的小节与拍号，起始调号按所选谱表和新乐器的移调继承。参照处没有调号时，新分部也保持无调号。在按整个分部显示的命名分谱中追加时，窗口会在需要时返回总谱并定位新分部。按谱表或声部筛选的分谱需先打开总谱或原生来源再追加。在工程来源中追加后，窗口继续显示该来源。一次撤销可移除新增分部。

使用 **乐谱 → 分部与谱表 → 删除分部…** 选择并删除分部，乐谱至少保留一个分部。删除关联分部并保存后，联动关闭，Live Clip 保留。

使用 **乐谱 → 分部与谱表 → 分部…** 修改分部名称、缩写和顺序。可在不同分部之间切换并保留修改，完成后一次应用；带格式的名称或缩写可分别选择使用普通文字。

在已有分部中使用 **乐谱 → 分部与谱表 → 添加谱表…**，选择参照谱表及上方或下方。新行沿用参照行开头的记谱设置，也可明确选择谱号；六线谱的调弦与变调夹随设置保留。新行填入整小节休止，使用常规谱表角色，声音仍由原分部对应的 Live 设备决定。需要备用记谱时，可通过 **乐谱 → 乐器 → 谱表演奏…** 调整角色。

**乐谱 → 分部与谱表 → 删除谱表…** 删除指定行及其中的内容，表单显示该行的记谱音符数量。其余谱表按顺序重新编号，操作可一次撤销。分部至少保留一条谱表；移除整个分部使用 **删除分部…**。多来源工程先切换到对应的乐谱来源，同一来源的各次放置一起更新。已开启 Live 联动时，受影响的 Clip 音符沿现有编辑范围与同步流程处理，轨道和 Clip 本身保留。结构变更与现有拍号、移调或播放标记发生冲突时，编辑器会指出位置并保留原稿；调整对应标记后可重试。

### 复制与移动

**编辑 → 剪切 / 复制 / 粘贴**可在乐谱编辑器之间传递所选音符和休止符；谱面内也可使用
Command/Ctrl+X、C、V。粘贴使用当前光标位置，多声部或目标乐器需要明确指定时，在属性区
选择各声部的目标。普通粘贴覆盖片段落点的音符和休止符，未选中的空隙保留目标内容；开启插入模式后先腾出整段时间，片段内的空白保持静音。一次粘贴可用一次撤销恢复。
完整的独立连音组会连同括线显示设置一起复制。

跨乐谱粘贴时，保留来源乐器会带入音符起音时的音色。要让乐段改用目标分部的乐器，
可在粘贴时为各声部指定乐器。分谱中若需改动隐藏谱表上的音符，请切回总谱操作。

拖动选中的音符可移动整组选区；起拖时按住 Option/Alt 可复制。松开鼠标后应用整次编辑，
Escape 可取消拖动。**编辑 → 乐段 → 移动… / 复制到…** 提供小节与拍点输入，展开 **分部与声部**
可指定目标谱表与声部，多组选区可分别指定去向。默认保留实际音高；**音程**提供书写音高
或实际音高的精确移调。一次撤销恢复整组修改。不同分部的小节线可在不同拍点出现；
拖动跨小节显示的持续音时，选区保持原音符身份，各分部按共同拍点移动。
导入 MIDI 的音符移动或复制到新位置后，使用目标起音时刻控制事件指定的端口；
释键发送到同一端口，支持音符跨越端口切换时点。原控制事件、未选音符及演奏力度保持，
撤销和重做恢复对应的完整演奏来源。

**吸附**可选择四分、八分、十六分音符及三连音网格，拍点输入仍接受精确分数。
五线谱支持在同一行、普通谱号下按谱线拖动音高。跨行拖动、六线谱和含八度线的谱表
保持音高，音高修改使用属性区。目标已有其他音符或指法无法成立时，编辑器保留原内容
并显示原因。

### 声部与谱表

**编辑 → 声部与谱表 → 拆分声部…** 把同一谱表上的和弦按音高分到不同声部。每个和弦选中一个音头即可。默认最高音进入声部 1，其他音按从高到低的顺序分配到声部 2、3 等，也可以指定声部名称。选中一段音乐时，各次起音独立排序，空拍自动补休止符。

**编辑 → 声部与谱表 → 合并声部…** 将所选声部放到同一目标声部，同时起音的音符合为和弦。目标声部默认是 1。若起音不同的音符在时间上重叠，或目标声部已有其他音符，请调整选区或目标声部。
这两个命令分别处理每个谱表中的声部。

**编辑 → 声部与谱表 → 分到两个谱表…** 适合将钢琴和弦分给左右手。先在同一分部选中要处理的音符，每个和弦点选一个音头即可。分界默认为中央 C（MIDI 60），实音达到或高于分界的音符移到上谱表，其余移到下谱表。可以更改分界音、谱表编号和两行的声部。分部只有一行时，可先用 **乐谱 → 分部与谱表 → 添加谱表…** 增加一行。

**编辑 → 声部与谱表 → 合并到一个谱表…** 把两行或更多行的所选音符合到目标谱表的同一声部。同时起音的音符会组成和弦。要保留两条节奏互相重叠的旋律，可分别用 **编辑 → 乐段 → 移动…** 将它们分配到不同声部。

分配音符时保留实音，按目标谱表移调。目标声部有其他音符、谱表带有重复简写或移行会改变录音的踏板效果时，编辑器会保留原谱并提示原因。拆分和合并都能一次撤销。要处理反复或裁切的工程片段，请打开来源谱。仅显示部分谱表或声部时，请回到总谱操作。

**编辑 → 声部与谱表 → 交换声部…** 将明确乐段中两个声部的全部匹配音头、和弦、装饰音、显式休止及声部指示一起交换。先选择音符或休止符，再确认分部、谱表、起止小节、精确四分音符拍偏移和两个声部标识；声部也支持原谱中的文字名称。起点包含在范围内，终点是下一段的起点。散选需勾选连续乐段确认框，范围内的中间内容随之参与。每张勾选的谱表独立交换这对声部，一侧为空时将另一侧归入空声部。

交换保留音高、时值、TAB 弦品、歌词、显式符干和原生外观。跨边界的普通休止与有声部的前进时段可分段；延音、符杠、连音组、歌词和声部指示需要保持完整关系。休止符参与装饰音借时或 Fine 结束时值时，范围须保留相应演奏事件的完整时段。预览会指出需要纳入的关系、谱表与位置，调整范围后再次确认。若方向的终止端点位于乐谱最后位置，先添加后续小节，再将范围终点设在该端点之后。一次撤销恢复整次交换。MIDI 与 Clip 的演奏来源保持原值，关联 Clip 的纯声部交换只更新谱面。

总谱与命名分谱中，完整且唯一放置的来源可直接交换。重复或裁切的来源先在 **乐谱来源** 中打开原生来源，重新选择并确认范围；保存后该来源的所有出现项一起更新。**帮助 → 查找命令…** 也可打开交换表单；**帮助 → 快捷键** 可为它设置键位，初始保持未绑定。

复制同一谱表、同一声部的有音高乐段，在目标谱表选中休止符或放置光标，再选 **编辑 → 粘贴为提示音**。也可在 **插入素材库乐段…** 中选择乐段并点击 **粘贴为提示音**。提示音写入独立声部，保留主休止、原有演奏和后续拍位。和弦与跨小节的延音按目标乐器移调，首音上方标出复制时的分部名。来源未命名时填写名称，目标分部声明了多个乐器时选择演奏乐器。工程总谱或命名分谱的落点可定位到对应原生来源，打开来源确认后，该来源的其他出现项也会更新。提示音和来源文字可分别编辑，一次撤销可恢复粘贴前的乐谱。

选中音符后，**编辑 → 音符 → 提示音符** 可切换整条持续音的提示状态；休止符和倚音也可单独设置。混合选择显示横线，点击后统一设为提示音符。提示音符默认显示为小字号，导入谱面的显式字号保持原值。MIDI 导出和新建 Live 演奏将其静音，关联 Clip 保留音符并设为静音；解除提示后恢复原有演奏和静音状态。提示倚音只参与记谱。带独立播放条件的延音需先处理其条件，再切换提示状态。

### 查找音符与符号

在总谱、分谱或来源谱的 **编辑 → 查找音符…** 中，可按分部、谱表、声部、音高、音值及附点查找音符与休止符。谱面获得焦点时可按 Command/Ctrl+F 打开。用箭头按钮逐处跳转，或用 **选择匹配** 选中当前视图的匹配，**筛选选区** 只收窄已选中的音符与休止符。匹配位置按可见的书写片段计数，选择按钮和属性区均将完整延音计为一项；隐藏的续音仍随其可见起音一起选择。选定后可继续在谱面编辑，Escape 关闭查找并保留选区。

默认 **谱面音高** 按当前显示的音名、升降号及八度匹配。切换为 **实音范围** 可按乐器移调后的实际音高筛选，例如最低音填 `C4`，最高音填 `C(+0.5)4`。范围包含两端，任一端留空表示该侧不限。设置了音高边界时，结果仅包含有音高的音符；两端留空时按其他条件匹配。

**编辑 → 查找符号…** 可在当前视图定位单音或双音震音。分部、谱表、声部和起止小节可以组合使用。小节按各分部从 1 起的顺序计数。双音震音计为一项，两个端点都须符合条件。用箭头逐项定位，或选择 **选择匹配** 批量选中。相同类型的震音可以一起应用斜线数。按 Delete 可删除整个选区，一次撤销恢复整批。导入双音震音需要可还原的原记谱时值才能删除。在总谱或分谱中修改同一来源的一个出现项，也会更新该来源的其他出现项。

### 谱号、调号与拍号

点击谱号、调号或拍号可在属性区查看和修改。通过 **乐谱 → 选择标注…** 也能查看导入的等价拍号、自由节拍、TAB 谱号、附加谱号或微分音调号。属性区显示原谱的写法和位置，点 **关闭** 返回谱面。从符号侧栏可在指定谱表与拍点加入变化。
谱号工具支持 G、F、C 的第 1 至第 5 线，共 15 种基础谱号。高音 G2、低音 F4、中音 C3、次中音 C4 保留常用名称，也可按 G3、F2 等线位代码搜索。符号图中的短五线谱显示参照线位。属性区与起始谱号表单都可设置原位、±1 或 ±2 八度；改变谱号与显示八度保持实际音高。导入的受支持线位可直接修改，谱面、点击录入及 SVG、PDF 导出沿用相同线位。调号按所选谱表或分部生效，独立的移调操作负责改变演奏音高。
要让钢琴上行读 3/4、下行读 6/8，先点下行的 3/4，在 **应用范围** 选择 **单个谱表**，确认谱表为 2，将每小节拍数改为 6、拍子单位改为 8，然后点 **应用**。也可以从符号侧栏选拍号，再点目标谱表。点击已有的局部拍号可直接修改，用 **移动…** 改变谱表或拍位。删除局部拍号后，该行沿用之前生效的拍号。

要输入组合拍号，先填第一组，再点 **添加拍组**。例如，依次输入 3/8 和 2/4，谱面会显示为 3/8 + 2/4。同分母的连续拍组共用一个分母，例如 2/8、3/8 和 1/4 显示为 (2+3)/8 + 1/4。点击任一组的数字或加号可编辑整个拍号。

**单个谱表** 默认与其他谱表共用小节线。要让钢琴上行按 4/4、下行按 3/4 分别划小节，点击下行拍号，选择 **单个谱表**，设为 3/4，勾选 **独立小节线** 后点 **应用**。下行每三拍划一条线，两行每十二拍重新对齐。跨线长音在谱面上用延音线连接，点击任一段都能选中原音符。

取消勾选即可恢复共享小节线。小节编号、编辑拍位、MIDI 和 Live 的演奏时间沿用原谱。要改变实际小节结构或设置弱起，选择分部或整谱范围。设有工程拍号时，独立小节线可与工程小节线同时显示，其他来源拍号在对应来源谱中编辑。

单页设置和独立小节线可随 MusicXML 或 MXL 在 Live Smith 中重新打开。其他读谱软件对这些扩展设置的支持各异。要保留排印效果，可导出 PDF 或 SVG。

可编辑的谱号和调号也可通过 **移动…** 改变位置。总谱中的来源声明会显示在该来源的各次出现中。
六线谱沿用弦号和品位控件。展开 **位置** 可选择乐器声部、小节、拍点、记谱声部与已有谱表，
拍点接受分数。

### 符号与标注

打开侧栏的 **符号**，按谱号、调号、拍号、速度、力度、奏法、装饰音、线条、吉他、文字和反复分类浏览，也可搜索或选择最近使用的符号。选择后将符号放到谱面，再在下方确认位置、内容或端点；Escape 取消放置。
谱号、调号、拍号、延长记号、呼吸记号、倚音、颤音、震音、指法、泛音、滑音、推弦、八度线、踏板、小节线、反复与跳转均使用同一属性区。
**乐谱 → 添加标注**也可直接添加歌词、奏法、文字、排练记号、力度、速度、和弦符号、数字低音、连奏线与渐强渐弱。

**通奏低音记谱**　在 **符号 → 文本** 中选择 **数字低音**，点击低音音符。在下方输入 `#6 4`，谱面会将 ♯6 写在 4 上方。空格分行，按 Enter 保存并移到同一谱表、同一声部的下一个起音。和弦占一个位置。单击已有数字可修改或删除，隐藏的数字可从 **选择标注…** 找回。

- 输入 `b`、`n`、`#` 表示降、还原和升。输入 `6+` 添加后缀，`6/`、`6\`、`6|` 分别在数字上画两种斜线和竖线。
- 输入 `6_` 开始延续线，在后面的音符上用 `_` 继续、`_.` 结束。同一列中每一行可单独延续。
- 在二分音符上写 4–3 解决时，先输入 `4`，时值填 `1`，点 **追加一列**，再输入 `3` 并应用。时值以四分音符为单位，可填 `1/2` 等分数。最后一列的时值留空会用完剩余时值。

数字低音随 MusicXML 和 MXL 保存，也会印在 SVG 和 PDF 上。Live 和 MIDI 继续演奏谱面上的音符。

和弦符号的 **和弦文本** 接受 `Cm7`、`F#7(b9)/A#`、`Cadd9`、`Csus4`、`C/E` 和 `N.C.`，也接受 Unicode 升降号。输入后可在 **和弦详情** 核对根音、种类、低音及音级，按 Enter 或 **应用** 保存，Escape 取消。双重升降、微分音或自定义导入记号可继续用详情中的结构字段编辑。显式的 `Csus2`、`Cadd2` 和 `Cadd9` 分别保留挂二、添加二音和添加九音的结构。文本中的 `11` 采用省略三音的解释；`13` 和 `maj13` 省略十一音；`alt` 展开为 ♭5、♯5、♭9、♯9、♯11、♭13。需要其他配音时可指定音级。和弦按当前书写／实音视图解释，同时修改位置和文本时采用目标位置的音高表示；`N.C.` 在两种视图中保持无和弦语义。修改结构中的根音或低音会同步更新该音名的显示拼写。谱面与 PDF/SVG 使用相同标签，MusicXML/MXL 保存独立音级结构和显示拼法。导入的多组和弦遵循其垂直、水平或斜向排列；省略排列方式时使用垂直排列。窄窗口中的密集小节可横向滚动查看。和弦符号作为记谱标注保存。
单击文字、排练记号、力度、速度、和弦、歌词或数字低音，在下方属性里调整 **向右（谱间）** 和 **向上（谱间）**。部分标记需要先展开 **谱面偏移**。一个谱间是相邻两条谱线的距离。例如，向右填 `-0.5`、向上填 `1`，记号就会左移半个谱间、上移一个谱间。清空某一项可恢复该方向的默认位置。点 **重置偏移** 可同时清空两项，点 **应用** 保存。SVG 和 PDF 使用相同的位置，演奏拍位保持原样。

同一记号分成多段文字时，选首段可移动整个记号，选其他段可单独改字。要改变拍位或谱表，展开 **标记组** 调整整组标注。
在「和弦记法」选择「罗马数字和弦」，展开「和弦详情」设置音级、变音、和弦性质与转位。例如，二级小三和弦显示为 `ii`，五级大三和弦的第一转位显示为 `V6`。和弦沿用该声部谱表与拍位的调号，缺少明确调性时选择「局部调性」并填写调号升降数和调式。正数表示升号，负数表示降号。默认的小调按自然小调解释，第六、第七级也可指定和声或旋律小调。可单独编辑音级、和弦性质和转位的显示文字，包括 Nashville 数字。导入的叠置和弦可通过「和弦组」选择其中一组；旧式功能文字保留原有拼法。

选择或新增和弦符号，在属性中展开「和弦指法图」。选择「添加指法图」后可设置弦数、品格数与首品。点击弦品落点，或用方向键移动并按空格选定。第 0 品表示空弦。选中指位后可输入指号、移除指位，或在同一品的低音弦及高音弦分别设置横按起点与终点。具有调弦资料时，选中位置显示含变调夹的音高。

「在谱面显示指法图」控制总谱、分谱及 SVG／PDF 的显示。保存、取消和撤销与和弦属性共用；同一和弦的多个和弦组共用一张指法图。MusicXML 与 MXL 保留弦品、首品标记与横按。书写音高、实音显示和转调保留手录的物理弦品。

点击已有标注后修改对应字段，再选择 **应用**；多个内容共用一个图形时，先从候选列表
选择目标。**乐谱 → 选择标注**也可定位谱面上未绘制的内容。标注和音符分别选择，
删除及撤销/重做沿用工具栏中的同一组操作。

连奏线和渐强渐弱先选择起点、终点，再应用整条标注。歌词可按歌词行和文本段修改，
**应用并继续**沿当前谱表与声部跳到下一次发音，继续同一段歌词。
**歌词 → 批量输入…**从当前位置铺词，也可只填入同一谱表、同一声部的所选起音。工程中先选择乐谱来源。和弦占一个位置，延音线的后续音符、倚音、提示音符和休止符跳过。
每节歌词单独填写行号和原文。空格或换行分词，词内连字符分音节，如 `Ma-ry sang _ _`。独立的 `_` 将前一音节延长一个连续起音；`小 星 星` 占三个起音。反斜杠可转义空格、连字符、下划线和反斜杠。
预览按当前谱表的拍号列出目的小节和拍点、延长终点、余下的空位及已有歌词。无印刷小节号时显示谱面顺序。勾选**替换冲突歌词**可覆盖范围内的完整词和延长线。多文本段歌词可在单条标注中编辑。在**选择标注…**中，可按延长线的起点、中段或终点打开无文字的歌词标注。**应用**与**撤销**均作用于本次填写的全部歌词行。
文字、力度等共用位置时，展开 **标记组** 可调整整组位置；修改单项内容会保留组内其他标记。

### 审阅备注

选择 **乐谱 → 审阅备注 → 添加审阅备注**，可给选中的书写音头或乐段添加多行文字。Shift 连选按谱表保留乐段，多选和弦成员或离散音保留各音头。空拍可直接点选，也可输入分部、谱表、小节与拍位。命名分谱中的挂接拍位须落在原谱表的实际小节内。「审阅备注…」按当前谱序浏览，可按「全部／待处理／已处理」筛选。勾选图标将当前备注标为已处理，重新打开图标将其恢复为待处理；已处理备注仍可定位、修改文字、重新选择挂接位置或删除。编辑正文或挂接位置时，先保存当前草稿再切换筛选或处理状态。「显示备注标记」控制此窗口的谱面标记。目标移出分谱或暂时被裁切时可切回总谱或来源；目标删除后，列表保留最后位置供重新挂接。

备注随草稿、撤销和发布版本保存。版本对照的「审阅备注」范围逐条列出前后文字、处理状态与位置。打开基准或当前版本的位置后，可在列表中选择另一条备注。若备注目标只在来源谱中可见，预览会打开所选版本的对应来源谱。「返回乐谱预览」恢复原谱面和滚动位置。完整总谱 MusicXML/MXL 可恢复备注，独立命名分谱导出其音乐与排版，PDF、SVG 和 MIDI 按各自的排印与演奏设置输出。同一 Session 中获授权的模型可通过 `inspect_score_artifact` 的 `review-comments` 章节分页读取备注，并在准确版本上提交编辑。

### 合并来源与编排片段

用 **文件 → 添加到工程…** 将另一份 MIDI、MusicXML 或 MXL 加入当前草稿。新增来源默认从第 0 拍开始，各自保留演奏时间、尾部、谱号、调号和标注。
在整谱的 **乐谱 → 编排片段…** 中选择片段，填写工程起拍（四分音符为一拍，可输入 `5/2`），再选 **移动片段** 或 **重复片段**。重复片段默认使用同一谱表，勾选 **重复到新谱表** 可并行摆放。展开 **来源区间**，填写来源实际演奏的起拍和结束拍，再选 **应用来源区间**。区间包含起拍，结束拍是演奏停止位置。**使用完整来源** 会恢复整个来源的演奏范围。可以为同一来源的不同片段设置各自区间。修改来源音符会更新它的所有片段，移动只影响所选片段。**移除片段** 会保留来源，可再次放置。一拍长的 MIDI 文件可以在下一拍后重复，导入时为排版补齐的小节尾部只保留在来源视图。写明的休止和 MIDI 控制器尾部会随片段保留。

在工程总谱打开 **乐谱 → 编排片段…**。工程从第 0 拍开始，输入的拍位按实际演奏计算，包括弱起、反复和循环。

- **拆分片段**。选择片段，在 **拆分拍位** 填入片段内部的工程拍位。两段留在同一谱表，可分别移动。拆分后两边都需含有来源区间，纯静音尾部随前面的音乐保留。
- **与下一片段合并**。选中前一段。相邻两段在同一谱表上、引用同一来源，且可以连成一个连续区间或循环时，可将它们合并。悬停可查看将合并的片段。
- **复制关联区间**。填写区间起拍、区间结束拍和目标拍位。例如，复制第 2 拍至第 8 拍的音乐到第 16 拍，原本第 4 拍进入的大提琴会在第 18 拍进入。复制包含起拍，截止于结束拍前。所有谱表的片段保留相对位置、间隔和原谱关联。各谱表的目标位置需要留有足够空间。

修改来源音符会同时更新所有关联片段。工程段落、拍号和速度沿用目标位置的设置。整次操作可一步撤销。若已有批注或排版设置会因操作发生冲突，调整相应的位置后可再试。

**乐谱来源**可切换整谱和各来源。整谱可直接选中音符，跨分部多选后一起移调、调整时值或删除，一次撤销恢复整批修改。插入、标注和弦品编辑使用所选分部的记谱位置。调整来源结构或使用剪贴板时，先切换到对应来源。来源视图也可修改
其中的音符、声部和标注。撤销、重做和保存版本作用于整个工程。多个工具编辑器可分别查看不同来源。
从 Arrangement 加入的 Clip 按它们在 Live 中的拍距排列。加入位置更早的 Clip 时，已有片段整体后移，撤销一次即可恢复原有编排。Session Clip 的起拍由 **工程位置（拍）** 指定。文件来源和 Live Clip 可以共存，完成添加后可重新开启联动。
总谱从 Clip 的起始标记开始。Arrangement 中的循环片段演奏到循环终点，再从循环起点接续，直到编曲右边界；Session Clip 在指定位置演奏第一遍。编排面板把这些遍次作为一个片段移动。点击某一遍的音符可修改同一来源的音高，修改同步显示在各遍。来源视图保留全部音符，包括播放区间外的音符。

### 乐章

**文件 → 提取乐章…** 会把所选小节的全部分部另存为一份可编辑的乐谱。在单份乐谱或工程的来源谱中，先选中音符可预填起止小节。工程总谱中先选来源，再按谱面顺序选起止小节，首尾都包含在内。要保留跨小节的连奏线、连音组或反复段，请把整组小节纳入选区。

**文件 → 合并乐章…** 把另一个来源接在当前乐谱之后。可选同一工程的其他来源，也可选本会话内其他已保存的乐谱。两个乐章的分部顺序、乐器和谱表配置需匹配。合并沿用第一乐章的页面设置，各乐章保留原小节编号。两份乐谱可继续合并，组成更长的组曲。

填写新标题并选择 **创建乐谱**。新草稿保留来源中的音符、演奏数据和相关审阅备注，有独立的撤销历史。原谱和已联动的 Live Clip 保留原样。要在 Live 中使用新乐谱，选择 **发送到 Live…** 并指定目标。

### MIDI 事件

在总谱中选择 **编辑 → MIDI 事件…**。多来源工程先打开要修改的来源谱。同一来源在工程里多次出现时，各处都会采用这次修改。

- **新建乐谱和 MusicXML** 按分部选择控制轨。位置使用谱面拍位，每个四分音符为 960 刻度。第 1 拍从刻度 0 开始，第 2 拍从 960 开始。多乐器分部可以选择对应的通道。
- **导入的 MIDI** 使用原文件的轨道、通道和刻度精度。例如 480 PPQ 下，第 2 拍从刻度 480 开始。

按通道、类型或 CC 编号筛选，选中一行可调整位置或数值。点 **＋** 新增事件，点垃圾桶删除选中事件。每次应用可单独撤销。

- 在记谱稿中插入小节或按分部、全谱插入时间，后面的控制事件随之移动。删除时间时，区间内的事件按原顺序合到剪切点。只调整单个声部时，分部控制轨保留原拍位。
- **控制变化**的 CC 编号和数值均为 0–127。**弯音**以 0 为中心，范围为 −8192 至 8191。**音色切换**使用原始编号 0–127。
- 同一刻度要先选音色库再切换音色时，在「置于此事件之前」里选中音色切换事件，依次加入 CC 0 和 CC 32。这里可以选择该刻度上被筛选隐藏的事件。

修改保存在乐谱草稿中，原始文件仍可单独取回。导出 MIDI 可带走这些事件，完整总谱的 MusicXML 或 MXL 在 Live Smith 中重新打开后也可继续编辑。Live Clip 联动只处理受支持的音符数据，控制事件随 MIDI 文件导出。

### 工程速度与段落

在任一来源视图导出 MIDI、MusicXML、MXL、PDF 或 SVG 都会包含完整工程。MIDI 使用各来源的实际演奏。工程尚未设置独立拍号或速度时，主拍号取自首份来源，速度取自按导入顺序最先声明速度的来源。通过 **乐谱 → 工程拍号与速度 → 工程拍号… / 工程速度…** 可建立共享时间线；首次编辑会保留已有的有效变化。工程侧栏可再次选择事件，修改、移动或删除。渐快和渐慢设置结束拍及目标 BPM，MIDI 导出会包含实际速度变化。
独立 MusicXML 正文使用同一有效工程速度图，包含未放置来源提供的速度变化。当前读取器无法精确还原某些倚音插时内的速度点时，谱面诊断会列出具体工程拍位；完整 MusicXML/MXL 的工程数据与 MIDI 保留这些变化。
工程拍号可保留弱起或某次拍号变化后的短小节，重新划分总谱时保持来源文档与演奏端点。来源视图继续显示原有局部拍号和速度。移除最后一个工程事件会恢复来源时间线。MusicXML 包含通用乐谱软件可读的总谱和
Live Smith 可重新打开的工程数据。外部编辑过的音高可映射回原来源；其他改动可作为完整可见谱面重新导入。
**导出乐谱**菜单按导入顺序列出各份原件，即使文件重名也能单独选择。保存版本和收藏各自保留当时的原件。

在总谱选择音符后，打开 **乐谱 → 添加标注 → 工程段落**，填写段落名称和工程拍位。工程从第 0 拍起算；**选择标注** 可跳到段落并调整名称或位置。工程段落只在该演奏拍位出现一次，来源谱的排练记号则随乐句反复出现。MusicXML 使用总谱排练记号，MIDI 使用 Marker 元事件。
关联 Arrangement Clip 时，**Live → 导入 Live 定位标记** 读取当前 Set 在工程范围内的有名标记，一次撤销可还原整次导入。再次导入会添加新标记，已有段落沿用本地名称与位置。

从 Live 读取 Clip 时，当前 Set 速度作为初始谱面速度；Session Clip 使用所在场景可读取的拍号。文件导入使用文件内的拍号。
**工程**侧栏显示关联轨道、Clip、来源与循环区间，以及可读到的场景拍号、速度和音阶。**来源拍号…** 打开该来源的局部拍号设置；Arrangement 没有可读取的拍号图时可在此调整，缺省采用 4/4。源起点之前的音符保留在前置小节中，后续拍点保持对齐。

**Live → 设置 Live 速度…** 改变当前 Set 的单一 BPM。**同步段落到 Live** 创建、移动、重命名或删除与此乐谱对应的定位标记，保留其他定位标记。需要审核时，窗口列出完整修改，选择 **应用到 Live** 执行；**取消** 保留音符联动设置。较多标记分阶段执行，中断后可用 **重新检查 Live** 确认已有结果，再同步剩余修改。
本地速度线、拍号和音阶设置独立保存。当前 SDK 的工程写入覆盖单一速度与定位标记；完整的编曲速度／拍号自动化和音阶写入继续在 Live 中操作。

### 发送到 Live

文件导入创建离线草稿。要把当前总谱、分谱或来源中的完整分部送入 Live，打开 **Live → 发送到 Live…**。目标按 **编曲视图** 和 **Session 视图** 分组。在编曲视图中，**起始偏移（拍）** 填 0 表示从 Live 工程起点开始，填 8 表示从起点往后 8 拍开始。

- 默认选中 **新 MIDI 轨道**。勾选分部并设置偏移后，点击 **创建 MIDI 轨道**，按分部新建轨道和 Arrangement Clip。需要保留同拍同音的音符时，预览会列出额外的输出轨。勾选 **同步起始速度** 可同时设置当前 Set 的 BPM。
- **批量映射到已有轨道** 和 **新建场景** 共用选轨列表。勾选要发送的分部，为每个分部选择一条不同的已有 MIDI 轨道。同名分部按序号区分。编辑器优先选中已记住的轨道。未设置默认轨道时，只有分部和轨道能按名称一一对应才会自动选中。重名或冲突时请手动选轨，刷新后请核对选择。两种方式都沿用轨道的乐器、设备和路由，保留 Set 速度。每个分部须能写入一个 Clip。需要分轨时可选 **新 MIDI 轨道** 或导出 MIDI。
  - 在 **编曲视图** 选 **批量映射到已有轨道**，设置所有分部共用的起始偏移，点击 **创建编曲 Clip**。例如，从 4/4 工程的第 5 小节开始写入时，偏移填 `16`。新 Clip 在所选主轨上同时开始、同时结束。写入前会检查每条主轨的目标时段。如果目标区间已有 Clip，编辑器会在偏移框下提示冲突。轨道未变时可保留配轨，调整偏移后重新审核。此操作需要 **MIDI 内容** 权限。
  - 在 **Session 视图** 选 **新建场景**，填写场景名称，点击 **创建场景**。新场景追加到 Session 末尾，各 Clip 从第 0 拍开始，长度一致。创建场景还需要 **轨道和工程结构** 权限。
- **既有 Arrangement 轨道** 适合单个分部。选择 MIDI 轨道和起始偏移，点击 **创建 Arrangement Clip**，写入主轨的空白时段。
- **既有 Take Lane** 可把一个分部写入所选 MIDI 轨道下已有 Lane 的空白时段。选择 Lane 和起始偏移，点击 **创建 Take Lane Clip**。审核时核对轨道、Lane 的序号和名称。相邻 Clip 可在边界相接，其他 Lane 和主轨的同期内容各自独立。在 Live 中可试听备选片段，再将所需内容 comp 到主轨。每次打开表单需重新选择 Lane，轨道和 Lane 旁的刷新按钮可重新读取列表。
- **空 Session 槽位** 可把一个分部送到已有场景。指定轨道和场景后点击 **创建 Session Clip**。Clip 从局部第 0 拍开始，沿用轨道的设备和原生循环设置。槽位变化后请重新选择。

在 **既有 Arrangement 轨道** 或 **既有 Take Lane** 中勾选 **记住此分部的轨道**，会先保存所选轨道再发送。轨道旁的书签和清除按钮也可单独设置或清除默认轨道。同一草稿中，来源分部的各谱表和它在总谱中的多个编排分部共用此设置。轨道失联时，表单显示上次的名称供重新选择。修改偏好后，当前选轨、待审核的发布和已联动的 Clip 保持原样。

手动和低风险审批模式下，核对每个分部的目标轨道和音符数，再确认编曲的起止偏移或新场景的位置和长度。选择 **应用到 Live** 确认整批。全部接受模式自动执行。

工具栏显示关联位置和可用数量。将指针停在状态上可查看轨道、Clip 和拍位。发布中断时，先在 Live 核对已创建的内容，再选 **重新检查 Live**。重查只读取已有结果，已确认的分部才会关联到新 Clip。若新 Clip 与其他 Clip 重叠，可在 Live 中处理重叠后重查。若 Live 创建了对象但未返回其身份，结果会保留为待确认。

创建完成后可开启 **联动编辑**，音符修改与撤销会更新已创建的 Clip，反复段同步更新所有演奏遍次。
同一范围和分部再次发送完成后，联动转向该分部的新 Clip，已有 Live 轨道和 Clip 保留。同一活动 Set 中重开草稿可重新开启联动。会话在另一个活动 Set 继续时，原 Set 的 Clip 仍可作为离线记录查看。可向当前 Set 的空时段重新发布，或从 Live 捕获当前目标，再开启联动。
试听使用 Live 轨道中的设备。踏板等 CC 与完整速度、拍号时间图通过 MIDI 文件保留；当前 SDK 的 Clip 写入只覆盖音符。

从 Live 捕获的素材再次发布为 Clip 时，会保留音符的静音、触发概率和力度随机偏移，静音音符仍保留在 Clip 内。

### 联动编辑

从 Live 读取 Clip 后，编辑器先把修改保存在本机。开启 **Live → 联动编辑** 后，完成的音符输入、音高、时值、
移动、复制、删除及撤销/重做会同步到来源 Clip。一次跨轨编辑只写入音符有变化的 Clip，共用一个 Live 撤销步骤。歌词和奏法等记谱标注保存在本地文档中。
联动编辑保留 Clip 的播放和循环范围；范围外的音符可在 Live 中调整范围后播放。
已有离线修改时，先查看音符前后对比，再选择 **同步当前修改**；也可选择 **继续离线编辑**。
**重新读取 Clip** 在当前草稿内更新选定来源，保留音符身份、歌词和其他标注。刷新后可再次开启联动。多个目标可按轨道、Clip、分部与输出轨选择。

已发布的 Clip 可以回读起拍、时值、普通定音音高、起音力度（整数 1–127）、释键力度（整数 0–127）、静音、触发概率（0–1）和力度随机偏移（−127–127），以及能唯一确定的音符新增和删除。起音力度作用于整个延音组，释键力度作用于实际结束的音符。移调乐器按实音换算音高。新增音符可以进入同跨度和弦的唯一谱表与声部，也可以进入原谱已能确定的单谱表、单声部位置，包括只有计量休止的分部。删除整个持续音会沿用谱面的休止和弦成员处理规则，歌词、独立文字及牵涉其他音符的标记受保留保护。打击乐键位及录制的逐键压力可以随单独的力度修改保留。

起拍、时值、音高、两种力度、静音、触发概率和力度随机偏移分别合并。例如，在谱面改力度、在 Live 移动并拉长同一音符，重新读取会保留力度，并按小节和节奏拆写延音。工程中的音符按原生来源和对应放置位置写回。音符数量变化时，能影响对应关系的一组旧、新音符必须能以原样保留的行确认哪些音符增加或减少。无歧义的独立修改仍可合并。一次撤销可还原本次读取写入的全部谱面改动。两边改成相同值、都删除同一音符，或 Live 仅重新排序或选择音符时，已有撤销和重做记录保留。

同一字段改成不同值、删除与本地改动冲突、无法区分音符替换与移动、新增声部归属不明，或改动涉及重复、裁切、重新分轨、超出原谱精确表达能力或播放范围时，当前草稿与已确认来源会保留。选择 **读取为新乐谱** 可单独保存该 Clip。
静音音符仍保留在 Live Clip 中，可再次读取取消静音后的变化。播放设置保存在原生音符上，支持新建乐谱、导入的 MusicXML、MIDI 和捕获来源。MusicXML/MXL、分谱和摘录可保留这些设置；录制值超出独立文件的表示范围时，可导出完整乐谱保留原数据。MIDI 文件导出省略静音音符，以确定的起音力度输出其他音符。
乐谱加长后，音符超出已确认的 Clip 播放范围，或同拍同音需要更多输出轨时，联动会暂停；再次 **发送到 Live…** 可创建完整的新输出。单个输出超出音符容量时，先缩短或拆分分部。本地谱面继续保存，已有 Live 内容保留。
再次打开同一来源会复用已保存的修改稿；文件、产物和素材库的副本各自作为离线文档编辑。

工具栏分别显示本地保存和 Live 同步状态。等待 Live 时可继续编辑；关闭联动、切换草稿
或关闭窗口会撤销后续同步。Live 中的音符、时间或来源位置发生变化时，编辑器保留本地稿
并暂停联动。部分 Clip 写入成功时，工具栏显示同步结果；悬停可查看每条轨道的状态。**重新检查 Live** 会核对各来源 Clip，确认待处理操作的实际结果；结果与基线
或候选均不相符时，保留待确认状态供继续检查。重新打开来源 Clip 后可继续此检查。
删除关联分部并保存后，联动自动关闭，已开始的同步继续完成；撤销删除后可重新开启联动。
重开窗口后，可在已保存乐谱中选择原草稿，再读取其来源 Clip，继续检查待确认结果。
切换 Live Set 后，当前草稿仍可保存和导出。试听使用 Live 自身的播放功能。

### 总谱与分谱

在 **侧栏 → 工程** 中选择总谱或命名分谱。通过 **乐谱 → 布局与显示 → 新建分谱…** 命名并勾选可见分部。展开分部可选择其中的谱表，展开谱表可继续选择声部。整行选择包含该谱表的所有声部；明确勾选声部时，只显示这些声部。分谱沿用总谱中的音符；在任一视图编辑后，其他视图同步更新。选择工程来源会打开完整来源谱，选择某份分谱会返回工程视图。

在命名分谱点选一条文字标注，选择 **在此分谱隐藏**。同一来源文字在这份分谱中的所有出现都会一起隐藏。打开 **乐谱 → 选择标注…**，按文字、来源和小节找到隐藏项，选择 **恢复显示** 可显示来源最新的文字。裁切范围暂时排除该文字时也可恢复。每次隐藏或恢复都可单步撤销。总谱和其他分谱各自保留原有显示；完整 MusicXML 和 MXL 保留可恢复设置，单独导出的分谱采用当时的可见文字。

在 **乐谱** 菜单选择 **实音** 或 **书写音高**。总谱、各份分谱和各来源分别记住本窗口中的选择，两种视图都可输入和编辑。降 B 调单簧管的书写 D4 在实音谱中显示为 C4；短笛、低音提琴等纯八度乐器沿用惯常的记谱八度。切换保留音乐、选区及撤销记录，实际音符修改继续作用于同一来源和已联动的 Live Clip。首次打开文件采用文件声明的音高表示，命名分谱优先使用书写音高；受标准记谱范围限制时采用可显示的实音。

在 **乐谱 → 乐谱资料…** 编辑标题、副标题、作曲、作词和版权。标题可换行，作曲和作词每行填写一人。**应用** 保存一次可撤销的编辑，**取消** 放弃表单。工程总谱和命名分谱共用工程资料，切换到指定来源后可单独编辑该来源。页面视图及 PDF、SVG、MusicXML、MXL 导出使用保存的资料，原始文件保留导入的内容。

分谱里的谱表从上到下连续编号，编辑仍对应原谱的行与声部。例如，只选钢琴下谱表后，它在分谱中显示为第一行，输入的音符写回原谱下谱表。切换回总谱可查看完整音乐与审阅备注。要增删谱表或调整整个分部的结构，先打开总谱或原生来源。若复制、剪切或记谱编辑会连带修改或选取隐藏的延音段、和弦音或连音组成员，请回到总谱操作。删除最后一条被选中的谱表后，该分部退出这份分谱；没有剩余分部的分谱会移除，撤销可恢复。

浏览和保存分谱筛选保持原有 Live Clip。要把当前筛选结果送入 Live，可导出 MIDI 并拖入轨道。现有“发送到 Live”按完整分部绑定目标；在仅选部分谱表或声部的分部上，先切回总谱或来源再发布。同一分谱中完整保留的分部仍可照常发布。

### 页面与排版

分页预览和导出会在页末调整自动换行，尽量避免最后一行只剩一个短小节。手动换行和分页位置优先。

**乐谱 → 布局与显示 → 布局设置…** 可修改当前分谱的名称、所含分部、谱表和声部，或删除该分谱。总谱和每份分谱可独立设置纸张、方向、四边页边距、谱表高度与谱行间距，单位均为毫米。展开 **换行与分页** 可在指定分部的小节前添加换行或分页。**应用** 保存一次可撤销的修改，**取消** 放弃表单。**页面视图** 可在连续谱面与分页预览间切换。导入的非标准纸张显示原始尺寸，选择标准纸张后可调整整页参数。分页预览、PDF 和 SVG 会读取 MusicXML 的页首纸张设置和奇偶页边距。

例如，要把第 2 页改为横向，展开 **单页设置**，点 **添加单页设置**，填入页码 `2`，选择纸张和 **横向**，调整边距后点 **应用**。页码从 1 开始，封面与空白页都占页码。表单会标出对应的正文页。重新分页后，设置仍跟随页码。点击该行的删除按钮可恢复默认设置。

谱表高度和谱行间距由整份布局决定。要让一段音乐始终从新页开始，可在 **换行与分页** 中指定起始小节。

要为打印装订留出位置，打开 **乐谱 → 布局与显示 → 布局设置… → 页面设置**，勾选 **封面** 或设置 **谱前空白页**（0–8 页）。封面使用乐谱标题、副标题、署名和版权，空白页排在封面与乐谱之间。切换到 **页面视图** 可预览成品。PDF 和 SVG 包含这些页面，连续视图与小节选区只显示乐谱正文。

总谱和每份分谱单独保存封面与空白页。成批应用纸张和边距时，其他分谱的封面、空白页和单页设置保持原样。用 Live Smith 打开导出的独立 MusicXML 或 MXL 分谱时，编辑器会选中导出时的分谱布局。

要给密集的音符或歌词留出空间，打开 **乐谱 → 布局与显示 → 布局设置… → 小节间距**，点击 **添加小节间距**。选择分部和小节，填入 75% 到 300% 的整数比例。100% 使用正常间距，125% 会给这一小节更多空间。缩小时会为歌词、和弦标记等留出空间。各谱表保持对齐，实际宽度还受同一行的其他小节和纸张宽度影响。同一列或同一条多小节休止中有多个设置时取最大值。删除该行即可取消调整。

总谱和各分谱单独保存小节间距。小节间距、分页、换行和休止分界会跟随所属音乐的位置。插入或删除整谱、分部时间后，分界随原音乐移动；仅移动单个声部时保留分部的布局位置。改拍后落在小节内部、或暂时处于来源区间外的分界继续保存在布局中，恢复对应小节边界或扩大来源区间后会再次显示。可在原属性行中选择小节重新定位，或用 × 删除。完整 MusicXML/MXL 会保留这些暂时不可见的设置。

在 **布局设置** 中展开 **将页面设置应用到…**，勾选要更新的总谱和分谱。当前布局默认勾选，可取消勾选。点击 **应用** 后，每份选中的布局独立保存表单中的纸张、方向、页边距、谱表高度和谱行间距，整批修改可一次撤销或重做。其他布局的分部、谱表与声部选择、文字显隐、换行分页和多小节休止保留各自设置。复制继承值时也会保存完整的页面设置。导入的非标准纸张可在选定标准纸张后批量应用。

在 **布局设置 → 多小节休止** 中启用 **合并连续休止小节**，可把连续完整休止合成带小节数的休止条。总谱按全部可见谱表核对静默区段；提示音符和有位置含义的标记保留。**添加休止分界** 可指定在哪个小节前分开。点击休止条，或聚焦后按 Enter、Space，会先展开各小节；**乐谱 → 布局与显示 → 展开多小节休止** 可切换展开与折叠。临时展开只影响当前窗口，文件导出使用保存的布局。

### 导出乐谱

**文件 → 导出乐谱 → 导出小节选区…** 将当前谱面中一段连续小节导出为 MusicXML、MXL、PDF 或 SVG。选中音符或休止符会预填涉及的小节与分部，可在保存前调整。区间内包括已勾选分部的全部声部、空小节和标记。首尾小节按谱面顺序定位；出现重复小节号时，选项同时显示顺序。总谱使用片段实际出现的位置，来源视图使用该来源自己的小节。版本和收藏的只读预览也可以从导出菜单选择范围。跨过边缘的延音在端点重新起音或释放；连音组或其他标记需要区外端点时，提示会给出所需小节。四种文件共用独立的记谱正文。

选择分谱后，**文件 → 导出乐谱** 可分别导出当前分谱和总谱的 MIDI、MusicXML、MXL、PDF 或 SVG。分谱文件名包含谱名和分谱名，例如 `小夜曲 · 长笛.pdf`。分谱重名时，文件名沿用工程侧栏的序号。导出小节选区时，文件名末尾还会标明小节范围。分谱 MusicXML 和 MXL 包含所选分部、谱表、声部及其演奏和排版信息，可独立打开。总谱 MusicXML 和 MXL 保留布局、工程和 MIDI/Clip 演奏来源，重开可恢复原始演奏时间、力度及控制事件。其他乐谱软件可读取标准谱面正文。分谱 MIDI 保留所选音符的时值、力度及使用通道的控制数据，跨越隐藏片段的长音按可见段分开，速度、拍号和总时长沿用整个工程。选择 **总谱 · MIDI** 可导出所有分部。

这四种记谱文件使用点击导出时的目标布局和音高表示。**导出总谱**采用总谱自己的表示，即使当前正在查看分谱或来源。直接打开导出的 MusicXML 或 MXL 会采用文件中显示的模式，并核对内嵌来源与可见谱面。完整导出可恢复原生写法、MIDI 和 Clip 演奏。正文经其他软件改写后，重开时保留可见谱面。能唯一对应到工程来源且重投影吻合的改音可带回工程。**原始文件**提供导入附件的原始字节。
裁切长音时，如果片段起点的谱表角色与原起音不同，独立标准正文会按片段的角色解释。保留的踏板图形若失去了区间外的显式演奏指令，单独读取正文时也可能重新触发踏板。同一分部需要逐通道恢复不同踏板状态时，独立正文也可能无法精确还原，界面会标出对应位置。完整 MusicXML/MXL 保留来源关系；需要精确演奏交换时使用 MIDI。

### 版本与素材库

每次编辑自动保存到当前草稿。保存失败时保留当前内容，可选择 **重试保存**，或先导出
当前乐谱。**重新载入已保存乐谱**用于恢复磁盘中的版本，放弃未保存修改前会要求确认。

**文件 → 保存版本**将当前乐谱保存为所属对话的产物，再次修改并保存会生成下一版。
在独立乐谱编辑器中，选中音符后打开 **编辑 → 乐段 → 将选区存入素材库…** 并命名。乐段按选中的完整音符和休止符保存，跨小节延音属于同一个事件。在工程总谱选中出现项时，先打开对应来源，核对原生选区并命名。一次只保存一个来源；对裁切或重复的出现项，来源视图显示完整原音。

乐段会带上所选音符和休止符覆盖范围内的可见文字、排练号、数字速度和力度。渐强、渐弱线需在同一声部从起点到终点连续选齐。命名分谱中隐藏的文字留在原谱。插入乐段时，这些标记会随音符一起移动。普通复制和粘贴为提示音仅沿用音符本身的标记。

在另一对话打开目标乐谱，将光标放到所需位置，选择 **编辑 → 乐段 → 插入素材库乐段…**，搜索乐段名称。同名条目可通过原生乐谱标题辨认，未命名乐谱使用选中分部的名称。选择一条可查看工程、会话、保存时间及事件和声部数。展开**预览乐段**可查看实音钢琴卷帘，按来源分部筛选，并通过谱表、声部和相对拍位辨认乐段。最早保存的音符或休止符显示为第 1 拍，以四分音符为单位；延音显示完整时长。全休止、微分音及 MIDI 键位未指定的音符保留文字信息。短乐段若含可独立排印的记谱，展开后可在**乐段视图**选择**谱面**。谱面保留所选音符在原小节中的位置、休止、调号、移调和谱号，原生 TAB 与五线谱可同屏查看。**乐段分部**筛选同时适用于两种视图。超出排印预算的乐段，以及需要借助未收藏音符才能辨认连音比例的选区，使用钢琴卷帘。个别分部的弱起小节由其他分部确定下一小节的位置，选择**所有分部**可按共同时间查看谱面。确认后点击**插入乐段**。工程先选择目标来源。没有光标时在位置表单中填写分部、小节、拍位、声部和谱表。鼓音保留来源演奏时的 MIDI 通道和键位，同一鼓件在不同拍点换键时按各自起音保存。若同一个书写事件在不同反复遍次使用不同通道或键位，需先选择具有单一映射的乐段。多声部乐段逐行指定目的声部。遇到不兼容的乐器时，可按提示选择目标乐器。默认覆盖目标区间，录入的插入模式按已选范围推移时间。一次撤销恢复整个操作。聊天的素材库同样提供按需展开的乐段预览，并可检索和删除乐段，已写入目标乐谱的音符独立保存。导入原件留在原乐谱中。

原样保存会使用已经保存的版本。**收藏到素材库**收藏当前版本，可在其他对话中继续使用。
从产物卡片打开编辑器时，会打开所选版本的工作副本；已有修改的草稿可从 **已保存乐谱**
列表继续打开。素材库的 **在此对话中编辑**会先建立本对话的副本，再打开编辑器。

对话中的 **产物**与**素材库**均可查看完整谱面并导出。导入过文件的乐谱还可在导出菜单
选择 **原始文件**，取得导入时的内容。删除源对话后，素材库中的收藏及原件仍可使用；
移除收藏会保留其他对话里的副本。

可以在对话中要求 AI 生成五线谱或六线谱。选择乐谱产物的 **继续创作**后，AI 可以读取
该版本的声部、音符和标注，再保存修改后的版本。人工草稿和已有版本保持独立。

生成工具也可嵌入同一编辑器。打开工具当前 MIDI 输入或运行结果会创建独立乐谱副本，
后续运行保留已修改的乐谱。工具可提供已保存乐谱入口，关闭窗口后仍可继续编辑。
组件内的 **文件 → 保存版本**将乐谱保存为对话产物，导出菜单提供完整文件。

### 反复记号与演奏数据

导出菜单提供 MIDI、MusicXML、MXL、SVG 和 PDF。乐谱格式保留完整文档的标题、作者与受支持的
谱面标注。MIDI、Clip 与 MusicXML 来源共用谱面的标准反复、不同结尾、D.C.、D.S.、
Segno、Coda、Fine、速度及显式踏板和乐器设置。MIDI 和 Clip 保留原演奏端点、力度与释放力度；显式 sound/note dynamics
按 forte 90 的百分比指定输出力度，纯 XML 音符的缺省力度为 80。来源记录与原件保持完整。
符号力度与其他记谱标注保存在 MusicXML 中。未注明借时的倚音组默认占用后一个音符
时值的八分之一，最多半个四分音符。反复展开保留可达的末尾休止；原 MIDI 的直线演奏
保持原文件终点。
MIDI 文件使用一条全谱拍号轨道，同时出现不同原生拍号时会给出导出冲突；联动编辑的
音符投影按各部共享时刻生成，保留各自记谱拍号。
导航读取 MusicXML 的标准 sound 属性，支持命名目标、小节内偏移与明确的 time-only 遍次。
反复的默认总遍数为两遍；D.C./D.S. 返回后，默认按局部反复的最终遍结尾走过一次，
显式 after-jump="yes" 会重新执行局部反复。Fine 在所属返回发生后生效，独立 Fine
在到达时结束；ToCoda 默认在所属返回区域的第二遍生效，明确的 time-only 可指定遍次。
嵌套反复各自计数。仅含文字或展示符号的导航保留为记谱。数值 Fine 调整所属分部最后一个
明确音符或休止的时长；存在多个不同起点时，导出给出分部、小节与拍位提示。
Fine 截止演奏并移除
未到达的源尾事件；自然完成保留可达的原尾事件。
作者控制与来源在同一端口、通道和时点设置互斥状态，
或速度、拍号在有效区间内冲突时，导出会提示冲突。
旋律音符的重叠同音会分配到同端口的空闲 MIDI 通道，保留各自时长与有效音色、踏板和控制状态。
原 MIDI 音符保持既有通道；打击乐重叠或真实通道容量不足会给出导出诊断。
修改录音的乐器归属时，编辑器会检查总谱和相关分谱。若新路由会使某个音符失去独立的起音或释音，
或让同一通道同时收到冲突的音色，编辑器会保留修改前的版本。可改选其他乐器、通道或落点。
从乐谱创建的 Live Clip 使用完整演奏展开，音符修改同步到所有遍次。
从 Live 捕获的 Clip 按完整来源身份写回已绑定音符一次。新增 XML 音符若生成多个演奏实例，或完整延音来源无法唯一确定，
可通过 **发送到 Live…** 创建展开演奏的新轨道，或使用 MIDI 导出。

## Audio services

Configure named audio accounts under **Settings → Extensions → Audio services**.
Enable a connection to make its supported tools available in chat. To run a tool
directly, open **Session → Tools**, expand the tool and choose **Open controls**.
Its form exposes the connection's supported inputs and uses its saved account
and model settings. **Run tool** calls the audio service directly; **Stop**
cancels the current operation.

| Service | Setup and supported workflows |
| --- | --- |
| ElevenLabs | [Music and sound effects](MODEL_PROVIDERS.md#music-and-sound-effects) |
| Google Lyria | [Gemini API music generation](MODEL_PROVIDERS.md#google-lyria-through-the-gemini-api) |
| Mureka | [Official API](MODEL_PROVIDERS.md#mureka-official-api) |
| Suno Platform | [Official API](MODEL_PROVIDERS.md#suno-platform-official-api) |
| SunoAPI | [Configured API service](MODEL_PROVIDERS.md#suno-through-a-third-party-api) |
| Suno.com | [Experimental website account connection](MODEL_PROVIDERS.md#sunocom-website-sign-in) |
| LALAL.AI | [Stem separation](MODEL_PROVIDERS.md#stem-separation) |

Audio services start disabled and use their own account allowances. Generation
sends the requested description to the selected service; separation uploads the
chosen audio. Saved results belong to the active Session and can be previewed,
reused or imported into Live. For an online result that offers **Save to Session**,
use it to save a local copy for reuse. In the Suno.com connection settings, expand
**Suno feature details** for supported capabilities and **How to get your Suno Cookie**
for sign-in instructions. The connection reference covers downloads, interrupted
jobs and provider-specific limits. See [saved results and recovery](MODEL_PROVIDERS.md#saved-results-and-recovery).

## Editing and approvals

Each Session has separate **Approval** and **Edit Scope** controls in the
composer, initially labelled **Manual** and **All scopes**. Changes save
immediately. Hover over the Approval selector or focus it with the keyboard to
read the mode explanations. The **?** hints inside Scope explain the less
obvious category boundaries.

| Edit Scope | Allowed changes |
| --- | --- |
| MIDI | MIDI Clips, notes, and Clip properties. |
| Audio | Audio Clips, Warp, and Clip properties. |
| Devices | Instruments, effects, Racks, Drum Pads, and Simpler samples. |
| Mixer | Mixer parameters, mute, solo, and arm. |
| Structure | Tracks, Scenes, Cue Points, Take Lanes, and tempo. |

Scopes can be combined. The **All** checkbox selects or clears every category;
clearing all or choosing **Read only** inside Scope makes the Session read-only
while keeping inspection available. To allow edits again, select the categories
you want to permit.
Sessions with no saved scope selection use All. Scope controls writes;
inspection can read other Live objects. Instruments and effects both use Devices.

Live Smith can write MIDI or audio Clips into an existing Take Lane after it
has inspected that lane. Take Lane Clip content uses the MIDI or Audio scope;
creating or renaming the lane itself uses Structure. A newly created lane must
be inspected before a later request writes into it, and Live Smith refuses to
create over an occupied range whose overlap behavior cannot be verified.

Rack Chain creation uses the Devices and Mixer scopes because each new Chain
owns both a device container and a Chain mixer. Existing Chain mixer parameter
edits use Mixer. Drum Rack pad creation remains the dedicated Drum Pad workflow,
which verifies the receiving note and reports partial completion. The current
SDK does not expose Chain names, deletion, duplication, or reordering.

Plans outside the selected scope are rejected before any action runs. Container
operations also need permissions for their contents: deleting or duplicating a
track requires structure and mixer permissions, plus the scopes of its Clips and
devices. Approval cannot grant a missing scope.

Within the selected scope, the approval mode controls confirmation:

- **Manual** asks before every proposed edit plan.
- **Low Risk** applies lower-risk plans automatically and asks before protected
  actions such as deletes, Clip writes, and sample replacements.
- **Accept Everything** automatically approves all authorized, validated plans,
  including deletes and replacement writes within the selected scope.

All modes inspect the relevant Live objects, validate actions and recheck the
Set before editing. One approved plan may create several Live Undo steps.
In a Sound comparison card, clicking a candidate or Original supplies the
confirmation for that selection directly.

With **Manual** approval, the review shows an ordered action list above
**Apply** and **Cancel**. Expand any action to see its complete parameters and
target reference.
Device-parameter summaries show the operation, target and parameter count;
individual names and values stay in the expanded region. Automatically approved
operations use the same list in their history. Long details scroll inside the
card. Reopening a saved plan shows its saved parameters; older records may
contain only a summary.

Live edits appear in expandable tool cards, grouped when they occur
consecutively. Session history keeps each proposal and its execution result.
Status shows whether an operation was applied, cancelled, failed or partially
applied. An approved proposal shows its execution outcome separately.

For a single supported MIDI Clip creation, note edit, device parameter set, or device/mixer parameter edit,
expand the card to view the observed **Before** and **Proposed after**.
MIDI previews use Clip-relative beats and the same pitch/time scales on both
sides. They retain the complete validated note set and draw notes in the visible
time range. Parameter previews show raw numeric values and observed ranges.
The full action list remains
visible. MIDI creation previews cover empty Arrangement or Session destinations
and exact reusable MIDI Clips. Plans involving several actions, other new
objects, overlapping Arrangement Clips, or unavailable before/after data use the
action list. Previews show proposed data changes; listen in Live after applying
them to hear the result. The selected approval mode applies to every plan.

Scope changes are saved per Session and synchronized across open dialogs. You
can change them during a request; queued plans and subsequent actions recheck
the saved permissions. An action already in progress may finish, and completed
changes are not rolled back when permissions are narrowed.

The assistant uses a fixed set of validated Live actions. Current device
inspection and editing cover the parameters Live exposes. Automation, installed
preset browsing and loading a VST by plug-in identifier are outside the action
set. Return and Main tracks have a smaller action set: Clip and Take Lane edits,
arm, mute/solo, rename, duplicate and delete-track actions are limited to
ordinary tracks.

## Skills

**Skills** provide musical workflow guidance. Three built-ins cover section
energy, musical variation, and instrument roles. They start disabled; **View**
opens the full instructions without enabling them. Import and manage standalone
[SKILL.md](ARCHITECTURE.md#definitions-and-presentation) files in
**Settings → Extensions → Skills**. The library groups built-in, user, and
Plugin-provided Skills by source, including disabled Plugin packages. Enable up to four Skills in
**Session → Skills**, or use `$skill-id` for one request.
Skills do not grant additional permissions or tools.

**Settings → Agent → Custom Instructions** stores standing creative, workflow
and tool preferences across Sessions. Use the current request for task-specific
directions.

## Plugins and MCP connections

### 对外 MCP 服务

在 **设置 → 扩展 → MCP → 允许外部客户端访问** 中展开并启用本机服务，
选择端口并保存。默认地址为 `http://127.0.0.1:17853/mcp`。
运行状态会显示监听是否成功；端口占用时可修改端口后重新保存。

选择 **Add external client**，填写名称并选择一个已有 Session，或新建外部工具
Session。新 Session 使用全部编辑范围和 Manual 审批。选择 **Create access
credential** 后复制配置到支持 Streamable HTTP 和 Bearer Header 的 MCP 客户端。
访问凭据仅在创建或轮换后显示一次。**Rotate credential** 立即替换旧凭据；
**Revoke access** 撤销访问并停止该客户端尚未结束的操作。

每个客户端授权绑定一个 Session。聊天界面切换 Session 时，该绑定保持稳定。
外部客户端可以先调用 `livesmith_get_context`，读取 Session、编辑范围、审批策略
和附件入口。工具目录包含当前启用的 Live、Artifact、音频服务、Plugin 和外部
MCP 工具，调用这些工具可独立于内部模型 Profile 进行。音频服务和 Plugin 继续
使用其原有连接授权与额度。

Plugin 启停、连接或授权变化时，服务会发送工具目录变更通知。客户端可据此重新
读取目录；使用固定工具快照的客户端需要重新连接后发现新工具。普通执行进度和
历史更新沿用当前目录。工具调用始终按最新的启用状态与授权校验。

Live 修改通过 `apply_live_actions` 提交完整方案。Manual、Low Risk 和 Accept
Everything 使用现有规则；所有模式均执行 Scope 校验、预检查和执行前状态复查。
需要确认时，系统浏览器打开对应 Session，用户通过现有 Apply 预览决定。
关闭浏览器后，审批仍保留在 Session 中，可再次打开处理。

需要审批或较长时间的调用会返回操作 ID。使用 `livesmith_get_operation` 查询结果，
省略 ID 可查看最近 20 项；使用 `livesmith_cancel_operation` 停止后续工作。
客户端断连后，已接受的操作继续保留。重新连接时先查询记录，再决定后续调用。
宿主重启后的未完成记录显示为 Interrupted；音频任务可使用原有恢复工具继续查询。
Live 的已完成步骤和部分失败记录保留在历史中。结果尚未确认的 Live 修改需要先
通过 `inspect_live_set` 重新观察，再通过 `resolve_live_recovery` 和界面确认恢复决定，
之后可继续提交修改。

资源通过 `livesmith://sessions/<sessionId>/artifacts/<kind>/<id>` 访问。
较大的资源返回同一服务上的下载地址，下载请求使用相同 Bearer 凭据。
新文件通过 `livesmith_get_context` 返回的上传入口提交；音频附件可使用
`{"kind":"session_audio_attachment","attachmentId":"..."}` 作为工具来源。
上传和读取沿用 Session 文件格式、大小和完整性校验。
外部上传记录在对应操作中；聊天消息使用用户明确选择的附件。

外部客户端凭据绑定 Session 的工具与资源访问，服务仅监听本机回环地址。
工程身份沿用 Extension 与 SDK 的生命周期；切换工程前停止外部操作，切换后
重新启动 Extension 并建立当前工程的客户端授权。具体流程见
[界面与浏览器设置](#interface-preferences)。Profile 登录、连接设置和审批策略
通过 Live Smith 界面管理。

### Installing Plugins

**Plugins** are installed packages that can contribute namespaced Skills and MCP
tools. Manage packages in **Settings → Extensions → Plugins**; each package links
to its capabilities in **MCP** and **Skills**. A Plugin starts disabled.
Local MCP servers require explicit approval and run with your operating-system
user's permissions.
Remote MCP servers also require approval. A Plugin tool cannot edit Live directly:
declared MIDI/audio inputs are staged as temporary read-only files, and declared
MIDI or WAV/MP3 outputs are validated and saved to the Session. Import remains a
separate scoped and approved Live action. To delete a Plugin, disable it and
remove its connections. Saved Session artifacts remain available after deletion.

Plugins can declare persistent **Plugin parameters** on their package card.
Choose **Save** to use the values in subsequent requests. Sensitive fields
remain write-only.
Parameters survive restarts and package updates, and selected Skills and MCP
configuration can reference them through `${user_config.KEY}`. Discovered MCP
Apps can also be opened from the Plugin card. See the [configuration and UI
author guide](DEVELOPMENT.md#persistent-plugin-configuration) for supported
formats, scope, and a runnable offline example.

### Configuring connections

**Connections** save named accounts or servers. **Settings → Extensions → Audio
services** manages audio accounts; **MCP** manages directly configured servers and
servers provided by Plugins, including their permissions. One source can have
multiple named connections. Skill-only Plugins work through their instructions.
Package MCP servers without
credential fields can run anonymously under their server approval. Adding a named
Connection for that package version and server selects its account configuration.
Select **Edit** to configure a connection. Its bottom action bar places **Remove**
on the left and **Discard** / **Save** on the right. Removal requires confirmation;
unchanged saved connections disable Discard and Save, and new connections have no
Remove action. Switching between Audio services and MCP preserves nonsecret drafts
and clears newly entered credentials.
In **Extensions → MCP**, **Add connection** opens the direct server configuration.
For a Plugin server, use **Add connection** beside that server. Direct connections
support Streamable HTTP with a URL, or a local process with a command and
individual arguments. Local commands run directly without a shell. Supported
remote endpoints use HTTPS or loopback HTTP through Streamable HTTP.

### MCP sign-in and credentials

Remote MCP connections offer **Manual headers** or **OAuth** authentication.
Plugins can supply OAuth defaults and a server URL. New connections inherit
these defaults, and saved authentication choices take precedence.
New Plugin connections receive a unique default name. For an enabled, approved
OAuth server, **Connect and sign in** saves the connection and opens the system
browser. A cancelled or failed login keeps the connection for **Sign in** to
retry. Packaged client defaults remain editable under **Advanced sign-in
settings**. Other OAuth connections use **Save**, then **Sign in**. Sign-in uses
browser PKCE and the server's discovery metadata. Servers
with dynamic client registration choose a local callback port automatically;
a later sign-in reuses that registration and port. If a server requires an
existing public client, enter its client ID and registered callback port. Its
redirect URI must be `http://127.0.0.1:PORT/mcp/oauth/callback`. This setup supports
public clients through dynamic registration or a supplied client ID.
An occupied callback port reports an error; close its other listener or sign out
to discard a dynamic registration before trying again.

Saved OAuth accounts can refresh during MCP use; ordinary discovery never opens
a browser. **Sign out** cancels pending sign-in, removes local credentials, and
closes active clients. A manual Authorization header cannot be combined with
OAuth. Other configured resource headers remain available for workspace routing.
Changing the server, package, routing parameters, authentication configuration,
or enabled state requires a new sign-in. Unrelated creative Plugin parameters
preserve the account. OAuth tokens and registration secrets stay in private local
storage, scoped to the exact Connection, and never enter model or dialog state.

Credentials are saved privately and passed to the server through its configured
environment variables, HTTP headers or OAuth connection. Plugin connections
bind to the exact installed package and
server; direct connections bind to their exact launch configuration or URL.
Changing that target requires entering credentials again. Direct local MCP
connections have separate audio/MIDI-input and audio/MIDI-output grants. Disabling or
removing a connection closes its active MCP clients and preserves saved Session
artifacts.

## Attachments

### Adding and reusing files

Drop **attachments** anywhere in the chat surface or paste them into the
composer, including while a response is running. **Follow-ups → Steer** submits
the message and its files to the current task at its next safe boundary;
**Queue** keeps them together for a new request after the current response.
Later files stay with the next composer draft. Images appear as thumbnails that
open a larger preview when clicked; audio includes playback and seek controls.
Select an audio file's name to open its full preview, or another file's name to
open it with the system's default application. Media previews also provide
**Open in default app**.
External applications receive a temporary copy, so their edits do not replace
the saved chat attachment. Text and code copies open as `.txt` files.
The original remains saved in the Session. The **+** button on a history attachment
adds it to the next request. The new reference shares the original file content.
Removing the draft reference preserves the source.
**Session → Context → Session attachments** collects files from the conversation
and the pending draft. Open a file to preview it, or use **Attach** to add a
saved copy to the next message. Repeated copies are grouped; distinct audio
excerpts remain separate. Files waiting to be sent show **Pending send**.
The artifact library holds generated MIDI, audio, and device parameter versions;
uploaded reference images and documents remain in Session attachments.
Attachment changes affect the next draft; files already submitted through Send,
Steer or Queue stay with their request.

### Audio excerpts

Open an audio attachment by its file name for its waveform, start and end times,
and loop playback. The WAV waveform samples peaks for navigation and may miss
brief transients.
Choose **Use whole file** or **Use selected excerpt**; the **Next request** list
shows the exact files and excerpt ranges being sent. WAV selection copies whole
samples without changing encoding, sample rate or channels. MP3 selection requires
**Export selection as WAV and attach**, which explicitly produces 16-bit PCM WAV
at the original sample rate and channel count. MP3 waveform and excerpt controls
depend on the browser decoder. The original MP3 and its decoded samples must
each fit within 128 MiB, and decoding has a 30-second deadline. Larger MP3s can
still be played locally or reused as whole files. To create an excerpt from a
larger MP3, export the desired range as WAV in an audio editor.
Saved excerpts can be up to 128 MiB and 15 minutes.

**Use original file** restores the original to the next request. Removing an
unsent excerpt restores the previous draft file. Excerpts and reused files
share the same attachment limits as newly added files.

### Supported formats and limits

Supported categories include:

| Category | Formats and handling |
| --- | --- |
| Text and code | UTF-8 and UTF-16 text with any filename extension, including Markdown, CSV/TSV, JSON, YAML, XML, HTML, configuration files, logs, subtitles, and source code. Files are read as text. |
| Documents and tables | PDF; DOCX, XLSX, PPTX; RTF; ODT, ODS, and ODP. Non-PDF documents are extracted as text. |
| MIDI | Standard MIDI Files (`.mid` and `.midi`), with format 0, 1, or 2 and PPQN timing. Context retains tracks, channels, note timing and velocity, tempo, meter, program changes, and control events. |
| Images | PNG, JPEG, and WebP are retained directly. Additional browser-decodable images, including GIF, BMP, SVG, AVIF, TIFF, and HEIC/HEIF, are converted to a static PNG. |
| Audio | WAV and MP3 retain their original bytes, sample rate, bit depth, and channels. Other audio formats require an explicit WAV/MP3 export before attaching; Live Smith does not automatically transcode audio. |

Image conversion depends on the codecs available in your window or browser.
A conversion failure names the file and leaves other files in the batch
available to add. Converted images use the new PNG filename and bytes; the source
file is not changed. Animated images contribute one static frame. MIDI uses at
most 8 MiB; its context is symbolic music data and does not require an audio
model. SMPTE-timed MIDI, RMID, and MIDI 2 UMP are not supported.
Image, PDF and audio analysis depends on the selected model and connection.
**Load Models** reads the provider's capability information. An input is marked
Supported when both the provider and connection support Live Smith's file
formats; incomplete evidence stays Unverified. See
[model capabilities](MODEL_PROVIDERS.md#capability-resolution) for details.
Video capability may appear in provider metadata; the attachment formats above
cover the inputs Live Smith accepts.

Each Session can hold up to four pending files within these category limits.

| Category | Limits |
| --- | --- |
| Images | 5 MiB per image and 16 MiB total. Source images being converted can be up to 20 MiB. |
| Documents, text and MIDI | 20 MiB per file and in total. Each MIDI file can be up to 8 MiB. |
| Audio | Up to two local WAV or MP3 originals, 2 GiB per file with persistent storage. |

The local audio limit covers saving, playback, and reuse. Model requests admit
audio up to 15 minutes per file within a separate 128 MiB binary-file budget
across the current message and included history. Audio services use their own
[processing limits](MODEL_PROVIDERS.md#stem-separation). Provider limits can be
lower. If a request is too large, choose a shorter excerpt or fewer files. The saved
original retains its quality and length. Extracted text has a separate context
limit and shows a truncation notice when reached.

Office and OpenDocument extraction uses bundled libraries and runs locally,
with a 30-second parsing deadline and a memory limit. Spreadsheets retain sheet
names, coordinates, stored values and formulas; missing cached formula results
are marked unavailable.
Explicitly hidden Word runs, PPTX slides/shapes, ODP pages, and XLSX sheets/rows/columns
are omitted, along with explicitly hidden ODS sheets and collapsed or filtered rows and columns.
ODS sheet and ODP page visibility includes referenced and inherited styles.
The extracted text covers document content and spreadsheet data; visual layout,
embedded images and chart geometry require a suitable image or PDF attachment.
Convert legacy DOC/XLS/PPT and XLSB files to a supported format before attaching
them. Older Session references to these formats remain in history and are
marked unsupported for model input. Export WebM/MP4 audio as WAV or MP3 first.

### Using audio with Live

To attach an Audio Clip, Sample or Simpler's original file, export or locate
that file and drop it into chat. The SDK provides these objects' metadata,
while original source bytes must be supplied separately.

A compatible audio attachment can also supply an Arrangement, Session or Take
Lane Audio Clip, a Simpler sample or a Drum Rack pad. Include the file with
the request that will use it. When an approved plan first uses the file, Live
Smith copies it into the Live Project and uses that managed copy.

If the model supports audio input, you can ask it to listen to an isolated
Arrangement Audio Clip range. The `read_arrangement_audio` tool sends a temporary
render from before the track's effects. This covers Arrangement Audio Clips;
Session View Clips and instrument/effect-chain output require an exported audio
attachment. The temporary render is used for analysis. Attach a saved file when
you want to import audio into another destination.

You can also ask the model to listen to an exact saved Session audio result.
The file must be downloaded locally and supported by the selected model;
remote-only Suno players remain available for playback in Live Smith.

Deleting a Session removes its private chat attachments, but it does not remove
audio already imported into the Live Project. If import succeeds and post-import
validation or a later Live action stops the plan, an unused project copy may
remain because the beta SDK does not expose deletion or rollback for imported
files.

## Interface preferences

**Settings → App → Chat shortcuts** controls the entries above the message input.
Context, Brief and Artifacts appear together by default; Skills and Tools can be enabled
individually. Brief opens the creative brief section in Context; Artifacts opens
its compact Session summary. Its visibility setting controls both the shortcut
and Session tab. Context, Skills and Tools keep their Inspector navigation when
shortcuts are hidden. Saved content, enabled Skills and tool permissions remain
available. Saved artifact links in chat open their exact versions. The preference
is shared across windows.

Choose **Settings → App → Interface language** to use **English**, **简体中文**, or follow the
system language. The preference is shared across Live Smith windows. Switching
languages keeps drafts and ongoing work; user messages, model replies, object
names, and raw provider/SDK output stay in their original language.
The macOS separate window keeps the **Live Smith** title and uses the selected
interface language for its app menu commands.

Choose **Settings → App → Conversation & Display → Open Live Smith in** to
switch between **Live dialog** (default), **System browser** and **Separate
window (macOS)**. The choice takes effect the next time you open Live Smith.
The separate window on macOS 14 or later lets you work in Live while chatting.
If the window cannot start, Live Smith opens the Live dialog so you can change
the preference. Closing the separate window while it loads cancels the launch.

The browser lets you keep working in Live. Closing its tab preserves admitted
tasks and pending approvals while the Extension is running.
Use **Ask Live Smith** on the same object or selection to reopen its Session, or
use **Stop** to cancel its current task. Asking about a different selection replaces
an idle browser runtime; finish or Stop its work first when it is busy.

Each page can display a different Session. Pages showing the same Session share
messages, approvals, Edit Scope and task status. Reloading or duplicating a page
opens a new view of the Session in the URL when available. A brief disconnect
keeps the current view. Unsent drafts and queued messages belong to that page
and are discarded when you close it. Once all work finishes, Live Smith holds
the closed view's temporary resources for five minutes. A fresh launch opens
the Session for the selected context.

**Before switching Live Sets**, stop active tasks and resolve pending approvals.
Restart the extension after opening the next Set, then reconnect Sessions and
external clients. Live can reuse a project handle across different `.als` files,
so the extension may miss a Set change.

After a connection interruption, Live Smith refreshes the current state before
accepting new work. Temporary failures retry automatically; if recovery still
fails, use **Retry connection** beside the status message. Recovery preserves
unsent drafts and does not resend prompts or commands.

Queue and Steer are configured under
**Settings → App → Conversation & Display**.
The same section can show or hide the compact context-window indicator in the
composer.
The Live dialog and separate macOS window ask for confirmation when closing
with pending work or unsaved drafts. Use the browser's own controls to close a tab.

### Storage management

Open **Settings → App → Storage** to see total usage. **Usage details** breaks
it down by database, media, exports and Plugin files. Choose **Open storage
folder** to inspect the files. Usage updates when you open Storage or select
Refresh. The current figures and list stay visible during the refresh.

| Action | What changes |
| --- | --- |
| **Conversations → Manage** | Delete selected conversations, including their attachments, artifacts, tool versions, presets and run history. Material Library favorites keep their own copies or references. |
| **Old backups → Clean up** | Permanently remove verified, unchanged migration originals and old SQLite backups. Confirm the file count and size first. Current data, newer or modified legacy files, exports and Plugin data stay in place. |
| **Reclaimable space → Free up** | Return unused database space to disk while keeping the remaining records. |

Conversations are sorted by size. Search or change the order to find a group.
Click a row to toggle it. **Shift-click** or **Shift+Space** applies the first
row's selection state to a range in the current list. **Cmd-click** or
**Ctrl-click** toggles one row while preserving the rest. Use Back to return
to the same position in Settings.

Each conversation includes the size of its shared files. The estimate before
deletion counts only files whose last reference will be removed. Database
indexes and free pages also contribute to total usage. Use **Free up** after
deleting records to reclaim that space.

Keep exported files that Live Sets still reference. If files change during
cleanup or a read fails, refresh usage before retrying. See
[backup and restore](DEVELOPMENT.md#备份与恢复) to move the full data directory.

## Model and network settings

Profiles are configured under **Settings → Agent**. The
[connection reference](MODEL_PROVIDERS.md) covers Direct API and subscription
setup, model settings and input support. Global proxy modes are configured under
**Settings → App → Network Proxy**; see [network routing](MODEL_PROVIDERS.md#network-routing)
for supported configurations.

The composer selects the current Session's model and supported reasoning level.
Context-window overrides and automatic compaction settings belong to each saved
model configuration; see [named Profiles](MODEL_PROVIDERS.md#named-profiles).

## Privacy and local data

See [Privacy](../README.md#privacy) for what stays local and what is sent to
providers or tools. The [development data guide](DEVELOPMENT.md#development-data)
describes the private local storage used by source installations.
