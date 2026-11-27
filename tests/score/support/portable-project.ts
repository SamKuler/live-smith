import { gunzipSync } from 'node:zlib';
import { parseMusicXml, scoreProjectFields, serializeMusicXml } from '../../../src/score/xml.js';

/** Model the unversioned envelope used by the historical marker and address fixtures. */
export function unversionedProjectEnvelope(xml: string): string {
  const document = parseMusicXml(xml, true), field = scoreProjectFields(document.documentElement!)[0]!;
  const { projectionVersion: _generation, ...owner } = JSON.parse(
    gunzipSync(Buffer.from(field.textContent!.slice('gzip-base64:'.length), 'base64')).toString()
  );
  field.textContent = JSON.stringify(owner);
  return serializeMusicXml(document);
}
