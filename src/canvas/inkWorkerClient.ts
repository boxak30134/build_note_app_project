import type { StrokePoint } from '../core/geometry/geometry';
import type { ActiveStrokeSeed, InkWorkerInMessage, InkWorkerOutMessage } from './inkRender.worker';

export function supportsOffscreenInkWorker(): boolean {
  return (
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function'
  );
}

export function packStrokePoints(points: ReadonlyArray<StrokePoint>): Float32Array {
  const buf = new Float32Array(points.length * 3);
  for (let i = 0; i < points.length; i++) {
    buf[i * 3] = points[i][0];
    buf[i * 3 + 1] = points[i][1];
    buf[i * 3 + 2] = points[i][2];
  }
  return buf;
}

export interface InkWorkerClientCallbacks {
  onFallbackNeeded?: (reason: string) => void;
  onReady?: (backend: 'webgl2' | '2d') => void;
}

/**
 * 메인 스레드와 전용 OffscreenCanvas(WebGL2/2D) 렌더 워커를 연결하는 경량 브리지.
 * Worker 오류나 WebGL 컨텍스트 유실 시 즉시 콜백으로 알리고 안전하게 종료된다.
 */
export class InkRenderWorkerClient {
  private worker: Worker | null = null;
  private initialized = false;
  private failed = false;
  private lastSizeKey = '';
  private readonly transferredCanvases = new WeakSet<HTMLCanvasElement>();
  private readonly callbacks: InkWorkerClientCallbacks;

  constructor(callbacks: InkWorkerClientCallbacks = {}) {
    this.callbacks = callbacks;
  }

  get isActive(): boolean {
    return this.initialized && !this.failed && this.worker !== null;
  }

  get hasFailed(): boolean {
    return this.failed;
  }

  initCanvas(
    canvas: HTMLCanvasElement,
    dims: { pixelW: number; pixelH: number; pageW: number; wetTop: number; wetHeight: number; dpr: number },
  ): boolean {
    if (this.failed || this.initialized || this.transferredCanvases.has(canvas)) {
      return this.isActive;
    }
    if (!supportsOffscreenInkWorker()) {
      this.failed = true;
      return false;
    }
    try {
      const offscreen = canvas.transferControlToOffscreen();
      this.transferredCanvases.add(canvas);
      const worker = new Worker(new URL('./inkRender.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (ev: MessageEvent<InkWorkerOutMessage>) => {
        const msg = ev.data;
        if (msg.type === 'ready') {
          this.callbacks.onReady?.(msg.backend);
        } else if (msg.type === 'contextlost' || msg.type === 'error') {
          this.handleFailure(msg.type === 'contextlost' ? 'webglcontextlost' : msg.message);
        }
      };
      worker.onerror = (err) => {
        this.handleFailure(err.message || 'worker_error');
      };
      this.worker = worker;
      this.initialized = true;
      this.lastSizeKey = `${dims.pixelW}x${dims.pixelH}:${dims.wetTop}:${dims.wetHeight}:${dims.dpr}`;
      const initMsg: InkWorkerInMessage = {
        type: 'init',
        canvas: offscreen,
        ...dims,
      };
      worker.postMessage(initMsg, [offscreen]);
      return true;
    } catch (err) {
      this.handleFailure((err as Error)?.message ?? 'transfer_failed');
      return false;
    }
  }

  private handleFailure(reason: string): void {
    if (this.failed) return;
    this.failed = true;
    this.initialized = false;
    try {
      this.worker?.terminate();
    } catch {
      /* ignore */
    }
    this.worker = null;
    this.callbacks.onFallbackNeeded?.(reason);
  }

  resize(dims: { pixelW: number; pixelH: number; pageW: number; wetTop: number; wetHeight: number; dpr: number }): void {
    if (!this.isActive || !this.worker) return;
    const key = `${dims.pixelW}x${dims.pixelH}:${dims.wetTop}:${dims.wetHeight}:${dims.dpr}`;
    if (key === this.lastSizeKey) return;
    this.lastSizeKey = key;
    this.worker.postMessage({ type: 'resize', ...dims } satisfies InkWorkerInMessage);
  }

  beginStroke(stroke: ActiveStrokeSeed): void {
    if (!this.isActive || !this.worker) return;
    this.worker.postMessage({ type: 'begin-stroke', stroke } satisfies InkWorkerInMessage);
  }

  appendPoints(points: ReadonlyArray<StrokePoint>, predicted: ReadonlyArray<StrokePoint>): void {
    if (!this.isActive || !this.worker) return;
    const pArr = packStrokePoints(points);
    const predArr = packStrokePoints(predicted);
    const msg: InkWorkerInMessage = { type: 'append-points', points: pArr, predicted: predArr };
    this.worker.postMessage(msg, [pArr.buffer, predArr.buffer]);
  }

  drawEraser(x: number, y: number, radius: number): void {
    if (!this.isActive || !this.worker) return;
    this.worker.postMessage({ type: 'draw-eraser', x, y, radius } satisfies InkWorkerInMessage);
  }

  drawLasso(poly: Array<{ x: number; y: number }>, closedPoly: Array<{ x: number; y: number }> | null): void {
    if (!this.isActive || !this.worker) return;
    this.worker.postMessage({ type: 'draw-lasso', poly, closedPoly } satisfies InkWorkerInMessage);
  }

  clear(): void {
    if (!this.isActive || !this.worker) return;
    this.worker.postMessage({ type: 'clear' } satisfies InkWorkerInMessage);
  }

  dispose(): void {
    this.initialized = false;
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'dispose' } satisfies InkWorkerInMessage);
        this.worker.terminate();
      } catch {
        /* ignore */
      }
      this.worker = null;
    }
  }
}
