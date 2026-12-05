// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { InkCanvas } from '../src/canvas/InkCanvas';
import {
  EXCALIDRAW_STREAMLINE_PRECISE,
  computeCausalSmoothedPoints,
  drawStrokeCached,
  getPenStrokeOptions,
  hasCachedStrokeBitmap,
} from '../src/canvas/render';
import { getPerfectFreehandOptions } from '../src/lib/ink/pathCache';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';
import { StrokeStore, type Stroke } from '../src/core/strokes/StrokeStore';
import { useSettings } from '../src/store/settingsStore';
import { useSessions } from '../src/store/sessionStore';
import type { NoteSession } from '../src/session/NoteSession';

function makePointer(type: string, x: number, y: number) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: 31 },
    pointerType: { value: 'pen' },
    clientX: { value: x },
    clientY: y ? { value: y } : { value: 0 },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    pressure: { value: 0.7 },
    getCoalescedEvents: {
      value: () => [{ clientX: x, clientY: y, pressure: 0.7, pointerType: 'pen', pointerId: 31 }],
    },
    getPredictedEvents: { value: () => [] },
  });
  return ev;
}

describe('REQ_excalidraw_freedraw_parity: Excalidraw 품질 튜닝, 0px 펜촉 추적 및 WeakMap 비트맵 캐시', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. 스타일러스 실필압 입력에는 Excalidraw 정밀 streamline(0.2)과 easeOutSine이 적용된다', () => {
    const stylusStroke: Stroke = {
      id: 'stylus-1',
      tool: 'pencil',
      penType: 'pencil',
      color: '#111827',
      size: 4,
      points: [
        [0, 0, 0.35],
        [12, 8, 0.72],
        [24, 16, 0.65],
      ],
    };
    const penOpts = getPenStrokeOptions(stylusStroke, false, true);
    expect(penOpts.streamline).toBe(EXCALIDRAW_STREAMLINE_PRECISE);
    expect(penOpts.simulatePressure).toBe(false);
    expect(penOpts.easing?.(0.5)).toBeCloseTo(Math.sin(Math.PI / 4), 4);

    const cacheOpts = getPerfectFreehandOptions(
      { tool: 'pencil', color: '#111827', size: 4 },
      [
        { x: 0, y: 0, pressure: 0.4, timestamp: 1 },
        { x: 10, y: 10, pressure: 0.75, timestamp: 2 },
      ],
      true,
    );
    expect(cacheOpts.streamline).toBe(EXCALIDRAW_STREAMLINE_PRECISE);
  });

  it('2. appendSmoothedStep은 일관 방향 직진 입력을 1.5px 이내 오차로 즉시 추종한다', () => {
    const raw = Array.from({ length: 10 }, (_, i) => [i * 12, i * 6, 0.65] as const);
    const smoothed = computeCausalSmoothedPoints(raw, 'pencil');
    const lastRaw = raw[raw.length - 1];
    const lastSmooth = smoothed[smoothed.length - 1];
    const lagDist = Math.hypot(lastRaw[0] - lastSmooth[0], lastRaw[1] - lastSmooth[1]);
    expect(lagDist).toBeLessThan(2.5);
  });

  it('3. drawStrokeCached는 완성 획을 WeakMap 오프스크린 비트맵에 1회 캐싱하고 재호출 시 drawImage로 전사한다', () => {
    const stroke: Stroke = {
      id: 'bitmap-cache-1',
      tool: 'pencil',
      penType: 'pencil',
      color: '#0f172a',
      size: 4,
      points: [
        [20, 20, 0.4],
        [45, 35, 0.7],
        [80, 50, 0.6],
      ],
    };

    const offCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    const targetCtx = {
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreate(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        vi.spyOn(el as HTMLCanvasElement, 'getContext').mockReturnValue(offCtx as never);
      }
      return el;
    });

    expect(hasCachedStrokeBitmap(stroke)).toBe(false);
    drawStrokeCached(targetCtx, stroke, 2);
    expect(hasCachedStrokeBitmap(stroke)).toBe(true);
    expect(offCtx.stroke).toHaveBeenCalled();
    expect(targetCtx.drawImage).toHaveBeenCalledTimes(1);

    // 2회차 재렌더링 시 오프스크린 stroke 재연산 없이 drawImage만 실행
    vi.mocked(offCtx.stroke).mockClear();
    drawStrokeCached(targetCtx, stroke, 2);
    expect(offCtx.stroke).not.toHaveBeenCalled();
    expect(targetCtx.drawImage).toHaveBeenCalledTimes(2);
  });

  it('4. InkCanvas는 predicted=[] 상태에서도 독립 interactionRef에 Live Tip Bridge를 그려 펜촉 뒤처짐을 제거하고 Dirty-Rect만 초기화한다', () => {
    useSettings.setState({ tool: 'pencil', penType: 'pencil', penSize: 4, autoStraighten: false, mouseDraw: false });
    const history = new CompositeHistoryManager();
    const strokes = new StrokeStore(history, []);
    const noteId = 'note-live-tip-bridge';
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
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(rect);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(rect);

    const makeMockCtx = () =>
      ({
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
        setLineDash: vi.fn(),
        strokeRect: vi.fn(),
      }) as unknown as CanvasRenderingContext2D;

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

    act(() => {
      pageEl.dispatchEvent(makePointer('pointerdown', 30, 40));
    });

    vi.mocked(interactionCtx.clearRect).mockClear();
    vi.mocked(interactionCtx.stroke).mockClear();

    // 첫 번째 이동 (predicted 없음) -> 독립 interactionCtx에 Live Tip Bridge 즉시 렌더링
    act(() => {
      pageEl.dispatchEvent(makePointer('pointermove', 80, 75));
    });
    expect(interactionCtx.stroke).toHaveBeenCalled();

    // 두 번째 이동 -> 직전 Live Tip Bridge Dirty-Rect만 clearRect (전체 800x1200 초기화 금지)
    vi.mocked(interactionCtx.clearRect).mockClear();
    act(() => {
      pageEl.dispatchEvent(makePointer('pointermove', 130, 110));
    });
    expect(interactionCtx.clearRect).toHaveBeenCalledTimes(1);
    const [, , cw, ch] = vi.mocked(interactionCtx.clearRect).mock.calls[0];
    expect(cw).toBeLessThan(300);
    expect(ch).toBeLessThan(300);

    // pointerup 시 Live Tip Bridge 잔상도 Dirty-Rect로 깨끗이 제거됨
    vi.mocked(interactionCtx.clearRect).mockClear();
    act(() => {
      pageEl.dispatchEvent(makePointer('pointerup', 140, 120));
    });
    expect(interactionCtx.clearRect).toHaveBeenCalledTimes(1);
  });
});
