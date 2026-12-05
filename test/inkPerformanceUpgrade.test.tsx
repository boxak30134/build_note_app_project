// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { InkCanvas } from '../src/canvas/InkCanvas';
import { NoteWorkspace } from '../src/components/NoteWorkspace';
import {
  drawActiveStrokeWithPrediction,
  drawStroke,
  getPenStrokeOptions,
  getStrokeOutlineCached,
  pencilPath,
} from '../src/canvas/render';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';
import { StrokeStore, type Stroke } from '../src/core/strokes/StrokeStore';
import { useSessions } from '../src/store/sessionStore';
import { useSettings } from '../src/store/settingsStore';
import * as noteSessionMod from '../src/session/NoteSession';
import { emptyNote, type NoteRecord } from '../src/storage/db';
import { createPage } from '../src/core/page/pageTypes';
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
    lineCap: 'round',
    lineJoin: 'round',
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

function makePenEvent(
  type: string,
  x: number,
  y: number,
  opts: {
    pointerId?: number;
    pointerType?: string;
    coalesced?: Array<{ x: number; y: number; pressure?: number }>;
    predicted?: Array<{ x: number; y: number; pressure?: number }>;
  } = {},
) {
  const pointerId = opts.pointerId ?? 21;
  const pointerType = opts.pointerType ?? 'pen';
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: pointerId },
    pointerType: { value: pointerType },
    clientX: { value: x },
    clientY: { value: y },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    pressure: { value: 0.65 },
    getCoalescedEvents: {
      value: () =>
        (opts.coalesced ?? [{ x, y, pressure: 0.65 }]).map((c) => ({
          clientX: c.x,
          clientY: c.y,
          pressure: c.pressure ?? 0.65,
          pointerType,
          pointerId,
        })),
    },
    getPredictedEvents: {
      value: () =>
        (opts.predicted ?? []).map((p) => ({
          clientX: p.x,
          clientY: p.y,
          pressure: p.pressure ?? 0.6,
          pointerType,
          pointerId,
        })),
    },
  });
  return ev;
}

