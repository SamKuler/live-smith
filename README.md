<div align="center">

# Live Smith

**AI chat and score editing for Ableton&nbsp;Live**

[![Latest release](https://img.shields.io/github/v/release/SamKuler/live-smith?color=F59E0B&label=release&style=flat-square)](https://github.com/SamKuler/live-smith/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/SamKuler/live-smith/total?color=348665&style=flat-square)](https://github.com/SamKuler/live-smith/releases)
[![Beta](https://img.shields.io/badge/status-beta-F59E0B?style=flat-square)](#getting-started)
[![Local verification](https://img.shields.io/badge/verify-npm%20run%20verify-555555?style=flat-square)](docs/DEVELOPMENT.md#verification)<br>
[![Ableton Extensions SDK](https://img.shields.io/badge/Ableton_Extensions_SDK-1.0.0--beta.1-252525?style=flat-square)](docs/DEVELOPMENT.md#prerequisites)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524.16-339933?logo=nodedotjs&logoColor=white&style=flat-square)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white&style=flat-square)](package.json)

[Download](https://github.com/SamKuler/live-smith/releases/latest) · [Setup](#getting-started) · [Scores](#score-editor) · [MIDI&nbsp;tools](#interactive-midi-tools) · [Guide](docs/USER_GUIDE.md)

</div>

Right-click a track, Clip or device to ask Live Smith about it or request a
change. Open a MIDI Clip in the score editor to write notes directly and
play them through your existing instruments.

> Live Smith requires **Live 12 Suite Beta 12.4.15b5 or later** with Extensions
> enabled. You can also use **Live 13 Beta**.
>
> The score editor, interactive MIDI tools and Material Library require
> **Live Smith 0.5.0 or later**. Check the [release notes](https://github.com/SamKuler/live-smith/releases)
> for your download or [build from source](docs/DEVELOPMENT.md#prerequisites).

## What it does

- **Edit your Set through chat.** Write a bass line, change the rhythm of a
  Clip or arrange several parts across tracks.
- **[Write a score](#score-editor).** Work in staff notation or guitar TAB,
  prepare individual parts and play them through the instruments in your Set.
- **[Build MIDI tools](#interactive-midi-tools).** Ask for a generator or
  transformer with its own controls, then adjust the pattern and save a take.
- **Compare sounds.** Capture a device's parameters, try a variation and
  restore the original settings after listening.
- **Reuse your work.** Compare versions in [Artifacts](docs/USER_GUIDE.md#artifacts-and-versions).
  Choose **Save to Library** to keep MIDI, scores, audio or tools across chats
  and Live Sets. You can also save a selected passage from a score.
- **Generate audio and separate stems.** Connect an audio service, preview
  the results and import the files into Live.
- **Add your own tools.** Use Skills for musical instructions, install
  Plugins or connect MCP servers.

## Getting started

1. Download the `.ablx` file from the
   [latest release](https://github.com/SamKuler/live-smith/releases/latest).
2. In Live, open **Settings → Extensions** and drag the `.ablx` file onto the
   Extensions page. Restart Live if prompted. If you previously ran a source
   build, turn off **Developer Mode** to load the installed extensions.

For notation, right-click a MIDI track or MIDI Clip and choose
[**Score editor**](#score-editor). You can start writing immediately.

For chat, right-click a track, Clip or device and choose **Ask Live Smith**.
Open **Settings → Agent**, create a Profile and [connect a model](#model-connections).
Click **Load Models**, choose a default model and select **Save & Use**.
Send a request and review the proposed changes according to the Session's
[approval and edit settings](#you-control-the-changes).

> Write a four-bar bass line that follows the kick. Leave the last beat of
> each bar open for a fill.

> Save the current synth settings, then make a brighter version with a shorter release.

Live Smith supports English and Simplified Chinese. Chat opens in a Live dialog, the
system browser or a separate macOS window. On macOS 14 or later, choose
**Separate window (macOS)** and reopen Live Smith. Use **Drag MIDI** or
**Drag audio** on a saved artifact to drop the file onto a compatible Live
track or into Finder.

## Score editor

Right-click a MIDI track or MIDI Clip and choose **Score editor**. A Clip
opens its notes directly. Reopening from a track restores the last score
viewed in that Session. You can edit locally without configuring a model.

Use **File → New score** to choose instruments, or **File → Import score**
to open MIDI, MusicXML or compressed MusicXML (`.mxl`). To combine Clips,
use **Live → Read Live Clip** and choose **Add Clip to score**.

Choose **Note input**, select a duration and click the staff at the pitch
you want. For guitar TAB, open **Input → Fretboard** and choose a string and
fret. **Help → Keyboard shortcuts** lists the available keys and gestures.

### Send parts to Live

Choose **Live → Send to Live…** and pick a destination.

| Live view | Destination | Result |
| --- | --- | --- |
| Arrangement | **Map parts to existing tracks** | Send aligned parts to separate tracks using their existing instruments. |
| Arrangement | **New MIDI tracks** | Live Smith creates tracks for the selected parts. |
| Arrangement | **Existing Arrangement track** or **Existing Take Lane** | Send a single part to the chosen track or lane. |
| Session | **New Scene** | Each part gets a Clip in the same new Scene, ready to launch together. |
| Session | **Empty Session slot** | One part fills the selected slot. |

For example, map a melody and bass line to two existing MIDI tracks. In 4/4,
set **Start offset (beats)** to `16` to start both at bar 5. The editor remembers
the last successful destination and assignments for this score view in the active Set.

If a part exactly fits an existing MIDI Clip, [review the overwrite](docs/USER_GUIDE.md#review-and-check-the-result)
to replace its notes in place. Partial overlaps require another start beat or track.

Turn on **Live → Linked editing** to apply note edits and undo operations to
the linked Clips. To keep an alternate take, send the part to an empty range.
The link moves to the new Clip.

### Save and export

Choose **File → Save version** to add the score to the chat's **Artifacts**.
Select **Continue creating** on a saved version to ask the assistant for a
revision while keeping your working draft separate.

Use **File → Export score** to save the full score or a named part as PDF,
SVG, MusicXML, MXL or MIDI. Part filenames include the part name.
See the [score editor guide](docs/USER_GUIDE.md#score-editor) for transposition,
page layout and linked editing.

## Interactive MIDI tools

> Build a Euclidean drum pattern generator with controls for steps, hits
> and rotation. Let me change the pattern separately for kick and snare.

Open **Artifacts → This chat → Tools**, select a version and choose
**Open tool**. For a transformer, choose a saved MIDI artifact as the input.
**Run** generates a local preview. **Save MIDI** keeps the displayed take
in the Session. Import it into Live to hear it through a track's devices.

You can ask the assistant to revise a saved tool or embed the score editor
in its interface. See [interactive MIDI tools](docs/USER_GUIDE.md#interactive-midi-tools)
for supported inputs and examples.

## Model connections

Each Profile under **Settings → Agent** has its own connection, models
and defaults. Switch between configured models in the chat composer.

| Connection | Setup |
| --- | --- |
| Direct API | Choose OpenAI Responses, OpenAI Chat Completions or Anthropic Messages. Enter your endpoint and API key. You can also enter a model ID manually. |
| Subscription account (experimental) | Sign in with ChatGPT, Claude or Google Antigravity, then use **Load Models** to refresh the list available to your account. |

Attachment formats, reasoning options and Web Search depend on the selected
model and connection. The reasoning menu shows the levels each model supports,
including **Persistent** for eligible ChatGPT models.
See [model setup and compatibility](docs/MODEL_PROVIDERS.md).

### Audio services and MCP

Configure [audio services](docs/USER_GUIDE.md#audio-services) and
[Plugins and MCP connections](docs/USER_GUIDE.md#plugins-and-mcp-connections)
under **Settings → Extensions**. Audio services have their own billing and
usage limits, separate from your chat model.

The optional [local MCP server](docs/USER_GUIDE.md#local-mcp-server) lets external
clients work with Live, audio services and artifacts. It is off by default.
Each client credential belongs to one Session and uses that Session's Edit
Scope and approval settings.

## You control the changes

Each Session has an **Edit Scope** for MIDI, Audio, Devices, Mixer and Structure.
Choose the categories the assistant may change, or select **Read only** for
inspection. **Approval** controls which plans require confirmation.

| Mode | Behavior |
| --- | --- |
| Manual | Asks before every edit plan. |
| Low Risk | Applies lower-risk plans automatically and asks before protected actions such as deletes, Clip writes and sample replacements. |
| Accept Everything | Automatically approves all validated plans within the selected scope, including deletes and replacement writes. |

Every mode observes the relevant Live objects, validates the plan, enforces
Edit Scope and rechecks Live state before editing.

Plans list operations in execution order, with complete parameters available for
each action. History retains the proposal and its outcome. **Stop** cancels
remaining work. Completed edits stay applied and may span several Live Undo
steps. See [editing and approvals](docs/USER_GUIDE.md#editing-and-approvals)
for previews, scope boundaries and recovery.

## Current limits

- Live editing follows the operations exposed by the Extensions SDK. Automation
  editing, installed-preset browsing and loading a VST by plug-in identifier
  remain outside the current action set.
- The score editor writes notes to Live Clips. Use MIDI export for controller
  events and complete tempo and time signature maps. The receiving track
  supplies the instruments and effects.
- Interactive MIDI tools generate or transform saved notes. They do not stream
  MIDI in real time. Tool windows use the system browser on Windows and when
  a native window is unavailable.
- Device snapshots cover SDK-exposed parameter values. Automation, sample files
  and private plug-in preset state remain separate from these snapshots.
- [Attachment support](docs/USER_GUIDE.md#supported-formats-and-limits) and
  audio analysis depend on the model, connection and file format.

## Privacy

Profiles, connections, Sessions, attachments, Skills, Plugin data and Material
Library favorites are stored locally. With persistent storage, SQLite holds
Session history and media references, and a private media directory holds the
original files. Interactive tool code runs locally after authoring. Model
requests send your prompt, relevant Live context, saved creative brief,
selected Skill guidance and supported attachment content to the provider you
choose. Requested audio listening can also send an Arrangement render or a saved
Session audio asset.

Audio services and MCP servers receive the inputs used by their tools. Local
MCP processes run as your operating-system user. Review their code, launch
commands and permissions before enabling them.

Direct API keys are stored as plain text in local Profile settings. OAuth
credentials use separate private local storage. Keep these storage locations
private and outside shared repositories or cloud sync. See
[local data](docs/DEVELOPMENT.md#development-data) and
[credential storage](docs/MODEL_PROVIDERS.md#credential-storage).

## Documentation

| Guide | Contents |
| --- | --- |
| [User guide](docs/USER_GUIDE.md) | Sessions, artifacts, the score editor, MIDI tools, attachments and interface preferences. |
| [Development](docs/DEVELOPMENT.md) | [SDK setup](docs/DEVELOPMENT.md#prerequisites), [local verification](docs/DEVELOPMENT.md#verification), packaging and Plugin authoring. |
| [Model connections](docs/MODEL_PROVIDERS.md) | Profiles, providers, audio services, capabilities and network settings. |
| [Architecture](docs/ARCHITECTURE.md) | Module responsibilities, data flow, persistence and safety boundaries. |
| [Contributing](AGENTS.md) | Working conventions and required checks. |
| [Third-party notices](THIRD_PARTY_NOTICES.md) | Bundled dependencies and their notices. |
