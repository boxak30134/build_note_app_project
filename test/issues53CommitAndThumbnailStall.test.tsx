// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { InkCanvas, CHUNK_HEIGHT } from '../src/canvas/InkCanvas';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';
import { StrokeStore, resolveStrokePageNumber, type PageYRange, type Stroke } from '../src/core/strokes/StrokeStore';
import { ThumbnailPipeline, thumbnailPipeline } from '../src/core/page/thumbnailPipeline';
import { pdfZoomRenderer } from '../src/features/import/pdfZoomRenderer';
import { diagLogger } from '../src/lib/diagnostics/diagLogger';
import { useSettings } from '../src/store/settingsStore';
import { useSessions } from '../src/store/sessionStore';
import type { NoteSession } from '../src/session/NoteSession';

function makePointer(type: string, x: number, y: number) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: 41 },
    pointerType: { value: 'pen' },
    clientX: { value: x },
    clientY: { value: y },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    pressure: { value: 0.65 },
    getCoalescedEvents: {
      value: () => [{ clientX: x, clientY: y, pressure: 0.65, pointerType: 'pen', pointerId: 41 }],
    },
    getPredictedEvents: { value: () => [] },
  });
  return ev;
}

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

describe('REQ_issues_53: pen_commit_stall 및 thumbnail_render_stall 근본 원인 해결', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    thumbnailPipeline.setPaused(false);
  });

  it('1. StrokeStore 이진 탐색(resolveStrokePageNumber)과 O(1) getCount/getLastStrokeId가 100페이지에서도 정확히 동작한다', () => {
    const ranges: PageYRange[] = Array.from({ length: 100 }, (_, i) => ({
      pageNumber: i + 1,
      minY: i * 1140,
      maxY: i * 1140 + 1120, // 페이지 사이 20px 여백
    }));

    const makeStrokeAtY = (id: string, y: number): Stroke => ({
      id,
      tool: 'pencil',
      penType: 'pencil',
      color: '#000',
      size: 3,
      points: [
        [10, y, 0.5],
        [40, y + 4, 0.6],
      ],
    });

    expect(resolveStrokePageNumber(makeStrokeAtY('p72', 71 * 1140 + 300), ranges)).toBe(72);
    expect(resolveStrokePageNumber(makeStrokeAtY('before', -20), ranges)).toBe(1);
    expect(resolveStrokePageNumber(makeStrokeAtY('after', 100 * 1140 + 500), ranges)).toBe(100);
    // 여백 경계(gap=20px): page 72 maxY + 5px (< 15px) -> page 72
    expect(resolveStrokePageNumber(makeStrokeAtY('gap-cur', 71 * 1140 + 1125), ranges)).toBe(72);
    // 여백 경계: page 72 maxY + 15px -> page 73
    expect(resolveStrokePageNumber(makeStrokeAtY('gap-next', 71 * 1140 + 1135), ranges)).toBe(73);

    const store = new StrokeStore(new CompositeHistoryManager(), [], ranges);
    expect(store.getCount()).toBe(0);
    expect(store.getLastStrokeId()).toBeNull();
    store.addStroke(makeStrokeAtY('s-first', 71 * 1140 + 100));
    expect(store.getCount()).toBe(1);
    expect(store.getLastStrokeId()).toBe('s-first');
  });

  it('2. InkCanvas는 pointerup 커밋 중 thumbnailPipeline 일시정지를 유지하고 wetCanvas 높이를 뷰포트에 맞춰 절감한다', () => {
    vi.useFakeTimers();
    useSettings.setState({ tool: 'pencil', penType: 'pencil', penSize: 4, autoStraighten: false, mouseDraw: false });
    const history = new CompositeHistoryManager();
    const strokes = new StrokeStore(history, []);
    const noteId = 'note-issue-53-commit';
    useSessions.getState().patch(noteId, { loaded: true, readOnly: false, lassoIds: [], moveMode: false, zoom: 1 });

    const viewport = document.createElement('div');
    const pageEl = document.createElement('div');
    pageEl.className = 'page-canvas-surface';
    viewport.appendChild(pageEl);
    document.body.appendChild(viewport);

    Object.defineProperty(pageEl, 'offsetWidth', { value: 800, configurable: true });
    Object.defineProperty(pageEl, 'offsetHeight', { value: 25000, configurable: true });
    Object.defineProperty(viewport, 'clientHeight', { value: 900, configurable: true });
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 900, width: 800, height: 900, toJSON: () => ({}) };
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(rect);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue({ ...rect, bottom: 25000, height: 25000 });

    const wetCtx = makeMockCtx();
    const committedCtx = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (this.dataset.testid === 'ink-canvas-wet') return wetCtx as never;
      return committedCtx as never;
    });

    const pauseCalls: boolean[] = [];
    const origSetPaused = thumbnailPipeline.setPaused.bind(thumbnailPipeline);
    vi.spyOn(thumbnailPipeline, 'setPaused').mockImplementation((p: boolean) => {
      pauseCalls.push(p);
      origSetPaused(p);
    });
    const getAllSpy = vi.spyOn(strokes, 'getAll');

    const session = {
      id: noteId,
      history,
      strokes,
      pageEl,
      get ui() {
        return useSessions.getState().sessions[noteId]!;
      },
      patch: vi.fn(),
    } as unknown as NoteSession;

    const viewportRef = createRef<HTMLDivElement>();
    (viewportRef as { current: HTMLDivElement | null }).current = viewport;
    const { getByTestId } = render(<InkCanvas session={session} viewportRef={viewportRef} active />);

    getAllSpy.mockClear();
    pauseCalls.length = 0;

    act(() => {
      pageEl.dispatchEvent(makePointer('pointerdown', 40, 50));
      pageEl.dispatchEvent(makePointer('pointermove', 90, 90));
      pageEl.dispatchEvent(makePointer('pointerup', 120, 110));
    });

    // pointerup 직후 커밋 구간 내에서는 setPaused(false)가 동기 호출되지 않고 80ms 유휴 후 재개됨
    expect(pauseCalls).toEqual([true]);
    expect(thumbnailPipeline.isPaused()).toBe(true);
    // getCount/getLastStrokeId O(1) 사용으로 불필요한 getAll() 배열 복사 0회
    expect(getAllSpy).not.toHaveBeenCalled();

    // wetCanvas CSS 높이가 기존 CHUNK_HEIGHT*2(3200px) 대신 뷰포트 기반(viewportHeight + 600 = 1500 <= CHUNK_HEIGHT)으로 축소됨
    const wetCanvas = getByTestId('ink-canvas-wet') as HTMLCanvasElement;
    expect(parseFloat(wetCanvas.style.height)).toBeLessThan(CHUNK_HEIGHT * 2);

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(thumbnailPipeline.isPaused()).toBe(false);
  });

  it('3. S-Pen 일시정지(setPaused(true)) 시 진행 중인 PDF 썸네일 렌더를 즉시 취소·재큐잉하고 허위 thumbnail_render_stall을 보고하지 않는다', async () => {
    const pipeline = new ThumbnailPipeline();
    const cancelSpy = vi.fn();
    let resolveRender!: (ok: boolean) => void;

    vi.spyOn(pdfZoomRenderer, 'renderThumbnailPage').mockImplementation(
      ({ onCancelReady }) =>
        new Promise<boolean>((resolve) => {
          onCancelReady?.(cancelSpy);
          resolveRender = resolve;
        }),
    );

    const warnSpy = vi.spyOn(diagLogger, 'warn');

    pipeline.enqueueVisiblePages([
      {
        noteId: 'n-53-pdf',
        pageNumber: 72,
        pdfSrc: 'doc.pdf',
        pdfPage: 72,
        getStrokesForPage: () => [],
      },
    ]);

    // renderThumbnailPage 진입 대기 후 S-Pen 필기로 일시정지
    await Promise.resolve();
    pipeline.setPaused(true);
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    resolveRender(false);
    await new Promise((r) => setTimeout(r, 10));

    // 일시정지 중단 후 페이지 72가 큐에 재적재되고, 허위 스톨 경고는 기록되지 않아야 함
    expect(pipeline.getQueueLength()).toBe(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
