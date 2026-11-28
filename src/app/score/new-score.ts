import { Validator, type Schema } from '@cfworker/json-schema';
import { DEFAULT_UI_LOCALE, UI_LANGUAGES, type UiLanguage } from '../../i18n/languages.js';
import { UiMessageError, uiMessage } from '../../i18n/ui-message.js';
import { createScoreDocument } from '../../score/document.js';
import { instrumentReferenceSchema, type InstrumentDefinitions } from '../../score/instrument-definition.js';
import { SCORE_INSTRUMENT_PRESETS, SCORE_INSTRUMENT_PRESET_IDS } from '../../score/instrument-presets.js';
import { ScoreError, type ScoreDocument } from '../../score/types.js';
import { createScoreFromEnsemble } from '../../score/ensemble-template.js';
import { scoreMeterSchema, scoreTemplateReferenceSchema } from '../../score/ensemble-template-contract.js';
import { resolveScoreTemplate } from '../../storage/score-templates.js';
import { resolveInstrumentReferences } from '../../storage/score-instruments.js';
import { uiCatalogs } from '../../ui/i18n/messages.js';
import type { InstrumentNewScoreOptions, NewScoreOptions } from '../../ui/score-state.js';

const legacyParts = {
  piano: { name: 'Piano', clef: 'grand' },
  guitar: { name: 'Guitar', clef: 'tab' },
  bass: { name: 'Bass', clef: 'bass' },
} as const;

const basics = {
  title: { type: 'string', maxLength: 256 },
  measures: { type: 'integer', minimum: 1, maximum: 1024 },
  meter: scoreMeterSchema,
} satisfies Record<string, Schema>;

export const newScoreSchema:Schema = { oneOf: [
  { type: 'object', additionalProperties: false, required: [...Object.keys(basics), 'kind'], properties: {
    ...basics,
    kind: { enum: Object.keys(legacyParts) },
  } },
  { type: 'object', additionalProperties: false, required: [...Object.keys(basics), 'parts'], properties: {
    ...basics,
    parts: { type: 'array', minItems: 1, items: { anyOf:[{enum:[...SCORE_INSTRUMENT_PRESET_IDS]},instrumentReferenceSchema] } },
    locale: { enum: UI_LANGUAGES.map(language => language.id) },
  } },
  { type:'object',additionalProperties:false,required:['title','measures','template'],
    properties:{...basics,template:scoreTemplateReferenceSchema} },
] };
const newScoreValidator = new Validator(newScoreSchema);

export function parseNewScoreOptions(value: unknown): NewScoreOptions {
  if (!newScoreValidator.validate(value).valid) throw new UiMessageError(uiMessage('Choose a valid score operation.'));
  return value as NewScoreOptions;
}

export function createWindowScoreDocument(input: InstrumentNewScoreOptions, language: UiLanguage, definitions?: InstrumentDefinitions): ScoreDocument {
  const { title, measures, meter } = input;
  const locale = language === 'system' ? input.locale ?? DEFAULT_UI_LOCALE : language;
  const messages = uiCatalogs[locale];
  if (input.kind !== undefined) {
    const { name, clef } = legacyParts[input.kind];
    return createScoreDocument({ title, measures, meter, parts: [{ id: 'P1', clef, name: messages[name] ?? name }] });
  }
  const parts = input.parts.map((presetId, index) => {
    if (typeof presetId !== 'string') return {id:'P'+(index+1),...presetId};
    const { name } = SCORE_INSTRUMENT_PRESETS.find(preset => preset.id === presetId)!;
    return { id: `P${index + 1}`, presetId, name: messages[name] ?? name };
  });
  return createScoreDocument({ title, measures, meter, parts, ...(definitions ? {definitions} : {}) });
}

export async function resolveNewScoreDocument(directory:string, input:NewScoreOptions, language:UiLanguage, allowPrivate:boolean): Promise<ScoreDocument> {
  if (input.template) {
    if (!allowPrivate) throw new ScoreError('invalid-edit','Choose a score template available to this session.');
    const {ensemble} = await resolveScoreTemplate(directory,input.template);
    return createScoreFromEnsemble(ensemble,input);
  }
  return createWindowScoreDocument(input,language,await resolveInstrumentReferences(directory,input.parts ?? [],allowPrivate));
}
