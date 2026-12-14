/** 작성 중 내용(Draft) 로컬 임시 저장: drafts[tabId] */
import type { Stroke } from '../core/strokes/StrokeStore';
import type { Annotation } from '../features/annotations/types';
import type { NotePage } from '../core/page/pageTypes';
import type { NoteTextObject } from '../core/text/textObjects';

export interface NoteDraft {
  doc: unknown;
  strokes: Stroke[];
  annotations: Annotation[];
  pages?: NotePage[];
  textObjects?: NoteTextObject[];
  at: number;
}

const KEY = 'eduink-drafts';
const BUBBLE_KEY = 'eduink-bubble-drafts';

function readAll<T>(key: string): Record<string, T> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}');
  } catch {
    return {};
  }
}

function writeAll(key: string, v: Record<string, unknown>) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // 용량 초과 시 조용히 무시 (Dexie 저장본은 안전)
  }
}

let draftCacheRaw: string | null | undefined = undefined;
let draftCacheMap: Record<string, NoteDraft> | null = null;

function readDraftCache(): Record<string, NoteDraft> {
  try {
    const raw = localStorage.getItem(KEY);
    if (draftCacheMap && raw === draftCacheRaw) {
      return draftCacheMap;
    }
    draftCacheRaw = raw;
    draftCacheMap = raw ? (JSON.parse(raw) as Record<string, NoteDraft>) : {};
    return draftCacheMap;
  } catch {
    draftCacheMap = {};
    return draftCacheMap;
  }
}

const MAX_DRAFT_STROKE_POINTS = 25_000;
const MAX_DRAFT_SERIALIZED_CHARS = 3_000_000;

function countStrokePoints(strokes: NoteDraft['strokes']): number {
  let total = 0;
  for (let i = 0; i < strokes.length; i++) {
    total += strokes[i].points.length;
    if (total > MAX_DRAFT_STROKE_POINTS) return total;
  }
  return total;
}

function writeDraftCache(v: Record<string, NoteDraft>) {
  draftCacheMap = v;
  try {
    // 대용량 스트로크는 localStorage 동기 JSON.stringify 폭주를 막기 위해 직렬화 시점에만 경량화(메모리·Dexie 저장본은 보존)
    const persistPayload: Record<string, NoteDraft> = {};
    for (const [k, d] of Object.entries(v)) {
      persistPayload[k] =
        countStrokePoints(d.strokes) > MAX_DRAFT_STROKE_POINTS ? { ...d, strokes: [] } : d;
    }
    const serialized = JSON.stringify(persistPayload);
    if (serialized.length > MAX_DRAFT_SERIALIZED_CHARS) return;
    draftCacheRaw = serialized;
    localStorage.setItem(KEY, serialized);
  } catch {
    // 용량 초과 시 조용히 무시 (Dexie 저장본은 안전)
  }
}

export const drafts = {
  get(tabId: string): NoteDraft | undefined {
    return readDraftCache()[tabId];
  },
  set(tabId: string, d: NoteDraft) {
    const all = { ...readDraftCache(), [tabId]: d };
    writeDraftCache(all);
  },
  clear(tabId: string) {
    const all = readDraftCache();
    if (!(tabId in all)) return;
    const next = { ...all };
    delete next[tabId];
    writeDraftCache(next);
  },
};

/** 말풍선 질문 입력창의 미제출 텍스트 */
export const bubbleDrafts = {
  get(id: string): string {
    return readAll<string>(BUBBLE_KEY)[id] ?? '';
  },
  set(id: string, text: string) {
    const all = readAll<string>(BUBBLE_KEY);
    if (text) all[id] = text;
    else delete all[id];
    writeAll(BUBBLE_KEY, all);
  },
};
