// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { InkCanvas } from '../src/canvas/InkCanvas';
import { computeAdaptiveMinDist, computeInkRenderDpr } from '../src/canvas/lowLatency';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';
import { StrokeStore } from '../src/core/strokes/StrokeStore';
import { useSessions } from '../src/store/sessionStore';
import { useSettings } from '../src/store/settingsStore';
import { createPage } from '../src/core/page/pageTypes';
import { resetGlobalPalmState } from '../src/core/android/androidDeployment';
import { NoteSession } from '../src/session/NoteSession';
import { emptyNote } from '../src/storage/db';
import {
  computePdfTilePlan,
  PDF_ZOOM_RERENDER_DEBOUNCE_MS,
  pdfZoomRenderer,
} from '../src/features/import/pdfZoomRenderer';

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
    coalesced?: Array<{ x: number; y: number; pressure?: number }>;
  } = {},
) {
  const pointerId = opts.pointerId ?? 31;
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: pointerId },
    pointerType: { value: 'pen' },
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
          pointerType: 'pen',
          pointerId,
        })),
    },
    getPredictedEvents: { value: () => [] },
  });
  return ev;
}

describe('REQ_pdf_ink_quality: PDF 문서 위 S-Pen/펜 필기 품질 보존', () => {
  afterEach(() => {
    cleanup();
    resetGlobalPalmState();
    vi.useRealTimers();
    vi.restoreAllMocks();
    useSettings.setState({ tool: 'pencil', mouseDraw: false, penSize: 4, autoStraighten: false });
  });

  it('1. 좁은 PDF(595px) 및 확대(zoom)에서도 일반 노트(840px) 동등 이상 픽셀 밀도와 미세 샘플링 임계값을 계산한다', () => {
    // 일반 A4 노트 (840px, 1.0x) 는 기존 2.0x DPR 유지
    expect(computeInkRenderDpr(1.0, 840, 1.0)).toBe(2.0);
    expect(computeInkRenderDpr(1.0, 800, 1.0)).toBe(2.0);

    // 595px PDF (1.0x) 는 840px 일반 노트와 동일한 수평 픽셀 밀도(~1680px) 보정
    const pdf1xDpr = computeInkRenderDpr(1.0, 595, 1.0);
    expect(pdf1xDpr).toBeGreaterThan(2.8);
    expect(Math.round(595 * pdf1xDpr)).toBe(1680);

    // 2.5x 확대 시에도 GPU 8000px 텍스처 한도 내에서 최대 4.0x 슈퍼샘플링
    const pdfZoomedDpr = computeInkRenderDpr(2.0, 595, 2.5);
    expect(pdfZoomedDpr).toBe(4.0);
    expect(1600 * pdfZoomedDpr).toBeLessThanOrEqual(8000);

    // 좁은 PDF/확대 환경에서 미세 필기 샘플(0.35px 미만)이 탈락하지 않도록 minDist 하향
    expect(computeAdaptiveMinDist(840, 1.0)).toBe(0.35);
    expect(computeAdaptiveMinDist(595, 1.0)).toBeLessThan(0.25);
    expect(computeAdaptiveMinDist(595, 2.0)).toBeGreaterThanOrEqual(0.12);
    expect(computeAdaptiveMinDist(595, 2.0)).toBeLessThan(0.15);
  });

  it('2. 다중 페이지 PDF(595x12000, zoom 1.5x) 필기 시 줌 슈퍼샘플링, wetCanvas 8000px 상한, 미세 샘플 보존 및 리사이즈 방어를 검증한다', () => {
    const origDpr = window.devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', { value: 1.0, configurable: true });

    try {
      useSettings.setState({ tool: 'pencil', penSize: 3, autoStraighten: false, mouseDraw: false });
      const history = new CompositeHistoryManager();
      const strokes = new StrokeStore(history, []);
      const noteId = 'pdf-ink-quality-multi';
      useSessions.getState().patch(noteId, {
        loaded: true,
        readOnly: false,
        lassoIds: [],
        moveMode: false,
        zoom: 1.5,
        pages: [createPage()],
        currentPageIndex: 0,
      });

      const viewport = document.createElement('div');
      viewport.className = 'note-viewport';
      const pageEl = document.createElement('div');
      pageEl.className = 'note-page page-canvas-surface note-page-pdf';
      Object.defineProperty(pageEl, 'offsetWidth', { value: 595, configurable: true });
      Object.defineProperty(pageEl, 'offsetHeight', { value: 12000, configurable: true });
      Object.defineProperty(viewport, 'clientHeight', { value: 900, configurable: true });
      viewport.appendChild(pageEl);
      document.body.appendChild(viewport);

      vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({
        x: 0, y: 0, left: 0, top: 0, width: 900, height: 900, right: 900, bottom: 900, toJSON: () => ({}),
      });
      vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue({
        x: 0, y: 0, left: 0, top: 0, width: 595 * 1.5, height: 12000 * 1.5, right: 595 * 1.5, bottom: 12000 * 1.5, toJSON: () => ({}),
      });

      const committedCtx = makeMockCtx();
      const wetCtx = makeMockCtx();
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        if (this.dataset.testid === 'ink-canvas-wet') return wetCtx;
        return committedCtx;
      });

      const session = {
        id: noteId,
        history,
        strokes,
        pageEl,
        scrollEl: viewport,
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

      const committed = container.querySelector<HTMLCanvasElement>('[data-testid="ink-canvas-committed"]');
      const wet = container.querySelector<HTMLCanvasElement>('[data-testid="ink-canvas-wet"]');
      expect(committed).toBeTruthy();
      expect(wet).toBeTruthy();

      const expectedDpr = computeInkRenderDpr(1.0, 595, 1.5);
      expect(committed!.width).toBe(Math.round(595 * expectedDpr));
      expect(committed!.width).toBeGreaterThanOrEqual(2380);

      // zoom 1.5x 환경에서 0.25px 논리 거리(화면상 0.375px) 연속 이동이 0.35px 고정 임계값에 뭉개지지 않고 보존됨
      act(() => {
        pageEl.dispatchEvent(makePenEvent('pointerdown', 60, 60));
        pageEl.dispatchEvent(
          makePenEvent('pointermove', 60 + 0.25 * 1.5, 60, {
            coalesced: [
              { x: 60 + 0.25 * 1.5, y: 60 },
              { x: 60 + 0.5 * 1.5, y: 60 },
            ],
          }),
        );
      });

      // 필기 중 wetCanvas 는 GPU 텍스처 한도(8000px) 이하를 유지해야 함
      expect(wet!.height).toBeLessThanOrEqual(8000);
      expect(wet!.height).toBeGreaterThan(0);

      // 필기 도중 window resize 이벤트가 들어와도 활성 필기를 리셋하지 않음
      vi.mocked(wetCtx.clearRect).mockClear();
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(wetCtx.clearRect).not.toHaveBeenCalled();

      act(() => {
        pageEl.dispatchEvent(makePenEvent('pointerup', 60 + 0.75 * 1.5, 60));
      });

      const savedStroke = strokes.getAll()[0];
      expect(savedStroke).toBeTruthy();
      expect(savedStroke.points.length).toBeGreaterThanOrEqual(3);
      viewport.remove();
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { value: origDpr, configurable: true });
    }
  });

  it('3. .is-inking 필기 중에는 InkTemplate이 백그라운드 PDF 재렌더링을 즉시 실행하지 않고 필기 종료 후 지연 실행한다', async () => {
    vi.useFakeTimers();

    const noteId = 'pdf-is-inking-defer';
    useSessions.getState().patch(noteId, { zoom: 1.0 });

    const renderSpy = vi.spyOn(pdfZoomRenderer, 'renderPageHiRes').mockImplementation(async ({ canvas, targetScale, crop }) => {
      const vpW = Math.round(595 * targetScale);
      const vpH = Math.round(842 * targetScale);
      const plan = computePdfTilePlan(vpW, vpH, crop);
      canvas.width = plan.canvasWidth;
      canvas.height = plan.canvasHeight;
      return { rendered: true, scale: targetScale, plan };
    });

    const viewport = document.createElement('div');
    viewport.className = 'note-viewport is-inking';
    document.body.appendChild(viewport);

    const note = emptyNote({
      id: noteId,
      title: '필기 중 PDF 재렌더 지연 테스트',
      content: {
        type: 'doc',
        content: [
          {
            type: 'inkTemplate',
            attrs: {
              src: 'attachments/p1.png',
              pdfSrc: 'attachments/source.pdf',
              pdfPage: 1,
              width: 595,
              height: 842,
              page: 1,
            },
          },
        ],
      },
    });

    const session = new NoteSession(note);
    try {
      viewport.appendChild(session.host);
      const domEl = session.host.querySelector<HTMLElement>('[data-ink-template]');
      expect(domEl).toBeTruthy();
      Object.defineProperty(domEl!, 'clientWidth', { value: 595, configurable: true });
      vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(2.0);

      // rAF로 attachedViewport 연결 후 줌 변경
      await vi.advanceTimersByTimeAsync(20);
      useSessions.getState().patch(noteId, { zoom: 2.0 });

      // .is-inking 활성 중에는 디바운스 시간이 지나도 PDF 재렌더를 실행하지 않음
      await vi.advanceTimersByTimeAsync(PDF_ZOOM_RERENDER_DEBOUNCE_MS * 2 + 40);
      expect(renderSpy).not.toHaveBeenCalled();

      // pointerup (.is-inking 해제) 후 다음 재예약 주기에 정상 재렌더됨
      viewport.classList.remove('is-inking');
      await vi.advanceTimersByTimeAsync(PDF_ZOOM_RERENDER_DEBOUNCE_MS + 40);
      await Promise.resolve();
      await Promise.resolve();
      expect(renderSpy).toHaveBeenCalledTimes(1);
    } finally {
      session.destroy();
      viewport.remove();
    }
  });
});
