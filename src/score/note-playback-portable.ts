import type { Document, Element } from '@xmldom/xmldom';
import { uiMessage } from '../i18n/ui-message.js';
import { indexMusicXml } from './index.js';
import { isNotePlaybackNumber, NOTE_PLAYBACK_DEFAULTS, NOTE_PLAYBACK_FIELDS, readNotePlayback, unreadableNotePlaybackFields, writeNotePlayback, type NotePlaybackPatch } from './note-playback.js';
import { nativeNotePlaybackReader, scoreNotePlaybackReader } from './note-playback-inspect.js';
import type { ProjectNotation } from './project-notation.js';
import type { ScoreOwnerDocument } from './project.js';
import { ScoreError } from './types.js';
import { child, serializeMusicXml } from './xml.js';

/** Standalone notation keeps inherited values even when the capture or attack is outside the file. */
export function materializeScoreNotePlayback(body: Document, owner: ScoreOwnerDocument, standalone: boolean,
  sourceId?: string, projection?: ProjectNotation): void {
  const read=scoreNotePlaybackReader(owner,sourceId,projection), index=indexMusicXml(body);
  let rendered: ReturnType<typeof nativeNotePlaybackReader> | undefined;
  const patches: {element:Element;patch:NotePlaybackPatch}[]=[];
  for (const {element,view} of index.notes.values()) {
    if (view.kind === 'rest') continue;
    const {values,isAttack}=read(view.id), authored=readNotePlayback(element);
    const unreadable=unreadableNotePlaybackFields(element);
    let promoted=false;
    if (isAttack===false) {
      rendered??=nativeNotePlaybackReader({format:'musicxml',version:2,revision:0,xml:serializeMusicXml(body),groups:[],bindings:[],defaults:[]},index);
      promoted=rendered(view.id,undefined).isAttack===true;
    }
    const entries=NOTE_PLAYBACK_FIELDS.flatMap(field=>{
      const value=values[field], existing=authored[field];
      if (value==='unavailable' || unreadable.has(field) || (existing??NOTE_PLAYBACK_DEFAULTS[field])===value || existing!==undefined && !promoted) return [];
      if (field!=='muted' && !isNotePlaybackNumber(field,value)) {
        if (standalone) throw new ScoreError('unsupported-musicxml',uiMessage(
          'Part {part}, measure {measure}, note {note}: captured {field} value {value} is outside the standalone MusicXML range. Export the complete score to keep this recording.',
          {part:view.partId,measure:view.measureIndex+1,note:view.id,value,
            field:field==='probability'?uiMessage('probability'):uiMessage('velocity deviation')}));
        return [];
      }
      return [[field,value] as const];
    });
    // The full envelope preserves the capture when a scoped play cannot store note-wide values.
    if (entries.length && (standalone || !child(element,'play')?.hasAttribute('id'))) patches.push({element,patch:Object.fromEntries(entries)});
  }
  for (const {element,patch} of patches) writeNotePlayback(element,patch);
}
