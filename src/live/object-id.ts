/** Serialized SDK bigint identity. Existence is checked against observed Live objects. */
export const LIVE_OBJECT_ID_PATTERN = /^(?:0|-?[1-9][0-9]*)$/u;

export function isLiveObjectId(value: unknown): value is string {
  return typeof value === "string" && LIVE_OBJECT_ID_PATTERN.test(value);
}
