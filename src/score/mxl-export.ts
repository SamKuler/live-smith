import { strToU8, zipSync } from 'fflate';
import { assertScoreXmlExportSize, scoreMediaTypes } from './export-contracts.js';

/** Packages an already projected MusicXML document without changing its contents. */
export function compressMusicXml(xml: Uint8Array): Uint8Array {
  assertScoreXmlExportSize(xml.byteLength);
  const container = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<container><rootfiles><rootfile full-path="score.musicxml" media-type="'
    + scoreMediaTypes.musicxml + '"/></rootfiles></container>';
  return zipSync({
    mimetype: [strToU8(scoreMediaTypes.mxl), { level: 0 }],
    'META-INF/container.xml': strToU8(container),
    'score.musicxml': xml,
  });
}
