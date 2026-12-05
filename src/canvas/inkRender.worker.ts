/// <reference lib="webworker" />
import type { StrokePoint } from '../core/geometry/geometry';
import type { Stroke } from '../core/strokes/StrokeStore';
import { drawActiveStrokeWithPrediction, renderLassoFeedback } from './render';
import { WebGL2InkRenderer } from './webglStrokeRenderer';

export type ActiveStrokeSeed = Pick<Stroke, 'id' | 'tool' | 'penType' | 'color' | 'size' | 'points'>;

export type InkWorkerInMessage =
  | {
      type: 'init';
      canvas: OffscreenCanvas;
      pixelW: number;
      pixelH: number;
      pageW: number;
      wetTop: number;
      wetHeight: number;
      dpr: number;
    }
  | {
      type: 'resize';
      pixelW: number;
      pixelH: number;
      pageW: number;
      wetTop: number;
      wetHeight: number;
      dpr: number;
    }
  | {
      type: 'begin-stroke';
      stroke: ActiveStrokeSeed;
    }
  | {
      type: 'append-points';
      points: Float32Array;
      predicted: Float32Array;
    }
  | {
      type: 'draw-eraser';
      x: number;
      y: number;
      radius: number;
    }
  | {
      type: 'draw-lasso';
      poly: Array<{ x: number; y: number }>;
      closedPoly: Array<{ x: number; y: number }> | null;
    }
  | { type: 'clear' }
  | { type: 'dispose' };

export type InkWorkerOutMessage =
  | { type: 'ready'; backend: 'webgl2' | '2d' }
  | { type: 'contextlost' }
  | { type: 'error'; message: string };

let offscreen: OffscreenCanvas | null = null;
let glRenderer: WebGL2InkRenderer | null = null;
let ctx2d: OffscreenCanvasRenderingContext2D | null = null;
let backend: 'webgl2' | '2d' = '2d';

let pageW = 800;
let wetTop = 0;
let wetHeight = 1200;
let dpr = 2;

let activeStroke: Stroke | null = null;
let predictedPoints: StrokePoint[] = [];
let eraserCursor: { x: number; y: number; radius: number } | null = null;
let lassoState: {
  poly: Array<{ x: number; y: number }>;
  closedPoly: Array<{ x: number; y: number }> | null;
} | null = null;
let rafId = 0;

function unpackPoints(buf: Float32Array): StrokePoint[] {
  const count = Math.floor(buf.length / 3);
  const out: StrokePoint[] = [];
  for (let i = 0; i < count; i++) {
    out.push([buf[i * 3], buf[i * 3 + 1], buf[i * 3 + 2]]);
  }
  return out;
}

function applySize(pixelW: number, pixelH: number, pw: number, top: number, wh: number, nextDpr: number) {
  pageW = pw;
  wetTop = top;
  wetHeight = wh;
  dpr = nextDpr;
  if (!offscreen) return;
  const w = Math.max(1, pixelW);
  const h = Math.max(1, pixelH);
  if (offscreen.width !== w || offscreen.height !== h) {
    offscreen.width = w;
    offscreen.height = h;
  }
  if (backend === 'webgl2' && glRenderer) {
    glRenderer.resize(w, h, pageW, wetHeight);
  }
}

function renderFrame() {
  rafId = 0;
  if (!offscreen) return;

  if (backend === 'webgl2' && glRenderer) {
    if (glRenderer.isContextLost()) {
      self.postMessage({ type: 'contextlost' } satisfies InkWorkerOutMessage);
      return;
    }
    glRenderer.clear();
    if (activeStroke) {
      glRenderer.renderStroke(activeStroke, wetTop, predictedPoints);
    } else if (lassoState && lassoState.poly.length > 1) {
      const target = lassoState.closedPoly ?? lassoState.poly;
      glRenderer.renderPolyline(target, wetTop, '#4f46e5', 0.9, Boolean(lassoState.closedPoly));
    } else if (eraserCursor) {
      const segs = 24;
      const ring: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < segs; i++) {
        const ang = (i / segs) * Math.PI * 2;
        ring.push({
          x: eraserCursor.x + Math.cos(ang) * eraserCursor.radius,
          y: eraserCursor.y + Math.sin(ang) * eraserCursor.radius,
        });
      }
      glRenderer.renderPolyline(ring, wetTop, '#64748b', 0.85, true);
    }
    return;
  }

  if (ctx2d) {
    const c = ctx2d as unknown as CanvasRenderingContext2D;
    c.setTransform(dpr, 0, 0, dpr, 0, -wetTop * dpr);
    c.clearRect(0, wetTop, pageW, wetHeight);
    if (activeStroke) {
      drawActiveStrokeWithPrediction(c, activeStroke, predictedPoints);
    } else if (lassoState && lassoState.poly.length > 0) {
      renderLassoFeedback(c, lassoState.poly, lassoState.closedPoly);
    } else if (eraserCursor) {
      c.save();
      c.strokeStyle = 'rgba(100,116,139,0.8)';
      c.beginPath();
      c.arc(eraserCursor.x, eraserCursor.y, eraserCursor.radius, 0, Math.PI * 2);
      c.stroke();
      c.restore();
    }
  }
}

