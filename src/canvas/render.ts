import { getStroke } from 'perfect-freehand';
import type { Stroke } from '../core/strokes/StrokeStore';
import { strokeBounds } from '../core/strokes/StrokeStore';
import type { AABB, Point } from '../core/geometry/geometry';
import { unionBounds } from '../core/geometry/geometry';
import { traceMidpointQuadratic } from './lowLatency';

const pathCache = new WeakMap<Stroke, Path2D>();

function traceOutline(target: CanvasPath, points: number[][]): void {
  const n = points.length;
  if (n === 0) return;
  if (n < 3) {
    target.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < n; i++) target.lineTo(points[i][0], points[i][1]);
    target.closePath();
    return;
  }
  // 첫 점과 마지막 점 사이의 중점에서 시작하여 닫힌 윤곽선 전체를 2차 베지어로 완전 순환
  const startX = (points[0][0] + points[n - 1][0]) / 2;
  const startY = (points[0][1] + points[n - 1][1]) / 2;
  target.moveTo(startX, startY);
  for (let i = 0; i < n; i++) {
    const [cx, cy] = points[i];
    const [nx, ny] = points[(i + 1) % n];
    target.quadraticCurveTo(cx, cy, (cx + nx) / 2, (cy + ny) / 2);
  }
  target.closePath();
}

function outlineToPath(points: number[][]): Path2D {
  const path = new Path2D();
  traceOutline(path, points);
  return path;
}

/**
 * 자연스러운 필압 S-커브 (Hermite smoothstep):
 * 미세한 손떨림으로 인한 급격한 굵기 튐을 방지하고 유려한 붓/만년필 필기감 제공
 */
export const naturalPenEasing = (t: number): number => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};

/** Excalidraw 스타일러스 전용 초저지연 streamline (DEFAULT_STROKE_STREAMLINE_PRECISE) */
export const EXCALIDRAW_STREAMLINE_PRECISE = 0.2;

/** Excalidraw freehand easing (easeOutSine) */
export const excalidrawEaseOutSine = (t: number): number => {
  const c = Math.max(0, Math.min(1, t));
  return Math.sin((c * Math.PI) / 2);
};

export function getPenStrokeOptions(stroke: Stroke, simulatePressure = false, isComplete = true) {
  const penType = stroke.penType || 'pencil';
  const hasPressure = stroke.points.some((p) => p[2] !== 0.5);
  const sim = simulatePressure || !hasPressure;
  const penStreamline = hasPressure && !simulatePressure ? EXCALIDRAW_STREAMLINE_PRECISE : undefined;

  switch (penType) {
    case 'fountain-sharp':
      // 1. 끝이 뾰족한 만년필: 필압에 민감하게 반응하고 끝이 날카롭게 테이퍼링됨
      return {
        size: stroke.size,
        thinning: 0.72,
        smoothing: 0.58,
        streamline: penStreamline ?? 0.45,
        easing: excalidrawEaseOutSine,
        start: { taper: 4, cap: true },
        end: { taper: isComplete ? 8 : 0, cap: true },
        simulatePressure: sim,
        last: isComplete,
      };
    case 'fountain-flat':
      // 2. 끝이 뭉툭한 만년필: 납작한 닙 형태의 캘리그래피 질감
      return {
        size: stroke.size,
        thinning: 0.25,
        smoothing: 0.45,
        streamline: penStreamline ?? 0.4,
        start: { taper: 0, cap: false },
        end: { taper: 0, cap: false },
        simulatePressure: sim,
        last: isComplete,
      };
    case 'ballpoint':
      // 3. 볼펜: 일정한 굵기, 둥근 캡, 압력 변화 최소화
      return {
        size: stroke.size,
        thinning: 0.05,
        smoothing: 0.6,
        streamline: penStreamline ?? 0.45,
        start: { taper: 0, cap: true },
        end: { taper: 0, cap: true },
        simulatePressure: false,
        last: isComplete,
      };
    case 'brush':
      // 5. 붓: 극적인 굵기 변화와 부드러운 유선형 끝단
      return {
        size: stroke.size * 1.25,
        thinning: 0.88,
        smoothing: 0.72,
        streamline: hasPressure && !simulatePressure ? 0.28 : 0.58,
        easing: excalidrawEaseOutSine,
        start: { taper: 10, cap: true },
        end: { taper: isComplete ? 14 : 0, cap: true },
        simulatePressure: sim,
        last: isComplete,
      };
    case 'pencil':
    default:
      // 4. 연필: Excalidraw 튜닝 밸런스 (스타일러스 0.2 streamline)
      return {
        size: stroke.size,
        thinning: 0.6,
        smoothing: 0.5,
        streamline: penStreamline ?? 0.48,
        easing: excalidrawEaseOutSine,
        start: { taper: 2, cap: true },
        end: { taper: isComplete ? 3 : 0, cap: true },
        simulatePressure: sim,
        last: isComplete,
      };
  }
}

