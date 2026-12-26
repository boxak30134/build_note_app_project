import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';
import katex from 'katex';
import { create } from 'zustand';
import { searchMathSnippets, type MathSnippet } from '../../lib/math/koreanMathSnippets';
import { parseSnippetTemplate, SnippetTabStopManager } from '../../lib/math/snippetTabStopManager';

export interface MathSlashSuggestState {
  open: boolean;
  items: MathSnippet[];
  index: number;
  query: string;
  rect: DOMRect | null;
  select: ((item: MathSnippet) => void) | null;
}

export const useMathSlash = create<MathSlashSuggestState>(() => ({
  open: false,
  items: [],
  index: 0,
  query: '',
  rect: null,
  select: null,
}));

export const mathSlashSuggestKey = new PluginKey('mathSlashSuggestion');
export const mathSlashTabKey = new PluginKey<SnippetTabStopManager>('mathSlashTabStop');
const MATH_SLASH_SKIP_MAP_META = 'mathSlashSkipMap';

const editorManagerMap = new WeakMap<Editor, SnippetTabStopManager>();

export function getSnippetTabManager(editor: Editor): SnippetTabStopManager {
  let mgr = editorManagerMap.get(editor);
  if (!mgr) {
    mgr = new SnippetTabStopManager();
    editorManagerMap.set(editor, mgr);
  }
  return mgr;
}

/**
 * 현재 커서 앞 문단 텍스트에 닫히지 않은 단일 '$'가 있는지 확인해 수식 블록 내부 여부를 판별한다.
 */
export function isCursorInsideDollarMath(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos);
  const textBefore = $pos.parent.textBetween(0, $pos.parentOffset, '', '');
  let unescapedCount = 0;
  for (let i = 0; i < textBefore.length; i++) {
    if (textBefore[i] === '$' && (i === 0 || textBefore[i - 1] !== '\\')) {
      if (textBefore[i + 1] === '$') {
        i += 1;
        continue;
      }
      unescapedCount += 1;
    }
  }
  return unescapedCount % 2 === 1;
}

/**
 * 활성 `$ ... $` 구간을 네이티브 KaTeX `inlineMath` 노드로 확정 변환한다.
 */
export function commitDollarSpanToInlineMath(
  editor: Editor,
  wrapFrom: number,
  wrapTo: number,
): boolean {
  if (!editor || editor.isDestroyed) return false;
  const { state } = editor;
  const docSize = state.doc.content.size;
  const safeFrom = Math.max(0, Math.min(wrapFrom, docSize));
  const safeTo = Math.max(safeFrom, Math.min(wrapTo, docSize));
  if (safeTo - safeFrom < 2) return false;

  const rawText = state.doc.textBetween(safeFrom, safeTo, '', '');
  if (!rawText.startsWith('$') || !rawText.endsWith('$')) return false;

  const latex = rawText.slice(1, -1).trim();
  const inlineMathType = state.schema.nodes.inlineMath;
  if (!inlineMathType || !latex) return false;

  const node = inlineMathType.create({ latex });
  const tr = state.tr
    .setMeta(MATH_SLASH_SKIP_MAP_META, true)
    .replaceWith(safeFrom, safeTo, node);
  tr.setSelection(TextSelection.create(tr.doc, Math.min(tr.doc.content.size, safeFrom + node.nodeSize)));
  editor.view.dispatch(tr);
  return true;
}

/**
 * 슬래시 커맨드 범위(`/적분`)를 스니펫 템플릿으로 치환하고 Tab Stop 세션을 시작한다.
 */
