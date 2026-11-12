import { initializeInteractiveToolRunner } from "./app/tools/interactive-runner.js";
import { createWindowHostController } from "./app/window-hosts.js";
import {
  initialize,
  type ActivationContext,
  type ArrangementSelection,
  type ClipSlotSelection,
  type ExtensionContext,
  type Handle,
} from "@ableton-extensions/sdk";

import { showAgentError } from "./app/agent-flow.js";
import { LiveMutationQueue } from "./app/live-mutation-queue.js";
import {
  arrangementSelectionInteractionContext,
  clipSlotSelectionInteractionContext,
  objectInteractionContext,
} from "./live/context.js";
import { openOAuthAuthorizationUrl } from "./runtime/oauth-browser.js";
import { createMcpService } from "./app/mcp/service.js";
import { initializeScoreEntryMenu } from "./app/score/entry-menu.js";

type Api = ExtensionContext<"1.0.0">;

export function activate(activation: ActivationContext) {
  const context = initialize(activation, "1.0.0");
  initializeInteractiveToolRunner(context, context.environment.tempDirectory);
  const liveMutationQueue = new LiveMutationQueue();
  const storageDirectory = context.environment.storageDirectory;
  const mcpService = storageDirectory ? createMcpService({ context, storageDirectory, liveMutationQueue,
    openSession: sessionId => windowHost.openSession(sessionId) }) : undefined;
  const windowHost = createWindowHostController(context, { liveMutationQueue, openOAuthAuthorizationUrl,
    ...(mcpService ? { mcpService } : {}) });
  if (mcpService) void mcpService.start().catch(error => showAgentError(context, error));

  context.commands.registerCommand("live-smith.ask-object", (arg: unknown) => {
    void askAboutObject(context, arg as Handle, windowHost).catch((error) =>
      showAgentError(context, error),
    );
  });

  context.commands.registerCommand("live-smith.open-score", (arg: unknown) => {
    void windowHost.openScore(objectInteractionContext(context, arg as Handle)).catch(error => showAgentError(context, error));
  });
  void initializeScoreEntryMenu(context, error => showAgentError(context, error));

  context.commands.registerCommand(
    "live-smith.ask-arrangement-selection",
    (arg: unknown) => {
      void askAboutArrangementSelection(
        context,
        arg as ArrangementSelection,
        windowHost,
      ).catch(
        (error) => showAgentError(context, error),
      );
    },
  );

  context.commands.registerCommand(
    "live-smith.ask-clip-slot-selection",
    (arg: unknown) => {
      void askAboutClipSlotSelection(
        context,
        arg as ClipSlotSelection,
        windowHost,
      ).catch(
        (error) => showAgentError(context, error),
      );
    },
  );

  for (const scope of [
    "AudioClip",
    "MidiClip",
    "AudioTrack",
    "MidiTrack",
    "ClipSlot",
    "Scene",
    "Simpler",
    "Sample",
    "DrumRack",
  ] as const) {
    void context.ui.registerContextMenuAction(
      scope,
      "Ask Live Smith",
      "live-smith.ask-object",
    );
  }

  void context.ui.registerContextMenuAction(
    "AudioTrack.ArrangementSelection",
    "Ask Live Smith about selection",
    "live-smith.ask-arrangement-selection",
  );
  void context.ui.registerContextMenuAction(
    "MidiTrack.ArrangementSelection",
    "Ask Live Smith about selection",
    "live-smith.ask-arrangement-selection",
  );
  void context.ui.registerContextMenuAction(
    "ClipSlotSelection",
    "Ask Live Smith about selected slots",
    "live-smith.ask-clip-slot-selection",
  );
}

async function askAboutObject(
  context: Api,
  handle: Handle,
  windowHost: ReturnType<typeof createWindowHostController>,
): Promise<void> {
  await windowHost.open(
    objectInteractionContext(context, handle),
  );
}

async function askAboutArrangementSelection(
  context: Api,
  selection: ArrangementSelection,
  windowHost: ReturnType<typeof createWindowHostController>,
): Promise<void> {
  await windowHost.open(
    arrangementSelectionInteractionContext(context, selection),
  );
}

async function askAboutClipSlotSelection(
  context: Api,
  selection: ClipSlotSelection,
  windowHost: ReturnType<typeof createWindowHostController>,
): Promise<void> {
  await windowHost.open(
    clipSlotSelectionInteractionContext(context, selection),
  );
}