describe('REQ_ink_performance_upgrade: 단일 통합 캔버스 저지연·고해상도 최적화', () => {
  afterEach(() => {
    cleanup();
    resetGlobalPalmState();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useSettings.setState({ tool: 'pencil', mouseDraw: false, penSize: 4, autoStraighten: false });
  });

  it('1. ActiveCanvas는 투명 오버레이 실시간 합성을 유지하며 50회 pointermove 및 coalesced/predicted 처리 중 React 리렌더가 0회다', async () => {
    useSettings.setState({ tool: 'pencil', penSize: 4, autoStraighten: false, mouseDraw: false });
    const history = new CompositeHistoryManager();
    const strokes = new StrokeStore(history, []);
    const noteId = 'ink-perf-upgrade-1';
    useSessions.getState().patch(noteId, {
      loaded: true,
      readOnly: false,
      lassoIds: [],
      moveMode: false,
      zoom: 1,
      pages: [createPage()],
      currentPageIndex: 0,
    });

    const viewport = document.createElement('div');
    const pageEl = document.createElement('div');
    pageEl.className = 'note-page page-canvas-surface';
    Object.defineProperty(pageEl, 'offsetWidth', { value: 800, configurable: true });
    Object.defineProperty(pageEl, 'offsetHeight', { value: 1200, configurable: true });
    viewport.appendChild(pageEl);
    document.body.appendChild(viewport);
    const rect = { top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, x: 0, y: 0, toJSON: () => ({}) };
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(rect);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(rect);

    const staticCtx = makeMockCtx();
    const activeCtx = makeMockCtx();
    const wetCtxOpts: Array<CanvasRenderingContext2DSettings | undefined> = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      _kind: string,
      opts?: CanvasRenderingContext2DSettings,
    ) {
      if (this.dataset.testid === 'ink-canvas-wet') {
        wetCtxOpts.push(opts);
        return activeCtx;
      }
      return staticCtx;
    } as never);

    const session = {
      id: noteId,
      history,
      strokes,
      pageEl,
      get ui() {
        return useSessions.getState().sessions[noteId]!;
      },
      patch(p: Parameters<ReturnType<typeof useSessions.getState>['patch']>[1]) {
        useSessions.getState().patch(noteId, p);
      },
    } as unknown as noteSessionMod.NoteSession;

    const ref = createRef<HTMLDivElement>();
    ref.current = viewport;
    let renderCount = 0;
    function Harness() {
      renderCount++;
      return <InkCanvas session={session} viewportRef={ref} active />;
    }

    const { container } = render(<Harness />);
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    const baselineRenders = renderCount;
    const wetCanvas = container.querySelector<HTMLCanvasElement>('[data-testid="ink-canvas-wet"]')!;
    expect(wetCanvas).toBeTruthy();

    vi.mocked(staticCtx.fill).mockClear();
    vi.mocked(staticCtx.clearRect).mockClear();
    vi.mocked(activeCtx.clearRect).mockClear();
    vi.mocked(activeCtx.fill).mockClear();

    act(() => {
      pageEl.dispatchEvent(makePenEvent('pointerdown', 40, 40));
    });
    // 1점 pointerdown 직후에도 rAF 대기 없이 ActiveCanvas 동기 렌더링 및 해상도/z-index 동기화
    expect(activeCtx.clearRect).toHaveBeenCalledTimes(1);
    expect(activeCtx.fill).toHaveBeenCalledTimes(1);
    expect(wetCanvas.style.width).toBe('800px');
    expect(wetCanvas.style.height).toBe('1200px');
    expect(wetCanvas.width).toBe(1600);
    expect(wetCanvas.height).toBe(2400);
    expect(wetCanvas.style.zIndex).toBe('31');

    act(() => {
      for (let i = 1; i <= 50; i++) {
        pageEl.dispatchEvent(
          makePenEvent('pointermove', 40 + i * 4, 40 + i * 2, {
            coalesced: [
              { x: 38 + i * 4, y: 39 + i * 2, pressure: 0.55 },
              { x: 40 + i * 4, y: 40 + i * 2, pressure: 0.7 },
            ],
            predicted: [{ x: 48 + i * 4, y: 44 + i * 2, pressure: 0.65 }],
          }),
        );
      }
    });

    // 드로잉 중 React 리렌더 0회 + desynchronized 미포함 { alpha: true } + StaticCanvas 미접근 + rAF 대기 없이 pointermove 당일 즉시 fill(51회) 검증
    expect(renderCount).toBe(baselineRenders);
    expect(wetCtxOpts.length).toBeGreaterThan(0);
    expect(wetCtxOpts.every((o) => Boolean(o) && !('desynchronized' in (o ?? {})) && o?.alpha === true)).toBe(true);
    expect(staticCtx.fill).not.toHaveBeenCalled();
    expect(staticCtx.clearRect).not.toHaveBeenCalled();
    expect(activeCtx.clearRect).toHaveBeenCalledTimes(51);
    expect(activeCtx.fill).toHaveBeenCalledTimes(51);

    act(() => {
      pageEl.dispatchEvent(makePenEvent('pointerup', 240, 140));
    });

    // 예측 좌표(predicted)는 저장된 stroke.points 에 오염되지 않고 실제 coalesced 샘플만 보존
    const committedStroke = strokes.getAll()[0];
    expect(committedStroke).toBeTruthy();
    expect(committedStroke.points.length).toBeGreaterThanOrEqual(50);
    expect(committedStroke.points[committedStroke.points.length - 1][0]).toBe(240);
    viewport.remove();
  });

  it('2. perfect-freehand 및 WeakMap 캐싱이 동일 Stroke 재렌더링(200%+ 줌/DPR<=3) 시 반복 연산을 피하고 예측 꼬리를 원본과 격리한다', () => {
    const stroke: Stroke = {
      id: 'pf-cache-stroke',
      tool: 'pencil',
      penType: 'fountain-sharp',
      color: '#1e293b',
      size: 6,
      points: [
        [10, 10, 0.3],
        [40, 25, 0.6],
        [90, 55, 0.85],
        [140, 90, 0.45],
      ],
    };

    const outline1 = getStrokeOutlineCached(stroke, false, true);
    const outline2 = getStrokeOutlineCached(stroke, false, true);
    expect(outline1.length).toBeGreaterThan(4);
    expect(outline2).toBe(outline1); // WeakMap 캐시 동일 참조 히트

    if (typeof Path2D !== 'undefined') {
      const p1 = pencilPath(stroke, false, true);
      const p2 = pencilPath(stroke, false, true);
      expect(p2).toBe(p1);
    }

    const ctx = makeMockCtx();
    drawStroke(ctx, stroke, { isComplete: true });
    drawActiveStrokeWithPrediction(ctx, stroke, [[160, 110, 0.5]]);
    expect(ctx.fill).toHaveBeenCalledTimes(2);
    // 원본 스트로크 점 개수는 예측 점 렌더링 후에도 불변
    expect(stroke.points).toHaveLength(4);

    // 진행 중(isComplete=false) 옵션은 last:false, start/end taper:0 으로 1~2점 초기 잉크도 즉시 노출
    const liveOpts = getPenStrokeOptions(stroke, false, false);
    expect(liveOpts.last).toBe(false);
    expect(liveOpts.start?.taper).toBe(0);
    expect(liveOpts.end?.taper).toBe(0);

    const singleDotStroke: Stroke = {
      id: 'pf-single-dot',
      tool: 'pencil',
      penType: 'brush',
      color: '#1e293b',
      size: 6,
      points: [[50, 50, 0.5]],
    };
    const dotCtx = makeMockCtx();
    drawStroke(dotCtx, singleDotStroke, { isComplete: false });
    expect(dotCtx.fill).toHaveBeenCalledTimes(1);
  });

  it('3. activePointerIdRef 잠금 중 2손가락/휠/텍스트 상자 포인터 간섭을 차단하고 텍스트 상자 위를 가로질러 연속 필기한다', async () => {
    const record: NoteRecord = emptyNote({
      id: 'text-passthrough-note',
      title: 'Passthrough',
      textObjects: [
        {
          id: 'tb-1',
          pageId: 'page-1',
          x: 100,
          y: 100,
          width: 240,
          text: '텍스트 상자',
          fontSize: 16,
          color: '#000000',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    const session = new noteSessionMod.NoteSession(record);
    vi.spyOn(noteSessionMod, 'openSession').mockResolvedValue(session);
    useSettings.setState({ tool: 'pencil', mouseDraw: false });

    const staticCtx = makeMockCtx();
    const activeCtx = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return this.dataset.testid === 'ink-canvas-wet' ? activeCtx : staticCtx;
    });

    render(<NoteWorkspace noteId={session.id} active={true} />);
    const viewport = await screen.findByTestId('note-viewport');
    const pageEl = await screen.findByTestId('note-page');
    Object.defineProperty(viewport, 'clientHeight', { value: 900, configurable: true });
    Object.defineProperty(pageEl, 'offsetWidth', { value: 800, configurable: true });
    Object.defineProperty(pageEl, 'offsetHeight', { value: 1200, configurable: true });
    const rect = { top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, x: 0, y: 0, toJSON: () => ({}) };
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(rect);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(rect);

    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    const textLayer = await screen.findByTestId('text-object-layer');

    // S-Pen pointerdown -> 잠금 + 텍스트 상자 pointer-events: none + wheel/보조 터치 차단
    act(() => {
      pageEl.dispatchEvent(makePenEvent('pointerdown', 80, 110, { pointerId: 31 }));
    });
    expect(viewport.classList.contains('is-inking')).toBe(true);
    expect(textLayer.style.pointerEvents).toBe('none');

    const secondFingerDown = makePenEvent('pointerdown', 300, 300, { pointerId: 99, pointerType: 'touch' });
    const wheelEv = new WheelEvent('wheel', { ctrlKey: true, deltaY: -120, bubbles: true, cancelable: true });
    act(() => {
      viewport.dispatchEvent(secondFingerDown);
      viewport.dispatchEvent(wheelEv);
      // 텍스트 상자 좌표를 가로질러 필기 이동 후 완료
      pageEl.dispatchEvent(makePenEvent('pointermove', 160, 115, { pointerId: 31 }));
      pageEl.dispatchEvent(makePenEvent('pointermove', 260, 120, { pointerId: 31 }));
      pageEl.dispatchEvent(makePenEvent('pointerup', 260, 120, { pointerId: 31 }));
    });

    expect(secondFingerDown.defaultPrevented).toBe(true);
    expect(wheelEv.defaultPrevented).toBe(true);
    expect(viewport.classList.contains('is-inking')).toBe(false);
    expect(textLayer.style.pointerEvents).toBe('');
    expect(session.strokes.getAll()).toHaveLength(1);
    expect(session.strokes.getAll()[0].points.map((p) => p[0])).toEqual([80, 160, 260]);

    // 200%+ 확대 상태(zoom = 2.5)에서도 dpr 상한(3.0) 준수 검증
    act(() => {
      session.setZoom(2.5);
    });
    const wetCanvas = screen.getByTestId('ink-canvas-wet') as HTMLCanvasElement;
    expect(wetCanvas.width).toBeLessThanOrEqual(800 * 3);

    session.destroy();
    await new Promise((r) => setTimeout(r, 25));
  });
});
