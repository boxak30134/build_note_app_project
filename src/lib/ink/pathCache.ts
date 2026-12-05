import { getStroke, type StrokeOptions } from 'perfect-freehand';
import { EXCALIDRAW_STREAMLINE_PRECISE, excalidrawEaseOutSine } from '../../canvas/render';
import type { CommittedStroke, InkPoint, StrokeStyle } from './types';

// Stroke 객체가 GC될 때 Path2D 인스턴스도 자동 해제되도록 WeakMap 사용
const strokePathCache = new WeakMap<CommittedStroke, Path2D>();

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
      streamline: 0.45,
      simulatePressure: false,
      start: { taper: 0, cap: true },
      end: { taper: 0, cap: true },
      last: isComplete,
    };
  }

  const hasPressure = points.some((p) => p.pressure !== 0.5);
  const sim = !hasPressure;
  const stylusStreamline = hasPressure ? EXCALIDRAW_STREAMLINE_PRECISE : undefined;

  switch (style.tool) {
    case 'fountain-sharp':
      return {
        size: style.size,
        thinning: 0.72,
        smoothing: 0.58,
        streamline: stylusStreamline ?? 0.45,
        easing: excalidrawEaseOutSine,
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
        streamline: stylusStreamline ?? 0.4,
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
        streamline: stylusStreamline ?? 0.45,
        start: { taper: 0, cap: true },
        end: { taper: 0, cap: true },
        simulatePressure: false,
        last: isComplete,
      };
    case 'brush':
      return {
        size: style.size * 1.25,
        thinning: 0.88,
        smoothing: 0.72,
        streamline: hasPressure ? 0.28 : 0.58,
        easing: excalidrawEaseOutSine,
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
        thinning: 0.6,
        smoothing: 0.5,
        streamline: stylusStreamline ?? 0.48,
        easing: excalidrawEaseOutSine,
        start: { taper: 2, cap: true },
        end: { taper: isComplete ? 3 : 0, cap: true },
        simulatePressure: sim,
        last: isComplete,
      };
  }
}

export function tracePolygon(ctx: CanvasPath, points: number[][]): void {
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

export function getSvgPathFromStroke(stroke: number[][]): string {
  const n = stroke.length;
  if (n === 0) return '';
  if (n < 3) {
    return `M ${stroke.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`;
  }
  const startX = (stroke[0][0] + stroke[n - 1][0]) * 0.5;
  const startY = (stroke[0][1] + stroke[n - 1][1]) * 0.5;
  const d: (string | number)[] = ['M', startX, startY, 'Q'];
  for (let i = 0; i < n; i++) {
    const [x0, y0] = stroke[i];
    const [x1, y1] = stroke[(i + 1) % n];
    d.push(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
  }
  d.push('Z');
  return d.join(' ');
}

export function buildInkOutlinePoints(
  points: readonly InkPoint[],
  style: StrokeStyle,
  isComplete = true,
): number[][] {
  if (points.length === 0) return [];
  const tuples = points.map((p) => [p.x, p.y, p.pressure] as [number, number, number]);
  return getStroke(tuples, getPerfectFreehandOptions(style, points, isComplete));
}

export function hasCachedPath2D(stroke: CommittedStroke): boolean {
  return strokePathCache.has(stroke);
}

/**
 * 확정된 CommittedStroke 객체를 WeakMap 키로 삼아 Path2D 벡터 윤곽선을 캐싱·반환한다.
 * 줌 변경이나 재렌더링 시 perfect-freehand 연산을 반복하지 않으며,
 * Path2D 미지원 테스트 환경(jsdom)에서는 null을 안전하게 반환한다.
 */
export function getCachedPath2D(stroke: CommittedStroke): Path2D | null {
  if (typeof Path2D === 'undefined') return null;
  const cached = strokePathCache.get(stroke);
  if (cached) return cached;

  const outlinePoints = buildInkOutlinePoints(stroke.points, stroke.style, true);
  if (outlinePoints.length === 0) return null;

  const svgPath = getSvgPathFromStroke(outlinePoints);
  if (!svgPath) return null;

  const path2d = new Path2D(svgPath);
  strokePathCache.set(stroke, path2d);
  return path2d;
}
