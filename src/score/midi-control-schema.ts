import type { Schema } from '@cfworker/json-schema';

const identity = { type: 'string', minLength: 1 } satisfies Schema;
const dataByte = { type: 'integer', minimum: 0, maximum: 127 } satisfies Schema;
const target = { groupId: identity, trackId: identity };
const tick = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } satisfies Schema;
const channel = { type: 'integer', minimum: 1, maximum: 16 } satisfies Schema;

export const SCORE_MIDI_CONTROL_QUERY_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    ...target, channel, tick,
    kind: { enum: ['cc', 'pitch-bend', 'program-change'] },
    controller: dataByte,
    offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    limit: { type: 'integer', minimum: 1, maximum: 64 },
  },
  dependentRequired: { groupId: ['trackId'], trackId: ['groupId'] },
  if: { required: ['controller'] },
  then: { required: ['kind'], properties: { kind: { const: 'cc' } } },
} satisfies Schema;

export const MIDI_CONTROL_PAGE_SCHEMA = {
  ...SCORE_MIDI_CONTROL_QUERY_SCHEMA,
  properties: { ...SCORE_MIDI_CONTROL_QUERY_SCHEMA.properties, focusEventId: identity },
} satisfies Schema;

const point = {
  channel,
  tick: { ...tick, description: 'Source track tick, up to and including endTick.' },
  beforeEventId: { ...identity, description: 'Place immediately before this control on the same track and tick.' },
  control: { oneOf: [
    { type: 'object', additionalProperties: false, required: ['kind', 'controller', 'value'],
      properties: { kind: { const: 'cc' }, controller: dataByte, value: dataByte } },
    { type: 'object', additionalProperties: false, required: ['kind', 'value'],
      properties: { kind: { const: 'pitch-bend' }, value: { type: 'integer', minimum: -8192, maximum: 8191 } } },
    { type: 'object', additionalProperties: false, required: ['kind', 'value'],
      properties: { kind: { const: 'program-change' }, value: dataByte } },
  ] },
} satisfies Record<string, Schema>;

export const NOTATION_CONTROL_TRACKS_SCHEMA = {
  type: 'array', minItems: 1,
  items: {
    type: 'object', additionalProperties: false, required: ['partId', 'events'],
    properties: {
      partId: identity,
      events: {
        type: 'array', minItems: 1,
        items: {
          type: 'object', additionalProperties: false, required: ['eventId', 'tick', 'channel', 'control'],
          properties: { eventId: identity, tick, channel, control: point.control },
        },
      },
    },
  },
} satisfies Schema;

export const MIDI_CONTROL_EDIT_SCHEMAS: Schema[] = [
  { type: 'object', additionalProperties: false, required: ['type', 'groupId', 'trackId', 'tick', 'channel', 'control'],
    properties: { type: { const: 'insert-midi-control' }, ...target, ...point } },
  { type: 'object', additionalProperties: false, required: ['type', 'groupId', 'trackId', 'eventId', 'tick', 'channel', 'control'],
    properties: { type: { const: 'update-midi-control' }, ...target, eventId: identity, ...point } },
  { type: 'object', additionalProperties: false, required: ['type', 'groupId', 'trackId', 'eventId'],
    properties: { type: { const: 'remove-midi-control' }, ...target, eventId: identity } },
];
