import { Extension, type Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface LinkHighlightPayload {
  query?: string | null;
  blockId?: string | null;
}

export const linkHighlightKey = new PluginKey<DecorationSet>('linkHighlight');

type TextblockMap = {
  normText: string;
  normToPos: number[];
  endPos: number;
};

/**
 * 단일 텍스트블록 내부의 텍스트와 인라인 노드를 정규화 문자열 및 ProseMirror 위치 배열로 매핑한다.
 */
function buildTextblockMap(node: ProseMirrorNode, blockPos: number): TextblockMap {
  const rawChars: string[] = [];
  const rawPos: number[] = [];

  node.descendants((child, offset) => {
    const absPos = blockPos + 1 + offset;
    if (child.isText && child.text) {
      for (let i = 0; i < child.text.length; i++) {
        rawChars.push(child.text[i]);
        rawPos.push(absPos + i);
      }
      return false;
    }
    if (child.isInline && !child.isText) {
      const label =
        typeof child.attrs?.label === 'string' && child.attrs.label
          ? child.attrs.label
          : typeof child.attrs?.latex === 'string' && child.attrs.latex
            ? child.attrs.latex
            : child.textContent || ' ';
      for (let i = 0; i < label.length; i++) {
        rawChars.push(label[i]);
        rawPos.push(i === 0 ? absPos : absPos + child.nodeSize - 1);
      }
      return false;
    }
    return true;
  });

  let normText = '';
  const normToPos: number[] = [];
  let prevSpace = true;

  for (let i = 0; i < rawChars.length; i++) {
    const ch = rawChars[i];
    const isSpace = /\s/.test(ch);
    if (isSpace) {
      if (!prevSpace) {
        normText += ' ';
        normToPos.push(rawPos[i]);
        prevSpace = true;
      }
    } else {
      normText += ch;
      normToPos.push(rawPos[i]);
      prevSpace = false;
    }
  }

  if (normText.endsWith(' ')) {
    normText = normText.slice(0, -1);
    normToPos.pop();
  }

  return {
    normText,
    normToPos,
    endPos: blockPos + node.nodeSize - 1,
  };
}

function sliceRangeFromMap(map: TextblockMap, startIdx: number, endIdx: number): { from: number; to: number } | null {
  if (startIdx < 0 || endIdx <= startIdx || startIdx >= map.normToPos.length) return null;
  const from = map.normToPos[startIdx];
  const to = endIdx < map.normToPos.length ? map.normToPos[endIdx] : map.endPos;
  if (to <= from) return null;
  return { from, to };
}

function extractQueryTokens(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

/**
 * 문서 내에서 추천 문장(query) 또는 blockId에 해당하는 가장 정확한 인라인 범위를 탐색한다.
 */
export function findSentenceRangeInDoc(
  doc: ProseMirrorNode,
  query?: string | null,
  blockId?: string | null,
): { from: number; to: number } | null {
  const cleanQuery = (query ?? '')
    .replace(/^\.{3}|\.{3}$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const lowerQuery = cleanQuery.toLowerCase();

  let blockFallback = null as { from: number; to: number } | null;
  let bestFuzzy = null as { from: number; to: number; score: number } | null;
  const queryTokens = cleanQuery ? extractQueryTokens(cleanQuery) : [];

  let exactMatch = null as { from: number; to: number } | null;

  doc.descendants((node, pos) => {
    if (exactMatch) return false;
    if (!node.isTextblock || node.content.size === 0) return true;

    const isTargetBlock = Boolean(blockId && node.attrs?.blockId === blockId);
    const map = buildTextblockMap(node, pos);
    if (!map.normText) return false;

    if (isTargetBlock && !blockFallback) {
      const full = sliceRangeFromMap(map, 0, map.normText.length);
      if (full) blockFallback = full;
    }

    if (lowerQuery.length >= 2) {
      const idx = map.normText.toLowerCase().indexOf(lowerQuery);
      if (idx !== -1) {
        const range = sliceRangeFromMap(map, idx, idx + lowerQuery.length);
        if (range) {
          exactMatch = range;
          return false;
        }
      }

      if (queryTokens.length > 0) {
        const sentenceRegex = /[^.!?。\n]+(?:[.!?。]+)?/g;
        let m: RegExpExecArray | null;
        while ((m = sentenceRegex.exec(map.normText)) !== null) {
          const rawSent = m[0];
          const leadingSpaces = rawSent.length - rawSent.trimStart().length;
          const trimmed = rawSent.trim();
          if (trimmed.length < 2) continue;

          const lowerSent = trimmed.toLowerCase();
          let score = 0;
          for (const token of queryTokens) {
            if (lowerSent.includes(token)) score += token.length >= 3 ? 2 : 1;
          }
          if (isTargetBlock && score > 0) score += 2;

          if (score > 0 && (!bestFuzzy || score > bestFuzzy.score)) {
            const startIdx = m.index + leadingSpaces;
            const endIdx = startIdx + trimmed.length;
            const range = sliceRangeFromMap(map, startIdx, endIdx);
            if (range) {
              bestFuzzy = { ...range, score };
            }
          }
        }
      }
    }

    return false;
  });

  if (exactMatch) return exactMatch;
  if (bestFuzzy) return { from: bestFuzzy.from, to: bestFuzzy.to };
  return blockFallback;
}

/**
 * 링크 이동 시 대상 문장 배경색을 일시적으로 하이라이트하는 뷰 전용(Decoration) 확장.
 * 문서 내용(doc)과 Undo 히스토리를 절대 변경하지 않는다.
 */
export const LinkHighlight = Extension.create({
  name: 'linkHighlight',

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: linkHighlightKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, prev) {
            const meta = tr.getMeta(linkHighlightKey) as LinkHighlightPayload | undefined;
            if (meta === undefined) {
              return tr.docChanged ? prev.map(tr.mapping, tr.doc) : prev;
            }
            if (meta === null) {
              return DecorationSet.empty;
            }
            const range = findSentenceRangeInDoc(tr.doc, meta.query, meta.blockId);
            if (!range) {
              return DecorationSet.empty;
            }
            return DecorationSet.create(tr.doc, [
              Decoration.inline(range.from, range.to, {
                class: 'wiki-link-target-highlight',
              }),
            ]);
          },
        },
        props: {
          decorations(state) {
            return linkHighlightKey.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

export function setLinkHighlight(editor: Editor, payload: LinkHighlightPayload): void {
  if (!editor || editor.isDestroyed) return;
  const tr = editor.state.tr.setMeta(linkHighlightKey, payload).setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

export function clearLinkHighlight(editor: Editor): void {
  if (!editor || editor.isDestroyed) return;
  const current = linkHighlightKey.getState(editor.state);
  if (!current || current === DecorationSet.empty) return;
  const tr = editor.state.tr.setMeta(linkHighlightKey, null).setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}
