import { Mark, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { Mark as PMMark } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';

export const MIN_INLINE_FONT_SIZE = 8;
export const MAX_INLINE_FONT_SIZE = 72;

export const FONT_SIZE_QUICK_PRESETS = [
  { id: 'small', label: '작게', size: 13 },
  { id: 'large', label: '크게', size: 20 },
  { id: 'xlarge', label: '특대', size: 26 },
] as const;

export interface FontSizeImeState {
  composing: boolean;
  /** undefined: 대기 없음, null: 보통(초기화) 대기, string: 적용할 px 문자열 */
  pendingSize: string | null | undefined;
  /** 사용자가 선택한 커서 글자 크기(px) — Enter·마크다운 변환·빈 위치 재포커스 시 유지 */
  stickySize: string | null;
}

export const fontSizeImePluginKey = new PluginKey<FontSizeImeState>('fontSizeIme');

export function clampFontSizePx(value: number): number {
  if (!Number.isFinite(value)) return 16;
  return Math.max(MIN_INLINE_FONT_SIZE, Math.min(MAX_INLINE_FONT_SIZE, Math.round(value)));
}

export function parseFontSizePx(raw: number | string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? clampFontSizePx(raw) : null;
  }
  const cleaned = raw.trim().replace(/;+$/, '');
  if (!cleaned) return null;
  const match = /^(\d+(?:\.\d+)?)\s*(?:px)?$/i.exec(cleaned);
  if (!match) return null;
  return clampFontSizePx(Number(match[1]));
}

export function normalizeFontSizeCss(raw: number | string | null | undefined): string | null {
  const px = parseFontSizePx(raw);
  return px === null ? null : `${px}px`;
}

/** 현재 선택 범위 또는 커서 storedMarks 에 fontSize 마크를 적용/제거하는 트랜잭션을 생성한다. */
export function buildFontSizeTransaction(
  state: EditorState,
  sizeCss: string | null,
  options: { addToHistory?: boolean } = {},
): Transaction | null {
  const fontSizeType = state.schema.marks.fontSize;
  if (!fontSizeType) return null;

  const { from, to, empty, $from } = state.selection;
  const tr = state.tr;
  if (options.addToHistory === false) {
    tr.setMeta('addToHistory', false);
  }

  if (!empty) {
    if (sizeCss === null) {
      tr.removeMark(from, to, fontSizeType);
      tr.removeStoredMark(fontSizeType);
    } else {
      tr.addMark(from, to, fontSizeType.create({ size: sizeCss }));
    }
    return attachStickyMetaIfNeeded(tr, sizeCss);
  }

  const baseMarks = state.storedMarks ?? $from.marks();
  if (sizeCss === null) {
    tr.setStoredMarks(fontSizeType.removeFromSet(baseMarks));
  } else {
    tr.setStoredMarks(fontSizeType.create({ size: sizeCss }).addToSet(baseMarks));
  }
  tr.setMeta(fontSizeImePluginKey, { stickySize: sizeCss });
  return tr;
}

function attachStickyMetaIfNeeded(tr: Transaction, sizeCss: string | null): Transaction {
  return tr.setMeta(fontSizeImePluginKey, { stickySize: sizeCss });
}

/**
 * IME 조합 중이면 pending queue에 적재하고, 일반 상태에서는 즉시 storedMarks/selection 에 적용한다.
 */
export function applyOrQueueFontSize(view: EditorView, rawSize: number | string | null): boolean {
  const sizeCss = rawSize === null ? null : normalizeFontSizeCss(rawSize);
  if (rawSize !== null && !sizeCss) return false;

  const pluginState = fontSizeImePluginKey.getState(view.state);
  const isComposing = view.composing || Boolean(pluginState?.composing);

  if (isComposing) {
    const tr = view.state.tr
      .setMeta(fontSizeImePluginKey, { composing: true, pendingSize: sizeCss })
      .setMeta('addToHistory', false);
    view.dispatch(tr);
    return true;
  }

  const tr = buildFontSizeTransaction(view.state, sizeCss);
  if (!tr) return false;
  view.dispatch(tr);
  return true;
}

