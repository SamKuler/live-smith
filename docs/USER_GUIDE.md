# Live Smith User Guide

[Home](../README.md) · **User guide** · [Model connections](MODEL_PROVIDERS.md) · [Development](DEVELOPMENT.md) · [Architecture](ARCHITECTURE.md)

Start with [release installation](../README.md#getting-started) or the
[source build](DEVELOPMENT.md#prerequisites). The [release notes](https://github.com/SamKuler/live-smith/releases)
list the features included in each download.

| Task | Where to start |
| --- | --- |
| Ask about a track, Clip or selection | [Workspace](#workspace) · [Sessions](#sessions-and-creative-brief) · [Chat commands](#chat-commands) |
| Open a MIDI Clip as a score | [Quick start](../README.md#score-editor) · [Score editor](#score-editor) · [Note input](#note-input) · [Send parts to Live](#sending-music-to-live) |
| Prepare a part for printing | [Part layouts](#full-scores-and-parts) · [Page setup](#pages-and-layouts) · [Export](#exporting-scores) |
| Compare work or bring it into another Set | [Artifacts](#artifacts-and-versions) · [Material Library](#material-library) · [Score versions](#comparing-score-versions) |
| Make or import MIDI | [Interactive MIDI tools](#interactive-midi-tools) · [MIDI import](#importing-saved-midi) · [Drag files on macOS](#dragging-files-on-macos) |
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

In narrow windows, **Show Sessions** opens the list over the conversation.
Press Escape with an empty search field or click outside the list to close it.
Widening the window restores your previous sidebar layout.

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

A Session is saved when you write a draft, send a message, change its settings
or add an attachment. Opening a new, untouched conversation keeps it temporary. With
search cleared, Current and History keep empty Sessions you opened in the
current window visible until you close it. Other empty entries in those groups
are hidden, with saved data preserved. Archived entries and Sessions with
conversations or unsent drafts stay visible.

Live Smith saves unsent messages and creative brief edits locally when persistent
storage is available. Reopen the same Session to continue typing. Only **Send**
submits a message, and only **Save brief** changes the instructions used for
future requests. Archiving waits for the latest draft to save. If the save
fails, the Session stays open for editing. Clearing the text clears its draft.
Deleting the Session also removes its drafts.

If two windows edit the same draft, the first save wins. Copy your changes
before reloading if you see a save error. The Live dialog and separate macOS
window ask before discarding changes that could not be saved.

Previous Sessions can be restored explicitly; matching names alone do not make
an old conversation the same Live object.

### Creative brief

**Creative brief** keeps the current Session's style, references, section structure,
track roles, and material to preserve in one editable document. Open
**Session → Context**, or use the **Brief** shortcut above the message input,
edit the brief and choose **Save brief**. It can hold up to 8,000 characters and
stays available after model changes and context compaction.

An empty editor starts collapsed in Context. The shortcut opens it and focuses
the input.

The model can suggest a brief. **Edit suggestion** puts it into a local draft;
confirm replacing any unsaved edits when opening a suggestion.
**Save brief** accepts it. Unsaved drafts remain separate for each Session in
that window. If another window changes the saved brief, review the current
text before keeping or replacing your draft. Use the brief for creative intent;
the assistant reads current tempo and other Live state directly from Live.

### Reusing messages

Hover over a message or focus its controls with the keyboard. **Copy** copies
the original text. To revise a request, choose **Edit message** on your message,
edit the text, then choose **Resend**. Press Escape in the composer or select
**Cancel edit** to return to your previous draft.

Resending replaces that message and removes later turns from the conversation,
search and model context. Use **Copy** and send a new message to keep the
conversation intact. Existing Live changes stay applied. Saved artifacts and
Session attachments remain available. Reattach any files you want to send
with the revision.

If another window adds a message first, review the updated conversation and
select the message again. **Edit and resend** on a paused request edits the
unsent request in the queue.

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
select the refresh icon to reload or retry. Hover over it to see the last update time.
Loading waits
for current work to finish, while the composer stays editable. It reads tool
descriptions from enabled, approved MCP sources; running a tool is a separate
action. Available tools can change with the next request's inputs and connection
settings.

Built-in Live tool descriptions follow the interface language. Descriptions from
external MCP sources appear as supplied.

In chat, you can ask to compare mixer settings across tracks or check specific
controls on several devices at once. For example, try “Compare the filter cutoff
on the lead and bass synths.” You can also narrow a MIDI check to a passage or
pitch range in a Live Clip or a saved file. Specify where to start counting,
such as “Check the kick hits in the first eight beats of this Clip.”

Expand an MCP tool to edit its supported parameters and select **Run tool**.
Parameter forms remain editable during generation; **Run tool**
becomes available when the current operation finishes.
Check an optional parameter to edit and send it. Uncheck it to keep the draft
and omit the value. For a checkbox with its own switch, leaving the switch off
sends `false` while the parameter is checked. The tool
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
to open its details or choose **View all** to browse everything.
Closing either side panel with its header button or Escape returns focus to that panel's control.
Going back to chat restores the previous Session list layout.
**Browse artifacts** opens the work list at narrow widths. Parameter tables and
expanded source details follow the detail page's vertical scroll.
Switching works stops the previous audio preview. Select a version to inspect,
export or continue working on. Each version shows its source, which can be an older
version in the same group. Choose **Set as default** to open this version next time.
Choose **Follow latest** to open the newest version automatically. Export, attachment and revision actions always use the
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

Select the **Save to Library** bookmark on a MIDI, score, audio or tool version to keep that exact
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

For MIDI and audio, use the paperclip to **Attach to message** or the download
arrow to **Export**. Both use the selected version's saved file. Attaching the same
file again reuses its pending attachment. Distinct versions and outputs stay separate.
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
Saving the message clears the selection. Adding a message to the current task
or running a tool manually keeps the selection for your next request.
Results retain their link to the source.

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
Click a note or focus it with the keyboard to keep it in view as you zoom.
At one beat or closer the ruler shows subdivisions. Note details retain the
original position and duration. Press Tab to enter the notes, then use the
arrow keys to move between them in time order. Home and End jump to the
first and last notes. Tab again moves to the next control.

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
  full scores and named part layouts include covers, blank pages, page settings,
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
**Merge all parts** combines the entire file into one Clip. The
preview shows new tracks, each Clip's start beat and its duration before
Session approval. New tracks require the corresponding Edit Scope.
Tempo, meter and controller events remain in the saved file; import writes notes
only and leaves the Set's tempo and meter unchanged. An interrupted import
preserves recovery information and must be inspected before retrying.

Expand the Clip count to check each part’s destination, start beat and length.

If an import fails, reopen **Import into Live** for the same source and part
in that window. Live Smith restores the start beat, import mode and mappings
from the last attempt. Check the refreshed destinations and replace missing
tracks before choosing **Import** again.

### MIDI export and revisions

Ask the current model to save a MIDI artifact to generate a standalone file.
Include a starting tempo or time signature in the request to store it in the file.
For example, ask for “an eight-bar bass line in 6/8 at 90 quarter notes per minute.”
MIDI revisions are grouped as **v1, v2, …**. Creating a revision preserves every
previous file, including when starting from an older version. **Attach to message**
adds the selected version to the next message as a MIDI attachment. **Export MIDI**
downloads that exact version as a standard `.mid` file with its original tracks,
channels and events. Import or drag the file into Live, Cubase or another
compatible DAW. Choose instruments and effects there to hear the MIDI.

### Dragging files on macOS

On macOS 14 or later, select **Separate window (macOS)** in
[Interface preferences](#interface-preferences), then reopen Live Smith. Click and hold
**Drag MIDI** or **Drag audio** on an artifact card and drag the file to a matching track
in Live or a folder in Finder. You can leave the chat window open. Drag controls are
available in the artifact library, on MIDI previews in chat, and on cards for files that
Plugins return and for downloaded audio. For remote audio, click **Save to Session** first.

MIDI files retain their original tracks, channels, and events. Audio files keep their
original WAV or MP3 format. Once you start dragging, Live Smith keeps a local copy so your
DAW can still use the file after you close the chat or delete the Session. If the host
quits unexpectedly, the export folder may contain extra copies prepared for dragging.
Before cleaning up that folder, use your DAW’s collect and save command to copy the files
your project references into the project folder.

You can still use **Export** to download files through your default browser. To have Live
Smith handle the import, choose **Import into Live** for MIDI or **Prepare import** for
audio. Both follow the Session’s edit scope and approval process.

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
**Set as default** changes which version opens in the artifact library. A later audition captures a new starting snapshot.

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
Generators use 960 ticks per quarter note. A generator can store a starting
tempo and time signature for every run. The preview uses the timing of the saved file.

If two notes of the same pitch overlap in the output, the error identifies the
track, channel, pitch and both notes with their start beats and lengths. Choose
**Continue creating** to ask for a correction.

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
artifact in the Session. In **Result history**, select a run by date and time and
choose **Open result** to reopen it. If a save needs confirmation, choose **Finish
saving result** to recover that output. Saved MIDI can be exported, attached,
imported into Live or dragged from a supported native window. An explicit run
requested through the model also saves a MIDI artifact with its tool version
shown as the source.

#### MIDI previews and notation export

MIDI previews in chat, artifact details, the Material Library, and tool windows offer four
views. **Piano roll** is the default. Zoom in to locate notes or zoom out to see the whole
piece. In **Guitar fretboard**, select an exact beat position from the original MIDI or
jump to the previous or next note. **Guitar tablature** shows strings and frets, with
OpenSheetMusicDisplay handling rhythm, systems, and page layout. Choose **Staff notation**
to read the music on a staff. Action previews and artifact comparisons use the piano roll
to show notes before and after a change.

Staff notation and tablature display one source part at a time. Use the part menu to
switch parts. If you start from **All**, the notation view opens on the first part and
restores **All** when you leave. Tool windows remember separate part selections for the
original input and the result.

The preview groups the music into 8-measure sections and splits dense passages into
smaller pages. The music wraps to fit the window width. Scroll vertically within the
score to see the rest of the page. Staff notation automatically chooses a treble, bass,
or grand staff. It supports up to 4 independent rhythmic voices per staff and shows
chords, rests, and ties.

Set **Score resolution** to **Automatic**, **1/16**, **1/32**, or **Triplets**. This
setting affects the preview and score exports. The original MIDI keeps its exact timing.
The score follows time signature changes in the source file and defaults to 4/4. Supported
denominators are 1, 2, 4, 8, 16, and 32. If the current resolution cannot place a time
signature change on the grid, a message prompts you to change the resolution. Use the
piano roll to see the full pitch range of parts that include MIDI notes 0–11.

Both notation views offer the same **Export score** menu. Each export covers the entire
selected source part, including measures beyond the current 8-measure preview. In a tool
window, the export uses whichever side you selected, **Original MIDI** or **Result**.

- **PDF** uses black vector notation on white A4 pages in portrait orientation.
- **SVG** stacks the A4 pages vertically in a single standalone document.
- **MusicXML** saves the complete notation as UTF-8 for editing in notation software.
- **MXL** stores the same MusicXML document in a ZIP archive.

The filename and file metadata retain the title. PDF and SVG pages show just the music.
In a PDF, you can select and search text that uses standard PDF fonts. Other text appears
as 600 DPI images rendered with system fonts to preserve its appearance. Staff lines and
notes remain vector graphics. SVG and MusicXML retain the original text.

Native windows open the system save dialog. Browsers download the file. Exports support
up to 1,024 source measures and a combined total of 65,536 notation events and noteheads.
The file size limit is 32 MiB. If you see an error about these limits, shorten the MIDI
passage and try again.

Both guitar views use standard six-string tuning, frets 0–24, and the same suggested
fingering. A message flags notes outside the guitar’s range or notes that need a string
already in use. The original MIDI stays intact. Tablature supports up to 6 independent
rhythmic voices on one staff. If quantization makes distinct notes overlap on the same
string, choose a finer resolution or switch to **Staff notation**. The suggested fingering
and original notes stay intact. When playing, adjust the fingering to suit your hand
position and reach.

Tools can embed the same preview in their own interface. The tool window collapses its
default preview while an embedded preview is visible and restores it once all embedded
previews are removed. The interface follows the language setting in Live Smith.

When both input and output are available, switch between **Original MIDI** and **Result**
to compare them over the same pitch and time ranges. The comparison always uses a snapshot
of the input from the time you ran the tool. After saving the result, import the MIDI into
Live or drag it into Live from a supported native window. The destination track’s
instrument and effects determine how it sounds.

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

## Score editor

Right-click a MIDI track or MIDI Clip and choose **Score editor** to write, edit, and
export scores on your computer. Opening the editor from a Clip loads its notes. To spread
an existing arrangement across multiple tracks, see
[Sending music to Live](#sending-music-to-live).

[Creating and importing scores](#creating-and-importing-scores) ·
[Note input](#note-input) · [Instruments and tuning](#instruments-and-tuning) ·
[Voices and staves](#voices-and-staves) · [Symbols and markings](#symbols-and-markings) ·
[Review comments](#review-comments) · [Linked editing](#linked-editing) ·
[Versions and the Material Library](#versions-and-the-material-library)

### Creating and importing scores

Choose **Live → Read Live Clip** to open a MIDI Clip from Arrangement View, Session View,
or a Take Lane. To add it to the current full score, choose **Add Clip to score**. If
several Arrangement Clips share a name, use the track and the start and end beats to tell
them apart. Each Session reuses its open editor window. The editor runs independently of
the chat window in your system browser or a native macOS window.

Choose **File → Import score** to open a MIDI, MusicXML, XML, or MXL file. Live Smith
saves the original file locally with the draft. MIDI imports retain the original
performance timing, velocities, and other events. Quantization applies only to notation.

Use **File → Open saved score…** to switch drafts in the current Session. When you reopen
the editor from a MIDI track, it restores the last draft you viewed. If you deleted that
draft, it opens the most recently saved one. Drafts with the same name show the date and
time of the last edit and, when available, the original filename.

Choose **File → New score** to set the title, number of measures, and time signature. The
first row defaults to piano. Choose an instrument or a generic staff in the row. Click
**+** to add a part, then use the buttons in each row to reorder or remove parts. You can
choose the same instrument more than once.

The same instrument catalog is available when you create a score or add a part. Each
preset sets the clef, transposition, and default MIDI program number.

- Woodwinds include piccolo, flute, oboe, English horn in F, bassoon, clarinets in E♭,
  B♭, and A, B♭ bass clarinet, and soprano, alto, tenor, and baritone saxophones.
- Brass includes horn in F, B♭ trumpet, trombone, and tuba.
- Bowed strings include violin, viola, cello, and double bass.
- Other choices include piano, guitar tablature, drum kit, and generic treble and bass
  staves.

### Toolbar and shortcuts

The score title appears in the window title bar or browser tab. In an editor
embedded in a tool, it appears at the bottom right. Hover over a shortened
title to see the full name.

The menu bar groups commands under **File**, **Edit**, **Input**, **Score**, **Live**,
and **Help**. In the **Edit** and **Score** menus, use ↑ and ↓ to select a command,
→ to open a submenu, and ← or Escape to go back one level.

**Help → Keyboard shortcuts** lists the current keyboard shortcuts and mouse gestures.
In the standalone score window, select the shortcut for a command and press the new key
combination. If another command already uses it, you can replace the assignment or cancel.
Restore the defaults for one command or all commands, or copy the exported shortcut JSON
and paste it elsewhere to apply the same bindings. Saved shortcuts apply to all score
windows and score editors embedded in tools on this computer. During note input, the arrow
keys move the cursor and adjust the pitch of the next note.

Use **Help → Find command…** to search by English or Chinese command name or menu group.
Results show the full menu path and any assigned shortcut. With the score in focus, the
default shortcut for search is Command/Ctrl+Shift+P. Use the arrow keys to select a result,
Enter to run it, and Escape to return to your previous position.

The toolbar provides note values, dots, accidentals, rests, chord input, and voice
selection. Open **More note values** for additional durations. Hover over a button to see
its name. The sidebar switches between **Project** and **Symbols**. Use **Project** to
select sources, parts, and project timing events. In narrow windows the sidebar
opens over the score. Press Escape or click outside it to return to the full
width of the score.

Properties for selected notes and markings appear below the score. The File and Edit
menus stay at the top, and the top of the score stays in place when properties expand.

### Note input

Turn on **Note input**, choose a note value, dots, and accidentals in the toolbar, then
click a line or space on the staff. The horizontal position snaps to the beat grid. The
vertical position sets the pitch according to the clef and any supported octave lines at
that point. Hover to preview the note. A vertical line marks the input position even as
you move the pointer.

Switching staves selects the voice on the destination staff, so you can enter different
notes on the upper and lower staves at the same beat. In normal input mode, the new note
overwrites the time it occupies in the current staff and voice. Notes in other staves and
voices stay in place. Cross-staff ties adjust where the overwrite breaks a sustained note.
One undo restores the entire overwritten passage.

On a TAB staff, **String / fret** mode uses the fret you set. **Pitch** mode calculates
the fret for the string you click. Turn on **Chord input** to enter notes of equal
duration on the same beat. The cursor stays in place until you turn off chord input, then
advances after each note. Turn on **Rest input** to enter rests.

If a part uses several instruments, replacing a note, entering a rest, or adding a chord
tone keeps the instrument already in use at that position. On an empty beat or a beat
with several instruments, choose one from the **Instrument** menu below the score.
Instruments with the same name also show their score IDs. As you continue entering notes
in the same staff and voice, empty beats use your last selection. Each note in a chord
can have its own instrument.

Open **Input → Piano keyboard** or **Input → Fretboard**. Click a key or a fret on a
string, or focus it and press Enter or Space, to enter a note at the cursor in the current
voice. Both controls use the score’s settings for duration, dots, tuplets, chord input, and
insert mode.

The piano keys show sounding pitches, with middle C labeled C4. The written note accounts
for the current staff’s key signature, transposition, and octave lines. In chord input
mode, clicking a key that exactly matches an existing sounding pitch selects that
notehead. A microtonal note and a neighboring piano key can sound on the same beat.

On a TAB staff, clicking a piano key assigns the note to an available string. Clicking
the fretboard uses the exact string and fret you choose. The fretboard shows the tuning
and capo in effect at the current beat, with fret 0 at the capo. To add missing tuning
information, choose **Score → Instrument → Tuning and capo…**.

If you select a note before opening the piano keyboard, it opens at the octave of the
note’s sounding pitch. The fretboard brings the marked string and fret into view. Use
the arrows to change octaves or fret ranges. Click the close button or press Escape
within the control to close it and stay in note input mode. With the score in focus,
Escape exits note input.

With the score in focus, press A–G to enter a note by name or Enter to use the current
settings. Press ← or → to move the input position, ↑ or ↓ to adjust the next pitch, or
Shift+↑ or Shift+↓ to change octaves. Expand **Position** to enter an exact beat.

In normal input mode the cursor advances after each note. In scores with a regular time
signature, the editor adds measures as you reach the end. Press N to toggle note input
or Escape to return to selection mode. Undo restores the previous input position.

Choose **Percussion → Drum kit** when creating a score or adding a part. Turn on
**Note input**, select a drum piece and duration in the properties panel, then click a
beat in the part or press Enter. Use **Chord input** to layer drum hits on one beat or
**Rest input** to enter a rest in the same voice. Select an existing hit to change the
drum piece or edit its displayed note name, octave, notehead, or duration independently.

The kit includes common General MIDI keys for kick, snare, hi-hats, toms, and cymbals.
Imported scores keep the part’s instrument names. A drum note can sustain through a
mapping change that applies to later attacks. When splitting the notation or changing the
drum piece of a tied note, each sounding endpoint of the tie must use the same MIDI port,
channel, and key. If any of these differ, the editor identifies the part, measure, and
offset within the measure in quarter notes.

The drum piece menu shows the MIDI mapping at the current beat. If different passes
through a repeat use different keys at the same position, the menu lists them side by
side. When you select multiple hits and change the notehead, drum piece, or staff position,
only the property you edit changes. Staff position and notehead control the notation.
MIDI export and playback in Live use the drum piece’s assigned MIDI key.

Press **I** or choose **Input → Insert mode**, then select **Current voice**,
**Current part**, or **Entire source score**. When you enter notes, paste, cut, delete,
or change durations, the music that follows shifts within that scope. Press **I**
again to return to normal input. In a project with multiple sources, open the relevant
source to use insert mode.

### Selecting and editing

Select a note to see its pitch and duration below the score. Finishing a field edit or
clicking a duration button applies the change. One undo reverses it. Use the **Input**
menu for chord input. Use **Edit** to delete the selection or **Edit → Transpose** to
move notes up or down by a semitone or an octave. Select a rest and enter a pitch to
replace it with a note.

Select and edit a chain of tied notes as one sustained note. The input cursor stays at
the written position you clicked. You can select individual notes under a slur or within
a tuplet. A beam highlights when you select every note in its group.

Select a tie created when the project redraws measure boundaries to inspect its start and
end positions. These properties are read-only. Select the corresponding notehead to change
the sustained note’s pitch or duration. For ties written in the source score, you can edit
the endpoints, delete the tie, and undo or redo those changes.

Tablature defaults to string and fret input. Switch to pitch input in the same properties
row. To add a chord tone, choose a different string. Pitch input assigns an available
string based on the current tuning. Use the **Select note** list to locate rests on an
empty TAB staff.

For MusicXML with a capo, the editor interprets string and fret input using the current
staff’s tuning and capo. If a cropped occurrence starts partway through a sustained note,
the TAB staff recalculates the fret at that position. If the original pitch is unplayable
there, the score shows the original fingering in parentheses. Select the note to inspect
the source fingering and click **Go to source note** to jump to the original attack.

Entering a new string and fret changes the sounding pitch using the settings at that
point in the occurrence. Fret 0 is valid. If you change only the duration, the editor
keeps any incomplete string and fret entry as a draft.

Shift-click to select a range. Command/Ctrl-click to add items to the selection or remove
them. By default, ↑ and ↓ transpose the selection by a semitone, and Shift+↑ and Shift+↓
transpose it by an octave. Command/Ctrl+Z undoes a change and Command/Ctrl+Shift+Z redoes
it. Use the toolbar’s **Select note** list to locate items that are hard to click directly.

When you split a sustained note, a tie joins the two segments in place. Move them apart
to give each its own attack. If a split passes through grace notes and standalone MusicXML
cannot represent the exact time they borrow, the editor identifies the part and measure.
Keep the full project or export MIDI to preserve the performance timing.

Select one or more noteheads and open **Velocity…** in the properties below the score.
Set attack velocity to 1–127 and release velocity to 0–127, or let either value inherit
independently. You can select individual noteheads in a chord. If a selection shows
**Mixed velocities**, fill in only the field you want to change and click **Apply**.

For a tied note, release velocity goes on the notehead where the sound ends. Repeated
and cropped occurrences of the same source share this setting. Standard MIDI exports,
publishing to Live, and updates to linked Clips all use an explicit release velocity
when you set one. Select **Inherit release velocity** and click **Apply** to restore
the original recorded value in a linked Clip. Standard MIDI uses the usual 7-bit integer
conversion. The default for native scores is 64.

### Durations and tuplets

At the current beat, choose **Score → Tuplet → Create tuplet…**. Set **Actual notes**,
**Normal notes**, and **Unit**. Once you confirm, the cursor moves to the first placeholder
rest. Enter notes as usual to fill the group one at a time. To edit a tuplet, click its
bracket or ratio, or select a note in the group and choose **Edit tuplet…**.

A tuplet created inside another tuplet inherits the outer group’s timing ratio. Select an
inner note and use the level selector in the tuplet properties to choose which bracket to
edit. Tuplets can span measures. Sustained notes crossing a barline stay tied. Hiding the
bracket leaves playback timing intact.

Changing a ratio or dissolving a level changes the durations of its members. To extend the
group, leave enough room after it. Inserting time increases the written duration inside
the group while preserving the ratios at every level. If you then change the ratio, the
existing notes scale with it. Changing **Actual notes** adds or removes empty slots at the
end of the group in units of that level’s note value. Dissolving a level keeps the music
you entered.

To edit beams, select consecutive eighth notes or shorter notes in the same written voice
of one part. Choose **Edit → Notes → Beaming…**.

- **Group primary beam** joins notes across beats or measures.
- **Break primary beam** or **Break secondary beams** lets you specify the measure and
  beat where a new group starts. A secondary break keeps the primary beam intact. Use it
  between adjacent sixteenth notes or shorter notes.
- **Restore automatic beaming** applies the score’s default grouping rules to the
  selection.

For chords whose notes share a written duration and stem, select any notehead to include
that rhythmic position. To edit an existing beam, select the whole group. Each change can
be undone separately and leaves pitches and playback durations intact.

In parts with multiple staves, such as piano, notes in one beam group can appear on
different staves. For cross-staff beaming, select every rhythmic position in that voice
over the entire time span. A beam can cross barlines within a system. At a system or page
break, each system shows its own beam. A note that falls alone on a system gets a flag.

MusicXML stores beam levels 1–8, covering eighth notes through 1024th notes. The current
engraving engine draws up to five levels. MusicXML retains the extra levels for 256th,
512th, and 1024th notes.

To double or halve rhythmic values, select a passage and choose
**Edit → Passages → Scale rhythm…** or use command search. Choose **2×** or **½×**,
review the start, original end, and new end for each part, staff, and voice, then click
**Apply**. The preview uses the measure numbers printed in the score. Beats start at 1 and
include the beat unit.

All selected parts, staves, and voices scale from the earliest attack in the selection.
Chords, tied notes, and complete tuplets scale together. Lengthening the passage can use
ordinary rests in the same voice. Shortening it leaves rests. If the passage runs into
other events, follow the prompt to adjust the selection. Add measures first if the new
passage extends beyond the score.

Notes in repeats must keep the same playback passes and the portion that sounds on each
pass. The editor prompts you to adjust the selection if scaling would move the passage
across a MIDI port change or route a recorded note to a different receiving channel.
Notes with early attacks or late releases must still have a positive sounding duration
after scaling. One undo restores the entire passage and its source performance. To scale
a repeated or cropped occurrence, open its source.

To reverse a passage, select notes or rests and choose **Edit → Passages → Retrograde…**.
Review the start and end beats shared by all voices, then click **Retrograde**. The
selection runs from the earliest attack to the latest release and includes complete tie
chains, chords, and tuplets. The note that ended last moves to the start of the selection.
Each note keeps its pitch, duration, and lyrics. Tempo changes, pedal markings, repeats,
and MIDI controls stay at their original beats.

Unselected notes stay in place. If reversing the selection would create an overlap or
split a chord or a connection between notes, the editor prompts you to adjust it. Open
the source to edit a repeated or cropped occurrence. One undo restores the entire passage
and its source performance.

To change an individual duration, exit note input mode, select a note, and change its
value. Other notes keep their start positions, and rests fill any space left by shortening
the note. Choose **Edit → Notes → Split notation** to split a sustained note at a specific
beat and keep the segments tied.

When you enter notes or change durations inside nested tuplets, the editor multiplies
the ratios at all levels. To change the ratio of an imported tuplet, the editor needs
a complete bracket and an unambiguous unit duration.

### Score templates and notation presets

Choose **File → Save as score template…** to save the full score’s parts, opening notation
settings, page settings, and named part layouts. Templates are stored on this computer
and available in other Sessions. Use **File → Score templates…** to search, rename, or
remove them.

When creating a score, click **Choose template…**, check the parts and template revision,
then enter the new title, measure count, and time signature. If the original score opens
with mixed meters, an additive time signature, or free meter, enter a single shared time
signature for the new score.

A score created from a template starts with fresh full-measure rests. The author, notes,
tempo, sections, and Live destinations stay with the original score. The new score, the
template, and the original score can all be edited independently.

When creating a score or adding a part, click **Notation presets…** next to the instrument
selector. Search for a preset to use directly, duplicate one to edit, or create a new one.

- For one or two pitched staves, choose a G, F, or C clef on line 1 through 5 and set the
  display octave for each staff. Keep the original octave or shift the display up or down
  by one or two octaves. Enter the transposition from written to sounding pitch separately
  in scale steps and semitones. For a B♭ instrument, enter −1 scale step and −2 semitones.
- For TAB, enter four to eight open-string pitches in order from the first string to the
  last. You can also set a capo.
- For drum notation, give each drum piece a name, MIDI key, staff position, and default
  notehead.

Click **Save and use** to apply the preset to the current part row.

For pitched staves and TAB presets, expand **Reference range (sounding pitch)** and enter
the lowest and highest pitches, such as C3 and G5. You can also specify a comfortable
range within the reference range. Pitch names can include sharps, flats, and fractional
alterations such as C(+0.5)4. To update an existing part, open
**Score → Parts and staves → Parts…**, edit the same fields or click **Clear range**,
then apply the changes.

Select a single note to see any range warning in the properties panel. To mark notes that
fall outside the range, choose **Score → Layout and display → Show range warnings**.
A solid line on a notehead marks a note outside the reference range. A dotted line marks
a note outside the comfortable range. Both written and concert pitch views check the same
sounding pitch.

MusicXML and MXL files retain the ranges. Warnings appear only in the editor. You can
still enter and play every note.

Notation presets are stored on this computer and available in other Sessions. When you
choose a preset, the score stores a copy of that revision’s settings. Existing scores keep
their own settings if you later edit or remove the preset. The devices and routing on the
Live track determine the sound.

### Instruments and tuning

Choose **Score → Instrument → Instrument change…** to switch instruments at the beat of
the selected note, rest, or marking. The available woodwinds, brass, and bowed strings
match those in **New score**.

The **Printed label** defaults to the instrument name. You can replace it with an
abbreviation familiar to the player. Click an existing change marking to choose another
instrument, edit the label, or remove the change. In a project, open the source score to
edit the change. Every occurrence of that source updates. Hiding the label in one part
layout keeps the instrument change in effect.

Instrument changes apply to a single pitched staff with one MIDI instrument. The change
affects all voices in the part until the next instrument change. In written pitch view,
notes, key signatures, and chord symbols adjust to the new instrument. The sounding pitch
stays the same.

For example, switching from flute to B♭ clarinet changes a written E5 to F♯5. Both sound
as E5. MIDI export writes the bank and program numbers. Playback in Live uses the track’s
devices. If a program change in the original MIDI would override the new instrument, check
the track, channel, and program in **Edit → MIDI events…** first.

Choose **Score → Instrument → Staff playback…** to set one of three roles at the current
beat.

- **Regular** plays the notes on this staff.
- **Alternate notation** shows a second way to write the same music, such as TAB below
  standard notation. Playback comes from the preceding regular staff.
- **Ossia staff** shows an optional way to play a passage. Select an existing staff or add
  one with **Score → Parts and staves → Add staff…**, then set its role to **Ossia staff**.
  The default size is 75%, adjustable from 50% to 100%. You can enter independent notes
  on the ossia staff. Playback and MIDI export skip these notes.

The role stays in effect until the next change. To limit an ossia to a passage, switch
back to **Regular** at the end. Use the restore inheritance button to clear the setting
at the current beat. From a project’s full score or a part layout, choose **Open source**
before editing the source staff.

Choose **Score → Instrument → Tuning and capo…** to see the open-string pitches and capo
at the current position. Applying a change in the project’s full score or a named part
layout keeps the current view open and updates every occurrence of the source score.
Click **Open source** to jump to the corresponding position in the original score.

Set each string individually or restore its inherited tuning. Set the capo to `0` to
remove it from this point on. Click **Apply** to keep the original pitches and recalculate
the frets. If a pitch no longer fits on its original string, the editor reassigns available
strings, taking the other voices into account.

If the editor cannot preserve a playing technique or assign every note, it identifies
the exact position and leaves the score unchanged. One undo restores all previous settings
and fingerings.

MusicXML can mark a second staff for the same music as alternate notation, such as TAB
below a standard staff. The editor keeps the notes and markings on both staves and uses
the staff marked as regular in the file for playback. You can edit the two staves
independently on your computer.

### Parts and measures

Choose **Score → Insert measures…** to insert measures before or after the current measure
or append them to the end of the full score. By default, new measures use the complete
time signature in effect on the selected staff. For free meter, enter the duration of
each measure. Notes that sustain across the insertion point continue through the new
measures. Linked editing preserves the Live Clip’s playback and loop ranges.

Open **Score → Parts and staves → Add part…**. Choose an instrument, name the part, and
select a reference staff. The new part uses the reference part’s measures and time
signatures. Its opening key signature comes from the selected staff, adjusted for the new
instrument’s transposition. If the reference staff has no key signature, the new part
starts without one.

When you add a part from a named part layout that shows whole parts, the editor returns to
the full score if needed and locates the new part. If the layout filters by staff or
voice, open the full score or the native source first. When you add a part within a
project source, the editor stays in that source. One undo removes the new part.

Choose **Score → Parts and staves → Delete part…** to select and delete a part. Keep at
least one part in the score. Deleting a linked part and saving the score turns off linked
editing and leaves the Live Clip in place.

Choose **Score → Parts and staves → Parts…** to edit part names, abbreviations, and order.
Switch between parts while you work and apply all changes together. You can convert a
formatted name or abbreviation to plain text independently.

To add a staff to an existing part, choose **Score → Parts and staves → Add staff…**.
Select a reference staff and place the new staff above or below it. The new staff copies
the reference staff’s opening notation settings, including tuning and capo for TAB.
You can also choose a specific clef.

The new staff starts with full-measure rests and the **Regular** playback role. The Live
device assigned to the part still determines the sound. To use the staff for alternate
notation, change its role under **Score → Instrument → Staff playback…**.

Choose **Score → Parts and staves → Delete staff…** to remove a staff and its contents.
The dialog shows how many written notes the staff contains. The remaining staves are
renumbered in order. One undo restores the staff and its contents. Each part needs at
least one staff. To remove a whole part, choose **Delete part…**.

In a project with multiple sources, switch to the relevant source score first. All
occurrences of that source update together. With linked editing on, changes to the
affected Clip notes follow the existing edit scope and sync process. The tracks and
Clips themselves stay in place. If a structural change conflicts with a time signature,
transposition, or playback marking, the editor identifies the location and keeps the
draft intact. Adjust the marking and try again.

### Copying and moving music

Use **Cut**, **Copy** and **Paste** in the **Edit** menu to transfer selected notes and
rests between score editors. With the score in focus, you can also press Command/Ctrl+X, Command/Ctrl+C or
Command/Ctrl+V. Pasting starts at the current cursor position. For passages with several
voices, or when you need a specific instrument, choose a destination for each voice in the
properties panel.

By default, pasting replaces notes and rests where the selected material lands. Music in
the gaps between selected items stays in place. In insert mode, the editor makes room for
the full passage first, so the gaps stay silent. One undo reverses the entire paste.
Complete, self-contained tuplets retain their bracket display settings.

When you paste between scores, keeping the source instruments preserves the sound in
effect at the start of each note. To use the destination part’s instruments, choose an
instrument for each voice as you paste. To edit notes on a staff hidden in a part layout,
switch to the full score.

Drag a selected note to move the entire selection. Hold Option/Alt as you start dragging
to copy it. Release the mouse button to apply the edit or press Escape to cancel. For an
exact destination, open **Edit → Passages**, choose **Move…** or **Copy to…** and enter
the measure and beat. Expand **Part and voice** to choose the destination staff and voice. You can send
each group in a selection to a different destination. The editor preserves sounding pitch
by default. Expand **Pitch interval** to transpose by an exact interval in written or
sounding pitch. One undo reverses the whole edit.

Barlines can fall on different beats in different parts. When you drag a sustained note
shown across several measures, the selection stays attached to the original note. All
parts move together by the same number of beats.

When you move or copy an imported MIDI note, it uses the port specified by the control
events at its new start time. The note-off goes to the same port, even if the port changes
while the note sounds. The original control events, unselected notes and note velocities
stay intact. Undo and redo restore the complete performance data for each state.

Use **Snap** to choose a quarter-note, eighth-note, sixteenth-note or triplet grid. Beat
fields also accept exact fractions. On a standard five-line staff with a regular clef,
drag between lines and spaces within the same system to change pitch. Dragging across
systems, on TAB or on a staff with an octave line preserves pitch. Use the properties
panel to change it in those cases. If the destination already contains other notes or the
fingering is unplayable, the editor keeps the original music and explains why.

### Voices and staves

**Edit → Voices and staves → Split into voices…** divides chords on one staff into voices
by pitch. Select one notehead in each chord. By default, the highest note goes to voice 1,
the next highest to voice 2, then voice 3 and so on. You can also specify voice names. For
a passage, the editor sorts the notes at each onset separately and fills
empty beats with rests.

**Edit → Voices and staves → Merge voices…** combines the selected voices into one voice,
with notes that start together forming chords. The default target is voice 1. If notes
with different start times overlap or the target voice already contains other notes,
adjust the selection or choose another voice. Both commands process each staff separately.

Use **Edit → Voices and staves → Split across two staves…** to divide piano chords between
the hands. Select notes in one part. One notehead per chord is enough. The default split
point is middle C (MIDI 60). Notes sounding at or above the split point move to the upper
staff and the rest move to the lower staff. You can change the split point, staff numbers
and voice on each staff. If the part has only one staff, add another with
**Score → Parts and staves → Add staff…**.

**Edit → Voices and staves → Merge onto one staff…** combines selected notes from two or
more staves into one voice on the destination staff. Notes that start together form
chords. To keep two melodies with overlapping rhythms, use **Edit → Passages → Move…** on
each melody and assign them to different voices.

When distributing notes, the editor adjusts the written pitches for the destination staff
to preserve sounding pitch. If the target voice contains other notes, a staff uses repeat
shorthand or the move would affect recorded pedaling, the editor leaves the score intact
and explains the conflict. You can undo a split or merge in one step. For repeated or
cropped occurrences in a project, open the source score. If the current view shows only
some staves or voices, switch to the full score.

**Edit → Voices and staves → Swap voices…** exchanges all matching noteheads, chords,
grace notes, explicit rests and voice-specific directions between two voices in a passage.
Select notes or rests first. Confirm the part, staff, start and end measures, exact
offsets in quarter notes and both voice labels. You can use voice names from the original
score. The range includes the start position. The end position belongs
to the next passage.

If you selected separate notes, check
**Use the continuous passage between these boundaries** to include everything in between.
The editor swaps the voices separately on each checked staff. If one voice is empty, the
music moves into it from the other voice.

Swapping preserves pitches, durations, TAB strings and frets, lyrics, explicit stem
directions and the original appearance. Ordinary rests and MusicXML forward durations
assigned to a voice can split at a boundary. Include complete ties, beam groups, tuplets,
lyrics and voice-specific directions. If a grace note borrows time from a rest or a Fine
marking uses the rest to set the final duration, include the full span
of the playback event.

The preview identifies any connections you need to include and shows their staves and
positions. Adjust the range and confirm again. If a direction ends at the last written
position in the score, add a measure after it and set the end of the range beyond that
endpoint. One undo reverses the entire swap. MIDI and Clip performance data stay intact.
For a linked Clip, swapping voices alone updates only the notation.

In the full score or a named part layout, you can swap voices directly if the source
appears once and in full. For a repeated or cropped source, open the original score under
**Score source**, select the passage again and confirm the range. Saving updates every
occurrence of that source. You can also open the swap form through
**Help → Find command…**. To assign a shortcut, open **Help → Keyboard shortcuts**. The
shortcut is unassigned by default.

To add a cue, copy a pitched passage from one voice on one staff. Select a rest or place
the cursor on the destination staff, then choose **Edit → Paste as cue**. You can also
choose a passage in **Insert passage from Library…** and click **Paste as cue**. The cue
goes into a separate voice, preserving the main rest, existing playback and the timing of
the music that follows.

The editor transposes chords and notes tied across measures for the destination
instrument. The source part’s name at the time of copying appears above the first note. If
the source has no name, enter one. If the destination part lists several instruments,
choose the one that plays the passage. In a project’s full score or a named part layout,
you can trace the destination to its source score. Open the source and confirm the paste
to update its other occurrences as well. You can edit the cue notes and source label
separately. One undo restores the score as it was before the paste.

Select a note and choose **Edit → Notes → Cue note** to toggle cue status for the entire
sustained note. You can also set rests and grace notes individually. A dash indicates a
mixed selection. Click it to mark the whole selection as cues. Cue notes appear smaller by
default. Explicit sizes from imported scores take precedence.

MIDI exports and new Live performances silence cue notes. Linked Clips keep the notes and
mute them. Clearing cue status restores the original performance and mute settings. Cue
grace notes affect notation only. If a tie has its own playback conditions, resolve them
before changing cue status.

### Finding notes and symbols

In the full score, a part layout or a source score, choose **Edit → Find notes…** to find
notes and rests by part, staff, voice, pitch, note value and dots. With the score in
focus, press Command/Ctrl+F to open the same panel. Use the arrow buttons to step through
matches. **Select matches** selects all matches in the current view. **Filter selection**
keeps only the matches among the notes and rests you already selected.

The match count includes each visible segment of a written note. The selection buttons and
properties panel count a whole tied note as one item. Selecting a visible onset also
selects any hidden continuations. You can keep editing in the score. Press Escape to close
the search and keep your selection.

The default **Score pitch** filter matches the note name, accidental and octave as
displayed. Switch to **Sounding range** to filter by pitch after instrument transposition.
For example, enter `C4` for **Lowest note** and `C(+0.5)4` for **Highest note**. The range
includes both limits. Leave either field blank for an open-ended range. Setting either
limit restricts results to pitched notes. Leave both fields blank to use
the other filters alone.

Use **Edit → Find symbols…** to locate single-note or two-note tremolos in the current
view. Combine filters for part, staff, voice and start and end measures. Measure numbers
start at 1 in each part and follow score order. A two-note tremolo counts as one match,
and both endpoints must meet the criteria.

Use the arrows to step through matches or **Select matches** to select them together. You
can set the stroke count for all selected tremolos of the same type at once. Press Delete
to remove the entire selection. One undo restores it. To delete an imported two-note
tremolo, the editor must be able to restore the original written durations. Editing one
occurrence in the full score or a part layout updates every other occurrence
of the same source.

### Clefs, key signatures and time signatures

Click a clef, key signature or time signature to view and edit it in the properties panel.
**Score → Select annotation…** also lets you inspect imported interchangeable time
signatures, free meter, TAB clefs, additional clefs and microtonal key signatures. The
panel shows the original notation and position. Click **Close** to return to the score. To
add a change at a specific staff and beat, use the Symbols sidebar.

The clef tool supports G, F and C clefs on lines 1 through 5, for a total of 15 basic
clefs. Treble (G2), bass (F4), alto (C3) and tenor (C4) retain their familiar names. You
can also search by line code, such as G3 or F2. The miniature staff on each symbol shows
the reference line.

In the properties panel or the initial clef form, keep the original octave or shift by ±1
or ±2 octaves. Changing the clef or display octave preserves sounding pitch. You can edit
imported clefs directly on supported lines. The reference line stays the same on screen,
when you click to enter notes and in SVG and PDF exports. Key signatures apply to the
selected staff or part. Use a separate transposition to change playback pitch.

To show 3/4 on the upper piano staff and 6/8 on the lower staff, click the lower 3/4.
Under **Apply to**, choose **Single staff** and confirm staff 2. Set **Beats** to 6 and
**Beat unit** to 8, then click **Apply**. You can also choose a time signature in the
Symbols sidebar and click the destination staff. Click an existing local time signature to
edit it. Choose **Move…** to change its staff or beat. Deleting a local time signature
restores the previous time signature on that staff.

To enter a composite time signature, fill in the first group and click **Add group**. For
example, entering 3/8 followed by 2/4 displays 3/8 + 2/4. Consecutive groups with the same
denominator share it, so 2/8, 3/8 and 1/4 appear as (2+3)/8 + 1/4. Click any number or
plus sign to edit the entire time signature.

**Single staff** shares barlines with other staves by default. To divide the upper piano
staff into measures of 4/4 and the lower staff into measures of 3/4, click the lower time
signature, choose **Single staff** and enter 3/4. Check **Independent barlines** and click
**Apply**. The lower staff gets a barline every three beats. The two staves line up again
every twelve beats. Ties connect long notes across barlines. Click any segment to select
the original note.

Clear the checkbox to restore shared barlines. Measure numbers, beat positions for
editing, and MIDI and Live playback timing follow the original score. To change the
measure structure or set a pickup, apply the change to the part or the full score. If the
project has a time signature, independent barlines can appear alongside project barlines.
Edit time signatures from other sources in their respective source scores.

Live Smith restores individual page settings and independent barlines when you reopen
MusicXML or MXL files. Support for these extensions varies across notation programs.
Export a PDF or SVG to preserve the engraving.

Use **Move…** to reposition editable clefs and key signatures as well. Clefs and
signatures from a source appear in each occurrence in the full score. TAB retains its
string and fret controls. Expand **Position** to choose a part, measure, beat, voice and
existing staff. Beat fields accept fractions.

### Symbols and markings

Open **Symbols** in the sidebar. Browse clefs, key signatures, time signatures, tempo,
dynamics, articulations, ornaments, lines, guitar symbols, text, and repeats and
navigation. You can also search or choose a recently used symbol. Select a symbol, place
it on the score, then confirm its position, content or endpoints in the panel below. Press
Escape to cancel placement.

The same properties panel handles clefs, key signatures, time signatures, fermatas, breath
marks, grace notes, trills, tremolos, fingerings, harmonics, slides, bends, octave lines,
pedal markings, barlines, repeats and jumps. You can also use **Score → Add annotation…**
to add lyrics, articulations, text, rehearsal marks, dynamics, tempo marks, chord symbols,
figured bass, slurs, crescendos and diminuendos.

**Figured bass for continuo**

Choose **Figured bass** under **Symbols → Text** and click a bass note. Enter `#6 4` in
the panel below to place ♯6 above 4. Spaces separate rows. Press Enter to save and advance
to the next onset in the same voice on the same staff. A chord takes one position. Click
existing figures to edit or delete them. Use **Select annotation…** to find hidden
figures.

- Enter `b`, `n` or `#` for a flat, natural or sharp. Use `6+` to add a suffix. Use `6/`,
  `6\` or `6|` to draw a forward slash, backslash or vertical line through the number.
- Enter `6_` to start an extension line. On later notes, use `_` to continue the line and
  `_.` to end it. Each row in a column can extend independently.
- For a 4–3 resolution over a half note, enter `4`, set the duration to `1` and click
  **Add figures on this note**. Enter `3` and apply the change. Durations use quarter
  notes as the unit and accept fractions such as `1/2`. Leave the last column’s duration
  blank to use the remaining time.

MusicXML and MXL files retain figured bass. SVG and PDF exports show the figures. Live and
MIDI continue to play the notes written in the score.

For chord symbols, **Chord text** accepts `Cm7`, `F#7(b9)/A#`, `Cadd9`, `Csus4`, `C/E` and
`N.C.`, as well as Unicode accidentals. Check the root, chord type, bass and degrees in
**Chord details**. Press Enter or click **Apply** to save, or press Escape to cancel. Use
the individual fields in **Chord details** for double sharps and flats, microtones or
custom symbols from imported scores.

`Csus2`, `Cadd2` and `Cadd9` retain their distinct structures as a suspended second, an
added second and an added ninth. In chord text, `11` omits the third, while `13` and
`maj13` omit the eleventh. The suffix `alt` expands to ♭5, ♯5, ♭9, ♯9, ♯11 and ♭13.
Specify individual degrees for other voicings.

The editor reads chord symbols in the current written or concert pitch view. If you change
the position and text together, it uses the pitch spelling at the destination. `N.C.`
means no chord in either view. Changing the root or bass in the detail fields updates the
displayed spelling of that note.

PDF and SVG exports use the same labels as the score. MusicXML and MXL preserve the chord
degrees and display spelling separately. Imported chord groups retain their vertical,
horizontal or diagonal arrangement. The default is vertical. In a narrow window, scroll
horizontally to see crowded measures. Chord symbols are saved as score markings.

Click text, a rehearsal mark, a dynamic, a tempo mark, a chord symbol, lyrics or figured
bass. In the properties panel below, adjust **Right (staff spaces)** and
**Up (staff spaces)**. For some markings, expand **Visual offset** first. One staff space
is the distance between adjacent staff lines. For example, enter `-0.5` for right and `1`
for up to move the marking half a space left and one space up. Clear either field to
restore the default along that axis. Click **Reset offsets** to clear both fields, then
**Apply** to save. SVG and PDF use the same position. Playback stays on the original beat.

If a marking contains multiple text runs, select the first run to move the entire marking.
Select another run to edit its text separately. To change the beat or staff, expand
**Marking group** and adjust the whole group.

Under **Chord notation**, choose **Roman numeral**. Expand **Chord details** to set the
scale degree, alteration, chord quality and inversion. For example, a minor triad on the
second degree appears as `ii`. A major triad on the fifth degree in first inversion
appears as `V6`.

The chord uses the key signature in effect at that beat on the staff for that voice. If
the key is unclear, choose **Local key** and enter the number of sharps or flats and the
mode. Use positive numbers for sharps and negative numbers for flats. Minor keys use
natural minor by default. For the sixth and seventh degrees, you can also specify harmonic
or melodic minor.

You can edit the display text for the degree, quality and inversion independently,
including Nashville numbers. For imported stacked chords, choose the group to edit under
**Chord group**. Legacy function labels retain their original spelling.

Select or add a chord symbol and expand **Chord diagram** in the properties panel. Choose
**Add diagram** to set the number of strings, number of frets and first fret. Click a
string at a fret, or move with the arrow keys and press Space to select a position. Fret 0
means an open string. At a selected position, enter a finger number or remove the finger.
To add a barre, set its start on a lower string and its end on a higher string at the same
fret. When tuning data is available, the selected position shows the pitch with the capo
taken into account.

**Show diagram on score** controls visibility in the full score, part layouts and SVG and
PDF exports. Saving, canceling or undoing a change to the chord properties also applies to
the diagram. All groups in a chord symbol share one diagram. MusicXML and MXL retain
strings, frets, first-fret labels and barres. Switching between written and concert pitch
or transposing the score preserves the string and fret positions you entered.

To edit a marking, click it, change the fields and choose **Apply**. If several items
share one symbol, choose the item from the list first. Use **Score → Select annotation…**
to locate items hidden from view. Select annotations separately from notes. Both use the
same toolbar controls for delete, undo and redo.

For a slur, crescendo or diminuendo, choose the start and end points, then apply the whole
marking. Edit lyrics by verse and text run. **Apply and continue** advances to the next
onset in the same voice on the same staff, keeping the current verse.

Use **Lyrics → Enter lyrics in bulk…** to place lyrics from the current position or only
at selected onsets in one voice on one staff. In a project, choose a score source first.
Each chord takes one position. The editor skips tied continuations, grace
notes, cue notes and rests.

Enter a verse number and text for each verse. Spaces and line breaks separate words.
Hyphens within words separate syllables, as in `Ma-ry sang _ _`. Each standalone `_`
extends the previous syllable by one successive onset. For example, `One two three` takes
three onsets. Use a backslash to escape a space, hyphen, underscore or backslash.

The preview uses the current staff’s time signature to list destination measures and
beats, extension endpoints, unused positions and existing lyrics. Where a measure has no
printed number, the preview uses its position in score order. Check
**Replace conflicting lyrics** to overwrite complete words and extension lines in the
range. You can edit lyrics with multiple text runs in a single annotation. In
**Select annotation…**, choose the start, continuation or end of an extension line to open
a lyric annotation with no text. **Apply** and **Undo** each affect every verse in the
batch.

When text, dynamics or other markings share a position, expand **Marking group** to move
them together. Editing one item preserves the other markings in the group.

### Review comments

Choose **Score → Review comments → Add review comment** to attach a multiline comment to
selected noteheads or a passage. Use Shift+Click to attach the comment to the selected
passage on each staff. Selecting individual notes in a chord or across the score keeps
each notehead as a separate target. To attach a comment to an empty beat, click the beat
or enter the part, staff, measure and beat. In a named part layout, the beat must fall
within the actual measure on the original staff.

Open **Review comments…** to browse comments in current score order. Filter by **All**,
**Open** or **Resolved**. Click the checkmark to resolve the current comment or the reopen
icon to return it to **Open**. You can still locate, edit, reattach or delete resolved
comments. When editing text or changing the attachment, save the draft before switching
filters or changing the comment’s status.

**Show comment markers** controls markers in the current window. If a target moves out of
a part layout or a crop temporarily hides it, switch to the full score or source. If you
delete the target, the list keeps its last known position so you can reattach the comment.

Comments are part of the draft, undo history and published versions. When comparing
versions, choose **Review comments** to see each comment’s text, status and position
before and after the change. After opening a location in the baseline or current version,
you can choose another comment in the list. If a target appears only in a source score,
the preview opens that source for the selected version. **Return to score preview**
restores the previous score view and scroll position.

Reopening a full-score MusicXML or MXL file restores its comments. Exporting a named part
layout on its own includes its music and layout. PDF, SVG and MIDI exports follow their
respective engraving and playback settings. In the same Session, an authorized model can
read comments a page at a time through the `review-comments` section of
`inspect_score_artifact` and submit edits against the exact version it inspected.

### Combining sources and arranging passages

Choose **File → Add to project…** to add another MIDI, MusicXML or MXL file to the current
draft. Each new source starts at beat 0 by default and keeps its performance timing, tail,
clefs, key signatures and annotations.

In the full score, open **Score → Arrange sources…** and select an occurrence. Enter its
starting beat in the project, counting one quarter note per beat. You can use a fraction
such as `5/2`. Choose **Move occurrence** or **Place another occurrence**. A new
occurrence uses the same staff by default. Check **Place on a separate staff** to place
occurrences in parallel.

Expand **Source range**, enter the start and end beats of the music to play within the
source, then choose **Apply source window**. Playback includes the start beat and stops at
the end beat. **Use full source** restores the full playback range. Each occurrence of the
same source can have its own range. Editing a note in the source updates all its
occurrences. Moving an occurrence affects only that occurrence. **Remove occurrence**
keeps the source available for later placement.

A one-beat MIDI file can repeat as early as the next beat. Padding added on import to
complete the last measure for layout appears only in the source view. Written rests and
trailing MIDI controller events stay with the occurrence.

Open **Score → Arrange sources…** in the project’s full score for the following edits.
Project beats start at 0 and follow actual playback, including pickups, repeats and loops.

- **Split occurrence** divides an occurrence in two. Select it, then use **Split at beat**
  to enter a project beat within the occurrence. Both pieces stay on the same staff and
  can move independently. Each piece must contain part of the source range. A silent tail
  stays with the music that precedes it.
- Select the earlier occurrence and choose **Join with next**. You can join adjacent
  occurrences on the same staff if they use the same source and form a continuous range or
  loop. Hover over the command to see which occurrences will join.
- For **Copy linked range**, fill in **Range start beat**, **Range end beat** and
  **Copy to beat**. For example, copy the music from beat 2 to beat 8 and place it at beat
  16. A cello that entered on beat 4 now also enters on beat 18. The copy includes the
  start beat and stops just before the end beat. Occurrences across all staves keep their
  relative positions, spacing and links to the original score. Leave enough room at the
  destination on every staff.

Editing source notes updates all linked occurrences. Project sections, time signatures and
tempo follow the settings at the destination. One undo reverses the entire edit. If an
edit would cause a conflict with existing comments or layout settings, adjust their
positions and try again.

Use **Score source** to switch between the full score and individual sources. In the full
score, select notes across parts to transpose them, change their durations or delete them
together. One undo reverses the whole edit. Note insertion, annotations and string and
fret edits use the written position in the selected part.

Switch to the relevant source before changing its structure or using the clipboard. In
source view you can also edit notes, voices and annotations. Undo, redo and saving a
version apply to the entire project. You can view different sources
in separate tool editors.

Clips added from Arrangement keep the same spacing in beats as in Live. Adding an earlier
Clip shifts all existing occurrences later by the same amount. One undo restores the
original arrangement. For a Session Clip, use **Project beat** to set the start. A project
can contain both file sources and Live Clips. Once you finish adding them, you can turn
linked editing back on.

In the full score, playback begins at the Clip’s start marker. A looped Arrangement Clip
plays to the loop end, then resumes at the loop start until it reaches the Clip’s right
edge in Arrangement. A Session Clip plays its first pass at the specified position. The
arrangement panel moves all passes together as one occurrence. Click a note in any pass to
edit its pitch in the source. The change appears in every pass. Source view keeps all
notes, including those outside the playback range.

### Movements

**File → Extract movement…** saves all parts of the selected measures as a separate
editable score. In a standalone score or a project’s source score, select notes first to
fill in the start and end measures. In a project’s full score, choose the source first,
then choose the start and end measures in score order. Both measures are included. To
preserve slurs, tuplets or repeated passages that span measures, include
all the measures they cover.

**File → Join movements…** appends another source to the current score. Choose a different
source in the same project or another score saved in this Session. The two movements must
have matching part order, instruments and staff configurations. The joined score uses the
first movement’s page settings. Each movement retains its original measure numbers. Repeat
the process to build a longer suite.

Enter a new title and choose **Create score**. The new draft has its own undo history and
keeps the source notes, performance data and relevant review comments. The original scores
and linked Live Clips stay as they were. To use the new score in Live, choose
**Send to Live…** and specify a destination.

### MIDI events

In the full score, choose **Edit → MIDI events…**. In a project with multiple sources,
open the source score you want to edit first. Changes apply to every occurrence of that
source in the project.

- For **new scores and MusicXML**, choose a control track by part. Positions follow the
  written beats at 960 ticks per quarter note. Beat 1 starts at tick 0 and beat 2 at tick
  960. For a part with multiple instruments, choose the corresponding channel.
- **Imported MIDI** uses the original file’s tracks, channels and tick resolution. At 480
  PPQ, for example, beat 2 starts at tick 480.

Filter events by channel, type or CC number. Select a row to change the position or value.
Click **+** to add an event or the trash icon to delete the selected event. You can undo
each edit separately.

- In a notated score, inserting measures or inserting time across a part or the full score
  shifts later control events. When you delete time, events in the deleted range move to
  the cut point in their original order. Editing time in just one voice leaves the part’s
  control track at its original beats.
- **Control change** uses CC numbers and values from 0 to 127. **Pitch bend** ranges from
  −8192 to 8191, centered on 0. **Program change** uses raw numbers from 0 to 127.
- To select a bank before changing programs at the same tick, choose the program change
  event under **Place before**. Add CC 0, then CC 32. The list includes events at that
  tick even when the current filter hides them.

Changes are saved in the score draft. You can still retrieve the original file separately.
MIDI exports include the edited events. You can also keep editing them after reopening a
full-score MusicXML or MXL file in Live Smith. Linked editing with Live Clips covers
supported note data only. Export MIDI to transfer control events.

### Project tempo and sections

Exporting MIDI, MusicXML, MXL, PDF or SVG from any source view includes the entire
project. MIDI uses each source’s actual performance. Until you set a project time
signature or tempo, the first source supplies the main time signature. The first source in
import order with a tempo marking supplies the tempo.

To create a shared timeline, open **Score → Project timing** and choose
**Project time signature…** or **Project tempo…**. The first edit preserves changes
already in effect. Select an event again in the Project sidebar to edit, move or delete
it. For an accelerando or ritardando, set the end beat and target BPM. MIDI exports
include the resulting tempo changes.

The standalone score in MusicXML uses the same effective project tempo map, including
tempo changes from sources that have yet to be placed. Some tempo changes fall within
extra time added for grace notes. If the current reader cannot restore their timing
exactly, the score diagnostics list the affected project beats. Both the embedded project
data in full MusicXML or MXL files and the MIDI export preserve these changes.

Project time signatures can preserve a pickup or a short measure after a time signature
change. Redrawing measure boundaries in the full score preserves the source documents and
playback endpoints. Source views still show their original local time signatures and
tempos. Removing the last project timing event restores the source timeline.

MusicXML includes a full score that other notation programs can read and project data that
Live Smith can reopen. Pitch changes made in another program can map back to the original
sources. To bring in other changes, reimport the entire visible score.

The **Export score** menu lists original files in import order. You can choose each file
separately, even when names match. Each saved version and favorite retains its
own copy of the originals.

Select a note in the full score, choose **Score → Add annotation… → Project section** and
enter the section name and project beat. Project beats start at 0. Use
**Select annotation…** to jump to a section and change its name or position. A project
section appears once at that playback beat. Rehearsal marks in a source score recur with
each repeat of the phrase. In MusicXML, sections appear as rehearsal marks in the full
score. MIDI uses Marker meta events.

With an Arrangement Clip linked, **Live → Import Live locators** reads named locators
within the project range from the current Live Set. One undo reverses the entire import.
Import again to add new locators. Existing sections keep their local names and positions.

When you capture a Clip from Live, the current Live Set tempo becomes the initial score
tempo. A Session Clip uses its scene’s time signature when available. File imports use the
time signature in the file.

The **Project** sidebar shows linked tracks, Clips, sources and loop ranges, along with
the scene time signature, tempo and scale when available. **Source time signature…** opens
the local time signature settings for that source. If the Arrangement time signature map
is unavailable, adjust the meter here. The default is 4/4. Notes before the source start
stay in preceding measures so later beats remain aligned.

**Live → Set Live tempo…** sets a single BPM for the current Live Set.
**Sync sections to Live** creates, moves, renames or deletes the locators for this score
and leaves other locators intact. When a review is required, the window lists all changes.
Choose **Apply to Live** to proceed. **Cancel** preserves the linked editing settings for
notes. Large sets of locators sync in batches. After an interruption, choose
**Check Live result** to confirm which changes took effect, then sync the rest.

The local tempo map, time signatures and scale settings are saved separately. The current
SDK can write a single tempo and locators to the Live Set. In Live, you can set the scale
and automate tempo and time signature changes in Arrangement.

### Sending music to Live

A file import creates an offline draft. Open **Live → Send to Live…** to send
parts from the full score, a part layout or a source. For Arrangement View,
**Start offset (beats)** counts from the start of the Set. Enter `0` for the
beginning or `16` for bar 5 in 4/4.

#### Create new MIDI tracks

**New MIDI tracks** is the default destination. Select the parts, set the
offset and click **Create MIDI tracks**. Live Smith creates a track and an
Arrangement Clip for each part. The preview lists any extra tracks needed
for simultaneous unisons. Select **Sync starting tempo** to set the current
Set’s BPM as well.

#### Map several parts to existing tracks

Use this workflow to hear the score through the instruments, devices and routing
already in your Set. Both destinations keep the Set’s tempo. Each part must fit
in one Clip. For parts that need several tracks, use **New MIDI tracks** or
export MIDI.

1. Choose **Arrangement View → Map parts to existing tracks** or
   **Session View → New Scene**.
2. Select the parts and assign a different MIDI track to each one. The editor
   uses explicit defaults first, then the last successful mapping, then unique
   names. Numbers distinguish
   parts with the same name. Resolve any conflicts manually and check the
   assignments after refreshing.
3. Set the destination and review the batch.

| Destination | What to do | Result |
| --- | --- | --- |
| Arrangement View | Set a shared start offset and click **Create Arrangement Clips**. | The Clips start and end together on the main lanes. |
| Session View | Name the scene and click **Create Scene**. | Live adds a scene at the end of Session View. Each Clip starts at beat 0 and has the same length. |

Switching between **Map parts to existing tracks** and **New Scene** keeps the
current assignments. When you reopen **Send to Live…** in the same draft and
score view, the last successful send restores the destination, selected parts,
track assignments and applicable start offset. Track identity follows renames
and reordering within the active Live Set. Choose a replacement for a missing
track. A cancelled or incomplete send leaves the last successful settings intact.

Both destinations require **MIDI content** permission. Creating a scene also
requires **Track and Set structure**.

#### Send a single part

- Use **Existing Arrangement track** for a single part. Choose a MIDI track, set the start
  offset and click **Create Arrangement Clip** to write to the main lane.
- Use **Existing Take Lane** to send one part to a Take Lane
  on the selected MIDI track. Choose the lane, set the start offset and click
  **Create Take Lane Clip**. Check the track and lane numbers and names during review.
  Adjacent Clips can meet at their boundaries. The main lane and other lanes can hold
  independent material over the same span. In Live, audition the takes and comp the
  sections you want onto the main lane. Choose a lane each time you open the form. Use
  the refresh buttons next to the track and lane selectors to reload either list.
- Use **Empty Session slot** to send one part to an existing scene. Choose the track and
  scene, then click **Create Session Clip**. The Clip starts at its own beat 0 and uses
  the track’s devices and Live’s native loop settings. If the slot changes, select it
  again.

For **Existing Arrangement track** or **Existing Take Lane**, choose a MIDI track
and check **Default track for this part** to save it immediately. Uncheck the box
to clear the default, even if the saved track is unavailable.
Within a draft, all staves of a source part and all parts arranged from it in the full
score share this setting. If the track becomes unavailable, the form shows its last known
name to help you select it again. Changing the default leaves the current selection,
pending reviews and linked Clips intact.

#### Review and check the result

The editor checks the entire batch before writing. An empty range creates a
Clip. If a single MIDI Clip on the main track or Take Lane matches both ends
of the requested range, the review lists its name and the note counts before
and after the edit. **Overwrite** replaces the notes in place and preserves
the Clip’s name, position and playback settings. Identical notes stay untouched.

One confirmation covers the whole batch, including any new Clips. Even with
**Accept Everything**, the editor asks before overwriting an existing Clip.
**Cancel** returns to the form with the track assignments intact. Choose a
Take Lane or empty Session slot again when needed.

For a partial overlap or multiple overlapping Clips, change the start beat or
choose another track. The form keeps the track and Take Lane selected while
they still match. If notes extend outside the requested range, use an empty
range. For a Clip you originally opened
as a score source, use **Linked editing** to update it.

For new Clips in Manual and Low Risk modes, check the destination track and note count for each part.
Then check the start and end offsets in Arrangement View or the position and length of
the new scene. Choose **Apply to Live** to confirm. **Accept Everything**
can create new Clips automatically.

The toolbar shows linked locations and how many are available. Hover over the status to
see tracks, Clips and beat positions. If publishing stops partway through, check what Live
created, then choose **Check Live result**. This check only reads existing results. The
editor links each part to its new Clip once it confirms the result. If a new Clip overlaps
another Clip, resolve the overlap in Live and check again. If Live creates an object but
returns no ID, the result stays unconfirmed.

Once the Clips are ready, turn on **Linked editing** to sync note edits and undo actions
to them. Changes to repeated passages apply to every pass. Sending the same linked
parts again after they are already in sync skips the review and the write. Sending
to an empty range moves the link to the new Clip and keeps the previous take.

When you reopen the draft with the same Live Set active, you can turn linked editing back
on. If you continue the Session in another Live Set, the original Clips remain available
as offline records. Publish to an empty range in the active Set or capture the current
destination from Live, then turn on linked editing.

Play the Clips in Live to hear the instruments on those tracks. The score editor
writes note data to Clips. Use a MIDI file to preserve pedal and other CC events, along with the full tempo
and time signature maps.

When you republish material captured from Live, each note in the new Clip retains its
mute state, probability and velocity deviation. Muted notes stay in the Clip.

### Linked editing

When you read a Clip from Live, the editor initially saves changes on your computer.
Turn on **Live → Linked editing** to sync each completed edit to the source Clip. This
includes entering notes, changing pitch or duration, moving, copying or deleting notes,
and undoing or redoing edits. A single edit across tracks updates only the Clips whose
notes changed and takes one undo step in Live. The local document stores lyrics,
articulations and other notation.

Linked editing preserves the Clip’s playback and loop ranges. To hear notes outside those
ranges, adjust the ranges in Live. If you already have offline edits, compare the notes
before and after, then choose **Sync current changes** or **Continue offline**.

**Read Clip again** updates the selected source in the current draft while preserving
note identities, lyrics and other markings. You can turn linked editing back on after
refreshing. If several targets are available, choose by track, Clip, part and output track.

For published Clips, the editor can read back changes to note timing, duration, pitch
for ordinary pitched notes, attack velocity (integers 1–127), mute state, probability
(0–1) and velocity deviation (−127 to 127). Release velocity (integers 0–127) is
available when Live returns it. The editor can also read back additions and deletions
when it can identify the notes uniquely.

Attack velocity applies to the whole tied group. Release velocity applies to the note
where the sound ends. For transposing instruments, the editor converts pitches using
sounding pitch. A new note can join a chord with the same start and end if the chord
identifies a single staff and voice. It can also go where the original score already
determines a single staff and voice, even in a part containing only measured rests.
Deleting an entire sustained note follows the score’s rules for rests and chord members.
The editor protects lyrics, standalone text and markings that involve other notes.
Velocity-only edits can preserve percussion key assignments and recorded polyphonic
key pressure.

The editor merges each property independently. For example, if you change velocity in
the score and move and lengthen the same note in Live, reading the Clip again keeps the
velocity and splits the note into tied segments to fit the measures and rhythm. In a
project, the editor writes changes back to the original source using the position of the
corresponding occurrence.

When the note count changes, the editor compares each group of old and new notes that
could match one another. Unchanged notes in the group must make it clear which notes
were added or removed. Independent edits with clear matches can still merge. One undo
step reverses all score changes from a single read. The undo and redo histories stay
intact if both sides set the same value or delete the same note, or if Live only
reorders or selects notes.

The editor keeps the current draft and the last confirmed source intact if the two sides
set different values for one property, a deletion conflicts with a local edit, a move
could also be a replacement or a new note’s voice is unclear. The same applies to changes
that involve repeats, cropping or reassignment to output tracks, fall outside the playback
range or exceed what the score can represent exactly. Choose **Capture as new score** to
save the Clip separately.

Muted notes stay in the Live Clip. After unmuting them in Live, read the Clip again to
bring the change into the score. Playback settings belong to the underlying notes in new
scores, imported MusicXML and MIDI files, and captured sources. MusicXML and MXL exports,
part layouts and excerpts can preserve these settings. If recorded values exceed what a
standalone file can represent, export the full score to retain the original data. MIDI
export skips muted notes and writes a fixed attack velocity for each remaining note.

Linked editing pauses if notes in an extended score fall outside the Clip’s confirmed
playback range or if simultaneous unisons need more output tracks. Choose
**Send to Live…** again to create a complete set of new Clips. If a single output exceeds
the note limit, shorten or split the part first. The editor keeps saving the local score
and leaves existing material in Live intact.

Opening the same source again resumes the saved draft. Copies from files, artifacts and
the Material Library each open as separate offline documents.

The toolbar shows local save status and Live sync status separately. You can keep editing
while waiting for Live. Turning off linked editing, switching drafts or closing the window
cancels subsequent syncs. If notes, timing or source locations change in Live, the editor
keeps the local draft and pauses linked editing.

If only some Clips update successfully, the toolbar shows the result. Hover over it for
each track’s status. **Check Live result** reads each source Clip to find out what the
pending operation changed. If the result matches neither the previous state nor the
proposed changes, it stays unconfirmed for further review. Reopen the source Clip to
continue checking. After reopening the window, select the original draft in
**Saved scores** and read its source Clip again to resume the check.

Deleting a linked part and saving turns off linked editing. A sync already in progress
runs to completion. After undoing the deletion, you can turn linked editing back on.
After switching Live Sets, you can still save and export the current draft. Auditioning
uses Live’s own playback controls.

### Full scores and parts

In **Sidebar → Project**, choose the full score or a named part layout. To create a
layout, choose **Score → Layout and display → New part layout…**, give it a name and
select the parts to show. Expand a part to select staves, then expand a staff to select
voices. Selecting the whole staff row includes all its voices. Selecting individual
voices shows only those voices.

Part layouts share the notes in the full score. Edits in any view appear in the others.
Selecting a project source opens its complete score. Selecting a part layout takes you
back to the project view.

To hide a text annotation in a named part layout, click it and choose
**Hide in this layout**. This hides every occurrence of that source text in the layout.
To show the latest text from the source, choose **Score → Select annotation…**, find the
hidden item by text, source and measure, and choose **Restore visibility**. You can
restore visibility even when the current crop temporarily excludes the text. Each change
takes one undo step. The full score and other layouts keep their own visibility settings.
Full-score MusicXML and MXL files preserve the option to restore hidden text. Standalone
part exports include the text visible at export time.

In the **Score** menu, choose **Concert pitch** or **Written pitch**. The window remembers
the choice separately for the full score, each part layout and each source. You can enter
and edit notes in either view. A written D4 for B♭ clarinet appears as C4 in concert
pitch. Instruments that transpose only by octaves, such as piccolo and double bass, keep
their customary written octave.

Switching views preserves the music, selection and undo history. Note edits still affect
the same source and linked Live Clips. When you first open a file, the editor uses the
pitch view declared in the file. Named part layouts default to written pitch. If standard
notation limits the available range, the editor uses concert pitch where it can display
the notes.

Choose **Score → Score information…** to edit the title, subtitle, composers, lyricists
and copyright. The title can span several lines. Enter one composer or lyricist per line.
**Apply** saves the changes as one undoable edit. **Cancel** discards the form changes.
The full score and named part layouts share project information. Switch to a source to
edit its information separately. Page view and PDF, SVG, MusicXML and MXL exports use
the saved information. The original file retains the imported content.

A part layout numbers staves consecutively from the top. Edits still map to the original
staves and voices. For example, if you select only the lower piano staff, it appears as
the first staff in the layout. Notes entered there go to the lower staff in the source.
Switch to the full score to see all the music and review comments.

Open the full score or the original source to add or remove staves or restructure a
whole part. Work in the full score if copying, cutting or editing notation would also
select or change hidden tie segments, chord tones or tuplet members. Deleting the last
selected staff removes its part from that layout. If no parts remain, the editor removes
the layout. Undo restores it.

Viewing or saving part filters leaves existing Live Clips intact. To send the filtered
music to Live, export MIDI and drag it onto a track. **Send to Live…** assigns destinations
to complete parts. For a part with only some staves or voices selected, switch to the full
score or source before publishing. You can still publish any complete parts in the same
layout.

### Pages and layouts

Page preview and export adjust automatic system breaks near the bottom of each page to
avoid leaving a single short measure on the last system. Manual system and page breaks
take priority.

Choose **Score → Layout and display → Layout settings…** to rename the current part layout,
change its parts, staves and voices or delete the layout. The full score and each part
layout have independent settings for paper size, orientation, all four margins, staff
size and system distance. Dimensions are in millimeters. Expand **System and page breaks**
to start a new system or page before a measure in a specific part. **Apply** saves the
changes as one undoable edit. **Cancel** discards the form changes.

Use **Page view** to switch between a continuous score and a paginated preview. For
imported nonstandard paper, the editor shows the original dimensions. Choose a standard
paper size to adjust the page settings. Page preview, PDF and SVG use the paper settings
at the start of each MusicXML page and the odd and even page margins.

To set page 2 to landscape, for example, expand **Individual pages**, click
**Add page override**, enter page number `2`, choose a paper size and **Landscape**,
adjust the margins and click **Apply**. Page numbers start at 1 and count the cover and
blank pages. The form identifies the corresponding page of music. Overrides stay with
their page numbers when the music reflows. Delete the row to restore the defaults.

Staff size and system distance apply to the whole layout. To keep a passage at the start
of a new page, specify its first measure under **System and page breaks**.

To prepare a score for printing and binding, open
**Score → Layout and display → Layout settings… → Page settings**. Select **Cover page**
or set **Blank pages before music** to 0–8 pages. The cover uses the score title,
subtitle, credits and copyright. Blank pages go between the cover and the music. Switch
to **Page view** to preview the result. PDF and SVG include these pages. Continuous view
and measure selections show only the music.

The full score and each part layout store their own cover and blank page settings.
Applying paper size and margins to several layouts at once leaves the other layouts’
covers, blank pages and individual page overrides intact. When you open a standalone
MusicXML or MXL part in Live Smith, the editor selects the layout used for export.

To give dense notes or lyrics more room, open
**Score → Layout and display → Layout settings… → Measure spacing** and click
**Add measure spacing**. Choose a part and measure, then enter a whole percentage from
75% to 300%. Use 100% for normal spacing or 125% to give the measure more room. Reduced
spacing still leaves room for lyrics, chord symbols and other markings. Staves stay
aligned. The final width also depends on the other measures in the system and the paper
width. If several settings apply to the same column or multi-measure rest, the editor
uses the largest value. Delete the row to remove the adjustment.

The full score and each part layout save measure spacing independently. Measure spacing,
page and system breaks, and rest splits follow the music they belong to. Inserting or
deleting time across the score or within a part moves these settings with the original
music. Moving just one voice leaves the part’s layout positions in place.

A meter change may leave a break or split inside a measure, or a source range may
temporarily exclude it. The layout keeps the setting. It reappears when you restore the
measure boundary or extend the source range. To reposition it, select a measure in the
original row. Click × to delete it. Full-score MusicXML and MXL files preserve these
temporarily hidden settings.

In **Layout settings**, expand **Apply page settings to…** and select the full score and
any part layouts to update. The current layout starts selected and you can clear it.
Click **Apply** to save the paper size, orientation, margins, staff size and system
distance independently in each selected layout. You can undo or redo the batch in one step.

Other layouts keep their own part, staff and voice selections, text visibility, system
and page breaks, and multi-measure rests. Copying inherited values also saves a complete
set of page settings. If you imported a nonstandard paper size, choose a standard size
before applying the settings to several layouts.

Under **Layout settings → Multi-measure rests**, turn on **Combine silent measures** to
show consecutive full measures of rest as a single rest with a measure count. The full
score checks all visible staves for silence. Cue notes and markings tied to specific
positions stay visible. Use **Add rest split** to start a separate rest before a chosen
measure.

Click a multi-measure rest or focus it and press Enter or Space to expand it into
individual measures. Use **Score → Layout and display → Expand multi-measure rests** to
toggle between expanded and collapsed rests. Temporary expansion affects only the current
window. File exports use the saved layout.

### Exporting scores

Use **File → Export score → Export measure range…** to save consecutive measures from
the current view as MusicXML, MXL, PDF or SVG. Selecting notes or rests fills in the
measures and parts for you. Adjust them before saving. The range includes every voice,
empty measure and marking in the selected parts.

Choose the first and last measures in score order. If measure numbers repeat, the options
also show their sequence. The full score uses the actual position of each occurrence.
Source view uses the source’s own measures. You can also choose a range from the export
menu in read-only previews of versions and items saved to the Library.

A tied note that crosses a boundary starts again at the beginning of the excerpt or ends
at its close. If a tuplet or another marking needs an endpoint outside the selection,
the editor tells you which measures to include. All four formats use the same standalone
notation for the excerpt.

With a part layout selected, use **File → Export score** to export the current layout
or the full score as MIDI, MusicXML, MXL, PDF or SVG. Part filenames include the score
and layout names, as in `Serenade · Flute.pdf`. When layouts share a name, filenames
use the numbers from the Project sidebar. Excerpt filenames also end with the measure
range.

MusicXML and MXL part files include the selected parts, staves and voices with their
performance and layout data. You can open these files on their own. Full-score MusicXML
and MXL files retain the layouts, project and performance sources from MIDI and Clips.
Reopening them restores the original performance timing, velocities and controller
events. Other notation programs can read the standard notation in the file.

MIDI exports of a part layout retain the timing and velocity of selected notes and the
controller data for the channels in use. Sustained notes that cross hidden passages
split into separate visible segments. Tempo, time signatures and total duration follow
the entire project. Choose **Full score · MIDI** to export all parts.

The four notation formats use the target layout and pitch view in effect when you
click export. **Full score** exports use the full score’s own pitch view even if you
are viewing a part layout or source. Opening an exported MusicXML or MXL file directly
uses the pitch view shown in the file and checks the embedded sources against the
visible notation. A full export can restore the original notation and performances from
MIDI and Clips.

If another program edits the notation, the visible score takes precedence when you
reopen it. Note edits can carry back into the project when they match a single project
source and rendering that source in the project reproduces the edit. **Original file**
returns the imported attachment byte for byte.

When you trim a sustained note, the staff at the start of the excerpt may serve a
different role from the staff at the original attack. The standalone notation uses the
role at the start of the excerpt. A pedal symbol may also trigger the pedal again when
read on its own if the excerpt omits an explicit playback instruction outside the range.
Where separate channels in one part need different pedal states, standalone notation
may lose some of that detail. The editor flags the affected positions. Full-score
MusicXML and MXL files preserve source relationships. Use MIDI for precise performance
exchange.

### Versions and the Material Library

Each edit saves automatically to the current draft. If saving fails, the editor keeps
your work. Choose **Retry save** or export the current score first. To restore the copy
on disk, choose **Reload saved score**. The editor asks for confirmation before discarding
unsaved changes.

**File → Save version** saves the current score as an artifact in its chat. Edit and
save again to create the next version.

In the standalone score editor, select notes, choose
**Edit → Passages → Save selection to Library…** and name the passage. The passage
includes the complete selected notes and rests. Notes tied across measures count as
one event. If you selected an occurrence in the project’s full score, open its source,
check the selection in the original score and name it there. Save one source at a time.
For cropped or repeated occurrences, source view shows the complete original notes.

The passage includes visible text, rehearsal marks, numeric tempo markings and dynamics
within the span of the selected notes and rests. To include a crescendo or diminuendo
hairpin, select the full span from start to end in one voice without gaps. Text hidden
in a named part layout stays in the original score. When you insert the passage, its
markings move with the notes. Ordinary copying and **Paste as cue** carry over only
markings attached to the notes themselves.

To use the passage in another chat, open the destination score, place the cursor where
you want the music and choose **Edit → Passages → Insert passage from Library…**. Search
by passage name. Use the source score title to distinguish entries with the same name.
For untitled scores, the selected part name appears instead. Select an entry to see the
project, Session, time saved and numbers of events and voices.

Expand **Preview passage** for a piano roll at sounding pitch. Filter by source part
and check the staff, voice and relative beat positions to identify the passage. The
earliest saved note or rest starts at beat 1, with each beat equal to a quarter note.
Tied notes appear at their full duration. The preview retains text details for passages
made up entirely of rests, microtonal notes and notes without an assigned MIDI key.

For short passages that can be engraved independently, expand the preview and choose
**Score notation** under **Passage view**. The notation preserves the selected notes’
positions in their original measures, along with rests, key signatures, transpositions
and clefs. You can see original TAB and standard notation together. The **Passage part**
filter applies to both views.

The preview uses the piano roll for passages that exceed the notation preview limit or
for selections that need notes outside the saved passage to determine a tuplet ratio.
For a pickup in one part, other parts may determine where the next measure starts.
Select **All passage parts** to see the notation on their shared timeline.

Once you have checked the passage, click **Insert passage**. In a project, choose the
destination source first. If you have no cursor position, enter the part, measure,
beat, voice and staff in the position form.

Drum notes retain the MIDI channels and keys used in the source performance. If the
same drum uses different keys on different beats, each attack keeps its own key. If a
single written event uses different channels or keys on different passes of a repeat,
first select a passage with one mapping per event.

For a passage with multiple voices, assign a destination voice for each row. If the
instruments are incompatible, choose a destination instrument when prompted. Insertion
overwrites the destination range by default. With insert mode enabled for note entry,
the editor shifts the music forward according to the selected scope. One undo step
restores the entire passage edit.

The Material Library in chat also lets you expand passage previews, search and delete
passages. The destination score keeps its own copy of the notes you insert. The
original imported files stay with the source score.

Saving an unchanged score reuses the existing version. Choose **Save to Library** to
keep the current version for use in other chats. Opening the editor from an artifact
card creates a working copy of the selected version. Resume an edited draft from
**Saved scores**. In the Material Library, **Edit in this chat** creates a copy in the
current chat before opening the editor.

Both **Artifacts** and the **Material Library** in chat let you view and export the
complete score. For scores with imported files, choose **Original file** from the export
menu to retrieve the file as imported. Items saved to the Library and their original
files remain available after you delete the source chat. Removing an item from the
Library leaves copies in other chats intact.

In chat, you can ask the AI to write standard notation or six-line tablature. Choose
**Continue creating** on a score artifact to let the AI read that version’s voices,
notes and annotations and save a revised version. Your own drafts and existing versions
stay separate.

Generation tools can embed the same editor. Opening a tool’s current MIDI input or a
run result creates an independent score copy. Later runs preserve edits to that score.
Tools can offer access to saved scores so you can resume editing after closing the
window. In the embedded editor, **File → Save version** saves the score as a chat
artifact. The export menu provides the complete files.

### Repeats and performance data

The export menu offers MIDI, MusicXML, MXL, SVG and PDF. The notation formats preserve
the full document’s title, credits and supported markings. For MIDI, Clip and MusicXML
sources, playback follows the score’s standard repeats, alternate endings, D.C., D.S.,
Segno, Coda, Fine, tempo and explicit pedal and instrument settings.

MIDI and Clip sources retain the original note start and end times, attack velocities
and release velocities. Explicit `dynamics` values on MusicXML `sound` or `note` elements
set the output velocity as a percentage of forte, where forte is 90. Notes that come
solely from XML default to velocity 80. Source records and original files stay intact.
MusicXML preserves symbolic dynamics and other notation.

By default, a grace-note group with no time allocation borrows one eighth of the next
note’s duration, up to half a quarter note. Expanding repeats preserves any trailing
rests that playback reaches. A linear performance from a MIDI file retains the original
file’s end time.

A MIDI file uses one time signature track for the whole score. Export reports a conflict
if different source time signatures apply at the same time. Linked editing places notes
on a shared timeline while preserving the written time signatures in each part.

For navigation, Live Smith reads standard MusicXML `sound` attributes. It supports named
targets, offsets within measures and explicit passes set by `time-only`. Repeats play
twice in total by default. After a D.C. or D.S. jump, playback normally goes through
each local repeat once, taking its final ending. Set `after-jump="yes"` to play the
local repeat again.

Fine takes effect after its associated return jump. A standalone Fine ends playback
when reached. ToCoda normally takes effect on the second pass through the corresponding
return region. Use `time-only` to specify the pass. Nested repeats count their passes
independently. Text and display symbols alone remain part of the notation.

A numeric Fine adjusts the duration of the last explicit note or rest in its part.
If several start positions are possible, export identifies the part, measure and beat.
Fine ends playback and leaves out any later source events that playback never reaches.
A natural ending keeps all reachable events at the end of the source.

Export reports a conflict if controls you add and controls in the source set mutually
exclusive states on the same port and channel at the same instant. It also reports
conflicting tempos or time signatures within the active range.

When melodic notes of the same pitch overlap, the editor assigns them to free MIDI
channels on the same port, preserving each note’s duration and the instrument, pedal
and controller settings in effect. Original MIDI notes keep their channels. Export
reports overlapping percussion notes or a shortage of available channels.

When you reassign a recorded performance to another instrument, the editor checks the
full score and the affected part layouts. It keeps the previous version if the new
routing would prevent a note from starting or ending independently, or assign conflicting
sounds to one channel at the same time. Try another instrument, channel or position.

Live Clips created from a score include the full performance with repeats expanded.
Note edits sync to every pass. For Clips captured from Live, the editor uses each
bound note’s complete source identity to write it back once. If a new XML note plays
more than once or the source of a complete tied note is ambiguous, choose
**Send to Live…** to create new tracks with the expanded performance, or export MIDI.

## Audio services

Configure named audio accounts under **Settings → Extensions → Audio services**.
Enable a connection to make its supported tools available in chat. To run a tool
directly, open **Session → Tools**, expand the tool and choose **Open controls**.
Its form exposes the connection's supported inputs and uses its saved account
and model settings. **Run tool** calls the audio service directly. **Stop**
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

If **SunoAPI** shows **Needs setup** after upgrading, follow the
[connection setup steps](MODEL_PROVIDERS.md#suno-through-a-third-party-api)
to enter your service address and key.

Audio services start disabled and use their own account allowances. Generation
sends the description to the selected service. Separation uploads the chosen audio. Saved results belong to the active Session and can be previewed,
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
**Session → Skills**. For one request, type `$` and choose a Skill by name.
The composer inserts its `$skill-id`.
Skills do not grant additional permissions or tools.

**Settings → Agent → Custom Instructions** stores standing creative, workflow
and tool preferences across Sessions. Use the current request for task-specific
directions.

## Plugins and MCP connections

### Local MCP server

Open **Settings → Extensions → MCP → External clients**.

- **Codex or Claude Code**. Install the client's CLI, choose **Connect** and
  confirm. Live Smith starts the local service, adds `live-smith` to the
  client's user settings and creates a separate Session. Open the client or
  reload its MCP servers. **Connection verified** means the client has
  successfully requested tools since the service started.
- **Other clients**. Choose **Other clients**, enter a name and select an
  active Session or **New external tools Session**. Choose **Create access
  credential** and **Copy configuration**. The client needs Streamable HTTP
  and an Authorization header with a Bearer token. Store the configuration
  privately. The credential appears once. **Rotate credential** replaces it.

New Sessions use all edit scopes and Manual approval. Switching Sessions in chat
keeps the binding intact. Ask the client to call `livesmith_get_context` to check
the Session, edit scope and approval policy. After restarting the Extension or
changing Sets, choose **Authorize this Set** to bind the existing client to a new
Session. **Revoke access** stops unfinished operations and invalidates the
credential. Remove the `live-smith` entry in the client to remove its configuration.

**Service settings** controls the listener and port. The default address is
`http://127.0.0.1:17853/mcp`. If the port changes, update manual clients.
For Codex and Claude Code, revoke access, remove the old entry in the client
and connect again. Live Smith preserves existing entries with different settings.

The tool list includes the enabled Live, Artifact, audio service, Plugin and external
MCP tools. Clients can call these tools independently of the internal model Profile.
Audio services and Plugins continue to use their existing connection permissions and
quotas.

The service sends a tool list change notification when you enable or disable a Plugin
or when connections or permissions change. Clients can then fetch the list again.
Clients that cache a fixed list need to reconnect to discover new tools. Routine
progress and history updates leave the list unchanged. Every call checks the current
tool status and permissions.

Submit the complete plan for Live changes through `apply_live_actions`. Manual, Low Risk
and Accept Everything follow their usual approval rules. Every mode checks the edit
scope, runs preflight checks and verifies the current state again just before execution.
When approval is required, the system browser opens the relevant Session. Review the
changes in the **Apply** preview and decide whether to proceed. If you close the browser,
the request stays in the Session for you to review later.

Calls that require approval or take longer to run return an operation ID. Pass the ID
to `livesmith_get_operation` to check the result, or omit it to see the 20 most recent
operations. Use `livesmith_cancel_operation` to stop further work. Accepted operations
remain on record after the client disconnects. When you reconnect, check the records
before making further calls.

After a host restart, unfinished operations appear as **Interrupted**. Use the existing
recovery tools to check audio jobs. The history keeps completed Live steps and records
of partial failures. For Live changes with unconfirmed results, first inspect the Set
again with `inspect_live_set`. Then use `resolve_live_recovery` and confirm the recovery
decision in the interface before submitting more changes.

Access resources at `livesmith://sessions/<sessionId>/artifacts/<kind>/<id>`.
For larger resources, the service returns a download URL on the same server. Use the
same Bearer credential for the download. Submit new files to the upload endpoint
returned by `livesmith_get_context`. To use an audio attachment as a tool source, pass
`{"kind":"session_audio_attachment","attachmentId":"..."}`.

Uploads and reads follow the Session’s file format, size and integrity checks. External
uploads appear in the corresponding operation record. Chat messages use the attachments
you explicitly select.

An external client credential grants access to tools and resources in its assigned
Session. The service listens only on the local loopback address. Project identity
follows the lifecycle of the Extension and SDK. Stop external operations before
switching projects. After switching, restart the Extension and authorize the client for
the current project. See [Interface and browser settings](#interface-preferences) for
the steps. Manage Profile sign-in, connection settings and approval policies in the
Live Smith interface.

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
services** manages audio accounts; **MCP → External tools** manages direct server connections. Under **Plugin servers**,
expand a server to review its address or launch settings, manage permissions and
add a connection. One source can have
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
composer, including while a response is running. **Add to the current task**
sends the message and its files at the next opportunity. **Queue until the reply
ends** keeps them together for a new request after the current response.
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
Attachment changes affect the next draft. Files already submitted stay with their request.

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

Choose **Settings → App → Interface language** to use **English**, **Simplified Chinese**, or follow the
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
keeps the current view. [Message and brief drafts](#saved-context-and-drafts)
reopen with the Session. Queued follow-ups and edits to previously sent
messages belong to the current page and expire when it closes.
Once all work finishes, Live Smith holds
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

In **Settings → App → Conversation & Display**, use **Messages sent during a reply**
to choose how to handle follow-ups. **Show context usage** controls the indicator
in the composer.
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
[backup and restore](DEVELOPMENT.md#backup-and-restore) to move the full data directory.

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
