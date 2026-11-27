import type { Element } from '@xmldom/xmldom';
import { yieldToHost } from '../runtime/host.js';
import { readScoreDocumentInfo } from './document-info.js';
import type { ScoreOwnerDocument } from './project.js';
import { SCORE_DOCUMENT_INFO_FIELDS, type ScoreDocumentInfoChanges } from './types.js';

export interface ScoreWorkInfoSide {
  kind: 'leaf' | 'project';
  fields: ScoreDocumentInfoChanges;
}

export interface ScoreSourceInfoSide {
  index: number;
  title: string;
  fields: ScoreDocumentInfoChanges;
}

export type ScoreDocumentInfoChangeGroup =
  | { kind: 'work'; before: ScoreWorkInfoSide; after: ScoreWorkInfoSide }
  | ({ kind: 'source'; sourceId: string } & (
    | { before: ScoreSourceInfoSide; after?: ScoreSourceInfoSide }
    | { before?: ScoreSourceInfoSide; after: ScoreSourceInfoSide }
  ));

export type NativeScoreInfo = Map<string | undefined, ScoreSourceInfoSide>;

export function readNativeScoreInfo(index: number, root: Element): ScoreSourceInfoSide {
  const fields = readScoreDocumentInfo(root);
  return { index, title: fields.title, fields };
}

function workInfo(owner: ScoreOwnerDocument, native: NativeScoreInfo): ScoreWorkInfoSide {
  return owner.version === 3
    ? { kind: 'project', fields: { title: owner.title, ...owner.documentInfo } }
    : { kind: 'leaf', fields: native.get(undefined)!.fields };
}

function changedFields(before: ScoreDocumentInfoChanges, after: ScoreDocumentInfoChanges) {
  const old: ScoreDocumentInfoChanges = {}, next: ScoreDocumentInfoChanges = {};
  for (const field of SCORE_DOCUMENT_INFO_FIELDS) {
    if (field === 'composers' || field === 'lyricists') {
      const a = before[field] ?? [], b = after[field] ?? [];
      if (a.length === b.length && a.every((name, index) => name === b[index])) continue;
      old[field] = a;
      next[field] = b;
    } else {
      const a = before[field] ?? '', b = after[field] ?? '';
      if (a === b) continue;
      old[field] = a;
      next[field] = b;
    }
  }
  return Object.keys(old).length ? { before: old, after: next } : undefined;
}

function populatedSource(side: ScoreSourceInfoSide): ScoreSourceInfoSide {
  const { title, ...fields } = side.fields;
  return title ? side : { ...side, fields };
}

export async function compareScoreDocumentInfo(
  before: ScoreOwnerDocument, after: ScoreOwnerDocument, beforeInfo: NativeScoreInfo, afterInfo: NativeScoreInfo, signal?: AbortSignal,
): Promise<ScoreDocumentInfoChangeGroup[]> {
  const groups: ScoreDocumentInfoChangeGroup[] = [];
  const base = workInfo(before, beforeInfo), target = workInfo(after, afterInfo);
  const work = changedFields(base.fields, target.fields);
  if (work) groups.push({ kind: 'work', before: { ...base, fields: work.before }, after: { ...target, fields: work.after } });

  let visited = 0;
  if (after.version === 3) for (const { id } of after.sources) {
    if (++visited % 64 === 0) await yieldToHost(signal);
    const old = beforeInfo.get(id), next = afterInfo.get(id)!;
    if (!old) {
      groups.push({ kind: 'source', sourceId: id, after: populatedSource(next) });
      continue;
    }
    const fields = changedFields(old.fields, next.fields);
    if (fields) groups.push({ kind: 'source', sourceId: id,
      before: { ...old, fields: fields.before }, after: { ...next, fields: fields.after } });
  }
  if (before.version === 3) for (const { id } of before.sources) {
    if (++visited % 64 === 0) await yieldToHost(signal);
    if (!afterInfo.has(id)) groups.push({ kind: 'source', sourceId: id, before: populatedSource(beforeInfo.get(id)!) });
  }
  return groups;
}