export function insertMathSnippet(
  editor: Editor,
  range: { from: number; to: number },
  snippet: MathSnippet,
): void {
  const manager = getSnippetTabManager(editor);
  const parsed = parseSnippetTemplate(snippet.template);
  const { state } = editor;

  const alreadyInside = manager.isActive() || isCursorInsideDollarMath(state, range.from);
  const insertText = alreadyInside ? parsed.text : `$${parsed.text}$`;
  const basePos = alreadyInside ? range.from : range.from + 1;

  const rootSession = manager.getStack()[0] ?? null;
  const wrapFrom = alreadyInside && rootSession ? rootSession.wrapFrom : range.from;
  const deltaLen = insertText.length - (range.to - range.from);
  const wrapTo =
    alreadyInside && rootSession
      ? rootSession.wrapTo + deltaLen
      : range.from + insertText.length;

  const tr = state.tr
    .setMeta(MATH_SLASH_SKIP_MAP_META, true)
    .insertText(insertText, range.from, range.to);

  // 기존 중첩 부모 세션이 있으면 새 삽입 길이에 맞춰 먼저 매핑
  if (manager.isActive()) {
    manager.applyMapping(tr.mapping);
  }

  const { initialCursorPos } = manager.pushSession({
    basePos,
    parsed,
    wrapFrom,
    wrapTo,
    wrappedWithDollars: !alreadyInside,
  });

  const clampedPos = Math.max(0, Math.min(tr.doc.content.size, initialCursorPos));
  tr.setSelection(TextSelection.create(tr.doc, clampedPos));
  editor.view.dispatch(tr);
}

/**
 * Tab / Shift+Tab / Esc / 외부 클릭에 따른 스니펫 세션 종료 및 커밋을 수행한다.
 */
export function handleSnippetTabMove(editor: Editor, direction: 'next' | 'prev'): boolean {
  const manager = getSnippetTabManager(editor);
  if (!manager.isActive()) return false;

  if (direction === 'prev') {
    const res = manager.prevStop();
    if (!res.moved || res.targetPos === null) return true;
    const tr = editor.state.tr
      .setMeta(MATH_SLASH_SKIP_MAP_META, true)
      .setSelection(TextSelection.create(editor.state.doc, Math.min(editor.state.doc.content.size, res.targetPos)));
    editor.view.dispatch(tr);
    return true;
  }

  const rootBefore = manager.getStack()[0] ?? null;
  const res = manager.nextStop();
  if (!res.moved) return false;

  // 최상위(루트) 세션이 $0에 도달해 완전히 종료되면 $...$를 네이티브 inlineMath로 커밋
  if (res.finished && !manager.isActive() && rootBefore?.wrappedWithDollars) {
    if (commitDollarSpanToInlineMath(editor, rootBefore.wrapFrom, rootBefore.wrapTo)) {
      return true;
    }
  }

  if (res.targetPos !== null) {
    const pos = Math.max(0, Math.min(editor.state.doc.content.size, res.targetPos));
    const tr = editor.state.tr
      .setMeta(MATH_SLASH_SKIP_MAP_META, true)
      .setSelection(TextSelection.create(editor.state.doc, pos));
    editor.view.dispatch(tr);
  }
  return true;
}

export function exitSnippetSessions(editor: Editor): boolean {
  const manager = getSnippetTabManager(editor);
  if (!manager.isActive()) return false;
  const cleared = manager.exitAll();
  const root = cleared[0];
  if (root?.wrappedWithDollars) {
    if (commitDollarSpanToInlineMath(editor, root.wrapFrom, root.wrapTo)) {
      return true;
    }
  }
  // 데코레이션 리프레시용 빈 트랜잭션
  editor.view.dispatch(editor.state.tr.setMeta(MATH_SLASH_SKIP_MAP_META, true));
  return true;
}

