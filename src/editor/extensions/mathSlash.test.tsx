// @vitest-environment jsdom
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { InlineMath, BlockMath } from './math';
import {
  MathSlash,
  exitSnippetSessions,
  getSnippetTabManager,
  handleSnippetTabMove,
  insertMathSnippet,
  useMathSlash,
} from './mathSlash';
import { searchMathSnippets } from '../../lib/math/koreanMathSnippets';
import { MathSlashMenu } from '../../components/MathSlashMenu';

function typeAtCursor(editor: Editor, text: string) {
  const { from } = editor.state.selection;
  editor.view.dispatch(editor.state.tr.insertText(text, from, from));
}

describe('MathSlash & MathSlashMenu (슬래시 수식 스니펫, Tab 스톱, KaTeX 즉시 렌더링)', () => {
  let editor: Editor;

  beforeEach(() => {
    useMathSlash.setState({ open: false, items: [], index: 0, query: '', rect: null, select: null });
    editor = new Editor({
      extensions: [StarterKit, InlineMath, BlockMath, Markdown, MathSlash],
      content: '<p></p>',
    });
  });

  afterEach(() => {
    cleanup();
    editor.destroy();
  });

  it('1. 검증 시나리오: /적분 입력 → Enter → 0 → Tab → 1 → Tab → x^2 → Tab → x → Tab 시 KaTeX 수식으로 완성된다', () => {
    // 1) '/적분' 입력
    typeAtCursor(editor, '/적분');
    const intSnippet = searchMathSnippets('적분')[0];
    expect(intSnippet.command).toBe('/적분');

    // 2) Enter(스니펫 확정) → $ ... $ 로 자동 래핑되고 커서는 $1 위치에 놓임
    const endPos = editor.state.selection.from;
    insertMathSnippet(editor, { from: endPos - 3, to: endPos }, intSnippet);

    const mgr = getSnippetTabManager(editor);
    expect(mgr.isActive()).toBe(true);
    expect(mgr.getCurrentStop()?.index).toBe(1);

    // 편집 중 실시간 KaTeX 미리보기 위젯이 표시됨
    expect(editor.view.dom.querySelector('.math-slash-live-katex')).toBeTruthy();

    // 3) '0' 입력 → Tab ($2) → '1' 입력 → Tab ($3) → 'x^2' 입력 → Tab ($4) → 'x' 입력
    typeAtCursor(editor, '0');
    expect(handleSnippetTabMove(editor, 'next')).toBe(true);
    expect(mgr.getCurrentStop()?.index).toBe(2);

    typeAtCursor(editor, '1');
    expect(handleSnippetTabMove(editor, 'next')).toBe(true);
    expect(mgr.getCurrentStop()?.index).toBe(3);

    typeAtCursor(editor, 'x^2');
    expect(handleSnippetTabMove(editor, 'next')).toBe(true);
    expect(mgr.getCurrentStop()?.index).toBe(4);

    typeAtCursor(editor, 'x');

    // 4) 최종 Tab → $0 도달, 세션 종료 및 네이티브 inlineMath KaTeX 노드 변환
    expect(handleSnippetTabMove(editor, 'next')).toBe(true);
    expect(mgr.isActive()).toBe(false);

    expect(editor.getMarkdown().trim()).toBe('$\\int_{0}^{1} x^2 \\, dx$');
    const katexEl = editor.view.dom.querySelector('.math-inline .katex');
    expect(katexEl).toBeTruthy();
  });

  it('2. Shift+Tab으로 이전 탭 스톱으로 이동하고, 수식 내부에서 중첩 삽입 시 이중 $를 붙이지 않는다', () => {
    typeAtCursor(editor, '/극한');
    const limSnippet = searchMathSnippets('극한')[0];
    const endPos = editor.state.selection.from;
    insertMathSnippet(editor, { from: endPos - 3, to: endPos }, limSnippet);

    const mgr = getSnippetTabManager(editor);
    typeAtCursor(editor, 'x');
    handleSnippetTabMove(editor, 'next'); // $2
    expect(mgr.getCurrentStop()?.index).toBe(2);

    // $2 내부에서 /분수 중첩 삽입 (이미 수식 내부이므로 $...$ 중복 래핑 금지)
    typeAtCursor(editor, '/분수');
    const cur = editor.state.selection.from;
    const fracSnippet = searchMathSnippets('분수')[0];
    insertMathSnippet(editor, { from: cur - 3, to: cur }, fracSnippet);

    expect(mgr.getStack().length).toBe(2);
    typeAtCursor(editor, '1');
    handleSnippetTabMove(editor, 'next'); // inner $2
    typeAtCursor(editor, '2');
    handleSnippetTabMove(editor, 'next'); // inner $0 -> pop back to outer $2

    // Shift+Tab으로 outer $1로 되돌아가기
    expect(mgr.getStack().length).toBe(1);
    expect(handleSnippetTabMove(editor, 'prev')).toBe(true);
    expect(mgr.getCurrentStop()?.index).toBe(1);

    // Esc로 즉시 확정
    expect(exitSnippetSessions(editor)).toBe(true);
    expect(mgr.isActive()).toBe(false);
    expect(editor.getMarkdown().trim()).toBe('$\\lim_{x \\to \\frac{1}{2}}$');
  });

  it('3. MathSlashMenu 드롭다운은 KaTeX 미리보기를 표시하고 pointerDown 터치 시 포커스를 유지하며 즉시 삽입한다', () => {
    const items = searchMathSnippets('분수');
    let selectedCmd = '';
    useMathSlash.setState({
      open: true,
      items,
      index: 0,
      query: '분수',
      rect: new DOMRect(100, 100, 10, 20),
      select: (it) => {
        selectedCmd = it.command;
      },
    });

    render(<MathSlashMenu />);
    const menu = screen.getByTestId('math-slash-menu');
    expect(menu.textContent).toContain('/분수');
    expect(menu.textContent).toContain('/frac');
    expect(menu.querySelector('.katex')).toBeTruthy();

    const itemBtn = screen.getByTestId('math-slash-item-frac');
    const ev = new PointerEvent('pointerdown', { bubbles: true, cancelable: true });
    fireEvent(itemBtn, ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(selectedCmd).toBe('/분수');
  });
});
