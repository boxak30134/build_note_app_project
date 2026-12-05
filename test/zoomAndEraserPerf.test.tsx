// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Toolbar } from '../src/components/Toolbar';
import { NoteWorkspace } from '../src/components/NoteWorkspace';
import { InkCanvas } from '../src/canvas/InkCanvas';
import { drawStrokeCached } from '../src/canvas/render';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';
import { StrokeStore, type Stroke } from '../src/core/strokes/StrokeStore';
import { thumbnailPipeline } from '../src/core/page/thumbnailPipeline';
import { resetGlobalPalmState } from '../src/core/android/androidDeployment';
import { useSettings } from '../src/store/settingsStore';
import { useSessions } from '../src/store/sessionStore';
import * as noteSessionMod from '../src/session/NoteSession';
import type { NoteRecord } from '../src/storage/db';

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

function makePointer(type: string, pointerType: string, x: number, y: number, pointerId = 7) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: pointerId },
    pointerType: { value: pointerType },
    clientX: { value: x },
    clientY: { value: y },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    pressure: { value: 0.6 },
    getCoalescedEvents: {
      value: () => [{ clientX: x, clientY: y, pressure: 0.6, pointerType, pointerId }],
    },
    getPredictedEvents: { value: () => [] },
  });
  return ev;
}