export function pencilPath(stroke: Stroke, simulatePressure = false, isComplete = true): Path2D {
  if (isComplete) {
    const cached = pathCache.get(stroke);
    if (cached) return cached;
  }
  const outline = getStroke(stroke.points, getPenStrokeOptions(stroke, simulatePressure, isComplete));
  const path = outlineToPath(outline);
  if (isComplete) {
    pathCache.set(stroke, path);
  }
  return path;
}

/**
 * 스트로크 하나 그리기:
 * - 실시간 증분 드로잉(`drawIncrementalStrokeSegment`) 및 `drawImage` 베이킹 결과와 100% 동일한
 *   Midpoint Quadratic Bezier 세그먼트 렌더러를 사용하여, 지우개 접촉·스크롤·줌 재렌더링 시에도
 *   글씨 모양이나 굵기가 1픽셀도 변하지 않도록 보장한다.
 */
export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  opts: { faded?: boolean; isComplete?: boolean } = {},
) {
  ctx.save();
  if (stroke.tool === 'highlighter') {
    ctx.globalAlpha = opts.faded ? 0.12 : 0.35;
    ctx.globalCompositeOperation = 'multiply';
    drawIncrementalStrokeSegment(ctx, stroke, 0, { isComplete: opts.isComplete });
  } else {
    if (opts.faded) ctx.globalAlpha = 0.2;
    drawIncrementalStrokeSegment(ctx, stroke, 0, { isComplete: opts.isComplete });
  }
  ctx.restore();
}

type RenderPoint = [number, number, number];

function getStreamlineAlpha(penType: Stroke['penType']): number {
  switch (penType) {
    case 'brush':
      return 0.72;
    case 'fountain-sharp':
    case 'fountain-flat':
      return 0.76;
    case 'ballpoint':
      return 0.86;
    case 'pencil':
    default:
      return 0.8;
  }
}