/** 에디터 커서(storedMarks 우선, 없으면 현재 위치 marks)에서 활성화된 fontSize(px)를 조회한다. */
export function readCursorFontSizePx(state: EditorState): number | null {
  const fontSizeType = state.schema.marks.fontSize;
  if (!fontSizeType) return null;
  if (state.storedMarks !== null) {
    const mark = state.storedMarks.find((m) => m.type === fontSizeType);
    return parseFontSizePx(mark?.attrs?.size as string | number | null | undefined);
  }
  const { $from } = state.selection;
  const direct = $from.marks().find((m) => m.type === fontSizeType);
  if (direct) {
    return parseFontSizePx(direct.attrs?.size as string | number | null | undefined);
  }
  // 저장된 마크다운에서 로드된 inlineMath 직후에는 노드에 마크가 없을 수 있으므로 동일 단락 내 인접 텍스트 크기를 탐색
  if ($from.nodeBefore?.type.name === 'inlineMath' && $from.parent.isTextblock) {
    const parent = $from.parent;
    const idx = $from.index();
    let sawNonMathBefore = false;
    for (let i = idx - 1; i >= 0; i--) {
      const child = parent.child(i);
      if (child.type.name === 'inlineMath') continue;
      sawNonMathBefore = true;
      const found = child.marks.find((m) => m.type === fontSizeType);
      return found ? parseFontSizePx(found.attrs?.size as string | number | null | undefined) : null;
    }
    if (!sawNonMathBefore) {
      for (let i = idx; i < parent.childCount; i++) {
        const child = parent.child(i);
        if (child.type.name === 'inlineMath') continue;
        const found = child.marks.find((m) => m.type === fontSizeType);
        if (found) {
          return parseFontSizePx(found.attrs?.size as string | number | null | undefined);
        }
        break;
      }
    }
  }
  return null;
}

function readCursorFontSizeCss(state: EditorState): string | null {
  const px = readCursorFontSizePx(state);
  return px === null ? null : `${px}px`;
}

function readMarkFontSizeCss(marks: readonly PMMark[] | null | undefined, fontSizeType: PMMark['type']): string | null {
  if (!marks) return null;
  const found = marks.find((m) => m.type === fontSizeType);
  return normalizeFontSizeCss(found?.attrs?.size as string | number | null | undefined);
}

