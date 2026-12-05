import type { JSONContent } from '@tiptap/core';
import { boundsOfPoints } from '../geometry/geometry';
import { extractBlocks } from '../doc/blocks';
import type { NotePage } from '../page/pageTypes';
import type { Stroke } from '../strokes/StrokeStore';
import { newTextObjectId, type NoteTextObject } from '../text/textObjects';
import {
  DEFAULT_INKBOX_HEIGHT,
  DEFAULT_INKBOX_WIDTH,
  MIN_INKBOX_HEIGHT,
  MIN_INKBOX_WIDTH,
  newInkBoxId,
  type InkBoxElement,
  type NoteMode,
} from './types';

export interface DualModeStateSnapshot {
  noteMode: NoteMode;
  docJson: JSONContent;
  pageStrokes: Stroke[];
  inkBoxes: InkBoxElement[];
  textObjects: NoteTextObject[];
}

export interface TextToDrawingInput {
  docJson: unknown;
  pageStrokes: ReadonlyArray<Stroke>;
  inkBoxes: ReadonlyArray<InkBoxElement>;
  textObjects: ReadonlyArray<NoteTextObject>;
  pages: ReadonlyArray<NotePage>;
}

export interface DrawingToTextInput {
  docJson: unknown;
  pageStrokes: ReadonlyArray<Stroke>;
  inkBoxes: ReadonlyArray<InkBoxElement>;
  textObjects: ReadonlyArray<NoteTextObject>;
  pages: ReadonlyArray<NotePage>;
}

const CLUSTER_GAP_Y = 180;
const BOX_PADDING = 24;

function cloneStrokeWithOffset(s: Stroke, dx: number, dy: number): Stroke {
  return {
    ...s,
    points: s.points.map(([x, y, p]) => [x + dx, y + dy, p]),
  };
}

/**
 * TipTap JSON 에서 `inkTemplate`(PDF 배경 등) 노드만 유지하고 일반 텍스트 블록은 비운 문서를 반환한다.
 */
function stripTextBlocksPreserveTemplates(docJson: unknown): JSONContent {
  const raw = (docJson && typeof docJson === 'object' ? docJson : { type: 'doc', content: [] }) as JSONContent;
  const children = Array.isArray(raw.content) ? raw.content : [];
  const preserved = children.filter((node) => node.type === 'inkTemplate');
  if (preserved.length === 0) {
    return { type: 'doc', content: [{ type: 'paragraph' }] };
  }
  return { type: 'doc', content: preserved };
}

function paragraphNode(text: string): JSONContent {
  const trimmed = text;
  if (!trimmed) return { type: 'paragraph' };
  const lines = trimmed.split('\n');
  const content: JSONContent[] = [];
  lines.forEach((line, idx) => {
    if (line.length > 0) content.push({ type: 'text', text: line });
    if (idx < lines.length - 1) content.push({ type: 'hardBreak' });
  });
  return { type: 'paragraph', content };
}

/**
 * 텍스트 전용 모드 -> 드로잉 전용 모드 무손실 변환
 * - 모든 InkBox 내부 로컬 스트로크 좌표에 (box.x, box.y) 오프셋을 더해 pageStrokes로 통합한다.
 * - TipTap 본문의 비어 있지 않은 텍스트 블록을 독립 TextBox(NoteTextObject)로 추출해 유실 없이 보존한다.
 */
export function convertTextModeToDrawing(input: TextToDrawingInput): DualModeStateSnapshot {
  const defaultPageId = input.pages[0]?.id ?? 'page-1';
  const now = Date.now();

  // 1. 기존 전체 페이지 스트로크 + 각 InkBox 로컬 스트로크 오프셋 변환 병합
  const mergedStrokes: Stroke[] = input.pageStrokes.map((s) => cloneStrokeWithOffset(s, 0, 0));
  const seenIds = new Set(mergedStrokes.map((s) => s.id));

  for (const box of input.inkBoxes) {
    const pageIdx = Math.max(0, input.pages.findIndex((p) => p.id === box.pageId));
    const pageNumber = pageIdx + 1;
    for (const s of box.strokes) {
      if (seenIds.has(s.id)) continue;
      seenIds.add(s.id);
      const shifted = cloneStrokeWithOffset(s, box.x, box.y);
      if (shifted.pageNumber === undefined) {
        shifted.pageNumber = pageNumber;
      }
      mergedStrokes.push(shifted);
    }
  }

  // 2. 기존 TextBox 유지 + TipTap 본문 블록을 겹치지 않는 좌표의 독립 TextBox로 추출
  const nextTextObjects: NoteTextObject[] = input.textObjects.map((t) => ({ ...t }));
  const existingTexts = new Set(nextTextObjects.map((t) => t.text.trim()).filter(Boolean));
  const maxExistingY = nextTextObjects.reduce((acc, t) => Math.max(acc, t.y + (t.height ?? 44)), 24);
  let cursorY = nextTextObjects.length > 0 ? maxExistingY + 16 : 48;

  const blocks = extractBlocks(input.docJson);
  for (const blk of blocks) {
    const cleanText = blk.text.trim();
    if (!cleanText || existingTexts.has(cleanText)) continue;
    existingTexts.add(cleanText);
    nextTextObjects.push({
      id: newTextObjectId(),
      pageId: defaultPageId,
      x: 48,
      y: cursorY,
      width: 560,
      text: blk.text,
      fontSize: blk.type === 'heading' ? 20 : 16,
      color: '#1e293b',
      createdAt: now,
      updatedAt: now,
    });
    const lineCount = Math.max(1, blk.text.split('\n').length);
    cursorY += lineCount * 28 + 20;
  }

  return {
    noteMode: 'drawing',
    docJson: stripTextBlocksPreserveTemplates(input.docJson),
    pageStrokes: mergedStrokes,
    inkBoxes: [],
    textObjects: nextTextObjects,
  };
}

