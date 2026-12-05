// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { InkCanvas } from '../src/canvas/InkCanvas';
import {
  buildStrokeTriangleStripMesh,
  parseHexRgba,
  WebGL2InkRenderer,
} from '../src/canvas/webglStrokeRenderer';
import {
  InkRenderWorkerClient,
  packStrokePoints,
} from '../src/canvas/inkWorkerClient';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';
import { StrokeStore } from '../src/core/strokes/StrokeStore';
import { useSettings } from '../src/store/settingsStore';
import { useSessions } from '../src/store/sessionStore';
import type { NoteSession } from '../src/session/NoteSession';
import { createPage } from '../src/core/page/pageTypes';
import { resetGlobalPalmState } from '../src/core/android/androidDeployment';

function createMockWebGL2Context() {
  return {
    VERTEX_SHADER: 35633,
    FRAGMENT_SHADER: 35632,
    COMPILE_STATUS: 35713,
    LINK_STATUS: 35714,
    ARRAY_BUFFER: 34962,
    DYNAMIC_DRAW: 35048,
    FLOAT: 5126,
    BLEND: 3042,
    ONE: 1,
    DST_COLOR: 774,
    ONE_MINUS_SRC_ALPHA: 771,
    COLOR_BUFFER_BIT: 16384,
    TRIANGLE_STRIP: 5,
    LINE_STRIP: 3,
    LINE_LOOP: 2,
    createShader: vi.fn(() => ({}) as WebGLShader),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({}) as WebGLProgram),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    deleteProgram: vi.fn(),
    createBuffer: vi.fn(() => ({}) as WebGLBuffer),
    deleteBuffer: vi.fn(),
    getAttribLocation: vi.fn(() => 0),
    getUniformLocation: vi.fn((_p, name: string) => ({ name }) as unknown as WebGLUniformLocation),
    enable: vi.fn(),
    blendFunc: vi.fn(),
    clearColor: vi.fn(),
    viewport: vi.fn(),
    clear: vi.fn(),
    useProgram: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    uniform2f: vi.fn(),
    uniform1f: vi.fn(),
    uniform4f: vi.fn(),
    drawArrays: vi.fn(),
    isContextLost: vi.fn(() => false),
  } as unknown as WebGL2RenderingContext;
}

function makeMock2dCtx() {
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
  opts: { pointerId?: number; predicted?: Array<{ x: number; y: number }> } = {},
) {
  const pointerId = opts.pointerId ?? 51;
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: pointerId },
    pointerType: { value: 'pen' },
    clientX: { value: x },
    clientY: { value: y },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    pressure: { value: 0.7 },
    getCoalescedEvents: {
      value: () => [{ clientX: x, clientY: y, pressure: 0.7, pointerType: 'pen', pointerId }],
    },
    getPredictedEvents: {
      value: () =>
        (opts.predicted ?? []).map((p) => ({
          clientX: p.x,
          clientY: p.y,
          pressure: 0.65,
          pointerType: 'pen',
          pointerId,
        })),
    },
  });
  return ev;
}

