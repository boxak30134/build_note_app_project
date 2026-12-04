import { diagLogger, type DiagLogger } from './diagLogger';
import type { DiagCategory, DiagLogEntry, DiagPrimitive } from './types';

export const PEN_FRAME_STALL_MS = 65;
export const PEN_COMMIT_STALL_MS = 80;
export const FILE_TREE_STALL_MS = 100;
export const PAGE_LIST_STALL_MS = 100;
export const THUMBNAIL_RENDER_STALL_MS = 400;
export const THUMBNAIL_PDF_RENDER_STALL_MS = 800;

export function perfNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * 임계값 이상 동작 지연(Stall) 발생 시에만 비차단 링 버퍼 로거에 warn 이벤트를 적재한다.
 * 컨텍스트에는 수치/불리언 메타데이터만 전달해 좌표·파일명·본문 유출을 차단한다.
 */
export function reportPerfStall(
  category: DiagCategory,
  operation: string,
  durationMs: number,
  thresholdMs: number,
  context?: Record<string, DiagPrimitive>,
  logger: DiagLogger = diagLogger,
): DiagLogEntry | null {
  if (!Number.isFinite(durationMs) || durationMs < thresholdMs) {
    return null;
  }
  const rounded = Math.round(durationMs);
  return logger.warn(
    category,
    `[PerfStall] ${operation} took ${rounded}ms (threshold ${thresholdMs}ms)`,
    {
      operation,
      durationMs: rounded,
      thresholdMs,
      ...context,
    },
  );
}

/**
 * 현재 시점(또는 startMs)부터 다음 브라우저 페인트(rAF)까지의 지연 시간을 비차단 측정한다.
 */
export function measureNextPaint(
  category: DiagCategory,
  operation: string,
  thresholdMs: number,
  context?: Record<string, DiagPrimitive>,
  startMs = perfNow(),
  logger: DiagLogger = diagLogger,
): () => void {
  if (typeof requestAnimationFrame !== 'function') {
    return () => {};
  }
  let cancelled = false;
  const rafId = requestAnimationFrame(() => {
    if (cancelled) return;
    reportPerfStall(category, operation, perfNow() - startMs, thresholdMs, context, logger);
  });
  return () => {
    cancelled = true;
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
  };
}
