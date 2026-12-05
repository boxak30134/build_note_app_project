// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { InkCanvas, computeDirtyBakeRect } from '../src/canvas/InkCanvas';
import { drawIncrementalStrokeSegment } from '../src/canvas/render';
import { DualInkCanvas } from '../src/components/canvas/DualInkCanvas';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';
import { StrokeStore, type Stroke } from '../src/core/strokes/StrokeStore';
import { useSettings } from '../src/store/settingsStore';
import { useSessions } from '../src/store/sessionStore';
import type { NoteSession } from '../src/session/NoteSession';

function makePointer(
  type: string,
  opts: {
    pointerType?: string;
    pointerId?: number;
    clientX: number;
    clientY: number;
    pressure?: number;
    coalesced?: Array<{ clientX: number; clientY: number; pressure?: number }>;
    predicted?: Array<{ clientX: number; clientY: number; pressure?: number }>;
  },
): PointerEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  const pt = opts.pointerType ?? 'pen';
  const pid = opts.pointerId ?? 15;
  const mk = (s: { clientX: number; clientY: number; pressure?: number }) =>
    ({
      clientX: s.clientX,
      clientY: s.clientY,
      pressure: s.pressure ?? 0.65,
      pointerType: pt,
      pointerId: pid,
      timeStamp: 100,
    }) as unknown as PointerEvent;
  Object.defineProperties(ev, {
    pointerType: { value: pt },
    pointerId: { value: pid },
    clientX: { value: opts.clientX },
    clientY: { value: opts.clientY },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    pressure: { value: opts.pressure ?? 0.65 },
    getCoalescedEvents: { value: () => (opts.coalesced ?? [opts]).map(mk) },
    getPredictedEvents: { value: () => (opts.predicted ?? []).map(mk) },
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

describe('REQ_zero_latency_excalidraw_ink: 0-Frame 동기 필기 & Dirty-Rect 최적화', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. InkCanvas는 pointermove 시 rAF 대기나 DOM 레이아웃 재조회 없이 즉시 동기 드로잉을 수행한다', () => {
    useSettings.setState({ tool: 'pencil', penType: 'pencil', penSize: 4, autoStraighten: false, mouseDraw: false });
    const history = new CompositeHistoryManager();
    const strokes = new StrokeStore(history, []);
    const noteId = 'note-zero-latency';
    useSessions.getState().patch(noteId, { loaded: true, readOnly: false, lassoIds: [], moveMode: false, zoom: 1 });

    const viewport = document.createElement('div');
    const pageEl = document.createElement('div');
    pageEl.className = 'page-canvas-surface';
    viewport.appendChild(pageEl);
    document.body.appendChild(viewport);

    Object.defineProperty(pageEl, 'offsetWidth', { value: 800, configurable: true });
    Object.defineProperty(pageEl, 'offsetHeight', { value: 1200, configurable: true });
    Object.defineProperty(viewport, 'clientHeight', { value: 900, configurable: true });
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}) };
    const viewportRectSpy = vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(rect);
    const pageRectSpy = vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(rect);

    const committedCtx = makeMockCtx();
    const wetCtx = makeMockCtx();
    const interactionCtx = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (this.dataset.testid === 'ink-canvas-wet') return wetCtx as never;
      if (this.dataset.testid === 'ink-canvas-interaction') return interactionCtx as never;
      return committedCtx as never;
    });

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
    render(<InkCanvas session={session} viewportRef={viewportRef} active />);

    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    act(() => {
      pageEl.dispatchEvent(makePointer('pointerdown', { clientX: 40, clientY: 50 }));
    });

    // pointerdown 이후 move 단계의 DOM 측정과 rAF 호출을 0회로 유지하는지 검증
    viewportRectSpy.mockClear();
    pageRectSpy.mockClear();
    rafSpy.mockClear();
    vi.mocked(wetCtx.stroke).mockClear();
    vi.mocked(wetCtx.quadraticCurveTo).mockClear();
    vi.mocked(interactionCtx.clearRect).mockClear();

    act(() => {
      pageEl.dispatchEvent(
        makePointer('pointermove', {
          clientX: 120,
          clientY: 110,
          coalesced: [
            { clientX: 70, clientY: 75 },
            { clientX: 100, clientY: 95 },
            { clientX: 120, clientY: 110 },
          ],
          predicted: [{ clientX: 145, clientY: 130 }],
        }),
      );
    });

    // rAF 큐잉 없이 pointermove 내부에서 즉시 동기 렌더링되어야 함
    expect(rafSpy).not.toHaveBeenCalled();
    expect(viewportRectSpy).not.toHaveBeenCalled();
    expect(pageRectSpy).not.toHaveBeenCalled();
    expect(wetCtx.stroke).toHaveBeenCalled();

    // 두 번째 pointermove + predicted 꼬리 업데이트 시 interactionCtx.clearRect는 전체 800x1200 대신 작은 Dirty-Rect만 지워야 함
    vi.mocked(interactionCtx.clearRect).mockClear();
    act(() => {
      pageEl.dispatchEvent(
        makePointer('pointermove', {
          clientX: 160,
          clientY: 145,
          predicted: [{ clientX: 180, clientY: 160 }],
        }),
      );
    });
    expect(interactionCtx.clearRect).toHaveBeenCalledTimes(1);
    const [, , clearW, clearH] = vi.mocked(interactionCtx.clearRect).mock.calls[0];
    expect(clearW).toBeLessThan(300);
    expect(clearH).toBeLessThan(300);

    // pointerup 시 Dirty-Rect drawImage + 부분 wetCtx.clearRect 수행
    vi.mocked(committedCtx.drawImage).mockClear();
    vi.mocked(wetCtx.clearRect).mockClear();
    act(() => {
      pageEl.dispatchEvent(makePointer('pointerup', { clientX: 180, clientY: 160 }));
    });
    expect(committedCtx.drawImage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(committedCtx.drawImage).mock.calls[0]).toHaveLength(9);
    expect(wetCtx.clearRect).toHaveBeenCalledTimes(1);
    const [, , wetClearW, wetClearH] = vi.mocked(wetCtx.clearRect).mock.calls[0];
    expect(wetClearW).toBeLessThan(800);
    expect(wetClearH).toBeLessThan(1200);
  });

  it('2. DualInkCanvas는 rAF를 기다리지 않고 pointerdown/pointermove 즉시 활성 획을 렌더링한다', () => {
    const activeCtx = makeMockCtx();
    const staticCtx = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (this.dataset.testid === 'dual-active-canvas') return activeCtx as never;
      return staticCtx as never;
    });

    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    render(
      <DualInkCanvas
        width={600}
        height={400}
        zoom={1}
        strokes={[]}
        style={{ tool: 'pencil', color: '#111827', size: 4 }}
      />,
    );

    const activeCanvas = screen.getByTestId('dual-active-canvas');
    vi.spyOn(activeCanvas, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 600,
      height: 400,
      right: 600,
      bottom: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    rafSpy.mockClear();
    vi.mocked(activeCtx.fill).mockClear();

    act(() => {
      activeCanvas.dispatchEvent(makePointer('pointerdown', { clientX: 20, clientY: 20 }));
      activeCanvas.dispatchEvent(makePointer('pointermove', { clientX: 50, clientY: 45 }));
    });

    expect(rafSpy).not.toHaveBeenCalled();
    expect(activeCtx.fill).toHaveBeenCalled();
  });

  it('3. computeDirtyBakeRect 정밀 크롭 및 43점 곡선 획 GPU ctx.stroke() 호출 상한(<= 65)을 준수한다', () => {
    const dirty = computeDirtyBakeRect({
      bounds: { minX: 120, minY: 220, maxX: 260, maxY: 310 },
      pad: 20,
      pageW: 800,
      wetTop: 0,
      wetHeight: 1600,
      chunkTop: 0,
      chunkHeight: 1600,
      dpr: 2,
      wetWidthPx: 1600,
      wetHeightPx: 3200,
      chunkWidthPx: 1600,
      chunkHeightPx: 3200,
    });
    expect(dirty).not.toBeNull();
    expect(dirty!.sw).toBeLessThan(1600);
    expect(dirty!.sh).toBeLessThan(3200);

    const stroke: Stroke = {
      id: 'perf-curve',
      tool: 'pencil',
      penType: 'pencil',
      color: '#111827',
      size: 4,
      points: Array.from({ length: 43 }, (_, i) => [40 + i * 6, 80 + Math.sin(i * 0.35) * 18, 0.5 + (i % 5) * 0.02]),
    };
    const ctx = makeMockCtx();
    drawIncrementalStrokeSegment(ctx, stroke, 0, { isComplete: true });
    expect(vi.mocked(ctx.stroke).mock.calls.length).toBeLessThanOrEqual(65);
  });
});