function scheduleRender() {
  if (rafId) return;
  if (typeof requestAnimationFrame === 'function') {
    rafId = requestAnimationFrame(renderFrame);
  } else {
    renderFrame();
  }
}

function cancelScheduledRender() {
  if (rafId && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(rafId);
  }
  rafId = 0;
}

self.onmessage = (ev: MessageEvent<InkWorkerInMessage>) => {
  const msg = ev.data;
  try {
    switch (msg.type) {
      case 'init': {
        offscreen = msg.canvas;
        offscreen.width = Math.max(1, msg.pixelW);
        offscreen.height = Math.max(1, msg.pixelH);
        const gl = offscreen.getContext('webgl2', {
          desynchronized: false,
          alpha: true,
          antialias: true,
          premultipliedAlpha: true,
          preserveDrawingBuffer: true,
        } as WebGLContextAttributes) as WebGL2RenderingContext | null;
        if (gl) {
          glRenderer = WebGL2InkRenderer.create(gl);
        }
        if (glRenderer) {
          backend = 'webgl2';
          offscreen.addEventListener?.('webglcontextlost', (e) => {
            e.preventDefault();
            self.postMessage({ type: 'contextlost' } satisfies InkWorkerOutMessage);
          });
        } else {
          ctx2d = offscreen.getContext('2d', {
            desynchronized: false,
            alpha: true,
          }) as OffscreenCanvasRenderingContext2D | null;
          backend = '2d';
          if (!ctx2d) {
            self.postMessage({ type: 'error', message: 'No OffscreenCanvas context available' } satisfies InkWorkerOutMessage);
            return;
          }
        }
        applySize(msg.pixelW, msg.pixelH, msg.pageW, msg.wetTop, msg.wetHeight, msg.dpr);
        self.postMessage({ type: 'ready', backend } satisfies InkWorkerOutMessage);
        break;
      }
      case 'resize':
        applySize(msg.pixelW, msg.pixelH, msg.pageW, msg.wetTop, msg.wetHeight, msg.dpr);
        if (activeStroke || eraserCursor || lassoState) scheduleRender();
        break;
      case 'begin-stroke':
        eraserCursor = null;
        lassoState = null;
        predictedPoints = [];
        activeStroke = {
          ...msg.stroke,
          points: msg.stroke.points.map((p) => [...p] as StrokePoint),
        };
        scheduleRender();
        break;
      case 'append-points':
        if (!activeStroke) break;
        for (const p of unpackPoints(msg.points)) {
          activeStroke.points.push(p);
        }
        predictedPoints = unpackPoints(msg.predicted);
        scheduleRender();
        break;
      case 'draw-eraser':
        activeStroke = null;
        lassoState = null;
        eraserCursor = { x: msg.x, y: msg.y, radius: msg.radius };
        scheduleRender();
        break;
      case 'draw-lasso':
        activeStroke = null;
        eraserCursor = null;
        lassoState = { poly: msg.poly, closedPoly: msg.closedPoly };
        scheduleRender();
        break;
      case 'clear':
        cancelScheduledRender();
        activeStroke = null;
        predictedPoints = [];
        eraserCursor = null;
        lassoState = null;
        renderFrame();
        break;
      case 'dispose':
        cancelScheduledRender();
        activeStroke = null;
        predictedPoints = [];
        eraserCursor = null;
        lassoState = null;
        glRenderer?.dispose();
        glRenderer = null;
        ctx2d = null;
        offscreen = null;
        break;
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: (err as Error)?.message ?? 'Worker render error',
    } satisfies InkWorkerOutMessage);
  }
};
