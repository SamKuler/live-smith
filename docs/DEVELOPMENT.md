# Live Smith Development Guide

[Home](../README.md) · [User guide](USER_GUIDE.md) · [Model connections](MODEL_PROVIDERS.md) · **Development** · [Architecture](ARCHITECTURE.md)

[Prerequisites](#prerequisites) · [Run from source](#install-and-run) · [Verify](#verification) · [Package](#packaging) · [Local data](#development-data) · [Backup and restore](#backup-and-restore)

Use this guide to work on the extension. For a published `.ablx`, follow
[release installation](../README.md#getting-started). Before contributing,
read the [repository guidelines](../AGENTS.md).

## Prerequisites

- Node.js 24.14.1 or newer.
- Ableton Live 12 Suite Beta 12.4.15b5 or a later build with Extensions support.
- Ableton Extensions SDK and CLI `1.0.0-beta.2`.
- `unzip` on `PATH` for package verification.

Place the SDK and CLI archives in `extensions-sdk-1/` before installing
dependencies. See the [SDK setup guide](../extensions-sdk-1/README.md) for the
download link and exact filenames used by [package.json](../package.json).
Keep the SDK archives, source, examples, documentation and license copy local.

## Install and run

Enable **Settings → Extensions → Developer Mode** in Live to let the CLI run
the Extension Host. Turn it off again to test the installed `.ablx`.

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
reference. See [native file retention](ARCHITECTURE.md#native-file-drag-and-drop).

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

[Host checks](#host-checks) · [Native file drags](#native-windows-and-file-drag-and-drop) · [MIDI tools](#testing-interactive-midi-tools) · [Embedded editor](#embedding-the-score-editor) · [Score editor](#testing-the-score-editor) · [Batch publishing](#testing-batch-publishing-in-live) · [MCP](#testing-the-mcp-server) · [Audio](#audio-service-verification) · [Plugins](#plugin-compatibility-and-author-testing)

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

### Native windows and file drag and drop

Automated tests cover window startup, cancellation and fallback during startup, the
protocol for dragging files out of the window, the lifetime of file copies, and chat
card interactions.

In Ableton Live on macOS, open the native chat window as described in the
[user guide](USER_GUIDE.md#dragging-files-on-macos). Drag a local MIDI file and a local
audio file from their cards to the corresponding tracks. Check that each creates a usable
Clip in Live. Close the chat window and verify that the Live Set can still read the
referenced audio. With an unsaved draft open, try closing the window, cancel at the
confirmation prompt, and check that you can still edit the draft. AppKit and Live handle
the drop itself, so verify it in the host.

### Testing interactive MIDI tools

`src/tools/author-contract.ts` is the common entry point for the model's tool authoring
prompt and the window SDK types. `generate({ input, parameters, seed, timing })`
synchronously returns a JSON snapshot of notes and beat positions. Every algorithm
request must include `timing`. For transformations, `timing.ticksPerQuarterNote` uses the
source PPQN. Generators without input use 960.

The algorithm and the author's HTML run separately. The author page reads state and
requests actions through `window.LiveSmithTool`. Use `savePreset(name)` to create a preset
or `savePreset(name, id)` to update an existing preset at the current revision.

The author page preloads `src/ui/styles/tool-author.css` for Live Smith fonts, colors,
spacing, and basic control styles. Use `.tool-fields` on a container for a group of
controls, `.tool-field` on labels stacked above their controls, and `aria-pressed` for
toggle button states. CSS in the author's HTML can override the defaults. Custom
interfaces can also use SVG, Canvas, and animation. The window provides the shared note
preview and controls for versions, MIDI input, presets, and the seed. It also handles
running the tool, saving, and exporting.
The author page handles tool parameters and interactions specific to the tool.

Call `LiveSmithTool.ui.mountMidiPreview(target, options?)` to place the shared MIDI
preview in the author page's layout. The `target` must already be connected to the
current author document's light DOM. The returned object exposes a read-only
`element: HTMLElement` and a `dispose(): void` method. The `element` is the component's
root node. The preview follows the tool state and UI language automatically. It supports
switching between input and result, zooming, navigating to a position, and fitting the
entire piece in view. Comparisons use the `input` snapshot stored with the result.
Each mounted preview has its own view state. Calling `dispose()` multiple times is safe.
Removing the component from the DOM also releases its subscriptions.

The type of `options` is
`{ view?: 'piano-roll' | 'guitar-fretboard' | 'guitar-tab' | 'staff' }`.
The piano roll is the default. Users can switch views at any time within the component.
The guitar fretboard uses exact beat positions from the original MIDI for selecting a
beat and navigating to the previous or next note. Guitar tablature uses OSMD to display
strings, frets, and rhythm, with automatic system and page breaks.

Both guitar views use the same deterministic reference fingering for a six-string
guitar in standard tuning. The open strings from 1 to 6 have MIDI pitches of 64, 59, 55,
50, 45, and 40, respectively. Frets range from 0 to 24. The mapping reserves a string for
the duration of each note. The views flag notes that fall outside the range or have no
available string. The reference fingering shows how pitches map to string positions.
Players still need to assess hand position and reach. Both views preserve the original
MIDI notes and timing.

The `staff` and `guitar-tab` views show read-only notation for one selected source part.
If **All** is selected, entering either view selects the first part. **All** stays
disabled in notation views. Leaving notation restores the previous selection. The tool
keeps separate part selections for the original input and the result.

The preview groups the score into segments of 8 measures. Dense segments
split across pages according to an event budget. OSMD wraps systems to fit the window
width. The viewport scrolls vertically and has a maximum height of 640px. Standard
notation supports up to 4 rhythmically independent voices per staff. Tablature supports
up to 6 on a single staff. Notes with identical start and end times form a chord.
If quantization makes distinct notes on the same string overlap, projection returns an
error and suggests a finer grid or standard notation. It preserves the original
fingering and all notes.

The notation grid can be set to automatic, 1/16, 1/32, or triplets. Quantization applies
to previews and exports. The original MIDI retains its exact timing. Notation follows
time signature changes in the source and defaults to 4/4. Supported denominators are
1, 2, 4, 8, 16, and 32. If the current grid cannot represent a time signature boundary,
the preview displays an error and lets the user switch grids.

`MidiNotationTiming` carries the source PPQN and time signatures. Both the input and
result objects in the tool SDK expose `midiFile`, which contains `version: 1`,
`ticksPerQuarterNote`, and `globalEvents`. When the window has no input selected, the
state's `input` is `null`. The modules in
`src/score/projection/{score,rhythm,voices,musicxml,guitar}.ts` handle notation
projection within these limits. `midi-notation-view.ts` uses OpenSheetMusicDisplay to
lay out MusicXML.

Both notation views share an export menu for PDF, SVG, MusicXML, and MXL. Exports
include all measures of the selected source part from the current input or result.
PDF produces A4 portrait pages with black vector graphics on a white background.
SVG stacks those pages vertically in a standalone document. MusicXML stores the
notation as UTF-8, and MXL compresses the same content. Exports are limited to 1024
source measures, a combined total of 65536 notation events and noteheads, and a file
size of 32 MiB. Exceeding any limit returns an error.

`notation/export.ts` loads jsPDF and svg2pdf.js on demand. In a trusted top-level native
window, `notation/save-file.ts` uses the `NSSavePanel` bridge to save files. In a browser,
it starts a download. The embedded SDK sends a request ID and the selected `side`,
`part`, `format`, and `grid`. The parent document's `tool-score-export.ts` resolves those
selections against its own state and performs the export. When the component is
destroyed, it calls `cancelScoreExport` with the RPC `requestId` to stop generation and
saving in the parent document. Reloading and `pagehide` also cancel exports. See the
[architecture guide](ARCHITECTURE.md) for implementation details.

```js
const preview = LiveSmithTool.ui.mountMidiPreview(document.getElementById("preview"));
// Release the component when the page is done with this preview.
preview.dispose();
```

The window hides its default preview while any embedded preview is mounted. It restores
the default when all embedded previews are removed or the author page reloads.

Use standard HTML controls and the injected styles for common forms. The
`createMidiPreview` function in `midi-preview.ts` provides all four views for inline MIDI
in chat, artifact details, the library, and tool previews. Both the host and the author
SDK use `tool-midi-preview.ts` to bind the preview to the tool's original input and
result. Component styles come from `styles/components/midi-preview.css`. The views share
theme tokens and localization. Operation previews and artifact diffs continue to use
the piano roll to show before and after layers.

DOM tests cover coordinate ranges, zooming, and navigation. To verify playback, save
the MIDI, import it or drag it into Live, and check the instruments and effects on the
destination track. The [architecture guide](ARCHITECTURE.md#interactive-midi-tools)
describes isolation, parameter handling, and persistence in detail.

Local tests cover the standalone runner, real SQLite storage, model tool calls, browser
scripts, and the restricted message bridge. `tests/ui/tools/fixtures/` includes test
definitions for a step-sequenced drum machine, a chord generator, and a MIDI
transformer. Check window layout in a real browser. Use Ableton Live on macOS to test
native window closing and dragging MIDI out of the window. Use a test Session for
window tests and prepare a separate test Live Set before dragging files into Live.

### Embedding the score editor

`LiveSmithTool.ui.mountScoreEditor(target, { source, fresh? })` reuses the standalone
window's score workspace and its selection, note entry, undo, and export controls.
The target must already be connected to the author document's light DOM.
Use one of four forms of `source` to identify the exact content to open.

- `{ kind: 'score-artifact', artifactRef }` opens a score version in the current Session.
- `{ kind: 'score-draft', draftId }` opens a saved draft in the current Session.
- `{ kind: 'midi-input', artifactRef }` opens the tool's selected MIDI input.
- `{ kind: 'midi-result', resultId }` opens the result of the current tool run.

For a MIDI source, the editor reads the entire file and creates an independent working
copy. Opening the same source restores the existing copy by default. Set `fresh: true`
to capture the MIDI source again. Running the tool again keeps the open score draft.
`LiveSmithTool.ui.listScoreDrafts()` lists saved MIDI working copies for the current
tool family in the current Session. Use it to reopen a draft after the window closes.

```js
const toolState = await LiveSmithTool.ready();
const editor = LiveSmithTool.ui.mountScoreEditor(document.getElementById('score'), {
  source: { kind: 'midi-input', artifactRef: toolState.input.ref.id },
});
await editor.ready();
const state = editor.getState();
await editor.saveVersion(state.workspace.document.revision);
```

In a project with multiple sources, `state.workspace.sources` lists each source's `id`
and title. Call `editor.getSourceView(sourceId, expectedRevision)` to read the score XML
for that source. Pass note or annotation IDs from the XML to
`editor.edit(edits, expectedRevision, sourceId)`. Use `state.workspace.document.revision`
for the revision. Undo applies to the entire project. Each mounted editor can display a
different source.

Use `editor.getView(expectedRevision, { sourceId, layoutId, pitchView })` to read the
full score, a named part layout, or a source in a specific pitch view. Supply either
`sourceId` or `layoutId`, or omit both for the full score. Set `pitchView` to `written` or
`concert`. The returned document's `pitchView` tells you how to interpret pitches in the
XML. Submit changes with
`editor.edit(edits, expectedRevision, sourceId, view.pitchView, layoutId)`, using the
same source or layout you read.

By default, a leaf score or source uses its native pitch representation. A project's
full score and named part layouts prefer written pitch. If standard notation cannot
represent the visible range in written pitch, the editor returns concert pitch when
possible. Edits use the same defaults unless you specify the pitch view explicitly.
Only the caller receives the query result. Each component keeps its own view settings.

To edit music or review comments in a named part layout, build commands with the
layout's displayed staff numbers and visible IDs. Call
`editor.edit(edits, expectedRevision, undefined, view.pitchView, layoutId)`.
For full score edits, omit the source and layout arguments.

#### Reading parts and staves

`editor.getStaffTuning(position, expectedRevision, { sourceId, layoutId, pitchView })`
reads the tuning at a specific beat on a staff. The `position` contains a `partId`, a
zero-based `measureIndex`, an exact fractional `offset` in quarter notes, and a one-based
`staff` number. The result includes the actual `documentRevision`, `pitchView`, the
displayed `position`, the native `source.position`, the string count, and the capo
setting. For each string it reports the open note name before applying the capo, the
effective open-string pitch, and `declaredHere`. String numbering starts at `1` at the
top of the staff. Unknown values are `null`. Reading the tuning leaves the component's
current view and the draft unchanged.

To change the tuning, use `set-staff-tuning` with `position` and the optional fields
`strings: [{ string, pitch }]` and `capo`. The `pitch` uses `WrittenPitch` to represent the
actual open-string pitch before applying the capo. Both pitch views use the same value.
Omit a field to keep its current value, pass `null` to remove its local declaration at
this beat, or set `capo: 0` to explicitly turn off the capo.

Use coordinates and `edit` arguments from the same view for tuning commands.

| Editing view | Command `position` | Call |
| --- | --- | --- |
| Full score | `tuning.position` | `editor.edit(edits, tuning.documentRevision, undefined, tuning.pitchView)` |
| Named part layout | `tuning.position` | `editor.edit(edits, tuning.documentRevision, undefined, tuning.pitchView, layoutId)` |
| Native project source | `tuning.source.position` | `editor.edit(edits, tuning.documentRevision, tuning.source.sourceId, tuning.pitchView)` |

Chat and MCP read tuning through the `staff-tuning` page of `inspect_score_artifact` and
use the same coordinate rules to save a new version with `save_score_artifact`.

Pass `{type:'set-note-playback', noteId, muted, probability, velocityDeviation}` to
`editor.edit` to change playback settings for the entire sustained note. Supply at least
one playback field. Omitted fields retain their values. Pass `null` to clear the
author's override for a field and restore its recorded or default value. The `muted`
field is a boolean. Probability ranges from 0 to 1 and velocity deviation from −127 to
127. Both accept finite fractional values. The editor stores explicit values of
`false`, `1`, and `0` separately from inherited values. In chat and MCP, the `notes` page
of `inspect_score_artifact` reports the three effective values where known and
`unavailable` for each unknown field. `save_score_artifact` accepts the same command
and applies it within the current revision and source scope.

`editor.getStaffRole(position, expectedRevision, { sourceId, layoutId, pitchView })`
reads the effective MusicXML staff role at the same staff coordinates. It returns
`documentRevision`, `pitchView`, the displayed `position`, and the native `source`.
The `role` can be `regular`, `alternate`, `cue`, `editorial`, or `ossia`. Unknown or
conflicting imported values yield `null`. The default in the absence of a declaration
is `regular`. The boolean `declaredHere` indicates whether the native beat position has a
local declaration. Select the view with `sourceId` or `layoutId`.

Use `set-staff-role` with `position: inspection.source.position` and `role`. Set the role
to `regular`, `alternate`, or `ossia`, or pass `null` to clear the local declaration at
this beat and restore inheritance. Use `alternate` for a parallel notation of the
preceding staff in the same part. Submit the command with
`editor.edit(edits, inspection.documentRevision, inspection.source.sourceId, inspection.pitchView)`.
In a project, use the native source ID returned by the query. The change applies to
every occurrence of that source.

With `role: 'ossia'`, the optional integer `size` specifies a percentage of standard staff
height, from 50 to 100, with a default of 75. For an ossia staff, `editor.getStaffRole`
returns the effective `size`. At an instrument change, it also returns the `presetId` and
`label` of `instrumentChange`.

`set-instrument-change` takes the same native `position` and an instrument `presetId`.
An optional `label` specifies a printed marking of 1–120 characters. The allowed
`presetId` values come from the built-in catalog of pitched single-staff presets with
MIDI patches, including `trumpet-bb`, `bass-clarinet-bb`, and `baritone-saxophone`.
To remove a change, pass only the position and `presetId: null`. Instrument changes
apply to single-staff parts in standalone scores or project sources. The editor
preserves concert pitch and updates written pitch and the playback sound. General text
and clef operations keep all elements of the instrument change linked.

#### Layouts and markings

A layout's `frontMatter` is independent of its paper settings. Submit the complete
layout with `set-layout` and include `frontMatter: { cover: true, blankPages: 1 }` to
leave one blank page after the cover. Either field can be used on its own. The
`blankPages` field accepts integers from 1 to 8. Remove a field to clear that setting
and omit `frontMatter` when both fields are gone. Paginated previews and full PDF and
SVG exports use the selected layout. Exports of selected measures include only the
score body. Native source views are independent of layouts.

`pageOverrides` stores individual page settings by physical page number. Each entry
contains a unique positive integer `pageNumber`, `paper`, `orientation`, and `margins`
in millimeters. For example, set page 2 to landscape A4 with
`{pageNumber: 2, paper: 'a4', orientation: 'landscape', margins: {top: 15, right: 15, bottom: 15, left: 25}}`.

The cover and blank pages count toward page numbers. All pages use the layout's
staff height and system spacing. Omit `pageOverrides` after removing the last entry.

To adjust the second measure of P1, use `set-layout` and include
`measureSpacing: [{ partId: 'P1', measureIndex: 1, percent: 150 }]` in the layout.
The percentage must be an integer from 75 to 300, with 100 for normal spacing. When
reading the layout, `layout.measureSpacing` holds persistent positions and percentages,
and `positions.measureSpacing` provides the current measure coordinates. Keep the
entry's `target` when updating it. Delete the entry to clear its setting. The current
view includes only visible positions. In a cropped range, measure indexes start again
at zero.

Use `insert-annotation` and `update-annotation` to specify print offsets for `words`,
`rehearsal`, `dynamics`, `tempo`, `harmony`, and `figured-bass`. You can also update the
offset of an existing `lyric`. Positive `relativeX` moves right and positive `relativeY`
moves up, in tenths of a staff space. The first item positions a group of words or
dynamics. Pass `chordIndex` when updating a chord. The offset applies to the entire
chord symbol. Check `editableFields` for the axes you can change. In an update, omit
an axis to keep its current value, set it to `0` for an explicit zero offset, or pass
`null` to remove its offset attribute. Use project section commands to manage project
sections.

In the embedded editor, `getMidiControls({}, expectedRevision)` reads the editable
tracks and current page of events. For projects, pass `{sourceId}` as the third
argument. When selecting a part track with `notation: true`, use its `groupId`,
`trackId`, and a channel number from `channels`. Write positions use 960 PPQ and range
from 0 to `endTick`. Imported MIDI uses the track's own `ticksPerQuarterNote`.
Submit `insert-midi-control`, `update-midi-control`, and `remove-midi-control` to `edit`
in a separate batch. Use the original `eventId` for updates and removals. Specify
`beforeEventId` to order events at the same beat.

#### Voices and arrangements

The `noteIds` for `set-beaming` can span consecutive measures and multiple staves.
Select all notes at consecutive rhythmic positions in one written voice of a single
part. Include any existing beam groups in full. The supported values of
`change.kind` are `group`, `auto`, `split-primary`, and `split-secondary`. When breaking a
primary or secondary beam, use `change.beforeNoteId` to identify the first note of the
new group. Note IDs distinguish identical beat positions in different measures.

Both `split-voices` and `merge-voices` take `noteIds`. Selecting one notehead includes
the entire chord. When splitting, you can pass `voices` to name the voices from highest
to lowest. Supply enough names for the largest number of notes that start at the
same time. When merging, use `voice` to specify the destination voice.
The default is `"1"`. The returned `edit.selection` contains the resulting note IDs for
use in the next edit. If a selection spans a crop boundary or repeat, use the source
note IDs with the corresponding `sourceId`.

Cross-staff commands also use `noteIds` and `edit.selection`. Keep the selection within
a single part. Staff numbering starts at 1. For example, to split piano notes across
two staves, submit
`{type: 'split-staves', noteIds, upperStaff: 1, lowerStaff: 2, splitPitch: 60}`.
The `splitPitch` threshold is an integer from 1 to 127. The editor compares concert
pitches and places notes at or above the threshold on the upper staff. Set
`upperVoice` and `lowerVoice` to specify the voices. Both default to `"1"`.

To merge notes, select them from at least two staves and submit
`{type: 'merge-staves', noteIds, staff: 1, voice: '1'}`. The default `voice` is `"1"`.
The destination staff must exist in the passage. The entire batch rolls back if a
change would overwrite destination notes, break tuplets, or alter the routing of
recorded controls.

Project views may include a `sourceFingerings` map keyed by displayed note ID. Each
value has the form `{ sourceId, localNoteId, measureIndex, staff }`. The map identifies
sustained notes whose fingering cannot be represented at the crop boundary. The view
shows their source fingering in parentheses. The `measureIndex` is the zero-based
source measure index, and `staff` is the one-based staff number.

Use this map for display and to locate the original note. For string and fret edits,
submit the currently visible ID. The host maps it in the context of the occurrence.
After reading the source, use its `localNoteId` and `sourceId` to edit the original
note onset. The map omits ordinary notes. Source views omit the map entirely.

`state.workspace.occurrences` lists each occurrence's `id`, `sourceId`, and `at`, plus
the optional fields `laneId`, `sourceStart`, and `sourceEnd`. To set the starting beat
in the full score, call
`editor.edit([{ type: "move-occurrence", occurrenceId, at: "5/2" }], revision)`.

Use `place-occurrence` with `sourceId` and `at` to place a source once. Include
`laneId: original.laneId ?? original.id` to use the original staff.
Use `set-occurrence-window` with `occurrenceId` and two exact source playback positions
to set the half-open interval `[sourceStart, sourceEnd)`. Pass `null` for both endpoints
to restore the full source. The `place-occurrence` command also accepts a pair of
source endpoints.

To repeat an existing occurrence exactly, pass the same `sourceId` and
`repeatOf: occurrenceId`. Omit the source endpoints and loop fields to preserve the
control events at the end of each pass through the original occurrence. To remove an
occurrence, use `remove-occurrence` with `occurrenceId`. Submit arrangement commands in
a separate batch. Chat tools retrieve the same IDs from the `occurrences` page of
`inspect_score_artifact`.

The project's full score supports the following arrangement commands. Beat positions
are strings that count quarter notes from zero and may contain fractions. Use the
current project revision for the whole batch and omit both `sourceId` and the named
part's `layoutId`.

- `{ type: "copy-project-range", start: "2", end: "8", at: "16" }` copies the
  occurrences on each staff in the project range `[2,8)` to beat 16. The copies share
  their sources with the originals for linked editing. If the destination conflicts
  with existing occurrences, the entire batch rolls back.
- `{ type: "split-occurrence", occurrenceId, at: "9/2" }` splits the occurrence at
  project beat 4.5. The first segment keeps the original ID. The second gets a new ID.
- `{ type: "join-occurrences", firstId, secondId }` joins adjacent occurrences in
  playback order if they share a source and staff and can form a single interval or
  loop. The workspace's `occurrences[].joinNext` gives the ID of the next occurrence
  eligible for joining. The joined occurrence keeps the first ID.

After editing, read the new IDs from the returned `workspace.occurrences`. The model
and MCP use `inspect_score_artifact` to read `occurrences` and `documentRevision` again.

To create a standalone movement, read the source measures from the `movement-bars` page
of `inspect_score_artifact`. Each entry's `label` is its printed measure number, and
`index` is its zero-based position in written order. Projects require a `sourceId`.
Pass `label` and `movement` to `save_score_artifact` to create a new score artifact.
If a version has already been selected for further editing in the current turn, the
save operation accepts edits only to that version.

- To extract a movement, use `movement: { artifactRef, expectedRevision, first, last }`.
  Both indexes are inclusive. Set `expectedRevision` to the artifact's
  `documentRevision`.
- To combine movements, use
  `movement: { artifactRef, expectedRevision, append: { artifactRef, expectedRevision } }`.
  Specify each artifact's version separately. For a project source, include `sourceId`
  in the corresponding object. Joining movements uses each source score in full.

#### Edit commands and revisions

Check that the source is available before mounting the editor. The returned handle
provides `ready`, `getState`, `onStateChange`, `getView`, `getSourceView`,
`getStaffTuning`, `getStaffRole`, `edit`, `history`, `save`, `reload`, `saveVersion`,
`export` and an idempotent `dispose`. Submit a `ScoreOwnerEdit[]` with
`expectedRevision` to commit the entire batch atomically. `history` accepts `undo` or
`redo`. The document in the editor state exposes an editable MusicXML view. The host
retains the complete performance source.

`set-cue` takes `noteId` and `enabled` and applies to the entire sustained note, including
all tied segments. Submit a multi-selection as one batch of commands. `ScoreNote.cue`
derives from the canonical XML. The playback projection preserves independent control
events, and both the source backing data and the original file remain intact.

`set-part-name` and `set-part-abbreviation` edit plain text by part ID. The latter
accepts `null` to remove the abbreviation. If the target has a global formatted display,
pass `resetDisplay: true` to remove the display override for that field.

`reorder-parts` requires every part ID in `partIds` and preserves part group membership.
`delete-part` takes a `partId` and removes the part and its performance bindings. At
least one part must remain after each command. A batch can add a part before deleting
another. Retained score-wide controls move with the score structure.

`add-staff` takes `partId`, a one-based `referenceStaff`, `side: "above" | "below"`
and an optional `clef: {clef, octaveChange?}`. The new staff inherits the effective
initial settings of the reference staff and takes the regular role. Omit the clef to
keep a native clef such as TAB or percussion. `delete-staff` takes `partId` and a
one-based `staff`. Each effective context must retain at least one staff. In a project,
specify `sourceId` and use the source's native part ID. Each command in a batch uses
the staff numbers in effect after the preceding command.

For structural edits, the result lists `staffChanges` in execution order. Each entry
has the form `{type: "add" | "delete", partId, staff}`. The staff number is the new
number after an addition or the old number before a deletion. The window, tools and
workspace accept partial edit feedback. Only an explicit `selection` replaces the
selection. Otherwise, the selection follows the IDs of surviving objects. The returned
`cursor` already refers to the final candidate document. Apply the structural mapping
to old numeric positions only, leaving the returned cursor as is. All changes share
one save, undo and redo history.

`insert-measures` selects the reference staff with `partId`, `staff` and an optional
`voice`. `beforeMeasureIndex` identifies an original measure boundary in the reference
part. A value equal to the measure count selects that part's final right barline.
Omit the index to append measures at the end of the entire score. The optional `count`
defaults to 1. In free meter, set `durationBeats` to the length of each measure in
quarter notes.

`create-tuplet` takes `position`, `actual`, `normal` and `unit` (`WrittenDuration`).
It creates a complete tuplet of placeholder rests and returns `tupletSelection` and
the first input cursor. Fill the tuplet with ordinary `insert-event` commands using
the same unit, advancing to the cursor returned after each command. `edit-tuplet` takes
the group ID `tupletId` and a `change`. Use `{kind:"ratio",actual,normal}` to
redistribute all equal units in the group, `{kind:"bracket",visible}` to control the
bracket or `{kind:"dissolve"}` to restore each unit's ordinary duration. In
`inspect_score_artifact`, the `tuplets` section lists group IDs and member notes.

Set `transform-events.target` to either `{partId, measureIndex, offset}` or
`{partId, sharedAt}`. The two time addresses are mutually exclusive. Paste targets
use the same addressing scheme with `voice` and `staff`. The regular input cursor
still uses the original measure position.

When you supply `pitchView`, `transform-events.pitch.basis: "written"` interprets
intervals as written in that view. `sounding` and moves that preserve sounding pitch
continue to use sounding pitch. Both preview and commit use the effective contexts of
each sustained note and its destination staff to convert pitches.

`add-part` requires a unique `partId`, a `referencePartId`, a one-based
`referenceStaff` and a built-in `presetId`. The `name` is optional. Trusted workspaces
and local models can substitute a private instrument's `instrumentId` and
`instrumentRevision` for `presetId`. The new part inherits the reference part's
measures and time signatures. The reference staff supplies the initial key signature.
The command fails if the effective time signatures differ across staves. The new
part starts without a source binding, and the result gives its first input position.
Naming and reordering commands return no selection or cursor feedback. A mixed batch
returns the last meaningful selection or cursor.

`insert-event.placement` accepts `empty` or `overwrite`. The default is `empty`.
The UI uses `overwrite`. Overwriting affects only the input interval on the target
staff and voice. Continuation segments and unaffected sources remain traceable.

`set-clef` requires `partId`, a one-based `staff`, a zero-based `measureIndex`, an
exact `offset` in quarter notes and a `clef`. The optional fields are `octaveChange`
and `declarationId`. To edit the initial clef, explicitly specify the first measure
of the target part and `offset: "0"`. `set-key-signature` specifies the number of
sharps or flats, the mode and the staff scope. `set-time-signature` uses
`scope: 'part' | 'score'` to rebar one part or the entire source score.
`move-declaration` and `delete-declaration` use the stable IDs that
`inspect_score_artifact` returns in the `declarations` section.

To set the lower staff to 6/8, submit
`{ type: 'set-time-signature', scope: 'staff', partId: 'P1', measureIndex: 0, offset: '0', staff: 2, groups: [{ beats: 6, beatType: 8 }] }`.
Omit `declarationId` when creating a time signature. To edit one, reuse the ID of
the time signature on the target staff. Staff scope requires a one-based `staff`.
Set the `pickup` at part or score scope. To move a declaration, specify the destination
staff in `position.staff`. In a part layout, use the displayed staff numbers. The
host maps them back to the source.

With `scope: 'staff'`, set `independentBarlines: true` to draw independent barlines
according to that staff's meter. Omit the field on an edit to keep the current
setting, or pass `false` to restore shared barlines. While project meter is active,
use the project view to create and edit visible independent time signatures. Edit
other local time signatures in the source view.

Use `insert-annotation`, `update-annotation` and `delete-annotation` for note markings,
harmonics, grace notes, ties and performance lines, barlines, repeats and jumps.
`src/score/symbol-types.ts` defines the discriminated union. The shared schema
determines which fields each variant accepts. Before editing an imported object,
read its `editableFields` and diagnostics, then submit the applicable fields.

`set-project-meter` takes `at`, `groups` and optional `eventId` and `symbol` fields.
Use `pickup` at beat zero or `firstBarLength` at a later position to specify the length
of a short first measure. Pass `null` to clear the value. `set-project-tempo` takes
`at`, `bpm` and an optional `ramp: {endAt,endBpm}`. Omit the ramp for a single tempo
point. `remove-project-timing` takes `eventId`. Submit project timing commands in a
separate batch from the full project view. They can promote a standalone document to
a project. Models use `inspect_score_artifact` to page through the same events in
the `timing` section. Components read them from `state.workspace.timing`.

The workspace's `layouts` field returns `ScoreLayoutRead[]`. Each entry's `layout`
contains the authored settings and can be written back unchanged. The entries in
`positions.breaks`, `positions.splitBefore` and the optional `positions.measureSpacing`
correspond one-to-one to the authored rows in each collection. A position includes
`measureIndex` only when the measure is currently printable. Its `positionLabel`
describes the original position. A value of `foldedPass: true` means the target
shares a printed measure with another pass. Selecting that measure again captures
the other pass.

Omit `sourceId` and submit `set-layout` (with a complete `ScoreLayoutInput`) or
`remove-layout` in a separate batch. When changing page settings or text visibility,
spread the returned `layout` into the input to preserve the other fields. For a named
part layout, `partIds` contains canonical part IDs from the full document. Omit it to
include all parts. The ID `full-score` is reserved for the full score.

Each `hiddenWords` entry in a named part layout uses the native `annotationId` of a
plain text annotation. Project entries also include the text's `sourceId`. Use
`section="annotations"` to read native IDs from a leaf score or a specified source.
When editing a layout, supply source IDs only inside reference entries. Remove a
reference to show the text again. Models can list settings with
`inspect_score_artifact(section="layouts")` and use `section="xml", layoutId` to
page through portable MusicXML for the same revision.

`ScoreLayoutInput.partSelections?: {partId:string;staves:{staff:number;voices?:string[]}[]}[]`
refines the music visible in a named part layout. `partIds` still selects the parts.
Visible parts omitted from `partSelections` retain all their music. Use native
one-based numbers for `staff` and native case-sensitive voice strings for `voices`.
Omit `voices` to include the entire staff. An explicit selection can be empty during
some intervals. Each selection array must be nonempty, with unique identities at each
level. The full score retains all content. In a project, address parts by the display
ID of the lane. The source view continues to use native addresses.

When submitting requests for notes, beat positions, annotations, clipboard operations
or inspection from a part layout, pass the same `layoutId`, revision and pitch view.
The host maps consecutive display staff numbers back to native staves, then routes
the request to the project source as usual. It maps the returned cursor back to the
part layout. `set-layout` and `remove-layout` still edit the owner's layouts. Switching
or saving a selection leaves the music source intact. The full file retains the
filter settings. A standalone part file contains the selected music itself. MIDI
export extracts the corresponding continuous passages from the source performance.

`ScoreLayoutInput.multiMeasureRests: { splitBefore: [{ partId, measureIndex }] }`
enables automatic multi-measure rests for the current layout. An empty array uses
automatic boundaries. Omitting the setting preserves the original rest notation.
To create or move a boundary, use the canonical part ID and zero-based measure index
from the full document. To preserve an existing position, reuse `{target}` from the
read result. System and page break entries also include `kind`. The host resolves
measure addresses against the current revision and stores the exact native or project
source position. Reused references must belong to the same collection in the same
layout. The `positions` field is read-only. Omit it from `set-layout`. The UI,
MusicXML/MXL, PDF and SVG all use the same print projection. Temporarily expanding
rests in a window leaves the saved layout unchanged.

`insert-event`, `set-duration`, `delete-events` and clipboard cut and paste operations
accept `insertion: { scope: "voice" | "part" | "score" }`. The scope applies within a
single source. Specify `sourceId` for these operations in a multi-source project.

#### Export and component lifetime

`export(format, expectedRevision, { signal, layoutId, pitchView }?)` supports `midi`,
`musicxml`, `mxl`, `pdf` and `svg`. In every format, specify `layoutId` to export a
saved part layout or omit it to export the full score. For MusicXML, MXL, PDF and
SVG, `pitchView` selects concert or written pitch. MIDI export extracts visible
passages from the source performance according to the parts, staves and voices in
the layout. Pass `signal` to cancel. The method returns `saved`, `downloaded` or
`cancelled`. Export captures the draft, revision, layout and mode when it starts.
Once the file reaches the system save dialog, the system determines the final result.

Models and MCP clients can call `inspect_score_artifact` with `layoutId` for a named
part layout or `sourceId` for a native source. Omit both to read the full score.
`pitchView` selects the pitch representation in the notation. When revising the notes
or annotations you read, call `save_score_artifact` with the response's
`documentRevision` as `expectedRevision`. Include the actual `pitchView` from the
response and the corresponding `layoutId` or `sourceId`. When reopening a full
MusicXML or MXL file, the host checks the score body and embedded sources against
the file's pitch representation and the current projection.

The UTF-8 encoding of `{ method, params }` is limited to 1 MiB. Exceeding the limit
rejects the entire batch.

`element` is the iframe that hosts the trusted editor UI. Use the public handle to
read state and submit operations. The host manages the component's internal DOM and
clipboard permissions. Users initiate cut, copy and paste inside the component.
The public SDK exposes the document editing interface.

A regular paste overwrites the intervals occupied by the mapped notes and rests.
An insert paste shifts existing music according to the insertion scope, then clears
the entire new interval mapped to the destination. Each operation updates the
notation and performance source in a single candidate document. A single undo
reverts both changes.

Components that share a draft also share its revision. Each keeps its own selection
and cursor. Removing a component releases its view and subscriptions. The tool window
handles saving and closing the draft. Local edits go through the standard score
operation interface. The standalone score window manages linked editing with Live.
`tests/ui/tools/fixtures/score-editor.json` defines a tool that uses the actual SDK.
`tests/app/tools/interactive-scores.test.ts` covers temporary storage, sources,
revisions and recovery.

### Testing the score editor

`tests/score/` covers raw MusicXML and MIDI preservation, exact duration indexing,
atomic edits and undo. Source model tests check that performance groups and their
notation bindings survive saves, no-op edits, atomic commits, undo and redo.

Tests for asynchronous measures use real MusicXML to check common start points
within controlling groups, resynchronization, repeat paths, sustained notes across
boundaries, gaps at the destination and preservation of read-only sources. Measure
insertion tests check the shared score clock and local part clocks, original MIDI
and Clip endpoints, persistent timing residuals, control event order, initialization
at the beginning and trailing silence. Subsequent duration edits and batch undo
check the XML, source and baseline meter together.

Reparse exported MIDI and check event endpoints to verify conditional ties, repeat
boundaries, positive and negative offsets and time borrowed by grace notes. MusicXML
XSD validation checks the format and element order. Project timing map tests cover
cropping, looping, multiple sources, moving a pickup earlier, selecting projected
continuations and preserving raw control events. For tempo ramps, check the exact
ticks of the authored endpoints and the playback duration obtained by integrating
over the ramp.

Shared commands also run through the author SDK, the model revision interface and
linked editing with a fake Live host. Clip geometry and note expression remain
subject to the original authorization rules for writes. For mixed exports, reparse
the output MIDI and check integer ticks from each source, controller and other raw
events, percussion channels, port isolation and notes without a source. A note count
alone cannot establish that the performance survived.

Live source refresh tests use actual window transactions to check ownership of
overlapping notes, lyrics and expression values, source reordering, persistence
failures and writes after undo. Project control tests cover narrower edit scopes,
window disconnections, changes in locator identity, unknown creation outcomes and
multi-stage sync. External changes between stages must preserve unrelated markers
and previously confirmed identities. SDK mocks check the call protocol. Test reads,
writes and device behavior separately in the installed version of Live.

`tests/app/score/` uses temporary storage and real loopback HTTP/WebSocket connections
to check file import, draft recovery, revision conflicts, unknown write outcomes,
MIDI downloads, cancellation and window closure. `tests/ui/score/` drives the actual
document scripts and OSMD to verify note and annotation selection, continuous note
entry, duration edits, cursor restoration on undo, menu keyboard focus and edit
requests. Annotation tests cover single-field edits to complex lyrics, compound
directions, spans across systems, ambiguous candidates, cancelling endpoint previews
and revisions across views.

Use `insert-annotation` and `update-annotation` for figured bass. To create a column,
set `kind` to `figured-bass`, specify `noteId` and supply `figures` from top to bottom,
for example `[{"prefix":"sharp","number":"6"},{"number":"4"}]`. For multiple columns
on one note, every column before the last needs a `duration` string in quarter notes.
Specify `annotationId` when updating a column. Set `duration` to `null` on the last
column to restore automatic duration. Tests cover extensions across measures, cropping
in part layouts and writing edits back from repeated occurrences. For acceptance
testing, reopen the exported MXL and check the beat position of each column. Check
accidentals and extension lines in SVG and PDF, then compare the MIDI before and
after editing byte for byte.

Group transformation tests cover anchors in the middle of tie chains, moves and
copies across staves, target intervals and preservation of the performance source.
For dragging, check for zero writes during the drag and a single commit on release.
Test cancellation and invalidation of stale layouts. Verify that the preview and
the underlying edit use the same target.

Tests for asynchronous notation check how temporary fragments map to original notes,
barlines, zero-duration columns and annotations. They also check targets in gaps,
mapping across parts and complete SVG export. Both the standalone window and the
tool SDK submit and undo edits through the actual shared workspace.

Clipboard tests cover sustained notes, tuplets, instrument declarations, performance
attributes, mapping across parts and single-step undo. Check the state of the source
notes if a write fails, the revision changes during preparation, the component closes
or the commit outcome is unknown.

For browser acceptance testing, install an in-memory clipboard substitute in the
trusted top-level frame. Exercise the component through its actual menus and score
shortcuts that prevent the browser's default action. Keep the author frame's existing
permissions. Check cross-origin isolation, CORS rejection for an origin without CSP,
state across views, focus transfers and scrolling in long scores. JSDOM MessageChannel
tests cover messaging and lifecycle logic.

Test the native file picker and system confirmation dialogs separately in WKWebView.
The system clipboard, native Edit menu and shortcuts in the embedded score also need
testing in the native app. Protocol tests and compilation cover only their respective
interfaces.

Use real browser coordinates to test picking on visible noteheads and in the centers
of hollow noteheads. Include adjacent chords, overlapping voices, TAB text and
display fragments of asynchronous measures. Check clicks, drag origins, fragment
offsets, cancellation, focus after redrawing and note entry mode. Transparent hit
areas must leave the visible shapes of other noteheads clickable. Dispatching events
in JSDOM checks routing only. Test the system browser entry point in Chromium, WebKit
and Firefox. Verify the host WebView separately.

In the browser, import MIDI and MusicXML, change pitches, undo and redo, recover a
draft after refreshing, then create and switch drafts. Check the File menu position
in both a wide window and a narrow 480px window. For note entry, include a valid
empty score with no notes, rapid sequential entry, ties across measures and continued
entry after undo.

Generate MIDI, PDF, SVG, MusicXML and MXL through the actual export controls and
read the resulting files back. Use an independent MIDI decoder to check performance
events. Render the PDF pages to inspect text, symbols and pagination.

For annotations, click the actual rendered shapes. Check candidate selection after
text merges, slur highlighting across systems, continuous lyric entry and cancellation
of uncommitted endpoints. Check field layouts in English and Chinese at narrow window
widths in both the standalone window and the embedded component. Inspect selection
colors in the dark UI separately from symbols, lyrics and lines on white export
backgrounds.

For alternate staves, check that both sets of native notation survive. Verify the
events that actually sound and the muted candidates in the original Clip. For repeats
and crops, compare MIDI from the full project, a reopened portable file and the
standalone standard score body. Check local controls, actual offsets, global tempo,
staff roles on reentry and end times. Use real exports to verify recovery of the
original files and sources. Check the standalone score body's output when performance
context is absent.

To verify tempo maps, compare effective Standard MIDI File (SMF) tempo events and
end-of-track (EOT) positions across the project, a file reopened with its embedded
payload and the standalone standard score body. Include unplaced sources, original
tempo periods in microseconds, explicit project ramps, cropping, repeats, time
insertion and the actual performance tail. Verify separately that sources unavailable
for playback still support local editing and saving. For tempo points that cannot be
represented exactly, check the position diagnostics and playback of the full project.

For versions and the Material Library, save v1, mark it as a favorite, continue
editing and save v2. Open an earlier version while retaining a modified draft. Check
that other copies remain readable after deleting the original conversation or
removing a favorite. Compare downloaded originals byte for byte with the uploads.
`tests/ui/inspector/chat-dialog.score-artifacts.test.ts` exercises artifacts and the
Material Library in the actual chat DOM. Window and HTTP integration tests cover
lost publication acknowledgments, opening the exact Session, exporting originals
and cancellation. Model tools and MCP share a runtime. Focused tests check pinned
source revisions, pagination, preservation of originals and MIDI, and reconciliation
of unknown outcomes.

`tests/score/note-version-diff.test.ts` and `tests/app/score/artifact-diff.test.ts`
check source identity, exact positions, pagination and read-only access for score
version comparisons. Tests in the actual chat DOM and browser also cover deletion
of the baseline, moves between identically named parts, comparing versions in reverse
order, unplaced sources, language changes and late read or engraving results. On
return, check highlighting, focus and which version the export targets.

#### Testing batch publishing in Live

1. In a separate test Live Set, create two MIDI tracks and load an instrument on each.
   Use manual approval and open a four-measure score in 4/4 with two parts.
2. Place a two-measure Clip at the start of the second track. Choose
   **Live → Send to Live… → Arrangement View → Map parts to existing tracks**.
   Assign each part to a different track and set **Start offset (beats)** to `0`.
   Check that Live Smith flags the occupied range and the first track stays empty.
3. Keep the mapping and change the start offset to `16`. Check both tracks and their
   start and end beats in the review. Cancel once and verify that the Live Set stays
   unchanged. Resubmit and approve. Both Clips should start at measure 5 and have the
   same length. Check the original Clip, devices, tempo and scene list.
4. Turn on **Linked editing**, change a note in one part and undo the edit. Check
   the changes in the corresponding Clip, the contents of the other part and which
   instrument actually sounds.
5. Reopen the send form and check the selected tracks and offset. Send the same linked
   parts again and verify that the existing Clips remain linked without another prompt.
6. Turn off linked editing and change a note in one part. Send to the same interval.
   Check the before and after counts, cancel, verify the original Clip, then confirm
   once. Verify the changed notes, retained Clip name and untouched second part.
7. Reuse both tracks under **Session View → New Scene**. Check that the new scene
   appears at the end of the list, both Clips start at their own beat 0 and the Clips
   you created in Arrangement View remain in place.

If publishing is interrupted, inspect the actual result in Live before choosing
**Check Live result**. The
[Arrangement publishing tests](../tests/app/score/live-arrangement-batch.test.ts) and
[linked batch tests](../tests/app/score/live-project-batches.test.ts) cover conflicts,
writes and recovery.

### Testing the MCP server

The external MCP service uses the official Server and Node Adapter. Interoperability
tests use the official Client. `package.json` and the lockfile manage dependency
versions. `tests/app/mcp/` covers tool discovery and calls over real HTTP, credential
revocation, state changes after approval, the shared write queue and file isolation
between Sessions. `tests/runtime/mcp-host.test.ts` loads the bundle in a restricted
VM, then makes authenticated requests and tool calls through a real MCP Client.

`tests/ui/inspector/chat-dialog.mcp-service.test.ts` drives the actual chat dialog
scripts through DOM events to verify service configuration, client creation,
credential cleanup and external Apply requests. To test in the actual host, use a
separate Live Set. Enable the service, create a client, read the context and observe
the target. Submit a small reversible change and verify both the approval in the UI
and the result in Live. Stop the host and confirm that it releases the listening port.

The `live-smith-mcp-server-clients.json` record in the private SQLite database stores
Session bindings, client names, credential generations and digests. Manual setup
returns the raw credential once. Quick setup writes a private header file under
`mcp-clients/` in the Extension storage directory and registers the helper via
Codex app-server or Claude Code's `mcp add-json --scope user`. For CLI tests,
use a temporary home and isolated `CODEX_HOME` and `CLAUDE_CONFIG_DIR`. Check
tool discovery, revoke access and verify rejection of the old credential.
The Session event log records operation status and authorship. Output audio
uses the Session attachment store.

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
playback and network policy. See [native windows and file drag and drop](#native-windows-and-file-drag-and-drop)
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

The command builds the production bundle, validates `manifest.json` with the
Extensions CLI, creates `Live-Smith-<version>.ablx` and runs
`npm run verify:package`. To recheck an existing package against
`dist/extension.js` and validate the Plugin fixtures, run just the verification
step. It requires `unzip` on `PATH`. Keep generated bundles and packages out of
source control.

The CLI uses `archiver`, which loads `readdir-glob`. The override in
`package.json` keeps that dependency on a patched version of `minimatch`.
When updating the CLI, check the dependency tree with `npm ls minimatch`
and run `npm audit` and `npm run package`.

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

Live Smith stores persistent data in `live-smith.sqlite3` and `live-smith-media/`.
The database holds Profiles, Integration Connections, Session metadata, events and drafts,
the model cache, credentials, parameter records, User Skills, Plugin ZIP archives
and configuration, and media references. The separate media directory holds original
attachments, audio and MIDI files. Treat the entire storage directory as private.
The database and backups of legacy files may contain plaintext API keys, OAuth
tokens or cookies.

The file system for the private storage directory must support hard links. On Windows,
use a local NTFS volume. The current media publishing process requires features
unavailable on exFAT and FAT32. This requirement applies only to private storage.
Files imported as attachments can reside on other file systems. See
[Durable local storage](ARCHITECTURE.md#durable-local-storage) for details on file
publication and references.

| Location | Contents and lifecycle |
| --- | --- |
| `live-smith.sqlite3` | Structured records, event history, inline content and media references, including lengths, digests and versions |
| `live-smith-media/` | Original media files named by content digest and shared across records |
| `live-smith.sqlite3-journal` | SQLite recovery journal, when present |
| `live-smith.sqlite3.v1-backup` | Read-only copy of the database made before upgrading from SQLite schema v1 |
| `live-smith-plugins/data/<pluginId>/<dataGeneration>/` | Separate writable data directory for each new installation. Replacement retains the generation. Uninstallation cleans up that generation. |
| `live-smith-plugins/data/<pluginId>/` | Data directory still used by Plugins installed before migration |
| `live-smith-plugins/runtime-cache/` | Runtime cache rebuilt from ZIP archives in the database |
| `live-smith-exports/` | Copies for native drag and drop. Their lifetime depends on whether the native window has claimed them. |
| Legacy JSON, media, Skills and Plugin `packages/` and `runtime/` directories | Original files retained from before migration |

The database keeps the original relative paths as logical keys. Examples include
`live-smith-settings.json`, `oauth/credentials.json`, `suno-session-<serviceId>.json`,
`live-smith-midi/<sessionId>/` and `live-smith-device-parameters/<sessionId>/`.
Interactive tool versions, presets and run receipts use
`live-smith-tool-artifacts/<sessionId>/`. Favorites shared across Sessions use
`live-smith-material-library/`. These keys preserve existing IDs, format versions
and cross-record references. See
[Durable local storage](ARCHITECTURE.md#durable-local-storage) for details on what
each store owns.

### Opening existing data

Before opening legacy data, shut down the Extension Host and any Plugin subprocesses
using the directory. Make an offline backup of the entire directory. Allow enough
disk space for the legacy files, the database and its transaction journal, the new
copies of the original media and the SQLite v1 backup to coexist. Use one instance of
the Extension Host per storage directory.

During initialization, Live Smith reads regular files from the legacy store in
chunks. It verifies source identity, size and modification time and compares the
file lists before and after import. Original media files go into `live-smith-media/`.
The database commits the structured records, media references and migration
completion marker. For an existing SQLite v1 database, Live Smith creates
`live-smith.sqlite3.v1-backup` before converting inline media to file references.
Legacy files and existing backups remain intact. If migration fails, the database
transaction rolls back. Resolve the problem and reopen the directory to retry.
After migration, all reads and writes use the current database and media directory.

Migration also saves regular files from Plugin data directories as `preserved`
snapshots in the database. Existing Plugins keep using their original writable data
directories. The snapshots retain the contents as they were at migration. Each new
installation gets its own directory with a random generation ID. Replacing a Plugin
retains that generation. Reinstalling after removal creates a new one. Live Smith
retries failed directory cleanups. If an old directory reappears after a power loss,
it stays logically isolated from the new installation.

Live Smith resumes unfinished Skill installations, replacements and removals and
pending Plugin cleanup from the imported database records. The Plugin runtime cache
uses a separate `runtime-cache/` path.

### Storage maintenance

Settings shows storage usage and lets you clear old backups and reclaim database
space. See the [User guide](USER_GUIDE.md#storage-management) for instructions.
Usage is measured by actual file length. Multiple hard links to the same file count
once. Free database pages are part of the database total.

Backup cleanup uses the migration records to identify legacy files that remain
unchanged. Eligible files include legacy JSON, media, Skills, Plugin packages and
the SQLite v1 backup. Files added or modified after migration stay in place and
count toward their respective storage categories.

The current database, media directory, Plugin data, runtime cache, export copies and
other files each have their own lifecycle. Clearing old backups permanently removes
those copies as recovery options for earlier versions. Live Smith reclaims database
space with SQLite `VACUUM`. Disk management requires a persistent storage directory.

### Backup and restore

For a complete backup, shut down the Extension Host and all Plugin subprocesses,
then copy the entire private data directory. Include `live-smith.sqlite3`, all of
`live-smith-media/`, any SQLite journals, current Plugin data directories, the v1
backup and legacy originals. Transaction journals left by an abnormal shutdown form
part of the database recovery state. Before restoring, close all processes that use
the data. Restore the entire backup to a separate directory and select it with
`--storage-directory`.

To back up the database while Live Smith is running, use the
[SQLite Online Backup API](https://sqlite.org/backup.html) or `VACUUM INTO` to
create a consistent snapshot. Copying a database file during writes can mix data
from different transactions. The transaction journal must also match the database.
See [SQLite guidance on backups and transaction journals](https://sqlite.org/howtocorrupt.html#_backup_or_restore_while_a_transaction_is_active).
An online database snapshot contains only SQLite records and media references.
For a complete recovery point, back up the database, media directory and Plugin
data together offline so they all reflect the same point in time.

Legacy originals and the v1 backup reflect the state at migration. To run an older
version, use a separate directory containing a complete pre-migration backup. Keep
a full backup of the current data as well. If the current database or media files
are damaged, restore them together from a complete backup at a single recovery point.

### Reading long conversations

Live Smith writes Session events to SQLite one at a time. The initial view and each
subsequent page load at most 100 events. The current view retains consecutive pages
that the user loads, so the DOM grows with the number of loaded events. The Session
attachment library reads historical attachment metadata separately. Conversation
search matches substrings in saved user and assistant messages. Scan cost grows with
the volume of candidate text. Model context and approval recovery read the saved
history independently.

Built-in Skills ship with the extension. Skills from enabled Plugins come from
immutable ZIP archives in the database and use `<plugin-id>:<skill-id>` identifiers.
Imported User Skills have their own database key space. For details on importing,
validating and disconnecting Suno cookies and handling expiration, see the
[Cookie connection workflow](MODEL_PROVIDERS.md#sunocom-website-sign-in).
Legacy `suno-browser/<serviceId>/` directories may contain private browser data.
The current runtime leaves them intact. The owner maintains them separately after
closing the associated legacy browsers.

Deleting, sharing, syncing or archiving private development data requires the
owner's authorization. Keep the directory when removing a worktree or changing
the launch location. See [credential storage](MODEL_PROVIDERS.md#credential-storage)
for details on credential ownership.
