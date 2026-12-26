// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OverlayLayer } from './OverlayLayer';
import { CompositeHistoryManager } from '../core/history/CompositeHistoryManager';
import { StrokeStore, type Stroke } from '../core/strokes/StrokeStore';
import { useSessions } from '../store/sessionStore';
import type { NoteSession } from '../session/NoteSession';

function makeStroke(id: string, pts: Array<[number, number]>): Stroke {
  return {
    id,
    tool: 'pencil',
    color: '#000000',
    size: 4,
    points: pts.map(([x, y]) => [x, y, 0.5]),
  };
}

describe('LassoMathModal & OverlayLayer (올가미 선택 → 오프라인 LaTeX 변환 및 텍스트 상자 삽입)', () => {
  const noteId = 'test-note-lasso-math';
  let history: CompositeHistoryManager;
  let strokes: StrokeStore;
  let mockSession: NoteSession;
  let addedTextObjects: Array<{ pageId: string; x: number; y: number; text: string }>;

  beforeEach(() => {
    addedTextObjects = [];
    history = new CompositeHistoryManager();
    strokes = new StrokeStore(history, [makeStroke('s-1', [[30, 40], [30, 100]])]);

    useSessions.getState().patch(noteId, {
      loaded: true,
      readOnly: false,
      lassoIds: ['s-1'],
      moveMode: false,
      zoom: 1,
      annotations: [],
      citations: [],
      pages: [{ id: 'page-1', size: 'A4', style: 'plain', orientation: 'portrait' }],
      textObjects: [],
    });

    const pageEl = document.createElement('div');
    document.body.appendChild(pageEl);

    mockSession = {
      id: noteId,
      strokes,
      pageEl,
      scrollEl: null,
      host: document.createElement('div'),
      editor: {
        isDestroyed: false,
        on: vi.fn(),
        off: vi.fn(),
      } as unknown as NoteSession['editor'],
      ui: {
        get lassoIds() {
          return useSessions.getState().sessions[noteId]?.lassoIds ?? [];
        },
        get moveMode() {
          return false;
        },
        get zoom() {
          return 1;
        },
        get annotations() {
          return [];
        },
        get citations() {
          return [];
        },
        get pages() {
          return useSessions.getState().sessions[noteId]?.pages ?? [];
        },
        get openAnnotationId() {
          return null;
        },
        get openCitationId() {
          return null;
        },
        get streamingAnnotationIds() {
          return {};
        },
      },
      patch: (p: Record<string, unknown>) => useSessions.getState().patch(noteId, p),
      addTextObject: vi.fn((obj: { pageId: string; x: number; y: number; text: string }) => {
        addedTextObjects.push(obj);
        return { id: 'txt-1', ...obj };
      }),
    } as unknown as NoteSession;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. 올가미 선택 시 [수식 → LaTeX (오프라인)] 버튼 클릭 → 미리보기 모달 → [삽입] 시 텍스트 상자 생성 및 원본 잉크 교체', async () => {
    render(<OverlayLayer session={mockSession} />);

    const btn = screen.getByTestId('lasso-math-to-latex-btn');
    expect(btn.textContent).toContain('수식 → LaTeX (오프라인)');

    fireEvent.click(btn);

    const modal = await screen.findByTestId('lasso-math-modal');
    expect(modal).toBeTruthy();

    const latexInput = screen.getByTestId('lasso-math-latex-input') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(latexInput.value).toBe('$ 1 $');
    });

    // 사용자가 편집창에서 수식 수정
    fireEvent.change(latexInput, { target: { value: '$ \\frac{1}{2} $' } });
    expect(screen.getByTestId('lasso-math-katex-preview').innerHTML).toContain('katex');

    // [원본 잉크 교체] 기본 체크 상태 확인 후 삽입
    const replaceCheck = screen.getByTestId('lasso-math-replace-ink') as HTMLInputElement;
    expect(replaceCheck.checked).toBe(true);

    fireEvent.click(screen.getByTestId('lasso-math-insert-btn'));

    expect(addedTextObjects.length).toBe(1);
    expect(addedTextObjects[0].text).toBe('$ \\frac{1}{2} $');
    expect(strokes.getAll().length).toBe(0);
    expect(useSessions.getState().sessions[noteId]?.lassoIds).toEqual([]);
  });

  it('2. [원본 잉크 교체] 체크 해제 시 텍스트 상자만 삽입하고 기존 손글씨 스트로크를 유지한다', async () => {
    render(<OverlayLayer session={mockSession} />);
    fireEvent.click(screen.getByTestId('lasso-math-to-latex-btn'));

    const replaceCheck = (await screen.findByTestId('lasso-math-replace-ink')) as HTMLInputElement;
    fireEvent.click(replaceCheck);
    expect(replaceCheck.checked).toBe(false);

    await waitFor(() => {
      expect((screen.getByTestId('lasso-math-insert-btn') as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(screen.getByTestId('lasso-math-insert-btn'));

    expect(addedTextObjects.length).toBe(1);
    expect(strokes.getAll().length).toBe(1);
  });
});
