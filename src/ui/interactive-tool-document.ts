declare const __LIVE_SMITH_TOOL_I18N_SCRIPT__: string;
declare const __LIVE_SMITH_TOOL_HOST_SCRIPT__: string;
import { serializeUiI18nData } from "./i18n/messages.js";
declare const __LIVE_SMITH_TOOL_WINDOW_SCRIPT__: string;
declare const __LIVE_SMITH_TOOL_SDK_SCRIPT__: string;
declare const __LIVE_SMITH_CHAT_STYLES__: string;
declare const __LIVE_SMITH_TOOL_STYLES__: string;
declare const __LIVE_SMITH_TOOL_AUTHOR_STYLES__: string;

export interface ToolDocumentConfiguration { token: string; instanceId: string; sandboxUrl: string; sessionId: string; native: boolean }

export function renderInteractiveToolDocument(configuration: ToolDocumentConfiguration): string {
  const i18n = __LIVE_SMITH_TOOL_I18N_SCRIPT__.replace("__UI_I18N__", serializeUiI18nData());
  const data = JSON.stringify({ ...configuration, sdk: __LIVE_SMITH_TOOL_SDK_SCRIPT__, authorStyles: __LIVE_SMITH_TOOL_AUTHOR_STYLES__, i18n }).replaceAll('<', '\\u003c');
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Live Smith</title>
<style>${__LIVE_SMITH_CHAT_STYLES__}
${__LIVE_SMITH_TOOL_STYLES__}</style></head>
<body class="tool-window"><main id="toolWorkspace">
  <header class="tool-header">
    <div class="tool-heading">
      <h1 id="toolName"></h1>
      <label><span data-text="Version"></span><select id="version" disabled></select></label>
      <button id="revise" class="secondary" data-text="Continue in chat"></button>
    </div>
    <div class="tool-controls">
      <label id="inputField" hidden><span data-text="Input MIDI"></span><select id="input"></select></label>
      <div class="tool-preset">
        <label><span data-text="Preset"></span><select id="preset" disabled></select></label>
        <button id="presetOptionsButton" class="icon-button" type="button" aria-expanded="false" aria-controls="presetOptions" disabled>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <circle cx="3.5" cy="8" r="1.15"/><circle cx="8" cy="8" r="1.15"/><circle cx="12.5" cy="8" r="1.15"/>
          </svg>
        </button>
        <div id="presetOptions" class="floating-surface tool-preset-options" role="group" aria-labelledby="presetOptionsButton" hidden>
          <div id="presetActions" class="tool-preset-actions">
            <button id="createPreset" type="button"></button>
            <button id="updatePreset" type="button" data-text="Update preset" hidden></button>
            <button id="removePreset" type="button" class="danger-text" data-text="Remove preset" hidden></button>
          </div>
          <form id="presetEditor" class="tool-preset-editor" hidden>
            <label><span data-text="Preset name"></span><input id="presetName" maxlength="120" autocomplete="off"></label>
            <div class="tool-editor-actions">
              <button id="cancelPreset" type="button" class="secondary" data-text="Cancel"></button>
              <button id="savePreset" type="submit" class="primary" data-text="Save preset"></button>
            </div>
          </form>
          <div class="tool-seed">
            <label><span data-text="Seed"></span><input id="seed" type="number" min="0" max="4294967295" step="1"></label>
            <button id="newSeed" class="secondary" type="button" data-text="New seed"></button>
          </div>
        </div>
      </div>
    </div>
  </header>
  <div class="tool-scroll">
    <section class="tool-author">
      <iframe id="generated" title="Interactive tool" referrerpolicy="no-referrer"></iframe>
    </section>
    <section class="tool-result">
      <button id="recover" class="secondary" hidden data-text="Finish saving result"></button>
      <div id="preview" hidden></div>
      <details id="savedResults" class="motion-disclosure" hidden>
        <summary data-text="Saved results"></summary>
        <div class="tool-controls">
          <label><span data-text="Saved runs"></span><select id="runs"></select></label>
          <button id="restore" class="secondary" data-text="Open saved result" disabled></button>
        </div>
      </details>
    </section>
  </div>
  <footer class="tool-footer">
    <div class="tool-actions">
      <button id="run" class="primary" data-text="Run" disabled></button>
      <button id="save" class="secondary" data-text="Save MIDI" disabled></button>
      <a id="export" class="button secondary" hidden data-text="Export"></a>
      <span id="drag" hidden></span>
      <span id="status" role="status"></span>
    </div>
    <p id="error" role="alert"></p>
    <div id="uiStatus" class="tool-ui-status" hidden>
      <span id="uiError" role="status"></span>
      <button id="reload" class="secondary" data-text="Reload interface"></button>
    </div>
  </footer>
</main>
<script>window.__LIVE_SMITH_TOOL__=${data};window.__LIVE_SMITH_BRIDGE__={nativeArtifactDrag:${configuration.native},hostMode:${JSON.stringify(configuration.native ? "native" : "browser")}};</script>
<script>${i18n}
${__LIVE_SMITH_TOOL_HOST_SCRIPT__}</script><script>${__LIVE_SMITH_TOOL_WINDOW_SCRIPT__}</script>
</body></html>`;
}
