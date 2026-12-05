import { getStroke, type StrokeOptions } from 'perfect-freehand';
import { naturalPenEasing } from '../../canvas/render';
import type { CommittedStroke, InkPoint, StrokeStyle } from './types';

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

export function getPerfectFreehandOptions(
  style: StrokeStyle,
  points: readonly InkPoint[],
  isComplete: boolean,
): StrokeOptions {
  if (style.tool === 'highlighter') {
    return {
      size: Math.max(1, style.size),
      thinning: 0,
      smoothing: 0.5,
      streamline: 0.5,
      simulatePressure: false,
      start: { taper: 0, cap: true },
      end: { taper: 0, cap: true },
      last: isComplete,
    };
  }

  const hasPressure = points.some((p) => p.pressure !== 0.5);
  const sim = !hasPressure;

  switch (style.tool) {
    case 'fountain-sharp':
      return {
        size: style.size,
        thinning: 0.72,
        smoothing: 0.58,
        streamline: 0.5,
        easing: naturalPenEasing,
        start: { taper: 4, cap: true },
        end: { taper: isComplete ? 8 : 0, cap: true },
        simulatePressure: sim,
        last: isComplete,
      };
    case 'fountain-flat':
      return {
        size: style.size,
        thinning: 0.25,
        smoothing: 0.45,
        streamline: 0.42,
        start: { taper: 0, cap: false },
        end: { taper: 0, cap: false },
        simulatePressure: sim,
        last: isComplete,
      };
    case 'ballpoint':
      return {
        size: style.size,
        thinning: 0.05,
        smoothing: 0.6,
        streamline: 0.5,
        start: { taper: 0, cap: true },
        end: { taper: 0, cap: true },
        simulatePressure: false,
        last: isComplete,
      };
    case 'brush':
      return {
        size: style.size * 1.25,
        thinning: 0.88,
        smoothing: 0.75,
        streamline: 0.65,
        easing: naturalPenEasing,
        start: { taper: 10, cap: true },
        end: { taper: isComplete ? 14 : 0, cap: true },
        simulatePressure: sim,
        last: isComplete,
      };
    case 'pencil':
    case 'pen':
    default:
      return {
        size: style.size,
        thinning: 0.55,
        smoothing: 0.52,
        streamline: 0.48,
        easing: naturalPenEasing,
        start: { taper: 2, cap: true },
        end: { taper: isComplete ? 3 : 0, cap: true },
        simulatePressure: sim,
        last: isComplete,
      };
  }
}

function tracePolygon(ctx: CanvasPath, points: number[][]): void {
  const n = points.length;
  if (n === 0) return;
  if (n < 3) {
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < n; i++) ctx.lineTo(points[i][0], points[i][1]);
    ctx.closePath();
    return;
  }
  const startX = (points[0][0] + points[n - 1][0]) * 0.5;
  const startY = (points[0][1] + points[n - 1][1]) * 0.5;
  ctx.moveTo(startX, startY);
  for (let i = 0; i < n; i++) {
    const [cx, cy] = points[i];
    const [nx, ny] = points[(i + 1) % n];
    ctx.quadraticCurveTo(cx, cy, (cx + nx) * 0.5, (cy + ny) * 0.5);
  }
  ctx.closePath();
}

const committedPathCache = new WeakMap<CommittedStroke, Path2D>();

export function buildInkOutlinePoints(
  points: readonly InkPoint[],
  style: StrokeStyle,
  isComplete = true,
): number[][] {
  if (points.length === 0) return [];
  const tuples = points.map((p) => [p.x, p.y, p.pressure] as [number, number, number]);
  return getStroke(tuples, getPerfectFreehandOptions(style, points, isComplete));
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

export function renderCommittedStroke(ctx: CanvasRenderingContext2D, stroke: CommittedStroke): void {
  let path = committedPathCache.get(stroke) ?? null;
  if (!path) {
    path = buildInkPath2D(stroke.points, stroke.style, true);
    if (path) committedPathCache.set(stroke, path);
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