function appendSmoothedStep(
  rawPts: ReadonlyArray<readonly number[]>,
  smoothed: RenderPoint[],
  baseAlpha: number,
  i: number,
): void {
  if (i === 0) {
    smoothed.push([rawPts[0][0], rawPts[0][1], rawPts[0][2] ?? 0.5]);
    return;
  }
  const prev = smoothed[i - 1];
  const rx = rawPts[i][0];
  const ry = rawPts[i][1];
  const rp = rawPts[i][2] ?? 0.5;
  const dx = rx - prev[0];
  const dy = ry - prev[1];
  const dist = Math.hypot(dx, dy);

  let alpha = Math.min(0.95, baseAlpha + Math.min(0.18, dist / 35));
  if (i >= 2 && dist > 0.4) {
    const prev2 = smoothed[i - 2];
    const ax = prev[0] - prev2[0];
    const ay = prev[1] - prev2[1];
    const aLen = Math.hypot(ax, ay);
    const anchor = smoothed[Math.max(0, i - 3)];
    const vx = prev[0] - anchor[0];
    const vy = prev[1] - anchor[1];
    const vLen = Math.hypot(vx, vy);

    // 인접 구간 대비 방향이 반대로 교번하는 미세 진동(대각선 계단 지터)만 선별 완화
    let isOscillatingJitter = false;
    if (i >= 3 && aLen > 0.4 && dist < 10) {
      const prev3 = smoothed[i - 3];
      const px0 = prev2[0] - prev3[0];
      const py0 = prev2[1] - prev3[1];
      const crossPrev = px0 * ay - py0 * ax;
      const crossCurr = ax * dy - ay * dx;
      if (crossPrev * crossCurr < -0.5) {
        isOscillatingJitter = true;
      }
    }

    if (isOscillatingJitter) {
      alpha = Math.min(alpha, 0.36);
    } else if (vLen > 1.2) {
      const cosTheta = (vx * dx + vy * dy) / (vLen * dist);
      if (cosTheta < 0.35) {
        // 의도적인 직각/예각 모서리(ㄱ, ㄴ, 4, 7 등)는 즉시 추종
        alpha = Math.max(alpha, 0.9);
      } else if (cosTheta > 0.85 && dist < 3.5) {
        // 초미세 떨림(<3.5px)만 가볍게 정제
        alpha = Math.max(0.68, baseAlpha * 0.9);
      }
    }
  }

  smoothed.push([
    prev[0] + dx * alpha,
    prev[1] + dy * alpha,
    prev[2] + (rp - prev[2]) * 0.72,
  ]);
}

function computeInitialWidth(stroke: Pick<Stroke, 'size' | 'penType'>, firstPt: RenderPoint): number {
  const penType = stroke.penType || 'pencil';
  const baseSize = Math.max(0.8, stroke.size);
  const p0 = naturalPenEasing(firstPt[2]);
  let startScale = 0.4 + 0.6 * p0;
  if (penType === 'fountain-sharp') startScale = 0.32 + 0.55 * p0;
  else if (penType === 'brush') startScale = 0.28 + 0.68 * p0;
  else if (penType === 'ballpoint') startScale = 0.8 + 0.16 * p0;
  return Math.max(0.7, baseSize * startScale);
}

function computeWidthAtStep(
  stroke: Pick<Stroke, 'size' | 'penType'>,
  a: RenderPoint,
  b: RenderPoint,
  i: number,
  prevW: number,
): number {
  const penType = stroke.penType || 'pencil';
  const baseSize = Math.max(0.8, stroke.size);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dist = Math.hypot(dx, dy);
  const speedNorm = Math.min(1, dist / 24);
  const avgP = naturalPenEasing((a[2] + b[2]) * 0.5);
  const entryTaper = i <= 2 ? 0.68 + 0.16 * i : 1;

  let rawScale: number;
  switch (penType) {
    case 'fountain-sharp': {
      const velScale = 1 - 0.36 * speedNorm;
      rawScale = (0.26 + 0.88 * avgP) * velScale * entryTaper;
      break;
    }
    case 'fountain-flat': {
      const strokeAngle = Math.atan2(dy, dx);
      const nibFactor = dist > 0.2 ? 0.44 + 0.56 * Math.abs(Math.sin(strokeAngle + Math.PI / 4)) : 0.72;
      rawScale = (0.72 + 0.34 * avgP) * nibFactor;
      break;
    }
    case 'brush': {
      const velScale = 1 - 0.42 * speedNorm;
      rawScale = (0.2 + 1.18 * Math.pow(avgP, 1.15)) * velScale * entryTaper;
      break;
    }
    case 'ballpoint': {
      rawScale = 0.8 + 0.18 * avgP;
      break;
    }
    case 'pencil':
    default: {
      const velScale = 1 - 0.16 * speedNorm;
      const pencilEntry = i === 1 ? 0.85 : 1;
      rawScale = (0.32 + 0.72 * avgP) * velScale * pencilEntry;
      break;
    }
  }

  const targetW = Math.max(0.7, baseSize * rawScale);
  const damp = penType === 'fountain-sharp' || penType === 'brush' ? 0.66 : 0.58;
  return prevW + (targetW - prevW) * damp;
}