/**
 * 드로잉 전용 모드 -> 텍스트 전용 모드 무손실 변환
 * - 전체 페이지 스트로크(pageStrokes)를 Y 인접 클러스터별로 묶고 기준 원점 (ox, oy)를 감산해 InkBoxElement로 변환한다.
 * - 독립 TextBox(textObjects)의 내용을 Y -> X 정렬 순서로 TipTap 본문 단락에 병합한다.
 */
export function convertDrawingModeToText(input: DrawingToTextInput): DualModeStateSnapshot {
  const defaultPageId = input.pages[0]?.id ?? 'page-1';
  const now = Date.now();

  // 1. 기존 InkBox 복사 + pageStrokes 클러스터링 -> 로컬 좌표 InkBoxElement 생성
  const nextInkBoxes: InkBoxElement[] = input.inkBoxes.map((b) => ({
    ...b,
    strokes: b.strokes.map((s) => cloneStrokeWithOffset(s, 0, 0)),
  }));

  if (input.pageStrokes.length > 0) {
    const withBounds = input.pageStrokes.map((stroke) => {
      const b = boundsOfPoints(stroke.points);
      const pad = Math.max(2, (stroke.size || 4) / 2);
      return {
        stroke,
        minX: b.minX - pad,
        minY: b.minY - pad,
        maxX: b.maxX + pad,
        maxY: b.maxY + pad,
      };
    });
    withBounds.sort((a, b) => a.minY - b.minY || a.minX - b.minX);

    interface Cluster {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      pageNumber: number;
      items: Stroke[];
    }

    const clusters: Cluster[] = [];
    for (const item of withBounds) {
      const pageNum = item.stroke.pageNumber ?? 1;
      const last = clusters[clusters.length - 1];
      if (last && last.pageNumber === pageNum && item.minY <= last.maxY + CLUSTER_GAP_Y) {
        last.minX = Math.min(last.minX, item.minX);
        last.minY = Math.min(last.minY, item.minY);
        last.maxX = Math.max(last.maxX, item.maxX);
        last.maxY = Math.max(last.maxY, item.maxY);
        last.items.push(item.stroke);
      } else {
        clusters.push({
          minX: item.minX,
          minY: item.minY,
          maxX: item.maxX,
          maxY: item.maxY,
          pageNumber: pageNum,
          items: [item.stroke],
        });
      }
    }

    clusters.forEach((cluster, idx) => {
      const ox = Math.max(0, Math.floor(cluster.minX - BOX_PADDING));
      const oy = Math.max(0, Math.floor(cluster.minY - BOX_PADDING));
      const width = Math.max(MIN_INKBOX_WIDTH, Math.min(DEFAULT_INKBOX_WIDTH, Math.ceil(cluster.maxX - ox + BOX_PADDING)));
      const height = Math.max(MIN_INKBOX_HEIGHT, Math.max(DEFAULT_INKBOX_HEIGHT, Math.ceil(cluster.maxY - oy + BOX_PADDING)));
      const pageIdx = Math.max(0, Math.min(input.pages.length - 1, cluster.pageNumber - 1));
      const pageId = input.pages[pageIdx]?.id ?? defaultPageId;

      nextInkBoxes.push({
        id: newInkBoxId(),
        pageId,
        x: ox,
        y: oy,
        width: Math.max(width, Math.ceil(cluster.maxX - ox + BOX_PADDING)),
        height,
        strokes: cluster.items.map((s) => cloneStrokeWithOffset(s, -ox, -oy)),
        zIndex: idx + 1,
        createdAt: now,
        updatedAt: now,
      });
    });
  }

  // 2. 기존 TipTap 템플릿/블록 유지 + 독립 TextBox 내용을 Y -> X 정렬해 단락으로 병합
  const rawDoc = (input.docJson && typeof input.docJson === 'object'
    ? input.docJson
    : { type: 'doc', content: [] }) as JSONContent;
  const existingNodes = Array.isArray(rawDoc.content) ? [...rawDoc.content] : [];
  const nonEmptyExistingBlocks = extractBlocks(rawDoc);
  const existingBlockTexts = new Set(nonEmptyExistingBlocks.map((b) => b.text.trim()).filter(Boolean));

  const pageOrder = new Map<string, number>();
  input.pages.forEach((p, idx) => pageOrder.set(p.id, idx));

  const sortedTexts = [...input.textObjects].sort((a, b) => {
    const pa = pageOrder.get(a.pageId) ?? 0;
    const pb = pageOrder.get(b.pageId) ?? 0;
    return pa - pb || a.y - b.y || a.x - b.x;
  });

  const appendedNodes: JSONContent[] = [];
  for (const t of sortedTexts) {
    const clean = t.text.trim();
    if (!clean || existingBlockTexts.has(clean)) continue;
    existingBlockTexts.add(clean);
    appendedNodes.push(paragraphNode(t.text));
  }

  // 비어있는 기본 단일 paragraph 제거 후 병합(단, 결과가 완전히 비면 빈 paragraph 1개 유지)
  const filteredExisting = existingNodes.filter((n) => {
    if (n.type !== 'paragraph') return true;
    return Array.isArray(n.content) && n.content.length > 0;
  });
  const combinedContent = [...filteredExisting, ...appendedNodes];

  return {
    noteMode: 'text',
    docJson: {
      type: 'doc',
      content: combinedContent.length > 0 ? combinedContent : [{ type: 'paragraph' }],
    },
    pageStrokes: [],
    inkBoxes: nextInkBoxes,
    textObjects: [],
  };
}
