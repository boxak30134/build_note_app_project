// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { InkCanvas } from '../src/canvas/InkCanvas';
import { StrokeStore, type Stroke } from '../src/core/strokes/StrokeStore';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';
import { polygonBounds, simplifyPolygon, strokeInPolygon, type Point, type StrokePoint } from '../src/core/geometry/geometry';
import { useSettings } from '../src/store/settingsStore';
import { useSessions } from '../src/store/sessionStore';
import type { NoteSession } from '../src/session/NoteSession';

function createMockCtx() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    fillRect: vi.fn(),
    stroke: vi.fn(),
    strokeRect: vi.fn(),
    closePath: vi.fn(),
    clearRect: vi.fn(),
    setTransform: vi.fn(),
    setLineDash: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
  } as unknown as CanvasRenderingContext2D;
}

function dispatchStylus(el: Element, type: string, x: number, y: number) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: 1 },
    pointerType: { value: 'pen' },
    clientX: { value: x },
    clientY: { value: y },
    pressure: { value: 0.5 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    button: { value: 0 },
  });
  el.dispatchEvent(ev);
}

describe('대용량 문서/다수 획 환경 올가미 선택 즉시 반영', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useSettings.setState({ tool: 'lasso', mouseDraw: false });
  });

  afterEach(() => {
    cleanup();
  });

  it('1. 5,000개 스트로크 환경에서 AABB 공간 컬링 + 다각형 단순화로 strokeInPolygon이 초고속(50ms 미만) 처리된다', () => {
    // 240Hz 올가미 200점
    const denseLasso: Point[] = [];
    for (let i = 0; i < 50; i++) denseLasso.push({ x: 100 + i * 2, y: 100 });
    for (let i = 0; i < 50; i++) denseLasso.push({ x: 200, y: 100 + i * 2 });
    for (let i = 0; i < 50; i++) denseLasso.push({ x: 200 - i * 2, y: 200 });
    for (let i = 0; i < 50; i++) denseLasso.push({ x: 100, y: 200 - i * 2 });

    const simplified = simplifyPolygon(denseLasso, 3);
    expect(simplified.length).toBeLessThan(denseLasso.length);

    const pBox = polygonBounds(simplified);
    const outsideStroke: StrokePoint[] = Array.from({ length: 40 }, (_, i) => [500 + i * 2, 5000 + i, 0.5]);
    const insideStroke: StrokePoint[] = [
      [120, 120, 0.5],
      [150, 150, 0.5],
      [180, 180, 0.5],
    ];

    const start = performance.now();
    let hitCount = 0;
    for (let i = 0; i < 5000; i++) {
      const pts = i === 2500 ? insideStroke : outsideStroke;
      if (strokeInPolygon(pts, simplified, 0.6, pBox)) hitCount++;
    }
    const elapsed = performance.now() - start;

    expect(hitCount).toBe(1);
    expect(elapsed).toBeLessThan(50);
  });

  it('2. 올가미 pointerup 시 Committed Canvas 전체 재렌더 없이 Interaction Overlay에 선택 박스를 즉시 그린다', () => {
    const history = new CompositeHistoryManager();
    const pageRanges = Array.from({ length: 100 }, (_, i) => ({
      pageNumber: i + 1,
      minY: i * 1000,
      maxY: i * 1000 + 950,
    }));
    const strokes = new StrokeStore(history, [], pageRanges);

    // 1페이지에 대상 획 1개, 2~100페이지에 다수 획 배치
    const bulk: Stroke[] = [
      {
        id: 'target-1',
        tool: 'pencil',
        color: '#000',
        size: 2,
        pageNumber: 1,
        points: [
          [130, 130, 0.5],
          [160, 150, 0.5],
          [170, 170, 0.5],
        ],
      },
    ];
    for (let p = 2; p <= 100; p++) {
      bulk.push({
        id: `other-${p}`,
        tool: 'pencil',
        color: '#000',
        size: 2,
        pageNumber: p,
        points: [
          [100, (p - 1) * 1000 + 100, 0.5],
          [200, (p - 1) * 1000 + 150, 0.5],
        ],
      });
    }
    strokes.reset(bulk, false);

    const committedCtx = createMockCtx();
    const wetCtx = createMockCtx();
    const interactionCtx = createMockCtx();

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const tid = this.getAttribute('data-testid') || '';
      if (tid === 'ink-canvas-interaction') return interactionCtx;
      if (tid === 'ink-canvas-wet') return wetCtx;
      return committedCtx;
    });

    const viewport = document.createElement('div');
    Object.defineProperty(viewport, 'clientHeight', { value: 900, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', { value: 0, configurable: true });
    Object.defineProperty(viewport, 'scrollLeft', { value: 0, configurable: true });
    viewport.getBoundingClientRect = () => ({ left: 0, top: 0, right: 840, bottom: 900, width: 840, height: 900, x: 0, y: 0, toJSON: () => {} });

    const pageEl = document.createElement('div');
    pageEl.className = 'page-canvas-surface';
    Object.defineProperty(pageEl, 'offsetWidth', { value: 840, configurable: true });
    Object.defineProperty(pageEl, 'offsetHeight', { value: 100000, configurable: true });
    pageEl.getBoundingClientRect = () => ({ left: 0, top: 0, right: 840, bottom: 100000, width: 840, height: 100000, x: 0, y: 0, toJSON: () => {} });
    viewport.appendChild(pageEl);
    document.body.appendChild(viewport);

    const noteId = 'note-lasso-fast';
    useSessions.getState().patch(noteId, {
      id: noteId,
      loaded: true,
      readOnly: false,
      lassoIds: [],
      moveMode: false,
      zoom: 1,
      currentPageIndex: 0,
    });

    const mockSession = {
      id: noteId,
      strokes,
      pageEl,
      scrollEl: viewport,
      get ui() {
        return useSessions.getState().sessions[noteId];
      },
      patch: (p: Record<string, unknown>) => useSessions.getState().patch(noteId, p),
    } as unknown as NoteSession;

    render(<InkCanvas session={mockSession} viewportRef={{ current: viewport }} active={true} />);

    // 초기 카운트 리셋
    (committedCtx.clearRect as ReturnType<typeof vi.fn>).mockClear();
    (interactionCtx.strokeRect as ReturnType<typeof vi.fn>).mockClear();
    (wetCtx.clearRect as ReturnType<typeof vi.fn>).mockClear();

    act(() => {
      dispatchStylus(pageEl, 'pointerdown', 100, 100);
      dispatchStylus(pageEl, 'pointermove', 200, 100);
      dispatchStylus(pageEl, 'pointermove', 200, 200);
      dispatchStylus(pageEl, 'pointermove', 100, 200);
      dispatchStylus(pageEl, 'pointerup', 100, 100);
    });

    // target-1 즉시 선택 확인
    expect(useSessions.getState().sessions[noteId].lassoIds).toEqual(['target-1']);
    // Committed Canvas 전체 재렌더(clearRect)가 pointerup 시 0회!
    expect(committedCtx.clearRect).not.toHaveBeenCalled();
    // Interaction Overlay에 선택 반투명 하이라이트 + 점선 박스가 즉시 그려짐
    expect(interactionCtx.fillRect).toHaveBeenCalled();
    expect(interactionCtx.strokeRect).toHaveBeenCalled();

    viewport.remove();
  });

  it('3. zoom=1.5, dpr=3.0, 스크롤 상태에서도 GPU 한도(8192px) 이내로 interaction 캔버스를 배치해 선택 효과를 표시하고 선택 해제 시 즉시 지운다', () => {
    const origDpr = window.devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', { value: 3, configurable: true });

    const history = new CompositeHistoryManager();
    const pageRanges = Array.from({ length: 20 }, (_, i) => ({
      pageNumber: i + 1,
      minY: i * 1000,
      maxY: i * 1000 + 950,
    }));
    const strokes = new StrokeStore(history, [], pageRanges);
    strokes.reset(
      [
        {
          id: 'target-p4',
          tool: 'pencil',
          color: '#000',
          size: 2,
          pageNumber: 4,
          points: [
            [120, 3220, 0.5],
            [180, 3260, 0.5],
            [220, 3280, 0.5],
          ],
        },
      ],
      false,
    );

    const committedCtx = createMockCtx();
    const wetCtx = createMockCtx();
    const interactionCtx = createMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const tid = this.getAttribute('data-testid') || '';
      if (tid === 'ink-canvas-interaction') return interactionCtx;
      if (tid === 'ink-canvas-wet') return wetCtx;
      return committedCtx;
    });

    const viewport = document.createElement('div');
    Object.defineProperty(viewport, 'clientHeight', { value: 900, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', { value: 4500, configurable: true });
    Object.defineProperty(viewport, 'scrollLeft', { value: 0, configurable: true });
    viewport.getBoundingClientRect = () => ({ left: 0, top: 0, right: 840, bottom: 900, width: 840, height: 900, x: 0, y: 0, toJSON: () => {} });

    const pageEl = document.createElement('div');
    pageEl.className = 'page-canvas-surface';
    Object.defineProperty(pageEl, 'offsetWidth', { value: 840, configurable: true });
    Object.defineProperty(pageEl, 'offsetHeight', { value: 20000, configurable: true });
    pageEl.getBoundingClientRect = () => ({ left: 0, top: -4500, right: 1260, bottom: 25500, width: 1260, height: 20000 * 1.5, x: 0, y: -4500, toJSON: () => {} });
    viewport.appendChild(pageEl);
    document.body.appendChild(viewport);

    const noteId = 'note-lasso-zoom3';
    useSessions.getState().patch(noteId, {
      id: noteId,
      loaded: true,
      readOnly: false,
      lassoIds: [],
      moveMode: false,
      zoom: 1.5,
      currentPageIndex: 3,
    });

    const mockSession = {
      id: noteId,
      strokes,
      pageEl,
      scrollEl: viewport,
      get ui() {
        return useSessions.getState().sessions[noteId];
      },
      patch: (p: Record<string, unknown>) => useSessions.getState().patch(noteId, p),
    } as unknown as NoteSession;

    render(<InkCanvas session={mockSession} viewportRef={{ current: viewport }} active={true} />);

    (interactionCtx.fillRect as ReturnType<typeof vi.fn>).mockClear();
    (interactionCtx.strokeRect as ReturnType<typeof vi.fn>).mockClear();
    (interactionCtx.clearRect as ReturnType<typeof vi.fn>).mockClear();

    act(() => {
      // page y=3200..3300 은 top=-4500, zoom=1.5 에서 clientY = -4500 + y*1.5 = 300..450
      dispatchStylus(pageEl, 'pointerdown', 100 * 1.5, -4500 + 3180 * 1.5);
      dispatchStylus(pageEl, 'pointermove', 260 * 1.5, -4500 + 3180 * 1.5);
      dispatchStylus(pageEl, 'pointermove', 260 * 1.5, -4500 + 3320 * 1.5);
      dispatchStylus(pageEl, 'pointermove', 100 * 1.5, -4500 + 3320 * 1.5);
      dispatchStylus(pageEl, 'pointerup', 100 * 1.5, -4500 + 3180 * 1.5);
    });

    expect(useSessions.getState().sessions[noteId].lassoIds).toEqual(['target-p4']);
    const interactionCanvas = document.querySelector<HTMLCanvasElement>('[data-testid="ink-canvas-interaction"]')!;
    expect(interactionCanvas.height).toBeLessThanOrEqual(8192);
    const topPx = parseFloat(interactionCanvas.style.top || '0');
    const heightPx = parseFloat(interactionCanvas.style.height || '0');
    expect(topPx).toBeLessThanOrEqual(3220);
    expect(topPx + heightPx).toBeGreaterThanOrEqual(3280);
    expect(interactionCtx.fillRect).toHaveBeenCalled();
    expect(interactionCtx.strokeRect).toHaveBeenCalled();

    // 선택 해제 시 interaction 캔버스 초기화
    (interactionCtx.strokeRect as ReturnType<typeof vi.fn>).mockClear();
    (interactionCtx.clearRect as ReturnType<typeof vi.fn>).mockClear();
    act(() => {
      useSessions.getState().patch(noteId, { lassoIds: [], moveMode: false });
    });
    expect(interactionCtx.clearRect).toHaveBeenCalled();
    expect(interactionCtx.strokeRect).not.toHaveBeenCalled();

    Object.defineProperty(window, 'devicePixelRatio', { value: origDpr, configurable: true });
    viewport.remove();
  });
});
