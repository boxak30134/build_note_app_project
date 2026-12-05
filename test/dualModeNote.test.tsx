// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { db, emptyNote, type NoteRecord } from '../src/storage/db';
import { NoteSession } from '../src/session/NoteSession';
import * as noteSessionMod from '../src/session/NoteSession';
import { NoteWorkspace } from '../src/components/NoteWorkspace';
import { LeftSidebar } from '../src/components/LeftSidebar';
import { Toolbar } from '../src/components/Toolbar';
import { InkBox, INKBOX_DPR } from '../src/components/canvas/InkBox';
import { convertDrawingModeToText, convertTextModeToDrawing } from '../src/core/dualMode/modeConverter';
import { useSettings } from '../src/store/settingsStore';
import { useTabs } from '../src/store/tabsStore';
import { resetGlobalPalmState } from '../src/core/android/androidDeployment';

vi.mock('../src/search/searchClient', () => ({
  indexNote: vi.fn(),
  unindexNote: vi.fn(),
  searchRelated: vi.fn().mockResolvedValue([]),
}));

function makeMockCtx() {
  return {
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    drawImage: vi.fn(),
    setLineDash: vi.fn(),
    strokeRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
}

function makePointer(type: string, pointerType: string, x: number, y: number, pointerId = 9) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: pointerId },
    pointerType: { value: pointerType },
    clientX: { value: x },
    clientY: { value: y },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    pressure: { value: 0.7 },
    getCoalescedEvents: {
      value: () => [{ clientX: x, clientY: y, pressure: 0.7, pointerType, pointerId }],
    },
    getPredictedEvents: { value: () => [] },
  });
  return ev;
}

function createRecord(id: string, noteMode: 'drawing' | 'text', text = '초기 본문 텍스트'): NoteRecord {
  return emptyNote({
    id,
    title: 'Dual Mode Note',
    noteMode,
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    },
    markdown: text,
    plainText: text,
  });
}

