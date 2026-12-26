// @vitest-environment jsdom
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { InlineMath, BlockMath } from '../editor/extensions/math';
import { MathInputPanel } from './MathInputPanel';
import { useUi } from '../store/uiStore';
import { useSettings } from '../store/settingsStore';
import type { NoteSession } from '../session/NoteSession';

function createMockSession(editor: Editor): NoteSession {
  return {
    id: 'note-math-test',
    editor,
    ui: { readOnly: false },
  } as unknown as NoteSession;
}

describe('MathInputPanel (열려있는 비-AI 수식 입력 창)', () => {
  let editor: Editor;

  beforeEach(() => {
    useSettings.setState({ tool: 'none' });
    useUi.setState({
      mathPanel: { open: true, mode: 'inline', initialLatex: '', editPos: null },
    });
    editor = new Editor({
      extensions: [StarterKit, InlineMath, BlockMath, Markdown],
      content: '<p></p>',
    });
  });

  afterEach(() => {
    cleanup();
    editor.destroy();
  });

  it('1. 한글/영어 수식을 입력하면 실시간 KaTeX 마크다운($...$)을 표시하고, 삽입 후에도 창이 열려 있다', () => {
    const session = createMockSession(editor);
    render(<MathInputPanel session={session} />);

    const input = screen.getByTestId('math-panel-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '2분의 1 + 알파' } });

    expect(screen.getByTestId('math-panel-markdown').textContent).toBe('$\\frac{1}{2} + \\alpha$');

    fireEvent.click(screen.getByTestId('math-panel-insert-btn'));

    // 에디터에 inlineMath 노드로 삽입되고 마크다운으로 직렬화됨
    expect(editor.getMarkdown().trim()).toBe('$\\frac{1}{2} + \\alpha$');
    // 연속 입력을 위해 수식 입력 창은 계속 열려 있어야 함
    expect(useUi.getState().mathPanel.open).toBe(true);
    expect(screen.getByTestId('math-input-panel')).toBeTruthy();
  });

  it('2. 블록 모드($$...$$) 전환 후 일반 한글 포함 수식을 마크다운 블록 수식으로 삽입한다', () => {
    const session = createMockSession(editor);
    render(<MathInputPanel session={session} />);

    fireEvent.click(screen.getByTestId('math-mode-block'));
    const input = screen.getByTestId('math-panel-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '속도 = 거리 / 시간' } });

    expect(screen.getByTestId('math-panel-markdown').textContent).toContain('$$');
    expect(screen.getByTestId('math-panel-markdown').textContent).toContain('\\text{속도}');

    fireEvent.click(screen.getByTestId('math-panel-insert-btn'));
    expect(editor.getMarkdown()).toContain('$$');
    expect(editor.getMarkdown()).toContain('\\frac{\\text{거리}}{\\text{시간}}');
  });

  it('3. 닫기 버튼 클릭 시 수식 입력 창이 닫힌다', () => {
    const session = createMockSession(editor);
    render(<MathInputPanel session={session} />);
    fireEvent.click(screen.getByTestId('math-panel-close'));
    expect(useUi.getState().mathPanel.open).toBe(false);
  });
});
