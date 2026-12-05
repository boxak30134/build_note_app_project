// @vitest-environment jsdom
import { createRef } from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { InkCanvas, computeDirtyBakeRect } from '../src/canvas/InkCanvas';
import { drawStroke } from '../src/canvas/render';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';
import { StrokeStore, type Stroke } from '../src/core/strokes/StrokeStore';
import { useSettings } from '../src/store/settingsStore';
import { useSessions } from '../src/store/sessionStore';
import type { NoteSession } from '../src/session/NoteSession';

function dispatchPen(target: HTMLElement, type: string, x: number, y: number) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: 21 },
    pointerType: { value: 'pen' },
    clientX: { value: x },
    clientY: { value: y },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    pressure: { value: 0.6 },
    getCoalescedEvents: {
      value: () => [{ clientX: x, clientY: y, pressure: 0.6, pointerType: 'pen', pointerId: 21 }],
    },
  });
  target.dispatchEvent(ev);
}

describe('REQ_issues_48: pointerup 커밋 Dirty-Rect 베이킹/클리어 및 서브스텝 드로우 콜 최적화', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. computeDirtyBakeRect가 전체 청크가 아닌 획 바운딩 박스 주변 픽셀 영역만 계산한다', () => {
    const dirty = computeDirtyBakeRect({
      bounds: { minX: 100, minY: 200, maxX: 160, maxY: 240 },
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

    expect(dirty).toEqual({
      sx: 160,
      sy: 360,
      sw: 200,
      sh: 160,
      dx: 160,
      dy: 360,
    });

    // 겹치지 않는 청크에는 null 반환
    const miss = computeDirtyBakeRect({
      bounds: { minX: 100, minY: 200, maxX: 160, maxY: 240 },
      pad: 20,
      pageW: 800,
      wetTop: 0,
      wetHeight: 1600,
      chunkTop: 1600,
      chunkHeight: 1600,
      dpr: 2,
      wetWidthPx: 1600,
      wetHeightPx: 3200,
      chunkWidthPx: 1600,
      chunkHeightPx: 3200,
    });
    expect(miss).toBeNull();
  });

  it('2. pointerup 시 전체 캔버스 대신 Dirty-Rect 부분 drawImage 전사 및 부분 wet clearRect를 수행한다', () => {
    useSettings.setState({ tool: 'pencil', penSize: 4, autoStraighten: false });
    const history = new CompositeHistoryManager();
    const strokes = new StrokeStore(history, []);
    const noteId = 'note-dirty-bake-48';
    useSessions.getState().patch(noteId, { loaded: true, readOnly: false, lassoIds: [], moveMode: false, zoom: 1 });

    const viewport = document.createElement('div');
    const pageEl = document.createElement('div');
    Object.defineProperty(pageEl, 'offsetWidth', { value: 800, configurable: true });
    Object.defineProperty(pageEl, 'offsetHeight', { value: 1200, configurable: true });
    viewport.appendChild(pageEl);
    document.body.appendChild(viewport);
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}) };
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(rect);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(rect);

    const makeMockCtx = () =>
      ({
        imageSmoothingEnabled: true,
        imageSmoothingQuality: 'high',
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        quadraticCurveTo: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        drawImage: vi.fn(),
      }) as unknown as CanvasRenderingContext2D;

    const committedCtx = makeMockCtx();
    const wetCtx = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (this.dataset.testid === 'ink-canvas-wet') return wetCtx as never;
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
      patch(p: Parameters<ReturnType<typeof useSessions.getState>['patch']>[1]) {
        useSessions.getState().patch(noteId, p);
      },
    } as unknown as NoteSession;

    const ref = createRef<HTMLDivElement>();
    ref.current = viewport;
    const { container } = render(<InkCanvas session={session} viewportRef={ref} active />);
    const committedCanvas = container.querySelector<HTMLCanvasElement>('[data-testid="ink-canvas-committed"]')!;

    vi.mocked(committedCtx.drawImage).mockClear();
    vi.mocked(wetCtx.clearRect).mockClear();

    act(() => dispatchPen(viewport, 'pointerdown', 120, 120));
    act(() => dispatchPen(viewport, 'pointermove', 160, 150));
    act(() => dispatchPen(viewport, 'pointerup', 180, 160));

    expect(committedCtx.drawImage).toHaveBeenCalledTimes(1);
    const callArgs = vi.mocked(committedCtx.drawImage).mock.calls[0];
    // 9인자 Dirty-Rect 전사가 호출되고 복사 영역이 전체 캔버스보다 현저히 작아야 함
    expect(callArgs).toHaveLength(9);
    const sw = callArgs[3] as number;
    const sh = callArgs[4] as number;
    expect(sw).toBeLessThan(committedCanvas.width);
    expect(sh).toBeLessThan(committedCanvas.height);

    expect(wetCtx.clearRect).toHaveBeenCalledTimes(1);
    const [, , cw, ch] = vi.mocked(wetCtx.clearRect).mock.calls[0] as [number, number, number, number];
    expect(cw).toBeLessThan(800);
    expect(ch).toBeLessThan(1200);
  });

  it('3. 균일 필압 43점 곡선 획 렌더링 시 과도한 8분할 드로우 콜 없이 효율적인 횟수로 그린다', () => {
    const strokeCalls: number[] = [];
    const ctx = {
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      lineCap: 'butt',
      lineJoin: 'miter',
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: () => {
        strokeCalls.push(ctx.lineWidth);
      },
    } as unknown as CanvasRenderingContext2D;

    const stroke43: Stroke = {
      id: 'perf-43-pts',
      tool: 'pencil',
      penType: 'pencil',
      color: '#111827',
      size: 3,
      points: Array.from({ length: 43 }, (_, i) => [20 + i * 6, 40 + Math.sin(i * 0.3) * 12, 0.55] as [number, number, number]),
    };

    drawStroke(ctx, stroke43, { isComplete: true });
    // 이전에는 segLen > 3.5 조건으로 200~350회 호출되었으나, 정예화 후에는 <= 60회 수준으로 억제됨
    expect(strokeCalls.length).toBeGreaterThanOrEqual(40);
    expect(strokeCalls.length).toBeLessThanOrEqual(65);
  });
});