/**
 * 인과적(Causal) 렌더 스무딩 필터:
 * 원시 좌표(stroke.points)는 변조하지 않고 렌더링 시점에만 [0..i] 과거 샘플을 이용해
 * 대각선 디지타이저 양자화 노이즈·계단 지터를 완화한다. (거리가 큰 빠른 획은 자동으로 반응성 유지)
 */
export function computeCausalSmoothedPoints(
  pts: ReadonlyArray<readonly number[]>,
  penType: Stroke['penType'],
): RenderPoint[] {
  const n = pts.length;
  if (n === 0) return [];
  const baseAlpha = getStreamlineAlpha(penType);
  const out: RenderPoint[] = [];
  for (let i = 0; i < n; i++) {
    appendSmoothedStep(pts, out, baseAlpha, i);
  }
  return out;
}

/**
 * 5종 펜(뾰족 만년필·뭉툭 만년필·볼펜·연필·붓)의 필압·속도·닙 각도 특성을 인과적으로 계산한다.
 */
export function computeCausalStrokeWidths(
  stroke: Pick<Stroke, 'size' | 'penType'>,
  smoothed: ReadonlyArray<RenderPoint>,
): number[] {
  const n = smoothed.length;
  if (n === 0) return [];
  const widths: number[] = [computeInitialWidth(stroke, smoothed[0])];
  for (let i = 1; i < n; i++) {
    widths.push(computeWidthAtStep(stroke, smoothed[i - 1], smoothed[i], i, widths[i - 1]));
  }
  return widths;
}

interface CachedStrokeGeometry {
  smoothed: RenderPoint[];
  widths: number[];
  firstPointRef: readonly number[] | undefined;
  lastPointPressure: number;
}

const geometryCache = new WeakMap<Stroke, CachedStrokeGeometry>();

/**
 * 스트로크 객체 단위 인과적 스무딩·필압 굵기 증분 캐시:
 * - 점 추가 시 신규 구간만 O(Δn) 계산하고, 정지 상태 필압(last[2]) 갱신 시에도 마지막 점 기하를 정확히 재계산한다.
 */
export function getIncrementalStrokeGeometry(stroke: Stroke): { smoothed: RenderPoint[]; widths: number[] } {
  const rawPts = stroke.points;
  const n = rawPts.length;
  if (n === 0) return { smoothed: [], widths: [] };

  const curLastPressure = rawPts[n - 1][2] ?? 0.5;
  let entry = geometryCache.get(stroke);
  if (!entry || entry.smoothed.length > n || entry.firstPointRef !== rawPts[0]) {
    entry = {
      smoothed: [],
      widths: [],
      firstPointRef: rawPts[0],
      lastPointPressure: curLastPressure,
    };
    geometryCache.set(stroke, entry);
  } else if (entry.smoothed.length === n && entry.lastPointPressure !== curLastPressure) {
    entry.smoothed.pop();
    if (entry.widths.length === n) entry.widths.pop();
  }

  const baseAlpha = getStreamlineAlpha(stroke.penType);
  for (let i = entry.smoothed.length; i < n; i++) {
    appendSmoothedStep(rawPts, entry.smoothed, baseAlpha, i);
  }

  if (stroke.tool !== 'highlighter') {
    if (entry.widths.length === 0 && entry.smoothed.length > 0) {
      entry.widths.push(computeInitialWidth(stroke, entry.smoothed[0]));
    }
    for (let i = entry.widths.length; i < entry.smoothed.length; i++) {
      entry.widths.push(
        computeWidthAtStep(stroke, entry.smoothed[i - 1], entry.smoothed[i], i, entry.widths[i - 1]),
      );
    }
  }
  entry.lastPointPressure = curLastPressure;

  return { smoothed: entry.smoothed, widths: entry.widths };
}

function evalQuadraticAt(
  ax: number,
  ay: number,
  cx: number,
  cy: number,
  bx: number,
  by: number,
  t: number,
): [number, number] {
  const mt = 1 - t;
  return [
    mt * mt * ax + 2 * mt * t * cx + t * t * bx,
    mt * mt * ay + 2 * mt * t * cy + t * t * by,
  ];
}