describe('REQ_dual_mode_note: 듀얼 모드 노트 생성·격리·무손실 전환', () => {
  const activeSessions: NoteSession[] = [];
  const trackSession = (rec: NoteRecord) => {
    const s = new NoteSession(rec);
    activeSessions.push(s);
    return s;
  };

  beforeEach(() => {
    cleanup();
    resetGlobalPalmState();
    useSettings.setState({ tool: 'none', mouseDraw: false, docFormat: 'continuous', fontSize: 16 });
  });

  afterEach(async () => {
    while (activeSessions.length > 0) {
      activeSessions.pop()?.destroy();
    }
    await new Promise((r) => setTimeout(r, 25));
    cleanup();
    resetGlobalPalmState();
    vi.restoreAllMocks();
  });

  it('1. 사이드바 새 노트 메뉴에서 드로잉 전용 / 텍스트 전용 모드를 선택 생성하고 툴바에서 상호 전환한다', async () => {
    const addedRecords: NoteRecord[] = [];
    vi.spyOn(db.notes, 'add').mockImplementation((async (rec: NoteRecord) => {
      addedRecords.push(rec);
      return rec.id;
    }) as never);
    const openTabSpy = vi.spyOn(useTabs.getState(), 'openTab').mockImplementation(() => {});

    render(<LeftSidebar />);
    const newNoteBtn = screen.getByTestId('new-note-btn');
    fireEvent.click(newNoteBtn);
    expect(screen.getByTestId('new-note-mode-menu')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByTestId('new-note-drawing-btn'));
    });
    expect(addedRecords[0]?.noteMode).toBe('drawing');
    expect(openTabSpy).toHaveBeenCalledWith(addedRecords[0].id);

    fireEvent.click(newNoteBtn);
    await act(async () => {
      fireEvent.click(screen.getByTestId('new-note-text-btn'));
    });
    expect(addedRecords[1]?.noteMode).toBe('text');

    // 툴바 모드 토글 검증
    const session = trackSession(createRecord('toolbar-switch-note', 'text', '툴바 전환 테스트'));
    useTabs.setState({ activeTabId: session.id, tabs: [session.id] });
    vi.spyOn(noteSessionMod, 'getSession').mockImplementation((id) =>
      id === session.id ? session : undefined,
    );

    render(<Toolbar />);
    expect(session.ui.noteMode).toBe('text');

    act(() => {
      fireEvent.click(screen.getByTestId('mode-btn-drawing'));
    });
    expect(session.ui.noteMode).toBe('drawing');

    act(() => {
      fireEvent.click(screen.getByTestId('mode-btn-text'));
    });
    expect(session.ui.noteMode).toBe('text');

    // 텍스트 모드에서는 [드로잉 박스] 삽입 버튼이 노출되고 클릭 시 InkBox 추가
    act(() => {
      fireEvent.click(screen.getByTestId('insert-inkbox-btn'));
    });
    expect(session.ui.inkBoxes.length).toBe(1);

    session.destroy();
  });

  it('2. drawing 모드에서는 DualInkCanvas(desynchronized:true)가 마운트되고, text 모드에서는 전체 페이지 배경 캔버스가 DOM에서 제거된다', async () => {
    const getCtxCalls: Array<CanvasRenderingContext2DSettings | undefined> = [];
    const mockCtx = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      _kind: string,
      opts?: CanvasRenderingContext2DSettings,
    ) {
      getCtxCalls.push(opts);
      return mockCtx;
    } as never);

    // A) text 모드 검증: 전체 페이지 배경 캔버스 0개 & TipTap 편집 가능
    const textSession = trackSession(createRecord('mode-isolation-text', 'text', '텍스트 노트 본문'));
    vi.spyOn(noteSessionMod, 'openSession').mockResolvedValue(textSession);
    useSettings.setState({ tool: 'none' });

    const { rerender } = render(<NoteWorkspace noteId={textSession.id} active={true} />);
    const viewport = await screen.findByTestId('note-viewport');
    const textPage = await screen.findByTestId('note-page');
    Object.defineProperty(viewport, 'clientHeight', { value: 900, configurable: true });
    Object.defineProperty(textPage, 'offsetWidth', { value: 800, configurable: true });
    Object.defineProperty(textPage, 'offsetHeight', { value: 1200, configurable: true });
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 800, bottom: 900, width: 800, height: 900, x: 0, y: 0, toJSON: () => ({}),
    });
    vi.spyOn(textPage, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, x: 0, y: 0, toJSON: () => ({}),
    });
    expect(textPage.dataset.noteMode).toBe('text');
    expect(screen.queryByTestId('dual-ink-canvas')).toBeNull();
    expect(screen.queryByTestId('ink-canvas-committed')).toBeNull();
    expect(screen.queryByTestId('ink-canvas-wet')).toBeNull();
    expect(textSession.editor.isEditable).toBe(true);

    // B) drawing 모드 전환: DualInkCanvas 마운트 + desynchronized:true + TipTap 편집 차단
    act(() => {
      textSession.switchNoteMode('drawing');
    });
    rerender(<NoteWorkspace noteId={textSession.id} active={true} />);
    const drawingPage = await screen.findByTestId('note-page');
    expect(drawingPage.dataset.noteMode).toBe('drawing');
    expect(screen.getByTestId('dual-ink-canvas')).toBeTruthy();
    const wetCanvas = screen.getByTestId('ink-canvas-wet');
    expect(wetCanvas).toBeTruthy();
    act(() => {
      drawingPage.dispatchEvent(makePointer('pointerdown', 'pen', 120, 140, 21));
      drawingPage.dispatchEvent(makePointer('pointerup', 'pen', 120, 140, 21));
    });
    expect(textSession.editor.isEditable).toBe(false);
    expect(getCtxCalls.some((o) => o && o.desynchronized === true)).toBe(true);
  });

  it('3. drawing 모드 더블탭으로 독립 TextBox를 생성/편집하고, text 모드 InkBox는 DPR 3x 및 S-Pen 잠금 드로잉과 세로 리사이즈를 수행한다', async () => {
    const mockCtx = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx as never);

    // A) drawing 모드 더블탭 TextBox 생성·편집
    const drawSession = trackSession(createRecord('dblclick-textbox-note', 'drawing', ''));
    vi.spyOn(noteSessionMod, 'openSession').mockResolvedValue(drawSession);
    useSettings.setState({ tool: 'pencil' });

    render(<NoteWorkspace noteId={drawSession.id} active={true} />);
    const pageEl = await screen.findByTestId('note-page');
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, x: 0, y: 0, toJSON: () => ({}),
    });

    await act(async () => {
      pageEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 160, clientY: 220 }));
    });

    const createdBoxes = drawSession.ui.textObjects;
    expect(createdBoxes.length).toBe(1);
    expect(createdBoxes[0].x).toBe(160);
    expect(createdBoxes[0].y).toBe(220);

    const input = screen.getByTestId(`text-object-input-${createdBoxes[0].id}`) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '더블탭 상자 메모' } });
    fireEvent.blur(input);
    expect(drawSession.ui.textObjects[0]?.text).toBe('더블탭 상자 메모');
    drawSession.destroy();

    cleanup();

    // B) text 모드 InkBox S-Pen 잠금 드로잉(DPR 3x) 및 세로 리사이즈
    const textSession = trackSession(createRecord('inkbox-lock-note', 'text', '본문'));
    const box = textSession.addInkBox({ x: 40, y: 120, width: 640, height: 360 });
    render(<InkBox session={textSession} box={box} />);

    const canvas = screen.getByTestId(`ink-box-canvas-${box.id}`) as HTMLCanvasElement;
    const captureSpy = vi.fn();
    canvas.setPointerCapture = captureSpy;
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      top: 100, left: 50, right: 690, bottom: 460, width: 640, height: 360, x: 50, y: 100, toJSON: () => ({}),
    });
    expect(canvas.width).toBe(640 * INKBOX_DPR);
    expect(canvas.height).toBe(360 * INKBOX_DPR);

    const down = makePointer('pointerdown', 'pen', 110, 180, 12);
    const move = makePointer('pointermove', 'pen', 210, 240, 12);
    const up = makePointer('pointerup', 'pen', 210, 240, 12);
    act(() => {
      canvas.dispatchEvent(down);
      canvas.dispatchEvent(move);
      canvas.dispatchEvent(up);
    });

    expect(down.defaultPrevented).toBe(true);
    expect(move.defaultPrevented).toBe(true);
    expect(captureSpy).toHaveBeenCalledWith(12);
    const updatedBox = textSession.ui.inkBoxes.find((b) => b.id === box.id)!;
    expect(updatedBox.strokes.length).toBe(1);
    expect(updatedBox.strokes[0].points[0][0]).toBeCloseTo(60, 1);
    expect(updatedBox.strokes[0].points[0][1]).toBeCloseTo(80, 1);

    // 세로 리사이즈 핸들 드래그 검증
    const resizeBtn = screen.getByTestId(`ink-box-resize-${box.id}`);
    act(() => {
      fireEvent.pointerDown(resizeBtn, { clientY: 460 });
      window.dispatchEvent(new PointerEvent('pointermove', { clientY: 540, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointerup', { clientY: 540, bubbles: true }));
    });
    expect(textSession.ui.inkBoxes.find((b) => b.id === box.id)?.height).toBe(440);

    textSession.destroy();
  });

  it('4. modeConverter와 switchNoteMode가 text <-> drawing 왕복 시 좌표 오프셋 변환과 텍스트를 100% 무손실 보존하고 Ctrl+Z로 복원한다', () => {
    const pages = [{ id: 'p1', size: 'A4' as const, style: 'plain' as const, orientation: 'portrait' as const }];
    const textInput = {
      docJson: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '첫 번째 문단' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '두 번째 문단' }] },
        ],
      },
      pageStrokes: [],
      inkBoxes: [
        {
          id: 'box-1',
          pageId: 'p1',
          x: 100,
          y: 240,
          width: 640,
          height: 360,
          strokes: [
            {
              id: 'st-local-1',
              tool: 'pencil' as const,
              color: '#000000',
              size: 4,
              points: [
                [15, 25, 0.5] as [number, number, number],
                [85, 65, 0.8] as [number, number, number],
              ],
            },
          ],
          zIndex: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      textObjects: [],
      pages,
    };

    // 1. text -> drawing
    const drawingSnap = convertTextModeToDrawing(textInput);
    expect(drawingSnap.noteMode).toBe('drawing');
    expect(drawingSnap.pageStrokes.length).toBe(1);
    expect(drawingSnap.pageStrokes[0].points[0][0]).toBe(115);
    expect(drawingSnap.pageStrokes[0].points[0][1]).toBe(265);
    expect(drawingSnap.pageStrokes[0].points[1][0]).toBe(185);
    expect(drawingSnap.pageStrokes[0].points[1][1]).toBe(305);
    expect(drawingSnap.textObjects.map((t) => t.text)).toEqual(['첫 번째 문단', '두 번째 문단']);

    // 2. drawing -> text (더블탭 TextBox 1개 추가 포함)
    const backToText = convertDrawingModeToText({
      ...drawingSnap,
      textObjects: [
        ...drawingSnap.textObjects,
        {
          id: 'tb-extra',
          pageId: 'p1',
          x: 120,
          y: 400,
          text: '드로잉에서 추가한 텍스트',
          fontSize: 16,
          color: '#1e293b',
          createdAt: 2,
          updatedAt: 2,
        },
      ],
      pages,
    });
    expect(backToText.noteMode).toBe('text');
    expect(backToText.inkBoxes.length).toBe(1);
    const restoredBox = backToText.inkBoxes[0];
    const restoredStroke = restoredBox.strokes[0];
    expect(restoredStroke.points[0][0] + restoredBox.x).toBe(115);
    expect(restoredStroke.points[0][1] + restoredBox.y).toBe(265);
    expect(restoredStroke.points[1][0] + restoredBox.x).toBe(185);
    expect(restoredStroke.points[1][1] + restoredBox.y).toBe(305);

    const mergedParagraphTexts = (backToText.docJson.content ?? []).map(
      (n) => (n.content ?? []).map((c) => c.text ?? '').join(''),
    );
    expect(mergedParagraphTexts).toEqual([
      '첫 번째 문단',
      '두 번째 문단',
      '드로잉에서 추가한 텍스트',
    ]);

    // 3. NoteSession switchNoteMode & CompositeHistoryManager Undo/Redo 왕복 검증
    const session = trackSession(createRecord('roundtrip-history-note', 'text', '원본 본문'));
    session.addInkBox({
      x: 50,
      y: 100,
      strokes: [
        {
          id: 's-rt',
          tool: 'pencil',
          color: '#ef4444',
          size: 3,
          points: [[10, 20, 0.5], [40, 50, 0.7]],
        },
      ],
    });
    expect(session.switchNoteMode('drawing')).toBe(true);
    expect(session.ui.noteMode).toBe('drawing');
    expect(session.strokes.getAll()[0].points[0]).toEqual([60, 120, 0.5]);
    expect(session.ui.textObjects.some((t) => t.text.includes('원본 본문'))).toBe(true);

    // Ctrl+Z (Undo) -> 직전 text 모드 및 InkBox/본문 완벽 복원
    expect(session.history.canUndo).toBe(true);
    session.undo();
    expect(session.ui.noteMode).toBe('text');
    expect(session.strokes.getAll().length).toBe(0);
    expect(session.ui.inkBoxes.length).toBe(1);
    expect(session.ui.inkBoxes[0].strokes[0].points[0]).toEqual([10, 20, 0.5]);
  });
});
