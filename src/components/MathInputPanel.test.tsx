// @vitest-environment jsdom
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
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

function drawCanvasStroke(canvas: HTMLElement, pts: Array<[number, number]>, pointerId = 1) {
  const [first, ...rest] = pts;
  fireEvent.pointerDown(canvas, { pointerId, clientX: first[0], clientY: first[1], pointerType: 'pen' });
  for (const [x, y] of rest) {
    fireEvent.pointerMove(canvas, { pointerId, clientX: x, clientY: y, pointerType: 'pen' });
  }
  const last = pts[pts.length - 1];
  fireEvent.pointerUp(canvas, { pointerId, clientX: last[0], clientY: last[1], pointerType: 'pen' });
}

describe('MathInputPanel (펜글씨 기반 수식·영어·한글 마크다운 입력 창)', () => {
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
    vi.restoreAllMocks();
  });

  it('1. 기존 기호 팔레트 버튼은 제거되고 펜글씨 캔버스가 표시되며, 포인터 이벤트가 상위 뷰포트로 전파되지 않는다', () => {
    const parentPointerDown = vi.fn();
    const session = createMockSession(editor);
    render(
      <div onPointerDown={parentPointerDown}>
        <MathInputPanel session={session} />
      </div>,
    );

    expect(screen.queryByTitle('분수 (\\frac)')).toBeNull();
    const canvas = screen.getByTestId('math-handwriting-canvas');
    expect(canvas.style.touchAction).toBe('none');

    drawCanvasStroke(canvas, [[50, 20], [50, 100]]);
    expect(parentPointerDown).not.toHaveBeenCalled();
    expect((screen.getByTestId('math-panel-input') as HTMLInputElement).value).toBe('1');
  });

  it('2. 수식 모드에서 펜글씨 입력 후 마크다운 수식($...$)으로 삽입되고 창이 계속 열려 있다', () => {
    const session = createMockSession(editor);
    render(<MathInputPanel session={session} />);

    const canvas = screen.getByTestId('math-handwriting-canvas');
    // '1' 그리기
    drawCanvasStroke(canvas, [[30, 20], [30, 100]]);

    expect(screen.getByTestId('math-panel-markdown').textContent).toBe('$1$');
    fireEvent.click(screen.getByTestId('math-panel-insert-btn'));

    expect(editor.getMarkdown().trim()).toBe('$1$');
    expect(useUi.getState().mathPanel.open).toBe(true);
  });

  it('3. 영어 및 한글 모드로 전환해 펜글씨를 마크다운 텍스트로 입력할 수 있다', () => {
    const session = createMockSession(editor);
    render(<MathInputPanel session={session} />);

    const canvas = screen.getByTestId('math-handwriting-canvas');

    // 영어 모드: 'v'
    fireEvent.click(screen.getByTestId('handwriting-mode-english'));
    drawCanvasStroke(canvas, [[24, 30], [50, 84], [76, 30]]);
    expect((screen.getByTestId('math-panel-input') as HTMLInputElement).value).toBe('v');
    fireEvent.click(screen.getByTestId('math-panel-insert-btn'));
    expect(editor.getMarkdown()).toContain('v');

    // 한글 모드: 'ㄱ' + 'ㅏ' -> '가'
    fireEvent.click(screen.getByTestId('handwriting-mode-korean'));
    drawCanvasStroke(canvas, [[20, 30], [70, 30], [68, 95]]);
    drawCanvasStroke(canvas, [[105, 25], [105, 95]]);
    drawCanvasStroke(canvas, [[105, 60], [140, 60]]);
    expect((screen.getByTestId('math-panel-input') as HTMLInputElement).value).toBe('가');
    fireEvent.click(screen.getByTestId('math-panel-insert-btn'));
    expect(editor.getMarkdown()).toContain('가');
  });
});