const FONT_SIZE_SPAN_RE =
  /^<span\b(?=[^>]*?(?:data-font-size=["']([^"']+)["']|style=["'][^"']*font-size\s*:\s*([^;"']+)[^"']*["']))[^>]*>([\s\S]*?)<\/span>/i;

/** 선택 영역 또는 커서 위치 텍스트에 개별 폰트 크기를 적용할 수 있는 인라인 마크 */
export const FontSizeMark = Mark.create({
  name: 'fontSize',

  inclusive: true,

  addAttributes() {
    return {
      size: {
        default: null,
        parseHTML: (el) => {
          const htmlEl = el as HTMLElement;
          return normalizeFontSizeCss(htmlEl.style?.fontSize || htmlEl.getAttribute('data-font-size'));
        },
        renderHTML: (attrs) => {
          const sizeVal = normalizeFontSizeCss(attrs.size as string | number | null | undefined);
          if (!sizeVal) return {};
          return {
            'data-font-size': sizeVal,
            style: `font-size: ${sizeVal}`,
          };
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-font-size]' }, { style: 'font-size' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes), 0];
  },

  markdownTokenName: 'fontSizeSpan',

  markdownTokenizer: {
    name: 'fontSizeSpan',
    level: 'inline',
    start: (src: string) => {
      const idx = src.indexOf('<span');
      return idx >= 0 ? idx : -1;
    },
    tokenize: (src: string, _tokens, lexer) => {
      const match = FONT_SIZE_SPAN_RE.exec(src);
      if (!match) return undefined;
      const sizeCss = normalizeFontSizeCss(match[1] || match[2]);
      if (!sizeCss) return undefined;
      const inner = match[3] ?? '';
      return {
        type: 'fontSizeSpan',
        raw: match[0],
        size: sizeCss,
        tokens: lexer.inlineTokens(inner),
      };
    },
  },

  parseMarkdown: (token, h) => {
    const sizeCss = normalizeFontSizeCss((token as { size?: string }).size);
    const children = h.parseInline(token.tokens ?? []);
    if (!sizeCss) return children;
    return h.applyMark('fontSize', children, { size: sizeCss });
  },

  renderMarkdown: (node, h) => {
    const sizeVal = normalizeFontSizeCss(node.attrs?.size as string | number | null | undefined);
    const content = h.renderChildren(node);
    if (!sizeVal || !content) return content;

    // 줄바꿈(HardBreak 등)이 포함된 경우 줄 경계 전후로 span 태그를 닫고 열어 마크다운 블록 구조를 보호한다.
    if (content.includes('\n')) {
      return content
        .split('\n')
        .map((segment) => {
          if (!segment) return '';
          const hardBreakMatch = segment.match(/^([\s\S]*?)( {2,})$/);
          if (hardBreakMatch && hardBreakMatch[1]) {
            return `<span style="font-size: ${sizeVal};">${hardBreakMatch[1]}</span>${hardBreakMatch[2]}`;
          }
          if (!segment.trim()) return segment;
          return `<span style="font-size: ${sizeVal};">${segment}</span>`;
        })
        .join('\n');
    }

    return `<span style="font-size: ${sizeVal};">${content}</span>`;
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<FontSizeImeState>({
        key: fontSizeImePluginKey,
        state: {
          init: () => ({ composing: false, pendingSize: undefined, stickySize: null }),
          apply(tr, prev, oldState, newState) {
            const meta = tr.getMeta(fontSizeImePluginKey) as Partial<FontSizeImeState> | undefined;
            const composing = meta?.composing !== undefined ? meta.composing : prev.composing;
            const pendingSize =
              meta && 'pendingSize' in meta ? meta.pendingSize : prev.pendingSize;

            let stickySize = prev.stickySize;
            if (meta && 'stickySize' in meta) {
              stickySize = meta.stickySize ?? null;
            } else if (tr.docChanged) {
              if (!stickySize) {
                const fontSizeType = oldState.schema.marks.fontSize;
                const oldSize = fontSizeType
                  ? readMarkFontSizeCss(oldState.storedMarks ?? oldState.selection.$from.marks(), fontSizeType)
                  : null;
                const { $from, empty } = newState.selection;
                const isNewEmptyOrBreak =
                  empty &&
                  ($from.parent.textContent.length === 0 ||
                    $from.nodeBefore?.type.name === 'hardBreak' ||
                    $from.nodeBefore?.type.name === 'inlineMath');
                if (oldSize && isNewEmptyOrBreak) {
                  stickySize = oldSize;
                }
              }
            } else if (tr.selectionSet && newState.selection.empty) {
              const { $from } = newState.selection;
              const movedToOtherPos = !newState.selection.eq(oldState.selection);
              const fontSizeType = newState.schema.marks.fontSize;
              if (
                fontSizeType &&
                $from.nodeBefore?.type.name === 'inlineMath' &&
                newState.storedMarks === null &&
                !readMarkFontSizeCss($from.marks(), fontSizeType)
              ) {
                stickySize = readCursorFontSizeCss(newState);
              } else if (movedToOtherPos && $from.parent.textContent.length > 0) {
                // 텍스트가 있는 다른 위치로 사용자가 커서를 직접 이동하면 sticky 해제 (해당 텍스트 크기 표시)
                stickySize = null;
              }
            } else if (!newState.selection.empty && tr.selectionSet) {
              stickySize = null;
            }

            return { composing, pendingSize, stickySize };
          },
        },
        appendTransaction(transactions, _oldState, newState) {
          const fontSizeType = newState.schema.marks.fontSize;
          if (!fontSizeType) return null;

          const pluginState = fontSizeImePluginKey.getState(newState);
          if (!pluginState || pluginState.composing) return null;

          // 명시적 초기화('보통')가 방금 실행된 경우 복원하지 않음
          const hasExplicitMeta = transactions.some((tr) => {
            const m = tr.getMeta(fontSizeImePluginKey) as Partial<FontSizeImeState> | undefined;
            return Boolean(m && 'stickySize' in m);
          });
          if (hasExplicitMeta) return null;

          const stickySize = pluginState.stickySize;
          if (!stickySize || !newState.selection.empty) return null;

          const curSize = readMarkFontSizeCss(newState.storedMarks ?? newState.selection.$from.marks(), fontSizeType);
          if (curSize === stickySize) return null;

          const anyDocChanged = transactions.some((tr) => tr.docChanged);
          const { $from } = newState.selection;
          const isEmptyBlockOrBreak =
            $from.parent.textContent.length === 0 ||
            $from.nodeBefore?.type.name === 'hardBreak' ||
            $from.nodeBefore?.type.name === 'inlineMath';
          const anySelectionSet = transactions.some((tr) => tr.selectionSet);

          // 문서 편집(Enter·마크다운 변환·삭제 등) 또는 빈 줄 재선택/포커스로 storedMarks가 소실된 경우 복원
          if (anyDocChanged || (anySelectionSet && isEmptyBlockOrBreak)) {
            const baseMarks = newState.storedMarks ?? $from.marks();
            const restored = fontSizeType.create({ size: stickySize }).addToSet(baseMarks);
            return newState.tr.setStoredMarks(restored).setMeta('addToHistory', false);
          }

          return null;
        },
        props: {
          handleDOMEvents: {
            compositionstart(view) {
              const tr = view.state.tr
                .setMeta(fontSizeImePluginKey, { composing: true })
                .setMeta('addToHistory', false);
              view.dispatch(tr);
              return false;
            },
            compositionend(view) {
              const current = fontSizeImePluginKey.getState(view.state);
              const pending = current?.pendingSize;
              const clearTr = view.state.tr
                .setMeta(fontSizeImePluginKey, { composing: false, pendingSize: undefined })
                .setMeta('addToHistory', false);
              view.dispatch(clearTr);

              if (pending !== undefined && !view.isDestroyed) {
                const applyTr = buildFontSizeTransaction(view.state, pending);
                if (applyTr) {
                  view.dispatch(applyTr);
                }
              }
              return false;
            },
          },
        },
      }),
    ];
  },
});