/**
 * 실시간 활성 획(Active Canvas) 전용 증분(Incremental) 세그먼트 드로잉:
 * - pointermove 도중 clearRect()를 호출하지 않고 새로 유입된 샘플 구간(fromIndex ~ n-1)만
 *   인과적 스무딩 + Midpoint Quadratic Bezier + 5종 펜 필압·속도·닙 각도 보간으로 그려
 *   대각선 계단 현상과 깜빡임을 동시에 차단한다.
 * @returns 렌더링 완료된 최신 점 개수 (다음 호출의 fromIndex)
 */
function getTailEndScale(penType: Stroke['penType']): number {
  switch (penType) {
    case 'brush':
      return 0.2;
    case 'fountain-sharp':
      return 0.28;
    case 'pencil':
      return 0.62;
    case 'fountain-flat':
      return 0.78;
    case 'ballpoint':
    default:
      return 0.9;
  }
}

export function drawIncrementalStrokeSegment(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  fromIndex: number,
  opts: { isComplete?: boolean } = {},
): number {
  const rawPts = stroke.points;
  const n = rawPts.length;
  const isComplete = Boolean(opts.isComplete);
  if (n === 0 || (fromIndex >= n && !isComplete)) return n;

  const { smoothed: pts, widths } = getIncrementalStrokeGeometry(stroke);

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) {
    ctx.imageSmoothingQuality = 'high';
  }

  if (stroke.tool === 'highlighter') {
    // Active Canvas 자체가 opacity: 0.35 + multiply 블렌딩으로 표시되므로 내부 세그먼트는 불투명하게 이어 그린다
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.size;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    if (n === 1 && fromIndex === 0) {
      ctx.moveTo(pts[0][0], pts[0][1]);
      ctx.lineTo(pts[0][0] + 0.01, pts[0][1]);
    } else if (n >= 2) {
      const startIdx = Math.max(1, fromIndex);
      for (let i = startIdx; i < n; i++) {
        const p0 = pts[Math.max(0, i - 2)];
        const p1 = pts[i - 1];
        const p2 = pts[i];
        const m1x = (p0[0] + p1[0]) * 0.5;
        const m1y = (p0[1] + p1[1]) * 0.5;
        const m2x = (p1[0] + p2[0]) * 0.5;
        const m2y = (p1[1] + p2[1]) * 0.5;
        if (i === 1) {
          ctx.moveTo(p1[0], p1[1]);
          ctx.lineTo(m2x, m2y);
        } else {
          ctx.moveTo(m1x, m1y);
          ctx.quadraticCurveTo(p1[0], p1[1], m2x, m2y);
        }
      }
      if (isComplete) {
        const lastPrev = pts[n - 2];
        const lastEnd = pts[n - 1];
        const tailStartX = (lastPrev[0] + lastEnd[0]) * 0.5;
        const tailStartY = (lastPrev[1] + lastEnd[1]) * 0.5;
        ctx.moveTo(tailStartX, tailStartY);
        ctx.lineTo(lastEnd[0], lastEnd[1]);
      }
    }
    ctx.stroke();
  } else {
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (fromIndex === 0 && n >= 1) {
      const p0 = pts[0];
      const r = Math.max(0.5, widths[0] * 0.5);
      ctx.beginPath();
      ctx.arc(p0[0], p0[1], r, 0, Math.PI * 2);
      ctx.fill();
    }

    const startIdx = Math.max(1, fromIndex);
    for (let i = startIdx; i < n; i++) {
      const p0 = pts[Math.max(0, i - 2)];
      const p1 = pts[i - 1];
      const p2 = pts[i];
      const m1x = (p0[0] + p1[0]) * 0.5;
      const m1y = (p0[1] + p1[1]) * 0.5;
      const m2x = (p1[0] + p2[0]) * 0.5;
      const m2y = (p1[1] + p2[1]) * 0.5;
      const w0 = widths[i - 1];
      const w1 = widths[i];
      const wDelta = Math.abs(w1 - w0);

      if (i === 1) {
        const steps = wDelta > 0.14 ? Math.min(4, Math.max(2, Math.ceil(wDelta / 0.12))) : 1;
        for (let s = 0; s < steps; s++) {
          const t0 = s / steps;
          const t1 = (s + 1) / steps;
          const tm = (t0 + t1) * 0.5;
          const eased = tm * tm * (3 - 2 * tm);
          ctx.lineWidth = w0 + (w1 - w0) * eased;
          ctx.beginPath();
          ctx.moveTo(p1[0] + (m2x - p1[0]) * t0, p1[1] + (m2y - p1[1]) * t0);
          ctx.lineTo(p1[0] + (m2x - p1[0]) * t1, p1[1] + (m2y - p1[1]) * t1);
          ctx.stroke();
        }
      } else {
        const steps = wDelta > 0.14 ? Math.min(5, Math.max(2, Math.ceil(wDelta / 0.12))) : 1;
        if (steps === 1) {
          ctx.lineWidth = (w0 + w1) * 0.5;
          ctx.beginPath();
          ctx.moveTo(m1x, m1y);
          ctx.quadraticCurveTo(p1[0], p1[1], m2x, m2y);
          ctx.stroke();
        } else {
          for (let s = 0; s < steps; s++) {
            const t0 = s / steps;
            const t1 = (s + 1) / steps;
            const tm = (t0 + t1) * 0.5;
            const eased = tm * tm * (3 - 2 * tm);
            const [sx, sy] = evalQuadraticAt(m1x, m1y, p1[0], p1[1], m2x, m2y, t0);
            const [ex, ey] = evalQuadraticAt(m1x, m1y, p1[0], p1[1], m2x, m2y, t1);
            // 서브구간 중점(tm)을 통과하도록 2차 베지어 제어점 역산: ctrl = 2*B(tm) - 0.5*(B(t0)+B(t1))
            const [mx, my] = evalQuadraticAt(m1x, m1y, p1[0], p1[1], m2x, m2y, tm);
            const cx = 2 * mx - 0.5 * (sx + ex);
            const cy = 2 * my - 0.5 * (sy + ey);
            ctx.lineWidth = w0 + (w1 - w0) * eased;
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.quadraticCurveTo(cx, cy, ex, ey);
            ctx.stroke();
          }
        }
      }
    }

    // 필기 확정(isComplete) 시 누락되었던 마지막 중점(m_{n-1}) -> 실제 끝점(pts[n-1]) 구간을 펜별 자연 테이퍼로 마무리
    if (isComplete && n >= 2) {
      const lastPrev = pts[n - 2];
      const lastEnd = pts[n - 1];
      const tailStartX = (lastPrev[0] + lastEnd[0]) * 0.5;
      const tailStartY = (lastPrev[1] + lastEnd[1]) * 0.5;
      const tailLen = Math.hypot(lastEnd[0] - tailStartX, lastEnd[1] - tailStartY);
      if (tailLen > 0.15) {
        const wStart = widths[n - 1];
        const wEnd = Math.max(0.5, wStart * getTailEndScale(stroke.penType));
        const tailSteps = tailLen > 4 ? 3 : 2;
        for (let s = 0; s < tailSteps; s++) {
          const t0 = s / tailSteps;
          const t1 = (s + 1) / tailSteps;
          const tm = (t0 + t1) * 0.5;
          const eased = tm * tm * (3 - 2 * tm);
          ctx.lineWidth = wStart + (wEnd - wStart) * eased;
          ctx.beginPath();
          ctx.moveTo(tailStartX + (lastEnd[0] - tailStartX) * t0, tailStartY + (lastEnd[1] - tailStartY) * t0);
          ctx.lineTo(tailStartX + (lastEnd[0] - tailStartX) * t1, tailStartY + (lastEnd[1] - tailStartY) * t1);
          ctx.stroke();
        }
      }
    }
  }
  ctx.restore();
  return n;
}

