import {
  buildInkOutlinePoints,
  getCachedPath2D,
  getPerfectFreehandOptions,
  getSvgPathFromStroke,
  tracePolygon,
} from './pathCache';
import type { CommittedStroke, InkPoint, StrokeStyle } from './types';

export { buildInkOutlinePoints, getCachedPath2D, getPerfectFreehandOptions, getSvgPathFromStroke };

export const MAX_INK_DPR = 3;

export function clampInkDpr(
  rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
  zoom = 1,
): number {
  const safeDpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
  const zoomBoost = Math.min(Math.max(Number.isFinite(zoom) ? zoom : 1, 1), 1.5);
  return Math.min(MAX_INK_DPR, Math.max(1, safeDpr * zoomBoost));
}

export function configureCanvasResolution(
  canvas: HTMLCanvasElement,
  logicalWidth: number,
  logicalHeight: number,
  dpr: number,
): void {
  const w = Math.max(1, logicalWidth);
  const h = Math.max(1, logicalHeight);
  const pxW = Math.max(1, Math.round(w * dpr));
  const pxH = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== pxW) canvas.width = pxW;
  if (canvas.height !== pxH) canvas.height = pxH;
  const cssW = `${w}px`;
  const cssH = `${h}px`;
  if (canvas.style.width !== cssW) canvas.style.width = cssW;
  if (canvas.style.height !== cssH) canvas.style.height = cssH;
}

export function buildInkPath2D(
  points: readonly InkPoint[],
  style: StrokeStyle,
  isComplete = true,
): Path2D | null {
  if (typeof Path2D === 'undefined') return null;
  const outline = buildInkOutlinePoints(points, style, isComplete);
  if (outline.length === 0) return null;
  const path = new Path2D();
  tracePolygon(path, outline);
  return path;
}

function fillInkOutline(
  ctx: CanvasRenderingContext2D,
  points: readonly InkPoint[],
  style: StrokeStyle,
  isComplete: boolean,
  cachedPath?: Path2D | null,
): void {
  if (points.length === 0) return;
  ctx.save();
  ctx.fillStyle = style.color;
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';

  if (style.tool === 'highlighter') {
    ctx.globalAlpha = style.opacity ?? 0.35;
    ctx.globalCompositeOperation = 'multiply';
  } else if (typeof style.opacity === 'number' && style.opacity < 1) {
    ctx.globalAlpha = style.opacity;
  }

  if (cachedPath && typeof ctx.fill === 'function') {
    ctx.fill(cachedPath);
    ctx.restore();
    return;
  }

  const outline = buildInkOutlinePoints(points, style, isComplete);
  if (outline.length > 0) {
    ctx.beginPath();
    tracePolygon(ctx, outline);
    ctx.fill();
  }
  ctx.restore();
}

interface CachedCommittedBitmap {
  dpr: number;
  canvas: HTMLCanvasElement;
  ox: number;
  oy: number;
  logicalW: number;
  logicalH: number;
}

const committedBitmapCache = new WeakMap<CommittedStroke, CachedCommittedBitmap>();

export function renderCommittedStroke(
  ctx: CanvasRenderingContext2D,
  stroke: CommittedStroke,
  dpr = 1,
): void {
  const path = getCachedPath2D(stroke);
  if (stroke.style.tool !== 'highlighter' && stroke.points.length > 0 && typeof document !== 'undefined') {
    const safeDpr = Math.max(1, Number.isFinite(dpr) ? dpr : 1);
    let cached = committedBitmapCache.get(stroke);
    if (!cached || cached.dpr !== safeDpr) {
      let minX = stroke.points[0].x;
      let maxX = minX;
      let minY = stroke.points[0].y;
      let maxY = minY;
      for (let i = 1; i < stroke.points.length; i++) {
        const p = stroke.points[i];
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const pad = Math.max(12, Math.ceil((stroke.style.size || 4) * 2.5));
      const ox = Math.floor(minX - pad);
      const oy = Math.floor(minY - pad);
      const logicalW = Math.max(1, Math.ceil(maxX - ox + pad));
      const logicalH = Math.max(1, Math.ceil(maxY - oy + pad));
      const pxW = Math.ceil(logicalW * safeDpr);
      const pxH = Math.ceil(logicalH * safeDpr);
      if (pxW > 0 && pxH > 0 && pxW <= 2048 && pxH <= 2048) {
        const offscreen = document.createElement('canvas');
        offscreen.width = pxW;
        offscreen.height = pxH;
        const offCtx = offscreen.getContext('2d');
        if (offCtx) {
          offCtx.save();
          offCtx.setTransform(safeDpr, 0, 0, safeDpr, -ox * safeDpr, -oy * safeDpr);
          fillInkOutline(offCtx, stroke.points, stroke.style, true, path);
          offCtx.restore();
          cached = { dpr: safeDpr, canvas: offscreen, ox, oy, logicalW, logicalH };
          committedBitmapCache.set(stroke, cached);
        }
      }
    }
    if (cached && typeof ctx.drawImage === 'function') {
      ctx.drawImage(cached.canvas, cached.ox, cached.oy, cached.logicalW, cached.logicalH);
      return;
    }
  }
  fillInkOutline(ctx, stroke.points, stroke.style, true, path);
}

/**
 * ActiveCanvas 전용: 확정 좌표(confirmed) + 임시 예측 좌표(predicted)를 합쳐 1프레임 렌더링.
 * predicted 배열은 시각적 꼬리로만 사용되며 confirmed 배열에 저장하지 않는다.
 */
export function renderActiveStrokeWithPrediction(
  ctx: CanvasRenderingContext2D,
  confirmed: readonly InkPoint[],
  predicted: readonly InkPoint[],
  style: StrokeStyle,
): void {
  if (confirmed.length === 0) return;
  const combined = predicted.length > 0 ? [...confirmed, ...predicted] : confirmed;
  const path = buildInkPath2D(combined, style, false);
  fillInkOutline(ctx, combined, style, false, path);
}
