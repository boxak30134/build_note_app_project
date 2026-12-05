import { normalizePenPressure } from '../../core/android/androidDeployment';
import type { InkPoint } from './types';

export const ACTIVE_CANVAS_CONTEXT_OPTIONS: CanvasRenderingContext2DSettings = {
  desynchronized: true,
  alpha: true,
  willReadFrequently: false,
};

const desyncCtxCache = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D | null>();

type PointerLikeEvent = PointerEvent & { nativeEvent?: PointerEvent };

export function getDesynchronizedContext(
  canvas: HTMLCanvasElement,
  opts: CanvasRenderingContext2DSettings = ACTIVE_CANVAS_CONTEXT_OPTIONS,
): CanvasRenderingContext2D | null {
  if (desyncCtxCache.has(canvas)) return desyncCtxCache.get(canvas) ?? null;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d', opts);
  } catch {
    ctx = null;
  }
  if (!ctx) {
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
  }
  if (ctx) desyncCtxCache.set(canvas, ctx);
  return ctx;
}

export function extractCoalescedEvents(e: PointerEvent): PointerEvent[] {
  const target = (e as PointerLikeEvent).nativeEvent ?? e;
  if (typeof target.getCoalescedEvents === 'function') {
    try {
      const list = target.getCoalescedEvents();
      if (list && list.length > 0) return list;
    } catch {
      // 일부 WebView 에서 신뢰되지 않은 이벤트 호출 시 예외 방어
    }
  }
  return [target];
}

export function extractPredictedEvents(e: PointerEvent, max = 3): PointerEvent[] {
  const target = (e as PointerLikeEvent).nativeEvent ?? e;
  if (typeof target.getPredictedEvents !== 'function') return [];
  try {
    return target.getPredictedEvents().slice(0, max);
  } catch {
    return [];
  }
}

export function eventToInkPoint(
  e: PointerEvent,
  mapPoint: (ev: PointerEvent) => { x: number; y: number },
): InkPoint {
  const pt = mapPoint(e);
  return {
    x: pt.x,
    y: pt.y,
    pressure: normalizePenPressure(e.pressure, e.pointerType),
    timestamp: e.timeStamp > 0 ? e.timeStamp : Date.now(),
  };
}

export function collectCoalescedInkPoints(
  e: PointerEvent,
  mapPoint: (ev: PointerEvent) => { x: number; y: number },
): InkPoint[] {
  return extractCoalescedEvents(e).map((ce) => eventToInkPoint(ce, mapPoint));
}

export function collectPredictedInkPoints(
  e: PointerEvent,
  mapPoint: (ev: PointerEvent) => { x: number; y: number },
  max = 3,
): InkPoint[] {
  return extractPredictedEvents(e, max).map((pe) => eventToInkPoint(pe, mapPoint));
}
