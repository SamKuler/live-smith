import assert from "node:assert/strict";
import test from "node:test";

import {
  capabilities,
  capabilityEvidence,
  commandCalls,
  createDialogHarness,
  modelStateSourceFixture,
  profileFixture,
  renderedCapabilityStatuses,
  stateFixture,
} from "../support/chat-dialog.test-harness.js";

test("a typed non-catalog model stays unverified after Save and Use", async () => {
  const harness = await createDialogHarness();
  try {
    harness.input("#baseUrl", "https://draft.example/v1");
    harness.click("#discoverModelsButton");
    await harness.settle();
    harness.input("#manualModelId", "typed-model-not-in-catalog");
    harness.click("#addManualModelButton");
    harness.click("#setDefaultModelButton");

    const expected = [
      ["Image Unverified", "unverified"],
      ["Audio Unverified", "unverified"],
      ["PDF Unverified", "unverified"],
    ];
    assert.deepEqual(renderedCapabilityStatuses(harness), expected);

    harness.click("#saveProfileButton");
    await harness.settle();

    assert.equal(
      (commandCalls(harness).at(-1)?.body as { kind?: string }).kind,
      "save_profile",
    );
    assert.deepEqual(renderedCapabilityStatuses(harness), expected);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("Load Models ignores invalid generation JSON and Save anchors its error", async () => {
  const harness = await createDialogHarness();
  try {
    harness.input("#extraBody", "{");
    harness.click("#discoverModelsButton");
    await harness.settle();

    assert.equal(
      commandCalls(harness).filter((call) =>
        (call.body as { kind?: string }).kind === "discover_models"
      ).length,
      1,
    );
    assert.equal(
      harness.document.querySelector<HTMLTextAreaElement>("#extraBody")?.value,
      "{",
    );

    harness.click("#saveProfileButton");
    await harness.settle();
    const error = harness.document.querySelector("#extraBodyError");
    assert.match(error?.textContent ?? "", /valid JSON/i);
    assert.equal(harness.document.activeElement?.id, "extraBody");
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("explicit model input evidence survives Save and Use", async () => {
  const state = stateFixture();
  const profile = state.settings.profiles[0]!;
  const modelCapabilities = {
    ...capabilities(),
    inputs: { image: true, audio: false, pdf: false },
  };
  const modelEvidence = {
    ...capabilityEvidence(),
    inputs: {
      image: "supported" as const,
      audio: "unsupported" as const,
      pdf: "unverified" as const,
    },
  };
  state.capabilities = modelCapabilities;
  state.capabilityEvidence = modelEvidence;
  state.availableModels = [{
    id: profile.defaultModel,
    displayName: "Explicit model",
    capabilities: modelCapabilities,
    capabilityEvidence: modelEvidence,
    providerReported: {
      inputs: {
        supportsVideo: true,
        supportedMimeTypes: {
          "image/png": true,
          "audio/m4a": true,
          "video/mp4": true,
        },
      },
      reasoning: { supportsThinking: true, thinkingBudget: -1 },
    },
  }];
  const harness = await createDialogHarness(state);
  try {
    const expected = [
      ["Image ✓", "supported"],
      ["Audio ×", "unsupported"],
      ["PDF Unverified", "unverified"],
    ];
    assert.deepEqual(renderedCapabilityStatuses(harness), expected);
    const providerNote = harness.document.querySelector<HTMLElement>(
      "#providerCapabilityNote",
    );
    assert.equal(providerNote?.hidden, false);
    assert.equal(providerNote?.textContent, "Live Smith cannot send video attachments.");
    const details = harness.document.querySelector<HTMLDetailsElement>("#providerCapabilityDetails")!;
    assert.equal(details.open, false);
    harness.click("#providerCapabilityDetails > summary");
    assert.equal(details.open, true);
    const technical = details.querySelector("pre")?.textContent ?? "";
    assert.match(technical, /supportsThinking=true/);
    assert.match(technical, /thinkingBudget=-1/);
    assert.match(technical, /audio\/m4a/u);

    harness.input("#profileName", "Evidence renamed");
    harness.click("#saveProfileButton");
    await harness.settle();

    assert.deepEqual(renderedCapabilityStatuses(harness), expected);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("provider MIME wildcards and conflicting video evidence remain visible", async () => {
  const state = stateFixture();
  const profile = state.settings.profiles[0]!;
  state.availableModels = [{
    id: profile.defaultModel,
    displayName: "Broad provider evidence",
    capabilities: capabilities(),
    capabilityEvidence: capabilityEvidence(),
    providerReported: {
      inputs: {
        supportsVideo: false,
        supportedMimeTypes: {
          "*/*": true,
          "video/mp4": true,
          "video/audio/s16le": true,
        },
      },
    },
  }];
  const harness = await createDialogHarness(state);
  try {
    const providerNote = harness.document.querySelector<HTMLElement>(
      "#providerCapabilityNote",
    );
    assert.equal(providerNote?.hidden, false);
    assert.equal(providerNote?.textContent, "Live Smith cannot send video attachments.");
    harness.click("#providerCapabilityDetails > summary");
    const technical = harness.document.querySelector("#providerCapabilityDetailsText")?.textContent ?? "";
    assert.match(technical, /conflicting video capability/i);
    assert.match(technical, /\*\/\*=true/u);
    assert.match(technical, /video\/audio\/s16le=true/u);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("manual input overrides remain authoritative after an unverified Save", async () => {
  const harness = await createDialogHarness();
  try {
    harness.input("#baseUrl", "https://unverified.example/v1");
    harness.input("#manualModelId", "typed-model-not-in-catalog");
    harness.click("#addManualModelButton");
    harness.click("#setDefaultModelButton");
    harness.select("#overrideInputImage", "true");
    harness.select("#overrideInputAudio", "false");
    harness.select("#overrideInputPdf", "true");
    harness.click("#saveProfileButton");
    await harness.settle();

    assert.deepEqual(renderedCapabilityStatuses(harness), [
      ["Image ✓", "supported"],
      ["Audio ×", "unsupported"],
      ["PDF ✓", "supported"],
    ]);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("unchanged input capabilities keep their live-region nodes mounted", async () => {
  const harness = await createDialogHarness();
  try {
    const preview = harness.document.querySelector<HTMLElement>(
      "#inputCapabilitiesPreview",
    );
    assert.ok(preview);
    const items = [...preview.querySelectorAll("[data-capability-state]")];
    assert.equal(items.length, 3);
    const mutations: MutationRecord[] = [];
    const observer = new harness.window.MutationObserver((records) => {
      mutations.push(...records);
    });
    observer.observe(preview, {
      attributes: true,
      childList: true,
      subtree: true,
    });

    harness.input("#profileName", "Renamed without changing capabilities");
    await Promise.resolve();
    observer.disconnect();

    assert.deepEqual(
      [...preview.querySelectorAll("[data-capability-state]")],
      items,
    );
    assert.deepEqual(mutations, []);
    assert.equal(
      preview.getAttribute("aria-label"),
      "Input capabilities. Image: Unsupported. Audio: Unsupported. PDF: Unsupported.",
    );

    const changedMutations: MutationRecord[] = [];
    const changedObserver = new harness.window.MutationObserver((records) => {
      changedMutations.push(...records);
    });
    changedObserver.observe(preview, {
      attributes: true,
      childList: true,
      subtree: true,
    });
    harness.select("#overrideInputImage", "true");
    await Promise.resolve();
    changedObserver.disconnect();

    assert.deepEqual(
      [...preview.querySelectorAll("[data-capability-state]")],
      items,
    );
    assert.deepEqual(renderedCapabilityStatuses(harness), [
      ["Image ✓", "supported"],
      ["Audio ×", "unsupported"],
      ["PDF ×", "unsupported"],
    ]);
    assert.equal(
      changedMutations.some((mutation) =>
        mutation.type === "childList" && mutation.target === preview
      ),
      false,
    );
    assert.equal(
      changedMutations.some((mutation) => items[1]?.contains(mutation.target)),
      false,
    );
    assert.equal(
      changedMutations.some((mutation) => items[2]?.contains(mutation.target)),
      false,
    );
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("Load Models keeps an explicit output-limit override above discovery", async () => {
  const state = stateFixture();
  state.settings.profiles = [];
  state.settings.activeProfileId = null;
  state.activeProfileRevision = null;
  state.runtimeProfile = null;
  state.modelStateSource = null;
  state.availableModels = [];
  const harness = await createDialogHarness(state);
  try {
    harness.input("#profileName", "Override profile");
    harness.input("#baseUrl", "http://localhost:1234/v1");
    harness.input("#maxOutputTokens", "64000");
    harness.input("#overrideMaxOutputTokens", "64000");
    harness.click("#discoverModelsButton");
    await harness.settle();

    assert.equal(
      harness.document.querySelector<HTMLInputElement>("#maxOutputTokens")?.value,
      "64000",
    );
    assert.equal(
      harness.document.querySelector<HTMLInputElement>(
        "#overrideMaxOutputTokens",
      )?.value,
      "64000",
    );

    harness.click("#saveProfileButton");
    await harness.settle();
    const saved = commandCalls(harness).findLast((call) =>
      (call.body as { kind?: string }).kind === "save_profile"
    )?.body as {
      profile?: {
        models?: Array<{
          parameters?: { maxOutputTokens?: number };
          advanced?: {
            capabilityOverrides?: { maxOutputTokens?: number };
          };
        }>;
      };
    };
    assert.equal(saved.profile?.models?.[0]?.parameters?.maxOutputTokens, 64000);
    assert.equal(
      saved.profile?.models?.[0]?.advanced?.capabilityOverrides?.maxOutputTokens,
      64000,
    );
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("unknown reasoning evidence does not clean saved reasoning controls", async () => {
  const state = stateFixture();
  const profile = profileFixture({
    parameters: {
      maxOutputTokens: 8192,
      reasoning: { mode: "enabled", effort: "high", budgetTokens: 4096 },
    },
  });
  state.settings.profiles[0] = profile;
  state.settings.activeProfileId = profile.id;
  state.modelStateSource = modelStateSourceFixture(profile);
  state.capabilities = {
    ...capabilities(),
    reasoning: {
      supported: false,
      canDisable: false,
      efforts: [],
      budgetTokens: false,
      strategy: "none",
    },
  };
  state.capabilityEvidence = {
    ...capabilityEvidence(),
    reasoning: "unverified",
  };
  state.availableModels = [];
  const harness = await createDialogHarness(state);
  try {
    assert.equal(
      harness.document.querySelector<HTMLSelectElement>("#reasoningMode")?.value,
      "enabled",
    );
    assert.equal(
      harness.document.querySelector<HTMLSelectElement>("#reasoningEffort")?.value,
      "high",
    );
    assert.equal(
      harness.document.querySelector<HTMLInputElement>("#reasoningBudgetTokens")?.value,
      "4096",
    );
    assert.equal(
      harness.document.querySelector("#draftStatus")?.textContent,
      "Saved",
    );
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("initial state rejects capability evidence that contradicts its values", async () => {
  const state = stateFixture();
  state.capabilityEvidence = {
    ...capabilityEvidence(),
    inputs: {
      ...capabilityEvidence().inputs,
      image: "supported",
    },
  };
  const harness = await createDialogHarness(state);
  try {
    assert.match(
      harness.document.querySelector("#status")?.textContent ?? "",
      /invalid initial state/i,
    );
    assert.equal(
      harness.document.querySelector(".app")?.hasAttribute("inert"),
      true,
    );
    assert.deepEqual(harness.eventStreamUrls, []);
    assert.equal("LiveSmithUI" in harness.window, false);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("initial state rejects a malformed model-catalog load receipt", async () => {
  const state = stateFixture();
  state.modelCatalogLoadReceipt = "invalid receipt";
  const harness = await createDialogHarness(state);
  try {
    assert.match(
      harness.document.querySelector("#status")?.textContent ?? "",
      /invalid initial state/i,
    );
    assert.equal(
      harness.document.querySelector(".app")?.hasAttribute("inert"),
      true,
    );
    assert.deepEqual(harness.eventStreamUrls, []);
    assert.equal("LiveSmithUI" in harness.window, false);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("initial state rejects an invalid subscription auth generation", async () => {
  const state = stateFixture();
  state.oauthAuthGeneration = -1;
  const harness = await createDialogHarness(state);
  try {
    assert.match(
      harness.document.querySelector("#status")?.textContent ?? "",
      /invalid initial state/i,
    );
    assert.equal(
      harness.document.querySelector(".app")?.hasAttribute("inert"),
      true,
    );
    assert.deepEqual(harness.eventStreamUrls, []);
    assert.equal("LiveSmithUI" in harness.window, false);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("initial state rejects partial OAuth auth scope projections", async () => {
  for (const omitted of [
    "oauthAuth",
    "oauthAuthProfileId",
    "oauthAuthProvider",
  ] as const) {
    const state = stateFixture();
    delete state[omitted];
    const harness = await createDialogHarness(state);
    try {
      assert.match(
        harness.document.querySelector("#status")?.textContent ?? "",
        /invalid initial state/i,
        `expected a missing ${omitted} projection to fail closed`,
      );
      assert.equal(
        harness.document.querySelector(".app")?.hasAttribute("inert"),
        true,
      );
      assert.deepEqual(harness.eventStreamUrls, []);
      assert.equal("LiveSmithUI" in harness.window, false);
      assert.deepEqual(harness.errors, []);
    } finally {
      harness.close();
    }
  }
});

test("dynamic capability hints describe their controls and announce changes", async () => {
  const harness = await createDialogHarness();
  try {
    const output = harness.document.querySelector("#maxOutputTokens");
    const outputHint = harness.document.querySelector("#maxOutputTokensHint");
    const reasoning = harness.document.querySelector("#reasoningMode");
    const reasoningHint = harness.document.querySelector<HTMLElement>("#reasoningHint");

    assert.equal(output?.getAttribute("aria-describedby"), "maxOutputTokensHint");
    assert.equal(reasoning?.getAttribute("aria-describedby"), "reasoningHint");
    for (const hint of [outputHint, reasoningHint]) {
      assert.equal(hint?.getAttribute("role"), "status");
      assert.equal(hint?.getAttribute("aria-live"), "polite");
      assert.equal(hint?.getAttribute("aria-atomic"), "true");
    }
    assert.equal(reasoningHint?.hidden, false);
    harness.select("#overrideReasoningSupported", "true");
    assert.equal(reasoningHint?.hidden, true);
    assert.equal(reasoning?.getAttribute("aria-describedby"), null);
    harness.select("#overrideReasoningSupported", "inherit");
    assert.equal(reasoningHint?.hidden, false);
    assert.equal(reasoning?.getAttribute("aria-describedby"), "reasoningHint");
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("supported reasoning omits hidden help without dropping field errors", async () => {
  const state = stateFixture();
  state.capabilities = {
    ...capabilities(),
    reasoning: {
      supported: true,
      canDisable: true,
      efforts: ["high"],
      budgetTokens: false,
      strategy: "effort",
    },
  };
  state.capabilityEvidence = {
    ...state.capabilityEvidence,
    reasoning: "supported",
  };
  const harness = await createDialogHarness(state);
  try {
    const reasoning = harness.document.querySelector<HTMLSelectElement>("#reasoningMode");
    const hint = harness.document.querySelector<HTMLElement>("#reasoningHint");
    assert.equal(hint?.hidden, true);
    assert.equal(reasoning?.getAttribute("aria-describedby"), null);

    harness.input("#profileName", "Needs reasoning repair");
    harness.failNextCommand(
      "Reasoning mode is invalid.",
      "models.0.parameters.reasoning.mode",
    );
    harness.click("#saveProfileButton");
    await harness.settle();
    assert.equal(reasoning?.getAttribute("aria-describedby"), "reasoningModeError");

    harness.input("#profileName", "Updated profile");
    assert.equal(reasoning?.getAttribute("aria-describedby"), "reasoningModeError");
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});
