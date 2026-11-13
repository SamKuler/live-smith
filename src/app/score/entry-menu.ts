import type { ExtensionContext } from '@ableton-extensions/sdk';
import { DEFAULT_UI_LOCALE } from '../../i18n/languages.js';
import { compareUiLanguageRevisions, type UiLanguage, type UiLanguageRevision } from '../../model/profile.js';
import { loadAgentSettings } from '../../storage/settings.js';
import { subscribeGlobalSettingsChanges } from '../chat/global-settings-events.js';

type Api = ExtensionContext<'1.0.0'>;

export function initializeScoreEntryMenu(context: Api, reportError: (error: unknown) => void): Promise<void> {
  const directory = context.environment.storageDirectory;
  let revision: UiLanguageRevision | undefined;
  let desiredTitle: string | undefined;
  let registeredTitle: string | undefined;
  let unregister: (() => Promise<void>) | undefined;
  let work = Promise.resolve();

  const adopt = (settings: { uiLanguage: UiLanguage; uiLanguageRevision: UiLanguageRevision }) => {
    if (revision !== undefined && compareUiLanguageRevisions(settings.uiLanguageRevision, revision) <= 0) return;
    revision = settings.uiLanguageRevision;
    const locale = settings.uiLanguage === 'system' ? DEFAULT_UI_LOCALE : settings.uiLanguage;
    desiredTitle = locale === 'zh-CN' ? '乐谱编辑器' : 'Score editor';
    work = work.then(async () => {
      if (registeredTitle === desiredTitle) return;
      if (unregister) {
        await unregister();
        unregister = undefined;
        registeredTitle = undefined;
      }
      const title = desiredTitle!;
      const removeTrack = await context.ui.registerContextMenuAction('MidiTrack', title, 'live-smith.open-score');
      let removeClip: (() => Promise<void>) | undefined;
      try { removeClip = await context.ui.registerContextMenuAction('MidiClip', title, 'live-smith.open-score'); }
      catch (error) { await removeTrack(); throw error; }
      unregister = async () => { await removeClip!(); await removeTrack(); };
      registeredTitle = title;
    }).catch(reportError);
  };

  // The SDK menu and its settings subscription share the activation lifetime.
  subscribeGlobalSettingsChanges(directory, adopt);
  return loadAgentSettings(directory).then(adopt, error => {
    reportError(error);
    adopt({ uiLanguage: 'system', uiLanguageRevision: '0' });
  }).then(() => work);
}
