<div align="center">

# Live Smith

[![Latest release](https://img.shields.io/github/v/release/SamKuler/live-smith?color=F59E0B&label=release&style=flat-square)](https://github.com/SamKuler/live-smith/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/SamKuler/live-smith/total?color=348665&style=flat-square)](https://github.com/SamKuler/live-smith/releases)
[![Beta](https://img.shields.io/badge/status-beta-F59E0B?style=flat-square)](#getting-started)
[![Ableton Extensions SDK](https://img.shields.io/badge/Ableton_Extensions_SDK-1.0.0--beta.2-252525?style=flat-square)](docs/DEVELOPMENT.md#prerequisites)

**AI chat, score editing and custom MIDI tools for Ableton&nbsp;Live**

[Download](https://github.com/SamKuler/live-smith/releases/latest) · [Quick start](#getting-started) · [Documentation](#documentation)

</div>

![The same four-bar melody in Live Smith and Ableton Live's MIDI Note Editor](docs/images/live-smith-in-live.png)

## Features

### AI chat and Live editing

Right-click a track, Clip or device and choose **Ask Live Smith**. Write a
bass line around the kick, vary an existing Clip or compare two synth sounds
using [device snapshots](docs/USER_GUIDE.md#device-parameter-snapshots).
In **Manual** mode, preview proposed notes and check the destination track
before choosing **Apply**.

![Reviewing a four-bar bass line before applying it to the Bass track](docs/images/midi-approval.png)

On macOS 14 or later, choose **Separate window (macOS)** and reopen Live
Smith to [drag MIDI and audio](docs/USER_GUIDE.md#dragging-files-on-macos)
from a chat directly onto Live tracks or into Finder.

### Score editor

Write in staff notation or guitar TAB, with or without an AI model.
Start with a blank score, open a MIDI Clip from Live or import MIDI,
MusicXML or MXL.

![Afterglow in the score editor with chord symbols, staff notation and guitar TAB](docs/images/score-editor.png)

[Send parts to Live](docs/USER_GUIDE.md#sending-music-to-live) on separate
tracks in Arrangement View or in a new Scene in Session View.
[Linked editing](docs/USER_GUIDE.md#linked-editing) keeps the source Clips
in sync as you edit notes or undo changes. You can also
[export scores and parts](docs/USER_GUIDE.md#exporting-scores) as PDF, SVG,
MusicXML, MXL or MIDI.

### Interactive MIDI tools

Ask Live Smith to build a [custom tool](docs/USER_GUIDE.md#interactive-midi-tools)
that generates MIDI or transforms an existing part.

> Build a 16-step drum sequencer. Give kick, snare and hi-hat separate hit
> and rotation controls. Show each Euclidean rhythm as a ring.

![Changing the kick, snare and hi-hat patterns in Orbit updates the MIDI preview](docs/images/orbit.gif)

Open the tool in **Artifacts → This chat → Tools**. Adjust the controls,
choose **Run** to preview the notes, then **Save MIDI** to keep a take
you can import into Live.

### Material Library

Choose **Save to Library** to keep a version of a MIDI file, audio clip,
score or tool across chats and Live Sets. You can also save a single
passage from a score. In another chat, open the
[Material Library](docs/USER_GUIDE.md#material-library) and choose
**Use in this chat** or **Edit in this chat** to work on a copy.

![Previewing the piano and bass parts of Afterglow in the Material Library](docs/images/material-library.png)

### Audio, Skills and MCP

- Connect an [audio service](docs/USER_GUIDE.md#audio-services) to generate
  music or separate stems. Each service has its own billing and usage limits.
- Use [Skills](docs/USER_GUIDE.md#skills) to guide how the assistant
  develops a variation or assigns roles to instruments.
- Add tools through [Plugins and MCP](docs/USER_GUIDE.md#plugins-and-mcp-connections)
  or connect Codex, Claude Code and other HTTP clients to Live Smith's
  [local MCP server](docs/USER_GUIDE.md#local-mcp-server).

## Getting started

### Requirements

Use **Live 12 Suite Beta** (12.4.15b5 or later) or **Live 13 Beta** with
**Extensions** enabled.

### Installation

1. Download the `.ablx` file from the [latest release](https://github.com/SamKuler/live-smith/releases/latest).
2. Open **Settings → Extensions** in Live and drag the file onto the page.
   If you previously ran a source build, turn off **Developer Mode**.
3. Restart Live if prompted. Right-click a MIDI track and choose
   [**Score editor**](#score-editor) to start writing, or **Ask Live Smith**
   to set up chat.

The [interface](docs/USER_GUIDE.md#interface-preferences) supports English
and Simplified Chinese.

### Connect a model

In chat, open **Settings → Agent**, add a Profile and choose a
[connection](#supported-models). Select **Load Models**, pick a default
model and choose **Save & Use**. You can switch models in the chat composer.

## Supported models

- **[Direct API](docs/MODEL_PROVIDERS.md#direct-api)** supports OpenAI Responses,
  OpenAI Chat Completions and Anthropic Messages. Enter your endpoint and API key.
  You can also enter a model ID manually.
- **[Subscriptions](docs/MODEL_PROVIDERS.md#oauth-subscriptions)** are experimental.
  Sign in with ChatGPT, Claude or Google Antigravity to load the models
  available to your account.

Attachment support, reasoning options and Web Search vary by model and
connection. See the [model guide](docs/MODEL_PROVIDERS.md).

## Safety and privacy

### Edit permissions

Set **Edit Scope** for each Session or choose **Read only** for inspection.
[Approval modes](docs/USER_GUIDE.md#editing-and-approvals) control which edits
need confirmation within that scope.

- **Manual** asks before every plan.
- **Low Risk** applies lower-risk edits automatically and asks before
  protected actions such as deletes, Clip writes and sample replacements.
- **Accept Everything** automatically approves all validated plans in scope,
  including deletes and replacements.

**Stop** cancels remaining work. Completed edits stay in Live and may take
several Undo steps to reverse.

### Privacy

Live Smith stores your Sessions, unsent drafts, attachments and Material Library locally.
Your model provider receives your prompt, relevant Live context and any
included instructions or supported attachments. Audio analysis can send
an Arrangement render or saved audio to the provider. Connected audio
services and MCP servers receive the inputs sent to their tools.

**Direct API keys are stored in plain text** in local Profile settings.
Keep [credential files](docs/MODEL_PROVIDERS.md#credential-storage) private
and out of cloud sync. Review local MCP server commands before enabling
them. They run with your operating system account's permissions.

## Limitations

- Live's Extensions SDK limits which edits Live Smith can make. Automation
  editing, installed-preset browsing and loading a VST by identifier are
  outside the current toolset.
- [Linked editing](docs/USER_GUIDE.md#linked-editing) writes notes to Live
  Clips. Use MIDI export for controller events and complete tempo and
  time signature maps.
- Interactive MIDI tools work with saved takes. To hear a pattern through
  a Live instrument, import it as a Clip. Real-time MIDI streaming is unavailable.
- Device snapshots capture exposed parameters only. Automation, samples
  and private plug-in preset data stay separate.

## Documentation

- [User guide](docs/USER_GUIDE.md) · [Model connections](docs/MODEL_PROVIDERS.md)
- [Build from source](docs/DEVELOPMENT.md#prerequisites) · [Verification](docs/DEVELOPMENT.md#verification) · [Architecture](docs/ARCHITECTURE.md)
- [Contributing](AGENTS.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