describe('REQ_offscreen_webgl_ink_engine: Dedicated Worker(OffscreenCanvas) + WebGL2 GPU 스트로크 엔진', () => {
  afterEach(() => {
    cleanup();
    resetGlobalPalmState();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useSettings.setState({ tool: 'pencil', mouseDraw: false, penSize: 4, autoStraighten: false });
  });

  it('1. buildStrokeTriangleStripMesh가 단점·가변 굵기 스트로크 및 예측 Tail 정점 메쉬를 생성한다', () => {
    expect(parseHexRgba('#EF4444', 1)[0]).toBeCloseTo(239 / 255, 4);

    const dotVerts = buildStrokeTriangleStripMesh({
      tool: 'pencil',
      penType: 'pencil',
      size: 6,
      points: [[50, 80, 0.7]],
    });
    expect(dotVerts.length).toBeGreaterThanOrEqual(24);

    const basePoints: Array<[number, number, number]> = [
      [10, 10, 0.25],
      [40, 30, 0.7],
      [90, 50, 0.9],
    ];
    const verts = buildStrokeTriangleStripMesh(
      { tool: 'pencil', penType: 'fountain-sharp', size: 8, points: basePoints },
      [[120, 65, 0.6]],
    );
    expect(verts.length).toBeGreaterThan(dotVerts.length);
    for (let i = 0; i < verts.length; i++) {
      expect(Number.isFinite(verts[i])).toBe(true);
    }
    expect(basePoints).toHaveLength(3); // 예측 점 결합 시 원본 변조 없음
  });

  it('2. WebGL2InkRenderer가 셰이더 컴파일, TRIANGLE_STRIP 드로우, 형광펜 블렌딩 및 dispose를 정확히 수행한다', () => {
    const gl = createMockWebGL2Context();
    const renderer = WebGL2InkRenderer.create(gl);
    expect(renderer).toBeTruthy();

    renderer!.resize(1600, 2400, 800, 1200);
    renderer!.clear();
    renderer!.renderStroke(
      {
        tool: 'pencil',
        penType: 'brush',
        color: '#111827',
        size: 6,
        points: [
          [20, 20, 0.4],
          [80, 60, 0.85],
        ],
      },
      100,
    );
    expect(gl.drawArrays).toHaveBeenCalledWith(gl.TRIANGLE_STRIP, 0, expect.any(Number));
    expect(gl.uniform1f).toHaveBeenCalledWith(expect.anything(), 100);

    renderer!.renderStroke(
      {
        tool: 'highlighter',
        color: '#facc15',
        size: 16,
        points: [
          [10, 10, 0.5],
          [100, 10, 0.5],
        ],
      },
      0,
    );
    expect(gl.blendFunc).toHaveBeenCalledWith(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    renderer!.renderPolyline(
      [
        { x: 0, y: 0 },
        { x: 20, y: 20 },
      ],
      0,
      '#4f46e5',
      0.9,
      true,
    );
    expect(gl.drawArrays).toHaveBeenCalledWith(gl.LINE_LOOP, 0, 2);

    renderer!.dispose();
    expect(gl.deleteBuffer).toHaveBeenCalled();
    expect(gl.deleteProgram).toHaveBeenCalled();
  });

  it('3. InkRenderWorkerClient가 OffscreenCanvas 이관, Float32Array Transferable 전송, 오류 시 안전 폴백을 수행한다', () => {
    const posted: Array<{ msg: unknown; transfer?: unknown[] }> = [];
    const terminateSpy = vi.fn();
    let createdWorker: {
      onmessage: ((ev: MessageEvent) => void) | null;
      onerror: ((ev: { message?: string }) => void) | null;
    } | null = null;

    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: { message?: string }) => void) | null = null;
      postMessage(msg: unknown, transfer?: unknown[]) {
        posted.push({ msg, transfer });
      }
      terminate = terminateSpy;
      constructor() {
        createdWorker = this;
      }
    }

    vi.stubGlobal('Worker', MockWorker);
    vi.stubGlobal('OffscreenCanvas', function MockOffscreenCanvas() {});
    const fakeOffscreen = { width: 0, height: 0 } as unknown as OffscreenCanvas;
    const origTransfer = HTMLCanvasElement.prototype.transferControlToOffscreen;
    HTMLCanvasElement.prototype.transferControlToOffscreen = vi.fn(() => fakeOffscreen);

    try {
      const onFallback = vi.fn();
      const onReady = vi.fn();
      const client = new InkRenderWorkerClient({ onFallbackNeeded: onFallback, onReady });
      const canvas = document.createElement('canvas');

      const ok = client.initCanvas(canvas, {
        pixelW: 1600,
        pixelH: 2000,
        pageW: 800,
        wetTop: 0,
        wetHeight: 1000,
        dpr: 2,
      });
      expect(ok).toBe(true);
      expect(client.isActive).toBe(true);
      expect((posted[0].msg as { type: string }).type).toBe('init');
      expect(posted[0].transfer).toEqual([fakeOffscreen]);

      createdWorker!.onmessage?.({ data: { type: 'ready', backend: 'webgl2' } } as MessageEvent);
      expect(onReady).toHaveBeenCalledWith('webgl2');

      const packed = packStrokePoints([[10, 20, 0.5]]);
      expect(Array.from(packed)).toEqual([10, 20, 0.5]);

      client.appendPoints([[30, 40, 0.8]], [[45, 50, 0.7]]);
      const appendCall = posted.find((p) => (p.msg as { type: string }).type === 'append-points');
      expect(appendCall?.transfer?.length).toBe(2);

      // 동일 크기 resize 는 중복 전송 차단
      const beforeResizeCount = posted.length;
      client.resize({ pixelW: 1600, pixelH: 2000, pageW: 800, wetTop: 0, wetHeight: 1000, dpr: 2 });
      expect(posted.length).toBe(beforeResizeCount);

      // contextlost 수신 시 폴백 트리거 및 종료
      createdWorker!.onmessage?.({ data: { type: 'contextlost' } } as MessageEvent);
      expect(onFallback).toHaveBeenCalledWith('webglcontextlost');
      expect(client.isActive).toBe(false);
      expect(terminateSpy).toHaveBeenCalled();
    } finally {
      HTMLCanvasElement.prototype.transferControlToOffscreen = origTransfer;
    }
  });

  it('4. InkCanvas가 Worker 활성 시 ActiveCanvas를 이관하고 리렌더 0회 및 StaticCanvas 직접 커밋 + 컨텍스트 유실 폴백을 수행한다', () => {
    const workerMessages: unknown[] = [];
    let activeWorker: { onmessage: ((ev: MessageEvent) => void) | null } | null = null;
    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: { message?: string }) => void) | null = null;
      postMessage(msg: unknown) {
        workerMessages.push(msg);
      }
      terminate = vi.fn();
      constructor() {
        activeWorker = this;
      }
    }

    vi.stubGlobal('Worker', MockWorker);
    vi.stubGlobal('OffscreenCanvas', function MockOffscreenCanvas() {});
    const fakeOffscreen = { width: 0, height: 0 } as unknown as OffscreenCanvas;
    const origTransfer = HTMLCanvasElement.prototype.transferControlToOffscreen;
    HTMLCanvasElement.prototype.transferControlToOffscreen = vi.fn(() => fakeOffscreen);

    try {
      useSettings.setState({ tool: 'pencil', penSize: 4, autoStraighten: false, mouseDraw: false });
      const history = new CompositeHistoryManager();
      const strokes = new StrokeStore(history, []);
      const noteId = 'worker-ink-canvas-test';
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

      const staticCtx = makeMock2dCtx();
      const wetFallbackCtx = makeMock2dCtx();
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        return this.dataset.testid === 'ink-canvas-wet' ? wetFallbackCtx : staticCtx;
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
      let renderCount = 0;
      function Harness() {
        renderCount++;
        return <InkCanvas session={session} viewportRef={ref} active enableOffscreenWorker />;
      }

      const { container } = render(<Harness />);
      const baselineRenders = renderCount;
      const firstWetEl = container.querySelector('[data-testid="ink-canvas-wet"]');

      vi.mocked(staticCtx.drawImage).mockClear();
      vi.mocked(staticCtx.fill).mockClear();

      act(() => {
        pageEl.dispatchEvent(makePenEvent('pointerdown', 30, 30));
        pageEl.dispatchEvent(
          makePenEvent('pointermove', 70, 55, { predicted: [{ x: 85, y: 65 }] }),
        );
      });

      // 드로잉 중 리렌더 0회 + Worker로 init/begin-stroke/append-points 전달
      expect(renderCount).toBe(baselineRenders);
      expect(workerMessages.some((m) => (m as { type: string }).type === 'begin-stroke')).toBe(true);
      expect(workerMessages.some((m) => (m as { type: string }).type === 'append-points')).toBe(true);
      expect(staticCtx.fill).not.toHaveBeenCalled();

      // pointerup 시 transferControlToOffscreen 된 wetCanvas 에 drawImage 하지 않고 StaticCanvas 에 직접 fill 커밋 + Worker clear
      act(() => {
        pageEl.dispatchEvent(makePenEvent('pointerup', 95, 70));
      });
      expect(staticCtx.drawImage).not.toHaveBeenCalled();
      expect(staticCtx.fill).toHaveBeenCalled();
      expect(workerMessages.some((m) => (m as { type: string }).type === 'clear')).toBe(true);
      expect(strokes.getAll()).toHaveLength(1);

      // Worker contextlost 발생 시 새 canvas(wetCanvasEpoch+1) 로 교체하고 메인 스레드 2D 폴백으로 정상 필기 지속
      act(() => {
        activeWorker!.onmessage?.({ data: { type: 'contextlost' } } as MessageEvent);
      });
      const replacedWetEl = container.querySelector('[data-testid="ink-canvas-wet"]');
      expect(replacedWetEl).not.toBe(firstWetEl);

      act(() => {
        pageEl.dispatchEvent(makePenEvent('pointerdown', 120, 120, { pointerId: 52 }));
        pageEl.dispatchEvent(makePenEvent('pointermove', 150, 140, { pointerId: 52 }));
        pageEl.dispatchEvent(makePenEvent('pointerup', 160, 145, { pointerId: 52 }));
      });
      expect(wetFallbackCtx.fill).toHaveBeenCalled();
      expect(strokes.getAll()).toHaveLength(2);

      viewport.remove();
    } finally {
      HTMLCanvasElement.prototype.transferControlToOffscreen = origTransfer;
    }
  });
});