const boundsCache = new WeakMap<Stroke, AABB>();

/** 스트로크 객체 단위 캐시된 바운딩 박스 (스트로크는 불변 객체로 교체되므로 안전) */
export function cachedBounds(s: Stroke): AABB {
  let b = boundsCache.get(s);
  if (!b) {
    b = strokeBounds(s);
    boundsCache.set(s, b);
  }
  return b;
}

export function intersects(a: AABB, b: AABB): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

interface CachedStrokeBitmap {
  dpr: number;
  canvas: HTMLCanvasElement;
  ox: number;
  oy: number;
  logicalW: number;
  logicalH: number;
}

const MAX_STROKE_BITMAP_PX = 2048;
const strokeBitmapCache = new WeakMap<Stroke, CachedStrokeBitmap>();

export function hasCachedStrokeBitmap(stroke: Stroke): boolean {
  return strokeBitmapCache.has(stroke);
}

/**
 * Excalidraw elementWithCanvasCache 원리:
 * 완성된 스트로크를 바운딩 박스 기준 소형 오프스크린 캔버스에 1회 래스터화해 WeakMap으로 캐싱하고,
 * 청크 재렌더·줌 종료·스크롤 시 drawImage 1회 호출로 고속 복원한다.
 */
export function drawStrokeCached(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  dpr = 1,
  opts: { faded?: boolean; isComplete?: boolean } = {},
): void {
  if (
    opts.faded ||
    opts.isComplete === false ||
    stroke.tool === 'highlighter' ||
    typeof document === 'undefined'
  ) {
    drawStroke(ctx, stroke, opts);
    return;
  }

  const safeDpr = Math.max(1, Number.isFinite(dpr) ? dpr : 1);
  let cached = strokeBitmapCache.get(stroke);
  if (!cached || !(cached.dpr === safeDpr || (cached.dpr >= 2 && safeDpr >= 1 && safeDpr <= 3))) {
    const b = cachedBounds(stroke);
    const pad = Math.max(12, Math.ceil((stroke.size || 4) * 2.5));
    const ox = Math.floor(b.minX - pad);
    const oy = Math.floor(b.minY - pad);
    const logicalW = Math.max(1, Math.ceil(b.maxX - ox + pad));
    const logicalH = Math.max(1, Math.ceil(b.maxY - oy + pad));
    const pxW = Math.ceil(logicalW * safeDpr);
    const pxH = Math.ceil(logicalH * safeDpr);

    if (pxW <= 0 || pxH <= 0 || pxW > MAX_STROKE_BITMAP_PX || pxH > MAX_STROKE_BITMAP_PX) {
      drawStroke(ctx, stroke, opts);
      return;
    }

    const offscreen = document.createElement('canvas');
    offscreen.width = pxW;
    offscreen.height = pxH;
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) {
      // jsdom 등 오프스크린 2D 컨텍스트 미지원 테스트 환경에서는 벡터 경로로 폴백
      drawStroke(ctx, stroke, opts);
      return;
    }

    offCtx.save();
    offCtx.setTransform(safeDpr, 0, 0, safeDpr, -ox * safeDpr, -oy * safeDpr);
    drawStroke(offCtx, stroke, { isComplete: true });
    offCtx.restore();

    cached = { dpr: safeDpr, canvas: offscreen, ox, oy, logicalW, logicalH };
    strokeBitmapCache.set(stroke, cached);
  }

  ctx.drawImage(cached.canvas, cached.ox, cached.oy, cached.logicalW, cached.logicalH);
}