export const MathSlash = Extension.create({
  name: 'mathSlash',

  addProseMirrorPlugins() {
    const editor = this.editor;
    const manager = getSnippetTabManager(editor);

    const tabPlugin = new Plugin<SnippetTabStopManager>({
      key: mathSlashTabKey,
      state: {
        init: () => manager,
        apply(tr, mgr) {
          if (tr.docChanged && !tr.getMeta(MATH_SLASH_SKIP_MAP_META)) {
            mgr.applyMapping(tr.mapping);
          }
          // 스니펫 활성 중 사용자가 수식 범위 바깥을 클릭/이동하면 세션 자동 종료
          if (mgr.isActive() && tr.selectionSet && !tr.getMeta(MATH_SLASH_SKIP_MAP_META)) {
            const root = mgr.getStack()[0];
            if (root && (tr.selection.from < root.wrapFrom || tr.selection.to > root.wrapTo)) {
              const cleared = mgr.exitAll();
              const topRoot = cleared[0];
              if (topRoot?.wrappedWithDollars) {
                queueMicrotask(() => {
                  commitDollarSpanToInlineMath(editor, topRoot.wrapFrom, topRoot.wrapTo);
                });
              }
            }
          }
          return mgr;
        },
      },
      props: {
        handleKeyDown(view, event) {
          // 슬래시 메뉴가 열려 있을 때는 Suggestion 키 핸들러 우선
          const suggestOpen = useMathSlash.getState().open;
          if (suggestOpen) return false;
          if (!manager.isActive()) return false;

          if (event.key === 'Tab') {
            event.preventDefault();
            return handleSnippetTabMove(editor, event.shiftKey ? 'prev' : 'next');
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            return exitSnippetSessions(editor);
          }
          void view;
          return false;
        },
        decorations(state) {
          if (!manager.isActive()) return DecorationSet.empty;
          const root = manager.getStack()[0];
          if (!root) return DecorationSet.empty;

          const docSize = state.doc.content.size;
          const from = Math.max(0, Math.min(root.wrapFrom, docSize));
          const to = Math.max(from, Math.min(root.wrapTo, docSize));
          const decos: Decoration[] = [];

          if (to > from) {
            decos.push(
              Decoration.inline(from, to, {
                class: 'math-slash-active-wrap',
              }),
            );
          }

          const currentStop = manager.getCurrentStop();
          if (currentStop) {
            const sFrom = Math.max(from, Math.min(currentStop.from, docSize));
            const sTo = Math.max(sFrom, Math.min(currentStop.to, docSize));
            if (sTo > sFrom) {
              decos.push(Decoration.inline(sFrom, sTo, { class: 'math-tab-stop-active' }));
            } else {
              decos.push(
                Decoration.widget(sFrom, () => {
                  const dot = document.createElement('span');
                  dot.className = 'math-tab-stop-caret';
                  dot.setAttribute('aria-hidden', 'true');
                  return dot;
                }),
              );
            }
          }

          // 편집 중인 수식의 실시간 KaTeX 미리보기 위젯
          const rawMath = state.doc.textBetween(from, to, '', '');
          const innerLatex =
            rawMath.startsWith('$') && rawMath.endsWith('$') && rawMath.length >= 2
              ? rawMath.slice(1, -1).trim()
              : rawMath.trim();
          decos.push(
            Decoration.widget(
              to,
              () => {
                const badge = document.createElement('span');
                badge.className = 'math-slash-live-katex';
                badge.contentEditable = 'false';
                try {
                  katex.render(innerLatex || '\\square', badge, {
                    throwOnError: false,
                    displayMode: false,
                  });
                } catch {
                  badge.textContent = innerLatex;
                }
                return badge;
              },
              { side: 1 },
            ),
          );

          return DecorationSet.create(state.doc, decos);
        },
      },
    });

    const suggestPlugin = Suggestion<MathSnippet, MathSnippet>({
      editor,
      pluginKey: mathSlashSuggestKey,
      char: '/',
      allowSpaces: false,
      allowedPrefixes: null,
      items: ({ query }) => searchMathSnippets(query),
      command: ({ editor: ed, range, props }) => {
        insertMathSnippet(ed, range, props);
      },
      render: () => {
        const update = (p: SuggestionProps<MathSnippet, MathSnippet>) =>
          useMathSlash.setState((s) => ({
            open: p.items.length > 0,
            items: p.items,
            index: s.query === p.query ? Math.min(s.index, Math.max(0, p.items.length - 1)) : 0,
            query: p.query,
            rect: p.clientRect?.() ?? null,
            select: (item) => p.command(item),
          }));

        return {
          onStart: update,
          onUpdate: update,
          onExit: () => useMathSlash.setState({ open: false, items: [], select: null, rect: null }),
          onKeyDown: ({ event }: SuggestionKeyDownProps) => {
            const st = useMathSlash.getState();
            if (!st.open || st.items.length === 0) return false;
            if (event.key === 'ArrowDown') {
              useMathSlash.setState({ index: (st.index + 1) % st.items.length });
              return true;
            }
            if (event.key === 'ArrowUp') {
              useMathSlash.setState({ index: (st.index - 1 + st.items.length) % st.items.length });
              return true;
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              const item = st.items[st.index];
              if (item) {
                st.select?.(item);
                return true;
              }
            }
            if (event.key === 'Escape') {
              useMathSlash.setState({ open: false, items: [], select: null, rect: null });
              return true;
            }
            return false;
          },
        };
      },
    });

    return [tabPlugin, suggestPlugin];
  },
});