function createMockRecord(id: string): NoteRecord {
  return {
    id,
    title: 'Perf Note',
    folderId: null,
    content: '<p>Zoom and eraser test</p>',
    markdown: 'Zoom and eraser test',
    plainText: 'Zoom and eraser test',
    strokes: [],
    annotations: [],
    encoding: 'utf-8',
    eol: 'lf',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

describe('REQ_zoom_and_eraser_perf: Zoom 모드 격리 및 줌·지우개 성능 최적화', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetGlobalPalmState();
    thumbnailPipeline.setPaused(false);
    useSettings.setState({ tool: 'pencil', zoomMode: false, mouseDraw: false, eraserSize: 18 });
  });

  it('1. Toolbar의 Zoom 버튼으로 zoomMode를 켜고 끌 수 있으며 펜 도구 선택 시 자동으로 zoomMode가 해제된다', () => {
    useSettings.setState({ tool: 'pencil', zoomMode: false });
    render(<Toolbar />);

    const zoomBtn = screen.getByTestId('zoom-mode-btn');
    expect(useSettings.getState().zoomMode).toBe(false);

    fireEvent.click(zoomBtn);
    expect(useSettings.getState().zoomMode).toBe(true);

    // 펜 도구 버튼(연필/펜) 클릭 시 zoomMode 자동 해제
    const penBtn = screen.getByTestId('tool-pen-btn');
    fireEvent.click(penBtn);
    expect(useSettings.getState().zoomMode).toBe(false);
    expect(useSettings.getState().tool).toBe('pencil');
  });

  it('2. Ctrl+Wheel 줌은 zoomMode=true일 때만 동작하며 session.setZoom 호출을 120ms 디바운스한다', async () => {
    vi.useFakeTimers();
    const noteId = 'wheel-debounce-note';
    useSettings.setState({ tool: 'pencil', zoomMode: true, docFormat: 'continuous', fontSize: 16 });
    useSessions.getState().patch(noteId, {
      loaded: true,
      readOnly: false,
      zoom: 1,
      pages: [{ id: 'p1', size: 'A4', style: 'plain', orientation: 'portrait' }],
      currentPageIndex: 0,
      lassoIds: [],
      moveMode: false,
    });
    const session = new noteSessionMod.NoteSession(createMockRecord(noteId));
    const setZoomSpy = vi.spyOn(session, 'setZoom');
    vi.spyOn(noteSessionMod, 'openSession').mockResolvedValue(session);

    render(<NoteWorkspace noteId={noteId} active={true} />);
    await act(async () => {
      await Promise.resolve();
    });
    const viewport = screen.getByTestId('note-viewport');
    const page = screen.getByTestId('note-page');

    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 800, bottom: 1000, width: 800, height: 1000, x: 0, y: 0, toJSON: () => ({}),
    });
    vi.spyOn(page, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, x: 0, y: 0, toJSON: () => ({}),
    });

    act(() => {
      viewport.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 500, bubbles: true, cancelable: true }));
      viewport.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 500, bubbles: true, cancelable: true }));
    });

    // 즉시 DOM transform 만 반영되고 React store(setZoom)는 아직 호출되지 않음
    expect(page.style.transform).toBe('scale(1.2)');
    expect(setZoomSpy).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(setZoomSpy).toHaveBeenCalledTimes(1);
    expect(setZoomSpy).toHaveBeenCalledWith(1.2);
    session.destroy();
  });

  it('3. drawStrokeCached는 2.0x 이상 캐시된 비트맵이 있으면 DPR/줌 변동(2.0x -> 3.0x) 시 오프스크린 캔버스를 재생성하지 않는다', () => {
    const stroke: Stroke = {
      id: 'cache-reuse-1',
      tool: 'pen',
      color: '#111111',
      size: 4,
      opacity: 1,
      points: [
        [20, 20, 0.5],
        [120, 60, 0.6],
        [220, 90, 0.7],
      ],
    };
    const origCreateElement = document.createElement.bind(document);
    let offscreenCanvasCount = 0;
    const offscreenCtx = makeMockCtx();
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        offscreenCanvasCount += 1;
        vi.spyOn(el as HTMLCanvasElement, 'getContext').mockReturnValue(offscreenCtx);
      }
      return el;
    });

    const targetCtx = makeMockCtx();
    drawStrokeCached(targetCtx, stroke, 2.0, { isComplete: true });
    expect(offscreenCanvasCount).toBe(1);

    drawStrokeCached(targetCtx, stroke, 3.0, { isComplete: true });
    expect(offscreenCanvasCount).toBe(1);
    expect(targetCtx.drawImage).toHaveBeenCalledTimes(2);
  });

  it('4. 지우개 드래그 시 Dirty-Rect 커서 지우기만 수행하고, pointerup 시 80ms 후 썸네일 파이프라인을 재개한다', () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      window.setTimeout(() => cb(performance.now()), 0),
    );
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));

    const chunk0Ctx = makeMockCtx();
    const wetCtx = makeMockCtx();
    const interactionCtx = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (this.dataset.testid === 'ink-canvas-wet') return wetCtx;
      if (this.dataset.testid === 'ink-canvas-interaction') return interactionCtx;
      return chunk0Ctx;
    });

    const viewport = document.createElement('div');
    Object.defineProperty(viewport, 'clientHeight', { value: 900, configurable: true });
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 800, bottom: 900, width: 800, height: 900, x: 0, y: 0, toJSON: () => ({}),
    });
    const pageEl = document.createElement('div');
    pageEl.className = 'note-page page-canvas-surface';
    Object.defineProperty(pageEl, 'offsetWidth', { value: 800, configurable: true });
    Object.defineProperty(pageEl, 'offsetHeight', { value: 1400, configurable: true });
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 800, bottom: 1400, width: 800, height: 1400, x: 0, y: 0, toJSON: () => ({}),
    });
    viewport.appendChild(pageEl);
    document.body.appendChild(viewport);

    const strokes = new StrokeStore(new CompositeHistoryManager());
    strokes.addStroke({
      id: 'erase-target',
      tool: 'pen',
      color: '#000000',
      size: 4,
      opacity: 1,
      points: [
        [100, 100, 0.5],
        [150, 100, 0.5],
      ],
    });
    const fakeSession = {
      id: 'erase-perf-session',
      pageEl,
      scrollEl: viewport,
      strokes,
      ui: { zoom: 1, readOnly: false, lassoIds: [] },
      patch: vi.fn(),
    } as unknown as noteSessionMod.NoteSession;

    useSettings.setState({ tool: 'eraser', zoomMode: false, eraserSize: 16 });
    useSessions.getState().patch('erase-perf-session', { zoom: 1, currentPageIndex: 0, lassoIds: [] });

    const viewportRef = createRef<HTMLDivElement>();
    (viewportRef as { current: HTMLDivElement | null }).current = viewport;
    render(<InkCanvas session={fakeSession} viewportRef={viewportRef} active={true} />);

    const setPausedSpy = vi.spyOn(thumbnailPipeline, 'setPaused');

    act(() => {
      pageEl.dispatchEvent(makePointer('pointerdown', 'pen', 120, 100));
      vi.advanceTimersByTime(20);
    });
    (wetCtx.clearRect as ReturnType<typeof vi.fn>).mockClear();

    act(() => {
      pageEl.dispatchEvent(makePointer('pointermove', 'pen', 130, 105));
      vi.advanceTimersByTime(20);
    });

    // pointermove 중 wetCtx.clearRect는 전체 화면(800x1400)이 아닌 직전 커서 Dirty Rect 만 지워야 한다
    const clearCalls = (wetCtx.clearRect as ReturnType<typeof vi.fn>).mock.calls;
    expect(clearCalls.length).toBe(1);
    expect(clearCalls[0][2]).toBeLessThanOrEqual(45);
    expect(clearCalls[0][3]).toBeLessThanOrEqual(45);

    act(() => {
      pageEl.dispatchEvent(makePointer('pointerup', 'pen', 130, 105));
    });

    // pointerup 직후에는 썸네일 파이프라인 재개(false)가 지연되어야 함
    expect(setPausedSpy).not.toHaveBeenCalledWith(false);
    act(() => {
      vi.advanceTimersByTime(80);
    });
    expect(setPausedSpy).toHaveBeenCalledWith(false);

    viewport.remove();
  });

  it('5. zoomMode=true 상태에서는 InkCanvas가 펜 입력으로 드로잉을 시작하지 않는다', () => {
    const viewport = document.createElement('div');
    const pageEl = document.createElement('div');
    pageEl.className = 'note-page page-canvas-surface';
    Object.defineProperty(pageEl, 'offsetWidth', { value: 800, configurable: true });
    Object.defineProperty(pageEl, 'offsetHeight', { value: 1200, configurable: true });
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, x: 0, y: 0, toJSON: () => ({}),
    });
    viewport.appendChild(pageEl);
    document.body.appendChild(viewport);

    const strokes = new StrokeStore(new CompositeHistoryManager());
    const fakeSession = {
      id: 'zoom-guard-session',
      pageEl,
      scrollEl: viewport,
      strokes,
      ui: { zoom: 1, readOnly: false, lassoIds: [] },
      patch: vi.fn(),
    } as unknown as noteSessionMod.NoteSession;

    useSettings.setState({ tool: 'pencil', zoomMode: true });
    useSessions.getState().patch('zoom-guard-session', { zoom: 1, currentPageIndex: 0, lassoIds: [] });

    const viewportRef = createRef<HTMLDivElement>();
    (viewportRef as { current: HTMLDivElement | null }).current = viewport;
    render(<InkCanvas session={fakeSession} viewportRef={viewportRef} active={true} />);

    act(() => {
      pageEl.dispatchEvent(makePointer('pointerdown', 'pen', 100, 100));
      pageEl.dispatchEvent(makePointer('pointermove', 'pen', 150, 150));
      pageEl.dispatchEvent(makePointer('pointerup', 'pen', 150, 150));
    });

    expect(viewport.classList.contains('is-inking')).toBe(false);
    expect(strokes.getCount()).toBe(0);

    viewport.remove();
  });
});