/** 올가미 선택 스트로크를 PNG(Base64 dataURL)로 캡처 — AI 질의 컨텍스트용 */
export function renderStrokesToDataUrl(strokes: Stroke[], pad = 16): string | null {
  const box = unionBounds(strokes.map(strokeBounds));
  if (!box) return null;
  const w = Math.ceil(box.maxX - box.minX + pad * 2);
  const h = Math.ceil(box.maxY - box.minY + pad * 2);
  const scale = Math.min(2, 1600 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.translate(pad - box.minX, pad - box.minY);
  strokes.forEach((s) => drawStroke(ctx, s));
  return canvas.toDataURL('image/png');
}

export interface PageCaptureOptions {
  maxDim?: number;
  pad?: number;
  mimeType?: 'image/webp' | 'image/png';
  quality?: number;
}

/** 현재 페이지의 손글씨 스트로크를 압축 이미지(WebP 우선, 폴백 PNG) DataURL로 캡처 — AI 허브 질의용 */
export function renderPageStrokesToDataUrl(
  strokes: Stroke[],
  options: PageCaptureOptions = {},
): string | null {
  const box = unionBounds(strokes.map(strokeBounds));
  if (!box) return null;
  const pad = options.pad ?? 24;
  const maxDim = options.maxDim ?? 1280;
  const w = Math.ceil(box.maxX - box.minX + pad * 2);
  const h = Math.ceil(box.maxY - box.minY + pad * 2);
  const scale = Math.min(2, maxDim / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.translate(pad - box.minX, pad - box.minY);
  strokes.forEach((s) => drawStroke(ctx, s));

  const preferredMime = options.mimeType ?? 'image/webp';
  const quality = options.quality ?? 0.82;
  const out = canvas.toDataURL(preferredMime, quality);
  if (preferredMime === 'image/webp' && !out.startsWith('data:image/webp')) {
    return canvas.toDataURL('image/png');
  }
  return out;
}

/**
 * 올가미(Lasso) 드래그 시각 피드백 렌더링:
 * 파란색 점선(rgba(59, 130, 246, 0.8), [6, 6]) 및 반투명 채우기 면(rgba(59, 130, 246, 0.12))
 */
export function renderLassoFeedback(
  ctx: CanvasRenderingContext2D,
  poly: Point[],
  closedPoly?: Point[] | null,
): void {
  if (poly.length === 0) return;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';

  const start = poly[0];
  ctx.fillStyle = '#3b82f6';
  ctx.beginPath();
  ctx.arc(start.x, start.y, 3, 0, Math.PI * 2);
  ctx.fill();

  if (poly.length > 1) {
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = 'rgba(59, 130, 246, 0.8)';
    ctx.lineWidth = 2.0;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 궤적 외곽선 점선
    ctx.beginPath();
    traceMidpointQuadratic(ctx, poly);
    const last = poly[poly.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();

    // 반투명 면 채우기 (폐곡선 또는 3개 이상의 드래그 궤적 패스)
    const fillPoly = closedPoly && closedPoly.length > 2 ? closedPoly : poly.length > 2 ? poly : null;
    if (fillPoly) {
      ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
      ctx.beginPath();
      fillPoly.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      if (typeof ctx.closePath === 'function') {
        ctx.closePath();
      }
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * 지우개 드래그 중 전체 청크 재렌더 없이 삭제된 획만 즉각 투명으로 지우는 destination-out 마스크
 */
export function eraseStrokeMask(ctx: CanvasRenderingContext2D, stroke: Stroke, padPx = 4): void {
  const pts = stroke.points;
  if (pts.length === 0) return;

  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.strokeStyle = 'rgba(0, 0, 0, 1)';
  ctx.fillStyle = 'rgba(0, 0, 0, 1)';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const baseSize = stroke.tool === 'highlighter' ? stroke.size : stroke.size * 1.35;
  const maskWidth = Math.max(2, baseSize + padPx);
  ctx.lineWidth = maskWidth;

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], maskWidth * 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    if (i === 1) {
      ctx.lineTo((prev[0] + cur[0]) * 0.5, (prev[1] + cur[1]) * 0.5);
    } else {
      ctx.quadraticCurveTo(prev[0], prev[1], (prev[0] + cur[0]) * 0.5, (prev[1] + cur[1]) * 0.5);
    }
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last[0], last[1]);
  ctx.stroke();
  ctx.restore();
}
