// @vitest-environment jsdom
import { Profiler } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import {
  ACTIVE_CANVAS_CONTEXT_OPTIONS,
  extractCoalescedEvents,
  extractPredictedEvents,
  getDesynchronizedContext,
} from '../src/lib/ink/pointerCollector';
import {
  buildInkOutlinePoints,
  clampInkDpr,
  configureCanvasResolution,
  getPerfectFreehandOptions,
  renderCommittedStroke,
} from '../src/lib/ink/strokeRenderer';
import { toStoreStroke, type CommittedStroke } from '../src/lib/ink/types';
import { DualInkCanvas, ZOOM_RERENDER_DEBOUNCE_MS } from '../src/components/canvas/DualInkCanvas';
import { StrokeStore } from '../src/core/strokes/StrokeStore';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';

function makePointerEvent(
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
  const pid = opts.pointerId ?? 9;
  const mkSub = (s: { clientX: number; clientY: number; pressure?: number }) =>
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
    pressure: { value: opts.pressure ?? 0.65 },
    getCoalescedEvents: {
      value: () => (opts.coalesced ?? [opts]).map(mkSub),
    },
    getPredictedEvents: {
      value: () => (opts.predicted ?? []).map(mkSub),
    },
  });
  return ev;
}

describe('REQ_low_latency_ink: 이중 캔버스 S-Pen 저지연 필기 파이프라인', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('1. pointerCollector가 desynchronized:true 컨텍스트와 coalesced/predicted 이벤트를 추출한다', () => {
    const mockCtx = { fill: vi.fn() } as unknown as CanvasRenderingContext2D;
    const canvas = document.createElement('canvas');
    const getCtxSpy = vi.spyOn(canvas, 'getContext').mockReturnValue(mockCtx as never);

    const ctx = getDesynchronizedContext(canvas);
    expect(ctx).toBe(mockCtx);
    expect(getCtxSpy).toHaveBeenCalledWith('2d', ACTIVE_CANVAS_CONTEXT_OPTIONS);

    const ev = makePointerEvent('pointermove', {
      clientX: 30,
      clientY: 40,
      coalesced: [
        { clientX: 10, clientY: 20 },
        { clientX: 20, clientY: 30 },
        { clientX: 30, clientY: 40 },
      ],
      predicted: [
        { clientX: 36, clientY: 46 },
        { clientX: 42, clientY: 52 },
      ],
    });
    expect(extractCoalescedEvents(ev)).toHaveLength(3);
    expect(extractPredictedEvents(ev)).toHaveLength(2);
  });

  it('2. strokeRenderer가 perfect-freehand 폴리곤, 형광펜 thinning:0+multiply, DPR 상한 3.0을 적용한다', () => {
    expect(clampInkDpr(4.5, 2)).toBe(3);
    expect(clampInkDpr(1, 1)).toBe(1);

    const c = document.createElement('canvas');
    configureCanvasResolution(c, 500, 700, 2);
    expect(c.width).toBe(1000);
    expect(c.height).toBe(1400);
    expect(c.style.width).toBe('500px');
    expect(c.style.height).toBe('700px');

    const pts = [
      { x: 10, y: 10, pressure: 0.4, timestamp: 1 },
      { x: 30, y: 25, pressure: 0.8, timestamp: 2 },
      { x: 60, y: 40, pressure: 0.5, timestamp: 3 },
    ];
    const hlStyle = { tool: 'highlighter' as const, color: '#FACC15', size: 18, opacity: 0.35 };
    const hlOpts = getPerfectFreehandOptions(hlStyle, pts, true);
    expect(hlOpts.thinning).toBe(0);

    const outline = buildInkOutlinePoints(pts, { tool: 'fountain-sharp', color: '#000', size: 4 }, true);
    expect(outline.length).toBeGreaterThan(4);

    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      fillStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
    } as unknown as CanvasRenderingContext2D;

    const committed: CommittedStroke = { id: 'hl-1', points: pts, style: hlStyle, createdAt: 100 };
    renderCommittedStroke(ctx, committed);
    expect(ctx.globalCompositeOperation).toBe('multiply');
    expect(ctx.globalAlpha).toBeCloseTo(0.35);
    expect(ctx.fill).toHaveBeenCalled();
  });

  it('3. DualInkCanvas는 필기 중 React 리렌더 0회를 유지하고, coalesced만 커밋(predicted 제외)·palm rejection·StrokeStore 호환 저장을 수행한다', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const staticCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      fillStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
    } as unknown as CanvasRenderingContext2D;
    const activeCtx = {
      ...staticCtx,
      clearRect: vi.fn(),
      fill: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (this.dataset.testid === 'dual-active-canvas') return activeCtx as never;
      return staticCtx as never;
    });

    const history = new CompositeHistoryManager();
    const store = new StrokeStore(history, []);
    const onCommit = vi.fn((committed: CommittedStroke) => {
      store.addStroke(toStoreStroke(committed));
    });

    let renderCount = 0;
    render(
      <Profiler
        id="dual-ink"
        onRender={() => {
          renderCount += 1;
        }}
      >
        <DualInkCanvas
          width={800}
          height={1000}
          strokes={[]}
          style={{ tool: 'fountain-sharp', color: '#000000', size: 4 }}
          onCommitStroke={onCommit}
        />
      </Profiler>,
    );

    const initialRenderCount = renderCount;
    const activeCanvas = screen.getByTestId('dual-active-canvas');
    expect(activeCanvas.style.touchAction).toBe('none');
    expect(activeCanvas.style.userSelect).toBe('none');
    vi.spyOn(activeCanvas, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 1000,
      right: 800,
      bottom: 1000,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // 1) 팜 리젝션: touch 이벤트는 무시되어야 함
    act(() => {
      activeCanvas.dispatchEvent(
        makePointerEvent('pointerdown', { pointerType: 'touch', clientX: 50, clientY: 50 }),
      );
      activeCanvas.dispatchEvent(
        makePointerEvent('pointerup', { pointerType: 'touch', clientX: 60, clientY: 60 }),
      );
    });
    expect(onCommit).not.toHaveBeenCalled();

    // 2) S-Pen 필기: pointerdown -> pointermove(coalesced 2 + predicted 2) -> pointerup
    act(() => {
      activeCanvas.dispatchEvent(
        makePointerEvent('pointerdown', { pointerType: 'pen', clientX: 10, clientY: 10, pressure: 0.4 }),
      );
      activeCanvas.dispatchEvent(
        makePointerEvent('pointermove', {
          pointerType: 'pen',
          clientX: 40,
          clientY: 40,
          coalesced: [
            { clientX: 25, clientY: 25, pressure: 0.6 },
            { clientX: 40, clientY: 40, pressure: 0.8 },
          ],
          predicted: [
            { clientX: 55, clientY: 55, pressure: 0.7 },
            { clientX: 70, clientY: 70, pressure: 0.5 },
          ],
        }),
      );
      while (rafCallbacks.length > 0) {
        rafCallbacks.shift()?.(16);
      }
    });

    // 드로잉 도중 React 리렌더링 횟수는 0회
    expect(renderCount).toBe(initialRenderCount);
    expect(activeCtx.clearRect).toHaveBeenCalled();
    expect(activeCtx.fill).toHaveBeenCalled();

    // pointerup 커밋: predicted 좌표(55, 70)는 저장되지 않고 확정 좌표 3개만 StrokeStore에 적재됨
    act(() => {
      activeCanvas.dispatchEvent(
        makePointerEvent('pointerup', { pointerType: 'pen', clientX: 40, clientY: 40 }),
      );
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    const committed = onCommit.mock.calls[0][0];
    expect(committed.points.map((p) => p.x)).toEqual([10, 25, 40]);
    expect(store.getAll()).toHaveLength(1);
    expect(store.getAll()[0].points.map((p) => p[0])).toEqual([10, 25, 40]);
  });

  it('4. 줌 변경 시 150ms 디바운스 후 StaticCanvas를 고해상도 벡터로 재렌더링한다', () => {
    vi.useFakeTimers();
    const onZoomRerender = vi.fn();

    const { rerender } = render(
      <DualInkCanvas
        width={800}
        height={1000}
        zoom={1}
        strokes={[]}
        style={{ tool: 'pencil', color: '#000', size: 3 }}
        onZoomRerender={onZoomRerender}
      />,
    );

    rerender(
      <DualInkCanvas
        width={800}
        height={1000}
        zoom={2.2}
        strokes={[]}
        style={{ tool: 'pencil', color: '#000', size: 3 }}
        onZoomRerender={onZoomRerender}
      />,
    );

    // 디바운스 대기 중에는 재렌더 미발생
    act(() => {
      vi.advanceTimersByTime(ZOOM_RERENDER_DEBOUNCE_MS - 30);
    });
    expect(onZoomRerender).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(35);
    });
    expect(onZoomRerender).toHaveBeenCalledWith(2.2);
  });
});
