import { serializeUiI18nData } from './i18n/messages.js';
import type { ScoreDocumentConfiguration } from './score-state.js';

declare const __LIVE_SMITH_TOOL_I18N_SCRIPT__: string;
declare const __LIVE_SMITH_TOOL_HOST_SCRIPT__: string;
declare const __LIVE_SMITH_CHAT_STYLES__: string;
declare const __LIVE_SMITH_SCORE_WINDOW_SCRIPT__: string;
declare const __LIVE_SMITH_SCORE_STYLES__: string;

/** Trusted document shell; all score and file content enters through text or typed state. */
export function renderScoreDocument(configuration: ScoreDocumentConfiguration): string {
  const data = JSON.stringify(configuration).replaceAll('<', '\\u003c');
  const i18n = __LIVE_SMITH_TOOL_I18N_SCRIPT__.replace('__UI_I18N__', () => serializeUiI18nData());
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Live Smith</title>
<style>${__LIVE_SMITH_CHAT_STYLES__}\n${__LIVE_SMITH_SCORE_STYLES__}</style></head>
<body class="score-window"><main id="scoreWindow"><p id="scoreStartup" role="status" data-i18n="Opening score…"></p></main>
<script>window.__LIVE_SMITH_SCORE__=${data};window.__LIVE_SMITH_BRIDGE__={hostMode:${JSON.stringify(configuration.native ? 'native' : 'browser')}};</script>
<script>${i18n}\n${__LIVE_SMITH_TOOL_HOST_SCRIPT__}</script><script>${__LIVE_SMITH_SCORE_WINDOW_SCRIPT__}</script>
</body></html>`;
}
